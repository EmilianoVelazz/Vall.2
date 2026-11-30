'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const crypto=require('node:crypto');
const {createClient}=require('@supabase/supabase-js');
const {connectDatabase}=require('../lib/database-connection');
const {CACHE_DIR}=require('../lib/config');
const {nextReportRefreshAt}=require('../lib/report-schedule');
const {reportDeadline}=require('../lib/report-deadline');
const {configureSystemTrust}=require('../lib/tls-trust');

// El formato anterior omitía gráficas en panorama y bolsa. Reconstruir sólo
// el catálogo base; las ediciones guardadas por el usuario no se modifican.
const SCHEMA_VERSION=3;
const TABLE='mexico_executive_reports';
const KEYS=['mx_overview','mx_bolsa','mx_proteins','mx_production'];
const DEFAULT_FILE=path.join(CACHE_DIR,'mexico-executive-reports.json');

function createMexicoReportStore({
    file=DEFAULT_FILE,
    clientFactory=null,
    connect=null,
    timeoutMs=4000,
    writeTimeoutMs=Math.max(timeoutMs,20000),
    localOnly=process.env.VALL_REPORT_STORAGE_LOCAL_ONLY==='true',
}={}) {
    const customRemote=Boolean(clientFactory || connect);
    const isDefaultFile=path.resolve(file)===path.resolve(DEFAULT_FILE);
    const remoteEnabled=!localOnly && (customRemote || (isDefaultFile && process.env.NODE_ENV!=='test'));
    const resolveClientFactory=clientFactory || createClient;
    const resolveConnect=connect || connectDatabase;

    let memory=null,client=null,loading=null,writing=Promise.resolve();

    const ordered=reports=>[...reports].sort((a,b)=>KEYS.indexOf(a?.key)-KEYS.indexOf(b?.key));
    const valid=value=>Boolean(
        value
        && value.schemaVersion===SCHEMA_VERSION
        && Array.isArray(value.reports)
        && value.reports.length===KEYS.length
        && Number.isFinite(Date.parse(value.generatedAt))
        && new Set(value.reports.map(report=>report?.key)).size===KEYS.length
        && value.reports.every(report=>KEYS.includes(report?.key))
    );
    const requestWithSignal=(request,signal)=>typeof request.abortSignal==='function' ? request.abortSignal(signal) : request;

    function serviceClient() {
        const url=process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
        const key=process.env.SUPABASE_SERVICE_ROLE_KEY;
        if(!clientFactory && (!url || !key)) return null;
        if(!clientFactory) configureSystemTrust();
        if(!client) client=resolveClientFactory(url || 'https://fixture.local',key || 'fixture-key',{auth:{persistSession:false,autoRefreshToken:false}});
        return client;
    }

    async function diskSave(snapshot) {
        const temporary=file+'.'+crypto.randomUUID()+'.tmp';
        try {
            await fs.mkdir(path.dirname(file),{recursive:true});
            const payload=snapshot.persistence==='memory' ? {...snapshot,persistence:'disk'} : snapshot;
            await fs.writeFile(temporary,JSON.stringify(payload),{flag:'wx',mode:0o600});
            if(memory && memory!==snapshot) return false;
            await fs.rename(temporary,file);
            return true;
        } catch {
            console.warn('[mexico-reports] Corte disponible en memoria; no se confirmó el caché en disco.');
            return false;
        } finally {
            await fs.unlink(temporary).catch(()=>{});
        }
    }

    async function databaseRead(signal) {
        const db=await resolveConnect();
        if(!db) return null;
        try {
            signal.throwIfAborted();
            return (await db.query(`SELECT report, generated_at, schema_version FROM ${TABLE} ORDER BY generated_at DESC`)).rows;
        } finally {
            await db.end().catch(()=>{});
        }
    }

    async function read() {
        if(memory) return memory;
        try {
            if((await fs.stat(file)).size<=6*1024*1024) {
                const value=JSON.parse(await fs.readFile(file,'utf8'));
                if(valid(value)) {
                    if(!memory || Date.parse(value.generatedAt)>Date.parse(memory.generatedAt)) memory={...value,reports:ordered(value.reports),persistence:value.persistence || 'disk'};
                    return memory;
                }
            }
        } catch { /* Un caché ausente o incompleto no sustituye el almacén remoto. */ }

        if(!remoteEnabled) return memory;

        for(const [persistence,readRows] of [
            ['supabase-service-role',async signal=>{
                const service=serviceClient();
                if(!service) return null;
                const {data,error}=await requestWithSignal(service.from(TABLE).select('report, generated_at, schema_version').order('generated_at',{ascending:false}),signal);
                signal.throwIfAborted();
                if(error) throw error;
                return data;
            }],
            ['supabase-postgres',databaseRead],
        ]) {
            try {
                const rows=await reportDeadline(readRows,timeoutMs);
                const matching=Array.isArray(rows) ? rows.filter(row=>Number(row?.schema_version ?? SCHEMA_VERSION)===SCHEMA_VERSION && row?.report) : [];
                const snapshot=matching.length===KEYS.length
                    ? {reports:ordered(matching.map(row=>row.report)),generatedAt:matching[0].generated_at,schemaVersion:SCHEMA_VERSION,persistence}
                    : null;
                if(valid(snapshot)) {
                    if(!memory || Date.parse(snapshot.generatedAt)>=Date.parse(memory.generatedAt)) memory=snapshot;
                    await diskSave(memory);
                    return memory;
                }
            } catch {
                console.warn(`[${TABLE}] Lectura ${persistence} no disponible; se conserva el último corte.`);
            }
        }
        return memory;
    }

    function load() {
        if(memory) return Promise.resolve(memory);
        if(!loading) loading=read().finally(()=>{loading=null;});
        return loading;
    }

    async function persist(snapshot) {
        if(memory!==snapshot) return memory;
        if(!localOnly && process.env.NODE_ENV!=='test' && isDefaultFile) {
            await require('./report-history-store').reportHistory.archive(snapshot.reports,'mexico').catch(()=>console.warn('[report-history] No se confirmó el archivo de México.'));
        }
        if(await diskSave(snapshot)) snapshot.persistence='disk';
        if(!remoteEnabled || memory!==snapshot) return memory;

        const {reports,generatedAt}=snapshot;
        const updatedAt=new Date().toISOString();
        const nextRefresh=nextReportRefreshAt(generatedAt).toISOString();
        const rows=reports.map(report=>({
            report_key:report.key,
            title:report.title || report.key,
            schema_version:SCHEMA_VERSION,
            report,
            source_snapshot:report.sourceSnapshot || {},
            generated_at:generatedAt,
            next_refresh_at:nextRefresh,
            updated_at:updatedAt,
        }));

        try {
            const service=serviceClient();
            if(service) {
                await reportDeadline(async signal=>{
                    signal.throwIfAborted();
                    const {error}=await requestWithSignal(service.from(TABLE).upsert(rows,{onConflict:'report_key'}),signal);
                    signal.throwIfAborted();
                    if(error) throw error;
                },writeTimeoutMs);
                snapshot.persistence='supabase-service-role';
                return memory;
            }
        } catch {
            console.warn(`[${TABLE}] Escritura REST no disponible; corte conservado localmente.`);
        }

        if(memory!==snapshot) return memory;
        try {
            const written=await reportDeadline(async signal=>{
                const db=await resolveConnect();
                if(!db) return false;
                try {
                    signal.throwIfAborted();
                    await db.query('BEGIN');
                    for(const row of rows) {
                        signal.throwIfAborted();
                        await db.query(
                            `INSERT INTO ${TABLE} (report_key,title,schema_version,report,source_snapshot,generated_at,next_refresh_at)
                             VALUES ($1,$2,$3,$4::jsonb,$5::jsonb,$6,$7)
                             ON CONFLICT (report_key) DO UPDATE SET
                             title=EXCLUDED.title,schema_version=EXCLUDED.schema_version,report=EXCLUDED.report,
                             source_snapshot=EXCLUDED.source_snapshot,generated_at=EXCLUDED.generated_at,
                             next_refresh_at=EXCLUDED.next_refresh_at,updated_at=NOW()
                             WHERE ${TABLE}.generated_at<=EXCLUDED.generated_at`,
                            [row.report_key,row.title,row.schema_version,JSON.stringify(row.report),JSON.stringify(row.source_snapshot),row.generated_at,row.next_refresh_at],
                        );
                    }
                    signal.throwIfAborted();
                    await db.query('COMMIT');
                    return true;
                } catch(error) {
                    await db.query('ROLLBACK').catch(()=>{});
                    throw error;
                } finally {
                    await db.end().catch(()=>{});
                }
            },writeTimeoutMs);
            if(written) snapshot.persistence='supabase-postgres';
        } catch {
            console.warn(`[${TABLE}] Escritura PostgreSQL no disponible; corte conservado localmente.`);
        }
        return memory;
    }

    async function save(snapshot) {
        const next={...snapshot,reports:ordered(snapshot?.reports || []),schemaVersion:SCHEMA_VERSION,persistence:'memory'};
        if(memory && Number.isFinite(Date.parse(memory.generatedAt)) && Number.isFinite(Date.parse(next.generatedAt)) && Date.parse(memory.generatedAt)>Date.parse(next.generatedAt)) {
            return memory;
        }
        memory=next;
        const saved=writing.then(()=>persist(next));
        writing=saved.catch(()=>{});
        return saved;
    }

    return {load,save};
}

module.exports={createMexicoReportStore,...createMexicoReportStore()};
