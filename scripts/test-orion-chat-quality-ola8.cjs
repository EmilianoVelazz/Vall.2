'use strict';

const assert = require('node:assert/strict');
const { AIOrchestrator, assembleEnrichedContext, evidenceBudget } = require('../backend/ai/orchestrator');
const { planQuery } = require('../backend/ai/query-planner');
const { buildAnswerStrategy } = require('../backend/ai/answer-strategy');

async function main() {
    // 1. assembleEnrichedContext preserva prioridades y acota evidencia larga
    const hugeEvidenceHead = '[DATOS EN VIVO VERIFICADOS]\nUSD/MXN: 18.42 MXN · Corte 2026-12-09.\n';
    const hugeEvidence = hugeEvidenceHead + 'Detalle secundario de relleno. '.repeat(2600);
    assert(hugeEvidence.length > 60_000, 'La evidencia de prueba debe superar 60,000 caracteres');
    const planTag = '[PLAN DE RESPUESTA VERIFICABLE]\nPrioridad alta intacta.';
    const catalystTag = '[CALENDARIO DE CATALIZADORES DE MERCADO]\nBanxico · Próxima reunión.';
    const decisionTag = '[GUÍA DE DECISIÓN PARA ESTA CONSULTA]\nDecisionBrief intacto.';
    const userTag = '[CONTEXTO DE PÁGINA]\nUsuario mirando Mercados en vivo.';
    const assembled = assembleEnrichedContext({
        prioritySections: [planTag, catalystTag, decisionTag, userTag],
        evidenceContext: hugeEvidence,
        supplementalSections: ['[RAZONAMIENTO LOOPUS]\nCadena causal.', '[FEW-SHOT]\nEjemplo breve.'],
    });
    assert(assembled.length <= 46_200, `Contexto ensamblado excede límite: ${assembled.length}`);
    assert(assembled.includes(planTag), 'Debe conservar planContext íntegro');
    assert(assembled.includes(catalystTag), 'Debe conservar catalystsContext íntegro');
    assert(assembled.includes(decisionTag), 'Debe conservar decisionContext íntegro');
    assert(assembled.includes(userTag), 'Debe conservar userContext íntegro');
    assert(assembled.includes(hugeEvidenceHead.trim()), 'Debe conservar la cabeza de la evidencia');
    assert(assembled.includes('evidencia adicional omitida'), 'Debe señalar recorte limpio al final de evidencia');

    // 2. evidenceBudget actualizado
    assert(evidenceBudget({ needsLiveNews: true }) >= 6000, 'needsLiveNews debe tener presupuesto >= 6000 ms');
    assert(evidenceBudget({ asksAnalysis: true }) >= 4000, 'asksAnalysis debe tener presupuesto >= 4000 ms');

    // 3. planQuery: frases coloquiales financieras vs proteínas físicas, noticias y comercio
    for (const q of [
        '¿Cómo está el dólar?',
        '¿Cómo cerró el S&P 500?',
        '¿Cómo va el petróleo WTI?',
        '¿En cuánto está el oro?',
    ]) {
        const plan = planQuery({ message: q });
        assert.equal(plan.needsLiveQuote, true, `Debe activar needsLiveQuote para: ${q}`);
    }
    assert.equal(planQuery({ message: '¿Cómo está el precio del cerdo en Jalisco?' }).needsLiveQuote, false);
    assert.equal(planQuery({ message: '¿Qué noticias de acciones hay hoy?' }).needsLiveQuote, false);
    assert.equal(planQuery({ message: '¿Qué acuerdos comerciales entre Estados Unidos y China hubo en los últimos meses?' }).needsLiveQuote, false);

    // 4. buildAnswerStrategy: followUps contextuales sin contaminar dominios
    const fxPlan = planQuery({ message: '¿Cómo está el dólar USD/MXN?' });
    const fxStrategy = buildAnswerStrategy({ message: '¿Cómo está el dólar USD/MXN?', plan: fxPlan });
    assert.equal(fxStrategy.followUps.length, 3);
    assert.doesNotMatch(JSON.stringify(fxStrategy.followUps), /animal vivo|\bcanal\b/i, 'FX no debe sugerir seguimiento pecuario');
    assert.match(JSON.stringify(fxStrategy.followUps), /Banxico|cambiario|tipo de cambio/i);

    const eqPlan = planQuery({ message: '¿Cuánto vale la acción de Tyson?' });
    const eqStrategy = buildAnswerStrategy({ message: '¿Cuánto vale la acción de Tyson?', plan: eqPlan });
    assert.equal(eqStrategy.followUps.length, 3);
    assert.match(JSON.stringify(eqStrategy.followUps), /catalizadores|pares/i);

    const porkPlan = planQuery({ message: '¿Cuál es el precio del cerdo en México hoy?' });
    const porkStrategy = buildAnswerStrategy({ message: '¿Cuál es el precio del cerdo en México hoy?', plan: porkPlan });
    assert.equal(porkStrategy.followUps.length, 3);
    assert.match(JSON.stringify(porkStrategy.followUps), /plazas|canal|animal vivo/i);

    const invPlan = planQuery({ message: 'dime qué datos tienes ahorita mismo' });
    const invStrategy = buildAnswerStrategy({ message: 'dime qué datos tienes ahorita mismo', plan: invPlan });
    assert.equal(invStrategy.followUps.length, 3);
    assert.match(invStrategy.followUps[0].label, /prote[ií]nas/i);

    const covPlan = planQuery({ message: 'por qué solo salio estados unidos y no otros paises' });
    const covStrategy = buildAnswerStrategy({ message: 'por qué solo salio estados unidos y no otros paises', plan: covPlan });
    assert.equal(covStrategy.followUps.length, 3);

    const fcPlan = planQuery({ message: 'Pronóstico de TSN para dos semanas' });
    const fcStrategy = buildAnswerStrategy({ message: 'Pronóstico de TSN para dos semanas', plan: fcPlan });
    assert.equal(fcStrategy.followUps.length, 3);
    assert.equal(fcStrategy.followUps[1].label, 'Revisar el pronóstico');

    // 5. prepareEvidenceContext inyecta calendario de catalizadores incluso sin liveData
    const orchestrator = new AIOrchestrator({
        retriever: {
            async retrieve() {
                return { context: '', citations: [], sourceCodes: [], retrievedChunks: 0, evidenceCount: 0, retrievalStrategy: 'mock', evidenceRecords: [] };
            },
            async recordQuery() { return null; },
            async recordEvidence() { return null; },
        },
        liveDataGrounder: async () => null,
        reportReader: { async forQuery() { return { available: false, context: '', citations: [], sourceCodes: [], reports: [] }; } },
    });
    const catalystMsg = '¿Qué eventos o catalizadores de Banxico y WASDE hay esta semana?';
    const catalystPlan = planQuery({ message: catalystMsg });
    const prep = await orchestrator.prepareEvidenceContext({
        message: catalystMsg,
        history: [],
        context: '',
        plan: catalystPlan,
        retrievalQuery: catalystMsg,
        userKeyHash: null,
        directConversion: null,
        signal: null,
    });
    assert(prep.enrichedContext.includes('[CALENDARIO DE CATALIZADORES DE MERCADO'), 'Debe incluir calendario de catalizadores aunque liveDataGrounder sea null');

    console.log('ORION Ola 8 (presupuesto contexto, catalizadores, cotizaciones coloquiales, followUps): OK');
}

main().catch((error) => {
    console.error(error);
    process.exit(1);
});
