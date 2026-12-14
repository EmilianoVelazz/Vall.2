'use strict';
process.env.NODE_ENV = 'test';
const assert = require('node:assert/strict');
const { buildReportMlOutlook } = require('../backend/lib/report-ml-signals');
const { editorialEvidence } = require('../backend/lib/report-editorial-evidence');
const { getChatReasoningContext } = require('../backend/ai/loopus-knowledge');
const { getPredictiveContextForQuery, loadCachedPredictiveShowcase } = require('../backend/ml/predictive-showcase');
const { loadCachedProteinML } = require('../backend/ml/protein-ml-engine');
const { AIOrchestrator } = require('../backend/ai/orchestrator');

async function main() {
    // A real forecast may expire or abstain. Positive cases use an explicit
    // clock and inputs; live cache checks verify safety at the current date.
    const now = Date.parse('2026-12-03T18:00:00Z');
    const proteinArtifact = { version: 'fixture', generatedAt: '2026-12-03T12:00:00Z', forecasts: ['MX', 'EU'].map(region => ({
        symbol: region + '-EGG', label: region + ' Huevo', species: 'huevo', region, unit: region === 'MX' ? 'MXN/kg' : 'EUR/kg',
        lastDate: '2026-12-02', lastValue: 40, horizons: [{ code: '1w', eligible: true, targetDate: '2026-12-09', projectedValue: 41, probUpPct: 60, validation: {} }],
    })) };
    const showcaseArtifact = { generatedAt: '2026-12-03T12:00:00Z', assets: [
        { symbol: 'GRUMAB.MX', label: 'Gruma', interval: '1wk', unit: 'MXN', cutoff: '2026-12-02', lastValue: 100, horizons: [
            { horizon: 1, eligible: true, forecast: { value: 101, lowerBound: 99, upperBound: 103 }, evaluation: { improvementPct: 5 } },
        ] },
    ], multivariateModels: [], unsupervisedDiagnostics: { anomalies: [] } };
    const options = { now, proteinArtifact, showcaseArtifact, prospectiveAudit: null };
    const mx = buildReportMlOutlook({ key: 'mx_proteins' }, 'mexico', options);
    assert.deepEqual(mx.forecasts.map(f => f.symbol), ['MX-EGG']);
    const proteins = buildReportMlOutlook({ key: 'proteins' }, 'markets', options);
    assert.equal(proteins.forecasts.length, 2);
    assert(editorialEvidence({ mlOutlook: proteins }).some(e => e.id === 'ml-1'));
    assert(buildReportMlOutlook({ key: 'equities' }, 'finance', options).forecasts.some(f => f.symbol === 'GRUMAB.MX'));
    assert(getPredictiveContextForQuery('pronóstico Gruma BMV', { ...options, includeProtein: false }).includes('GRUMAB.MX'));
    const expired = { ...options, now: Date.parse('2027-02-01T18:00:00Z') };
    assert.equal(buildReportMlOutlook({ key: 'mx_proteins' }, 'mexico', expired), null);
    assert.equal(buildReportMlOutlook({ key: 'equities' }, 'finance', expired), null);
    for (const [area, key] of [['finance', 'bonds'], ['finance', 'daily_news'], ['markets', 'market_news']]) {
        assert.equal(buildReportMlOutlook({ key }, area, options), null);
    }
    const today = new Date().toISOString().slice(0, 10), realReports = [];
    for (const [area, key] of [['finance', 'equities'], ['finance', 'fx'], ['markets', 'grains'], ['markets', 'energy_metals'], ['markets', 'proteins'], ['mexico', 'mx_proteins']]) {
        const result = buildReportMlOutlook({ key }, area);
        for (const f of result?.forecasts || []) {
            assert(f.targetDate > today);
            assert(Number.isFinite(f.projectedValue) && f.projectedValue > 0);
            if (area === 'mexico') assert.equal(f.region, 'MX');
        }
        realReports.push({ area, key, forecasts: result?.forecasts?.length || 0 });
    }
    for (const message of ['pronóstico maíz soya trigo', 'pronóstico Gruma BMV', 'pronóstico tipo de cambio USD/MXN', 'predice huevo en Puebla para una semana', 'predice res en Brasil para una semana']) {
        const context = getChatReasoningContext({ message, plan: require('../backend/ai/query-planner').planQuery({ message }) });
        for (const match of context.matchAll(/objetivo (\d{4}-\d{2}-\d{2})/g)) assert(match[1] > today, message);
    }
    const orch = new AIOrchestrator({ provider: { isConfigured: () => false },
        retriever: { retrieve: async () => ({ context: '', citations: [], sourceCodes: [], chunks: [] }) },
        liveDataGrounder: async () => ({ context: '', citations: [], sourceCodes: [], proteinPriceRecords: [] }) });
    const evidence = await orch.collectEvidence({
        plan: { asksExecutiveBrief: true, needsVallProteinasML: true, providedInputsOnly: true, needsLiveData: false, asksForecast: false, needsExecutiveReport: false, proteinProfile: { products: [] } },
        retrievalQuery: 'Pulso ejecutivo con señales ML', userKeyHash: 'integration-fixture', directConversion: null,
    });
    assert(evidence.values[6], 'La herramienta ML debe devolver un resultado incluso sin cobertura.');
    console.log(JSON.stringify({ passed: true, fixtures: 'positive, expiry, geography, editorial evidence', realReports,
        activeProteinSeries: loadCachedProteinML()?.stats.activeModels || 0,
        activeGeneralHorizons: loadCachedPredictiveShowcase()?.summary.eligibleModelsCount || 0 }));
}
main().catch(e => { console.error(e); process.exitCode = 1; });
