'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '.env'), quiet: true });
require('./lib/tls-trust').configureSystemTrust();

try {
    require('ssl-root-cas').inject();
    process.env._TLS_STRICT = '1';
    console.log('  [TLS] ssl-root-cas inyectado en worker — verificación TLS completa.');
} catch {
    process.env._TLS_STRICT = '1';
    console.warn('  [TLS] ssl-root-cas no disponible en worker.');
}

const finanzasRouter = require('./routes/finanzas');
const { initCommodityWarmer, startMarketExecutiveReportsScheduler } = require('./routes/market');
const exportRouter = require('./routes/export');
const { mexicoReports } = require('./services/mexico-executive-reports');
const { startBackgroundJobs } = require('./lib/background-jobs');

console.log('\n  VALLNEWS Worker · iniciando schedulers, warmers y motores ML...');
const jobs = startBackgroundJobs({
    finanzasRouter,
    startMarketExecutiveReportsScheduler,
    exportRouter,
    mexicoReports,
    initCommodityWarmer,
    isServerless: false,
});

// Heartbeat para healthchecks de Docker/Dokploy sin abrir un puerto HTTP.
const HEARTBEAT_FILE = path.join(os.tmpdir(), 'vallnews-worker.heartbeat');
const touchHeartbeat = () => {
    try { fs.writeFileSync(HEARTBEAT_FILE, String(Date.now())); } catch { /* ignorar */ }
};
touchHeartbeat();
const keepAlive = setInterval(touchHeartbeat, 30 * 1000);

let shuttingDown = false;
function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`\n  [worker-shutdown] Recibida señal ${signal}; deteniendo trabajos en segundo plano...`);
    clearInterval(keepAlive);
    jobs.stop();
    try { fs.unlinkSync(HEARTBEAT_FILE); } catch { /* ignorar */ }
    require('./lib/database-connection').closeDatabasePool().finally(() => {
        console.log('  [worker-shutdown] Worker y pool BD detenidos limpiamente.');
        process.exit(0);
    });
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
