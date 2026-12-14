'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { CACHE_DIR } = require('../lib/config');
const { validatedPriceSeries } = require('./validated-series');
const { atomicWrite, updateLocalProteinTracking } = require('./local-protein-tracking');
const { acquireLocalProteinLock, isLocalLockActive } = require('./local-protein-lock');
const { isProteinTrainingRunning } = require('./protein-ml-runner');

let running = null;

function mergeSeriesWithRevisions(existingPoints, freshPoints, existingRevisions = [], nowIso = new Date().toISOString()) {
    const cleanOld = validatedPriceSeries(existingPoints);
    const cleanFresh = validatedPriceSeries(freshPoints);
    const merged = new Map(cleanOld.map(point => [point.date, point.value]));
    const revSeen = new Set(
        (Array.isArray(existingRevisions) ? existingRevisions : [])
            .map(r => `${r.date}|${r.previousValue}|${r.value}`)
    );
    const nextRevisions = [...(Array.isArray(existingRevisions) ? existingRevisions : [])];
    let additions = 0;
    let revisions = 0;

    for (const point of cleanFresh) {
        if (!merged.has(point.date)) {
            merged.set(point.date, point.value);
            additions += 1;
        } else if (merged.get(point.date) !== point.value) {
            const previousValue = merged.get(point.date);
            merged.set(point.date, point.value);
            const revKey = `${point.date}|${previousValue}|${point.value}`;
            if (!revSeen.has(revKey)) {
                revSeen.add(revKey);
                nextRevisions.push({ ...point, previousValue, detectedAt: nowIso });
                revisions += 1;
            }
        }
    }

    const points = [...merged]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([date, value]) => ({ date, value }));
    return { points, revisions: nextRevisions.slice(-200), additions, revisionCount: revisions };
}

async function refreshLocalProteinObservations() {
    if (process.env.PROTEIN_ML_LOCAL_ONLY !== 'true' || process.env.VALL_REPORT_STORAGE_LOCAL_ONLY !== 'true') {
        return { status: 'disabled' };
    }
    const improveLock = path.join(CACHE_DIR, '.protein-local-improve.lock');
    if (isProteinTrainingRunning() || isLocalLockActive(improveLock)) {
        return { status: 'training_in_progress' };
    }
    const corpusFile = path.join(CACHE_DIR, 'protein-ml-training-corpus.json');
    const forecastFile = path.join(CACHE_DIR, 'protein-ml-forecasts.json');
    if (!fs.existsSync(corpusFile) || !fs.existsSync(forecastFile)) {
        return { status: 'no_corpus' };
    }
    if (running) return running;

    running = (async () => {
        const { fetchMexicoSniimHistory, refreshToday, fetchDgAgriMultiYear, fetchUsdaAmsDaily } = require('../../scripts/train-protein-ml.cjs');
        const today = refreshToday();
        const sourceFailures = {};
        const loaded = await Promise.allSettled([
            fetchMexicoSniimHistory({
                monthsBack: 2,
                maxPlazasPerSpecies: 128,
                minObservations: 1,
                onRequestFailure: ({ species }) => { sourceFailures[`sniim:${species}`] = (sourceFailures[`sniim:${species}`] || 0) + 1; },
            }),
            fetchDgAgriMultiYear({ recentOnly: true }),
            fetchUsdaAmsDaily({ recentOnly: true }),
        ]);
        const mexico = loaded[0].status === 'fulfilled' ? loaded[0].value : [];
        const europe = loaded[1].status === 'fulfilled' ? loaded[1].value : [];
        const us = (loaded[2].status === 'fulfilled' ? loaded[2].value.series : [])
            .map(series => ({ ...series, points: series.points.filter(point => point.date < today) }));
        const recent = [...mexico, ...europe, ...us];
        const bySymbol = new Map(recent.map(s => [s.symbol, s]));

        // Adquirir lock sólo alrededor de la re-lectura, merge y escritura atómica del corpus.
        let additions = 0;
        let revisions = 0;
        let metadataChanges = 0;
        let latestCatalog = [];
        const releaseCorpus = acquireLocalProteinLock(corpusFile + '.lock');
        try {
            if (isProteinTrainingRunning() || isLocalLockActive(improveLock)) {
                return { status: 'training_in_progress' };
            }
            const corpus = JSON.parse(fs.readFileSync(corpusFile, 'utf8'));
            const nowIso = new Date().toISOString();
            corpus.seriesCatalog = (corpus.seriesCatalog || []).map(series => {
                const fresh = bySymbol.get(series.symbol);
                if (!fresh || fresh.unit !== series.unit || fresh.market !== series.market || fresh.category !== series.category
                    || fresh.source !== series.source || fresh.priceBasis !== series.priceBasis || fresh.cadence !== series.cadence
                    || fresh.species !== series.species || fresh.countryCode !== series.countryCode) {
                    return series;
                }
                const merged = mergeSeriesWithRevisions(series.points, fresh.points, series.revisions, nowIso);
                additions += merged.additions;
                revisions += merged.revisionCount;
                const priceType = fresh.priceType || series.priceType || 'reported_price';
                if (series.priceType !== priceType) metadataChanges += 1;
                return {
                    ...series,
                    priceType,
                    points: merged.points,
                    revisions: merged.revisions,
                };
            });
            latestCatalog = corpus.seriesCatalog;
            if (additions || revisions || metadataChanges) {
                corpus.observedAt = nowIso;
                atomicWrite(corpusFile, corpus);
            }
        } finally {
            releaseCorpus();
        }

        const artifact = JSON.parse(fs.readFileSync(forecastFile, 'utf8'));
        const audit = updateLocalProteinTracking({ artifact, seriesCatalog: latestCatalog, force: true });
        const sources = { mexico: mexico.length, europe: europe.length, us: us.length };
        const needed = new Set(
            (artifact.forecasts || [])
                .filter(series => series.available)
                .map(series => ({ MX: 'mexico', EU: 'europe', US: 'us' })[series.region])
                .filter(Boolean)
        );
        const missingSources = [...needed].filter(source => !sources[source]);
        const missingModelSeries = (artifact.forecasts || [])
            .filter(series => series.available && ['MX', 'US', 'EU'].includes(series.region) && !bySymbol.has(series.symbol))
            .map(series => series.symbol);
        const status = {
            status: loaded.some(result => result.status === 'rejected') || Object.keys(sourceFailures).length || missingSources.length || missingModelSeries.length ? 'partial' : 'ready',
            localOnly: true,
            checkedAt: new Date().toISOString(),
            sources,
            missingSources,
            missingModelSeries,
            sourceFailures,
            fetchedSeries: { mexico: mexico.length, europe: europe.length, us: us.length },
            newObservations: additions,
            revisions,
            metadataChanges,
            evaluated: audit.summary.totalEvaluated,
            evaluationCoverage: audit.evaluationCoverage,
        };
        atomicWrite(path.join(CACHE_DIR, 'protein-local-observer.json'), status);
        return status;
    })().finally(() => { running = null; });

    return running;
}

function startLocalProteinObserver() {
    if (process.env.PROTEIN_ML_LOCAL_ONLY !== 'true' || process.env.VALL_REPORT_STORAGE_LOCAL_ONLY !== 'true') {
        return null;
    }
    const run = () => void refreshLocalProteinObservations()
        .then(result => console.log('[ML local observaciones] ' + JSON.stringify(result)))
        .catch(() => console.warn('[ML local observaciones] No se pudo actualizar; se conserva el histórico local.'));
    const start = setTimeout(run, 5000);
    const interval = setInterval(run, 6 * 3600000);
    start.unref();
    interval.unref();
    return {
        stop() {
            clearTimeout(start);
            clearInterval(interval);
        },
    };
}

module.exports = { refreshLocalProteinObservations, startLocalProteinObserver, mergeSeriesWithRevisions };
