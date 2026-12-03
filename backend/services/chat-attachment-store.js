'use strict';

const crypto = require('node:crypto');
const { connectDatabase } = require('../lib/database-connection');
const { serverSupabase } = require('../lib/supabase-connection');
const { AttachmentCache } = require('../lib/attachment-cache');

const TABLE = 'chat_attachments';
const MAX_BYTES = 128 * 1024 * 1024;
const PER_OWNER_BYTES = 40 * 1024 * 1024;
const MAX_ITEMS = 200;
const PER_OWNER_ITEMS = 10;

function ownerHash(owner) {
    return crypto.createHash('sha256').update(String(owner)).digest('hex');
}

function createChatAttachmentStore({
    mode = process.env.VALL_CHAT_ATTACHMENT_STORE || (process.env.VERCEL && process.env.NODE_ENV !== 'test' ? 'database' : 'memory'),
    connect = connectDatabase,
    rest = serverSupabase,
    cache = new AttachmentCache(),
    now = Date.now,
} = {}) {
    if (!['database', 'memory'].includes(mode)) throw new Error('Almacén de adjuntos no válido.');

    async function withStore(sqlOperation, restOperation) {
        let database;
        try {
            database = await connect();
            if (database) return await sqlOperation(database);
        } catch (error) {
            const firstError = error;
            try { return await restOperation(rest()); }
            catch (restError) {
                console.error('[chat-attachments] El almacenamiento compartido no está disponible:',
                    restError.code || firstError.code || 'STORAGE_UNAVAILABLE');
                throw Object.assign(new Error('El almacenamiento temporal de archivos no está disponible. Intenta de nuevo más tarde.'), {
                    code: 'CHAT_ATTACHMENTS_UNAVAILABLE',
                    status: 503,
                });
            }
        } finally {
            await database?.end().catch(() => {});
        }
        try { return await restOperation(rest()); }
        catch (error) {
            console.error('[chat-attachments] El almacenamiento compartido no está disponible:', error.code || 'STORAGE_UNAVAILABLE');
            throw Object.assign(new Error('El almacenamiento temporal de archivos no está disponible. Intenta de nuevo más tarde.'), {
                code: 'CHAT_ATTACHMENTS_UNAVAILABLE',
                status: 503,
            });
        }
    }

    async function put(item) {
        if (mode === 'memory') {
            const rejected = cache.put(item);
            return rejected ? { rejected } : null;
        }
        const owner = ownerHash(item.owner);
        const storedBytes = Buffer.byteLength(item.base64, 'utf8');
        const createdAt = new Date(now()).toISOString();
        const expiresAt = new Date(now() + 30 * 60 * 1000).toISOString();
        return withStore(async database => {
            await database.query('BEGIN');
            try {
                await database.query('SELECT pg_advisory_xact_lock(74621, 9287)');
                await database.query(`DELETE FROM public.${TABLE} WHERE expires_at <= $1`, [createdAt]);
                const usage = await database.query(
                    `SELECT COUNT(*)::int AS count, COALESCE(SUM(stored_bytes),0)::bigint AS bytes,
                        COUNT(*) FILTER (WHERE owner_hash=$1)::int AS owner_count,
                        COALESCE(SUM(stored_bytes) FILTER (WHERE owner_hash=$1),0)::bigint AS owner_bytes
                     FROM public.${TABLE}`,
                    [owner],
                );
                const totals = usage.rows[0];
                if (Number(totals.owner_count) >= PER_OWNER_ITEMS || Number(totals.owner_bytes) + storedBytes > PER_OWNER_BYTES) {
                    await database.query('ROLLBACK');
                    return { rejected: 'owner' };
                }
                if (Number(totals.count) >= MAX_ITEMS || Number(totals.bytes) + storedBytes > MAX_BYTES) {
                    await database.query('ROLLBACK');
                    return { rejected: 'capacity' };
                }
                await database.query(
                    `INSERT INTO public.${TABLE} (id, owner_hash, name, type, size_bytes, stored_bytes, content_base64, expires_at)
                     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
                    [item.id, owner, item.name, item.type, item.size, storedBytes, item.base64, expiresAt],
                );
                await database.query('COMMIT');
                return null;
            } catch (error) {
                await database.query('ROLLBACK').catch(() => {});
                throw error;
            }
        }, async client => {
            await client.from(TABLE).delete().lte('expires_at', createdAt);
            const { data: ownerRows, error: ownerError } = await client.from(TABLE)
                .select('stored_bytes').eq('owner_hash', owner).gt('expires_at', createdAt).limit(PER_OWNER_ITEMS);
            if (ownerError) throw ownerError;
            const ownerBytes = (ownerRows || []).reduce((sum, row) => sum + Number(row.stored_bytes || 0), 0);
            if ((ownerRows || []).length >= PER_OWNER_ITEMS || ownerBytes + storedBytes > PER_OWNER_BYTES) return { rejected: 'owner' };
            const { data: allRows, error: allError } = await client.from(TABLE)
                .select('stored_bytes').gt('expires_at', createdAt).limit(MAX_ITEMS);
            if (allError) throw allError;
            const allBytes = (allRows || []).reduce((sum, row) => sum + Number(row.stored_bytes || 0), 0);
            if ((allRows || []).length >= MAX_ITEMS || allBytes + storedBytes > MAX_BYTES) return { rejected: 'capacity' };
            const { error } = await client.from(TABLE).insert({
                id: item.id, owner_hash: owner, name: item.name, type: item.type,
                size_bytes: item.size, stored_bytes: storedBytes, content_base64: item.base64,
                expires_at: expiresAt,
            });
            if (error) throw error;
            return null;
        });
    }

    async function get(id, originalOwner) {
        if (mode === 'memory') return cache.get(id, originalOwner);
        const owner = ownerHash(originalOwner);
        const timestamp = new Date(now()).toISOString();
        return withStore(async database => {
            await database.query(`DELETE FROM public.${TABLE} WHERE expires_at <= $1`, [timestamp]);
            const result = await database.query(
                `SELECT id, name, type, size_bytes AS size, content_base64 AS base64
                 FROM public.${TABLE} WHERE id=$1 AND owner_hash=$2 AND expires_at>$3`,
                [id, owner, timestamp],
            );
            return result.rows[0];
        }, async client => {
            const { error: cleanupError } = await client.from(TABLE).delete().lte('expires_at', timestamp);
            if (cleanupError) throw cleanupError;
            const { data, error } = await client.from(TABLE)
                .select('id,name,type,size_bytes,content_base64')
                .eq('id', id).eq('owner_hash', owner).gt('expires_at', timestamp).maybeSingle();
            if (error) throw error;
            return data && {
                id: data.id, name: data.name, type: data.type,
                size: data.size_bytes, base64: data.content_base64,
            };
        });
    }

    return { put, get, mode };
}

module.exports = { createChatAttachmentStore, ownerHash };
