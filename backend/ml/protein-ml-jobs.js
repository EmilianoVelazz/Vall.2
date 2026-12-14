'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { CACHE_DIR } = require('../lib/config');
const { writeJsonAtomicSync } = require('../lib/atomic-json');
const { acquireLocalProteinLock } = require('./local-protein-lock');
const { isProteinTrainingRunning, runProteinTrainingIsolated } = require('./protein-ml-runner');

const JOB_FILE = path.join(CACHE_DIR, 'protein-ml-admin-job.json');
const QUEUE_STALE_MS = 30 * 60 * 1000;
const RUNNING_GRACE_MS = 60 * 1000;

let workerBusy = false;

function emptyJobState() {
    return {
        id: null,
        status: 'idle',
        mode: null,
        requestedBy: null,
        requestedAt: null,
        startedAt: null,
        finishedAt: null,
        workerHost: null,
        lastError: null,
        lastSummary: null,
    };
}

function readJobFile(filePath = JOB_FILE) {
    try {
        if (!fs.existsSync(filePath)) return emptyJobState();
        const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        if (!parsed || typeof parsed !== 'object') return emptyJobState();
        return { ...emptyJobState(), ...parsed };
    } catch {
        return emptyJobState();
    }
}

function writeJobFile(state, filePath = JOB_FILE) {
    writeJsonAtomicSync(filePath, state);
}

function getAdminRetrainJobStatus({ filePath = JOB_FILE, nowMs = Date.now(), liveRunning = isProteinTrainingRunning() } = {}) {
    const state = readJobFile(filePath);

    if (state.status === 'queued') {
        const queuedAt = Date.parse(state.requestedAt || '');
        if (Number.isFinite(queuedAt) && nowMs - queuedAt > QUEUE_STALE_MS) {
            const expired = {
                ...state,
                status: 'failed',
                finishedAt: new Date(nowMs).toISOString(),
                lastError: 'El trabajo encolado expiró sin ser tomado por vallnews-worker (30 min).',
            };
            try { writeJobFile(expired, filePath); } catch { /* ignore */ }
            return { ...expired, running: Boolean(liveRunning), queued: false };
        }
    } else if (state.status === 'running' && !liveRunning) {
        const startedAt = Date.parse(state.startedAt || '');
        const sameHost = !state.workerHost || state.workerHost === os.hostname();
        const graceMs = sameHost ? RUNNING_GRACE_MS : QUEUE_STALE_MS;
        if (Number.isFinite(startedAt) && nowMs - startedAt > graceMs) {
            const recovered = {
                ...state,
                status: 'failed',
                finishedAt: new Date(nowMs).toISOString(),
                lastError: state.lastError || 'El proceso de re-entrenamiento terminó inesperadamente.',
            };
            try { writeJobFile(recovered, filePath); } catch { /* ignore */ }
            return { ...recovered, running: false, queued: false };
        }
    }

    const queued = state.status === 'queued';
    const running = Boolean(liveRunning || state.status === 'running' || queued);
    return { ...state, running, queued };
}

function enqueueAdminRetrainJob({ requestedBy = 'admin', mode = 'full', filePath = JOB_FILE, nowMs = Date.now(), liveRunning = isProteinTrainingRunning() } = {}) {
    const lockFile = `${filePath}.enqueue.lock`;
    let release;
    try {
        release = acquireLocalProteinLock(lockFile);
    } catch {
        return { conflict: true, jobStatus: getAdminRetrainJobStatus({ filePath, nowMs, liveRunning }) };
    }
    try {
        const current = getAdminRetrainJobStatus({ filePath, nowMs, liveRunning });
        if (current.running || current.queued) {
            return { conflict: true, jobStatus: current };
        }
        const next = {
            ...emptyJobState(),
            id: crypto.randomUUID(),
            status: 'queued',
            mode,
            requestedBy: String(requestedBy || 'admin').slice(0, 120),
            requestedAt: new Date(nowMs).toISOString(),
            lastSummary: current.lastSummary || null,
        };
        writeJobFile(next, filePath);
        return { conflict: false, jobStatus: { ...next, running: true, queued: true } };
    } finally {
        release?.();
    }
}

async function processQueuedAdminRetrainJob({ filePath = JOB_FILE, runTraining = runProteinTrainingIsolated } = {}) {
    if (workerBusy) return { processed: false, reason: 'worker_busy' };
    const state = readJobFile(filePath);
    if (state.status !== 'queued') return { processed: false, reason: 'no_queued_job' };
    if (isProteinTrainingRunning()) return { processed: false, reason: 'training_already_running' };

    workerBusy = true;
    const runningState = {
        ...state,
        status: 'running',
        startedAt: new Date().toISOString(),
        finishedAt: null,
        workerHost: os.hostname(),
        lastError: null,
    };
    try {
        writeJobFile(runningState, filePath);
        const result = await runTraining({ seedOutOfTimeAudit: false, owner: 'admin-retrain-worker' });
        const completed = {
            ...runningState,
            status: 'completed',
            finishedAt: new Date().toISOString(),
            lastError: null,
            lastSummary: {
                version: result?.summary?.version || result?.artifact?.version || null,
                activeModels: result?.summary?.activeModels ?? result?.artifact?.stats?.activeModels ?? 0,
                avgWalkForwardDirectionalAccuracyPct: result?.summary?.avgWalkForwardDirectionalAccuracyPct ?? result?.artifact?.stats?.avgWalkForwardDirectionalAccuracyPct ?? null,
                avgBrierScore: result?.summary?.avgBrierScore ?? result?.artifact?.stats?.avgBrierScore ?? null,
                persistedRuns: result?.dbStats?.persistedForecastRuns || 0,
            },
        };
        writeJobFile(completed, filePath);
        return { processed: true, status: 'completed', jobStatus: { ...completed, running: false, queued: false } };
    } catch (err) {
        if (err?.code === 'PROTEIN_ML_BUSY') {
            // Otro entrenamiento (p. ej. cron diario) ya tiene el lock: conservar
            // este trabajo en cola para que el worker lo reintente al liberarse.
            const latest = readJobFile(filePath);
            if (latest.id === state.id) {
                try { writeJobFile(state, filePath); } catch { /* ignore */ }
            }
            return { processed: false, reason: 'busy' };
        }
        const failed = {
            ...runningState,
            status: 'failed',
            finishedAt: new Date().toISOString(),
            lastError: err?.message || 'Error durante el re-entrenamiento de VALL-Proteínas.',
        };
        const latest = readJobFile(filePath);
        if (!latest.id || latest.id === state.id) {
            try { writeJobFile(failed, filePath); } catch { /* ignore */ }
        }
        return { processed: true, status: 'failed', jobStatus: { ...failed, running: false, queued: false } };
    } finally {
        workerBusy = false;
    }
}

function startProteinRetrainJobWorker({ intervalMs = 15_000 } = {}) {
    const tick = () => {
        void processQueuedAdminRetrainJob().catch(err => {
            console.error('[VALL-Proteínas Worker] Error procesando cola:', err.message);
        });
    };
    setImmediate(tick);
    const timer = setInterval(tick, intervalMs);
    timer.unref?.();
    return { stop: () => clearInterval(timer) };
}

module.exports = {
    JOB_FILE,
    QUEUE_STALE_MS,
    getAdminRetrainJobStatus,
    enqueueAdminRetrainJob,
    processQueuedAdminRetrainJob,
    startProteinRetrainJobWorker,
};
