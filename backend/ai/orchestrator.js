'use strict';

const { GeminiProvider, googleSearchTools, groundingCitations } = require('./providers/gemini-provider');
const { buildPrompt, REPORT_MIN_WORDS } = require('./prompt-builder');
const { createContext } = require('./context-manager');
const { markdownToRichResponse, validateRichResponse, toLegacyMarkdown, ensureRequestedChart, ensureRequestedTable } = require('./response-schema');
const { ToolRegistry } = require('./tool-registry');
const { createOrionMcpSession } = require('./mcp-tools');
const { evidenceCoverage, coverageContext, sourceDate } = require('./evidence-coverage');
const { researchInstructions, auditResearchAnswer, verifiedResearchFallback } = require('./research-evidence');
const { decisionBrief, decisionContext } = require('./decision-brief');
const { physicalPriceStore: physicalPriceArchive } = require('../ml/physical-price-store');
const { domainDecision, domainRedirectText } = require('./domain-policy');
const { ragRetriever } = require('./rag-retriever');
const { resolveCurrencyConversion, conversionContext, isSimpleCurrencyConversion, conversionAnswer } = require('./currency-converter');
const { planQuery, planContext, mergeEvidence } = require('./query-planner');
const { buildDataInventoryContext } = require('./data-inventory');
const { groundLiveData } = require('./live-data-grounder');
const { auditResponse, appendDisclosure, guardTradeResearch, scopeTradeEvidence, guardNewsCoverage, isEvidenceCitation } = require('./response-quality');
const { buildStatisticalModel, mergeStatisticalEvidence, attachStatisticalModel, wantsStatisticalAnalysis } = require('./statistical-analysis');
const { conversationFocus, balancedExcerpt } = require('./conversation-context');
const { attachAnswerStrategy } = require('./answer-strategy');
const { buildForecastAnalysis, attachForecastAnalysis, guardForecastAnswer } = require('./forecast-analysis');
const { buildShowcaseChart, buildProteinComparisonChart } = require('./analytical-charts');
const { prepareBusinessConversation } = require('./business-memory');
const { calculateMargin, wantsCommercialCalculation, commercialReply } = require('./commercial-calculator');
const {responseLength}=require('./answer-format');
const {scenarioRequest,calculateScenarios,scenarioReply,selectScenario}=require('./commercial-scenarios');
const {fxScenarioRequest,fxScenarioReply,sanitizeFxScenarios}=require('./fx-scenarios');
const { ReportReaderAgent } = require('./report-reader-agent');
const { getChatReasoningContext } = require('./loopus-knowledge');
const { getDynamicFewShotContext } = require('./vector-knowledge');
const { recordFeedbackEvent } = require('./closed-loop-feedback');

function finalizeAnalysis(response, { message, history, plan, forecastAnalysis }) {
    const check = guardForecastAnswer(plan, toLegacyMarkdown(response));
    if (check.changed) {
        const metadata = response.meta || {};
        response = markdownToRichResponse(check.text, metadata);
        response.meta = { ...metadata, ...response.meta,
            warnings: [...(metadata.warnings || []), plan.asksForecast ? 'Se retiró una garantía, probabilidad o precio objetivo propio sin validación.' : 'Se omitió un apartado de pronóstico que no corresponde a esta consulta.'] };
    }
    if(plan.asksForecast) attachForecastAnalysis(response, forecastAnalysis);
    return attachAnswerStrategy(response, { message, history, plan });
}

function retrievalQuestion(message, history, scopeReason) {
    const focus = conversationFocus(message, history);
    if ((scopeReason !== 'follow_up' && !focus.followUp) || !focus.recent.length) return message;
    const turns = focus.recent.slice(-8);
    // Conservamos varios turnos, no solo el inmediatamente anterior. En una
    // secuencia «maíz → compáralo → ahora grafícalo», el último usuario ya
    // no contiene la palabra maíz y antes se perdía el sujeto original.
    const context = turns.map(turn =>
        `${turn.role === 'assistant' ? 'Respuesta' : 'Usuario'}: ${balancedExcerpt(turn.text, turn.role === 'assistant' ? 950 : 1200)}`
    ).join('\n');
    const anchor = focus.anchor ? `\nTema base: ${focus.anchor}` : '';
    return context ? `${message}${anchor}\n[CONTEXTO DEL SEGUIMIENTO]\n${context}` : message;
}

function countVisibleWords(value) {
    const normalized = String(value || '')
        .replace(/```[\s\S]*?```/g, ' ')
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .trim();
    return normalized ? normalized.split(/\s+/).length : 0;
}

function socialReply(message, history = []) {
    const text = String(message || '').normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().trim();
    const hasPreviousAnalysis = conversationFocus('continua', history).anchor
        && history.some(turn => /\b(?:finanzas?|mercados?|bolsa|divisas?|moneda|dolar|peso|usd|mxn|tasas?|inflacion|noticias?|cerdo|pollo|huevo|res|maiz|trigo|margen)\b/i.test(String(turn?.content || turn?.text || '')));
    const continuation = hasPreviousAnalysis ? ' Puedes retomar el análisis que llevábamos cuando quieras.' : '';
    if (/^(?:gracias|muchas gracias|te agradezco)/.test(text)) {
        return `Con gusto.${continuation || ' Estoy aquí para ayudarte a entender los mercados con claridad.'}`;
    }
    if (/^(?:ayuda(?:me)?)$|(?:(?:que|en que) (?:me )?puedes (?:hacer|ayudar)|como funcionas)/.test(text)) {
        return `Soy ORION, tu asistente de inteligencia económica de VALLNews. Puedo ayudarte con:\n\n- **Proteínas y agroindustria:** precios verificados por fecha y fuente en México (SNIIM/Porcicultura/PROFECO) y mercados globales (USDA, CEPEA Brasil, RNM Francia, DG AGRI UE, Chile, Canadá, China).\n- **Mercados, FX y pronósticos ML:** análisis de divisas, granos, energía y modelos cuantitativos walk-forward.\n- **Documentos y cálculo comercial:** márgenes, mermas, lectura de PDF/CSV/imágenes y exportación a Word o PDF.${continuation || '\n\nDime qué mercado, especie o cálculo quieres revisar.'}`;
    }
    if (/(?:como te llamas|quien eres|cual es tu nombre)/.test(text)) {
        return `Me llamo ORION. Soy el asistente de inteligencia económica de VALLNews.${continuation || ' Puedo ayudarte con mercados, bolsa, divisas y noticias económicas de México.'}`;
    }
    if (/(?:quien (?:te )?(?:creo|creadore?s?|desarrollo|hizo)|quien fue tu creadore?s?)/.test(text)) {
        return `Fui desarrollado por el equipo de VALLNews para ayudarte a entender información económica y financiera con claridad.${continuation || ' ¿Qué te gustaría revisar?'}`;
    }
    if (/^(?:adios|hasta luego|nos vemos)/.test(text)) {
        return 'Hasta luego. Cuando quieras, seguimos con mercados, bolsa, divisas o noticias económicas de México.';
    }
    if (/^(?:como estas|como vas|que tal|todo bien)/.test(text)) {
        return `Muy bien, gracias por preguntar. ¿Y tú, cómo vas?${continuation || ' Cuando quieras, dime qué te gustaría revisar.'}`;
    }
    if (/^(?:ok|vale|entendido|perfecto|excelente|claro|de acuerdo)/.test(text)) {
        return continuation ? 'Perfecto. Retomamos el análisis anterior cuando me indiques qué deseas ajustar o ampliar.' : 'Perfecto. Dime qué mercado, divisa o noticia económica quieres revisar.';
    }
    return `¡Hola! Qué gusto leerte. Soy ORION, tu asistente de inteligencia económica.${continuation || ' ¿Qué te gustaría revisar hoy: mercados, bolsa, divisas o noticias económicas de México?'}`;
}

function emptyEvidence() {
    return {
        context: '', chart: null, charts: [], chartRequested: false, chartStatus: 'not_requested',
        citations: [], sourceCodes: [], retrievedChunks: 0, evidenceCount: 0,
        retrievalStrategy: 'fast_start', retrievalLatencyMs: null, evidenceRecords: [],
    };
}

function emptyLiveData() {
    return { context: '', citations: [], sourceCodes: [], available: false, warnings: [], strategy: 'live_data_skipped_v1' };
}

function settleWithin(promise, fallback, milliseconds, label) {
    let timer = null;
    return Promise.race([
        Promise.resolve(promise).catch((error) => {
            console.warn(`[Orchestrator] ${label} no estuvo disponible:`, error.message);
            return fallback;
        }),
        new Promise(resolve => {
            timer = setTimeout(() => {
                console.warn(`[Orchestrator] ${label} excedió ${milliseconds} ms; se continúa con evidencia disponible.`);
                resolve(fallback);
            }, milliseconds);
        }),
    ]).finally(() => clearTimeout(timer));
}

function evidenceBudget(plan = {}) {
    if (plan.asksForecast) return 12_000;
    if (plan.needsIssuerResearch || plan.needsLiveQuote) return 12_000;
    if (plan.needsProteinPrices || plan.needsProteinResearch && plan.needsLiveNews) return 12_000;
    if (plan.needsTradeResearch || plan.needsRabobank) return 11_000;
    if (plan.needsMercolleida || plan.needsExecutiveReport) return 6000;
    if (plan.needsLiveNews) return 6500;
    if (plan.asksAnalysis || plan.asksExecutiveBrief || plan.asksDecision) return 4500;
    return 2800;
}

const CATALYST_TRIGGER_RE = /\b(?:calendario|catalizador(?:es)?|pr[oó]ximos?\s+eventos?|agenda|wasde|cold\s+storage|hogs\s*(?:&|and)\s*pigs|cattle\s+on\s+feed|fomc|banxico|reserva\s+federal|fed|inpc|qu[eé]\s+vigilar|riesgos?\s+de\s+la\s+semana|esta\s+semana)\b/i;

function buildCatalystsContext(message, plan = {}, existingEvidenceContext = '') {
    if (plan?.providedInputsOnly) return '';
    if (String(existingEvidenceContext || '').includes('[CALENDARIO DE CATALIZADORES DE MERCADO')) return '';
    if (!plan?.asksExecutiveBrief && !CATALYST_TRIGGER_RE.test(String(message || ''))) return '';
    try {
        const { getUpcomingMarketCatalysts, formatCatalystsForOrion } = require('../services/market-catalysts');
        const category = plan?.proteinProfile?.products?.length && !plan?.asksExecutiveBrief
            ? 'proteinas'
            : ['macro', 'bonds', 'fx'].includes(plan?.topic) && !plan?.asksExecutiveBrief
                ? 'macro'
                : 'all';
        return formatCatalystsForOrion(getUpcomingMarketCatalysts({ daysAhead: 45, category, limit: 6 })) || '';
    } catch {
        return '';
    }
}

function assembleEnrichedContext({ prioritySections = [], evidenceContext = '', supplementalSections = [] } = {}, maxChars = 46000) {
    const cleanPriority = (Array.isArray(prioritySections) ? prioritySections : [])
        .map(item => String(item || '').trim())
        .filter(Boolean);
    const cleanEvidence = String(evidenceContext || '').trim();
    const cleanSupplemental = (Array.isArray(supplementalSections) ? supplementalSections : [])
        .map(item => String(item || '').trim())
        .filter(Boolean);

    const chunks = [];
    let used = 0;
    const appendChunk = (text) => {
        if (!text) return;
        const sep = chunks.length ? 2 : 0;
        if (used + sep + text.length <= maxChars) {
            chunks.push(text);
            used += sep + text.length;
            return true;
        }
        return false;
    };

    for (const section of cleanPriority) {
        if (!appendChunk(section)) {
            const avail = maxChars - used - (chunks.length ? 2 : 0);
            if (avail > 0) {
                chunks.push(section.slice(0, avail));
                used += (chunks.length > 1 ? 2 : 0) + avail;
            }
            return chunks.join('\n\n');
        }
    }

    const supplementalPreview = cleanSupplemental.join('\n\n');
    const reservedSupplemental = supplementalPreview
        ? Math.min(2400, supplementalPreview.length + (chunks.length ? 2 : 0))
        : 0;

    if (cleanEvidence) {
        const sep = chunks.length ? 2 : 0;
        const availEvidence = maxChars - used - sep - reservedSupplemental;
        const marker = '\n[… evidencia adicional omitida por límite de contexto; conserva únicamente las cifras y fuentes anteriores]';
        if (cleanEvidence.length <= availEvidence) {
            chunks.push(cleanEvidence);
            used += sep + cleanEvidence.length;
        } else if (availEvidence > marker.length + 120) {
            const clipped = cleanEvidence.slice(0, availEvidence - marker.length).trimEnd() + marker;
            chunks.push(clipped);
            used += sep + clipped.length;
        }
    }

    for (const supp of cleanSupplemental) {
        const sep = chunks.length ? 2 : 0;
        const avail = maxChars - used - sep;
        if (avail <= 0) break;
        if (supp.length <= avail) {
            chunks.push(supp);
            used += sep + supp.length;
        } else if (avail >= 160) {
            chunks.push(supp.slice(0, avail).trimEnd());
            used += sep + avail;
            break;
        }
    }

    return chunks.join('\n\n');
}

function tradeResponseInstructions(built, plan) {
    if (!plan.needsTradeResearch) return built;
    if (plan.tradeScope === 'general') built.systemInstruction += '\n[ALCANCE DE ESTA PREGUNTA]\nLa pregunta pide los anuncios comerciales generales de los países y periodo indicados. Responde esos anuncios, aunque el historial o una sección de VALLNews se enfoque en proteínas. No abras con la ausencia de un tratado exclusivo de carnes. Incluye las disposiciones de energía, inversión o servicios que figuren en las fuentes. Una recomendación para reducir aranceles no es una reducción vigente. No inventes porcentajes ni listas de productos que no se leyeron.';
    built.systemInstruction += '\n\n[RESPUESTA SOBRE ACUERDOS]\nResponde directamente con los anuncios documentados y su periodo. Abre con "Identifiqué los siguientes anuncios y compromisos" cuando haya documentos verificados. Evita abrir con una negación sobre tratados formales: la cobertura parcial no permite probar esa ausencia. Presenta fecha, producto, medida, estado y fuente. Toda implicación financiera debe ser condicional: "Si se ejecuta, podría…". No equipares el objetivo agrícola a una cuota exclusiva de carne o soya. Las estadísticas de comercio no prueban contratos de futuros. No pidas enlaces al usuario si ya hay documentos oficiales en el contexto.';
    return built;
}

function localReplyResult(text, started, taskType = 'social') {
    const response = markdownToRichResponse(text, {
        mode: 'quick', taskType, provider: 'local', model: 'orion-conversation', latencyMs: Date.now() - started,
    });
    return { response, text, tier: 'flash', mode: 'quick', model: 'orion-conversation', evidenceCount: 0, citations: [], retrievalStrategy: 'local_conversation' };
}

function canFallbackFromPro(error) {
    return ['AI_RATE_LIMIT', 'AI_TIMEOUT', 'AI_PROVIDER_ERROR'].includes(error?.code);
}

function effectiveTier(provider, requestedTier, result) {
    if (typeof provider?.tierForModel === 'function') return provider.tierForModel(result?.model);
    const expected = typeof provider?.modelForTier === 'function' ? provider.modelForTier(requestedTier) : null;
    return requestedTier === 'pro' && expected && result?.model && result.model !== expected ? 'flash' : requestedTier;
}

function shouldUseGoogleSearch(plan = {}) {
    if (plan.providedInputsOnly) return false;
    if (plan.needsMercolleida && !plan.needsTradeResearch && !plan.needsRabobank && !plan.needsLiveNews && !plan.needsProteinPrices) return false;
    // Se puede apagar por entorno si el despliegue no tiene habilitada la
    // facturación de Grounding. En condiciones normales se reserva para
    // investigación, noticias y análisis que requieren fuentes.
    if (String(process.env.GEMINI_WEB_GROUNDING || '').toLowerCase() === 'false') return false;
    return Boolean(plan.requiresWebResearch || plan.asksAnalysis || plan.asksNews || (plan.needsSources && !plan.needsLiveQuote));
}

function mergeGroundingEvidence(evidence = {}, grounding = null) {
    const grounded = groundingCitations(grounding);
    if (!grounded.length) return evidence;
    const knownUrls = new Set((evidence.citations || []).map(item => item?.url).filter(Boolean));
    const citations = grounded.filter(item => !knownUrls.has(item.url));
    if (!citations.length) return evidence;
    return {
        ...evidence,
        citations: [...citations, ...(evidence.citations || [])],
        sourceCodes: [...new Set(['gemini_google_search', ...(evidence.sourceCodes || [])])],
        evidenceCount: (evidence.evidenceCount || 0) + citations.length,
        retrievalStrategy: `${evidence.retrievalStrategy || 'rag'}+gemini_google_search`,
    };
}

function groundingSourcesMarkdown(citations = [], period = null) {
    const seen = new Set();
    const lines = citations.filter(item => item?.type === 'google_search_grounding' || item?.type === 'verified_issuer_document' || item?.type === 'live_market_quote' || item?.type === 'live_fx_quote' || item?.type === 'verified_trade_document' || item?.type === 'verified_protein_price' || item?.type === 'live_news' || item?.type === 'rabobank_public_research' || item?.type === 'executive_report_source' || item?.type?.startsWith('mercolleida_public_')).map(item => {
        const url = String(item.url || '').trim();
        const date = sourceDate(item.date);
        const periodLabel = period && date ? date < period.start ? ' · Antecedente' : date > period.end ? ' · Fuera del periodo' : '' : '';
        const label = String((item?.type === 'verified_trade_document' ? `${item.source} · ${item.date}` : ['verified_issuer_document', 'live_market_quote', 'live_fx_quote', 'verified_protein_price', 'live_news', 'rabobank_public_research', 'executive_report_source'].includes(item?.type) || item?.type?.startsWith('mercolleida_public_') ? `${item.source} · ${item.title}${item.date ? ` · ${item.date}` : ''}` : item.source || item.title || 'Fuente web') + periodLabel)
            .replaceAll('[', ' ').replaceAll(']', ' ').replace(/[\r\n]+/g, ' ').trim();
        if (!/^https?:\/\//i.test(url) || !label || seen.has(url)) return null;
        seen.add(url);
        return `- [${label}](${url.replace(/[<>"()\s]/g, character => encodeURIComponent(character))})`;
    }).filter(Boolean);
    return lines.length ? `### Fuentes de investigación web\n\n${lines.join('\n')}` : '';
}

function attachEvidence(response, evidence, plan = {}) {
    let resolvedChartStatus = evidence.chartStatus || 'not_requested';
    if (evidence.chartRequested && evidence.chartStatus !== 'user_supplied') {
        const verifiedCharts = evidence.charts || (evidence.chart ? [evidence.chart] : []);
        const hasLlmChart = response.blocks.some(block => block.type === 'chart');
        // Una gráfica del motor OLS o de pronóstico/proteínas verificado no es
        // una sugerencia narrativa: se calculó con series fechadas.
        const hasStatisticalChart = (response.meta?.statisticalModel?.available === true || response.meta?.verifiedServerChart === true) && hasLlmChart;
        
        if (verifiedCharts.length) {
            // RAG sustituye una gráfica narrativa no verificable. Si ya hay
            // una regresión OLS calculada, se conserva como visual principal y
            // las series verificadas se agregan como complemento.
            if (!hasStatisticalChart) {
                response.blocks = response.blocks.filter(block => block.type !== 'chart');
                if (response.markdown) {
                    response.markdown = response.markdown.replace(/```chart\s*\n[\s\S]*?```/gi, '').trim();
                }
            }
            for (const spec of verifiedCharts) response.blocks.push({ type: 'chart', spec });
            if (response.markdown) {
                response.markdown += verifiedCharts.map(spec =>
                    `\n\n\`\`\`chart\n${JSON.stringify(spec)}\n\`\`\``
                ).join('');
            }
            resolvedChartStatus = 'served';
        } else if (evidence.chartStatus === 'insufficient_data' || evidence.chartStatus === 'unsupported_subject') {
            // Sin una serie adicional no se conserva una gráfica inventada por
            // el LLM. La excepción es el gráfico OLS o de pronóstico verificado.
            if (!hasStatisticalChart) {
                response.blocks = response.blocks.filter(block => block.type !== 'chart');
                if (response.markdown) response.markdown = response.markdown.replace(/```chart\s*\n[\s\S]*?```/gi, '').trim();
            }
            const content = evidence.chartStatus === 'unsupported_subject'
                ? 'No identifiqué una serie disponible relacionada con la gráfica solicitada. Indica el activo o indicador y el periodo.'
                : 'No hay suficientes observaciones verificadas para construir esa gráfica sin inventar datos.';
            if (!hasStatisticalChart) {
                response.blocks.push({ type: 'alert', severity: 'warning', title: 'Gráfica no generada', content });
                if (response.markdown) response.markdown += `\n\n> **Gráfica no generada:** ${content}`;
            }
        } else if (!hasLlmChart) {
            // Neither RAG nor LLM provided a chart, show the failure message
            const content = evidence.chartStatus === 'unsupported_subject'
                ? 'No identifiqué una serie disponible relacionada con la gráfica solicitada. Indica el activo o indicador y el periodo.'
                : 'No hay suficientes observaciones verificadas para construir esa gráfica sin inventar datos.';
            response.blocks.push({
                type: 'alert', severity: 'warning',
                title: 'Gráfica no generada', content,
            });
            if (response.markdown) response.markdown += `\n\n> **Gráfica no generada:** ${content}`;
        }
    }
    response.meta = response.meta || {};
    const chartBlockedByStatus = evidence.chartRequested && ['insufficient_data', 'unsupported_subject'].includes(evidence.chartStatus);
    if (!chartBlockedByStatus && !response.blocks.some(block => block?.type === 'chart')) {
        let autoChart = null;
        if (plan.needsProteinPrices && evidence.proteinPriceRecords?.length >= 2) {
            autoChart = buildProteinComparisonChart({
                records: evidence.proteinPriceRecords,
                fxRates: evidence.fxRates || null,
                plan,
                message: plan.marketQuery || plan.proteinQuery || '',
            });
        }
        const queryText = String(plan.marketQuery || plan.proteinQuery || '');
        const explicitlyRequestsMlVisual = (plan.asksDataInventory || !response.meta.forecastAnalysis)
            && /\b(?:loopus|walk-?forward|showcase|modelos?\s+ml|pron[oó]sticos?\s+ml|pron[oó]sticos?\s+activos)\b/i.test(queryText);
        if (!autoChart && explicitlyRequestsMlVisual) {
            autoChart = buildShowcaseChart({ message: queryText, plan });
        }
        if (autoChart) {
            response.blocks.push({ type: 'chart', spec: autoChart });
            if (response.markdown) response.markdown += `\n\n\`\`\`chart\n${JSON.stringify(autoChart)}\n\`\`\``;
            response.meta.verifiedServerChart = true;
            if (resolvedChartStatus === 'not_requested') resolvedChartStatus = 'served';
        }
    }
    const forecastSources = (response.meta.forecastAnalysis?.records || []).filter(record => record.cutoff && record.observations && record.sourceUrl).map(record => ({
        type: 'forecast_historical_series', source: record.source, title: `${record.name} (${record.ticker}) · ${record.cutoff}`,
        date: record.cutoff, url: record.sourceUrl,
    }));
    const seenCitations = new Set();
    const citations = [...forecastSources, ...(evidence.citations || [])]
        .filter(isEvidenceCitation)
        .filter(item => {
            const identity = JSON.stringify([
                item.type || '',
                item.url || '',
                item.date || '',
                item.title || '',
                item.source || '',
                item.id || '',
            ]);
            if (seenCitations.has(identity)) return false;
            seenCitations.add(identity);
            return true;
        })
        .slice(0, 24);
    response.meta.citations = citations;
    response.meta.retrievalStrategy = evidence.retrievalStrategy;
    response.meta.evidenceCount = citations.length;
    response.meta.chartStatus = resolvedChartStatus;
    if (evidence.toolExecution) response.meta.toolExecution = evidence.toolExecution;
    response.meta.evidenceCoverage = evidenceCoverage(plan, evidence);
    if (evidence.researchAudit) response.meta.researchAudit = evidence.researchAudit;
    if (plan.asksDecision || plan.asksAnalysis || plan.asksNews) response.meta.decisionBrief = decisionBrief({message:plan.marketQuery || '',plan,evidence,forecastAnalysis:response.meta.forecastAnalysis});
    if (evidence.rabobank) response.meta.rabobank = evidence.rabobank;
    if (evidence.proteinPrices) response.meta.proteinPrices = evidence.proteinPrices;
    const groundingSources = groundingSourcesMarkdown(citations, response.meta.evidenceCoverage.period);
    const priceSourcesInline = plan.needsProteinPrices && !plan.asksAnalysis && !plan.asksNews
        && citations.length && citations.every(item=>item.type==='verified_protein_price');
    if (groundingSources && !priceSourcesInline && !String(response.markdown || '').includes('### Fuentes de investigación web')) {
        const original = toLegacyMarkdown(response);
        response.blocks.push({ type: 'markdown', content: groundingSources });
        response.markdown = [original, groundingSources].filter(Boolean).join('\n\n');
    }
    return response;
}

function toolLabelsForSlot(slot, plan) {
    if (slot === 'forecast_analysis') return ['Loopus ML'];
    if (slot === 'statistical_analysis') return ['Estadística OLS'];
    if (slot === 'report_reader') return ['Informes ejecutivos'];
    if (slot === 'knowledge_search') return ['Base de conocimiento'];
    if (slot === 'market_research') {
        const labels = [];
        const hasMx = Boolean(plan?.mexicoStates?.length || plan?.proteinProfile?.countries?.includes('MX'));
        if (plan?.needsProteinPrices && hasMx) labels.push('SNIIM México');
        if (plan?.needsProteinPrices && (!hasMx || plan?.proteinProfile?.global || (plan?.proteinProfile?.countries?.length || 0) > 1)) {
            labels.push('USDA / Proteínas');
        }
        if (plan?.needsLiveQuote) labels.push('Mercados en vivo');
        if (plan?.needsLiveNews) labels.push('Noticias del sector');
        if (plan?.needsRabobank || plan?.needsMercolleida || plan?.needsTradeResearch) labels.push('Comercio e investigación');
        if (plan?.needsIssuerResearch && !labels.length) labels.push('Fuentes oficiales');
        return labels.length ? labels : ['Mercado en vivo'];
    }
    if (slot === 'marranas_proteins_ml') return ['ORION ML Proteínas'];
    if (slot === 'data_observatory') return ['Observatorio de Datos'];
    return [];
}

function describeToolPlan(plan, retrievalQuery = '') {
    const tools = [];
    const seen = new Set();
    const pushAll = (list) => list.forEach((item) => {
        if (item && !seen.has(item)) { seen.add(item); tools.push(item); }
    });
    const hasMarket = Boolean(plan?.needsIssuerResearch || plan?.needsProteinPrices || plan?.needsRabobank || plan?.needsTradeResearch || plan?.needsMercolleida || plan?.needsLiveQuote || plan?.needsLiveNews);
    if (hasMarket) pushAll(toolLabelsForSlot('market_research', plan));
    if (plan?.asksForecast) pushAll(toolLabelsForSlot('forecast_analysis', plan));
    if (plan?.needsVallProteinasML || plan?.needsMarranasML || plan?.asksExecutiveBrief) pushAll(toolLabelsForSlot('marranas_proteins_ml', plan));
    if (wantsStatisticalAnalysis(retrievalQuery)) pushAll(toolLabelsForSlot('statistical_analysis', plan));
    if (plan?.needsExecutiveReport) pushAll(toolLabelsForSlot('report_reader', plan));
    if (!plan?.providedInputsOnly && !plan?.needsTradeResearch && !plan?.explicitRabobank && !tools.length) {
        pushAll(toolLabelsForSlot('knowledge_search', plan));
    }
    const detail = tools.length
        ? `Consultando ${tools.slice(0, 4).join(', ')}…`
        : 'Verificando contexto y datos disponibles…';
    return { tools: tools.slice(0, 5), completedTools: [], detail };
}

function describeCompletedEvidence(execution, plan, retrievalQuery = '') {
    const planned = describeToolPlan(plan, retrievalQuery);
    const traceTools = Array.isArray(execution?.tools) ? execution.tools : [];
    const completed = [];
    const failed = [];
    const seen = new Set();
    const seenFailed = new Set();
    traceTools.forEach((entry) => {
        const slot = entry?.tool || entry?.name;
        if (!slot) return;
        if (entry?.status === 'completed') {
            toolLabelsForSlot(slot, plan).forEach((label) => {
                if (!seen.has(label)) { seen.add(label); completed.push(label); }
            });
        } else if (entry?.status && entry.status !== 'pending') {
            toolLabelsForSlot(slot, plan).forEach((label) => {
                if (!seenFailed.has(label)) { seenFailed.add(label); failed.push(label); }
            });
        }
    });
    const activeList = planned.tools.length ? planned.tools : completed;
    const completedList = traceTools.length ? completed.slice(0, 5) : activeList.slice(0, 5);
    const summaryList = (completedList.length ? completedList : activeList).slice(0, 4);
    const partialNote = failed.length ? ` (sin respuesta de ${failed.slice(0, 2).join(', ')})` : '';
    return {
        tools: activeList.slice(0, 5),
        completedTools: completedList,
        ...(failed.length ? { failedTools: failed.slice(0, 5) } : {}),
        detail: summaryList.length
            ? `Evidencia lista (${summaryList.join(', ')})${partialNote} · redactando respuesta…`
            : 'Ordenando hallazgos, riesgos y próximos pasos antes de responder.',
    };
}

class AIOrchestrator {
    constructor({ provider = new GeminiProvider(), tools = new ToolRegistry(), retriever = ragRetriever, statisticsBuilder = buildStatisticalModel, liveDataGrounder = groundLiveData, forecastBuilder = buildForecastAnalysis, priceArchive = liveDataGrounder === groundLiveData ? physicalPriceArchive : null, reportReader = new ReportReaderAgent({ provider }) } = {}) {
        this.provider = provider;
        this.tools = tools;
        this.reportReader = reportReader;
        this.tools.register({ name:'commercial_margin', description:'Calcula el margen de un lote con condiciones explícitas en una sola moneda.',
            inputSchema:{ type:'object', properties:{ purchasedKg:{type:'number'}, buyPricePerKg:{type:'number'}, sellPricePerKg:{type:'number'}, shrinkFraction:{type:'number'}, currency:{type:'string'} },
                required:['purchasedKg','buyPricePerKg','sellPricePerKg','shrinkFraction','currency'] }, execute:calculateMargin });
        this.tools.register({ name: 'report_reader', description: 'Lee un informe ejecutivo publicado (finanzas, mercados o méxico) y extrae su corte verificado.',
            inputSchema: { type: 'object', properties: { collection: { type: 'string' }, key: { type: 'string' }, question: { type: 'string' } } },
            execute: input => this.reportReader.read(input) });
        this.retriever = retriever;
        this.statisticsBuilder = statisticsBuilder;
        this.liveDataGrounder = liveDataGrounder;
        this.forecastBuilder = forecastBuilder;
        this.priceArchive = priceArchive;
        this.evidenceCache = new Map();
    }
    isConfigured() { return this.provider.isConfigured(); }

    async collectEvidence({ plan, retrievalQuery, userKeyHash, directConversion, signal, onToolComplete = null }) {
        const budget = evidenceBudget(plan);
        const handlers = {};
        let marketWork;
        const marketResearchEnabled = Boolean(plan.needsIssuerResearch || plan.needsProteinPrices || plan.needsRabobank || plan.needsTradeResearch || plan.needsMercolleida || plan.needsLiveQuote || plan.needsLiveNews);
        if (!plan.providedInputsOnly && !plan.needsTradeResearch && !plan.explicitRabobank) {
            handlers.knowledge_search = ({ signal: toolSignal } = {}) => {
                if (toolSignal?.aborted || signal?.aborted) return null;
                if (plan.needsLiveNews && marketResearchEnabled) {
                    return this.retriever.retrieve(retrievalQuery, userKeyHash, { includeLiveNews: false });
                }
                return this.retriever.retrieve(retrievalQuery, userKeyHash);
            };
        }
        if (marketResearchEnabled) {
            handlers.market_research = ({ signal: toolSignal } = {}) => {
                const sharedWork = (marketWork ||= Promise.resolve(this.liveDataGrounder(plan, retrievalQuery, { signal })).then(async data => {
                    if (data?.proteinPriceRecords?.length && this.priceArchive) {
                        try { data.proteinHistory = { status: 'saved', series: await this.priceArchive.observe(data.proteinPriceRecords) }; }
                        catch { data.proteinHistory = { status: 'unavailable' }; }
                    }
                    return data;
                }));
                if (!toolSignal) return sharedWork;
                if (toolSignal.aborted) return Promise.reject(Object.assign(new Error('Consulta cancelada.'), { code: 'MCP_CANCELLED' }));
                return new Promise((resolve, reject) => {
                    const onAbort = () => reject(Object.assign(new Error('Consulta cancelada.'), { code: 'MCP_CANCELLED' }));
                    toolSignal.addEventListener('abort', onAbort, { once: true });
                    sharedWork.then(
                        value => { toolSignal.removeEventListener('abort', onAbort); resolve(value); },
                        err => { toolSignal.removeEventListener('abort', onAbort); reject(err); },
                    );
                });
            };
        }
        if (wantsStatisticalAnalysis(retrievalQuery)) handlers.statistical_analysis = ({ signal }) => this.statisticsBuilder(retrievalQuery, { signal });
        if (plan.asksForecast) handlers.forecast_analysis = async ({ signal }) => {
            if (plan.proteinProfile?.products?.length && !plan.proteinProfile.futures) await handlers.market_research?.({signal}).catch(()=>null);
            return this.forecastBuilder(plan, { signal });
        };
        if (plan.needsExecutiveReport && this.reportReader) {
            handlers.report_reader = ({ signal }) => this.reportReader.forQuery({ message: retrievalQuery, signal });
        }
        if (plan.needsVallProteinasML || plan.needsMarranasML || plan.asksExecutiveBrief || /\b(?:margen|atribucion|backtest|cobertura de compra|observatorio|frescura de fuentes|calidad de datos)\b/i.test(retrievalQuery.normalize('NFD').replace(/[\u0300-\u036f]/g, ''))) {
            handlers.marranas_proteins_ml = async () => {
                const engine = require('../ml/protein-ml-engine');
                const { buildLivestockMarginReport } = require('../services/livestock-margin-engine');
                const { buildDataObservatory } = require('../services/data-observatory-service');
                const snapshot = engine.loadCachedProteinML?.() || null;
                const margins = buildLivestockMarginReport({ proteinArtifact: snapshot });
                const obs = buildDataObservatory({ proteinArtifact: snapshot });
                const lines = [];
                if (margins?.inputs) {
                    const inp = margins.inputs;
                    const soyLabel = inp.soymealUsdTon ? 'Pasta de soya (CBOT ZM=F)' : 'Soya grano (CBOT ZS=F)';
                    lines.push('[MÁRGENES PECUARIOS NETOS, ATRIBUCIÓN 30D, BACKTESTING 64S Y PARIDAD · VALLNEWS]');
                    lines.push(`Insumos de referencia vigentes: USD/MXN ${inp.usdMxn ?? '—'} · Maíz $${inp.cornUsdTon ?? '—'} USD/t · ${soyLabel} $${inp.soyUsdTon ?? '—'} USD/t · Base física/flete +$${inp.grainBasisUsdTon ?? 38} USD/t · TIIE ref. ${inp.annualFinancingRatePct ?? 10}% anual.`);
                    for (const sp of Object.values(margins.bySpecies || {})) {
                        const arb = sp.arbitrage
                            ? ` | Paridad ${sp.arbitrage.originCountry} puesta $${sp.arbitrage.landedMxnKg} MXN/kg (${sp.arbitrage.spreadPct > 0 ? '+' : ''}${sp.arbitrage.spreadPct}%, ${sp.arbitrage.signal})`
                            : '';
                        const feedMeta = sp.feedCostPerKgMeatMxn != null
                            ? ` · alimento $${sp.feedCostPerKgMeatMxn} MXN/kg · financ. TIIE $${sp.financingCostPerKgMeatMxn ?? '—'} MXN/kg · margen neto $${sp.netMarginAfterFinancingMxnKg ?? '—'} MXN/kg (${sp.netMarginAfterFinancingPct ?? '—'}%)`
                            : '';
                        const attrMeta = sp.attribution
                            ? ` | Atribución 30d: ${sp.attribution.summary} (Precio MX ${sp.attribution.mxPriceEffectMxnKg >= 0 ? '+' : ''}${sp.attribution.mxPriceEffectMxnKg}, Granos ${sp.attribution.grainEffectMxnKg >= 0 ? '+' : ''}${sp.attribution.grainEffectMxnKg}, FX ${sp.attribution.fxEffectMxnKg >= 0 ? '+' : ''}${sp.attribution.fxEffectMxnKg} MXN/kg)`
                            : '';
                        const btMeta = sp.backtest
                            ? ` | Backtest ${sp.backtest.weeksEvaluated}s: spot $${sp.backtest.spotAvgMxnKg} vs guiado $${sp.backtest.guidedAvgMxnKg} MXN/kg (${sp.backtest.savingsMxnKg >= 0 ? '+' : ''}$${sp.backtest.savingsMxnKg} MXN/kg, ${sp.backtest.savingsPct >= 0 ? '+' : ''}${sp.backtest.savingsPct}%)`
                            : '';
                        lines.push(`- ${sp.label}: SNIIM MX $${sp.mexicoPriceMxnKg ?? '—'} MXN/kg${feedMeta}${arb}${attrMeta}${btMeta}${sp.playbook?.label ? ` · Postura: ${sp.playbook.label}` : ''}.`);
                    }
                }
                if (obs?.available) {
                    const freshProviders = (obs.providers || []).filter(p => p.status === 'fresh').map(p => `${p.name} (${p.latestDate})`).slice(0, 6);
                    lines.push(`[OBSERVATORIO DE DATOS VALLNEWS] ${obs.totals.totalSeries} series (${obs.totals.totalObservations} obs) · ${obs.totals.exogenousDriverCount} drivers exógenos (${obs.totals.exogenousObservations} obs) · ${obs.totals.countriesCovered} países · ${obs.totals.mexicoStatesCovered} estados MX · Conformal P80 ${obs.quality.avgConformal80CoveragePct ?? '—'}%. Fuentes al día: ${freshProviders.join(', ')}.`);
                }
                if (snapshot?.stats) {
                    lines.push(`Modelo ML proteínas (${snapshot.version || 'orion-protein-ml'}): ${snapshot.stats.activeModels || 0} modelos activos de ${snapshot.stats.totalSeriesEvaluated || 0} series · WF promedio ${snapshot.stats.avgWalkForwardDirectionalAccuracyPct ?? '—'}% · mejora MAE ${snapshot.stats.avgMaeImprovementPct ?? '—'}%.`);
                }
                const activeProteinSignals = (snapshot?.forecasts || [])
                    .filter(item => !item?.abstained && (item.horizons || []).some(h => h.eligible))
                    .flatMap(item => item.horizons.filter(h => h.eligible).slice(0, 1).map(h => ({
                        label: item.label || item.symbol,
                        symbol: item.symbol,
                        region: item.region,
                        unit: item.unit,
                        code: h.code,
                        targetDate: h.targetDate || h.targetAt,
                        projectedValue: h.projectedValue,
                        changePct: h.expectedChangePct,
                        probUpPct: h.probUpPct,
                        maeImp: Number(h.validation?.maeImprovementPct) || 0,
                    })))
                    .sort((a, b) => b.maeImp - a.maeImp)
                    .slice(0, 6);
                if (activeProteinSignals.length) {
                    lines.push('Principales señales ML proteínas validadas (walk-forward sin fuga; no sustituyen plazas sin cobertura):');
                    for (const sig of activeProteinSignals) {
                        lines.push(`- ${sig.label} (${sig.symbol}, ${sig.region}, ${sig.code} -> ${sig.targetDate}): objetivo ${sig.projectedValue} ${sig.unit} (${sig.changePct >= 0 ? '+' : ''}${sig.changePct}%, prob. alza ${sig.probUpPct}%, MAE +${sig.maeImp.toFixed(1)}%).`);
                    }
                }
                if (plan.asksExecutiveBrief) {
                    try {
                        const { loadCachedPredictiveShowcase } = require('../ml/predictive-showcase');
                        const showcase = loadCachedPredictiveShowcase();
                        const topMacro = (showcase?.assets || [])
                            .flatMap(a => (a.horizons || []).filter(h => h.eligible && h.forecast).slice(0, 1).map(h => ({
                                symbol: a.symbol, label: a.label, unit: a.unit, interval: a.interval,
                                h: h.horizon, target: h.targetDate || h.forecast.targetDate,
                                value: h.forecast.value, changePct: h.forecast.changePct,
                                imp: Number(h.evaluation?.improvementPct) || 0,
                            })))
                            .sort((a, b) => b.imp - a.imp)
                            .slice(0, 5);
                        if (topMacro.length) {
                            lines.push('Señales ML macro/commodities vigentes (Showcase walk-forward):');
                            for (const m of topMacro) {
                                lines.push(`- ${m.label} (${m.symbol}, h=${m.h} ${m.interval} -> ${m.target}): ${m.value} ${m.unit} (${m.changePct >= 0 ? '+' : ''}${m.changePct}%, MAE +${m.imp.toFixed(1)}%).`);
                            }
                        }
                        const anomalies = (showcase?.unsupervisedDiagnostics?.anomalies || []).slice(0, 3);
                        if (anomalies.length) {
                            lines.push('Anomalías estadísticas activas:');
                            for (const an of anomalies) lines.push(`- ${an.detail || an.metric}`);
                        }
                    } catch { /* showcase opcional */ }
                }
                return {
                    available: Boolean(snapshot || margins?.inputs),
                    modelVersion: snapshot?.version || snapshot?.modelVersion || 'orion-protein-ml',
                    generatedAt: snapshot?.generatedAt || null,
                    stats: snapshot?.stats || {},
                    seriesCount: Array.isArray(snapshot?.forecasts) ? snapshot.forecasts.length : 0,
                    context: lines.join('\n'),
                };
            };
        }
        const fallbackForecast = plan.asksForecast ? { requested: true, available: false, records: [], reason: 'No se completó la validación numérica durante esta consulta.' } : null;
        const fallbackReportDigest = { available: false, context: '', citations: [], sourceCodes: [], strategy: 'report_reader_skipped_v1', reports: [] };
        const fallbacks = [emptyEvidence(), directConversion, emptyLiveData(), null, fallbackForecast, fallbackReportDigest, null];
        const names = ['knowledge_search', null, 'market_research', 'statistical_analysis', 'forecast_analysis', 'report_reader', 'marranas_proteins_ml'];
        if (!Object.keys(handlers).length) return { values: fallbacks, execution: { protocol: 'mcp', status: 'not_needed', tools: [] } };
        let session;
        try {
            signal?.throwIfAborted();
            session = await createOrionMcpSession(handlers, { signal, timeoutMs: budget });
            const values = await Promise.all(names.map(async (name, index) => {
                if (!name || !handlers[name]) return fallbacks[index];
                const settled = await settleWithin(session.call(name), fallbacks[index], name === 'knowledge_search' && plan.needsRabobank ? Math.min(budget, 2600) : budget + 250, name);
                onToolComplete?.(name);
                return settled;
            }));
            signal?.throwIfAborted();
            return { values, execution: { protocol: 'mcp', protocolVersion: session.protocolVersion, status: session.trace.every(tool => tool.status === 'completed') ? 'completed' : 'partial', tools: session.trace } };
        } catch (error) {
            signal?.throwIfAborted();
            console.warn('[Orchestrator] Conexión MCP no disponible:', error.code || error.name);
            return { values: fallbacks, execution: { protocol: 'mcp', status: 'unavailable', tools: session?.trace || [] } };
        } finally { await session?.close().catch(() => {}); }
    }

    async businessTurn(input, method) {
        const started = Date.now();
        const prepared = prepareBusinessConversation(input);
        const request = { ...input, message:prepared.message, history:prepared.history, context:prepared.context };
        const hasAttachments = Array.isArray(input.attachments) && input.attachments.length > 0;
        const plan = planQuery(request);
        const allowed = domainDecision(request).allowed;
        const previous=prepared.previousCommercialInputs;
        const changed=previous && Object.keys(prepared.commercialInputs).some(key=>!['currencySource'].includes(key) && prepared.commercialInputs[key]!==previous[key]);
        const variableUpdate=changed && /\d/.test(input.message) && calculateMargin(previous).available;
        let result,verifiedCalculation;
        const scenarios=!hasAttachments ? scenarioRequest(input.message) : { requested: false };
        const selection=!hasAttachments ? selectScenario(input.message,prepared.conversationMemory?.scenarios) : null;
        const market=prepared.conversationMemory?.market;
        const fx=!hasAttachments ? fxScenarioRequest(input.message,market) : null;
        if(allowed && selection && market?.fxScenarios){
            const chosen=sanitizeFxScenarios({...market.fxScenarios,selected:selection.number});
            if(selection.number>market.fxScenarios.rates.length)result=localReplyResult('Ese escenario no está en la tabla. ¿Qué número quieres usar?',started,'scenario_clarification');
            else{market.fxScenarios=chosen;result=localReplyResult(fxScenarioReply(chosen),started,'fx_scenarios');result.response.meta.fxScenarios=chosen;}
        }else if(allowed && fx){
            result=localReplyResult(fx.error || fxScenarioReply(fx.scenario),started,'fx_scenarios');
            if(fx.scenario){result.response.meta.fxScenarios=fx.scenario;if(market)market.fxScenarios=fx.scenario;}
        }else if(allowed && selection && prepared.conversationMemory?.scenarios?.length){
            if(!selection.option)result=localReplyResult('Ese escenario no está en la tabla. ¿Qué número de escenario quieres usar?',started,'scenario_clarification');
            else{
                const chosen={...prepared.commercialInputs,...selection.option.patch};
                if(Object.hasOwn(selection.option.patch,'freightPerKg'))delete chosen.freight;if(Object.hasOwn(selection.option.patch,'freight'))delete chosen.freightPerKg;
                const calculation=calculateMargin(chosen);result=localReplyResult(commercialReply(calculation,responseLength(input.message)),started,'commercial_calculation');
                result.response.meta.calculation=calculation;if(calculation.available){prepared.conversationMemory.inputs=chosen;prepared.conversationMemory.scenarios=[];}
            }
        }else if(allowed && scenarios.requested && (!prepared.conversationMemory?.market || prepared.conversationMemory.profile.products.length || Object.hasOwn(prepared.commercialInputs,'buyPricePerKg'))){
            const comparison=calculateScenarios(scenarios,prepared.commercialInputs);
            result=localReplyResult(scenarioReply(comparison),started,'commercial_scenarios');result.response.meta.scenarioComparison=comparison;
            if(comparison.available && prepared.conversationMemory){
                const restored={...prepared.commercialInputs};for(const dimension of scenarios.dimensions){const fields=dimension.field.startsWith('freight')?['freight','freightPerKg']:[dimension.field];for(const field of fields){if(previous && Object.hasOwn(previous,field))restored[field]=previous[field];else delete restored[field];}}
                prepared.conversationMemory.inputs=restored;prepared.conversationMemory.scenarios=comparison.options;
            }
        }else if (!hasAttachments && allowed && plan.locationClarification) {
            const city = plan.locationClarification;
            const text = `¿Te refieres a ${city.name} en ${city.alternatives.join(', o en ')}? Necesito confirmar el país para consultar el mercado correcto.`;
            result = localReplyResult(text, started);
            result.response.meta.taskType = 'location_clarification';
            if (prepared.conversationMemory) prepared.conversationMemory.pendingLocation = city.name;
        } else if (!hasAttachments && allowed && (wantsCommercialCalculation(input.message) || variableUpdate) && !plan.asksForecast && !plan.asksNews && !plan.needsTradeResearch && !plan.explicitRabobank
            && (Object.keys(prepared.commercialInputs).some(key=>['purchasedKg','buyPricePerKg','sellPricePerKg','shrinkFraction','freight','freightPerKg','insurance','duties','otherCosts'].includes(key)) || !prepared.conversationMemory?.market && /\b(?:mi margen|calcula|recalcula)\b/i.test(input.message))) {
            const session = await createOrionMcpSession({ commercial_margin: () => this.tools.execute('commercial_margin', prepared.commercialInputs) }, { signal: input.signal, timeoutMs: 1500 });
            let calculation;
            try { calculation = await session.call('commercial_margin'); } finally { await session.close().catch(() => {}); }
            verifiedCalculation=calculation;
            const asksExplanation=/\b(?:por que|explica|riesgos?|recomienda\w*|compara|alternativas?|escenarios?)\b/i.test(input.message.normalize('NFD').replace(/\p{Diacritic}/gu,''));
            if(calculation.available && asksExplanation){
                request.context += '\n\n[CÁLCULO COMERCIAL VERIFICADO POR EL SERVIDOR]\n'+JSON.stringify(calculation)+'\nConserva estos resultados y sus unidades. '+(calculation.perKgBasis?'Los importes están normalizados por unidad: no hay un volumen ni utilidad total del lote. ':'')+'Responde también las explicaciones o preguntas adicionales del turno. Son supuestos del ejercicio, no datos de mercado; los gastos excluidos siguen pendientes.';
            }else{
                result = localReplyResult(commercialReply(calculation,{...responseLength(input.message),previous:previous ? calculateMargin(previous) : null}),started);
                result.response.meta.taskType = 'commercial_calculation';
                result.response.meta.calculation = calculation;
                result.response.meta.toolExecution = { protocol: 'mcp', status: 'completed', tools: session.trace };
            }
        }
        if (result) {
            input.onText?.(result.text,result.text);
            result.queryId = await this.recordAudit({userKeyHash:input.userKeyHash,message:input.message,intent:result.response.meta.taskType,
                domainAllowed:true,retrievalStrategy:result.retrievalStrategy,evidenceCount:0,sourceCodes:[],model:result.model,responseText:result.text,latencyMs:Date.now()-started},[],result.text);
        }
        else result = await this[method](request);
        if(verifiedCalculation)result.response.meta.calculation=verifiedCalculation;
        result.response.meta.conversationMemory = prepared.conversationMemory;
        return result;
    }
    async stream(input) { return this.businessTurn(input,'streamInternal'); }
    async generateStructured(input) { return this.businessTurn(input,'generateStructuredInternal'); }

    async recordAudit(payload, records, text) {
        try {
            const queryId = await this.retriever.recordQuery(payload);
            await this.retriever.recordEvidence(queryId, records, text);
            return queryId;
        } catch {
            console.warn('[Orchestrator] La respuesta está lista, pero no se pudo guardar su auditoría.');
            return null;
        }
    }

    async validateTradeAnswer({ built, plan, evidence, result, tier, attachments, tools }) {
        let check = guardTradeResearch(plan, evidence, result.text);
        let revisionAttempted = false;
        if (check.needsRevision) {
            revisionAttempted = true;
            try {
                const revised = await this.generateWithFallback({ ...built, json: false, attachments, tools,
                    prompt: built.prompt + '\n\n[REVISIÓN OBLIGATORIA DE LA RESPUESTA]\nLa apertura del borrador negó nuevos acuerdos a pesar de documentos oficiales verificados en el contexto. Reescribe la respuesta desde esos anuncios, respetando el alcance general o sectorial solicitado y el periodo. No confundas acuerdos con tratados estructurales. Explica fecha, medida, alcance y estado de aplicación; no inventes cifras. Cita los documentos específicos.',
                }, tier);
                result = revised.result;
                tier = revised.tier;
                evidence = scopeTradeEvidence(plan, mergeGroundingEvidence(evidence, result.grounding));
                check = guardTradeResearch(plan, evidence, result.text);
            } catch (error) {
                console.warn('[Orchestrator] No se pudo revisar la respuesta comercial:', error.code || error.name);
            }
        }
        result = { ...result, text: check.text };
        let research = auditResearchAnswer(plan,evidence,result.text);
        if (research.needed && !revisionAttempted) {
            try {
                const compactLedger = JSON.stringify(research.ledger);
                const revised = await this.provider.generate({
                    ...built, tier, json:false, attachments, tools:null, timeoutMs:14000, maxOutputTokens:2048,
                    prompt: `${built.prompt.slice(0, 12000)}\n\n[CORRECCIÓN DE RESPALDO OBLIGATORIA]\nUsa EXCLUSIVAMENTE este registro verificado: ${compactLedger}\nProblemas detectados en tu borrador: ${research.issues.join(', ')}.\nReglas: 1) Cada párrafo, viñeta o fila de tabla con hechos/cifras DEBE incluir la fecha exacta YYYY-MM-DD y el enlace [Título](url) en esa misma línea. 2) Elimina cualquier cifra o fecha que no aparezca literalmente en "text" o "date" del registro. 3) Conserva los documentos con inPeriod:false marcados como "Antecedente".\nBorrador previo (solo texto a corregir): ${JSON.stringify(String(result.text).slice(0, 8000))}`,
                });
                check=guardTradeResearch(plan,evidence,revised.text);
                result={...revised,text:check.text};
                tier=effectiveTier(this.provider,tier,revised);
                research = auditResearchAnswer(plan,evidence,result.text);
            } catch (error) { built.signal?.throwIfAborted(); console.warn('[Orchestrator] Revisión de respaldo no completada:',error.code || error.name); }
        }
        if (research.ledger.records.length) evidence.researchAudit={ checkedClaims:research.checkedClaims || 0, documents:research.ledger.records.length,
            issues:research.issues, fallbackUsed:research.needed, check:'dated_reference_and_excerpt_provenance', semanticTruthCertified:false };
        if (research.needed) result={...result,text:verifiedResearchFallback(research.ledger)};
        return { result, evidence, tier, check };
    }

    // Four thousand tokens suffice for short replies. Researched comparisons
    // can reserve eight thousand, including Gemini's reasoning, to finish all
    // requested products. Server-side ceilings also apply after fallback.
    outputBudget(tier, requested = null) {
        const ceiling = tier === 'pro' ? 12288 : 8192;
        const candidate = Number(requested);
        return Number.isFinite(candidate) && candidate > 0 ? Math.min(Math.round(candidate), ceiling) : tier === 'pro' ? ceiling : 4096;
    }

    async generateWithFallback(request, tier) {
        try {
            const result = await this.provider.generate({ ...request, tier, maxOutputTokens: this.outputBudget(tier, request.maxOutputTokens) });
            return { result, tier: effectiveTier(this.provider, tier, result) };
        } catch (error) {
            if (error.cancelled || request.signal?.aborted || !canFallbackFromPro(error)) throw error;
            if (tier === 'pro' && this.provider.name !== 'gemini') {
                console.warn('[Orchestrator] Gemini Pro no disponible; se usa Flash como respaldo:', error.code);
                return { result: await this.provider.generate({ ...request, tier: 'flash', maxOutputTokens: this.outputBudget('flash', request.maxOutputTokens) }), tier: 'flash' };
            }
            if (Array.isArray(request.tools) && request.tools.length) {
                console.warn('[Orchestrator] Búsqueda web de Gemini agotó plazo; se responde con evidencia local verificada:', error.code);
                const fallbackResult = await this.provider.generate({ ...request, tools: null, tier: 'flash', modelProfile: 'nebula', maxOutputTokens: this.outputBudget('flash', request.maxOutputTokens) });
                return { result: { ...fallbackResult, modelFallback: true }, tier: 'flash' };
            }
            throw error;
        }
    }

    async streamWithFallback(request, tier, onText) {
        let emitted = false;
        const allowFallbackBeforeDelivery = !onText;
        const trackedOnText = (part, full) => {
            if (onText) {
                emitted = true;
                onText(part, full);
            }
        };
        try {
            const result = await this.provider.stream({ ...request, tier, maxOutputTokens: this.outputBudget(tier, request.maxOutputTokens), onText: trackedOnText, allowFallbackBeforeDelivery });
            return { result, tier: effectiveTier(this.provider, tier, result) };
        } catch (error) {
            // No cambiamos de modelo tras haber comenzado a transmitir: evitaría
            // repetir texto. Antes del primer fragmento, Flash conserva el chat
            // disponible cuando Pro alcanza cuota o presenta una falla temporal.
            if (emitted || error.cancelled || request.signal?.aborted || !canFallbackFromPro(error)) throw error;
            if (tier === 'pro' && this.provider.name !== 'gemini') {
                console.warn('[Orchestrator] Gemini Pro no inició; se usa Flash como respaldo:', error.code);
                return { result: await this.provider.stream({ ...request, tier: 'flash', maxOutputTokens: this.outputBudget('flash', request.maxOutputTokens), onText: trackedOnText, allowFallbackBeforeDelivery }), tier: 'flash' };
            }
            if (Array.isArray(request.tools) && request.tools.length) {
                console.warn('[Orchestrator] Streaming con búsqueda web agotó plazo; se usa respaldo rápido con evidencia local:', error.code);
                const fallbackResult = await this.provider.stream({ ...request, tools: null, tier: 'flash', modelProfile: 'nebula', maxOutputTokens: this.outputBudget('flash', request.maxOutputTokens), onText: trackedOnText, allowFallbackBeforeDelivery });
                return { result: { ...fallbackResult, modelFallback: true }, tier: 'flash' };
            }
            throw error;
        }
    }
    async enforceReportMinimum(built, result, tier) {
        if (built.taskType !== 'document' || built.responseLength?.explicit) return { result, tier, warnings: [] };
        let best = { result, tier };
        let bestWords = countVisibleWords(result.text);
        if (bestWords >= REPORT_MIN_WORDS) return { ...best, warnings: [] };

        for (let attempt = 1; attempt <= 3; attempt += 1) {
            const instruction = `\n\n[CONTROL FINAL DE EXTENSIÓN · INTENTO ${attempt} DE 3]\nEl mejor borrador disponible tiene aproximadamente ${bestWords} palabras y no cumple el mínimo obligatorio de ${REPORT_MIN_WORDS}. Reescribe el informe completo, no agregues un apéndice aislado. Conserva sólo afirmaciones respaldadas, responde al encargo concreto y entrega entre 1,200 y 1,800 palabras. Amplía con metodología, mecanismos, evidencia, escenarios, riesgos, recomendaciones y limitaciones sin repetir frases ni inventar datos. Antes de terminar, cuenta internamente el contenido y asegúrate de superar ${REPORT_MIN_WORDS} palabras visibles.\n\n[BORRADOR A MEJORAR]\n${best.result.text}`;
            try {
                const repaired = await this.generateWithFallback({
                    prompt: built.prompt + instruction,
                    systemInstruction: built.systemInstruction,
                    modelProfile: built.modelProfile,
                    signal: built.signal,
                    json: false,
                    attachments: [],
                    maxOutputTokens: 16384,
                }, best.tier);
                const repairedWords = countVisibleWords(repaired.result.text);
                if (repairedWords > bestWords) {
                    best = repaired;
                    bestWords = repairedWords;
                }
                if (bestWords >= REPORT_MIN_WORDS) return { ...best, warnings: [] };
            } catch (error) {
                if(built.signal?.aborted) throw error;
                console.warn(`[Orchestrator] No se pudo ampliar el informe en el intento ${attempt}:`, error.code || error.message);
            }
        }

        return { ...best, warnings: [`El proveedor no logró alcanzar el mínimo después de tres revisiones (${bestWords}/${REPORT_MIN_WORDS} palabras). Se entrega el borrador más completo disponible sin inventar contenido.`] };
    }

    async prepareEvidenceContext({ message, history, context, plan, retrievalQuery, userKeyHash, directConversion, signal, onToolComplete = null }) {
        const canCacheEvidence = process.env.NODE_ENV !== 'test'
            && (!Array.isArray(history) || history.length === 0)
            && !String(context || '').trim()
            && !directConversion
            && !signal?.aborted;
        const cacheKey = canCacheEvidence
            ? `${userKeyHash || 'public'}|${String(retrievalQuery || message || '').trim().toLowerCase().slice(0, 240)}|${plan?.mode || ''}|${plan?.intent || ''}`
            : null;
        if (cacheKey && this.evidenceCache.has(cacheKey)) {
            const cached = this.evidenceCache.get(cacheKey);
            if (Date.now() - cached.ts < 5 * 60 * 1000) {
                return { ...cached.value, execution: { ...(cached.value.execution || {}), cacheHit: true } };
            }
            this.evidenceCache.delete(cacheKey);
        }
        const fewShotPromise = getDynamicFewShotContext({ message: retrievalQuery || message, plan }).catch(() => '');
        const { values: [baseEvidence, conversion, liveData, statisticalModel, forecastAnalysis, reportEvidence, proteinMl], execution } = await this.collectEvidence({
            plan, retrievalQuery, userKeyHash, directConversion, signal,
            ...(onToolComplete ? { onToolComplete } : {}),
        });
        const evidence = scopeTradeEvidence(plan, mergeStatisticalEvidence(mergeEvidence(mergeEvidence(baseEvidence, liveData), reportEvidence), statisticalModel));
        evidence.toolExecution = execution;
        const inventorySection = (plan.needsDataInventory || plan.asksCoverageExplanation || plan.asksDataInventory || (plan.needsProteinPrices && !liveData?.proteinPrices?.available))
            ? buildDataInventoryContext({ plan, liveData, evidence })
            : '';
        const fewShotContext = await settleWithin(fewShotPromise, '', 1500, 'few_shot');
        const catalystsContext = buildCatalystsContext(message, plan, evidence.context);
        const boundedUserContext = String(context || '').trim().slice(0, 8000);
        const enrichedContext = assembleEnrichedContext({
            prioritySections: [
                planContext(plan),
                conversionContext(conversion),
                forecastAnalysis?.context,
                proteinMl?.context,
                inventorySection,
                catalystsContext,
                coverageContext(plan, evidence),
                researchInstructions(plan, evidence),
                decisionContext({ message, history, plan, evidence, forecastAnalysis }),
                boundedUserContext,
            ],
            evidenceContext: evidence.context,
            supplementalSections: [
                getChatReasoningContext({ message, plan }),
                fewShotContext,
            ],
        });
        const assembled = { evidence, conversion, liveData, statisticalModel, forecastAnalysis, reportEvidence, proteinMl, execution, enrichedContext };
        if (cacheKey && !signal?.aborted && (evidence?.chunks?.length || liveData?.context || forecastAnalysis?.context || proteinMl?.context)) {
            if (this.evidenceCache.size >= 32) {
                const oldest = this.evidenceCache.keys().next().value;
                if (oldest !== undefined) this.evidenceCache.delete(oldest);
            }
            this.evidenceCache.set(cacheKey, { ts: Date.now(), value: assembled });
        }
        return assembled;
    }

    async streamInternal({ message, history, context, mode = 'auto', tier = 'auto', modelProfile = null, onText, onStatus, attachments = [], userKeyHash = null, signal = null }) {
        const started = Date.now();
        const scope = domainDecision({ message, history, attachments });
        if (!scope.allowed) {
            const text = domainRedirectText(scope.reason);
            onText?.(text, text);
            const response = markdownToRichResponse(text, {
                mode: 'quick', taskType: 'domain_redirect', provider: 'local',
                model: 'vall-domain-guard', latencyMs: Date.now() - started,
            });
            return { response, text, tier: 'flash', mode: 'quick', model: 'vall-domain-guard' };
        }
        if (scope.reason === 'social') {
            const text = socialReply(message, history);
            onText?.(text, text);
            return localReplyResult(text, started);
        }

        // consistencia de los datos para el orquestadpr de datos para que se pueda enter erl modelo de ml para hacer aue dtos
        //los datos se puedan estructural de todos
        const plan = planQuery({ message, history, mode });
        const retrievalQuery = retrievalQuestion(message, history, scope.reason);
        const toolProgress = describeToolPlan(plan, retrievalQuery);
        onStatus?.('sources', toolProgress);
        const directConversion = await resolveCurrencyConversion(message);
        if (isSimpleCurrencyConversion(message, directConversion)) {
            const text = conversionAnswer(directConversion);
            onText?.(text, text);
            const response = markdownToRichResponse(text, {
                mode: 'quick', taskType: 'currency_conversion', provider: 'local',
                model: 'vall-fx-reference', latencyMs: Date.now() - started,
            });
            return { response, text, tier: 'flash', mode: 'quick', model: 'vall-fx-reference', evidenceCount: 1, citations: [], retrievalStrategy: 'live_fx_reference' };
        }
        const completedLabels = new Set();
        let { evidence, liveData, statisticalModel, forecastAnalysis, execution, enrichedContext } = await this.prepareEvidenceContext({
            message, history, context, plan, retrievalQuery, userKeyHash, directConversion, signal,
            onToolComplete(slot) {
                if (!toolProgress.tools.length) return;
                toolLabelsForSlot(slot, plan).forEach((label) => completedLabels.add(label));
                const remaining = toolProgress.tools.filter((label) => !completedLabels.has(label));
                if (remaining.length) {
                    onStatus?.('sources', {
                        tools: toolProgress.tools,
                        completedTools: [...completedLabels],
                        detail: `Consultando ${remaining.slice(0, 3).join(', ')}…`,
                    });
                }
            },
        });
        const searchTools = googleSearchTools(shouldUseGoogleSearch(plan));
        const built = tradeResponseInstructions(buildPrompt({ message, history, context: enrichedContext, mode, responseFormat: 'markdown', attachments, webGrounding: Boolean(searchTools), plan }), plan);
        built.modelProfile = modelProfile;
        built.signal = signal;
        const resolvedTier = tier === 'pro' || tier === 'flash'
            ? tier
            : (plan.recommendedTier === 'pro' || built.recommendedTier === 'pro' ? 'pro' : 'flash');
        onStatus?.('reasoning', describeCompletedEvidence(execution, plan, retrievalQuery));
        
        // En chat transmitido priorizamos tiempo al primer fragmento. El antiguo
        // borrador oculto hacía una generación completa extra antes de mostrar
        // una sola palabra y prácticamente duplicaba la latencia en modo Pro.
        // Los anuncios comerciales se comprueban antes de mostrar texto. Un
        // aviso al final no retira una afirmación falsa ya transmitida.
        // Los anuncios comerciales/regulatorios y afirmaciones de certeza se
        // comprueban antes de mostrar texto; el resto transmite en streaming real
        // y reconcilia la versión autoritativa en el evento final `done`.
        const buffered = process.env.ORION_STREAM_BUFFER_ALL === 'true'
            || plan.needsTradeResearch
            || plan.explicitRabobank
            || plan.needsProteinPrices
            || plan.needsLiveQuote
            || /garanti\w*|sin riesgo|certeza/i.test(message);
        const deliver = buffered ? null : onText;
        let { result, tier: usedTier } = await this.streamWithFallback({ ...built, attachments, tools: searchTools,
            maxOutputTokens: plan.asksAnalysis || plan.asksNews || plan.needsTradeResearch ? 8192 : 4096 }, resolvedTier, deliver);
        if (!result.text) throw Object.assign(new Error('El proveedor devolvió una respuesta vacía.'), { code: 'AI_EMPTY_RESPONSE', status: 502 });
        evidence = scopeTradeEvidence(plan, mergeGroundingEvidence(evidence, result.grounding));
        const validated = await this.validateTradeAnswer({ built, plan, evidence, result, tier: usedTier, attachments, tools: searchTools });
        result = validated.result;
        evidence = validated.evidence;
        usedTier = validated.tier;
        const tradeCheck = validated.check;
        const newsCheck = guardNewsCoverage(plan, result.text);
        result = { ...result, text: newsCheck.text };
        const quality = auditResponse({ text: result.text, plan, liveData, evidence });
        if (quality.priceCitations) evidence = { ...evidence, citations: quality.priceCitations, evidenceCount: quality.priceCitations.length };
        if (newsCheck.changed) quality.warnings.push('Se corrigió una conclusión de ausencia que la cobertura parcial de noticias no permite demostrar.');
        if (result.finishReason === 'MAX_TOKENS') {
            quality.warnings.push('El proveedor alcanzó el límite de salida; la respuesta quedó incompleta.');
            quality.disclosure = [quality.disclosure, '> **Respuesta incompleta:** el proveedor alcanzó el límite de salida. Las partes faltantes requieren una continuación; no se presentan como evaluadas.'].filter(Boolean).join('\n\n');
        }
        if (quality.replacement || quality.disclosure) {
            const previousText = result.text;
            result = { ...result, text: appendDisclosure(result.text, quality) };
            // Sólo transmitir el sufijo incremental si se añadió aviso al final sin reescribir el cuerpo.
            // Cuando la guardia reemplaza el texto completo, el evento final `done` entrega la versión autoritativa.
            if (!buffered && !quality.replacement && result.text.startsWith(previousText)) {
                onText?.(result.text.slice(previousText.length), result.text);
            }
        }
        const reportQuality = tradeCheck.blocked || tradeCheck.needsRevision || evidence.researchAudit?.fallbackUsed
            ? { result, tier: usedTier, warnings: [evidence.researchAudit?.fallbackUsed ? 'Se conserva la evidencia disponible sin ampliaciones no verificadas.' : tradeCheck.needsRevision ? 'Se sustituyó una negación incompatible con documentos oficiales recuperados.' : 'No se obtuvo evidencia web para verificar los acuerdos comerciales.'] }
            : await this.enforceReportMinimum(built, result, usedTier);
        result = reportQuality.result;
        const expandedAudit=auditResearchAnswer(plan,evidence,result.text);
        if(expandedAudit.needed) {result={...result,text:verifiedResearchFallback(expandedAudit.ledger)};evidence.researchAudit={...evidence.researchAudit,issues:expandedAudit.issues,fallbackUsed:true};}
        if (process.env.NODE_ENV !== 'test' && (tradeCheck.blocked || expandedAudit.needed || quality.replacement)) {
            void recordFeedbackEvent({
                queryText: message,
                responseText: result.text,
                correctionText: tradeCheck.blocked
                    ? 'Bloqueo de respaldo comercial/evidencia'
                    : expandedAudit.needed
                        ? 'Fallo de auditoría de fuentes verificadas'
                        : 'Corrección de guardia de calidad de precios',
                category: built.taskType || 'quality_guard',
                sourceKind: 'quality_guard',
                userKeyHash,
            }).catch(() => {});
        }
        usedTier = reportQuality.tier;
        let response = markdownToRichResponse(result.text, {
            mode: built.mode, taskType: built.taskType, provider: this.provider.name,
            model: result.model, latencyMs: Date.now() - started, warnings: [...reportQuality.warnings, ...quality.warnings],
        });
        response = ensureRequestedChart(response, message);
        response = ensureRequestedTable(response, message);
        response = finalizeAnalysis(response, { message, history, plan, forecastAnalysis });
        response = attachStatisticalModel(response, statisticalModel);
        attachEvidence(response, evidence, plan);
        const text = toLegacyMarkdown(response);
        if (buffered) onText?.(text, text);
        // El texto ya se transmitió al cliente. Registrar telemetría y evidencia
        // no debe convertir una respuesta terminada en un error visible.
        let queryId = null;
        try {
            queryId = await settleWithin(this.retriever.recordQuery({
                userKeyHash, message, intent: built.taskType, domainAllowed: true,
                retrievalQuery, retrievalStrategy: evidence.retrievalStrategy,
                retrievedChunks: evidence.retrievedChunks, evidenceCount: evidence.evidenceCount,
                retrievalLatencyMs: evidence.retrievalLatencyMs,
                sourceCodes: evidence.sourceCodes, model: result.model, responseText: text,
                latencyMs: Date.now() - started,
            }), null, 1500, 'record_query');
            if (queryId) {
                void Promise.resolve(this.retriever.recordEvidence(queryId, evidence.evidenceRecords, text))
                    .catch((error) => console.warn('[Orchestrator] No se pudo guardar evidencia del chat:', error.message));
            }
        } catch (error) {
            console.warn('[Orchestrator] No se pudo guardar la auditoría del chat:', error.message);
        }
        return { response, text, tier: usedTier, mode: built.mode, model: result.model, modelProfile, modelFallback: !!result.modelFallback || usedTier !== resolvedTier, queryId,
            evidenceCount: evidence.evidenceCount, citations: response.meta.citations, retrievalStrategy: evidence.retrievalStrategy };
    }

    async generateStructuredInternal({ message, history, context, mode = 'auto', tier = 'auto', modelProfile = null, attachments = [], userKeyHash = null, signal = null }) {
        const started = Date.now();
        const scope = domainDecision({ message, history, attachments });
        if (!scope.allowed) {
            const text = domainRedirectText(scope.reason);
            const response = markdownToRichResponse(text, {
                mode: 'quick', taskType: 'domain_redirect', provider: 'local',
                model: 'vall-domain-guard', latencyMs: Date.now() - started,
            });
            return { response, text, tier: 'flash', mode: 'quick', model: 'vall-domain-guard' };
        }
        if (scope.reason === 'social') {
            return localReplyResult(socialReply(message, history), started);
        }
        const plan = planQuery({ message, history, mode });
        const directConversion = await resolveCurrencyConversion(message);
        if (isSimpleCurrencyConversion(message, directConversion)) {
            const text = conversionAnswer(directConversion);
            const response = markdownToRichResponse(text, {
                mode: 'quick', taskType: 'currency_conversion', provider: 'local',
                model: 'vall-fx-reference', latencyMs: Date.now() - started,
            });
            return { response, text, tier: 'flash', mode: 'quick', model: 'vall-fx-reference', evidenceCount: 1, citations: [], retrievalStrategy: 'live_fx_reference' };
        }
        const retrievalQuery = retrievalQuestion(message, history, scope.reason);
        let { evidence, liveData, statisticalModel, forecastAnalysis, enrichedContext } = await this.prepareEvidenceContext({
            message, history, context, plan, retrievalQuery, userKeyHash, directConversion, signal,
        });
        const searchTools = googleSearchTools(shouldUseGoogleSearch(plan));
        // Grounding con Search y `responseMimeType: application/json` tarda
        // innecesariamente con algunos proveedores. Para investigaciones se
        // pide Markdown y se normaliza después a bloques ricos; las consultas
        // sin búsqueda conservan el contrato JSON estricto.
        const groundedMarkdown = plan.needsTradeResearch || Boolean(searchTools);
        const built = tradeResponseInstructions(buildPrompt({
            message, history, context: enrichedContext, mode,
            responseFormat: groundedMarkdown ? 'markdown' : 'json', attachments,
            webGrounding: groundedMarkdown,
            plan,
        }), plan);
        built.modelProfile = modelProfile;
        built.signal = signal;
        const resolvedTier = tier === 'pro' || tier === 'flash'
            ? tier
            : (plan.recommendedTier === 'pro' || built.recommendedTier === 'pro' ? 'pro' : 'flash');
        
        // La evidencia recuperada es el respaldo. Un borrador de otra IA no
        // añade evidencia ni convierte propuestas pendientes en reglas activas.
        const finalBuilt = built;
        let { result, tier: usedTier } = await this.generateWithFallback({
            ...finalBuilt, json: !groundedMarkdown, attachments, tools: searchTools,
            maxOutputTokens: this.outputBudget(resolvedTier),
        }, resolvedTier);
        evidence = scopeTradeEvidence(plan, mergeGroundingEvidence(evidence, result.grounding));
        const validated = await this.validateTradeAnswer({ built: finalBuilt, plan, evidence, result, tier: usedTier, attachments, tools: searchTools });
        result = validated.result;
        evidence = validated.evidence;
        usedTier = validated.tier;
        const tradeCheck = validated.check;
        let parsed;
        let cleanText = result.text.trim();
        if (cleanText.startsWith('```')) {
            cleanText = cleanText.replace(/^```[\w-]*\r?\n/, '').replace(/\r?\n```$/, '').trim();
        }
        try { parsed = JSON.parse(cleanText); }
        catch {
            const newsCheck = guardNewsCoverage(plan, result.text);
            result = { ...result, text: newsCheck.text };
            const quality = auditResponse({ text: result.text, plan, liveData, evidence });
            if (quality.priceCitations) evidence = { ...evidence, citations: quality.priceCitations, evidenceCount: quality.priceCitations.length };
            if (newsCheck.changed) quality.warnings.push('Se corrigió una conclusión de ausencia que la cobertura parcial de noticias no permite demostrar.');
            if (result.finishReason === 'MAX_TOKENS') {
                quality.warnings.push('El proveedor alcanzó el límite de salida; la respuesta quedó incompleta.');
                quality.disclosure = [quality.disclosure, '> **Respuesta incompleta:** el proveedor alcanzó el límite de salida. Las partes faltantes requieren una continuación; no se presentan como evaluadas.'].filter(Boolean).join('\n\n');
            }
            result = { ...result, text: appendDisclosure(result.text, quality) };
            const reportQuality = tradeCheck.blocked || tradeCheck.needsRevision || evidence.researchAudit?.fallbackUsed
                ? { result, tier: usedTier, warnings: [evidence.researchAudit?.fallbackUsed ? 'Se conserva la evidencia disponible sin ampliaciones no verificadas.' : tradeCheck.needsRevision ? 'Se sustituyó una negación incompatible con documentos oficiales recuperados.' : 'No se obtuvo evidencia web para verificar los acuerdos comerciales.'] }
                : await this.enforceReportMinimum(built, result, usedTier);
            result = reportQuality.result;
            usedTier = reportQuality.tier;
            const expandedAudit = auditResearchAnswer(plan, evidence, result.text);
            if (expandedAudit.needed) {
                result = { ...result, text: verifiedResearchFallback(expandedAudit.ledger) };
                evidence.researchAudit = { ...evidence.researchAudit, issues: expandedAudit.issues, fallbackUsed: true };
            }
            if (process.env.NODE_ENV !== 'test' && (tradeCheck.blocked || expandedAudit.needed || quality.replacement)) {
                void recordFeedbackEvent({
                    queryText: message,
                    responseText: result.text,
                    correctionText: tradeCheck.blocked
                        ? 'Bloqueo de respaldo comercial/evidencia'
                        : expandedAudit.needed
                            ? 'Fallo de auditoría de fuentes verificadas'
                            : 'Corrección de guardia de calidad de precios',
                    category: built.taskType || 'quality_guard',
                    sourceKind: 'quality_guard',
                    userKeyHash,
                }).catch(() => {});
            }
            let response = markdownToRichResponse(result.text, {
                mode: built.mode, taskType: built.taskType, provider: this.provider.name,
                model: result.model, latencyMs: Date.now() - started,
                warnings: [groundedMarkdown
                    ? 'La respuesta fundamentada se convirtió a componentes compatibles.'
                    : 'El JSON del modelo no fue válido; se aplicó el modo compatible.', ...reportQuality.warnings, ...quality.warnings],
            });
            response = ensureRequestedChart(response, message);
            response = ensureRequestedTable(response, message);
            response = finalizeAnalysis(response, { message, history, plan, forecastAnalysis });
            response = attachStatisticalModel(response, statisticalModel);
            attachEvidence(response, evidence, plan);
            const text = toLegacyMarkdown(response);
            const queryId = await this.recordAudit({
                userKeyHash, message, intent: built.taskType, domainAllowed: true,
                retrievalQuery, retrievalStrategy: evidence.retrievalStrategy,
                retrievedChunks: evidence.retrievedChunks, evidenceCount: evidence.evidenceCount,
                retrievalLatencyMs: evidence.retrievalLatencyMs,
                sourceCodes: evidence.sourceCodes, model: result.model, responseText: text,
                latencyMs: Date.now() - started,
            }, evidence.evidenceRecords, text);
            return { response, text, tier: usedTier, mode: built.mode, model: result.model, modelProfile, modelFallback: !!result.modelFallback || usedTier !== resolvedTier, queryId,
            evidenceCount: evidence.evidenceCount, citations: response.meta.citations, retrievalStrategy: evidence.retrievalStrategy };
        }
        const checked = validateRichResponse(parsed, {
            mode: built.mode, taskType: built.taskType, provider: this.provider.name,
            model: result.model, latencyMs: Date.now() - started, markdown: parsed.markdown,
        });
        let response = checked.valid ? checked.value : markdownToRichResponse(result.text, {
            mode: built.mode, taskType: built.taskType, provider: this.provider.name,
            model: result.model, latencyMs: Date.now() - started, warnings: checked.errors,
        });
        const baseMarkdown = toLegacyMarkdown(response);
        const newsCheck = guardNewsCoverage(plan, baseMarkdown);
        const quality = auditResponse({ text: newsCheck.text, plan, liveData, evidence });
        if (quality.priceCitations) evidence = { ...evidence, citations: quality.priceCitations, evidenceCount: quality.priceCitations.length };
        if (newsCheck.changed) quality.warnings.push('Se corrigió una conclusión de ausencia que la cobertura parcial de noticias no permite demostrar.');
        if (result.finishReason === 'MAX_TOKENS') {
            quality.warnings.push('El proveedor alcanzó el límite de salida; la respuesta quedó incompleta.');
            quality.disclosure = [quality.disclosure, '> **Respuesta incompleta:** el proveedor alcanzó el límite de salida. Las partes faltantes requieren una continuación; no se presentan como evaluadas.'].filter(Boolean).join('\n\n');
        }
        if (newsCheck.changed || quality.replacement || quality.disclosure) {
            const revised = appendDisclosure(newsCheck.text, quality);
            response = markdownToRichResponse(revised, {
                mode: built.mode, taskType: built.taskType, provider: this.provider.name,
                model: result.model, latencyMs: Date.now() - started, warnings: quality.warnings,
            });
        } else if (quality.warnings.length) {
            response.meta.warnings.push(...quality.warnings);
        }
        const reportQuality = evidence.researchAudit?.fallbackUsed ? {result:{text:toLegacyMarkdown(response),model:result.model},tier:usedTier,warnings:[]} : await this.enforceReportMinimum(built, {
            text: toLegacyMarkdown(response), model: result.model,
        }, usedTier);
        if (reportQuality.result.text !== toLegacyMarkdown(response)) {
            result = reportQuality.result;
            usedTier = reportQuality.tier;
            response = markdownToRichResponse(result.text, {
                mode: built.mode, taskType: built.taskType, provider: this.provider.name,
                model: result.model, latencyMs: Date.now() - started, warnings: reportQuality.warnings,
            });
        } else if (reportQuality.warnings.length) {
            response.meta.warnings.push(...reportQuality.warnings);
        }
        const expandedAudit=auditResearchAnswer(plan,evidence,toLegacyMarkdown(response));
        if(expandedAudit.needed) {
            response=markdownToRichResponse(verifiedResearchFallback(expandedAudit.ledger),{mode:built.mode,taskType:built.taskType,provider:this.provider.name,model:result.model,latencyMs:Date.now()-started,warnings:response.meta?.warnings || []});
            evidence.researchAudit={...evidence.researchAudit,issues:expandedAudit.issues,fallbackUsed:true};
        }
        if (process.env.NODE_ENV !== 'test' && (validated.check?.blocked || expandedAudit.needed || quality.replacement)) {
            void recordFeedbackEvent({
                queryText: message,
                responseText: toLegacyMarkdown(response),
                correctionText: validated.check?.blocked
                    ? 'Bloqueo de respaldo comercial/evidencia'
                    : expandedAudit.needed
                        ? 'Fallo de auditoría de fuentes verificadas'
                        : 'Corrección de guardia de calidad de precios',
                category: built.taskType || 'quality_guard',
                sourceKind: 'quality_guard',
                userKeyHash,
            }).catch(() => {});
        }
        response = ensureRequestedChart(response, message);
        response = ensureRequestedTable(response, message);
        response = finalizeAnalysis(response, { message, history, plan, forecastAnalysis });
        response = attachStatisticalModel(response, statisticalModel);
        attachEvidence(response, evidence, plan);
        const text = toLegacyMarkdown(response);
        const queryId = await this.recordAudit({
            userKeyHash, message, intent: built.taskType, domainAllowed: true,
            retrievalQuery, retrievalStrategy: evidence.retrievalStrategy,
            retrievedChunks: evidence.retrievedChunks, evidenceCount: evidence.evidenceCount,
            retrievalLatencyMs: evidence.retrievalLatencyMs,
            sourceCodes: evidence.sourceCodes, model: result.model, responseText: text,
            latencyMs: Date.now() - started,
        }, evidence.evidenceRecords, text);
        return { response, text, tier: usedTier, mode: built.mode, model: result.model, modelProfile, modelFallback: !!result.modelFallback || usedTier !== resolvedTier, queryId,
            evidenceCount: evidence.evidenceCount, citations: response.meta.citations, retrievalStrategy: evidence.retrievalStrategy };
    }

    buildContext(input) { return createContext(input); }
}

const orchestrator = new AIOrchestrator();
module.exports = {
    AIOrchestrator, orchestrator, retrievalQuestion, attachEvidence, countVisibleWords,
    canFallbackFromPro, effectiveTier, shouldUseGoogleSearch, mergeGroundingEvidence,
    groundingSourcesMarkdown, describeToolPlan, describeCompletedEvidence,
    assembleEnrichedContext, evidenceBudget, buildCatalystsContext,
};
