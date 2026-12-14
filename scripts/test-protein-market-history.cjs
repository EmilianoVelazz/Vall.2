'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const express = require('express');

async function main() {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'vall-protein-history-'));
    process.env.ORION_FORECAST_DIRECTORY = directory;
    process.env.ORION_FORECAST_STORAGE = 'local';
    process.env.PROTEIN_ML_LOCAL_ONLY = 'true';
    process.env.VALL_REPORT_STORAGE_LOCAL_ONLY = 'true';
    const config = require('../backend/lib/config');
    config.CACHE_DIR = directory;
    const { journal } = require('../backend/ml/forecast-journal');
    const date = offset => new Date(Date.now() - offset * 86400000).toISOString().slice(0, 10);
    const localSeries = {
        symbol: 'MX-SNIIM-POLLO-JAL-TEST',
        species: 'pollo',
        region: 'MX',
        countryCode: 'MX',
        stateCode: 'JAL',
        market: 'Guadalajara',
        category: 'Mayoreo',
        unit: 'MXN/kg',
        cadence: 'daily',
        source: 'SNIIM · Secretaría de Economía México',
        priceType: 'reported_price',
        points: [{ date: date(10), value: 42 }, { date: date(3), value: 44 }],
    };
    await fs.writeFile(path.join(directory, 'protein-ml-training-corpus.json'), JSON.stringify({
        seriesCatalog: [
            localSeries,
            { ...localSeries, symbol: 'old-series', market: 'Mercado antiguo', points: [{ date: date(140), value: 38 }] },
            { ...localSeries, symbol: 'range-proxy', priceType: 'reported_range' },
            { ...localSeries, symbol: 'other-state', stateCode: 'NLE' },
        ],
    }));
    const app = express();
    app.use('/api', require('../backend/routes/market').router);
    const server = await new Promise(resolve => {
        const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
    });

    try {
        const record = (overrides = {}) => ({
            productId: 'poultry',
            countryCode: 'MX',
            stateCode: 'JAL',
            market: 'Guadalajara',
            category: 'Mayoreo',
            priceBasis: 'wholesale',
            currency: 'MXN',
            unit: 'MXN/kg',
            frequency: 'daily',
            source: 'SNIIM',
            url: 'https://www.economia-sniim.gob.mx/nuevo/',
            verified: true,
            ...overrides,
        });
        await journal.observe([
            { ...record(), date: date(10), value: 42 },
            { ...record(), date: date(3), value: 44 },
            { ...record({ stateCode: 'NLE' }), date: date(2), value: 50 },
            { ...record({ productId: 'eggs', priceType: 'reported_range' }), date: date(1), value: 35 },
        ]);

        const origin = `http://127.0.0.1:${server.address().port}`;
        const response = await fetch(`${origin}/api/sniim/historico?species=pollo&state=JAL&days=30`);
        assert.equal(response.status, 200);
        const history = await response.json();
        assert.equal(history.available, true);
        assert.equal(history.series.length, 1);
        assert.equal(history.series[0].points.length, 2);
        assert.deepEqual(history.series[0].points.map(point => point.value), [42, 44]);
        assert.equal(history.coverage.cataloguedMarkets, 2, 'Range proxies must not count as point-price market coverage.');
        assert.equal(history.coverage.marketsWithRecentPoints, 1);
        assert.equal(history.coverage.marketsWithoutRecentPoints, 1);
        assert.equal(history.coverage.possibleGapCount, 1);

        process.env.PROTEIN_ML_LOCAL_ONLY = 'false';
        process.env.VALL_REPORT_STORAGE_LOCAL_ONLY = 'false';
        const storedResponse = await fetch(`${origin}/api/sniim/historico?species=pollo&state=JAL&days=30`);
        const storedHistory = await storedResponse.json();
        assert.equal(storedHistory.series.length, 1);
        assert.deepEqual(storedHistory.series[0].points.map(point => point.value), [42, 44]);
        assert.equal(storedHistory.coverage.possibleGapCount, 1);

        const noState = await fetch(`${origin}/api/sniim/historico?species=all&days=90`);
        assert.equal((await noState.json()).reason, 'select_state');
        const invalid = await fetch(`${origin}/api/sniim/historico?species=pollo&state=JAL&days=365`);
        assert.equal(invalid.status, 400);
        console.log('SNIIM history: state/product filters, exact-point history, missing state and invalid period verified.');
    } finally {
        await new Promise(resolve => server.close(resolve));
        await fs.rm(directory, { recursive: true, force: true });
    }
}

main().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
