'use strict';

// Integración voluntaria con Dokploy: sólo registros sintéticos, eliminados
// por sus UUID exactos al terminar. No consulta perfiles ni filas de usuarios.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const path = require('node:path');
const { createClient } = require('@supabase/supabase-js');

async function main() {
    assert(process.argv.includes('--dokploy'), 'Usa --dokploy para probar la base remota.');
    require('dotenv').config({ path: path.resolve(__dirname, '../backend/.env'), quiet: true });
    require('../backend/lib/tls-trust').configureSystemTrust();
    const base = process.env.SUPABASE_URL;
    assert.equal(base?.replace(/\/$/, ''), 'https://vallnews.com/_data');
    assert(process.env.SUPABASE_SERVICE_ROLE_KEY, 'Falta la conexión privada del servidor.');
    const client = createClient(base, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
    const { createBillingStore } = require('../backend/services/billing-store');
    const store = createBillingStore({ mode: 'database', client });
    const owner = crypto.createHash('sha256').update('billing-integration-' + crypto.randomUUID()).digest('hex');
    const other = crypto.createHash('sha256').update('billing-other-' + crypto.randomUUID()).digest('hex');
    const methodId = crypto.randomUUID(), simulationId = crypto.randomUUID();
    let cleanupPassed = false;
    try {
        for (const table of ['billing_accounts', 'billing_payment_methods', 'billing_simulations']) {
            const { error } = await client.from(table).select('owner_hash').limit(0).abortSignal(AbortSignal.timeout(10000));
            assert.equal(error, null, 'La tabla debe estar disponible mediante la API privada.');
            const anonymous = await fetch(base + '/rest/v1/' + table + '?select=owner_hash&limit=0', { signal: AbortSignal.timeout(10000) });
            assert([401, 403].includes(anonymous.status), 'El acceso anónimo debe estar cerrado.');
        }
        await store.insert('billing_payment_methods', owner, {
            id: methodId, provider: 'demo', provider_ref: 'demo_visa', brand: 'visa', last4: '4242',
            exp_month: 12, exp_year: 2035, scenario: 'approved', consent_version: 'save-method-test-v1',
        });
        assert.equal((await createBillingStore({ mode: 'database', client }).list('billing_payment_methods', owner, { id: methodId })).length, 1);
        assert.equal((await store.list('billing_payment_methods', other, { id: methodId })).length, 0);
        await store.remove(other, methodId);
        assert.equal((await store.list('billing_payment_methods', owner, { id: methodId })).length, 1);
        const receipt = { id: simulationId, plan_id: 'plus', amount: 130000, currency: 'MXN', status: 'succeeded',
            payment_method_id: methodId, brand: 'visa', last4: '4242', idempotency_key: crypto.randomUUID(),
            request_digest: crypto.createHash('sha256').update('fixture').digest('hex'), simulated: true };
        await store.insert('billing_simulations', owner, receipt);
        assert.equal((await store.list('billing_simulations', owner, { id: simulationId }))[0].amount, 130000);
        await assert.rejects(store.insert('billing_simulations', owner, { ...receipt, id: crypto.randomUUID() }), e => e.code === 'BILLING_CONFLICT');
        const invalid = await client.from('billing_simulations').insert({ ...receipt, id: crypto.randomUUID(), owner_hash: owner, idempotency_key: crypto.randomUUID(), amount: 1 }).abortSignal(AbortSignal.timeout(10000));
        assert.equal(invalid.error?.code, '23514', 'La base también rechaza importes alterados.');
    } finally {
        for (const [table, id] of [['billing_simulations', simulationId], ['billing_payment_methods', methodId]]) {
            const { error } = await client.from(table).delete().eq('owner_hash', owner).eq('id', id).abortSignal(AbortSignal.timeout(10000));
            assert.equal(error, null, 'No se pudo limpiar un registro sintético.');
            assert.equal((await store.list(table, owner, { id })).length, 0);
        }
        cleanupPassed = true;
    }
    console.log(JSON.stringify({ passed: true, dokploy: true, privateTables: 3, persistence: true, ownerIsolation: true, serverPrices: true, idempotency: true, syntheticRowsRemoved: cleanupPassed, realPayments: false }));
}
main().catch(error => { console.error('Verificación de pagos en Dokploy:', error.code || error.name); process.exitCode = 1; });
