'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
async function main() {
    const esbuild = require(require.resolve('esbuild', { paths: [path.resolve('frontend')] }));
    const contents = `import React from './frontend/node_modules/react/index.js';
import {renderToStaticMarkup} from './frontend/node_modules/react-dom/server.node.js';
import {ReportReader} from './frontend/src/components/ReportReaderView.jsx';
import assert from 'node:assert/strict';
const report={key:'fixture',title:'Validación ML',sections:[],tables:[],visuals:[],mlOutlook:{title:'Señales ML',scopeNote:'Validación histórica separada del desempeño observado.',forecasts:[{symbol:'MX-EGG',label:'Huevo',horizonCode:'1w',targetDate:'2026-12-09',lastValue:40,projectedValue:41,changePct:2.5,unit:'MXN/kg'}],prospectiveSummary:{modelVersion:'fixture-v8',origin:'local_prospective_journal',checkedAt:'2026-12-03T12:00:00Z',evaluated:4,directionalEvaluations:2,directionalHitRatePct:50,baselineImprovementPct:-36.466,conformal80CoveragePct:75,note:'Muestra pequeña; no todas las series tienen resultados.'}}};
const html=renderToStaticMarkup(React.createElement(ReportReader,{report}));
for(const expected of ['Desempeño observado de ML','Pronósticos evaluados','Resultados con dirección evaluable','-36.466%','50%','Seguimiento local','referencia simple','fixture-v8'])assert(html.includes(expected),expected);
assert(!html.includes('+-36.466'));
const empty=renderToStaticMarkup(React.createElement(ReportReader,{report:{...report,mlOutlook:{...report.mlOutlook,prospectiveSummary:{...report.mlOutlook.prospectiveSummary,evaluated:0,directionalEvaluations:0,directionalHitRatePct:null,baselineImprovementPct:null,conformal80CoveragePct:null}}}}));
assert(empty.includes('Desempeño observado de ML'));assert(!empty.includes('NaN'));
console.log('Lector React ML: muestra, versión, seguimiento local, ausencia de métricas y resultado negativo visibles correctamente.');`;
    const built = await esbuild.build({ stdin: { contents, resolveDir: process.cwd(), loader: 'jsx' }, bundle: true, platform: 'node', format: 'cjs', jsx: 'automatic', nodePaths: [path.resolve('frontend/node_modules')], loader: { '.css': 'empty' }, write: false, logLevel: 'silent' });
    const output = path.resolve('output/ml-validation-20261203/prospective-render.cjs');
    await fs.mkdir(path.dirname(output), { recursive: true }); await fs.writeFile(output, built.outputFiles[0].contents); require(output);
}
main().catch(error => { console.error(error); process.exitCode = 1; });
