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

function run() {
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

    console.log(
        `Platform Engineering: OK · Zod middleware + API p95 telemetry + Banxico TIIE 28d en vivo (${liveMargin.inputs.annualFinancingRatePct}% al ${liveMargin.inputs.annualFinancingRateDate})`,
    );
}

run();
