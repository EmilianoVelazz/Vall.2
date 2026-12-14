'use strict';
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict'), express = require('express');
const { chromium } = require('playwright');
const { loadMlOperations } = require('../backend/ml/ml-health');
async function main() {
    const out = path.resolve(__dirname, '../output/ml-laboratory-' + new Date().toISOString().slice(0, 10).replace(/-/g, ''));
    fs.mkdirSync(out, { recursive: true });
    const esbuild = require(require.resolve('esbuild', { paths: [path.resolve('frontend')] }));
    await esbuild.build({ stdin: { contents: `import React from 'react';import{createRoot}from'react-dom/client';import AdminLoopus from './frontend/src/components/AdminLoopus.jsx';createRoot(document.getElementById('root')).render(React.createElement(AdminLoopus));`, resolveDir: process.cwd(), loader: 'jsx' },
        bundle: true, platform: 'browser', outfile: path.join(out, 'ui-test.js'), jsx: 'automatic', nodePaths: [path.resolve('frontend/node_modules')], logLevel: 'silent' });
    const fixture = { success: true, ...loadMlOperations() }, requests = [], errors = [];
    fixture.laboratory.localActionsEnabled = true; // Simulate local mode only in this isolated API fixture.
    let failNext = false, reviews = 0;
    const app = express(); app.use(express.json());
    app.get('/', (_req, res) => res.type('html').send('<!doctype html><html lang="es"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/ui-test.css"><style>*{box-sizing:border-box}body{margin:0;padding:24px;background:#0d1725;color:#e0ebfa;font-family:Arial,sans-serif}button{font-family:inherit}</style><div id="root"></div><script src="/ui-test.js"></script></html>'));
    for (const ext of ['js', 'css']) app.get('/ui-test.' + ext, (_req, res) => res.sendFile(path.join(out, 'ui-test.' + ext), { dotfiles: 'allow' }));
    app.use('/api', (req, res) => {
        requests.push({ method: req.method, path: req.path });
        if (req.path === '/admin/ml-operations') {
            if (failNext) { failNext = false; return res.status(503).json({ success: false, error: 'Prueba de recuperación: datos temporalmente no disponibles.' }); }
            return res.json(fixture);
        }
        if (req.path === '/admin/ml-lab/review' && req.method === 'POST') { reviews++; return res.json(fixture); }
        res.status(404).json({ success: false });
    });
    const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    const browser = await chromium.launch({ headless: true });
    try {
        const page = await browser.newPage({ viewport: { width: 1440, height: 1050 } });
        page.on('pageerror', e => errors.push(e.message));
        await page.goto('http://127.0.0.1:' + server.address().port);
        await page.getByRole('heading', { name: 'Modelos y datos, bajo observación.' }).waitFor();
        assert(await page.getByText('Conocimiento de ORION', { exact: true }).isVisible());
        assert(!requests.some(r => /profiles|proposals|intelligence/.test(r.path)), 'El panel no debe consultar perfiles ni información de aprendizaje privado.');
        await page.screenshot({ path: path.join(out, 'health-desktop.png') });
        await page.getByRole('tab', { name: 'Laboratorio ML', exact: true }).click();
        await page.getByRole('heading', { name: 'Las mejoras se demuestran con resultados.' }).waitFor();
        assert(await page.getByRole('button', { name: 'Activar candidato local', exact: true }).isDisabled());
        assert(await page.getByRole('columnheader', { name: 'Último precio', exact: true }).isVisible());
        await page.getByRole('button', { name: 'Evaluar datos disponibles' }).click();
        await page.getByText('Datos revisados. Se conservaron los pronósticos originales.').waitFor();
        assert.equal(reviews, 1);
        await page.getByRole('button', { name: 'Finanzas y materias primas', exact: true }).click();
        assert.equal(await page.getByRole('button', { name: 'Finanzas y materias primas', exact: true }).getAttribute('aria-pressed'), 'true');
        await page.setViewportSize({ width: 390, height: 844 });
        assert(await page.evaluate(() => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth + 1), 'La página no debe desbordar horizontalmente en móvil.');
        await page.screenshot({ path: path.join(out, 'laboratory-mobile.png'), fullPage: true });
        failNext = true;
        await page.getByRole('button', { name: 'Actualizar panel' }).click();
        await page.getByRole('alert').filter({ hasText: 'Prueba de recuperación' }).waitFor();
        await page.getByRole('button', { name: 'Reintentar', exact: true }).click();
        await page.getByRole('heading', { name: 'Las mejoras se demuestran con resultados.' }).waitFor();
        fixture.laboratory.localActionsEnabled = false;
        await page.getByRole('button', { name: 'Actualizar panel' }).click();
        await page.getByText('Panel de consulta.', { exact: false }).waitFor();
        assert(await page.getByRole('button', { name: 'Evaluar datos disponibles' }).isDisabled());
        assert.deepEqual(errors, []);
        const report = { passed: true, desktop: '1440×1050', mobile: '390×844', noHorizontalOverflow: true,
            noPrivateProfileRequests: true, promotionDisabledWithoutEvidence: true, readonlyActionsDisabled: true,
            failedRequestRecovery: true, reviewedOnce: reviews === 1, browserErrors: errors, requests };
        fs.writeFileSync(path.join(out, 'ui-results.json'), JSON.stringify(report, null, 2)); console.log(JSON.stringify(report));
    } finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }
}
main().catch(e => { console.error(e); process.exitCode = 1; });
