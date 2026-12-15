'use strict';

// ============================================================================
// Telemetría ligera y acotada en memoria de API (p50 / p95 y tasa de error)
// Cero PII, cero tokens, cero querystrings: solo métricas agregadas por ruta.
// ============================================================================

const MAX_ROUTES = 120;
const MAX_SAMPLES_PER_ROUTE = 200;

function normalizeRoutePath(rawPath) {
    const clean = String(rawPath || '/').split('?')[0];
    return clean
        .replace(/\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?=\/|$)/gi, '/:uuid')
        .replace(/\/\d+(?=\/|$)/g, '/:id')
        .replace(/\/[A-Z0-9._-]{16,}(?=\/|$)/g, '/:token')
        .slice(0, 96);
}

function percentile(values, fraction) {
    if (!values.length) return 0;
    const sorted = [...values].sort((a, b) => a - b);
    const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor(sorted.length * fraction)));
    return Number(sorted[idx].toFixed(1));
}

function createApiTelemetry() {
    const startedAt = new Date().toISOString();
    const routes = new Map();
    let totalRequests = 0;
    let totalErrors4xx = 0;
    let totalErrors5xx = 0;

    function record(method, pathKey, statusCode, durationMs) {
        totalRequests += 1;
        if (statusCode >= 500) totalErrors5xx += 1;
        else if (statusCode >= 400) totalErrors4xx += 1;

        const key = `${String(method || 'GET').toUpperCase()} ${normalizeRoutePath(pathKey)}`;
        let bucket = routes.get(key);
        if (!bucket) {
            if (routes.size >= MAX_ROUTES) {
                const oldestKey = routes.keys().next().value;
                routes.delete(oldestKey);
            }
            bucket = {
                route: key,
                requests: 0,
                errors4xx: 0,
                errors5xx: 0,
                samples: [],
                cursor: 0,
                lastStatus: statusCode,
                lastSeenAt: null,
            };
            routes.set(key, bucket);
        }

        bucket.requests += 1;
        if (statusCode >= 500) bucket.errors5xx += 1;
        else if (statusCode >= 400) bucket.errors4xx += 1;
        bucket.lastStatus = statusCode;
        bucket.lastSeenAt = new Date().toISOString();

        const safeMs = Number.isFinite(durationMs) && durationMs >= 0 ? durationMs : 0;
        if (bucket.samples.length < MAX_SAMPLES_PER_ROUTE) {
            bucket.samples.push(safeMs);
        } else {
            bucket.samples[bucket.cursor] = safeMs;
            bucket.cursor = (bucket.cursor + 1) % MAX_SAMPLES_PER_ROUTE;
        }
    }

    function middleware(req, res, next) {
        const begin = performance.now();
        res.once('finish', () => {
            const pathKey = req.baseUrl ? `${req.baseUrl}${req.path || ''}` : (req.originalUrl || req.url || '/');
            record(req.method, pathKey, res.statusCode, performance.now() - begin);
        });
        next();
    }

    function snapshot({ limit = 15 } = {}) {
        const list = [...routes.values()]
            .map(b => ({
                route: b.route,
                requests: b.requests,
                errors4xx: b.errors4xx,
                errors5xx: b.errors5xx,
                errorRatePct: b.requests ? Number((((b.errors4xx + b.errors5xx) / b.requests) * 100).toFixed(2)) : 0,
                p50Ms: percentile(b.samples, 0.5),
                p95Ms: percentile(b.samples, 0.95),
                lastStatus: b.lastStatus,
                lastSeenAt: b.lastSeenAt,
            }))
            .sort((a, b) => b.requests - a.requests)
            .slice(0, Math.max(1, Math.min(50, limit)));

        return {
            startedAt,
            totalRequests,
            totalErrors4xx,
            totalErrors5xx,
            serverErrorRatePct: totalRequests ? Number(((totalErrors5xx / totalRequests) * 100).toFixed(2)) : 0,
            trackedRoutes: routes.size,
            topRoutes: list,
        };
    }

    return { middleware, record, snapshot };
}

const apiTelemetry = createApiTelemetry();

module.exports = { createApiTelemetry, apiTelemetry, normalizeRoutePath };
