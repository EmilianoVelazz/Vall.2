'use strict';

// ============================================================================
// Logger JSON estructurado por solicitud HTTP con requestId (VALLNews)
// Activo en producción o cuando VALL_STRUCTURED_LOGS=true.
// Omite healthchecks 200 rápidos para no saturar los logs de Dokploy.
// ============================================================================

function structuredLogsEnabled() {
    const flag = String(process.env.VALL_STRUCTURED_LOGS || '').trim().toLowerCase();
    if (flag === 'false' || flag === '0') return false;
    if (flag === 'true' || flag === '1') return true;
    return process.env.NODE_ENV === 'production';
}

function createRequestLogger({ enabled = structuredLogsEnabled, sink = null } = {}) {
    return function requestLoggerMiddleware(req, res, next) {
        if (!enabled()) return next();
        const startedAt = process.hrtime.bigint();
        res.on('finish', () => {
            const durationMs = Number(process.hrtime.bigint() - startedAt) / 1e6;
            const status = res.statusCode || 0;
            const urlPath = String(req.originalUrl || req.url || '').split('?')[0];
            if (urlPath === '/api/health' && status < 400 && durationMs < 500) return;
            const entry = {
                event: 'http_request',
                ts: new Date().toISOString(),
                requestId: req.requestId || null,
                method: req.method,
                path: urlPath,
                status,
                durationMs: Number(durationMs.toFixed(1)),
                ...(req.user?.role ? { role: req.user.role } : {}),
            };
            const line = JSON.stringify(entry);
            if (sink) sink(line, entry);
            else if (status >= 500) console.error(line);
            else if (status >= 400 || durationMs >= 1500) console.warn(line);
            else console.log(line);
        });
        return next();
    };
}

module.exports = { createRequestLogger, structuredLogsEnabled };
