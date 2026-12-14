'use strict';
process.env.NODE_ENV = 'test';
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm'), assert = require('node:assert/strict'), express = require('express');
const { createRequire } = require('node:module');
const file = path.resolve(__dirname, '../backend/routes/admin-ml.js'), realRequire = createRequire(file), box = { exports: {} };
let reads = 0, writes = 0;
const health = { health: { status: 'ok' }, laboratory: { families: [], localActionsEnabled: true } };
vm.runInNewContext(fs.readFileSync(file, 'utf8'), { module: box, console, process, setImmediate,
    require(name) {
        if (name === './auth') return {
            verifyToken(req, res, next) { if (!req.get('x-fixture-role')) return res.status(401).json({ success: false }); req.user = { role: req.get('x-fixture-role') }; next(); },
            requireProfileAdmin(req, res, next) { if (req.user.role !== 'admin') return res.status(403).json({ success: false }); next(); },
        };
        if (name === '../ml/ml-health') return { loadMlOperations() { reads++; return health; } };
        if (name === '../ml/ml-operations-store') return { mlOperationsStore: { review() { writes++; }, swap() { throw Object.assign(Error('Aún no hay evidencia suficiente.'), { status: 409 }); } } };
        return realRequire(name);
    },
});
async function main() {
    const app = express(); app.use('/api', box.exports);
    const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    const base = 'http://127.0.0.1:' + server.address().port + '/api';
    const request = (route, role, body) => fetch(base + route, { method: body ? 'POST' : 'GET', headers: { ...(role ? { 'x-fixture-role': role } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    try {
        for (const [role, status] of [[null, 401], ['user', 403]]) {
            assert.equal((await request('/admin/ml-operations', role)).status, status);
            assert.equal((await request('/admin/ml-lab/review', role, {})).status, status);
        }
        assert.equal(reads, 0); assert.equal(writes, 0);
        const get = await request('/admin/ml-operations', 'admin'); assert.equal(get.status, 200);
        assert.equal(get.headers.get('cache-control'), 'private, no-store');
        assert.equal((await get.json()).success, true); assert.equal(writes, 0);
        assert.equal((await request('/admin/ml-lab/review', 'admin', {})).status, 200); assert.equal(writes, 1);
        assert.equal((await request('/admin/ml-lab/activate', 'admin', { family: '../../escape', expectedRevision: '0'.repeat(64) })).status, 400);
        assert.equal((await request('/admin/ml-lab/activate', 'admin', { family: 'protein', expectedRevision: '0'.repeat(64) })).status, 409);
        assert.equal((await request('/admin/ml-lab/unsupported', 'admin', {})).status, 404);
        assert.equal(writes, 1);
        console.log('ML HTTP: anónimo 401, usuario 403, administrador autorizado, lectura sin mutaciones, no-store y activación bloqueada sin evidencia.');
    } finally { await new Promise(resolve => server.close(resolve)); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
