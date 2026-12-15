import { useEffect, useMemo, useRef, useState } from 'react';
import { equityFocusLabels } from '../../../shared/report-equity-history-chart.mjs';
import { reportReferenceStatus } from '../../../shared/report-reference-status.mjs';
import { REPORT_AUDIENCES, REPORT_DEPTHS, REPORT_HORIZONS, normalizePreferences } from '../lib/executiveReportPreferences.js';
import { reportOutline } from '../lib/reportOutline.js';
import { reportReaderOrder } from '../lib/reportReaderOrder.js';
import { reportLayout } from '../lib/reportLayout.js';
import { weeklyReport } from '../../../shared/report-weekly.mjs';
import { availablePresentationModel, availableReportTables, availableReportVisuals, hasPublishedReportData, missingReportValue } from '../../../shared/report-available-data.mjs';
import VISUAL_COLORS from '../../../shared/report-chart-colors.json';
import { chartScale, chartLogScale, chartSeriesDash, spreadChartLabels } from '../../../shared/report-chart-geometry.mjs';
import { proteinLegendLabels, proteinChartTicks, proteinBarColor } from '../../../shared/report-protein-chart-style.mjs';
import { compactChartReadings } from '../../../shared/report-chart-layout.mjs';
import { reportLinePanels, chartLegendLabels, chartReadingIsTabulated } from '../../../shared/report-chart-density.mjs';
import { executiveReading } from '../lib/reportReading.js';
import { withoutSourcesText } from '../lib/reportPresentation.js';
import { finiteReportNumber as numeric, reportLineSeries, reportBarData, reportSeriesResults } from '../lib/reportVisualData.js';
import { reportNumber, reportAxisDigits } from '../lib/reportNumberFormat.js';
import { useReportText } from '../lib/reportLocale.jsx';
import { FX_TREASURY_COLORS } from '../../../shared/report-fx-actions.mjs';
import { reportFilterOptions, filteredReportModel } from '../../../shared/report-view-filters.mjs';
import ReportVisualGrid from './ReportVisualGrid.jsx';
import EquityHistoryExplorer from './EquityHistoryExplorer.jsx';
import CommodityHistoryVisual from './CommodityHistoryVisual.jsx';
import BondExecutiveOpening from './BondExecutiveBrief.jsx';
import FxTreasuryBrief from './FxTreasuryBrief.jsx';
import PanoramaReader from './PanoramaReader.jsx';
import FinancialNewsBrief from './FinancialNewsBrief.jsx';
import { CommodityOpening, CommodityChartExplorer } from './CommodityExecutiveBrief.jsx';
import { MexicoOpening, MexicoChartExplorer } from './MexicoExecutiveBrief.jsx';
import BondHistoryExplorer from './BondHistoryExplorer.jsx';
import BondInternationalExplorer from './BondInternationalExplorer.jsx';
import { EquityExecutiveOpening, EquityHeatmap, EquityBusiness, EquityYearComparison } from './EquityExecutiveBrief.jsx';

export function reportText(report) {
  if (report?.content && !report.personalization) return withoutSourcesText(String(report.content)).slice(0, 20_000);
  return [
    `# ${report?.title || 'Informe ejecutivo'}`,
    report?.eyebrow || '', report?.summary || '', report?.objective || '',
    ...(report?.metrics || []).map(item => `- ${item.label}: ${item.value}${item.change ? ` (${item.change})` : ''}`),
    ...(report?.sections || []).map(section => `## ${section.heading}\n${section.text}`),
    ...(report?.tables || []).map(table => `## ${table.title}\n${[table.columns, ...table.rows].map(row => row.join(' | ')).join('\n')}`),
    ...(report?.takeaways || []).map(item => `- ${item}`),
    ...(report?.watchlist || []).map(item => `Riesgo: ${item}`),
    report?.closing || '',
  ].filter(Boolean).join('\n\n');
}

export function cutLabel(value, locale = 'es-MX', t = val => val) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? t('Corte disponible') : `${t('Corte')} ${date.toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' })}`;
}

function cleanLine(value) {
  return String(value || '')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/\*\*(.*?)\*\*/g, '$1')
    .replace(/\[(.*?)\]\([^)]*\)/g, '$1')
    .replace(/^[-*]\s+/gm, '')
    .replace(/`/g, '')
    .trim();
}

export function reportChapters(report) {
  if (Array.isArray(report?.sections) && report.sections.length) {
    const normalize = value => String(value || '').replace(/\s+/g, ' ').trim();
    const guides = (report.tables || []).filter(table => table.kind === 'guide').map(table => normalize(table.rows.map(row => row[0] + ': ' + row[1] + '\nInformación a contrastar o solicitar: ' + row[2] + '.').join('\n\n')));
    return report.sections.filter(section => !guides.includes(normalize(section.text))).map(section => ({ heading: cleanLine(section.heading), body: cleanLine(section.text) })).filter(chapter => chapter.body);
  }
  const raw = reportText(report).replace(/\r/g, '');
  return raw.split(/^##\s+/m).slice(1).map(section => {
    const [heading = 'Lectura', ...body] = section.split('\n');
    return { heading: cleanLine(heading), body: cleanLine(body.join('\n')) };
  }).filter(chapter => chapter.body);
}

function comparisonRows(report) {
  if (report.personalization?.sections?.indicators === false) return [];
  const found = [];
  const walk = (value, depth = 0) => {
    if (!value || depth > 5) return;
    if (Array.isArray(value)) { value.forEach(item => walk(item, depth + 1)); return; }
    if (typeof value !== 'object') return;
    const current = numeric(value.value);
    const previous = numeric(value.previous);
    if (typeof value.label === 'string' && current !== null && previous !== null && previous !== 0) {
      const change = numeric(value.change) ?? ((current - previous) / previous) * 100;
      found.push({ label: value.label, current, previous, change, unit: value.unit || '' });
    }
    Object.values(value).forEach(item => walk(item, depth + 1));
  };
  walk(report?.sourceSnapshot);
  const unique = new Map();
  found.forEach(item => { if (!unique.has(item.label)) unique.set(item.label, item); });
  return [...unique.values()];
}

function comparisonValue(value, locale = 'es-MX') {
  return value.toLocaleString(locale, { maximumFractionDigits: Math.abs(value) >= 100 ? 2 : 4 });
}

function shortDate(value, intraday = false, locale = 'es-MX', monthly = false) {
  if (monthly) return new Date(value).toISOString().slice(0, 7);
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : intraday
    ? date.toLocaleTimeString(locale, { timeZone: 'UTC', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    : date.toLocaleDateString(locale, { timeZone: 'UTC', day: '2-digit', month: 'short' });
}

function chartNumber(value) {
  return reportNumber(value);
}
function dashboardNumber(value) {
  return reportNumber(value);
}

function chartDate(value, intraday = false, locale = 'es-MX', monthly = false) {
  if (monthly) return new Date(value).toISOString().slice(0, 7);
  return new Date(value).toLocaleString(locale, { timeZone: 'UTC', day: '2-digit', month: 'short', year: 'numeric', ...(intraday ? { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' } : {}) }) + (intraday ? ' UTC' : '');
}

function ChartResults({ series, unit, compact = false, dataOnly = false, monthly = false }) {
  const t = useReportText();
  const intraday = series.some(item => item.points.some(point => point.date.includes('T')));
  if (compact) return <div className="erh-market-chart-table" tabIndex={0} role="region" aria-label={t('Resultados de la gráfica')}><table><thead><tr><th scope="col">{t('Referencia')}</th><th scope="col">{t('Último dato')}</th><th scope="col">{t('Cambio del tramo')}</th></tr></thead><tbody>{reportSeriesResults(series, unit).map((item, index) => <tr key={item.label}><th scope="row"><i style={{ backgroundColor: VISUAL_COLORS[index % VISUAL_COLORS.length] }} aria-hidden="true" />{item.label}<small>{t('Desde')} {chartDate(item.first.timestamp, intraday, t.locale, monthly)} · {item.points.length} {t('observaciones')}</small></th><td><span className="erh-numeric-value">{dashboardNumber(item.last.value)}</span><small>{unit} · {chartDate(item.last.timestamp, intraday, t.locale, monthly)}</small></td><td><span className="erh-numeric-value">{item.change === null ? t('No calculable') : `${item.change > 0 ? '+' : ''}${dashboardNumber(item.change)} ${item.changeUnit}`}</span><small>{t('Rango:')} {dashboardNumber(item.minimum)} {t('a')} {dashboardNumber(item.maximum)}</small></td></tr>)}</tbody></table>{!dataOnly && <p className="erh-chart-reading-note">{t('El cambio corresponde al periodo mostrado; el rango considera sus observaciones disponibles.')}</p>}</div>;
  return <div className="erh-chart-results" aria-label={t('Resultados del periodo mostrado')}>{reportSeriesResults(series, unit).map((item, index) => <div key={item.label}>
    <strong><i style={{ backgroundColor: VISUAL_COLORS[index % VISUAL_COLORS.length] }} aria-hidden="true" />{item.label}</strong>
    <span>{t('Último dato')} <b>{chartNumber(item.last.value)} {unit}</b><small>{chartDate(item.last.timestamp, intraday, t.locale, monthly)}</small></span>
    <span>{t('Cambio del tramo')} <b>{item.change === null ? t('No calculable') : `${item.change > 0 ? '+' : ''}${chartNumber(item.change)} ${item.changeUnit}`}</b></span>
    <small>{chartDate(item.first.timestamp, intraday, t.locale, monthly)} → {chartDate(item.last.timestamp, intraday, t.locale, monthly)} · {item.points.length} {t('observaciones')}</small>
    <small>{t('Rango mostrado:')} {chartNumber(item.minimum)} {t('a')} {chartNumber(item.maximum)} {unit}</small>
  </div>)}</div>;
}

function YieldCurveVisual({ visual, dashboard = false }) {
  const t = useReportText(), plot = useRef(null), [width, setWidth] = useState(460), [hoveredIndex, setHoveredIndex] = useState(null);
  useEffect(() => { if (!plot.current || typeof ResizeObserver === 'undefined') return undefined; const observer = new ResizeObserver(([entry]) => setWidth(Math.max(160, Math.round(entry.contentRect.width)))); observer.observe(plot.current); return () => observer.disconnect(); }, []);
  const points = visual.curvePoints, height = visual.bondExecutiveCurve ? 280 : 218, pad = { left: 44, right: 16, top: 16, bottom: 35 };
  const sets = visual.curveSets ? visual.curveSets.map((set, index) => ({ ...set, label: t(set.label) + ' · ' + set.date, dash: index === 1 ? '6 3' : index === 2 ? '2 3' : undefined })) : [...(visual.previousDate ? [{ key: 'previous', label: t('Anterior') + ' · ' + visual.previousDate, color: '#8c9fb7' }] : []), { key: 'value', label: t('Actual') + ' · ' + visual.currentDate, color: '#315785' }];
  const scale = chartScale(points.flatMap(point => sets.map(set => point[set.key])).filter(Number.isFinite)), xx = index => pad.left + index / (points.length - 1 || 1) * (width - pad.left - pad.right), yy = value => pad.top + (scale.max - value) / (scale.max - scale.min) * (height - pad.top - pad.bottom);
  const handleCurvePointer = event => {
    if (!points.length) return;
    const rect = event.currentTarget.getBoundingClientRect();
    if (!rect.width) return;
    const svgX = ((event.clientX - rect.left) / rect.width) * width;
    const ratio = Math.max(0, Math.min(1, (svgX - pad.left) / Math.max(1, width - pad.left - pad.right)));
    setHoveredIndex(Math.round(ratio * (points.length - 1)));
  };
  const activePoint = hoveredIndex !== null ? points[hoveredIndex] : null;
  return <figure className={'erh-chart erh-yield-curve' + (dashboard ? ' erh-market-chart' : '')} aria-label={visual.title}>
    <figcaption><span>{visual.title}</span><small>{visual.unit}{visual.proteinCatalogChart ? ' · ' + t('Catálogo de respaldo') : ''}</small></figcaption>
    {activePoint && <div className="erh-chart-hover-readout" role="status" aria-live="polite"><b>{activePoint.label}</b>{sets.map(set => <span key={set.key}><i style={{ backgroundColor: set.color }} aria-hidden="true" />{set.label}: <strong>{Number.isFinite(activePoint[set.key]) ? `${reportNumber(activePoint[set.key], 3)} %` : t('Sin dato')}</strong></span>)}</div>}
    <div ref={plot}><svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={visual.title + ' · ' + visual.currentDate} onPointerMove={handleCurvePointer} onPointerLeave={() => setHoveredIndex(null)}>
      {scale.ticks.map(value => <g key={value}><line x1={pad.left} x2={width - pad.right} y1={yy(value)} y2={yy(value)} stroke="#dce5ef" /><text x={pad.left - 6} y={yy(value) + 3} textAnchor="end" fontSize="10" fill="#586b78">{reportNumber(value, 2)}</text></g>)}
      {hoveredIndex !== null && <line x1={xx(hoveredIndex)} x2={xx(hoveredIndex)} y1={pad.top} y2={height - pad.bottom} className="erh-chart-cursor" />}
      {sets.map(set => <g key={set.key}><polyline points={points.map((point, index) => xx(index) + ',' + yy(point[set.key])).join(' ')} fill="none" stroke={set.color} strokeDasharray={set.dash} strokeWidth="2" />{points.map((point, index) => <circle key={point.label} cx={xx(index)} cy={yy(point[set.key])} r={hoveredIndex === index ? '4.8' : '3'} fill={set.color}><title>{point.label + ' · ' + reportNumber(point[set.key], 3) + ' %'}</title></circle>)}</g>)}
      {points.map((point, index) => (width >= 390 || points.length <= 7 || index % 2 === 0 || index === points.length - 1) && <text key={point.label} x={xx(index)} y={height - 12} textAnchor="middle" fontSize="10" fill="#586b78">{point.label}</text>)}
    </svg></div>
    <div className="erh-curve-legend">{sets.map(set => <span key={set.key}><svg width="24" height="8" aria-hidden="true"><line x1="0" x2="24" y1="4" y2="4" stroke={set.color} strokeWidth="2" strokeDasharray={set.dash} /></svg>{set.label}</span>)}</div>
    <p className="erh-chart-reading-note">{visual.note}</p>
    <details className="erh-market-explorer"><summary>{t('Datos de la gráfica')}</summary><div className="erh-market-chart-table" tabIndex={0}><table><thead><tr><th>{t('Plazo')}</th>{sets.map(set => <th key={set.key}>{set.label}</th>)}</tr></thead><tbody>{points.map(point => <tr key={point.label}><th>{point.label}</th>{sets.map(set => <td key={set.key}>{reportNumber(point[set.key], 3)} %</td>)}</tr>)}</tbody></table></div></details>
  </figure>;
}

function LineVisual({ visual, dashboard = false, dataOnly = false }) {
  const t = useReportText(), [group, setGroup] = useState(0), panels = reportLinePanels({ ...visual, series: reportLineSeries(visual).series }), index = Math.min(group, panels.length - 1);
  const names = chartLegendLabels(visual.series || []), aliases = new Map((visual.series || []).map((series, ordinal) => [series.label, names[ordinal]]));
  if (panels.length === 1) return <LineVisualPanel visual={visual} dashboard={dashboard} dataOnly={dataOnly} />;
  return <section className="erh-chart-groups" aria-label={visual.title}>
    <div className="erh-chart-group-controls"><label>{t('Referencias visibles')}<select aria-label={t('Seleccionar grupo de series')} value={index} onChange={event => setGroup(Number(event.target.value))}>{panels.map((panel, ordinal) => <option key={ordinal} value={ordinal}>{(ordinal + 1) + ' · ' + panel.series.map(series => aliases.get(series.label)).join(' / ')}</option>)}</select></label><div><button type="button" aria-label={t('Ver grupo anterior')} disabled={index === 0} onClick={() => setGroup(index - 1)}><i className="fas fa-chevron-left" aria-hidden="true" /></button><span role="status">{t('Grupo {value0} de {value1}', { value0: index + 1, value1: panels.length })}</span><button type="button" aria-label={t('Ver siguiente grupo')} disabled={index === panels.length - 1} onClick={() => setGroup(index + 1)}><i className="fas fa-chevron-right" aria-hidden="true" /></button></div></div>
    <p className="erh-chart-group-note">{t('Hasta cuatro series por grupo; todas las referencias están disponibles en el selector. Cada grupo usa su propia escala, indicada en el eje.')}</p>
    <LineVisualPanel key={panels[index].title} visual={panels[index]} dashboard={dashboard} dataOnly={dataOnly} />
  </section>;
}

function LineVisualPanel({ visual, dashboard = false, dataOnly = false }) {
  const t = useReportText();
  const [selectedTime, setSelectedTime] = useState(null);
  const [hoverActive, setHoverActive] = useState(false);
  const [showData, setShowData] = useState(false);
  const [requestedSeries, setFocusedSeries] = useState(null);
  const plot = useRef(null), [width, setWidth] = useState(dashboard ? 480 : 640);
  const { series, dates } = useMemo(() => reportLineSeries(visual), [visual]);
  const focusedSeries = series.some(item => item.label === requestedSeries) ? requestedSeries : null;
  const legendLabels = visual.proteinChart ? proteinLegendLabels(series) : chartLegendLabels(series);
  const ordinal = index => visual.seriesOrdinals?.[index] ?? index + (visual.seriesOffset || 0);
  const color = index => visual.fxTreasuryChart ? series[index].color || FX_TREASURY_COLORS[series[index].label] || '#668399' : visual.equityBenchmark ? ordinal(index) === 0 ? '#668399' : VISUAL_COLORS[(ordinal(index) - 1) % VISUAL_COLORS.length] : VISUAL_COLORS[ordinal(index) % VISUAL_COLORS.length];
  const dash = index => chartSeriesDash(ordinal(index), VISUAL_COLORS.length, visual.globalComparison);
  const intraday = series.some(item => item.points.some(point => point.date.includes('T')));
  const values = useMemo(() => series.flatMap(item => item.points.map(point => point.value)), [series]);
  const available = Boolean(values.length || visual.fxOverview);
  useEffect(() => {
    if (!available || !plot.current || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(([entry]) => { const next = Math.max(160, Math.round(entry.contentRect.width)); setWidth(previous => previous === next ? previous : next); });
    observer.observe(plot.current); return () => observer.disconnect();
  }, [available]);
  if (!values.length && !visual.fxOverview) return null;
  const endLabels = visual.fxTreasuryChart || visual.fxOverview && width >= 380 || visual.proteinChart && width >= 620;
  const height = visual.unifiedHistory ? 460 : visual.globalComparison ? 440 : visual.proteinChart ? 350 : visual.fxTreasuryChart ? 340 : visual.fxOverview || visual.equityBenchmark ? 320 : 280, pad = { left: 48, right: endLabels && values.length ? visual.proteinChart ? 180 : visual.fxTreasuryChart ? 134 : 120 : 18, top: 24, bottom: 34 };
  const usableHeight = height - pad.top - pad.bottom;
  const scale = visual.globalComparison || visual.equityLogScale ? chartLogScale(values) : chartScale(values);
  if (visual.bondHistory && !visual.bondChange && values.every(value => value >= 0) && scale.min < 0) { scale.min = 0; scale.ticks = scale.ticks.filter(value => value >= 0); }
  const { min, max, ticks } = scale;
  const axisDigits = reportAxisDigits(min, max);
  const axisLabels = ticks.map(value => reportNumber(value, axisDigits));
  pad.left = Math.min(width * .35, Math.max(pad.left, ...axisLabels.map(label => label.length * 6 + 13)));
  const usableWidth = width - pad.left - pad.right;
  const firstDate = visual.bondHistory ? Date.parse(visual.rangeStart) : dates[0]; const lastDate = visual.bondHistory ? Date.parse(visual.rangeEnd) : dates.at(-1); const dateSpan = lastDate - firstDate;
  const selectedIndex = dates.includes(selectedTime) ? dates.indexOf(selectedTime) : dates.length - 1;
  const selectedDate = dates[selectedIndex];
  const x = date => pad.left + (dateSpan ? (date - firstDate) / dateSpan : .5) * usableWidth;
  const y = value => pad.top + (1 - (scale.position ? scale.position(value) : (value - min) / (max - min))) * usableHeight;
  const line = points => points.map((point, index) => `${index && !(visual.bondHistory && point.timestamp - points[index - 1].timestamp > (visual.monthly ? 32 : 62) * 86400000) ? 'L' : 'M'}${x(point.timestamp).toFixed(1)},${y(point.value).toFixed(1)}`).join(' ');
  const dateIndexes = [...new Set([0, Math.round((dates.length - 1) / 2), dates.length - 1])].filter(index => index >= 0 && index < dates.length);
  const historicalAxis = Boolean(visual.globalComparison || visual.equityBenchmark || visual.bondHistory || visual.commodityWindow === 'history');
  const bondYears = Array.from({ length: Math.max(0, new Date(lastDate).getUTCFullYear() - new Date(firstDate).getUTCFullYear()) }, (_, index) => Date.UTC(new Date(firstDate).getUTCFullYear() + index, 0, 1)).filter(date => date >= firstDate && date <= lastDate);
  const dateTicks = visual.proteinChart ? proteinChartTicks(firstDate, lastDate, width) : visual.bondHistory ? width >= 500 ? [firstDate, ...bondYears.filter(date => date - firstDate > dateSpan * .055 && lastDate - date > dateSpan * .055), lastDate] : [firstDate, firstDate + dateSpan / 2, lastDate] : historicalAxis && dates.length > 1 ? [firstDate, firstDate + dateSpan / 2, dates.at(-1)] : dateIndexes.map(index => dates[index]);
  const axisDate = date => visual.bondHistory || visual.proteinChart && historicalAxis ? new Intl.DateTimeFormat(t.locale, { year: 'numeric', timeZone: 'UTC' }).format(date) : historicalAxis ? new Intl.DateTimeFormat(t.locale, { year: 'numeric', ...(width >= 480 ? { month: 'short', day: '2-digit' } : {}), timeZone: 'UTC' }).format(date) : shortDate(date, intraday, t.locale, visual.monthly);
  const defaultFocus = visual.unifiedHistory ? equityFocusLabels(series) : null;
  const emphasis = index => focusedSeries !== null ? focusedSeries === series[index]?.label ? 1 : .12 : defaultFocus && !defaultFocus.has(series[index]?.label) ? .15 : 1;
  const endings = endLabels ? spreadChartLabels(series.flatMap((item, index) => {
    const point = visual.proteinChart ? item.points.at(-1) : item.points.find(point => point.timestamp === dates.at(-1));
    return point ? [{ label: item.label, index, value: point.value, actualX: x(point.timestamp), actualY: y(point.value), y: y(point.value) }] : [];
  }), pad.top + 4, height - pad.bottom - (visual.proteinChart ? 16 : 4), visual.proteinChart ? 32 : 19) : [];
  const explorer = <div className="erh-chart-explorer">
    <label><span>{t('Consultar una fecha')} <b>{chartDate(selectedDate, intraday, t.locale, visual.monthly)}</b></span><input type="range" min="0" max={dates.length - 1} step="1" value={selectedIndex} aria-label={t('Fecha en {value0}', { value0: visual.title })} aria-valuetext={chartDate(selectedDate, intraday, t.locale, visual.monthly)} onChange={event => setSelectedTime(dates[Number(event.target.value)])} /></label>
    <div className="erh-chart-values" aria-live="polite" aria-atomic="true">{series.map((item, index) => { const point = item.points.find(point => point.timestamp === selectedDate); return <span key={item.label}><i style={{ backgroundColor: color(index) }} aria-hidden="true" />{item.label}<b>{point ? `${chartNumber(point.value)} ${visual.unit || ''}` : t('Sin dato en esta fecha')}</b></span>; })}</div>
    {!dataOnly && <small>{t('Selecciona una fecha con el control o las flechas del teclado. Cada cifra corresponde a una observación disponible.')}</small>}
  </div>;
  const handlePlotPointerMove = event => {
    if (!dates.length || !usableWidth) return;
    const rect = event.currentTarget.getBoundingClientRect();
    if (!rect.width) return;
    const svgX = ((event.clientX - rect.left) / rect.width) * width;
    const ratio = Math.max(0, Math.min(1, (svgX - pad.left) / usableWidth));
    const targetTime = firstDate + ratio * (dateSpan || 0);
    let nearest = dates[0], bestDist = Math.abs(dates[0] - targetTime);
    for (let i = 1; i < dates.length; i++) {
      const dist = Math.abs(dates[i] - targetTime);
      if (dist < bestDist) { bestDist = dist; nearest = dates[i]; }
    }
    setSelectedTime(nearest);
    setHoverActive(true);
  };
  return <figure className={`erh-chart${dashboard ? ' erh-market-chart' : ''}${visual.proteinChart ? ' erh-protein-chart' : ''}${visual.bondHistory ? ' erh-bond-history-chart' : ''}${visual.fxOverview ? ' erh-fx-overview' : ''}${visual.equityBenchmark ? ' erh-equity-benchmark-chart' : ''}${visual.unifiedHistory ? ' erh-unified-history-chart' : ''}`} aria-label={visual.title}>
    <figcaption><span><i className="fas fa-chart-line" aria-hidden="true" /> {visual.title}</span><small>{visual.unit}{visual.proteinCatalogChart ? ' · ' + t('Catálogo de respaldo') : ''}</small></figcaption>
    {hoverActive && selectedDate != null && <div className="erh-chart-hover-readout" role="status" aria-live="polite"><b>{chartDate(selectedDate, intraday, t.locale, visual.monthly)}</b>{series.map((item, index) => { const point = item.points.find(p => p.timestamp === selectedDate); return <span key={item.label}><i style={{ backgroundColor: color(index) }} aria-hidden="true" />{legendLabels[index] || item.label}: <strong>{point ? `${chartNumber(point.value)} ${visual.unit || ''}`.trim() : t('Sin dato')}</strong></span>; })}</div>}
    {dates.length > 0 && <p className="erh-chart-context"><span>{t('Primera observación visible')}: {chartDate(dates[0], intraday, t.locale, visual.monthly)}</span><span>{t('Última observación visible')}: {chartDate(dates.at(-1), intraday, t.locale, visual.monthly)}</span><span>{t(visual.equityLogScale || visual.globalComparison ? 'Escala logarítmica' : 'Escala propia de esta gráfica')}</span>{visual.monthly && <span className="erh-reference-status">{t('Publicación mensual')}</span>}</p>}
    {visual.dailyComparison && dates.length > 0 && <div className="erh-chart-period"><span><i className="erh-point-previous" />{t('Anterior')} · {shortDate(dates[0], false, t.locale)}</span><span><i className="erh-point-current" />{t('Actual')} · {shortDate(dates.at(-1), false, t.locale)}</span></div>}
    {visual.equityBenchmark && !visual.regionalComparison && <div className="erh-equity-benchmark-label"><b>{t('Bolsa de referencia')}: {visual.benchmark}</b><span>{visual.indexBaseDate + ' / ' + visual.indexEndDate}</span><span>{t(visual.equityLogScale ? 'Escala logarítmica' : 'Base común 100 · monedas originales')}</span></div>}
    {visual.globalComparison && dates.length > 0 && <div className="erh-equity-benchmark-label"><b>{t('Escala logarítmica')}</b><span>{new Date(firstDate).toISOString().slice(0, 10) + ' / ' + new Date(dates.at(-1)).toISOString().slice(0, 10)}</span></div>}
    {visual.bondHistory && <p className="erh-chart-period">{visual.rangeStart + ' / ' + visual.rangeEnd} · {t(visual.monthly ? 'Promedios mensuales publicados' : 'Última observación publicada de cada mes')}</p>}
    {visual.fxTreasuryChart && <p className="erh-chart-period">{visual.indexBaseDate + ' / ' + visual.indexEndDate}</p>}
    <div ref={plot} className="erh-chart-canvas"><svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`${visual.title}. ${visual.unit || ''}. ${visual.note || ''}`} onPointerMove={handlePlotPointerMove} onPointerLeave={() => setHoverActive(false)}>
      <rect x={pad.left} y={pad.top} width={usableWidth} height={usableHeight} rx="5" className="erh-chart-plot-bg" />
      {visual.proteinChart && series.length === 1 && <path className="erh-protein-area" d={`${line(series[0].points)} L${x(series[0].points.at(-1).timestamp)},${height - pad.bottom} L${x(series[0].points[0].timestamp)},${height - pad.bottom} Z`} fill={color(0)} opacity=".09" />}
      {ticks.map(value => { const yy = y(value); return <g key={value}><line x1={pad.left} x2={width - pad.right} y1={yy} y2={yy} className={`erh-chart-grid${visual.fxOverview && value === 100 || (visual.historyKey === 'slope' || visual.bondChange) && value === 0 ? ' erh-chart-baseline' : ''}`} /><text x={pad.left - 10} y={yy + 3.5} textAnchor="end" className="erh-chart-axis">{reportNumber(value, axisDigits)}</text></g>; })}
      {visual.proteinChart && visual.indexBaseDate && min <= 100 && max >= 100 && <line className="erh-chart-baseline" x1={pad.left} x2={width - pad.right} y1={y(100)} y2={y(100)} />}
      {dateTicks.map(date => <line key={date} x1={x(date)} x2={x(date)} y1={pad.top} y2={height - pad.bottom} className="erh-chart-grid-vertical" />)}
      {series.map((item, index) => <path key={item.label} d={line(item.points)} className="erh-series-path" fill="none" stroke={visual.unifiedHistory && focusedSeries === null && !defaultFocus.has(item.label) ? '#aebbc6' : color(index)} opacity={emphasis(index)} strokeDasharray={visual.fxTreasuryChart ? undefined : visual.equityBenchmark && ordinal(index) === 0 ? '6 4' : visual.globalComparison || visual.fxOverview || visual.bondHistory ? dash(index) : undefined} strokeWidth={focusedSeries === item.label ? '3.2' : visual.equityBenchmark && ordinal(index) === 0 ? '2' : '2.7'} strokeLinecap="round" strokeLinejoin="round" />)}
      {!values.length && <text x={width / 2} y={height / 2} textAnchor="middle" className="erh-chart-axis">{t('Sin datos comparables para estas fechas')}</text>}
      {visual.dailyComparison && series.flatMap((item, index) => item.points.map(point => <circle key={item.label + point.timestamp} cx={x(point.timestamp)} cy={y(point.value)} r={point.timestamp === dates.at(-1) ? 4.2 : 3.5} opacity={emphasis(index)} fill={point.timestamp === dates[0] ? '#fff' : color(index)} stroke={color(index)} strokeWidth="1.8"><title>{item.label + ': ' + chartNumber(point.value) + ' ' + visual.unit + ' · ' + point.date}</title></circle>))}
      {selectedTime !== null && <line x1={x(selectedDate)} x2={x(selectedDate)} y1={pad.top} y2={height - pad.bottom} className="erh-chart-cursor" />}
      {!visual.dailyComparison && series.map((item, index) => { const point = item.points.find(point => point.timestamp === selectedDate); return point ? <circle key={item.label} cx={x(point.timestamp)} cy={y(point.value)} r="4" fill={color(index)} stroke="#fff" strokeWidth="1.5"><title>{item.label + ': ' + chartNumber(point.value) + ' ' + visual.unit + ' · ' + chartDate(selectedDate, intraday, t.locale, visual.monthly)}</title></circle> : null; })}
      {endings.map(item => <g key={item.label} opacity={emphasis(item.index)}><path d={`M${visual.proteinChart ? item.actualX + 6 : width - pad.right + 6},${item.actualY} L${width - pad.right + 15},${item.y}`} fill="none" stroke={color(item.index)} strokeWidth=".8" /><text x={width - pad.right + 20} y={item.y + 3} className="erh-chart-end-label" fill={color(item.index)}>{visual.proteinChart ? legendLabels[item.index] : visual.fxTreasuryChart ? item.label : item.label.replace(/^USD\//, '')}<tspan x={visual.proteinChart ? width - pad.right + 20 : undefined} dy={visual.proteinChart ? 14 : undefined} dx={visual.proteinChart ? 0 : 5} fontWeight="500">{reportNumber(item.value, Math.max(2, axisDigits))}</tspan></text></g>)}
      {dateTicks.map((date, index) => <text key={date} x={x(date)} y={height - 8} textAnchor={index === 0 ? 'start' : index === dateTicks.length - 1 ? 'end' : 'middle'} className="erh-chart-axis">{axisDate(date)}</text>)}
    </svg></div>
    {visual.equityBenchmark && !visual.globalComparison && <div className="erh-equity-last-values">{series.map((item, index) => <span key={item.label} style={{ '--series-color': color(index) }}>{item.label}<strong>{reportNumber(item.points.at(-1).value, 1)}</strong>{t('Último índice base 100')}</span>)}</div>}
    {!visual.fxTreasuryChart && <div className="erh-chart-legend">{series.map((item, index) => <button type="button" key={item.label} aria-pressed={focusedSeries === item.label} aria-label={t('Resaltar {value0}', { value0: item.label })} title={item.label} onClick={() => setFocusedSeries(previous => previous === item.label ? null : item.label)} className={focusedSeries !== null && focusedSeries !== item.label ? 'is-muted' : ''}><svg width="24" height="8" aria-hidden="true"><line x1="0" y1="4" x2="24" y2="4" stroke={color(index)} strokeWidth="2" strokeDasharray={visual.equityBenchmark && ordinal(index) === 0 ? '6 4' : visual.globalComparison || visual.fxOverview || visual.bondHistory ? dash(index) : undefined} /></svg>{visual.proteinChart ? <span className="erh-protein-legend-copy"><span>{legendLabels[index]}</span><strong>{reportNumber(item.points.at(-1).value, 2)}<small> {visual.unit}</small></strong><small>{chartDate(item.points.at(-1).timestamp, false, t.locale)}</small></span> : legendLabels[index]}{visual.globalComparison && item.baseDate ? ' · ' + item.baseDate : ''}{visual.fxOverview && !item.points.length ? ' · ' + t('Sin dato') : ''}</button>)}</div>}
    {!visual.dailyComparison && !visual.dataInTables && <ChartResults series={series} unit={visual.unit} compact={dashboard} dataOnly={dataOnly} monthly={visual.monthly} />}
    {dates.length > 0 && (dashboard ? <details className="erh-market-explorer"><summary>{t('Explorar fechas y valores')}</summary>{explorer}</details> : explorer)}
    <details className="erh-chart-data" onToggle={event => setShowData(event.currentTarget.open)}><summary>{t('Ver datos de la gráfica')}</summary>{showData && <div tabIndex={0} role="region" aria-label={t('Datos de {value0}', { value0: visual.title })}><table><thead><tr><th scope="col">{t('Fecha')}</th>{series.map(item => <th scope="col" key={item.label}>{item.label}{visual.unit ? ` · ${visual.unit}` : ''}</th>)}</tr></thead><tbody>{dates.map(date => <tr key={date}><th scope="row">{chartDate(date, intraday, t.locale, visual.monthly)}</th>{series.map(item => { const point = item.points.find(point => point.timestamp === date); return <td key={item.label}>{point ? chartNumber(point.value) : t('Sin dato')}</td>; })}</tr>)}</tbody></table></div>}</details>
    {visual.note && (dashboard ? <details className="erh-market-method"><summary>{t('Metodología y alcance')}</summary><p>{visual.note}</p></details> : <p>{visual.note}</p>)}
  </figure>;
}

function BarVisual({ visual, dashboard = false, dataOnly = false }) {
  const t = useReportText();
  const [order, setOrder] = useState('source');
  const { bars: rawBars, signed } = reportBarData(visual);
  const bars = rawBars.map((item, index) => ({ ...item, color: proteinBarColor(visual, item) || (visual.sessionMovement ? item.value < 0 ? '#9a6d65' : '#78856a' : VISUAL_COLORS[index % (visual.dailyComparison && !visual.fxOverview ? 2 : VISUAL_COLORS.length)]) }));
  if (order !== 'source') bars.sort((a, b) => a.value === null ? b.value === null ? 0 : 1 : b.value === null ? -1 : order === 'descending' ? b.value - a.value : a.value - b.value);
  if (!bars.length) return null;
  const scale = chartScale(bars.map(item => item.value), { zero: true, symmetric: signed }), bound = Math.max(Math.abs(scale.min), Math.abs(scale.max));
  const barNumber = value => value === null ? t('Sin dato') : visual.yieldMovement ? (value > 0 ? '+' : '') + reportNumber(value, 2) + ' pb' : visual.sessionMovement ? (value > 0 ? '+' : '') + reportNumber(value, 2) + ' %' : (visual.fxOverview && value > 0 ? '+' : '') + (Number.isInteger(visual.displayDigits) ? reportNumber(value, visual.displayDigits) : chartNumber(value)) + (visual.fxOverview ? ' %' : '');
  const valueWidth = Math.max(52, ...bars.map(item => barNumber(item.value).length * 6.5 + 6));
  const periods = visual.proteinHistorical ? [] : [...new Set(rawBars.map(bar => bar.date).filter(Boolean))];
  const orderControl = <label className="erh-chart-order">{t('Ordenar barras')}<select aria-label={t('Orden de {value0}', { value0: visual.title })} value={order} onChange={event => setOrder(event.target.value)}><option value="source">{t('Orden de la fuente')}</option><option value="descending">{t('Mayor a menor')}</option><option value="ascending">{t('Menor a mayor')}</option></select></label>;
  return <figure className={`erh-chart erh-bar-chart${visual.proteinChart && visual.proteinHistorical ? ' erh-protein-bars' : ''}${dashboard ? ' erh-market-chart' : ''}${visual.fxOverview ? ' erh-fx-overview' : ''}`} aria-label={visual.title} style={{ '--erh-value-width': valueWidth + 'px' }}>
    <figcaption><span><i className="fas fa-chart-column" aria-hidden="true" /> {visual.title}</span><small>{visual.unit}{visual.proteinCatalogChart ? ' · ' + t('Catálogo de respaldo') : ''}</small></figcaption>
    {visual.source && <p className="erh-protein-chart-source">{t('Fuentes')}: {visual.source}</p>}
    {!dashboard && orderControl}
    {periods.length > 0 && <div className="erh-chart-period">{periods.map((date, index) => <span key={date}><i style={{ backgroundColor: VISUAL_COLORS[index % 2] }} />{t(index === 0 ? 'Anterior' : 'Actual')} · {shortDate(date, false, t.locale)}</span>)}</div>}
    <div className={`erh-bars${signed ? ' erh-bars-signed' : ''}`}>{bars.map((item, index) => { const length = item.value === null ? 0 : Math.abs(item.value) / bound * (signed ? 50 : 100), firstOfGroup = item.reference && (index === 0 || item.reference !== bars[index - 1].reference); return <div className={`erh-bar-row${firstOfGroup ? ' erh-bar-group-start' : ''}${item.value === null ? ' is-unavailable' : ''}`} key={item.label}>
      {firstOfGroup && <b className="erh-bar-reference">{item.reference}</b>}
      <span title={item.date || undefined}>{item.date && !visual.proteinHistorical ? shortDate(item.date, false, t.locale) : item.label}</span><i className="erh-bar-track" aria-hidden="true"><b style={{ width: `${length}%`, marginLeft: signed ? `${item.value < 0 ? 50 - length : 50}%` : 0, backgroundColor: item.color }} />{item.value === 0 && <em style={{ left: signed ? '50%' : '0%', backgroundColor: item.color }} />}</i><strong>{barNumber(item.value)}</strong>
    </div>; })}</div>
    {bars.some(item => item.value !== null) && <div className="erh-bar-axis" aria-hidden="true"><div><span>{chartNumber(signed ? -bound : 0)}</span><span>{chartNumber(signed ? 0 : bound / 2)}</span><span>{signed ? '+' : ''}{chartNumber(bound)}</span></div></div>}
    <p className="erh-chart-scale">{!dataOnly && (signed ? t('El centro representa cero; las bajas se extienden a la izquierda y las alzas a la derecha.') : t('Las barras parten de cero y comparten la misma escala.'))} {bars.length} {t('categorías ·')} {visual.unit || t('unidad no declarada')}.</p>
    {dashboard && <details className="erh-market-explorer"><summary>{t('Explorar orden de las barras')}</summary>{orderControl}</details>}
    {visual.note && (dashboard ? <details className="erh-market-method"><summary>{t('Metodología y alcance')}</summary><p>{visual.note}</p></details> : <p>{visual.note}</p>)}
  </figure>;
}

function ReportVisuals({ report }) {
  const t = useReportText();
  const { visuals, notes } = compactChartReadings(availableReportVisuals(report.visuals));
  if (!visuals.length) return null;
  const dashboard = ['company-dashboard', 'weekly-sheet'].includes(reportLayout(report)?.composition);
  const dataOnly = reportLayout(report)?.composition === 'weekly-sheet';
  const Grid = dashboard ? ReportVisualGrid : 'div';
  return <>{notes.length > 0 && <details className="erh-market-method"><summary>{t('Metodología y alcance')}</summary><p>{notes.join(' ')}</p></details>}<Grid className={`erh-visuals${dashboard ? ' erh-market-visual-grid' : ''}${visuals.some(visual => visual.reading) ? ' erh-session-visuals' : ''}`}>{visuals.map(visual => visual.bondInternationalOverview ? <BondInternationalExplorer key={visual.title} visual={visual} renderChart={selected => <LineVisual visual={selected} dashboard={dashboard} dataOnly={dataOnly} />} /> : visual.bondHistory ? <BondHistoryExplorer key={visual.title} visual={visual} renderChart={selected => <LineVisual visual={selected} dashboard={dashboard} dataOnly={dataOnly} />} /> : visual.reading ? <div key={visual.title} className="erh-visual-panel">{(visual.grainHistoryOverview || visual.energyHistoryOverview) ? <CommodityHistoryVisual key={visual.title} visual={visual} /> : visual.equityHistoryOverview ? <EquityHistoryExplorer key={visual.title} visual={visual} renderComparison={selected => <LineVisual visual={selected} dashboard={dashboard} dataOnly={dataOnly} />} /> : visual.equityYears ? <EquityYearComparison key={visual.title} visual={visual} /> : visual.equityHeatmap ? <EquityHeatmap key={visual.title} visual={visual} /> : visual.yieldCurve ? <YieldCurveVisual visual={visual} dashboard={dashboard} /> : visual.type === 'bar' ? <BarVisual visual={visual} dashboard={dashboard} dataOnly={dataOnly} /> : <LineVisual visual={visual} dashboard={dashboard} dataOnly={dataOnly} />}{chartReadingIsTabulated(visual) ? <details className="erh-market-method"><summary>{t('Lectura de la gráfica')}</summary><p>{visual.reading}</p></details> : <p className="erh-session-chart-reading">{visual.reading}</p>}</div> : (visual.grainHistoryOverview || visual.energyHistoryOverview) ? <CommodityHistoryVisual key={visual.title} visual={visual} /> : visual.equityHistoryOverview ? <EquityHistoryExplorer key={visual.title} visual={visual} renderComparison={selected => <LineVisual visual={selected} dashboard={dashboard} dataOnly={dataOnly} />} /> : visual.equityYears ? <EquityYearComparison key={visual.title} visual={visual} /> : visual.equityHeatmap ? <EquityHeatmap key={visual.title} visual={visual} /> : visual.yieldCurve ? <YieldCurveVisual key={visual.title} visual={visual} dashboard={dashboard} /> : visual.type === 'bar' ? <BarVisual key={visual.title} visual={visual} dashboard={dashboard} dataOnly={dataOnly} /> : <LineVisual key={visual.title} visual={visual} dashboard={dashboard} dataOnly={dataOnly} />)}</Grid></>;
}

function reportTableCellClass(cell, index) {
  if (index === 0) return undefined;
  const value = String(cell ?? '').trim(), first = value.split('\n')[0];
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return 'erh-cell-date';
  if (typeof cell !== 'number' && !/^[↑↓→]?\s*[+-]?\d[\d,.]*(?:\s*(?:%|pb|p\.\s*p\.))?$/.test(first)) return undefined;
  return 'erh-cell-number' + (first.startsWith('↑') ? ' erh-cell-rise' : first.startsWith('↓') ? ' erh-cell-fall' : '');
}

function ReportTables({ report }) {
  const t = useReportText();
  const originals = new Map(Object.entries(report.causeText || {}).map(([original, translated]) => [translated, original]));
  const tables = availableReportTables(report.tables, { t, source: value => originals.get(value) || value });
  if (!tables.length) return null;
  return <div className="erh-tables">{tables.map((table, tableIndex) => {
    const small = table.columns?.length <= 4 && table.rows?.length <= 10;
    const content = <section key={tableIndex} className={`erh-table-wrap${small ? ' erh-table-small' : ' erh-table-wide'}`}><header><h4>{table.title}</h4>{table.note && !table.proteinQuote && <p>{table.note}</p>}</header><div tabIndex={0} role="region" aria-label={t('Tabla {value0}; desplázate para revisar todas las columnas', { value0: table.title })}><table aria-label={table.title}><thead><tr>{(table.columns || []).map((column, index) => <th scope="col" key={index}>{column}</th>)}</tr></thead><tbody>{(table.rows || []).map((row, index) => <tr key={index}>{row.map((cell, cellIndex) => <td key={cellIndex} className={reportTableCellClass(cell, cellIndex)}>{reportReferenceStatus(originals.get(String(cell)) || cell) ? <span className={'erh-reference-status is-' + reportReferenceStatus(originals.get(String(cell)) || cell)}>{cell}</span> : cell}</td>)}</tr>)}</tbody></table></div>{table.proteinQuote && table.note && <p className="erh-protein-conditions">{table.note}</p>}</section>;
    return table.kind === 'guide' && reportLayout(report) ? <details key={tableIndex} className="erh-equity-guide"><summary><i className="fas fa-list-check" aria-hidden="true" />{t('Información por validar con el cliente')}</summary>{content}</details> : content;
  })}</div>;
}

function ProteinBulletinSheets({ model, report }) {
  const t = useReportText();
  const lm = report?.livestockMargins;
  const marginTable = lm?.available && Array.isArray(lm.species) && lm.species.length > 0 ? [{
    title: `Márgenes netos México (TIIE ${lm.inputs?.annualFinancingRatePct ?? '—'}% · Pasta Soya $${lm.inputs?.soyUsdTon ?? '—'} USD/t)`,
    columns: ['Especie', 'SNIIM MX', 'Alimento', 'Margen Neto', 'Atribución 30d', 'Backtest 64s'],
    rows: lm.species.map(sp => [
      sp.label,
      sp.mexicoPriceMxnKg != null ? `$${sp.mexicoPriceMxnKg.toFixed(2)} MXN/kg` : '—',
      sp.feedCostPerKgMeatMxn != null ? `$${sp.feedCostPerKgMeatMxn.toFixed(2)}/kg` : '—',
      sp.netMarginAfterFinancingMxnKg != null ? `$${sp.netMarginAfterFinancingMxnKg.toFixed(2)}/kg (${sp.netMarginAfterFinancingPct}%)` : '—',
      sp.attribution?.summary || '—',
      sp.backtest ? `${sp.backtest.savingsMxnKg >= 0 ? '+' : ''}$${sp.backtest.savingsMxnKg.toFixed(2)}/kg (${sp.backtest.savingsPct >= 0 ? '+' : ''}${sp.backtest.savingsPct}%)` : '—',
    ]),
  }] : [];
  return <div className="erh-protein-sheets">{model.proteinSheets.map(sheet => <section className="erh-protein-sheet" key={sheet.id} aria-label={t('Tablilla') + ' · ' + sheet.label}>
    <header><span>{sheet.label}</span><small>{sheet.references} {t('referencias')}</small></header>
    <div className="erh-protein-sheet-body"><aside><div className="erh-protein-summary"><span className="erh-protein-kicker">{t('Lectura del mercado')}</span><h4>{sheet.heading}</h4><p>{sheet.observation}</p></div><div className="erh-protein-scope"><p className="erh-protein-dates">{sheet.scope}</p><small>{t('Los valores y fechas se conservan por plaza. Las causas y consecuencias se explican después de las gráficas.')}</small></div></aside><div className="erh-protein-prices"><p className="erh-protein-scroll-hint">{t('Desliza la tablilla para ver todas las columnas.')}</p><ReportTables report={{ ...report, tables: sheet.tables }} /></div></div>
    {sheet.visuals.length > 0 && <div className="erh-protein-sheet-charts"><ReportVisuals report={{ ...report, visuals: sheet.visuals }} /></div>}
  </section>)}{marginTable.length > 0 && <section className="erh-protein-supplement"><h4>{t('Márgenes netos tras TIIE, atribución 30d y backtesting')}</h4><ReportTables report={{ ...report, tables: marginTable }} /></section>}{model.supplementaryTables.length > 0 && <section className="erh-protein-supplement"><h4>{t('Oferta y contexto del mercado')}</h4><ReportTables report={{ ...report, tables: model.supplementaryTables }} /></section>}</div>;
}

function ProteinCountryCoverage({ model }) {
  const t = useReportText();
  return <div className="erh-protein-country-coverage"><h4>{t('Cobertura de América')}</h4><ul>{model.proteinCountries.map(item => <li key={item.label}><strong>{item.label}</strong><span>{item.count ? item.count + ' ' + t('referencias físicas con precio') : t('Sin precio reciente disponible')}</span>{item.dates.length > 0 && <small>{item.dates.join(' / ')}</small>}</li>)}</ul><p>{t('Cada precio conserva su plaza, presentación, moneda y frecuencia. Las referencias semanales se muestran como contexto y no generan variaciones diarias.')}</p></div>;
}

function evidenceUrl(value) {
  try { const url = new URL(value); return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.href : ''; }
  catch { return ''; }
}

function ExecutiveEvidence({ trace, evidence }) {
  const t = useReportText();
  const labels = { observed: t('Dato observado'), interpretation: t('Interpretación condicional'), pending: t('Pendiente de validar') };
  const linked = (trace?.evidenceIds || []).map(id => (evidence || []).find(item => item.id === id)).filter(Boolean);
  return <div className="erh-claim-evidence">
    <span className={`erh-evidence-kind is-${labels[trace?.kind] ? trace.kind : 'pending'}`}>{labels[trace?.kind] || labels.pending}</span>
    {linked.length ? <ul>{linked.map(item => {
      const url = evidenceUrl(item.url);
      return <li key={item.id}>
        {url ? <a href={url} target="_blank" rel="noopener noreferrer">{item.label || item.id}</a> : <strong>{item.label || item.id}</strong>}
        <span>{[item.date, item.unit, item.source].filter(Boolean).join(' · ') || t('Sin fecha o fuente específica en el corte')}</span>
        {item.excerpt && <small>{item.excerpt}</small>}
      </li>;
    })}</ul> : <small>{t('No hay una referencia individual vinculada en este corte.')}</small>}
  </div>;
}

function ExecutiveDesk({ brief }) {
  const t = useReportText();
  if (!brief?.generated) return null;
  const drivers = brief.drivers || [];
  const risks = brief.risks || [];
  const evidence = brief.evidence || [];
  return <section className="erh-executive-desk">
    <h4><i className="fas fa-compass" aria-hidden="true" /> {brief.agent || 'VALL Executive Desk'}<small>{brief.mode === 'ai' ? t('Lectura con IA') : t('Síntesis del corte')}</small></h4>
    {brief.headline && <p className="erh-executive-headline">{brief.headline}</p>}
    {brief.context && <p className="erh-executive-context"><strong>{t('Contexto:')}</strong> {brief.context}</p>}
    {brief.thesis && <div className="erh-executive-claim"><p className="erh-executive-thesis">{brief.thesis}</p><ExecutiveEvidence trace={brief.traceability?.thesis} evidence={evidence} /></div>}
    {(drivers.length > 0 || risks.length > 0) && <div className="erh-executive-grid">
      {drivers.length > 0 && <div><strong>{t('Impulsores visibles')}</strong><ul>{drivers.map((item, index) => <li key={item}>{item}<ExecutiveEvidence trace={brief.traceability?.drivers?.[index]} evidence={evidence} /></li>)}</ul></div>}
      {risks.length > 0 && <div><strong>{t('Riesgos a contrastar')}</strong><ul>{risks.map((item, index) => <li key={item}>{item}<ExecutiveEvidence trace={brief.traceability?.risks?.[index]} evidence={evidence} /></li>)}</ul></div>}
    </div>}
    {brief.traceabilityNote && <small className="erh-evidence-note">{brief.traceabilityNote}</small>}
    {brief.committeeQuestion && <p className="erh-committee-question"><i className="fas fa-circle-question" aria-hidden="true" /> <span>{t('Pregunta para comité:')}</span> {brief.committeeQuestion}</p>}
    {brief.evidenceNote && <small className="erh-evidence-note">{brief.evidenceNote}</small>}
  </section>;
}

function BeforeAfter({ report }) {
  const t = useReportText();
  const rows = comparisonRows(report);
  if (!rows.length) return null;
  return <section className="erh-before-after">
    <header><h4><i className="fas fa-arrow-right-arrow-left" aria-hidden="true" /> {t('Antes vs. ahora')}</h4><small>{t('Cierre previo → corte actual')}</small></header>
    <div className="erh-before-after-grid">
      {rows.map(row => <div key={row.label} className={row.change >= 0 ? 'is-up' : 'is-down'}>
        <strong>{row.label}</strong>
        <span><b>{t('Antes')}</b>{comparisonValue(row.previous, t.locale)}{row.unit && <em>{row.unit}</em>}</span>
        <i aria-hidden="true" />
        <span><b>{t('Ahora')}</b>{comparisonValue(row.current, t.locale)}{row.unit && <em>{row.unit}</em>}</span>
        <mark>{row.change >= 0 ? '+' : ''}{row.change.toFixed(2)}%</mark>
      </div>)}
    </div>
    <p>{t('Comparación calculada contra la observación previa disponible de la misma serie; no equivale a precio físico ni a una recomendación.')}</p>
  </section>;
}

function ReportReadingContext({ report }) {
  const t = useReportText();
  if (!report.personalization) return null;
  const input = report.personalization;
  const preferences = normalizePreferences({ ...input, audience: input.audienceKey || REPORT_AUDIENCES.find(([key, label]) => key === input.audience || label === input.audience)?.[0] });
  const label = (options, key) => options.find(([value]) => value === key)?.[1] || '';
  return <section className="erh-reading-context" aria-label={t('Enfoque de esta edición')}><span>{t('Enfoque de esta edición')}</span><dl>{[
    [t('Audiencia'), t(label(REPORT_AUDIENCES, preferences.audience))],
    [t('Horizonte'), t(label(REPORT_HORIZONS, preferences.decisionHorizon))],
    [t('Detalle'), t(label(REPORT_DEPTHS, preferences.depth).replace(' (informe actual)', ''))],
  ].map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{value}</dd></div>)}</dl></section>;
}

function MarketConclusions({ report, reading }) {
  const t = useReportText();
  const panels = [
    { title: t('Hechos y señales'), items: reading.highlights, trace: reading.highlightTraceability, empty: t('Sin señales adicionales en este corte.') },
    ...(report.personalization?.sections?.risks === false ? [] : [{ title: t('Riesgos a monitorear'), items: reading.risks, trace: reading.riskTraceability, empty: t('Sin riesgos adicionales documentados.') }]),
    { title: t('Acciones y seguimiento'), items: report.closing ? [report.closing] : [], empty: t('No se definieron acciones para esta edición.') },
  ];
  return <div className="erh-market-conclusions">{panels.filter(panel => panel.items.length).map(panel => <section key={panel.title}><h4>{panel.title}</h4><ul>{panel.items.map((item, index) => <li key={index}>{item}{panel.trace && <ExecutiveEvidence trace={panel.trace[index]} evidence={reading.brief?.evidence || []} />}</li>)}</ul></section>)}</div>;
}

function ReportCauses({ annex }) {
  const t = useReportText();
  if (!annex) return null;
  return <div className="erh-causes">
    <div className="erh-cause-status"><p>{annex.status}</p>{annex.conditions && <p>{annex.conditions}</p>}<small>{annex.period} · {annex.coverage}</small></div>
    {(annex.groups || []).map((group, index) => <section className="erh-cause-group" key={index}>
      <h4>{group.label}</h4>
      <dl><div><dt>{t('De dónde viene')}</dt><dd>{group.origin}</dd></div><div><dt>{t('Posibles causas por contrastar')}</dt><dd>{group.factors}</dd></div><div><dt>{t('Qué verificar')}</dt><dd>{group.check}</dd></div></dl>
      <ReportTables report={{ tables: [{ title: t('Movimiento e impacto posible'), columns: [t('Referencia'), t('Cambio observado'), t('Consecuencias posibles')], rows: (group.rows || []).map(row => [row.reference, row.movement + '\n' + row.values, row.impact]) }] }} />
      {group.link && evidenceUrl(group.link.url) && <a className="erh-cause-method" href={evidenceUrl(group.link.url)} target="_blank" rel="noopener noreferrer">{t('Base del mecanismo')}: {group.link.label}<i className="fas fa-arrow-up-right-from-square" aria-hidden="true" /></a>}
    </section>)}
  </div>;
}

function ReportMlOutlook({ outlook, prefix = 'erh-document' }) {
  const t = useReportText();
  if (!outlook) return null;
  const forecasts = Array.isArray(outlook.forecasts) ? outlook.forecasts : [];
  const multivariate = Array.isArray(outlook.multivariate) ? outlook.multivariate : [];
  const anomalies = Array.isArray(outlook.anomalies) ? outlook.anomalies : [];
  if (!forecasts.length && !multivariate.length && !anomalies.length) return null;
  const rows = forecasts.map(item => [
    `${item.label} (${item.symbol})`,
    `${item.horizonCode} · ${item.targetDate}`,
    `${item.lastValue ?? '—'} → ${item.projectedValue ?? '—'} ${item.unit || ''}`,
    `${item.changePct >= 0 ? '+' : ''}${item.changePct}%${item.probUpPct != null ? ` (${item.probUpPct}% alza)` : ''}`,
    item.low != null && item.high != null ? `[${item.low}, ${item.high}]` : '—',
    `${item.maeImprovementPct != null ? `${t('Mejora MAE')} ${item.maeImprovementPct >= 0 ? '+' : ''}${item.maeImprovementPct}%` : '—'}${item.directionalAccuracyPct != null ? ` · ${item.directionalAccuracyPct}% dir.` : ''}`,
  ]);
  return <section id={prefix + '-ml-outlook'} className="erh-document-block erh-block-ml-outlook" aria-labelledby={prefix + '-heading-ml-outlook'} tabIndex={-1}>
    <header className="erh-block-heading"><span>ML</span><h3 id={prefix + '-heading-ml-outlook'}>{t(outlook.title || 'Señales cuantitativas ML')}</h3><small>{forecasts.length} {t(forecasts.length === 1 ? 'horizonte validado' : 'horizontes validados')}</small></header>
    <p className="erh-coverage-note">{t(outlook.scopeNote)}</p>
    {rows.length > 0 && <ReportTables report={{ tables: [{ title: t('Pronósticos ML vigentes (walk-forward sin fuga)'), columns: [t('Serie / plaza'), t('Horizonte y objetivo'), t('Último → proyección'), t('Cambio esp.'), t('Banda'), t('Validación histórica')], rows }] }} />}
    {multivariate.length > 0 && <div className="erh-session-context"><section><h4>{t('Transmisión multivariable Ridge-ARX')}</h4><ul>{multivariate.map(mv => <li key={mv.id || mv.target}><strong>{mv.label}</strong> ({mv.target}): {t('impulsores')} {(mv.drivers || []).join(', ')}{mv.maeImprovementPct != null ? ` · ${t('Mejora MAE')} ${mv.maeImprovementPct >= 0 ? '+' : ''}${mv.maeImprovementPct}%` : ''}{mv.targetDate ? ` · ${t('Objetivo')}: ${mv.targetDate}` : ''}.</li>)}</ul></section></div>}
    {outlook.prospectiveSummary && <section className="erh-session-context" aria-label={t('Desempeño observado de ML')}><div><h4>{t('Desempeño observado de ML')}</h4><p>{t(outlook.prospectiveSummary.note)}</p><p>{outlook.prospectiveSummary.modelVersion} · {outlook.prospectiveSummary.checkedAt?.slice(0, 10)}{outlook.prospectiveSummary.origin === 'local_prospective_journal' ? ` · ${t('Seguimiento local')}` : ''}</p>
      <ReportTables report={{ tables: [{ title: t('Resultados reales evaluados'), columns: [t('Medida'), t('Resultado')], rows: [
        [t('Pronósticos evaluados'), String(outlook.prospectiveSummary.evaluated)],
        [t('Resultados con dirección evaluable'), String(outlook.prospectiveSummary.directionalEvaluations ?? '—')],
        [t('Acierto direccional observado'), outlook.prospectiveSummary.directionalHitRatePct != null ? `${outlook.prospectiveSummary.directionalHitRatePct}%` : '—'],
        [t('Mejora del error frente a referencia simple'), outlook.prospectiveSummary.baselineImprovementPct != null ? `${outlook.prospectiveSummary.baselineImprovementPct >= 0 ? '+' : ''}${outlook.prospectiveSummary.baselineImprovementPct}%` : '—'],
        [t('Cobertura observada de la banda 80%'), outlook.prospectiveSummary.conformal80CoveragePct != null ? `${outlook.prospectiveSummary.conformal80CoveragePct}%` : '—'],
      ] }] }} /><p>{t('Una mejora negativa indica más error que la referencia simple. Estos resultados son distintos de la validación histórica.')}</p>
    </div></section>}
    {anomalies.length > 0 && <div className="erh-session-context"><section><h4>{t('Anomalías estadísticas detectadas')}</h4><ul>{anomalies.map((an, idx) => <li key={idx}>{an.detail || `${an.metric} (${an.date}): ${an.returnPct}%`}</li>)}</ul></section></div>}
  </section>;
}

export function ReportReader({ report, prefix = 'erh-document' }) {
  const t = useReportText();
  const filterIdentity = [report.collection, report.key, report.editionId, report.baseReport?.key].join(':');
  const emptyFilters = useMemo(() => ({ country: '', query: '', state: '' }), []);
  const [selection, setSelection] = useState({ identity: filterIdentity, value: emptyFilters });
  const filters = selection.identity === filterIdentity ? selection.value : emptyFilters;
  const setFilters = update => setSelection(current => { const value = current.identity === filterIdentity ? current.value : emptyFilters; return { identity: filterIdentity, value: typeof update === 'function' ? update(value) : update }; });

  const chapters = useMemo(() => reportChapters(report), [report]);
  const outline = useMemo(() => reportOutline(report, chapters), [report, chapters]);
  const reading = useMemo(() => executiveReading(report), [report]);
  const layout = useMemo(() => reportLayout(report), [report]);
  const isWeekly = layout?.composition === 'weekly-sheet';
  const availability = useMemo(() => {
    const originals = new Map(Object.entries(report.causeText || {}).map(([original, translated]) => [translated, original]));
    return { t: (value, parameters) => report.causeText?.[value] || t(value, parameters), source: value => originals.get(value) || t.source?.(value) || value };
  }, [report.causeText, t]);
  const raw = useMemo(() => weeklyReport(report, { t, number: reportNumber }), [report, t]);
  const complete = useMemo(() => availablePresentationModel(raw, availability), [raw, availability]);
  const options = useMemo(() => reportFilterOptions(complete, report), [complete, report]);
  const daily = useMemo(() => availablePresentationModel(filteredReportModel(raw, report, filters, availability), availability), [raw, report, filters, availability]);

  if (!hasPublishedReportData(complete)) return <p role="status" className="erh-history-method">{t('No hay datos publicados para este informe.')}</p>;
  if (complete.newsExecutive) return <FinancialNewsBrief model={complete} report={report} prefix={prefix} />;
  if (complete.panorama) return <PanoramaReader model={complete} report={report} prefix={prefix} mlOutlook={<ReportMlOutlook outlook={report.mlOutlook} prefix={prefix} />} renderPart={(part, childPrefix) => <ReportReader report={part} prefix={childPrefix} />} />;

  const blocks = reportReaderOrder(daily.focusedMarket && isWeekly ? daily.blocks : outline);
  const weekly = isWeekly ? daily : null;
  const dashboard = isWeekly || layout?.composition === 'company-dashboard';
  const content = {
    fxTreasury: daily.fxExecutive ? <FxTreasuryBrief model={daily} renderChart={visual => <LineVisual visual={visual} dashboard={dashboard} dataOnly={true} />} /> : null,
    session: daily.mexicoExecutive ? <MexicoOpening model={daily} /> : daily.commodityExecutive ? <CommodityOpening model={daily} /> : daily.equityExecutive ? <EquityExecutiveOpening model={daily} /> : daily.bondExecutive ? <BondExecutiveOpening model={daily} /> : daily.focusedMarket ? <div className="erh-session-context">{daily.summaryPanels.map(item => <section key={item.heading}><h4>{item.heading}</h4><p>{item.body}</p></section>)}</div> : <div className="erh-session-opening"><p>{daily.summary}</p>{daily.proteinBulletin && <ProteinCountryCoverage model={daily} />}<p className="erh-session-coverage">{daily.coverage}</p></div>,
    equityBusiness: daily.equityExecutive ? <EquityBusiness desk={daily.equityExecutive} /> : null,
    bondBusiness: daily.bondExecutive ? <EquityBusiness desk={daily.bondExecutive} /> : null,
    sessionContext: <div className="erh-session-context">{(daily.commentary || []).slice(2).map(item => <section key={item.heading}><h4>{item.heading}</h4><p>{item.body}</p></section>)}{daily.followup?.length > 0 && <section><h4>{daily.followupHeading}</h4><ul>{daily.followup.map(item => <li key={item}>{item}</li>)}</ul></section>}</div>,
    causes: daily.causes ? <ReportCauses annex={daily.causes} /> : null,
    summary: <><div className={dashboard ? 'erh-executive-overview' : undefined}><p className="erh-document-summary">{report.summary || t('Sin resumen disponible para este corte.')}</p>
      {report.objective && <div className="erh-objective"><i className="fas fa-bullseye" aria-hidden="true" /><div><small>{t('Objetivo de la lectura')}</small><p>{report.objective}</p></div></div>}</div>
      {report.decisionGuide && <section className="erh-decision-guide" aria-label={t('Enfoque aplicado')}><h4>{report.decisionGuide.heading}</h4><p>{report.decisionGuide.action}</p><p>{report.decisionGuide.horizonNote}</p>{report.decisionGuide.coverageNote && <p className="erh-coverage-note">{report.decisionGuide.coverageNote}</p>}</section>}
      {!dashboard && !!reading.highlights.length && <div className="erh-takeaways"><h4>{layout ? t('Claves para el destinatario') : t('Claves para dirección')}</h4><ol>{reading.highlights.map((item, index) => <li key={index}>{item}<ExecutiveEvidence trace={reading.highlightTraceability[index]} evidence={reading.brief?.evidence || []} /></li>)}</ol></div>}
      <ExecutiveDesk brief={reading.brief} /></>,
    indicators: <><div className="erh-metrics">{(report.metrics || []).filter(metric => !missingReportValue(metric.value)).map((metric, index) => <div key={index} className={metric.tone === 'down' ? 'is-down' : metric.tone === 'up' ? 'is-up' : 'is-neutral'}><small>{metric.label}</small><strong>{metric.value}</strong>{metric.change && <span className={metric.tone === 'down' ? 'erh-change-down' : metric.tone === 'up' ? 'erh-change-up' : 'erh-change-neutral'}><i className={`fas ${metric.tone === 'down' ? 'fa-arrow-trend-down' : metric.tone === 'up' ? 'fa-arrow-trend-up' : 'fa-minus'}`} aria-hidden="true" />{metric.change}</span>}</div>)}</div><BeforeAfter report={report} /></>,
    leadChart: <ReportVisuals report={{ ...report, visuals: daily.visuals.filter(visual => visual.executiveLead) }} />,
    charts: daily.mexicoExecutive ? <MexicoChartExplorer key={daily.mexicoExecutive.key} model={daily} renderChart={visual => <ReportVisuals report={{ ...report, visuals: [visual] }} />} /> : daily.commodityExecutive ? <CommodityChartExplorer key={daily.commodityExecutive.key} model={daily} renderChart={visual => <ReportVisuals report={{ ...report, visuals: [visual] }} />} /> : <ReportVisuals report={weekly ? { ...report, visuals: weekly.focusedMarket ? weekly.visuals.filter(visual => !visual.executiveLead) : weekly.visuals } : report} />,
    tables: <ReportTables report={report} />,
    analysis: <div className="erh-chapters">{chapters.map((chapter, index) => <section key={index} className="erh-reader-chapter"><h4><span className="erh-chapter-number" aria-hidden="true">{String(index + 1).padStart(2, '0')}</span><span>{t(chapter.heading)}</span></h4>{chapter.body.split(/\n{2,}/).filter(Boolean).map((paragraph, i) => <p key={i}>{paragraph}</p>)}</section>)}</div>,
    risks: <ol className="erh-risk-list" aria-label={t('Señales para seguimiento')}>{reading.risks.map((item, index) => <li key={index}><span className="erh-risk-number" aria-hidden="true">{String(index + 1).padStart(2, '0')}</span><div><p>{item}</p><ExecutiveEvidence trace={reading.riskTraceability[index]} evidence={reading.brief?.evidence || []} /></div></li>)}</ol>,
    closing: <p className="erh-document-summary">{report.closing}</p>,
    conclusions: <MarketConclusions report={report} reading={reading} />,
  };
  if (weekly) {
    const tables = items => <ReportTables report={{ ...report, tables: items.map(table => ({ ...table, note: [table.note, table.unit && `${t('Unidad')}: ${table.unit}`, table.period && `${t('Periodo')}: ${table.period}`].filter(Boolean).join(' · ') })) }} />;
    content.results = <>
      {weekly.metrics.length > 0 && <div className="erh-metrics erh-weekly-kpis">{weekly.metrics.map((metric, index) => <div key={index}><small>{metric.label}</small><strong>{metric.value}</strong>{metric.change && <span>{metric.change}</span>}</div>)}</div>}
    </>;
    content.comparisons = weekly.proteinBulletin ? <ProteinBulletinSheets model={weekly} report={report} /> : tables(weekly.results.filter(table => !table.derivatives && (!weekly.equityExecutive || table.equityMaster)));
    content.equityContext = tables(weekly.results.filter(table => table.equityContext));
    content.derivatives = tables(weekly.results.filter(table => table.derivatives));
    content.history = <>{tables(weekly.history)}<ReportTables report={{ ...report, tables: weekly.tables }} /></>;
    content.statistics = tables(weekly.statistics);
  }
  return <>{!isWeekly && !daily.mexicoExecutive && <ReportReadingContext report={report} />}{complete.sessionReport && !complete.annualReport && <div className="erh-reading-filters">{complete.mexicoExecutive ? complete.mexicoExecutive.states.length > 1 && <label>{t('Estado')}<select aria-label={t('Filtrar por estado')} value={filters.state || ''} onChange={event => setFilters(current => ({ ...current, state: event.target.value }))}><option value="">{t('Todos los estados')}</option>{complete.mexicoExecutive.states.map(state => <option key={state} value={state}>{t(state)}</option>)}</select></label> : <label>{t('País')}<select aria-label={t('Filtrar por país')} value={filters.country} onChange={event => setFilters(current => ({ ...current, country: event.target.value }))}><option value="">{t('Todos los países')}</option>{options.countries.map(country => <option key={country} value={country}>{report.causeText?.[country] || t(country)}</option>)}</select></label>}<label>{t('Producto o referencia')}<input type="search" aria-label={t('Filtrar producto o referencia')} value={filters.query} onChange={event => setFilters(current => ({ ...current, query: event.target.value }))} /></label>{(filters.country || filters.query || filters.state) && <><button type="button" onClick={() => setFilters({ country: '', query: '', state: '' })}>{t('Limpiar filtros')}</button><p role="status">{t(daily.mexicoExecutive ? 'Los filtros actualizan las señales visibles; el contexto nacional se identifica por separado y las descargas conservan el informe completo.' : daily.equityExecutive ? 'Los filtros seleccionan bolsas; el contexto y las descargas conservan el informe completo.' : 'Los filtros afectan la lectura; el resumen y las descargas conservan el informe completo.')}{!(daily.equityExecutive ? daily.results.some(table => table.equityMaster) : daily.results.length) && ' ' + t('No hay referencias que coincidan con los filtros.')}</p></>}</div>}<div className={`erh-reader${dashboard ? ' erh-company-reader erh-equity-reader' : ''}${isWeekly ? ' erh-weekly-reader' : ''}${daily.proteinBulletin ? ' erh-protein-reader' : ''}${daily.commodityExecutive || daily.mexicoExecutive ? ' erh-commodity-reader' : ''}`}>{blocks.map((block, index) => <section key={block.key} id={prefix + '-' + block.key} className={`erh-document-block erh-block-${block.key}`} aria-labelledby={prefix + '-heading-' + block.key} tabIndex={-1}>
    <header className="erh-block-heading"><span>{block.number || String(index + 1).padStart(2, '0')}</span><h3 id={prefix + '-heading-' + block.key}>{t(block.label)}</h3>{block.count != null && <small>{block.count} {t(block.count === 1 ? 'elemento' : 'elementos')}</small>}</header>
    {content[block.key]}
  </section>)}<ReportMlOutlook outlook={report.mlOutlook} prefix={prefix} /></div></>;
}

export default ReportReader;
