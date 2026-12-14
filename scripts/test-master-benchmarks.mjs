import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { safeMarketFx } from '../shared/report-market-analysis.mjs';
import { proteinPurchasingReport } from '../shared/report-protein-purchasing.mjs';

const require = createRequire(import.meta.url);
const {
  extractFinanceMasterBenchmarks,
  alignMexicoSnapshotBenchmarks,
  alignMarketsSnapshotBenchmarks,
} = require('../backend/lib/report-master-benchmarks');

const financeSnapshot = {
  generatedAt: '2026-12-07T12:00:00.000Z',
  reports: [
    {
      key: 'fx',
      generatedAt: '2026-12-07T12:00:00.000Z',
      sourceSnapshot: {
        fxHistory: {
          provider: 'banxico-fix',
          source: 'Banxico SIE · Tipo de cambio FIX (SF43718)',
          url: 'https://www.banxico.org.mx/SieInternet/',
          basis: 'Tipo de cambio FIX oficial publicado por Banco de México (SF43718).',
          series: [
            { date: '2026-12-02', value: 19.6500 },
            { date: '2026-12-03', value: 19.6772 },
            { date: '2026-12-04', value: 19.7427 },
            { date: '2026-12-09', value: 21.0000 }, // future leak guard
          ],
        },
      },
    },
    {
      key: 'equities',
      generatedAt: '2026-12-07T12:00:00.000Z',
      marketHistory: [
        {
          label: 'S&P/BMV IPC',
          symbol: '^MXX',
          unit: 'puntos',
          source: 'Yahoo Finance · cierre diario más reciente',
          url: 'https://finance.yahoo.com/quote/%5EMXX/',
          points: [
            { date: '2026-12-03', value: 71732.4609375 },
            { date: '2026-12-04', value: 71555.671875 },
            { date: '2026-12-08', value: 99999 }, // future leak guard
          ],
        },
      ],
    },
  ],
};

// 1. Extraction strips future dates beyond generatedAt
const master = extractFinanceMasterBenchmarks(financeSnapshot);
assert.equal(master.usdMxn.last.date, '2026-12-04');
assert.equal(master.usdMxn.last.value, 19.7427);
assert.equal(master.usdMxn.label, 'USD/MXN · Banxico FIX');
assert.equal(master.ipc.last.date, '2026-12-04');
assert.equal(master.ipc.last.value, 71555.671875);

// 2. Mexico alignment replaces Yahoo intraday USD/MXN and IPC without mutating input
const mexicoSnapshot = {
  generatedAt: '2026-12-07T12:00:00.000Z',
  reports: [
    {
      key: 'mx_bolsa',
      generatedAt: '2026-12-07T12:00:00.000Z',
      dailyReferences: [
        {
          label: 'Tipo de Cambio',
          unit: 'MXN por 1 USD',
          source: 'Yahoo Finance',
          points: [
            { date: '2026-12-03', value: 19.56 },
            { date: '2026-12-04T17:21:34Z', value: 19.73 },
          ],
        },
        {
          label: 'S&P/BMV IPC',
          unit: 'puntos',
          source: 'Yahoo Finance',
          points: [
            { date: '2026-12-03', value: 71732.46 },
            { date: '2026-12-04T17:01:16Z', value: 72023.7 },
          ],
        },
      ],
      sourceLinks: [],
    },
  ],
};
const frozenMexico = JSON.stringify(mexicoSnapshot);
const alignedMexico = alignMexicoSnapshotBenchmarks(mexicoSnapshot, financeSnapshot);
assert.equal(JSON.stringify(mexicoSnapshot), frozenMexico, 'Input mexicoSnapshot must not be mutated');
const mxBolsaRefs = alignedMexico.reports[0].dailyReferences;
assert.equal(mxBolsaRefs[0].label, 'USD/MXN · Banxico FIX');
assert.equal(mxBolsaRefs[0].points.at(-1).value, 19.7427);
assert.equal(mxBolsaRefs[1].points.at(-1).value, 71555.671875);

// 3. No downgrade if Mexico has a newer official observation date than Finance
const newerMexico = {
  generatedAt: '2026-12-07T12:00:00.000Z',
  reports: [
    {
      key: 'mx_bolsa',
      generatedAt: '2026-12-07T12:00:00.000Z',
      dailyReferences: [
        {
          label: 'Tipo de Cambio',
          unit: 'MXN por 1 USD',
          points: [
            { date: '2026-12-04', value: 19.7427 },
            { date: '2026-12-07', value: 19.81 },
          ],
        },
      ],
    },
  ],
};
const notDowngraded = alignMexicoSnapshotBenchmarks(newerMexico, financeSnapshot);
assert.equal(notDowngraded, newerMexico, 'Must not overwrite newer Mexico benchmark with older Finance cut');

// 4. Markets alignment replaces MXN rate with Banxico FIX across weekend (Fri FIX on Mon cutoff) without mutating input
const marketsSnapshot = {
  generatedAt: '2026-12-07T12:00:00.000Z',
  reports: [
    {
      key: 'proteins',
      generatedAt: '2026-12-07T12:00:00.000Z',
      marketFx: {
        base: 'USD',
        observedAt: '2026-12-06T00:02:32.000Z',
        source: 'ExchangeRate-API',
        url: 'https://open.er-api.com/v6/latest/USD',
        rates: { USD: 1, EUR: 0.95, MXN: 19.681736 },
      },
    },
  ],
};
const frozenMarkets = JSON.stringify(marketsSnapshot);
const alignedMarkets = alignMarketsSnapshotBenchmarks(marketsSnapshot, financeSnapshot);
assert.equal(JSON.stringify(marketsSnapshot), frozenMarkets, 'Input marketsSnapshot must not be mutated');
const alignedFx = alignedMarkets.reports[0].marketFx;
assert.equal(alignedFx.rates.MXN, 19.7427);
assert.equal(alignedFx.mxnDate, '2026-12-04');
assert.match(alignedFx.mxnSource, /Banxico SIE/);

// 5. safeMarketFx preserves mxnSource and mxnDate within 5 days and blocks future mxnDate
const safeFx = safeMarketFx(alignedFx, '2026-12-07T12:00:00.000Z');
assert.equal(safeFx.rates.MXN, 19.7427);
assert.equal(safeFx.mxnDate, '2026-12-04');
assert.match(safeFx.mxnSource, /Banxico SIE/);

const futureMxnSafeFx = safeMarketFx({ ...alignedFx, mxnDate: '2026-12-09' }, '2026-12-07T12:00:00.000Z');
assert.equal(futureMxnSafeFx.mxnDate, undefined);
assert.equal(futureMxnSafeFx.mxnSource, undefined);

// 6. proteinPurchasingReport prints Banxico FIX in matrix note
const purchasing = proteinPurchasingReport(
  { generatedAt: '2026-12-07T12:00:00.000Z', marketFx: safeFx, personalization: {} },
  {
    summary: 'Resumen',
    summaryPanels: [],
    results: [],
    annexTables: [],
    visuals: [],
    commodityExecutive: {},
    references: [
      {
        label: 'Cerdo · Aguascalientes',
        symbol: 'MX-PORK-AGS-MIN',
        sector: 'Porcino',
        country: 'México',
        unit: 'MXN/kg vivo',
        cadence: 'daily',
        basis: 'En pie',
        quoteStatus: 'verified',
        evidenceOrigin: 'provider',
        source: 'SNIIM',
        url: 'https://www.economia-sniim.gob.mx/',
        last: { date: '2026-12-04', value: 48.3 },
        points: [{ date: '2026-12-04', value: 48.3 }],
        periods: {},
      },
    ],
  }
);
const matrixTable = purchasing.results.find(t => t.proteinUsdMatrix);
assert.ok(matrixTable, 'Purchasing matrix must be present');
assert.match(matrixTable.note, /Tipo de cambio aplicado: 19\.743 MXN\/USD \(2026-12-04, Banxico SIE/);

console.log('Master benchmark homogenization tests passed (6/6).');
