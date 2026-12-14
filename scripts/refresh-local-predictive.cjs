'use strict';
process.env.PROTEIN_ML_LOCAL_ONLY = 'true';
process.env.VALL_ML_LOCAL_ONLY = 'true';
process.env.RUN_BACKGROUND_JOBS = 'false';
process.env.VALL_REPORT_EMAIL_AUTOMATION_ENABLED = 'false';
const fs = require('node:fs'), path = require('node:path');
require('dotenv').config({ path: path.resolve(__dirname, '../backend/.env'), quiet: true });
require('../backend/lib/tls-trust').configureSystemTrust();
const { buildPredictiveShowcase, loadCachedPredictiveShowcase } = require('../backend/ml/predictive-showcase');
const { publishableShowcase } = require('../backend/ml/showcase-publication');
const { writeJsonAtomicSync } = require('../backend/lib/atomic-json');
async function main() {
    const folder = path.resolve(__dirname, '../output/ml-improvements-' + new Date().toISOString().slice(0, 10).replace(/-/g, ''));
    fs.mkdirSync(folder, { recursive: true });
    const before = loadCachedPredictiveShowcase();
    const candidate = await buildPredictiveShowcase({ offlineOnly: false, persistSupabase: false, persistCache: false });
    writeJsonAtomicSync(path.join(folder, 'general-candidate.json'), candidate);
    const checked = publishableShowcase(candidate);
    if (!checked.summary.eligibleModelsCount || checked.assets.length < (before?.assets.length || 0)) {
        throw Error('El candidato no conserva la cobertura; se mantiene el modelo local anterior.');
    }
    require('../backend/ml/ml-operations-store').mlOperationsStore.registerCandidate('general', candidate);
    const result = { localOnly: true, staged: true, generatedAt: candidate.generatedAt, before: before?.summary, after: checked.summary,
        notice: 'Validación histórica y actualización de datos; no demuestra mejora prospectiva.' };
    writeJsonAtomicSync(path.join(folder, 'general-comparison.json'), result);
    console.log(JSON.stringify(result));
}
main().catch(e => { console.error(e.code || e.message); process.exitCode = 1; });
