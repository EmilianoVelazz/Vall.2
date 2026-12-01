'use strict';
const path = require('path');
const fs   = require('fs');

const IS_VERCEL = !!process.env.VERCEL;
const CACHE_DIR = IS_VERCEL ? '/tmp' : path.join(__dirname, '..', 'cache');
const LEGACY_SNIIM_CACHE_FILE = path.join(__dirname, '..', 'sniim-cache.json');
const SNIIM_CACHE_FILE = path.join(CACHE_DIR, 'sniim-cache.json');

// Asegurar que el directorio de caché exista
try {
    if (!fs.existsSync(CACHE_DIR)) fs.mkdirSync(CACHE_DIR, { recursive: true });
} catch {}

function resolveSniimCacheReadPath() {
    if (fs.existsSync(SNIIM_CACHE_FILE)) return SNIIM_CACHE_FILE;
    if (fs.existsSync(LEGACY_SNIIM_CACHE_FILE)) return LEGACY_SNIIM_CACHE_FILE;
    return SNIIM_CACHE_FILE;
}

module.exports = { IS_VERCEL, CACHE_DIR, SNIIM_CACHE_FILE, resolveSniimCacheReadPath };
