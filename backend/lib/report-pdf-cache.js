'use strict';
const { createHash } = require('node:crypto');
const { isExecutivePanorama, PANORAMA_PDF_VERSION } = require('../../shared/report-panorama-edition.mjs');

// Process-local cache. Private/user reports stay strictly account-scoped by
// `owner`; official non-personalized reports can opt into `shared: true` after
// the route has authenticated the request.
function createReportPdfCache({
    maxEntries = 24,
    maxBytes = 48 * 1024 * 1024,
    ttlMs = 10 * 60 * 1000,
    now = Date.now,
} = {}) {
    const entries = new Map();
    const pending = new Map();
    let bytes = 0;
    let hits = 0;
    let misses = 0;

    function remove(key) {
        const entry = entries.get(key);
        if (entry) {
            bytes -= entry.bytes.length;
            entries.delete(key);
        }
    }

    async function getOrCreate({ owner, shared = false, language = 'es', title = '', report = null, images = [] }, load) {
        if (!owner && !shared) return load();
        const scope = shared ? '__official__' : String(owner).trim().toLowerCase();
        const key = createHash('sha256')
            .update(JSON.stringify([scope, language, title, report, images, isExecutivePanorama(report || {}) ? PANORAMA_PDF_VERSION : 0]))
            .digest('hex');

        const hit = entries.get(key);
        if (hit && hit.expires > now()) {
            hits++;
            entries.delete(key);
            entries.set(key, hit);
            return hit.bytes;
        }
        if (hit) remove(key);
        if (pending.has(key)) {
            hits++;
            return pending.get(key);
        }
        misses++;

        const request = Promise.resolve()
            .then(load)
            .then(buffer => {
                if (!Buffer.isBuffer(buffer)) throw new TypeError('El generador PDF debe devolver bytes.');
                if (buffer.length <= maxBytes && maxEntries > 0) {
                    for (const [saved, entry] of entries) {
                        if (entry.expires <= now()) remove(saved);
                    }
                    while (entries.size >= maxEntries || bytes + buffer.length > maxBytes) {
                        remove(entries.keys().next().value);
                    }
                    entries.set(key, { bytes: buffer, expires: now() + ttlMs });
                    bytes += buffer.length;
                }
                return buffer;
            })
            .finally(() => pending.delete(key));

        pending.set(key, request);
        return request;
    }

    return {
        getOrCreate,
        snapshot: () => ({ entries: entries.size, bytes, pending: pending.size, hits, misses }),
    };
}

module.exports = { createReportPdfCache, reportPdfCache: createReportPdfCache() };
