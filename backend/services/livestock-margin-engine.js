'use strict';

// ============================================================================
// Motor de Margen Ganadero, Percentil 52 Semanas y Playbook de Compra México
//
// Cruza 100% fuentes reales ya verificadas en caché:
//  - Precios físicos México: Mediana SNIIM + históricos 52s (backend/data/orion-forecast)
//  - Paridad de importación: USDA AMS / CME / DG AGRI / CEPEA (protein-ml-forecasts.json)
//  - Ración balanceada: 70% Maíz (ZC=F) + 30% Soya (ZS=F) × USD/MXN + molienda/flete ref.
//  - Riesgo sanitario/comercial: Radar NLP MARRANAS (H5N1, PPA, Barrenador, Aranceles)
// ============================================================================

const fs = require('node:fs');
const path = require('node:path');

const CACHE_DIR = path.resolve(__dirname, '../cache');
const ORION_FORECAST_DIR = path.resolve(__dirname, '../data/orion-forecast');
const PROTEIN_ML_FILE = path.join(CACHE_DIR, 'protein-ml-forecasts.json');
const PROTEIN_CORPUS_FILE = path.join(CACHE_DIR, 'protein-ml-training-corpus.json');
const MEXICO_REPORTS_FILE = path.join(CACHE_DIR, 'mexico-executive-reports.json');
const SHOWCASE_FILE = path.join(CACHE_DIR, 'ml-predictions-showcase.json');
const COMMODITY_CACHE_FILE = path.join(CACHE_DIR, 'commodity-cache.json');

const SHORT_TON_TO_METRIC_TON = 1 / 0.90718474;
const CORN_CENTS_BU_TO_USD_TON = 39.36826 / 100;
const DEFAULT_GRAIN_BASIS_USD_TON = 38;
const DEFAULT_TIIE_ANNUAL_PCT = 10.0;

// Conversión alimenticia (FCR) estándar de industria pecuaria (kg alimento / kg producto)
const SPECIES_SPECS = Object.freeze({
    cerdo: {
        id: 'cerdo',
        label: 'Cerdo (Canal)',
        icon: '🐖',
        fcr: 3.0,
        cornWeight: 0.72,
        soyWeight: 0.28,
        millingMxnTon: 850,
        cycleMonths: 4.5,
        carcassYield: 0.74,
        orionProductIds: ['pork', 'cerdo'],
    },
    pollo: {
        id: 'pollo',
        label: 'Pollo (Entero)',
        icon: '🐔',
        fcr: 1.85,
        cornWeight: 0.65,
        soyWeight: 0.35,
        millingMxnTon: 950,
        cycleMonths: 1.5,
        carcassYield: 0.72,
        orionProductIds: ['poultry', 'chicken', 'pollo'],
    },
    huevo: {
        id: 'huevo',
        label: 'Huevo (Blanco)',
        icon: '🥚',
        fcr: 2.15,
        cornWeight: 0.68,
        soyWeight: 0.32,
        millingMxnTon: 900,
        cycleMonths: 2.0,
        carcassYield: 1.0,
        orionProductIds: ['eggs', 'egg', 'huevo'],
    },
    res: {
        id: 'res',
        label: 'Res (Engorda / Canal)',
        icon: '🐄',
        fcr: 6.5,
        cornWeight: 0.80,
        soyWeight: 0.20,
        millingMxnTon: 750,
        cycleMonths: 6.0,
        carcassYield: 0.58,
        orionProductIds: ['beef', 'cattle', 'res'],
    },
});

const SPECIES_ORDER = ['cerdo', 'res', 'pollo', 'huevo'];

function round(value, digits = 2) {
    return Number.isFinite(value) ? Number(value.toFixed(digits)) : null;
}

const _jsonFileCache = new Map();
const _JSON_FILE_CACHE_MAX = 160;

function readJsonSafe(filePath) {
    try {
        const stat = fs.statSync(filePath);
        const hit = _jsonFileCache.get(filePath);
        if (hit && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size) {
            return hit.data;
        }
        const data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        if (_jsonFileCache.size >= _JSON_FILE_CACHE_MAX) {
            _jsonFileCache.delete(_jsonFileCache.keys().next().value);
        }
        _jsonFileCache.set(filePath, { mtimeMs: stat.mtimeMs, size: stat.size, data });
        return data;
    } catch {
        return null;
    }
}

function resolveLiveBanxicoTiie28() {
    const mxDoc = readJsonSafe(MEXICO_REPORTS_FILE);
    if (!mxDoc) return null;
    const reports = Array.isArray(mxDoc.reports) ? [mxDoc, ...mxDoc.reports] : [mxDoc];
    for (const r of reports) {
        const candidates = [
            r?.sourceInputs?.macro?.coyuntura,
            r?.sourceInputs?.macro?.coyuntura?.items,
            r?.macro?.coyuntura,
            r?.macro?.coyuntura?.items,
            r?.coyuntura?.items,
            r?.snapshot?.coyuntura?.items,
        ];
        for (const items of candidates) {
            if (!Array.isArray(items)) continue;
            const hit = items.find(it => it?.id === 'mx_tiie_28' || it?.seriesId === 'SF43783');
            const val = Number(hit?.value);
            if (Number.isFinite(val) && val > 0 && val < 40) {
                return {
                    value: round(val, 2),
                    date: hit.period || null,
                    source: 'Banxico SIE · TIIE 28d (SF43783)',
                };
            }
        }
    }
    return null;
}

function resolveGrainAndFxInputs(proteinArtifact, { grainBasisUsdTon = DEFAULT_GRAIN_BASIS_USD_TON, annualFinancingRatePct = null } = {}) {
    const showcase = readJsonSafe(SHOWCASE_FILE);
    const commodities = readJsonSafe(COMMODITY_CACHE_FILE);
    const corpus = readJsonSafe(PROTEIN_CORPUS_FILE);
    const cross = showcase?.crossAssetDemo?.inputs || {};

    let cornUsdTon = Number(cross?.cornUsdTon?.spot);
    let cornSource = 'CBOT ZC=F (ORION ML)';
    if (!Number.isFinite(cornUsdTon) || cornUsdTon <= 0) {
        const rows = commodities?.CORN?.data?.data;
        cornUsdTon = Array.isArray(rows) && rows.length ? Number(rows[0]?.value) : null;
        cornSource = 'CBOT ZC=F (Commodity Cache)';
    }

    // Prioriza pasta de soya real (CBOT ZM=F, USD/short ton -> USD/tonelada métrica)
    const soymealSeries = corpus?.exogenousPools?.SOYMEAL;
    const lastSoymeal = Array.isArray(soymealSeries) && soymealSeries.length ? soymealSeries.at(-1) : null;
    const rawZmShortTon = Number(lastSoymeal?.value);
    const soymealUsdTon = Number.isFinite(rawZmShortTon) && rawZmShortTon > 50 && rawZmShortTon < 2000
        ? round(rawZmShortTon * SHORT_TON_TO_METRIC_TON, 2)
        : null;
    const soymealDate = soymealUsdTon ? (lastSoymeal?.date || null) : null;

    let soyUsdTon = soymealUsdTon;
    let soySource = soymealUsdTon ? 'CBOT ZM=F Pasta de Soya (USD/t métrica)' : 'CBOT ZS=F (ORION ML)';
    if (!Number.isFinite(soyUsdTon) || soyUsdTon <= 0) {
        soyUsdTon = Number(cross?.soyUsdTon?.spot);
        soySource = 'CBOT ZS=F (ORION ML)';
    }
    if (!Number.isFinite(soyUsdTon) || soyUsdTon <= 0) {
        const rows = commodities?.SOYBEANS?.data?.data;
        soyUsdTon = Array.isArray(rows) && rows.length ? Number(rows[0]?.value) : null;
        soySource = 'CBOT ZS=F (Commodity Cache)';
    }

    const fxFromParity = Number(proteinArtifact?.importParity?.fxRates?.usdMxn);
    const fxFromShowcase = Number(cross?.usdMxn?.spot);
    const fxSeries = corpus?.exogenousPools?.USDMXN;
    const fxFromCorpus = Array.isArray(fxSeries) && fxSeries.length ? Number(fxSeries.at(-1)?.value) : null;
    const usdMxn = Number.isFinite(fxFromParity) && fxFromParity > 0
        ? fxFromParity
        : (Number.isFinite(fxFromShowcase) && fxFromShowcase > 0
            ? fxFromShowcase
            : (Number.isFinite(fxFromCorpus) && fxFromCorpus > 0 ? fxFromCorpus : null));

    const safeBasis = Number.isFinite(Number(grainBasisUsdTon)) && Number(grainBasisUsdTon) >= 0
        ? round(Number(grainBasisUsdTon), 2)
        : DEFAULT_GRAIN_BASIS_USD_TON;
    const liveTiie = resolveLiveBanxicoTiie28();
    const explicitTiie = annualFinancingRatePct != null && Number.isFinite(Number(annualFinancingRatePct)) && Number(annualFinancingRatePct) >= 0
        ? round(Number(annualFinancingRatePct), 2)
        : null;
    const safeTiie = explicitTiie != null ? explicitTiie : (liveTiie?.value ?? DEFAULT_TIIE_ANNUAL_PCT);
    const annualFinancingRateSource = explicitTiie != null
        ? 'Parámetro interactivo del usuario'
        : (liveTiie?.source || 'Referencia estándar');
    const annualFinancingRateDate = explicitTiie != null ? null : (liveTiie?.date || null);

    return {
        cornUsdTon: Number.isFinite(cornUsdTon) ? round(cornUsdTon, 2) : null,
        cornSource,
        soyUsdTon: Number.isFinite(soyUsdTon) ? round(soyUsdTon, 2) : null,
        soySource,
        soymealUsdTon,
        soymealDate,
        grainBasisUsdTon: safeBasis,
        annualFinancingRatePct: safeTiie,
        annualFinancingRateSource,
        annualFinancingRateDate,
        usdMxn: Number.isFinite(usdMxn) ? round(usdMxn, 4) : null,
        usdMxnDate: proteinArtifact?.importParity?.fxRates?.usdMxnDate || (Array.isArray(fxSeries) ? fxSeries.at(-1)?.date || null : null),
    };
}

let _distCache = { key: null, expires: 0, buckets: null };
const DIST_CACHE_TTL_MS = 5 * 60 * 1000;

function collectMexico52WeekDistributions(nowMs = Date.now()) {
    const cutoffIso = new Date(nowMs - 365 * 86_400_000).toISOString().slice(0, 10);
    const buckets = { cerdo: [], res: [], pollo: [], huevo: [] };
    if (!fs.existsSync(ORION_FORECAST_DIR)) return buckets;

    let dirMtimeMs = 0;
    try {
        dirMtimeMs = fs.statSync(ORION_FORECAST_DIR).mtimeMs;
    } catch { /* ignore */ }
    const cacheKey = `${cutoffIso}:${dirMtimeMs}`;
    if (_distCache.buckets && _distCache.key === cacheKey && Date.now() < _distCache.expires) {
        return _distCache.buckets;
    }

    let files = [];
    try {
        files = fs.readdirSync(ORION_FORECAST_DIR).filter(f => f.endsWith('.json'));
    } catch {
        return buckets;
    }

    for (const file of files) {
        const doc = readJsonSafe(path.join(ORION_FORECAST_DIR, file));
        const id = doc?.identity;
        if (!id || String(id.countryCode || '').toUpperCase() !== 'MX') continue;
        const unit = String(id.unit || '').toUpperCase();
        if (!unit.includes('MXN')) continue;
        const prod = String(id.productId || '').toLowerCase();

        const species = SPECIES_ORDER.find(sp => SPECIES_SPECS[sp].orionProductIds.includes(prod));
        if (!species) continue;

        // Evitar mezclar ganado en pie con canal (ej. cerdo vivo ~$35 vs canal ~$73)
        const basisText = `${id.priceBasis || ''} ${id.category || ''}`.toLowerCase();
        if ((species === 'cerdo' || species === 'res') && /\b(?:live|pie|vivo|becerro|destete)\b/.test(basisText)) continue;

        const pts = Array.isArray(doc.points) ? doc.points : [];
        for (const pt of pts) {
            const val = Number(pt?.value);
            if (!pt?.date || pt.date < cutoffIso || !Number.isFinite(val) || val <= 0) continue;
            buckets[species].push(val);
        }
    }
    _distCache = { key: cacheKey, expires: Date.now() + DIST_CACHE_TTL_MS, buckets };
    return buckets;
}

function computePercentileStats(values, currentPrice, fallbackMin, fallbackMax) {
    const clean = values.filter(v => Number.isFinite(v) && v > 0).sort((a, b) => a - b);
    if (clean.length >= 12) {
        const min52w = clean[0];
        const max52w = clean[clean.length - 1];
        const mid = Math.floor(clean.length / 2);
        const median52w = clean.length % 2 === 0 ? (clean[mid - 1] + clean[mid]) / 2 : clean[mid];
        const belowOrEqual = clean.filter(v => v <= currentPrice).length;
        const percentile = Math.max(0, Math.min(100, Math.round((belowOrEqual / clean.length) * 100)));
        const zone = percentile <= 25 ? 'BARATO' : percentile >= 75 ? 'CARO' : 'NEUTRAL';
        return {
            min52w: round(min52w, 2),
            median52w: round(median52w, 2),
            max52w: round(max52w, 2),
            percentile52w: percentile,
            zone,
            observations52w: clean.length,
            rangeBasis: 'historico_52s',
        };
    }

    // Fallback transparente al rango actual de plazas SNIIM cuando aún no hay 12+ obs históricas
    const lo = Number.isFinite(fallbackMin) ? fallbackMin : currentPrice;
    const hi = Number.isFinite(fallbackMax) ? fallbackMax : currentPrice;
    const span = hi - lo;
    const percentile = span > 0 ? Math.max(0, Math.min(100, Math.round(((currentPrice - lo) / span) * 100))) : 50;
    const zone = percentile <= 25 ? 'BARATO' : percentile >= 75 ? 'CARO' : 'NEUTRAL';
    return {
        min52w: round(lo, 2),
        median52w: round(currentPrice, 2),
        max52w: round(hi, 2),
        percentile52w: percentile,
        zone,
        observations52w: clean.length,
        rangeBasis: 'plazas_actuales',
    };
}

function buildBuyingPlaybook({ speciesLabel, rangeStats, arbitrage, sanitary, marginOverFeedPct }) {
    const spreadPct = arbitrage?.spreadPct ?? 0;
    const spreadMxn = arbitrage?.spreadMxnKg ?? 0;
    const hasImportCeiling = arbitrage?.signal === 'TECHO_IMPORTACION' && spreadPct >= 15;
    const hasMxDiscount = arbitrage?.signal === 'DESCUENTO_MX' && spreadPct <= -10;
    const highSanitary = sanitary && (sanitary.riskScore >= 45 || ['ALTO', 'CRÍTICO'].includes(sanitary.riskLevel));

    if (hasImportCeiling && rangeStats.zone === 'CARO') {
        return {
            stance: 'COTIZAR_IMPORTACION',
            label: 'Cotizar importación / evitar sobrepago',
            rationale: `${speciesLabel} en percentil ${rangeStats.percentile52w} (zona cara) con prima de +$${spreadMxn} MXN/kg (+${spreadPct}%) sobre ${arbitrage.originCountry}. Conviene presionar precio en plaza o evaluar cuota importada.`,
        };
    }
    if (hasImportCeiling) {
        return {
            stance: 'COTIZAR_IMPORTACION',
            label: 'Techo de importación activo',
            rationale: `Plaza mexicana cotiza +$${spreadMxn} MXN/kg (+${spreadPct}%) arriba de paridad puesta frontera (${arbitrage.originCountry}); comprar al día y usar paridad como referencia de negociación.`,
        };
    }
    if (hasMxDiscount || rangeStats.zone === 'BARATO') {
        return {
            stance: 'COMPRAR_OPORTUNIDAD',
            label: 'Ventana favorable de compra',
            rationale: `${speciesLabel} en percentil ${rangeStats.percentile52w} (${rangeStats.zone.toLowerCase()}) con ventaja competitiva en plaza nacional; oportunidad para adelantar cobertura física.`,
        };
    }
    if (highSanitary) {
        return {
            stance: 'CUBRIR_RIESGO',
            label: 'Asegurar abasto por riesgo sanitario',
            rationale: `Alerta sanitaria ${sanitary.riskLevel} (${sanitary.riskScore}/100, sesgo ${sanitary.bias}); priorizar continuidad de proveedores y cobertura de inventario.`,
        };
    }
    return {
        stance: 'COMPRA_ESCALONADA',
        label: 'Compra escalonada en rango',
        rationale: `Precio en zona neutral (percentil ${rangeStats.percentile52w}) con margen sobre alimento de ${marginOverFeedPct != null ? `${marginOverFeedPct}%` : 'referencia'}; mantener compras semanales escalonadas.`,
    };
}

function medianVal(values) {
    if (!values.length) return null;
    const sorted = [...values].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function isoWeekKey(dateStr) {
    const ms = Date.parse(`${dateStr}T00:00:00Z`);
    if (!Number.isFinite(ms)) return null;
    const d = new Date(ms);
    const day = d.getUTCDay() || 7;
    d.setUTCDate(d.getUTCDate() - day + 1);
    return d.toISOString().slice(0, 10);
}

function buildWeeklyMexicoSeriesBySpecies(corpus, nowMs = Date.now()) {
    const cutoffIso = new Date(nowMs - 730 * 86_400_000).toISOString().slice(0, 10);
    const weeklyBySpecies = { cerdo: new Map(), res: new Map(), pollo: new Map(), huevo: new Map() };
    const catalog = Array.isArray(corpus?.seriesCatalog) ? corpus.seriesCatalog : [];
    for (const s of catalog) {
        if (!s || s.region !== 'MX' || !weeklyBySpecies[s.species]) continue;
        if (!String(s.unit || '').toUpperCase().includes('MXN')) continue;
        const basisText = `${s.priceBasis || ''} ${s.label || ''}`.toLowerCase();
        if ((s.species === 'cerdo' || s.species === 'res') && /\b(?:live|pie|vivo|becerro|destete)\b/.test(basisText)) continue;
        const map = weeklyBySpecies[s.species];
        for (const pt of (s.points || [])) {
            const val = Number(pt?.value);
            if (!pt?.date || pt.date < cutoffIso || !Number.isFinite(val) || val <= 0) continue;
            const wk = isoWeekKey(pt.date);
            if (!wk) continue;
            if (!map.has(wk)) map.set(wk, []);
            map.get(wk).push(val);
        }
    }
    const result = {};
    for (const sp of SPECIES_ORDER) {
        result[sp] = [...weeklyBySpecies[sp].entries()]
            .sort((a, b) => a[0].localeCompare(b[0]))
            .map(([date, vals]) => ({ date, value: round(medianVal(vals), 2), samples: vals.length }))
            .filter(item => Number.isFinite(item.value) && item.value > 0);
    }
    return result;
}

function seriesChangeOverDays(series, daysBack = 30, transform = v => v) {
    if (!Array.isArray(series) || series.length < 2) return null;
    const last = series.at(-1);
    const lastMs = Date.parse(`${last?.date}T00:00:00Z`);
    const lastVal = transform(Number(last?.value));
    if (!Number.isFinite(lastMs) || !Number.isFinite(lastVal) || lastVal <= 0) return null;
    const targetMs = lastMs - daysBack * 86_400_000;
    let prev = null;
    for (let i = series.length - 2; i >= 0; i--) {
        const ms = Date.parse(`${series[i]?.date}T00:00:00Z`);
        const val = transform(Number(series[i]?.value));
        if (!Number.isFinite(ms) || !Number.isFinite(val) || val <= 0) continue;
        prev = { date: series[i].date, value: val };
        if (ms <= targetMs) break;
    }
    if (!prev) return null;
    return { current: lastVal, previous: prev.value, delta: lastVal - prev.value, fromDate: prev.date, toDate: last.date };
}

function computeMarginAttribution({ spec, corpus, weeklySeries, inputs }) {
    if (!inputs.cornUsdTon || !inputs.soyUsdTon || !inputs.usdMxn) return null;
    const exog = corpus?.exogenousPools || {};
    const cornChg = seriesChangeOverDays(exog.CORN, 30, v => v * CORN_CENTS_BU_TO_USD_TON);
    const soyChg = seriesChangeOverDays(exog.SOYMEAL, 30, v => v * SHORT_TON_TO_METRIC_TON);
    const fxChg = seriesChangeOverDays(exog.USDMXN, 30, v => v);
    const mxChg = seriesChangeOverDays(weeklySeries, 30, v => v);

    if (!mxChg && !cornChg && !soyChg && !fxChg) return null;

    const mxPriceDeltaMxnKg = mxChg ? round(mxChg.delta, 2) : 0;
    const prevCornUsd = cornChg ? cornChg.previous : inputs.cornUsdTon;
    const prevSoyUsd = soyChg ? soyChg.previous : inputs.soyUsdTon;
    const prevFx = fxChg ? fxChg.previous : inputs.usdMxn;

    const grainUsdDelta = (inputs.cornUsdTon - prevCornUsd) * spec.cornWeight + (inputs.soyUsdTon - prevSoyUsd) * spec.soyWeight;
    const grainCostDeltaPerKgMeat = (grainUsdDelta * prevFx / 1000) * spec.fcr;
    const grainEffectMxnKg = round(-grainCostDeltaPerKgMeat, 2);

    const avgGrainUsd = (inputs.cornUsdTon * spec.cornWeight + inputs.soyUsdTon * spec.soyWeight) + inputs.grainBasisUsdTon;
    const fxCostDeltaPerKgMeat = (avgGrainUsd * (inputs.usdMxn - prevFx) / 1000) * spec.fcr;
    const fxEffectMxnKg = round(-fxCostDeltaPerKgMeat, 2);

    const netMarginDeltaMxnKg = round(mxPriceDeltaMxnKg + grainEffectMxnKg + fxEffectMxnKg, 2);

    const ranked = [
        { key: 'precio_mx', label: 'Precio físico MX', abs: Math.abs(mxPriceDeltaMxnKg), val: mxPriceDeltaMxnKg },
        { key: 'granos', label: 'Maíz y pasta de soya', abs: Math.abs(grainEffectMxnKg), val: grainEffectMxnKg },
        { key: 'tipo_cambio', label: 'Tipo de cambio USD/MXN', abs: Math.abs(fxEffectMxnKg), val: fxEffectMxnKg },
    ].sort((a, b) => b.abs - a.abs);

    const top = ranked[0];
    const dominantDriver = top.abs < 0.15 ? 'estable' : top.key;
    const summary = dominantDriver === 'estable'
        ? 'Margen estable en los últimos 30 días sin choques relevantes de precio, grano ni divisas.'
        : `${top.label} explicó la mayor parte del movimiento de margen (${top.val >= 0 ? '+' : ''}$${top.val.toFixed(2)} MXN/kg en ~30 días).`;

    return {
        windowDays: 30,
        mxPriceEffectMxnKg: mxPriceDeltaMxnKg,
        grainEffectMxnKg,
        fxEffectMxnKg,
        netMarginDeltaMxnKg,
        dominantDriver,
        summary,
    };
}

function computePurchasingBacktest({ weeklySeries, lookbackWeeks = 26, buyPercentileThreshold = 30, coverageWeeks = 4 }) {
    if (!Array.isArray(weeklySeries) || weeklySeries.length < lookbackWeeks + 12) return null;
    const startIdx = Math.max(lookbackWeeks, weeklySeries.length - 64);

    let spotSum = 0;
    let guidedSum = 0;
    let weeksEvaluated = 0;
    let triggeredCoverages = 0;
    let coveredWeeks = 0;
    let remainingCovered = 0;
    let lockedPrice = null;
    let maxAdvantage = 0;
    const curve = [];

    for (let i = startIdx; i < weeklySeries.length; i++) {
        const pt = weeklySeries[i];
        const spot = pt.value;
        // Estrictamente causal: solo usa ventanas pasadas [i - lookbackWeeks .. i - 1]
        const history = weeklySeries.slice(i - lookbackWeeks, i).map(x => x.value);
        const below = history.filter(v => v <= spot).length;
        const pct = (below / history.length) * 100;

        let triggered = false;
        let effectivePrice = spot;

        if (remainingCovered > 0 && lockedPrice != null) {
            effectivePrice = lockedPrice;
            remainingCovered -= 1;
            coveredWeeks += 1;
        } else if (pct <= buyPercentileThreshold) {
            lockedPrice = spot;
            effectivePrice = spot;
            remainingCovered = coverageWeeks - 1;
            triggeredCoverages += 1;
            coveredWeeks += 1;
            triggered = true;
        }

        spotSum += spot;
        guidedSum += effectivePrice;
        weeksEvaluated += 1;
        const weekAdv = spot - effectivePrice;
        if (weekAdv > maxAdvantage) maxAdvantage = weekAdv;

        curve.push({
            date: pt.date,
            spotPrice: round(spot, 2),
            guidedPrice: round(effectivePrice, 2),
            cumulativeSavingsMxnKg: round(spotSum - guidedSum, 2),
            triggered,
        });
    }

    if (!weeksEvaluated) return null;
    const spotAvgMxnKg = round(spotSum / weeksEvaluated, 2);
    const guidedAvgMxnKg = round(guidedSum / weeksEvaluated, 2);
    const savingsMxnKg = round(spotAvgMxnKg - guidedAvgMxnKg, 2);
    const savingsPct = spotAvgMxnKg > 0 ? round((savingsMxnKg / spotAvgMxnKg) * 100, 2) : 0;

    return {
        strategy: `Cobertura oportunista ${coverageWeeks} semanas cuando percentil causal ${lookbackWeeks}s <= ${buyPercentileThreshold}`,
        weeksEvaluated,
        triggeredCoverages,
        coverageSharePct: round((coveredWeeks / weeksEvaluated) * 100, 1),
        spotAvgMxnKg,
        guidedAvgMxnKg,
        savingsMxnKg,
        savingsPct,
        maxSingleWeekAdvantageMxnKg: round(maxAdvantage, 2),
        fromDate: curve[0]?.date || null,
        toDate: curve.at(-1)?.date || null,
        curve: curve.slice(-48),
    };
}

function buildLivestockMarginReport({
    proteinArtifact = null,
    nowMs = Date.now(),
    grainBasisUsdTon = DEFAULT_GRAIN_BASIS_USD_TON,
    annualFinancingRatePct = null,
} = {}) {
    const artifact = proteinArtifact || readJsonSafe(PROTEIN_ML_FILE);
    const corpus = readJsonSafe(PROTEIN_CORPUS_FILE);
    const parityBySpecies = artifact?.importParity?.bySpecies || {};
    const nlpBySpecies = artifact?.nlpEvents?.bySpecies || {};
    const inputs = resolveGrainAndFxInputs(artifact, { grainBasisUsdTon, annualFinancingRatePct });
    const distributions = collectMexico52WeekDistributions(nowMs);
    const weeklyBySpecies = buildWeeklyMexicoSeriesBySpecies(corpus, nowMs);

    const bySpecies = {};
    const rows = [];

    for (const sp of SPECIES_ORDER) {
        const spec = SPECIES_SPECS[sp];
        const parity = parityBySpecies[sp] || null;
        const mxPrice = Number(parity?.mexicoBenchmark?.priceMxnKg);
        if (!Number.isFinite(mxPrice) || mxPrice <= 0) continue;

        let feedMxnTon = null;
        let feedMxnKg = null;
        let grainBasisMxnTon = null;
        let feedCostPerKgMeatMxn = null;
        let grossMarginMxnKg = null;
        let marginOverFeedPct = null;
        let financingCostPerKgMeatMxn = null;
        let netMarginAfterFinancingMxnKg = null;
        let netMarginAfterFinancingPct = null;
        let feedToMeatRatio = null;

        if (inputs.cornUsdTon && inputs.soyUsdTon && inputs.usdMxn) {
            const rawGrainUsdTon = inputs.cornUsdTon * spec.cornWeight + inputs.soyUsdTon * spec.soyWeight;
            grainBasisMxnTon = round(inputs.grainBasisUsdTon * inputs.usdMxn, 2);
            feedMxnTon = round((rawGrainUsdTon + inputs.grainBasisUsdTon) * inputs.usdMxn + spec.millingMxnTon, 2);
            feedMxnKg = round(feedMxnTon / 1000, 2);
            feedCostPerKgMeatMxn = round(feedMxnKg * spec.fcr, 2);
            grossMarginMxnKg = round(mxPrice - feedCostPerKgMeatMxn, 2);
            marginOverFeedPct = round((grossMarginMxnKg / mxPrice) * 100, 1);
            financingCostPerKgMeatMxn = round(feedCostPerKgMeatMxn * (inputs.annualFinancingRatePct / 100) * (spec.cycleMonths / 12), 2);
            netMarginAfterFinancingMxnKg = round(grossMarginMxnKg - financingCostPerKgMeatMxn, 2);
            netMarginAfterFinancingPct = round((netMarginAfterFinancingMxnKg / mxPrice) * 100, 1);
            feedToMeatRatio = round(mxPrice / feedMxnKg, 2);
        }

        const rangeStats = computePercentileStats(
            distributions[sp] || [],
            mxPrice,
            Number(parity?.mexicoBenchmark?.minMxnKg),
            Number(parity?.mexicoBenchmark?.maxMxnKg)
        );

        const prim = parity?.primaryParity || null;
        const arbitrage = prim ? {
            originCountry: prim.originCountry,
            originLabel: prim.label,
            landedMxnKg: prim.landedMxnKg,
            spreadMxnKg: prim.spreadMxnKg,
            spreadPct: prim.spreadPct,
            signal: prim.signal,
        } : null;

        const nlp = nlpBySpecies[sp] || null;
        const sanitary = nlp ? {
            riskLevel: nlp.riskLevel,
            riskScore: nlp.riskScore,
            bias: nlp.bias,
            dominantType: nlp.dominantType || null,
        } : null;

        const playbook = buildBuyingPlaybook({
            speciesLabel: spec.label,
            rangeStats,
            arbitrage,
            sanitary,
            marginOverFeedPct,
        });

        const attribution = computeMarginAttribution({
            spec,
            corpus,
            weeklySeries: weeklyBySpecies[sp] || [],
            inputs,
        });
        const backtest = computePurchasingBacktest({
            weeklySeries: weeklyBySpecies[sp] || [],
        });

        const entry = {
            species: sp,
            label: spec.label,
            icon: spec.icon,
            mexicoPriceMxnKg: round(mxPrice, 2),
            plazasCount: parity?.mexicoBenchmark?.plazasCount || 0,
            observedAt: parity?.mexicoBenchmark?.observedAt || null,
            feedFormula: `${Math.round(spec.cornWeight * 100)}% Maíz + ${Math.round(spec.soyWeight * 100)}% ${inputs.soymealUsdTon ? 'Pasta Soya' : 'Soya'} · FCR ${spec.fcr}`,
            feedProteinIngredient: inputs.soymealUsdTon ? 'Pasta de soya (ZM=F)' : 'Frijol de soya (ZS=F)',
            fcr: spec.fcr,
            cycleMonths: spec.cycleMonths,
            carcassYield: spec.carcassYield,
            grainBasisMxnTon,
            balancedFeedMxnTon: feedMxnTon,
            balancedFeedMxnKg: feedMxnKg,
            feedCostPerKgMeatMxn,
            grossMarginOverFeedMxnKg: grossMarginMxnKg,
            marginOverFeedPct,
            financingCostPerKgMeatMxn,
            netMarginAfterFinancingMxnKg,
            netMarginAfterFinancingPct,
            feedToMeatRatio,
            range52w: rangeStats,
            arbitrage,
            sanitary,
            playbook,
            attribution,
            backtest,
        };

        bySpecies[sp] = entry;
        rows.push(entry);
    }

    return {
        available: rows.length > 0,
        generatedAt: new Date(nowMs).toISOString(),
        inputs,
        methodology: `Margen sobre alimento = Precio Mediana SNIIM (MXN/kg) − [(Maíz CBOT + ${inputs.soymealUsdTon ? 'Pasta de Soya CBOT ZM=F' : 'Soya CBOT ZS=F'} + base física/flete $${inputs.grainBasisUsdTon} USD/t) × USD/MXN + molienda ref.] × FCR estándar. Se reporta además margen neto tras costo financiero de capital de trabajo (${inputs.annualFinancingRatePct}% anual por ciclo biológico).`,
        bySpecies,
        species: rows,
    };
}

module.exports = { buildLivestockMarginReport, SPECIES_SPECS };
