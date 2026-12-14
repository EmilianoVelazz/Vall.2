'use strict';

// Auditoría integral de salud, integridad referencial, calidad numérica y
// guardrails RPC sobre Supabase / PostgreSQL (solo lectura + prueba de rechazo).
const path = require('node:path');
require('dotenv').config({ path: path.resolve(__dirname, '../backend/.env'), quiet: true });
require('dotenv').config({ path: path.resolve(__dirname, '../.env.local'), quiet: true });
require('../backend/lib/tls-trust').configureSystemTrust();
const { createClient } = require('@supabase/supabase-js');

const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const anonKey = process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY;

async function countTable(client, table, apply = q => q) {
    const t0 = Date.now();
    const { count, error } = await apply(client.from(table).select('*', { count: 'exact', head: true }));
    return { count, error: error ? `${error.code || ''} ${error.message}`.trim() : null, ms: Date.now() - t0 };
}

async function runDatabaseIntegrityCheck() {
    if (!url || !serviceKey) {
        throw new Error('Faltan SUPABASE_URL y/o SUPABASE_SERVICE_ROLE_KEY para ejecutar check:db.');
    }
    const sbAdmin = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
    const sbAnon = anonKey ? createClient(url, anonKey, { auth: { persistSession: false, autoRefreshToken: false } }) : null;

    const startedAt = Date.now();
    const today = new Date().toISOString().slice(0, 10);
    const results = [];
    const record = (category, name, ok, detail) => results.push({ category, name, ok: Boolean(ok), detail });

    // 1. Acceso service_role a tablas principales
    const coreTables = [
        'app_profiles',
        'orion_market_series',
        'orion_market_observations',
        'forecast_observations',
        'forecast_runs',
        'forecast_predictions',
        'forecast_evaluations',
        'forecast_learning_trials',
        'orion_knowledge_vectors',
        'market_executive_reports',
        'report_email_schedules',
    ];
    const tableCounts = {};
    for (const tbl of coreTables) {
        const res = await countTable(sbAdmin, tbl);
        tableCounts[tbl] = res;
        record('tablas', `Acceso service_role: ${tbl}`, !res.error, res.error || `${res.count} filas (${res.ms} ms)`);
    }

    // 2. Seguridad RLS para rol anon (si SUPABASE_ANON_KEY está configurada)
    if (sbAnon) {
        for (const tbl of ['app_profiles', 'orion_market_series', 'orion_knowledge_vectors', 'forecast_runs']) {
            const { data, error } = await sbAnon.from(tbl).select('*').limit(1);
            const blocked = Boolean(error) || (Array.isArray(data) && data.length === 0);
            record('rls', `Bloqueo anon lectura: ${tbl}`, blocked, error ? `denegado (${error.code || error.message})` : '0 filas expuestas');
        }
    }

    // 3. Integridad referencial (llaves foráneas sin huérfanos)
    const { count: joinedPreds, error: jpErr } = await sbAdmin
        .from('forecast_predictions')
        .select('id, forecast_runs!inner(id)', { count: 'exact', head: true });
    const totalPreds = tableCounts.forecast_predictions.count;
    record('integridad', 'FK forecast_predictions -> forecast_runs', !jpErr && joinedPreds === totalPreds, jpErr ? jpErr.message : `${joinedPreds}/${totalPreds} válidos`);

    const { count: joinedEvals, error: jeErr } = await sbAdmin
        .from('forecast_evaluations')
        .select('id, forecast_predictions!inner(id)', { count: 'exact', head: true });
    const totalEvals = tableCounts.forecast_evaluations.count;
    record('integridad', 'FK forecast_evaluations -> forecast_predictions', !jeErr && joinedEvals === totalEvals, jeErr ? jeErr.message : `${joinedEvals}/${totalEvals} válidos`);

    // 4. Integridad numérica, probabilística y temporal
    const [badObs, futureObs, badFObs, badPredVal, badProbLow, badProbHigh, badEvalVal, emptyVec] = await Promise.all([
        countTable(sbAdmin, 'orion_market_observations', q => q.lte('value', 0)),
        countTable(sbAdmin, 'orion_market_observations', q => q.gt('date', today)),
        countTable(sbAdmin, 'forecast_observations', q => q.lte('value', 0)),
        countTable(sbAdmin, 'forecast_predictions', q => q.lte('predicted_value', 0)),
        countTable(sbAdmin, 'forecast_predictions', q => q.lt('probability_up', 0)),
        countTable(sbAdmin, 'forecast_predictions', q => q.gt('probability_up', 1)),
        countTable(sbAdmin, 'forecast_evaluations', q => q.lte('actual_value', 0)),
        countTable(sbAdmin, 'orion_knowledge_vectors', q => q.eq('content', '')),
    ]);
    record('datos', 'Precios > 0 en orion_market_observations', !badObs.error && badObs.count === 0, `${badObs.count} inválidos`);
    record('datos', 'Sin fechas futuras en orion_market_observations', !futureObs.error && futureObs.count === 0, `${futureObs.count} futuras`);
    record('datos', 'Precios > 0 en forecast_observations', !badFObs.error && badFObs.count === 0, `${badFObs.count} inválidos`);
    record('datos', 'Valores > 0 en forecast_predictions', !badPredVal.error && badPredVal.count === 0, `${badPredVal.count} inválidos`);
    record('datos', 'Probabilidades en [0, 1] en forecast_predictions', !badProbLow.error && !badProbHigh.error && badProbLow.count === 0 && badProbHigh.count === 0, `low=${badProbLow.count}, high=${badProbHigh.count}`);
    record('datos', 'Valores reales > 0 en forecast_evaluations', !badEvalVal.error && badEvalVal.count === 0, `${badEvalVal.count} inválidos`);
    record('datos', 'Sin documentos vacíos en orion_knowledge_vectors', !emptyVec.error && emptyVec.count === 0, `${emptyVec.count} vacíos`);

    // 5. Guardrail de RPC orion_observe_market_series (rechaza basura sin escribir)
    const { error: badRpcErr } = await sbAdmin.rpc('orion_observe_market_series', {
        observations: [{ key: 'invalid-key', identity: {}, date: '2099-01-01', value: -5 }],
    });
    record('rpc', 'Guardrail RPC orion_observe_market_series rechaza basura/futuros', Boolean(badRpcErr), badRpcErr ? `rechazado (${badRpcErr.message})` : 'FALLO: aceptó dato inválido');

    const passed = results.filter(r => r.ok).length;
    const failures = results.filter(r => !r.ok);
    return {
        checkedAt: new Date().toISOString(),
        elapsedMs: Date.now() - startedAt,
        ok: failures.length === 0,
        summary: { total: results.length, passed, failed: failures.length },
        failures,
        results,
    };
}

if (require.main === module) {
    runDatabaseIntegrityCheck()
        .then(report => {
            console.log(JSON.stringify(report, null, 2));
            if (!report.ok) process.exitCode = 1;
        })
        .catch(err => {
            console.error('[check:db] Error:', err.message);
            process.exitCode = 1;
        });
}

module.exports = { runDatabaseIntegrityCheck };
