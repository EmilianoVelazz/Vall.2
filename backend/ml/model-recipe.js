'use strict';
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
function trainingRecipeHash(family) {
    const names = family === 'protein'
        ? ['data-contract', 'protein-structural-forecaster', 'protein-ml-engine', 'protein-forecast-policy', 'probability-calibration', 'protein-prospective-calibration', 'adaptive-forecast', 'multivariate-forecast', 'autoregressive-forecast', 'validated-series']
        : ['data-contract', 'predictive-showcase', 'temporal-training', 'adaptive-forecast', 'multivariate-forecast', 'autoregressive-forecast', 'showcase-publication'];
    try { return crypto.createHash('sha256').update(names.map(name => name + '\n' + fs.readFileSync(path.join(__dirname, name + '.js'), 'utf8')).join('\n')).digest('hex'); }
    catch { return null; }
}
module.exports = { trainingRecipeHash };
