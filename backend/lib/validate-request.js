'use strict';

// ============================================================================
// Middleware centralizado de validación de entradas con Zod (VALLNews)
// Valida query, body y params con respuestas 400 consistentes sin exponer
// detalles internos ni trazas de error.
// ============================================================================

const z = require('zod/v4');

function formatIssues(error) {
    const issues = Array.isArray(error?.issues) ? error.issues : [];
    return issues.slice(0, 6).map(issue => ({
        path: Array.isArray(issue.path) && issue.path.length ? issue.path.join('.') : 'input',
        message: String(issue.message || 'Valor inválido').slice(0, 140),
    }));
}

function validateRequest({
    query = null,
    body = null,
    params = null,
    queryError = 'Parámetros de consulta inválidos.',
    bodyError = 'Cuerpo de solicitud inválido.',
    paramsError = 'Parámetros de ruta inválidos.',
} = {}) {
    return (req, res, next) => {
        const validated = { query: req.query, body: req.body, params: req.params };

        if (params) {
            const parsed = params.safeParse(req.params || {});
            if (!parsed.success) {
                return res.status(400).json({
                    success: false,
                    error: paramsError,
                    code: 'INVALID_PARAMS',
                    details: formatIssues(parsed.error),
                });
            }
            validated.params = parsed.data;
        }

        if (query) {
            const parsed = query.safeParse(req.query || {});
            if (!parsed.success) {
                return res.status(400).json({
                    success: false,
                    error: queryError,
                    code: 'INVALID_QUERY',
                    details: formatIssues(parsed.error),
                });
            }
            validated.query = parsed.data;
        }

        if (body) {
            const parsed = body.safeParse(req.body ?? {});
            if (!parsed.success) {
                return res.status(400).json({
                    success: false,
                    error: bodyError,
                    code: 'INVALID_BODY',
                    details: formatIssues(parsed.error),
                });
            }
            validated.body = parsed.data;
        }

        req.validated = validated;
        return next();
    };
}

module.exports = { z, validateRequest };
