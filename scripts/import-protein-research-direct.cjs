'use strict';

// Sincroniza los resultados del ciclo de investigación de proteínas hacia
// Supabase (vía REST service_role o conexión PostgreSQL directa si existe).
// Las propuestas permanecen en revisión humana (pending_human_review).
require('dotenv').config({ path: require('path').resolve(__dirname, '../backend/.env'), quiet: true });
require('dotenv').config({ path: require('path').resolve(__dirname, '../.env.local'), quiet: true });
require('../backend/lib/tls-trust').configureSystemTrust();

const fs = require('fs');
const path = require('path');
const {
    persistProteinTrainingRun,
    persistProteinSnapshots,
    persistProteinProposals,
} = require('../backend/ai/ml-persistence');

const CACHE_DIR = path.resolve(__dirname, '../backend/cache');
const read = (file, fallback) => {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch { return fallback; }
};

async function main() {
    const summary = read(path.join(CACHE_DIR, 'protein-training-summary.json'), null);
    if (!summary?.training_run_id) {
        throw new Error('No existe un resumen válido del entrenamiento de proteínas.');
    }
    const allSnapshots = read(path.join(CACHE_DIR, 'protein-source-snapshots.json'), []);
    const allProposals = read(path.join(CACHE_DIR, 'protein-research-proposals.json'), []);
    const snapshots = allSnapshots.filter(item => item.training_run_id === summary.training_run_id);
    const proposals = allProposals.filter(item => item.training_run_id === summary.training_run_id);

    const runSaved = await persistProteinTrainingRun(summary);
    const snapshotsSynced = await persistProteinSnapshots(snapshots, summary.training_run_id);
    const proposalsSynced = await persistProteinProposals(proposals, summary.training_run_id);

    console.log(JSON.stringify({
        ok: Boolean(runSaved),
        trainingRunId: summary.training_run_id,
        synced: {
            snapshots: snapshotsSynced,
            proposals: proposalsSynced,
        },
        totalsInCache: {
            snapshots: allSnapshots.length,
            proposals: allProposals.length,
        },
    }));
}

if (require.main === module) {
    main().catch(error => {
        console.error('[Protein-Persistence] Error:', error.message);
        process.exitCode = 1;
    });
}

module.exports = { main };
