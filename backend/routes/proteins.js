'use strict';

// ============================================================================
// Router dedicado de VALL-Proteínas, Márgenes Pecuarios, Observatorio de Datos,
// Catalizadores y Pulso Ejecutivo (extraído de routes/market.js)
// ============================================================================

const express = require('express');
const { z, validateRequest } = require('../lib/validate-request');
const { apiTelemetry } = require('../lib/api-telemetry');

const router = express.Router();

const livestockMarginsQuerySchema = z.object({
    basis: z.coerce.number().min(0).max(250).optional(),
    tiie: z.coerce.number().min(0).max(40).optional(),
});

const marketCatalystsQuerySchema = z.object({
    days: z.coerce.number().int().min(7).max(120).optional(),
    limit: z.coerce.number().int().min(1).max(24).optional(),
    category: z.string().trim().max(40).optional(),
});

function serveProteinMLForecasts(req, res) {
    const { loadCachedProteinML, buildMarranasAlerts } = require('../ml/protein-ml-engine');
    const { loadCachedClosedLoopAudit } = require('../ml/protein-ml-closed-loop');
    const { buildLivestockMarginReport } = require('../services/livestock-margin-engine');
    const artifact = loadCachedProteinML();
    if (!artifact) {
        return res.status(503).json({
            available: false,
            error: 'El modelo ML de proteínas aún no tiene un corte entrenado en caché.',
        });
    }
    const species = String(req.query.species || '').trim().toLowerCase();
    const region = String(req.query.region || '').trim().toUpperCase();
    const direction = String(req.query.direction || '').trim().toUpperCase();
    const inferCurrency = (unit) => (/^US[¢c]/i.test(unit || '') ? 'USD' : (String(unit || '').match(/\b(MXN|USD|EUR|BRL|ARS|CLP|COP|PEN|CNY|CAD)\b/i)?.[1]?.toUpperCase() || ''));
    let forecasts = Array.isArray(artifact.forecasts)
        ? artifact.forecasts.filter(f => f.available).map(f => (f.currency ? f : { ...f, currency: inferCurrency(f.unit) }))
        : [];
    if (species && species !== 'all' && species !== 'todos') {
        forecasts = forecasts.filter(f => f.species === species);
    }
    if (region && region !== 'ALL' && region !== 'TODAS') {
        forecasts = forecasts.filter(f => f.region === region);
    }
    if (['ALZA', 'BAJA', 'LATERAL'].includes(direction)) {
        forecasts = forecasts.filter(f => f.primaryForecast?.direction === direction);
    }
    let audit = loadCachedClosedLoopAudit();
    if (process.env.PROTEIN_ML_LOCAL_ONLY === 'true') {
        try {
            audit = require('../ml/local-protein-tracking').updateLocalProteinTracking({ artifact });
        } catch {
            console.warn('[local-protein-tracking] Se conserva el último seguimiento local disponible.');
        }
    }
    res.set('Cache-Control', 'public, s-maxage=600, stale-while-revalidate=1800');
    res.json({
        available: true,
        model: artifact.model || 'VALL-Proteínas',
        displayName: artifact.displayName || 'VALL-Proteínas · Modelo ML de predicción de proteínas',
        version: artifact.version,
        generatedAt: artifact.generatedAt,
        stats: artifact.stats,
        summary: artifact.summary,
        importParity: artifact.importParity || null,
        livestockMargins: buildLivestockMarginReport({ proteinArtifact: artifact }),
        nlpEvents: artifact.nlpEvents || null,
        transmission: artifact.transmission,
        closedLoopAudit: audit ? {
            localOnly: Boolean(audit.localOnly),
            origin: audit.origin || 'database_prospective',
            generatedAt: audit.generatedAt,
            summary: audit.summary,
            bySpecies: audit.bySpecies,
            byRegion: audit.byRegion,
            byHorizon: audit.byHorizon || {},
            evaluationCoverage: audit.evaluationCoverage || null,
            recentEvaluations: (audit.recentEvaluations || []).slice(0, 25),
        } : null,
        alerts: buildMarranasAlerts(artifact, { species: species || null, region: region || null, limit: 16 }),
        count: forecasts.length,
        forecasts,
        notice: 'Pronóstico cuantitativo walk-forward (Ridge-ARX + GBDT + Logit + Bandas Conformal P80/P90); señal estadística, no certeza ni recomendación financiera.',
    });
}

router.get('/proteinas/ml-pronosticos', serveProteinMLForecasts);
router.get('/ml/proteins', serveProteinMLForecasts);
router.get('/marranas', serveProteinMLForecasts);
router.get('/vall-proteinas', serveProteinMLForecasts);

router.get('/livestock-margins', validateRequest({ query: livestockMarginsQuerySchema }), (req, res) => {
    const { buildLivestockMarginReport } = require('../services/livestock-margin-engine');
    const q = req.validated.query || {};
    const opts = {};
    if (q.basis !== undefined) opts.grainBasisUsdTon = q.basis;
    if (q.tiie !== undefined) opts.annualFinancingRatePct = q.tiie;
    const report = buildLivestockMarginReport(opts);
    res.set('Cache-Control', 'public, s-maxage=300, stale-while-revalidate=900');
    res.status(report.available ? 200 : 503).json(report);
});

router.get('/data-observatory', (req, res) => {
    const { buildDataObservatory } = require('../services/data-observatory-service');
    const report = buildDataObservatory();
    res.set('Cache-Control', 'public, s-maxage=300, stale-while-revalidate=900');
    res.status(report.available ? 200 : 503).json({
        ...report,
        apiTelemetry: apiTelemetry.snapshot({ limit: 12 }),
    });
});

router.get('/market-catalysts', validateRequest({ query: marketCatalystsQuerySchema }), (req, res) => {
    const { getUpcomingMarketCatalysts } = require('../services/market-catalysts');
    const q = req.validated.query || {};
    const daysAhead = q.days ?? 45;
    const limit = q.limit ?? 10;
    const category = String(q.category || 'all').toLowerCase();
    const report = getUpcomingMarketCatalysts({ daysAhead, category, limit });
    res.set('Cache-Control', 'public, s-maxage=1800, stale-while-revalidate=3600');
    res.json(report);
});

router.get('/executive-pulse', (req, res) => {
    const { buildExecutivePulse } = require('../services/executive-pulse-service');
    const pulse = buildExecutivePulse();
    res.set('Cache-Control', 'public, s-maxage=300, stale-while-revalidate=900');
    res.status(pulse.available ? 200 : 503).json(pulse);
});

function serveMarranasAlerts(req, res) {
    const { loadCachedProteinML, buildMarranasAlerts } = require('../ml/protein-ml-engine');
    const artifact = loadCachedProteinML();
    if (!artifact) {
        return res.status(503).json({ available: false, error: 'VALL-Proteínas aún no tiene un corte entrenado en caché.' });
    }
    const species = String(req.query.species || '').trim().toLowerCase() || null;
    const region = String(req.query.region || '').trim().toUpperCase() || null;
    const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 20));
    const alerts = buildMarranasAlerts(artifact, { species, region, limit });
    res.set('Cache-Control', 'public, s-maxage=300, stale-while-revalidate=900');
    res.json({
        available: true,
        model: artifact.model || 'VALL-Proteínas',
        version: artifact.version,
        generatedAt: artifact.generatedAt,
        count: alerts.length,
        bySeverity: {
            critica: alerts.filter(a => a.severity === 'CRÍTICA').length,
            alta: alerts.filter(a => a.severity === 'ALTA').length,
            vigilancia: alerts.filter(a => a.severity === 'VIGILANCIA').length,
        },
        alerts,
    });
}

router.get('/marranas/alertas', serveMarranasAlerts);
router.get('/proteinas/ml-alertas', serveMarranasAlerts);
router.get('/vall-proteinas/alertas', serveMarranasAlerts);

module.exports = router;
