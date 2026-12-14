'use strict';
process.env.VALL_ML_LOCAL_ONLY = 'true'; process.env.PROTEIN_ML_LOCAL_ONLY = 'true';
process.env.RUN_BACKGROUND_JOBS = 'false'; process.env.VALL_REPORT_EMAIL_AUTOMATION_ENABLED = 'false';
const fs = require('node:fs'), path = require('node:path');
const { mlOperationsStore: store } = require('../backend/ml/ml-operations-store');
const { loadMlOperations } = require('../backend/ml/ml-health');
const arg = key => process.argv.find(s => s.startsWith('--' + key + '='))?.slice(key.length + 3);
try {
    const action = process.argv[2] || 'status';
    if (action === 'review') store.review();
    else if (action === 'register') {
        const file = path.resolve(arg('file') || ''), root = path.resolve(__dirname, '..');
        if (![path.join(root, 'output') + path.sep, path.join(root, 'backend/cache') + path.sep].some(p => file.startsWith(p)) || fs.statSync(file).size > 16 * 1024 * 1024) throw Error('Selecciona un artefacto local válido dentro de output/ o backend/cache/.');
        store.registerCandidate(arg('family'), JSON.parse(fs.readFileSync(file, 'utf8')));
    } else if (['activate', 'rollback'].includes(action)) store.swap({ family: arg('family'), expectedRevision: arg('revision'), rollback: action === 'rollback' });
    else if (action !== 'status') throw Error('Acción no disponible.');
    const result = loadMlOperations();
    const out = path.resolve(__dirname, '../output/ml-laboratory-' + new Date().toISOString().slice(0, 10).replace(/-/g, ''));
    fs.mkdirSync(out, { recursive: true }); fs.writeFileSync(path.join(out, 'operations.json'), JSON.stringify(result, null, 2));
    console.log(JSON.stringify({ action, health: result.health.status, families: result.laboratory.families.map(f => ({ family: f.family, recorded: f.recorded, pairs: f.pairs, pending: f.pending, candidate: Boolean(f.candidate), promotion: f.promotion })), file: path.join(out, 'operations.json') }));
} catch (error) { console.error(error.code || error.message); process.exitCode = 1; }
