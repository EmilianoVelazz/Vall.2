'use strict';

const assert = require('node:assert/strict');
const { buildLivestockMarginReport } = require('../backend/services/livestock-margin-engine');
const { buildDataObservatory } = require('../backend/services/data-observatory-service');

function run() {
    // 1. Margin report with default vs overridden basis/TIIE
    const base = buildLivestockMarginReport({ grainBasisUsdTon: 38, annualFinancingRatePct: 10 });
    const highCost = buildLivestockMarginReport({ grainBasisUsdTon: 80, annualFinancingRatePct: 16 });

    assert.equal(base.available, true, 'Livestock margin report should be available');
    assert.ok(base.species.length >= 4, 'Should evaluate all 4 species');
    assert.equal(base.inputs.grainBasisUsdTon, 38);
    assert.equal(base.inputs.annualFinancingRatePct, 10);
    assert.ok(base.inputs.soymealUsdTon > 100, 'Should resolve real CBOT ZM=F soymeal in USD/metric ton');

    for (const sp of base.species) {
        const hc = highCost.bySpecies[sp.species];
        assert.ok(hc, `Missing ${sp.species} in highCost report`);
        assert.ok(sp.netMarginAfterFinancingMxnKg < sp.grossMarginOverFeedMxnKg, `${sp.species}: financing must reduce net margin`);
        assert.ok(hc.netMarginAfterFinancingMxnKg < sp.netMarginAfterFinancingMxnKg, `${sp.species}: higher basis & TIIE must reduce net margin`);
        assert.ok(sp.attribution && typeof sp.attribution.summary === 'string', `${sp.species}: attribution summary missing`);
        assert.ok(Number.isFinite(sp.attribution.netMarginDeltaMxnKg), `${sp.species}: attribution net delta invalid`);
        assert.ok(sp.backtest && sp.backtest.weeksEvaluated >= 12, `${sp.species}: backtest weeks missing`);
        assert.ok(Array.isArray(sp.backtest.curve) && sp.backtest.curve.length >= 12, `${sp.species}: backtest curve missing`);
    }

    // 2. Data Observatory
    const obs = buildDataObservatory();
    assert.equal(obs.available, true, 'Data observatory should be available');
    assert.ok(obs.totals.totalSeries >= 100, 'Should monitor >= 100 series');
    assert.ok(obs.totals.totalObservations >= 50000, 'Should track >= 50,000 observations');
    assert.ok(obs.totals.mexicoStatesCovered >= 20, 'Should cover >= 20 Mexican states');
    assert.ok(Array.isArray(obs.byRegion) && obs.byRegion.length === 5, 'Should summarize 5 regions');
    assert.ok(Array.isArray(obs.providers) && obs.providers.length >= 5, 'Should audit >= 5 providers');
    for (const p of obs.providers) {
        assert.ok(['fresh', 'partial', 'stale'].includes(p.status), `Invalid status for ${p.name}`);
    }

    console.log(
        `Margin Intelligence & Data Observatory: OK · ${base.species.length} especies (atribución + backtest 64s) · ${obs.totals.totalSeries} series / ${obs.totals.totalObservations} obs / ${obs.providers.length} fuentes`,
    );
}

run();
