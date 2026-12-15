import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext.jsx';
import { fetchJsonSWR, peekCachedJson } from '../lib/clientSWR.js';
import { writeOrionReportHandoff } from '../lib/orionHandoff.js';
import { simulateImportParityRow } from '../lib/importParitySimulator.js';
import './ImportParitySimulator.css';

const PARITY_URL = '/api/proteinas/paridad-importacion';

const fmt = (v, d = 2) => (
  Number.isFinite(Number(v))
    ? Number(v).toLocaleString('es-MX', { minimumFractionDigits: d, maximumFractionDigits: d })
    : '—'
);

export default function ImportParitySimulator() {
  const navigate = useNavigate();
  const { user } = useAuth() || {};
  const accountEmail = typeof user === 'string' ? user : (user?.email || '');

  const cached = peekCachedJson(PARITY_URL);
  const [payload, setPayload] = useState(() => (cached?.available ? cached : null));
  const [selectedSpecies, setSelectedSpecies] = useState('cerdo');
  const [usdMxnOverride, setUsdMxnOverride] = useState(null);
  const [tariffPct, setTariffPct] = useState(0);
  const [freightDeltaUsdKg, setFreightDeltaUsdKg] = useState(0);
  const [lotTons, setLotTons] = useState(20);

  useEffect(() => {
    const ctrl = new AbortController();
    fetchJsonSWR(PARITY_URL, { ttlMs: 120_000, credentials: 'include', signal: ctrl.signal })
      .then((json) => {
        if (!ctrl.signal.aborted && json?.available) setPayload(json);
      })
      .catch(() => {});
    return () => ctrl.abort();
  }, []);

  const parity = payload?.importParity || null;
  const speciesEntries = useMemo(() => {
    const bySp = parity?.bySpecies || {};
    return Object.values(bySp).filter((entry) => entry?.mexicoBenchmark?.priceMxnKg && Array.isArray(entry?.origins) && entry.origins.length > 0);
  }, [parity]);

  const activeEntry = useMemo(() => (
    speciesEntries.find((e) => e.species === selectedSpecies) || speciesEntries[0] || null
  ), [speciesEntries, selectedSpecies]);

  const baseUsdMxn = Number(parity?.fxRates?.usdMxn) || 20;
  const effectiveUsdMxn = usdMxnOverride != null ? usdMxnOverride : baseUsdMxn;
  const freightMap = useMemo(
    () => parity?.freightAssumptionsUsdKg || { US: 0.18, BR: 0.34, EU: 0.38 },
    [parity],
  );

  const simulatedRows = useMemo(() => {
    if (!activeEntry) return [];
    return activeEntry.origins
      .map((origin) => simulateImportParityRow({
        origin,
        mexicoPriceMxnKg: activeEntry.mexicoBenchmark.priceMxnKg,
        baseUsdMxn,
        baseFreightUsdKg: freightMap[origin.originType] ?? 0.25,
        usdMxn: effectiveUsdMxn,
        tariffPct,
        freightDeltaUsdKg,
        lotTons,
      }))
      .filter(Boolean);
  }, [activeEntry, baseUsdMxn, freightMap, effectiveUsdMxn, tariffPct, freightDeltaUsdKg, lotTons]);

  if (!parity || !activeEntry || !simulatedRows.length) return null;

  const isModified = usdMxnOverride != null || tariffPct !== 0 || freightDeltaUsdKg !== 0 || lotTons !== 20;
  const resetDefaults = () => {
    setUsdMxnOverride(null);
    setTariffPct(0);
    setFreightDeltaUsdKg(0);
    setLotTons(20);
  };

  const handleExportCsv = () => {
    const header = [
      'Especie', 'Origen', 'Pais', 'Referencia_Origen', 'Unidad',
      'USD_MXN_Sim', 'Arancel_Pct', 'Flete_USD_kg', 'FOB_MXN_kg',
      'Flete_MXN_kg', 'Arancel_MXN_kg', 'Internado_MXN_kg',
      'SNIIM_MX_MXN_kg', 'Spread_MXN_kg', 'Spread_Pct',
      `Impacto_Lote_${lotTons}t_MXN`, 'Veredicto',
    ];
    const rows = simulatedRows.map((r) => [
      `"${activeEntry.speciesLabel}"`,
      `"${r.label}"`,
      `"${r.originCountry}"`,
      r.rawPrice ?? '',
      `"${r.rawUnit || ''}"`,
      effectiveUsdMxn.toFixed(2),
      tariffPct,
      r.freightUsdKg,
      r.fobSimMxnKg,
      r.freightMxnKg,
      r.tariffMxnKg,
      r.landedMxnKg,
      activeEntry.mexicoBenchmark.priceMxnKg,
      r.spreadMxnKg,
      r.spreadPct,
      r.lotImpactMxn,
      r.verdict,
    ].join(','));
    const csv = `\uFEFF${header.join(',')}\n${rows.join('\n')}\n`;
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `vallnews-paridad-importacion-${activeEntry.species}-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const openInOrion = () => {
    const top = simulatedRows[0];
    const lines = [
      `Analiza esta simulación de Paridad de Importación para ${activeEntry.speciesLabel} en México:`,
      `- Referencia Nacional SNIIM: $${fmt(activeEntry.mexicoBenchmark.priceMxnKg)} MXN/kg (${activeEntry.mexicoBenchmark.plazasCount} plazas, corte ${activeEntry.mexicoBenchmark.observedAt})`,
      `- Supuestos simulados: USD/MXN ${effectiveUsdMxn.toFixed(2)} · Arancel ${tariffPct}% · Ajuste flete ${freightDeltaUsdKg >= 0 ? '+' : ''}${freightDeltaUsdKg.toFixed(2)} USD/kg · Lote ${lotTons} t`,
      ...simulatedRows.slice(0, 4).map((r) => (
        `  • ${r.originCountry} (${r.symbol}): Internado $${fmt(r.landedMxnKg)} MXN/kg | Spread ${r.spreadMxnKg >= 0 ? '+' : ''}$${fmt(r.spreadMxnKg)}/kg (${r.spreadPct}%) | Lote ${lotTons}t: ${r.lotImpactMxn >= 0 ? '+' : ''}$${r.lotImpactMxn.toLocaleString('es-MX')} MXN (${r.verdictLabel})`
      )),
      `¿Conviene cotizar importación desde ${top?.originCountry || 'EE. UU.'} o asegurar compra nacional considerando tiempos logísticos y riesgo cambiario?`,
    ].join('\n');
    writeOrionReportHandoff({
      accountEmail,
      source: 'import-parity-simulator',
      title: `Arbitraje de Importación · ${activeEntry.speciesLabel}`,
      prompt: lines,
      createdAt: new Date().toISOString(),
    });
    navigate('/orion');
  };

  return (
    <section className="ips-root" aria-label="Simulador interactivo de Paridad de Importación">
      <div className="ips-head">
        <div>
          <span className="ips-kicker">
            <i className="fas fa-ship" aria-hidden="true" />
            VALL ARBITRAJE INTERNACIONAL · SIMULADOR DE PARIDAD DE IMPORTACIÓN
          </span>
          <h2>¿Conviene Comprar Nacional o Importar? (EE. UU. / Brasil / UE → México)</h2>
          <p>
            Ajusta tipo de cambio, arancel y flete de internación sobre referencias oficiales en vivo
            (USDA AMS, CME, CEPEA Brasil y DG AGRI) frente a la mediana física SNIIM.
          </p>
        </div>
        <div className="ips-head-actions">
          <div className="ips-tabs" role="tablist" aria-label="Seleccionar especie">
            {speciesEntries.map((entry) => (
              <button
                key={entry.species}
                type="button"
                role="tab"
                aria-selected={activeEntry.species === entry.species}
                className={`ips-tab${activeEntry.species === entry.species ? ' active' : ''}`}
                onClick={() => setSelectedSpecies(entry.species)}
              >
                {entry.speciesLabel.split(' ')[0]}
              </button>
            ))}
          </div>
          <div className="ips-btn-row">
            <button type="button" className="ips-btn" onClick={handleExportCsv}>
              <i className="fas fa-file-csv" aria-hidden="true" /> Exportar CSV
            </button>
            <button type="button" className="ips-btn primary" onClick={openInOrion}>
              <i className="fas fa-sparkles" aria-hidden="true" /> Analizar en ORION
            </button>
          </div>
        </div>
      </div>

      <div className="ips-controls">
        <div className="ips-ctrl">
          <label htmlFor="ips-fx">
            <span>Tipo de cambio USD/MXN</span>
            <strong>${effectiveUsdMxn.toFixed(2)}</strong>
          </label>
          <input
            id="ips-fx"
            type="range"
            min="15"
            max="26"
            step="0.1"
            value={effectiveUsdMxn}
            onChange={(e) => setUsdMxnOverride(Number(e.target.value))}
          />
          <small>Mercado base: ${baseUsdMxn.toFixed(2)} ({parity.fxRates?.usdMxnDate || 'vigente'})</small>
        </div>
        <div className="ips-ctrl">
          <label htmlFor="ips-tariff">
            <span>Arancel / cupo simulado</span>
            <strong>{tariffPct}%</strong>
          </label>
          <input
            id="ips-tariff"
            type="range"
            min="0"
            max="25"
            step="1"
            value={tariffPct}
            onChange={(e) => setTariffPct(Number(e.target.value))}
          />
          <small>0% bajo T-MEC/PACIC · simula escenarios arancelarios</small>
        </div>
        <div className="ips-ctrl">
          <label htmlFor="ips-freight">
            <span>Ajuste flete + aduana</span>
            <strong>{freightDeltaUsdKg >= 0 ? '+' : ''}{freightDeltaUsdKg.toFixed(2)} USD/kg</strong>
          </label>
          <input
            id="ips-freight"
            type="range"
            min="-0.15"
            max="0.50"
            step="0.02"
            value={freightDeltaUsdKg}
            onChange={(e) => setFreightDeltaUsdKg(Number(e.target.value))}
          />
          <small>Base ref.: EE.UU. ${freightMap.US} · BR ${freightMap.BR} · UE ${freightMap.EU} USD/kg</small>
        </div>
        <div className="ips-ctrl">
          <label htmlFor="ips-lot">
            <span>Tamaño del lote / tráiler</span>
            <strong>{lotTons} t</strong>
          </label>
          <input
            id="ips-lot"
            type="range"
            min="5"
            max="200"
            step="5"
            value={lotTons}
            onChange={(e) => setLotTons(Number(e.target.value))}
          />
          <small>
            {(lotTons * 1000).toLocaleString('es-MX')} kg (1 tráiler ≈ 20 t)
            {isModified && (
              <>
                {' · '}
                <button type="button" className="ips-reset" onClick={resetDefaults}>Restablecer</button>
              </>
            )}
          </small>
        </div>
      </div>

      <div className="ips-benchmark">
        <span>
          <i className="fas fa-location-dot" aria-hidden="true" />
          <strong>Referencia Nacional SNIIM ({activeEntry.speciesLabel}):</strong> ${fmt(activeEntry.mexicoBenchmark.priceMxnKg)} MXN/kg
        </span>
        <small>
          Rango ${fmt(activeEntry.mexicoBenchmark.minMxnKg)} – ${fmt(activeEntry.mexicoBenchmark.maxMxnKg)} MXN/kg · {activeEntry.mexicoBenchmark.plazasCount} plazas ({activeEntry.mexicoBenchmark.observedAt})
        </small>
      </div>

      <div className="ips-table-wrap">
        <table className="ips-table">
          <thead>
            <tr>
              <th>Origen internacional</th>
              <th>FOB sim.</th>
              <th>Flete</th>
              <th>Arancel</th>
              <th>Internado MXN/kg</th>
              <th>Spread vs. SNIIM</th>
              <th>Impacto lote ({lotTons} t)</th>
              <th>Veredicto</th>
            </tr>
          </thead>
          <tbody>
            {simulatedRows.map((row) => (
              <tr key={row.symbol}>
                <td>
                  <strong>{row.originCountry}</strong>
                  <small>{row.label} ({row.rawPrice} {row.rawUnit} · {row.observedAt})</small>
                </td>
                <td className="num">${fmt(row.fobSimMxnKg)}</td>
                <td className="num">${fmt(row.freightMxnKg)}</td>
                <td className="num">${fmt(row.tariffMxnKg)}</td>
                <td className="num strong">${fmt(row.landedMxnKg)}</td>
                <td className={`num ${row.spreadMxnKg >= 0 ? 'pos' : 'neg'}`}>
                  {row.spreadMxnKg >= 0 ? '+' : ''}${fmt(row.spreadMxnKg)} ({row.spreadPct >= 0 ? '+' : ''}{row.spreadPct}%)
                </td>
                <td className={`num ${row.lotImpactMxn >= 0 ? 'pos' : 'neg'}`}>
                  {row.lotImpactMxn >= 0 ? '+' : ''}${row.lotImpactMxn.toLocaleString('es-MX')}
                </td>
                <td>
                  <span className={`ips-badge is-${row.verdict.toLowerCase()}`}>{row.verdictLabel}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <p className="ips-disclaimer">{parity.disclaimer}</p>
    </section>
  );
}
