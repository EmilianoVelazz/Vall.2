'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { atomicFileReplace } = require('./atomic-file-replace');

const RETRY_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);
const SYNC_WAIT_VIEW = new Int32Array(new SharedArrayBuffer(4));
const ML_ARTIFACTS = new Set(['protein-ml-closed-loop-audit.json', 'protein-training-summary.json',
    'protein-ml-forecasts.json', 'protein-ml-training-corpus.json', 'protein-source-snapshots.json',
    'protein-research-proposals.json', 'protein-local-journal.json', 'ml-predictions-showcase.json', 'vector-knowledge-index.json', 'ml-laboratory.json']);

function assertMlTestIsolation(filePath) {
    if (process.env.NODE_ENV === 'test' && ML_ARTIFACTS.has(path.basename(filePath))
        && path.dirname(path.resolve(filePath)) === path.resolve(__dirname, '../cache')) {
        throw Object.assign(new Error('Las pruebas de ML deben escribir en un directorio temporal.'), { code: 'ML_TEST_WRITE_BLOCKED' });
    }
}

function syncPause(ms) {
    try {
        Atomics.wait(SYNC_WAIT_VIEW, 0, 0, ms);
    } catch {
        const end = Date.now() + ms;
        while (Date.now() < end) { /* fallback */ }
    }
}

function writeJsonAtomicSync(filePath, data, { spaces = 2, mode = 0o600 } = {}) {
    assertMlTestIsolation(filePath);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmp = `${filePath}.${process.pid}.${crypto.randomUUID()}.tmp`;
    const serialized = JSON.stringify(data, null, spaces);
    try {
        fs.writeFileSync(tmp, serialized, { encoding: 'utf8', mode });
        const delays = [15, 35, 75, 150];
        for (let attempt = 0; ; attempt++) {
            try {
                fs.renameSync(tmp, filePath);
                return;
            } catch (error) {
                if (!RETRY_CODES.has(error?.code) || attempt >= delays.length) throw error;
                syncPause(delays[attempt]);
            }
        }
    } finally {
        try {
            if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
        } catch { /* ignore */ }
    }
}

async function writeJsonAtomic(filePath, data, { spaces = 2, mode = 0o600 } = {}) {
    assertMlTestIsolation(filePath);
    await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
    const tmp = `${filePath}.${process.pid}.${crypto.randomUUID()}.tmp`;
    const serialized = JSON.stringify(data, null, spaces);
    try {
        await fs.promises.writeFile(tmp, serialized, { encoding: 'utf8', mode });
        await atomicFileReplace(tmp, filePath);
    } finally {
        try {
            await fs.promises.unlink(tmp);
        } catch { /* ignore */ }
    }
}

module.exports = { writeJsonAtomicSync, writeJsonAtomic };
