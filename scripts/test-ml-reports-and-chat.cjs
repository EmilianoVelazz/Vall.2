'use strict';

const assert = require('node:assert/strict');
const { attachReportMlOutlook, buildReportMlOutlook } = require('../backend/lib/report-ml-signals');
const { enrichSectorReport } = require('../backend/lib/report-sector-format');
const { editorialFacts, editorialEvidence } = require('../backend/lib/report-editorial-evidence');
const { getChatReasoningContext } = require('../backend/ai/loopus-knowledge');
const { getPredictiveContextForQuery } = require('../backend/ml/predictive-showcase');
const { AIOrchestrator } = require('../backend/ai/orchestrator');

async function main() {
    const today = new Date().toISOString().slice(0, 10);

    // 1. Informes de Mercados: Proteínas (debe incluir las 4 especies, objetivos futuros y anomalías)
    const proteinsBase = { key: 'proteins', title: 'Informe de Proteínas', summary: 'Corte de proteínas.', sections: [], metrics: [] };
    const proteinsEnriched = enrichSectorReport(proteinsBase, 'markets');
    assert(proteinsEnriched.mlOutlook, 'markets:proteins debe recibir mlOutlook');
    assert(proteinsEnriched.mlOutlook.forecasts.length >= 4, 'markets:proteins debe incluir múltiples pronósticos ML activos');
    for (const f of proteinsEnriched.mlOutlook.forecasts) {
        assert(f.targetDate > today, `Objetivo futuro requerido en ${f.symbol}: ${f.targetDate}`);
        assert(Number.isFinite(f.projectedValue), `Valor proyectado numérico requerido en ${f.symbol}`);
    }
    const proteinEvidence = editorialEvidence(proteinsEnriched);
    assert(proteinEvidence.some(e => e.id === 'ml-1'), 'editorialEvidence debe exponer IDs trazables ml-1..N');
    const proteinFacts = editorialFacts(proteinsEnriched);
    assert(proteinFacts.mlOutlook?.forecasts?.length >= 4, 'editorialFacts debe incluir mlOutlook para ExecutiveReportAgent');

    // 2. Informes de Mercados: Granos (múltiples futuros vigentes)
    const grainsEnriched = enrichSectorReport({ key: 'grains', title: 'Informe de Granos', summary: 'Corte de granos.', sections: [], metrics: [] }, 'markets');
    assert(grainsEnriched.mlOutlook?.forecasts?.length >= 3, 'markets:grains debe incluir múltiples pronósticos de granos vigentes');
    assert(grainsEnriched.mlOutlook.forecasts.some(f => ['ZC=F', 'ZS=F', 'ZW=F', 'WHEAT-LOCAL'].includes(f.symbol)), 'markets:grains debe incluir pronósticos de granos');

    // 3. Informes de Mercados: Energía y Metales (incluye NATGAS-LOCAL recién desbloqueado)
    const energyEnriched = attachReportMlOutlook({ key: 'energy_metals', title: 'Energía y Metales' }, 'markets');
    assert(energyEnriched.mlOutlook?.forecasts?.some(f => f.symbol === 'NATGAS-LOCAL' || f.symbol === 'CL=F'), 'markets:energy_metals debe incluir NATGAS-LOCAL o CL=F');

    // 4. Informes de México: mx_proteins NO debe sustituir ni mezclar pronósticos extranjeros (EU/US)
    const mxProteins = attachReportMlOutlook({ key: 'mx_proteins', title: 'Proteínas México' }, 'mexico');
    assert(mxProteins.mlOutlook?.forecasts?.length >= 1, 'mexico:mx_proteins debe incluir pronósticos MX activos');
    assert(mxProteins.mlOutlook.forecasts.every(f => f.region === 'MX'), 'mexico:mx_proteins sólo debe contener series MX, nunca EU/US');

    // 5. Informes de Finanzas: Bolsa (GRUMAB.MX + GRUMAB_ARX) y FX (USDMXN_ARX) con trazabilidad ml-arx-1
    const eqReport = attachReportMlOutlook({ key: 'equities', title: 'Bolsa' }, 'finance');
    assert(eqReport.mlOutlook?.forecasts?.some(f => f.symbol === 'GRUMAB.MX'), 'finance:equities debe incluir GRUMAB.MX');
    assert(eqReport.mlOutlook?.multivariate?.some(mv => mv.target === 'GRUMAB.MX'), 'finance:equities debe incluir GRUMAB_ARX');
    assert(editorialEvidence(eqReport).some(e => e.id === 'ml-arx-1'), 'editorialEvidence debe exponer ml-arx-1 para Ridge-ARX elegible');
    const fxReport = attachReportMlOutlook({ key: 'fx', title: 'Divisas' }, 'finance');
    assert(fxReport.mlOutlook?.multivariate?.some(mv => mv.target === 'USDMXN=X'), 'finance:fx debe incluir USDMXN_ARX');

    // 6. Abstención honesta en reportes sin cobertura ML (bonos y noticias)
    assert.equal(buildReportMlOutlook({ key: 'bonds' }, 'finance'), null, 'finance:bonds debe abstenerse');
    assert.equal(buildReportMlOutlook({ key: 'daily_news' }, 'finance'), null, 'finance:daily_news debe abstenerse');
    assert.equal(buildReportMlOutlook({ key: 'market_news' }, 'markets'), null, 'markets:market_news debe abstenerse');

    // 7. Protección contra objetivos vencidos en informes
    const expiredOutlook = buildReportMlOutlook({ key: 'mx_proteins' }, 'mexico', {
        now: Date.parse('2026-12-03T18:00:00Z'),
        proteinArtifact: {
            version: 'test-v8',
            generatedAt: '2026-12-03T12:00:00Z',
            forecasts: [{
                symbol: 'EXPIRED-MX', label: 'Expirado', species: 'huevo', region: 'MX', unit: 'MXN/kg',
                lastValue: 40, lastDate: '2026-11-20', abstained: false,
                horizons: [{ code: '1w', eligible: true, targetDate: '2026-11-27', projectedValue: 41, expectedChangePct: 2.5 }],
            }],
        },
        showcaseArtifact: { assets: [], multivariateModels: [], unsupervisedDiagnostics: { anomalies: [] } },
    });
    assert.equal(expiredOutlook, null, 'Objetivos vencidos nunca deben publicarse en informes');

    // 8. Chatbox ORION: contexto multi-activo sin truncamiento a 750 chars + Ridge-ARX
    const grainsChatCtx = getChatReasoningContext({ message: 'Analiza pronósticos ML de maíz, soya y trigo CBOT para ración', plan: { topics: ['grains'] } });
    assert(grainsChatCtx.includes('ZC=F'), 'Chat granos debe incluir ZC=F');
    assert(grainsChatCtx.includes('ZW=F') || grainsChatCtx.includes('ZS=F'), 'Chat granos no debe truncarse en el primer activo');
    assert(grainsChatCtx.length > 900, 'Chat granos debe superar el antiguo recorte de 750 chars para conservar múltiples horizontes');

    const grumaChatCtx = getPredictiveContextForQuery('pronóstico de gruma en bmv', { stripNumbers: false, includeProtein: false });
    assert(grumaChatCtx.includes('GRUMAB.MX'), 'Chat Gruma debe incluir pronóstico GRUMAB.MX');
    assert(grumaChatCtx.includes('Modelos multivariables Ridge-ARX activos'), 'Chat Gruma debe incluir Ridge-ARX en modo numérico');
    assert(grumaChatCtx.includes('mejora MAE +'), 'Chat Gruma Ridge-ARX debe incluir la mejora MAE real');

    const fxChatCtx = getChatReasoningContext({ message: '¿Qué dicen los modelos ML del tipo de cambio USD/MXN?', plan: { topics: ['fx'] } });
    assert(fxChatCtx.includes('USDMXN=X'), 'Chat FX debe incluir USDMXN=X');
    assert(fxChatCtx.includes('Modelos multivariables Ridge-ARX activos'), 'Chat FX debe incluir USDMXN_ARX sin truncarse');

    const energyChatCtx = getChatReasoningContext({ message: '¿Qué dicen los modelos ML de gas natural y petróleo WTI?', plan: { topics: ['energy'] } });
    assert(energyChatCtx.includes('NATGAS-LOCAL') || energyChatCtx.includes('CL=F'), 'Chat energía debe incluir NATGAS-LOCAL/CL=F');

    // 9. Chatbox ORION: nuevas series europeas de Proteínas ML v8 + 2w + México + anti-sustitución
    const euPoultryCtx = getChatReasoningContext({ message: 'Predice pollo en Polonia para tres meses', plan: { needsVallProteinasML: true, proteinProfile: { products: ['pollo'] } } });
    assert(euPoultryCtx.includes('Pollo entero Broiler 65% · Polonia') && euPoultryCtx.includes('1 trimestre'), 'Chat debe usar el nuevo modelo de pollo UE Polonia (3m)');

    const euEggCtx = getChatReasoningContext({ message: 'Predice huevo en Alemania para una semana', plan: { needsVallProteinasML: true, proteinProfile: { products: ['huevo'] } } });
    assert(euEggCtx.includes('Huevo de gallinas en suelo (Barn) · Alemania') && euEggCtx.includes('1 semana'), 'Chat debe usar el nuevo modelo de huevo UE Alemania (1w)');

    const euBeefCtx = getChatReasoningContext({ message: 'Predice res en Francia para dos semanas', plan: { needsVallProteinasML: true, proteinProfile: { products: ['res'] } } });
    assert(euBeefCtx.includes('Vacuno joven canal AR3 · Francia') && euBeefCtx.includes('2 semanas'), 'Chat debe usar el nuevo modelo de res UE Francia con horizonte 2w ("dos semanas")');

    const mxEggCtx = getChatReasoningContext({ message: 'Predice huevo en Veracruz para una semana', plan: { needsVallProteinasML: true, proteinProfile: { products: ['huevo'] } } });
    assert(mxEggCtx.includes('VER: Mercado Malibrán') && mxEggCtx.includes('1 semana'), 'Chat debe usar huevo MX Veracruz (1w)');

    const pueblaGuardCtx = getChatReasoningContext({ message: 'Predice huevo en Puebla para una semana', plan: { needsVallProteinasML: true, proteinProfile: { products: ['huevo'] } } });
    assert(pueblaGuardCtx.includes('No hay pronósticos validados'), 'Chat debe abstenerse en Puebla sin sustituir por otro estado o país');
    assert(!pueblaGuardCtx.includes('Huevo de gallinas en suelo (Barn) · Alemania'), 'Chat en Puebla jamás debe sustituir con huevo de Alemania');

    // 10. Orchestrator MCP tool marranas_proteins_ml en Pulso Ejecutivo Diario
    const orch = new AIOrchestrator({
        provider: { isConfigured: () => false },
        retriever: { retrieve: async () => ({ context: '', citations: [], sourceCodes: [], chunks: [] }) },
        liveDataGrounder: async () => ({ context: '', citations: [], sourceCodes: [], proteinPriceRecords: [] }),
    });
    const mcpResult = await orch.collectEvidence({
        plan: { asksExecutiveBrief: true, needsVallProteinasML: true, providedInputsOnly: true, needsLiveData: false, asksForecast: false, needsExecutiveReport: false, proteinProfile: { products: [] } },
        retrievalQuery: 'Dame el pulso ejecutivo diario con señales ML de proteínas y mercados',
        userKeyHash: 'test-ml-integration-hash',
        directConversion: null,
    });
    const mlToolOut = mcpResult.values[6];
    assert(mlToolOut?.available, 'Herramienta MCP marranas_proteins_ml debe responder disponible');
    assert(mlToolOut.context.includes('Principales señales ML proteínas validadas'), 'Pulso Ejecutivo MCP debe incluir señales activas de proteínas ML');
    assert(mlToolOut.context.includes('Señales ML macro/commodities vigentes'), 'Pulso Ejecutivo MCP debe incluir señales del Showcase ML');
    assert(mlToolOut.context.includes('Anomalías estadísticas activas'), 'Pulso Ejecutivo MCP debe incluir anomalías estadísticas activas');

    console.log(JSON.stringify({
        passed: true,
        reportsVerified: ['markets:proteins', 'markets:grains', 'markets:energy_metals', 'mexico:mx_proteins', 'finance:equities', 'finance:fx', 'abstentions:bonds/news'],
        proteinsReportForecasts: proteinsEnriched.mlOutlook.forecasts.length,
        mxProteinsOnlyMx: mxProteins.mlOutlook.forecasts.length,
        chatVerified: ['grains_multi_asset_arx', 'gruma_arx', 'energy_natgas', 'eu_poultry_pl', 'eu_egg_de', 'eu_beef_fr', 'mx_egg_ver', 'puebla_anti_substitution', 'mcp_executive_pulse'],
        mcpActiveModels: mlToolOut.stats?.activeModels || null,
    }, null, 2));
}

main().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
