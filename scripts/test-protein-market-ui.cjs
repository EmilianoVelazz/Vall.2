'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const express = require('express');
const { chromium } = require('playwright');

async function main() {
    const firstSale = JSON.parse(await fs.readFile('backend/cache/sniim-first-sale.json', 'utf8')).data;
    const state = { stateCode: 'JAL', state: 'Jalisco', price: 35, date: '2025-03-01', cadence: 'daily', unit: 'MXN/kg' };
    firstSale.available = true;
    const date = offset => new Date(Date.now() - offset * 86400000).toISOString().slice(0, 10);
    firstSale.retrievedAt = new Date().toISOString();
    for (const product of ['pork', 'beef', 'chicken', 'egg']) {
        firstSale.prices[product] = {
            ...firstSale.prices[product],
            price: product === 'chicken' ? 35 : 40,
            date: date(2),
            cadence: 'daily',
            states: product === 'chicken' ? [state] : [],
        };
    }
    const month = offset => new Date(Date.now() - offset * 86400000).toISOString().slice(0, 7);

    const app = express();
    app.use('/api', (req, res) => {
        if (req.path === '/sniim/primer-mercado') return res.json(firstSale);
        if (req.path === '/gdelt') {
            return res.json({
                articles: [{
                    title: 'Pork producers report new market conditions',
                    domain: 'Agri Example',
                    seendate: '20261211T120000Z',
                    url: 'https://news.example/pork-market',
                    seentext: 'Reported source article for testing.',
                }],
            });
        }
        if (req.path === '/finnhub-news') {
            return res.json([{
                headline: 'Egg producers discuss regional supply',
                source: 'Agri Wire',
                datetime: Math.floor(Date.parse('2026-12-10T12:00:00Z') / 1000),
                url: 'https://news.example/egg-supply',
                summary: 'A separate source article for testing.',
            }]);
        }
        if (req.path === '/inegi/precios-carne') {
            return res.json({ precios: { pollo: { periodo: month(35).replace('-', '/') }, cerdo: { periodo: month(35) } } });
        }
        if (req.path === '/bls/meat-prices') {
            return res.json({ prices: { chicken: { periodo: month(35) }, eggs: {} } });
        }
        if (req.path === '/woah/alerts') {
            return res.json({ alerts: [{ date: date(1) }] });
        }
        if (req.path === '/commodity') {
            return res.json({ data: [{ date: date(2), value: '101' }, { date: date(32), value: '99' }] });
        }
        if (req.path === '/sniim/historico') {
            return res.json({
                available: true,
                days: 90,
                stateCode: req.query.state,
                series: [{
                    key: 'ui-history',
                    identity: { productId: 'poultry', market: 'Mercado de prueba', category: 'Mayoreo', unit: 'MXN/kg', frequency: 'daily' },
                    points: [{ date: date(10), value: 42 }, { date: date(1), value: 44 }],
                    possibleGaps: [{ from: date(10), to: date(1), missingDays: 8 }],
                }],
                coverage: {
                    cataloguedMarkets: 1,
                    marketsWithRecentPoints: 1,
                    marketsWithoutRecentPoints: 0,
                    observations: 2,
                    possibleGapCount: 1,
                    byProduct: { poultry: { cataloguedMarkets: 1, marketsWithRecentPoints: 1, marketsWithoutRecentPoints: 0, observations: 2, possibleGapCount: 1 } },
                },
            });
        }
        return res.json({ success: true, data: [], articles: [] });
    });
    app.use(express.static(path.resolve('.'), { index: false }));
    app.use(express.static(path.resolve('dist')));
    app.use((req, res) => res.sendFile(path.resolve('dist/index.html')));
    const server = await new Promise(resolve => {
        const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
    });
    let browser;
    try {
        browser = await chromium.launch({ headless: true });
        const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        const origin = `http://127.0.0.1:${server.address().port}`;
        await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
        await page.goto(`${origin}/mercado-proteinas`);
        await page.getByLabel('Filtrar cotizaciones físicas por entidad').selectOption(state.stateCode);
        await page.locator('.mp-freshness.stale').waitFor();
        await page.getByRole('img', { name: /Histórico de Pollo en Mercado de prueba/ }).waitFor();
        const porkTitle = page.getByRole('link', { name: 'Pork producers report new market conditions' });
        await porkTitle.waitFor();
        assert.equal(await porkTitle.getAttribute('href'), 'https://news.example/pork-market');
        assert.match(await page.locator('.mp-news-card').filter({ has: porkTitle }).locator('.mp-nc-date').textContent(), /2026/);
        const eggCard = page.locator('.mp-news-card').filter({ hasText: 'Egg producers discuss regional supply' });
        await eggCard.getByText('Agri Wire').waitFor();
        assert.equal(await page.getByText('Impacto no evaluado').count(), 4);
        assert.equal(await page.getByText('CRÍTICO').count(), 0, 'News impact labels must not imply a static species-based assessment.');
        const sourceList = page.locator('.mp-sources-list');
        await sourceList.getByText(/Lean Hogs:.*hace 2 días/).waitFor();
        await sourceList.locator('.mp-source-row').filter({ hasText: 'INEGI · BIE' }).getByText(/pollo.*hace/i).waitFor();
        await sourceList.getByText(/Alerta más reciente:.*hace 1 días?/).waitFor();
        await sourceList.getByText(/eggs: La fuente no publica fecha de corte/).waitFor();
        assert.equal(await page.locator('.mp-history-line').count(), 0, 'A suspected gap should break the chart line instead of connecting observations.');
        assert.equal(await page.locator('.mp-history-point').count(), 2);
        await page.getByText(/1 de 1 mercados con observaciones/).waitFor();
        await page.getByText(/intervalo\(s\) posiblemente faltante\(s\)/).waitFor();
        await page.setViewportSize({ width: 390, height: 844 });
        assert(await page.evaluate(() => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth + 1), 'The market page should fit on mobile.');
        assert.deepEqual(errors, []);
        console.log('Protein market UI: article metadata, impact labels, stale-price warning, history chart and mobile layout verified.');
    } finally {
        await browser?.close();
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
    }
}

main().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
