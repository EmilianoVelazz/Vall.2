'use strict';

const PDFDocument = require('pdfkit');
const { reportLayout } = require('./report-layout');
const { datedPoints } = require('./report-observations');
const { makeLocalizedReportPdf } = require('./report-localized-pdf');
const { reportDocumentTitle } = require('../../shared/report-download-name.mjs');
const { reportBrandHeader, reportBrandFooter, reportBrandWatermark, finishReportBranding } = require('./report-branding');
const { isEquityLayout } = require('./report-executive-payload');

// Branded previews share the original compressed images in the final PDF.
// PDFKit otherwise decodes the 5000px logos for every temporary chapter.
class PreviewPdfDocument extends PDFDocument {
    constructor(...args) {
        super(...args);
        this._vallDeferBrandAssets = true;
    }
}

const PDF_COLORS = { navy: '#111827', blue: '#1F2937', cyan: '#4B5563', ink: '#1F2937', muted: '#6B7280', pale: '#F3F4F6', line: '#D1D5DB', grid: '#E5E7EB', midnight: '#111827', slate: '#1F2937', gold: '#9CA3AF', mint: '#6B7280' };
const PDF_THEMES = {
    graphite: { accent: '#EDEDED', deep: '#111827', band: '#1F2937', panel: '#1F2937' },
};

function pdfPersonalization(report) {
    const value = report?.personalization || {};
    return {
        ...value,
        audience: value.audience || 'Comité directivo',
        horizon: value.horizon || 'Corte actual',
        confidentialityLabel: value.confidentialityLabel || 'Uso interno',
    };
}

function pdfTheme(report) {
    return PDF_THEMES[report?.personalization?.theme] || PDF_THEMES.graphite;
}

function pdfCutLabel(value) {
    const date = new Date(value);
    return Number.isNaN(date.getTime())
        ? 'fecha no disponible'
        : date.toLocaleString('es-MX', { dateStyle: 'medium', timeStyle: 'short' });
}

function pdfResetFlow(document, y = document.y) {
    document.x = document.page.margins.left;
    document.y = Math.max(document.page.margins.top, y);
}

function pdfVallnewsWatermarksOnTop(document, { skipFirstPage = false, skipLastPage = false } = {}) {
    if (typeof document.bufferedPageRange !== 'function') return;
    const { start, count } = document.bufferedPageRange();
    for (let offset = 0; offset < count; offset += 1) {
        if (skipFirstPage && offset === 0) continue;
        if (skipLastPage && offset === count - 1) continue;
        document.switchToPage(start + offset);
        reportBrandWatermark(document);
    }
}

function pdfPageHeader(document, label = 'INFORME EJECUTIVO') {
    reportBrandHeader(document, label);
}

function pdfExecutiveFooter(document, page) {
    reportBrandFooter(document, page);
}

function pdfExecutiveChapter(document, index, heading, caption = '') {
    const x = document.page.margins.left;
    const width = document.page.width - document.page.margins.left - document.page.margins.right;
    const y = document.y;
    document.rect(x, y, width, 22).fillAndStroke('#F3F4F6', '#9CA3AF');
    document.rect(x, y, 27, 22).fill('#1F2937');
    document.fillColor('#ffffff').font('Helvetica-Bold').fontSize(7.5).text(String(index).padStart(2, '0'), x, y + 7, { width: 27, align: 'center' });
    document.fillColor('#1F2937').font('Helvetica-Bold').fontSize(8).text(heading, x + 37, y + 7, { characterSpacing: .45, width: width * .56, ellipsis: true });
    if (caption) document.fillColor('#6B7280').font('Helvetica').fontSize(7.5).text(caption, x + width * .48, y + 7, { width: width * .48 - 12, align: 'right', ellipsis: true });
    pdfResetFlow(document, y + 32);
}

function pdfVisualOpening(document, report) {
    const x = document.page.margins.left;
    const width = document.page.width - document.page.margins.left - document.page.margins.right;
    pdfExecutiveChapter(document, 1, 'GRAFICAS DEL CORTE', 'Evidencia visual para contrastar la lectura');
    document.fillColor('#4B5563').font('Helvetica').fontSize(8).text(
        `Lectura visual de ${report.eyebrow || report.title || 'las variables del informe'}. Cada grafica conserva su propia escala; se debe confirmar la unidad y el horario de cada fuente antes de comparar niveles entre series.`,
        x,
        document.y,
        { width, lineGap: 2 }
    );
    pdfResetFlow(document, document.y + 13);
}

function pdfVisualReading(document) {
    const x = document.page.margins.left;
    const width = document.page.width - document.page.margins.left - document.page.margins.right;
    const needed = 82;
    const bottom = document.page.height - document.page.margins.bottom;
    // Sólo ocupa espacio ya disponible en la última página visual. Así no
    // abre una hoja adicional sólo para una nota y conserva el flujo visual.
    if (document.y + needed > bottom) return;
    const y = document.y + 8;
    document.rect(x, y, width, 72).fillAndStroke('#F3F4F6', '#D1D5DB');
    document.fillColor('#1F2937').font('Helvetica-Bold').fontSize(7.5).text('CRITERIO DE LECTURA VISUAL', x + 11, y + 10, { characterSpacing: .35 });
    document.fillColor('#4B5563').font('Helvetica').fontSize(7.5).text('Las gráficas describen observaciones y no sustituyen la fuente primaria. Una trayectoria reciente no confirma causalidad, ni constituye un pronóstico o una recomendación. Confirma la unidad, el horario de corte y el hecho que podría cambiar la señal.', x + 11, y + 23, { width: width - 22, lineGap: 1.5 });
    pdfResetFlow(document, y + 82);
}

function pdfDataOpening(document) {
    const x = document.page.margins.left;
    const width = document.page.width - document.page.margins.left - document.page.margins.right;
    pdfExecutiveChapter(document, 2, 'PANORAMA Y DATOS', 'Indicadores, comparativos y tablas verificables del corte');
    document.fillColor('#4B5563').font('Helvetica').fontSize(7.5).text(
        'Detalle de las referencias disponibles. Las fechas de observación y las unidades pueden diferir entre fuentes.',
        x,
        document.y,
        { width, lineGap: 2, height: 34, ellipsis: true }
    );
    pdfResetFlow(document, document.y + 14);
}

function pdfAddPage(document, layout = 'portrait', label = 'INFORME EJECUTIVO') {
    const margin = document._vallPdfPageMargin || (layout === 'landscape' ? 42 : 48);
    document._vallPdfPageLabel = document._vallPdfMarketEdition ? (label === 'INFORME EJECUTIVO' ? 'INFORME DE BOLSA' : /BOLSA/.test(label) ? label : 'BOLSA / ' + label) : label;
    document.addPage({ size: document._vallPdfPageSize || 'A4', layout, margin });
}

function ensurePdfSpace(document, needed = 70, layout = 'portrait', label = 'INFORME EJECUTIVO') {
    const bottom = document.page.height - document.page.margins.bottom - 30;
    if (document.y + needed > bottom) pdfAddPage(document, layout, label);
    else pdfResetFlow(document);
}

function pdfSection(document, heading, text, { link } = {}) {
    if (!text) return;
    const width = document.page.width - document.page.margins.left - document.page.margins.right;
    const drawHeading = () => {
        document.fillColor(PDF_COLORS.blue).font('Helvetica-Bold').fontSize(11.5)
            .text(heading, document.page.margins.left, document.y, { width, lineGap: 2 });
        pdfResetFlow(document, document.y + 9);
    };
    ensurePdfSpace(document, 76);
    drawHeading();
    const paragraphs = String(text).replace(/\r/g, '').split(/\n{2,}/).filter(part => part.trim());
    for (const paragraph of paragraphs) {
        let remaining = paragraph.trim();
        while (remaining) {
            document.font('Helvetica').fontSize(10.5);
            const available = document.page.height - document.page.margins.bottom - 30 - document.y;
            const options = { width, lineGap: 3, ...(link ? { link } : {}) };
            if (available < 30) {
                pdfAddPage(document, 'portrait', document._vallPdfPageLabel);
                drawHeading();
                continue;
            }
            let chunk = remaining;
            if (document.heightOfString(chunk, options) > available) {
                let low = 0, high = remaining.length;
                while (low < high) {
                    const middle = Math.ceil((low + high) / 2);
                    if (document.heightOfString(remaining.slice(0, middle), options) <= available) low = middle;
                    else high = middle - 1;
                }
                const boundary = remaining.slice(0, low).search(/\s+\S*$/);
                chunk = remaining.slice(0, boundary > 0 ? boundary : Math.max(1, low));
            }
            document.fillColor(PDF_COLORS.ink).font('Helvetica').fontSize(10.5)
                .text(chunk, document.page.margins.left, document.y, options);
            remaining = remaining.slice(chunk.length).trimStart();
            pdfResetFlow(document, document.y + 9);
        }
    }
    pdfResetFlow(document, document.y + 8);
}

function pdfUserHeading(document, heading) {
    const width = document.page.width - document.page.margins.left - document.page.margins.right;
    document.fillColor(PDF_COLORS.blue).font('Helvetica-Bold').fontSize(11.5)
        .text(heading, document.page.margins.left, document.y, { width, lineGap: 2 });
    pdfResetFlow(document, document.y + 10);
}

function pdfMetricGrid(document, metrics, heading = '', continuation = false) {
    if (!metrics?.length) return;
    if (metrics.length > 4) {
        for (let start = 0; start < metrics.length; start += 4) pdfMetricGrid(document, metrics.slice(start, start + 4), heading, start > 0);
        return;
    }
    const items = metrics.slice(0, 4);
    const gap = 10; const columns = 2;
    const width = (document.page.width - document.page.margins.left - document.page.margins.right - gap) / columns;
    const sizes = items.map(metric => {
        const options = { width: width - 24, lineGap: 2 };
        const label = document.font('Helvetica-Bold').fontSize(8).heightOfString(metric.label, options);
        const value = document.font('Helvetica-Bold').fontSize(14).heightOfString(metric.value, options);
        const change = metric.change ? document.font('Helvetica').fontSize(8).heightOfString(metric.change, options) : 0;
        return { label, value, change };
    });
    const height = Math.max(72, ...sizes.map(size => size.label + size.value + size.change + 30)); const rows = Math.ceil(items.length / columns);
    const needed = rows * height + Math.max(0, rows - 1) * gap + 15;
    if (needed > document.page.height - document.page.margins.top - document.page.margins.bottom - 90) {
        items.forEach(metric => pdfSection(document, metric.label, [metric.value, metric.change].filter(Boolean).join('\n')));
        return;
    }
    const previousPage = document._vallPdfPageNumber;
    ensurePdfSpace(document, needed + (heading ? 30 : 0), 'portrait', heading || 'INDICADORES');
    if (heading && (!continuation || previousPage !== document._vallPdfPageNumber)) pdfUserHeading(document, heading);
    const startY = document.y;
    items.forEach((metric, index) => {
        const column = index % columns; const row = Math.floor(index / columns);
        const x = document.page.margins.left + column * (width + gap); const y = startY + row * (height + gap);
        document.roundedRect(x, y, width, height, 7).fillAndStroke(PDF_COLORS.pale, '#D1D5DB');
        document.rect(x, y, 4, height).fill(index % 2 ? PDF_COLORS.cyan : PDF_COLORS.blue);
        const options = { width: width - 24, lineGap: 2 };
        document.fillColor('#4B5563').font('Helvetica-Bold').fontSize(8).text(metric.label, x + 12, y + 10, options);
        document.fillColor(PDF_COLORS.navy).font('Helvetica-Bold').fontSize(14).text(metric.value, x + 12, y + 15 + sizes[index].label, options);
        if (metric.change) document.fillColor('#6B7280').font('Helvetica').fontSize(8).text(metric.change, x + 12, y + 20 + sizes[index].label + sizes[index].value, options);
    });
    pdfResetFlow(document, startY + rows * height + Math.max(0, rows - 1) * gap + 16);
}

function pdfValue(value) {
    return Number(value).toLocaleString('es-MX', { maximumFractionDigits: Math.abs(Number(value)) >= 100 ? 2 : 4 });
}

function pdfBeforeAfter(document, rows) {
    if (!rows?.length) return;
    const x = document.page.margins.left;
    const contentWidth = document.page.width - document.page.margins.left - document.page.margins.right;
    const gap = 10; const columns = 2; const width = (contentWidth - gap) / columns; const height = 82;
    const count = Math.min(rows.length, 4); const rowCount = Math.ceil(count / columns);
    ensurePdfSpace(document, 31 + rowCount * height + Math.max(0, rowCount - 1) * gap + 16);
    document.fillColor(PDF_COLORS.blue).font('Helvetica-Bold').fontSize(10.8).text('ANTES VS. AHORA', x, document.y, { characterSpacing: .28 });
    document.fillColor(PDF_COLORS.muted).font('Helvetica').fontSize(7.5).text('Cierre previo verificable frente al corte actual de la misma serie.', x, document.y + 15, { width: contentWidth });
    const startY = document.y + 30;
    rows.slice(0, count).forEach((item, index) => {
        const column = index % columns; const row = Math.floor(index / columns);
        const cardX = x + column * (width + gap); const cardY = startY + row * (height + gap);
        const positive = item.change >= 0;
        const accent = positive ? '#269b79' : '#b04772';
        document.roundedRect(cardX, cardY, width, height, 7).fillAndStroke('#F9FAFB', '#D1D5DB');
        document.rect(cardX, cardY, 4, height).fill(accent);
        document.fillColor(PDF_COLORS.navy).font('Helvetica-Bold').fontSize(7.8).text(item.label, cardX + 12, cardY + 9, { width: width - 24, ellipsis: true });
        document.fillColor('#6B7280').font('Helvetica-Bold').fontSize(7.5).text('ANTES', cardX + 12, cardY + 27);
        document.fillColor(PDF_COLORS.ink).font('Helvetica-Bold').fontSize(9).text(`${pdfValue(item.previous)}${item.unit ? ` ${item.unit}` : ''}`, cardX + 12, cardY + 38, { width: width * .43, ellipsis: true });
        document.fillColor('#6B7280').font('Helvetica-Bold').fontSize(7.5).text('AHORA', cardX + width * .52, cardY + 27);
        document.fillColor(PDF_COLORS.ink).font('Helvetica-Bold').fontSize(9).text(`${pdfValue(item.current)}${item.unit ? ` ${item.unit}` : ''}`, cardX + width * .52, cardY + 38, { width: width * .35, ellipsis: true });
        document.fillColor(accent).font('Helvetica-Bold').fontSize(7.8).text(`${item.change >= 0 ? '+' : ''}${item.change.toFixed(2)}%`, cardX + 12, cardY + 61, { width: width - 24, align: 'right' });
    });
    pdfResetFlow(document, startY + rowCount * height + Math.max(0, rowCount - 1) * gap + 16);
}

function pdfDecisionSnapshot(document, report) {
    const brief = report.executiveBrief || {};
    const thesis = brief.thesis || report.summary;
    const question = brief.committeeQuestion || '¿Qué dato verificable debe confirmar el comité antes de decidir?';
    if (!thesis && !question) return;
    const x = document.page.margins.left;
    const width = document.page.width - document.page.margins.left - document.page.margins.right;
    const split = Math.round(width * .61);
    const thesisText = thesis || 'El corte no contiene una tesis adicional.';
    document.font('Helvetica').fontSize(8.55);
    const thesisHeight = document.heightOfString(thesisText, { width: split - 33, lineGap: 2 });
    document.font('Helvetica-Bold').fontSize(8.35);
    const questionHeight = document.heightOfString(question, { width: width - split - 31, lineGap: 1.8 });
    const boxHeight = Math.max(104, Math.ceil(Math.max(thesisHeight, questionHeight)) + 48);
    ensurePdfSpace(document, boxHeight + 16);
    const y = document.y;
    document.roundedRect(x, y, width, boxHeight, 9).fillAndStroke(PDF_COLORS.midnight, '#4B5563');
    document.rect(x, y, 5, boxHeight).fill(PDF_COLORS.gold);
    document.fillColor('#9CA3AF').font('Helvetica-Bold').fontSize(7.5).text('LECTURA PARA DIRECCIÓN', x + 18, y + 14, { characterSpacing: .6 });
    document.fillColor('#EDEDED').font('Helvetica').fontSize(8.55).text(thesisText, x + 18, y + 30, { width: split - 33, lineGap: 2 });
    document.strokeColor('#4B5563').lineWidth(.65).moveTo(x + split, y + 14).lineTo(x + split, y + boxHeight - 14).stroke();
    document.fillColor('#9CA3AF').font('Helvetica-Bold').fontSize(7.5).text('PREGUNTA DE DECISIÓN', x + split + 17, y + 14, { width: width - split - 29, characterSpacing: .5 });
    document.fillColor('#ffffff').font('Helvetica-Bold').fontSize(8.35).text(question, x + split + 17, y + 30, { width: width - split - 31, lineGap: 1.8 });
    pdfResetFlow(document, y + boxHeight + 18);
}

function pdfReportPassport(document, report) {
    const x = document.page.margins.left;
    const contentWidth = document.page.width - document.page.margins.left - document.page.margins.right;
    const personalization = pdfPersonalization(report);
    const items = [
        { label: 'HORA DE CORTE', value: pdfCutLabel(report.generatedAt) },
        { label: 'AUDIENCIA', value: personalization.audience },
        { label: 'HORIZONTE', value: personalization.horizon },
        { label: 'FUENTES', value: `${report.sources?.length || 0} referencias` },
    ];
    ensurePdfSpace(document, 76);
    document.fillColor(PDF_COLORS.muted).font('Helvetica-Bold').fontSize(7.5).text('FICHA DE CONTROL DEL CORTE', x, document.y, { characterSpacing: .6 });
    const y = document.y + 15; const gap = 7; const cardWidth = (contentWidth - gap * 3) / 4;
    items.forEach((item, index) => {
        const cardX = x + index * (cardWidth + gap);
        document.roundedRect(cardX, y, cardWidth, 46, 6).fillAndStroke('#F9FAFB', '#D1D5DB');
        document.rect(cardX, y, 3, 46).fill(index === 0 ? PDF_COLORS.gold : index % 2 ? PDF_COLORS.cyan : PDF_COLORS.blue);
        document.fillColor('#6B7280').font('Helvetica-Bold').fontSize(7.5).text(item.label, cardX + 9, y + 8, { width: cardWidth - 16, ellipsis: true });
        document.fillColor(PDF_COLORS.navy).font('Helvetica-Bold').fontSize(7.5).text(item.value, cardX + 9, y + 21, { width: cardWidth - 16, height: 18, ellipsis: true });
    });
    pdfResetFlow(document, y + 60);
}

function pdfDecisionMap(document, report) {
    const brief = report.executiveBrief || {};
    const drivers = brief.mode !== 'deterministic' && brief.drivers?.length ? brief.drivers : report.takeaways || [];
    const risks = brief.mode !== 'deterministic' && brief.risks?.length ? brief.risks : report.watchlist || [];
    const x = document.page.margins.left;
    const contentWidth = document.page.width - document.page.margins.left - document.page.margins.right;
    const gap = 11; const width = report.personalization?.sections?.risks === false ? contentWidth : (contentWidth - gap) / 2;
    const pointHeight = (points, availableWidth) => points.reduce((sum, point) => {
        document.font('Helvetica').fontSize(9.2);
        return sum + Math.max(24, document.heightOfString(point, { width: availableWidth - 48, lineGap: 2 }) + 10);
    }, 0);
    const driverHeight = pointHeight(drivers.slice(0, 3), width);
    const riskHeight = pointHeight(risks.slice(0, 3), width);
    // El agente puede entregar tres puntos largos. La altura se adapta al
    // contenido para conservar toda la evidencia en vez de ocultarla con puntos suspensivos.
    const cardHeight = Math.max(116, Math.max(driverHeight, riskHeight) + 41);
    if (cardHeight + 54 > document.page.height - document.page.margins.top - document.page.margins.bottom - 60) {
        pdfSection(document, 'CLAVES PARA DIRECCION', drivers.join('\n\n'));
        if (report.personalization?.sections?.risks !== false) pdfSection(document, 'RIESGOS A VIGILAR', risks.join('\n\n'));
        return;
    }
    ensurePdfSpace(document, cardHeight + 54, 'portrait', 'MAPA DE DECISIÓN');
    const startY = document.y;
    document.fillColor('#1F2937').font('Helvetica-Bold').fontSize(10.8).text('MAPA DE DECISIÓN', x, startY, { characterSpacing: .34 });
    document.fillColor(PDF_COLORS.muted).font('Helvetica').fontSize(7.5).text('Señales que respaldan la lectura y condiciones que requieren contraste antes de escalar una decisión.', x, startY + 15, { width: contentWidth });
    const y = startY + 31;
    const drawPanel = (panelX, heading, points, accent, background, empty) => {
        document.roundedRect(panelX, y, width, cardHeight, 8).fillAndStroke(background, accent);
        document.rect(panelX, y, 4, cardHeight).fill(accent);
        document.fillColor(accent).font('Helvetica-Bold').fontSize(7.5).text(heading, panelX + 14, y + 14, { width: width - 26, characterSpacing: .64 });
        if (!points.length) {
            document.fillColor(PDF_COLORS.muted).font('Helvetica').fontSize(8).text(empty, panelX + 14, y + 36, { width: width - 28, lineGap: 2 });
            return;
        }
        let cursorY = y + 32;
        points.slice(0, 3).forEach((point, index) => {
            document.font('Helvetica').fontSize(9.2);
            const height = Math.max(24, document.heightOfString(point, { width: width - 48, lineGap: 2 }) + 10);
            if (index) document.strokeColor('#D1D5DB').lineWidth(.45).moveTo(panelX + 14, cursorY - 4).lineTo(panelX + width - 14, cursorY - 4).stroke();
            document.circle(panelX + 21, cursorY + 6, 5.5).fill(accent);
            document.fillColor('#ffffff').font('Helvetica-Bold').fontSize(7.5).text(String(index + 1), panelX + 17.4, cursorY + 3.6, { width: 7, align: 'center' });
            document.fillColor(PDF_COLORS.ink).font('Helvetica').fontSize(9.2).text(point, panelX + 33, cursorY, { width: width - 48, lineGap: 2 });
            cursorY += height;
        });
    };
    drawPanel(x, 'IMPULSORES A CONFIRMAR', drivers, '#4B5563', '#F3F4F6', 'No se identificaron impulsores adicionales en este corte.');
    if (report.personalization?.sections?.risks !== false) drawPanel(x + width + gap, 'RIESGOS A VIGILAR', risks, '#b04772', '#fff6f8', 'No se identificaron riesgos adicionales en este corte.');
    pdfResetFlow(document, y + cardHeight + 13);
    pdfSection(document, 'SEÑALES ADICIONALES', drivers.slice(3).join('\n\n'));
    if (report.personalization?.sections?.risks !== false) pdfSection(document, 'RIESGOS ADICIONALES', risks.slice(3).join('\n\n'));
}

function pdfValidationPlan(document, report) {
    const brief = report.executiveBrief || {};
    const checks = (report.metrics || []).slice(0, 3).map(metric => `Confirmar ${metric.label || 'indicador'}: ${metric.value || 'sin valor'}${metric.change ? ` (${metric.change})` : ''}.`);
    const monitoring = (report.watchlist || brief.risks || []).slice(0, 2);
    const items = [
        { label: 'DECISIÓN A PREPARAR', text: brief.committeeQuestion || 'Definir el dato que confirmaría o cambiaría la lectura antes de tomar una decisión.' },
        { label: 'VALIDAR EN LA PRÓXIMA VENTANA', text: checks.length ? checks.join(' ') : 'Contrastar los indicadores del corte contra su fuente primaria y su hora de actualización.' },
        { label: 'SEGUIMIENTO ASIGNABLE', text: monitoring.length ? monitoring.join(' ') : 'Asignar responsable, umbral y fuente de confirmación para el siguiente corte.' },
    ];
    const x = document.page.margins.left;
    const contentWidth = document.page.width - document.page.margins.left - document.page.margins.right;
    ensurePdfSpace(document, 175, 'portrait', 'PLAN DE VALIDACIÓN');
    const startY = document.y;
    document.fillColor(PDF_COLORS.blue).font('Helvetica-Bold').fontSize(10.8).text('PLAN DE VALIDACIÓN', x, startY, { characterSpacing: .3 });
    document.fillColor(PDF_COLORS.muted).font('Helvetica').fontSize(7.5).text('Acciones de contraste derivadas de las señales disponibles. No constituye una recomendación de inversión.', x, startY + 15, { width: contentWidth });
    let y = startY + 32;
    items.forEach((item, index) => {
        document.font('Helvetica').fontSize(8.25);
        const height = Math.max(42, document.heightOfString(item.text, { width: contentWidth - 56, lineGap: 1.75 }) + 29);
        if (y + height > document.page.height - document.page.margins.bottom) {
            pdfAddPage(document, 'portrait', 'PLAN DE VALIDACIÓN'); y = document.y;
        }
        document.roundedRect(x, y, contentWidth, height, 7).fillAndStroke(index === 0 ? '#F3F4F6' : '#F9FAFB', '#D1D5DB');
        document.roundedRect(x + 12, y + 11, 22, 22, 11).fill(index === 0 ? PDF_COLORS.gold : PDF_COLORS.blue);
        document.fillColor('#ffffff').font('Helvetica-Bold').fontSize(8).text(String(index + 1), x + 12, y + 17, { width: 22, align: 'center' });
        document.fillColor('#4B5563').font('Helvetica-Bold').fontSize(7.5).text(item.label, x + 45, y + 9, { width: contentWidth - 58, characterSpacing: .46 });
        document.fillColor(PDF_COLORS.ink).font('Helvetica').fontSize(8.25).text(item.text, x + 45, y + 19, { width: contentWidth - 58, height: height - 22, lineGap: 1.75, ellipsis: true });
        y += height + 6;
    });
    pdfResetFlow(document, y + 3);
}

function pdfEditorialTraceability(document, report) {
    const brief = report.executiveBrief;
    if (!brief?.traceability) return;
    const evidenceById = new Map((brief.evidence || []).map(item => [item.id, item]));
    const entries = [
        { label: 'Tesis', text: brief.thesis, trace: brief.traceability.thesis },
        ...(brief.drivers || []).map((text, index) => ({ label: `Impulsor ${index + 1}`, text, trace: brief.traceability.drivers?.[index] })),
        ...(brief.risks || []).map((text, index) => ({ label: `Riesgo ${index + 1}`, text, trace: brief.traceability.risks?.[index] })),
    ].filter(item => item.text);
    if (!entries.length) return;
    pdfSection(document, 'TRAZABILIDAD POR CONCLUSIÓN', brief.traceabilityNote || 'Cada categoría describe el tipo de afirmación. Las referencias enlazadas pertenecen al corte utilizado; una referencia pendiente no cuenta con respaldo individual registrado.');
    const width = document.page.width - document.page.margins.left - document.page.margins.right;
    const x = document.page.margins.left;
    const kindLabel = { observed: 'DATO OBSERVADO', interpretation: 'INTERPRETACIÓN CONDICIONAL', pending: 'PENDIENTE DE VALIDAR' };
    for (const entry of entries) {
        const trace = entry.trace || { kind: 'pending', evidenceIds: [] };
        const label = kindLabel[trace.kind] || kindLabel.pending;
        const heading = `${label} · ${entry.label}`;
        const claim = String(entry.text || '');
        document.font('Helvetica-Bold').fontSize(8.2);
        ensurePdfSpace(document, document.heightOfString(heading, { width }) + 12);
        document.fillColor(PDF_COLORS.navy).text(heading, x, document.y, { width });
        pdfResetFlow(document, document.y + 3);
        document.font('Helvetica').fontSize(8.4);
        ensurePdfSpace(document, document.heightOfString(claim, { width }) + 10);
        document.fillColor(PDF_COLORS.ink).text(claim, x, document.y, { width, lineGap: 2 });
        pdfResetFlow(document, document.y + 4);
        const refs = (trace.evidenceIds || []).map(id => evidenceById.get(id)).filter(Boolean);
        if (!refs.length) {
            document.font('Helvetica-Oblique').fontSize(7.5);
            ensurePdfSpace(document, 22);
            document.fillColor(PDF_COLORS.muted).text('No hay una referencia individual vinculada en este corte.', x + 10, document.y, { width: width - 10 });
            pdfResetFlow(document, document.y + 5);
            continue;
        }
        for (const ref of refs) {
            const metadata = [ref.date, ref.unit, ref.source].filter(Boolean).join(' · ');
            const title = `Referencia: ${ref.label || ref.id}${metadata ? ` · ${metadata}` : ''}`;
            document.font('Helvetica-Bold').fontSize(7.5);
            ensurePdfSpace(document, document.heightOfString(title, { width: width - 10 }) + 8);
            document.fillColor(PDF_COLORS.blue).text(title, x + 10, document.y, { width: width - 10 });
            pdfResetFlow(document, document.y + 2);
            if (ref.excerpt) {
                document.font('Helvetica').fontSize(7.5);
                ensurePdfSpace(document, document.heightOfString(ref.excerpt, { width: width - 10 }) + 7);
                document.fillColor(PDF_COLORS.muted).text(ref.excerpt, x + 10, document.y, { width: width - 10, lineGap: 1.5 });
                pdfResetFlow(document, document.y + 2);
            }
            if (/^https?:\/\//i.test(ref.url || '')) {
                document.font('Helvetica').fontSize(7.5);
                ensurePdfSpace(document, 18);
                document.fillColor(PDF_COLORS.blue).text(ref.url, x + 10, document.y, { width: width - 10, link: ref.url, underline: true });
                pdfResetFlow(document, document.y + 6);
            }
        }
    }
}

function pdfExecutiveCover(document, title, report) {
    const personalization = pdfPersonalization(report);
    pdfPageHeader(document, isEquityLayout(report) ? 'INFORME DE BOLSA' : report.collection === 'mexico' ? 'INFORME DE MEXICO' : 'INFORME EJECUTIVO');
    pdfExecutiveFooter(document, 1);
    const x = document.page.margins.left;
    const width = document.page.width - x - document.page.margins.right;
    document.fillColor(PDF_COLORS.muted).font('Helvetica-Bold').fontSize(8)
        .text('VALLNEWS / INTELIGENCIA ECONOMICA', x, document.y, { width, characterSpacing: .8 });
    pdfResetFlow(document, document.y + 10);
    document.fillColor(PDF_COLORS.navy).font('Helvetica-Bold').fontSize(24)
        .text(report.title || title, x, document.y, { width, lineGap: 3 });
    pdfResetFlow(document, document.y + 10);
    const metadata = [
        report.eyebrow,
        'Corte: ' + pdfCutLabel(report.generatedAt),
        [personalization.audience, personalization.horizon, ({ standard: 'Estándar', brief: 'Breve y accionable', detailed: 'Detallado con evidencia' })[personalization.depth]].filter(Boolean).join(' / '),
        [personalization.recipientName, personalization.organization].filter(Boolean).join(' / '),
        report.baseReport?.title ? `Base: ${report.baseReport.title}` : '',
    ].filter(Boolean);
    document.fillColor(PDF_COLORS.muted).font('Helvetica').fontSize(9)
        .text(metadata.join('\n'), x, document.y, { width, lineGap: 3 });
    pdfResetFlow(document, document.y + 14);
    document.strokeColor(PDF_COLORS.line).moveTo(x, document.y).lineTo(x + width, document.y).stroke();
    pdfResetFlow(document, document.y + 14);
    pdfSection(document, 'RESUMEN EJECUTIVO', report.summary);
    pdfSection(document, 'OBJETIVO DE LA LECTURA', report.objective);
    const brief = report.executiveBrief;
    if (brief?.mode === 'ai') {
        const editorial = [brief.context, brief.thesis].filter(value => value && value !== report.summary && value !== report.objective);
        pdfSection(document, 'LECTURA EDITORIAL', [...new Set(editorial)].join('\n\n'));
    }
}

function pdfTableHeading(document, table) {
    const x = document.page.margins.left; const contentWidth = document.page.width - document.page.margins.left - document.page.margins.right;
    document.fillColor(PDF_COLORS.navy).font('Helvetica-Bold').fontSize(12.2).text(table.title, x, document.y);
    if (table.note) {
        document.moveDown(.18).fillColor(PDF_COLORS.muted).font('Helvetica').fontSize(7.6).text(table.note, x, document.y, { width: contentWidth, lineGap: 2 });
    }
    pdfResetFlow(document, document.y + 9);
}

function pdfCompactTable(document, table) {
    ensurePdfSpace(document, 115, 'portrait', 'DATOS DEL CORTE');
    pdfTableHeading(document, table);
    const x = document.page.margins.left; const contentWidth = document.page.width - document.page.margins.left - document.page.margins.right;
    const cols = table.columns.slice(0, 6);
    const widths = cols.map((_, index) => cols.length === 1 ? contentWidth : index === 0 ? contentWidth * .25 : (contentWidth * .75) / (cols.length - 1));
    const rowHeight = (cells, header = false) => {
        document.font(header ? 'Helvetica-Bold' : 'Helvetica').fontSize(header ? 7.5 : 7.8);
        return Math.max(header ? 21 : 23, ...cols.map((_, index) => document.heightOfString(String(cells[index] || ''), { width: widths[index] - 10, lineGap: 1.5 }) + 9));
    };
    const drawRow = (cells, header = false) => {
        const height = rowHeight(cells, header); const y = document.y; let cursor = x;
        cols.forEach((_, index) => { document.rect(cursor, y, widths[index], height).fillAndStroke(header ? '#E5E7EB' : '#F9FAFB', '#D1D5DB'); cursor += widths[index]; });
        cursor = x;
        cols.forEach((_, index) => {
            document.fillColor(header ? '#1F2937' : PDF_COLORS.ink).font(header ? 'Helvetica-Bold' : 'Helvetica').fontSize(header ? 7.5 : 7.8)
                .text(String(cells[index] || ''), cursor + 5, y + 5, { width: widths[index] - 10, lineGap: 1.5, ellipsis: true });
            cursor += widths[index];
        });
        pdfResetFlow(document, y + height);
    };
    const drawHeader = () => drawRow(cols, true);
    drawHeader();
    table.rows.forEach(row => {
        const height = rowHeight(row);
        if (document.y + height > document.page.height - document.page.margins.bottom - 30) {
            pdfAddPage(document, 'portrait', 'DATOS DEL CORTE');
            drawHeader();
        }
        drawRow(row);
    });
    pdfResetFlow(document, document.y + 9);
}

function pdfDataCards(document, table) {
    ensurePdfSpace(document, 115, 'portrait', 'DATOS DEL CORTE');
    pdfTableHeading(document, table);
    const x = document.page.margins.left; const contentWidth = document.page.width - document.page.margins.left - document.page.margins.right;
    const columns = table.columns.slice(0, 6); const dataColumns = columns.slice(1); const cardGap = 8; const dataGap = 7; const dataWidth = (contentWidth - dataGap * 2) / 3;
    table.rows.forEach((row, rowIndex) => {
        const fields = dataColumns.map((column, index) => ({ label: column, value: String(row[index + 1] || '') }));
        const fieldRows = Math.ceil(fields.length / 3);
        const labelHeight = document.font('Helvetica-Bold').fontSize(7.5).heightOfString(String(row[0] || ''), { width: contentWidth - 26, lineGap: 1 });
        const gridHeights = Array.from({ length: fieldRows }, (_, gridRow) => Math.max(...fields.slice(gridRow * 3, gridRow * 3 + 3).map(field => {
            document.font('Helvetica').fontSize(7.5);
            return document.heightOfString(`${field.label}\n${field.value}`, { width: dataWidth - 10, lineGap: 1.4 }) + 4;
        })));
        const height = Math.max(48, 19 + labelHeight + gridHeights.reduce((sum, value) => sum + value, 0) + 10);
        if (document.y + height > document.page.height - document.page.margins.bottom - 30) {
            pdfAddPage(document, 'portrait', 'DATOS DEL CORTE');
        }
        const y = document.y;
        document.roundedRect(x, y, contentWidth, height, 6).fillAndStroke(rowIndex % 2 ? '#F9FAFB' : '#F3F4F6', '#D1D5DB');
        document.rect(x, y, 4, height).fill(rowIndex % 2 ? PDF_COLORS.cyan : PDF_COLORS.blue);
        document.fillColor(PDF_COLORS.navy).font('Helvetica-Bold').fontSize(7.5).text(String(row[0] || ''), x + 12, y + 8, { width: contentWidth - 24, lineGap: 1, ellipsis: true });
        const fieldY = y + 11 + labelHeight;
        fields.forEach((field, index) => {
            const fieldColumn = index % 3; const fieldRow = Math.floor(index / 3);
            const previousRowsHeight = gridHeights.slice(0, fieldRow).reduce((sum, value) => sum + value, 0);
            const fieldX = x + 12 + fieldColumn * (dataWidth + dataGap);
            const rowY = fieldY + previousRowsHeight;
            document.fillColor('#6B7280').font('Helvetica-Bold').fontSize(7.5).text(field.label, fieldX, rowY, { width: dataWidth - 10, ellipsis: true });
            document.fillColor(PDF_COLORS.ink).font('Helvetica').fontSize(7.5).text(field.value, fieldX, rowY + 8, { width: dataWidth - 10, lineGap: 1.4, ellipsis: true });
        });
        pdfResetFlow(document, y + height + cardGap);
    });
    pdfResetFlow(document, document.y + 2);
}

function pdfTable(document, table) {
    if (table.columns.length > 6) {
        for (let start = 1; start < table.columns.length; start += 5) pdfCompactTable(document, {
            ...table,
            columns: [table.columns[0], ...table.columns.slice(start, start + 5)],
            rows: table.rows.map(row => [row[0], ...row.slice(start, start + 5)]),
        });
        return;
    }
    // Una tabla ancha pero breve sigue siendo más eficiente como tabla: seis
    // columnas y hasta cuatro filas caben con legibilidad en A4. Las fichas se
    // reservan para matrices extensas, donde sí evitan una página horizontal.
    const isBriefWideTable = (table.columns || []).length <= 6 && (table.rows || []).length <= 4;
    if (isBriefWideTable) pdfCompactTable(document, table);
    else pdfDataCards(document, table);
}

function pdfLineChart(document, visual, pageLabel = 'SEÑALES DEL MERCADO', options = {}) {
    const series = (visual.series || []).map(item => ({ ...item, points: datedPoints(item.points) })).filter(item => item.points.length > 1).map(item => {
        const first = item.points[0], last = item.points.at(-1), delta = last.value - first.value;
        const change = visual.unit === '%' ? delta : first.value > 0 ? delta / first.value * 100 : null;
        const format = value => value.toLocaleString('es-MX', { maximumFractionDigits: options.compactLegend && (value === 0 || Math.abs(value) >= .01) ? 2 : 8 });
        const date = new Date(last.timestamp).toLocaleDateString('es-MX', { timeZone: 'UTC', day: '2-digit', month: 'short', year: 'numeric' });
        const movement = change === null ? 'No calculable' : `${change > 0 ? '+' : ''}${format(change)} ${visual.unit === '%' ? 'p. p.' : '%'}`;
        return { ...item, legend: options.compactLegend ? `${item.label} · ${format(last.value)} ${visual.unit || ''}\n${date} · Cambio: ${movement}` : `${item.label}\nÚltimo dato: ${format(last.value)} ${visual.unit || ''} · ${date}\nCambio del tramo: ${movement}` };
    });
    if (!series.length) return;
    const requestedHeight = Number(options.chartHeight);
    const chartHeight = Number.isFinite(requestedHeight) ? Math.max(108, Math.min(250, requestedHeight)) : 160;
    const x = document.page.margins.left;
    const contentWidth = document.page.width - document.page.margins.left - document.page.margins.right;
    const legendColumns = series.length > 1 ? 2 : 1, legendWidth = contentWidth / legendColumns;
    const legendRows = Array.from({ length: Math.ceil(series.length / legendColumns) }, (_, row) => Math.max(...series.slice(row * legendColumns, (row + 1) * legendColumns).map(item => document.font('Helvetica').fontSize(7.5).heightOfString(item.legend, { width: legendWidth - 22 }) + 8)));
    const caption = `${visual.unit || ''}${visual.note ? ` · ${visual.note}` : ''}`;
    const headingHeight = document.font('Helvetica-Bold').fontSize(14).heightOfString(visual.title, { width: contentWidth });
    const captionHeight = document.font('Helvetica').fontSize(7.7).heightOfString(caption, { width: contentWidth });
    ensurePdfSpace(document, chartHeight + headingHeight + captionHeight + legendRows.reduce((sum, height) => sum + height, 0) + 58, 'portrait', pageLabel);
    document.fillColor(PDF_COLORS.navy).font('Helvetica-Bold').fontSize(14).text(visual.title, x, document.y);
    document.moveDown(.2).fillColor(PDF_COLORS.muted).font('Helvetica').fontSize(7.7).text(caption, x, document.y, { width: contentWidth });
    pdfResetFlow(document, document.y + 14);
    const x0 = x + 39; const y0 = document.y; const chartWidth = document.page.width - document.page.margins.left - document.page.margins.right - 47;
    const values = series.flatMap(item => item.points.map(point => point.value)); const rawMin = Math.min(...values); const rawMax = Math.max(...values); const gap = (rawMax - rawMin) || Math.max(Math.abs(rawMax) * .04, 1); const min = rawMin - gap * .12; const max = rawMax + gap * .12;
    const axisDigits = Math.min(8, Math.max(2, Math.ceil(-Math.log10((max - min) / 2)) + 1));
    [0, .5, 1].forEach(position => {
        const y = y0 + chartHeight * position; const value = max - ((max - min) * position);
        document.strokeColor(PDF_COLORS.grid).lineWidth(.55).moveTo(x0, y).lineTo(x0 + chartWidth, y).stroke();
        document.fillColor(PDF_COLORS.muted).font('Helvetica').fontSize(7.5).text(value.toLocaleString('es-MX', { maximumFractionDigits: axisDigits }), x, y - 3, { width: 31, align: 'right' });
    });
    const colors = options.colors || ['#111827', '#4B5563', '#6B7280', '#9CA3AF', '#D1D5DB'];
    const dates = [...new Set(series.flatMap(item => item.points.map(point => point.timestamp)))].sort((a, b) => a - b);
    const firstDate = dates[0], span = dates.at(-1) - firstDate;
    const coordinate = date => x0 + (span ? (date - firstDate) / span : .5) * chartWidth;
    series.forEach((item, seriesIndex) => {
        const points = item.points; document.strokeColor(colors[seriesIndex % colors.length]).lineWidth(1.7);
        points.forEach((point, index) => {
            const pointX = coordinate(point.timestamp);
            const pointY = y0 + chartHeight - ((point.value - min) / (max - min)) * chartHeight;
            if (index === 0) document.moveTo(pointX, pointY); else document.lineTo(pointX, pointY);
        });
        document.stroke();
        const last = points.at(-1);
        document.circle(coordinate(last.timestamp), y0 + chartHeight - ((last.value - min) / (max - min)) * chartHeight, 2.6).fill(colors[seriesIndex % colors.length]);
    });
    [...new Set([0, Math.round((dates.length - 1) / 2), dates.length - 1])].forEach(index => {
        const label = new Date(dates[index]).toLocaleDateString('es-MX', { timeZone: 'UTC', day: '2-digit', month: 'short', year: 'numeric' });
        const position = index === 0 ? x0 : index === dates.length - 1 ? x0 + chartWidth - 64 : coordinate(dates[index]) - 32;
        document.fillColor(PDF_COLORS.muted).font('Helvetica').fontSize(7.5).text(label, position, y0 + chartHeight + 8, { width: 64, align: index === 0 ? 'left' : index === dates.length - 1 ? 'right' : 'center' });
    });
    let legendY = y0 + chartHeight + 25;
    legendRows.forEach((height, row) => {
        series.slice(row * legendColumns, (row + 1) * legendColumns).forEach((item, column) => {
            const index = row * legendColumns + column, legendX = x + column * legendWidth;
            document.rect(legendX, legendY + 3, 10, 3).fill(colors[index % colors.length]);
            document.fillColor('#4B5563').font('Helvetica').fontSize(7.5).text(item.legend, legendX + 16, legendY, { width: legendWidth - 22 });
        });
        legendY += height;
    });
    pdfResetFlow(document, legendY + 12);
}

function pdfBarChart(document, visual, pageLabel = 'SEÑALES DEL MERCADO') {
    const bars = visual.bars || []; if (!bars.length) return;
    const x = document.page.margins.left; const contentWidth = document.page.width - document.page.margins.left - document.page.margins.right;
    const caption = continuation => {
        document.fillColor(PDF_COLORS.navy).font('Helvetica-Bold').fontSize(14).text(visual.title + (continuation ? ' · continuación' : ''), x, document.y, { width: contentWidth });
        if (visual.unit) document.moveDown(.2).fillColor(PDF_COLORS.muted).font('Helvetica-Bold').fontSize(8).text('Unidad: ' + visual.unit, x, document.y, { width: contentWidth });
        if (!continuation && visual.note) document.moveDown(.2).fillColor(PDF_COLORS.muted).font('Helvetica').fontSize(7.7).text(visual.note, x, document.y, { width: contentWidth });
        pdfResetFlow(document, document.y + 15);
    };
    ensurePdfSpace(document, 185, 'portrait', pageLabel); caption(false);
    const values = bars.map(bar => Number(bar.value).toLocaleString('es-MX', { maximumFractionDigits: 4 }));
    document.font('Helvetica-Bold').fontSize(8.3);
    const max = Math.max(...bars.map(bar => Math.abs(bar.value)), 0) || 1, signed = bars.some(bar => bar.value < 0);
    const labelWidth = 112, valueWidth = Math.min(120, Math.max(46, ...values.map(value => document.widthOfString(value) + 10))), barX = x + labelWidth + 12, barWidth = contentWidth - labelWidth - valueWidth - 22;
    bars.forEach((bar, index) => {
        const rowHeight = Math.max(22, document.font('Helvetica').fontSize(8.3).heightOfString(bar.label, { width: labelWidth }) + 8);
        const previousPage = document._vallPdfPageNumber;
        ensurePdfSpace(document, rowHeight + 8, 'portrait', pageLabel);
        if (previousPage !== document._vallPdfPageNumber) caption(true);
        const rowY = document.y;
        document.fillColor(PDF_COLORS.ink).font('Helvetica').fontSize(8.3).text(bar.label, x, rowY + 2, { width: labelWidth, ellipsis: true });
        document.roundedRect(barX, rowY + 4, barWidth, 9, 4).fill('#E5E7EB');
        const zero = barX + (signed ? barWidth / 2 : 0), extent = barWidth * (signed ? .5 : 1) * Math.abs(bar.value) / max;
        const barColor = signed
            ? (bar.value > 0 ? '#15803D' : '#B91C1C')
            : ['#0F172A', '#1D4ED8', '#0369A1', '#334155'][index % 4];
        if (bar.value !== 0) document.rect(bar.value < 0 ? zero - extent : zero, rowY + 4, extent, 9).fill(barColor);
        if (signed) document.strokeColor('#6B7280').lineWidth(.7).moveTo(zero, rowY + 2).lineTo(zero, rowY + 15).stroke();
        document.fillColor(PDF_COLORS.ink).font('Helvetica-Bold').fontSize(8.3).text(values[index], barX + barWidth + 6, rowY + 2, { width: valueWidth - 2, align: 'right' });
        pdfResetFlow(document, rowY + rowHeight);
    });
    document.moveDown(.25);
}

// User editions preserve the full saved content without adding conclusions.

function pdfUserCards(document, heading, items, risk = false) {
    if (!items.length) return;
    const x = document.page.margins.left, width = document.page.width - x - document.page.margins.right;
    const textOptions = { width: width - 58, lineGap: 2.4 };
    const maxHeight = document.page.height - document.page.margins.top - document.page.margins.bottom - 100;
    items.forEach((item, index) => {
        const text = typeof item === 'string' ? item : item.text;
        const link = typeof item === 'object' ? item.url : undefined;
        const height = Math.max(44, document.font('Helvetica').fontSize(10).heightOfString(text, textOptions) + 22);
        // Las entradas extensas conservan el flujo de texto con saltos de página.
        if (height > maxHeight) {
            pdfSection(document, `${heading} / ${String(index + 1).padStart(2, '0')}`, text, { link });
            return;
        }
        const previousPage = document._vallPdfPageNumber;
        ensurePdfSpace(document, height + (index === 0 ? 30 : 0), 'portrait', heading);
        if (index === 0 || previousPage !== document._vallPdfPageNumber) pdfUserHeading(document, heading);
        const y = document.y, accent = risk ? '#987137' : '#496b98';
        document.roundedRect(x, y, width, height, 7).fillAndStroke(risk ? '#FDFBF6' : '#F7F9FC', risk ? '#E6DECB' : '#DCE5F0');
        document.roundedRect(x + 10, y + 10, 26, 24, 5).fill(risk ? '#F0E7D5' : '#E6EEF8');
        document.fillColor(accent).font('Helvetica-Bold').fontSize(8).text(String(index + 1).padStart(2, '0'), x + 10, y + 17, { width: 26, align: 'center' });
        document.fillColor(PDF_COLORS.ink).font('Helvetica').fontSize(10).text(text, x + 46, y + 10, { ...textOptions, ...(link ? { link } : {}) });
        pdfResetFlow(document, y + height + 10);
    });
}

function pdfFullTables(document, tables) {
    tables.forEach(table => {
        if (table.columns.length <= 6) { pdfCompactTable(document, table); return; }
        const groups = Math.ceil((table.columns.length - 1) / 5);
        for (let start = 1; start < table.columns.length; start += 5) pdfCompactTable(document, { ...table, title: `${table.title || 'Tabla'} / grupo ${Math.ceil(start / 5)} de ${groups}`, columns: [table.columns[0], ...table.columns.slice(start, start + 5)], rows: table.rows.map(row => [row[0], ...row.slice(start, start + 5)]) });
    });
}

async function makeDashboardPdf(title, report, layout) {
    const { dispatchExecutiveReportPdf, resolveWeeklyModel } = require('./report-pdf-dispatcher');
    report = require('./report-daily-evidence').withDailyEvidence(report);
    const daily = (await import('../../shared/report-weekly.mjs')).weeklyReport(report);
    const weekly = resolveWeeklyModel(report, layout, daily);
    const chapterFooter = report.panoramaMember ? () => {} : pdfExecutiveFooter;
    const helpers = {
        PDFDocument: PreviewPdfDocument,
        pdfPersonalization,
        pdfPageHeader,
        pdfExecutiveFooter: chapterFooter,
        pdfSection,
        pdfWatermark: report.panoramaMember || (!report.userEdition && (weekly?.commodityExecutive || weekly?.mexicoExecutive)) ? () => {} : pdfVallnewsWatermarksOnTop,
    };
    return dispatchExecutiveReportPdf({ title, report, layout, daily, helpers, renderPart: renderExecutivePdf });
}

function makeUserEditionPdf(title, report) {
    return new Promise((resolve, reject) => {
        const document = new PDFDocument({ size: 'A4', margin: 48, bufferPages: true, info: { Title: report.title || title, Author: 'VALLNEWS' } }), chunks = [];
        document.on('data', chunk => chunks.push(chunk)); document.on('error', reject); document.on('end', () => resolve(Buffer.concat(chunks)));
        const pageLabel = report.collection === 'mexico' ? 'INFORME DE MEXICO' : 'INFORME DEL USUARIO';
        document._vallPdfPageLabel = pageLabel; document._vallPdfPageNumber = 1; document._vallPdfPersonalization = pdfPersonalization(report);
        document.on('pageAdded', () => { document._vallPdfPageNumber++; pdfPageHeader(document, document._vallPdfPageLabel || pageLabel); pdfExecutiveFooter(document, document._vallPdfPageNumber); });
        pdfExecutiveCover(document, title, report);
        pdfUserCards(document, 'CLAVES PARA DIRECCION', report.takeaways);
        report.sections.forEach(section => pdfSection(document, section.heading || 'ANÁLISIS', section.text));
        pdfUserCards(document, 'RIESGOS Y SEGUIMIENTO', report.watchlist, true);
        pdfSection(document, 'DECISION Y SEGUIMIENTO', report.closing);
        pdfMetricGrid(document, report.metrics, 'INDICADORES DEL CORTE');
        report.visuals.forEach(visual => { if (visual.type === 'bar') pdfBarChart(document, visual); else pdfLineChart(document, visual); });
        pdfFullTables(document, report.tables);
        // Las ediciones propias conservan la marca institucional también en
        // documentos de una página y después de dibujar tablas y gráficas.
        pdfVallnewsWatermarksOnTop(document);
        document.end();
    });
}

function renderExecutivePdf(title, report, localization) {
    if (localization?.language && localization.language !== 'es') return makeLocalizedReportPdf(title, report, localization, pdfVallnewsWatermarksOnTop);
    // Los informes base y las ediciones de Bolsa comparten el tablero.
    // La composición se identifica por el origen, aunque el usuario lo renombre.
    // An explicit decision guide contains authored analysis. Keep that content
    // in the narrative compositor; plain reader preferences retain the base template.
    const layout = report.personalization?.customized && report.decisionGuide ? null : reportLayout(report);
    if (['company-dashboard', 'weekly-sheet'].includes(layout?.composition)) return makeDashboardPdf(title, report, layout);
    if (report?.userEdition) return makeUserEditionPdf(title, report);
    return new Promise((resolve, reject) => {
        const document = new PDFDocument({ size: 'A4', margin: 48, bufferPages: true, info: { Title: title, Author: 'VALLNEWS', Subject: 'Executive decision brief', Keywords: 'VALLNEWS, inteligencia económica, mercado, reporte ejecutivo' } }); const chunks = [];
        document.on('data', chunk => chunks.push(chunk)); document.on('error', reject); document.on('end', () => resolve(Buffer.concat(chunks)));
        // Executive narrative comes first; detail follows as evidence.
        document._vallPdfPageLabel = 'INFORME EJECUTIVO';
        document._vallPdfPageNumber = 1;
        document._vallPdfPersonalization = pdfPersonalization(report);
        document.on('pageAdded', () => {
            document._vallPdfPageNumber += 1;
            pdfPageHeader(document, document._vallPdfPageLabel);
            pdfExecutiveFooter(document, document._vallPdfPageNumber);
        });
        pdfExecutiveCover(document, title, report);
        const reportSections = report.sections.filter(section => !/^lectura complementaria de vall ai$/i.test(String(section.heading || '').trim()));
        pdfDecisionMap(document, report);
        pdfEditorialTraceability(document, report);
        reportSections.forEach(section => pdfSection(document, section.heading.toUpperCase(), section.text));
        pdfValidationPlan(document, report);
        pdfSection(document, 'DECISION Y SEGUIMIENTO', report.closing);

        // Primero se muestran todas las gráficas disponibles. Los saltos de
        // página de cada gráfica permanecen en este bloque, así que las tablas
        // jamás se intercalan entre visualizaciones.
        if (report.visuals.length) {
            ensurePdfSpace(document, 300, 'portrait', 'GRAFICAS DEL CORTE');
            pdfVisualOpening(document, report);
            const visualCount = report.visuals.length;
            const lineHeight = visualCount === 1 ? 245 : visualCount === 2 ? 180 : 118;
            report.visuals.forEach(visual => {
                if (visual.type === 'bar') pdfBarChart(document, visual, 'GRAFICAS DEL CORTE');
                else pdfLineChart(document, visual, 'GRAFICAS DEL CORTE', { chartHeight: lineHeight });
            });
            pdfVisualReading(document);
        }

        ensurePdfSpace(document, 200, 'portrait', 'PANORAMA Y DATOS');
        pdfDataOpening(document);
        pdfDecisionSnapshot(document, report);
        pdfReportPassport(document, report);
        if (report.decisionGuide) pdfSection(document, report.decisionGuide.heading.toUpperCase(), [report.decisionGuide.action, report.decisionGuide.horizonNote, report.decisionGuide.coverageNote].filter(Boolean).join('\n\n'));
        pdfMetricGrid(document, report.metrics);
        pdfBeforeAfter(document, report.comparisons);
        // Las tablas compactas se colocan antes que los tableros de fichas:
        // así una tabla breve no queda aislada en una página casi vacía al
        // final del bloque de datos.
        const orderedTables = [...report.tables].sort((left, right) => Number((left.columns || []).length > 4) - Number((right.columns || []).length > 4));
        orderedTables.forEach(table => pdfTable(document, table));

        // Keep the primary reading and references free of watermark overlays.
        pdfVallnewsWatermarksOnTop(document, { skipFirstPage: true, skipLastPage: true });
        document.end();
    });
}

async function makeExecutivePdf(title, report, localization, edition = 'full') {
    const bytes = edition === 'meeting-summary'
        ? await require('./report-meeting-summary').makeMeetingSummaryPdf(report, { PDFDocument: PreviewPdfDocument, pdfPageHeader, pdfExecutiveFooter, pdfPersonalization, t: localization?.t })
        : await renderExecutivePdf(title, report, localization);
    // El visor y las propiedades del archivo identifican la misma edición que
    // su nombre de descarga, incluso cuando Panorama combina varios PDF.
    const { PDFDocument: ExportDocument } = require('pdf-lib');
    const document = await ExportDocument.load(bytes, { updateMetadata: false });
    document.setTitle(reportDocumentTitle(report, { language: localization?.language || 'es', title: report.title || title }), { showInWindowTitleBar: true });
    document.setAuthor('VALLNEWS');
    await finishReportBranding(document);
    const result = Buffer.from(await document.save());
    Object.defineProperty(result, 'reportPageCount', { value: document.getPageCount() });
    return result;
}

module.exports = {
    PreviewPdfDocument,
    PDF_COLORS,
    PDF_THEMES,
    pdfPersonalization,
    pdfTheme,
    pdfCutLabel,
    pdfVallnewsWatermarksOnTop,
    makeExecutivePdf,
    renderExecutivePdf,
};
