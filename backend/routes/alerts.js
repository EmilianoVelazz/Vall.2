'use strict';

const express = require('express');
const rateLimit = require('express-rate-limit');
const { verifyToken } = require('./auth');
const { z, validateRequest } = require('../lib/validate-request');
const { accountKey } = require('../lib/resource-limits');
const { reportMailStatus, mailFailure } = require('../services/report-mailer');
const {
    getAccountAlertConfigAsync,
    saveAccountAlertConfigAsync,
    evaluateRulesAgainstLiveMarket,
    dispatchProactiveAlerts,
} = require('../services/proactive-alerts-service');

const router = express.Router();

const alertTestLimiter = rateLimit({
    keyGenerator: accountKey,
    windowMs: 60 * 60 * 1000,
    max: 5,
    standardHeaders: true,
    legacyHeaders: false,
    handler: (req, res) => {
        const reset = new Date(req.rateLimit?.resetTime).getTime();
        const retryAfterSeconds = Math.max(1, Math.ceil(((Number.isFinite(reset) ? reset : Date.now() + 60 * 60 * 1000) - Date.now()) / 1000));
        res.setHeader('Retry-After', String(retryAfterSeconds));
        res.status(429).json({
            success: false,
            code: 'ALERT_TEST_RATE_LIMIT',
            error: 'Alcanzaste el límite de pruebas de alerta por hora. Intenta más tarde.',
            retryAfterSeconds,
        });
    },
});

router.get('/alerts/config', verifyToken, async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    try {
        const config = await getAccountAlertConfigAsync(req.user.email);
        const liveEvaluation = evaluateRulesAgainstLiveMarket(config.rules);
        const mail = reportMailStatus();
        res.json({
            success: true,
            ...config,
            mailConfigured: mail.configured,
            liveEvaluation,
        });
    } catch (error) {
        console.error('/api/alerts/config GET:', error.code || error.message);
        res.status(error.status === 503 ? 503 : 500).json({ success: false, error: 'No se pudo consultar la configuración de alertas.' });
    }
});

const alertConfigBodySchema = z.object({
    enabled: z.boolean().optional(),
    email: z.string().trim().max(254).optional(),
    cooldownHours: z.coerce.number().min(1).max(168).optional(),
    rules: z.union([z.array(z.record(z.string(), z.unknown())).max(25), z.record(z.string(), z.unknown())]).optional(),
}).passthrough();

router.post('/alerts/config', verifyToken, validateRequest({ body: alertConfigBodySchema }), async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    try {
        const config = await saveAccountAlertConfigAsync(req.user.email, req.validated.body || {});
        const liveEvaluation = evaluateRulesAgainstLiveMarket(config.rules);
        const mail = reportMailStatus();
        res.json({
            success: true,
            ...config,
            mailConfigured: mail.configured,
            liveEvaluation,
        });
    } catch (error) {
        if (error.status === 400) {
            return res.status(400).json({ success: false, error: error.message || 'Configuración de alertas no válida.' });
        }
        console.error('/api/alerts/config POST:', error.code || error.message);
        res.status(error.status === 503 ? 503 : 500).json({ success: false, error: 'No se pudo guardar la configuración de alertas.' });
    }
});

router.post('/alerts/test', verifyToken, alertTestLimiter, async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    try {
        const outcome = await dispatchProactiveAlerts({ accountEmail: req.user.email, force: true });
        const item = outcome.results[0] || { sent: false, reason: 'NO_RESULT' };
        if (item.reason === 'TEST_COOLDOWN') {
            if (item.retryAfterSeconds) res.setHeader('Retry-After', String(item.retryAfterSeconds));
            return res.status(429).json({
                success: false,
                mailConfigured: outcome.mailConfigured,
                ...item,
            });
        }
        res.json({
            success: true,
            mailConfigured: outcome.mailConfigured,
            ...item,
        });
    } catch (error) {
        const safeErr = mailFailure(error);
        console.error('/api/alerts/test POST:', safeErr.code);
        res.status(safeErr.status || 502).json({ success: false, code: safeErr.code, error: safeErr.message || 'No se pudo ejecutar la prueba de alerta.' });
    }
});

module.exports = router;
