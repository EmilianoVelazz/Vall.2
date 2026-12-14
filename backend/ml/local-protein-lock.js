'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const STALE_LOCK_MS = 20 * 60 * 1000;
const MAX_LIVE_LOCK_MS = 60 * 60 * 1000;
const CORRUPT_GRACE_MS = 10 * 1000;
const HOST_ID = os.hostname();

function isPidAlive(pid) {
    if (!Number.isInteger(pid) || pid <= 0) return false;
    try {
        process.kill(pid, 0);
        return true;
    } catch (error) {
        return error?.code === 'EPERM';
    }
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

function isLocalLockActive(file, nowMs = Date.now()) {
    if (!fs.existsSync(file)) return false;
    try {
        const previous = JSON.parse(fs.readFileSync(file, 'utf8'));
        const startedAtMs = Number(previous?.startedAtMs || Date.parse(previous?.startedAt || '') || 0);
        const age = startedAtMs ? nowMs - startedAtMs : 0;
        const sameHost = !previous?.host || previous.host === HOST_ID;
        const pidAlive = sameHost && isPidAlive(Number(previous?.pid));
        const alive = sameHost
            ? (pidAlive && age <= MAX_LIVE_LOCK_MS)
            : (age <= STALE_LOCK_MS);
        if (!alive) {
            removeStaleLockAtomically(file);
            return false;
        }
        return true;
    } catch {
        try {
            const stat = fs.statSync(file);
            if (nowMs - stat.mtimeMs > CORRUPT_GRACE_MS) {
                removeStaleLockAtomically(file);
                return false;
            }
        } catch {
            return false;
        }
        return true;
    }
}

function acquireLocalProteinLock(file) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (isLocalLockActive(file)) {
        throw Object.assign(new Error('Hay una operación local en curso.'), { code: 'ML_LOCAL_BUSY' });
    }
    const id = crypto.randomUUID();
    const nowMs = Date.now();
    const payload = JSON.stringify({
        id,
        pid: process.pid,
        host: HOST_ID,
        startedAtMs: nowMs,
        startedAt: new Date(nowMs).toISOString(),
    });
    try {
        fs.writeFileSync(file, payload, { flag: 'wx', mode: 0o600 });
    } catch (error) {
        if (error?.code === 'EEXIST') {
            throw Object.assign(new Error('Hay una operación local en curso.'), { code: 'ML_LOCAL_BUSY' });
        }
        throw error;
    }
    return () => {
        try {
            const current = JSON.parse(fs.readFileSync(file, 'utf8'));
            if (current?.id === id) fs.unlinkSync(file);
        } catch (error) {
            if (error?.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
        }
    };
}

module.exports = { acquireLocalProteinLock, isLocalLockActive };
