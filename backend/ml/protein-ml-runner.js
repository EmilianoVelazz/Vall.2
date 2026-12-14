'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { fork } = require('node:child_process');
const { Client } = require('pg');
const { loadCachedProteinML } = require('./protein-ml-engine');
const { CACHE_DIR } = require('../lib/config');
const { databaseConfig, databaseTls } = require('../lib/database-connection');

const TRAIN_SCRIPT = path.resolve(__dirname, '../../scripts/train-protein-ml.cjs');
const LOCK_FILE = path.join(CACHE_DIR, '.protein-ml-train.lock');
const STALE_LOCK_MS = 20 * 60 * 1000;
const HEARTBEAT_INTERVAL_MS = 30 * 1000;
const HEARTBEAT_STALE_MS = 3 * 60 * 1000;
const CORRUPT_LOCK_GRACE_MS = 10 * 1000;
const KILL_GRACE_MS = 8 * 1000;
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

function isTransactionPoolerConfig(cfg) {
    if (!cfg) return false;
    if (Number(cfg.port) === 6543) return true;
    if (cfg.connectionString) {
        try {
            const parsed = new URL(cfg.connectionString);
            if (Number(parsed.port) === 6543) return true;
            if (/pooler\.supabase\.com$/i.test(parsed.hostname) && parsed.port !== '5432') return true;
        } catch { /* ignore */ }
    }
    return false;
}

function removeStaleLockAtomically(file) {
    const tombstone = `${file}.stale.${process.pid}.${crypto.randomUUID()}`;
    try {
        fs.renameSync(file, tombstone);
    } catch {
        return false;
    }
    try { fs.unlinkSync(tombstone); } catch { /* ignore */ }
    return true;
}

function readLock(nowMs = Date.now(), hostId = HOST_ID) {
    if (!fs.existsSync(LOCK_FILE)) return null;
    try {
        const parsed = JSON.parse(fs.readFileSync(LOCK_FILE, 'utf8'));
        const startedAtMs = Number(parsed?.startedAtMs || 0);
        const heartbeatAtMs = Number(parsed?.heartbeatAtMs || startedAtMs || 0);
        const age = nowMs - startedAtMs;
        const heartbeatAge = nowMs - heartbeatAtMs;
        const sameHost = !parsed?.host || parsed.host === hostId;
        const stale = age > STALE_LOCK_MS
            || (sameHost ? !isPidAlive(Number(parsed?.pid)) : heartbeatAge > HEARTBEAT_STALE_MS);
        if (stale) {
            removeStaleLockAtomically(LOCK_FILE);
            return null;
        }
        return parsed;
    } catch {
        // Si el lockfile quedó truncado o vacío por un corte abrupto y ya superó
        // el margen de creación, purgarlo atómicamente para no borrar un lock recién adquirido.
        try {
            const stat = fs.statSync(LOCK_FILE);
            if (nowMs - stat.mtimeMs > CORRUPT_LOCK_GRACE_MS) {
                removeStaleLockAtomically(LOCK_FILE);
            }
        } catch { /* ignore */ }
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
        fs.writeFileSync(LOCK_FILE, JSON.stringify(payload), { flag: 'wx' });
        return payload;
    } catch (err) {
        if (err?.code === 'EEXIST') return null;
        throw err;
    }
}

function refreshFileLockHeartbeat(lockPayload) {
    if (!lockPayload?.token) return;
    let tmp = null;
    try {
        if (!fs.existsSync(LOCK_FILE)) return;
        const current = JSON.parse(fs.readFileSync(LOCK_FILE, 'utf8'));
        if (current?.token !== lockPayload.token) return;
        const updated = { ...current, heartbeatAtMs: Date.now() };
        tmp = `${LOCK_FILE}.${process.pid}.${crypto.randomUUID()}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify(updated));
        fs.renameSync(tmp, LOCK_FILE);
        tmp = null;
    } catch { /* no bloquear entrenamiento por fallo de heartbeat */ }
    finally {
        if (tmp) {
            try { fs.unlinkSync(tmp); } catch { /* ignore */ }
        }
    }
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
        return { mode: 'skipped', client: null };
    }
    const cfg = databaseConfig();
    if (!cfg || isTransactionPoolerConfig(cfg)) {
        // Los advisory locks de sesión no son seguros sobre PgBouncer en modo
        // transacción (:6543); en ese caso coordina el lockfile con heartbeat.
        return { mode: 'skipped', client: null };
    }
    const client = new Client({
        ...cfg,
        ssl: databaseTls(),
        connectionTimeoutMillis: 4000,
        query_timeout: 10000,
        statement_timeout: 10000,
    });
    // Evitar uncaught 'error' si la conexión dedicada se corta durante un entrenamiento largo.
    client.on('error', err => {
        console.warn('[VALL-Proteínas Runner] Conexión de advisory lock interrumpida:', err.message);
    });
    try {
        await client.connect();
        const res = await client.query('SELECT pg_try_advisory_lock($1, $2) AS acquired', [ADVISORY_LOCK_KEY[0], ADVISORY_LOCK_KEY[1]]);
        const acquired = Boolean(res?.rows?.[0]?.acquired);
        if (!acquired) {
            await client.end().catch(() => {});
            return { mode: 'busy', client: null };
        }
        return { mode: 'acquired', client };
    } catch (err) {
        await client.end().catch(() => {});
        console.warn('[VALL-Proteínas Runner] Advisory lock de PostgreSQL no disponible; se usa lockfile con heartbeat:', err.message);
        return { mode: 'fallback', client: null };
    }
}

async function releaseAdvisoryLock(handle) {
    if (!handle?.client) return;
    try {
        await handle.client.query('SELECT pg_advisory_unlock($1, $2)', [ADVISORY_LOCK_KEY[0], ADVISORY_LOCK_KEY[1]]);
    } catch { /* cerrar la conexión dedicada garantiza liberar el lock en el servidor */ }
    await handle.client.end().catch(() => {});
}

function isProteinTrainingRunning() {
    return Boolean(activeRun || readLock());
}

/**
 * Executes `scripts/train-protein-ml.cjs` in an isolated child process so
 * heavy synchronous ML training never blocks Express's main event loop.
 * Uses a dedicated PostgreSQL session advisory lock (when not behind :6543
 * transaction pooling) + host-aware heartbeat lockfile so multi-container
 * Dokploy deployments never run concurrent trainings.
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
            let child;
            try {
                child = fork(TRAIN_SCRIPT, args, {
                    cwd: path.resolve(__dirname, '../..'),
                    env,
                    execArgv,
                    stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
                });
            } catch (forkErr) {
                releaseFileLock(fileLock.token);
                Promise.resolve(releaseAdvisoryLock(advisory)).finally(() => reject(forkErr));
                return;
            }

            let ipcSummary = null;
            let settled = false;
            let timedOut = false;
            let killTimer = null;
            const heartbeatTimer = setInterval(() => refreshFileLockHeartbeat(fileLock), HEARTBEAT_INTERVAL_MS);
            heartbeatTimer.unref?.();

            const finish = (fn, val) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                if (killTimer) clearTimeout(killTimer);
                clearInterval(heartbeatTimer);
                releaseFileLock(fileLock.token);
                Promise.resolve(releaseAdvisoryLock(advisory)).finally(() => {
                    fn(val);
                });
            };

            const timer = setTimeout(() => {
                timedOut = true;
                try { child.kill('SIGTERM'); } catch { /* ignore */ }
                killTimer = setTimeout(() => {
                    try { child.kill('SIGKILL'); } catch { /* ignore */ }
                    finish(reject, new Error('Tiempo límite excedido en el entrenamiento aislado de VALL-Proteínas (15 min).'));
                }, KILL_GRACE_MS);
                killTimer.unref?.();
            }, 15 * 60 * 1000);
            timer.unref?.();

            child.on('message', msg => {
                if (msg && msg.type === 'result') ipcSummary = msg;
            });
            child.on('error', err => finish(reject, err));
            child.on('exit', (code, signal) => {
                if (timedOut) {
                    return finish(reject, new Error('Tiempo límite excedido en el entrenamiento aislado de VALL-Proteínas (15 min).'));
                }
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

    const run = promise.finally(() => {
        if (activeRun === run) activeRun = null;
    });
    activeRun = run;
    return run;
}

module.exports = {
    LOCK_FILE,
    ADVISORY_LOCK_KEY,
    HEARTBEAT_STALE_MS,
    readLock,
    isProteinTrainingRunning,
    runProteinTrainingIsolated,
};
