'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const crypto=require('node:crypto');
const {createSingleFlight}=require('../lib/bounded-cache');
const {CACHE_DIR}=require('../lib/config');
const collections=require('../../shared/report-collections.json');
// Keep complete multi-country histories within the export route's 7 MiB budget.
const MAX_EDITION_BYTES=7*1024*1024;
const historyDateFormatter=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Mexico_City',year:'numeric',month:'2-digit',day:'2-digit'});
function defaultMaxEditionsPerKey(){
    const raw=String(process.env.VALL_REPORT_HISTORY_MAX_PER_KEY ?? '').trim();
    if(raw!==''){
        const parsed=Math.trunc(Number(raw));
        return Number.isFinite(parsed) && parsed>=0 ? parsed : 90;
    }
    return process.env.NODE_ENV==='test' ? 0 : 90;
}
function defaultMaxTotalBytes(){
    const raw=String(process.env.VALL_REPORT_HISTORY_MAX_MB ?? '').trim();
    if(raw!==''){
        const parsed=Number(raw);
        return Number.isFinite(parsed) && parsed>=0 ? Math.round(parsed*1024*1024) : 350*1024*1024;
    }
    return process.env.NODE_ENV==='test' ? 0 : 350*1024*1024;
}
function createReportHistoryStore({directory=process.env.VALL_REPORT_HISTORY_DIR || path.join(CACHE_DIR,'report-history'),mode=process.env.VALL_REPORT_HISTORY_STORE || (process.env.VERCEL && process.env.NODE_ENV!=='test' ? 'database' : 'disk'),database,maxEditionsPerKey=defaultMaxEditionsPerKey(),maxTotalBytes=defaultMaxTotalBytes()}={}){
    if(!['disk','database'].includes(mode))throw Error('Almacén histórico no válido.');
    const shared=mode==='database' ? database || require('./report-history-database').createReportHistoryDatabase() : null;
    const root=path.resolve(directory),idPattern=/^[a-f0-9]{64}$/;
    const scanMetadata=createSingleFlight(1);
    const valid=(report,area)=>collections[area]?.reportKeys.includes(report?.key) && !report.userEdition && report.periodType!=='annual' && typeof report.title==='string' && Number.isFinite(Date.parse(report.generatedAt));
    const summary=item=>({id:item.id,collection:item.collection,key:item.key,title:item.title,generatedAt:item.generatedAt,date:historyDateFormatter.format(new Date(item.generatedAt))});
    async function index(item){
        const metadata=summary(item),folder=path.join(root,'index'),target=path.join(folder,item.id+'.json'),temporary=target+'.'+crypto.randomUUID()+'.tmp';
        await fs.mkdir(folder,{recursive:true});
        try{
            await fs.writeFile(temporary,JSON.stringify(metadata),{flag:'wx',mode:0o600});
            try{await fs.rename(temporary,target);}catch(error){
                // Windows may reject replacement while another writer has just
                // published the same immutable index. Accept only exact metadata.
                if(!['EEXIST','EPERM','EACCES'].includes(error.code))throw error;
                const current=await fs.readFile(target,'utf8').then(JSON.parse).catch(()=>null);
                if(!current || Object.entries(metadata).some(([key,value])=>current[key]!==value))throw error;
            }
        }finally{await fs.unlink(temporary).catch(()=>{});}
        return metadata;
    }
    async function archive(reports,area){
        if(!collections[area] || area==='mine')throw Error('Colección histórica no válida.');
        if(!shared)await fs.mkdir(root,{recursive:true});
        for(const item of reports || []){
            if(!valid(item,area))continue;
            const report=structuredClone({...item,collection:area});delete report.sourceInputs;delete report.causeText;
            if(report.dataStatus)delete report.dataStatus.attemptedAt;
            const data=JSON.stringify(report);
            const id=crypto.createHash('sha256').update(area+'\0'+report.key+'\0'+report.generatedAt+'\0'+data).digest('hex');
            const edition=JSON.stringify({id,collection:area,key:report.key,title:report.title,generatedAt:report.generatedAt,report});
            if(Buffer.byteLength(edition)>MAX_EDITION_BYTES)continue;
            if(shared){const item=JSON.parse(edition);await shared.archive(item,summary(item).date);continue;}
            // Exclusive creation makes an edition immutable across processes.
            const target=path.join(root,id+'.json'),temporary=target+'.'+crypto.randomUUID()+'.tmp';
            try{await fs.writeFile(temporary,edition,{flag:'wx',mode:0o600});try{await fs.link(temporary,target);}catch(error){if(error.code!=='EEXIST')throw error;}}finally{await fs.unlink(temporary).catch(()=>{});}
            await index({id,collection:area,key:report.key,title:report.title,generatedAt:report.generatedAt});
        }
        if(!shared && (maxEditionsPerKey>0 || maxTotalBytes>0))await prune({maxPerKey:maxEditionsPerKey,maxTotalBytes}).catch(()=>{});
    }
    async function prune({maxPerKey=maxEditionsPerKey,maxAgeDays=0,maxTotalBytes:byteBudget=maxTotalBytes}={}){
        if(shared)return {removed:0,kept:0,totalBytes:0};
        const limit=Math.max(0,Math.trunc(Number(maxPerKey)||0));
        const ageLimitMs=Math.max(0,Number(maxAgeDays)||0)*24*60*60*1000;
        const bytesLimit=Math.max(0,Math.trunc(Number(byteBudget)||0));
        if(!limit && !ageLimitMs && !bytesLimit)return {removed:0,kept:0,totalBytes:0};
        const all=await entries();
        const cutoff=ageLimitMs ? Date.now()-ageLimitMs : null;
        const counts=new Map();
        const toRemove=[];
        const remaining=[];
        for(const item of all){
            const bucket=`${item.collection}\0${item.key}`;
            const seen=(counts.get(bucket)||0)+1;
            counts.set(bucket,seen);
            const tooOld=cutoff!==null && Date.parse(item.generatedAt)<cutoff;
            const overCap=limit>0 && seen>limit;
            if(tooOld || overCap)toRemove.push(item.id);
            else remaining.push({item,bucket});
        }
        let totalBytes=0;
        if(bytesLimit>0 && remaining.length){
            const sized=[];
            for(let i=0;i<remaining.length;i+=16){
                const slice=remaining.slice(i,i+16);
                const stats=await Promise.all(slice.map(async entry=>{
                    const size=await fs.stat(path.join(root,entry.item.id+'.json')).then(s=>s.size).catch(()=>0);
                    return {...entry,size};
                }));
                sized.push(...stats);
            }
            const keptPerBucket=new Map();
            for(const entry of sized){
                keptPerBucket.set(entry.bucket,(keptPerBucket.get(entry.bucket)||0)+1);
                totalBytes+=entry.size;
            }
            // Eliminar primero las ediciones más antiguas sin dejar ninguna clave vacía.
            for(let i=sized.length-1;i>=0 && totalBytes>bytesLimit;i--){
                const entry=sized[i];
                const bucketCount=keptPerBucket.get(entry.bucket)||0;
                if(bucketCount<=1)continue;
                keptPerBucket.set(entry.bucket,bucketCount-1);
                totalBytes-=entry.size;
                toRemove.push(entry.item.id);
            }
        }
        for(const id of toRemove){
            // Eliminar primero el índice para evitar entradas fantasma (404) en lecturas concurrentes.
            await fs.unlink(path.join(root,'index',id+'.json')).catch(()=>{});
            await fs.unlink(path.join(root,id+'.json')).catch(()=>{});
        }
        return {removed:toRemove.length,kept:all.length-toRemove.length,totalBytes};
    }
    async function get(id){
        if(!idPattern.test(id || ''))throw Object.assign(Error('Edición no válida.'),{status:400});
        if(shared){const item=await shared.get(id);return item?.id===id && valid(item.report,item.collection) && Buffer.byteLength(JSON.stringify(item))<=MAX_EDITION_BYTES ? item : null;}
        const file=path.join(root,id+'.json');
        try{if((await fs.stat(file)).size>MAX_EDITION_BYTES)return null;const item=JSON.parse(await fs.readFile(file,'utf8'));return item.id===id && valid(item.report,item.collection) ? item : null;}catch(error){if(error.code==='ENOENT')return null;throw error;}
    }
    async function entries({area,key,date}={}){
        // Compartir sólo recorridos en curso: cada consulta posterior vuelve
        // a ver las publicaciones de otros procesos, sin una caché desfasada.
        const all=await scanMetadata('index',async()=>{
            let files;try{files=await fs.readdir(root);}catch(error){if(error.code==='ENOENT')return [];throw error;}
            const candidates=files.filter(file=>idPattern.test(file.replace(/\.json$/,'')) && file.endsWith('.json'));
            const result=[];let next=0;
            // Paralelismo acotado: no abrir un archivo por edición a la vez.
            const workers=await Promise.allSettled(Array.from({length:Math.min(8,candidates.length)},async()=>{
                while(next<candidates.length){
                    const file=candidates[next++],id=file.slice(0,-5);let metadata;
                    try{
                        const target=path.join(root,'index',file);
                        if((await fs.stat(target)).size>8192)throw Error('Invalid index');
                        const item=JSON.parse(await fs.readFile(target,'utf8'));
                        if(item.id!==id || !valid(item,item.collection))throw Error('Invalid index');
                        metadata=summary(item);
                        if(metadata.date!==item.date)throw Error('Invalid index');
                    }catch{
                        const original=await get(id).catch(()=>null);
                        if(!original)continue;
                        metadata=await index(original);
                    }
                    result.push(metadata);
                }
            }));
            // No liberar el recorrido compartido mientras queden lecturas
            // activas, incluso si un índice no pudo repararse.
            const failure=workers.find(worker=>worker.status==='rejected');
            if(failure)throw failure.reason;
            return result.sort((a,b)=>Date.parse(b.generatedAt)-Date.parse(a.generatedAt)||a.id.localeCompare(b.id));
        });
        return all.filter(item=>!(area && item.collection!==area || key && item.key!==key || date && item.date!==date)).map(item=>({...item}));
    }
    async function list(options={}){return (await listPage({...options,limit:options.limit || 100})).data;}
    async function listPage({area,key,date,limit=50,cursor}={}){
        const filters=JSON.stringify([area || '',key || '',date || '']);let position;
        if(cursor){try{if(typeof cursor!=='string' || cursor.length>1200 || !/^[A-Za-z0-9_-]+$/.test(cursor))throw Error();position=JSON.parse(Buffer.from(cursor,'base64url').toString());if(position.filters!==filters || !idPattern.test(position.id) || !Number.isFinite(Date.parse(position.generatedAt)))throw Error();}catch{throw Object.assign(Error('Cursor histórico no válido.'),{status:400});}}
        const count=Math.min(200,Math.max(1,Math.trunc(Number(limit)||50)));
        const all=shared ? await shared.list({area,key,date,position,limit:count+1}) : await entries({area,key,date}),remaining=shared || !position ? all : all.filter(item=>Date.parse(item.generatedAt)<Date.parse(position.generatedAt) || Date.parse(item.generatedAt)===Date.parse(position.generatedAt) && item.id>position.id),data=remaining.slice(0,count),last=data.at(-1);
        return {data,nextCursor:remaining.length>count ? Buffer.from(JSON.stringify({filters,id:last.id,generatedAt:last.generatedAt})).toString('base64url') : null};
    }
    return {archive,get,list,listPage,prune,storage:shared ? 'database' : 'disk'};
}
const reportHistory=createReportHistoryStore();
reportHistory.seedCurrent=async()=>{for(const [area,file] of [['finance','finance_executive_reports.json'],['markets','market_executive_reports.json'],['mexico','mexico-executive-reports.json']]){
    let snapshot;
    try{snapshot=JSON.parse(await fs.readFile(path.join(CACHE_DIR,file),'utf8'));}catch{ /* A missing cut is not fabricated. */ }
    if(!snapshot && reportHistory.storage==='database')snapshot=await require('./'+({finance:'finance-report-store',markets:'market-report-store',mexico:'mexico-report-store'})[area]).load();
    if(Array.isArray(snapshot?.reports))await reportHistory.archive(snapshot.reports,area);
}};
module.exports={createReportHistoryStore,reportHistory};
