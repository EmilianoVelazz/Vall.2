'use strict';

const assert = require('node:assert/strict');
const { z, validateRequest } = require('../backend/lib/validate-request');
const { createApiTelemetry, normalizeRoutePath } = require('../backend/lib/api-telemetry');
const { buildLivestockMarginReport } = require('../backend/services/livestock-margin-engine');

function mockRes() {
    return {
        statusCode: 200,
        body: null,
        status(code) { this.statusCode = code; return this; },
        json(payload) { this.body = payload; return this; },
    };
}

async function run() {
    // 1. Zod validateRequest middleware
    const mw = validateRequest({
        query: z.object({
            basis: z.coerce.number().min(0).max(250).optional(),
            tiie: z.coerce.number().min(0).max(40).optional(),
        }),
    });

    let nextCalled = false;
    const reqOk = { query: { basis: '42', tiie: '7.5' } };
    const resOk = mockRes();
    mw(reqOk, resOk, () => { nextCalled = true; });
    assert.equal(nextCalled, true);
    assert.equal(reqOk.validated.query.basis, 42);
    assert.equal(reqOk.validated.query.tiie, 7.5);

    nextCalled = false;
    const reqBad = { query: { basis: '9999', tiie: '-5' } };
    const resBad = mockRes();
    mw(reqBad, resBad, () => { nextCalled = true; });
    assert.equal(nextCalled, false);
    assert.equal(resBad.statusCode, 400);
    assert.equal(resBad.body.code, 'INVALID_QUERY');
    assert.ok(Array.isArray(resBad.body.details) && resBad.body.details.length >= 1);

    // 1b. Zod params + strict query validation (Banxico / Stock-history / Commodity contracts)
    const paramsMw = validateRequest({
        params: z.object({ serie: z.string().trim().regex(/^[A-Za-z0-9]{2,32}$/) }),
        query: z.object({
            ticker: z.string().trim().min(1).max(20).regex(/^[A-Za-z0-9\-^.=]+$/).transform(v => v.toUpperCase()),
            range: z.enum(['1d', '5d', '1y', 'max']).optional(),
        }).strict(),
    });
    nextCalled = false;
    const reqStrictOk = { params: { serie: 'SF43783' }, query: { ticker: 'tsn', range: '1y' } };
    const resStrictOk = mockRes();
    paramsMw(reqStrictOk, resStrictOk, () => { nextCalled = true; });
    assert.equal(nextCalled, true);
    assert.equal(reqStrictOk.validated.params.serie, 'SF43783');
    assert.equal(reqStrictOk.validated.query.ticker, 'TSN');

    nextCalled = false;
    const reqBadParam = { params: { serie: '../etc/passwd' }, query: { ticker: 'TSN' } };
    const resBadParam = mockRes();
    paramsMw(reqBadParam, resBadParam, () => { nextCalled = true; });
    assert.equal(nextCalled, false);
    assert.equal(resBadParam.statusCode, 400);
    assert.equal(resBadParam.body.code, 'INVALID_PARAMS');

    nextCalled = false;
    const reqExtraKey = { params: { serie: 'SF43783' }, query: { ticker: 'TSN', extra: '1' } };
    const resExtraKey = mockRes();
    paramsMw(reqExtraKey, resExtraKey, () => { nextCalled = true; });
    assert.equal(nextCalled, false);
    assert.equal(resExtraKey.statusCode, 400);
    assert.equal(resExtraKey.body.code, 'INVALID_QUERY');

    // Verify route modules load cleanly with Zod middleware attached
    const externalRouter = require('../backend/routes/external');
    const marketModule = require('../backend/routes/market');
    assert.equal(typeof externalRouter, 'function');
    assert.equal(typeof (marketModule.router || marketModule), 'function');

    // 2. API Telemetry (p50/p95 + path normalization + bounded cardinality)
    assert.equal(normalizeRoutePath('/api/users/12345/reports/550e8400-e29b-41d4-a716-446655440000?foo=bar'), '/api/users/:id/reports/:uuid');
    const tel = createApiTelemetry();
    for (let i = 1; i <= 20; i++) tel.record('GET', '/api/livestock-margins', 200, i * 10);
    tel.record('GET', '/api/livestock-margins', 400, 15);
    tel.record('GET', '/api/broken', 500, 120);
    const snap = tel.snapshot();
    assert.equal(snap.totalRequests, 22);
    assert.equal(snap.totalErrors4xx, 1);
    assert.equal(snap.totalErrors5xx, 1);
    const top = snap.topRoutes.find(r => r.route === 'GET /api/livestock-margins');
    assert.ok(top && top.p50Ms >= 90 && top.p95Ms >= 180, 'Latency percentiles should be computed accurately');

    // 3. Live Banxico TIIE 28d in livestock margin engine
    const liveMargin = buildLivestockMarginReport();
    assert.equal(liveMargin.available, true);
    assert.match(String(liveMargin.inputs.annualFinancingRateSource || ''), /Banxico SIE/, 'Should pick up live Banxico TIIE 28d from cache');
    assert.ok(liveMargin.inputs.annualFinancingRatePct > 0 && liveMargin.inputs.annualFinancingRatePct < 20);
    const overrideMargin = buildLivestockMarginReport({ annualFinancingRatePct: 14 });
    assert.equal(overrideMargin.inputs.annualFinancingRatePct, 14);
    assert.equal(overrideMargin.inputs.annualFinancingRateSource, 'Parámetro interactivo del usuario');

    // 4. Health payload includes apiTelemetry & deep observatory
    const { buildHealthPayload } = require('../backend/lib/health-check');
    const health = await buildHealthPayload({ deep: true });
    assert.ok(health && health.checks && health.checks.apiTelemetry, 'Health check should expose apiTelemetry');
    assert.equal(typeof health.checks.apiTelemetry.totalRequests, 'number');
    assert.ok(health.checks.observatory && typeof health.checks.observatory.totalSeries === 'number', 'Deep health should expose observatory summary');

    // 5. Custom margin threshold alert evaluation (ESM helper)
    const { evaluateMarginThresholds, countActiveThresholds } = await import('../frontend/src/lib/marginThresholdAlerts.js');
    const rules = { speciesMinMargin: { cerdo: 999, res: null, pollo: null, huevo: null }, maxCornUsdTon: 10, maxSoyUsdTon: null };
    assert.equal(countActiveThresholds(rules), 2);
    const triggered = evaluateMarginThresholds(liveMargin, rules);
    assert.ok(triggered.some(a => a.id === 'custom-margin-cerdo'), 'Should trigger custom species floor alert');
    assert.ok(triggered.some(a => a.id === 'custom-input-corn'), 'Should trigger custom corn ceiling alert');

    // 6. Import Parity Simulator deterministic math
    const { simulateImportParityRow } = await import('../frontend/src/lib/importParitySimulator.js');
    const simBase = simulateImportParityRow({
        origin: { symbol: 'US-AMS-PORK-CUTOUT', label: 'USDA AMS Cutout', originCountry: 'Estados Unidos', originType: 'US', rawPrice: 70.29, rawUnit: 'USD/100 lb', observedAt: '2026-12-14', fobMxnKg: 30.74 },
        mexicoPriceMxnKg: 66,
        baseUsdMxn: 19.839,
        baseFreightUsdKg: 0.18,
        usdMxn: 19.839,
        tariffPct: 0,
        freightDeltaUsdKg: 0,
        lotTons: 20,
    });
    assert.equal(simBase.verdict, 'IMPORTAR');
    assert.ok(simBase.landedMxnKg > 34 && simBase.landedMxnKg < 35);
    assert.ok(simBase.lotImpactMxn > 600000);
    const simTariff = simulateImportParityRow({
        origin: { symbol: 'US-AMS-PORK-CUTOUT', label: 'USDA AMS Cutout', originCountry: 'Estados Unidos', originType: 'US', rawPrice: 70.29, rawUnit: 'USD/100 lb', observedAt: '2026-12-14', fobMxnKg: 30.74 },
        mexicoPriceMxnKg: 66,
        baseUsdMxn: 19.839,
        baseFreightUsdKg: 0.18,
        usdMxn: 24,
        tariffPct: 25,
        freightDeltaUsdKg: 0.4,
        lotTons: 20,
    });
    assert.ok(simTariff.landedMxnKg > simBase.landedMxnKg + 20, 'Higher FX, tariff and freight must increase landed cost');

    console.log(
        `Platform Engineering: OK · Zod + API p95 + Banxico TIIE (${liveMargin.inputs.annualFinancingRatePct}%) + Deep Health (${health.checks.observatory.totalSeries} series) + Threshold Alerts (${triggered.length}) + Parity Sim ($${simBase.landedMxnKg}→$${simTariff.landedMxnKg})`,
    );
}

run().catch(err => { console.error(err); process.exitCode = 1; });
