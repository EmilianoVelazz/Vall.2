'use strict';
const path = require('node:path');
const { CACHE_DIR } = require('../lib/config');
const { readJson, mlOperationsStore } = require('./ml-operations-store');
const { artifactForecasts } = require('./ml-laboratory');
const { seriesFreshness } = require('./protein-forecast-policy');
const { knowledgeDecision } = require('../ai/knowledge-policy');
const { proteinProspectiveSummary } = require('./protein-prospective-summary');
const validNumber = n => typeof n === 'number' && Number.isFinite(n);
function buildMlHealth({ protein, general, corpus, index, audit, now = Date.now() }) {
    const active = artifactForecasts('protein', protein, now), generalActive = artifactForecasts('general', general, now);
    const symbols = new Set(active.map(p => p.symbol)), sources = new Map(), regions = new Map();
    for (const s of corpus?.seriesCatalog || []) {
        const freshness = seriesFreshness(s.points?.at(-1)?.date, s.cadence, now);
        const region = regions.get(s.region) || { region: s.region || 'GLOBAL', series: 0, active: 0, stale: 0 };
        region.series++; region.active += Number(symbols.has(s.symbol)); region.stale += Number(!freshness.fresh); regions.set(s.region, region);
        const source = sources.get(s.source) || { name: s.source || 'Fuente no identificada', series: 0, stale: 0, latestDate: null };
        source.series++; source.stale += Number(!freshness.fresh);
        const date = s.points?.at(-1)?.date;
        if (date && (!source.latestDate || date > source.latestDate)) source.latestDate = date;
        sources.set(s.source, source);
    }
    const approved = (index?.docs || []).filter(doc => knowledgeDecision(doc, { now }).allowed);
    const embedded = approved.filter(doc => Array.isArray(doc.embedding) && doc.embedding.length === 768
        && doc.embedding.every(validNumber) && doc.embedding.some(n => n !== 0)).length;
    const recent = proteinProspectiveSummary(protein, { audit, now });
    const alerts = [];
    for (const [key, artifact] of [['protein', protein], ['general', general]]) {
        const stamp = Date.parse(artifact?.generatedAt);
        if (!Number.isFinite(stamp) || stamp > now) alerts.push({ severity: 'error', code: key + '_missing', text: 'No hay un corte válido de ' + (key === 'protein' ? 'Proteínas' : 'Finanzas y materias primas') + '.' });
        else if (now - stamp > 36 * 3600000) alerts.push({ severity: 'warning', code: key + '_old', text: 'El último entrenamiento de ' + (key === 'protein' ? 'Proteínas' : 'Finanzas y materias primas') + ' supera 36 horas.' });
    }
    const stale = [...sources.values()].reduce((n, s) => n + s.stale, 0);
    if (stale) alerts.push({ severity: 'warning', code: 'stale_sources', text: `${stale} series tienen observaciones antiguas o sin fecha verificable.` });
    if (!recent || recent.evaluated < 30) alerts.push({ severity: 'info', code: 'small_sample', text: 'La muestra prospectiva todavía no demuestra una mejora sostenida de precisión.' });
    if (approved.length !== embedded) alerts.push({ severity: 'warning', code: 'incomplete_vectors', text: `${approved.length - embedded} documentos vigentes carecen de un vector válido.` });
    return { checkedAt: new Date(now).toISOString(), status: alerts.some(a => a.severity === 'error') ? 'attention' : alerts.some(a => a.severity === 'warning') ? 'warning' : 'ok', alerts,
        protein: { version: protein?.version || null, generatedAt: protein?.generatedAt || null, observations: protein?.stats?.totalObservationsIngested ?? null,
            totalSeries: protein?.forecasts?.length || 0, activeSeries: symbols.size, activeHorizons: active.length,
            historical: { scope: 'historical_validation', directionalAccuracyPct: protein?.stats?.avgWalkForwardDirectionalAccuracyPct ?? null,
                maeImprovementPct: protein?.stats?.avgMaeImprovementPct ?? null }, prospective: recent,
            regions: [...regions.values()], sources: [...sources.values()].sort((a, b) => b.stale - a.stale) },
        general: { generatedAt: general?.generatedAt || null, assets: general?.assets?.length || 0, activeHorizons: generalActive.length },
        knowledge: { updatedAt: index?.updatedAt || null, documents: approved.length, embedded, excluded: (index?.docs?.length || 0) - approved.length },
        privacy: 'Sólo modelos, fuentes y documentos públicos aprobados. El panel no utiliza conversaciones ni información privada de otras cuentas.' };
}
function loadMlOperations(now = Date.now()) {
    const read = name => readJson(path.join(CACHE_DIR, name + '.json'));
    return { health: buildMlHealth({ protein: read('protein-ml-forecasts'), general: read('ml-predictions-showcase'),
        corpus: read('protein-ml-training-corpus'), index: read('vector-knowledge-index'), audit: read('protein-ml-closed-loop-audit'), now }), laboratory: mlOperationsStore.summary(now) };
}
module.exports = { buildMlHealth, loadMlOperations };
