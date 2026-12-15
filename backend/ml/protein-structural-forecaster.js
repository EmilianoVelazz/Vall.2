'use strict';

// ============================================================================
// Motor Estructural Espacial y de Reversión para Mercados Físicos de Proteína
//
// Diseñado específicamente para series físicas escalonadas (SNIIM México,
// DG AGRI Europa, USDA) con protocolo 100% causal (cero fuga futura):
//  1) Arbitraje espacial entre plazas pares (misma especie, país y unidad,
//     excluyendo la serie objetivo): mediana causal y momentum de pares.
//  2) Regresión Ridge L2 fuertemente regularizada sobre retornos logarítmicos
//     (reversión local + momentum amortiguado + spread espacial + lead-lag).
//  3) Validación walk-forward purgada (target <= cutoff) con verificación
//     no solapada y bandas Conformal P80/P90 empíricas fuera de muestra.
// ============================================================================

const {
    calendarDaysBetween,
    normalizeUnitCode,
    MAX_STALENESS_DAYS_BY_CADENCE,
    validateSeriesWithReport,
} = require('./data-contract');

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const round = (v, d = 4) => (Number.isFinite(v) ? Number(v.toFixed(d)) : null);
const mean = arr => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0);

function median(values) {
    if (!values.length) return null;
    const sorted = [...values].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function conformalQuantile(values, level) {
    if (!values.length) return null;
    const sorted = [...values].sort((a, b) => a - b);
    const n = sorted.length;
    const rankIndex = Math.min(n - 1, Math.max(0, Math.ceil((n + 1) * clamp(level, 0, 1)) - 1));
    return sorted[rankIndex];
}

function alignCausalSeries(targetPoints, rawExog, maxStale, now) {
    if (!Array.isArray(rawExog) || rawExog.length < 8) return null;
    const { points: exog } = validateSeriesWithReport(rawExog, { now });
    if (exog.length < 8) return null;
    const aligned = new Array(targetPoints.length).fill(null);
    let p = -1;
    for (let i = 0; i < targetPoints.length; i++) {
        const refDate = targetPoints[i].date;
        while (p + 1 < exog.length && exog[p + 1].date <= refDate) p += 1;
        if (p >= 0) {
            const age = calendarDaysBetween(exog[p].date, refDate);
            if (Number.isFinite(age) && age >= 0 && age <= maxStale && exog[p].value > 0) {
                aligned[i] = exog[p].value;
            }
        }
    }
    return aligned;
}

function buildCausalExogFeatureMatrix(points, exogenousSeries = {}, { feedLag = 4, shortLag = 3, cadence = 'daily', now = Date.now() } = {}) {
    const maxStale = Math.max(MAX_STALENESS_DAYS_BY_CADENCE[cadence] || 28, 35);
    const feedAligned = alignCausalSeries(points, exogenousSeries?.feed, maxStale, now);
    const fxAligned = alignCausalSeries(points, exogenousSeries?.fx, maxStale, now);
    const upstreamAligned = alignCausalSeries(points, exogenousSeries?.upstream, maxStale, now);

    const activeDrivers = [];
    const safeFeedLag = Math.max(1, Math.round(feedLag || shortLag));
    const colsByDriver = [];

    if (feedAligned) {
        const col = points.map((_, idx) => {
            const cur = feedAligned[Math.max(0, idx - Math.min(safeFeedLag, idx))];
            const prev = feedAligned[Math.max(0, idx - Math.min(safeFeedLag + shortLag, idx))];
            return cur > 0 && prev > 0 ? clamp(Math.log(cur / prev), -0.25, 0.25) : 0;
        });
        if (col.filter(v => Math.abs(v) > 1e-6).length >= Math.max(8, Math.floor(points.length * 0.45))) {
            activeDrivers.push('feed_lag');
            colsByDriver.push(col);
        }
    }
    if (fxAligned) {
        const col = points.map((_, idx) => {
            const cur = fxAligned[idx];
            const prev = fxAligned[Math.max(0, idx - shortLag)];
            return cur > 0 && prev > 0 ? clamp(Math.log(cur / prev), -0.15, 0.15) : 0;
        });
        if (col.filter(v => Math.abs(v) > 1e-6).length >= Math.max(8, Math.floor(points.length * 0.45))) {
            activeDrivers.push('fx');
            colsByDriver.push(col);
        }
    }
    if (upstreamAligned) {
        const col = points.map((_, idx) => {
            const cur = upstreamAligned[idx];
            const prev = upstreamAligned[Math.max(0, idx - shortLag)];
            return cur > 0 && prev > 0 ? clamp(Math.log(cur / prev), -0.25, 0.25) : 0;
        });
        if (col.filter(v => Math.abs(v) > 1e-6).length >= Math.max(8, Math.floor(points.length * 0.45))) {
            activeDrivers.push('upstream');
            colsByDriver.push(col);
        }
    }

    return { activeDrivers, colsByDriver };
}

function solveLinear(matrix, rhs) {
    const n = rhs.length;
    const aug = matrix.map((row, i) => [...row, rhs[i]]);
    for (let p = 0; p < n; p++) {
        let best = p;
        for (let r = p + 1; r < n; r++) {
            if (Math.abs(aug[r][p]) > Math.abs(aug[best][p])) best = r;
        }
        if (Math.abs(aug[best][p]) < 1e-12) return null;
        [aug[p], aug[best]] = [aug[best], aug[p]];
        const pivot = aug[p][p];
        for (let c = p; c <= n; c++) aug[p][c] /= pivot;
        for (let r = 0; r < n; r++) {
            if (r === p) continue;
            const f = aug[r][p];
            for (let c = p; c <= n; c++) aug[r][c] -= f * aug[p][c];
        }
    }
    return aug.map(row => row[n]);
}

function fitRidge(rows, targets, { ridge = 2.5, decay = 0.99 } = {}) {
    const n = rows.length;
    const cols = rows[0]?.length || 0;
    if (!n || !cols || n !== targets.length) return null;

    const dims = cols + 1;
    const gram = Array.from({ length: dims }, () => Array(dims).fill(0));
    const cross = Array(dims).fill(0);

    for (let i = 0; i < n; i++) {
        const w = Math.pow(decay, n - 1 - i);
        const x = [1, ...rows[i]];
        const y = targets[i];
        for (let a = 0; a < dims; a++) {
            cross[a] += w * x[a] * y;
            for (let b = 0; b < dims; b++) {
                gram[a][b] += w * x[a] * x[b];
            }
        }
    }
    // Regularizar pesos (no el intercepto)
    for (let d = 1; d < dims; d++) gram[d][d] += ridge;
    gram[0][0] += 1e-4;
    return solveLinear(gram, cross);
}

function predictRidge(weights, x) {
    if (!weights || weights.length !== x.length + 1) return 0;
    let sum = weights[0];
    for (let i = 0; i < x.length; i++) sum += weights[i + 1] * x[i];
    return sum;
}

/**
 * Construye una serie de mediana causal de plazas pares (misma especie, país y unidad,
 * excluyendo la serie objetivo) alineada a cada fecha del objetivo sin fuga futura.
 */
function buildCausalPeerSeries(seriesCatalog = [], targetDef = {}, targetPoints = [], now = Date.now()) {
    if (!Array.isArray(seriesCatalog) || !seriesCatalog.length || !Array.isArray(targetPoints) || !targetPoints.length) {
        return { peerValues: [], peerCount: 0 };
    }
    const targetUnit = normalizeUnitCode(targetDef.unit) || String(targetDef.unit || '').trim().toLowerCase();
    const targetCountry = String(targetDef.countryCode || targetDef.country || '').trim().toLowerCase();
    const targetSpecies = String(targetDef.species || '').trim().toLowerCase();
    const maxStale = MAX_STALENESS_DAYS_BY_CADENCE[targetDef.cadence] || 28;

    const peers = [];
    for (const def of seriesCatalog) {
        if (!def || def.symbol === targetDef.symbol) continue;
        if (String(def.species || '').trim().toLowerCase() !== targetSpecies) continue;
        if (String(def.countryCode || def.country || '').trim().toLowerCase() !== targetCountry) continue;
        const peerUnit = normalizeUnitCode(def.unit) || String(def.unit || '').trim().toLowerCase();
        if (peerUnit !== targetUnit) continue;
        if (def.priceType === 'reported_range') continue;
        const { points } = validateSeriesWithReport(def.points, { now });
        if (points.length >= 12) peers.push(points);
    }

    if (peers.length < 2) {
        return { peerValues: Array(targetPoints.length).fill(null), peerCount: peers.length };
    }

    const pointers = Array(peers.length).fill(-1);
    const peerValues = [];

    for (let i = 0; i < targetPoints.length; i++) {
        const refDate = targetPoints[i].date;
        const active = [];
        for (let p = 0; p < peers.length; p++) {
            const pts = peers[p];
            while (pointers[p] + 1 < pts.length && pts[pointers[p] + 1].date <= refDate) {
                pointers[p] += 1;
            }
            const idx = pointers[p];
            if (idx >= 0) {
                const age = calendarDaysBetween(pts[idx].date, refDate);
                if (Number.isFinite(age) && age >= 0 && age <= maxStale) {
                    active.push(pts[idx].value);
                }
            }
        }
        peerValues.push(active.length >= 2 ? median(active) : null);
    }

    return { peerValues, peerCount: peers.length };
}

function buildRowFeatures(points, peerValues, idx, shortLag, emaSpan = 12) {
    const cur = points[idx].value;
    // EMA causal de emaSpan observaciones hacia atrás
    const span = Math.max(4, Math.round(emaSpan));
    const start = Math.max(0, idx - (span - 1));
    let ema = points[start].value;
    const alpha = 2 / (span + 1);
    for (let k = start + 1; k <= idx; k++) {
        ema = alpha * points[k].value + (1 - alpha) * ema;
    }
    const revLocal = cur > 0 && ema > 0 ? clamp(Math.log(ema / cur), -0.3, 0.3) : 0;

    const prev = points[Math.max(0, idx - shortLag)].value;
    const momLocal = cur > 0 && prev > 0 ? clamp(Math.log(cur / prev), -0.25, 0.25) : 0;

    const peerNow = peerValues[idx];
    const peerPrev = peerValues[Math.max(0, idx - shortLag)];
    const peerSpread = cur > 0 && peerNow > 0 ? clamp(Math.log(peerNow / cur), -0.35, 0.35) : 0;
    const peerMom = peerNow > 0 && peerPrev > 0 ? clamp(Math.log(peerNow / peerPrev), -0.25, 0.25) : 0;

    return [revLocal, momLocal, peerSpread, peerMom];
}

const DEFAULT_STRUCTURAL_PARAMS = Object.freeze({
    ridge: 1.5,
    decay: 0.99,
    emaSpan: 12,
    retClamp: 0.22,
    minTrainFloor: 16,
});

function activeStructuralParams(overrides = {}) {
    return {
        ridge: Number(overrides.ridge ?? process.env.VALL_ML_STRUCT_RIDGE) || DEFAULT_STRUCTURAL_PARAMS.ridge,
        decay: Number(overrides.decay ?? process.env.VALL_ML_STRUCT_DECAY) || DEFAULT_STRUCTURAL_PARAMS.decay,
        emaSpan: Number(overrides.emaSpan ?? process.env.VALL_ML_STRUCT_EMA_SPAN) || DEFAULT_STRUCTURAL_PARAMS.emaSpan,
        retClamp: Number(overrides.retClamp ?? process.env.VALL_ML_STRUCT_RET_CLAMP) || DEFAULT_STRUCTURAL_PARAMS.retClamp,
        minTrainFloor: Number(overrides.minTrainFloor ?? process.env.VALL_ML_STRUCT_MIN_TRAIN) || DEFAULT_STRUCTURAL_PARAMS.minTrainFloor,
    };
}

function evaluateStructuralFeatureSet(points, features, { h, shortLag, minTrain, hp }) {
    const n = points.length;
    const pairX = [];
    const pairY = [];
    const pairTargetIdx = [];
    for (let t = Math.max(6, shortLag); t < n - h; t++) {
        const cur = points[t].value;
        const fut = points[t + h].value;
        if (!(cur > 0 && fut > 0)) continue;
        pairX.push(features[t]);
        pairY.push(clamp(Math.log(fut / cur), -0.3, 0.3));
        pairTargetIdx.push(t + h);
    }

    if (pairX.length < minTrain + 12) {
        return { eligible: false, reason: 'insufficient_supervised_pairs' };
    }

    // Validación walk-forward purgada: para evaluar el par `i` (emitido en `t = pairTargetIdx[i] - h`),
    // solo se entrenan pares `j` cuyo objetivo `pairTargetIdx[j] <= t` (cero fuga).
    const evalRecords = [];
    const evalStart = Math.max(minTrain, pairX.length - 60);
    for (let i = evalStart; i < pairX.length; i++) {
        const cutoffIdx = pairTargetIdx[i] - h;
        const trainX = [];
        const trainY = [];
        for (let j = 0; j < i; j++) {
            if (pairTargetIdx[j] <= cutoffIdx) {
                trainX.push(pairX[j]);
                trainY.push(pairY[j]);
            }
        }
        if (trainX.length < minTrain) continue;
        const w = fitRidge(trainX, trainY, { ridge: hp.ridge, decay: hp.decay });
        if (!w) continue;
        const predRet = clamp(predictRidge(w, pairX[i]), -hp.retClamp, hp.retClamp);
        const curVal = points[cutoffIdx].value;
        const actualVal = points[pairTargetIdx[i]].value;
        const predVal = curVal * Math.exp(predRet);
        if (!(predVal > 0 && actualVal > 0)) continue;
        const modelErr = Math.abs(actualVal - predVal);
        const baseErr = Math.abs(actualVal - curVal);
        const relErr = modelErr / predVal;
        evalRecords.push({
            cutoffIdx,
            targetIdx: pairTargetIdx[i],
            modelErr,
            baseErr,
            relErr,
        });
    }

    if (evalRecords.length < 12) {
        return { eligible: false, reason: 'insufficient_eval_windows' };
    }

    const allModelMae = mean(evalRecords.map(r => r.modelErr));
    const allBaseMae = mean(evalRecords.map(r => r.baseErr));
    const allImpPct = allBaseMae > 1e-9 ? ((1 - allModelMae / allBaseMae) * 100) : 0;

    // Subconjunto estrictamente no solapado (target anterior <= cutoff siguiente)
    const nonOverlapping = [];
    let lastTarget = -1;
    for (const rec of evalRecords) {
        if (rec.cutoffIdx >= lastTarget) {
            nonOverlapping.push(rec);
            lastTarget = rec.targetIdx;
        }
    }
    const nonOverlapModelMae = mean(nonOverlapping.map(r => r.modelErr));
    const nonOverlapBaseMae = mean(nonOverlapping.map(r => r.baseErr));
    const nonOverlapImpPct = nonOverlapping.length >= 6 && nonOverlapBaseMae > 1e-9
        ? ((1 - nonOverlapModelMae / nonOverlapBaseMae) * 100)
        : allImpPct;

    const effectiveImpPct = Math.min(allImpPct, nonOverlapImpPct);

    // Cobertura empírica Conformal P80 en ventanas purgadas con corrección de muestra finita (Vovk)
    const relResiduals = evalRecords.map(r => r.relErr);
    let covHits = 0;
    let covTotal = 0;
    for (let i = 8; i < relResiduals.length; i++) {
        const q80Prev = Math.max(0.005, conformalQuantile(relResiduals.slice(0, i), 0.8) || 0.02);
        if (relResiduals[i] <= q80Prev) covHits += 1;
        covTotal += 1;
    }
    const conformal80CoveragePct = covTotal >= 6 ? round((covHits / covTotal) * 100, 1) : 80;

    // Ajuste final causal sobre todos los pares completados
    const finalWeights = fitRidge(pairX, pairY, { ridge: hp.ridge, decay: hp.decay });
    if (!finalWeights) return { eligible: false, reason: 'solver_failed' };

    const lastVal = points[n - 1].value;
    const latestPredRet = clamp(predictRidge(finalWeights, features[n - 1]), -hp.retClamp, hp.retClamp);
    const predictedValue = round(lastVal * Math.exp(latestPredRet), 4);
    const q80 = Math.max(0.005, conformalQuantile(relResiduals, 0.8) || 0.025);
    const q90 = Math.max(q80 * 1.15, conformalQuantile(relResiduals, 0.9) || 0.038);

    const low80 = round(Math.max(0.0001, predictedValue * (1 - q80)), 4);
    const high80 = round(predictedValue * (1 + q80), 4);
    const low90 = round(Math.max(0.0001, Math.min(low80, predictedValue * (1 - q90))), 4);
    const high90 = round(Math.max(high80, predictedValue * (1 + q90)), 4);

    const eligible = Number.isFinite(predictedValue)
        && predictedValue > 0
        && effectiveImpPct > 0
        && evalRecords.length >= 12;

    return {
        eligible,
        effectiveImpPct,
        forecast: {
            value: predictedValue,
            conformal80: { lowerBound: low80, upperBound: high80, empiricalCoveragePct: conformal80CoveragePct },
            conformal90: { lowerBound: low90, upperBound: high90 },
        },
        evaluation: {
            evaluationPoints: evalRecords.length,
            nonOverlappingPoints: nonOverlapping.length,
            improvementVsBaselinePct: round(effectiveImpPct, 2),
            allWindowsImprovementPct: round(allImpPct, 2),
            nonOverlappingImprovementPct: round(nonOverlapImpPct, 2),
            conformal80CoveragePct,
        },
    };
}

function assessStructuralProteinForecast(rawPoints, {
    horizon = 5,
    cadence = 'daily',
    seriesCatalog = [],
    seriesDef = {},
    exogenousSeries = null,
    feedLag = 4,
    now = Date.now(),
    hyperparams = {},
} = {}) {
    const hp = activeStructuralParams(hyperparams);
    const { points } = validateSeriesWithReport(rawPoints, { now });
    const h = Math.max(1, Math.round(horizon));
    const minTrain = Math.max(hp.minTrainFloor, h + 10);
    if (points.length < minTrain + h + 12) {
        return { eligible: false, reason: 'insufficient_history' };
    }

    const { peerValues, peerCount } = buildCausalPeerSeries(seriesCatalog, { ...seriesDef, cadence }, points, now);
    const shortLag = cadence === 'monthly' ? 2 : cadence === 'weekly' ? 3 : 5;

    const baseFeatures = points.map((_, idx) => buildRowFeatures(points, peerValues, idx, shortLag, hp.emaSpan));
    const baseResult = evaluateStructuralFeatureSet(points, baseFeatures, { h, shortLag, minTrain, hp });

    let chosen = baseResult;
    let usedExogDrivers = [];

    if (exogenousSeries && typeof exogenousSeries === 'object') {
        const { activeDrivers, colsByDriver } = buildCausalExogFeatureMatrix(points, exogenousSeries, {
            feedLag,
            shortLag,
            cadence,
            now,
        });
        if (activeDrivers.length) {
            const exogFeatures = baseFeatures.map((row, idx) => [
                ...row,
                ...colsByDriver.map(col => col[idx]),
            ]);
            const exogHp = { ...hp, ridge: hp.ridge + 0.5 * activeDrivers.length };
            const exogResult = evaluateStructuralFeatureSet(points, exogFeatures, { h, shortLag, minTrain, hp: exogHp });
            const baseScore = baseResult.eligible ? baseResult.effectiveImpPct : -Infinity;
            const exogScore = exogResult.eligible ? exogResult.effectiveImpPct : -Infinity;
            if (exogResult.eligible && exogScore > baseScore + 0.15) {
                chosen = exogResult;
                usedExogDrivers = activeDrivers;
            }
        }
    }

    if (!chosen.forecast) return chosen;

    const baseModelName = peerCount >= 2 ? 'spatial_structural_conformal' : 'reversion_structural_conformal';
    return {
        eligible: chosen.eligible,
        model: usedExogDrivers.length ? `${baseModelName}_exog` : baseModelName,
        peerCount,
        exogenousDrivers: usedExogDrivers,
        forecast: chosen.forecast,
        evaluation: chosen.evaluation,
    };
}

module.exports = {
    buildCausalPeerSeries,
    assessStructuralProteinForecast,
};
