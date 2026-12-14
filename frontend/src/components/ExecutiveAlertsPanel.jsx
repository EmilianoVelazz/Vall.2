import { useEffect, useState } from 'react';
import { apiPost } from '../api/client.js';

const SPECIES_OPTIONS = [
  { id: 'cerdo', label: '🐖 Cerdo' },
  { id: 'res', label: '🐄 Res' },
  { id: 'pollo', label: '🐔 Pollo' },
  { id: 'huevo', label: '🥚 Huevo' },
];

export default function ExecutiveAlertsPanel() {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [accountEmail, setAccountEmail] = useState('');
  const [mailConfigured, setMailConfigured] = useState(false);
  const [rules, setRules] = useState({
    enabled: false,
    usdMxnAbove: 19.8,
    usdMxnBelow: 18.2,
    cornUsdTonAbove: 215,
    soyUsdTonAbove: 390,
    nlpRiskMinScore: 65,
    paritySpreadPct: 20,
    species: ['cerdo', 'res', 'pollo', 'huevo'],
    cooldownHours: 12,
  });
  const [liveEval, setLiveEval] = useState(null);
  const [history, setHistory] = useState([]);
  const [feedback, setFeedback] = useState(null);

  useEffect(() => {
    const ctrl = new AbortController();
    fetch('/api/alerts/config', { credentials: 'include', signal: ctrl.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((json) => {
        if (!ctrl.signal.aborted && json?.success) {
          setAccountEmail(json.accountEmail || '');
          setMailConfigured(Boolean(json.mailConfigured));
          if (json.rules) setRules(json.rules);
          setLiveEval(json.liveEvaluation || null);
          setHistory(Array.isArray(json.history) ? json.history : []);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!ctrl.signal.aborted) setLoading(false);
      });
    return () => ctrl.abort();
  }, []);

  const toggleSpecies = (spId) => {
    setRules((prev) => {
      const has = prev.species.includes(spId);
      const next = has ? prev.species.filter((s) => s !== spId) : [...prev.species, spId];
      return { ...prev, species: next.length ? next : [spId] };
    });
  };

  const handleSave = async (event) => {
    event.preventDefault();
    setSaving(true);
    setFeedback(null);
    try {
      const { ok, data: json } = await apiPost('/api/alerts/config', rules);
      if (ok && json?.success) {
        if (json.rules) setRules(json.rules);
        setLiveEval(json.liveEvaluation || null);
        setMailConfigured(Boolean(json.mailConfigured));
        setFeedback({ tone: 'ok', text: 'Umbrales de alertas ejecutivas guardados correctamente.' });
      } else {
        setFeedback({ tone: 'err', text: json?.error || 'No se pudieron guardar los umbrales.' });
      }
    } catch (err) {
      setFeedback({ tone: 'err', text: err?.message || 'Error al guardar alertas.' });
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async () => {
    setTesting(true);
    setFeedback(null);
    try {
      const { ok, data: json } = await apiPost('/api/alerts/test', {});
      if (ok && json?.sent) {
        setFeedback({ tone: 'ok', text: `Correo de prueba enviado a ${accountEmail} (${json.triggeredCount} señales activas).` });
      } else if (json?.reason === 'MAIL_NOT_CONFIGURED') {
        setFeedback({
          tone: 'warn',
          text: `Evaluación completada (${json.triggeredCount} señales activas). El servidor local no tiene Resend/Gmail configurado; en producción (Dokploy) se enviará automáticamente a ${accountEmail}.`,
        });
      } else {
        setFeedback({ tone: 'err', text: json?.error || json?.reason || 'No se pudo enviar la prueba.' });
      }
    } catch (err) {
      setFeedback({ tone: 'err', text: err?.message || 'Error al probar alertas.' });
    } finally {
      setTesting(false);
    }
  };

  if (loading) {
    return <p className="ac-load-status" role="status">Cargando configuración de alertas ejecutivas…</p>;
  }

  const triggered = liveEval?.triggered || [];
  const snap = liveEval?.snapshot || {};

  return (
    <div className="ac-alerts-wrap" data-ac-animate="panel">
      <div className="ac-alerts-head">
        <div>
          <h3><i className="fa-solid fa-bell" aria-hidden="true" /> Alertas Ejecutivas Proactivas</h3>
          <p>
            Recibe un aviso automático en <strong>{accountEmail}</strong> cuando USD/MXN, la paridad de importación o el Radar NLP sanitario crucen tus umbrales (revisión cada 2 horas en el worker de producción).
          </p>
        </div>
        <span className={`ac-alerts-mail-badge ${mailConfigured ? 'ready' : 'local'}`}>
          {mailConfigured ? 'Correo SMTP/Resend activo' : 'Modo evaluación (sin SMTP local)'}
        </span>
      </div>

      <form className="ac-alerts-form" onSubmit={handleSave}>
        <label className="ac-alerts-toggle">
          <input
            type="checkbox"
            checked={Boolean(rules.enabled)}
            onChange={(e) => setRules((prev) => ({ ...prev, enabled: e.target.checked }))}
          />
          <span>
            <strong>Activar monitoreo automático de alertas</strong>
            <small>Solo enviará correos cuando se supere un umbral y respetará el tiempo de espera anti-spam.</small>
          </span>
        </label>

        <div className="ac-alerts-grid">
          <label className="ac-alerts-field">
            <span>Techo USD/MXN (avisa si ≥)</span>
            <input
              type="number"
              step="0.05"
              min="10"
              max="40"
              value={rules.usdMxnAbove ?? ''}
              onChange={(e) => setRules((prev) => ({ ...prev, usdMxnAbove: e.target.value === '' ? '' : Number(e.target.value) }))}
            />
            <small>Actual: {snap.usdMxn ?? '—'} MXN/USD</small>
          </label>

          <label className="ac-alerts-field">
            <span>Piso USD/MXN (oportunidad si ≤)</span>
            <input
              type="number"
              step="0.05"
              min="10"
              max="40"
              value={rules.usdMxnBelow ?? ''}
              onChange={(e) => setRules((prev) => ({ ...prev, usdMxnBelow: e.target.value === '' ? '' : Number(e.target.value) }))}
            />
            <small>Cobertura cambiaria / granos</small>
          </label>

          <label className="ac-alerts-field">
            <span>Techo Maíz USD/t (avisa si ≥)</span>
            <input
              type="number"
              step="1"
              min="80"
              max="600"
              value={rules.cornUsdTonAbove ?? ''}
              onChange={(e) => setRules((prev) => ({ ...prev, cornUsdTonAbove: e.target.value === '' ? '' : Number(e.target.value) }))}
            />
            <small>Actual: {snap.cornUsdTon != null ? `$${snap.cornUsdTon} USD/t` : '—'}</small>
          </label>

          <label className="ac-alerts-field">
            <span>Techo Pasta de Soya USD/t (avisa si ≥)</span>
            <input
              type="number"
              step="1"
              min="150"
              max="900"
              value={rules.soyUsdTonAbove ?? ''}
              onChange={(e) => setRules((prev) => ({ ...prev, soyUsdTonAbove: e.target.value === '' ? '' : Number(e.target.value) }))}
            />
            <small>Actual: {snap.soyUsdTon != null ? `$${snap.soyUsdTon} USD/t` : '—'}</small>
          </label>

          <label className="ac-alerts-field">
            <span>Riesgo NLP Sanitario mínimo (0–100)</span>
            <input
              type="number"
              step="1"
              min="25"
              max="95"
              value={rules.nlpRiskMinScore}
              onChange={(e) => setRules((prev) => ({ ...prev, nlpRiskMinScore: Number(e.target.value) }))}
            />
            <small>H5N1, PPA, Gusano Barrenador</small>
          </label>

          <label className="ac-alerts-field">
            <span>Diferencial Paridad Importación (±%)</span>
            <input
              type="number"
              step="1"
              min="5"
              max="150"
              value={rules.paritySpreadPct}
              onChange={(e) => setRules((prev) => ({ ...prev, paritySpreadPct: Number(e.target.value) }))}
            />
            <small>Descuento MX o techo importado</small>
          </label>

          <label className="ac-alerts-field">
            <span>Pausa entre alertas repetidas (horas)</span>
            <input
              type="number"
              step="1"
              min="4"
              max="72"
              value={rules.cooldownHours}
              onChange={(e) => setRules((prev) => ({ ...prev, cooldownHours: Number(e.target.value) }))}
            />
            <small>Evita correos duplicados</small>
          </label>
        </div>

        <div className="ac-alerts-species">
          <span>Especies monitoreadas:</span>
          <div className="ac-alerts-species-pills">
            {SPECIES_OPTIONS.map((sp) => {
              const active = rules.species.includes(sp.id);
              return (
                <button
                  key={sp.id}
                  type="button"
                  aria-pressed={active}
                  className={`ac-alerts-pill${active ? ' active' : ''}`}
                  onClick={() => toggleSpecies(sp.id)}
                >
                  {sp.label}
                </button>
              );
            })}
          </div>
        </div>

        {feedback && (
          <div className={`ac-alerts-feedback ${feedback.tone}`} role="status">
            {feedback.text}
          </div>
        )}

        <div className="ac-alerts-actions">
          <button type="submit" className="ac-btn-primary" disabled={saving}>
            {saving ? 'Guardando…' : 'Guardar umbrales'}
          </button>
          <button type="button" className="ac-btn-secondary" disabled={testing} onClick={handleTest}>
            <i className="fa-solid fa-paper-plane" aria-hidden="true" /> {testing ? 'Evaluando…' : 'Probar alertas ahora'}
          </button>
        </div>
      </form>

      <div className="ac-alerts-preview">
        <h4>Vista previa en vivo ({triggered.length} {triggered.length === 1 ? 'señal disparada' : 'señales disparadas'} con tus umbrales actuales)</h4>
        {triggered.length === 0 ? (
          <p className="ac-alerts-empty">Con los umbrales actuales no hay alertas disparadas en este corte.</p>
        ) : (
          <div className="ac-alerts-list">
            {triggered.map((item) => (
              <div key={item.key} className="ac-alerts-item">
                <div className="ac-alerts-item-top">
                  <span className="ac-alerts-cat">{item.category}</span>
                  <span className="ac-alerts-sev">{item.severity}</span>
                </div>
                <strong>{item.title}</strong>
                <p>{item.detail}</p>
              </div>
            ))}
          </div>
        )}
      </div>

      {history.length > 0 && (
        <div className="ac-alerts-history">
          <h4>Últimos envíos registrados</h4>
          <ul>
            {history.slice(0, 5).map((h, i) => (
              <li key={`${h.sentAt}-${i}`}>
                <span>{h.sentAt?.slice(0, 16).replace('T', ' ')} UTC</span>
                <strong>{h.subject}</strong>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
