'use strict';

const assert = require('node:assert/strict');
const { captureMexicoSniimPrices } = require('../backend/ml/protein-sniim-capture');
const { physicalSeriesKey, priceIdentity } = require('../backend/ml/forecast-journal');
const { loadCachedProteinML } = require('../backend/ml/protein-ml-engine');
const { parseSniimAllRows } = require('./train-protein-ml.cjs');

const baseSeries = {
    countryCode: 'MX',
    region: 'MX',
    market: 'Guadalajara, Jalisco',
    unit: 'MXN/kg',
    currency: 'MXN',
    source: 'SNIIM · Secretaría de Economía México',
    url: 'https://www.economia-sniim.gob.mx/SNIIM-Pecuarios-Nacionales/e_Ent.asp',
};

async function main() {
    const rangeRows = parseSniimAllRows(
        '<table><tr><td>Ags. : Frigorífico</td></tr><tr><td>11/12/2026</td><td>Supremo</td><td>1</td><td>70</td><td>80</td><td>1</td><td>2</td></tr></table>',
        'pork',
    );
    assert.equal(rangeRows.length, 1);
    assert.equal(rangeRows[0].priceType, 'reported_range');
    assert.equal(rangeRows[0].rangeMin, 70);
    assert.equal(rangeRows[0].rangeMax, 80);
    assert.equal(rangeRows[0].value, 75, 'El centro solo se conserva como proxy interno explícitamente marcado');

    const stored = [];
    const series = [
        {
            ...baseSeries,
            species: 'pollo',
            stateCode: 'JAL',
            category: 'Pollo entero · Blanco · origen Nacional',
            priceBasis: 'whole',
            cadence: 'daily',
            points: [{ date: '2026-10-10', value: 42.5 }],
        },
        {
            ...baseSeries,
            species: 'huevo',
            stateCode: 'JAL',
            category: 'Huevo blanco · mayoreo',
            priceBasis: 'wholesale',
            cadence: 'weekly',
            url: 'https://www.economia-sniim.gob.mx/SNIIM-Pecuarios-Nacionales/e_Hue.asp',
            points: [{ date: '2026-10-11', value: 38 }],
        },
        {
            ...baseSeries,
            species: 'cerdo',
            stateCode: 'JAL',
            category: 'Canal de cerdo · Suprema',
            cadence: 'daily',
            points: [{ date: '2026-10-10', value: 75 }],
        },
    ];
    const result = await captureMexicoSniimPrices({
        now: Date.parse('2026-10-12T12:00:00Z'),
        refreshToday: () => '2026-10-12',
        fetchHistory: async options => {
            options.onRequestFailure({ species: 'cerdo', error: Error('fixture') });
            return series;
        },
        store: {
            backend: 'fixture',
            async observe(batch) {
                stored.push(...batch);
                return batch.length;
            },
        },
    });

    assert.equal(result.status, 'partial');
    assert.equal(result.recordsConsidered, 2);
    assert.equal(result.persistedSeries, 2);
    assert.equal(result.excludedRangeSeries, 1, 'No guardar el punto medio de los rangos de cerdo/res');
    assert.equal(result.failedRequests, 1);
    assert.deepEqual(stored.map(record => record.productId).sort(), ['eggs', 'poultry']);
    assert(stored.every(record => record.priceType === 'reported_price' && record.verified));
    assert.equal(stored.find(record => record.productId === 'poultry').value, 42.5);
    assert.equal(stored.find(record => record.productId === 'eggs').date, '2026-10-11');

    const expectedKey = physicalSeriesKey({
        productId: 'poultry',
        countryCode: 'MX',
        stateCode: 'JAL',
        market: 'Guadalajara, Jalisco',
        category: 'Pollo entero · Blanco · origen Nacional',
        priceBasis: 'whole',
        unit: 'MXN/kg',
        currency: 'MXN',
        frequency: 'daily',
        source: 'SNIIM · Secretaría de Economía México',
        sourceEndpoint: 'https://www.economia-sniim.gob.mx/SNIIM-Pecuarios-Nacionales/e_Ent.asp',
    });
    assert.equal(physicalSeriesKey(stored.find(record => record.productId === 'poultry')), expectedKey,
        'La captura debe coincidir con la identidad persistida por el entrenamiento');
    assert.equal(priceIdentity({ ...stored[0], priceType: 'reported_range' }), null,
        'La identidad de una cotización de rango no es elegible para almacenamiento como precio puntual');
    const artifact = loadCachedProteinML();
    if (artifact) {
        assert(artifact.forecasts.filter(item => /^MX-SNIIM-(?:CERDO|RES)-/i.test(item.symbol))
            .every(item => item.priceType === 'reported_range'),
        'Los artefactos antiguos deben identificar SNIIM cerdo/res como rangos, no precios puntuales');
    }
    console.log('SNIIM capture: verified point prices, range exclusion, failure reporting and canonical identity OK');
}

main().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
