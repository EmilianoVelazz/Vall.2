'use strict';

const clamp = p => Math.min(0.98, Math.max(0.02, p));
// Encogimiento hacia 0.50 (neutral): preserva siempre el signo de la señal
// direccional y evita voltear los signos de las atribuciones SHAP.
const candidates = [1, 0.75, 0.5, 0.25, 0].map(weight => ({ weight, toward: 'neutral' }));

function applyCalibration(probability, prior, fit) {
    const toward = fit.toward === 'prior' && Number.isFinite(prior) ? prior : 0.5;
    return clamp(fit.weight * probability + (1 - fit.weight) * toward);
}

function fitCalibration(rows, asOf) {
    const known = rows.filter(row =>
        row.targetDate <= asOf
        && Number.isFinite(row.rawProbabilityUp ?? row.probabilityUp)
        && [0, 1].includes(row.actualUp)
    );
    const trainedThrough = known.map(row => row.targetDate).sort().at(-1) || null;
    if (known.length < 12 || !known.some(row => row.actualUp === 0) || !known.some(row => row.actualUp === 1)) {
        return { weight: 1, toward: 'neutral', samples: known.length, trainedThrough };
    }
    let best = { weight: 1, toward: 'neutral' };
    let score = Infinity;
    for (const candidate of candidates) {
        const loss = known.reduce((sum, row) => {
            const pred = applyCalibration(row.rawProbabilityUp ?? row.probabilityUp, row.baselineProbabilityUp, candidate);
            return sum + (pred - row.actualUp) ** 2;
        }, 0) / known.length + 0.01 * (1 - candidate.weight) ** 2;
        if (loss < score - 1e-12) {
            score = loss;
            best = candidate;
        }
    }
    return { ...best, samples: known.length, trainedThrough };
}

function scaleAttribution(logOddsAttribution, weight) {
    if (!logOddsAttribution || typeof logOddsAttribution !== 'object' || weight === 1) return logOddsAttribution;
    const scaled = {};
    for (const [key, val] of Object.entries(logOddsAttribution)) {
        if (Number.isFinite(val)) {
            scaled[key] = Number((val * weight).toFixed(6));
        } else if (Array.isArray(val)) {
            scaled[key] = val.map(item => (Number.isFinite(item) ? Number((item * weight).toFixed(6)) : item));
        } else {
            scaled[key] = val;
        }
    }
    return scaled;
}

function calibrateMetaResult(meta, asOf, prior = 0.5) {
    if (!meta?.available) return meta;
    const raw = meta.evaluationWindows || [];
    const windows = [];
    const gate = (history, cutoff) => {
        const known = history.filter(row => row.targetDate <= cutoff && row.calibrationSamples >= 12);
        if (known.length < 12) return false;
        const loss = key => known.reduce((sum, row) => sum + (row[key] - row.actualUp) ** 2, 0) / known.length;
        return loss('candidateProbabilityUp') < loss('rawProbabilityUp') * 0.98;
    };

    let calibratedWindowsCount = 0;
    for (const row of raw) {
        const fit = fitCalibration(raw.filter(other => other.cutoff < row.cutoff), row.cutoff);
        const candidate = applyCalibration(row.probabilityUp, row.baselineProbabilityUp, fit);
        const adopt = gate(windows, row.cutoff);
        if (adopt && fit.weight < 1) calibratedWindowsCount += 1;
        windows.push({
            ...row,
            rawProbabilityUp: row.probabilityUp,
            candidateProbabilityUp: candidate,
            calibrationSamples: fit.samples,
            probabilityUp: adopt ? candidate : row.probabilityUp,
            calibrationTrainedThrough: fit.trainedThrough,
        });
    }
    if (!windows.length || windows.some(row => ![0, 1].includes(row.actualUp))) return meta;

    const mean = values => values.reduce((a, b) => a + b, 0) / values.length;
    const round = (v, n = 4) => Number(v.toFixed(n));
    const brier = mean(windows.map(row => (row.probabilityUp - row.actualUp) ** 2));
    const rawBrier = mean(windows.map(row => (row.rawProbabilityUp - row.actualUp) ** 2));
    const baseline = mean(windows.map(row => (row.baselineProbabilityUp - row.actualUp) ** 2));
    const fit = fitCalibration(raw, asOf);
    const adopt = gate(windows, asOf);
    const adopted = adopt && fit.weight < 1;
    const p = adopted ? applyCalibration(meta.probUp, prior, fit) : meta.probUp;
    const logOddsAttribution = adopted
        ? scaleAttribution(meta.logOddsAttribution, fit.weight)
        : meta.logOddsAttribution;

    return {
        ...meta,
        probUp: round(p),
        probUpPct: round(p * 100, 1),
        probDownPct: round((1 - p) * 100, 1),
        ...(logOddsAttribution !== undefined ? { logOddsAttribution } : {}),
        directionalAccuracyPct: round(mean(windows.map(row => Number(Number(row.probabilityUp >= 0.5) === row.actualUp))) * 100, 1),
        brierScore: round(brier),
        brierSkillPct: baseline > 0 ? round((1 - brier / baseline) * 100, 1) : null,
        neutralBrierSkillPct: round((1 - brier / 0.25) * 100, 1),
        evaluationWindows: windows,
        calibration: {
            method: 'causal_regularized_shrink_v1',
            ...fit,
            adopted,
            calibratedWindowsCount,
            selectionProtocol: 'at_least_12_closed_candidate_results_and_2pct_brier_gain',
            rawBrierScore: round(rawBrier),
            calibratedBrierScore: round(brier),
            improvementPct: rawBrier > 0 ? round((1 - brier / rawBrier) * 100, 2) : null,
        },
    };
}

module.exports = { fitCalibration, applyCalibration, scaleAttribution, calibrateMetaResult };
