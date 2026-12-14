'use strict';

const PDFDocument = require('pdfkit');
const { finiteQuote } = require('./report-executive-payload');
const { pdfPersonalization, pdfTheme, pdfCutLabel, pdfVallnewsWatermarksOnTop } = require('./report-executive-pdf');

function equityNumber(value, digits = 2) {
    const number = finiteQuote(value);
    return Number.isFinite(number) ? number.toLocaleString('es-MX', { maximumFractionDigits: digits, minimumFractionDigits: digits }) : 'Sin dato';
}

function equityPercent(value) {
    const number = finiteQuote(value);
    return Number.isFinite(number) ? `${number >= 0 ? '+' : ''}${number.toFixed(2)}%` : 'Sin dato';
}

function equityShortDate(value) {
    const date = new Date(`${String(value || '').slice(0, 10)}T12:00:00Z`);
    return Number.isNaN(date.getTime()) ? 'Sin fecha' : date.toLocaleDateString('es-MX', { day: '2-digit', month: 'short' });
}

function equityNextSessions(value, count) {
    const date = new Date(`${String(value || '').slice(0, 10)}T12:00:00Z`);
    if (Number.isNaN(date.getTime())) return [];
    const dates = [];
    while (dates.length < count) {
        date.setUTCDate(date.getUTCDate() + 1);
        const day = date.getUTCDay();
        if (day === 0 || day === 6) continue;
        dates.push(date.toISOString().slice(0, 10));
    }
    return dates;
}

// Escenario técnico de corto plazo: ajusta una recta OLS contra los últimos
// cierres diarios disponibles. No pretende anticipar noticias, liquidez ni
// cambios de régimen; por eso el PDF muestra también el rango residual.
function equityLinearScenario(points, horizon = 5) {
    const sample = (points || []).slice(-30).filter(point => Number.isFinite(Number(point?.value)));
    if (sample.length < 12) return null;
    const n = sample.length;
    const xMean = (n - 1) / 2;
    const yMean = sample.reduce((total, point) => total + Number(point.value), 0) / n;
    const denominator = sample.reduce((total, _, index) => total + (index - xMean) ** 2, 0);
    if (!denominator) return null;
    const slope = sample.reduce((total, point, index) => total + (index - xMean) * (Number(point.value) - yMean), 0) / denominator;
    const intercept = yMean - slope * xMean;
    const residualSum = sample.reduce((total, point, index) => total + (Number(point.value) - (intercept + slope * index)) ** 2, 0);
    const residual = Math.sqrt(residualSum / Math.max(n - 2, 1));
    const fallbackSpread = Math.max(Math.abs(Number(sample.at(-1)?.value || 0)) * .002, .01);
    const dates = equityNextSessions(sample.at(-1)?.date, horizon);
    const projected = dates.map((date, index) => {
        const x = n + index;
        const value = Math.max(.0001, intercept + slope * x);
        // Intervalo orientativo del 80% del ajuste lineal, no una banda de
        // volatilidad implícita ni una garantía de cotización.
        const error = 1.282 * Math.max(residual, fallbackSpread) * Math.sqrt(1 + (1 / n) + ((x - xMean) ** 2 / denominator));
        return { date, value, lower: Math.max(.0001, value - error), upper: value + error };
    });
    return { points: projected, slope, residual: Math.max(residual, fallbackSpread), sampleSize: n };
}

function pdfEquityPageHeader(document, label, title, generatedAt, report) {
    const x = document.page.margins.left;
    const width = document.page.width - document.page.margins.left - document.page.margins.right;
    const theme = pdfTheme(report);
    const personalization = pdfPersonalization(report);
    document.rect(0, 0, document.page.width, 13).fill(theme.accent);
    document.rect(x, 27, width, 50).fillAndStroke('#F3F4F6', '#4B5563');
    document.fillColor('#1F2937').font('Helvetica-Bold').fontSize(7.5).text('VALLNEWS · INTELIGENCIA ECONÓMICA', x + 12, 37, { characterSpacing: .8 });
    document.fillColor('#111827').font('Helvetica-Bold').fontSize(14.2).text(title || 'INFORME DE BOLSA', x + 12, 49, { width: width - 170, ellipsis: true });
    document.fillColor('#4B5563').font('Helvetica-Bold').fontSize(7.5).text(label, x + width - 153, 38, { width: 141, align: 'right', characterSpacing: .4 });
    document.fillColor('#6B7280').font('Helvetica').fontSize(7.5).text(`Corte: ${pdfCutLabel(generatedAt)}`, x + width - 153, 52, { width: 141, align: 'right' });
    const owner = [personalization.recipientName, personalization.organization].filter(Boolean).join(' · ') || personalization.audience;
    document.fillColor('#6B7280').font('Helvetica').fontSize(7.5).text(`${personalization.confidentialityLabel.toUpperCase()} · ${owner} · ${personalization.horizon}`, x + 12, 65, { width: width - 177, ellipsis: true });
    return 91;
}

function pdfEquitySectionBar(document, y, index, heading, caption) {
    const x = document.page.margins.left;
    const width = document.page.width - document.page.margins.left - document.page.margins.right;
    document.rect(x, y, width, 20).fillAndStroke('#F3F4F6', '#9CA3AF');
    document.rect(x, y, 24, 20).fill('#1F2937');
    document.fillColor('#ffffff').font('Helvetica-Bold').fontSize(7.5).text(String(index).padStart(2, '0'), x, y + 7, { width: 24, align: 'center' });
    document.fillColor('#1F2937').font('Helvetica-Bold').fontSize(7.5).text(heading, x + 33, y + 7, { characterSpacing: .62 });
    document.fillColor('#6B7280').font('Helvetica').fontSize(7.5).text(caption, x + 210, y + 7, { width: width - 220, align: 'right', ellipsis: true });
}

const EQUITY_REGION_ORDER = ['América', 'Europa', 'Asia'];

function equityRegion(item) {
    return EQUITY_REGION_ORDER.includes(item?.region) ? item.region : 'Global';
}

function equityRegionalGroups(series) {
    const groups = new Map();
    series.forEach(item => {
        const region = equityRegion(item);
        if (!groups.has(region)) groups.set(region, []);
        groups.get(region).push(item);
    });
    return [...groups.entries()]
        .map(([region, items]) => ({ region, items }))
        .sort((left, right) => (EQUITY_REGION_ORDER.indexOf(left.region) + 1 || 99) - (EQUITY_REGION_ORDER.indexOf(right.region) + 1 || 99));
}

function equityChartSelection(series) {
    const preferred = ['S&P 500', 'S&P/BMV IPC', 'Euro Stoxx 50', 'DAX 40', 'Nikkei 225', 'Hang Seng'];
    const byLabel = new Map(series.map(item => [item.label, item]));
    const selected = preferred.map(label => byLabel.get(label)).filter(Boolean);
    series.forEach(item => { if (!selected.includes(item) && selected.length < 6) selected.push(item); });
    return selected.slice(0, 6);
}

function pdfEquityKpiStrip(document, y, series) {
    const x = document.page.margins.left;
    const width = document.page.width - document.page.margins.left - document.page.margins.right;
    const groups = equityRegionalGroups(series);
    if (!groups.length) return 0;
    const gap = 6; const cardWidth = (width - gap * (groups.length - 1)) / groups.length; const height = 58;
    groups.forEach((group, index) => {
        const cardX = x + index * (cardWidth + gap);
        const leader = group.items.filter(item => Number.isFinite(item.performance?.day)).sort((left, right) => right.performance.day - left.performance.day)[0];
        const color = !leader || leader.performance.day === 0 ? '#51657d' : leader.performance.day > 0 ? '#187256' : '#a83f50';
        document.rect(cardX, y, cardWidth, height).fillAndStroke('#F9FAFB', '#D1D5DB');
        document.rect(cardX, y, 3, height).fill(color);
        document.fillColor('#4B5563').font('Helvetica-Bold').fontSize(7.5).text(`${group.region.toUpperCase()} · ${group.items.length} REFERENCIAS`, cardX + 9, y + 8, { width: cardWidth - 16, ellipsis: true });
        document.fillColor('#1F2937').font('Helvetica-Bold').fontSize(7.5).text(leader?.label || 'Sin referencia', cardX + 9, y + 22, { width: cardWidth - 16, ellipsis: true });
        document.fillColor(color).font('Helvetica-Bold').fontSize(7.5).text(leader ? `${equityPercent(leader.performance.day)} en su ultima sesion` : 'Sin variacion comparable', cardX + 9, y + 37, { width: cardWidth - 16, ellipsis: true });
        document.fillColor('#6B7280').font('Helvetica').fontSize(7.5).text(leader ? `Cierre: ${leader.points.at(-1)?.date || 'Sin fecha'}` : 'Sin lider verificable', cardX + 9, y + 49, { width: cardWidth - 16, ellipsis: true });
    });
    return height;
}

function pdfEquityMiniChart(document, item, projection, x, y, width, height, title) {
    const historical = (item?.points || []).slice(projection ? -22 : -60);
    if (historical.length < 2) return;
    const forecast = projection?.points || [];
    const values = [
        ...historical.map(point => Number(point.value)),
        ...forecast.flatMap(point => [Number(point.value), Number(point.lower), Number(point.upper)]),
    ].filter(Number.isFinite);
    if (!values.length) return;
    const rawMin = Math.min(...values); const rawMax = Math.max(...values);
    const spread = (rawMax - rawMin) || Math.max(Math.abs(rawMax) * .04, 1);
    const min = rawMin - spread * .1; const max = rawMax + spread * .1;
    const cardTitle = title || item.label;
    document.rect(x, y, width, height).fillAndStroke('#ffffff', '#9CA3AF');
    document.rect(x, y, width, 21).fill('#F3F4F6');
    document.fillColor('#1F2937').font('Helvetica-Bold').fontSize(7.5).text(cardTitle, x + 8, y + 7, { width: width - 75, ellipsis: true });
    document.fillColor('#4B5563').font('Helvetica').fontSize(7.5).text(`Cierre ${equityNumber(item.value)}`, x + width - 67, y + 7, { width: 59, align: 'right', ellipsis: true });
    const plotX = x + 34; const plotY = y + 33; const plotWidth = width - 43; const plotHeight = height - 57;
    [0, .5, 1].forEach(position => {
        const lineY = plotY + position * plotHeight; const value = max - position * (max - min);
        document.strokeColor('#E5E7EB').lineWidth(.45).moveTo(plotX, lineY).lineTo(plotX + plotWidth, lineY).stroke();
        document.fillColor('#6B7280').font('Helvetica').fontSize(7.5).text(equityNumber(value, 0), x + 2, lineY - 2, { width: 28, align: 'right' });
    });
    const total = historical.length + forecast.length;
    const pointX = index => plotX + (index / Math.max(total - 1, 1)) * plotWidth;
    const pointY = value => plotY + plotHeight - ((value - min) / (max - min)) * plotHeight;
    document.strokeColor('#111827').lineWidth(1.2);
    historical.forEach((point, index) => {
        const px = pointX(index); const py = pointY(Number(point.value));
        if (!index) document.moveTo(px, py); else document.lineTo(px, py);
    });
    document.stroke();
    if (forecast.length) {
        const firstIndex = historical.length - 1;
        document.strokeColor('#9CA3AF').lineWidth(.6).dash(2, { space: 2 });
        forecast.forEach((point, index) => {
            const px = pointX(firstIndex + index + 1);
            if (!index) document.moveTo(pointX(firstIndex), pointY(Number(historical.at(-1).value)));
            document.lineTo(px, pointY(Number(point.upper)));
        });
        document.stroke();
        document.strokeColor('#9CA3AF').lineWidth(.6).dash(2, { space: 2 });
        forecast.forEach((point, index) => {
            const px = pointX(firstIndex + index + 1);
            if (!index) document.moveTo(pointX(firstIndex), pointY(Number(historical.at(-1).value)));
            document.lineTo(px, pointY(Number(point.lower)));
        });
        document.stroke();
        document.strokeColor('#4B5563').lineWidth(1.35).undash();
        forecast.forEach((point, index) => {
            const px = pointX(firstIndex + index + 1); const py = pointY(Number(point.value));
            if (!index) document.moveTo(pointX(firstIndex), pointY(Number(historical.at(-1).value)));
            document.lineTo(px, py);
        });
        document.stroke();
    }
    document.undash();
    const firstDate = historical[0]?.date; const lastDate = forecast.at(-1)?.date || historical.at(-1)?.date;
    document.fillColor('#6B7280').font('Helvetica').fontSize(7.5).text(equityShortDate(firstDate), plotX, y + height - 13, { width: 46 });
    document.fillColor('#6B7280').font('Helvetica').fontSize(7.5).text(equityShortDate(lastDate), x + width - 54, y + height - 13, { width: 46, align: 'right' });
    if (forecast.length) document.fillColor('#4B5563').font('Helvetica-Bold').fontSize(7.5).text('Negro: cierre real · grafito: escenario OLS · gris: rango 80%', x + 8, y + height - 13, { width: width - 60, align: 'center' });
}

function pdfEquityPerformanceTable(document, y, series) {
    const x = document.page.margins.left;
    const width = document.page.width - document.page.margins.left - document.page.margins.right;
    const columns = ['REGION', 'MERCADO', 'BOLSA', 'CIERRE', 'DIA', '5 SES.', '1 MES', 'YTD'];
    const ratios = [.095, .115, .205, .16, .10, .11, .11, .105];
    const heights = { header: 22, row: 20 };
    document.rect(x, y, width, heights.header).fill('#1F2937');
    let cursor = x;
    columns.forEach((column, index) => {
        const cellWidth = width * ratios[index];
        document.fillColor('#effafb').font('Helvetica-Bold').fontSize(7.5).text(column, cursor + 4, y + 7, { width: cellWidth - 7, align: index ? 'right' : 'left', ellipsis: true });
        cursor += cellWidth;
    });
    series.forEach((item, rowIndex) => {
        const rowY = y + heights.header + rowIndex * heights.row;
        document.rect(x, rowY, width, heights.row).fillAndStroke(rowIndex % 2 ? '#F3F4F6' : '#ffffff', '#D1D5DB');
        const values = [equityRegion(item), item.market || 'Mercado', item.label, equityNumber(item.value), equityPercent(item.performance?.day), equityPercent(item.performance?.week), equityPercent(item.performance?.month), equityPercent(item.performance?.ytd)];
        cursor = x;
        values.forEach((value, index) => {
            const cellWidth = width * ratios[index];
            const negative = index > 3 && String(value).startsWith('-');
            document.fillColor(index < 3 ? '#1F2937' : negative ? '#a94351' : index > 3 ? '#18745a' : '#4B5563')
                .font(index === 2 ? 'Helvetica-Bold' : 'Helvetica').fontSize(7.5).text(value, cursor + 4, rowY + 6, { width: cellWidth - 7, align: index > 2 ? 'right' : 'left', ellipsis: true });
            cursor += cellWidth;
        });
    });
    return heights.header + series.length * heights.row;
}

function pdfEquityScenarioTable(document, y, series) {
    const x = document.page.margins.left;
    const width = document.page.width - document.page.margins.left - document.page.margins.right;
    const columns = ['REGION', 'BOLSA', 'ULTIMO CIERRE', 'ESCENARIO 5 SES.', 'RANGO 80%', 'PENDIENTE / SES.'];
    const ratios = [.12, .22, .17, .18, .18, .13]; const headerHeight = 22; const rowHeight = 20;
    document.rect(x, y, width, headerHeight).fill('#1F2937');
    let cursor = x;
    columns.forEach((column, index) => {
        const cellWidth = width * ratios[index];
        document.fillColor('#effafb').font('Helvetica-Bold').fontSize(7.5).text(column, cursor + 4, y + 7, { width: cellWidth - 7, align: index ? 'right' : 'left', ellipsis: true });
        cursor += cellWidth;
    });
    series.forEach((item, index) => {
        const scenario = equityLinearScenario(item.points); const last = scenario?.points?.at(-1);
        const rowY = y + headerHeight + index * rowHeight;
        document.rect(x, rowY, width, rowHeight).fillAndStroke(index % 2 ? '#F3F4F6' : '#ffffff', '#D1D5DB');
        const values = [
            equityRegion(item),
            item.label,
            equityNumber(item.value),
            last ? equityNumber(last.value) : 'Sin escenario',
            last ? `${equityNumber(last.lower)} - ${equityNumber(last.upper)}` : 'Sin serie diaria',
            scenario ? equityNumber(scenario.slope, 3) : 'Sin dato',
        ];
        cursor = x;
        values.forEach((value, valueIndex) => {
            const cellWidth = width * ratios[valueIndex];
            document.fillColor(valueIndex < 2 ? '#1F2937' : valueIndex === 5 && scenario?.slope < 0 ? '#a94351' : '#4B5563')
                .font(valueIndex === 1 ? 'Helvetica-Bold' : 'Helvetica').fontSize(7.5).text(value, cursor + 4, rowY + 6, { width: cellWidth - 7, align: valueIndex > 1 ? 'right' : 'left', ellipsis: true });
            cursor += cellWidth;
        });
    });
    return headerHeight + series.length * rowHeight;
}

function pdfEquityConclusions(document, y, report) {
    const x = document.page.margins.left;
    const width = document.page.width - document.page.margins.left - document.page.margins.right;
    const gap = 7; const columnWidth = (width - gap * 2) / 3; const height = 121;
    const brief = report.executiveBrief || {};
    const blocks = [
        { heading: 'SEÑALES VISIBLES', accent: '#4B5563', text: (report.takeaways || []).slice(0, 2).map((item, index) => `${index + 1}. ${item}`).join('\n') || 'Sin señales adicionales en este corte.' },
        { heading: 'RIESGOS A MONITOREAR', accent: '#b05a62', text: (report.watchlist || []).slice(0, 2).map((item, index) => `${index + 1}. ${item}`).join('\n') || 'Sin riesgos adicionales declarados.' },
        { heading: 'PREGUNTA PARA COMITE', accent: '#4B5563', text: brief.committeeQuestion || report.objective || 'Definir el dato que confirmaría o cambiaría la lectura antes de decidir.' },
    ];
    blocks.forEach((block, index) => {
        const blockX = x + index * (columnWidth + gap);
        document.rect(blockX, y, columnWidth, height).fillAndStroke(index === 1 ? '#fff8f8' : '#F9FAFB', '#D1D5DB');
        document.rect(blockX, y, 3, height).fill(block.accent);
        document.fillColor(block.accent).font('Helvetica-Bold').fontSize(7.5).text(block.heading, blockX + 10, y + 10, { width: columnWidth - 17, characterSpacing: .3, ellipsis: true });
        document.fillColor('#4B5563').font('Helvetica').fontSize(7.5).text(block.text, blockX + 10, y + 24, { width: columnWidth - 18, height: 86, lineGap: 1.5, ellipsis: true });
    });
    return height;
}

function pdfEquityFooter(document, page, report) {
    const x = document.page.margins.left;
    const width = document.page.width - document.page.margins.left - document.page.margins.right;
    // Mantener el pie dentro del área imprimible evita que PDFKit abra una
    // página adicional sólo para la última línea de texto.
    const y = document.page.height - document.page.margins.bottom - 20;
    document.strokeColor('#9CA3AF').lineWidth(.45).moveTo(x, y - 6).lineTo(x + width, y - 6).stroke();
    const personalization = pdfPersonalization(report);
    const owner = personalization.organization || personalization.recipientName || 'VALLNEWS';
    document.fillColor('#6B7280').font('Helvetica').fontSize(7.5).text(`${personalization.confidentialityLabel.toUpperCase()} · ${owner} · Documento informativo; verifique fecha, unidad y fuente primaria.`, x, y, { width: width - 55, ellipsis: true });
    document.fillColor('#4B5563').font('Helvetica-Bold').fontSize(7.5).text(`PÁGINA ${page}`, x + width - 48, y, { width: 48, align: 'right' });
}

function makeEquityWeeklyPdf(title, report) {
    return new Promise((resolve, reject) => {
        const document = new PDFDocument({ size: 'LEGAL', margin: 34, bufferPages: true, info: { Title: title, Author: 'VALLNEWS', Subject: 'Informe global de bolsa con cierres y escenario técnico', Keywords: 'VALLNEWS, bolsas globales, cierres, histórico, escenario OLS' } });
        const chunks = [];
        document.on('data', chunk => chunks.push(chunk)); document.on('error', reject); document.on('end', () => resolve(Buffer.concat(chunks)));
        const allSeries = (report.equitySeries || []).filter(item => item.points?.length > 10);
        const marketSeries = allSeries.filter(item => !/\bvix\b/i.test(item.label));
        const charts = equityChartSelection(marketSeries);
        const x = document.page.margins.left;
        const width = document.page.width - document.page.margins.left - document.page.margins.right;
        const cardGap = 8; const cardWidth = (width - cardGap) / 2; const chartHeight = 127;

        // Primero se entrega toda la lectura visual. Las tablas y conclusiones
        // comienzan después, para que un lector pueda recorrer las gráficas sin
        // interrumpir el flujo con cifras tabulares.
        let y = pdfEquityPageHeader(document, 'INFORME SEMANAL - BOLSAS GLOBALES', report.personalization?.customTitle || 'HISTORICOS POR REGION', report.generatedAt, report);
        pdfEquitySectionBar(document, y, 1, 'HISTORICOS DE CIERRE', 'Referencias seleccionadas de América, Europa y Asia'); y += 28;
        document.fillColor('#4B5563').font('Helvetica').fontSize(7.5).text('Cada gráfica conserva cierres diarios reales. Se seleccionan dos referencias por región para dar una lectura visual comparable; las tablas completas se presentan después de todas las gráficas. Las escalas no se comparan entre gráficos.', x, y, { width, height: 27, lineGap: 1.5, ellipsis: true }); y += 35;
        charts.forEach((item, index) => {
            const column = index % 2; const row = Math.floor(index / 2);
            pdfEquityMiniChart(document, item, null, x + column * (cardWidth + cardGap), y + row * (chartHeight + 8), cardWidth, chartHeight, `${equityRegion(item).toUpperCase()} · ${item.label}`);
        });
        y += Math.ceil(charts.length / 2) * (chartHeight + 8) + 2;
        document.rect(x, y, width, 48).fillAndStroke('#F3F4F6', '#D1D5DB');
        document.fillColor('#1F2937').font('Helvetica-Bold').fontSize(7.5).text('LECTURA DE LOS HISTORICOS', x + 10, y + 9, { characterSpacing: .4 });
        document.fillColor('#4B5563').font('Helvetica').fontSize(7.5).text('Una dirección parecida entre regiones puede ser una coincidencia de cierre y no evidencia de causalidad. Confirma horarios, moneda y hechos de cada mercado antes de extrapolar el movimiento a una exposición propia.', x + 10, y + 20, { width: width - 20, height: 19, lineGap: 1.4, ellipsis: true });
        pdfEquityFooter(document, 1, report);

        document.addPage({ size: 'LEGAL', margin: 34 });
        y = pdfEquityPageHeader(document, 'INFORME SEMANAL - BOLSAS GLOBALES', report.personalization?.customTitle || 'PROYECCIONES ESTADISTICAS', report.generatedAt, report);
        pdfEquitySectionBar(document, y, 2, 'ESCENARIO TECNICO DE CORTO PLAZO', 'OLS sobre 30 cierres diarios; horizonte de cinco sesiones'); y += 28;
        document.fillColor('#4B5563').font('Helvetica').fontSize(7.5).text('La línea grafito es una extrapolación lineal de los cierres observados. Las bandas grises muestran un rango residual orientativo del 80%. No incorpora noticias, resultados corporativos, liquidez ni eventos inesperados; no es una recomendación ni un precio objetivo.', x, y, { width, height: 30, lineGap: 1.4, ellipsis: true }); y += 37;
        charts.forEach((item, index) => {
            const column = index % 2; const row = Math.floor(index / 2);
            pdfEquityMiniChart(document, item, equityLinearScenario(item.points), x + column * (cardWidth + cardGap), y + row * (chartHeight + 8), cardWidth, chartHeight, `${equityRegion(item).toUpperCase()} · ${item.label}`);
        });
        y += Math.ceil(charts.length / 2) * (chartHeight + 8) + 2;
        document.rect(x, y, width, 54).fillAndStroke('#F3F4F6', '#D1D5DB');
        document.fillColor('#1F2937').font('Helvetica-Bold').fontSize(7.5).text('CÓMO LEER EL ESCENARIO', x + 10, y + 8, { characterSpacing: .35 });
        document.fillColor('#4B5563').font('Helvetica').fontSize(7.5).text('La pendiente expresa el cambio lineal estimado por sesión dentro de la muestra. Un escenario alcista o bajista sólo describe la dirección del ajuste reciente; debe contrastarse con las fuentes, el calendario económico y la exposición real antes de actuar.', x + 10, y + 20, { width: width - 20, height: 28, lineGap: 1.35, ellipsis: true });
        pdfEquityFooter(document, 2, report);

        document.addPage({ size: 'LEGAL', margin: 34 });
        y = pdfEquityPageHeader(document, 'INFORME SEMANAL - BOLSAS GLOBALES', report.title || 'INFORME DE BOLSA', report.generatedAt, report);
        pdfEquitySectionBar(document, y, 3, 'PANORAMA GLOBAL', 'América, Europa y Asia - cierres diarios por referencia'); y += 28;
        document.fillColor('#4B5563').font('Helvetica').fontSize(7.6).text(report.summary || 'No hubo suficientes cierres verificables para resumir este corte.', x, y, { width, height: 28, lineGap: 1.5, ellipsis: true }); y += 34;
        y += pdfEquityKpiStrip(document, y, marketSeries) + 10;
        pdfEquitySectionBar(document, y, 4, 'CIERRES Y DESEMPENO', 'Variaciones calculadas con cierres diarios de Yahoo Finance'); y += 26;
        y += pdfEquityPerformanceTable(document, y, marketSeries) + 9;
        document.rect(x, y, width, 50).fillAndStroke('#F3F4F6', '#D1D5DB');
        document.fillColor('#1F2937').font('Helvetica-Bold').fontSize(7.5).text('LECTURA DEL CORTE', x + 10, y + 8, { characterSpacing: .35 });
        document.fillColor('#4B5563').font('Helvetica').fontSize(7.5).text(report.closing || report.objective || 'Las variaciones de sesión no equivalen por sí solas a una tendencia estructural.', x + 10, y + 20, { width: width - 20, height: 24, lineGap: 1.35, ellipsis: true });
        pdfEquityFooter(document, 3, report);

        document.addPage({ size: 'LEGAL', margin: 34 });
        y = pdfEquityPageHeader(document, 'INFORME SEMANAL - BOLSAS GLOBALES', report.personalization?.customTitle || 'DATOS Y CONCLUSIONES', report.generatedAt, report);
        pdfEquitySectionBar(document, y, 5, 'TABLA DE ESCENARIOS', 'Cierre actual frente a la proyección lineal de cinco sesiones'); y += 26;
        y += pdfEquityScenarioTable(document, y, charts) + 10;
        pdfEquitySectionBar(document, y, 6, 'CONCLUSIONES', 'Señales, riesgos y pregunta para la revisión ejecutiva'); y += 26;
        y += pdfEquityConclusions(document, y, report) + 10;
        pdfEquityFooter(document, 4, report);
        pdfVallnewsWatermarksOnTop(document);
        document.end();
    });
}

module.exports = { makeEquityWeeklyPdf };
