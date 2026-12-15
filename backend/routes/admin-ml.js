'use strict';

// Panel administrativo de Proyecto Loopus y VALL-Proteínas (ML/IA).
// Separado de routes/auth.js para mantener backend/auth-server.js ligero
// en Vercel (/api/auth.js) y evitar acoplar sesiones con motores ML.
const express = require('express');
const rateLimit = require('express-rate-limit');
const { verifyToken, requireProfileAdmin } = require('./auth');
const { accountKey, createWorkGate } = require('../lib/resource-limits');
const { z, validateRequest } = require('../lib/validate-request');

const adminMlHeavyLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 10,
    keyGenerator: accountKey,
    skip: () => process.env.NODE_ENV === 'test',
    standardHeaders: true,
    legacyHeaders: false,
    message: { success: false, error: 'Demasiadas ejecuciones pesadas de ML. Espera unos minutos.' },
});
const adminTrainGate = createWorkGate({ maxActive: 1, maxPerUser: 1 }).wrap;
const adminReindexGate = createWorkGate({ maxActive: 1, maxPerUser: 1 }).wrap;

const router = express.Router();

router.get('/admin/ml-operations', verifyToken, requireProfileAdmin, (_req, res) => {
    res.set('Cache-Control', 'private, no-store');
    try { res.json({ success: true, ...require('../ml/ml-health').loadMlOperations() }); }
    catch { res.status(503).json({ success: false, error: 'No se pudo verificar el estado de los modelos. Se conserva el historial.' }); }
});

router.post('/admin/ml-lab/:action', verifyToken, requireProfileAdmin, express.json({ limit: '4kb' }), (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    try {
        const { mlOperationsStore: store } = require('../ml/ml-operations-store');
        if (req.params.action === 'review') store.review();
        else if (['activate', 'rollback'].includes(req.params.action)) {
            if (!['protein', 'general'].includes(req.body?.family) || !/^[a-f0-9]{64}$/.test(req.body?.expectedRevision || '')) {
                return res.status(400).json({ success: false, error: 'Selecciona un modelo válido y actualiza su estado.' });
            }
            store.swap({ family: req.body.family, expectedRevision: req.body.expectedRevision, rollback: req.params.action === 'rollback' });
        } else return res.status(404).json({ success: false, error: 'Acción no disponible.' });
        res.json({ success: true, ...require('../ml/ml-health').loadMlOperations() });
    } catch (error) {
        const status = [400, 403, 409].includes(error.status) ? error.status : error.code === 'ML_LOCAL_BUSY' ? 409 : 503;
        res.status(status).json({ success: false, error: status < 500 ? error.message : 'No se completó la acción. Se conserva el historial para su revisión.' });
    }
});

router.get('/admin/loopus-proposals', verifyToken, requireProfileAdmin, async (req, res) => {
    try {
        const { listRuleProposals, getLoopusOverviewStats } = require('../ai/ml-persistence');
        const status = typeof req.query?.status === 'string' ? req.query.status : null;
        const domain = typeof req.query?.domain === 'string' ? req.query.domain : null;
        const search = typeof req.query?.q === 'string' ? req.query.q : '';
        const [proposals, stats] = await Promise.all([
            listRuleProposals({ status, domain, search, limit: req.query?.limit }),
            typeof getLoopusOverviewStats === 'function' ? getLoopusOverviewStats() : Promise.resolve(null),
        ]);
        res.set('Cache-Control', 'private, no-store');
        res.json({ success: true, proposals, ...(stats ? { stats } : {}) });
    } catch {
        res.status(503).json({ success: false, error: 'No se pudieron cargar las propuestas de Proyecto Loopus.' });
    }
});

const approveHighConfBodySchema = z.object({
    minConfidence: z.coerce.number().min(50).max(100).optional(),
    domain: z.enum(['chat', 'reports', 'both']).optional().nullable(),
    limit: z.coerce.number().int().min(1).max(200).optional(),
    reviewNotes: z.string().max(1000).optional(),
});

router.post(
    '/admin/loopus-proposals/approve-high-confidence',
    verifyToken,
    requireProfileAdmin,
    express.json({ limit: '4kb' }),
    validateRequest({ body: approveHighConfBodySchema }),
    async (req, res) => {
    try {
        const minConfidence = req.validated.body.minConfidence ?? 90;
        const domain = req.validated.body.domain || null;
        const limit = req.validated.body.limit ?? 50;
        const { approveHighConfidenceProposals } = require('../ai/ml-persistence');
        const result = await approveHighConfidenceProposals({ minConfidence, domain, limit, reviewNotes: req.validated.body.reviewNotes });
        res.set('Cache-Control', 'private, no-store');
        res.json({ success: true, ...result });
    } catch (error) {
        const code = Number.isInteger(error?.status) && error.status >= 400 && error.status < 500 ? error.status : 503;
        if (code >= 500) console.error('/api/admin/loopus-proposals/approve-high-confidence:', error?.message);
        res.status(code).json({ success: false, error: code < 500 ? (error?.message || 'Solicitud inválida.') : 'No se pudieron aprobar las propuestas en lote.' });
    }
});

router.get('/admin/loopus-reviews', verifyToken, requireProfileAdmin, async (req, res) => {
    try {
        const { listMarketReviews } = require('../ai/ml-persistence');
        const reviews = await listMarketReviews({ limit: req.query?.limit });
        res.set('Cache-Control', 'private, no-store');
        res.json({ success: true, reviews });
    } catch {
        res.status(503).json({ success: false, error: 'No se pudieron cargar las auditorías de mercado.' });
    }
});

router.get('/admin/loopus-predictions', verifyToken, requireProfileAdmin, async (req, res) => {
    try {
        const { loadCachedPredictiveShowcase, buildPredictiveShowcase } = require('../ml/predictive-showcase');
        const cached = loadCachedPredictiveShowcase();
        const showcase = cached?.unsupervisedDiagnostics && Array.isArray(cached?.multivariateModels)
            ? cached
            : await buildPredictiveShowcase({ offlineOnly: true });
        res.set('Cache-Control', 'private, no-store');
        res.json({ success: true, showcase });
    } catch {
        res.status(503).json({ success: false, error: 'No se pudieron cargar las predicciones y demostraciones de Loopus ML.' });
    }
});

router.post('/admin/loopus-predictions/train', verifyToken, requireProfileAdmin, adminMlHeavyLimiter, express.json({ limit: '4kb' }), adminTrainGate(async (req, res) => {
    try {
        const offlineOnly = req.body?.offlineOnly === true || process.env.NODE_ENV === 'test';
        const { buildPredictiveShowcase, distillPredictiveRulesFromShowcase } = require('../ml/predictive-showcase');
        const { updateReasoningPlaybook } = require('../ai/loopus-knowledge');
        const { persistRuleProposals } = require('../ai/ml-persistence');
        const localLab = process.env.VALL_ML_LOCAL_ONLY === 'true';
        const showcase = await buildPredictiveShowcase({ offlineOnly, persistSupabase: !offlineOnly && !localLab, persistCache: !localLab });
        if (localLab) {
            require('../ml/ml-operations-store').mlOperationsStore.registerCandidate('general', showcase);
            return res.json({ success: true, staged: true, showcase: require('../ml/predictive-showcase').loadCachedPredictiveShowcase(),
                rulesDistilled: 0, playbookAdded: 0, persistedRules: 0, message: 'Candidato registrado en el laboratorio local. El modelo actual se conserva.' });
        }
        const rules = distillPredictiveRulesFromShowcase(showcase);
        const playbookAdded = updateReasoningPlaybook(rules);
        let persistedRules = 0;
        if (!offlineOnly && rules.length) {
            try {
                persistedRules = await persistRuleProposals(rules.map(r => ({
                    ...r,
                    source: {
                        provider: 'loopus-ml-forecaster-v5',
                        topic: r.topic,
                        domain: r.domain,
                        audience: r.audience,
                        reasoning_chain: r.reasoning_chain,
                        collected_at: new Date().toISOString(),
                    },
                })), null);
            } catch { /* Supabase opcional */ }
        }
        res.set('Cache-Control', 'private, no-store');
        res.json({ success: true, showcase, rulesDistilled: rules.length, playbookAdded, persistedRules });
    } catch (error) {
        console.error('/api/admin/loopus-predictions/train:', error?.message);
        res.status(503).json({ success: false, error: 'No se pudo completar el re-entrenamiento predictivo.' });
    }
}));

router.get('/admin/loopus-intelligence', verifyToken, requireProfileAdmin, async (_req, res) => {
    try {
        const { getVectorIndexStats } = require('../ai/vector-knowledge');
        const { getFeedbackStats } = require('../ai/closed-loop-feedback');
        const { buildSftDataset } = require('../ai/sft-dataset-builder');
        const { loadCachedPredictiveShowcase, buildPredictiveShowcase } = require('../ml/predictive-showcase');

        const vectorIndex = getVectorIndexStats();
        const feedback = getFeedbackStats();
        const sftPreview = buildSftDataset({ format: 'gemini' });
        const cached = loadCachedPredictiveShowcase();
        const showcase = cached?.unsupervisedDiagnostics && Array.isArray(cached?.multivariateModels)
            ? cached
            : await buildPredictiveShowcase({ offlineOnly: true });
        res.set('Cache-Control', 'private, no-store');
        res.json({
            success: true,
            intelligence: {
                vectorIndex,
                feedback,
                sftReadiness: {
                    count: sftPreview.count,
                    stats: sftPreview.stats,
                },
                multivariateCount: Array.isArray(showcase?.multivariateModels) ? showcase.multivariateModels.length : 0,
                elasticitiesCount: Array.isArray(showcase?.empiricalElasticities) ? showcase.empiricalElasticities.length : 0,
                unsupervised: showcase?.unsupervisedDiagnostics || null,
                conformalSummary: showcase?.conformalSummary || null,
            },
        });
    } catch {
        res.status(503).json({ success: false, error: 'No se pudo cargar el diagnóstico inteligente de Loopus.' });
    }
});

router.post('/admin/loopus-knowledge/reindex', verifyToken, requireProfileAdmin, adminMlHeavyLimiter, express.json({ limit: '4kb' }), adminReindexGate(async (req, res) => {
    try {
        const offlineOnly = req.body?.offlineOnly === true || process.env.NODE_ENV === 'test';
        const { GeminiProvider } = require('../ai/providers/gemini-provider');
        const { buildDefaultKnowledgeCorpus, indexKnowledgeDocuments, getVectorIndexStats } = require('../ai/vector-knowledge');
        const { distillClosedLoopProposals, getFeedbackStats } = require('../ai/closed-loop-feedback');

        const provider = !offlineOnly && process.env.GEMINI_API_KEY ? new GeminiProvider() : null;
        const corpus = buildDefaultKnowledgeCorpus();
        const indexResult = await indexKnowledgeDocuments(corpus, {
            provider,
            persistSupabase: !offlineOnly,
            generateEmbeddings: Boolean(provider),
        });
        const closedLoopResult = await distillClosedLoopProposals({
            limit: 12,
            provider,
            persistSupabase: !offlineOnly,
        });
        res.set('Cache-Control', 'private, no-store');
        res.json({
            success: true,
            offlineOnly,
            indexResult,
            closedLoopResult: {
                processedCount: closedLoopResult.processedCount,
                proposalsCreated: closedLoopResult.proposalsCreated,
                exemplarsPromoted: closedLoopResult.exemplarsPromoted,
            },
            vectorIndex: getVectorIndexStats(),
            feedback: getFeedbackStats(),
        });
    } catch (error) {
        console.error('/api/admin/loopus-knowledge/reindex:', error?.message);
        res.status(503).json({ success: false, error: 'No se pudo re-indexar la base vectorial.' });
    }
}));

const sftExportQuerySchema = z.object({
    format: z.string().trim().transform(v => v.toLowerCase()).pipe(z.enum(['gemini', 'openai_chat'])).optional(),
});

router.get('/admin/loopus-sft-export', verifyToken, requireProfileAdmin, validateRequest({ query: sftExportQuerySchema }), async (req, res) => {
    try {
        const rawFormat = req.validated.query.format || 'gemini';
        const { buildSftDataset } = require('../ai/sft-dataset-builder');
        const dataset = buildSftDataset({ format: rawFormat });
        res.set('Cache-Control', 'private, no-store');
        res.set('Content-Type', 'application/x-ndjson; charset=utf-8');
        res.set('Content-Disposition', `attachment; filename="vallnews-orion-sft-${dataset.format}.jsonl"`);
        res.set('X-VALL-SFT-Count', String(dataset.count));
        res.send(dataset.jsonl ? `${dataset.jsonl}\n` : '');
    } catch {
        res.status(503).json({ success: false, error: 'No se pudo exportar el dataset SFT.' });
    }
});

const proposalReviewParamsSchema = z.object({
    id: z.string().trim().regex(/^(?:[1-9]\d{0,14}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i, 'Identificador de propuesta inválido.'),
});
const proposalReviewBodySchema = z.object({
    status: z.enum(['approved', 'rejected', 'pending_human_review']),
    reviewNotes: z.string().max(1000).optional(),
});

router.post(
    '/admin/loopus-proposals/:id/review',
    verifyToken,
    requireProfileAdmin,
    express.json({ limit: '8kb' }),
    validateRequest({ params: proposalReviewParamsSchema, body: proposalReviewBodySchema }),
    async (req, res) => {
    try {
        const rawId = req.validated.params.id;
        const status = req.validated.body.status;
        const { reviewRuleProposal } = require('../ai/ml-persistence');
        const updated = await reviewRuleProposal(rawId, { status, reviewNotes: req.validated.body.reviewNotes });
        res.set('Cache-Control', 'private, no-store');
        res.json({ success: true, proposal: updated });
    } catch (error) {
        const code = Number.isInteger(error?.status) && error.status >= 400 && error.status < 500 ? error.status : 503;
        if (code >= 500) console.error('/api/admin/loopus-proposals/:id/review:', error?.message);
        res.status(code).json({ success: false, error: code < 500 ? (error?.message || 'Solicitud inválida.') : 'No se pudo actualizar la propuesta.' });
    }
});

// ── VALL-Proteínas · panel de salud y control del motor ML especializado ──
function getMarranasJobStatus() {
    return require('../ml/protein-ml-jobs').getAdminRetrainJobStatus();
}

function buildMarranasHealthPayload() {
    const { loadCachedProteinML, buildMarranasAlerts } = require('../ml/protein-ml-engine');
    const { loadCachedClosedLoopAudit } = require('../ml/protein-ml-closed-loop');
    const { loadCachedNlpEvents } = require('../ml/protein-nlp-events');

    const artifact = loadCachedProteinML();
    const audit = loadCachedClosedLoopAudit();
    const nlpEvents = artifact?.nlpEvents || loadCachedNlpEvents() || null;
    const alerts = artifact ? buildMarranasAlerts(artifact, { limit: 12 }) : [];

    return {
        available: Boolean(artifact),
        model: artifact?.model || 'VALL-Proteínas',
        displayName: artifact?.displayName || 'VALL-Proteínas · Modelo ML de predicción de proteínas',
        version: artifact?.version || null,
        generatedAt: artifact?.generatedAt || null,
        stats: artifact?.stats || null,
        summary: artifact?.summary || null,
        importParity: artifact?.importParity || null,
        nlpEvents: nlpEvents ? {
            version: nlpEvents.version,
            generatedAt: nlpEvents.generatedAt,
            windowDays: nlpEvents.windowDays,
            stats: nlpEvents.stats,
            bySpecies: nlpEvents.bySpecies,
            topEvents: (nlpEvents.topEvents || []).slice(0, 6),
        } : null,
        closedLoopAudit: audit ? {
            generatedAt: audit.generatedAt,
            summary: audit.summary,
            bySpecies: audit.bySpecies,
            byRegion: audit.byRegion,
        } : null,
        alertsSummary: {
            total: alerts.length,
            critica: alerts.filter(a => a.severity === 'CRÍTICA').length,
            alta: alerts.filter(a => a.severity === 'ALTA').length,
            vigilancia: alerts.filter(a => a.severity === 'VIGILANCIA').length,
            topAlerts: alerts.slice(0, 6),
        },
    };
}

router.get(['/admin/marranas/health', '/admin/vall-proteinas/health'], verifyToken, requireProfileAdmin, async (_req, res) => {
    try {
        res.set('Cache-Control', 'private, no-store');
        res.json({
            success: true,
            health: buildMarranasHealthPayload(),
            jobStatus: getMarranasJobStatus(),
        });
    } catch (error) {
        console.error('/api/admin/vall-proteinas/health:', error?.message);
        res.status(503).json({ success: false, error: 'No se pudo cargar la salud de VALL-Proteínas.' });
    }
});

router.post(['/admin/marranas/retrain', '/admin/vall-proteinas/retrain'], verifyToken, requireProfileAdmin, adminMlHeavyLimiter, express.json({ limit: '4kb' }), async (req, res) => {
    try {
        const mode = String(req.body?.mode || 'full').trim().toLowerCase();
        if (!['full', 'audit', 'nlp'].includes(mode)) {
            return res.status(400).json({ success: false, error: 'Modo inválido. Usa full, audit o nlp.' });
        }
        const dryRun = req.body?.dryRun === true || process.env.NODE_ENV === 'test';
        if (dryRun) {
            res.set('Cache-Control', 'private, no-store');
            return res.json({
                success: true,
                dryRun: true,
                mode,
                health: buildMarranasHealthPayload(),
                jobStatus: getMarranasJobStatus(),
            });
        }

        if (mode === 'nlp') {
            const { fetchAndClassifyProteinNlpEvents } = require('../ml/protein-nlp-events');
            const nlpEvents = await fetchAndClassifyProteinNlpEvents();
            res.set('Cache-Control', 'private, no-store');
            return res.json({
                success: true,
                mode,
                nlpEvents,
                health: buildMarranasHealthPayload(),
                jobStatus: getMarranasJobStatus(),
            });
        }

        if (mode === 'audit') {
            const { runProteinClosedLoopCycle } = require('../ml/protein-ml-closed-loop');
            const auditResult = await runProteinClosedLoopCycle({ retrain: false });
            res.set('Cache-Control', 'private, no-store');
            return res.json({
                success: true,
                mode,
                auditResult: auditResult?.auditSummary || auditResult?.audit?.summary || null,
                health: buildMarranasHealthPayload(),
                jobStatus: getMarranasJobStatus(),
            });
        }

        if (process.env.VERCEL) {
            res.set('Cache-Control', 'private, no-store');
            return res.status(501).json({
                success: false,
                code: 'SERVERLESS_RETRAIN_UNSUPPORTED',
                error: 'El re-entrenamiento completo (5–6 min) no se ejecuta en Vercel serverless; dispáralo desde Dokploy (vallnews-worker) o mediante npm run train:proteins.',
                jobStatus: getMarranasJobStatus(),
            });
        }

        const { enqueueAdminRetrainJob, processQueuedAdminRetrainJob } = require('../ml/protein-ml-jobs');
        const { conflict, jobStatus } = enqueueAdminRetrainJob({ requestedBy: req.user?.email || 'admin', mode: 'full' });
        if (conflict) {
            return res.status(409).json({
                success: false,
                error: 'Ya hay un re-entrenamiento completo de VALL-Proteínas en cola o en ejecución.',
                jobStatus,
            });
        }

        const runsBackgroundHere = String(process.env.RUN_BACKGROUND_JOBS || 'true').toLowerCase() !== 'false';
        if (runsBackgroundHere) {
            setImmediate(() => {
                void processQueuedAdminRetrainJob().catch(err => {
                    console.error('[VALL-Proteínas Admin Retrain] Error:', err.message);
                });
            });
        }

        res.set('Cache-Control', 'private, no-store');
        return res.status(202).json({
            success: true,
            mode: 'full',
            accepted: true,
            queued: !runsBackgroundHere,
            message: runsBackgroundHere
                ? 'Re-entrenamiento completo de VALL-Proteínas iniciado en segundo plano (≈5–6 min).'
                : 'Re-entrenamiento completo encolado para vallnews-worker (≈5–6 min).',
            jobStatus,
        });
    } catch (error) {
        console.error('/api/admin/vall-proteinas/retrain:', error?.message);
        res.status(503).json({ success: false, error: 'No se pudo ejecutar la acción de VALL-Proteínas.' });
    }
});

module.exports = router;
