'use strict';

const { reportLayout } = require('./report-layout');
const { reportVisualLimit, exportFxHistory } = require('./report-fx');
const { dailyPoints } = require('./report-observations');
const { normalizeEquityEvidence } = require('./report-equity-quality');
const { normalizePreferences, changed: reportPreferencesChanged } = require('./executive-report-preferences');
const { reportPresentation } = require('./report-presentation');
const { withDailyEvidence } = require('./report-daily-evidence');
const { reportSourceLimit } = require('./report-source-limits');

function clean(value, max = 120000) {
    return String(value == null ? '' : value).replace(/\0/g, '').trim().slice(0, max);
}

function filename(value) {
    return clean(value, 100)
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9_-]+/gi, '-')
        .replace(/^-+|-+$/g, '') || 'reporte-vall-ai';
}

function plain(value) {
    return clean(value)
        .replace(/```[\s\S]*?```/g, '')
        .replace(/^#{1,6}\s+/gm, '')
        .replace(/\*\*(.*?)\*\*/g, '$1')
        .replace(/\*(.*?)\*/g, '$1')
        .replace(/^>\s?/gm, '')
        .replace(/\|/g, ' ')
        .trim();
}

function imagesFrom(body) {
    return (Array.isArray(body?.chartImages) ? body.chartImages : []).slice(0, 8).map(value => {
        const match = String(value).match(/^data:image\/(?:png|jpeg);base64,([A-Za-z0-9+/=]+)$/i);
        if (!match) return null;
        const buffer = Buffer.from(match[1], 'base64');
        return buffer.length <= 2_500_000 ? buffer : null;
    }).filter(Boolean);
}

function safeHtml(value) {
    return String(value || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function isEquityLayout(report) {
    const layout = reportLayout(report);
    return layout?.collection === 'finance' && layout.key === 'equities';
}

function finiteQuote(value) {
    if (value == null || typeof value === 'boolean' || (typeof value === 'string' && !value.trim())) return null;
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
}

function executivePayload(input) {
    if (!input || typeof input !== 'object') return null;
    input = withDailyEvidence(input);
    input = reportPresentation(normalizeEquityEvidence(input));
    // El PDF usa las fuentes nativas de PDFKit. Normalizar los guiones evita
    // sustituciones tipográficas distintas entre lectores de PDF.
    const text = (value, max = 1600) => plain(String(value ?? '')).replace(/[\u2013\u2014\u2212]/g, '-').slice(0, max);
    if (input.userEdition === true || input.collection === 'mexico') {
        const { normalizeReport } = require('../services/user-report-store');
        const owned = normalizeReport(input);
        const included = normalizePreferences(owned.personalization).sections;
        return {
            ...owned,
            userEdition: input.userEdition === true,
            ...require('../../shared/report-market-analysis.mjs').focusedEvidence(input),
            collection: owned.baseReport?.collection || (input.collection === 'mexico' ? 'mexico' : undefined),
            key: text(input.key, 60),
            title: owned.title,
            sections: owned.sections.map(section => ({ heading: text(section.heading, 140), text: text(section.text, 8000) })),
            metrics: included.indicators ? owned.metrics : [],
            visuals: included.charts ? owned.visuals : [],
            tables: included.tables ? owned.tables : [],
            watchlist: included.risks ? owned.watchlist : [],
            sourceLinks: included.sources ? owned.sourceLinks : [],
            sources: included.sources ? [...owned.sources, ...owned.sourceLinks.map(source => `${source.label}: ${source.url}`)].filter(Boolean) : [],
            personalization: {
                ...owned.personalization,
                customized: true,
                audience: ({ general: 'Comité directivo', finance: 'Finanzas y tesorería', purchasing: 'Compras y abastecimiento', operations: 'Operaciones', commercial: 'Dirección comercial' })[owned.personalization.audience] || 'Comité directivo',
                horizon: ({ current: 'Corte actual', month: 'Próximos 30 días', quarter: 'Próximo trimestre', year: 'Próximos 12 meses' })[owned.personalization.decisionHorizon] || 'Corte actual',
                confidentialityLabel: owned.personalization.confidentiality === 'confidential' ? 'Confidencial' : owned.personalization.confidentiality === 'shareable' ? 'Compartible' : 'Uso interno',
            },
            comparisons: [],
            equitySeries: [],
            executiveBrief: null,
            decisionGuide: null,
        };
    }
    const rows = value => Array.isArray(value) ? value.slice(0, 100).map(row => Array.isArray(row) ? row.slice(0, 12).map(cell => text(cell, 500)) : []).filter(row => row.length) : [];
    const visuals = Array.isArray(input.visuals) ? input.visuals.slice(0, reportVisualLimit(input)).map(visual => ({
        type: visual?.type === 'bar' ? 'bar' : 'line',
        title: text(visual?.title, 140),
        unit: text(visual?.unit, 80),
        note: text(visual?.note, 800),
        bars: Array.isArray(visual?.bars) ? visual.bars.slice(0, 30).map(item => ({ label: text(item?.label, 140), value: finiteQuote(item?.value) })).filter(item => Number.isFinite(item.value)) : [],
        series: Array.isArray(visual?.series) ? visual.series.slice(0, 8).map(series => ({ label: text(series?.label, 140), points: Array.isArray(series?.points) ? series.points.slice(-150).map(point => ({ date: text(point?.date, 40), value: finiteQuote(point?.value) })).filter(point => Number.isFinite(point.value)) : [] })).filter(series => series.points.length > 1) : [],
    })).filter(visual => visual.title && (visual.bars.length || visual.series.length)) : [];
    const comparisonRows = [];
    const visited = new Set();
    const visitSnapshot = (value, depth = 0) => {
        if (!value || typeof value !== 'object' || depth > 5 || visited.has(value)) return;
        visited.add(value);
        if (Array.isArray(value)) { value.forEach(item => visitSnapshot(item, depth + 1)); return; }
        const current = finiteQuote(value.value);
        const previous = finiteQuote(value.previous);
        if (typeof value.label === 'string' && Number.isFinite(current) && Number.isFinite(previous) && previous !== 0) {
            const calculated = ((current - previous) / previous) * 100;
            const supplied = finiteQuote(value.change);
            comparisonRows.push({ label: text(value.label, 65), previous, current, change: Number.isFinite(supplied) ? supplied : calculated, unit: text(value.unit, 24) });
        }
        Object.values(value).forEach(item => visitSnapshot(item, depth + 1));
    };
    visitSnapshot(input.sourceSnapshot);
    const comparisons = [...new Map(comparisonRows.map(item => [item.label, item])).values()].slice(0, 4);
    const briefInput = input.executiveBrief && typeof input.executiveBrief === 'object' ? input.executiveBrief : {
        mode: 'deterministic',
        agent: 'VALL Executive Desk',
        headline: input.title,
        context: input.objective,
        thesis: input.summary,
        drivers: input.takeaways,
        risks: input.watchlist,
        committeeQuestion: '¿Qué dato de las fuentes del corte confirmaría o cambiaría esta lectura antes de tomar una decisión?',
        evidenceNote: 'Síntesis determinista construida con los indicadores y fuentes verificables ya incluidos en este informe; no es una respuesta generada por IA.',
    };
    const traceKind = value => ['observed', 'interpretation', 'pending'].includes(value) ? value : 'pending';
    const traceItem = value => ({
        kind: traceKind(value?.kind),
        evidenceIds: Array.isArray(value?.evidenceIds) ? [...new Set(value.evidenceIds.filter(id => typeof id === 'string' && /^(?:metric|section|table|news|source|daily|structural|ml)-[\w-]+$/.test(id)))].slice(0, 6) : [],
    });
    const hasTraceability = briefInput?.traceability && typeof briefInput.traceability === 'object';
    const traceability = hasTraceability ? {
        thesis: traceItem(briefInput?.traceability?.thesis),
        drivers: Array.isArray(briefInput?.traceability?.drivers) ? briefInput.traceability.drivers.slice(0, 3).map(traceItem) : [],
        risks: Array.isArray(briefInput?.traceability?.risks) ? briefInput.traceability.risks.slice(0, 3).map(traceItem) : [],
    } : null;
    const referencedEvidence = traceability ? new Set([traceability.thesis, ...traceability.drivers, ...traceability.risks].flatMap(item => item.evidenceIds)) : new Set();
    const traceEvidence = Array.isArray(briefInput?.evidence) ? briefInput.evidence.slice(0, 60).flatMap(item => {
        if (!item || typeof item.id !== 'string' || !referencedEvidence.has(item.id)) return [];
        let url = '';
        try {
            const parsed = new URL(item.url);
            if (['http:', 'https:'].includes(parsed.protocol) && !parsed.username && !parsed.password) url = parsed.href.slice(0, 1800);
        } catch { /* URL inválida omitida */ }
        return [{ id: item.id, label: text(item.label || item.id, 180), excerpt: text(item.excerpt, 1000), date: text(item.date, 40), unit: text(item.unit, 60), source: text(item.source, 180), url }];
    }) : [];
    if (traceability) {
        const availableIds = new Set(traceEvidence.map(item => item.id));
        const resolveTrace = item => {
            const evidenceIds = (item?.evidenceIds || []).filter(id => availableIds.has(id));
            return { kind: evidenceIds.length ? item.kind : 'pending', evidenceIds };
        };
        traceability.thesis = resolveTrace(traceability.thesis);
        traceability.drivers = traceability.drivers.map(resolveTrace);
        traceability.risks = traceability.risks.map(resolveTrace);
    }
    const executiveBrief = briefInput ? {
        generated: briefInput.generated === true,
        model: text(briefInput.model, 160),
        generatedAt: text(briefInput.generatedAt, 40),
        evidenceHash: /^[a-f0-9]{64}$/.test(briefInput.evidenceHash || '') ? briefInput.evidenceHash : '',
        mode: briefInput.mode === 'ai' ? 'ai' : 'deterministic',
        agent: text(briefInput.agent || 'VALL Executive Desk', 80),
        headline: text(briefInput.headline, 140),
        context: text(briefInput.context, 360),
        thesis: text(briefInput.thesis, 500),
        drivers: Array.isArray(briefInput.drivers) ? briefInput.drivers.slice(0, 3).map(item => text(item, 300)).filter(Boolean) : [],
        risks: Array.isArray(briefInput.risks) ? briefInput.risks.slice(0, 3).map(item => text(item, 300)).filter(Boolean) : [],
        committeeQuestion: text(briefInput.committeeQuestion, 320),
        evidenceNote: text(briefInput.evidenceNote, 500),
        ...(traceability ? { traceability, evidence: traceEvidence, traceabilityNote: text(briefInput.traceabilityNote, 400) } : {}),
    } : null;
    const personalizationInput = input.personalization && typeof input.personalization === 'object' ? input.personalization : {};
    const personalization = {
        // Reader preferences decorate the existing report. Only an authored
        // decision guide selects the personalized narrative compositor.
        customized: Boolean(input.decisionGuide) && reportPreferencesChanged({
            audience: personalizationInput.audienceKey || personalizationInput.audience,
            depth: personalizationInput.depth,
            objective: personalizationInput.objective,
            decisionHorizon: personalizationInput.decisionHorizon,
        }),
        sections: normalizePreferences(personalizationInput).sections,
        audience: ({ general: 'Comité directivo', finance: 'Finanzas y tesorería', purchasing: 'Compras y abastecimiento', operations: 'Operaciones', commercial: 'Dirección comercial' })[personalizationInput.audience] || text(personalizationInput.audienceLabel || personalizationInput.audience, 80),
        depth: ['brief', 'standard', 'detailed'].includes(personalizationInput.depth) ? personalizationInput.depth : 'standard',
        objective: text(personalizationInput.objective, 400),
        recipientName: text(personalizationInput.recipientName, 80),
        organization: text(personalizationInput.organization, 100),
        customTitle: text(personalizationInput.customTitle, 110),
        decisionHorizon: ['current', 'month', 'quarter', 'year'].includes(personalizationInput.decisionHorizon) ? personalizationInput.decisionHorizon : 'current',
        horizon: text(personalizationInput.horizon, 60) || ({ current: 'Corte actual', month: 'Próximos 30 días', quarter: 'Próximo trimestre', year: 'Próximos 12 meses' })[personalizationInput.decisionHorizon] || 'Corte actual',
        confidentiality: ['internal', 'confidential', 'shareable'].includes(personalizationInput.confidentiality) ? personalizationInput.confidentiality : 'internal',
        confidentialityLabel: text(personalizationInput.confidentialityLabel, 40) || ({ internal: 'Uso interno', confidential: 'Confidencial', shareable: 'Compartible' })[personalizationInput.confidentiality] || 'Uso interno',
        theme: 'graphite',
    };
    const equitySeries = String(input.key || '').toLowerCase() === 'equities' && Array.isArray(input?.sourceSnapshot?.equities)
        ? input.sourceSnapshot.equities.slice(0, 80).map(item => {
            const isDaily = Array.isArray(item?.recentSeries) && item.recentSeries.length > 10;
            const rawPoints = isDaily ? item.recentSeries : item?.series;
            const points = dailyPoints(Array.isArray(rawPoints) ? rawPoints.slice(-65).map(point => ({
                date: text(point?.date, 18), value: finiteQuote(point?.value),
            })) : [], input.generatedAt || new Date());
            return {
                label: text(item?.label, 60),
                symbol: text(item?.symbol, 20),
                region: text(item?.region, 28),
                market: text(item?.market, 40),
                value: finiteQuote(item?.value),
                previous: finiteQuote(item?.previous),
                change: finiteQuote(item?.change),
                performance: {
                    day: finiteQuote(item?.performance?.day),
                    week: finiteQuote(item?.performance?.week),
                    month: finiteQuote(item?.performance?.month),
                    ytd: finiteQuote(item?.performance?.ytd),
                },
                points,
                isDaily,
            };
        }).filter(item => item.label && item.points.length > 10 && Number.isFinite(item.value))
        : [];
    const sourceLimit = reportSourceLimit(input);
    const sourceLinks = (Array.isArray(input.sourceLinks) ? input.sourceLinks : []).slice(0, sourceLimit).flatMap(source => {
        try {
            const url = new URL(source?.url);
            return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password
                ? [{ label: text(source?.label, 240), url: url.href.slice(0, 1800) }]
                : [];
        } catch { return []; }
    });
    const fullFxHistory = exportFxHistory(input);
    return {
        key: text(input.key, 48),
        collection: text(input.collection, 40),
        title: personalization.customTitle || text(input.title, 140),
        eyebrow: text(input.eyebrow, 160),
        objective: text(input.objective, 2000),
        summary: text(input.summary, 4000),
        closing: text(input.closing, 4000),
        generatedAt: text(input.generatedAt, 80),
        ...(input.mlOutlook && typeof input.mlOutlook === 'object' ? { mlOutlook: input.mlOutlook } : {}),
        ...(require('../../shared/report-panorama.mjs').isPanorama(input) ? { panoramaVersion: require('../../shared/report-panorama.mjs').PANORAMA_VERSION, panoramaParts: require('../../shared/report-panorama.mjs').safePanoramaParts(input.panoramaParts, input.generatedAt), panoramaMissing: Array.isArray(input.panoramaMissing) ? input.panoramaMissing.slice(0, 3) : [] } : {}),
        ...require('../../shared/report-market-analysis.mjs').focusedEvidence(input),
        ...(fullFxHistory ? { marketHistory: fullFxHistory } : {}),
        ...require('../../shared/report-annual-evidence.mjs').annualEvidence(input),
        ...(input.periodType === 'annual' && [2022, 2023, 2024, 2025].includes(input.reportYear) ? { periodType: 'annual', reportYear: input.reportYear } : {}),
        ...((input.baseReport?.key || input.key) === 'equities' ? { equityObservations: (input.equityObservations || input.sourceSnapshot?.equities || []).slice(0, 80).map(item => ({ label: text(item.label, 140), region: text(item.region, 40), symbol: text(item.symbol, 30), market: text(item.market, 80), exchange: text(item.exchange, 80), kind: ['equity', 'volatility', 'informational'].includes(item.kind) ? item.kind : 'equity', points: (item.series || item.points || item.recentSeries || []).slice(-65).map(point => ({ date: text(point.date, 40), value: finiteQuote(point.value) })).filter(point => point.value > 0) })) } : {}),
        ...(input.equityCatalogVersion ? { equityCatalogVersion: 1 } : {}),
        ...require('../../shared/report-structural-evidence.mjs').structuralEvidence(input),
        ...(require('../../shared/report-market-news.mjs').isMarketNews(input) ? { marketNewsVersion: 1, marketNews: require('../../shared/report-market-news.mjs').marketNewsEvidence(input) } : {}),
        ...(require('../../shared/report-financial-news.mjs').isFinancialNews(input) ? { newsVersion: 1, newsStatus: ['current', 'empty', 'unavailable'].includes(input.newsStatus) ? input.newsStatus : 'current', financialNews: require('../../shared/report-financial-news.mjs').financialNewsEvidence(input) } : {}),
        ...((input.baseReport?.key || input.key) === 'bonds' ? { bondObservations: (input.bondObservations || input.sourceSnapshot?.bonds || []).slice(0, 96).map(item => ({ id: text(item.id, 40), label: text(item.label, 140), symbol: text(item.symbol, 30), market: text(item.market, 80), currency: text(item.currency, 8), maturity: text(item.maturity, 12), tenorYears: finiteQuote(item.tenorYears), cadence: ['auction', 'monthly'].includes(item.cadence) ? item.cadence : 'daily', basis: text(item.basis, 40), region: text(item.region, 40), code: text(item.code, 3), source: text(item.source, 240), url: text(item.url, 1800), points: (item.cadence === 'monthly' ? (item.series || item.points || []).filter(point => point.date >= '2020-01').slice(-256) : require('../../shared/report-bond-evidence.mjs').compactBondPoints(item.series || item.points || item.recentSeries || [], input.generatedAt)).map(point => ({ date: text(point.date, 40), value: finiteQuote(point.value) })).filter(point => Number.isFinite(point.value)) })) } : {}),
        ...(input.bondSchemaVersion ? { bondSchemaVersion: require('../../shared/report-bond-markets.json').version } : {}),
        ...(Array.isArray(input.bondNews) ? { bondNews: input.bondNews.slice(0, 12).map(item => ({ title: text(item.title, 500), description: text(item.description, 800), source: text(item.source, 240), publishedAt: text(item.publishedAt, 80), url: text(item.url, 1800) })) } : {}),
        ...(Array.isArray(input.equityNews) ? { equityNews: input.equityNews.slice(0, 12).map(item => ({ title: text(item.title, 500), description: text(item.description, 800), source: text(item.source, 240), publishedAt: text(item.publishedAt, 80), url: text(item.url, 1800) })) } : {}),
        ...(Array.isArray(input.dailyReferences) ? { dailyReferences: input.dailyReferences.map(item => ({ label: text(item.label, 140), unit: text(item.unit, 80), points: item.points.map(point => ({ date: text(point.date, 40), value: point.value })) })) } : {}),
        ...(Array.isArray(input.sessionObservations) ? { sessionObservations: input.sessionObservations.slice(0, 192).map(item => ({ label: text(item.label, 140), unit: text(item.unit, 80), region: text(item.region, 40), market: text(item.market, 100), exchange: text(item.exchange, 80), source: text(item.source, 240), url: text(item.url, 1800), cadence: ['weekly', 'monthly', 'annual', 'auction'].includes(item.cadence) ? item.cadence : 'daily', category: text(item.category, 80), basis: text(item.basis, 400), quoteStatus: ['verified', 'preserved', 'unavailable'].includes(item.quoteStatus) ? item.quoteStatus : '', points: (item.points || []).slice(-65).map(point => ({ date: text(point.date, 40), value: finiteQuote(point.value) })).filter(point => Number.isFinite(point.value)) })) } : {}),
        ...(Array.isArray(input.sessionNews) ? { sessionNews: input.sessionNews.slice(0, 12).map(item => ({ title: text(item.title, 500), description: text(item.description, 800), source: text(item.source, 240), publishedAt: text(item.publishedAt, 80), url: text(item.url, 1800), categoryLabel: text(item.categoryLabel, 140) })) } : {}),
        metrics: personalization.sections.indicators && Array.isArray(input.metrics) ? input.metrics.slice(0, 30).map(item => ({ label: text(item?.label, 140), value: text(item?.value, 140), change: text(item?.change, 140) })) : [],
        takeaways: Array.isArray(input.takeaways) ? input.takeaways.slice(0, 20).map(item => text(item, 1500)).filter(Boolean) : [],
        watchlist: personalization.sections.risks && Array.isArray(input.watchlist) ? input.watchlist.slice(0, 20).map(item => text(item, 1500)).filter(Boolean) : [],
        sections: Array.isArray(input.sections) ? input.sections.slice(0, 20).map(item => ({ heading: text(item?.heading, 140), text: text(item?.text, 8000) })).filter(item => item.heading && item.text) : [],
        tables: personalization.sections.tables && Array.isArray(input.tables) ? input.tables.slice(0, 6).map(table => {
            const origRows = Array.isArray(table?.rows) ? table.rows.length : 0;
            const origCols = Array.isArray(table?.columns) ? table.columns.length : 0;
            const truncNote = origRows > 100 || origCols > 12
                ? `Tabla acotada para impresión (${Math.min(origRows, 100)} de ${origRows} filas, ${Math.min(origCols, 12)} de ${origCols} columnas).`
                : '';
            const mergedNote = [text(table?.note, 700), truncNote].filter(Boolean).join(' ');
            return { ...(table?.kind === 'guide' ? { kind: 'guide' } : {}), title: text(table?.title, 140), note: mergedNote, columns: Array.isArray(table?.columns) ? table.columns.slice(0, 12).map(column => text(column, 140)) : [], rows: rows(table?.rows) };
        }).filter(table => table.title && table.columns.length && table.rows.length) : [],
        visuals: personalization.sections.charts ? visuals : [],
        comparisons: personalization.sections.indicators ? comparisons : [],
        executiveBrief: executiveBrief ? { ...executiveBrief, risks: personalization.sections.risks ? executiveBrief.risks : [] } : null,
        equitySeries,
        personalization,
        decisionGuide: input.decisionGuide ? { heading: text(input.decisionGuide.heading, 120), action: text(input.decisionGuide.action, 500), horizonNote: text(input.decisionGuide.horizonNote, 500), coverageNote: text(input.decisionGuide.coverageNote, 300) } : null,
        sourceLinks: personalization.sections.sources ? sourceLinks : [],
        sources: personalization.sections.sources ? [...new Set([
            ...(Array.isArray(input.sources) ? input.sources.slice(0, sourceLimit).map(item => text(item, 240)) : []),
            ...(Array.isArray(input.sourceLinks) ? input.sourceLinks.slice(0, sourceLimit).map(item => {
                try {
                    const link = new URL(item?.url);
                    return ['http:', 'https:'].includes(link.protocol) && !link.username && !link.password ? text(item?.label, 240) + ': ' + link.href.slice(0, 1800) : '';
                } catch { return ''; }
            }) : []),
        ].filter(Boolean))] : [],
    };
}

function htmlReport(title, content, images, language = 'es') {
    const esc = value => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    return Buffer.from(`<!doctype html><html lang="${esc(language)}"><head><meta charset="utf-8"><title>${esc(title)}</title><style>body{max-width:820px;margin:40px auto;padding:0 28px;font:15px/1.65 Arial;color:#1F2937}h1{color:#111827;border-bottom:4px solid #4B5563;padding-bottom:12px}pre{white-space:pre-wrap}.chart{max-width:100%;margin:20px 0;border:1px solid #D1D5DB}</style></head><body><h1>${esc(title)}</h1><pre>${esc(content)}</pre>${images.map(data => `<img class="chart" src="data:image/png;base64,${data.toString('base64')}">`).join('')}</body></html>`, 'utf8');
}

module.exports = {
    clean,
    filename,
    plain,
    imagesFrom,
    safeHtml,
    isEquityLayout,
    finiteQuote,
    executivePayload,
    htmlReport,
};
