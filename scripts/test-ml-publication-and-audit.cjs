'use strict';
process.env.NODE_ENV = 'test';
// This suite simulates remote batches using an injected in-memory client.
// NODE_ENV=test keeps all implicit real clients disabled.
process.env.VALL_ML_LOCAL_ONLY = 'false';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { publishableShowcase } = require('../backend/ml/showcase-publication');
const { buildReportMlOutlook } = require('../backend/lib/report-ml-signals');
const { proteinProspectiveSummary } = require('../backend/ml/protein-prospective-summary');
const { getPredictiveContextForQuery } = require('../backend/ml/predictive-showcase');
const { editorialEvidence } = require('../backend/lib/report-editorial-evidence');
const { indexKnowledgeDocuments } = require('../backend/ai/vector-knowledge');

const now = Date.parse('2026-12-03T18:00:00Z');
const arx = { id: 'FX_FIXTURE', target: 'USDMXN=X', label: 'FX fixture', cutoff: '2026-12-02', horizon: 1, eligible: true,
    forecast: { value: 20, lowerBound: 19, upperBound: 21 }, evaluation: { improvementVsBaselinePct: 4 } };
const snapshot = { generatedAt: '2026-12-03T12:00:00Z', assets: [{ symbol: 'USDMXN=X', interval: '1wk', cutoff: arx.cutoff, horizons: [] }], multivariateModels: [arx] };
const options = { now, includeProtein: false, showcaseArtifact: snapshot };
assert.equal(publishableShowcase(snapshot, now).multivariateModels[0].targetDate, '2026-12-09');
assert.equal(buildReportMlOutlook({ key: 'fx' }, 'finance', options).multivariate[0].targetDate, '2026-12-09');
assert(getPredictiveContextForQuery('pronóstico tipo de cambio USD/MXN', options).includes('Ridge-ARX activos'));
assert(editorialEvidence({ mlOutlook: buildReportMlOutlook({ key: 'fx' }, 'finance', options) }).some(e => e.id === 'ml-arx-1'));
for (const [change, reason] of [
    [{ cutoff: '2026-11-23' }, 'target_not_in_future'],
    [{ cutoff: '2026-10-01' }, 'stale_or_unknown_frequency'],
    [{ interval: 'unknown' }, 'stale_or_unknown_frequency'],
    [{ cutoff: '2026-02-30' }, 'invalid_observation_date'],
    [{ targetDate: '2099-01-01' }, 'inconsistent_target_date'],
    [{ forecast: { value: 20, lowerBound: 21, upperBound: 22 } }, 'invalid_forecast'],
    [{ eligible: false }, 'historical_validation_rejected'],
]) {
    const source = { ...snapshot, multivariateModels: [{ ...arx, ...change }] };
    const result = publishableShowcase(source, now).multivariateModels[0];
    assert.equal(result.eligible, false); assert.equal(result.forecast, null); assert(result.publicationReasons.includes(reason));
    assert.equal(buildReportMlOutlook({ key: 'fx' }, 'finance', { now, showcaseArtifact: source }), null);
    assert(!getPredictiveContextForQuery('tipo de cambio USD/MXN', { ...options, showcaseArtifact: source }).includes('Ridge-ARX activos'));
}
const future = Date.parse('2027-03-03T18:00:00Z');
assert.equal(buildReportMlOutlook({ key: 'fx' }, 'finance', { ...options, now: future }), null, 'El defecto de publicación futura queda bloqueado.');
assert(!getPredictiveContextForQuery('tipo de cambio USD/MXN', { ...options, now: future }).includes('Ridge-ARX activos'));
assert.equal(publishableShowcase({ ...snapshot, generatedAt: '2027-01-01' }, now).multivariateModels[0].eligible, false);

const protein = { version: 'fixture-version', generatedAt: '2026-12-03T12:00:00Z', forecasts: [
    { symbol: 'MX-EGG', label: 'Huevo MX', region: 'MX', lastDate: '2026-12-02', lastValue: 40, horizons: [
        { code: '1w', eligible: true, targetDate: '2026-12-09', projectedValue: 41, validation: {} },
    ] },
] };
const audit = { schemaVersion: 1, origin: 'local_prospective_journal', generatedAt: '2026-12-03T13:00:00Z', localOnly: true, summary: {
    modelVersion: protein.version, variant: 'uncalibrated_or_legacy', evaluationScope: 'prospective_current_model_only',
    totalEvaluated: 4, directionalEvaluations: 2, directionalHitRatePct: 50, baselineImprovementPct: -36.466,
    conformal80CoveragePct: 75, avgMapePct: 5.33, avgBrierScore: .316,
} };
const summary = proteinProspectiveSummary(protein, { now, audit });
assert.equal(summary.evaluated, 4); assert.equal(summary.baselineImprovementPct, -36.466); assert.equal(summary.futureTargets, null);
for (const summaryChange of [{ modelVersion: 'old' }, { variant: 'wrong' }, { evaluationScope: 'historical' }, { totalEvaluated: null }]) {
    assert.equal(proteinProspectiveSummary(protein, { now, audit: { ...audit, summary: { ...audit.summary, ...summaryChange } } }), null);
}
assert.equal(proteinProspectiveSummary(protein, { now, audit: { ...audit, generatedAt: '2027-01-01' } }), null);
assert.equal(proteinProspectiveSummary(protein, { now, audit: null }), null);
const outlook = buildReportMlOutlook({ key: 'mx_proteins' }, 'mexico', { now, proteinArtifact: protein, showcaseArtifact: { assets: [] }, prospectiveAudit: audit });
assert.equal(outlook.prospectiveSummary.evaluated, 4); assert.equal(outlook.forecasts[0].brierScore, null, 'Un dato ausente nunca se convierte en cero.');
assert(editorialEvidence({ mlOutlook: outlook }).some(e => e.id === 'ml-prospective' && e.excerpt.includes('-36.466')));

async function main() {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'vall-vector-sync-'));
    try {
        const docs = Array.from({ length: 245 }, (_, i) => ({ doc_key: 'rule:' + i, source_kind: 'loopus_rule', domain: 'both',
            title: 'Metodología ' + i, content: 'Regla pública de prueba sin datos personales.', quality_score: 90,
            metadata: { visibility: 'public', approved_for_retrieval: true } }));
        const batches = [], client = { from(table) { assert.equal(table, 'orion_knowledge_vectors'); return { upsert: async rows => { batches.push(rows.length); return { error: null }; } }; } };
        const result = await indexKnowledgeDocuments(docs, { client, cacheFile: path.join(directory, 'index.json'), generateEmbeddings: false, requireRemote: true });
        assert.deepEqual(batches, [120, 120, 5]); assert.equal(result.supabaseUpserted, 245);
        const broken = { from: () => ({ upsert: async () => ({ error: { code: 'PRIVATE_SQL_MESSAGE' } }) }) };
        await assert.rejects(indexKnowledgeDocuments(docs, { client: broken, cacheFile: path.join(directory, 'index.json'), generateEmbeddings: false, requireRemote: true }), e => e.code === 'KNOWLEDGE_REMOTE_SYNC_FAILED' && !e.message.includes('PRIVATE_SQL'));
    } finally {
        assert(path.dirname(directory) === os.tmpdir() && path.basename(directory).startsWith('vall-vector-sync-'));
        fs.rmSync(directory, { recursive: true, force: true });
    }
    console.log('ML: vencimientos ARX en informes/chat, fechas inválidas, auditoría versionada, resultados negativos, métricas ausentes y sincronización completa verificados.');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
