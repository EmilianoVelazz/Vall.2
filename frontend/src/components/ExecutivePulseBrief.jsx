import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext.jsx';
import { writeOrionReportHandoff } from '../lib/orionHandoff.js';
import {
  countActiveThresholds,
  evaluateMarginThresholds,
  readMarginThresholds,
} from '../lib/marginThresholdAlerts.js';

function splitMetric(raw = '') {
  const text = String(raw || '').trim();
  const vsMatch = text.match(/^([+-]?\d+(?:[.,]\d+)?%)\s+(.+)$/);
  if (vsMatch) return { value: vsMatch[1], context: vsMatch[2] };
  return { value: text, context: '' };
}

function formatDateEs(isoDate) {
  if (!isoDate) return '';
  const parsed = new Date(`${String(isoDate).slice(0, 10)}T12:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return String(isoDate);
  return new Intl.DateTimeFormat('es-MX', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(parsed);
}

function formatMxnKg(price) {
  const num = Number(price);
  if (!Number.isFinite(num)) return null;
  return `$${num.toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} MXN/kg`;
}

function capitalize(value) {
  const s = String(value || '').trim();
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : '';
}

function moveIcon(id) {
  if (id === 'fx-feed') return 'fa-scale-balanced';
  if (id === 'arbitrage') return 'fa-arrows-left-right';
  if (id === 'ml-health') return 'fa-microchip';
  return 'fa-bolt';
}

function riskSeverity(score) {
  const n = Number(score) || 0;
  if (n >= 70) return 'critical';
  if (n >= 45) return 'elevated';
  return 'moderate';
}

export default function ExecutivePulseBrief() {
  const navigate = useNavigate();
  const { user } = useAuth() || {};
  const accountEmail = typeof user === 'string' ? user : (user?.email || '');
  const [pulse, setPulse] = useState(null);
  const [signals, setSignals] = useState([]);
  const [customAlerts, setCustomAlerts] = useState([]);

  useEffect(() => {
    const ctrl = new AbortController();
    fetch('/api/executive-pulse', { credentials: 'include', signal: ctrl.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((json) => {
        if (!ctrl.signal.aborted && json?.available) setPulse(json);
      })
      .catch(() => {});
    fetch('/api/proactive-signals?limit=3', { credentials: 'include', signal: ctrl.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((json) => {
        if (!ctrl.signal.aborted && Array.isArray(json?.signals)) setSignals(json.signals);
      })
      .catch(() => {});

    const userThresholds = readMarginThresholds(accountEmail);
    if (countActiveThresholds(userThresholds) > 0) {
      fetch('/api/livestock-margins', { credentials: 'include', signal: ctrl.signal })
        .then((res) => (res.ok ? res.json() : null))
        .then((json) => {
          if (!ctrl.signal.aborted && json?.available) {
            setCustomAlerts(evaluateMarginThresholds(json, userThresholds));
          }
        })
        .catch(() => {});
    } else {
      setCustomAlerts([]);
    }
    return () => ctrl.abort();
  }, [accountEmail]);

  if (!pulse?.available) return null;

  const openSignalInOrion = (sig) => {
    const accountEmail = typeof user === 'string' ? user : (user?.email || '');
    writeOrionReportHandoff({
      accountEmail,
      source: 'proactive-signal',
      title: sig.title,
      prompt: `Analiza esta señal proactiva detectada hoy en VALLNews y dame un plan de acción para los próximos 15-30 días:\n- Señal (${sig.severity}): ${sig.title}\n- Detalle: ${sig.detail}`,
      createdAt: new Date().toISOString(),
    });
    navigate('/orion');
  };

  const { opportunity, risk, nextCatalyst, keyMoves = [], asOfDate } = pulse;
  const oppMetric = opportunity ? splitMetric(opportunity.metric) : null;
  const oppPrice = opportunity ? formatMxnKg(opportunity.priceMxnKg) : null;
  const riskScorePct = risk ? Math.min(100, Math.max(8, Number(risk.riskScore) || 0)) : 0;
  const riskTone = risk ? riskSeverity(risk.riskScore) : 'moderate';
  const catalystAssets = Array.isArray(nextCatalyst?.assets) ? nextCatalyst.assets.slice(0, 3) : [];
  const combinedSignals = [...customAlerts, ...signals].slice(0, 4);

  return (
    <section className="ih-pulse-section" data-ih-reveal aria-labelledby="ih-pulse-title">
      <div className="ih-pulse-head">
        <div className="ih-pulse-head-copy">
          <span className="ih-eyebrow">
            <span className="ih-status-dot" aria-hidden="true" />
            Briefing ejecutivo · 1 minuto
          </span>
          <h2 id="ih-pulse-title">Lo que importa decidir hoy.</h2>
          <p className="ih-pulse-subtitle">
            {asOfDate ? `Corte al ${formatDateEs(asOfDate)} · ` : ''}
            Prioridad de compra, riesgo sanitario activo y siguiente catalizador de mercado.
          </p>
        </div>
        <Link to="/orion" className="ih-button ih-pulse-cta">
          Profundizar en ORION <i className="fa-solid fa-arrow-right" aria-hidden="true" />
        </Link>
      </div>

      <div className="ih-pulse-grid">
        {opportunity && (
          <article className="ih-pulse-card opp">
            <div className="ih-pulse-card-top">
              <span className="ih-pulse-tag opp">
                <i className="fa-solid fa-arrow-trend-up" aria-hidden="true" />
                Oportunidad #1
              </span>
              <span className="ih-pulse-index" aria-hidden="true">01</span>
            </div>

            <div className="ih-pulse-kpi-block">
              <div className="ih-pulse-kpi-row">
                <strong className="ih-pulse-kpi-val">{oppMetric.value}</strong>
                {oppMetric.context && <span className="ih-pulse-kpi-ctx">{oppMetric.context}</span>}
              </div>
              <div className="ih-pulse-chips">
                <span className="ih-pulse-chip opp">{opportunity.stance}</span>
                {oppPrice && <span className="ih-pulse-chip mono">SNIIM {oppPrice}</span>}
                {opportunity.netMarginMxnKg != null && (
                  <span className="ih-pulse-chip mono">
                    Neto {formatMxnKg(opportunity.netMarginMxnKg)}{opportunity.netMarginPct != null ? ` (${opportunity.netMarginPct}%)` : ''}
                  </span>
                )}
              </div>
            </div>

            <div className="ih-pulse-body">
              <h3>{opportunity.label}</h3>
              <p>{opportunity.detail}</p>
            </div>

            <Link to="/mercados" className="ih-pulse-link">
              <span>Ver margen y paridad</span>
              <i className="fa-solid fa-arrow-right" aria-hidden="true" />
            </Link>
          </article>
        )}

        {risk && (
          <article className={`ih-pulse-card risk is-${riskTone}`}>
            <div className="ih-pulse-card-top">
              <span className="ih-pulse-tag risk">
                <i className="fa-solid fa-shield-halved" aria-hidden="true" />
                Riesgo activo #1
              </span>
              <span className="ih-pulse-index" aria-hidden="true">02</span>
            </div>

            <div className="ih-pulse-kpi-block">
              <div className="ih-pulse-kpi-row">
                <strong className="ih-pulse-kpi-val">
                  {risk.riskScore}
                  <small>/100</small>
                </strong>
                <span className={`ih-pulse-level is-${riskTone}`}>{risk.riskLevel}</span>
              </div>
              <div
                className="ih-pulse-meter"
                role="progressbar"
                aria-label={`Nivel de riesgo ${risk.riskScore} de 100`}
                aria-valuenow={Number(risk.riskScore) || 0}
                aria-valuemin={0}
                aria-valuemax={100}
              >
                <span style={{ width: `${riskScorePct}%` }} />
              </div>
              <div className="ih-pulse-chips">
                <span className="ih-pulse-chip risk">Sesgo {risk.bias}</span>
                <span className="ih-pulse-chip">
                  {capitalize(risk.species)} · {risk.eventCount} notas
                </span>
              </div>
            </div>

            <div className="ih-pulse-body">
              <h3>{risk.title}</h3>
              {risk.headline && (
                <blockquote className="ih-pulse-quote">“{risk.headline.replace(/^[“"]|[”"]$/g, '')}”</blockquote>
              )}
            </div>

            <Link to="/mercados" className="ih-pulse-link">
              <span>Abrir radar sanitario</span>
              <i className="fa-solid fa-arrow-right" aria-hidden="true" />
            </Link>
          </article>
        )}

        {nextCatalyst && (
          <article className="ih-pulse-card cat">
            <div className="ih-pulse-card-top">
              <span className="ih-pulse-tag cat">
                <i className="fa-regular fa-calendar-check" aria-hidden="true" />
                Próximo catalizador
              </span>
              <span className="ih-pulse-index" aria-hidden="true">03</span>
            </div>

            <div className="ih-pulse-kpi-block">
              <div className="ih-pulse-kpi-row">
                <strong className="ih-pulse-kpi-val">{nextCatalyst.countdownLabel}</strong>
                {nextCatalyst.impact && (
                  <span className={`ih-pulse-impact ${String(nextCatalyst.impact).toUpperCase() === 'ALTO' ? 'high' : 'med'}`}>
                    Impacto {nextCatalyst.impact}
                  </span>
                )}
              </div>
              <div className="ih-pulse-chips">
                <span className="ih-pulse-chip cat">{nextCatalyst.institution}</span>
                <span className="ih-pulse-chip mono">
                  {formatDateEs(nextCatalyst.date)} · {nextCatalyst.timeCdmx}
                </span>
              </div>
            </div>

            <div className="ih-pulse-body">
              <h3>{nextCatalyst.title}</h3>
              <p>{nextCatalyst.whyItMatters}</p>
              {catalystAssets.length > 0 && (
                <div className="ih-pulse-assets" aria-label="Activos sensibles">
                  {catalystAssets.map((asset) => (
                    <span key={asset}>{asset}</span>
                  ))}
                </div>
              )}
            </div>

            <a href="#ih-catalysts" className="ih-pulse-link">
              <span>Ver agenda completa</span>
              <i className="fa-solid fa-arrow-down" aria-hidden="true" />
            </a>
          </article>
        )}
      </div>

      {keyMoves.length > 0 && (
        <div className="ih-pulse-moves" aria-label="Tres señales clave del día">
          {keyMoves.map((m) => (
            <div key={m.id} className="ih-pulse-move">
              <span className="ih-pulse-move-icon" aria-hidden="true">
                <i className={`fa-solid ${moveIcon(m.id)}`} />
              </span>
              <div className="ih-pulse-move-copy">
                <strong>{m.tag}</strong>
                <span>{m.text}</span>
              </div>
            </div>
          ))}
        </div>
      )}

      {combinedSignals.length > 0 && (
        <div className="ih-proactive-strip" aria-label="Señales proactivas disparadas hoy">
          <div className="ih-proactive-head">
            <span><i className="fa-solid fa-radar" aria-hidden="true" /> Señales proactivas activas ({combinedSignals.length})</span>
            <Link to="/mercados">Ver Suite de Márgenes →</Link>
          </div>
          <div className="ih-proactive-grid">
            {combinedSignals.map((sig) => (
              <button
                key={sig.id}
                type="button"
                className={`ih-proactive-card sev-${sig.severity === 'CRÍTICA' ? 'crit' : sig.severity === 'ALTA' ? 'high' : 'watch'}`}
                onClick={() => openSignalInOrion(sig)}
              >
                <span className="ih-proactive-sev">{sig.custom ? `MI UMBRAL · ${sig.severity}` : sig.severity}</span>
                <strong>{sig.title}</strong>
                <small>{sig.detail}</small>
                <span className="ih-proactive-cta">Analizar en ORION <i className="fa-solid fa-arrow-right" aria-hidden="true" /></span>
              </button>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
