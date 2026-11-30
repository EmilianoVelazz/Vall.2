'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { createMexicoReportStore } = require('../backend/services/mexico-report-store');
const { createUserReportStore } = require('../backend/services/user-report-store');

function makeFakeSupabase(tables) {
    return () => ({
        from(table) {
            const rows = tables[table] || (tables[table] = []);
            const filters = [];
            let orderCol = null;
            let orderAsc = true;
            let maxLimit = Infinity;
            let wantSingle = false;
            const applyFilters = () => rows.filter(row => filters.every(fn => fn(row)));
            const builder = {
                select() { return builder; },
                eq(col, val) { filters.push(r => r[col] === val); return builder; },
                is(col, val) { filters.push(r => (val === null ? r[col] == null : r[col] === val)); return builder; },
                order(col, opts = {}) { orderCol = col; orderAsc = opts.ascending !== false; return builder; },
                limit(n) { maxLimit = n; return builder; },
                maybeSingle() { wantSingle = true; return builder; },
                abortSignal() { return builder; },
                upsert(input, { onConflict = '' } = {}) {
                    const list = Array.isArray(input) ? input : [input];
                    const keys = onConflict.split(',').map(s => s.trim()).filter(Boolean);
                    for (const item of list) {
                        const idx = rows.findIndex(r => keys.every(k => r[k] === item[k]));
                        if (idx >= 0) rows[idx] = { ...rows[idx], ...item };
                        else rows.push({ ...item });
                    }
                    return { abortSignal: () => Promise.resolve({ error: null }) };
                },
                update(patch) {
                    const uFilters = [];
                    const uBuilder = {
                        eq(col, val) { uFilters.push(r => r[col] === val); return uBuilder; },
                        abortSignal() {
                            for (const row of rows) {
                                if (uFilters.every(fn => fn(row))) Object.assign(row, patch);
                            }
                            return Promise.resolve({ error: null });
                        },
                    };
                    return uBuilder;
                },
                delete() {
                    const dFilters = [];
                    const dBuilder = {
                        eq(col, val) { dFilters.push(r => r[col] === val); return dBuilder; },
                        abortSignal() {
                            for (let i = rows.length - 1; i >= 0; i--) {
                                if (dFilters.every(fn => fn(rows[i]))) rows.splice(i, 1);
                            }
                            return Promise.resolve({ error: null });
                        },
                    };
                    return dBuilder;
                },
                then(resolve, reject) {
                    try {
                        let matched = applyFilters();
                        if (orderCol) {
                            matched = [...matched].sort((a, b) => String(a[orderCol]).localeCompare(String(b[orderCol])) * (orderAsc ? 1 : -1));
                        }
                        if (Number.isFinite(maxLimit)) matched = matched.slice(0, maxLimit);
                        const data = wantSingle ? (matched[0] || null) : matched;
                        resolve({ data, error: null });
                    } catch (err) {
                        reject(err);
                    }
                },
            };
            return builder;
        },
    });
}

async function testMexicoDbPersistence(tmpDir) {
    const tables = { mexico_executive_reports: [] };
    const clientFactory = makeFakeSupabase(tables);
    const fileA = path.join(tmpDir, 'mx-a.json');
    const fileB = path.join(tmpDir, 'mx-b.json');
    const generatedAt = '2026-11-30T12:00:00.000Z';
    const reports = ['mx_overview', 'mx_bolsa', 'mx_proteins', 'mx_production'].map(key => ({
        key,
        title: `Informe ${key}`,
        summary: `Resumen de ${key}`,
        sections: [{ heading: 'Corte', text: `Evidencia de ${key}` }],
    }));

    const writer = createMexicoReportStore({ file: fileA, clientFactory });
    const saved = await writer.save({ reports, generatedAt });
    assert.equal(saved.persistence, 'supabase-service-role');
    assert.equal(tables.mexico_executive_reports.length, 4);

    // Cold start on fresh container (fileB does not exist on disk): loads from Supabase
    const reader = createMexicoReportStore({ file: fileB, clientFactory });
    const loaded = await reader.load();
    assert.equal(loaded.persistence, 'supabase-service-role');
    assert.equal(loaded.reports.length, 4);
    assert.equal(loaded.reports[0].key, 'mx_overview');
    assert.equal(loaded.generatedAt, generatedAt);

    // PostgreSQL fallback when REST fails
    const fileC = path.join(tmpDir, 'mx-c.json');
    const failingRest = () => ({ from: () => ({ select: () => ({ order: () => ({ abortSignal: () => Promise.reject(new Error('REST_DOWN')) }) }) }) });
    const fakePg = async () => ({
        query: async () => ({ rows: tables.mexico_executive_reports }),
        end: async () => {},
    });
    const pgReader = createMexicoReportStore({ file: fileC, clientFactory: failingRest, connect: fakePg });
    const pgLoaded = await pgReader.load();
    assert.equal(pgLoaded.persistence, 'supabase-postgres');
    assert.equal(pgLoaded.reports.length, 4);
}

async function testUserReportDbPersistence(tmpDir) {
    const tables = { user_report_editions: [] };
    const clientFactory = makeFakeSupabase(tables);
    const dirA = path.join(tmpDir, 'editions-a');
    const dirB = path.join(tmpDir, 'editions-b');

    const storeA = createUserReportStore({ directory: dirA, clientFactory });
    assert.equal(storeA.storage, 'database');

    const owner = 'director@empresa.mx';
    const otherOwner = 'otro@empresa.mx';
    const creationId = crypto.randomUUID();
    const baseDoc = { title: 'Comité de Proteínas', summary: 'Resumen semanal de márgenes.', sections: [{ heading: 'Análisis', text: 'Detalle operativo.' }] };

    // Create with creationId
    const created = await storeA.save(owner, { creationId, report: baseDoc });
    assert.equal(created.editionId, creationId);
    assert.equal(created.editionVersion, 1);

    // Idempotent retry returns same edition
    const retried = await storeA.save(owner, { creationId, report: baseDoc });
    assert.equal(retried.editionId, created.editionId);
    assert.equal(retried.editionVersion, 1);

    // Different content with same creationId throws 409 REPORT_CREATION_CONFLICT
    await assert.rejects(
        () => storeA.save(owner, { creationId, report: { ...baseDoc, summary: 'Texto distinto.' } }),
        err => err.status === 409 && err.code === 'REPORT_CREATION_CONFLICT',
    );

    // Cold-start instance (dirB empty) reads from DB and enforces owner isolation
    const storeB = createUserReportStore({ directory: dirB, clientFactory });
    const listed = await storeB.list(owner);
    assert.equal(listed.length, 1);
    assert.equal(listed[0].editionId, creationId);
    assert.equal((await storeB.list(otherOwner)).length, 0);
    assert.equal(await storeB.get(otherOwner, creationId), null);

    // Update with optimistic concurrency check
    const updated = await storeB.save(owner, { id: creationId, version: 1, report: { ...baseDoc, title: 'Comité Actualizado' } });
    assert.equal(updated.editionVersion, 2);
    await assert.rejects(
        () => storeB.save(owner, { id: creationId, version: 1, report: baseDoc }),
        err => err.status === 409,
    );

    // Remove creates tombstone; retry of same creationId throws 410 REPORT_CREATION_REMOVED
    await storeB.remove(owner, { id: creationId, version: 2 });
    assert.equal((await storeB.list(owner)).length, 0);
    assert.equal(await storeB.get(owner, creationId), null);
    await assert.rejects(
        () => storeB.save(owner, { creationId, report: baseDoc }),
        err => err.status === 410 && err.code === 'REPORT_CREATION_REMOVED',
    );
}

async function main() {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vall-db-store-test-'));
    try {
        await testMexicoDbPersistence(tmpDir);
        await testUserReportDbPersistence(tmpDir);
        console.log('Report DB persistence (Mexico + User editions): OK · Supabase REST, PostgreSQL fallback, cold start, owner isolation, optimistic lock and tombstones verified.');
    } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
    }
}

main().catch(err => {
    console.error(err);
    process.exit(1);
});
