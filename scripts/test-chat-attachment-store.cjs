'use strict';
const assert = require('node:assert/strict');
const { createChatAttachmentStore } = require('../backend/services/chat-attachment-store');

async function main() {
    let now = Date.now();
    const records = new Map();
    const connect = async () => ({
        async query(sql, values = []) {
            if (/^\s*(BEGIN|COMMIT|ROLLBACK|SELECT pg_advisory_xact_lock)/i.test(sql)) return { rows: [] };
            if (/^\s*DELETE FROM public\.chat_attachments/i.test(sql)) {
                for (const [id, row] of records) {
                    if (Date.parse(row.expires_at) <= Date.parse(values[0])) records.delete(id);
                }
                return { rows: [] };
            }
            if (/SELECT COUNT\(\*\)::int AS count/i.test(sql)) {
                const active = [...records.values()].filter(row => Date.parse(row.expires_at) > Date.parse(new Date(now).toISOString()));
                const owned = active.filter(row => row.owner_hash === values[0]);
                return { rows: [{
                    count: active.length,
                    bytes: active.reduce((sum, row) => sum + row.stored_bytes, 0),
                    owner_count: owned.length,
                    owner_bytes: owned.reduce((sum, row) => sum + row.stored_bytes, 0),
                }] };
            }
            if (/INSERT INTO public\.chat_attachments/i.test(sql)) {
                const [id, owner_hash, name, type, size_bytes, stored_bytes, content_base64, expires_at] = values;
                records.set(id, { id, owner_hash, name, type, size_bytes, stored_bytes, content_base64, expires_at });
                return { rows: [] };
            }
            if (/SELECT id, name, type, size_bytes AS size/i.test(sql)) {
                const [id, owner_hash, timestamp] = values;
                const row = records.get(id);
                if (!row || row.owner_hash !== owner_hash || Date.parse(row.expires_at) <= Date.parse(timestamp)) return { rows: [] };
                return { rows: [{ id, name: row.name, type: row.type, size: row.size_bytes, base64: row.content_base64 }] };
            }
            throw new Error(`Consulta no esperada en prueba: ${sql}`);
        },
        async end() {},
    });

    const storeA = createChatAttachmentStore({ mode: 'database', connect, now: () => now });
    const storeB = createChatAttachmentStore({ mode: 'database', connect, now: () => now });
    const item = {
        id: 'a'.repeat(36), owner: 'user-1', name: 'datos.csv',
        type: 'text/csv', size: Buffer.byteLength('mes,precio', 'utf8'), base64: Buffer.from('mes,precio').toString('base64'),
    };
    assert.equal(await storeA.put(item), null);
    assert.deepEqual(await storeB.get(item.id, item.owner), {
        id: item.id, name: item.name, type: item.type, size: item.size, base64: item.base64,
    }, 'otra instancia debe poder recuperar el adjunto guardado');
    assert.equal(await storeB.get(item.id, 'user-2'), undefined, 'otro propietario no debe recuperar el adjunto');
    now += 31 * 60 * 1000;
    assert.equal(await storeB.get(item.id, item.owner), undefined, 'los adjuntos vencidos no deben recuperarse');
    assert.equal(records.size, 0, 'la lectura también debe limpiar los adjuntos vencidos');

    const rpcCalls = [];
    let rpcResult = 'stored';
    const restStore = createChatAttachmentStore({
        mode: 'database',
        connect: async () => null,
        rest: () => ({
            rpc(name, args) {
                rpcCalls.push({ name, args });
                return { abortSignal: async () => ({ data: rpcResult, error: null }) };
            },
        }),
        now: () => now,
    });
    assert.equal(await restStore.put(item), null, 'Supabase REST acepta el resultado almacenado');
    assert.equal(rpcCalls[0].name, 'vall_chat_attachment_put', 'Supabase REST debe usar la reserva atómica');
    assert.equal(rpcCalls[0].args.p_owner_hash, require('../backend/services/chat-attachment-store').ownerHash(item.owner));
    rpcResult = 'owner';
    assert.deepEqual(await restStore.put(item), { rejected: 'owner' }, 'Supabase REST conserva el límite por propietario');
    rpcResult = 'capacity';
    assert.deepEqual(await restStore.put(item), { rejected: 'capacity' }, 'Supabase REST conserva el límite global');
    console.log('Chat attachment shared store: OK (instancias, aislamiento por propietario y TTL).');
}

main().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
