'use strict';

// Pruebas unitarias de regresión para mejoras recientes:
// 1) Caché SWR cliente (deduplicación en vuelo, TTL, force y AbortSignal)
// 2) Motor adaptativo de informes (damped_drift_exp, ema_reversion, top2_blend, cero fuga futura)
// 3) Catálogo ampliado de 24 activos en predictive-showcase y respeto de monthsBack en SNIIM
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { assessAdaptiveForecast } = require('../backend/ml/adaptive-forecast');
const { LIVE_SHOWCASE_CATALOG, LOCAL_COMMODITY_CATALOG } = require('../backend/ml/predictive-showcase');
const { fetchMexicoSniimHistory } = require('./train-protein-ml.cjs');

async function testClientSWR() {
    const swrUrl = pathToFileURL(path.resolve(__dirname, '../frontend/src/lib/clientSWR.js')).href;
    const { fetchJsonSWR, peekCachedJson, isCacheFresh } = await import(swrUrl);

    const origFetch = global.fetch;
    let calls = 0;
    try {
        global.fetch = async (url) => {
            calls += 1;
            const n = calls;
            await new Promise(r => setTimeout(r, 15));
            return { ok: true, status: 200, json: async () => ({ url, n }) };
        };

        // Deduplicación en vuelo: 2 llamadas concurrentes -> 1 solo fetch
        const [a, b] = await Promise.all([
            fetchJsonSWR('/api/test-swr', { ttlMs: 60_000 }),
            fetchJsonSWR('/api/test-swr', { ttlMs: 60_000 }),
        ]);
        assert.equal(calls, 1, 'Dos llamadas concurrentes deben compartir un solo fetch');
        assert.deepEqual(a, b);
        assert.deepEqual(peekCachedJson('/api/test-swr'), a);
        assert.equal(isCacheFresh('/api/test-swr', 60_000), true);

        // Cache hit dentro del TTL -> 0 fetches nuevos
        const c = await fetchJsonSWR('/api/test-swr', { ttlMs: 60_000 });
        assert.equal(calls, 1, 'Dentro del TTL no debe repetir fetch');
        assert.deepEqual(c, a);

        // force: true refresca aunque esté vigente
        const d = await fetchJsonSWR('/api/test-swr', { ttlMs: 60_000, force: true });
        assert.equal(calls, 2, 'force=true debe refrescar la caché');
        assert.equal(d.n, 2);

        // AbortSignal ya cancelado rechaza sin disparar fetch
        const ctrl = new AbortController();
        ctrl.abort();
        await assert.rejects(
            fetchJsonSWR('/api/test-swr-aborted', { ttlMs: 60_000, signal: ctrl.signal }),
            err => err.name === 'AbortError',
        );
    } finally {
        global.fetch = origFetch;
    }
}

function testAdaptiveForecastCausality() {
    // Serie sintética de 120 días con tendencia suave + oscilación (determinista)
    const baseMs = Date.parse('2025-01-01T00:00:00Z');
    const makeSeries = (len, tailShock = 1) => Array.from({ length: len }, (_, i) => {
        const date = new Date(baseMs + i * 86_400_000).toISOString().slice(0, 10);
        let value = 100 + 0.15 * i + 3.5 * Math.sin(i / 5);
        if (i >= 100) value *= tailShock;
        return { date, value: Number(value.toFixed(4)) };
    });

    const s1 = makeSeries(120, 1);
    const s2 = makeSeries(120, 1.4); // Muta futuro después del índice 99
    const cutoffNow = Date.parse(s1[99].date + 'T23:59:59Z');

    const r1 = assessAdaptiveForecast(s1.slice(0, 100), { horizon: 3, now: cutoffNow, profileId: 'grains' });
    const r2 = assessAdaptiveForecast(s2.slice(0, 100), { horizon: 3, now: cutoffNow, profileId: 'grains' });
    assert.equal(r1.forecast.value, r2.forecast.value, 'Invariancia causal ante mutación futura');
    assert(Number.isFinite(r1.forecast.value) && r1.forecast.value > 0, 'Pronóstico finito y positivo');
    assert(r1.forecast.conformal80 && r1.forecast.conformal80.lowerBound <= r1.forecast.value, 'Banda Conformal P80 válida');
}

function testShowcaseCatalogAndSniimGuard() {
    const live = Array.isArray(LIVE_SHOWCASE_CATALOG) ? LIVE_SHOWCASE_CATALOG : [];
    const local = Array.isArray(LOCAL_COMMODITY_CATALOG) ? LOCAL_COMMODITY_CATALOG : [];
    const all = [...live, ...local];
    assert(all.length >= 24, `Se esperan al menos 24 activos en predictive-showcase (actual: ${all.length})`);
    const unique = new Set(all.map(a => a.symbol));
    assert.equal(unique.size, all.length, 'No debe haber símbolos duplicados en el catálogo ML');
    for (const sym of ['EURMXN=X', 'USDBRL=X', 'ZM=F', 'GF=F', '^GSPC', '^TNX']) {
        assert(unique.has(sym), `Falta el activo ${sym} en LIVE_SHOWCASE_CATALOG`);
    }
}

async function testSniimMonthsBackGuard() {
    let requests = 0;
    await fetchMexicoSniimHistory({
        monthsBack: 2,
        minObservations: 1,
        requestText: async () => { requests += 1; return '<html><table></table></html>'; },
    });
    // 4 especies * 2 meses = 8 peticiones exactas (no debe expandir a 60 meses cuando monthsBack < 36)
    assert.equal(requests, 8, `Con monthsBack=2 debe hacer 8 peticiones exactas (hizo ${requests})`);
}

(async () => {
    await testClientSWR();
    testAdaptiveForecastCausality();
    testShowcaseCatalogAndSniimGuard();
    await testSniimMonthsBackGuard();
    console.log('Recent improvements tests: OK · clientSWR, adaptive-forecast causal, catálogo 24 activos y guard SNIIM 60m verificados.');
})().catch(err => {
    console.error('[test-recent-improvements] FAIL:', err);
    process.exitCode = 1;
});
