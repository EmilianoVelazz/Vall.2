'use strict';

const { usableProteinAudit, CALIBRATED_VARIANT } = require('./protein-audit-policy');
const { MODEL_VERSION } = require('./protein-forecast-policy');
const loss = rows => rows.reduce((n, r) => n + (r.probabilityUp - r.actualUp) ** 2, 0) / rows.length;
const shrink = (p, weight) => 0.5 + weight * (p - 0.5);

// Fit on earlier closed forecasts, then require improvement on separate later
// forecasts. Never pool countries, units, horizons or overlapping windows.
function fitProspectiveCalibration({ audit, symbol, horizonCode, unit, now = Date.now() } = {}) {
    const base = { applied: false, status: 'insufficient_sample', samples: 0, weight: 1 };
    if (!usableProteinAudit(audit, { now }) || audit.summary.variant !== CALIBRATED_VARIANT) {
        return { ...base, status: 'unverified_audit' };
    }
    const seen = new Set(), rows = [];
    const candidates = (audit.calibrationRecords || []).filter(r =>
        r.symbol === symbol && r.horizonCode === horizonCode && r.unit === unit
        && r.modelVersion === MODEL_VERSION && r.variant === CALIBRATED_VARIANT
        && [0, 1].includes(r.actualUp) && !r.flatActual
        && typeof r.probabilityUp === 'number' && r.probabilityUp >= 0 && r.probabilityUp <= 1
        && Date.parse(r.generatedAt) < Date.parse(r.targetAt)
        && Date.parse(r.evaluatedAt) >= Date.parse(r.targetAt)
        && Date.parse(r.evaluatedOn || r.recordedAt) <= now
        && Date.parse(r.evaluatedAt) <= Date.parse(r.evaluatedOn || r.recordedAt)
    ).sort((a, b) => a.generatedAt.localeCompare(b.generatedAt));
    for (const row of candidates) {
        if (seen.has(row.targetAt) || rows.length && Date.parse(rows.at(-1).targetAt) > Date.parse(row.generatedAt)) continue;
        rows.push(row); seen.add(row.targetAt);
    }
    base.samples = rows.length;
    if (rows.length < 24) return base;
    const split = Math.floor(rows.length / 2), tuning = rows.slice(0, split), validation = rows.slice(split);
    if (new Set(tuning.map(r => r.actualUp)).size < 2 || new Set(validation.map(r => r.actualUp)).size < 2) {
        return { ...base, status: 'insufficient_class_coverage' };
    }
    const score = (items, weight) => loss(items.map(r => ({ ...r, probabilityUp: shrink(r.probabilityUp, weight) })));
    // Prefer unchanged probabilities on ties.
    const weight = [1, 0.75, 0.5, 0.25, 0].sort((a, b) => score(tuning, a) - score(tuning, b))[0];
    const before = loss(validation), after = score(validation, weight);
    const applied = weight < 1 && after < before * 0.98;
    return { ...base, weight: applied ? weight : 1, applied, status: applied ? 'validated' : 'no_validation_gain',
        tuningSamples: tuning.length, validationSamples: validation.length,
        validationBrierBefore: before, validationBrierAfter: after,
        trainedThrough: rows.at(-1).targetAt, protocol: 'chronological_prospective_holdout_24_2pct_v1' };
}

module.exports = { fitProspectiveCalibration, shrink };
