'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { CACHE_DIR } = require('../lib/config');
const { validatedPriceSeries } = require('./validated-series');

const hash = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
function isVerifiedMexicanSniimSeries(series) {
    return series?.region === 'MX'
        && series.countryCode === 'MX'
        && ['cerdo', 'res', 'pollo', 'huevo'].includes(series.species)
        && series.currency === 'MXN'
        && series.unit === 'MXN/kg'
        && ['daily', 'weekly'].includes(series.cadence)
        && /^SNIIM\b/i.test(String(series.source || ''))
        && /^https:\/\/www\.economia-sniim\.gob\.mx\/SNIIM-Pecuarios-Nacionales\/(?:e_Can|e_Ent|e_Hue)\.asp$/i.test(String(series.url || ''));
}
const identity = series => hash([
    series.species,
    series.countryCode || series.country,
    series.market,
    series.category || series.basis,
    series.priceBasis,
    series.unit,
    series.cadence,
    series.source,
]);
const mean = values => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : null);
const round = value => (Number.isFinite(value) ? Number(value.toFixed(3)) : null);

function summarize(records) {
    const directional = records.filter(r => r.directionalHit != null);
    const pairs = records.filter(r => r.lastValue > 0 && r.actualValue > 0);
    const base = mean(pairs.map(r => Math.abs(r.lastValue - r.actualValue) / r.actualValue));
    const error = mean(pairs.map(r => Math.abs(r.predictedValue - r.actualValue) / r.actualValue));
    const covered = records.filter(r => r.intervalCovered != null);
    return {
        evaluations: records.length,
        directionalEvaluations: directional.length,
        directionalHitRatePct: directional.length ? round(mean(directional.map(r => r.directionalHit)) * 100) : null,
        avgMapePct: records.length ? round(mean(records.map(r => r.percentageError))) : null,
        avgBrierScore: round(mean(directional.map(r => (r.probabilityUp - r.actualUp) ** 2))),
        baselineImprovementPct: base > 0 ? round((1 - error / base) * 100) : null,
        conformal80CoveragePct: covered.length ? round(mean(covered.map(r => Number(r.intervalCovered))) * 100) : null,
    };
}

function reviewLocalProteinForecasts({ journal = { schemaVersion: 1, predictions: [], evaluations: [] }, artifact, seriesCatalog = [], now = Date.now() } = {}) {
    const result = structuredClone(journal);
    const seen = new Set(result.predictions.map(r => r.id));
    const today = new Date(now).toISOString().slice(0, 10);
    const issued = Date.parse(artifact?.generatedAt);
    const variant = artifact?.forecasts?.some(s => (s.horizons || []).some(h => h.validation?.probabilityCalibration?.selectionProtocol))
        ? 'causal_calibration_gated_12_2pct'
        : 'uncalibrated_or_legacy';
    const series = new Map(seriesCatalog.map(s => [s.symbol, s]));

    for (const forecast of artifact?.forecasts || []) {
        if (!Number.isFinite(forecast?.lastValue) || forecast.lastValue <= 0) continue;
        for (const h of forecast.horizons || []) {
            const source = series.get(forecast.symbol);
            if (!source || !h.eligible || !(issued <= now && now < Date.parse(h.targetDate))
                || !Number.isFinite(h.projectedValue) || h.projectedValue <= 0
                || !Number.isFinite(h.probUpPct)) {
                continue;
            }
            const id = hash([artifact.version, variant, forecast.symbol, h.code, h.targetDate, artifact.generatedAt]);
            if (seen.has(id)) continue;
            seen.add(id);
            result.predictions.push({
                id,
                variant,
                modelVersion: artifact.version,
                symbol: forecast.symbol,
                species: forecast.species,
                region: forecast.region,
                identity: identity(source),
                unit: forecast.unit,
                cadence: source.cadence,
                horizonCode: h.code,
                generatedAt: artifact.generatedAt,
                firstSeenAt: new Date(now).toISOString(),
                targetAt: h.targetDate,
                predictedValue: h.projectedValue,
                lastValue: forecast.lastValue,
                probabilityUp: h.probUpPct / 100,
                lower: h.low80,
                upper: h.high80,
            });
        }
    }

    const evaluated = new Set(result.evaluations.filter(record => {
        const source = series.get(record.symbol);
        return source?.priceType !== 'reported_range'
            && (!isVerifiedMexicanSniimSeries(source) || record.evaluatedAt === record.targetAt);
    }).map(r => r.id));
    let awaiting = 0;
    let awaitingExactTarget = 0;
    const awaitingObservationBySpecies = {};
    const awaitingExactTargetBySpecies = {};
    const awaitingWindowKeys = new Set();
    let future = 0;
    let revised = 0;
    const predictionWindow = record => [record.symbol, record.horizonCode, record.targetAt, record.identity].join('|');

    for (const pred of result.predictions) {
        if (evaluated.has(pred.id) || pred.modelVersion !== artifact?.version || pred.variant !== variant) continue;
        if (pred.targetAt > today) { future += 1; continue; }
        const source = series.get(pred.symbol);
        if (!source || identity(source) !== pred.identity) {
            awaiting += 1;
            awaitingWindowKeys.add(predictionWindow(pred));
            awaitingObservationBySpecies[pred.species] = (awaitingObservationBySpecies[pred.species] || 0) + 1;
            continue;
        }
        if (source.priceType === 'reported_range') {
            awaiting += 1;
            awaitingWindowKeys.add(predictionWindow(pred));
            awaitingObservationBySpecies[pred.species] = (awaitingObservationBySpecies[pred.species] || 0) + 1;
            continue;
        }
        const points = validatedPriceSeries(source.points, now);
        const exactTargetOnly = isVerifiedMexicanSniimSeries(source);
        const maxLag = pred.cadence === 'daily' ? 5 : pred.cadence === 'weekly' ? 5 : 31;
        const actual = points.find(point => exactTargetOnly
            ? point.date === pred.targetAt
            : point.date >= pred.targetAt
                && (Date.parse(point.date) - Date.parse(pred.targetAt)) / 86400000 <= maxLag
                && (pred.cadence !== 'monthly' || point.date.slice(0, 7) === pred.targetAt.slice(0, 7)));
        if (!actual) {
            awaiting += 1;
            awaitingWindowKeys.add(predictionWindow(pred));
            awaitingObservationBySpecies[pred.species] = (awaitingObservationBySpecies[pred.species] || 0) + 1;
            if (exactTargetOnly) {
                awaitingExactTarget += 1;
                awaitingExactTargetBySpecies[pred.species] = (awaitingExactTargetBySpecies[pred.species] || 0) + 1;
            }
            continue;
        }
        if (Math.max(Date.parse(pred.generatedAt), Date.parse(pred.firstSeenAt)) >= Date.parse(pred.targetAt)) {
            revised += 1;
            continue;
        }
        if (!Number.isFinite(pred.lastValue) || pred.lastValue <= 0) { revised += 1; continue; }
        const change = (actual.value - pred.lastValue) / pred.lastValue;
        const flat = Math.abs(change) < 0.0005;
        const actualUp = Number(change > 0);
        result.evaluations.push({
            ...pred,
            actualValue: actual.value,
            evaluatedAt: actual.date,
            evaluatedOn: new Date(now).toISOString(),
            actualUp,
            flatActual: flat,
            directionalHit: flat ? null : Number(Number(pred.probabilityUp >= 0.5) === actualUp),
            percentageError: Math.abs(pred.predictedValue - actual.value) / actual.value * 100,
            intervalCovered: Number.isFinite(pred.lower) && Number.isFinite(pred.upper)
                ? actual.value >= pred.lower && actual.value <= pred.upper
                : null,
        });
        evaluated.add(pred.id);
    }

    const changed = result.evaluations.filter(r =>
        r.modelVersion === artifact?.version
        && r.variant === variant
        && (series.get(r.symbol)?.points?.some(point => point.date === r.evaluatedAt && point.value !== r.actualValue)
            || series.get(r.symbol)?.revisions?.some(point => point.date === r.evaluatedAt))
    );
    const changedIds = new Set(changed.map(r => r.id));
    const verified = record => {
        const source = series.get(record.symbol);
        return source && record.identity === identity(source) && record.unit === source.unit
            && !record.synthetic && !record.testOnly && !/^(SYNTHETIC|FIXTURE|TEST)(?:$|[-_:])/i.test(record.symbol)
            && source.priceType !== 'reported_range'
            && (!isVerifiedMexicanSniimSeries(source) || record.evaluatedAt === record.targetAt)
            && Number.isFinite(record.actualValue) && record.actualValue > 0
            && source.points?.some(point => point.date === record.evaluatedAt && point.value === record.actualValue)
            && Date.parse(record.generatedAt) < Date.parse(record.targetAt)
            && Date.parse(record.firstSeenAt) < Date.parse(record.targetAt)
            && Date.parse(record.evaluatedAt) >= Date.parse(record.targetAt)
            && Date.parse(record.evaluatedOn) >= Date.parse(record.evaluatedAt) && Date.parse(record.evaluatedOn) <= now;
    };
    const unique = new Map();
    for (const record of result.evaluations
        .filter(r => r.modelVersion === artifact?.version && r.variant === variant && !changedIds.has(r.id) && verified(r))
        .sort((a, b) => a.generatedAt.localeCompare(b.generatedAt))) {
        const key = [record.symbol, record.horizonCode, record.targetAt, record.identity].join('|');
        if (!unique.has(key)) unique.set(key, record);
    }
    const current = [...unique.values()];
    const dueWindows = new Map();
    for (const pred of result.predictions) {
        if (pred.modelVersion !== artifact?.version || pred.variant !== variant || pred.targetAt > today) continue;
        const key = predictionWindow(pred);
        if (!dueWindows.has(key)) dueWindows.set(key, pred);
    }
    const evaluatedWindows = new Set(current.map(predictionWindow));
    const evaluationCoverage = {
        generatedAt: new Date(now).toISOString(),
        totalDue: dueWindows.size,
        evaluated: 0,
        pending: 0,
        awaitingObservation: 0,
        truncated: false,
        bySpecies: {},
        byHorizon: {},
    };
    const recordCoverage = (group, key, evaluatedResult, awaitingResult) => {
        const groupKey = String(key || 'desconocida');
        const item = group[groupKey] || (group[groupKey] = {
            totalDue: 0,
            evaluated: 0,
            pending: 0,
            awaitingObservation: 0,
        });
        item.totalDue += 1;
        if (evaluatedResult) item.evaluated += 1;
        else item.pending += 1;
        if (awaitingResult) item.awaitingObservation += 1;
    };
    for (const [key, pred] of dueWindows) {
        const evaluatedResult = evaluatedWindows.has(key);
        const awaitingResult = awaitingWindowKeys.has(key) && !evaluatedResult;
        if (evaluatedResult) evaluationCoverage.evaluated += 1;
        else evaluationCoverage.pending += 1;
        if (awaitingResult) evaluationCoverage.awaitingObservation += 1;
        recordCoverage(evaluationCoverage.bySpecies, pred.species, evaluatedResult, awaitingResult);
        recordCoverage(evaluationCoverage.byHorizon, pred.horizonCode, evaluatedResult, awaitingResult);
    }
    const by = field => Object.fromEntries(
        [...new Set(current.map(r => r[field]))].map(key => [key, summarize(current.filter(r => r[field] === key))])
    );
    const audit = {
        schemaVersion: 1,
        localOnly: true,
        origin: 'local_prospective_journal',
        generatedAt: new Date(now).toISOString(),
        summary: {
            ...summarize(current),
            totalEvaluated: current.length,
            modelVersion: artifact?.version,
            variant,
            evaluationScope: 'prospective_current_model_only',
            awaitingObservation: awaiting,
            awaitingObservationBySpecies,
            awaitingExactTarget,
            awaitingExactTargetBySpecies,
            evaluationCoverage,
            futureTargets: future,
            invalidProspectiveRecords: revised,
            revisedObservations: changed.length,
            trackedPredictions: result.predictions.filter(r => r.modelVersion === artifact?.version && r.variant === variant).length,
        },
        bySpecies: by('species'),
        byRegion: by('region'),
        byHorizon: by('horizonCode'),
        evaluationCoverage,
        feedbackBySymbol: by('symbol'),
        recentEvaluations: current.slice(-25).reverse(),
        calibrationRecords: current,
    };
    return { journal: result, audit };
}

function atomicWrite(file, data) {
    require('../lib/atomic-json').writeJsonAtomicSync(file, data, { spaces: 0 });
}

let cached = null;
let cachedKey = '';
let lastReview = 0;

function updateLocalProteinTracking({ artifact, seriesCatalog, now = Date.now(), force = false } = {}) {
    if (process.env.PROTEIN_ML_LOCAL_ONLY !== 'true') throw new Error('El seguimiento requiere el modo ML local.');
    const artifactKey = `${artifact?.version || ''}|${artifact?.generatedAt || ''}`;
    if (!force && cached && cachedKey === artifactKey && now - lastReview < 60000) return cached;

    const folder = CACHE_DIR;
    const file = path.join(folder, 'protein-local-journal.json');
    const corpusFile = path.join(folder, 'protein-ml-training-corpus.json');
    if (!seriesCatalog) {
        if (!fs.existsSync(corpusFile)) {
            const empty = reviewLocalProteinForecasts({ artifact, seriesCatalog: [], now }).audit;
            cached = empty;
            cachedKey = artifactKey;
            lastReview = now;
            return empty;
        }
        seriesCatalog = JSON.parse(fs.readFileSync(corpusFile, 'utf8')).seriesCatalog;
    }

    const release = require('./local-protein-lock').acquireLocalProteinLock(file + '.lock');
    try {
        let journal;
        try {
            journal = JSON.parse(fs.readFileSync(file, 'utf8'));
        } catch (error) {
            if (error.code !== 'ENOENT') throw error;
        }
        const reviewed = reviewLocalProteinForecasts({ journal, artifact, seriesCatalog, now });
        atomicWrite(file, reviewed.journal);
        atomicWrite(path.join(folder, 'protein-ml-closed-loop-audit.json'), reviewed.audit);
        if (process.env.VALL_ML_LOCAL_ONLY === 'true' && process.env.NODE_ENV !== 'test') {
            try { require('./ml-operations-store').mlOperationsStore.review(now); }
            catch (error) { if (error.code !== 'ML_LOCAL_BUSY') console.warn('[ml-lab] El seguimiento se revisará en la próxima actualización.'); }
        }
        cached = reviewed.audit;
        cachedKey = artifactKey;
        lastReview = now;
        return cached;
    } finally {
        release();
    }
}

module.exports = { reviewLocalProteinForecasts, updateLocalProteinTracking, atomicWrite };
