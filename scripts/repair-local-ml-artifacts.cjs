'use strict';
const fs = require('node:fs'), path = require('node:path');
const { writeJsonAtomicSync } = require('../backend/lib/atomic-json');
function isResearchFixture(row) {
    return /^protein-1970-/.test(row?.training_run_id || '') || row?.synthetic === true || row?.testOnly === true;
}
function main() {
    const root = path.resolve(__dirname, '..'), folder = path.join(root, 'output/ml-improvements-' + new Date().toISOString().slice(0, 10).replace(/-/g, ''), 'quarantine');
    fs.mkdirSync(folder, { recursive: true });
    const result = { localOnly: true, applied: process.argv.includes('--apply'), checkedAt: new Date().toISOString(), artifacts: [] };
    for (const name of ['protein-training-summary.json', 'protein-research-proposals.json', 'protein-source-snapshots.json']) {
        const file = path.join(root, 'backend/cache', name);
        if (!fs.existsSync(file)) continue;
        const value = JSON.parse(fs.readFileSync(file, 'utf8'));
        const removed = Array.isArray(value) ? value.filter(isResearchFixture).length : Number(isResearchFixture(value));
        if (!removed) continue;
        if (result.applied) {
            const backup = path.join(folder, name);
            if (!fs.existsSync(backup)) fs.copyFileSync(file, backup);
            writeJsonAtomicSync(file, Array.isArray(value) ? value.filter(row => !isResearchFixture(row)) : {
                status: 'not_verified', localOnly: true, checkedAt: result.checkedAt,
                notice: 'Se aisló un resumen sintético. No existe una ejecución real verificable de investigación en este archivo; esto es independiente del entrenamiento predictivo.',
            });
        }
        result.artifacts.push({ name, removedFixtureRows: removed });
    }
    writeJsonAtomicSync(path.join(folder, '../repair-result.json'), result);
    console.log(JSON.stringify(result));
}
if (require.main === module) main();
module.exports = { isResearchFixture };
