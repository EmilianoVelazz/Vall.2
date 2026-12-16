'use strict';

const fs = require('fs');
const path = require('path');
const { databaseConfig, connectDatabase, isMariaDbConfigured } = require('./database-connection');
const {MODEL_VERSION} = require('../ml/protein-forecast-policy');

const CACHE_DIR = (() => {
    try { return require('./config').CACHE_DIR || path.join(__dirname, '..', 'cache'); }
    catch { return path.join(__dirname, '..', 'cache'); }
})();
const REPORT_MAX_AGE_HOURS = 26;
const DEEP_PROBE_CACHE_MS = 30_000;
const SHALLOW_HEALTH_CACHE_MS = 10_000;
const DEEP_PROBE_TIMEOUT_MS = 5000;

let cachedDeepProbe = { at: 0, value: null };
let cachedShallowHealth = { at: 0, value: null };

function round1(value) {
    return Number.isFinite(value) ? Number(value.toFixed(1)) : null;
}

function inspectJsonCache(filename, { maxAgeHours = REPORT_MAX_AGE_HOURS, countFn = null, detailsFn = null } = {}) {
    const filePath = path.join(CACHE_DIR, filename);
    try {
        const stat = fs.statSync(filePath);
        const raw = fs.readFileSync(filePath, 'utf8');
        const parsed = JSON.parse(raw);
        const rawTs = parsed?.generatedAt || parsed?.updatedAt || parsed?.timestamp || null;
        const tsMs = rawTs ? Date.parse(rawTs) : stat.mtimeMs;
        const effectiveMs = Number.isFinite(tsMs) ? tsMs : stat.mtimeMs;
        const ageHours = Math.max(0, (Date.now() - effectiveMs) / 3_600_000);
        const count = typeof countFn === 'function' ? countFn(parsed) : null;
        return {
            exists: true,
            fresh: ageHours <= maxAgeHours && effectiveMs <= Date.now() + 60000,
            generatedAt: new Date(effectiveMs).toISOString(),
            ageHours: round1(ageHours),
            ...(count !== null ? { count } : {}),
            ...(detailsFn ? detailsFn(parsed) : {}),
            ...(parsed?.model ? { model: String(parsed.model) } : {}),
            ...(parsed?.version ? { version: String(parsed.version) } : {}),
        };
    } catch {
        return {
            exists: false,
            fresh: false,
            generatedAt: null,
            ageHours: null,
        };
    }
}

async function probeStorageDeep() {
    const now = Date.now();
    if (cachedDeepProbe.value && (now - cachedDeepProbe.at) < DEEP_PROBE_CACHE_MS) {
        return cachedDeepProbe.value;
    }

    const result = { postgres: null, supabaseRest: null };

    if (databaseConfig()) {
        const start = Date.now();
        let db = null;
        try {
            db = await connectDatabase();
            if (db) {
                await db.query('SELECT 1');
                result.postgres = { ok: true, latencyMs: Date.now() - start };
            }
        } catch {
            result.postgres = { ok: false, latencyMs: Date.now() - start };
        } finally {
            await db?.end?.().catch(() => {});
        }
    }

    const baseUrl = String(process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '').trim().replace(/\/+$/, '');
    const apiKey = String(process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY || '').trim();
    if (baseUrl && apiKey) {
        const start = Date.now();
        try {
            const response = await fetch(`${baseUrl}/rest/v1/app_profiles?select=id&limit=0`, {
                method: 'GET',
                headers: {
                    apikey: apiKey,
                    Authorization: `Bearer ${apiKey}`,
                },
                signal: AbortSignal.timeout(DEEP_PROBE_TIMEOUT_MS),
            });
            // Consultar cero filas comprueba permiso y esquema sin leer perfiles.
            // Un 401/403/404 es una conexión inutilizable para la aplicación.
            result.supabaseRest = {
                ok: response.ok,
                statusCode: response.status,
                latencyMs: Date.now() - start,
            };
            await response.body?.cancel().catch(() => {});
        } catch {
            result.supabaseRest = { ok: false, statusCode: null, latencyMs: Date.now() - start };
        }
    }

    cachedDeepProbe = { at: now, value: result };
    return result;
}

async function buildHealthPayload({ deep = false } = {}) {
    if (!deep && process.env.NODE_ENV !== 'test' && cachedShallowHealth.value && (Date.now() - cachedShallowHealth.at) < SHALLOW_HEALTH_CACHE_MS) {
        return cachedShallowHealth.value;
    }
    const reports = {
        finance: inspectJsonCache('finance_executive_reports.json', {
            maxAgeHours: REPORT_MAX_AGE_HOURS,
            countFn: data => (Array.isArray(data?.reports) ? data.reports.length : 0),
        }),
        markets: inspectJsonCache('market_executive_reports.json', {
            // Mercados conserva el corte semanal de los viernes a las 14:00.
            maxAgeHours: 7 * 24,
            countFn: data => (Array.isArray(data?.reports) ? data.reports.length : 0),
            detailsFn: data => ({newsCount:data?.reports?.find(item=>item.key==='market_news')?.marketNews?.length || 0}),
        }),
        mexico: inspectJsonCache('mexico-executive-reports.json', {
            maxAgeHours: REPORT_MAX_AGE_HOURS,
            countFn: data => (Array.isArray(data?.reports) ? data.reports.length : 0),
            detailsFn: data => ({productionPeriods:[...new Set((data?.reports?.find(item=>item.key==='mx_production')?.structuralReferences || []).map(item=>item.period).filter(period=>/^\d{4}$/.test(period)))].sort()}),
        }),
    };

    const proteinMl = inspectJsonCache('protein-ml-forecasts.json', {
        maxAgeHours: REPORT_MAX_AGE_HOURS,
        countFn: data => {
            if (Array.isArray(data?.forecasts)) return data.forecasts.filter(item => item.available).length;
            if (data?.forecasts && typeof data.forecasts === 'object') return Object.keys(data.forecasts).length;
            return 0;
        },
    });

    const config = {
        postgresConfigured: Boolean(databaseConfig()),
        supabaseRestConfigured: Boolean(
            (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL)
            && (process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY)
        ),
        mariadbConfigured: isMariaDbConfigured(),
        geminiConfigured: Boolean(process.env.GEMINI_API_KEY),
        backgroundJobsEnabled: String(process.env.RUN_BACKGROUND_JOBS || 'true').toLowerCase() !== 'false',
    };

    const degradedReasons = [];
    for (const [key, item] of Object.entries(reports)) {
        if (!item.exists) degradedReasons.push(`reports.${key}:missing`);
        else if (!item.fresh) degradedReasons.push(`reports.${key}:stale`);
        else if (item.count === 0) degradedReasons.push(`reports.${key}:empty`);
    }
    if (!proteinMl.exists) degradedReasons.push('proteinMl:missing');
    else if (proteinMl.version !== MODEL_VERSION) degradedReasons.push('proteinMl:requires_retraining');
    else if (!proteinMl.fresh) degradedReasons.push('proteinMl:stale');
    proteinMl.trainingState = !proteinMl.exists ? 'missing' : proteinMl.version !== MODEL_VERSION
        ? 'requires_retraining' : proteinMl.count ? 'ready' : 'abstained';

    let connectivity = null;
    let mail = null;
    if (deep) {
        connectivity = await probeStorageDeep();
        if (connectivity.postgres && !connectivity.postgres.ok) degradedReasons.push('postgres:unreachable');
        if (connectivity.supabaseRest && !connectivity.supabaseRest.ok) degradedReasons.push('supabaseRest:unreachable');
        const mailer = require('../services/report-mailer');
        if (config.backgroundJobsEnabled && mailer.mailAutomationEnabled()) {
            const worker = require('./report-email-worker').reportEmailWorkerStatus();
            const recentFailure = Number.isFinite(Date.parse(worker.lastFailureAt))
                && Date.now() - Date.parse(worker.lastFailureAt) <= 15 * 60_000;
            const heartbeatHealthy = worker.active && Number.isFinite(Date.parse(worker.lastCheckedAt))
                && Date.now() - Date.parse(worker.lastCheckedAt) <= 3 * 60_000;
            mail = {configured: mailer.reportMailStatus().configured, workerActive: worker.active,
                heartbeatHealthy: Boolean(heartbeatHealthy), recentFailure,
                lastCheckedAt: worker.lastCheckedAt, lastCompletedAt: worker.lastCompletedAt};
            if (!mail.configured) degradedReasons.push('mail:not_configured');
            if (recentFailure) degradedReasons.push('mail:recent_delivery_failure');
            if (process.uptime() > 180 && !heartbeatHealthy) degradedReasons.push('mail:worker_unresponsive');
        }
    }

    const mem = process.memoryUsage();
    const status = degradedReasons.length === 0 ? 'ok' : 'degraded';
    const marketDataGateway = require('./market-data-gateway').getMarketDataGatewayStats?.() || null;
    const pdfCache = require('./report-pdf-cache').reportPdfCache?.snapshot?.() || null;
    const translationCache = require('../services/report-translation').reportTranslator?.snapshot?.() || null;
    const caches = (pdfCache || translationCache) ? { pdf: pdfCache, translation: translationCache } : null;

    let apiTelemetry = null;
    try {
        const snap = require('./api-telemetry').apiTelemetry?.snapshot?.();
        if (snap && Number.isFinite(snap.totalRequests)) {
            apiTelemetry = {
                totalRequests: snap.totalRequests,
                totalErrors4xx: snap.totalErrors4xx,
                totalErrors5xx: snap.totalErrors5xx,
                topRoutes: Array.isArray(snap.topRoutes) ? snap.topRoutes.slice(0, 6) : [],
            };
        }
    } catch { /* telemetry optional in isolated vm tests */ }

    let observatory = null;
    if (deep) {
        try {
            const obs = require('../services/data-observatory-service').buildDataObservatory?.();
            if (obs && obs.totals) {
                observatory = {
                    available: Boolean(obs.available),
                    totalSeries: obs.totals.totalSeries ?? null,
                    totalObservations: obs.totals.totalObservations ?? null,
                    activeModels: obs.totals.activeModels ?? null,
                    avgConformal80CoveragePct: obs.quality?.avgConformal80CoveragePct ?? null,
                    freshnessScorePct: obs.quality?.freshnessScorePct ?? null,
                    staleAlertCount: obs.quality?.staleAlertCount ?? 0,
                    criticalAlertCount: obs.quality?.criticalAlertCount ?? 0,
                    freshnessAlerts: Array.isArray(obs.freshnessAlerts) ? obs.freshnessAlerts.slice(0, 6) : [],
                    workerHeartbeat: obs.worker ? {
                        status: obs.worker.status || null,
                        ageMinutes: obs.worker.ageSec != null
                            ? Number((obs.worker.ageSec / 60).toFixed(1))
                            : (obs.worker.ageMinutes ?? null),
                        sharedVolume: Boolean(obs.worker.sharedVolume),
                    } : null,
                };
            }
        } catch { /* observatory optional in isolated vm tests */ }
    }

    const payload = {
        ok: status === 'ok',
        status,
        timestamp: new Date().toISOString(),
        uptime: Math.floor(process.uptime()),
        checks: {
            reports,
            proteinMl,
            config,
            ...(caches ? { caches } : {}),
            ...(marketDataGateway ? { marketDataGateway } : {}),
            ...(apiTelemetry ? { apiTelemetry } : {}),
            ...(observatory ? { observatory } : {}),
            ...(connectivity ? { connectivity } : {}),
            ...(mail ? { mail } : {}),
        },
        ...(degradedReasons.length ? { degradedReasons } : {}),
        memoryMb: {
            rss: round1(mem.rss / 1_048_576),
            heapUsed: round1(mem.heapUsed / 1_048_576),
            heapTotal: round1(mem.heapTotal / 1_048_576),
        },
    };
    if (!deep && process.env.NODE_ENV !== 'test') {
        cachedShallowHealth = { at: Date.now(), value: payload };
    }
    return payload;
}

module.exports = { buildHealthPayload, inspectJsonCache };
