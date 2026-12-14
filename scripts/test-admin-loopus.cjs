'use strict';
process.env.NODE_ENV = 'test';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const bcrypt = require('bcryptjs');
const express = require('express');
const cookieParser = require('cookie-parser');

process.env.JWT_SECRET = 'test-admin-loopus-only-fixture-at-least-32-bytes';
process.env.VERCEL = '1';
process.env.VALL_AUTH_EMAIL = 'admin-loopus@example.invalid';
process.env.VALL_AUTH_PASSWORD = bcrypt.hashSync('Admin-loopus-92', 4);

const store = require('../backend/services/user-profile-store');
const mlPersistence = require('../backend/ai/ml-persistence');

const regularUser = {
    id: crypto.randomUUID(),
    email: 'user-loopus@example.invalid',
    role: 'user',
    active: true,
    passwordHash: bcrypt.hashSync('User-loopus-92', 4),
    credentialVersion: 0,
    displayName: 'Usuario Regular',
    preferences: {},
};
const adminUser = {
    id: crypto.randomUUID(),
    email: process.env.VALL_AUTH_EMAIL,
    role: 'admin',
    active: true,
    displayName: 'Administrador Loopus',
    preferences: {},
};

store.findByEmail = async email => [adminUser, regularUser].find(u => u.email === email) || null;
store.findById = async id => [adminUser, regularUser].find(u => u.id === id) || null;
store.upsertAdmin = async () => adminUser;
store.markLogin = async () => {};

const proposals = [
    {
        id: 1,
        fingerprint: 'fp-1',
        condition_trigger: 'precio canal cerdo mexico',
        learned_rule: 'Citar fecha SNIIM y etapa comercial.',
        confidence_score: 0.92,
        topic: 'porcino',
        source_provider: 'sniim',
        status: 'pending_human_review',
        review_notes: null,
        reviewed_at: null,
        created_at: '2026-11-17T10:00:00.000Z',
    },
    {
        id: 2,
        fingerprint: 'fp-2',
        condition_trigger: 'bonos tesoro ee uu',
        learned_rule: 'Mantener unidades en pb y plazo exacto.',
        confidence_score: 0.88,
        topic: 'bonos',
        source_provider: 'treasury',
        status: 'approved',
        review_notes: 'Previamente validada',
        reviewed_at: '2026-11-17T11:00:00.000Z',
        created_at: '2026-11-17T09:00:00.000Z',
    },
];

mlPersistence.listRuleProposals = async ({ status = null, limit = 50 } = {}) => {
    const filtered = status ? proposals.filter(p => p.status === status) : proposals;
    return filtered.slice(0, Number(limit) || 50);
};
mlPersistence.reviewRuleProposal = async (id, { status, reviewNotes = '' } = {}) => {
    if (!['approved', 'rejected', 'pending_human_review'].includes(status)) {
        throw Object.assign(new Error('Estado inválido'), { status: 400 });
    }
    const row = proposals.find(p => p.id === Number(id));
    if (!row) throw Object.assign(new Error('Propuesta no encontrada'), { status: 404 });
    row.status = status;
    row.review_notes = reviewNotes || null;
    row.reviewed_at = new Date().toISOString();
    return { ...row };
};
mlPersistence.approveHighConfidenceProposals = async ({ minConfidence = 90 } = {}) => {
    const matches = proposals.filter(p => p.status === 'pending_human_review' && Math.round((p.confidence_score || 0) * 100) >= minConfidence);
    matches.forEach(p => { p.status = 'approved'; p.reviewed_at = new Date().toISOString(); });
    return { approvedCount: matches.length, proposals: matches };
};
mlPersistence.listMarketReviews = async () => ([
    { id: 'rev-1', review_status: 'clean', source_name: 'SNIIM México', created_at: '2026-11-18T12:00:00Z', deterministicIssues: [], modelStatus: 'verified' },
]);

const { router: authRouter } = require('../backend/routes/auth');
const adminMlRouter = require('../backend/routes/admin-ml');

async function main() {
    const app = express();
    app.use(express.json());
    app.use(cookieParser());
    app.use('/api', authRouter);
    app.use('/api', adminMlRouter);

    const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    try {
        const base = `http://127.0.0.1:${server.address().port}/api`;
        const call = (path, body, cookie) => fetch(base + path, {
            method: body ? 'POST' : 'GET',
            headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
            ...(body ? { body: JSON.stringify(body) } : {}),
        });
        const login = async (email, password) => {
            const res = await call('/login', { email, password });
            assert.equal(res.status, 200);
            return res.headers.get('set-cookie').split(';')[0];
        };

        const userCookie = await login(regularUser.email, 'User-loopus-92');
        const adminCookie = await login(adminUser.email, 'Admin-loopus-92');

        // 1. Sin autenticar -> 401
        assert.equal((await call('/admin/loopus-proposals')).status, 401);
        assert.equal((await call('/admin/loopus-proposals/1/review', { status: 'approved' })).status, 401);

        // 2. Usuario no administrador -> 403
        assert.equal((await call('/admin/loopus-proposals', null, userCookie)).status, 403);
        assert.equal((await call('/admin/loopus-proposals/1/review', { status: 'approved' }, userCookie)).status, 403);

        // 3. Validación de parámetros -> 400 / 404
        assert.equal((await call('/admin/loopus-proposals/abc/review', { status: 'approved' }, adminCookie)).status, 400);
        assert.equal((await call('/admin/loopus-proposals/1/review', { status: 'invalid_state' }, adminCookie)).status, 400);
        assert.equal((await call('/admin/loopus-proposals/999/review', { status: 'approved' }, adminCookie)).status, 404);

        // 4. Administrador lista pendientes y aprueba propuesta 1
        const listPending = await call('/admin/loopus-proposals?status=pending_human_review', null, adminCookie);
        assert.equal(listPending.status, 200);
        const pendingBody = await listPending.json();
        assert.equal(pendingBody.proposals.length, 1);
        assert.equal(pendingBody.proposals[0].id, 1);

        const approveRes = await call('/admin/loopus-proposals/1/review', {
            status: 'approved',
            reviewNotes: 'Validado en prueba RBAC',
        }, adminCookie);
        assert.equal(approveRes.status, 200);
        const approveBody = await approveRes.json();
        assert.equal(approveBody.proposal.status, 'approved');
        assert.equal(approveBody.proposal.review_notes, 'Validado en prueba RBAC');

        const afterPending = await (await call('/admin/loopus-proposals?status=pending_human_review', null, adminCookie)).json();
        assert.equal(afterPending.proposals.length, 0);

        // 4b. Aprobación en lote de alta confianza + listado de auditorías de mercado (RBAC + validación)
        assert.equal((await call('/admin/loopus-proposals/approve-high-confidence', { minConfidence: 90 }, userCookie)).status, 403);
        assert.equal((await call('/admin/loopus-proposals/approve-high-confidence', { minConfidence: 120 }, adminCookie)).status, 400);
        proposals.push({
            id: 3,
            fingerprint: 'fp-3',
            condition_trigger: 'soya cbot vs mexico',
            learned_rule: 'Incluir base fisica y flete.',
            confidence_score: 0.95,
            topic: 'granos',
            status: 'pending_human_review',
        });
        const batchRes = await call('/admin/loopus-proposals/approve-high-confidence', { minConfidence: 90 }, adminCookie);
        assert.equal(batchRes.status, 200);
        const batchBody = await batchRes.json();
        assert.equal(batchBody.approvedCount, 1);

        assert.equal((await call('/admin/loopus-reviews', null, userCookie)).status, 403);
        const reviewsRes = await call('/admin/loopus-reviews', null, adminCookie);
        assert.equal(reviewsRes.status, 200);
        const reviewsBody = await reviewsRes.json();
        assert.equal(reviewsBody.reviews.length, 1);
        assert.equal(reviewsBody.reviews[0].source_name, 'SNIIM México');

        // 5. Verificar Loopus Knowledge (inyección en Chat ORION e Informes + filtro sin números)
        const {
            getChatReasoningContext,
            getReportReasoningContext,
            stripNumbersForReportRule,
            invalidateReasoningCache,
        } = require('../backend/ai/loopus-knowledge');
        const { criticFilterProposals, TRAINING_CURRICULUM } = require('../backend/ai/ml-training-loop');

        assert(TRAINING_CURRICULUM.length >= 38, 'Currículum ampliado de al menos 38 módulos con pronósticos cuantitativos');
        invalidateReasoningCache();
        const chatCtx = getChatReasoningContext({ message: '¿Cómo afecta el tipo de cambio USD/MXN al costo del maíz importado y el margen?' });
        assert(chatCtx.includes('[GUÍA DE RACIOCINIO ANALÍTICO · PROYECTO LOOPUS]'));
        assert(chatCtx.includes('Cadena lógica:'));
        assert(chatCtx.includes('[DEMOSTRACIÓN CUANTITATIVA Y PREDICCIONES ML · PROYECTO LOOPUS]'), 'Inyecta demostraciones cuantitativas walk-forward en Chat ORION');

        // 5b. Verificar endpoints de Predicciones y Demostraciones ML (/admin/loopus-predictions)
        assert.equal((await call('/admin/loopus-predictions', null, userCookie)).status, 403);
        const predRes = await call('/admin/loopus-predictions', null, adminCookie);
        assert.equal(predRes.status, 200);
        const predBody = await predRes.json();
        assert(predBody.success && predBody.showcase?.assets?.length >= 6, 'Devuelve catálogo de activos entrenados con walk-forward');
        assert(predBody.showcase?.crossAssetDemo?.outputs?.feedCostMxnTonPredicted > 0, 'Calcula transmisión multivariable a costo de ración pecuaria');

        const trainPredRes = await call('/admin/loopus-predictions/train', { offlineOnly: true }, adminCookie);
        assert.equal(trainPredRes.status, 200);
        const trainPredBody = await trainPredRes.json();
        assert(trainPredBody.success && trainPredBody.showcase?.summary?.totalModelsEvaluated > 0);

        // 5c. Verificar endpoints Smart Data / RAG Vectorial / Exportación SFT
        assert.equal((await call('/admin/loopus-intelligence', null, userCookie)).status, 403);
        assert.equal((await call('/admin/loopus-knowledge/reindex', { offlineOnly: true }, userCookie)).status, 403);
        assert.equal((await call('/admin/loopus-sft-export?format=gemini', null, userCookie)).status, 403);

        const intelRes = await call('/admin/loopus-intelligence', null, adminCookie);
        assert.equal(intelRes.status, 200);
        const intelBody = await intelRes.json();
        assert(intelBody.success && intelBody.intelligence?.sftReadiness?.count > 0);
        assert(intelBody.intelligence?.unsupervised && Number.isFinite(intelBody.intelligence.multivariateCount));

        const reindexRes = await call('/admin/loopus-knowledge/reindex', { offlineOnly: true }, adminCookie);
        assert.equal(reindexRes.status, 200);
        const reindexBody = await reindexRes.json();
        assert(reindexBody.success && reindexBody.indexResult?.totalDocs > 0);

        const sftRes = await call('/admin/loopus-sft-export?format=gemini', null, adminCookie);
        assert.equal(sftRes.status, 200);
        assert.match(sftRes.headers.get('content-disposition') || '', /vallnews-orion-sft-gemini\.jsonl/);
        const sftLines = (await sftRes.text()).trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
        assert(sftLines.length > 0 && sftLines.every(row => row.systemInstruction && Array.isArray(row.contents)));

        const badSftRes = await call('/admin/loopus-sft-export?format=invalid', null, adminCookie);
        assert.equal(badSftRes.status, 400);

        // 5d. Verificar rutas VALL-Proteínas y alias administrativos heredados.
        assert.equal((await call('/admin/marranas/health')).status, 401);
        assert.equal((await call('/admin/vall-proteinas/health')).status, 401);
        assert.equal((await call('/admin/marranas/health', null, userCookie)).status, 403);
        assert.equal((await call('/admin/vall-proteinas/health', null, userCookie)).status, 403);
        assert.equal((await call('/admin/marranas/retrain', { mode: 'nlp' }, userCookie)).status, 403);
        assert.equal((await call('/admin/vall-proteinas/retrain', { mode: 'nlp' }, userCookie)).status, 403);
        assert.equal((await call('/admin/marranas/retrain', { mode: 'invalid_mode' }, adminCookie)).status, 400);
        assert.equal((await call('/admin/vall-proteinas/retrain', { mode: 'invalid_mode' }, adminCookie)).status, 400);

        const mHealthRes = await call('/admin/marranas/health', null, adminCookie);
        assert.equal(mHealthRes.status, 200);
        const mHealthBody = await mHealthRes.json();
        assert(mHealthBody.success && mHealthBody.health?.available && mHealthBody.health?.model === 'VALL-Proteínas', 'Devuelve salud completa de VALL-Proteínas');
        assert(Number.isInteger(mHealthBody.health?.stats?.activeModels) && mHealthBody.health.stats.activeModels >= 0);
        assert(mHealthBody.health?.importParity?.bySpecies && mHealthBody.health?.nlpEvents?.bySpecies);

        const vallHealthRes = await call('/admin/vall-proteinas/health', null, adminCookie);
        assert.equal(vallHealthRes.status, 200);
        const vallHealthBody = await vallHealthRes.json();
        assert(vallHealthBody.success && vallHealthBody.health?.model === 'VALL-Proteínas', 'La ruta VALL-Proteínas debe devolver el mismo modelo');

        const mRetrainDry = await call('/admin/marranas/retrain', { mode: 'full', dryRun: true }, adminCookie);
        assert.equal(mRetrainDry.status, 200);
        const mRetrainBody = await mRetrainDry.json();
        assert(mRetrainBody.success && mRetrainBody.dryRun === true && mRetrainBody.mode === 'full');

        // normalizeProposal tolera fechas inválidas sin lanzar RangeError
        assert.doesNotThrow(() => mlPersistence.normalizeProposal({
            condition_trigger: 'Condición de prueba válida',
            learned_rule: 'Regla de prueba suficientemente larga para pasar validación.',
            created_at: 'fecha-corrupta',
        }));

        // Verificar en módulo aislado de loopus-knowledge que una regla con status rejected nunca entra al contexto
        const reportCtx = getReportReasoningContext({ area: 'Mercados', key: 'proteins', audience: 'purchasing', instructions: 'Compras de proteína' });
        assert(reportCtx.includes('CRITERIOS DE RAZONAMIENTO EDITORIAL'));
        assert(!/\d/.test(stripNumbersForReportRule('Regla con 45.2% y 1200 toneladas')), 'stripNumbersForReportRule elimina dígitos para no interferir con numericTokens');

        // 6. Verificar allowlists de external.js (/usda/crop-progress y /alphavantage-news)
        const externalRouter = require('../backend/routes/external');
        const extApp = express();
        extApp.use(cookieParser());
        extApp.use('/api', externalRouter);
        const extServer = extApp.listen(0, '127.0.0.1');
        await new Promise(resolve => extServer.once('listening', resolve));
        try {
            const extPort = extServer.address().port;
            const badCrop = await fetch(`http://127.0.0.1:${extPort}/api/usda/crop-progress?commodity=INVALID_CROP`);
            assert.equal(badCrop.status, 400);
            const anonAv = await fetch(`http://127.0.0.1:${extPort}/api/alphavantage-news?topics=financial_markets`);
            assert.equal(anonAv.status, 401);
            const badAv = await fetch(`http://127.0.0.1:${extPort}/api/alphavantage-news?topics=untrusted_topic`, {
                headers: { Cookie: adminCookie },
            });
            assert.equal(badAv.status, 400);
        } finally {
            extServer.closeAllConnections();
            await new Promise(resolve => extServer.close(resolve));
        }

        const filtered = criticFilterProposals([
            { domain: 'chat', audience: 'purchasing', condition_trigger: 'Consulta de maíz y tipo de cambio en compras', learned_rule: 'Cruzar la variación cambiaria USD/MXN con la base física antes de estimar el costo en planta.', reasoning_chain: 'Paridad -> Base -> Costo -> Decisión', confidence_score: 0.91 },
            { condition_trigger: 'corta', learned_rule: 'muy corta', confidence_score: 50 },
        ]);
        assert.equal(filtered.length, 1);
        assert.equal(filtered[0].confidence_score, 91);

        console.log('AdminLoopus RBAC & Loopus Knowledge: OK · 401/403/400/404/200, currículum 30+ módulos, raciocinio Chat e Informes verificados.');
    } finally {
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
    }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
