'use strict';

const PDFDocument = require('pdfkit');
const { plain } = require('./report-executive-payload');
const { pdfVallnewsWatermarksOnTop } = require('./report-executive-pdf');

function pdfText(value) {
    // PDFKit con Helvetica no interpreta LaTex. Convertir estas marcas antes
    // de dibujar evita los símbolos rotos que aparecían en el informe OLS.
    return plain(value)
        .replace(/\$\$?/g, '')
        .replace(/\\hat\{?Y_?t\}?/gi, 'Y estimado')
        .replace(/\\beta_?([01])/gi, 'beta $1')
        .replace(/\\epsilon_?t/gi, 'error t')
        .replace(/\\cdot/gi, 'x')
        .replace(/\\[a-z]+/gi, '')
        .replace(/[–—]/g, '-')
        .replace(/[•·]/g, '-')
        .replace(/[^\x20-\x7E\xA0-\xFF]/g, '')
        .replace(/\s{2,}/g, ' ')
        .trim();
}

function pdfTablesFromMarkdown(content) {
    const lines = String(content || '').replace(/\r/g, '').split('\n');
    const tables = [];
    for (let index = 0; index < lines.length; index += 1) {
        if (!/^\s*\|.+\|\s*$/.test(lines[index]) || !/^\s*\|?\s*:?-{3,}/.test(lines[index + 1] || '')) continue;
        const headers = lines[index].split('|').slice(1, -1).map(cell => pdfText(cell));
        const rows = []; index += 2;
        while (/^\s*\|.+\|\s*$/.test(lines[index] || '')) {
            rows.push(lines[index].split('|').slice(1, -1).map(cell => pdfText(cell)));
            index += 1;
        }
        if (headers.length >= 2 && rows.length) tables.push({ headers, rows });
    }
    return tables;
}

function pdfMetricFromTables(tables, expression, fallback = 'No disponible') {
    for (const table of tables) {
        const row = table.rows.find(candidate => expression.test(String(candidate[0] || '')));
        if (row?.[1]) return String(row[1]).replace(/\s+/g, ' ').trim();
    }
    return fallback;
}

function pdfReportSections(content) {
    const sections = []; let current = null; let inTable = false; let inChart = false;
    String(content || '').replace(/\r/g, '').split('\n').forEach(raw => {
        const line = raw.trim();
        if (/^```chart\b/i.test(line)) { inChart = true; return; }
        if (inChart) { if (/^```\s*$/.test(line)) inChart = false; return; }
        if (/^\|/.test(line)) { inTable = true; return; }
        if (inTable && !line) { inTable = false; return; }
        if (inTable) return;
        const heading = line.match(/^#{1,4}\s+(.+)/);
        if (heading) {
            current = { heading: pdfText(heading[1]), paragraphs: [] };
            sections.push(current); return;
        }
        const text = pdfText(line.replace(/^(?:[-*]|\d+\.)\s+/, ''));
        if (!text || text === '---' || /^fecha:/i.test(text)) return;
        if (!current) { current = { heading: 'Resumen ejecutivo', paragraphs: [] }; sections.push(current); }
        if (!/^claro, aqu/i.test(text)) current.paragraphs.push(text);
    });
    return sections.filter(section => section.paragraphs.length || section.heading);
}

function pdfAnalyticalFrame(document, label, page) {
    const x = document.page.margins.left;
    const width = document.page.width - document.page.margins.left - document.page.margins.right;
    const top = document.page.margins.top - 18;
    document.fillColor('#526174').font('Helvetica-Bold').fontSize(7.5).text('VALLNEWS - INTELIGENCIA ECONOMICA', x, top, { characterSpacing: .5 });
    document.fillColor('#64748B').font('Helvetica-Bold').fontSize(7.5).text(label, x, top, { width, align: 'right', characterSpacing: .4 });
    document.strokeColor('#CBD5E1').lineWidth(.7).moveTo(x, top + 16).lineTo(x + width, top + 16).stroke();
    // El pie debe quedar dentro del área util. Colocarlo debajo del margen
    // hacía que PDFKit abriera otra página mientras dibujaba el pie y entrara
    // en un ciclo de pageAdded.
    const footerY = document.page.height - document.page.margins.bottom - 18;
    document.strokeColor('#E2E8F0').lineWidth(.55).moveTo(x, footerY - 8).lineTo(x + width, footerY - 8).stroke();
    document.fillColor('#64748B').font('Helvetica').fontSize(7.5).text('Documento informativo - Verifica cifras, unidad y fuente antes de tomar decisiones.', x, footerY, { width: width - 52 });
    document.fillColor('#64748B').font('Helvetica-Bold').fontSize(7.5).text(`Pagina ${page}`, x + width - 52, footerY, { width: 52, align: 'right' });
    document.x = x; document.y = document.page.margins.top + 14;
}

function pdfAnalyticalHeading(document, index, heading, caption = '') {
    const x = document.page.margins.left;
    const width = document.page.width - document.page.margins.left - document.page.margins.right;
    const y = document.y;
    document.rect(x, y, width, 25).fill('#F1F5F9');
    document.rect(x, y, 5, 25).fill('#2563EB');
    document.fillColor('#0F172A').font('Helvetica-Bold').fontSize(10).text(`${index}. ${heading.toUpperCase()}`, x + 14, y + 8, { width: width * .68, ellipsis: true });
    if (caption) document.fillColor('#64748B').font('Helvetica').fontSize(7.5).text(caption, x + width * .55, y + 9, { width: width * .42, align: 'right', ellipsis: true });
    document.x = x; document.y = y + 35;
}

function pdfAnalyticalMetrics(document, metrics) {
    const x = document.page.margins.left; const width = document.page.width - document.page.margins.left - document.page.margins.right;
    const gap = 8; const cardWidth = (width - gap * 3) / 4; const y = document.y;
    const accents = ['#2563EB', '#059669', '#D97706', '#475569'];
    metrics.forEach((metric, index) => {
        const cardX = x + index * (cardWidth + gap);
        document.roundedRect(cardX, y, cardWidth, 68, 5).fillAndStroke('#F8FAFC', '#D6E0EB');
        document.rect(cardX, y, 3, 68).fill(accents[index]);
        document.fillColor('#64748B').font('Helvetica-Bold').fontSize(7.5).text(metric.label.toUpperCase(), cardX + 10, y + 9, { width: cardWidth - 18, ellipsis: true });
        document.fillColor('#0F172A').font('Helvetica-Bold').fontSize(11.4).text(metric.value, cardX + 10, y + 25, { width: cardWidth - 18, ellipsis: true });
        document.fillColor('#475569').font('Helvetica').fontSize(7.5).text(metric.note, cardX + 10, y + 47, { width: cardWidth - 18, height: 14, ellipsis: true });
    });
    document.x = x; document.y = y + 82;
}

function pdfAnalyticalTable(document, table) {
    const x = document.page.margins.left; const width = document.page.width - document.page.margins.left - document.page.margins.right;
    const columns = table.headers.slice(0, 6); const widths = columns.map((_, index) => index === 0 ? width * .25 : (width * .75) / Math.max(columns.length - 1, 1));
    const drawRow = (values, header = false) => {
        const height = header ? 24 : Math.max(22, ...columns.map((_, index) => document.font(header ? 'Helvetica-Bold' : 'Helvetica').fontSize(header ? 7.5 : 7.8).heightOfString(values[index] || '', { width: widths[index] - 10, lineGap: 1.25 }) + 9));
        if (document.y + height > document.page.height - document.page.margins.bottom - 18) {
            // pageAdded ya instala cabecera, pie y contador; repetirlo aquí
            // duplicaba la composición y adelantaba el número de página.
            document.addPage(); drawRow(columns, true);
        }
        const y = document.y; let cursor = x;
        columns.forEach((_, index) => { document.rect(cursor, y, widths[index], height).fillAndStroke(header ? '#0F172A' : (index % 2 ? '#FFFFFF' : '#F8FAFC'), '#D6E0EB'); cursor += widths[index]; });
        cursor = x;
        columns.forEach((_, index) => {
            document.fillColor(header ? '#FFFFFF' : '#1E293B').font(header ? 'Helvetica-Bold' : 'Helvetica').fontSize(header ? 7.5 : 7.8).text(values[index] || '', cursor + 5, y + 7, { width: widths[index] - 10, lineGap: 1.25, ellipsis: true }); cursor += widths[index];
        });
        document.x = x; document.y = y + height;
    };
    drawRow(columns, true); table.rows.slice(0, 16).forEach(row => drawRow(row)); document.y += 10;
}

function pdfAnalyticalImage(document, data) {
    const x = document.page.margins.left; const width = document.page.width - document.page.margins.left - document.page.margins.right;
    const image = document.openImage(data); const maxWidth = width - 20; const maxHeight = 292;
    const scale = Math.min(maxWidth / image.width, maxHeight / image.height);
    const imageWidth = image.width * scale; const imageHeight = image.height * scale; const y = document.y;
    // Las gráficas se exportan sobre una superficie clara para que azul, cian,
    // verde y rojo se lean como señales, no como decoración sobre azul oscuro.
    document.roundedRect(x, y, width, imageHeight + 34, 6).fillAndStroke('#FFFFFF', '#C7D7EA');
    document.image(data, x + (width - imageWidth) / 2, y + 17, { width: imageWidth, height: imageHeight });
    document.x = x; document.y = y + imageHeight + 44;
}

function makePdf(title, content, images) {
    return new Promise((resolve, reject) => {
        const document = new PDFDocument({ size: 'A4', margin: 52, bufferPages: true, info: { Title: title, Author: 'ORION', Subject: 'Informe cuantitativo ORION' } });
        const chunks = []; const source = String(content || ''); const tables = pdfTablesFromMarkdown(source); const sections = pdfReportSections(source);
        document.on('data', chunk => chunks.push(chunk)); document.on('error', reject); document.on('end', () => resolve(Buffer.concat(chunks)));
        document._orionPdfPage = 1;
        document.on('pageAdded', () => pdfAnalyticalFrame(document, 'INFORME CUANTITATIVO', ++document._orionPdfPage));
        pdfAnalyticalFrame(document, 'INFORME CUANTITATIVO', 1);
        const x = document.page.margins.left; const width = document.page.width - document.page.margins.left - document.page.margins.right;
        const observations = pdfMetricFromTables(tables, /observaciones/i);
        const rSquared = pdfMetricFromTables(tables, /r[²2]/i);
        const slope = pdfMetricFromTables(tables, /pendiente/i);
        const residual = pdfMetricFromTables(tables, /error est[aá]ndar/i);
        const equation = pdfMetricFromTables(tables, /ecuaci[oó]n/i, 'Modelo OLS sobre cierres históricos');
        document.fillColor('#0F172A').font('Helvetica-Bold').fontSize(21).text(title, x, document.y, { width, lineGap: 1 });
        document.moveDown(.16).fillColor('#475569').font('Helvetica').fontSize(9.3).text('Modelo de regresión lineal y lectura cuantitativa', x, document.y, { width });
        document.moveDown(.15).strokeColor('#0F172A').lineWidth(1.3).moveTo(x, document.y + 5).lineTo(x + width, document.y + 5).stroke();
        document.y += 16;
        pdfAnalyticalMetrics(document, [
            { label: 'Muestra', value: observations, note: 'Observaciones analizadas' },
            { label: 'Coef. R2', value: rSquared, note: 'Ajuste de la tendencia' },
            { label: 'Pendiente', value: slope, note: 'Cambio medio estimado' },
            { label: 'Error residual', value: residual, note: 'Dispersión del modelo' },
        ]);
        pdfAnalyticalHeading(document, 1, 'Especificación del modelo', 'OLS - interpretación no causal');
        const intro = sections.flatMap(section => section.paragraphs).find(value => value.length > 80) || 'El modelo estima la trayectoria lineal de la serie solicitada con cierres históricos verificables. La pendiente describe una tendencia promedio, no una recomendación ni un pronóstico.';
        document.fillColor('#334155').font('Helvetica').fontSize(8.8).text(intro, x, document.y, { width, lineGap: 2.5 });
        document.y += 13;
        const formulaY = document.y; document.roundedRect(x, formulaY, width, 48, 5).fillAndStroke('#F8FAFC', '#D6E0EB');
        document.fillColor('#0F172A').font('Helvetica-Bold').fontSize(10.3).text(equation, x + 12, formulaY + 16, { width: width - 24, align: 'center', ellipsis: true }); document.y = formulaY + 60;
        if (images[0]) {
            pdfAnalyticalImage(document, images[0]);
        }
        const mainTable = tables.find(table => table.headers.length >= 2) || null;
        if (mainTable) {
            if (document.y > document.page.height - document.page.margins.bottom - 180) document.addPage();
            pdfAnalyticalHeading(document, 2, 'Parámetros estadísticos', 'Resultados reproducibles del cálculo');
            pdfAnalyticalTable(document, mainTable);
        }
        // Se omiten subtítulos que sólo repiten el periodo. Antes generaban
        // saltos con una línea aislada y dejaban una página casi vacía.
        const narrativeSections = sections.filter(section => section.paragraphs.join(' ').length >= 80).slice(0, 6);
        narrativeSections.forEach((section, index) => {
            const paragraphs = section.paragraphs.slice(0, 3); if (!paragraphs.length) return;
            if (document.y > document.page.height - document.page.margins.bottom - 120) document.addPage();
            pdfAnalyticalHeading(document, index + 3, section.heading || 'Lectura del análisis');
            paragraphs.forEach(paragraph => { document.fillColor('#334155').font('Helvetica').fontSize(8.65).text(paragraph, x, document.y, { width, lineGap: 2.35 }); document.y += 8; });
        });
        images.slice(1).forEach(data => { document.addPage(); pdfAnalyticalHeading(document, 'A', 'Visualización complementaria'); pdfAnalyticalImage(document, data); });
        pdfVallnewsWatermarksOnTop(document);
        document.end();
    });
}

module.exports = { makePdf };
