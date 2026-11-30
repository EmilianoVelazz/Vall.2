import { useEffect, useState } from 'react';
import { reportJsonRequest } from '../lib/reportRequest.js';
import './DecisionTools.css';

const CORN_BU_TO_TON = 0.02540117272; // 1 bushel de maíz (56 lb) = 25.40117 kg
const SHORT_TON_TO_METRIC_TON = 0.90718474; // 1 short ton (2000 lb) = 0.90718474 t

function convertToUsdTon(item) {
  const value = Number(item?.value);
  const unit = String(item?.unit || '').trim();
  if (!Number.isFinite(value) || value <= 0) return null;
  if (/^USD\/(?:t|mt|ton)$/i.test(unit)) return { usdTon: value, conversionNote: 'Unidad original USD/t' };
  if (/^(?:US¢|¢|USc)\/bu$/i.test(unit)) {
    return {
      usdTon: (value / 100) / CORN_BU_TO_TON,
      conversionNote: `Convertido desde ${value.toLocaleString('es-MX', { maximumFractionDigits: 2 })} ${unit} (56 lb/bu)`,
    };
  }
  if (/^USD\/bu$/i.test(unit)) {
    return {
      usdTon: value / CORN_BU_TO_TON,
      conversionNote: `Convertido desde ${value.toLocaleString('es-MX', { maximumFractionDigits: 2 })} ${unit} (56 lb/bu)`,
    };
  }
  if (/^USD\/(?:st|short\s*ton|ton\s*corta)$/i.test(unit)) {
    return {
      usdTon: value / SHORT_TON_TO_METRIC_TON,
      conversionNote: `Convertido desde ${value.toLocaleString('es-MX', { maximumFractionDigits: 2 })} ${unit} (0.9072 t/st)`,
    };
  }
  return null;
}

function classifyForageParity(item) {
  const ticker = String(item?.ticker || '').toUpperCase();
  const label = String(item?.label || '').toLowerCase();
  if (ticker === 'ZC=F' || ticker.startsWith('AR-FOB-10059010120A') || (/ma[ií]z\s*(amarillo|cme|cbot|fob)/i.test(label) && !/blanco/i.test(label))) {
    return { kind: 'corn', roleLabel: 'Maíz amarillo / forrajero (paridad internacional)' };
  }
  if (ticker === 'ZM=F' || ticker.startsWith('AR-FOB-23040010100B') || /(pasta|harina|pellets?)\s+de\s+soya|soybean\s*meal/i.test(label)) {
    return { kind: 'soymeal', roleLabel: 'Pasta / harina de soya (paridad internacional)' };
  }
  return null;
}

export default function MexicoPhysicalGrains({ onSelectReference }) {
  const [state, setState] = useState({ loading: true, rows: [], parityRows: [], error: '' });

  useEffect(() => {
    const controller = new AbortController();

    reportJsonRequest('/api/market-executive-reports', { signal: controller.signal })
      .then((payload) => {
        const report = payload.data?.find((item) => item.key === 'grains');
        const allGrains = report?.sourceSnapshot?.grains || [];
        const cutoffMs = Math.min(Date.now(), Date.parse(report?.generatedAt) || Date.now());
        const seenPhysical = new Set();
        const seenParity = new Set();
        const rows = [];
        const parityRows = [];

        for (const item of allGrains) {
          const validPrice = Number.isFinite(item.value) && item.value > 0;
          const validDate = !item.observedAt || Date.parse(item.observedAt) <= cutoffMs;
          const validMeta = Boolean(item.unit && item.source && /^https?:\/\//.test(item.url || ''));
          if (!validPrice || !validDate || !validMeta) continue;

          const validCountry = ['MX', 'MEX', 'México', 'Mexico'].includes(item.country);
          const isPhysical = /f[ií]sico/i.test(item.exchange || '');
          if (validCountry && isPhysical) {
            const key = [item.ticker, item.label, item.unit].join('|');
            if (!seenPhysical.has(key)) {
              seenPhysical.add(key);
              rows.push(item);
            }
            continue;
          }

          const parity = classifyForageParity(item);
          if (parity) {
            const converted = convertToUsdTon(item);
            if (!converted) continue;
            const key = [item.ticker, item.label].join('|');
            if (!seenParity.has(key)) {
              seenParity.add(key);
              parityRows.push({ ...item, ...parity, ...converted });
            }
          }
        }

        if (!controller.signal.aborted) {
          setState({ loading: false, rows, parityRows: parityRows.slice(0, 6), error: '' });
        }
      })
      .catch((error) => {
        if (!controller.signal.aborted) {
          setState({ loading: false, rows: [], parityRows: [], error: error.message });
        }
      });

    return () => controller.abort();
  }, []);

  const sendToFeedScenarios = (detail) => {
    if (typeof onSelectReference === 'function') {
      onSelectReference(detail);
    }
    window.dispatchEvent(new CustomEvent('vall:feed-scenario-prefill', { detail }));
  };

  return (
    <section className="vn-decision-tool" aria-labelledby="mx-physical-grains-title">
      <span className="vn-tool-kicker">Abastecimiento de alimento</span>
      <h3 id="mx-physical-grains-title">Granos físicos publicados para México y paridad forrajera</h3>
      <p>
        Referencias mayoristas por plaza de la colección de Mercados (FAO FPMA / SNIIM) junto con referencias verificables de paridad internacional (CME / FOB oficial) para maíz amarillo y pasta de soya. Los futuros y FOB no son precios puestos en planta: suma tu base y flete en Escenarios de Ración.
      </p>

      {state.loading ? (
        <p role="status">Consultando referencias físicas y de paridad…</p>
      ) : state.error ? (
        <p role="status">{state.error}</p>
      ) : (
        <>
          {!state.rows.length ? (
            <p className="vn-tool-notice">
              No hay referencias físicas mexicanas verificables en este corte. Los futuros internacionales y la producción agrícola no sustituyen un precio físico local.
            </p>
          ) : (
            <div className="vn-tool-table" tabIndex={0} role="region" aria-label="Precios físicos de granos de México">
              <table>
                <thead>
                  <tr>
                    <th>Producto / plaza (México físico)</th>
                    <th>Valor</th>
                    <th>Unidad</th>
                    <th>Periodo</th>
                    <th>Presentación y fuente</th>
                    <th>Acción</th>
                  </tr>
                </thead>
                <tbody>
                  {state.rows.map((item) => (
                    <tr key={item.ticker + item.label}>
                      <th scope="row">{item.label}</th>
                      <td>{item.value.toLocaleString('es-MX', { maximumFractionDigits: 3 })}</td>
                      <td>{item.unit}</td>
                      <td>
                        {item.cadence === 'monthly' ? item.observedAt.slice(0, 7) : item.observedAt} ·{' '}
                        {item.cadence === 'monthly' ? 'mensual' : item.cadence === 'weekly' ? 'semanal' : 'diaria'}
                      </td>
                      <td>
                        {item.basis}
                        <br />
                        <a href={item.url} target="_blank" rel="noreferrer">
                          {item.source}
                        </a>
                      </td>
                      <td>
                        {/^MXN\/kg$/i.test(item.unit) && (
                          <button
                            type="button"
                            onClick={() =>
                              sendToFeedScenarios({
                                cornUnit: 'MXN/kg',
                                cornUsdTon: String(Number(item.value.toFixed(2))),
                                sourceLabel: `${item.label} (${item.value} ${item.unit})`,
                              })
                            }
                          >
                            Usar en ración
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {state.parityRows.length > 0 && (
            <>
              <p className="vn-tool-notice">
                <strong>Paridad forrajera (Maíz amarillo y Pasta de soya):</strong> FAO FPMA México publica maíz blanco de consumo humano; para ración pecuaria usa estas referencias internacionales convertidas a <strong>USD/t</strong> y ajusta tu base/flete frontera o puerto abajo.
              </p>
              <div className="vn-tool-table" tabIndex={0} role="region" aria-label="Referencias internacionales de paridad forrajera">
                <table>
                  <thead>
                    <tr>
                      <th>Insumo / referencia internacional</th>
                      <th>Equivalente USD/t</th>
                      <th>Cotización original</th>
                      <th>Fecha</th>
                      <th>Alcance y fuente</th>
                      <th>Acción</th>
                    </tr>
                  </thead>
                  <tbody>
                    {state.parityRows.map((item) => (
                      <tr key={item.ticker + item.label}>
                        <th scope="row">
                          {item.label}
                          <br />
                          <small>{item.roleLabel}</small>
                        </th>
                        <td>{item.usdTon.toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} USD/t</td>
                        <td>
                          {item.value.toLocaleString('es-MX', { maximumFractionDigits: 2 })} {item.unit}
                          <br />
                          <small>{item.conversionNote}</small>
                        </td>
                        <td>{item.observedAt}</td>
                        <td>
                          Referencia internacional ({item.exchange || 'FOB / Futuros'}). No incluye base local ni flete a planta.
                          <br />
                          <a href={item.url} target="_blank" rel="noreferrer">
                            {item.source}
                          </a>
                        </td>
                        <td>
                          <button
                            type="button"
                            onClick={() =>
                              sendToFeedScenarios(
                                item.kind === 'corn'
                                  ? {
                                      cornUnit: 'USD/t',
                                      cornUsdTon: String(Number(item.usdTon.toFixed(2))),
                                      sourceLabel: `${item.label} (${item.usdTon.toFixed(2)} USD/t)`,
                                    }
                                  : {
                                      soyUnit: 'USD/t',
                                      soymealUsdTon: String(Number(item.usdTon.toFixed(2))),
                                      sourceLabel: `${item.label} (${item.usdTon.toFixed(2)} USD/t)`,
                                    },
                              )
                            }
                          >
                            Usar en ración
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </>
      )}
    </section>
  );
}
