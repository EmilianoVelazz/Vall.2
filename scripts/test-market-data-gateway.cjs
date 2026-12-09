'use strict';

const assert = require('node:assert/strict');
const {
    classifyProvider,
    withMarketDataGateway,
    clearMarketDataGatewayCache,
    getMarketDataGatewayStats,
} = require('../backend/lib/market-data-gateway');

async function main() {
    clearMarketDataGatewayCache();

    // 1. Cobertura de los 10 proveedores oficiales en classifyProvider
    const expectedProviders = [
        ['https://query1.finance.yahoo.com/v8/finance/chart/MXN=X?interval=1d', 'yahoo_finance', 90_000],
        ['https://query1.finance.yahoo.com/v8/finance/chart/ZC=F?interval=1mo', 'yahoo_finance', 5 * 60_000],
        ['https://api.stlouisfed.org/fred/series/observations?series_id=DGS10', 'fred', 10 * 60_000],
        ['https://www.banxico.org.mx/SieAPIRest/service/v1/series/SF43718/datos', 'banxico', 10 * 60_000],
        ['https://api.worldbank.org/v2/country/MEX/indicator/NY.GDP.MKTP.CD', 'world_bank', 15 * 60_000],
        ['https://agridata.ec.europa.eu/api/pigmeat/prices', 'eu_dg_agri', 15 * 60_000],
        ['https://www.economia-sniim.gob.mx/SNIIM-Pecuarios-Nacionales/e_SelPec.asp', 'sniim', 10 * 60_000],
        ['https://www.inegi.org.mx/app/api/indicadores/desarrolladores/jsonxml/INDICATOR/6207061409/es/0700/true/BISE/2.0/', 'inegi', 15 * 60_000],
        ['https://api-economia.pecuarios.com/precio_cerdo/getDay', 'porcicultura', 10 * 60_000],
        ['https://apps.fas.usda.gov/OpenData/api/esr/exports', 'usda', 15 * 60_000],
        ['https://abasteros.com/productos/91', 'abasteros', 10 * 60_000],
    ];
    for (const [url, expectedId, expectedTtl] of expectedProviders) {
        const classified = classifyProvider(url);
        assert(classified, `Debe clasificar proveedor: ${url}`);
        assert.equal(classified.id, expectedId);
        assert.equal(classified.ttlMs, expectedTtl);
    }

    // 2. Cache hit LRU y coalescing in-flight
    let calls = 0;
    const testUrl = 'https://www.inegi.org.mx/api/test-series';
    const [r1, r2] = await Promise.all([
        withMarketDataGateway(testUrl, {}, async () => {
            calls += 1;
            await new Promise((resolve) => setTimeout(resolve, 25));
            return {
                ok: true,
                status: 200,
                headers: { 'content-type': 'application/json' },
                text: async () => JSON.stringify({ value: 42 }),
            };
        }),
        withMarketDataGateway(testUrl, {}, async () => {
            calls += 1;
            return { ok: true, status: 200, headers: {}, text: async () => '{}' };
        }),
    ]);
    assert.equal(calls, 1, 'Llamadas concurrentes deben deduplicarse en vuelo');
    assert.equal((await r1.json()).value, 42);
    assert.equal((await r2.json()).value, 42);

    const r3 = await withMarketDataGateway(testUrl, {}, async () => {
        calls += 1;
        return { ok: true, status: 200, headers: {}, text: async () => JSON.stringify({ value: 99 }) };
    });
    assert.equal(calls, 1, 'Debe servir desde caché vigente');
    assert.equal(r3.fromGatewayCache, true);

    // 3. HTML rechazado en proveedores JSON, pero permitido en SNIIM y Abasteros
    let jsonHtmlCalls = 0;
    const banxicoUrl = 'https://www.banxico.org.mx/test-html-error';
    await withMarketDataGateway(banxicoUrl, {}, async () => {
        jsonHtmlCalls += 1;
        return {
            ok: true,
            status: 200,
            headers: { 'content-type': 'text/html' },
            text: async () => '<html><body>Maintenance</body></html>',
        };
    });
    await withMarketDataGateway(banxicoUrl, {}, async () => {
        jsonHtmlCalls += 1;
        return {
            ok: true,
            status: 200,
            headers: { 'content-type': 'application/json' },
            text: async () => JSON.stringify({ ok: true }),
        };
    });
    assert.equal(jsonHtmlCalls, 2, 'HTML en proveedor JSON no debe quedar en caché');

    let abasterosCalls = 0;
    const abasterosUrl = 'https://abasteros.com/productos/91';
    await withMarketDataGateway(abasterosUrl, {}, async () => {
        abasterosCalls += 1;
        return {
            ok: true,
            status: 200,
            headers: { 'content-type': 'text/html' },
            text: async () => '<table><tr><td>15/09/26</td><td>$53.51</td></tr></table>',
        };
    });
    const abasterosHit = await withMarketDataGateway(abasterosUrl, {}, async () => {
        abasterosCalls += 1;
        return { ok: true, status: 200, headers: {}, text: async () => '<table></table>' };
    });
    assert.equal(abasterosCalls, 1, 'Abasteros HTML debe cachearse igual que SNIIM');
    assert.equal(abasterosHit.fromGatewayCache, true);

    // 4. Stale-if-error fallback ante fallo de red y HTTP 503/429 (con reloj simulado)
    const realDateNow = Date.now;
    let fakeNow = 1_700_000_000_000;
    Date.now = () => fakeNow;
    try {
        const usdaUrl = 'https://apps.fas.usda.gov/test-stale-fallback';
        const fresh = await withMarketDataGateway(usdaUrl, {}, async () => ({
            ok: true,
            status: 200,
            headers: { 'content-type': 'application/json' },
            text: async () => JSON.stringify({ porkTons: 12500 }),
        }));
        assert.equal((await fresh.json()).porkTons, 12500);

        // Avanzar 20 minutos (> TTL de 15m, < ventana stale-if-error de 60m)
        fakeNow += 20 * 60_000;

        // Fallo HTTP 503 debe servir respaldo staleFallback: true
        const fallback503 = await withMarketDataGateway(usdaUrl, {}, async () => ({
            ok: false,
            status: 503,
            headers: { 'content-type': 'application/json' },
            text: async () => 'Service Unavailable',
        }));
        assert.equal(fallback503.staleFallback, true);
        assert.equal((await fallback503.json()).porkTons, 12500);

        // Fallo de red debe servir respaldo staleFallback: true
        const fallbackNet = await withMarketDataGateway(usdaUrl, {}, async () => {
            throw new Error('ECONNRESET');
        });
        assert.equal(fallbackNet.staleFallback, true);
        assert.equal((await fallbackNet.json()).porkTons, 12500);

        // Señal abortada NO debe devolver staleFallback sino propagar el aborto
        const controller = new AbortController();
        controller.abort(new Error('Client aborted'));
        await assert.rejects(
            withMarketDataGateway(usdaUrl, { signal: controller.signal }, async () => {
                throw new Error('Client aborted');
            }),
            /Client aborted/,
        );

        const stats = getMarketDataGatewayStats();
        assert.equal(stats.staleFallbacks, 2);
        assert.equal(stats.byProvider.usda.staleFallbacks, 2);
    } finally {
        Date.now = realDateNow;
    }

    console.log('Market data gateway tests: 10 proveedores, LRU, coalescing, filtro HTML y stale-if-error OK.');
}

main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
