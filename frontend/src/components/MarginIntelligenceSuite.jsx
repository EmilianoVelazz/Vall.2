import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext.jsx';
import { writeOrionReportHandoff } from '../lib/orionHandoff.js';
import { fetchJsonSWR, peekCachedJson } from '../lib/clientSWR.js';
import {
  DEFAULT_MARGIN_THRESHOLDS,
  countActiveThresholds,
  evaluateMarginThresholds,
  readMarginThresholds,
  writeMarginThresholds,
  syncMarginThresholdsToProfile,
} from '../lib/marginThresholdAlerts.js';
import './MarginIntelligenceSuite.css';

const fmtMoney = (v, d = 2) => (
  Number.isFinite(Number(v))
    ? Number(v).toLocaleString('es-MX', { minimumFractionDigits: d, maximumFractionDigits: d })
    : '—'
);

const fmtSigned = (v) => {
  if (!Number.isFinite(Number(v))) return '—';
  const n = Number(v);
  return `${n >= 0 ? '+' : ''}$${fmtMoney(n, 2)}`;
};

function stanceTone(stance) {
  if (stance === 'COMPRAR_OPORTUNIDAD') return 'buy';
  if (stance === 'COTIZAR_IMPORTACION') return 'warn';
  if (stance === 'CUBRIR_RIESGO') return 'risk';
  return 'neutral';
}

function BacktestChart({ curve }) {
  const geom = useMemo(() => {
    if (!Array.isArray(curve) || curve.length < 3) return null;
    const W = 680;
    const H = 148;
    const padX = 14;
    const padY = 14;
    const allPrices = curve.flatMap((c) => [c.spotPrice, c.guidedPrice]).filter(Number.isFinite);
    const minP = Math.min(...allPrices);
    const maxP = Math.max(...allPrices);
    const span = Math.max(0.5, maxP - minP);
    const xAt = (i) => padX + (i / (curve.length - 1)) * (W - padX * 2);
    const yAt = (v) => H - padY - ((v - minP) / span) * (H - padY * 2);
    const spotPts = curve.map((c, i) => `${xAt(i).toFixed(1)},${yAt(c.spotPrice).toFixed(1)}`).join(' ');
    const guidedPts = curve.map((c, i) => `${xAt(i).toFixed(1)},${yAt(c.guidedPrice).toFixed(1)}`).join(' ');
    const triggers = curve
      .map((c, i) => (c.triggered ? { x: xAt(i), y: yAt(c.guidedPrice), date: c.date, price: c.guidedPrice } : null))
      .filter(Boolean);
    return { W, H, spotPts, guidedPts, triggers, minP, maxP };
  }, [curve]);

  if (!geom) return null;

  return (
    <svg className="mis-bt-svg" viewBox={`0 0 ${geom.W} ${geom.H}`} preserveAspectRatio="none" role="img" aria-label="Comparativa histórica precio spot versus compra guiada VALLNews">
      <line x1="14" y1="14" x2={geom.W - 14} y2="14" stroke="rgba(148,196,234,0.14)" strokeDasharray="3 4" />
      <line x1="14" y1={geom.H / 2} x2={geom.W - 14} y2={geom.H / 2} stroke="rgba(148,196,234,0.12)" strokeDasharray="3 4" />
      <line x1="14" y1={geom.H - 14} x2={geom.W - 14} y2={geom.H - 14} stroke="rgba(148,196,234,0.14)" strokeDasharray="3 4" />
      <polyline fill="none" stroke="#94a3b8" strokeWidth="1.7" strokeDasharray="5 4" points={geom.spotPts} vectorEffect="non-scaling-stroke" />
      <polyline fill="none" stroke="#34d399" strokeWidth="2.3" points={geom.guidedPts} vectorEffect="non-scaling-stroke" />
      {geom.triggers.map((t) => (
        <circle key={t.date} cx={t.x} cy={t.y} r="3.6" fill="#fbbf24" stroke="#0b1826" strokeWidth="1.2">
          <title>{`Cobertura activada ${t.date}: $${fmtMoney(t.price)} MXN/kg`}</title>
        </circle>
      ))}
    </svg>
  );
}

const PLANT_PROFILE_PREFIX = 'vallnews:plant-profile:';

function readPlantProfile(email) {
  try {
    const raw = window.localStorage.getItem(`${PLANT_PROFILE_PREFIX}${email || 'default'}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

const VALID_BT_SPECIES = new Set(['cerdo', 'res', 'pollo', 'huevo']);

function sanitizePlantProfile(parsed) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const vol = Number(parsed.volumeTons);
  const basis = Number(parsed.basisUsd);
  const tiie = parsed.tiiePct == null || parsed.tiiePct === '' ? null : Number(parsed.tiiePct);
  return {
    volumeTons: Number.isFinite(vol) ? Math.min(50000, Math.max(1, Math.round(vol))) : 50,
    basisUsd: Number.isFinite(basis) ? Math.min(250, Math.max(0, Math.round(basis))) : 38,
    tiiePct: tiie != null && Number.isFinite(tiie) ? Math.min(40, Math.max(0, Number(tiie.toFixed(2)))) : null,
    selectedBtSpecies: VALID_BT_SPECIES.has(parsed.selectedBtSpecies) ? parsed.selectedBtSpecies : 'res',
  };
}

export default function MarginIntelligenceSuite() {
  const navigate = useNavigate();
  const { user } = useAuth() || {};
  const accountEmail = typeof user === 'string' ? user : (user?.email || '');
  const initialProfile = useMemo(() => sanitizePlantProfile(readPlantProfile(accountEmail)), [accountEmail]);
  const [volumeTons, setVolumeTons] = useState(() => initialProfile?.volumeTons ?? 50);
  const [basisUsd, setBasisUsd] = useState(() => initialProfile?.basisUsd ?? 38);
  const [tiiePct, setTiiePct] = useState(() => initialProfile?.tiiePct ?? null);
  const [selectedBtSpecies, setSelectedBtSpecies] = useState(() => initialProfile?.selectedBtSpecies || 'res');
  const [hydratedAccount, setHydratedAccount] = useState(accountEmail);
  const [thresholds, setThresholds] = useState(() => readMarginThresholds(accountEmail));
  const [showAlertsPanel, setShowAlertsPanel] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const nextProfile = sanitizePlantProfile(readPlantProfile(accountEmail));
    setVolumeTons(nextProfile?.volumeTons ?? 50);
    setBasisUsd(nextProfile?.basisUsd ?? 38);
    setTiiePct(nextProfile?.tiiePct ?? null);
    setSelectedBtSpecies(nextProfile?.selectedBtSpecies || 'res');
    setThresholds(readMarginThresholds(accountEmail));
    setHydratedAccount(accountEmail);
    if (!accountEmail) return undefined;
    const ctrl = new AbortController();
    fetchJsonSWR('/api/profile', { ttlMs: 60_000, credentials: 'include', signal: ctrl.signal })
      .then((json) => {
        if (ctrl.signal.aborted) return;
        const remote = json?.profile?.preferences?.marginThresholds;
        if (!remote || typeof remote !== 'object') return;
        const merged = writeMarginThresholds(accountEmail, remote);
        setThresholds(merged);
      })
      .catch(() => {});
    return () => ctrl.abort();
  }, [accountEmail]);

  useEffect(() => {
    if (hydratedAccount !== accountEmail) return;
    try {
      window.localStorage.setItem(
        `${PLANT_PROFILE_PREFIX}${accountEmail || 'default'}`,
        JSON.stringify({ volumeTons, basisUsd, tiiePct, selectedBtSpecies }),
      );
    } catch { /* ignore quota errors */ }
  }, [hydratedAccount, accountEmail, volumeTons, basisUsd, tiiePct, selectedBtSpecies]);

  const queryUrl = tiiePct != null
    ? `/api/livestock-margins?basis=${basisUsd}&tiie=${tiiePct}`
    : `/api/livestock-margins?basis=${basisUsd}`;
  const cachedInitial = peekCachedJson(queryUrl);
  const [report, setReport] = useState(() => (cachedInitial?.available ? cachedInitial : null));
  const [loading, setLoading] = useState(() => !cachedInitial?.available);

  useEffect(() => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => {
      fetchJsonSWR(queryUrl, { ttlMs: 60_000, credentials: 'include', signal: ctrl.signal })
        .then((json) => {
          if (!ctrl.signal.aborted && json?.available) setReport(json);
        })
        .catch(() => {})
        .finally(() => {
          if (!ctrl.signal.aborted) setLoading(false);
        });
    }, 180);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [queryUrl]);

  const speciesList = useMemo(() => (Array.isArray(report?.species) ? report.species : []), [report]);
  const activeThresholdCount = useMemo(() => countActiveThresholds(thresholds), [thresholds]);
  const triggeredAlerts = useMemo(() => evaluateMarginThresholds(report, thresholds), [report, thresholds]);

  const updateSpeciesThreshold = (speciesKey, rawVal) => {
    const next = writeMarginThresholds(accountEmail, {
      ...thresholds,
      speciesMinMargin: {
        ...thresholds.speciesMinMargin,
        [speciesKey]: rawVal === '' ? null : Number(rawVal),
      },
    });
    setThresholds(next);
    if (accountEmail) syncMarginThresholdsToProfile(next);
  };

  const updateGrainThreshold = (field, rawVal) => {
    const next = writeMarginThresholds(accountEmail, {
      ...thresholds,
      [field]: rawVal === '' ? null : Number(rawVal),
    });
    setThresholds(next);
    if (accountEmail) syncMarginThresholdsToProfile(next);
  };

  const clearThresholds = () => {
    const next = writeMarginThresholds(accountEmail, DEFAULT_MARGIN_THRESHOLDS);
    setThresholds(next);
    if (accountEmail) syncMarginThresholdsToProfile(next);
  };

  const activeBtEntry = useMemo(() => (
    speciesList.find((s) => s.species === selectedBtSpecies && s.backtest)
    || speciesList.find((s) => s.backtest)
    || null
  ), [speciesList, selectedBtSpecies]);

  if (loading && !report) {
    return (
      <section className="mis-suite" aria-label="Suite de Inteligencia de Márgenes y Backtesting">
        <div className="mis-head">
          <div>
            <span className="mis-kicker"><i className="fas fa-chart-pie" /> VALL DECISION INTELLIGENCE</span>
            <h2>Cargando inteligencia de márgenes, atribución y backtesting…</h2>
          </div>
        </div>
      </section>
    );
  }

  if (!report?.available || !speciesList.length) return null;

  const inputs = report.inputs || {};
  const effectiveTiie = tiiePct != null ? tiiePct : (Number.isFinite(inputs.annualFinancingRatePct) ? inputs.annualFinancingRatePct : 6.42);
  const volumeKgMonth = volumeTons * 1000;
  const bt = activeBtEntry?.backtest || null;
  const annualVolumeSavingsMxn = bt ? bt.savingsMxnKg * volumeKgMonth * 12 : null;

  const resetToBanxicoDefaults = () => {
    setVolumeTons(50);
    setBasisUsd(38);
    setTiiePct(null);
    setSelectedBtSpecies('res');
  };

  const openSpeciesInOrion = (sp) => {
    const prompt = [
      `Analiza el margen neto actual de ${sp.label} en México con estos datos verificados de VALLNews:`,
      `- Precio físico SNIIM: $${fmtMoney(sp.mexicoPriceMxnKg)} MXN/kg (${sp.plazasCount} plazas, corte ${sp.observedAt || 'vigente'})`,
      `- Ración (${sp.feedFormula}): $${fmtMoney(sp.balancedFeedMxnKg)} MXN/kg · Costo alimento: $${fmtMoney(sp.feedCostPerKgMeatMxn)} MXN/kg carne`,
      `- Base física/flete: +$${basisUsd} USD/t · TIIE ref.: ${effectiveTiie.toFixed(2)}% (${sp.cycleMonths}m) · Costo financiero: $${fmtMoney(sp.financingCostPerKgMeatMxn)} MXN/kg`,
      `- Margen neto estimado: $${fmtMoney(sp.netMarginAfterFinancingMxnKg)} MXN/kg (${sp.netMarginAfterFinancingPct}%) para un volumen de ${volumeTons} t/mes`,
      sp.attribution ? `- Atribución 30d: ${sp.attribution.summary}` : null,
      sp.backtest ? `- Backtest ${sp.backtest.weeksEvaluated}s: spot $${fmtMoney(sp.backtest.spotAvgMxnKg)} vs guiado $${fmtMoney(sp.backtest.guidedAvgMxnKg)} MXN/kg (${fmtSigned(sp.backtest.savingsMxnKg)}/kg)` : null,
      'Dame recomendaciones accionables de compra y cobertura para los próximos 30 días.',
    ].filter(Boolean).join('\n');
    writeOrionReportHandoff({
      accountEmail,
      source: 'margin-intelligence-suite',
      title: `Margen Neto y Cobertura · ${sp.label}`,
      prompt,
      createdAt: new Date().toISOString(),
    });
    navigate('/orion');
  };

  const handleExportCsv = () => {
    const header = [
      'Especie', 'Volumen_t_mes', 'Base_USD_t', 'TIIE_Pct',
      'Precio_MX_MXN_kg', 'Racion_MXN_kg', 'Costo_Alimento_MXN_kg',
      'Costo_Financiero_TIIE_MXN_kg', 'Margen_Bruto_MXN_kg', 'Margen_Neto_MXN_kg',
      'Margen_Neto_Pct', 'Percentil_52s', 'Atribucion_30d_Precio_MX',
      'Atribucion_30d_Granos', 'Atribucion_30d_FX', 'Backtest_Spot_MXN_kg',
      'Backtest_Guiado_MXN_kg', 'Backtest_Ventaja_MXN_kg',
      'Estres_FX10_Granos15_MXN_kg', 'Impacto_Mensual_Estres_MXN',
      'Favorable_GranosMenos10_MXN_kg', 'Ahorro_Mensual_Favorable_MXN',
    ];
    const rows = speciesList.map((s) => {
      const price = Number(s.mexicoPriceMxnKg);
      const feed = Number(s.feedCostPerKgMeatMxn);
      const fin = Number(s.financingCostPerKgMeatMxn) || 0;
      const baseNet = Number(s.netMarginAfterFinancingMxnKg);
      const validStress = Number.isFinite(price) && Number.isFinite(feed) && Number.isFinite(baseNet);
      const stressNet = validStress ? Number((price - (feed * 1.265) - fin).toFixed(2)) : '';
      const stressDelta = validStress ? Math.round((stressNet - baseNet) * volumeKgMonth) : '';
      const favNet = validStress ? Number((price - (feed * 0.90) - fin).toFixed(2)) : '';
      const favDelta = validStress ? Math.round(Math.max(0, (favNet - baseNet) * volumeKgMonth)) : '';
      return [
        `"${s.label}"`,
        volumeTons,
        basisUsd,
        effectiveTiie.toFixed(2),
        s.mexicoPriceMxnKg ?? '',
        s.balancedFeedMxnKg ?? '',
        s.feedCostPerKgMeatMxn ?? '',
        s.financingCostPerKgMeatMxn ?? '',
        s.grossMarginOverFeedMxnKg ?? '',
        s.netMarginAfterFinancingMxnKg ?? '',
        s.netMarginAfterFinancingPct ?? '',
        s.range52w?.percentile52w ?? '',
        s.attribution?.mxPriceEffectMxnKg ?? '',
        s.attribution?.grainEffectMxnKg ?? '',
        s.attribution?.fxEffectMxnKg ?? '',
        s.backtest?.spotAvgMxnKg ?? '',
        s.backtest?.guidedAvgMxnKg ?? '',
        s.backtest?.savingsMxnKg ?? '',
        stressNet,
        stressDelta,
        favNet,
        favDelta,
      ].join(',');
    });
    const csv = `\uFEFF${header.join(',')}\n${rows.join('\n')}\n`;
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `vallnews-margenes-backtest-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleCopySummary = async () => {
    const lines = [
      `VALLNews · Resumen Ejecutivo de Márgenes Netos (${new Date().toISOString().slice(0, 10)})`,
      `Insumos: Maíz $${fmtMoney(inputs.cornUsdTon)} USD/t · Pasta Soya $${fmtMoney(inputs.soyUsdTon)} USD/t · Base +$${basisUsd} USD/t · USD/MXN ${fmtMoney(inputs.usdMxn, 4)} · TIIE ${effectiveTiie.toFixed(2)}% · Volumen ${volumeTons} t/mes`,
      '',
      ...speciesList.map((s) => {
        const price = Number(s.mexicoPriceMxnKg);
        const feed = Number(s.feedCostPerKgMeatMxn);
        const fin = Number(s.financingCostPerKgMeatMxn) || 0;
        const stressTxt = Number.isFinite(price) && Number.isFinite(feed)
          ? ` | Estrés FX+10%/Gr+15%: $${fmtMoney(price - (feed * 1.265) - fin)}/kg`
          : '';
        return `• ${s.label}: MX $${fmtMoney(s.mexicoPriceMxnKg)}/kg | Neto $${fmtMoney(s.netMarginAfterFinancingMxnKg)}/kg (${s.netMarginAfterFinancingPct}%)${stressTxt} | P${s.range52w?.percentile52w ?? '—'} 52s | ${s.playbook?.label || 'Seguimiento'}`;
      }),
    ];
    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      setCopied(true);
      setTimeout(() => setCopied(false), 2400);
    } catch { /* clipboard unavailable */ }
  };

  return (
    <section className="mis-suite" aria-label="Suite de Inteligencia de Márgenes, Atribución y Backtesting">
      <div className="mis-head">
        <div>
          <span className="mis-kicker">
            <i className="fas fa-scale-balanced" aria-hidden="true" />
            VALL DECISION INTELLIGENCE · MÁRGENES, ATRIBUCIÓN Y BACKTESTING
          </span>
          <h2>Inteligencia de Márgenes Netos y Cobertura Histórica</h2>
          <p>
            Desglose real por kilogramo integrando pasta de soya <b>CBOT ZM=F</b>, maíz <b>ZC=F</b>, base física/flete México,
            financiamiento por ciclo biológico y atribución automática de los últimos 30 días.
          </p>
        </div>
        <div className="mis-head-actions">
          <div className="mis-inputs-meta">
            {inputs.cornUsdTon && <span className="mis-pill">Maíz: <b>${fmtMoney(inputs.cornUsdTon)} USD/t</b></span>}
            {inputs.soyUsdTon && <span className="mis-pill">Pasta Soya: <b>${fmtMoney(inputs.soyUsdTon)} USD/t</b></span>}
            {inputs.usdMxn && <span className="mis-pill">USD/MXN: <b>{fmtMoney(inputs.usdMxn, 4)}</b></span>}
          </div>
          <div className="mis-export-row">
            <button
              type="button"
              className={`mis-action-btn${triggeredAlerts.length ? ' is-alert' : ''}`}
              onClick={() => setShowAlertsPanel((v) => !v)}
              aria-expanded={showAlertsPanel}
            >
              <i className="fas fa-bell" aria-hidden="true" />
              {triggeredAlerts.length
                ? `Alertas (${triggeredAlerts.length} activas)`
                : activeThresholdCount
                  ? `Umbrales (${activeThresholdCount})`
                  : 'Alertas de umbral'}
            </button>
            <button type="button" className="mis-action-btn" onClick={handleExportCsv}>
              <i className="fas fa-file-csv" aria-hidden="true" /> Exportar CSV
            </button>
            <button type="button" className="mis-action-btn" onClick={handleCopySummary}>
              <i className={`fas ${copied ? 'fa-check' : 'fa-copy'}`} aria-hidden="true" /> {copied ? '¡Resumen copiado!' : 'Copiar resumen'}
            </button>
            <button type="button" className="mis-action-btn" onClick={() => window.print()}>
              <i className="fas fa-print" aria-hidden="true" /> Imprimir / PDF
            </button>
          </div>
        </div>
      </div>

      <div className="mis-controls" aria-label="Parámetros operativos interactivos">
        <div className="mis-ctrl">
          <label htmlFor="mis-vol-slider">
            <span>Volumen mensual de planta</span>
            <strong>{volumeTons} t / mes</strong>
          </label>
          <input
            id="mis-vol-slider"
            type="range"
            min="5"
            max="500"
            step="5"
            value={volumeTons}
            onChange={(e) => setVolumeTons(Number(e.target.value))}
          />
          <small>{volumeKgMonth.toLocaleString('es-MX')} kg mensuales para estimar impacto en pesos</small>
        </div>
        <div className="mis-ctrl">
          <label htmlFor="mis-basis-slider">
            <span>Base física + flete grano (MX)</span>
            <strong>+${basisUsd} USD/t</strong>
          </label>
          <input
            id="mis-basis-slider"
            type="range"
            min="0"
            max="120"
            step="2"
            value={basisUsd}
            onChange={(e) => setBasisUsd(Number(e.target.value))}
          />
          <small>Diferencial puerto/ferrocarril sobre futuros CBOT</small>
        </div>
        <div className="mis-ctrl">
          <label htmlFor="mis-tiie-slider">
            <span>Costo financiero anual ({tiiePct != null ? 'manual' : 'TIIE Banxico'})</span>
            <strong>{effectiveTiie.toFixed(2)}%</strong>
          </label>
          <input
            id="mis-tiie-slider"
            type="range"
            min="0"
            max="20"
            step="0.25"
            value={effectiveTiie}
            onChange={(e) => setTiiePct(Number(e.target.value))}
          />
          <small>
            {inputs.annualFinancingRateSource || 'Banxico SIE'}
            {(tiiePct != null || basisUsd !== 38 || volumeTons !== 50) && (
              <>
                {' · '}
                <button type="button" className="mis-reset-link" onClick={resetToBanxicoDefaults}>
                  Restablecer Banxico
                </button>
              </>
            )}
          </small>
        </div>
      </div>

      {triggeredAlerts.length > 0 && (
        <div className="mis-alerts-banner" role="status" aria-label="Alertas personalizadas disparadas">
          <div className="mis-alerts-banner-head">
            <span><i className="fas fa-triangle-exclamation" aria-hidden="true" /> {triggeredAlerts.length} {triggeredAlerts.length === 1 ? 'umbral de planta superado' : 'umbrales de planta superados'}</span>
            <small>También visibles en tu briefing de Inicio</small>
          </div>
          <div className="mis-alerts-banner-list">
            {triggeredAlerts.map((al) => (
              <div key={al.id} className={`mis-alert-pill sev-${al.severity === 'CRÍTICA' ? 'crit' : 'high'}`}>
                <strong>{al.title}</strong>
                <span>{al.detail}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {showAlertsPanel && (
        <div className="mis-thresholds-panel" aria-label="Configurar umbrales personalizados de planta">
          <div className="mis-thresholds-head">
            <div>
              <strong>Alertas de umbral personalizadas por cuenta</strong>
              <small>Define pisos mínimos de margen neto (MXN/kg) o techos de granos CBOT (USD/t). Se guardan en tu navegador y se reflejan en Inicio.</small>
            </div>
            {activeThresholdCount > 0 && (
              <button type="button" className="mis-reset-link" onClick={clearThresholds}>
                Limpiar umbrales
              </button>
            )}
          </div>
          <div className="mis-thresholds-grid">
            {speciesList.map((sp) => (
              <label key={sp.species} className="mis-th-field">
                <span>Piso margen {sp.label.split(' ')[0]} (MXN/kg)</span>
                <input
                  type="number"
                  min="0"
                  max="500"
                  step="0.5"
                  placeholder={`Actual: ${fmtMoney(sp.netMarginAfterFinancingMxnKg)}`}
                  value={thresholds.speciesMinMargin[sp.species] ?? ''}
                  onChange={(e) => updateSpeciesThreshold(sp.species, e.target.value)}
                />
              </label>
            ))}
            <label className="mis-th-field">
              <span>Techo Maíz CBOT (USD/t)</span>
              <input
                type="number"
                min="0"
                max="1500"
                step="5"
                placeholder={`Actual: ${fmtMoney(inputs.cornUsdTon)}`}
                value={thresholds.maxCornUsdTon ?? ''}
                onChange={(e) => updateGrainThreshold('maxCornUsdTon', e.target.value)}
              />
            </label>
            <label className="mis-th-field">
              <span>Techo Pasta Soya CBOT (USD/t)</span>
              <input
                type="number"
                min="0"
                max="2000"
                step="5"
                placeholder={`Actual: ${fmtMoney(inputs.soyUsdTon)}`}
                value={thresholds.maxSoyUsdTon ?? ''}
                onChange={(e) => updateGrainThreshold('maxSoyUsdTon', e.target.value)}
              />
            </label>
          </div>
        </div>
      )}

      <div className="mis-grid">
        {speciesList.map((sp) => {
          const total = sp.mexicoPriceMxnKg || 1;
          const feedShare = Math.min(100, Math.max(0, ((sp.feedCostPerKgMeatMxn || 0) / total) * 100));
          const finShare = Math.min(100 - feedShare, Math.max(0, ((sp.financingCostPerKgMeatMxn || 0) / total) * 100));
          const netShare = Math.max(0, 100 - feedShare - finShare);
          const monthlyNetMxn = Number.isFinite(sp.netMarginAfterFinancingMxnKg)
            ? sp.netMarginAfterFinancingMxnKg * volumeKgMonth
            : null;
          const pct52 = sp.range52w?.percentile52w ?? 50;
          const attr = sp.attribution;

          return (
            <article className="mis-card" key={sp.species}>
              <div className="mis-card-top">
                <div>
                  <div className="mis-sp-title">
                    <span>{sp.label}</span>
                  </div>
                  <div className="mis-sp-sub">
                    {sp.feedFormula} · Ciclo {sp.cycleMonths}m · {sp.plazasCount} plazas ({sp.observedAt || '—'})
                  </div>
                </div>
                {sp.playbook && (
                  <span className={`mis-stance ${stanceTone(sp.playbook.stance)}`} title={sp.playbook.rationale}>
                    {sp.playbook.label}
                  </span>
                )}
              </div>

              <div className="mis-kpis">
                <div className="mis-kpi">
                  <span>Precio físico MX</span>
                  <strong>${fmtMoney(sp.mexicoPriceMxnKg)}</strong>
                  <small>MXN/kg mediana</small>
                </div>
                <div className="mis-kpi highlight">
                  <span>Margen neto est.</span>
                  <strong>${fmtMoney(sp.netMarginAfterFinancingMxnKg)}</strong>
                  <small>{sp.netMarginAfterFinancingPct ?? '—'}% tras TIIE</small>
                </div>
                <div className="mis-kpi">
                  <span>Margen ({volumeTons}t/mes)</span>
                  <strong>{monthlyNetMxn != null ? `$${Math.round(monthlyNetMxn).toLocaleString('es-MX')}` : '—'}</strong>
                  <small>MXN mensuales</small>
                </div>
              </div>

              <div className="mis-bar-block">
                <div className="mis-bar-label">
                  <span>Estructura por kg (Alimento vs. Margen neto)</span>
                  <span>Ratio {sp.feedToMeatRatio ?? '—'}x</span>
                </div>
                <div className="mis-stack" aria-hidden="true">
                  <span className="mis-seg-feed" style={{ width: `${feedShare}%` }} />
                  <span className="mis-seg-fin" style={{ width: `${finShare}%` }} />
                  <span className="mis-seg-net" style={{ width: `${netShare}%` }} />
                </div>
                <div className="mis-legend">
                  <span><i className="mis-seg-feed" />Alimento ${fmtMoney(sp.feedCostPerKgMeatMxn)}</span>
                  <span><i className="mis-seg-fin" />Financ. ${fmtMoney(sp.financingCostPerKgMeatMxn)}</span>
                  <span><i className="mis-seg-net" />Neto ${fmtMoney(sp.netMarginAfterFinancingMxnKg)}</span>
                </div>
              </div>

              {sp.range52w && (
                <div className="mis-bar-block">
                  <div className="mis-bar-label">
                    <span>Percentil 52 semanas: <b>P{pct52} ({sp.range52w.zone})</b></span>
                    <span>${fmtMoney(sp.range52w.min52w)} – ${fmtMoney(sp.range52w.max52w)}</span>
                  </div>
                  <div className="mis-pct-track" aria-hidden="true">
                    <span className="mis-pct-pin" style={{ left: `${Math.max(4, Math.min(96, pct52))}%` }} />
                  </div>
                </div>
              )}

              {attr && (
                <div className="mis-attr">
                  <div className="mis-attr-chips">
                    <span className={`mis-chip ${attr.mxPriceEffectMxnKg >= 0 ? 'pos' : 'neg'}`}>
                      Precio MX {fmtSigned(attr.mxPriceEffectMxnKg)}
                    </span>
                    <span className={`mis-chip ${attr.grainEffectMxnKg >= 0 ? 'pos' : 'neg'}`}>
                      Granos {fmtSigned(attr.grainEffectMxnKg)}
                    </span>
                    <span className={`mis-chip ${attr.fxEffectMxnKg >= 0 ? 'pos' : 'neg'}`}>
                      USD/MXN {fmtSigned(attr.fxEffectMxnKg)}
                    </span>
                  </div>
                  <p>{attr.summary}</p>
                </div>
              )}

              <div className="mis-card-foot">
                <button type="button" className="mis-orion-btn" onClick={() => openSpeciesInOrion(sp)}>
                  <i className="fas fa-sparkles" aria-hidden="true" /> Profundizar {sp.label.split(' ')[0]} en ORION
                </button>
              </div>
            </article>
          );
        })}
      </div>

      {bt && (
        <div className="mis-backtest">
          <div className="mis-bt-head">
            <div>
              <span className="mis-kicker">
                <i className="fas fa-clock-rotate-left" aria-hidden="true" />
                BACKTESTING CAUSAL DE COMPRAS ({bt.weeksEvaluated} SEMANAS REALES · CERO FUGA FUTURA)
              </span>
              <h3>Compra Spot Semanal vs. Cobertura Oportunista VALLNews ({activeBtEntry.label})</h3>
            </div>
            <div className="mis-bt-tabs" role="tablist" aria-label="Elegir especie para backtesting">
              {speciesList.filter((s) => s.backtest).map((s) => (
                <button
                  key={s.species}
                  type="button"
                  role="tab"
                  aria-selected={activeBtEntry.species === s.species}
                  className={`mis-bt-tab${activeBtEntry.species === s.species ? ' active' : ''}`}
                  onClick={() => setSelectedBtSpecies(s.species)}
                >
                  {s.label.split(' ')[0]}
                </button>
              ))}
            </div>
          </div>

          <div className="mis-bt-kpis">
            <div className="mis-kpi">
              <span>Promedio Spot Semanal</span>
              <strong>${fmtMoney(bt.spotAvgMxnKg)}</strong>
              <small>MXN/kg ({bt.fromDate} → {bt.toDate})</small>
            </div>
            <div className="mis-kpi">
              <span>Promedio Guiado VALLNews</span>
              <strong>${fmtMoney(bt.guidedAvgMxnKg)}</strong>
              <small>{bt.triggeredCoverages} coberturas ({bt.coverageSharePct}% semanas)</small>
            </div>
            <div className={`mis-kpi${bt.savingsMxnKg >= 0 ? ' highlight' : ''}`}>
              <span>Ventaja histórica / kg</span>
              <strong>{fmtSigned(bt.savingsMxnKg)}</strong>
              <small>{bt.savingsPct >= 0 ? '+' : ''}{bt.savingsPct}% vs. spot puro</small>
            </div>
            <div className={`mis-kpi${(annualVolumeSavingsMxn || 0) >= 0 ? ' highlight' : ''}`}>
              <span>Impacto anual ({volumeTons}t/mes)</span>
              <strong>{annualVolumeSavingsMxn != null ? `${annualVolumeSavingsMxn >= 0 ? '+' : ''}$${Math.round(annualVolumeSavingsMxn).toLocaleString('es-MX')}` : '—'}</strong>
              <small>MXN/año (referencia histórica)</small>
            </div>
          </div>

          <div className="mis-bt-chart-wrap">
            <BacktestChart curve={bt.curve} />
            <div className="mis-bt-foot">
              <span>— Línea punteada gris: precio spot semanal · — Línea verde: costo efectivo guiado · ● Puntos ámbar: ventanas de cobertura activadas</span>
              <span>{bt.strategy}. Desempeño histórico no garantiza resultados futuros.</span>
            </div>
          </div>
        </div>
      )}

      <div className="mis-stress" aria-label="Matriz de estrés de márgenes">
        <div className="mis-stress-head">
          <div>
            <span className="mis-kicker">
              <i className="fas fa-bolt" aria-hidden="true" />
              MATRIZ DE ESTRÉS DE PLANTA ({volumeTons} t / mes)
            </span>
            <h3>Resiliencia de margen neto: Actual vs. Estrés (+10% FX / +15% Granos) vs. Favorable (-10% Granos)</h3>
          </div>
          <small>Simulación determinista a precio físico MX constante para dimensionar riesgo de capital de trabajo</small>
        </div>
        <div className="mis-stress-table-wrap">
          <table className="mis-stress-table">
            <thead>
              <tr>
                <th>Especie</th>
                <th>Actual (MXN/kg)</th>
                <th>Estrés FX+10% / Gr+15%</th>
                <th>Impacto mensual estrés</th>
                <th>Favorable Gr-10%</th>
                <th>Ahorro mensual fav.</th>
              </tr>
            </thead>
            <tbody>
              {speciesList.map((sp) => {
                const price = Number(sp.mexicoPriceMxnKg);
                const feed = Number(sp.feedCostPerKgMeatMxn);
                const fin = Number(sp.financingCostPerKgMeatMxn) || 0;
                const baseNet = Number(sp.netMarginAfterFinancingMxnKg);
                if (!Number.isFinite(price) || !Number.isFinite(feed) || !Number.isFinite(baseNet)) return null;
                const stressNet = price - (feed * 1.265) - fin;
                const favNet = price - (feed * 0.90) - fin;
                const stressDeltaMxn = (stressNet - baseNet) * volumeKgMonth;
                const favDeltaMxn = (favNet - baseNet) * volumeKgMonth;
                return (
                  <tr key={`stress-${sp.species}`}>
                    <td><strong>{sp.label}</strong></td>
                    <td className="num">${fmtMoney(baseNet)}</td>
                    <td className={`num ${stressNet <= 0 ? 'is-danger' : stressNet < baseNet * 0.65 ? 'is-warn' : ''}`}>
                      ${fmtMoney(stressNet)}
                    </td>
                    <td className="num is-danger">
                      {`${stressDeltaMxn >= 0 ? '+' : ''}$${Math.round(stressDeltaMxn).toLocaleString('es-MX')}`}
                    </td>
                    <td className="num is-pos">${fmtMoney(favNet)}</td>
                    <td className="num is-pos">
                      {`+$${Math.round(Math.max(0, favDeltaMxn)).toLocaleString('es-MX')}`}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}
