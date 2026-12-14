'use strict';
process.env.NODE_ENV = 'test';
const assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { usableProteinAudit, CALIBRATED_VARIANT } = require('../backend/ml/protein-audit-policy');
const { MODEL_VERSION } = require('../backend/ml/protein-forecast-policy');
const { fitProspectiveCalibration, shrink } = require('../backend/ml/protein-prospective-calibration');
const { proteinProspectiveSummary } = require('../backend/ml/protein-prospective-summary');
const { indexKnowledgeDocuments, hybridSearch } = require('../backend/ai/vector-knowledge');
const { writeJsonAtomicSync, writeJsonAtomic } = require('../backend/lib/atomic-json');
const now = Date.parse('2026-12-09T18:00:00Z');
const { planQuery } = require('../backend/ai/query-planner');
for (const message of ['Analiza maíz usando exclusivamente los datos proporcionados.', 'Explica el riesgo del USD/MXN. No consultes fuentes externas.', 'Compara estos costos de soya. Usa solo estos datos.']) {
    const plan = planQuery({ message });
    assert(plan.providedInputsOnly); assert(!plan.requiresWebResearch); assert(!plan.needsProteinPrices);
}
assert(!planQuery({ message: 'Consulta las últimas noticias del maíz y precios actuales.' }).providedInputsOnly);
const { detectTaskType } = require('../backend/ai/prompt-builder');
assert.equal(detectTaskType('En un informe de mercados, ¿qué significa tener 8 pronósticos evaluados? Explica la incertidumbre.'), 'general');
assert.equal(detectTaskType('Crea un informe de mercados completo.'), 'document');
const iso = time => new Date(time).toISOString();
const records = Array.from({ length: 48 }, (_, i) => {
    const start = Date.parse('2026-01-01T12:00:00Z') + i * 7 * 86400000;
    const actualUp = i % 2, predictedUp = i % 4 === 0 ? 1 - actualUp : actualUp;
    return { symbol: 'MX-EGG', horizonCode: '1w', unit: 'MXN/kg', modelVersion: MODEL_VERSION, variant: CALIBRATED_VARIANT,
        generatedAt: iso(start), targetAt: iso(start + 4 * 86400000), evaluatedAt: iso(start + 4 * 86400000),
        evaluatedOn: iso(start + 5 * 86400000), probabilityUp: predictedUp ? .95 : .05, actualUp };
});
const audit = { schemaVersion: 1, origin: 'local_prospective_journal', localOnly: true, generatedAt: iso(now),
    summary: { modelVersion: MODEL_VERSION, variant: CALIBRATED_VARIANT, totalEvaluated: records.length, evaluationScope: 'prospective_current_model_only' },
    calibrationRecords: records, recentEvaluations: records.slice(-25) };
const artifact = { version: MODEL_VERSION, localOnly: true, forecasts: [{ horizons: [{ validation: { probabilityCalibration: { selectionProtocol: 'causal' } } }] }] };
assert(usableProteinAudit(audit, { artifact, now }));
for (const patch of [{ schemaVersion: null }, { origin: 'unknown' }, { generatedAt: '1970-01-01' },
    { generatedAt: '2027-01-01' }, { testOnly: true }, { localOnly: false }, { recentEvaluations: [{ symbol: 'SYNTHETIC' }] },
    { summary: { ...audit.summary, variant: null } }, { calibrationRecords: {} }, { recentEvaluations: [null] }]) {
    assert.equal(proteinProspectiveSummary(artifact, { now, audit: { ...audit, ...patch } }), null);
}
const fit = fitProspectiveCalibration({ audit, now, symbol: 'MX-EGG', horizonCode: '1w', unit: 'MXN/kg' });
assert(fit.applied && fit.validationBrierAfter < fit.validationBrierBefore * .98);
assert(fit.validationSamples >= 12 && fit.tuningSamples >= 12);
assert(shrink(.9, fit.weight) >= .5 && shrink(.1, fit.weight) <= .5);
const sparse = fitProspectiveCalibration({ audit: { ...audit, calibrationRecords: records.slice(0, 5) }, now, symbol: 'MX-EGG', horizonCode: '1w', unit: 'MXN/kg' });
assert.equal(sparse.applied, false);
assert.equal(sparse.status, 'insufficient_sample');
for (const patch of [{ symbol: 'EU-EGG' }, { horizonCode: '3m' }, { unit: 'EUR/kg' }]) {
    assert.equal(fitProspectiveCalibration({ audit, now, symbol: 'MX-EGG', horizonCode: '1w', unit: 'MXN/kg', ...patch }).samples, 0);
}
const future = records.map(r => ({ ...r, evaluatedOn: '2027-01-01' }));
assert.equal(fitProspectiveCalibration({ audit: { ...audit, calibrationRecords: future }, now, symbol: 'MX-EGG', horizonCode: '1w', unit: 'MXN/kg' }).applied, false);
const accurate = records.map(r => ({ ...r, probabilityUp: r.actualUp ? .95 : .05 }));
assert.equal(fitProspectiveCalibration({ audit: { ...audit, calibrationRecords: accurate }, now, symbol: 'MX-EGG', horizonCode: '1w', unit: 'MXN/kg' }).applied, false);
const dest = path.resolve(__dirname, '../backend/cache/protein-training-summary.json');
assert.throws(() => writeJsonAtomicSync(dest, { synthetic: true }), e => e.code === 'ML_TEST_WRITE_BLOCKED');

async function main() {
    await assert.rejects(writeJsonAtomic(dest, { synthetic: true }), e => e.code === 'ML_TEST_WRITE_BLOCKED');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ml-knowledge-repair-')), cacheFile = path.join(dir, 'index.json');
    const doc = { doc_key: 'corn', title: 'Maíz y soya para ración porcina', content: 'El costo del alimento depende del maíz y la pasta de soya.',
        source_kind: 'loopus_rule', domain: 'both', quality_score: 90, metadata: { visibility: 'public', approved_for_retrieval: true } };
    const vector = Array.from({ length: 768 }, (_, i) => i === 0 ? 1 : 0);
    let calls = 0;
    const provider = { embed: async () => { calls++; return vector; } };
    try {
        fs.writeFileSync(cacheFile, JSON.stringify({ docs: [{ ...doc, doc_key: 'retired' }, { ...doc, embedding: [NaN, 0] }] }));
        const result = await indexKnowledgeDocuments([doc], { provider, cacheFile, persistSupabase: false, replaceExisting: true });
        assert.equal(result.totalDocs, 1); assert.equal(result.embeddedCount, 1); assert.equal(calls, 1);
        await indexKnowledgeDocuments([doc], { provider, cacheFile, persistSupabase: false, replaceExisting: true });
        assert.equal(calls, 1, 'Un vector correcto se reutiliza.');
        const hit = await hybridSearch('ración porcina maíz y soya', { cacheFile, allowRemote: false, queryEmbedding: vector });
        assert.equal(hit.results[0].doc_key, 'corn');
        assert(hit.vectorMatches > 0);
        const invalid = await indexKnowledgeDocuments([{ ...doc, doc_key: 'invalid' }], { provider: { embed: async () => [1, 2] }, cacheFile, persistSupabase: false, replaceExisting: true });
        assert.equal(invalid.embeddingFailures, 1); assert.equal(invalid.embeddedCount, 0);
        const privateDoc = { ...doc, metadata: { ...doc.metadata, owner_id: 'another-user' } };
        await indexKnowledgeDocuments([privateDoc], { provider, cacheFile, persistSupabase: false, replaceExisting: true });
        assert.equal(calls, 1, 'Los documentos privados no se envían al proveedor.');
        const previousLocal = process.env.VALL_ML_LOCAL_ONLY;
        process.env.VALL_ML_LOCAL_ONLY = 'true';
        try {
            await assert.rejects(indexKnowledgeDocuments([doc], { cacheFile, generateEmbeddings: false, persistSupabase: true,
                requireRemote: true, client: { from() { throw Error('No debe usar el cliente compartido.'); } } }), e => e.code === 'KNOWLEDGE_REMOTE_UNAVAILABLE');
        } finally {
            if (previousLocal === undefined) delete process.env.VALL_ML_LOCAL_ONLY;
            else process.env.VALL_ML_LOCAL_ONLY = previousLocal;
        }
    } finally {
        assert(path.dirname(dir) === os.tmpdir() && path.basename(dir).startsWith('ml-knowledge-repair-'));
        fs.rmSync(dir, { recursive: true, force: true });
    }
    console.log(JSON.stringify({ passed: true, auditProvenance: true, testWriteIsolation: true, temporalCalibration: fit,
        sparseAndFutureAbstention: true, revokedKnowledgeRemoved: true, validEmbeddingsOnly: true, privateScopeBlocked: true }));
}
main().catch(e => { console.error(e); process.exitCode = 1; });
