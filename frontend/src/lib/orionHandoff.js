export const ORION_REPORT_HANDOFF_KEY = 'vn_orion_report_handoff_v1';

const AREA_LABELS = Object.freeze({
  finance: 'Finanzas',
  markets: 'Mercados',
  mexico: 'México',
  mine: 'Mis informes',
});

const PERIOD_LABELS = Object.freeze({
  daily: 'Corte diario',
  weekly: 'Edición semanal',
  annual: 'Anuario',
});

function safeSessionStorage() {
  try {
    return typeof window !== 'undefined' ? window.sessionStorage : null;
  } catch {
    return null;
  }
}

function cleanInline(value, limit = 320) {
  return String(value ?? '')
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, limit);
}

/**
 * Generates a compact, filesystem-safe Markdown filename from a report title.
 */
export function slugifyReportFilename(title, fallback = 'contexto-informe') {
  const ascii = String(title || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return `${ascii || fallback}.md`;
}

function formatMarkdownTable(table) {
  const columns = Array.isArray(table?.columns) ? table.columns.slice(0, 10) : [];
  const rows = Array.isArray(table?.rows) ? table.rows.slice(0, 10) : [];
  if (!columns.length || !rows.length) return '';
  const esc = cell => cleanInline(cell, 160).replace(/\|/g, '\\|') || '—';
  const heading = table?.title ? `### ${cleanInline(table.title, 140)}\n\n` : '';
  const head = `| ${columns.map(esc).join(' | ')} |`;
  const sep = `| ${columns.map(() => '---').join(' | ')} |`;
  const body = rows.map(row => `| ${columns.map((_, idx) => esc(row?.[idx])).join(' | ')} |`).join('\n');
  return `${heading}${head}\n${sep}\n${body}`;
}

/**
 * Packages the active report and optional verified ReportReader findings into
 * a structured handoff payload ready for `/orion`.
 */
export function buildReportOrionHandoff({
  area = '',
  report = null,
  reportDoc = null,
  response = null,
  question = '',
  cutLabel = '',
  accountEmail = '',
} = {}) {
  const digest = response?.digest || null;
  const reading = response?.reading || null;
  const source = reportDoc || report || {};
  const title = cleanInline(reading?.title || digest?.title || source.title || 'Informe ejecutivo', 140);
  const resolvedArea = area || digest?.collection || source.collection || 'reports';
  const areaLabel = AREA_LABELS[resolvedArea] || 'Informes';
  const rawPeriod = digest?.analysisPeriod || source.analysisPeriod || 'daily';
  const periodLabel = PERIOD_LABELS[rawPeriod] || 'Corte disponible';
  const cut = cleanInline(cutLabel || digest?.generatedAt || source.generatedAt || '', 120);
  const cleanQuestion = cleanInline(question, 900);

  const metrics = (digest?.metrics?.length ? digest.metrics : source.metrics || []).slice(0, 16);
  const signals = (digest?.signals?.length ? digest.signals : source.panorama?.signals || []).slice(0, 12);
  const tables = (digest?.tables?.length ? digest.tables : source.tables || []).slice(0, 4);
  const takeaways = (digest?.takeaways?.length ? digest.takeaways : source.takeaways || []).slice(0, 6);
  const watchlist = (digest?.watchlist?.length ? digest.watchlist : source.watchlist || []).slice(0, 6);
  const sections = (digest?.sections?.length ? digest.sections : source.sections || []).slice(0, 4);
  const summary = cleanInline(digest?.summary || source.summary || source.objective || '', 1200);
  const sources = (digest?.sources?.length ? digest.sources : source.sources || []).slice(0, 16);

  const lines = [
    `# ${title}`,
    '',
    `- **Área:** ${areaLabel}`,
    `- **Periodo:** ${periodLabel}`,
    cut ? `- **Corte de datos:** ${cut}` : '',
  ];

  if (reading) {
    lines.push('', `## Lectura verificada (${cleanInline(reading.agent || 'Lector de informes', 80)})`);
    if (reading.headline) lines.push('', `**${cleanInline(reading.headline, 180)}**`);
    if (reading.answer) lines.push('', cleanInline(reading.answer, 2200));
    if (Array.isArray(reading.keyPoints) && reading.keyPoints.length) {
      lines.push('', '### Puntos clave', ...reading.keyPoints.slice(0, 6).map(pt => `- ${cleanInline(pt, 320)}`));
    }
    if (Array.isArray(reading.missingData) && reading.missingData.length) {
      lines.push('', '### Brechas o datos no presentes en el corte', ...reading.missingData.slice(0, 5).map(gap => `- ${cleanInline(gap, 300)}`));
    }
  }

  if (summary) lines.push('', '## Resumen ejecutivo', '', summary);
  if (metrics.length) {
    lines.push(
      '',
      '## Métricas clave del corte',
      ...metrics.map(item => `- ${cleanInline(item.label, 120)}: ${cleanInline(item.value, 100)}${item.change ? ` (${cleanInline(item.change, 80)})` : ''}`),
    );
  }
  if (signals.length) {
    lines.push(
      '',
      '## Señales del panorama',
      ...signals.map(item => `- ${cleanInline(item.label, 120)}: ${cleanInline(item.value, 100)}${item.change ? ` (${cleanInline(item.change, 80)})` : ''}`),
    );
  }
  if (tables.length) {
    const formattedTables = tables.map(formatMarkdownTable).filter(Boolean);
    if (formattedTables.length) lines.push('', '## Tablas del informe', '', formattedTables.join('\n\n'));
  }
  if (takeaways.length) {
    lines.push('', '## Conclusiones clave', ...takeaways.map(item => `- ${cleanInline(item, 320)}`));
  }
  if (watchlist.length) {
    lines.push('', '## Puntos de vigilancia y riesgos', ...watchlist.map(item => `- ${cleanInline(item, 320)}`));
  }
  if (sections.length) {
    lines.push(
      '',
      '## Secciones del informe',
      ...sections.map(sec => `### ${cleanInline(sec.heading, 140)}\n${cleanInline(sec.text, 1200)}`).filter(Boolean),
    );
  }
  if (sources.length) {
    lines.push('', '## Fuentes citadas en el corte', ...sources.map(src => `- ${cleanInline(src, 180)}`));
  }

  const markdown = lines.filter(line => line !== undefined).join('\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, 14_000);

  let prompt;
  if (cleanQuestion) {
    prompt = `Con base en el informe adjunto "${title}" (${areaLabel}), responde y profundiza: ${cleanQuestion}\n\nContrasta con datos actualizados cuando haga falta, explica las implicaciones prácticas y genera una tabla o gráfica comparativa.`;
  } else if (Array.isArray(reading?.missingData) && reading.missingData.length) {
    const gaps = reading.missingData.slice(0, 2).map(gap => cleanInline(gap, 140)).join('; ');
    prompt = `Profundiza el informe adjunto "${title}" (${areaLabel}). Investiga con datos actualizados las brechas detectadas (${gaps}), evalúa escenarios e incluye una tabla o gráfica comparativa.`;
  } else {
    prompt = `Analiza en profundidad el informe adjunto "${title}" (${areaLabel}), contrasta sus cifras principales con el contexto reciente de mercado, identifica riesgos e implicaciones y genera una tabla o gráfica comparativa.`;
  }

  return {
    version: 1,
    title,
    area: resolvedArea,
    reportKey: cleanInline(source.key || digest?.key || '', 120),
    analysisPeriod: rawPeriod,
    cutLabel: cut,
    accountEmail: cleanInline(accountEmail, 240).toLowerCase(),
    fileName: slugifyReportFilename(title),
    markdown,
    prompt,
    createdAt: Date.now(),
  };
}

/**
 * Packages a VALL-Proteínas forecast, import-parity, or sanitary/trade NLP
 * snapshot into a structured handoff payload for interactive analysis in `/orion`.
 */
export function buildMarranasOrionHandoff({
  kind = 'overview',
  row = null,
  horizon = null,
  simulation = null,
  data = null,
  accountEmail = '',
} = {}) {
  const version = cleanInline(data?.version || 'ORION ML', 60);
  const cut = cleanInline(data?.generatedAt ? String(data.generatedAt).slice(0, 16).replace('T', ' ') : '', 80);
  let title = 'VALL-Proteínas · Inteligencia de proteínas';
  let prompt = 'Con tus modelos ML integrados y el resumen adjunto, dame un diagnóstico ejecutivo de cerdo, res, pollo y huevo en México y el mundo, destacando probabilidades direccionales, factores SHAP dominantes, paridad de importación MXN/kg y riesgos sanitarios NLP.';
  const lines = [
    `# ${title} (${version})`,
    '',
    `- **Motor:** VALL-Proteínas, modelo ML especializado integrado en ORION`,
    cut ? `- **Corte entrenado:** ${cut}` : '',
    data?.stats ? `- **Cobertura:** ${data.stats.activeModels || 0} modelos activos · Exactitud Walk-Forward ${data.stats.avgWalkForwardDirectionalAccuracyPct ?? '—'}% · Brier ${data.stats.avgBrierScore ?? '—'}` : '',
  ];

  if (kind === 'simulator' && row && horizon && simulation?.scenarios) {
    const sc = simulation.scenarios;
    const amount=(value,digits=2)=>Number.isFinite(value)?value.toFixed(digits):'No calculado';
    title = `ORION ML · Simulación de Margen (${cleanInline(row.label, 70)})`;
    lines.push(
      '',
      `## Escenario simulado en planta (${cleanInline(horizon.horizonLabel || horizon.code, 40)})`,
      `- **Mercado de referencia:** ${cleanInline(row.label, 140)} (${cleanInline(row.regionLabel || row.region, 40)})`,
      `- **Parámetros supuestos del lote:** Volumen ${simulation.volumeKg} kg, Flete ${simulation.freightPerUnit} ${sc.currency}/kg, Merma ${simulation.shrinkagePct}%, Precio objetivo de venta ${amount(simulation.salePrice)} ${sc.currency}/kg`,
      `- **Supuestos cambiarios y financieros:** ${cleanInline(simulation.fxLabel || 'USD/MXN', 16)} efectivo ${amount(simulation.fxEffective ?? simulation.usdMxn)}, tasa anual ${amount(simulation.annualFinancingPct)}%, plazo ${simulation.inventoryDays} días. No son cotizaciones actuales.`,
      `- **Presentación original:** ${cleanInline(row.unit,40)} · ${cleanInline(row.basis || row.priceBasis,180)}. Convertir la moneda y el peso no transforma vivo, canal o corte en productos equivalentes.`,
      `- **Spot actual:** Costo vendible ${amount(sc.spot.costPerSellable)} ${sc.currency}/kg · Margen bruto ${Number.isFinite(sc.spot.grossMarginPct)?amount(sc.spot.grossMarginPct,1)+'%':'No calculado; falta precio de venta'} · Lote ${amount(sc.spot.totalBatchCost,0)} ${sc.currency}`,
      `- **Base ORION ML:** Costo vendible ${amount(sc.base.costPerSellable)} ${sc.currency}/kg · Margen bruto ${Number.isFinite(sc.base.grossMarginPct)?amount(sc.base.grossMarginPct,1)+'%':'No calculado'} · Delta caja ${amount(sc.cashFlowDeltaBase,0)} ${sc.currency}`,
      `- **Estrés alcista P90:** Costo vendible ${amount(sc.stressP90.costPerSellable)} ${sc.currency}/kg · Margen bruto ${Number.isFinite(sc.stressP90.grossMarginPct)?amount(sc.stressP90.grossMarginPct,1)+'%':'No calculado'} · Delta caja ${amount(sc.cashFlowDeltaStress,0)} ${sc.currency}`,
    );
    prompt = `Analiza este escenario simulado de compras y margen para "${cleanInline(row.label, 100)}" (${horizon.horizonLabel || horizon.code}). Evalúa la sensibilidad entre Spot, Base ORION ML y Estrés P90, qué umbral de precio compromete el margen bruto y qué acciones de compra o cobertura conviene revisar.`;
  } else if (kind === 'series' && row && horizon) {
    title = `ORION ML · ${cleanInline(row.label, 90)}`;
    const exp = horizon.explainability;
    lines.push(
      '',
      `## Pronóstico puntual (${cleanInline(horizon.horizonLabel || horizon.code, 40)})`,
      `- **Mercado:** ${cleanInline(row.label, 140)} (${cleanInline(row.regionLabel || row.region, 40)} · ${cleanInline(row.country, 40)})`,
      `- **Último corte:** ${row.lastValue} ${cleanInline(row.unit, 30)} (${cleanInline(row.lastDate, 20)})`,
      `- **Señal ORION ML:** ${horizon.direction} (Prob. Subida ${horizon.probUpPct}% / Baja ${horizon.probDownPct}%, Confianza ${horizon.confidence})`,
      `- **Objetivo:** ${horizon.projectedValue} ${cleanInline(row.unit, 30)} (${horizon.expectedChangePct > 0 ? '+' : ''}${horizon.expectedChangePct}%) · Banda Conformal P80 [${horizon.low80}, ${horizon.high80}]`,
      horizon.validation?.walkForwardDirectionalAccuracyPct != null ? `- **Validación Walk-Forward:** ${horizon.validation.walkForwardDirectionalAccuracyPct}% (Brier ${horizon.validation.brierScore ?? '—'})` : '',
    );
    if (exp?.factors?.length) {
      lines.push('', '## Atribución Causal SHAP', '', cleanInline(exp.narrative, 400), '');
      for (const f of exp.factors) {
        lines.push(`- ${cleanInline(f.label, 80)}: ${f.impactPctPts > 0 ? '+' : ''}${f.impactPctPts} pts (${f.direction})`);
      }
    }
    prompt = `Analiza con tus modelos ML el pronóstico adjunto de "${cleanInline(row.label, 100)}" (${horizon.direction}, Prob. Subida ${horizon.probUpPct}%). Explica por qué pesan esos factores SHAP, qué implicaciones tiene para compras/coberturas y qué señal podría invalidar este escenario.`;
  } else if (kind === 'parity' && data?.importParity?.bySpecies) {
    title = 'ORION ML · Paridad de Importación hacia México (MXN/kg)';
    const fx = data.importParity.fxRates || {};
    lines.push('', `## Tipos de cambio usados`, `- USD/MXN: ${fx.usdMxn ?? '—'} · EUR/MXN: ${fx.eurMxn ?? '—'} · BRL/MXN: ${fx.brlMxn ?? '—'}`, '', '## Comparativa SNIIM México vs Paridad Puesta (MXN/kg)');
    for (const entry of Object.values(data.importParity.bySpecies)) {
      const p = entry.primaryParity;
      if (!p) continue;
      lines.push(`- **${entry.speciesLabel}:** México SNIIM $${entry.mexicoBenchmark.priceMxnKg} MXN/kg vs ${p.originCountry} puesto $${p.landedMxnKg} MXN/kg (diferencial ${p.spreadPct > 0 ? '+' : ''}${p.spreadPct}%, señal ${p.signal}).`);
    }
    prompt = 'Con base en la Paridad de Importación adjunta de ORION ML, analiza dónde hay ventana real de arbitraje o techo de importación en cerdo, res, pollo y huevo para México, y cómo impactaría una depreciación de 5% del tipo de cambio USD/MXN.';
  } else if (kind === 'feed-scenarios' && simulation?.result?.available) {
    const a = simulation.result.assumptions || {};
    title = 'Escenarios de Costo de Ración (Maíz + Soya × FCR)';
    lines.push(
      '',
      '## Supuestos de ración (ingresados por el usuario)',
      `- **Tipo de cambio:** $${a.usdMxn} MXN/USD (choque ${a.fxShockPct > 0 ? '+' : ''}${a.fxShockPct}%)`,
      `- **Maíz:** ${a.cornUsdTon} ${a.cornUnit || 'USD/t'} · participación ${a.cornSharePct}% (choque ${a.cornShockPct > 0 ? '+' : ''}${a.cornShockPct}%)`,
      `- **Pasta de soya:** ${a.soymealUsdTon} ${a.soyUnit || 'USD/t'} · participación ${a.soySharePct}% (choque ${a.soyShockPct > 0 ? '+' : ''}${a.soyShockPct}%)`,
      `- **Resto de la mezcla:** $${a.otherFeedMxnKg} MXN/kg (${simulation.result.otherSharePct}%) · **FCR:** ${a.feedConversionKg} kg/kg`,
      `- **Otros costos:** $${a.operatingCostMxnKg} MXN/kg · **Volumen:** ${Number(a.volumeKg || 0).toLocaleString('es-MX')} kg`,
      '',
      '## Matriz de sensibilidad',
      ...simulation.result.rows.map(
        (r) => `- **${r.label}:** alimento $${r.feedMxnKg.toFixed(2)} MXN/kg · costo $${r.costPerKg.toFixed(2)} MXN/kg (${r.deltaPerKg >= 0 ? '+' : ''}$${r.deltaPerKg.toFixed(2)}/kg; lote ${r.deltaTotal >= 0 ? '+' : ''}$${Math.round(r.deltaTotal).toLocaleString('es-MX')} MXN)`
      ),
    );
    prompt = 'Con base en el escenario adjunto de costo de ración (maíz, pasta de soya, FCR y tipo de cambio), evalúa cuál es el principal riesgo de margen y qué estrategia de compras o cobertura conviene priorizar.';
  } else if (kind === 'nlp' && data?.nlpEvents?.bySpecies) {
    title = 'ORION ML · Radar NLP Sanitario y Comercial';
    lines.push('', `## Índices de Riesgo NLP (${data.nlpEvents.stats?.relevantEventsDetected || 0} eventos en ${data.nlpEvents.windowDays || 35} días)`);
    for (const [sp, ev] of Object.entries(data.nlpEvents.bySpecies)) {
      lines.push(`- **${sp.toUpperCase()}:** Riesgo ${ev.riskScore}/100 (${ev.riskLevel}) · Sesgo ${ev.bias} · ${cleanInline(ev.dominantType || 'eventos activos', 100)} (${ev.eventCount} noticias)`);
    }
    if (Array.isArray(data.nlpEvents.topEvents) && data.nlpEvents.topEvents.length) {
      lines.push('', '## Titulares recientes verificados');
      for (const h of data.nlpEvents.topEvents.slice(0, 6)) {
        lines.push(`- [${cleanInline(h.publishedAt?.slice(0, 10), 16)} · ${cleanInline(h.source, 40)}] (${h.priceImpact}) ${cleanInline(h.title, 180)}`);
      }
    }
    prompt = 'Evalúa el Radar NLP de eventos sanitarios y comerciales adjunto (H5N1, PPA, gusano barrenador, aranceles): ¿qué especie tiene mayor riesgo de choque de oferta en las próximas 4 semanas y qué medidas preventivas de abasto conviene tomar?';
  } else if (data?.summary?.bySpecies) {
    lines.push('', '## Consenso Global por Especie');
    for (const sum of Object.values(data.summary.bySpecies)) {
      lines.push(`- **${sum.label}:** ${sum.consensusDirection} (Subida ${sum.avgProbUpPct}% / Baja ${sum.avgProbDownPct}% · WF ${sum.avgDirectionalAccuracyPct}% · ${sum.seriesCount} mercados)`);
    }
  }

  lines[0] = `# ${title} (${version})`;
  return {
    version: 1,
    title,
    area: 'markets',
    reportKey: kind === 'feed-scenarios' ? 'feed_cost_scenarios' : 'marranas_ml',
    analysisPeriod: 'daily',
    cutLabel: cut,
    accountEmail: cleanInline(accountEmail, 240).toLowerCase(),
    fileName: slugifyReportFilename(title, 'orion-ml-contexto'),
    markdown: lines.filter(Boolean).join('\n').slice(0, 12_000),
    prompt,
    createdAt: Date.now(),
  };
}

export const buildProteinOrionHandoff = buildMarranasOrionHandoff;

function normalizeCreatedAt(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const asNumber = Number(value);
    if (Number.isFinite(asNumber)) return asNumber;
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return Date.now();
}

/**
 * Writes the serialized report handoff to sessionStorage for consumption by `/orion`.
 */
export function writeOrionReportHandoff(handoff, storage = safeSessionStorage()) {
  if (!storage || !handoff || typeof handoff !== 'object') return false;
  const version = handoff.version ?? 1;
  const prompt = typeof handoff.prompt === 'string' ? handoff.prompt.trim() : '';
  const rawMarkdown = typeof handoff.markdown === 'string' ? handoff.markdown.trim() : '';
  const title = cleanInline(handoff.title || '', 180);
  const markdown = rawMarkdown || (title && prompt ? `# ${title}\n\n${prompt}` : prompt);
  if (version !== 1 || !markdown || !prompt) return false;
  try {
    storage.setItem(ORION_REPORT_HANDOFF_KEY, JSON.stringify({
      ...handoff,
      version: 1,
      title: title || handoff.title || 'Análisis enviado a ORION',
      markdown: markdown.slice(0, 12_000),
      prompt,
      accountEmail: cleanInline(handoff.accountEmail || '', 240).toLowerCase(),
      createdAt: normalizeCreatedAt(handoff.createdAt),
    }));
    return true;
  } catch {
    return false;
  }
}

/**
 * Reads and clears the pending report handoff once, verifying freshness and account scope.
 */
export function consumeOrionReportHandoff(storage = safeSessionStorage(), { owner = '', maxAgeMs = 15 * 60 * 1000 } = {}) {
  if (!storage) return null;
  let raw = null;
  try {
    raw = storage.getItem(ORION_REPORT_HANDOFF_KEY);
    storage.removeItem(ORION_REPORT_HANDOFF_KEY);
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || parsed.version !== 1) return null;
    if (typeof parsed.markdown !== 'string' || !parsed.markdown.trim()) return null;
    if (typeof parsed.prompt !== 'string' || !parsed.prompt.trim()) return null;
    const createdAt = typeof parsed.createdAt === 'string' && !Number.isFinite(Number(parsed.createdAt))
      ? Date.parse(parsed.createdAt)
      : Number(parsed.createdAt || 0);
    const age = Date.now() - createdAt;
    if (!Number.isFinite(age) || age < -60_000 || age > maxAgeMs) return null;
    const expectedOwner = cleanInline(owner, 240).toLowerCase();
    const handoffOwner = cleanInline(parsed.accountEmail, 240).toLowerCase();
    if (handoffOwner && expectedOwner && handoffOwner !== expectedOwner) return null;
    return parsed;
  } catch {
    return null;
  }
}
