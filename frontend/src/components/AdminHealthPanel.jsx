import { useCallback, useEffect, useRef, useState } from 'react';
import './AdminHealthPanel.css';

function fmtUptime(sec) {
  const n = Number(sec);
  if (!Number.isFinite(n) || n < 0) return '—';
  const h = Math.floor(n / 3600);
  const m = Math.floor((n % 3600) / 60);
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

export default function AdminHealthPanel() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const abortRef = useRef(null);

  const loadHealth = useCallback(async () => {
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setLoading(true);
    setError('');
    try {
      const res = await fetch('/api/health?deep=1', { credentials: 'include', signal: ctrl.signal });
      const json = await res.json();
      if (ctrl.signal.aborted) return;
      if (!res.ok && !json?.status) throw new Error(json?.error || `HTTP ${res.status}`);
      setData(json);
    } catch (err) {
      if (err?.name === 'AbortError' || ctrl.signal.aborted) return;
      setError(err.message || 'No se pudo consultar el diagnóstico operativo.');
    } finally {
      if (!ctrl.signal.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadHealth();
    return () => abortRef.current?.abort();
  }, [loadHealth]);

  const checks = data?.checks || {};
  const telemetry = checks.apiTelemetry || null;
  const observatory = checks.observatory || null;
  const reports = checks.reports || {};
  const mem = data?.memoryMb || {};
  const reasons = Array.isArray(data?.degradedReasons) ? data.degradedReasons : [];

  return (
    <section className="ahp-root" aria-label="Salud operativa del sistema">
      <div className="ahp-head">
        <div>
          <span className={`ahp-badge ${data?.ok ? 'ok' : 'warn'}`}>
            <i className={`fa-solid ${data?.ok ? 'fa-circle-check' : 'fa-triangle-exclamation'}`} aria-hidden="true" />
            {loading ? 'Consultando…' : data?.ok ? 'Sistema operativo' : 'Atención requerida'}
          </span>
          <h3>Diagnóstico profundo y telemetría API</h3>
          <p>
            Corte {data?.timestamp ? new Date(data.timestamp).toLocaleString('es-MX') : '—'} · Uptime {fmtUptime(data?.uptime)} · RSS {mem.rss ?? '—'} MB
          </p>
        </div>
        <button type="button" className="ac-btn" onClick={loadHealth} disabled={loading}>
          {loading ? 'Actualizando…' : 'Actualizar diagnóstico'}
          <i className="fa-solid fa-rotate" aria-hidden="true" />
        </button>
      </div>

      {error && <p className="ahp-error" role="alert">{error}</p>}

      {reasons.length > 0 && (
        <div className="ahp-degraded" role="status">
          <strong>Señales de degradación detectadas ({reasons.length}):</strong>
          <div className="ahp-tags">
            {reasons.map((r) => <span key={r} className="ahp-tag warn">{r}</span>)}
          </div>
        </div>
      )}

      {data && (
        <>
          <div className="ahp-kpis">
            <div className="ahp-kpi">
              <span>Requests API</span>
              <strong>{telemetry?.totalRequests?.toLocaleString('es-MX') ?? '0'}</strong>
              <small>4xx: {telemetry?.totalErrors4xx ?? 0} · 5xx: {telemetry?.totalErrors5xx ?? 0}</small>
            </div>
            <div className="ahp-kpi">
              <span>Observatorio ML</span>
              <strong>{observatory?.totalSeries ?? '—'} series</strong>
              <small>{observatory?.totalObservations?.toLocaleString('es-MX') ?? '—'} obs · {observatory?.activeModels ?? '—'} modelos</small>
            </div>
            <div className="ahp-kpi">
              <span>Cobertura Conformal</span>
              <strong>{observatory?.avgConformal80CoveragePct != null ? `${observatory.avgConformal80CoveragePct}%` : '—'}</strong>
              <small>Objetivo calibrado P80</small>
            </div>
            <div className="ahp-kpi">
              <span>Worker Heartbeat</span>
              <strong>{observatory?.workerHeartbeat?.status || 'sin registro'}</strong>
              <small>{observatory?.workerHeartbeat?.ageMinutes != null ? `Hace ${observatory.workerHeartbeat.ageMinutes} min` : 'Ejecución local/cron'}</small>
            </div>
          </div>

          <div className="ahp-grid">
            <div className="ahp-card">
              <h4>Frescura de informes ejecutivos</h4>
              <div className="ahp-rows">
                {Object.entries(reports).map(([key, item]) => (
                  <div key={key} className="ahp-row">
                    <span>{key.toUpperCase()}</span>
                    <strong className={item.fresh ? 'ok' : 'warn'}>
                      {item.fresh ? 'Vigente' : item.exists ? 'Vencido' : 'Faltante'} · {item.ageHours != null ? `${item.ageHours}h` : '—'}
                    </strong>
                  </div>
                ))}
                {checks.proteinMl && (
                  <div className="ahp-row">
                    <span>VALL-PROTEÍNAS ML</span>
                    <strong className={checks.proteinMl.fresh ? 'ok' : 'warn'}>
                      {checks.proteinMl.trainingState || '—'} · {checks.proteinMl.count ?? 0} pronósticos
                    </strong>
                  </div>
                )}
              </div>
            </div>

            <div className="ahp-card">
              <h4>Top rutas API (latencia p50 / p95)</h4>
              {Array.isArray(telemetry?.topRoutes) && telemetry.topRoutes.length > 0 ? (
                <div className="ahp-rows">
                  {telemetry.topRoutes.map((r) => (
                    <div key={r.route} className="ahp-row">
                      <span className="ahp-mono">{r.route}</span>
                      <strong className="ahp-mono">p50 {r.p50Ms}ms · p95 {r.p95Ms}ms ({r.requests ?? r.count ?? 0})</strong>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="ahp-muted">Sin tráfico registrado aún en esta sesión del servidor.</p>
              )}
            </div>
          </div>
        </>
      )}
    </section>
  );
}
