'use strict';

const { targetDate, seriesFreshness } = require('./protein-forecast-policy');

const cadenceFor = interval => ({ '1d': 'daily', '1wk': 'weekly', '1mo': 'monthly' })[interval];

function publishableShowcase(snapshot, now = Date.now()) {
    if (!snapshot || !Array.isArray(snapshot.assets)) return null;
    const generated = Date.parse(snapshot.generatedAt);
    const today = new Date(now).toISOString().slice(0, 10);
    const assets = snapshot.assets.map(asset => {
        const cadence = cadenceFor(asset.interval);
        const cutoffStr = typeof asset.cutoff === 'string' ? asset.cutoff : '';
        const cutoffMs = Date.parse(cutoffStr);
        const validCutoff = /^\d{4}-\d{2}-\d{2}$/.test(cutoffStr)
            && Number.isFinite(cutoffMs)
            && new Date(cutoffMs).toISOString().slice(0, 10) === cutoffStr;
        const freshness = seriesFreshness(validCutoff ? cutoffStr : null, cadence, now);
        const horizons = (asset.horizons || []).map(h => {
            const target = validCutoff && cadence && Number.isInteger(h.horizon) && h.horizon > 0 && h.horizon <= 252
                ? targetDate(cutoffStr, h.horizon, cadence)
                : null;
            const reasons = [];
            if (!Number.isFinite(generated) || generated > now || (validCutoff && cutoffMs > generated)) {
                reasons.push('invalid_generation_date');
            }
            if (!validCutoff) reasons.push('invalid_observation_date');
            if (!cadence || !freshness.fresh) reasons.push('stale_or_unknown_frequency');
            if (!target || target <= today) reasons.push('target_not_in_future');
            if (h.eligible !== true) reasons.push('historical_validation_rejected');
            const f = h.forecast;
            if (!f
                || ![f.value, f.lowerBound, f.upperBound].every(v => Number.isFinite(v) && v > 0)
                || f.lowerBound > f.value
                || f.value > f.upperBound) {
                reasons.push('invalid_forecast');
            }
            return {
                ...h,
                targetDate: target,
                historicallyEligible: h.eligible === true,
                eligible: reasons.length === 0,
                publicationReasons: reasons,
                forecast: reasons.length ? null : { ...f, targetDate: target },
            };
        });
        return { ...asset, freshness, horizons };
    });

    const all = assets.flatMap(a => a.horizons);
    const eligible = all.filter(h => h.eligible);
    const average = key => {
        const values = eligible.map(h => h.evaluation?.[key]).filter(Number.isFinite);
        return values.length ? Number((values.reduce((a, b) => a + b, 0) / values.length).toFixed(2)) : null;
    };
    return {
        ...snapshot,
        assets,
        summary: {
            ...snapshot.summary,
            totalModelsEvaluated: all.length,
            eligibleModelsCount: eligible.length,
            abstainedModelsCount: all.length - eligible.length,
            avgImprovementPct: average('improvementPct'),
            avgDirectionAccuracyPct: average('directionAccuracyPct'),
            evaluationScope: 'historical_validation_of_current_forecasts',
        },
    };
}

module.exports = { publishableShowcase };
