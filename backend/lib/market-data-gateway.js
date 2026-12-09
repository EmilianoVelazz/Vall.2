'use strict';

// Pasarela centralizada de concentración de datos de mercado (Yahoo Finance,
// FRED, Banxico, World Bank, EU DG AGRI, SNIIM). Unifica deduplicación en vuelo
// (coalescing), caché en memoria acotada por proveedor y telemetría sin exponer
// tokens ni alterar contratos de los módulos consumidores.

const MAX_CACHE_ENTRIES = 256;
const MAX_CACHEABLE_BYTES = 1_500_000;
const MAX_TOTAL_CACHE_BYTES = 32 * 1024 * 1024;
const STALE_IF_ERROR_MAX_MS = 60 * 60_000;
const HTML_ALLOWED_PROVIDERS = new Set(['sniim', 'abasteros']);

const PROVIDER_RULES = [
    { id: 'yahoo_finance', test: host => /(?:^|\.)finance\.yahoo\.com$/i.test(host), ttlMs: url => (/interval=1(?:wk|mo)/i.test(url) ? 5 * 60_000 : 90_000) },
    { id: 'fred', test: host => /(?:^|\.)stlouisfed\.org$/i.test(host), ttlMs: () => 10 * 60_000 },
    { id: 'banxico', test: host => /(?:^|\.)banxico\.org\.mx$/i.test(host), ttlMs: () => 10 * 60_000 },
    { id: 'world_bank', test: host => /(?:^|\.)worldbank\.org$/i.test(host), ttlMs: () => 15 * 60_000 },
    { id: 'eu_dg_agri', test: host => /(?:^|\.)agridata\.ec\.europa\.eu$/i.test(host), ttlMs: () => 15 * 60_000 },
    { id: 'sniim', test: host => /(?:^|\.)economia-sniim\.gob\.mx$/i.test(host), ttlMs: () => 10 * 60_000 },
    { id: 'inegi', test: host => /(?:^|\.)inegi\.org\.mx$/i.test(host), ttlMs: () => 15 * 60_000 },
    { id: 'porcicultura', test: host => /(?:^|\.)pecuarios\.com$/i.test(host), ttlMs: () => 10 * 60_000 },
    { id: 'usda', test: host => /(?:^|\.)usda\.gov$/i.test(host), ttlMs: () => 15 * 60_000 },
    { id: 'abasteros', test: host => /(?:^|\.)abasteros\.com$/i.test(host), ttlMs: () => 10 * 60_000 },
];

const cache = new Map();
const inFlight = new Map();
let cachedBytes = 0;

function readHeaderValue(headers, targetName) {
    if (!headers || typeof headers !== 'object') return '';
    if (typeof headers.get === 'function') return String(headers.get(targetName) || '').trim().toLowerCase();
    for (const [k, v] of Object.entries(headers)) {
        if (k.toLowerCase() === targetName) return String(Array.isArray(v) ? v[0] : (v || '')).trim().toLowerCase();
    }
    return '';
}

function readAcceptHeader(headers) {
    return readHeaderValue(headers, 'accept').slice(0, 120);
}

function isCacheablePayload(providerId, raw, headers) {
    if (typeof raw !== 'string' || !raw.trim()) return false;
    if (!HTML_ALLOWED_PROVIDERS.has(providerId)) {
        const contentType = readHeaderValue(headers, 'content-type');
        if (contentType.includes('text/html')) return false;
        const head = raw.replace(/^\uFEFF/, '').slice(0, 256).trimStart().toLowerCase();
        if (head.startsWith('<!doctype html') || head.startsWith('<html') || head.includes('<html')) return false;
    }
    return true;
}

function deleteCacheEntry(key) {
    const existing = cache.get(key);
    if (!existing) return;
    cachedBytes = Math.max(0, cachedBytes - (existing.bytes || 0));
    cache.delete(key);
}

function setCacheEntry(key, entry) {
    deleteCacheEntry(key);
    while (cache.size >= MAX_CACHE_ENTRIES || (cachedBytes + entry.bytes > MAX_TOTAL_CACHE_BYTES && cache.size > 0)) {
        const oldestKey = cache.keys().next().value;
        if (!oldestKey) break;
        deleteCacheEntry(oldestKey);
    }
    cache.set(key, entry);
    cachedBytes += entry.bytes;
}

const stats = {
    totalRequests: 0,
    cacheHits: 0,
    cacheMisses: 0,
    coalescedInFlight: 0,
    staleFallbacks: 0,
    errors: 0,
    byProvider: {},
};

function classifyProvider(rawUrl) {
    try {
        const u = new URL(rawUrl);
        for (const rule of PROVIDER_RULES) {
            if (rule.test(u.hostname)) {
                return {
                    id: rule.id,
                    ttlMs: rule.ttlMs(rawUrl),
                    key: `${rule.id}:${u.origin}${u.pathname}${u.search}`,
                };
            }
        }
    } catch { /* URL inválida: delegar al transporte para que rechace con su error habitual */ }
    return null;
}

function ensureProviderStat(id) {
    if (!stats.byProvider[id]) {
        stats.byProvider[id] = {
            requests: 0,
            hits: 0,
            misses: 0,
            coalesced: 0,
            staleFallbacks: 0,
            errors: 0,
            lastSuccessAt: null,
            lastErrorAt: null,
        };
    }
    return stats.byProvider[id];
}

function buildResponseEnvelope(entry) {
    return {
        ok: entry.ok,
        status: entry.status,
        headers: entry.headers,
        fromGatewayCache: true,
        provider: entry.provider,
        text: () => Promise.resolve(entry.raw),
        json: () => {
            try { return Promise.resolve(JSON.parse(entry.raw)); }
            catch (err) { return Promise.reject(err); }
        },
    };
}

async function withMarketDataGateway(url, options = {}, fetcher) {
    if (options?.cache === false) return fetcher();
    const providerInfo = classifyProvider(url);
    if (!providerInfo) return fetcher();

    const pStat = ensureProviderStat(providerInfo.id);
    stats.totalRequests++;
    pStat.requests++;

    const now = Date.now();
    const accept = readAcceptHeader(options?.headers);
    const cacheKey = accept ? `${providerInfo.key}|accept=${accept}` : providerInfo.key;
    const hit = cache.get(cacheKey);
    if (hit && now - hit.savedAt <= hit.ttlMs) {
        stats.cacheHits++;
        pStat.hits++;
        // Refresca orden LRU
        cache.delete(cacheKey);
        cache.set(cacheKey, hit);
        return buildResponseEnvelope(hit);
    }
    const staleCandidate = (hit && now - hit.savedAt <= Math.max(hit.ttlMs * 4, STALE_IF_ERROR_MAX_MS))
        ? hit
        : null;
    if (hit && !staleCandidate) deleteCacheEntry(cacheKey);

    // Si el llamador pasa un AbortSignal específico ya abortado o activo, no
    // compartimos la promesa en vuelo para no cancelar a otros consumidores.
    const canCoalesce = !options?.signal;
    if (canCoalesce && inFlight.has(cacheKey)) {
        stats.coalescedInFlight++;
        pStat.coalesced++;
        const sharedEntry = await inFlight.get(cacheKey);
        return { ...buildResponseEnvelope(sharedEntry), fromGatewayCache: Boolean(sharedEntry?.ok) };
    }

    stats.cacheMisses++;
    pStat.misses++;

    const task = (async () => {
        const res = await fetcher();
        const raw = typeof res?.text === 'function' ? await res.text() : '';
        const bytes = Buffer.byteLength(raw, 'utf8');
        const entry = {
            ok: Boolean(res?.ok),
            status: res?.status ?? 200,
            headers: res?.headers,
            raw,
            bytes,
            savedAt: Date.now(),
            ttlMs: providerInfo.ttlMs,
            provider: providerInfo.id,
        };
        if (entry.ok && bytes <= MAX_CACHEABLE_BYTES && isCacheablePayload(providerInfo.id, raw, res?.headers)) {
            setCacheEntry(cacheKey, entry);
            pStat.lastSuccessAt = new Date(entry.savedAt).toISOString();
        }
        return entry;
    })();

    if (canCoalesce) inFlight.set(cacheKey, task);

    try {
        const entry = await task;
        if (!entry.ok && (entry.status >= 500 || entry.status === 429) && staleCandidate) {
            stats.staleFallbacks++;
            pStat.staleFallbacks++;
            return { ...buildResponseEnvelope(staleCandidate), fromGatewayCache: true, staleFallback: true };
        }
        return {
            ...buildResponseEnvelope(entry),
            fromGatewayCache: false,
        };
    } catch (err) {
        stats.errors++;
        pStat.errors++;
        pStat.lastErrorAt = new Date().toISOString();
        if (staleCandidate && !options?.signal?.aborted) {
            stats.staleFallbacks++;
            pStat.staleFallbacks++;
            return { ...buildResponseEnvelope(staleCandidate), fromGatewayCache: true, staleFallback: true };
        }
        throw err;
    } finally {
        if (canCoalesce) inFlight.delete(cacheKey);
    }
}

function clearMarketDataGatewayCache() {
    cache.clear();
    cachedBytes = 0;
}

function getMarketDataGatewayStats() {
    return {
        totalRequests: stats.totalRequests,
        cacheHits: stats.cacheHits,
        cacheMisses: stats.cacheMisses,
        coalescedInFlight: stats.coalescedInFlight,
        staleFallbacks: stats.staleFallbacks,
        errors: stats.errors,
        activeInFlight: inFlight.size,
        cacheEntries: cache.size,
        maxCacheEntries: MAX_CACHE_ENTRIES,
        cachedBytes,
        maxTotalCacheBytes: MAX_TOTAL_CACHE_BYTES,
        byProvider: JSON.parse(JSON.stringify(stats.byProvider)),
    };
}

module.exports = {
    classifyProvider,
    withMarketDataGateway,
    clearMarketDataGatewayCache,
    getMarketDataGatewayStats,
};
