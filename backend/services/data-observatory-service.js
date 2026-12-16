'use strict';

// ============================================================================
// Observatorio de Calidad, Frescura y Cobertura de Datos (VALLNews)
//
// Consolida métricas 100% reales del corpus de entrenamiento, artefacto ML
// activo y escaparate predictivo general. Cero cifras inventadas.
// ============================================================================

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { seriesFreshness } = require('../ml/protein-forecast-policy');

const CACHE_DIR = path.resolve(__dirname, '../cache');
const SHARED_HEARTBEAT_FILE = path.join(CACHE_DIR, 'worker.heartbeat');
const FALLBACK_HEARTBEAT_FILE = path.join(os.tmpdir(), 'vallnews-worker.heartbeat');
const CORPUS_FILE = path.join(CACHE_DIR, 'protein-ml-training-corpus.json');
const PROTEIN_ML_FILE = path.join(CACHE_DIR, 'protein-ml-forecasts.json');
const SHOWCASE_FILE = path.join(CACHE_DIR, 'ml-predictions-showcase.json');

const REGION_ORDER = ['MX', 'US', 'EU', 'LATAM', 'GLOBAL'];
const REGION_LABELS = {
    MX: 'México',
    US: 'Estados Unidos',
    EU: 'Europa (UE)',
    LATAM: 'Latinoamérica',
    GLOBAL: 'Global / Asia / Canadá',
};

const DAY_MS = 86_400_000;

let _cache = { key: null, expires: 0, payload: null };
const CACHE_TTL_MS = 60_000;

function readJsonSafe(filePath) {
    try {
        return JSON.parse(fs.readFileSync(filePath, 'utf8'));
    } catch {
        return null;
    }
}

function statSignature(filePath) {
    try {
        const s = fs.statSync(filePath);
        return `${s.mtimeMs}:${s.size}`;
    } catch {
        return 'missing';
    }
}

function readWorkerHeartbeat(nowMs = Date.now()) {
    try {
        const heartbeatPath = [SHARED_HEARTBEAT_FILE, FALLBACK_HEARTBEAT_FILE].find(filePath => fs.existsSync(filePath));
        if (!heartbeatPath) {
            return { status: 'local_embedded', pid: null, uptimeSec: null, rssMb: null, ageSec: null };
        }
        const hb = JSON.parse(fs.readFileSync(heartbeatPath, 'utf8'));
        const ageSec = Number.isFinite(hb?.ts) ? Math.max(0, Math.round((nowMs - hb.ts) / 1000)) : null;
        const alive = hb?.status === 'ok' && ageSec != null && ageSec <= 120;
        return {
            status: alive ? 'running' : 'stale',
            pid: hb?.pid ?? null,
            uptimeSec: hb?.uptimeSec ?? null,
            rssMb: hb?.rssMb ?? null,
            ageSec,
            sharedVolume: heartbeatPath === SHARED_HEARTBEAT_FILE,
        };
    } catch {
        return { status: 'local_embedded', pid: null, uptimeSec: null, rssMb: null, ageSec: null };
    }
}

function round(v, d = 2) {
    return Number.isFinite(v) ? Number(v.toFixed(d)) : null;
}

function classifyProvider(series) {
    const sym = String(series?.symbol || '').toUpperCase();
    const src = String(series?.source || '');
    if (sym.startsWith('MERCO-')) {
        return { id: 'mercolleida_ref', name: 'Referencias históricas Mercolleida', region: series?.region || 'LATAM', cadence: 'reference', isReference: true };
    }
    if (sym.startsWith('MX-SNIIM-') || /SNIIM/i.test(src)) {
        return { id: 'sniim', name: 'SNIIM · Secretaría de Economía', region: 'MX', cadence: 'daily' };
    }
    if (sym.startsWith('US-AMS-') || /USDA\s*AMS/i.test(src)) {
        return { id: 'usda_ams', name: 'USDA AMS · LMPR Diario', region: 'US', cadence: 'daily' };
    }
    if (sym.startsWith('EU-DGAGRI-') || /DG\s*AGRI/i.test(src)) {
        return { id: 'dg_agri', name: 'Comisión Europea · DG AGRI', region: 'EU', cadence: 'weekly' };
    }
    if (sym.startsWith('RNM-') || /FranceAgriMer|RNM/i.test(src)) {
        return { id: 'rnm', name: 'FranceAgriMer · RNM', region: 'EU', cadence: 'weekly' };
    }
    if (sym.startsWith('CEPEA-') || /CEPEA/i.test(src)) {
        return { id: 'cepea', name: 'CEPEA/ESALQ · Brasil', region: 'LATAM', cadence: 'daily' };
    }
    if (sym.startsWith('AR-CATTLE-') || /Agroganadero|Cañuelas/i.test(src)) {
        return { id: 'canuelas', name: 'Mercado Agroganadero · Argentina', region: 'LATAM', cadence: 'daily' };
    }
    if (sym.startsWith('CL-RETAIL-') || /ODEPA/i.test(src)) {
        return { id: 'odepa', name: 'ODEPA · Chile', region: 'LATAM', cadence: 'weekly' };
    }
    if (sym.startsWith('PE-AVES-') || /MIDAGRI/i.test(src)) {
        return { id: 'midagri', name: 'MIDAGRI · Perú', region: 'LATAM', cadence: 'daily' };
    }
    if (sym.startsWith('CO-CHICKEN-') || /SIPSA|DANE/i.test(src)) {
        return { id: 'sipsa', name: 'DANE SIPSA · Colombia', region: 'LATAM', cadence: 'weekly' };
    }
    if (sym.startsWith('QC-PORK-') || /Québec|Quebec/i.test(src)) {
        return { id: 'quebec', name: 'Éleveurs de Porcs · Canadá', region: 'GLOBAL', cadence: 'daily' };
    }
    if (sym.startsWith('US-PPI-') || sym.startsWith('US-BLS-') || sym.startsWith('GLOBAL-IMF-') || /FRED|BLS|FMI/i.test(src)) {
        return { id: 'fred_bls', name: 'FRED / BLS / FMI', region: 'US', cadence: 'monthly' };
    }
    if (/^[A-Z]{2}=F$/.test(sym) || /CME|Yahoo/i.test(src)) {
        return { id: 'cme', name: 'CME Group · Futuros', region: 'US', cadence: 'weekly' };
    }
    if (sym.startsWith('MERCO-') || /Mercolleida/i.test(src)) {
        return { id: 'mercolleida', name: 'Referencias Mercolleida / Boletín', region: series?.region || 'EU', cadence: 'weekly' };
    }
    if (sym === 'LH0' || sym === 'JD0') {
        return { id: 'dalian', name: 'Dalian Commodity Exchange · China', region: 'GLOBAL', cadence: 'daily' };
    }
    return { id: 'other', name: src || 'Otras fuentes verificadas', region: series?.region || 'GLOBAL', cadence: series?.cadence || 'weekly' };
}

function buildDataObservatory({ nowMs = Date.now(), corpus = null, proteinArtifact = null, showcase = null } = {}) {
    const useCache = !corpus && !proteinArtifact && !showcase;
    const sig = useCache
        ? `${statSignature(CORPUS_FILE)}|${statSignature(PROTEIN_ML_FILE)}|${statSignature(SHOWCASE_FILE)}`
        : null;
    if (useCache && _cache.payload && _cache.key === sig && Date.now() < _cache.expires) {
        return _cache.payload;
    }

    const corp = corpus || readJsonSafe(CORPUS_FILE);
    const artifact = proteinArtifact || readJsonSafe(PROTEIN_ML_FILE);
    const general = showcase || readJsonSafe(SHOWCASE_FILE);

    const catalog = Array.isArray(corp?.seriesCatalog) ? corp.seriesCatalog : [];
    const exogPools = corp?.exogenousPools && typeof corp.exogenousPools === 'object' ? corp.exogenousPools : {};
    const forecasts = Array.isArray(artifact?.forecasts) ? artifact.forecasts : [];
    const activeBySym = new Set(forecasts.filter(f => f.available).map(f => f.symbol));

    const regionMap = new Map(REGION_ORDER.map(r => [r, {
        region: r,
        label: REGION_LABELS[r],
        seriesCount: 0,
        observations: 0,
        activeModels: 0,
        freshSeries: 0,
        staleSeries: 0,
        latestDate: null,
    }]));

    const providerMap = new Map();
    const countries = new Set();
    const mxStates = new Set();
    let totalSeriesObs = 0;

    for (const s of catalog) {
        const pts = Array.isArray(s.points) ? s.points : [];
        const obsCount = pts.length;
        totalSeriesObs += obsCount;
        const lastDate = obsCount ? pts[obsCount - 1]?.date || null : null;
        const freshInfo = lastDate ? seriesFreshness(lastDate, s.cadence || 'weekly', nowMs) : { fresh: false, ageDays: null };

        if (s.country) countries.add(s.country);
        if (s.region === 'MX' && s.stateCode) mxStates.add(s.stateCode);

        const regKey = regionMap.has(s.region) ? s.region : 'GLOBAL';
        const reg = regionMap.get(regKey);
        reg.seriesCount += 1;
        reg.observations += obsCount;
        if (activeBySym.has(s.symbol)) reg.activeModels += 1;
        if (freshInfo.fresh) reg.freshSeries += 1;
        else reg.staleSeries += 1;
        if (lastDate && (!reg.latestDate || lastDate > reg.latestDate)) reg.latestDate = lastDate;

        const provMeta = classifyProvider(s);
        if (!providerMap.has(provMeta.id)) {
            providerMap.set(provMeta.id, {
                id: provMeta.id,
                name: provMeta.name,
                region: provMeta.region,
                cadence: provMeta.cadence,
                isReference: Boolean(provMeta.isReference),
                seriesCount: 0,
                observations: 0,
                freshSeries: 0,
                staleSeries: 0,
                latestDate: null,
            });
        }
        const prov = providerMap.get(provMeta.id);
        prov.seriesCount += 1;
        prov.observations += obsCount;
        if (freshInfo.fresh) prov.freshSeries += 1;
        else prov.staleSeries += 1;
        if (lastDate && (!prov.latestDate || lastDate > prov.latestDate)) prov.latestDate = lastDate;
    }

    let exogObservations = 0;
    const exogDrivers = [];
    for (const [key, arr] of Object.entries(exogPools)) {
        const pts = Array.isArray(arr) ? arr : [];
        exogObservations += pts.length;
        const lastDate = pts.length ? pts[pts.length - 1]?.date || null : null;
        exogDrivers.push({ key, observations: pts.length, latestDate: lastDate });
    }

    const CADENCE_SLA_DAYS = { daily: 4, weekly: 14, monthly: 45 };
    const providers = [...providerMap.values()].map(p => {
        const ageDays = p.latestDate ? round((nowMs - Date.parse(p.latestDate)) / DAY_MS, 1) : null;
        const freshRatio = p.seriesCount ? p.freshSeries / p.seriesCount : 0;
        const status = freshRatio >= 0.75 ? 'fresh' : freshRatio > 0 ? 'partial' : 'stale';
        const slaDays = CADENCE_SLA_DAYS[p.cadence] || 14;
        const slaBreached = ageDays != null && ageDays > slaDays;
        return {
            ...p,
            ageDays,
            slaDays,
            slaBreached,
            freshRatioPct: round(freshRatio * 100, 0),
            status,
        };
    }).sort((a, b) => b.observations - a.observations);

    const freshnessAlerts = providers
        .filter(p => !p.isReference && (p.status !== 'fresh' || p.slaBreached))
        .map(p => ({
            providerId: p.id,
            providerName: p.name,
            region: p.region,
            cadence: p.cadence,
            severity: p.status === 'stale' ? 'critical' : 'warning',
            staleSeries: p.staleSeries,
            totalSeries: p.seriesCount,
            latestDate: p.latestDate,
            ageDays: p.ageDays,
            slaDays: p.slaDays,
            message: p.status === 'stale'
                ? `${p.name}: todas las series (${p.staleSeries}/${p.seriesCount}) están vencidas (último dato ${p.latestDate || 'N/D'}).`
                : p.staleSeries > 0
                    ? `${p.name}: ${p.staleSeries} de ${p.seriesCount} series vencidas (último dato ${p.latestDate || 'N/D'}).`
                    : `${p.name}: último dato (${p.latestDate}) supera el SLA de ${p.slaDays} días (${p.ageDays} días).`,
        }))
        .sort((a, b) => (a.severity === b.severity ? (b.ageDays ?? 0) - (a.ageDays ?? 0) : a.severity === 'critical' ? -1 : 1));

    const liveProviders = providers.filter(p => !p.isReference);
    const totalLiveSeries = liveProviders.reduce((sum, p) => sum + p.seriesCount, 0);
    const totalFreshSeries = liveProviders.reduce((sum, p) => sum + p.freshSeries, 0);
    const freshnessScorePct = totalLiveSeries ? round((totalFreshSeries / totalLiveSeries) * 100, 1) : null;

    const activeForecasts = forecasts.filter(f => f.available);
    const allHorizons = activeForecasts.flatMap(f => Array.isArray(f.horizons) ? f.horizons : []);
    const conf80Vals = allHorizons
        .map(h => h.conformal80?.empiricalCoveragePct ?? h.validation?.conformal80CoveragePct)
        .filter(Number.isFinite);

    const diagReasons = artifact?.stats?.abstentionDiagnostics?.reasons || {};
    const abstentionTopReasons = Object.entries(diagReasons)
        .map(([reason, info]) => ({
            reason,
            series: info?.series || 0,
            fullyAbstainedSeries: info?.fullyAbstainedSeries || 0,
            rejectedHorizons: info?.rejectedHorizons || 0,
        }))
        .filter(item => item.series > 0)
        .sort((a, b) => b.fullyAbstainedSeries - a.fullyAbstainedSeries || b.series - a.series)
        .slice(0, 6);

    const payload = {
        available: catalog.length > 0 || Boolean(artifact?.stats),
        generatedAt: new Date(nowMs).toISOString(),
        corpusGeneratedAt: corp?.generatedAt || artifact?.generatedAt || null,
        modelVersion: artifact?.version || null,
        totals: {
            totalSeries: catalog.length || artifact?.stats?.totalSeries || 0,
            totalObservations: totalSeriesObs || artifact?.stats?.totalObservationsIngested || 0,
            exogenousDriverCount: exogDrivers.length,
            exogenousObservations: exogObservations,
            activeModels: activeForecasts.length || artifact?.stats?.activeModels || 0,
            publishedHorizons: allHorizons.length,
            abstainedSeries: artifact?.stats?.abstainedSeries || Math.max(0, catalog.length - activeForecasts.length),
            countriesCovered: countries.size,
            mexicoStatesCovered: mxStates.size,
        },
        quality: {
            avgMaeImprovementPct: artifact?.stats?.avgMaeImprovementPct ?? null,
            avgDirectionalAccuracyPct: artifact?.stats?.avgWalkForwardDirectionalAccuracyPct ?? null,
            avgBrierScore: artifact?.stats?.avgBrierScore ?? null,
            avgConformal80CoveragePct: conf80Vals.length ? round(conf80Vals.reduce((a, b) => a + b, 0) / conf80Vals.length, 1) : null,
            freshnessScorePct,
            staleAlertCount: freshnessAlerts.length,
            criticalAlertCount: freshnessAlerts.filter(a => a.severity === 'critical').length,
            outliersQuarantined: artifact?.stats?.dataQuality?.outliersQuarantined ?? 0,
            conflictsDropped: artifact?.stats?.dataQuality?.conflictsDropped ?? 0,
            schemaVersion: artifact?.stats?.dataQuality?.schemaVersion || null,
        },
        generalShowcase: general?.summary ? {
            generatedAt: general.generatedAt || null,
            totalAssets: general.summary.totalAssets || 0,
            eligibleModelsCount: general.summary.eligibleModelsCount || 0,
            avgDirectionAccuracyPct: general.summary.avgDirectionAccuracyPct ?? null,
            avgIntervalCoveragePct: general.summary.avgIntervalCoveragePct ?? null,
        } : null,
        byRegion: [...regionMap.values()],
        providers,
        freshnessAlerts,
        abstentionTopReasons,
        worker: readWorkerHeartbeat(nowMs),
    };

    if (useCache) {
        _cache = { key: sig, expires: Date.now() + CACHE_TTL_MS, payload };
    }
    return payload;
}

module.exports = { buildDataObservatory, classifyProvider };
