'use strict';

const JSZip = require('jszip');
const path = require('node:path');

const MAX_SHEET_XML_BYTES = 4 * 1024 * 1024;
const MAX_SHARED_STRINGS_BYTES = 4 * 1024 * 1024;
const MAX_SHEETS = 3;
const MAX_ROWS_PER_SHEET = 4000;
const MAX_COLS = 120;

function decodeXmlEntities(text) {
    return String(text || '')
        .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
            const code = parseInt(hex, 16);
            return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
        })
        .replace(/&#(\d+);/g, (_, dec) => {
            const code = parseInt(dec, 10);
            return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
        })
        .replace(/&quot;/g, '"')
        .replace(/&apos;|&#39;/g, "'")
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&amp;/g, '&');
}

function columnLettersToIndex(letters) {
    let col = 0;
    const upper = String(letters || '').toUpperCase();
    for (let i = 0; i < upper.length; i++) {
        const code = upper.charCodeAt(i);
        if (code < 65 || code > 90) return -1;
        col = col * 26 + (code - 64);
    }
    return col - 1;
}

function parseSharedStrings(xml) {
    const items = [];
    const siRe = /<si(?:\s[^>]*)?>([\s\S]*?)<\/si>/g;
    let siMatch;
    while ((siMatch = siRe.exec(xml))) {
        if (items.length >= 250000) {
            throw Object.assign(new Error('El archivo Excel contiene demasiadas cadenas compartidas para procesarse completo.'), { status: 413 });
        }
        const parts = [];
        const tRe = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g;
        let tMatch;
        while ((tMatch = tRe.exec(siMatch[1]))) {
            parts.push(decodeXmlEntities(tMatch[1]));
        }
        items.push(parts.join(''));
    }
    return items;
}

function csvCell(value) {
    const text = String(value ?? '');
    if (!/[",\r\n]/.test(text)) return text;
    return `"${text.replace(/"/g, '""')}"`;
}

function extractSheetRows(xml, sharedStrings) {
    const rows = [];
    const rowRe = /<row(?:\s[^>]*)?>([\s\S]*?)<\/row>/g;
    let rowMatch;
    while ((rowMatch = rowRe.exec(xml))) {
        const rowCells = [];
        const cellRe = /<c\b([^>]*)(?:\/>|>([\s\S]*?)<\/c>)/g;
        let cellMatch;
        let fallbackCol = 0;
        while ((cellMatch = cellRe.exec(rowMatch[1]))) {
            const attrs = cellMatch[1] || '';
            const body = cellMatch[2] || '';
            const refMatch = attrs.match(/\br="([A-Z]+)\d+"/i);
            const colIndex = refMatch ? columnLettersToIndex(refMatch[1]) : fallbackCol;
            fallbackCol = colIndex >= 0 ? colIndex + 1 : fallbackCol + 1;
            if (colIndex < 0 || colIndex >= MAX_COLS) continue;

            const typeMatch = attrs.match(/\bt="([^"]+)"/i);
            const type = typeMatch ? typeMatch[1] : '';
            let value = '';
            if (type === 'inlineStr') {
                const tMatches = [...body.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)];
                value = tMatches.map((m) => decodeXmlEntities(m[1])).join('');
            } else {
                const vMatch = body.match(/<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/);
                const raw = vMatch ? decodeXmlEntities(vMatch[1]) : '';
                if (type === 's') {
                    const idx = Number(raw);
                    value = Number.isInteger(idx) && idx >= 0 && idx < sharedStrings.length ? sharedStrings[idx] : raw;
                } else if (type === 'b') {
                    value = raw === '1' ? 'TRUE' : raw === '0' ? 'FALSE' : raw;
                } else {
                    value = raw;
                }
            }
            while (rowCells.length <= colIndex) rowCells.push('');
            rowCells[colIndex] = value;
        }
        while (rowCells.length && rowCells[rowCells.length - 1] === '') rowCells.pop();
        if (rowCells.some((cell) => cell !== '')) {
            if (rows.length >= MAX_ROWS_PER_SHEET) return { rows, truncated: true };
            rows.push(rowCells);
        }
    }
    return { rows, truncated: Boolean(rowMatch) };
}

function xmlAttributes(source) {
    const attributes = Object.create(null);
    const attrRe = /([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
    let match;
    while ((match = attrRe.exec(source || ''))) {
        attributes[match[1]] = decodeXmlEntities(match[2] ?? match[3] ?? '');
    }
    return attributes;
}

function worksheetEntries(workbookXml, relationshipsXml) {
    const relationships = new Map();
    const relationshipRe = /<Relationship\b([^>]*)\/?>/gi;
    let relationshipMatch;
    while ((relationshipMatch = relationshipRe.exec(relationshipsXml || ''))) {
        const attrs = xmlAttributes(relationshipMatch[1]);
        if (!attrs.Id || !attrs.Target || attrs.TargetMode === 'External') continue;
        const target = attrs.Target.replace(/\\/g, '/');
        const resolved = path.posix.normalize(target.startsWith('/') ? target.slice(1) : path.posix.join('xl', target));
        relationships.set(attrs.Id, {
            path: resolved,
            worksheet: /\/worksheet$/i.test(attrs.Type || ''),
        });
    }

    const entries = [];
    const sheetRe = /<sheet\b([^>]*)\/?>/gi;
    let sheetMatch;
    while ((sheetMatch = sheetRe.exec(workbookXml || ''))) {
        const attrs = xmlAttributes(sheetMatch[1]);
        const relation = relationships.get(attrs['r:id']);
        if (!relation) {
            throw Object.assign(new Error('El libro Excel contiene una hoja sin una relación válida.'), { status: 400 });
        }
        if (relation.worksheet) {
            if (!relation.path.startsWith('xl/worksheets/') || relation.path.split('/').includes('..')) {
                throw Object.assign(new Error('El libro Excel contiene una relación de hoja no válida.'), { status: 400 });
            }
            entries.push({ name: attrs.name || '', path: relation.path });
        }
    }
    return entries;
}

async function readZipTextLimited(zip, entryName, maxBytes) {
    const entry = zip.file(entryName);
    if (!entry) return '';
    const declaredSize = Number(entry?._data?.uncompressedSize);
    if (Number.isFinite(declaredSize) && declaredSize > maxBytes) {
        throw Object.assign(new Error(`El archivo Excel excede el tamaño seguro en "${entryName}".`), { status: 400 });
    }
    if (typeof entry.nodeStream !== 'function') {
        const buf = await entry.async('nodebuffer');
        if (buf.length > maxBytes) {
            throw Object.assign(new Error(`El archivo Excel excede el tamaño seguro en "${entryName}".`), { status: 400 });
        }
        return buf.toString('utf8');
    }
    return new Promise((resolve, reject) => {
        const stream = entry.nodeStream('nodebuffer');
        const chunks = [];
        let total = 0;
        let settled = false;
        const fail = (err) => {
            if (settled) return;
            settled = true;
            try { stream.destroy(); } catch { /* noop */ }
            reject(err);
        };
        stream.on('data', (chunk) => {
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            total += buf.length;
            if (total > maxBytes) {
                fail(Object.assign(new Error(`El archivo Excel excede el tamaño seguro en "${entryName}".`), { status: 400 }));
                return;
            }
            chunks.push(buf);
        });
        stream.on('error', fail);
        stream.on('end', () => {
            if (settled) return;
            settled = true;
            resolve(Buffer.concat(chunks, total).toString('utf8'));
        });
    });
}

async function xlsxToCsv(buffer) {
    if (!Buffer.isBuffer(buffer) || !buffer.length) {
        throw Object.assign(new Error('El archivo Excel está vacío.'), { status: 400 });
    }
    let zip;
    try {
        zip = await JSZip.loadAsync(buffer, { checkCRC32: true });
    } catch {
        throw Object.assign(new Error('No se pudo abrir el archivo Excel (.xlsx). Verifica que no esté corrupto o protegido con contraseña.'), { status: 400 });
    }

    const sharedXml = await readZipTextLimited(zip, 'xl/sharedStrings.xml', MAX_SHARED_STRINGS_BYTES);
    const sharedStrings = sharedXml ? parseSharedStrings(sharedXml) : [];
    const workbookXml = await readZipTextLimited(zip, 'xl/workbook.xml', 512 * 1024);
    const relationshipsXml = await readZipTextLimited(zip, 'xl/_rels/workbook.xml.rels', 512 * 1024);
    const worksheets = worksheetEntries(workbookXml, relationshipsXml);
    if (!worksheets.length) {
        throw Object.assign(new Error('El archivo Excel no contiene hojas de cálculo legibles.'), { status: 400 });
    }
    if (worksheets.length > MAX_SHEETS) {
        throw Object.assign(new Error(`El archivo Excel tiene más de ${MAX_SHEETS} hojas. Separa el libro y vuelve a subirlo para evitar omitir datos.`), { status: 413 });
    }

    const blocks = [];
    let totalRows = 0;
    let maxCols = 0;
    const usedSheets = [];

    for (let i = 0; i < worksheets.length; i++) {
        const { name, path: sheetPath } = worksheets[i];
        const xml = await readZipTextLimited(zip, sheetPath, MAX_SHEET_XML_BYTES);
        const parsed = extractSheetRows(xml, sharedStrings);
        if (parsed.truncated) {
            throw Object.assign(new Error(`La hoja "${name || `Hoja ${i + 1}`}" supera ${MAX_ROWS_PER_SHEET} filas con datos. Separa la hoja y vuelve a subirla para evitar omitir información.`), { status: 413 });
        }
        const rows = parsed.rows;
        if (!rows.length) continue;
        const label = name || `Hoja ${i + 1}`;
        usedSheets.push(label);
        totalRows += rows.length;
        rows.forEach((r) => { if (r.length > maxCols) maxCols = r.length; });
        const csvLines = rows.map((row) => row.map(csvCell).join(','));
        blocks.push({ label, csv: csvLines.join('\n') });
    }

    if (!blocks.length) {
        throw Object.assign(new Error('El archivo Excel no contiene datos en sus hojas.'), { status: 400 });
    }

    const csv = blocks.length === 1
        ? blocks[0].csv
        : blocks.map((b) => `# Hoja: ${b.label}\n${b.csv}`).join('\n\n');

    return {
        csv,
        sheets: usedSheets,
        rowCount: totalRows,
        columnCount: maxCols,
    };
}

module.exports = { xlsxToCsv };
