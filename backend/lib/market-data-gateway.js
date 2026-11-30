'use strict';

// Pasarela centralizada de concentración de datos de mercado (Yahoo Finance,
// FRED, Banxico, World Bank, EU DG AGRI, SNIIM). Unifica deduplicación en vuelo
// (coalescing), caché en memoria acotada por proveedor y telemetría sin exponer
// tokens ni alterar contratos de los módulos consumidores.

const MAX_CACHE_ENTRIES = 256;
const MAX_CACHEABLE_BYTES = 1_500_000;

const PROVIDER_RULES = [
    { id: 'yahoo_finance', test: host => /finance\.yahoo\.com$/i.test(host), ttlMs: url => (/interval=1(?:wk|mo)/i.test(url) ? 5 * 60_000 : 90_000) },
    { id: 'fred', test: host => /stlouisfed\.org$/i.test(host), ttlMs: () => 10 * 60_000 },
    { id: 'banxico', test: host => /banxico\.org\.mx$/i.test(host), ttlMs: () => 10 * 60_000 },
    { id: 'world_bank', test: host => /worldbank\.org$/i.test(host), ttlMs: () => 15 * 60_000 },
    { id: 'eu_dg_agri', test: host => /agridata\.ec\.europa\.eu$/i.test(host), ttlMs: () => 15 * 60_000 },
    { id: 'sniim', test: host => /economia-sniim\.gob\.mx$/i.test(host), ttlMs: () => 10 * 60_000 },
];

const cache = new Map();
const inFlight = new Map();

const stats = {
    totalRequests: 0,
    cacheHits: 0,
    cacheMisses: 0,
    coalescedInFlight: 0,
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
    const hit = cache.get(providerInfo.key);
    if (hit && now - hit.savedAt <= hit.ttlMs) {
        stats.cacheHits++;
        pStat.hits++;
        // Refresca orden LRU
        cache.delete(providerInfo.key);
        cache.set(providerInfo.key, hit);
        return buildResponseEnvelope(hit);
    }
    if (hit) cache.delete(providerInfo.key);

    // Si el llamador pasa un AbortSignal específico ya abortado o activo, no
    // compartimos la promesa en vuelo para no cancelar a otros consumidores.
    const canCoalesce = !options?.signal;
    if (canCoalesce && inFlight.has(providerInfo.key)) {
        stats.coalescedInFlight++;
        pStat.coalesced++;
        const sharedEntry = await inFlight.get(providerInfo.key);
        return buildResponseEnvelope(sharedEntry);
    }

    stats.cacheMisses++;
    pStat.misses++;

    const task = (async () => {
        const res = await fetcher();
        const raw = typeof res?.text === 'function' ? await res.text() : '';
        const entry = {
            ok: Boolean(res?.ok),
            status: res?.status ?? 200,
            headers: res?.headers,
            raw,
            savedAt: Date.now(),
            ttlMs: providerInfo.ttlMs,
            provider: providerInfo.id,
        };
        if (entry.ok && Buffer.byteLength(raw, 'utf8') <= MAX_CACHEABLE_BYTES) {
            if (cache.size >= MAX_CACHE_ENTRIES) {
                const oldestKey = cache.keys().next().value;
                if (oldestKey) cache.delete(oldestKey);
            }
            cache.set(providerInfo.key, entry);
            pStat.lastSuccessAt = new Date(entry.savedAt).toISOString();
        }
        return entry;
    })();

    if (canCoalesce) inFlight.set(providerInfo.key, task);

    try {
        const entry = await task;
        return {
            ...buildResponseEnvelope(entry),
            fromGatewayCache: false,
        };
    } catch (err) {
        stats.errors++;
        pStat.errors++;
        pStat.lastErrorAt = new Date().toISOString();
        throw err;
    } finally {
        if (canCoalesce) inFlight.delete(providerInfo.key);
    }
}

function clearMarketDataGatewayCache() {
    cache.clear();
}

function getMarketDataGatewayStats() {
    return {
        totalRequests: stats.totalRequests,
        cacheHits: stats.cacheHits,
        cacheMisses: stats.cacheMisses,
        coalescedInFlight: stats.coalescedInFlight,
        errors: stats.errors,
        activeInFlight: inFlight.size,
        cacheEntries: cache.size,
        maxCacheEntries: MAX_CACHE_ENTRIES,
        byProvider: JSON.parse(JSON.stringify(stats.byProvider)),
    };
}

module.exports = {
    classifyProvider,
    withMarketDataGateway,
    clearMarketDataGatewayCache,
    getMarketDataGatewayStats,
};
