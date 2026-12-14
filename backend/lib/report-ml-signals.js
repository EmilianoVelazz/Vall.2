'use strict';

const { loadCachedProteinML } = require('../ml/protein-ml-engine');
const { loadCachedPredictiveShowcase } = require('../ml/predictive-showcase');
const { publishableShowcase } = require('../ml/showcase-publication');
const { proteinProspectiveSummary } = require('../ml/protein-prospective-summary');

function round(value, digits = 2) {
    if (value == null || value === '' || typeof value === 'boolean') return null;
    const num = Number(value);
    return Number.isFinite(num) ? Number(num.toFixed(digits)) : null;
}

function todayIso(now = Date.now()) {
    return new Date(now).toISOString().slice(0, 10);
}

function isFutureDate(dateStr, today) {
    const clean = String(dateStr || '').slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(clean) && clean > today;
}

function resolveScope(report = {}, collection = '') {
    const area = String(report?.baseReport?.collection || collection || report?.collection || '').toLowerCase();
    const key = String(report?.baseReport?.key || report?.key || '').toLowerCase();
    return { area, key };
}

function collectProteinSignals(artifact, { regions = null, maxItems = 8, today }) {
    if (!artifact?.forecasts?.length) return [];
    const out = [];
    for (const series of artifact.forecasts) {
        if (series?.abstained) continue;
        if (regions && !regions.includes(series.region)) continue;
        const eligible = (series.horizons || []).filter(h =>
            h?.eligible && Number.isFinite(Number(h.projectedValue)) && isFutureDate(h.targetDate || h.targetAt, today)
        );
        if (!eligible.length) continue;
        // Tomar el horizonte más fuerte por mejora MAE (y conservar hasta 2 por serie si hay 2w/1m/3m)
        const sorted = [...eligible].sort((a, b) =>
            (Number(b.validation?.maeImprovementPct) || 0) - (Number(a.validation?.maeImprovementPct) || 0)
        );
        for (const h of sorted.slice(0, 1)) {
            out.push({
                sourceModel: 'protein_ml_v8',
                modelVersion: artifact.version || 'orion-protein-ml-v8.0-calibrated',
                symbol: series.symbol,
                label: series.label || series.symbol,
                species: series.species || null,
                region: series.region || null,
                market: series.market || series.country || null,
                unit: series.unit || '',
                cutoff: series.lastDate || null,
                horizonCode: h.code,
                horizonLabel: h.horizonLabel || h.code,
                targetDate: String(h.targetDate || h.targetAt).slice(0, 10),
                lastValue: round(series.lastValue, 3),
                projectedValue: round(h.projectedValue, 3),
                changePct: round(h.expectedChangePct, 2),
                low: round(h.low80, 3),
                high: round(h.high80, 3),
                probUpPct: round(h.probUpPct, 1),
                direction: h.direction || (Number(h.expectedChangePct) > 0 ? 'ALZA' : Number(h.expectedChangePct) < 0 ? 'BAJA' : 'ESTABLE'),
                maeImprovementPct: round(h.validation?.maeImprovementPct, 1),
                directionalAccuracyPct: round(h.validation?.walkForwardDirectionalAccuracyPct ?? h.validation?.directionalAccuracyPct, 1),
                brierScore: round(h.validation?.brierScore, 4),
                prospectiveCalibration: h.prospectiveCalibration || null,
                historicalMetricsBeforeProspectiveCalibration: Boolean(h.validation?.historicalMetricsBeforeProspectiveCalibration),
            });
        }
    }
    return out
        .sort((a, b) => (b.maeImprovementPct || 0) - (a.maeImprovementPct || 0))
        .slice(0, maxItems);
}

function collectShowcaseSignals(showcase, { symbols = null, maxItems = 6, today }) {
    if (!showcase?.assets?.length) return [];
    const allowed = symbols ? new Set(symbols.map(s => s.toUpperCase())) : null;
    const out = [];
    for (const asset of showcase.assets) {
        if (allowed && !allowed.has(String(asset.symbol || '').toUpperCase())) continue;
        const eligible = (asset.horizons || []).filter(h =>
            h?.eligible && h.forecast && Number.isFinite(Number(h.forecast.value)) && isFutureDate(h.targetDate || h.forecast.targetDate, today)
        );
        if (!eligible.length) continue;
        const best = [...eligible].sort((a, b) =>
            (Number(b.evaluation?.improvementPct) || 0) - (Number(a.evaluation?.improvementPct) || 0)
        )[0];
        const unitLabel = asset.interval === '1mo' ? 'm' : asset.interval === '1wk' ? 'w' : 'd';
        out.push({
            sourceModel: 'predictive_showcase',
            modelVersion: showcase.adaptiveModelVersion || 'adaptive-walk-forward',
            symbol: asset.symbol,
            label: asset.label || asset.symbol,
            category: asset.category || null,
            region: asset.symbol.endsWith('.MX') || asset.symbol === 'USDMXN=X' || asset.symbol === '^MXX' ? 'MX' : 'GLOBAL',
            unit: asset.unit || '',
            cutoff: asset.cutoff || null,
            horizonCode: `${best.horizon}${unitLabel}`,
            horizonLabel: `h=${best.horizon} (${asset.interval})`,
            targetDate: String(best.targetDate || best.forecast.targetDate).slice(0, 10),
            lastValue: round(asset.lastValue, 3),
            projectedValue: round(best.forecast.value, 3),
            changePct: round(best.forecast.changePct, 2),
            low: round(best.forecast.lowerBound, 3),
            high: round(best.forecast.upperBound, 3),
            probUpPct: null,
            direction: Number(best.forecast.changePct) > 0 ? 'ALZA' : Number(best.forecast.changePct) < 0 ? 'BAJA' : 'ESTABLE',
            maeImprovementPct: round(best.evaluation?.improvementPct, 1),
            directionalAccuracyPct: round(best.evaluation?.directionAccuracyPct, 1),
            strategy: best.selectedStrategy || 'adaptativa',
            regime: asset.regime?.regimeLabel || null,
        });
    }
    return out
        .sort((a, b) => (b.maeImprovementPct || 0) - (a.maeImprovementPct || 0))
        .slice(0, maxItems);
}

function collectMultivariate(showcase, { symbols = null }) {
    if (!Array.isArray(showcase?.multivariateModels)) return [];
    const allowed = symbols ? new Set(symbols.map(s => s.toUpperCase())) : null;
    return showcase.multivariateModels
        .filter(mv => mv?.eligible && (!allowed || allowed.has(String(mv.target || '').toUpperCase())))
        .slice(0, 4)
        .map(mv => ({
            id: mv.id,
            target: mv.target,
            label: mv.label || mv.target,
            cutoff: mv.cutoff,
            targetDate: mv.targetDate,
            interval: mv.interval,
            drivers: Array.isArray(mv.exogenousUsed) && mv.exogenousUsed.length ? mv.exogenousUsed : (mv.exogenousDrivers || []),
            beatsUnivariate: Boolean(mv.beatsUnivariate),
            maeImprovementPct: round(mv.evaluation?.improvementVsBaselinePct ?? mv.evaluation?.improvementPct, 1),
        }));
}

function collectAnomalies(showcase, { symbols = null }) {
    const raw = showcase?.unsupervisedDiagnostics?.anomalies;
    if (!Array.isArray(raw) || !raw.length) return [];
    const allowed = symbols ? new Set(symbols.map(s => s.toUpperCase())) : null;
    return raw
        .filter(item => {
            if (!allowed) return true;
            const sym = String(item.metric || '').replace(/^commodity\./i, '').toUpperCase();
            return allowed.has(sym);
        })
        .slice(0, 4)
        .map(item => ({
            metric: item.metric,
            date: item.date || null,
            severity: item.severity || 'info',
            returnPct: round(item.returnPct, 2),
            robustZ: round(item.robustZ, 2),
            detail: item.detail || '',
        }));
}

const REPORT_ML_PROFILES = Object.freeze({
    'markets:proteins': {
        title: 'Pronósticos ML validados · Proteínas animales',
        proteinRegions: ['MX', 'US', 'EU'],
        proteinLimit: 8,
        showcaseSymbols: ['HE=F', 'LE=F'],
        showcaseLimit: 2,
        anomalySymbols: ['HE=F', 'LE=F'],
    },
    'markets:grains': {
        title: 'Pronósticos ML validados · Granos y ración',
        showcaseSymbols: ['ZC=F', 'ZS=F', 'ZW=F', 'CORN-LOCAL', 'WHEAT-LOCAL'],
        showcaseLimit: 5,
        anomalySymbols: ['ZC=F', 'ZS=F', 'ZW=F'],
    },
    'markets:energy_metals': {
        title: 'Pronósticos ML validados · Energía y metales',
        showcaseSymbols: ['CL=F', 'WTI-LOCAL', 'NATGAS-LOCAL', 'COPPER-LOCAL', 'ALUMINUM-LOCAL'],
        showcaseLimit: 5,
        anomalySymbols: ['CL=F', 'WTI-LOCAL', 'NATGAS-LOCAL', 'COPPER-LOCAL', 'ALUMINUM-LOCAL'],
    },
    'markets:overview': {
        title: 'Señales cuantitativas ML · Panorama de Mercados',
        proteinRegions: ['MX', 'US', 'EU'],
        proteinLimit: 4,
        showcaseSymbols: ['ZC=F', 'ZS=F', 'ZW=F', 'HE=F', 'CL=F', 'NATGAS-LOCAL'],
        showcaseLimit: 4,
        anomalySymbols: ['HE=F', 'LE=F', 'ZC=F', 'CL=F'],
    },
    'finance:fx': {
        title: 'Pronósticos ML validados · Divisas (FX)',
        showcaseSymbols: ['USDMXN=X', 'EURUSD=X'],
        showcaseLimit: 2,
        anomalySymbols: ['USDMXN=X', 'EURUSD=X'],
    },
    'finance:equities': {
        title: 'Pronósticos ML validados · Renta Variable',
        showcaseSymbols: ['GRUMAB.MX', '^MXX'],
        showcaseLimit: 2,
        anomalySymbols: ['GRUMAB.MX', '^MXX'],
    },
    'finance:overview': {
        title: 'Señales cuantitativas ML · Panorama Financiero',
        showcaseSymbols: ['USDMXN=X', 'EURUSD=X', 'GRUMAB.MX', '^MXX', 'CL=F'],
        showcaseLimit: 4,
        anomalySymbols: ['USDMXN=X', '^MXX', 'HE=F'],
    },
    'mexico:mx_proteins': {
        title: 'Pronósticos ML validados · Proteínas físicas de México (SNIIM)',
        proteinRegions: ['MX'],
        proteinLimit: 6,
        showcaseSymbols: [],
        showcaseLimit: 0,
        anomalySymbols: [],
    },
    'mexico:mx_production': {
        title: 'Pronósticos ML validados · Plazas pecuarias de México (SNIIM)',
        proteinRegions: ['MX'],
        proteinLimit: 6,
        showcaseSymbols: [],
        showcaseLimit: 0,
        anomalySymbols: [],
    },
    'mexico:mx_bolsa': {
        title: 'Pronósticos ML validados · Bolsa Mexicana',
        showcaseSymbols: ['GRUMAB.MX', '^MXX'],
        showcaseLimit: 2,
        anomalySymbols: ['GRUMAB.MX', '^MXX'],
    },
    'mexico:mx_overview': {
        title: 'Señales cuantitativas ML · Panorama México',
        proteinRegions: ['MX'],
        proteinLimit: 4,
        showcaseSymbols: ['USDMXN=X', 'GRUMAB.MX', '^MXX'],
        showcaseLimit: 3,
        anomalySymbols: ['USDMXN=X', '^MXX'],
    },
});

function buildReportMlOutlook(report = {}, collection = '', { now = Date.now(), proteinArtifact, showcaseArtifact, prospectiveAudit } = {}) {
    const { area, key } = resolveScope(report, collection);
    const profile = REPORT_ML_PROFILES[`${area}:${key}`];
    if (!profile) return null;

    const today = todayIso(now);
    const protein = proteinArtifact !== undefined ? proteinArtifact : (profile.proteinRegions ? loadCachedProteinML() : null);
    const showcase = publishableShowcase(showcaseArtifact !== undefined ? showcaseArtifact : loadCachedPredictiveShowcase(), now);

    const proteinForecasts = profile.proteinRegions
        ? collectProteinSignals(protein, { regions: profile.proteinRegions, maxItems: profile.proteinLimit || 6, today })
        : [];
    const marketForecasts = profile.showcaseLimit > 0
        ? collectShowcaseSignals(showcase, { symbols: profile.showcaseSymbols, maxItems: profile.showcaseLimit, today })
        : [];
    const forecasts = [...proteinForecasts, ...marketForecasts];
    const multivariate = collectMultivariate(showcase, { symbols: profile.showcaseSymbols });
    const anomalies = collectAnomalies(showcase, { symbols: profile.anomalySymbols });

    if (!forecasts.length && !multivariate.length && !anomalies.length) return null;

    const prospective = proteinForecasts.length ? proteinProspectiveSummary(protein, { now, audit: prospectiveAudit }) : null;
    return {
        title: profile.title,
        generatedAt: protein?.generatedAt || showcase?.generatedAt || new Date(now).toISOString(),
        scopeNote: 'Pronósticos ML validados con walk-forward histórico sin fuga temporal y objetivos vigentes futuros. Los resultados históricos no garantizan desempeño futuro ni sustituyen precios físicos locales sin cobertura.',
        modelVersions: [
            ...(proteinForecasts.length && protein?.version ? [protein.version] : []),
            ...(marketForecasts.length && showcase?.adaptiveModelVersion ? [showcase.adaptiveModelVersion] : []),
        ],
        prospectiveSummary: prospective,
        forecasts,
        multivariate,
        anomalies,
    };
}

function attachReportMlOutlook(report, collection = '', options = {}) {
    if (!report || typeof report !== 'object') return report;
    const mlOutlook = buildReportMlOutlook(report, collection, options);
    if (!mlOutlook) return report;
    return { ...report, mlOutlook };
}

module.exports = {
    REPORT_ML_PROFILES,
    buildReportMlOutlook,
    attachReportMlOutlook,
};
