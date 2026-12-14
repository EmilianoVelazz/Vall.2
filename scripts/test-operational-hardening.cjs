'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const express = require('express');

const { RagRetriever } = require('../backend/ai/rag-retriever');
const { AIOrchestrator } = require('../backend/ai/orchestrator');
const { createReportHistoryStore } = require('../backend/services/report-history-store');
const {
    resolveAlertStoreMode,
    createAlertsDatabaseAdapter,
    getAccountAlertConfigAsync,
    saveAccountAlertConfigAsync,
} = require('../backend/services/proactive-alerts-service');

async function testNewsApiHeaderAndDeduplication() {
    const originalFetch = global.fetch;
    const originalKey = process.env.NEWSAPI_KEY;
    const captured = [];
    try {
        process.env.NEWSAPI_KEY = 'test-newsapi-secret-key';
        global.fetch = async (url, opts) => {
            captured.push({ url: String(url), headers: opts?.headers || {} });
            return { ok: true, json: async () => ({ articles: [{ title: 'Nota prueba', url: 'https://example.com/a' }] }) };
        };
        const retriever = new RagRetriever();
        const articles = await retriever.retrieveLiveNews('precio del cerdo mexico hoy');
        assert.equal(articles.length, 1);
        assert.equal(captured.length, 1);
        assert(!captured[0].url.includes('apiKey='), 'NEWSAPI_KEY must not be exposed in URL query string');
        assert.equal(captured[0].headers['X-Api-Key'], 'test-newsapi-secret-key');

        // Verify retrieve(..., { includeLiveNews: false }) skips live news
        let liveNewsCalls = 0;
        retriever.retrieveDocuments = async () => [];
        retriever.retrieveEvents = async () => [];
        retriever.retrieveEconomic = async () => [];
        retriever.retrieveMarket = async () => ({ rows: [], charts: [], chartRequested: false, chartStatus: 'not_requested' });
        retriever.retrieveMemory = async () => [];
        retriever.retrieveNeuralRules = async () => [];
        retriever.retrieveVectorKnowledge = async () => [];
        retriever.retrieveLiveNews = async () => { liveNewsCalls += 1; return []; };

        await retriever.retrieve('noticias del cerdo', null, { includeLiveNews: false });
        assert.equal(liveNewsCalls, 0, 'includeLiveNews=false must skip retrieveLiveNews');
        await retriever.retrieve('noticias del cerdo', null);
        assert.equal(liveNewsCalls, 1, 'default retrieve must still call retrieveLiveNews');

        // Verify orchestrator suppresses duplicate live news in knowledge_search when needsLiveNews=true
        const seenOptions = [];
        const orchestrator = new AIOrchestrator({
            provider: { isConfigured: () => false },
            retriever: {
                retrieve: async (_q, _u, opts) => {
                    seenOptions.push(opts);
                    return {
                        context: '', chart: null, charts: [], chartRequested: false, chartStatus: 'not_requested',
                        citations: [], sourceCodes: [], retrievedChunks: 0, evidenceCount: 0,
                        retrievalStrategy: 'mock', retrievalLatencyMs: 1, evidenceRecords: [],
                    };
                },
            },
            liveDataGrounder: async () => ({
                context: 'Noticias en vivo', citations: [], sourceCodes: ['newsapi'], available: true, warnings: [], strategy: 'mock',
            }),
        });
        await orchestrator.collectEvidence({
            plan: { needsLiveNews: true },
            retrievalQuery: 'noticias de granos hoy',
            userKeyHash: null,
            directConversion: null,
        });
        assert.deepEqual(seenOptions[0], { includeLiveNews: false }, 'Orchestrator must disable RAG live news when market_research fetches live news');
    } finally {
        global.fetch = originalFetch;
        if (originalKey === undefined) delete process.env.NEWSAPI_KEY;
        else process.env.NEWSAPI_KEY = originalKey;
    }
}

async function testReportHistoryByteBudgetPruning() {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vall-history-budget-'));
    try {
        const payload = 'x'.repeat(25_000);
        const store = createReportHistoryStore({ directory: dir, maxEditionsPerKey: 0, maxTotalBytes: 0 });
        await store.archive([
            { key: 'overview', title: 'Overview 1', generatedAt: '2026-12-01T10:00:00Z', summary: payload },
            { key: 'overview', title: 'Overview 2', generatedAt: '2026-12-02T10:00:00Z', summary: payload },
            { key: 'overview', title: 'Overview 3', generatedAt: '2026-12-03T10:00:00Z', summary: payload },
            { key: 'bonds', title: 'Bonds 1', generatedAt: '2026-12-01T09:00:00Z', summary: payload },
        ], 'finance');
        assert.equal((await store.list({ area: 'finance' })).length, 4);

        // Budget allows ~2 editions (~60 KB), must drop oldest overview editions while preserving newest of BOTH keys.
        const pruned = await store.prune({ maxTotalBytes: 60_000 });
        assert.equal(pruned.removed, 2, 'Should prune the 2 oldest overview editions');
        assert.equal(pruned.kept, 2);
        const remaining = await store.list({ area: 'finance' });
        assert(remaining.some(item => item.key === 'bonds' && item.title === 'Bonds 1'), 'Must keep the only edition of bonds');
        assert(remaining.some(item => item.key === 'overview' && item.title === 'Overview 3'), 'Must keep the newest edition of overview');
    } finally {
        await fs.rm(dir, { recursive: true, force: true });
    }
}

async function testProactiveAlertsDatabasePersistence() {
    assert.equal(resolveAlertStoreMode({ NODE_ENV: 'test', VERCEL: '1' }), 'disk');
    assert.equal(resolveAlertStoreMode({ NODE_ENV: 'production', VERCEL: '1' }), 'database');
    assert.equal(resolveAlertStoreMode({ NODE_ENV: 'production', VERCEL: '1', VALL_REPORT_STORAGE_LOCAL_ONLY: 'true' }), 'disk');
    assert.equal(resolveAlertStoreMode({ VALL_ALERTS_STORE: 'database' }), 'database');

    const rows = new Map();
    const fakePg = {
        async query(sql, params = []) {
            if (/INSERT INTO public\.proactive_alert_rules/i.test(sql)) {
                rows.set(params[0], {
                    account_email: params[0],
                    rules: JSON.parse(params[1]),
                    last_sent_at: params[2],
                    last_test_at_ms: params[3],
                    last_sent_by_key: JSON.parse(params[4]),
                    history: JSON.parse(params[5]),
                    updated_at: params[6],
                });
                return { rows: [] };
            }
            if (/WHERE account_email = \$1/i.test(sql)) {
                const hit = rows.get(params[0]);
                return { rows: hit ? [hit] : [] };
            }
            if (/WHERE \(rules->>'enabled'\) = 'true'/i.test(sql)) {
                return { rows: [...rows.values()].filter(r => r.rules?.enabled === true) };
            }
            return { rows: [] };
        },
        async end() {},
    };

    const db = createAlertsDatabaseAdapter({ connect: async () => fakePg });
    const envDb = { VALL_ALERTS_STORE: 'database' };
    const saved = await saveAccountAlertConfigAsync('Director@Vall.com', {
        enabled: true,
        usdMxnAbove: 20.5,
        usdMxnBelow: 17.5,
        species: ['cerdo', 'pollo'],
    }, { env: envDb, db });
    assert.equal(saved.accountEmail, 'director@vall.com');
    assert.equal(saved.rules.enabled, true);
    assert.equal(saved.rules.usdMxnAbove, 20.5);

    const loaded = await getAccountAlertConfigAsync('director@vall.com', { env: envDb, db });
    assert.equal(loaded.rules.usdMxnBelow, 17.5);
    assert.deepEqual(loaded.rules.species, ['cerdo', 'pollo']);

    const enabled = await db.listEnabledAccounts();
    assert(enabled['director@vall.com'], 'listEnabledAccounts must return enabled account from DB');

    // Missing table (42P01) must fall back cleanly to local disk store without crashing
    const missingTableDb = createAlertsDatabaseAdapter({
        connect: async () => ({
            query: async () => { throw Object.assign(new Error('relation "proactive_alert_rules" does not exist'), { code: '42P01' }); },
            end: async () => {},
        }),
    });
    const fallbackCfg = await getAccountAlertConfigAsync('fallback-check@vall.com', { env: envDb, db: missingTableDb });
    assert.equal(fallbackCfg.accountEmail, 'fallback-check@vall.com');
}

async function testBondYieldsFallbackMetadata() {
    const originalFetch = global.fetch;
    const httpModulePath = require.resolve('../backend/lib/http');
    const externalModulePath = require.resolve('../backend/routes/external');
    const originalHttpExport = require.cache[httpModulePath]?.exports;
    const originalExternalEntry = require.cache[externalModulePath];

    // Mock ../backend/lib/http and global.fetch so all upstream calls fail deterministically
    const baseHttp = require(httpModulePath);
    require.cache[httpModulePath].exports = {
        ...baseHttp,
        externalGet: async () => { throw new Error('simulated upstream outage'); },
        yahooFetch: async () => { throw new Error('simulated upstream outage'); },
    };
    delete require.cache[externalModulePath];

    const app = express();
    const externalRouter = require(externalModulePath);
    app.use('/api', externalRouter);
    const server = http.createServer(app);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    try {
        global.fetch = async (url, ...rest) => {
            if (String(url).startsWith(`http://127.0.0.1:${port}`)) {
                return originalFetch(url, ...rest);
            }
            throw new Error('simulated upstream outage');
        };
        const res = await originalFetch(`http://127.0.0.1:${port}/api/bond-yields`);
        assert.equal(res.status, 200);
        assert.equal(res.headers.get('x-vall-data-status'), 'fallback');
        const body = await res.json();
        const us = body.find(c => c.key === 'us');
        const eu = body.find(c => c.key === 'eu');
        const mx = body.find(c => c.key === 'mx');
        assert(us.bonds.every(b => b.fallback === true && b.isReference === true), 'US fallback bonds must carry fallback=true and isReference=true');
        assert.equal(eu.bonds[0].fallback, true);
        assert.equal(eu.bonds[0].isReference, true);
        assert.equal(mx.bonds[0].fallback, true);
        assert.equal(mx.bonds[0].isReference, true);
    } finally {
        global.fetch = originalFetch;
        if (originalHttpExport) require.cache[httpModulePath].exports = originalHttpExport;
        if (originalExternalEntry) require.cache[externalModulePath] = originalExternalEntry;
        else delete require.cache[externalModulePath];
        await new Promise(resolve => server.close(resolve));
    }
}

async function main() {
    await testNewsApiHeaderAndDeduplication();
    await testReportHistoryByteBudgetPruning();
    await testProactiveAlertsDatabasePersistence();
    await testBondYieldsFallbackMetadata();
    console.log('Operational hardening: NewsAPI dedupe/header, history byte-budget pruning, alerts DB persistence and /bond-yields fallback metadata passed.');
}

main().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
