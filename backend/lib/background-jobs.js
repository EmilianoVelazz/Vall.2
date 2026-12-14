'use strict';

/**
 * Orquesta todos los schedulers, warmers y workers en segundo plano de VALLNews
 * y devuelve un controlador `stop()` para apagado limpio (tanto en server.js
 * como en el entrypoint dedicado backend/worker.js).
 */
function startBackgroundJobs({
    finanzasRouter,
    startMarketExecutiveReportsScheduler,
    exportRouter,
    mexicoReports,
    initCommodityWarmer,
    isServerless = Boolean(process.env.VERCEL),
} = {}) {
    const timers = [];
    const cleanups = [];

    const registerCleanup = (fn) => {
        if (typeof fn === 'function') cleanups.push(fn);
    };

    const registerTimer = (handle) => {
        if (handle) {
            handle.unref?.();
            timers.push(handle);
        }
        return handle;
    };

    require('../ml/protein-ml-engine').installBundledProteinModel();

    if (typeof initCommodityWarmer === 'function') {
        initCommodityWarmer({ runBackgroundJobs: true, isServerless });
    }

    // Persistent cuts can predate the newly deployed content schema.
    void require('./report-content-upgrade').upgradeReportContent({
        loadMarkets: () => require('../services/market-report-store').load(),
        refreshNews: snapshot => require('../routes/market').ensureMarketNewsCoverage(snapshot, { force: true }),
        loadMexico: () => require('../services/mexico-report-store').load(),
        refreshMexico: () => mexicoReports.refresh(),
    })
        .then(result => console.log('[report-content-upgrade]', JSON.stringify(result)))
        .catch(() => console.warn('[report-content-upgrade] Se revisará en el siguiente corte.'));

    registerCleanup(finanzasRouter?.startExecutiveReportsScheduler?.()?.stop);
    registerCleanup(startMarketExecutiveReportsScheduler?.()?.stop);
    registerCleanup(exportRouter?.startReportEmailScheduler?.()?.stop);
    finanzasRouter?.initDailyNewsWarmer?.();

    const { scheduleDailyReport } = require('./report-schedule');
    registerCleanup(scheduleDailyReport(() => mexicoReports.refresh(), 'mexico-reports')?.stop);
    registerCleanup(scheduleDailyReport(() => require('../ml/forecast-review-job').runForecastReview(), 'orion-forecast-review')?.stop);
    registerCleanup(scheduleDailyReport(() => require('../ml/protein-ml-closed-loop').runProteinClosedLoopCycle({ retrain: true }), 'marranas-ml-closed-loop')?.stop);

    registerTimer(setTimeout(() => {
        require('../ml/protein-ml-closed-loop').runProteinClosedLoopCycle({ retrain: false })
            .catch(err => console.warn('[worker] protein-ml-closed-loop:', err?.message || err));
    }, 90_000));

    const retrainWorker = require('../ml/protein-ml-jobs').startProteinRetrainJobWorker();
    registerCleanup(retrainWorker?.stop);

    registerTimer(setInterval(() => {
        require('../ml/protein-nlp-events').fetchAndClassifyProteinNlpEvents()
            .catch(err => console.warn('[worker] protein-nlp-events:', err?.message || err));
    }, 6 * 60 * 60 * 1000));

    registerTimer(setInterval(() => {
        require('../services/proactive-alerts-service').dispatchProactiveAlerts()
            .catch(err => console.warn('[worker] proactive-alerts:', err?.message || err));
    }, 2 * 60 * 60 * 1000));

    const { initSNIIMWarmer } = require('./sniim-service');
    registerCleanup(initSNIIMWarmer()?.stop);
    if (!isServerless && process.env.PROTEIN_ML_LOCAL_ONLY !== 'true') {
        registerCleanup(require('../ml/protein-sniim-capture').startProteinSniimCapture()?.stop);
    }
    if (!isServerless && process.env.PROTEIN_ML_LOCAL_ONLY === 'true'
        && process.env.VALL_REPORT_STORAGE_LOCAL_ONLY === 'true') {
        registerCleanup(require('../ml/local-protein-observer').startLocalProteinObserver()?.stop);
    }
    const { initProteinSourceIngestion } = require('./protein-source-ingestion');
    initProteinSourceIngestion(true);
    const { initGeminiWholesalePriceWarmer } = require('./gemini-wholesale-price-service');
    registerCleanup(initGeminiWholesalePriceWarmer()?.stop);
    const { initWeeklyStateLivestockWarmer } = require('./weekly-state-livestock-service');
    registerCleanup(initWeeklyStateLivestockWarmer()?.stop);

    // ── Proyecto Loopus · aprendizaje continuo y control de integridad ────────
    try {
        const brainWorker = require('../ai/brain-worker');
        const handle = brainWorker.startWorker();
        registerCleanup(handle?.stop || brainWorker.stopWorker);
    } catch (e) {
        console.warn('  [Loopus] No se pudo iniciar el worker supervisado:', e.message);
    }
    try {
        const mlWorker = require('../ai/ml-unsupervised');
        const handle = mlWorker.startMLWorker(6);
        registerCleanup(handle?.stop || mlWorker.stopMLWorker);
    } catch (e) {
        console.warn('  [Loopus] No se pudo iniciar el motor no supervisado:', e.message);
    }

    let stopped = false;
    return {
        stop() {
            if (stopped) return;
            stopped = true;
            for (const timer of timers) {
                try { clearTimeout(timer); clearInterval(timer); } catch { /* ignorar */ }
            }
            for (const fn of cleanups) {
                try { fn(); } catch { /* ignorar */ }
            }
        },
    };
}

module.exports = { startBackgroundJobs };
