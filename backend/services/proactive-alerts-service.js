'use strict';

// ============================================================================
// Motor de Alertas Ejecutivas Proactivas (VALLNews)
//
// Evalúa umbrales configurados por cuenta contra datos reales verificados:
//  - Tipo de cambio USD/MXN (techo y piso configurables)
//  - Radar NLP Sanitario y Comercial (H5N1, PPA, Gusano Barrenador, Aranceles)
//  - Paridad de Importación (ventana de compra / techo de importación MXN/kg)
//  - Envía correo ejecutivo vía report-mailer.js (Resend / Gmail) con cooldown
//    anti-spam por cuenta y aislamiento estricto de correo destinatario.
// ============================================================================

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { CACHE_DIR } = require('../lib/config');
const { atomicFileReplace } = require('../lib/atomic-file-replace');
const { connectDatabase } = require('../lib/database-connection');
const { serverSupabase } = require('../lib/supabase-connection');
const { buildLivestockMarginReport } = require('./livestock-margin-engine');
const { reportMailStatus, mailSender, mailTransport, mailAutomationEnabled, mailFailure } = require('./report-mailer');

const REPO_CACHE_DIR = path.resolve(__dirname, '../cache');
const STORE_FILE = path.join(CACHE_DIR, 'proactive-alert-rules.json');
const LEGACY_STORE_FILE = path.join(REPO_CACHE_DIR, 'proactive-alert-rules.json');
const PROTEIN_ML_FILE = path.join(CACHE_DIR, 'protein-ml-forecasts.json');
const LEGACY_PROTEIN_ML_FILE = path.join(REPO_CACHE_DIR, 'protein-ml-forecasts.json');
const ALERTS_TABLE = 'proactive_alert_rules';
const VALID_SPECIES = ['cerdo', 'res', 'pollo', 'huevo'];
const TEST_COOLDOWN_MS = 60_000;
const _dispatchInFlight = new Map();
const _lastTestByAccount = new Map();
let _dbTableFallbackLogged = false;

function resolveAlertStoreMode(env = process.env) {
    const explicit = String(env.VALL_ALERTS_STORE || '').trim().toLowerCase();
    if (explicit === 'disk' || explicit === 'database') return explicit;
    if (env.NODE_ENV === 'test' || String(env.VALL_REPORT_STORAGE_LOCAL_ONLY || '').toLowerCase() === 'true') {
        return 'disk';
    }
    if (env.VERCEL) return 'database';
    if (env.NODE_ENV === 'production' && (env.DATABASE_URL || env.SUPABASE_DATABASE_URL)) {
        return 'database';
    }
    return 'disk';
}

function isMissingTableOrUnconfigured(error) {
    const code = String(error?.code || '');
    const msg = String(error?.message || '');
    return code === '42P01'
        || code === 'PGRST205'
        || code === 'SUPABASE_SERVER_KEY_REQUIRED'
        || /proactive_alert_rules.*does not exist|Could not find the table/i.test(msg);
}

function rowToRecord(row) {
    if (!row) return null;
    return {
        rules: sanitizeRules({}, row.rules),
        updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : null,
        lastSentAt: row.last_sent_at ? new Date(row.last_sent_at).toISOString() : null,
        lastTestAtMs: row.last_test_at_ms != null ? Number(row.last_test_at_ms) : undefined,
        lastSentByKey: row.last_sent_by_key && typeof row.last_sent_by_key === 'object' ? row.last_sent_by_key : {},
        history: Array.isArray(row.history) ? row.history.slice(0, 20) : [],
    };
}

function createAlertsDatabaseAdapter({ connect = connectDatabase, rest = serverSupabase } = {}) {
    async function run(sql, remote) {
        let db;
        try {
            db = await connect();
            if (db) return await sql(db);
        } catch (error) {
            if (isMissingTableOrUnconfigured(error)) throw error;
            /* Intentar adaptador REST privado si PostgreSQL directo no está disponible. */
        } finally {
            await db?.end?.().catch(() => {});
        }
        return remote(rest());
    }

    return {
        async getAccount(email) {
            const row = await run(
                async db => (await db.query(
                    `SELECT account_email, rules, last_sent_at, last_test_at_ms, last_sent_by_key, history, updated_at
                     FROM public.${ALERTS_TABLE} WHERE account_email = $1`,
                    [email],
                )).rows[0] || null,
                async client => {
                    const { data, error } = await client
                        .from(ALERTS_TABLE)
                        .select('account_email,rules,last_sent_at,last_test_at_ms,last_sent_by_key,history,updated_at')
                        .eq('account_email', email)
                        .maybeSingle();
                    if (error) throw error;
                    return data || null;
                },
            );
            return rowToRecord(row);
        },
        async saveAccount(email, record) {
            const payload = {
                account_email: email,
                rules: record.rules,
                last_sent_at: record.lastSentAt || null,
                last_test_at_ms: Number.isFinite(Number(record.lastTestAtMs)) ? Number(record.lastTestAtMs) : null,
                last_sent_by_key: record.lastSentByKey || {},
                history: Array.isArray(record.history) ? record.history.slice(0, 20) : [],
                updated_at: record.updatedAt || new Date().toISOString(),
            };
            await run(
                db => db.query(
                    `INSERT INTO public.${ALERTS_TABLE}
                        (account_email, rules, last_sent_at, last_test_at_ms, last_sent_by_key, history, updated_at)
                     VALUES ($1, $2::jsonb, $3, $4, $5::jsonb, $6::jsonb, $7)
                     ON CONFLICT (account_email) DO UPDATE SET
                        rules = EXCLUDED.rules,
                        last_sent_at = EXCLUDED.last_sent_at,
                        last_test_at_ms = EXCLUDED.last_test_at_ms,
                        last_sent_by_key = EXCLUDED.last_sent_by_key,
                        history = EXCLUDED.history,
                        updated_at = EXCLUDED.updated_at`,
                    [
                        payload.account_email,
                        JSON.stringify(payload.rules),
                        payload.last_sent_at,
                        payload.last_test_at_ms,
                        JSON.stringify(payload.last_sent_by_key),
                        JSON.stringify(payload.history),
                        payload.updated_at,
                    ],
                ),
                async client => {
                    const { error } = await client
                        .from(ALERTS_TABLE)
                        .upsert(payload, { onConflict: 'account_email' });
                    if (error) throw error;
                },
            );
            return record;
        },
        async listEnabledAccounts() {
            const rows = await run(
                async db => (await db.query(
                    `SELECT account_email, rules, last_sent_at, last_test_at_ms, last_sent_by_key, history, updated_at
                     FROM public.${ALERTS_TABLE}
                     WHERE (rules->>'enabled') = 'true'`,
                )).rows,
                async client => {
                    const { data, error } = await client
                        .from(ALERTS_TABLE)
                        .select('account_email,rules,last_sent_at,last_test_at_ms,last_sent_by_key,history,updated_at')
                        .eq('rules->>enabled', 'true');
                    if (error) throw error;
                    return data || [];
                },
            );
            const accounts = {};
            for (const row of rows || []) {
                const email = normEmail(row.account_email);
                if (email) accounts[email] = rowToRecord(row);
            }
            return accounts;
        },
    };
}

const defaultAlertsDb = createAlertsDatabaseAdapter();

const DEFAULT_RULES = Object.freeze({
    enabled: false,
    usdMxnAbove: 19.8,
    usdMxnBelow: 18.2,
    cornUsdTonAbove: 215,
    soyUsdTonAbove: 390,
    nlpRiskMinScore: 65,
    paritySpreadPct: 20,
    species: ['cerdo', 'res', 'pollo', 'huevo'],
    cooldownHours: 12,
});

function normEmail(email) {
    return String(email || '').trim().toLowerCase();
}

function clampNum(val, min, max, fallback) {
    const n = Number(val);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, Number(n.toFixed(2))));
}

function sanitizeRules(input = {}, existing = null) {
    const base = { ...DEFAULT_RULES, ...(existing || {}) };
    const rawSpecies = Array.isArray(input.species) ? input.species : base.species;
    const species = [...new Set(rawSpecies.map(s => String(s || '').toLowerCase()).filter(s => VALID_SPECIES.includes(s)))];
    return {
        enabled: typeof input.enabled === 'boolean' ? input.enabled : Boolean(base.enabled),
        usdMxnAbove: input.usdMxnAbove === '' || input.usdMxnAbove === null
            ? null
            : clampNum(input.usdMxnAbove ?? base.usdMxnAbove, 10, 40, DEFAULT_RULES.usdMxnAbove),
        usdMxnBelow: input.usdMxnBelow === '' || input.usdMxnBelow === null
            ? null
            : clampNum(input.usdMxnBelow ?? base.usdMxnBelow, 10, 40, DEFAULT_RULES.usdMxnBelow),
        cornUsdTonAbove: input.cornUsdTonAbove === '' || input.cornUsdTonAbove === null
            ? null
            : clampNum(input.cornUsdTonAbove ?? base.cornUsdTonAbove, 80, 600, DEFAULT_RULES.cornUsdTonAbove),
        soyUsdTonAbove: input.soyUsdTonAbove === '' || input.soyUsdTonAbove === null
            ? null
            : clampNum(input.soyUsdTonAbove ?? base.soyUsdTonAbove, 150, 900, DEFAULT_RULES.soyUsdTonAbove),
        nlpRiskMinScore: clampNum(input.nlpRiskMinScore ?? base.nlpRiskMinScore, 25, 95, DEFAULT_RULES.nlpRiskMinScore),
        paritySpreadPct: clampNum(input.paritySpreadPct ?? base.paritySpreadPct, 5, 150, DEFAULT_RULES.paritySpreadPct),
        species: species.length ? species : [...VALID_SPECIES],
        cooldownHours: Math.round(clampNum(input.cooldownHours ?? base.cooldownHours, 4, 72, DEFAULT_RULES.cooldownHours)),
    };
}

function loadStore() {
    const candidates = STORE_FILE === LEGACY_STORE_FILE ? [STORE_FILE] : [STORE_FILE, LEGACY_STORE_FILE];
    for (const filePath of candidates) {
        if (!fs.existsSync(filePath)) continue;
        try {
            const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
            if (parsed && typeof parsed === 'object' && parsed.accounts && !Array.isArray(parsed.accounts)) return parsed;
        } catch (error) {
            try {
                fs.copyFileSync(filePath, `${filePath}.corrupt.${Date.now()}`);
            } catch { /* backup opcional */ }
            throw Object.assign(new Error('El almacén de alertas está temporalmente corrupto o inaccesible.'), {
                status: 503,
                code: 'ALERTS_STORE_CORRUPT',
                cause: error,
            });
        }
    }
    return { version: 1, accounts: {} };
}

function saveStoreSync(store) {
    fs.mkdirSync(path.dirname(STORE_FILE), { recursive: true });
    const tmp = `${STORE_FILE}.${crypto.randomUUID()}.tmp`;
    try {
        fs.writeFileSync(tmp, JSON.stringify(store, null, 2), { encoding: 'utf8', mode: 0o600 });
        fs.renameSync(tmp, STORE_FILE);
    } catch (error) {
        try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch { /* noop */ }
        throw error;
    }
}

async function saveStoreAtomic(store) {
    fs.mkdirSync(path.dirname(STORE_FILE), { recursive: true });
    const tmp = `${STORE_FILE}.${crypto.randomUUID()}.tmp`;
    try {
        await fs.promises.writeFile(tmp, JSON.stringify(store, null, 2), { encoding: 'utf8', mode: 0o600 });
        await atomicFileReplace(tmp, STORE_FILE);
    } catch (error) {
        try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch { /* noop */ }
        throw error;
    }
}

function formatAccountConfig(email, record) {
    return {
        accountEmail: email,
        rules: sanitizeRules({}, record?.rules),
        updatedAt: record?.updatedAt || null,
        lastSentAt: record?.lastSentAt || null,
        history: Array.isArray(record?.history) ? record.history.slice(0, 10) : [],
    };
}

function getAccountAlertConfig(accountEmail) {
    const email = normEmail(accountEmail);
    if (!email) return null;
    const store = loadStore();
    return formatAccountConfig(email, store.accounts[email] || null);
}

async function getAccountAlertConfigAsync(accountEmail, { env = process.env, db = defaultAlertsDb } = {}) {
    const email = normEmail(accountEmail);
    if (!email) return null;
    if (resolveAlertStoreMode(env) === 'database') {
        try {
            const record = await db.getAccount(email);
            return formatAccountConfig(email, record);
        } catch (error) {
            if (!isMissingTableOrUnconfigured(error)) throw error;
            if (!_dbTableFallbackLogged) {
                _dbTableFallbackLogged = true;
                console.warn('[proactive-alerts] Tabla proactive_alert_rules no disponible; usando almacén local de respaldo.');
            }
        }
    }
    return getAccountAlertConfig(email);
}

function saveAccountAlertConfig(accountEmail, input = {}) {
    const email = normEmail(accountEmail);
    if (!email) throw Object.assign(new Error('Cuenta no válida.'), { status: 400 });
    const store = loadStore();
    const prev = store.accounts[email] || {};
    const rules = sanitizeRules(input, prev.rules);
    if (rules.usdMxnAbove != null && rules.usdMxnBelow != null && rules.usdMxnBelow >= rules.usdMxnAbove) {
        throw Object.assign(new Error('El piso de USD/MXN debe ser menor que el techo.'), { status: 400 });
    }
    store.accounts[email] = {
        ...prev,
        rules,
        updatedAt: new Date().toISOString(),
        lastSentByKey: prev.lastSentByKey || {},
        history: Array.isArray(prev.history) ? prev.history.slice(0, 20) : [],
    };
    saveStoreSync(store);
    return getAccountAlertConfig(email);
}

async function saveAccountAlertConfigAsync(accountEmail, input = {}, { env = process.env, db = defaultAlertsDb } = {}) {
    const email = normEmail(accountEmail);
    if (!email) throw Object.assign(new Error('Cuenta no válida.'), { status: 400 });
    if (resolveAlertStoreMode(env) === 'database') {
        try {
            const prev = (await db.getAccount(email)) || {};
            const rules = sanitizeRules(input, prev.rules);
            if (rules.usdMxnAbove != null && rules.usdMxnBelow != null && rules.usdMxnBelow >= rules.usdMxnAbove) {
                throw Object.assign(new Error('El piso de USD/MXN debe ser menor que el techo.'), { status: 400 });
            }
            const nextRecord = {
                ...prev,
                rules,
                updatedAt: new Date().toISOString(),
                lastSentByKey: prev.lastSentByKey || {},
                history: Array.isArray(prev.history) ? prev.history.slice(0, 20) : [],
            };
            await db.saveAccount(email, nextRecord);
            return formatAccountConfig(email, nextRecord);
        } catch (error) {
            if (error.status === 400) throw error;
            if (!isMissingTableOrUnconfigured(error)) throw error;
            if (!_dbTableFallbackLogged) {
                _dbTableFallbackLogged = true;
                console.warn('[proactive-alerts] Tabla proactive_alert_rules no disponible; guardando en almacén local de respaldo.');
            }
        }
    }
    return saveAccountAlertConfig(email, input);
}

function readProteinArtifact() {
    const candidates = PROTEIN_ML_FILE === LEGACY_PROTEIN_ML_FILE ? [PROTEIN_ML_FILE] : [PROTEIN_ML_FILE, LEGACY_PROTEIN_ML_FILE];
    for (const filePath of candidates) {
        try {
            if (fs.existsSync(filePath)) return JSON.parse(fs.readFileSync(filePath, 'utf8'));
        } catch { /* intenta respaldo */ }
    }
    return null;
}

function evaluateRulesAgainstLiveMarket(rules, { nowMs = Date.now() } = {}) {
    const artifact = readProteinArtifact();
    const margins = buildLivestockMarginReport({ proteinArtifact: artifact, nowMs });
    const nlpBySpecies = artifact?.nlpEvents?.bySpecies || {};
    const triggered = [];

    const usdMxn = margins?.inputs?.usdMxn ?? null;
    if (usdMxn != null) {
        if (rules.usdMxnAbove != null && usdMxn >= rules.usdMxnAbove) {
            triggered.push({
                key: `fx:above:${rules.usdMxnAbove}`,
                severity: 'ALTA',
                category: 'FX',
                title: `USD/MXN superó tu techo (${usdMxn} >= ${rules.usdMxnAbove})`,
                detail: `Tipo de cambio de referencia en ${usdMxn} MXN/USD. Presiona el costo de ración importada y la paridad de proteínas.`,
            });
        }
        if (rules.usdMxnBelow != null && usdMxn <= rules.usdMxnBelow) {
            triggered.push({
                key: `fx:below:${rules.usdMxnBelow}`,
                severity: 'OPORTUNIDAD',
                category: 'FX',
                title: `USD/MXN cayó debajo de tu piso (${usdMxn} <= ${rules.usdMxnBelow})`,
                detail: `Tipo de cambio en ${usdMxn} MXN/USD. Ventana favorable para coberturas cambiarias y compra de granos/proteína en dólares.`,
            });
        }
    }

    const cornUsdTon = margins?.inputs?.cornUsdTon ?? null;
    if (cornUsdTon != null && rules.cornUsdTonAbove != null && cornUsdTon >= rules.cornUsdTonAbove) {
        triggered.push({
            key: `feed:corn:${rules.cornUsdTonAbove}`,
            severity: 'ALTA',
            category: 'RACIÓN / GRANOS',
            title: `Maíz superó tu techo ($${cornUsdTon} >= $${rules.cornUsdTonAbove} USD/t)`,
            detail: `Referencia de maíz en $${cornUsdTon} USD/t. Presiona el costo de alimento balanceado para cerdo, pollo, res y huevo.`,
        });
    }

    const soyUsdTon = margins?.inputs?.soyUsdTon ?? null;
    if (soyUsdTon != null && rules.soyUsdTonAbove != null && soyUsdTon >= rules.soyUsdTonAbove) {
        triggered.push({
            key: `feed:soy:${rules.soyUsdTonAbove}`,
            severity: 'ALTA',
            category: 'RACIÓN / GRANOS',
            title: `Soya grano (CBOT ZS=F) superó tu techo ($${soyUsdTon} >= $${rules.soyUsdTonAbove} USD/t)`,
            detail: `Referencia de soya en grano (CBOT ZS=F) en $${soyUsdTon} USD/t. Evalúa coberturas o ajuste de escenarios en Escenarios de Ración.`,
        });
    }

    for (const sp of rules.species || VALID_SPECIES) {
        const nlp = nlpBySpecies[sp];
        if (nlp && Number.isFinite(nlp.riskScore) && nlp.riskScore >= rules.nlpRiskMinScore) {
            triggered.push({
                key: `nlp:${sp}:${nlp.riskLevel}`,
                severity: nlp.riskScore >= 75 ? 'CRÍTICA' : 'ALTA',
                category: 'SANIDAD / NLP',
                title: `Alerta NLP en ${sp.toUpperCase()}: ${nlp.riskLevel} (${nlp.riskScore}/100)`,
                detail: `${nlp.dominantType || 'Riesgo sanitario/comercial'} · Sesgo ${nlp.bias} (${nlp.eventCount || 0} noticias).${nlp.topHeadlines?.[0]?.title ? ` Titular: "${nlp.topHeadlines[0].title}".` : ''}`,
            });
        }

        const m = margins?.bySpecies?.[sp];
        const spreadPct = m?.arbitrage?.spreadPct;
        if (m && Number.isFinite(spreadPct) && Math.abs(spreadPct) >= rules.paritySpreadPct) {
            const isDiscount = spreadPct <= -rules.paritySpreadPct;
            triggered.push({
                key: `parity:${sp}:${isDiscount ? 'discount' : 'ceiling'}`,
                severity: isDiscount ? 'OPORTUNIDAD' : 'MEDIA',
                category: 'ARBITRAJE',
                title: `${m.label}: ${isDiscount ? 'Descuento MX' : 'Techo de importación'} (${spreadPct > 0 ? '+' : ''}${spreadPct}%)`,
                detail: `SNIIM México $${m.mexicoPriceMxnKg}/kg vs paridad ${m.arbitrage.originCountry} $${m.arbitrage.landedMxnKg}/kg. Postura: ${m.playbook?.label}.`,
            });
        }
    }

    return {
        evaluatedAt: new Date(nowMs).toISOString(),
        snapshot: {
            usdMxn,
            cornUsdTon: margins?.inputs?.cornUsdTon ?? null,
            soyUsdTon: margins?.inputs?.soyUsdTon ?? null,
        },
        triggered,
    };
}

function escapeHtml(value) {
    return String(value || '')
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function buildAlertEmailContent({ triggered, snapshot, evaluatedAt, isTest = false }) {
    const subject = isTest
        ? `[VALLNews · Prueba] Radar de Alertas Ejecutivas (${triggered.length} señales activas)`
        : `[VALLNews · Alerta Ejecutiva] ${triggered[0]?.title || 'Señal de mercado activa'}`;

    const rowsHtml = triggered.length
        ? triggered.map(item => `
            <tr>
                <td style="padding:12px;border-bottom:1px solid #1e293b;">
                    <div style="font-size:11px;font-weight:700;color:#38bdf8;letter-spacing:.04em;text-transform:uppercase;">${escapeHtml(item.category)} · ${escapeHtml(item.severity)}</div>
                    <div style="font-size:15px;font-weight:700;color:#f8fafc;margin:4px 0;">${escapeHtml(item.title)}</div>
                    <div style="font-size:13px;color:#cbd5e1;line-height:1.45;">${escapeHtml(item.detail)}</div>
                </td>
            </tr>`).join('')
        : `<tr><td style="padding:14px;color:#cbd5e1;font-size:13px;">Ningún umbral superado en este corte. Tu monitor de alertas ejecutivas de VALLNews está activo y operando correctamente.</td></tr>`;

    const html = `<!doctype html><html lang="es"><body style="margin:0;padding:24px;background:#0f172a;font-family:Inter,Arial,sans-serif;color:#f8fafc;">
        <table width="100%" cellpadding="0" cellspacing="0" style="max-width:620px;margin:0 auto;background:#111c32;border:1px solid #1e293b;border-radius:12px;overflow:hidden;">
            <tr><td style="padding:18px 20px;background:#0b1324;border-bottom:1px solid #1e293b;">
                <div style="font-size:11px;font-weight:700;color:#6ee7b7;letter-spacing:.08em;text-transform:uppercase;">VALLNews · Alertas Ejecutivas Proactivas</div>
                <div style="font-size:18px;font-weight:700;color:#ffffff;margin-top:4px;">${isTest ? 'Prueba de entrega y lectura vigente' : 'Señales que requieren tu atención'}</div>
                <div style="font-size:12px;color:#94a3b8;margin-top:4px;">Corte ${escapeHtml(evaluatedAt.slice(0, 16).replace('T', ' '))} UTC · USD/MXN ${snapshot?.usdMxn ?? '—'} · Maíz $${snapshot?.cornUsdTon ?? '—'}/t · Soya $${snapshot?.soyUsdTon ?? '—'}/t</div>
            </td></tr>
            ${rowsHtml}
            <tr><td style="padding:14px 20px;background:#0b1324;font-size:11px;color:#94a3b8;">
                Señales generadas con datos verificados de VALLNews (SNIIM, USDA, CBOT, Radar NLP MARRANAS). Puedes ajustar tus umbrales en Configuración → Alertas ejecutivas.
            </td></tr>
        </table>
    </body></html>`;

    const text = [
        `VALLNews · Alertas Ejecutivas (${evaluatedAt})`,
        `USD/MXN: ${snapshot?.usdMxn ?? '—'} | Maíz: $${snapshot?.cornUsdTon ?? '—'}/t | Soya: $${snapshot?.soyUsdTon ?? '—'}/t`,
        '',
        ...(triggered.length
            ? triggered.map(item => `[${item.category} · ${item.severity}] ${item.title}\n${item.detail}`)
            : ['Ningún umbral superado en este corte. Tu monitor está activo.']),
    ].join('\n');

    return { subject, html, text };
}

async function dispatchProactiveAlerts({ accountEmail = null, force = false, nowMs = Date.now(), env = process.env, db = defaultAlertsDb } = {}) {
    const flightKey = accountEmail ? normEmail(accountEmail) : '__all__';
    if (_dispatchInFlight.has(flightKey)) {
        return _dispatchInFlight.get(flightKey);
    }
    const job = (async () => {
        const mailStatus = reportMailStatus(env);
        let useDatabase = resolveAlertStoreMode(env) === 'database';
        let accountsMap = {};
        if (useDatabase) {
            try {
                if (accountEmail) {
                    const email = normEmail(accountEmail);
                    if (email) {
                        const rec = await db.getAccount(email);
                        if (rec) accountsMap[email] = rec;
                    }
                } else {
                    accountsMap = await db.listEnabledAccounts();
                }
            } catch (error) {
                if (!isMissingTableOrUnconfigured(error)) throw error;
                useDatabase = false;
                accountsMap = loadStore().accounts;
            }
        } else {
            accountsMap = loadStore().accounts;
        }
        const targets = accountEmail
            ? [normEmail(accountEmail)].filter(Boolean)
            : Object.keys(accountsMap).filter(email => accountsMap[email]?.rules?.enabled);

        const results = [];
        const transport = mailStatus.configured && (force || mailAutomationEnabled(env)) ? mailTransport(env) : null;
        const from = mailSender(env);

        for (const email of targets) {
            const record = accountsMap[email] || { rules: sanitizeRules({}), lastSentByKey: {}, history: [] };
            const rules = sanitizeRules({}, record.rules);

            if (force) {
                const lastTestMs = Math.max(
                    Number(_lastTestByAccount.get(email) || 0),
                    Number(record.lastTestAtMs || 0),
                );
                const remainingMs = TEST_COOLDOWN_MS - (nowMs - lastTestMs);
                if (lastTestMs > 0 && remainingMs > 0) {
                    results.push({
                        accountEmail: email,
                        sent: false,
                        reason: 'TEST_COOLDOWN',
                        retryAfterSeconds: Math.max(1, Math.ceil(remainingMs / 1000)),
                        error: 'Espera al menos un minuto antes de enviar otra prueba de alerta.',
                    });
                    continue;
                }
            }

            const evaluation = evaluateRulesAgainstLiveMarket(rules, { nowMs });

            const cooldownMs = (rules.cooldownHours || 12) * 3_600_000;
            const lastByKey = { ...(record.lastSentByKey || {}) };
            const due = force
                ? evaluation.triggered
                : evaluation.triggered.filter(item => !lastByKey[item.key] || (nowMs - lastByKey[item.key]) >= cooldownMs);

            if (!force && !due.length) {
                results.push({ accountEmail: email, sent: false, reason: 'NO_DUE_ALERTS', triggeredCount: evaluation.triggered.length });
                continue;
            }

            const emailPayload = buildAlertEmailContent({
                triggered: due,
                snapshot: evaluation.snapshot,
                evaluatedAt: evaluation.evaluatedAt,
                isTest: force,
            });

            if (!transport || !from) {
                results.push({
                    accountEmail: email,
                    sent: false,
                    reason: 'MAIL_NOT_CONFIGURED',
                    missing: mailStatus.missing,
                    triggeredCount: due.length,
                    subject: emailPayload.subject,
                    triggered: due,
                });
                continue;
            }

            try {
                const info = await transport.sendMail({
                    from: `VALLNews Alertas <${from}>`,
                    to: email,
                    subject: emailPayload.subject,
                    html: emailPayload.html,
                    text: emailPayload.text,
                });
                const sentAt = new Date(nowMs).toISOString();
                if (force) _lastTestByAccount.set(email, nowMs);
                // Recargar antes de guardar para no sobrescribir cambios concurrentes de reglas.
                if (useDatabase) {
                    const latestRecord = (await db.getAccount(email)) || record;
                    const mergedLastByKey = { ...(latestRecord.lastSentByKey || {}) };
                    for (const item of due) mergedLastByKey[item.key] = nowMs;
                    await db.saveAccount(email, {
                        ...latestRecord,
                        rules: sanitizeRules({}, latestRecord.rules || rules),
                        updatedAt: latestRecord.updatedAt || sentAt,
                        lastSentAt: sentAt,
                        ...(force ? { lastTestAtMs: nowMs } : {}),
                        lastSentByKey: mergedLastByKey,
                        history: [
                            { sentAt, subject: emailPayload.subject, count: due.length, isTest: force },
                            ...(Array.isArray(latestRecord.history) ? latestRecord.history : []),
                        ].slice(0, 20),
                    });
                } else {
                    const freshStore = loadStore();
                    const latestRecord = freshStore.accounts[email] || record;
                    const mergedLastByKey = { ...(latestRecord.lastSentByKey || {}) };
                    for (const item of due) mergedLastByKey[item.key] = nowMs;
                    freshStore.accounts[email] = {
                        ...latestRecord,
                        rules: sanitizeRules({}, latestRecord.rules || rules),
                        lastSentAt: sentAt,
                        ...(force ? { lastTestAtMs: nowMs } : {}),
                        lastSentByKey: mergedLastByKey,
                        history: [
                            { sentAt, subject: emailPayload.subject, count: due.length, isTest: force },
                            ...(Array.isArray(latestRecord.history) ? latestRecord.history : []),
                        ].slice(0, 20),
                    };
                    await saveStoreAtomic(freshStore);
                }
                results.push({ accountEmail: email, sent: true, messageId: info?.messageId || null, triggeredCount: due.length });
            } catch (error) {
                const safeErr = mailFailure(error);
                console.error('[proactive-alerts] delivery failed:', safeErr.code);
                results.push({
                    accountEmail: email,
                    sent: false,
                    reason: 'DELIVERY_FAILED',
                    code: safeErr.code,
                    error: safeErr.message,
                    triggeredCount: due.length,
                });
            }
        }

        transport?.close?.();
        return {
            evaluatedAt: new Date(nowMs).toISOString(),
            mailConfigured: mailStatus.configured,
            results,
        };
    })().finally(() => {
        _dispatchInFlight.delete(flightKey);
    });
    _dispatchInFlight.set(flightKey, job);
    return job;
}

module.exports = {
    DEFAULT_RULES,
    resolveAlertStoreMode,
    createAlertsDatabaseAdapter,
    getAccountAlertConfig,
    getAccountAlertConfigAsync,
    saveAccountAlertConfig,
    saveAccountAlertConfigAsync,
    evaluateRulesAgainstLiveMarket,
    dispatchProactiveAlerts,
};
