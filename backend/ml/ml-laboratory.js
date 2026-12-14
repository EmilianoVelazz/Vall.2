'use strict';

const crypto = require('node:crypto');
const { seriesFreshness, MODEL_VERSION, VALIDATION_PROTOCOL } = require('./protein-forecast-policy');
const { publishableShowcase } = require('./showcase-publication');
const { validatedPriceSeries } = require('./validated-series');
const hash = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const day = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
    && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
const mean = values => values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
const percent = (value, actual) => Math.abs(value - actual) / actual * 100;
const finite = value => typeof value === 'number' && Number.isFinite(value);
const positive = value => finite(value) && value > 0;
const cadenceFor = interval => ({ '1d': 'daily', '1wk': 'weekly', '1mo': 'monthly' })[interval];
const FAMILIES = new Set(['protein', 'general']);
const LAB_POLICY = Object.freeze({ minimumPairs: 30, minimumPairsPerMarket: 12, minimumImprovementPct: 2, bootstrapSamples: 1000 });

function seriesIdentity(series, family) {
    return hash([family, series.symbol, series.species || null, series.countryCode || series.country || null,
        series.market || null, series.category || series.basis || null, series.priceBasis || null,
        series.unit, series.cadence || cadenceFor(series.interval), series.source]);
}

function predictionSpecies(prediction) {
    if (prediction.species) return prediction.species;
    const match = String(prediction.symbol || '').match(/(?:^|[-_])(CERDO|PORK|RES|BEEF|POLLO|POULTRY|CHICKEN|HUEVO|EGGS?)(?:[-_]|$)/i);
    return ({
        cerdo: 'cerdo', pork: 'cerdo', res: 'res', beef: 'res',
        pollo: 'pollo', poultry: 'pollo', chicken: 'pollo',
        huevo: 'huevo', egg: 'huevo', eggs: 'huevo',
    })[match?.[1]?.toLowerCase()] || 'sin_especie';
}

function artifactForecasts(family, artifact, now = Date.now()) {
    if (!FAMILIES.has(family)) throw Error('Familia ML inválida.');
    const stamp = Date.parse(artifact?.generatedAt), today = new Date(now).toISOString().slice(0, 10);
    if (!Number.isFinite(stamp) || stamp > now || artifact.testOnly || artifact.synthetic) return [];
    if (family === 'protein' && (artifact.version !== MODEL_VERSION || artifact.validationProtocol !== VALIDATION_PROTOCOL)) return [];
    const published = family === 'general' ? publishableShowcase(artifact, now) : null;
    const data = family === 'general' ? [...(published?.assets || []), ...(published?.multivariateModels || []).filter(m => m.eligible).map(m => {
        const asset = published.assets.find(a => a.symbol === m.target);
        return asset ? { ...asset, cutoff: m.cutoff, lastValue: m.lastValue, label: asset.label + ' · multivariable',
            horizons: [{ ...m, code: 'ARX ' + m.horizon }] } : null;
    }).filter(Boolean)] : artifact.forecasts;
    return (Array.isArray(data) ? data : []).flatMap(s => {
        const cadence = s.cadence || cadenceFor(s.interval), cutoff = s.lastDate || s.cutoff;
        if (!day(cutoff) || Date.parse(cutoff) > stamp || !seriesFreshness(cutoff, cadence, now).fresh
            || !positive(s.lastValue) || !s.unit || /^(SYNTHETIC|FIXTURE|TEST)(?:$|[-_:])/i.test(s.symbol || '')) return [];
        return (s.horizons || []).filter(h => h.eligible === true && day(h.targetDate) && h.targetDate > today
            && (family !== 'protein' || h.validation?.protocol === VALIDATION_PROTOCOL)).map(h => {
            const value = family === 'protein' ? h.projectedValue : h.forecast?.value;
            if (!positive(value)) return null;
            const probability = family === 'protein' && finite(h.probUpPct) ? h.probUpPct / 100 : null;
            const item = { family, symbol: s.symbol, label: s.label || s.symbol, species: s.species || null,
                region: s.region || null, unit: s.unit,
                cadence, identity: seriesIdentity(s, family), cutoff, targetAt: h.targetDate,
                horizon: String(h.code || h.horizon), lastValue: s.lastValue, value,
                probability: finite(probability) && probability >= 0 && probability <= 1 ? probability : null,
                lower: family === 'protein' ? h.low80 : h.forecast?.lowerBound,
                upper: family === 'protein' ? h.high80 : h.forecast?.upperBound };
            return { ...item, window: hash([item.symbol, item.identity, item.unit, item.cutoff, item.horizon, item.targetAt]) };
        }).filter(Boolean);
    });
}

function emptyLaboratory() {
    return { schemaVersion: 1, experiments: {}, models: {}, predictions: [], evaluations: [], revisions: [], history: [] };
}

function captureForecasts(state, { family, modelId, artifact, now = Date.now() }) {
    if (!state.models[modelId] || state.models[modelId].family !== family) throw Error('Modelo no registrado.');
    const result = structuredClone(state), seen = new Set(result.predictions.map(p => p.id));
    for (const forecast of artifactForecasts(family, artifact, now)) {
        const id = hash([modelId, forecast.window]);
        if (seen.has(id)) continue; // A forecast and its baseline are immutable after first registration.
        result.predictions.push({ ...forecast, id, modelId, artifactId: hash(artifact),
            issuedAt: artifact.generatedAt, firstSeenAt: new Date(now).toISOString() });
        seen.add(id);
    }
    if (result.predictions.length > 20000) throw Object.assign(Error('El laboratorio requiere archivar su historial antes de registrar más pronósticos.'), { code: 'ML_LAB_CAPACITY' });
    return result;
}

function reviewForecasts(state, { catalogs, now = Date.now() }) {
    const result = structuredClone(state), evaluated = new Map(result.evaluations.map(e => [e.predictionId, e]));
    const revised = new Set(result.revisions.map(r => r.predictionId));
    const series = new Map(Object.entries(catalogs).flatMap(([family, rows]) => rows.map(s => [seriesIdentity(s, family), s])));
    for (const prediction of result.predictions) {
        if (!positive(prediction.value) || !positive(prediction.lastValue) || !day(prediction.targetAt)
            || !(Date.parse(prediction.issuedAt) <= Date.parse(prediction.firstSeenAt)
                && Date.parse(prediction.firstSeenAt) < Date.parse(prediction.targetAt))) continue;
        const source = series.get(prediction.identity);
        if (!source || source.unit !== prediction.unit) continue;
        const points = validatedPriceSeries(source.points || source.recentHistory || [], now);
        const previous = evaluated.get(prediction.id);
        if (previous) {
            const observation = points.find(p => p.date === previous.observedAt);
            if (!revised.has(prediction.id) && (observation && observation.value !== previous.actual
                || source.revisions?.some(p => p.date === previous.observedAt))) {
                result.revisions.push({ predictionId: prediction.id, detectedAt: new Date(now).toISOString(), reason: 'source_revision' });
                revised.add(prediction.id);
            }
            continue;
        }
        const tolerance = prediction.cadence === 'monthly' ? 31 : 5;
        const observation = points.find(p => p.date >= prediction.targetAt
            && Date.parse(p.date) - Date.parse(prediction.targetAt) <= tolerance * 86400000
            && (prediction.cadence !== 'monthly' || p.date.slice(0, 7) === prediction.targetAt.slice(0, 7)));
        if (!observation || source.revisions?.some(p => p.date === observation.date)) continue;
        const entry = { predictionId: prediction.id, actual: observation.value, observedAt: observation.date,
            recordedAt: new Date(now).toISOString() };
        result.evaluations.push(entry); evaluated.set(prediction.id, entry);
    }
    result.reviewedAt = new Date(now).toISOString();
    return result;
}

function scores(pairs, key) {
    if (!pairs.length) return { observations: 0, mapePct: null, directionAccuracyPct: null, brier: null };
    const directional = pairs.filter(p => Math.abs(p.actual - p.baseline) / p.baseline >= .0005);
    const probabilities = directional.filter(p => finite(p[key + 'Probability']));
    return { observations: pairs.length, mapePct: mean(pairs.map(p => percent(p[key], p.actual))),
        directionAccuracyPct: directional.length ? mean(directional.map(p => Number(Math.sign(p[key] - p.baseline) === Math.sign(p.actual - p.baseline)))) * 100 : null,
        brier: probabilities.length ? mean(probabilities.map(p => (p[key + 'Probability'] - Number(p.actual > p.baseline)) ** 2)) : null };
}

function improvement(pairs, reference) {
    const baseline = mean(pairs.map(p => percent(p[reference], p.actual)));
    return baseline > 0 ? (1 - mean(pairs.map(p => percent(p.candidate, p.actual))) / baseline) * 100 : null;
}

// Reproducible paired resampling; only non-overlapping windows enter the sample.
function confidenceLower(pairs, reference) {
    if (!pairs.length) return null;
    const differences = pairs.map(p => percent(p[reference], p.actual) - percent(p.candidate, p.actual));
    let seed = 20261209;
    const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
    const samples = Array.from({ length: LAB_POLICY.bootstrapSamples }, () => {
        let sum = 0;
        for (let i = 0; i < differences.length; i++) sum += differences[Math.floor(random() * differences.length)];
        return sum / differences.length;
    }).sort((a, b) => a - b);
    return samples[Math.floor(samples.length * .025)];
}

function compareModels(state, family, now = Date.now()) {
    const experiment = state.experiments[family] || {}, active = state.models[experiment.activeModelId] || null;
    const candidate = state.models[experiment.candidateModelId] || null;
    const summary = { family, active, candidate, policy: LAB_POLICY, scope: 'prospective_paired_non_overlapping',
        recorded: state.predictions.filter(p => p.family === family).length, reviewedAt: state.reviewedAt || null };
    const reasons = [], byWindow = new Map(), evaluated = new Map(state.evaluations.map(e => [e.predictionId, e]));
    const revised = new Set(state.revisions.map(r => r.predictionId));
    const validEvaluation = (prediction, evaluation) => evaluation && !revised.has(prediction.id)
        && positive(evaluation.actual) && Date.parse(prediction.issuedAt) <= Date.parse(prediction.firstSeenAt)
        && Date.parse(prediction.firstSeenAt) < Date.parse(prediction.targetAt)
        && Date.parse(evaluation.observedAt) >= Date.parse(prediction.targetAt)
        && Date.parse(evaluation.recordedAt) >= Date.parse(evaluation.observedAt) && Date.parse(evaluation.recordedAt) <= now;
    const requiredGroups = new Map();
    for (const p of state.predictions.filter(p => p.family === family)) {
        if (![active?.id, candidate?.id].includes(p.modelId)) continue;
        const groupKey = hash([p.identity, p.horizon]);
        requiredGroups.set(groupKey, { species: predictionSpecies(p), horizon: p.horizon, symbol: p.symbol });
        const window = byWindow.get(p.window) || {};
        window[p.modelId === active?.id ? 'active' : 'candidate'] = p;
        byWindow.set(p.window, window);
    }
    let pending = 0, unmatched = 0;
    const pairs = [];
    for (const w of byWindow.values()) {
        if (!w.active || !w.candidate) { unmatched++; continue; }
        const a = evaluated.get(w.active.id), b = evaluated.get(w.candidate.id);
        if (!validEvaluation(w.active, a) || !validEvaluation(w.candidate, b)) { pending++; continue; }
        if (a.actual !== b.actual || a.observedAt !== b.observedAt || w.active.lastValue !== w.candidate.lastValue) continue;
        pairs.push({ symbol: w.active.symbol, label: w.active.label, species: predictionSpecies(w.active),
            unit: w.active.unit, group: hash([w.active.identity, w.active.horizon]),
            horizon: w.active.horizon, cutoff: w.active.cutoff, targetAt: w.active.targetAt, actual: a.actual,
            baseline: w.active.lastValue, active: w.active.value, candidate: w.candidate.value,
            activeProbability: w.active.probability, candidateProbability: w.candidate.probability });
    }
    const groups = new Map();
    for (const p of pairs.sort((a, b) => a.cutoff.localeCompare(b.cutoff))) {
        const group = groups.get(p.group) || [];
        if (!group.length || group.at(-1).targetAt <= p.cutoff) group.push(p);
        groups.set(p.group, group);
    }
    const independent = [...groups.values()].flat();
    const eligibleGroups = [...groups.values()].filter(p => p.length >= LAB_POLICY.minimumPairsPerMarket);
    if (!candidate) reasons.push('no_candidate');
    if (independent.length < LAB_POLICY.minimumPairs) reasons.push('insufficient_pairs');
    if (!eligibleGroups.length || [...requiredGroups.keys()].some(key => (groups.get(key)?.length || 0) < LAB_POLICY.minimumPairsPerMarket)) reasons.push('insufficient_market_samples');
    const activeScore = scores(independent, 'active'), candidateScore = scores(independent, 'candidate');
    const versusActive = improvement(independent, 'active'), versusBaseline = improvement(independent, 'baseline');
    if (!(versusActive >= LAB_POLICY.minimumImprovementPct && versusBaseline >= LAB_POLICY.minimumImprovementPct)) reasons.push('no_price_advantage');
    if (candidateScore.brier != null && (candidateScore.brier >= .25 || activeScore.brier != null && candidateScore.brier > activeScore.brier)) reasons.push('probabilities_regressed');
    if (eligibleGroups.some(p => !(improvement(p, 'active') >= 0 && improvement(p, 'baseline') >= 0))) reasons.push('market_regression');
    const lowerActive = independent.length >= LAB_POLICY.minimumPairs ? confidenceLower(independent, 'active') : null;
    const lowerBaseline = independent.length >= LAB_POLICY.minimumPairs ? confidenceLower(independent, 'baseline') : null;
    if (!(lowerActive > 0 && lowerBaseline > 0)) reasons.push('uncertain_advantage');
    const speciesHorizonKeys = new Map();
    for (const group of requiredGroups.values()) {
        const key = `${group.species}|${group.horizon}`;
        const value = speciesHorizonKeys.get(key) || { species: group.species, horizon: group.horizon, markets: new Set() };
        value.markets.add(group.symbol);
        speciesHorizonKeys.set(key, value);
    }
    const speciesHorizon = [...speciesHorizonKeys.values()].map(scope => {
        const scopePairs = independent.filter(pair => pair.species === scope.species && pair.horizon === scope.horizon);
        const scopeEvaluated = pairs.filter(pair => pair.species === scope.species && pair.horizon === scope.horizon);
        const marketsWithPairs = new Set(scopePairs.map(pair => pair.symbol));
        return {
            species: scope.species,
            horizon: scope.horizon,
            markets: scope.markets.size,
            marketsWithPairs: marketsWithPairs.size,
            pairs: scopePairs.length,
            matchedEvaluated: scopeEvaluated.length,
            active: scores(scopePairs, 'active'),
            candidate: scores(scopePairs, 'candidate'),
            baseline: scores(scopePairs, 'baseline'),
            improvementVsActivePct: improvement(scopePairs, 'active'),
            improvementVsBaselinePct: improvement(scopePairs, 'baseline'),
        };
    }).sort((a, b) => a.species.localeCompare(b.species) || a.horizon.localeCompare(b.horizon));
    return { ...summary, pairs: independent.length, matchedEvaluated: pairs.length, pending, unmatched,
        revisions: revised.size, activeScore, candidateScore, baselineScore: scores(independent, 'baseline'),
        improvementVsActivePct: versusActive, improvementVsBaselinePct: versusBaseline,
        confidenceLower: { active: lowerActive, baseline: lowerBaseline },
        speciesHorizon,
        groups: [...groups.values()].map(p => ({ symbol: p[0].symbol, horizon: p[0].horizon, pairs: p.length,
            active: scores(p, 'active'), candidate: scores(p, 'candidate'), baseline: scores(p, 'baseline') })),
        promotion: { eligible: reasons.length === 0, reasons: [...new Set(reasons)] },
        recentPairs: independent.slice(-12).reverse() };
}

module.exports = { hash, LAB_POLICY, FAMILIES, seriesIdentity, artifactForecasts, emptyLaboratory, captureForecasts, reviewForecasts, compareModels };
