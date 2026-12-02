import { useEffect, useState } from 'react';
import { reportJsonRequest } from '../lib/reportRequest.js';
import './DecisionTools.css';

const FEED_IMPORT_PATTERN = /ma[ií]z\s+(?:amarillo|cbot)|sorgo|harina.*soya|pasta.*soya/i;

export default function MexicoPhysicalGrains() {
  const [state, setState] = useState({ loading: true, rows: [], feedBenchmarks: [], error: '' });

  useEffect(() => {
    const controller = new AbortController();

    reportJsonRequest('/api/market-executive-reports', { signal: controller.signal })
      .then((payload) => {
        const report = payload.data?.find((item) => item.key === 'grains');
        const allGrains = report?.sourceSnapshot?.grains || [];
        const cutoff = Math.min(Date.now(), Date.parse(report?.generatedAt || '') || Date.now());

        const seenMx = new Set();
        const rows = allGrains.filter((item) => {
          const validCountry = ['MX', 'MEX', 'México', 'Mexico'].includes(item.country);
          const isPhysical = /f[ií]sico/i.test(item.exchange || '');
          const validPrice = Number.isFinite(item.value) && item.value > 0;
          const validDate = Date.parse(item.observedAt) <= cutoff;
          const validMeta = Boolean(item.unit && item.source && /^https?:\/\//.test(item.url || ''));
          if (!validCountry || !isPhysical || !validPrice || !validDate || !validMeta) return false;

          const key = [item.ticker, item.label, item.unit].join('|');
          if (seenMx.has(key)) return false;
          seenMx.add(key);
          return true;
        });

        const seenFeed = new Set();
        const feedBenchmarks = allGrains.filter((item) => {
          const isNorthAmericaOrAr =
            ['Estados Unidos', 'USA', 'US', 'Argentina', 'AR'].includes(item.market || item.country) ||
            ['worldbank-grains', 'sagyp-grains', 'yahoo'].includes(item.provider);
          const matchesFeed = FEED_IMPORT_PATTERN.test(item.label || '');
          const validPrice = Number.isFinite(item.value) && item.value > 0;
          const validDate = Date.parse(item.observedAt) <= cutoff;
          if (!isNorthAmericaOrAr || !matchesFeed || !validPrice || !validDate || !item.unit) return false;
          if (['MX', 'MEX', 'México', 'Mexico'].includes(item.country)) return false;

          const key = [item.ticker, item.label, item.unit].join('|');
          if (seenFeed.has(key)) return false;
          seenFeed.add(key);
          return true;
        });

        if (!controller.signal.aborted) {
          setState({ loading: false, rows, feedBenchmarks, error: '' });
        }
      })
      .catch((error) => {
        if (!controller.signal.aborted) {
          setState({ loading: false, rows: [], feedBenchmarks: [], error: error.message });
        }
      });

    return () => controller.abort();
  }, []);

  const renderTable = (items, ariaLabel) => (
    <div className="vn-tool-table" tabIndex={0} role="region" aria-label={ariaLabel}>
      <table>
        <thead>
          <tr>
            <th>Producto / plaza</th>
            <th>Valor</th>
            <th>Unidad</th>
            <th>Periodo</th>
            <th>Presentación y fuente</th>
          </tr>
        </thead>
        <tbody>
          {items.map((item) => (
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
                {item.url && /^https?:\/\//.test(item.url) && (
                  <>
                    <br />
                    <a href={item.url} target="_blank" rel="noreferrer">
                      {item.source}
                    </a>
                  </>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );

  return (
    <section className="vn-decision-tool" aria-labelledby="mx-physical-grains-title">
      <span className="vn-tool-kicker">Abastecimiento de alimento</span>
      <h3 id="mx-physical-grains-title">Granos físicos publicados para México y referencias de ración</h3>
      <p>
        Plazas mayoristas de México (FAO FPMA / SNIIM) separadas de las referencias internacionales de importación para maíz amarillo, sorgo y pasta de soya. Nunca se mezclan unidades ni mercados.
      </p>

      {state.loading ? (
        <p role="status">Consultando referencias físicas…</p>
      ) : state.error ? (
        <p role="status">{state.error}</p>
      ) : (
        <>
          {!state.rows.length ? (
            <p className="vn-tool-notice">
              No hay referencias físicas mexicanas verificables en este corte. Los futuros internacionales y la producción agrícola no sustituyen un precio físico local.
            </p>
          ) : (
            renderTable(state.rows, 'Precios físicos de granos de México')
          )}

          {state.feedBenchmarks.length > 0 && (
            <>
              <h4>Referencias de importación para ración pecuaria (maíz amarillo, sorgo y pasta de soya)</h4>
              {renderTable(state.feedBenchmarks, 'Referencias internacionales de maíz amarillo, sorgo y pasta de soya')}
            </>
          )}
        </>
      )}
    </section>
  );
}
