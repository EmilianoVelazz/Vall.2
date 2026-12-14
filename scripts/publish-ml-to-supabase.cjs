'use strict';

// Flujo único de publicación ML -> Supabase -> Reindexación vectorial -> Validación BD.
// Uso:
//   npm run ml:publish:supabase              (publica el último corpus/pronóstico local)
//   npm run ml:publish:supabase -- --retrain (reentrena desde cero antes de publicar)
process.env.PROTEIN_ML_LOCAL_ONLY = 'false';
process.env.VALL_ML_LOCAL_ONLY = 'false';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { persistToDokploy, runProteinTrainingPipeline } = require('./train-protein-ml.cjs');
const { saveProteinMLArtifact } = require('../backend/ml/protein-ml-engine');
const { runDatabaseIntegrityCheck } = require('./check-database-integrity.cjs');

const ROOT = path.resolve(__dirname, '..');
const CORPUS_FILE = path.join(ROOT, 'backend/cache/protein-ml-training-corpus.json');
const FORECASTS_FILE = path.join(ROOT, 'backend/cache/protein-ml-forecasts.json');

function runNodeScript(relPath, args = []) {
    const res = spawnSync(process.execPath, ['--use-system-ca', path.join(ROOT, relPath), ...args], {
        cwd: ROOT,
        env: { ...process.env, PROTEIN_ML_LOCAL_ONLY: 'false', VALL_ML_LOCAL_ONLY: 'false' },
        stdio: 'inherit',
    });
    if (res.status !== 0) {
        throw new Error(`${relPath} terminó con código ${res.status}`);
    }
}

async function main() {
    const shouldRetrain = process.argv.includes('--retrain');
    const skipIndex = process.argv.includes('--skip-index');
    const skipCheck = process.argv.includes('--skip-check');

    let dbStats = null;
    if (shouldRetrain) {
        console.log('[1/3] Reentrenando motor ML de proteínas y persistiendo en Supabase...');
        const res = await runProteinTrainingPipeline({ seedOutOfTimeAudit: false });
        dbStats = res?.dbStats || null;
    } else {
        console.log('[1/3] Sincronizando último corpus y pronósticos locales hacia Supabase...');
        if (!fs.existsSync(CORPUS_FILE) || !fs.existsSync(FORECASTS_FILE)) {
            throw new Error('Faltan cachés locales de ML; ejecuta con --retrain para generarlos.');
        }
        const corpus = JSON.parse(fs.readFileSync(CORPUS_FILE, 'utf8'));
        const artifact = JSON.parse(fs.readFileSync(FORECASTS_FILE, 'utf8'));
        dbStats = await persistToDokploy(corpus.seriesCatalog || [], artifact);
        artifact.stats = artifact.stats || {};
        artifact.stats.dokployPersistence = dbStats;
        saveProteinMLArtifact(artifact);
    }
    console.log('[1/3] Persistencia Supabase:', JSON.stringify(dbStats));

    if (!skipIndex) {
        console.log('[2/3] Reindexando memoria vectorial en orion_knowledge_vectors...');
        runNodeScript('scripts/index-vector-knowledge.cjs');
        runNodeScript('scripts/check-vector-knowledge.cjs', ['--semantic']);
    }

    if (!skipCheck) {
        console.log('[3/3] Ejecutando auditoría integral de integridad en Supabase...');
        const report = await runDatabaseIntegrityCheck();
        console.log('[3/3] Integridad BD:', JSON.stringify(report.summary));
        if (!report.ok) {
            throw new Error(`check:db detectó ${report.failures.length} fallos.`);
        }
    }

    console.log('[ml:publish:supabase] Flujo completo finalizado con éxito.');
}

main().catch(err => {
    console.error('[ml:publish:supabase] Error:', err.message);
    process.exitCode = 1;
});
