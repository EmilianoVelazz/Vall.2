'use strict';

const { canonicalPhysicalIdentity, physicalSeriesKey, priceIdentity, journal } = require('./forecast-journal');
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_OBSERVATIONS_PER_BATCH = 128;
const PRODUCT_IDS = Object.freeze({ pollo: 'poultry', huevo: 'eggs' });

function captureIdentity(series) {
    return canonicalPhysicalIdentity({
        productId: PRODUCT_IDS[series.species],
        countryCode: series.countryCode || series.region,
        stateCode: series.stateCode || null,
        market: String(series.market || series.country || series.symbol).slice(0, 120),
        category: String(series.category || series.label).slice(0, 140),
        priceBasis: series.priceBasis || 'wholesale',
        unit: series.unit || '',
        currency: series.currency || '',
        frequency: series.cadence === 'daily' ? 'daily' : 'weekly',
        source: String(series.source || '').slice(0, 120),
        sourceEndpoint: String(series.url || '').slice(0, 220),
    });
}

function latestPoint(points) {
    return points.reduce((latest, point) => point?.date > (latest?.date || '') ? point : latest, null);
}

function resolveStore() {
    if (process.env.PROTEIN_ML_LOCAL_ONLY === 'true'
        || process.env.VALL_ML_LOCAL_ONLY === 'true'
        || process.env.ORION_FORECAST_STORAGE === 'local') {
        return journal;
    }
    if (!(process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL) || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
        throw Error('La captura SNIIM compartida requiere SUPABASE_URL y SUPABASE_SERVICE_ROLE_KEY.');
    }
    return require('./physical-price-store').createPhysicalPriceStore();
}

async function captureMexicoSniimPrices({
    fetchHistory,
    refreshToday,
    store,
    now = Date.now(),
} = {}) {
    const trainer = !fetchHistory || !refreshToday ? require('../../scripts/train-protein-ml.cjs') : null;
    const loadHistory = fetchHistory || trainer.fetchMexicoSniimHistory;
    const refreshSourceDate = refreshToday || trainer.refreshToday;
    const targetStore = store || resolveStore();
    const today = refreshSourceDate(now);
    let failedRequests = 0;
    const history = await loadHistory({
        monthsBack: 2,
        maxPlazasPerSpecies: 128,
        minObservations: 1,
        onRequestFailure: () => { failedRequests += 1; },
    });
    const recordsByKey = new Map();
    let excludedRangeSeries = 0;
    let rejectedSeries = 0;

    for (const series of Array.isArray(history) ? history : []) {
        if (['cerdo', 'res'].includes(series?.species)) {
            if (series.points?.length) excludedRangeSeries += 1;
            continue;
        }
        if (!['pollo', 'huevo'].includes(series?.species) || series.countryCode !== 'MX'
            || !/^SNIIM\b/i.test(String(series.source || ''))) continue;

        const point = latestPoint(Array.isArray(series.points) ? series.points : []);
        if (!point || !/^\d{4}-\d{2}-\d{2}$/.test(String(point.date || ''))
            || point.date > today || !Number.isFinite(point.value) || point.value <= 0) {
            rejectedSeries += 1;
            continue;
        }

        const identity = captureIdentity(series);
        const record = {
            ...identity,
            date: point.date,
            value: point.value,
            verified: true,
            priceType: 'reported_price',
            url: identity.sourceEndpoint,
        };
        const validatedIdentity = priceIdentity(record);
        if (!validatedIdentity || !['poultry', 'eggs'].includes(validatedIdentity.productId)) {
            rejectedSeries += 1;
            continue;
        }
        const key = physicalSeriesKey(validatedIdentity);
        recordsByKey.set(key, record);
    }

    const records = [...recordsByKey.values()];
    let persistedSeries = 0;
    for (let index = 0; index < records.length; index += MAX_OBSERVATIONS_PER_BATCH) {
        persistedSeries += await targetStore.observe(records.slice(index, index + MAX_OBSERVATIONS_PER_BATCH));
    }

    return {
        status: failedRequests || rejectedSeries || excludedRangeSeries ? 'partial' : records.length ? 'ready' : 'no_data',
        checkedAt: new Date(now).toISOString(),
        recordsConsidered: records.length,
        persistedSeries,
        excludedRangeSeries,
        rejectedSeries,
        failedRequests,
        storageBackend: targetStore.backend || 'injected',
    };
}

function startProteinSniimCapture(options = {}) {
    let running = null;
    const run = () => {
        if (running) return running;
        running = captureMexicoSniimPrices(options)
            .then(result => {
                console.info('[protein-sniim-capture]', JSON.stringify(result));
                return result;
            })
            .catch(error => {
                console.warn('[protein-sniim-capture] Captura fallida:', error.message);
                return null;
            })
            .finally(() => { running = null; });
        return running;
    };
    const startup = setTimeout(run, 15_000);
    const daily = setInterval(run, DAY_MS);
    startup.unref?.();
    daily.unref?.();
    return {
        stop() {
            clearTimeout(startup);
            clearInterval(daily);
        },
        run,
    };
}

module.exports = { captureMexicoSniimPrices, startProteinSniimCapture };
