'use strict';

// Panel administrativo de Proyecto Loopus y VALL-Proteínas (ML/IA).
// Separado de routes/auth.js para mantener backend/auth-server.js ligero
// en Vercel (/api/auth.js) y evitar acoplar sesiones con motores ML.
const express = require('express');
const { verifyToken, requireProfileAdmin } = require('./auth');

const router = express.Router();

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

router.post('/admin/loopus-proposals/approve-high-confidence', verifyToken, requireProfileAdmin, express.json({ limit: '4kb' }), async (req, res) => {
    try {
        const minConfidence = Number(req.body?.minConfidence ?? 90);
        if (!Number.isFinite(minConfidence) || minConfidence < 50 || minConfidence > 100) {
            return res.status(400).json({ success: false, error: 'Umbral de confianza inválido (debe ser entre 50 y 100).' });
        }
        const domain = typeof req.body?.domain === 'string' && ['chat', 'reports', 'both'].includes(req.body.domain) ? req.body.domain : null;
        const limit = Math.min(200, Math.max(1, Number(req.body?.limit) || 50));
        const { approveHighConfidenceProposals } = require('../ai/ml-persistence');
        const result = await approveHighConfidenceProposals({ minConfidence, domain, limit, reviewNotes: req.body?.reviewNotes });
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

router.post('/admin/loopus-predictions/train', verifyToken, requireProfileAdmin, express.json({ limit: '4kb' }), async (req, res) => {
    try {
        const offlineOnly = req.body?.offlineOnly === true || process.env.NODE_ENV === 'test';
        const { buildPredictiveShowcase, distillPredictiveRulesFromShowcase } = require('../ml/predictive-showcase');
        const { updateReasoningPlaybook } = require('../ai/loopus-knowledge');
        const { persistRuleProposals } = require('../ai/ml-persistence');
        const showcase = await buildPredictiveShowcase({ offlineOnly, persistSupabase: !offlineOnly });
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
});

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

router.post('/admin/loopus-knowledge/reindex', verifyToken, requireProfileAdmin, express.json({ limit: '4kb' }), async (req, res) => {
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
});

router.get('/admin/loopus-sft-export', verifyToken, requireProfileAdmin, async (req, res) => {
    try {
        const rawFormat = String(req.query?.format || 'gemini').trim().toLowerCase();
        if (!['gemini', 'openai_chat'].includes(rawFormat)) {
            return res.status(400).json({ success: false, error: 'Formato SFT inválido. Usa gemini u openai_chat.' });
        }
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

router.post('/admin/loopus-proposals/:id/review', verifyToken, requireProfileAdmin, express.json({ limit: '8kb' }), async (req, res) => {
    try {
        const rawId = String(req.params.id || '').trim();
        const validId = /^(?:[1-9]\d{0,14}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.test(rawId);
        if (!validId) return res.status(400).json({ success: false, error: 'Identificador de propuesta inválido.' });
        const status = req.body?.status;
        if (!['approved', 'rejected', 'pending_human_review'].includes(status)) {
            return res.status(400).json({ success: false, error: 'Estado inválido. Usa approved, rejected o pending_human_review.' });
        }
        const { reviewRuleProposal } = require('../ai/ml-persistence');
        const updated = await reviewRuleProposal(rawId, { status, reviewNotes: req.body?.reviewNotes });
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

router.post(['/admin/marranas/retrain', '/admin/vall-proteinas/retrain'], verifyToken, requireProfileAdmin, express.json({ limit: '4kb' }), async (req, res) => {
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
