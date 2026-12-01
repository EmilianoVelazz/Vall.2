'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { fork } = require('node:child_process');
const { loadCachedProteinML } = require('./protein-ml-engine');
const { CACHE_DIR } = require('../lib/config');
const { databaseConfig, connectDatabase } = require('../lib/database-connection');

const TRAIN_SCRIPT = path.resolve(__dirname, '../../scripts/train-protein-ml.cjs');
const LOCK_FILE = path.join(CACHE_DIR, '.protein-ml-train.lock');
const STALE_LOCK_MS = 20 * 60 * 1000;
const HEARTBEAT_INTERVAL_MS = 30 * 1000;
const HEARTBEAT_STALE_MS = 3 * 60 * 1000;
// Clave determinista de 2 enteros de 32 bits ('VALL', 'PROT') para pg_try_advisory_lock
const ADVISORY_LOCK_KEY = Object.freeze([0x56414c4c, 0x50524f54]);
const HOST_ID = os.hostname();

let activeRun = null;

function isPidAlive(pid) {
    if (!Number.isInteger(pid) || pid <= 0) return false;
    try {
        process.kill(pid, 0);
        return true;
    } catch (err) {
        return err?.code === 'EPERM';
    }
}

function readLock(nowMs = Date.now(), hostId = HOST_ID) {
    try {
        if (!fs.existsSync(LOCK_FILE)) return null;
        const parsed = JSON.parse(fs.readFileSync(LOCK_FILE, 'utf8'));
        const startedAtMs = Number(parsed?.startedAtMs || 0);
        const heartbeatAtMs = Number(parsed?.heartbeatAtMs || startedAtMs || 0);
        const age = nowMs - startedAtMs;
        const heartbeatAge = nowMs - heartbeatAtMs;
        const sameHost = !parsed?.host || parsed.host === hostId;
        const stale = age > STALE_LOCK_MS
            || (sameHost ? !isPidAlive(Number(parsed?.pid)) : heartbeatAge > HEARTBEAT_STALE_MS);
        if (stale) {
            try { fs.unlinkSync(LOCK_FILE); } catch { /* ignore */ }
            return null;
        }
        return parsed;
    } catch {
        return null;
    }
}

function acquireFileLock(owner = 'runner') {
    fs.mkdirSync(path.dirname(LOCK_FILE), { recursive: true });
    const existing = readLock();
    if (existing) return null;
    const token = crypto.randomUUID();
    const nowMs = Date.now();
    const payload = {
        pid: process.pid,
        host: HOST_ID,
        token,
        owner,
        startedAtMs: nowMs,
        heartbeatAtMs: nowMs,
        startedAt: new Date(nowMs).toISOString(),
    };
    try {
        const fd = fs.openSync(LOCK_FILE, 'wx');
        fs.writeFileSync(fd, JSON.stringify(payload));
        fs.closeSync(fd);
        return payload;
    } catch (err) {
        if (err?.code === 'EEXIST') return null;
        throw err;
    }
}

function refreshFileLockHeartbeat(lockPayload) {
    if (!lockPayload?.token) return;
    try {
        if (!fs.existsSync(LOCK_FILE)) return;
        const current = JSON.parse(fs.readFileSync(LOCK_FILE, 'utf8'));
        if (current?.token !== lockPayload.token) return;
        const updated = { ...current, heartbeatAtMs: Date.now() };
        const tmp = `${LOCK_FILE}.${process.pid}.${Date.now()}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify(updated));
        fs.renameSync(tmp, LOCK_FILE);
    } catch { /* no bloquear entrenamiento por fallo de heartbeat */ }
}

function releaseFileLock(token = null) {
    try {
        if (!fs.existsSync(LOCK_FILE)) return;
        if (token) {
            const current = JSON.parse(fs.readFileSync(LOCK_FILE, 'utf8'));
            if (current?.token && current.token !== token) return;
        }
        fs.unlinkSync(LOCK_FILE);
    } catch { /* ignore */ }
}

async function acquireAdvisoryLock() {
    if (process.env.PROTEIN_ML_LOCAL_ONLY === 'true' || process.env.NODE_ENV === 'test') {
        return { mode: 'skipped', db: null };
    }
    if (!databaseConfig()) return { mode: 'skipped', db: null };
    let db = null;
    try {
        db = await connectDatabase();
        if (!db) return { mode: 'skipped', db: null };
        const res = await db.query('SELECT pg_try_advisory_lock($1, $2) AS acquired', [ADVISORY_LOCK_KEY[0], ADVISORY_LOCK_KEY[1]]);
        const acquired = Boolean(res?.rows?.[0]?.acquired);
        if (!acquired) {
            await db.end().catch(() => {});
            return { mode: 'busy', db: null };
        }
        return { mode: 'acquired', db };
    } catch (err) {
        await db?.end?.().catch(() => {});
        console.warn('[VALL-Proteínas Runner] Advisory lock de PostgreSQL no disponible; se usa lockfile con heartbeat:', err.message);
        return { mode: 'fallback', db: null };
    }
}

async function releaseAdvisoryLock(handle) {
    if (!handle?.db) return;
    try {
        await handle.db.query('SELECT pg_advisory_unlock($1, $2)', [ADVISORY_LOCK_KEY[0], ADVISORY_LOCK_KEY[1]]);
    } catch { /* ignore */ }
    await handle.db.end().catch(() => {});
}

function isProteinTrainingRunning() {
    return Boolean(activeRun || readLock());
}

/**
 * Executes `scripts/train-protein-ml.cjs` in an isolated child process so
 * heavy synchronous ML training never blocks Express's main event loop.
 * Uses PostgreSQL session advisory locks + host-aware heartbeat lockfiles
 * so multi-container Dokploy deployments never run concurrent trainings.
 */
function runProteinTrainingIsolated({ seedOutOfTimeAudit = false, now = Date.now(), owner = 'closed-loop' } = {}) {
    if (activeRun) return activeRun;

    const promise = (async () => {
        const advisory = await acquireAdvisoryLock();
        if (advisory.mode === 'busy') {
            const err = new Error('Ya existe un entrenamiento de VALL-Proteínas en curso en otra instancia.');
            err.code = 'PROTEIN_ML_BUSY';
            throw err;
        }

        const fileLock = acquireFileLock(owner);
        if (!fileLock) {
            await releaseAdvisoryLock(advisory);
            const err = new Error('Ya existe un entrenamiento de VALL-Proteínas en curso.');
            err.code = 'PROTEIN_ML_BUSY';
            throw err;
        }

        return new Promise((resolve, reject) => {
            const args = seedOutOfTimeAudit ? ['--seed-audit'] : [];
            const env = { ...process.env, PROTEIN_ML_NOW_MS: String(Number(now) || Date.now()) };
            const execArgv = process.execArgv.filter(arg => !arg.startsWith('--inspect'));
            const child = fork(TRAIN_SCRIPT, args, {
                cwd: path.resolve(__dirname, '../..'),
                env,
                execArgv,
                stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
            });

            let ipcSummary = null;
            let settled = false;
            const heartbeatTimer = setInterval(() => refreshFileLockHeartbeat(fileLock), HEARTBEAT_INTERVAL_MS);
            heartbeatTimer.unref?.();

            const finish = (fn, val) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                clearInterval(heartbeatTimer);
                releaseFileLock(fileLock.token);
                Promise.resolve(releaseAdvisoryLock(advisory)).finally(() => {
                    activeRun = null;
                    fn(val);
                });
            };

            const timer = setTimeout(() => {
                try { child.kill('SIGTERM'); } catch { /* ignore */ }
                finish(reject, new Error('Tiempo límite excedido en el entrenamiento aislado de VALL-Proteínas (15 min).'));
            }, 15 * 60 * 1000);
            timer.unref?.();

            child.on('message', msg => {
                if (msg && msg.type === 'result') ipcSummary = msg;
            });
            child.on('error', err => finish(reject, err));
            child.on('exit', (code, signal) => {
                if (code !== 0) {
                    return finish(reject, new Error(`El proceso de entrenamiento VALL-Proteínas terminó con código ${code ?? signal}.`));
                }
                const cached = loadCachedProteinML();
                finish(resolve, {
                    artifact: cached,
                    dbStats: ipcSummary?.dbStats || null,
                    summary: ipcSummary?.summary || (cached ? {
                        version: cached.version,
                        activeModels: cached.stats?.activeModels || 0,
                        avgWalkForwardDirectionalAccuracyPct: cached.stats?.avgWalkForwardDirectionalAccuracyPct ?? null,
                        avgBrierScore: cached.stats?.avgBrierScore ?? null,
                        dokployPersistence: cached.stats?.dokployPersistence || null,
                    } : null),
                });
            });
        });
    })();

    activeRun = promise.finally(() => {
        if (activeRun === promise) activeRun = null;
    });
    return activeRun;
}

module.exports = {
    LOCK_FILE,
    ADVISORY_LOCK_KEY,
    HEARTBEAT_STALE_MS,
    readLock,
    isProteinTrainingRunning,
    runProteinTrainingIsolated,
};
