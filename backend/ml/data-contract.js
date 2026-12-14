'use strict';

const crypto = require('node:crypto');

const SCHEMA_VERSION = '2026.12.1';
const DAY_MS = 86_400_000;

// Umbral único de banda muerta para movimientos planos (±0.05%):
// alinea el etiquetado de entrenamiento con la evaluación prospectiva.
const FLAT_DEADBAND_PCT = 0.05;

// Rezago mínimo de publicación (días calendario) entre la fecha de observación
// de un indicador oficial y la fecha en que está realmente disponible.
const EXOGENOUS_RELEASE_LAG_DAYS = Object.freeze({
    US_FOOD_CPI: 15,
    US_PPI_PORK: 15,
    US_PPI_BEEF: 15,
    US_PPI_POULTRY: 15,
    US_PPI_EGGS: 15,
    'GLOBAL-IMF-POULTRY': 20,
    'GLOBAL-IMF-BEEF': 20,
    'GLOBAL-IMF-PORK': 20,
    IBGE_PORK_SLAUGHTER: 30,
    IBGE_BEEF_SLAUGHTER: 30,
    IBGE_CHICKEN_SLAUGHTER: 30,
    COT_HE: 3,
    COT_LE: 3,
    COT_GF: 3,
    COT_ZC: 3,
    COT_ZM: 3,
    AMS_PORK: 1,
    AMS_BEEF: 1,
    AMS_POULTRY: 1,
    AMS_EGGS: 1,
});

const RELEASE_LAG_PREFIXES = Object.freeze([
    ['US_PPI_', 15],
    ['US_FOOD_CPI', 15],
    ['GLOBAL-IMF-', 20],
    ['IBGE_', 30],
    ['COT_', 3],
    ['AMS_', 1],
]);

// Antigüedad máxima aceptada para backward-fill en as-of joins.
const MAX_STALENESS_DAYS_BY_CADENCE = Object.freeze({
    daily: 14,
    weekly: 28,
    monthly: 75,
});

// Política única de tolerancia de emparejamiento por cadencia.
// Semanal se acota a 5 días para que el precio de la semana siguiente nunca valide un objetivo faltante.
const MATCH_TOLERANCE_DAYS = Object.freeze({
    daily: 5,
    weekly: 5,
    monthly: 31,
});

// Catálogo cerrado de unidades soportadas para conversión determinista a MXN/kg.
const UNIT_CATALOG = Object.freeze({
    MXN_KG: { currency: 'MXN', kgPerUnit: 1, factor: 1 },
    USD_KG: { currency: 'USD', kgPerUnit: 1, factor: 1 },
    USD_LB: { currency: 'USD', kgPerUnit: 0.45359237, factor: 1 },
    US_CENTS_LB: { currency: 'USD', kgPerUnit: 0.45359237, factor: 0.01 },
    USD_CWT: { currency: 'USD', kgPerUnit: 45.359237, factor: 1 },
    USD_100LB: { currency: 'USD', kgPerUnit: 45.359237, factor: 1 },
    USD_DOZEN: { currency: 'USD', kgPerUnit: 0.72, factor: 1 },
    EUR_100KG: { currency: 'EUR', kgPerUnit: 100, factor: 1 },
    EUR_KG: { currency: 'EUR', kgPerUnit: 1, factor: 1 },
    BRL_KG: { currency: 'BRL', kgPerUnit: 1, factor: 1 },
    BRL_ARROBA: { currency: 'BRL', kgPerUnit: 15, factor: 1 },
    CAD_KG: { currency: 'CAD', kgPerUnit: 1, factor: 1 },
    CNY_KG: { currency: 'CNY', kgPerUnit: 1, factor: 1 },
});

function parseIsoDateMs(dateStr) {
    if (typeof dateStr !== 'string') return NaN;
    const trimmed = dateStr.trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return NaN;
    const ms = Date.parse(`${trimmed}T00:00:00Z`);
    if (!Number.isFinite(ms)) return NaN;
    return new Date(ms).toISOString().slice(0, 10) === trimmed ? ms : NaN;
}

function addCalendarDays(dateStr, days) {
    const ms = parseIsoDateMs(dateStr);
    if (!Number.isFinite(ms) || !Number.isFinite(days)) return null;
    return new Date(ms + Math.round(days) * DAY_MS).toISOString().slice(0, 10);
}

function calendarDaysBetween(earlierDate, laterDate) {
    const a = parseIsoDateMs(earlierDate);
    const b = parseIsoDateMs(laterDate);
    if (!Number.isFinite(a) || !Number.isFinite(b)) return NaN;
    return Math.round((b - a) / DAY_MS);
}

function getReleaseLagDays(driverName) {
    const key = String(driverName || '').trim().toUpperCase();
    if (!key) return 0;
    if (Object.hasOwn(EXOGENOUS_RELEASE_LAG_DAYS, key)) {
        return EXOGENOUS_RELEASE_LAG_DAYS[key];
    }
    for (const [prefix, days] of RELEASE_LAG_PREFIXES) {
        if (key.startsWith(prefix)) return days;
    }
    return 0;
}

function effectiveAvailableDate(observedDate, driverNameOrLag = 0) {
    const lag = typeof driverNameOrLag === 'number'
        ? Math.max(0, Math.round(driverNameOrLag))
        : getReleaseLagDays(driverNameOrLag);
    if (!lag) return observedDate;
    return addCalendarDays(observedDate, lag) || observedDate;
}

function inferCadenceFromPoints(points) {
    if (!Array.isArray(points) || points.length < 3) return 'daily';
    const gaps = [];
    for (let i = 1; i < points.length; i++) {
        const diff = calendarDaysBetween(points[i - 1]?.date, points[i]?.date);
        if (Number.isFinite(diff) && diff > 0) gaps.push(diff);
    }
    if (!gaps.length) return 'daily';
    gaps.sort((a, b) => a - b);
    const medianGap = gaps[Math.floor(gaps.length / 2)];
    if (medianGap >= 20) return 'monthly';
    if (medianGap >= 5) return 'weekly';
    return 'daily';
}

function inferDriverMaxStalenessDays(driverName, points) {
    const cadence = inferCadenceFromPoints(points);
    const lag = getReleaseLagDays(driverName);
    const base = MAX_STALENESS_DAYS_BY_CADENCE[cadence] || MAX_STALENESS_DAYS_BY_CADENCE.daily;
    return base + lag;
}

function normalizeUnitCode(rawUnit) {
    const raw = String(rawUnit || '').trim();
    if (!raw) return null;
    const upper = raw.toUpperCase().replace(/\s+/g, '_');
    if (Object.hasOwn(UNIT_CATALOG, upper)) return upper;

    const u = raw.toLowerCase().replace(/\s+/g, ' ');
    if (/(?:mxn|pesos?)\s*\/\s*kg/.test(u)) return 'MXN_KG';
    if (/(?:us[¢c]|centavos?\s*usd|cents?)\s*\/\s*lb/.test(u)) return 'US_CENTS_LB';
    if (/usd\s*\/\s*(?:100\s*lb|cwt)/.test(u)) return 'USD_CWT';
    if (/usd\s*\/\s*(?:docena|dozen|doz)/.test(u)) return 'USD_DOZEN';
    if (/usd\s*\/\s*lb/.test(u)) return 'USD_LB';
    if (/usd\s*\/\s*kg/.test(u)) return 'USD_KG';
    if (/eur\s*\/\s*100\s*kg/.test(u)) return 'EUR_100KG';
    if (/eur\s*\/\s*kg/.test(u)) return 'EUR_KG';
    if (/brl\s*\/\s*arroba/.test(u) || /r\$\s*\/\s*arroba/.test(u)) return 'BRL_ARROBA';
    if (/brl\s*\/\s*kg/.test(u) || /r\$\s*\/\s*kg/.test(u)) return 'BRL_KG';
    if (/cad\s*\/\s*kg/.test(u)) return 'CAD_KG';
    if (/(?:cny|rmb)\s*\/\s*kg/.test(u)) return 'CNY_KG';
    return null;
}

function convertToMxnKg({ value, unit, unitCode, fxRates = {} }) {
    const numeric = Number(value);
    if (!Number.isFinite(numeric) || numeric <= 0) return null;
    const code = unitCode && Object.hasOwn(UNIT_CATALOG, unitCode)
        ? unitCode
        : normalizeUnitCode(unit);
    if (!code) return null;

    const spec = UNIT_CATALOG[code];
    const perKgInCurrency = (numeric * spec.factor) / spec.kgPerUnit;
    if (spec.currency === 'MXN') return Number(perKgInCurrency.toFixed(4));

    const fxKey = `${spec.currency}MXN`;
    let rate = Number(fxRates[fxKey] ?? fxRates[spec.currency]);
    if (!Number.isFinite(rate) || rate <= 0) {
        const usdMxn = Number(fxRates.USDMXN ?? fxRates.usdMxn);
        const usdBrl = Number(fxRates.USDBRL ?? fxRates.usdBrl);
        const eurUsd = Number(fxRates.EURUSD ?? fxRates.eurUsd);
        if (spec.currency === 'USD' && usdMxn > 0) rate = usdMxn;
        else if (spec.currency === 'BRL' && usdMxn > 0 && usdBrl > 0) rate = usdMxn / usdBrl;
        else if (spec.currency === 'EUR' && usdMxn > 0 && eurUsd > 0) rate = eurUsd * usdMxn;
    }
    if (!Number.isFinite(rate) || rate <= 0) return null;
    return Number((perKgInCurrency * rate).toFixed(4));
}

function classifyDirection(prevValue, nextValue, deadbandPct = FLAT_DEADBAND_PCT) {
    const cur = Number(prevValue);
    const fut = Number(nextValue);
    if (!Number.isFinite(cur) || !Number.isFinite(fut) || cur <= 0 || fut <= 0) {
        return { direction: 0, changePct: null, logReturn: null, isFlat: true };
    }
    const changePct = ((fut - cur) / cur) * 100;
    const logReturn = Math.log(fut / cur);
    const isFlat = Math.abs(changePct) < deadbandPct;
    const direction = isFlat ? 0 : (changePct > 0 ? 1 : -1);
    return {
        direction,
        changePct: Number(changePct.toFixed(4)),
        logReturn: Number(logReturn.toFixed(6)),
        isFlat,
    };
}

function canonicalSeriesId(meta = {}) {
    const norm = v => String(v || '').trim().toLowerCase();
    const unitCode = normalizeUnitCode(meta.unitCode || meta.unit) || norm(meta.unit);
    const parts = [
        norm(meta.family || 'protein'),
        norm(meta.symbol || meta.productId),
        norm(meta.species),
        norm(meta.countryCode || meta.country),
        norm(meta.stateCode),
        norm(meta.market),
        norm(meta.category || meta.basis),
        norm(meta.priceBasis),
        norm(meta.currency),
        norm(unitCode),
        norm(meta.cadence || meta.frequency),
        norm(meta.source),
    ];
    return crypto.createHash('sha256').update(parts.join('|')).digest('hex').slice(0, 24);
}

function matchObservationForTarget({ points = [], targetDate, cadence = 'daily', exactDayOnly = false } = {}) {
    if (!Array.isArray(points) || !points.length || !Number.isFinite(parseIsoDateMs(targetDate))) {
        return null;
    }
    if (exactDayOnly) {
        const exact = points.find(pt => pt?.date === targetDate && Number.isFinite(Number(pt?.value)));
        return exact ? { date: exact.date, value: Number(exact.value), offsetDays: 0 } : null;
    }
    const maxOffset = MATCH_TOLERANCE_DAYS[cadence] ?? MATCH_TOLERANCE_DAYS.daily;
    const targetMonth = targetDate.slice(0, 7);
    let best = null;
    for (const pt of points) {
        if (!pt?.date || !Number.isFinite(Number(pt.value))) continue;
        const offset = calendarDaysBetween(targetDate, pt.date);
        if (!Number.isFinite(offset) || offset < 0 || offset > maxOffset) continue;
        if (cadence === 'monthly' && pt.date.slice(0, 7) !== targetMonth) continue;
        if (!best || offset < best.offsetDays) {
            best = { date: pt.date, value: Number(pt.value), offsetDays: offset };
        }
    }
    return best;
}

function validateSeriesWithReport(points, { now = Date.now(), maxStepJumpPct = 45 } = {}) {
    const today = new Date(now).toISOString().slice(0, 10);
    const values = new Map();
    const conflicts = new Set();
    const report = {
        schemaVersion: SCHEMA_VERSION,
        totalInput: Array.isArray(points) ? points.length : 0,
        validCount: 0,
        invalidDateOrValue: 0,
        futureRejected: 0,
        duplicateExact: 0,
        conflictsDropped: 0,
        outliersQuarantined: 0,
    };

    for (const row of Array.isArray(points) ? points : []) {
        if (typeof row?.date !== 'string' || row.value == null || typeof row.value === 'boolean' || typeof row.value === 'object' || String(row.value).trim() === '') {
            report.invalidDateOrValue += 1;
            continue;
        }
        const rawDate = row.date.trim();
        if (!/^\d{4}-\d{2}-\d{2}(?:$|T\d{2}:\d{2})/.test(rawDate)) {
            report.invalidDateOrValue += 1;
            continue;
        }
        const date = rawDate.slice(0, 10);
        const value = Number(row.value);
        if (!Number.isFinite(parseIsoDateMs(date)) || !Number.isFinite(value) || value <= 0) {
            report.invalidDateOrValue += 1;
            continue;
        }
        if (date > today) {
            report.futureRejected += 1;
            continue;
        }
        if (values.has(date)) {
            if (values.get(date) === value) {
                report.duplicateExact += 1;
            } else {
                conflicts.add(date);
            }
        }
        values.set(date, value);
    }

    report.conflictsDropped = conflicts.size;
    const sorted = [...values]
        .filter(([date]) => !conflicts.has(date))
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([date, value]) => ({ date, value }));

    // Cuarentena de saltos aislados extremos (> maxStepJumpPct y reversión inmediata)
    // típicos de errores de unidad o scraping puntual.
    const cleaned = [];
    for (let i = 0; i < sorted.length; i++) {
        const prev = cleaned.at(-1);
        const cur = sorted[i];
        const next = sorted[i + 1];
        if (prev && next && Number.isFinite(maxStepJumpPct) && maxStepJumpPct > 0) {
            const jumpFromPrev = Math.abs((cur.value - prev.value) / prev.value) * 100;
            const jumpToNext = Math.abs((next.value - cur.value) / cur.value) * 100;
            const prevToNext = Math.abs((next.value - prev.value) / prev.value) * 100;
            if (jumpFromPrev >= maxStepJumpPct && jumpToNext >= maxStepJumpPct * 0.6 && prevToNext <= maxStepJumpPct * 0.4) {
                report.outliersQuarantined += 1;
                continue;
            }
        }
        cleaned.push(cur);
    }

    report.validCount = cleaned.length;
    return { points: cleaned, report };
}

module.exports = {
    SCHEMA_VERSION,
    FLAT_DEADBAND_PCT,
    EXOGENOUS_RELEASE_LAG_DAYS,
    MAX_STALENESS_DAYS_BY_CADENCE,
    MATCH_TOLERANCE_DAYS,
    UNIT_CATALOG,
    parseIsoDateMs,
    addCalendarDays,
    calendarDaysBetween,
    getReleaseLagDays,
    effectiveAvailableDate,
    inferCadenceFromPoints,
    inferDriverMaxStalenessDays,
    normalizeUnitCode,
    convertToMxnKg,
    classifyDirection,
    canonicalSeriesId,
    matchObservationForTarget,
    validateSeriesWithReport,
};
