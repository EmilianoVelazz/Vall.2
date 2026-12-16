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

// Heartbeat estructurado en volumen compartido (backend/cache) para que tanto
// el healthcheck de Dokploy como vallnews-web puedan leer el estado real del worker.
const SHARED_HEARTBEAT_FILE = path.join(__dirname, 'cache', 'worker.heartbeat');
const FALLBACK_HEARTBEAT_FILE = path.join(os.tmpdir(), 'vallnews-worker.heartbeat');
let activeHeartbeatFile = SHARED_HEARTBEAT_FILE;
const startedAt = Date.now();
let shuttingDown = false;
const touchHeartbeat = () => {
    const payload = JSON.stringify({
        status: shuttingDown ? 'stopping' : 'ok',
        ts: Date.now(),
        pid: process.pid,
        uptimeSec: Math.round((Date.now() - startedAt) / 1000),
        rssMb: Math.round(process.memoryUsage().rss / (1024 * 1024)),
    });
    try {
        fs.mkdirSync(path.dirname(SHARED_HEARTBEAT_FILE), { recursive: true });
        fs.writeFileSync(SHARED_HEARTBEAT_FILE, payload);
        activeHeartbeatFile = SHARED_HEARTBEAT_FILE;
    } catch {
        try {
            fs.writeFileSync(FALLBACK_HEARTBEAT_FILE, payload);
            activeHeartbeatFile = FALLBACK_HEARTBEAT_FILE;
        } catch { /* ignorar */ }
    }
};
touchHeartbeat();
const keepAlive = setInterval(touchHeartbeat, 30 * 1000);

function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`\n  [worker-shutdown] Recibida señal ${signal}; deteniendo trabajos en segundo plano...`);
    clearInterval(keepAlive);
    jobs.stop();
    try { fs.unlinkSync(activeHeartbeatFile); } catch { /* ignorar */ }
    require('./lib/database-connection').closeDatabasePool().finally(() => {
        console.log('  [worker-shutdown] Worker y pool BD detenidos limpiamente.');
        process.exit(0);
    });
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
