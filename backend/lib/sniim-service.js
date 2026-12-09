const fs = require('fs');
const { SNIIM_CACHE_FILE, resolveSniimCacheReadPath } = require('./config');
const { writeJsonAtomicSync } = require('./atomic-json');
const { scrapeSNIIM } = require('./sniim-scraper');

const CACHE_FILE = SNIIM_CACHE_FILE;
const CACHE_TTL = 12 * 60 * 60 * 1000; // 12 horas

let inMemoryCache = null;
let pendingFetch = null;

function hasUsablePrices(entry) {
    if (!entry || entry._meta?.type === 'ERROR_FALLBACK') return false;
    return [entry.cerdo, entry.res, entry.pollo, entry.huevo]
        .some(item => item && (item.norte > 0 || item.centro > 0 || item.sur > 0));
}

/**
 * Carga o actualiza los datos del SNIIM (con single-flight ante concurrencia).
 */
async function getSNIIMData() {
    // 1. Revisar memoria
    if (hasUsablePrices(inMemoryCache) && (Date.now() - inMemoryCache.ts < CACHE_TTL)) {
        return inMemoryCache;
    }

    // 2. Revisar disco
    const readFile = resolveSniimCacheReadPath();
    try {
        if (fs.existsSync(readFile)) {
            const fileData = JSON.parse(fs.readFileSync(readFile, 'utf8'));
            if (hasUsablePrices(fileData) && (Date.now() - fileData.ts < CACHE_TTL)) {
                inMemoryCache = fileData;
                return inMemoryCache;
            }
        }
    } catch (err) {
        console.error('[SNIIM Service] Error leyendo caché de disco:', err.message);
    }

    // 3. Obtener frescos vía scraper (single-flight)
    if (pendingFetch) return pendingFetch;
    console.log('[SNIIM Service] Caché expirada o vacía. Ejecutando scraper...');
    pendingFetch = (async () => {
        try {
            const freshData = await scrapeSNIIM();
            inMemoryCache = freshData;
            writeJsonAtomicSync(CACHE_FILE, freshData);
            return freshData;
        } catch (err) {
            console.error('[SNIIM Service] Error haciendo scraping, intentando usar caché vieja:', err.message);
            if (inMemoryCache) return inMemoryCache;
            const fallbackFile = resolveSniimCacheReadPath();
            if (fs.existsSync(fallbackFile)) {
                return JSON.parse(fs.readFileSync(fallbackFile, 'utf8'));
            }
            throw new Error('No hay datos SNIIM disponibles ni en caché ni en línea.');
        } finally {
            pendingFetch = null;
        }
    })();
    return pendingFetch;
}

/**
 * Expone un helper para iniciar la caché al arrancar el servidor
 */
function initSNIIMWarmer() {
    console.log('[SNIIM] Iniciando warmer local...');
    getSNIIMData().catch(e => console.error('[SNIIM] Warmer inicial falló:', e.message));
    const timer = setInterval(() => {
        console.log('[SNIIM] Ejecutando warmer programado...');
        getSNIIMData().catch(e => console.error('[SNIIM] Warmer falló:', e.message));
    }, CACHE_TTL);
    timer.unref?.();
    return {
        stop() {
            clearInterval(timer);
        },
    };
}

module.exports = {
    getSNIIMData,
    initSNIIMWarmer
};
