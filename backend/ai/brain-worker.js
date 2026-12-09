'use strict';

// Este worker produce propuestas de mejora. Ninguna propuesta altera prompts ni
// reglas activas hasta que una persona la revise y la publique explícitamente.
require('dotenv').config({ path: require('path').resolve(__dirname, '../.env'), quiet: true });
require('dotenv').config({ path: require('path').resolve(__dirname, '../../.env.local'), quiet: true });
require('../lib/tls-trust').configureSystemTrust();
const mysql = require('mysql2/promise');
const fs = require('fs');
const path = require('path');
const { GeminiProvider } = require('./providers/gemini-provider');
const { persistRuleProposals } = require('./ml-persistence');
const { distillClosedLoopProposals } = require('./closed-loop-feedback');

const { mysqlTlsOptions, isMariaDbConfigured } = require('../lib/database-connection');
const { CACHE_DIR } = require('../lib/config');

let pool = null;
let evaluating = false;
const queryFailures = new Map();
const MAX_QUERY_RETRIES = 3;

function parseJsonResponse(text) {
    const cleaned = String(text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
    return JSON.parse(cleaned);
}

function getPool() {
    if (!pool) {
        pool = mysql.createPool({
            ...mysqlTlsOptions(),
            host: process.env.DB_HOST || process.env.MYSQL_HOST || process.env.MARIADB_HOST || '127.0.0.1',
            port: Number(process.env.DB_PORT || process.env.MYSQL_PORT || 3306),
            user: process.env.DB_USER || process.env.MYSQL_USER || 'root',
            password: process.env.DB_PASSWORD || process.env.MYSQL_PASSWORD || '',
            database: process.env.DB_NAME || process.env.DB_DATABASE || process.env.MYSQL_DATABASE || 'vall_',
            charset: 'utf8mb4',
            connectionLimit: 4,
            queueLimit: 20,
            connectTimeout: 5000,
        });
    }
    return pool;
}

const SYSTEM_INSTRUCTION = `Eres Proyecto Loopus, el sistema de aprendizaje continuo de VALL AI. Evalúa una interacción pasada y, si hay una mejora generalizable, propone una regla para revisión humana. No cambies configuraciones ni declares que la regla está aprobada.
Devuelve exclusivamente JSON válido: {"needsRule":false} o {"needsRule":true,"condition_trigger":"...","learned_rule":"..."}.`;

function saveRuleProposal(rule) {
    const output = path.join(CACHE_DIR, 'brain-proposals.json');
    try {
        let proposals = [];
        try { proposals = JSON.parse(fs.readFileSync(output, 'utf8')); } catch { /* primera propuesta */ }
        proposals.push({ ...rule, status: 'pending_human_review', created_at: new Date().toISOString() });
        require('../lib/atomic-json').writeJsonAtomicSync(output, proposals.slice(-200));
    } catch { /* escritura local opcional en entornos solo lectura */ }
}

async function evaluateQueries() {
    if (evaluating) return;
    evaluating = true;
    try {
        if (!isMariaDbConfigured()) {
            if (process.env.NODE_ENV !== 'test') {
                await distillClosedLoopProposals({ limit: 8, provider: new GeminiProvider() }).catch(() => {});
            }
            return;
        }
        const db = getPool();
        try {
            const [queries] = await db.execute(
                `SELECT q.id, q.question_text, q.response_text, f.correction_text
                 FROM ai_queries q
                 LEFT JOIN ai_feedback f ON f.query_id = q.id
                 WHERE q.evaluated_by_brain = FALSE AND q.response_text IS NOT NULL
                 ORDER BY q.created_at ASC LIMIT 5`
            );
            if (queries.length) {
                const ai = new GeminiProvider();
                if (ai.isConfigured()) {
                    for (const query of queries) {
                        const escapeFence = value => String(value || '')
                            .replace(/\[(?:\s*(?:PREGUNTA DEL USUARIO|RESPUESTA DE LA IA|CORRECCI[ÓO]N DEL USUARIO)[^\]]*)\]/gi, '(etiqueta omitida)')
                            .slice(0, 6000);
                        const prompt = `[PREGUNTA DEL USUARIO]\n${escapeFence(query.question_text)}\n\n[RESPUESTA DE LA IA]\n${escapeFence(query.response_text)}\n\n${query.correction_text ? `[CORRECCIÓN DEL USUARIO]\n${escapeFence(query.correction_text)}\n` : ''}\nEvalúa y extrae una propuesta si es necesaria.`;
                        let evaluated = false;
                        try {
                            const response = await ai.generate({ prompt, systemInstruction: SYSTEM_INSTRUCTION, tier: 'flash', json: true });
                            const result = parseJsonResponse(response.text);
                            if (result.needsRule && result.condition_trigger && result.learned_rule) {
                                const proposal = {
                                    condition_trigger: String(result.condition_trigger).slice(0, 200),
                                    learned_rule: String(result.learned_rule).slice(0, 800),
                                    confidence_score: 85,
                                    source_query_id: query.id,
                                    source: {
                                        provider: 'brain-worker-feedback',
                                        topic: 'chat_feedback',
                                        domain: 'chat',
                                        source_query_id: query.id,
                                        collected_at: new Date().toISOString(),
                                    },
                                };
                                saveRuleProposal(proposal);
                                try {
                                    await persistRuleProposals([proposal], null);
                                } catch (err) {
                                    console.warn('[Loopus] No se pudo guardar propuesta de feedback en Supabase:', err.message);
                                }
                                console.log(`[Loopus] Propuesta guardada para revisión humana: "${result.condition_trigger}"`);
                            }
                            queryFailures.delete(query.id);
                            evaluated = true;
                        } catch (error) {
                            const attempts = (queryFailures.get(query.id) || 0) + 1;
                            queryFailures.set(query.id, attempts);
                            console.error(`[Loopus] Error evaluando query ${query.id} (intento ${attempts}/${MAX_QUERY_RETRIES}):`, error.message);
                            if (attempts >= MAX_QUERY_RETRIES) {
                                queryFailures.delete(query.id);
                                evaluated = true;
                            }
                        }
                        if (evaluated) await db.execute(`UPDATE ai_queries SET evaluated_by_brain = TRUE WHERE id = ?`, [query.id]);
                    }
                }
            }
            if (process.env.NODE_ENV !== 'test') {
                await distillClosedLoopProposals({ limit: 8, provider: new GeminiProvider() }).catch(() => {});
            }
        } catch (error) {
            if (!['ECONNREFUSED', 'PROTOCOL_CONNECTION_LOST'].includes(error.code)) {
                console.error('[Loopus] Error de DB:', error.message);
            }
            if (process.env.NODE_ENV !== 'test') {
                await distillClosedLoopProposals({ limit: 8, provider: new GeminiProvider() }).catch(() => {});
            }
        }
    } finally {
        evaluating = false;
    }
}

function startWorker(intervalMs = 600000) {
    if (process.env.VALL_BRAIN_ENABLED !== 'true') {
        console.log('[Loopus] Worker desactivado. Define VALL_BRAIN_ENABLED=true tras habilitar una revisión humana de reglas.');
        return false;
    }
    console.log('[Loopus] Worker consultivo iniciado.');
    let timer = null;
    const kickoff = setTimeout(() => {
        evaluateQueries();
        timer = setInterval(evaluateQueries, intervalMs);
        timer.unref?.();
    }, 30000);
    kickoff.unref?.();
    return {
        stop() {
            clearTimeout(kickoff);
            if (timer) clearInterval(timer);
            try { pool?.end?.().catch?.(() => {}); } catch { /* ignorar */ }
        },
    };
}

module.exports = { evaluateQueries, startWorker };
