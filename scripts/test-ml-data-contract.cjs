'use strict';

const assert = require('node:assert/strict');
const {
    FLAT_DEADBAND_PCT,
    normalizeUnitCode,
    convertToMxnKg,
    classifyDirection,
    canonicalSeriesId,
    matchObservationForTarget,
    validateSeriesWithReport,
    getReleaseLagDays,
    effectiveAvailableDate,
} = require('../backend/ml/data-contract');
const { alignMultivariateSeries } = require('../backend/ml/multivariate-forecast');
const { scaleAttribution } = require('../backend/ml/probability-calibration');
const { classifyProteinEvent } = require('../backend/ml/protein-nlp-events');

// 1. Catálogo cerrado de unidades y conversión determinista a MXN/kg
assert.equal(normalizeUnitCode('USD/dozen'), 'USD_DOZEN');
assert.equal(normalizeUnitCode('USD/docena'), 'USD_DOZEN');
assert.equal(normalizeUnitCode('USD/cwt'), 'USD_CWT');
assert.equal(normalizeUnitCode('USD/100 lb'), 'USD_CWT');
assert.equal(normalizeUnitCode('US¢/lb'), 'US_CENTS_LB');
assert.equal(normalizeUnitCode('EUR/100 kg'), 'EUR_100KG');
assert.equal(normalizeUnitCode('BRL/arroba'), 'BRL_ARROBA');
assert.equal(normalizeUnitCode('MXN/kg'), 'MXN_KG');

const fx = { USDMXN: 20, USDBRL: 5, EURUSD: 1.1 };
assert.equal(convertToMxnKg({ value: 55.5, unit: 'MXN/kg', fxRates: fx }), 55.5);
assert.equal(convertToMxnKg({ value: 3.6, unit: 'USD/dozen', fxRates: fx }), 100);
assert.equal(convertToMxnKg({ value: 100, unit: 'USD/cwt', fxRates: fx }), Number(((100 / 45.359237) * 20).toFixed(4)));
assert.equal(convertToMxnKg({ value: 220, unit: 'EUR/100 kg', fxRates: fx }), Number(((220 / 100) * 1.1 * 20).toFixed(4)));
assert.equal(convertToMxnKg({ value: 300, unit: 'BRL/arroba', fxRates: fx }), Number(((300 / 15) * (20 / 5)).toFixed(4)));

// 2. Deadband único (±0.05%) para entrenamiento y evaluación
assert.equal(FLAT_DEADBAND_PCT, 0.05);
assert.equal(classifyDirection(100, 100.02).isFlat, true);
assert.equal(classifyDirection(100, 100.02).direction, 0);
assert.equal(classifyDirection(100, 100.2).direction, 1);
assert.equal(classifyDirection(100, 99.8).direction, -1);

// 3. Identidad canónica única
const idA = canonicalSeriesId({ symbol: 'SNIIM-PORK', species: 'cerdo', countryCode: 'MX', unit: 'MXN/kg', cadence: 'daily', source: 'SNIIM' });
const idB = canonicalSeriesId({ symbol: 'SNIIM-PORK', species: 'cerdo', countryCode: 'MX', unitCode: 'MXN_KG', cadence: 'daily', source: 'SNIIM' });
const idC = canonicalSeriesId({ symbol: 'SNIIM-PORK', species: 'cerdo', countryCode: 'MX', unit: 'USD/lb', cadence: 'daily', source: 'SNIIM' });
assert.equal(idA, idB, 'MXN/kg y MXN_KG deben producir la misma identidad');
assert.notEqual(idA, idC, 'Cambiar unidad debe cambiar la identidad de serie');

// 4. Emparejamiento unificado de fechas objetivo
const obs = [
    { date: '2026-04-01', value: 50 },
    { date: '2026-04-04', value: 51 },
    { date: '2026-05-02', value: 55 },
];
assert.equal(matchObservationForTarget({ points: obs, targetDate: '2026-04-02', cadence: 'daily' })?.date, '2026-04-04');
assert.equal(matchObservationForTarget({ points: obs, targetDate: '2026-04-02', cadence: 'daily', exactDayOnly: true }), null);
assert.equal(matchObservationForTarget({ points: obs, targetDate: '2026-04-28', cadence: 'monthly' }), null, 'Mensual no cruza de mes');

// 5. Quality gate: rechaza futuros, conflictos y pone en cuarentena spikes aislados
const nowMs = Date.parse('2026-06-01T12:00:00Z');
const { points: cleanPts, report } = validateSeriesWithReport([
    { date: '2026-05-01', value: 50 },
    { date: '2026-05-01', value: 50 }, // duplicado exacto
    { date: '2026-05-02', value: 51 },
    { date: '2026-05-03', value: 500 }, // spike aislado de error de unidad (reversión inmediata)
    { date: '2026-05-04', value: 51.5 },
    { date: '2026-05-05', value: 52 },
    { date: '2026-05-05', value: 60 }, // conflicto en misma fecha
    { date: '2026-06-15', value: 53 }, // fecha futura
    { date: 'bad-date', value: 50 },
], { now: nowMs });
assert.equal(report.duplicateExact, 1);
assert.equal(report.conflictsDropped, 1);
assert.equal(report.futureRejected, 1);
assert.equal(report.outliersQuarantined, 1);
assert.equal(report.invalidDateOrValue, 1);
assert.deepEqual(cleanPts.map(p => p.date), ['2026-05-01', '2026-05-02', '2026-05-04']);

// 6. Cero fuga por rezago de publicación (release lag) en alignMultivariateSeries
assert.equal(getReleaseLagDays('US_FOOD_CPI'), 15);
assert.equal(effectiveAvailableDate('2026-03-01', 'US_FOOD_CPI'), '2026-03-16');

const targetDaily = Array.from({ length: 40 }, (_, i) => {
    const d = new Date(Date.UTC(2026, 0, 1 + i * 2)).toISOString().slice(0, 10);
    return { date: d, value: 50 + i * 0.2 };
});
const cpiSeries = [
    { date: '2025-07-01', value: 300 },
    { date: '2025-08-01', value: 301 },
    { date: '2025-09-01', value: 302 },
    { date: '2025-10-01', value: 303 },
    { date: '2025-11-01', value: 304 },
    { date: '2025-12-01', value: 305 },
    { date: '2026-01-01', value: 310 },
    { date: '2026-02-01', value: 320 }, // disponible hasta 2026-02-16
    { date: '2026-03-01', value: 350 }, // disponible hasta 2026-03-16
];
const alignedLag = alignMultivariateSeries(targetDaily, { US_FOOD_CPI: cpiSeries }, Date.parse('2026-06-01T00:00:00Z'));
const feb10 = alignedLag.aligned.find(row => row.date === '2026-02-10');
const feb18 = alignedLag.aligned.find(row => row.date === '2026-02-18');
assert(feb10, 'Debe alinear 2026-02-10 con el CPI ya publicado');
assert.equal(feb10.exog.US_FOOD_CPI, 310, 'El CPI de 2026-02-01 NO debe filtrarse antes del 2026-02-16');
assert.equal(feb18.exog.US_FOOD_CPI, 320, 'El CPI de 2026-02-01 debe entrar a partir del 2026-02-16');

// 7. No truncar serie larga por una exógena corta + acotar staleness
const fullDriver = targetDaily.map(p => ({ date: p.date, value: p.value * 2 }));
const lateDriver = targetDaily.slice(-10).map(p => ({ date: p.date, value: p.value * 3 }));
const alignedNoTrunc = alignMultivariateSeries(
    targetDaily,
    { CORN: fullDriver, LATE_SERIES: lateDriver },
    Date.parse('2026-06-01T00:00:00Z')
);
assert.equal(alignedNoTrunc.droppedDrivers.length, 1);
assert.equal(alignedNoTrunc.droppedDrivers[0].name, 'LATE_SERIES');
assert(alignedNoTrunc.aligned.length >= 35, 'No debe recortar historia por un driver tardío');

const staleDriver = targetDaily.slice(0, 10).map(p => ({ date: p.date, value: 100 }));
const alignedStale = alignMultivariateSeries(
    targetDaily,
    { CORN: staleDriver },
    Date.parse('2026-06-01T00:00:00Z')
);
assert(alignedStale.stalenessDrops > 0, 'Debe descartar filas cuando el driver diario excede su antigüedad máxima');

// 8. scaleAttribution escala tanto baseLogOdds como contribs[]
const scaled = scaleAttribution({ baseLogOdds: 0.4, contribs: [0.2, -0.6, 0.1] }, 0.5);
assert.equal(scaled.baseLogOdds, 0.2);
assert.deepEqual(scaled.contribs, [0.1, -0.3, 0.05]);

// 9. classifyProteinEvent rechaza artículos con fecha futura
const futureArticle = {
    title: 'Confirma brote de peste porcina africana en granjas de cerdo en México',
    summary: 'Cuarentena inmediata por brote activo',
    publishedMs: nowMs + 2 * 86_400_000,
    url: 'https://example.invalid/future',
};
assert.equal(classifyProteinEvent(futureArticle, nowMs), null, 'Artículos futuros deben rechazarse');

console.log('ML Data Contract & Phase 1 fixes: OK · unidades, deadband, release-lag, staleness, outliers, SHAP scaling y NLP futuro verificados.');
