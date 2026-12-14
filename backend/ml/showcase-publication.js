'use strict';

const { targetDate, seriesFreshness } = require('./protein-forecast-policy');

const cadenceFor = interval => ({ '1d': 'daily', '1wk': 'weekly', '1mo': 'monthly' })[interval];

// ARX horizons count target observations, so use the target asset's frequency,
// never the frequency of an exogenous driver. Older caches share that catalog.
function publishableMultivariateModels(snapshot, now = Date.now()) {
    const generated = Date.parse(snapshot?.generatedAt);
    const today = new Date(now).toISOString().slice(0, 10);
    return (snapshot?.multivariateModels || []).map(model => {
        const asset = snapshot.assets?.find(item => item.symbol === model.target);
        const interval = model.interval || asset?.interval;
        const cadence = cadenceFor(interval);
        const cutoff = model.cutoff;
        const validCutoff = typeof cutoff === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(cutoff)
            && Number.isFinite(Date.parse(cutoff)) && new Date(cutoff).toISOString().slice(0, 10) === cutoff;
        const freshness = seriesFreshness(validCutoff ? cutoff : null, cadence, now);
        const target = validCutoff && cadence && Number.isInteger(model.horizon) && model.horizon > 0 && model.horizon <= 20
            ? targetDate(cutoff, model.horizon, cadence) : null;
        const reasons = [];
        if (!Number.isFinite(generated) || generated > now || (validCutoff && Date.parse(cutoff) > generated)) reasons.push('invalid_generation_date');
        if (!validCutoff) reasons.push('invalid_observation_date');
        if (!cadence || !freshness.fresh) reasons.push('stale_or_unknown_frequency');
        if (!target || target <= today) reasons.push('target_not_in_future');
        if (model.targetDate && model.targetDate !== target) reasons.push('inconsistent_target_date');
        if (model.eligible !== true) reasons.push('historical_validation_rejected');
        const f = model.forecast;
        if (!f || ![f.value, f.lowerBound, f.upperBound].every(value => Number.isFinite(value) && value > 0)
            || f.lowerBound > f.value || f.value > f.upperBound) reasons.push('invalid_forecast');
        return { ...model, interval, cadence, targetDate: target, freshness,
            historicallyEligible: model.historicallyEligible ?? model.eligible === true,
            eligible: reasons.length === 0, publicationReasons: reasons,
            forecast: reasons.length ? null : { ...f, targetDate: target } };
    });
}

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
    const multivariateModels = publishableMultivariateModels(snapshot, now);
    const average = key => {
        const values = eligible.map(h => h.evaluation?.[key]).filter(Number.isFinite);
        return values.length ? Number((values.reduce((a, b) => a + b, 0) / values.length).toFixed(2)) : null;
    };
    return {
        ...snapshot,
        assets,
        multivariateModels,
        summary: {
            ...snapshot.summary,
            totalModelsEvaluated: all.length,
            eligibleModelsCount: eligible.length,
            abstainedModelsCount: all.length - eligible.length,
            avgImprovementPct: average('improvementPct'),
            avgDirectionAccuracyPct: average('directionAccuracyPct'),
            evaluationScope: 'historical_validation_of_current_forecasts',
            multivariateEligibleModelsCount: multivariateModels.filter(model => model.eligible).length,
            multivariateBeatsUnivariateCount: multivariateModels.filter(model => model.eligible && model.beatsUnivariate).length,
        },
    };
}

module.exports = { publishableShowcase, publishableMultivariateModels };
