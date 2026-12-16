'use strict';

const crypto = require('crypto');
const express = require('express');
const rateLimit = require('express-rate-limit');
const { verifyToken } = require('./auth');
const { accountKey, boundedJson } = require('../lib/resource-limits');
const { createChatAttachmentStore } = require('../services/chat-attachment-store');
const { xlsxToCsv } = require('../lib/xlsx-reader');
const { z } = require('../lib/validate-request');

const jsonAttachmentBodySchema = z.object({
    name: z.string().max(260).optional(),
    type: z.string().min(1).max(120),
    dataUrl: z.string().min(1),
});

const router = express.Router();
const attachments = createChatAttachmentStore();
const MAX_BYTES = 6 * 1024 * 1024;
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const ALLOWED_TYPES = new Set([
    'image/png', 'image/jpeg', 'image/webp', 'image/gif', 'application/pdf',
    'text/plain', 'text/csv', 'text/markdown', 'application/json',
    XLSX_MIME,
    'audio/webm', 'audio/mp4', 'audio/mp3', 'audio/wav', 'audio/ogg', 'audio/mpeg', 'audio/aac'
]);

const uploadLimiter = rateLimit({
    keyGenerator: accountKey,
    windowMs: 15 * 60 * 1000,
    max: 40,
    standardHeaders: true,
    legacyHeaders: false,
    message: { success: false, error: 'Demasiados archivos. Intenta nuevamente en unos minutos.' },
});

function ownerKey(user) {
    return String(user?.sub || user?.id || user?.email || '');
}

function safeName(value) {
    return String(value || 'archivo').replace(/[\u0000-\u001f<>:"/\\|?*]/g, '_').trim().slice(0, 120) || 'archivo';
}

const jsonAttachmentBody = boundedJson({ limit: '9mb' });
const rawAttachmentBody = express.raw({ type: () => true, limit: MAX_BYTES });

function parseAttachmentBody(req, res, next) {
    const contentType = String(req.headers['content-type'] || '').toLowerCase().split(';')[0].trim();
    if (contentType === 'application/json') {
        return jsonAttachmentBody(req, res, next);
    }
    if (ALLOWED_TYPES.has(contentType)) {
        return rawAttachmentBody(req, res, (err) => {
            if (err) {
                if (err.type === 'entity.too.large' || err.status === 413) {
                    return res.status(413).json({ success: false, error: 'El archivo debe pesar menos de 6 MB.' });
                }
                return res.status(err.status || 400).json({ success: false, error: 'Contenido de archivo inválido.' });
            }
            req._binaryAttachment = { type: contentType };
            return next();
        });
    }
    return res.status(400).json({ success: false, error: 'Tipo de archivo no permitido.' });
}

function decodeAttachmentHeaderName(rawHeader) {
    if (!rawHeader) return 'archivo';
    try {
        return safeName(decodeURIComponent(String(rawHeader)));
    } catch {
        return safeName(rawHeader);
    }
}

router.post('/chat-attachments', verifyToken, uploadLimiter, parseAttachmentBody, async (req, res) => {
    let name;
    let type;
    let base64;
    let bytes;
    let rawBuffer = null;

    if (req._binaryAttachment) {
        type = req._binaryAttachment.type;
        name = decodeAttachmentHeaderName(req.get('x-file-name'));
        if (!Buffer.isBuffer(req.body) || !req.body.length) {
            return res.status(400).json({ success: false, error: 'Contenido de archivo inválido.' });
        }
        bytes = req.body.length;
        if (bytes > MAX_BYTES) {
            return res.status(413).json({ success: false, error: 'El archivo debe pesar menos de 6 MB.' });
        }
        rawBuffer = req.body;
        base64 = rawBuffer.toString('base64');
    } else {
        const parsed = jsonAttachmentBodySchema.safeParse(req.body ?? {});
        if (!parsed.success) {
            return res.status(400).json({ success: false, error: 'Tipo de archivo no permitido.' });
        }
        name = safeName(parsed.data.name);
        type = parsed.data.type.toLowerCase().split(';')[0];
        const dataUrl = parsed.data.dataUrl;
        const match = dataUrl.match(/^data:([^;,]+);base64,([A-Za-z0-9+/=\r\n]+)$/);
        if (!ALLOWED_TYPES.has(type) || !match || match[1].toLowerCase() !== type) {
            return res.status(400).json({ success: false, error: 'Tipo de archivo no permitido.' });
        }
        base64 = match[2].replace(/\s/g, '');
        if (base64.length % 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(base64)) {
            return res.status(400).json({ success: false, error: 'Contenido de archivo inválido.' });
        }
        bytes = Buffer.byteLength(base64, 'base64');
        if (!bytes || bytes > MAX_BYTES) {
            return res.status(413).json({ success: false, error: 'El archivo debe pesar menos de 6 MB.' });
        }
    }

    let storedType = type;
    let storedBase64 = base64;
    let storedBytes = bytes;
    let extra = {};
    if (type === XLSX_MIME) {
        try {
            const converted = await xlsxToCsv(rawBuffer || Buffer.from(base64, 'base64'));
            storedType = 'text/csv';
            storedBase64 = Buffer.from(converted.csv, 'utf8').toString('base64');
            storedBytes = Buffer.byteLength(storedBase64, 'base64');
            if (!storedBytes || storedBytes > MAX_BYTES) {
                return res.status(413).json({ success: false, error: 'La hoja Excel extraída supera el límite de 6 MB.' });
            }
            extra = {
                convertedFrom: 'xlsx',
                sheets: converted.sheets,
                rowCount: converted.rowCount,
                columnCount: converted.columnCount,
            };
        } catch (error) {
            return res.status(error?.status || 400).json({
                success: false,
                error: error?.message || 'No se pudo procesar el archivo Excel (.xlsx).',
            });
        }
    }
    const id = crypto.randomBytes(18).toString('hex');
    const item = { id, owner: ownerKey(req.user), name, type: storedType, size: storedBytes, base64: storedBase64 };
    let result;
    try {
        result = await attachments.put(item);
    } catch (error) {
        return res.status(error?.status || 503).json({
            success: false,
            error: error?.message || 'No se pudo guardar temporalmente el archivo.',
        });
    }
    if (result?.rejected) {
        res.set('Retry-After', '60');
        return res.status(result.rejected === 'owner' ? 429 : 503).json({ success: false, error: 'Se alcanzó el límite temporal de adjuntos. Intenta más tarde.' });
    }
    res.status(201).json({ success: true, attachment: { id, name, type: storedType, size: storedBytes, expiresInMinutes: 30, ...extra } });
});

async function getAttachments(ids, user) {
    if (ids == null) return [];
    if (!Array.isArray(ids)) {
        throw Object.assign(new Error('La lista de archivos adjuntos no es válida.'), { status: 400, code: 'CHAT_ATTACHMENTS_INVALID' });
    }
    const uniqueIds = [...new Set(ids)];
    if (uniqueIds.length > 5 || uniqueIds.some(id => typeof id !== 'string' || !/^[a-f0-9]{36}$/.test(id))) {
        throw Object.assign(new Error('La lista de archivos adjuntos no es válida o supera el máximo de cinco archivos.'), {
            status: 400,
            code: 'CHAT_ATTACHMENTS_INVALID',
        });
    }
    const owner = ownerKey(user);
    if (!owner && uniqueIds.length) {
        throw Object.assign(new Error('Uno o más archivos adjuntos ya no están disponibles. Vuelve a adjuntarlos antes de enviar.'), {
            status: 409,
            code: 'CHAT_ATTACHMENT_UNAVAILABLE',
        });
    }
    const found = await Promise.all(uniqueIds.map(id => attachments.get(id, owner)));
    if (found.some(item => !item)) {
        throw Object.assign(new Error('Uno o más archivos adjuntos ya no están disponibles. Vuelve a adjuntarlos antes de enviar.'), {
            status: 409,
            code: 'CHAT_ATTACHMENT_UNAVAILABLE',
        });
    }
    return found.map(({ id, name, type, size, base64 }) => ({ id, name, type, size, base64 }));
}

async function validateChatAttachments(req, res, next) {
    try {
        req.chatAttachments = await getAttachments(req.body?.attachmentIds, req.user);
        next();
    } catch (error) {
        res.status(error?.status || 503).json({
            success: false,
            code: error?.code || 'CHAT_ATTACHMENTS_UNAVAILABLE',
            error: error?.message || 'No se pudieron validar los archivos adjuntos.',
        });
    }
}

module.exports = { router, getAttachments, validateChatAttachments, ALLOWED_TYPES, MAX_BYTES };
