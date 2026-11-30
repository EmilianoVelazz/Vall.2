'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { fork } = require('node:child_process');
const { loadCachedProteinML } = require('./protein-ml-engine');

const TRAIN_SCRIPT = path.resolve(__dirname, '../../scripts/train-protein-ml.cjs');
const LOCK_FILE = path.resolve(__dirname, '../cache/.protein-ml-train.lock');
const STALE_LOCK_MS = 20 * 60 * 1000;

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

function readLock() {
    try {
        if (!fs.existsSync(LOCK_FILE)) return null;
        const parsed = JSON.parse(fs.readFileSync(LOCK_FILE, 'utf8'));
        const age = Date.now() - Number(parsed?.startedAtMs || 0);
        if (age > STALE_LOCK_MS || !isPidAlive(Number(parsed?.pid))) {
            try { fs.unlinkSync(LOCK_FILE); } catch { /* ignore */ }
            return null;
        }
        return parsed;
    } catch {
        return null;
    }
}

function acquireLock(owner = 'runner') {
    fs.mkdirSync(path.dirname(LOCK_FILE), { recursive: true });
    const existing = readLock();
    if (existing) return false;
    try {
        const fd = fs.openSync(LOCK_FILE, 'wx');
        fs.writeFileSync(fd, JSON.stringify({
            pid: process.pid,
            owner,
            startedAtMs: Date.now(),
            startedAt: new Date().toISOString(),
        }));
        fs.closeSync(fd);
        return true;
    } catch (err) {
        if (err?.code === 'EEXIST') return false;
        throw err;
    }
}

function releaseLock() {
    try {
        if (fs.existsSync(LOCK_FILE)) fs.unlinkSync(LOCK_FILE);
    } catch { /* ignore */ }
}

function isProteinTrainingRunning() {
    return Boolean(activeRun || readLock());
}

/**
 * Executes `scripts/train-protein-ml.cjs` in an isolated child process so
 * heavy synchronous ML training never blocks Express's main event loop.
 */
function runProteinTrainingIsolated({ seedOutOfTimeAudit = false, now = Date.now(), owner = 'closed-loop' } = {}) {
    if (activeRun) return activeRun;
    if (!acquireLock(owner)) {
        const err = new Error('Ya existe un entrenamiento de VALL-Proteínas en curso.');
        err.code = 'PROTEIN_ML_BUSY';
        return Promise.reject(err);
    }

    activeRun = new Promise((resolve, reject) => {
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
        const finish = (fn, val) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            releaseLock();
            activeRun = null;
            fn(val);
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

    return activeRun;
}

module.exports = {
    LOCK_FILE,
    isProteinTrainingRunning,
    runProteinTrainingIsolated,
};
