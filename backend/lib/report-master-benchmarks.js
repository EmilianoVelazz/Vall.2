'use strict';

const DAY = 86400000;
const finite = value => typeof value === 'number' && Number.isFinite(value);
const validIsoDate = value => /^\d{4}-\d{2}-\d{2}$/.test(value || '') && finite(Date.parse(value)) && new Date(Date.parse(value)).toISOString().slice(0, 10) === value;

function normalizeSeries(points, cutoffDay) {
  const byDate = new Map();
  for (const point of Array.isArray(points) ? points : []) {
    const date = String(point?.date || '').slice(0, 10);
    if (!validIsoDate(date) || (cutoffDay && date > cutoffDay) || !finite(point?.value) || point.value <= 0) continue;
    byDate.set(date, point.value);
  }
  return [...byDate.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, value]) => ({ date, value }));
}

function extractFinanceMasterBenchmarks(financeSnapshot) {
  const reports = Array.isArray(financeSnapshot?.reports) ? financeSnapshot.reports : [];
  if (!reports.length) return { usdMxn: null, ipc: null };

  let usdMxn = null;
  const fxReport = reports.find(item => item?.key === 'fx');
  if (fxReport) {
    const cutoffDay = String(fxReport.generatedAt || financeSnapshot.generatedAt || '').slice(0, 10);
    const fxHistory = fxReport.sourceSnapshot?.fxHistory;
    const rawSeries = Array.isArray(fxHistory?.series) && fxHistory.series.length
      ? fxHistory.series
      : (Array.isArray(fxReport.dailyReferences) ? fxReport.dailyReferences.find(item => item?.unit === 'MXN por 1 USD')?.points : []);
    const points = normalizeSeries(rawSeries, cutoffDay);
    if (points.length >= 2) {
      const isBanxicoFix = fxHistory?.provider === 'banxico-fix' || /banxico.*fix|sf43718/i.test(String(fxHistory?.source || ''));
      usdMxn = {
        label: isBanxicoFix ? 'USD/MXN · Banxico FIX' : 'USD/MXN · referencia oficial',
        unit: 'MXN por 1 USD',
        provider: fxHistory?.provider || 'official-fx',
        source: fxHistory?.source || 'Banxico SIE · Tipo de cambio FIX (SF43718)',
        url: fxHistory?.url || 'https://www.banxico.org.mx/SieInternet/consultarDirectorioInternetAction.do?sector=6&accion=consultarCuadro&idCuadro=CF102&locale=es',
        basis: fxHistory?.basis || 'Tipo de cambio FIX oficial publicado por Banco de México (serie SF43718); referencia oficial, no cotización bancaria ejecutable.',
        cadence: 'daily',
        points,
        last: points.at(-1),
      };
    }
  }

  let ipc = null;
  const eqReport = reports.find(item => item?.key === 'equities');
  if (eqReport) {
    const cutoffDay = String(eqReport.generatedAt || financeSnapshot.generatedAt || '').slice(0, 10);
    const ipcItem = (Array.isArray(eqReport.marketHistory) ? eqReport.marketHistory : []).find(item => item?.symbol === '^MXX' || /^s&p\/bmv ipc$/i.test(String(item?.label || '')))
      || (Array.isArray(eqReport.sourceSnapshot?.equities) ? eqReport.sourceSnapshot.equities : []).find(item => item?.symbol === '^MXX' || /^s&p\/bmv ipc$/i.test(String(item?.label || item?.name || '')));
    const points = normalizeSeries(ipcItem?.points || ipcItem?.series, cutoffDay);
    if (points.length >= 2) {
      ipc = {
        label: 'S&P/BMV IPC',
        symbol: '^MXX',
        unit: 'puntos',
        source: ipcItem?.source || 'Yahoo Finance · cierre diario más reciente',
        url: ipcItem?.url || 'https://finance.yahoo.com/quote/%5EMXX/',
        cadence: 'daily',
        points,
        last: points.at(-1),
      };
    }
  }

  return { usdMxn, ipc };
}

function latestPointDate(item) {
  const points = Array.isArray(item?.points) ? item.points : [];
  let max = '';
  for (const point of points) {
    const date = String(point?.date || '').slice(0, 10);
    if (validIsoDate(date) && date > max) max = date;
  }
  return max;
}

function alignMexicoReportEntry(report, { usdMxn, ipc, effectiveGeneratedAt, fallbackGeneratedAt }) {
  if (!['mx_overview', 'mx_bolsa'].includes(report?.key)) return { report, changed: false };
  const refs = Array.isArray(report.dailyReferences) ? report.dailyReferences : [];
  if (!refs.length) return { report, changed: false };

  const cutoffDay = String(effectiveGeneratedAt || report.generatedAt || fallbackGeneratedAt || '').slice(0, 10);
  let reportChanged = false;
  const extraLinks = [];
  const nextRefs = refs.map(item => {
    if (usdMxn && item?.unit === 'MXN por 1 USD') {
      const fxPoints = normalizeSeries(usdMxn.points, cutoffDay);
      const currentDate = latestPointDate(item);
      if (fxPoints.length >= 2 && fxPoints.at(-1).date >= currentDate) {
        reportChanged = true;
        if (usdMxn.url) extraLinks.push({ label: usdMxn.source, url: usdMxn.url });
        return {
          label: usdMxn.label,
          unit: usdMxn.unit,
          source: usdMxn.source,
          url: usdMxn.url,
          basis: usdMxn.basis,
          cadence: 'daily',
          points: fxPoints,
        };
      }
    }
    if (ipc && (item?.unit === 'puntos' || /^s&p\/bmv ipc$/i.test(String(item?.label || '')))) {
      const ipcPoints = normalizeSeries(ipc.points, cutoffDay);
      const currentDate = latestPointDate(item);
      if (ipcPoints.length >= 2 && ipcPoints.at(-1).date >= currentDate) {
        reportChanged = true;
        if (ipc.url) extraLinks.push({ label: ipc.source, url: ipc.url });
        return {
          label: ipc.label,
          symbol: ipc.symbol,
          unit: ipc.unit,
          source: ipc.source,
          url: ipc.url,
          cadence: 'daily',
          points: ipcPoints,
        };
      }
    }
    return item;
  });

  if (!reportChanged) return { report, changed: false };

  const filterOldBenchmarks = items => Array.isArray(items)
    ? items.filter(item => item?.unit !== 'MXN por 1 USD' && item?.unit !== 'puntos' && !/^s&p\/bmv ipc$/i.test(String(item?.label || '')))
    : items;
  const mergedLinks = [...new Map([...extraLinks, ...(Array.isArray(report.sourceLinks) ? report.sourceLinks : [])].filter(item => item?.url).map(item => [item.url, item])).values()];

  return {
    changed: true,
    report: {
      ...report,
      dailyReferences: nextRefs,
      ...(Array.isArray(report.marketHistory) ? { marketHistory: filterOldBenchmarks(report.marketHistory) } : {}),
      ...(Array.isArray(report.sessionObservations) ? { sessionObservations: filterOldBenchmarks(report.sessionObservations) } : {}),
      sourceLinks: mergedLinks,
    },
  };
}

function alignMexicoSnapshotBenchmarks(mexicoSnapshot, financeSnapshot) {
  if (!mexicoSnapshot?.reports?.length || !financeSnapshot?.reports?.length) return mexicoSnapshot;
  const { usdMxn, ipc } = extractFinanceMasterBenchmarks(financeSnapshot);
  if (!usdMxn && !ipc) return mexicoSnapshot;

  const bolsa = mexicoSnapshot.reports.find(item => item?.key === 'mx_bolsa');
  let changed = false;

  const reports = mexicoSnapshot.reports.map(report => {
    if (!['mx_overview', 'mx_bolsa'].includes(report?.key)) return report;

    const effectiveGeneratedAt = report.key === 'mx_overview' && bolsa?.generatedAt && Date.parse(bolsa.generatedAt) > Date.parse(report.generatedAt)
      ? bolsa.generatedAt
      : report.generatedAt;

    let nextReport = report;
    let reportChanged = false;

    const direct = alignMexicoReportEntry(nextReport, {
      usdMxn,
      ipc,
      effectiveGeneratedAt,
      fallbackGeneratedAt: mexicoSnapshot.generatedAt,
    });
    if (direct.changed) {
      nextReport = direct.report;
      reportChanged = true;
    }

    if (Array.isArray(nextReport.panoramaParts) && nextReport.panoramaParts.length) {
      let partsChanged = false;
      const nextParts = nextReport.panoramaParts.map(part => {
        const partEffective = part?.key === 'mx_overview' && bolsa?.generatedAt && Date.parse(bolsa.generatedAt) > Date.parse(part.generatedAt)
          ? bolsa.generatedAt
          : part?.generatedAt;
        const alignedPart = alignMexicoReportEntry(part, {
          usdMxn,
          ipc,
          effectiveGeneratedAt: partEffective,
          fallbackGeneratedAt: mexicoSnapshot.generatedAt,
        });
        if (alignedPart.changed) partsChanged = true;
        return alignedPart.report;
      });
      if (partsChanged) {
        nextReport = { ...nextReport, panoramaParts: nextParts };
        reportChanged = true;
      }
    }

    if (reportChanged) changed = true;
    return nextReport;
  });

  return changed ? { ...mexicoSnapshot, reports } : mexicoSnapshot;
}

function alignMarketsSnapshotBenchmarks(marketsSnapshot, financeSnapshot) {
  if (!marketsSnapshot?.reports?.length || !financeSnapshot?.reports?.length) return marketsSnapshot;
  const { usdMxn } = extractFinanceMasterBenchmarks(financeSnapshot);
  if (!usdMxn) return marketsSnapshot;

  let changed = false;
  const reports = marketsSnapshot.reports.map(report => {
    if (!report?.marketFx?.rates || !finite(Number(report.marketFx.rates.MXN))) return report;
    const cutoffMs = Date.parse(report.generatedAt || marketsSnapshot.generatedAt);
    if (!finite(cutoffMs)) return report;
    const cutoffDay = new Date(cutoffMs).toISOString().slice(0, 10);
    const fxPoints = normalizeSeries(usdMxn.points, cutoffDay);
    const lastFix = fxPoints.at(-1);
    if (!lastFix) return report;
    const ageMs = cutoffMs - Date.parse(lastFix.date);
    if (ageMs < 0 || ageMs > 5 * DAY) return report;
    if (report.marketFx.rates.MXN === lastFix.value && report.marketFx.mxnSource === usdMxn.source && report.marketFx.mxnDate === lastFix.date) return report;
    changed = true;
    return {
      ...report,
      marketFx: {
        ...report.marketFx,
        rates: { ...report.marketFx.rates, MXN: lastFix.value },
        mxnSource: usdMxn.source,
        mxnDate: lastFix.date,
        ...(usdMxn.url ? { mxnUrl: usdMxn.url } : {}),
      },
    };
  });

  return changed ? { ...marketsSnapshot, reports } : marketsSnapshot;
}

module.exports = {
  extractFinanceMasterBenchmarks,
  alignMexicoSnapshotBenchmarks,
  alignMarketsSnapshotBenchmarks,
};
