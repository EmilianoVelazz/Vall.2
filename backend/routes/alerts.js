'use strict';

const express = require('express');
const { verifyToken } = require('./auth');
const { reportMailStatus } = require('../services/report-mailer');
const {
    getAccountAlertConfig,
    saveAccountAlertConfig,
    evaluateRulesAgainstLiveMarket,
    dispatchProactiveAlerts,
} = require('../services/proactive-alerts-service');

const router = express.Router();

router.get('/alerts/config', verifyToken, (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    const config = getAccountAlertConfig(req.user.email);
    const liveEvaluation = evaluateRulesAgainstLiveMarket(config.rules);
    const mail = reportMailStatus();
    res.json({
        success: true,
        ...config,
        mailConfigured: mail.configured,
        liveEvaluation,
    });
});

router.post('/alerts/config', verifyToken, (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    try {
        const config = saveAccountAlertConfig(req.user.email, req.body || {});
        const liveEvaluation = evaluateRulesAgainstLiveMarket(config.rules);
        const mail = reportMailStatus();
        res.json({
            success: true,
            ...config,
            mailConfigured: mail.configured,
            liveEvaluation,
        });
    } catch (error) {
        res.status(error.status || 400).json({ success: false, error: error.message || 'No se pudo guardar la configuración de alertas.' });
    }
});

router.post('/alerts/test', verifyToken, async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    try {
        const outcome = await dispatchProactiveAlerts({ accountEmail: req.user.email, force: true });
        const item = outcome.results[0] || { sent: false, reason: 'NO_RESULT' };
        res.json({
            success: true,
            mailConfigured: outcome.mailConfigured,
            ...item,
        });
    } catch (error) {
        res.status(502).json({ success: false, error: error.message || 'No se pudo ejecutar la prueba de alerta.' });
    }
});

module.exports = router;
