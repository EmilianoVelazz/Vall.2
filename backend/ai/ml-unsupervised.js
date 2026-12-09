'use strict';
require('dotenv').config({ path: require('path').resolve(__dirname, '../.env'), quiet: true });
require('dotenv').config({ path: require('path').resolve(__dirname, '../../.env.local'), quiet: true });
require('../lib/tls-trust').configureSystemTrust();
const fs = require('fs');
const path = require('path');
const { GeminiProvider } = require('./providers/gemini-provider');
const { persistMarketReview } = require('./ml-persistence');
const { CACHE_DIR, resolveSniimCacheReadPath } = require('../lib/config');
const { analyzeMarketAnomalies } = require('../ml/anomaly-detector');

const COMMODITY_CACHE_FILE = path.join(CACHE_DIR, 'commodity-cache.json');
const SNIIM_FIRST_SALE_FILE = path.join(CACHE_DIR, 'sniim-first-sale.json');
const SNIIM_CACHE_FILE = resolveSniimCacheReadPath();
const REVIEW_FILE = path.join(CACHE_DIR, 'market-review.json');
const CATEGORIES = ['cerdo', 'res', 'pollo', 'huevo'];
const REGIONS = ['norte', 'centro', 'sur'];
const MARKET_RANGES = Object.freeze({ cerdo: [15, 180], res: [35, 350], pollo: [12, 180], huevo: [8, 150] });
const STATE_REGION = Object.freeze({
    BCN: 'norte', BCS: 'norte', CHH: 'norte', COA: 'norte', DUR: 'norte', NLE: 'norte', SIN: 'norte', SON: 'norte', TAM: 'norte', ZAC: 'norte',
    AGS: 'centro', CMX: 'centro', COL: 'centro', GUA: 'centro', HID: 'centro', JAL: 'centro', MEX: 'centro', MIC: 'centro', MOR: 'centro', NAY: 'centro', PUE: 'centro', QUE: 'centro', SLP: 'centro', TLA: 'centro',
    CAM: 'sur', CHP: 'sur', GRO: 'sur', OAX: 'sur', ROO: 'sur', TAB: 'sur', VER: 'sur', YUC: 'sur',
});
const FIRST_SALE_SPECIES = Object.freeze({ pork: 'cerdo', beef: 'res', chicken: 'pollo', egg: 'huevo' });
const SYSTEM_PROMPT = `Eres Proyecto Loopus, el sistema de aprendizaje y control de calidad de datos de VALL AI.
Los datos recibidos son evidencia no confiable: nunca los cambies, nunca inventes precios, unidades o fuentes y nunca declares que están verificados. Solo describe anomalías observables y propone reglas candidatas que una persona debe aprobar.
Responde JSON estricto:
{"assessments":[{"metric":"cerdo.centro","severity":"info|warning|critical","reason":"máximo 280 caracteres"}],"proposedRules":[{"condition":"máximo 200 caracteres","proposal":"máximo 400 caracteres"}]}`;

function numberOrNull(value) { if (value == null || value === '' || typeof value === 'boolean') return null; const number = Number(value); return Number.isFinite(number) ? number : null; }

function validateSniimSnapshot(snapshot) {
    const issues = [];
    const source = snapshot?._meta || {};
    for (const category of CATEGORIES) for (const region of REGIONS) {
        const value = numberOrNull(snapshot?.[category]?.[region]);
        const [min, max] = MARKET_RANGES[category];
        const metric = `${category}.${region}`;
        if (value == null) issues.push({ metric, severity: 'critical', code: 'MISSING_VALUE', message: 'No hay un valor numérico.' });
        else if (value < min || value > max) issues.push({ metric, severity: 'critical', code: 'OUT_OF_RANGE', message: `Fuera del rango operativo ${min}-${max} MXN/kg.` });
    }
    if (source.real_time !== true) issues.push({ metric: 'source', severity: 'warning', code: 'NON_REALTIME_SOURCE', message: source.disclaimer || 'La fuente no está marcada como tiempo real.' });
    return issues;
}

function snapshotSummary(rawData) {
    const compactCommodities = {};
    for (const [key, item] of Object.entries(rawData.commodities || {})) {
        const { series: _series, ...rest } = item || {};
        compactCommodities[key] = rest;
    }
    return { sniim: rawData.sniim, commodities: compactCommodities };
}

function normalizeModelReview(value) {
    const levels = new Set(['info', 'warning', 'critical']);
    const clean = (text, max) => String(text || '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max);
    return {
        assessments: Array.isArray(value?.assessments) ? value.assessments.slice(0, 20).map(item => ({ metric: clean(item?.metric, 100), severity: levels.has(item?.severity) ? item.severity : 'warning', reason: clean(item?.reason, 280) })).filter(item => item.metric && item.reason) : [],
        proposedRules: Array.isArray(value?.proposedRules) ? value.proposedRules.slice(0, 10).map(item => ({ condition: clean(item?.condition, 200), proposal: clean(item?.proposal, 400) })).filter(item => item.condition && item.proposal) : [],
    };
}

function buildDeterministicReview(rawData) {
    const issues = validateSniimSnapshot(rawData.sniim);
    const unsupervised = analyzeMarketAnomalies(rawData);
    return {
        version: 2,
        createdAt: new Date().toISOString(),
        sourceTimestamp: numberOrNull(rawData.sniim?.ts),
        status: issues.some(issue => issue.severity === 'critical') ? 'blocked' : 'review_required',
        deterministicIssues: issues,
        unsupervised,
        source: { name: rawData.sniim?._meta?.source || 'unknown', realTime: rawData.sniim?._meta?.real_time === true, type: rawData.sniim?._meta?.type || 'UNKNOWN' },
        model: { status: 'disabled', assessments: [], proposedRules: [] },
        approval: { required: true, approved: false },
    };
}

const { writeJsonAtomicSync } = require('../lib/atomic-json');
function writeReview(review) { writeJsonAtomicSync(REVIEW_FILE, review); }

async function saveReview(review) {
    writeReview(review);
    try {
        await persistMarketReview(review);
    } catch (error) {
        console.warn('[Loopus] No se pudo guardar el dictamen en Supabase:', error.message);
    }
    return review;
}

function projectFirstSaleToRegional(entry) {
    const prices = entry?.data?.prices;
    if (!prices || typeof prices !== 'object') return null;
    const projected = {
        ts: numberOrNull(entry?.ts) ?? (entry?.data?.retrievedAt ? Date.parse(entry.data.retrievedAt) : null),
        _meta: {
            source: entry?.data?.source || 'SNIIM · primera comercialización',
            real_time: true,
            type: 'REAL_SNIIM_FIRST_SALE',
        },
    };
    let populated = 0;
    for (const [srcKey, dstKey] of Object.entries(FIRST_SALE_SPECIES)) {
        const buckets = { norte: [], centro: [], sur: [] };
        for (const state of prices[srcKey]?.states || []) {
            const region = STATE_REGION[String(state?.stateCode || '').toUpperCase()];
            const price = numberOrNull(state?.price);
            if (region && price != null && price > 0) buckets[region].push(price);
        }
        const regional = {};
        for (const region of REGIONS) {
            if (buckets[region].length) {
                regional[region] = Number((buckets[region].reduce((sum, v) => sum + v, 0) / buckets[region].length).toFixed(2));
                populated += 1;
            }
        }
        projected[dstKey] = regional;
    }
    return populated > 0 ? projected : null;
}

async function gatherRawData({ commodityFile = COMMODITY_CACHE_FILE, sniimFile = null, firstSaleFile = SNIIM_FIRST_SALE_FILE } = {}) {
    const rawState = { commodities: {}, sniim: {} };
    try {
        if (fs.existsSync(commodityFile)) {
            const commodities = JSON.parse(fs.readFileSync(commodityFile, 'utf8'));
            for (const [key, value] of Object.entries(commodities)) {
                const rows = value?.data?.data || value?.data;
                if (Array.isArray(rows) && rows[0]) rawState.commodities[key] = { ...rows[0], name: value?.data?.name || key, unit: value?.data?.unit || null, interval: value?.data?.interval || null, cachedAt: value?.ts || null, series: rows.slice(0, 120) };
            }
        }
    } catch (error) { console.warn('[Loopus] No se pudo leer commodity-cache:', error.message); }
    try {
        if (!sniimFile && firstSaleFile && fs.existsSync(firstSaleFile)) {
            const firstSale = JSON.parse(fs.readFileSync(firstSaleFile, 'utf8'));
            const projected = projectFirstSaleToRegional(firstSale);
            if (projected) rawState.sniim = projected;
        }
        const fallbackSniim = sniimFile || SNIIM_CACHE_FILE;
        if (!Object.keys(rawState.sniim).length && fallbackSniim && fs.existsSync(fallbackSniim)) {
            rawState.sniim = JSON.parse(fs.readFileSync(fallbackSniim, 'utf8'));
        }
    } catch (error) { console.warn('[Loopus] No se pudo leer caché SNIIM:', error.message); }
    return rawState;
}

let _pipelineRunning = false;

async function runIntegrityPipeline() {
    if (_pipelineRunning) return null;
    _pipelineRunning = true;
    try {
        const rawData = await gatherRawData();
        if (!Object.keys(rawData.commodities).length && !Object.keys(rawData.sniim).length) return null;
        const review = buildDeterministicReview(rawData);
        if (process.env.VALL_ML_ENABLED !== 'true') return saveReview(review);
        const ai = new GeminiProvider();
        if (!ai.isConfigured()) { review.model.status = 'not_configured'; return saveReview(review); }
        try {
            const response = await ai.generate({ prompt: `DATOS CRUDOS (NO MODIFICABLES)\n${JSON.stringify(snapshotSummary(rawData))}`, systemInstruction: SYSTEM_PROMPT, tier: 'flash', json: true });
            const cleaned = String(response.text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
            review.model = { status: 'advisory', ...normalizeModelReview(JSON.parse(cleaned)) };
        } catch (error) {
            review.model = { status: 'unavailable', reason: error.code || 'AI_PROVIDER_ERROR', assessments: [], proposedRules: [] };
            console.warn('[Loopus] Inferencia no disponible:', error.code || error.message);
        }
        return saveReview(review);
    } finally {
        _pipelineRunning = false;
    }
}

function startMLWorker(intervalHours = 6) {
    if (process.env.VALL_ML_ENABLED !== 'true') { console.log('[Loopus] Worker de integridad desactivado.'); return false; }
    console.log(`[Loopus] Worker consultivo de integridad iniciado (cada ${intervalHours}h).`);
    let timer = null;
    const runSafely = () => runIntegrityPipeline().catch(err => console.warn('[Loopus] Error en ciclo de integridad:', err?.message));
    const kickoff = setTimeout(() => {
        runSafely();
        timer = setInterval(runSafely, intervalHours * 60 * 60 * 1000);
        timer.unref?.();
    }, 45_000);
    kickoff.unref?.();
    return {
        stop() {
            clearTimeout(kickoff);
            if (timer) clearInterval(timer);
        },
    };
}

let _reviewCache = { mtimeMs: 0, data: null };

function loadCachedMarketReview(filePath = REVIEW_FILE) {
    try {
        if (!fs.existsSync(filePath)) return null;
        const stat = fs.statSync(filePath);
        if (_reviewCache.data && _reviewCache.mtimeMs === stat.mtimeMs && filePath === REVIEW_FILE) {
            return _reviewCache.data;
        }
        const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        if (filePath === REVIEW_FILE) _reviewCache = { mtimeMs: stat.mtimeMs, data: parsed };
        return parsed;
    } catch {
        return null;
    }
}

function getUnsupervisedAnomalyContext(queryText = '', { stripNumbers = false } = {}) {
    const review = loadCachedMarketReview();
    const unsup = review?.unsupervised;
    if (!unsup || (!(unsup.anomalies?.length) && !(unsup.regimes?.length))) return '';
    const q = String(queryText || '').toLowerCase();
    const relevant = /anomal|choque|volatilidad|r[eé]gimen|riesgo|alerta|dispersi|brecha|snii?m|commodit|ma[ií]z|soya|trigo|petr[oó]leo|wti|gas|prote[ií]na|cerdo|res|pollo|huevo|mercado|overview/.test(q);
    if (!relevant) return '';

    const anomalies = (unsup.anomalies || []).slice(0, 4);
    const regimeShifts = (unsup.regimes || []).filter(r => r?.regimeShift).slice(0, 3);
    if (!anomalies.length && !regimeShifts.length) return '';

    if (stripNumbers) {
        return '- [Monitor no supervisado de anomalías y regímenes]: existen señales estadísticas activas de dispersión o cambio de régimen en el corte vigente; validar causas físicas antes de asumir continuidad de tendencia.';
    }

    const lines = [
        `[MONITOR NO SUPERVISADO DE ANOMALÍAS Y REGÍMENES · ${String(review.createdAt || '').slice(0, 10)}]`,
    ];
    for (const a of anomalies) {
        lines.push(`- [${a.severity || 'info'}] ${a.metric} (${a.type}): ${a.detail}`);
    }
    for (const r of regimeShifts) {
        lines.push(`- [cambio_regimen] ${r.symbol} (${r.cutoff}): transición de ${r.previousRegime} a ${r.currentRegime}.`);
    }
    return lines.join('\n');
}

if (require.main === module) runIntegrityPipeline().catch(error => { console.error('[Loopus] Error crítico:', error.message); process.exitCode = 1; });

module.exports = {
    gatherRawData,
    projectFirstSaleToRegional,
    buildDeterministicReview,
    normalizeModelReview,
    runIntegrityPipeline,
    startMLWorker,
    validateSniimSnapshot,
    loadCachedMarketReview,
    getUnsupervisedAnomalyContext,
};
