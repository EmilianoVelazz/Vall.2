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

const fs = require('node:fs');
const path = require('node:path');
const { buildLivestockMarginReport } = require('./livestock-margin-engine');
const { reportMailStatus, mailSender, mailTransport, mailAutomationEnabled } = require('./report-mailer');

const STORE_FILE = path.resolve(__dirname, '../cache/proactive-alert-rules.json');
const PROTEIN_ML_FILE = path.resolve(__dirname, '../cache/protein-ml-forecasts.json');
const VALID_SPECIES = ['cerdo', 'res', 'pollo', 'huevo'];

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
    try {
        const parsed = JSON.parse(fs.readFileSync(STORE_FILE, 'utf8'));
        if (parsed && typeof parsed === 'object' && parsed.accounts) return parsed;
    } catch { /* primera escritura */ }
    return { version: 1, accounts: {} };
}

function saveStore(store) {
    fs.mkdirSync(path.dirname(STORE_FILE), { recursive: true });
    fs.writeFileSync(STORE_FILE, JSON.stringify(store, null, 2), 'utf8');
}

function getAccountAlertConfig(accountEmail) {
    const email = normEmail(accountEmail);
    if (!email) return null;
    const store = loadStore();
    const record = store.accounts[email] || null;
    return {
        accountEmail: email,
        rules: sanitizeRules({}, record?.rules),
        updatedAt: record?.updatedAt || null,
        lastSentAt: record?.lastSentAt || null,
        history: Array.isArray(record?.history) ? record.history.slice(0, 10) : [],
    };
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
    saveStore(store);
    return getAccountAlertConfig(email);
}

function readProteinArtifact() {
    try {
        return JSON.parse(fs.readFileSync(PROTEIN_ML_FILE, 'utf8'));
    } catch {
        return null;
    }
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
            title: `Pasta de soya superó tu techo ($${soyUsdTon} >= $${rules.soyUsdTonAbove} USD/t)`,
            detail: `Referencia de soya en $${soyUsdTon} USD/t. Evalúa coberturas o ajuste de escenarios en Escenarios de Ración.`,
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

async function dispatchProactiveAlerts({ accountEmail = null, force = false, nowMs = Date.now(), env = process.env } = {}) {
    const mailStatus = reportMailStatus(env);
    const store = loadStore();
    const targets = accountEmail
        ? [normEmail(accountEmail)]
        : Object.keys(store.accounts).filter(email => store.accounts[email]?.rules?.enabled);

    const results = [];
    const transport = mailStatus.configured && (force || mailAutomationEnabled(env)) ? mailTransport(env) : null;
    const from = mailSender(env);

    for (const email of targets) {
        const record = store.accounts[email] || { rules: sanitizeRules({}), lastSentByKey: {}, history: [] };
        const rules = sanitizeRules({}, record.rules);
        const evaluation = evaluateRulesAgainstLiveMarket(rules, { nowMs });

        const cooldownMs = (rules.cooldownHours || 12) * 3_600_000;
        const lastByKey = record.lastSentByKey || {};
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
            for (const item of due) lastByKey[item.key] = nowMs;
            store.accounts[email] = {
                ...record,
                rules,
                lastSentAt: sentAt,
                lastSentByKey: lastByKey,
                history: [
                    { sentAt, subject: emailPayload.subject, count: due.length, isTest: force },
                    ...(Array.isArray(record.history) ? record.history : []),
                ].slice(0, 20),
            };
            saveStore(store);
            results.push({ accountEmail: email, sent: true, messageId: info?.messageId || null, triggeredCount: due.length });
        } catch (error) {
            results.push({ accountEmail: email, sent: false, reason: 'DELIVERY_FAILED', error: error.message, triggeredCount: due.length });
        }
    }

    transport?.close?.();
    return {
        evaluatedAt: new Date(nowMs).toISOString(),
        mailConfigured: mailStatus.configured,
        results,
    };
}

module.exports = {
    DEFAULT_RULES,
    getAccountAlertConfig,
    saveAccountAlertConfig,
    evaluateRulesAgainstLiveMarket,
    dispatchProactiveAlerts,
};
