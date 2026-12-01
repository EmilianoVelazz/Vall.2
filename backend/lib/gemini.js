'use strict';

// Cliente unificado sobre @google/genai. Conserva la interfaz ligera
// getGenerativeModel({ model, systemInstruction }, { timeout }) utilizada por
// /api/chat (streaming no estructurado) y /api/finanzas sin mantener el SDK
// legado @google/generative-ai.
const { GoogleGenAI } = require('@google/genai');

const MODEL_FLASH = 'gemini-2.5-flash';
const MODEL_PRO   = 'gemini-2.5-pro';
const MODEL = MODEL_FLASH; // alias retrocompatible — usado donde no aplica selección de nivel

// Mapa blindado tier -> modelo real: el cliente solo puede pedir 'flash' o 'pro',
// nunca un string de modelo arbitrario (evita que el front controle qué modelo/costo se factura).
const TIER_MODELS = { flash: MODEL_FLASH, pro: MODEL_PRO };
function modelForTier(tier) {
    return TIER_MODELS[tier] || MODEL_FLASH;
}

function createLegacyModelAdapter(client) {
    return {
        client,
        getGenerativeModel(modelParams = {}, requestOptions = {}) {
            const modelId = typeof modelParams === 'string' ? modelParams : (modelParams?.model || MODEL);
            const systemInstruction = typeof modelParams === 'object' ? modelParams?.systemInstruction : undefined;
            const timeoutMs = Number(requestOptions?.timeout);
            const buildConfig = () => {
                const config = {};
                if (systemInstruction) config.systemInstruction = systemInstruction;
                if (Number.isFinite(timeoutMs) && timeoutMs > 0) config.abortSignal = AbortSignal.timeout(timeoutMs);
                return Object.keys(config).length ? config : undefined;
            };
            return {
                async generateContent(contents) {
                    const config = buildConfig();
                    const response = await client.models.generateContent({
                        model: modelId,
                        contents,
                        ...(config ? { config } : {}),
                    });
                    return {
                        response: {
                            text: () => String(response?.text || ''),
                            raw: response,
                        },
                    };
                },
                async generateContentStream(contents) {
                    const config = buildConfig();
                    const iterable = await client.models.generateContentStream({
                        model: modelId,
                        contents,
                        ...(config ? { config } : {}),
                    });
                    const stream = (async function* () {
                        for await (const chunk of iterable) {
                            yield {
                                text: () => String(chunk?.text || ''),
                                raw: chunk,
                            };
                        }
                    })();
                    return { stream };
                },
            };
        },
    };
}

let ai = null;
let genAI = null;

if (process.env.GEMINI_API_KEY) {
    ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
    genAI = createLegacyModelAdapter(ai);
} else {
    console.error('  [gemini] No se encontró GEMINI_API_KEY — las rutas de IA no estarán disponibles.');
}

module.exports = { ai, genAI, createLegacyModelAdapter, MODEL, MODEL_FLASH, MODEL_PRO, modelForTier };
