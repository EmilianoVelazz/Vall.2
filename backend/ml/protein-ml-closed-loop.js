'use strict';

// ============================================================================
// Servicio Closed-Loop para el Motor ML de Proteínas (VALLNews / Dokploy DB)
//
// Responsabilidades:
//  1) Auditar pronósticos vencidos (target_at <= hoy) en Dokploy PostgreSQL
//     comparándolos contra el precio real observado en `forecast_observations`
//     y guardando los resultados inmutables en `forecast_evaluations`.
//  2) Calcular métricas reales de desempeño en producción (tasa de acierto
//     direccional, cobertura empírica Conformal P80, Brier real, MAPE real)
//     por símbolo, especie y región.
//  3) Generar factores de calibración adaptativa (liveShrinkage y bandScale)
//     que retroalimentan a `protein-ml-engine.js` en cada reentrenamiento.
//  4) Ejecutar el ciclo automático completo (ingesta -> auditoría -> calibración
//     -> reentrenamiento -> persistencia) con bloqueo anti-concurrencia.
// ============================================================================

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { CALIBRATED_VARIANT, usableProteinAudit } = require('./protein-audit-policy');
const { createClient } = require('@supabase/supabase-js');

require('dotenv').config({ path: path.resolve(__dirname, '../.env'), quiet: true });
require('dotenv').config({ path: path.resolve(__dirname, '../../.env.local'), quiet: true });
require('../lib/tls-trust').configureSystemTrust();

const AUDIT_CACHE_FILE = path.resolve(__dirname, '../cache/protein-ml-closed-loop-audit.json');
const DAY_MS = 86_400_000;

let cachedClient = null;
let runningCycle = null;

function getDokployClient() {
    if(process.env.PROTEIN_ML_LOCAL_ONLY==='true' || process.env.VALL_ML_LOCAL_ONLY==='true')return null;
    if (cachedClient) return cachedClient;
    const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!url || !key) return null;
    cachedClient = createClient(url, key, {
        auth: { persistSession: false, autoRefreshToken: false },
        global: { fetch: (u, opts = {}) => fetch(u, { ...opts, signal: opts.signal || AbortSignal.timeout(20000) }) },
    });
    return cachedClient;
}

const round = (v, d = 2) => (Number.isFinite(v) ? Number(v.toFixed(d)) : null);
const mean = arr => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0);
const { FLAT_DEADBAND_PCT, MATCH_TOLERANCE_DAYS } = require('./data-contract');

function maxLagDaysForInterval(intervalCode) {
    if (intervalCode === '1d') return MATCH_TOLERANCE_DAYS.daily;
    if (intervalCode === '1wk') return MATCH_TOLERANCE_DAYS.weekly;
    return MATCH_TOLERANCE_DAYS.monthly;
}
function isVerifiedMexicanSniimSeries(identity) {
    return identity?.countryCode === 'MX'
        && ['pork', 'beef', 'poultry', 'eggs'].includes(identity.productId)
        && identity.currency === 'MXN'
        && identity.unit === 'MXN/kg'
        && ['daily', 'weekly'].includes(identity.frequency)
        && /^SNIIM\b/i.test(String(identity.source || ''))
        && /^https:\/\/www\.economia-sniim\.gob\.mx\/SNIIM-Pecuarios-Nacionales\/(?:e_Can|e_Ent|e_Hue)\.asp$/i.test(String(identity.sourceEndpoint || ''));
}
function isSniimRangeProxySymbol(symbol) {
    return /^MX-SNIIM-(?:CERDO|RES)-/i.test(String(symbol || ''));
}

// ── 1. Auditar pronósticos vencidos contra observaciones reales ────────────
async function evaluateDueProteinPredictions({ supabase = getDokployClient(), now = Date.now(), limit = 400 } = {}) {
    if (!supabase) return { status: 'disabled', evaluated: 0, skipped: 0, pendingDue: 0, coverage: null };
    const todayIso = new Date(now).toISOString().slice(0, 10);

    // Fetch matured predictions from MARRANAS (including legacy protein-ml% runs for continuity)
    const { data: preds, error: predErr } = await supabase
        .from('forecast_predictions')
        .select('id, forecast_run_id, symbol, interval_code, generated_at, target_at, horizon_code, predicted_value, predicted_change_pct, lower_bound, upper_bound, probability_up, evidence, forecast_runs!inner(model_name, model_version, parameters)')
        .lte('target_at', todayIso)
        .or('model_version.ilike.marranas-ml%,model_version.ilike.protein-ml%,model_version.ilike.orion-protein-ml%', { foreignTable: 'forecast_runs' })
        .order('target_at', { ascending: false })
        .limit(limit);

    if (predErr) throw predErr;
    const rows = Array.isArray(preds) ? preds : [];
    if (!rows.length) {
        return { status: 'connected', evaluated: 0, skipped: 0, pendingDue: 0, coverage: { generatedAt: new Date(now).toISOString(), totalDue: 0, evaluated: 0, pending: 0, awaitingObservation: 0, truncated: false, bySpecies: {}, byHorizon: {} } };
    }

    // Check which prediction_ids are already evaluated
    const predIds = rows.map(r => r.id);
    const existingSet = new Set();
    for (let i = 0; i < predIds.length; i += 100) {
        const { data: ex, error: exErr } = await supabase
            .from('forecast_evaluations')
            .select('prediction_id')
            .in('prediction_id', predIds.slice(i, i + 100));
        if (exErr) throw exErr;
        for (const row of ex || []) existingSet.add(row.prediction_id);
    }

    const due = rows.filter(r => !existingSet.has(r.id));
    let evaluated = 0;
    let skipped = 0;
    const awaitingObservationIds = new Set();

    // Agrupar pronósticos vencidos por (symbol, interval_code) para evitar N+1 consultas.
    const groups = new Map();
    for (const pred of due) {
        const physicalSeriesKey = pred.evidence?.physicalSeriesKey;
        if (pred.evidence?.priceType === 'reported_range' || isSniimRangeProxySymbol(pred.symbol)) {
            skipped += 1;
            awaitingObservationIds.add(pred.id);
            continue;
        }
        const validPhysicalKey = typeof physicalSeriesKey === 'string' && /^[a-f0-9]{64}$/.test(physicalSeriesKey);
        if (physicalSeriesKey != null && (!validPhysicalKey || !String(pred.symbol || '').startsWith('MX-SNIIM-'))) {
            skipped += 1;
            continue;
        }
        const verifiedPhysicalKey = validPhysicalKey ? physicalSeriesKey : null;
        const key = `${pred.symbol || ''}\0${pred.interval_code || ''}\0${verifiedPhysicalKey || ''}`;
        if (!groups.has(key)) groups.set(key, {
            symbol: pred.symbol,
            intervalCode: pred.interval_code,
            physicalSeriesKey: verifiedPhysicalKey,
            items: [],
        });
        groups.get(key).items.push(pred);
    }

    const parseIsoDay = raw => {
        const day = String(raw || '').slice(0, 10);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
        const ms = Date.parse(`${day}T00:00:00Z`);
        return Number.isFinite(ms) ? { day, ms } : null;
    };

    const recordsToUpsert = [];
    for (const group of groups.values()) {
        const exactTargetOnly = Boolean(group.physicalSeriesKey);
        const lagMs = exactTargetOnly ? 0 : maxLagDaysForInterval(group.intervalCode) * DAY_MS;
        let minTargetAt = null;
        let maxEndDate = null;
        for (const pred of group.items) {
            const parsedTarget = parseIsoDay(pred.target_at);
            if (!parsedTarget) continue;
            if (!minTargetAt || parsedTarget.day < minTargetAt) minTargetAt = parsedTarget.day;
            const endIso = new Date(parsedTarget.ms + lagMs).toISOString().slice(0, 10);
            const cappedEnd = endIso <= todayIso ? endIso : todayIso;
            if (!maxEndDate || cappedEnd > maxEndDate) maxEndDate = cappedEnd;
        }
        if (!minTargetAt || !maxEndDate) {
            skipped += group.items.length;
            continue;
        }

        let obsQuery;
        if (group.physicalSeriesKey) {
            if (!String(group.symbol || '').startsWith('MX-SNIIM-')) {
                skipped += group.items.length;
                continue;
            }
            const { data: seriesRow, error: seriesError } = await supabase
                .from('orion_market_series')
                .select('identity')
                .eq('key', group.physicalSeriesKey)
                .maybeSingle();
            const identity = seriesRow?.identity;
            if (seriesError || !isVerifiedMexicanSniimSeries(identity)) {
                skipped += group.items.length;
                continue;
            }
            obsQuery = supabase
                .from('orion_market_observations')
                .select('date,value')
                .eq('series_key', group.physicalSeriesKey)
                .eq('revised', false)
                .gte('date', minTargetAt)
                .lte('date', maxEndDate)
                .lte('date', todayIso)
                .order('date', { ascending: true })
                .limit(2000);
        } else {
            obsQuery = supabase
                .from('forecast_observations')
                .select('value, observed_at')
                .eq('symbol', group.symbol)
                .eq('interval_code', group.intervalCode)
                .gte('observed_at', minTargetAt)
                .lte('observed_at', maxEndDate)
                .lte('observed_at', todayIso)
                .order('observed_at', { ascending: true })
                .limit(2000);
        }
        let obsRes = await obsQuery;
        if (obsRes && !Array.isArray(obsRes.data) && !obsRes.error && typeof obsRes.maybeSingle === 'function') {
            const single = await obsRes.maybeSingle();
            obsRes = { data: single?.data ? [single.data] : [], error: single?.error || null };
        }
        if (obsRes?.error) {
            skipped += group.items.length;
            continue;
        }
        const observations = (Array.isArray(obsRes?.data) ? obsRes.data : [])
            .map(o => group.physicalSeriesKey ? { ...o, observed_at: o.date } : o)
            .filter(o => o && typeof o.observed_at === 'string' && Number.isFinite(Number(o.value)) && Number(o.value) > 0);

        for (const pred of group.items) {
            const parsedTarget = parseIsoDay(pred.target_at);
            if (!parsedTarget) { skipped += 1; continue; }
            const endIso = new Date(parsedTarget.ms + lagMs).toISOString().slice(0, 10);
            const cappedEnd = endIso <= todayIso ? endIso : todayIso;
            const obsRow = observations.find(o => exactTargetOnly
                ? o.observed_at === parsedTarget.day
                : o.observed_at >= parsedTarget.day && o.observed_at <= cappedEnd);
            if (!obsRow) {
                skipped += 1;
                awaitingObservationIds.add(pred.id);
                continue;
            }

            const actual = Number(obsRow.value);
            const predicted = Number(pred.predicted_value);
            if (!Number.isFinite(predicted) || predicted <= 0) { skipped += 1; continue; }
            const absErr = Math.abs(actual - predicted);
            const pctErr = actual > 0 ? (absErr / actual) * 100 : null;
            const lower = pred.lower_bound == null ? null : Number(pred.lower_bound);
            const upper = pred.upper_bound == null ? null : Number(pred.upper_bound);
            const covered = Number.isFinite(lower) && Number.isFinite(upper) && lower <= upper ? actual >= lower && actual <= upper : null;

            recordsToUpsert.push({
                prediction_id: pred.id,
                actual_value: actual,
                absolute_error: Number(absErr.toFixed(6)),
                percentage_error: pctErr != null ? Number(pctErr.toFixed(4)) : null,
                interval_covered: covered,
                evaluated_observation_at: obsRow.observed_at,
            });
        }
    }

    const successfullyEvaluatedIds = new Set();
    if (recordsToUpsert.length === 1) {
        const { error: insErr } = await supabase.from('forecast_evaluations').upsert(recordsToUpsert[0], { onConflict: 'prediction_id', ignoreDuplicates: true });
        if (!insErr) {
            evaluated += 1;
            successfullyEvaluatedIds.add(recordsToUpsert[0].prediction_id);
        }
        else skipped += 1;
    } else {
        for (let i = 0; i < recordsToUpsert.length; i += 100) {
            const batch = recordsToUpsert.slice(i, i + 100);
            const { error: batchErr } = await supabase.from('forecast_evaluations').upsert(batch, { onConflict: 'prediction_id', ignoreDuplicates: true });
            if (!batchErr) {
                evaluated += batch.length;
                for (const record of batch) successfullyEvaluatedIds.add(record.prediction_id);
            } else {
                for (const rec of batch) {
                    const { error: singleErr } = await supabase.from('forecast_evaluations').upsert(rec, { onConflict: 'prediction_id', ignoreDuplicates: true });
                    if (!singleErr) {
                        evaluated += 1;
                        successfullyEvaluatedIds.add(rec.prediction_id);
                    }
                    else skipped += 1;
                }
            }
        }
    }

    const { PROTEIN_ML_VERSION } = require('./protein-ml-engine');
    const coverage = { generatedAt: new Date(now).toISOString(), totalDue: 0, evaluated: 0, pending: 0, awaitingObservation: 0, truncated: rows.length === limit, bySpecies: {}, byHorizon: {} };
    const addCoverage = (group, key, isEvaluated, isAwaitingObservation) => {
        const groupKey = String(key || 'desconocida');
        const item = group[groupKey] || (group[groupKey] = { totalDue: 0, evaluated: 0, pending: 0, awaitingObservation: 0 });
        item.totalDue += 1;
        if (isEvaluated) item.evaluated += 1;
        else item.pending += 1;
        if (isAwaitingObservation) item.awaitingObservation += 1;
    };
    for (const pred of rows) {
        if (pred.forecast_runs?.model_version !== PROTEIN_ML_VERSION || Date.parse(pred.target_at) > now) continue;
        const params = pred.forecast_runs?.parameters || {};
        const rangeProxy = pred.evidence?.priceType === 'reported_range' || isSniimRangeProxySymbol(pred.symbol);
        const isEvaluated = !rangeProxy && (existingSet.has(pred.id) || successfullyEvaluatedIds.has(pred.id));
        const isAwaitingObservation = rangeProxy || awaitingObservationIds.has(pred.id);
        coverage.totalDue += 1;
        if (isEvaluated) coverage.evaluated += 1;
        else coverage.pending += 1;
        if (isAwaitingObservation) coverage.awaitingObservation += 1;
        addCoverage(coverage.bySpecies, params.species, isEvaluated, isAwaitingObservation);
        addCoverage(coverage.byHorizon, pred.horizon_code, isEvaluated, isAwaitingObservation);
    }

    return {
        status: 'connected',
        checked: rows.length,
        pendingDue: due.length,
        evaluated,
        skipped,
        coverage,
        evaluatedAt: new Date(now).toISOString(),
    };
}

// ── 2. Cargar auditoría real desde Dokploy y derivar calibración adaptativa ─
async function buildClosedLoopAuditAndFeedback({ supabase = getDokployClient(), now = Date.now(), limit = 600, evaluationCoverage = null } = {}) {
    if (!supabase) {
        return {
            status: 'disabled',
            generatedAt: new Date(now).toISOString(),
            summary: { totalEvaluated: 0 },
            feedbackBySymbol: {},
            feedbackBySpecies: {},
        };
    }

    const { data, error } = await supabase
        .from('forecast_evaluations')
        .select(`
            id, actual_value, absolute_error, percentage_error, interval_covered, evaluated_observation_at, created_at,
            forecast_predictions!inner(
                id, symbol, interval_code, horizon_code, generated_at, target_at, predicted_value, predicted_change_pct,
                lower_bound, upper_bound, probability_up, evidence,
                forecast_runs!inner(model_name, model_version, parameters, created_at)
            )
        `)
        .or('model_version.ilike.marranas-ml%,model_version.ilike.protein-ml%,model_version.ilike.orion-protein-ml%', { foreignTable: 'forecast_predictions.forecast_runs' })
        .order('evaluated_observation_at', { ascending: false })
        .limit(limit);

    if (error) throw error;
    const rows = Array.isArray(data) ? data : [];

    const FLAT_ACTUAL_THRESHOLD = FLAT_DEADBAND_PCT / 100; // < 0.05% es precio plano: no es alza ni baja
    const seenWindows = new Set();
    let duplicatesRemoved = 0;
    let excludedUnverified = 0;
    const {PROTEIN_ML_VERSION} = require('./protein-ml-engine');
    const records = [];
    for (const row of rows) {
        const pred = row.forecast_predictions;
        const run = pred?.forecast_runs;
        const issuedAt = Date.parse(pred?.generated_at), targetAt = Date.parse(pred?.target_at);
        const createdAt = Date.parse(run?.created_at), evaluatedAt = Date.parse(row.created_at);
        const observedAt = Date.parse(row.evaluated_observation_at);
        if (run?.model_version !== PROTEIN_ML_VERSION || ![issuedAt, targetAt, createdAt, evaluatedAt, observedAt].every(Number.isFinite)
            || Math.max(issuedAt, createdAt) >= targetAt || targetAt > now || evaluatedAt > now
            || observedAt < targetAt || observedAt > evaluatedAt) {
            excludedUnverified++;
            continue;
        }
        const params = run?.parameters && typeof run.parameters === 'object' ? run.parameters : {};
        const ev = pred?.evidence && typeof pred.evidence === 'object' ? pred.evidence : {};
        const variant = ev.variant || params.variant || (params.validation?.probabilityCalibration?.selectionProtocol ? CALIBRATED_VARIANT : null);
        if (variant !== CALIBRATED_VARIANT || ev.testOnly || params.testOnly
            || ev.priceType === 'reported_range' || isSniimRangeProxySymbol(pred?.symbol)
            || /^(SYNTHETIC|FIXTURE|TEST)(?:$|[-_:])/i.test(String(pred.symbol || ''))) {
            excludedUnverified++; continue;
        }

        const actual = Number(row.actual_value);
        const predicted=Number(pred.predicted_value);
        if(!(Number.isFinite(actual)&&actual>0&&Number.isFinite(predicted)&&predicted>0)){excludedUnverified++;continue;}

        const targetDay = String(pred?.target_at || '').slice(0, 10);
        const dedupeKey = `${pred?.symbol || ''}|${targetDay}|${pred?.horizon_code || ''}`;
        if (seenWindows.has(dedupeKey)) {
            duplicatesRemoved++;
            continue;
        }
        seenWindows.add(dedupeKey);

        const lastVal = Number(ev.lastValue);
        const probability=pred?.probability_up != null ? Number(pred.probability_up) : null;
        const probUp=Number.isFinite(probability)&&probability>=0&&probability<=1 ? probability : null;
        const pctErr = Math.abs(predicted-actual)/actual*100;
        const covered = typeof row.interval_covered==='boolean' ? row.interval_covered : null;

        let actualUp = null;
        let dirHit = null;
        let brier = null;
        let flatActual = false;
        if (Number.isFinite(lastVal) && lastVal > 0 && Number.isFinite(actual) && actual > 0) {
            const relDiff = (actual - lastVal) / lastVal;
            if (Math.abs(relDiff) < FLAT_ACTUAL_THRESHOLD) {
                // Precio plano: se excluye del acierto direccional y Brier para evitar falsos positivos bajistas
                flatActual = true;
            } else {
                actualUp = relDiff > 0 ? 1 : 0;
                if (probUp != null && Number.isFinite(probUp)) {
                    const predUp = probUp >= 0.5 ? 1 : 0;
                    dirHit = predUp === actualUp ? 1 : 0;
                    brier = (probUp - actualUp) ** 2;
                }
            }
        }

        records.push({
            variant,
            symbol: pred.symbol,
            species: params.species || 'desconocida',
            region: params.region || 'GLOBAL',
            country: params.country || '',
            horizonCode: pred.horizon_code,
            targetAt: pred.target_at,
            generatedAt:pred.generated_at,
            recordedAt: row.created_at,
            unit:ev.unit || '',
            evaluatedAt: row.evaluated_observation_at,
            lastValue: Number.isFinite(lastVal) ? lastVal : null,
            predictedValue: predicted,
            actualValue: actual,
            percentageError: pctErr,
            intervalCovered: covered,
            probabilityUp: probUp,
            directionalHit: dirHit,
            actualUp,
            flatActual,
            brier,
            modelVersion: run?.model_version || null,
        });
    }

    const summarize = list => {
        if (!list.length) return null;
        const hits = list.map(r => r.directionalHit).filter(v => v === 0 || v === 1);
        const flatExcluded = list.filter(r => r.flatActual).length;
        const briers = list.map(r => r.brier).filter(Number.isFinite);
        const mapes = list.map(r => r.percentageError).filter(Number.isFinite);
        const covs = list.filter(r=>typeof r.intervalCovered==='boolean').map(r => (r.intervalCovered ? 1 : 0));
        const pricePairs=list.filter(r=>Number.isFinite(r.lastValue)&&r.lastValue>0);
        const modelApe=pricePairs.length?mean(pricePairs.map(r=>Math.abs(r.predictedValue-r.actualValue)/r.actualValue)):null;
        const baselineApe=pricePairs.length?mean(pricePairs.map(r=>Math.abs(r.lastValue-r.actualValue)/r.actualValue)):null;

        const hitRatePct = hits.length ? round(mean(hits) * 100, 1) : null;
        const avgBrier = briers.length ? round(mean(briers), 4) : null;
        const avgMapePct = mapes.length ? round(mean(mapes), 2) : null;
        const coveragePct = covs.length?round(mean(covs) * 100, 1):null;

        // Adaptive closed-loop calibration factors (bounded strictly for stability)
        // 1) If empirical P80 coverage is too narrow (<72%), widen bands; if overly wide (>94%), tighten slightly
        let bandScale = 1.0;
        if (covs.length >= 2) {
            if (coveragePct < 60) bandScale = 1.25;
            else if (coveragePct < 74) bandScale = 1.12;
            else if (coveragePct > 94 && list.length >= 6) bandScale = 0.94;
        }
        // 2) If realized Brier is noisy (>0.24), apply mild probability shrinkage toward 50%
        let probShrinkage = 0.0;
        if (avgBrier != null && briers.length >= 2) {
            if (avgBrier > 0.28) probShrinkage = 0.22;
            else if (avgBrier > 0.23) probShrinkage = 0.12;
        }

        return {
            evaluations: list.length,
            directionalEvaluations: hits.length,
            flatExcluded,
            directionalHitRatePct: hitRatePct,
            conformal80CoveragePct: coveragePct,
            avgBrierScore: avgBrier,
            avgMapePct,
            priceComparisons:pricePairs.length,
            // Report error as a scale-free ratio; currencies and units are not pooled as absolute prices.
            baselineMapePct:pricePairs.length?round(baselineApe*100,2):null,
            baselineImprovementPct:pricePairs.length && baselineApe>0 ? round((1-modelApe/baselineApe)*100,2):null,
            calibration: { bandScale, probShrinkage },
        };
    };

    const feedbackBySymbol = {};
    const feedbackBySpecies = {};
    const feedbackByRegion = {};

    const symGroups = new Map();
    const spGroups = new Map();
    const regGroups = new Map();
    const horizonGroups=new Map();
    for (const r of records) {
        if (!symGroups.has(r.symbol)) symGroups.set(r.symbol, []);
        symGroups.get(r.symbol).push(r);
        if (!spGroups.has(r.species)) spGroups.set(r.species, []);
        spGroups.get(r.species).push(r);
        if (!regGroups.has(r.region)) regGroups.set(r.region, []);
        regGroups.get(r.region).push(r);
        if(!horizonGroups.has(r.horizonCode))horizonGroups.set(r.horizonCode,[]);
        horizonGroups.get(r.horizonCode).push(r);
    }

    for (const [k, list] of symGroups.entries()) feedbackBySymbol[k] = summarize(list);
    for (const [k, list] of spGroups.entries()) feedbackBySpecies[k] = summarize(list);
    for (const [k, list] of regGroups.entries()) feedbackByRegion[k] = summarize(list);

    const overall = summarize(records) || {
        evaluations: 0,
        directionalHitRatePct: null,
        conformal80CoveragePct: null,
        avgBrierScore: null,
        avgMapePct: null,
        calibration: { bandScale: 1, probShrinkage: 0 },
    };

    const audit = {
        schemaVersion: 1,
        origin: 'database_prospective',
        status: 'connected',
        generatedAt: new Date(now).toISOString(),
        summary: {
            totalEvaluated: records.length,
            rawEvaluations: rows.length,
            excludedUnverified,
            modelVersion: PROTEIN_ML_VERSION,
            variant: CALIBRATED_VARIANT,
            evaluationScope: 'prospective_current_model_only',
            duplicatesRemoved,
            uniqueSymbolsEvaluated: symGroups.size,
            ...overall,
        },
        bySpecies: feedbackBySpecies,
        byRegion: feedbackByRegion,
        byHorizon:Object.fromEntries([...horizonGroups].map(([key,items])=>[key,summarize(items)])),
        evaluationCoverage,
        feedbackBySymbol,
        recentEvaluations: records.slice(0, 25),
        calibrationRecords: records,
    };

    require('../lib/atomic-json').writeJsonAtomicSync(AUDIT_CACHE_FILE, audit);
    return audit;
}

// ── 3. Sembrar puntos de control históricos reales (out-of-time 30 días atrás)
// Permite auditar inmediatamente el desempeño real fuera de muestra usando
// datos truncados estrictamente a `cutoffDate` (cero fuga futura) y evaluarlos
// contra los precios reales observados un mes después en Dokploy PostgreSQL.
async function runStrictOutOfTimeBacktestAudit({
    seriesCatalog = [],
    exogenousPools = {},
    supabase = getDokployClient(),
    cutoffDaysAgo = 32,
    now = Date.now(),
} = {}) {
    if (!supabase || !seriesCatalog.length) return { seededRuns: 0, seededPredictions: 0 };
    const { buildProteinMLReport, PROTEIN_ML_VERSION } = require('./protein-ml-engine');

    const cutoffMs = now - cutoffDaysAgo * DAY_MS;
    const cutoffIso = new Date(cutoffMs).toISOString().slice(0, 10);

    const truncatedCatalog = seriesCatalog
        .map(s => ({
            ...s,
            points: (s.points || []).filter(pt => pt?.date && pt.date <= cutoffIso),
        }))
        .filter(s => s.points.length >= 14);

    const truncatedExog = {};
    for (const [k, pts] of Object.entries(exogenousPools || {})) {
        const cut = (pts || []).filter(pt => pt?.date && pt.date <= cutoffIso);
        if (cut.length >= 12) truncatedExog[k] = cut;
    }

    const pastArtifact = buildProteinMLReport({
        seriesCatalog: truncatedCatalog,
        exogenousPools: truncatedExog,
        now: cutoffMs,
    });

    // Avoid duplicate seeding for the same cutoff date
    const { data: existingPast } = await supabase
        .from('forecast_runs')
        .select('symbol')
        .eq('cutoff_at', cutoffIso)
        .ilike('model_version', '%protein-ml%');
    const alreadySeeded = new Set((existingPast || []).map(r => r.symbol));

    let seededRuns = 0;
    let seededPredictions = 0;
    const active = (pastArtifact.forecasts || []).filter(f => f.available && f.primaryForecast);

    const todayIso = new Date(now).toISOString().slice(0, 10);
    for (const f of active) {
        const symCode = f.symbol.slice(0, 40);
        if (alreadySeeded.has(symCode)) continue;
        const p = f.primaryForecast;
        const lastDay = String(f.lastDate || '').slice(0, 10);
        const lastMs = /^\d{4}-\d{2}-\d{2}$/.test(lastDay) ? Date.parse(`${lastDay}T00:00:00Z`) : NaN;
        const explicitTarget = String(p.targetDate || '').slice(0, 10);
        const targetDate = /^\d{4}-\d{2}-\d{2}$/.test(explicitTarget)
            ? explicitTarget
            : (Number.isFinite(lastMs)
                ? new Date(lastMs + (
                    f.cadence === 'daily' ? Math.round(p.steps * 1.4) * DAY_MS
                        : f.cadence === 'weekly' ? p.steps * 7 * DAY_MS
                            : p.steps * 30 * DAY_MS
                )).toISOString().slice(0, 10)
                : '');
        // Comprobar vencimiento ANTES de insertar en forecast_runs para evitar filas huérfanas.
        if (!targetDate || targetDate > todayIso) continue;

        const intervalCode = f.cadence === 'daily' ? '1d' : f.cadence === 'weekly' ? '1wk' : '1mo';
        const runRow = {
            run_key: crypto.randomUUID(),
            symbol: symCode,
            interval_code: intervalCode,
            model_name: `MARRANAS ML Audit (${f.species} · ${f.region})`,
            model_version: `${PROTEIN_ML_VERSION}:audit`,
            training_start: f.dateRange?.start || f.lastDate,
            training_end: f.lastDate,
            cutoff_at: cutoffIso,
            algorithm: p.modelUsed,
            status: p.confidence === 'Cautela' ? 'rejected_baseline' : 'accepted',
            parameters: {
                auditCheckpoint: true,
                species: f.species,
                region: f.region,
                country: f.country,
                unit: f.unit,
                direction: p.direction,
                probUpPct: p.probUpPct,
                probDownPct: p.probDownPct,
                confidence: p.confidence,
            },
        };
        const { data: runData, error: runErr } = await supabase.from('forecast_runs').insert(runRow).select('id').single();
        if (runErr) continue;
        seededRuns += 1;

        const predRow = {
            forecast_run_id: runData.id,
            symbol: symCode,
            interval_code: intervalCode,
            generated_at: new Date(cutoffMs).toISOString(),
            target_at: targetDate,
            horizon_code: p.code || `${p.steps}-step`,
            predicted_value: p.projectedValue,
            predicted_change_pct: p.expectedChangePct,
            lower_bound: p.low80,
            upper_bound: p.high80,
            probability_up: Number((p.probUpPct / 100).toFixed(4)),
            confidence_score: p.confidence === 'Alta' ? 88 : p.confidence === 'Media' ? 74 : 58,
            explanation: `[Audit ${cutoffIso}] ${f.species.toUpperCase()} ${f.country}: ${p.direction} (${p.probUpPct}% subida) a ${p.horizonLabel}.`,
            evidence: {
                auditCheckpoint: true,
                latestObservedAt: f.lastDate,
                lastValue: f.lastValue,
                unit: f.unit,
                direction: p.direction,
            },
        };
        const { error: pErr } = await supabase.from('forecast_predictions').insert(predRow);
        if (!pErr) seededPredictions += 1;
    }

    return { cutoffIso, seededRuns, seededPredictions };
}

function loadCachedClosedLoopAudit() {
    try {
        if (!fs.existsSync(AUDIT_CACHE_FILE)) return null;
        const audit = JSON.parse(fs.readFileSync(AUDIT_CACHE_FILE, 'utf8'));
        const {PROTEIN_ML_VERSION} = require('./protein-ml-engine');
        return audit?.summary?.modelVersion === PROTEIN_ML_VERSION && usableProteinAudit(audit) ? audit : null;
    } catch {
        return null;
    }
}

// ── 4. Orquestador Completo del Ciclo Cerrado (Auto-Retrain + Auditoría) ───
async function runProteinClosedLoopCycle({ retrain = true, now = Date.now() } = {}) {
    if (runningCycle) return runningCycle;
    runningCycle = (async () => {
        const startedAt = Date.now();
        const supabase = getDokployClient();

        // Paso 1: Evaluar pronósticos ya vencidos en Dokploy
        const evalBefore = await evaluateDueProteinPredictions({ supabase, now }).catch(err => ({ status: 'error', error: err.message, evaluated: 0 }));

        // Paso 2: Construir mapa de retroalimentación real desde forecast_evaluations
        let audit = await buildClosedLoopAuditAndFeedback({ supabase, now, evaluationCoverage: evalBefore.coverage || null }).catch(() => loadCachedClosedLoopAudit());

        // Paso 3: Si se solicita reentrenamiento completo, ejecutar pipeline en proceso hijo aislado
        let trainingResult = null;
        if (retrain) {
            const { runProteinTrainingIsolated } = require('./protein-ml-runner');
            // La auditoría del ciclo cerrado es estrictamente prospectiva; no mezclar
            // siembra retrospectiva (:audit) descartada por buildClosedLoopAuditAndFeedback.
            trainingResult = await runProteinTrainingIsolated({
                seedOutOfTimeAudit: false,
                now,
                owner: 'closed-loop',
            });
            // Re-auditar después de ingestar nuevas observaciones frescas!
            const evalAfter = await evaluateDueProteinPredictions({ supabase, now }).catch(() => ({ evaluated: 0 }));
            audit = await buildClosedLoopAuditAndFeedback({ supabase, now, evaluationCoverage: evalAfter.coverage || null }).catch(() => audit);
            trainingResult.evalAfter = evalAfter;
        }

        const elapsedSeconds = Number(((Date.now() - startedAt) / 1000).toFixed(1));
        return {
            ok: true,
            elapsedSeconds,
            evalBefore,
            auditSummary: audit?.summary || null,
            retrained: Boolean(retrain),
            trainingSummary: trainingResult ? {
                version: trainingResult.artifact?.version,
                activeModels: trainingResult.artifact?.stats?.activeModels,
                avgWalkForwardDirectionalAccuracyPct: trainingResult.artifact?.stats?.avgWalkForwardDirectionalAccuracyPct,
                avgBrierScore: trainingResult.artifact?.stats?.avgBrierScore,
                dokployPersistence: trainingResult.artifact?.stats?.dokployPersistence,
                evalAfter: trainingResult.evalAfter || null,
            } : null,
            completedAt: new Date().toISOString(),
        };
    })().finally(() => {
        runningCycle = null;
    });
    return runningCycle;
}

module.exports = {
    AUDIT_CACHE_FILE,
    evaluateDueProteinPredictions,
    buildClosedLoopAuditAndFeedback,
    runStrictOutOfTimeBacktestAudit,
    loadCachedClosedLoopAudit,
    runProteinClosedLoopCycle,
};
