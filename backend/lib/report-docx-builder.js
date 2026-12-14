'use strict';

const fs = require('node:fs');
const path = require('node:path');
const JSZip = require('jszip');
const { Document, Packer, Paragraph, TextRun, HeadingLevel, ImageRun, AlignmentType, Table, TableRow, TableCell, WidthType, ShadingType, BorderStyle } = require('docx');
const { reportLabels } = require('./report-language');
const { clean, plain, safeHtml } = require('./report-executive-payload');

const REPORT_TEMPLATE_PATH = path.join(__dirname, '..', '..', 'assets', 'templates', 'vallnews-reports-template.docx');

function docxInlineRuns(rawText, { size = 21, color = '1E293B' } = {}) {
    const cleaned = clean(rawText).replace(/```[\s\S]*?```/g, '').replace(/^>\s?(?:\[![A-Z]+\]\s*)?/i, '').trim();
    const parts = cleaned.split(/(\*\*[^*]+\*\*)/g).filter(Boolean);
    if (!parts.length) return [new TextRun({ text: plain(rawText), size, color })];
    return parts.map(part => {
        const boldMatch = part.match(/^\*\*(.+)\*\*$/);
        const text = (boldMatch ? boldMatch[1] : part).replace(/\*(.*?)\*/g, '$1').replace(/\|/g, ' ');
        return new TextRun({ text, bold: Boolean(boldMatch), size, color });
    });
}

function imageDimensionsFromBuffer(buffer) {
    if (!Buffer.isBuffer(buffer) || buffer.length < 24) return null;
    // PNG signature: 89 50 4E 47 0D 0A 1A 0A -> IHDR width at 16, height at 20
    if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4E && buffer[3] === 0x47) {
        const width = buffer.readUInt32BE(16);
        const height = buffer.readUInt32BE(20);
        if (width > 0 && height > 0) return { width, height };
    }
    // JPEG SOF0/SOF2 markers
    if (buffer[0] === 0xFF && buffer[1] === 0xD8) {
        let offset = 2;
        while (offset + 9 < buffer.length) {
            if (buffer[offset] !== 0xFF) break;
            const marker = buffer[offset + 1];
            const len = buffer.readUInt16BE(offset + 2);
            if ([0xC0, 0xC1, 0xC2].includes(marker)) {
                const height = buffer.readUInt16BE(offset + 5);
                const width = buffer.readUInt16BE(offset + 7);
                if (width > 0 && height > 0) return { width, height };
                break;
            }
            if (len < 2) break;
            offset += 2 + len;
        }
    }
    return null;
}

function docxImageSize(buffer, maxWidth = 600) {
    const dims = imageDimensionsFromBuffer(buffer);
    if (!dims) return { width: maxWidth, height: 340 };
    const ratio = dims.height / dims.width;
    const height = Math.max(180, Math.min(460, Math.round(maxWidth * ratio)));
    return { width: maxWidth, height };
}

function parseMarkdownTableRow(line) {
    return String(line || '').trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(cell => plain(cell));
}

function buildDocxTable(tableLines) {
    const parsed = tableLines
        .filter(line => !/^\s*\|?\s*:?-{2,}:?(?:\s*\|\s*:?-{2,}:?)*\s*\|?\s*$/.test(line))
        .map(parseMarkdownTableRow)
        .filter(cells => cells.length > 0 && cells.some(Boolean));
    if (!parsed.length) return null;
    const colCount = Math.max(...parsed.map(r => r.length));
    const borderSpec = { style: BorderStyle.SINGLE, size: 4, color: 'CBD5E1' };
    const borders = { top: borderSpec, bottom: borderSpec, left: borderSpec, right: borderSpec };
    const rows = parsed.map((cells, rowIdx) => {
        const isHeader = rowIdx === 0;
        const padded = Array.from({ length: colCount }, (_, i) => cells[i] || '—');
        return new TableRow({
            tableHeader: isHeader,
            children: padded.map(cellText => new TableCell({
                borders,
                shading: isHeader
                    ? { type: ShadingType.CLEAR, fill: 'E2E8F0', color: 'auto' }
                    : rowIdx % 2 === 0
                        ? { type: ShadingType.CLEAR, fill: 'F8FAFC', color: 'auto' }
                        : undefined,
                margins: { top: 70, bottom: 70, left: 100, right: 100 },
                children: [new Paragraph({
                    children: [new TextRun({ text: cellText, bold: isHeader, size: isHeader ? 18 : 17, color: isHeader ? '0F172A' : '1E293B' })],
                    spacing: { before: 20, after: 20 },
                })],
            })),
        });
    });
    return new Table({
        width: { size: 100, type: WidthType.PERCENTAGE },
        rows,
    });
}

function docxParagraphs(content) {
    const blocks = [];
    const lines = clean(content).split(/\r?\n/);
    let inCode = false;
    let tableBuffer = [];
    const flushTable = () => {
        if (!tableBuffer.length) return;
        const table = buildDocxTable(tableBuffer);
        if (table) {
            blocks.push(table);
            blocks.push(new Paragraph({ text: '', spacing: { after: 100 } }));
        }
        tableBuffer = [];
    };
    for (const raw of lines) {
        if (/^```/.test(raw.trim())) { flushTable(); inCode = !inCode; continue; }
        if (inCode) continue;
        if (/^\s*\|.*\|\s*$/.test(raw)) {
            tableBuffer.push(raw);
            continue;
        }
        flushTable();
        const heading = raw.match(/^(#{1,4})\s+(.+)/);
        if (heading) {
            const levels = [HeadingLevel.TITLE, HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3];
            blocks.push(new Paragraph({ text: plain(heading[2]), heading: levels[Math.min(heading[1].length - 1, 3)], spacing: { before: 220, after: 100 } }));
            continue;
        }
        const bullet = raw.match(/^\s*[-•]\s+(.+)/);
        const ordered = raw.match(/^\s*\d+\.\s+(.+)/);
        if (bullet || ordered) {
            blocks.push(new Paragraph({ children: docxInlineRuns((bullet || ordered)[1], { size: 21 }), bullet: { level: 0 }, spacing: { after: 60 } }));
            continue;
        }
        if (/^\s*>\s?/.test(raw)) {
            blocks.push(new Paragraph({
                children: docxInlineRuns(raw, { size: 20, color: '0F172A' }),
                shading: { type: ShadingType.CLEAR, fill: 'F1F5F9', color: 'auto' },
                border: { left: { style: BorderStyle.SINGLE, size: 18, color: '1D4ED8', space: 8 } },
                indent: { left: 160, right: 120 },
                spacing: { before: 80, after: 100 },
            }));
            continue;
        }
        if (!raw.trim()) { blocks.push(new Paragraph('')); continue; }
        blocks.push(new Paragraph({ children: docxInlineRuns(raw, { size: 22 }), spacing: { after: 100 } }));
    }
    flushTable();
    return blocks;
}

let cachedDocxTemplateBuffer = undefined;
function getDocxTemplateBuffer() {
    if (cachedDocxTemplateBuffer === undefined) {
        cachedDocxTemplateBuffer = fs.existsSync(REPORT_TEMPLATE_PATH) ? fs.readFileSync(REPORT_TEMPLATE_PATH) : null;
    }
    return cachedDocxTemplateBuffer;
}

async function mergeDocxWithVallnewsTemplate(generatedBuffer, localization = null) {
    // Se parte de la plantilla subida por VALLNews: conserva la sección Letter,
    // la cabecera y su imagen de marca de agua. Sólo se reemplaza el cuerpo.
    const templateBuffer = getDocxTemplateBuffer();
    if (!templateBuffer) return generatedBuffer;
    const [templateZip, generatedZip] = await Promise.all([JSZip.loadAsync(templateBuffer), JSZip.loadAsync(generatedBuffer)]);
    const [templateDocument, generatedDocument, templateRelations, generatedRelations] = await Promise.all([
        templateZip.file('word/document.xml').async('string'),
        generatedZip.file('word/document.xml').async('string'),
        templateZip.file('word/_rels/document.xml.rels').async('string'),
        generatedZip.file('word/_rels/document.xml.rels').async('string'),
    ]);
    const generatedBody = generatedDocument.match(/<w:body>([\s\S]*?)<\/w:body>/)?.[1] || '';
    const generatedContent = generatedBody.replace(/<w:sectPr[\s\S]*?<\/w:sectPr>\s*$/, '');
    const templateSection = templateDocument.match(/<w:sectPr[\s\S]*?<\/w:sectPr>/)?.[0];
    if (!templateSection) return generatedBuffer;

    const existingIds = new Set([...templateRelations.matchAll(/\bId="([^"]+)"/g)].map(match => match[1]));
    const imageRelations = [...generatedRelations.matchAll(/<Relationship\s+Id="([^"]+)"\s+Type="([^"]*\/image)"\s+Target="([^"]+)"\s*\/>/g)];
    let nextImage = 1;
    let mergedContent = generatedContent;
    let mergedRelations = templateRelations;
    for (const relation of imageRelations) {
        const [, originalId, type, sourceTarget] = relation;
        const sourceFile = `word/${sourceTarget.replace(/^\.\//, '')}`;
        const source = generatedZip.file(sourceFile);
        if (!source) continue;
        let relationId = `rIdVallChart${nextImage}`;
        while (existingIds.has(relationId)) relationId = `rIdVallChart${++nextImage}`;
        existingIds.add(relationId);
        const extension = path.extname(sourceTarget) || '.png';
        const target = `media/orion-chart-${nextImage}${extension}`;
        templateZip.file(`word/${target}`, await source.async('nodebuffer'));
        mergedRelations = mergedRelations.replace('</Relationships>', `<Relationship Id="${relationId}" Type="${type}" Target="${target}"/></Relationships>`);
        mergedContent = mergedContent.replace(new RegExp(`r:embed="${originalId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`, 'g'), `r:embed="${relationId}"`);
        nextImage += 1;
    }
    templateZip.file('word/document.xml', templateDocument.replace(/<w:body>[\s\S]*?<\/w:body>/, () => `<w:body>${mergedContent}${templateSection}</w:body>`));
    templateZip.file('word/_rels/document.xml.rels', mergedRelations);
    if (localization && localization.language && localization.language !== 'es') {
        const { t, locale } = localization;
        for (const name of Object.keys(templateZip.files).filter(file => /^word\/(?:header\d+|footer\d+|styles)\.xml$/.test(file))) {
            let xml = await templateZip.file(name).async('string');
            xml = xml.replace(/<w:t([^>]*)>([^<]*)<\/w:t>/g, (match, attrs, text) => t(text) === text ? match : `<w:t${attrs}>${safeHtml(t(text))}</w:t>`).replace(/<w:lang\b[^>]*\/?\s*>/g, `<w:lang w:val="${locale}" w:eastAsia="${locale}"/>`);
            templateZip.file(name, xml);
        }
    }
    return templateZip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 6 } });
}

async function makeDocx(title, content, images, localization = reportLabels()) {
    const { t, locale, language } = localization;
    const children = [
        new Paragraph({ text: 'VALLNEWS · ' + t('Inteligencia económica').toUpperCase(), heading: HeadingLevel.HEADING_2, spacing: { after: 100 } }),
        new Paragraph({ text: title, heading: HeadingLevel.TITLE, spacing: { after: 100 } }),
        new Paragraph({ text: `${t('Generado por ORION')} · ${new Date().toLocaleDateString(locale)}`, spacing: { after: 300 } }),
        ...docxParagraphs(content),
    ];
    images.forEach((data, index) => {
        children.push(new Paragraph({ text: `${t('Gráfica')} ${index + 1}`, heading: HeadingLevel.HEADING_2, spacing: { before: 240, after: 80 } }));
        children.push(new Paragraph({ alignment: AlignmentType.CENTER, children: [new ImageRun({ data, transformation: docxImageSize(data, 600) })] }));
    });
    children.push(new Paragraph({ text: language === 'es' ? 'Documento informativo. Verifique las cifras antes de tomar decisiones.' : t('Documento informativo. Confirme fecha, unidad y fuente primaria.'), spacing: { before: 300 } }));
    const document = new Document({ sections: [{ properties: {}, children }] });
    return mergeDocxWithVallnewsTemplate(await Packer.toBuffer(document), localization);
}

module.exports = { makeDocx };
