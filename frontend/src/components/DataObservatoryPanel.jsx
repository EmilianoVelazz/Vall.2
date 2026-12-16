import { useEffect, useState } from 'react';
import { fetchJsonSWR, peekCachedJson } from '../lib/clientSWR.js';
import './DataObservatoryPanel.css';

const REASON_LABELS = {
  price_baseline_not_beaten: 'No supera baseline de precio',
  insufficient_price_validation: 'Validación de precio insuficiente',
  insufficient_temporal_validation: 'Historia temporal insuficiente',
  directional_baseline_not_beaten: 'No supera baseline direccional',
  probabilities_not_improved: 'Probabilidad sin mejora Brier',
  neutral_probability_not_beaten: 'No supera referencia 50/50',
  invalid_prediction_interval: 'Intervalo P80 sin cobertura',
  stale_observations: 'Observaciones atrasadas',
  target_not_in_future: 'Objetivo ya vencido',
};

const STATUS_LABELS = {
  fresh: 'Al día',
  partial: 'Parcial',
  stale: 'Atrasada',
};

export default function DataObservatoryPanel() {
  const cached = peekCachedJson('/api/data-observatory');
  const [obs, setObs] = useState(() => (cached?.available ? cached : null));

  useEffect(() => {
    const ctrl = new AbortController();
    fetchJsonSWR('/api/data-observatory', { ttlMs: 90_000, credentials: 'include', signal: ctrl.signal })
      .then((json) => {
        if (!ctrl.signal.aborted && json?.available) setObs(json);
      })
      .catch(() => {});
    return () => ctrl.abort();
  }, []);

  if (!obs?.available) return null;

  const { totals = {}, quality = {}, byRegion = [], providers = [], freshnessAlerts = [], abstentionTopReasons = [], worker = null, apiTelemetry = null } = obs;
  const maxRegObs = Math.max(1, ...byRegion.map((r) => r.observations || 0));

  return (
    <section className="dop-panel" aria-label="Observatorio de Calidad y Frescura de Datos">
      <div className="dop-head">
        <div>
          <span className="dop-kicker">
            <i className="fas fa-satellite-dish" aria-hidden="true" />
            VALL DATA OBSERVATORY · TRAZABILIDAD Y FRESCURA EN VIVO
          </span>
          <h2>Observatorio de Cobertura, Fuentes Oficiales y Calidad ML</h2>
          <p>
            Auditoría transparente del corpus real que alimenta los pronósticos y márgenes: volumen de observaciones,
            vigencia de cada proveedor oficial y criterios por los que una serie se abstiene cuando falta evidencia.
          </p>
        </div>
        {obs.modelVersion && (
          <span className="dop-version-pill">
            {obs.modelVersion}{quality.schemaVersion ? ` · contrato v${quality.schemaVersion}` : ''}
          </span>
        )}
      </div>

      <div className="dop-kpis">
        <div className="dop-kpi">
          <span>Observaciones físicas</span>
          <strong>{(totals.totalObservations || 0).toLocaleString('es-MX')}</strong>
          <small>{totals.totalSeries || 0} series oficiales</small>
        </div>
        <div className="dop-kpi">
          <span>Drivers exógenos</span>
          <strong>{(totals.exogenousObservations || 0).toLocaleString('es-MX')}</strong>
          <small>{totals.exogenousDriverCount || 0} series macro/granos/FX</small>
        </div>
        <div className="dop-kpi">
          <span>Cobertura geográfica</span>
          <strong>{totals.countriesCovered || 0} países</strong>
          <small>{totals.mexicoStatesCovered || 0} estados de México</small>
        </div>
        <div className="dop-kpi">
          <span>Modelos publicados</span>
          <strong>{totals.activeModels || 0}</strong>
          <small>{totals.publishedHorizons || 0} horizontes · {totals.abstainedSeries || 0} abstenidas</small>
        </div>
        <div className="dop-kpi">
          <span>Calidad Conformal / MAE</span>
          <strong>{quality.avgConformal80CoveragePct != null ? `P80 ${quality.avgConformal80CoveragePct}%` : '—'}</strong>
          <small>
            MAE +{quality.avgMaeImprovementPct ?? '—'}% · Brier {quality.avgBrierScore ?? '—'}
          </small>
        </div>
      </div>

      <div className="dop-body">
        <div className="dop-box">
          <h3>
            <span>Cobertura por región</span>
            <small>Observaciones y vigencia</small>
          </h3>
          <div className="dop-regions">
            {byRegion.map((reg) => {
              const pctWidth = Math.max(4, Math.round(((reg.observations || 0) / maxRegObs) * 100));
              return (
                <div className="dop-reg-row" key={reg.region}>
                  <div className="dop-reg-top">
                    <b>{reg.label}</b>
                    <span>{(reg.observations || 0).toLocaleString('es-MX')} obs · {reg.seriesCount} series</span>
                  </div>
                  <div className="dop-reg-bar" aria-hidden="true">
                    <div className="dop-reg-fill" style={{ width: `${pctWidth}%` }} />
                  </div>
                  <div className="dop-reg-sub">
                    <span>{reg.freshSeries} al día · {reg.activeModels} con pronóstico activo</span>
                    <span>Corte: {reg.latestDate || '—'}</span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        <div className="dop-box">
          <h3>
            <span>Semáforo de fuentes oficiales</span>
            <small>
              {providers.length} proveedores auditados
              {quality.freshnessScorePct != null ? ` · ${quality.freshnessScorePct}% al día` : ''}
            </small>
          </h3>
          <div className="dop-table-wrap">
            <table className="dop-table">
              <thead>
                <tr>
                  <th>Fuente oficial</th>
                  <th>Estado</th>
                  <th>Último dato</th>
                  <th>Series</th>
                  <th>Observaciones</th>
                </tr>
              </thead>
              <tbody>
                {providers.map((p) => (
                  <tr key={p.id}>
                    <td>{p.name}</td>
                    <td>
                      <span className={`dop-status ${p.status}`}>
                        {STATUS_LABELS[p.status] || p.status}
                        {p.ageDays != null ? ` · ${p.ageDays}d` : ''}
                      </span>
                    </td>
                    <td>{p.latestDate || '—'}</td>
                    <td>{p.freshSeries}/{p.seriesCount}</td>
                    <td>{(p.observations || 0).toLocaleString('es-MX')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {(worker || apiTelemetry) && (
        <div className="dop-ops-strip" aria-label="Salud operativa de API y Worker">
          {worker && (
            <span className={`dop-status ${worker.status === 'running' ? 'fresh' : 'partial'}`}>
              Worker: {worker.status === 'running' ? `Activo · ${worker.rssMb ?? '—'} MB` : 'Modo integrado'}
            </span>
          )}
          {apiTelemetry && (
            <>
              <span className="dop-reason">
                API: {(apiTelemetry.totalRequests || 0).toLocaleString('es-MX')} reqs · errores 5xx: {apiTelemetry.serverErrorRatePct ?? 0}%
              </span>
              {(apiTelemetry.topRoutes || []).slice(0, 3).map((r) => (
                <span className="dop-reason" key={r.route}>
                  {r.route.replace(/^GET\s+/, '')}: p50 {r.p50Ms}ms / p95 {r.p95Ms}ms
                </span>
              ))}
            </>
          )}
        </div>
      )}

      {freshnessAlerts.length > 0 && (
        <div className="dop-abstention" aria-label="Alertas de frescura de fuentes">
          <span>Alertas de frescura ({freshnessAlerts.length}):</span>
          {freshnessAlerts.slice(0, 6).map((alert) => (
            <span
              className={`dop-status ${alert.severity === 'critical' ? 'stale' : 'partial'}`}
              key={alert.providerId}
              title={alert.message}
            >
              {alert.providerName}: {alert.staleSeries}/{alert.totalSeries} vencidas
              {alert.ageDays != null ? ` · ${alert.ageDays}d` : ''}
            </span>
          ))}
        </div>
      )}

      {abstentionTopReasons.length > 0 && (
        <div className="dop-abstention">
          <span>Gobernanza ML (principales motivos de abstención):</span>
          {abstentionTopReasons.map((r) => (
            <span className="dop-reason" key={r.reason}>
              {REASON_LABELS[r.reason] || r.reason}: {r.series}
            </span>
          ))}
        </div>
      )}
    </section>
  );
}
