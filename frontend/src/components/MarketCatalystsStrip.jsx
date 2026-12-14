import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';

const FILTROS = [
  { id: 'all', label: 'Todos' },
  { id: 'macro', label: 'Macro MX/US' },
  { id: 'agro', label: 'Granos & Agro' },
  { id: 'proteinas', label: 'Proteínas' },
];

const CATEGORY_META = {
  macro: { label: 'Macro', icon: 'fa-landmark' },
  agro: { label: 'Agro', icon: 'fa-wheat-awn' },
  proteinas: { label: 'Proteínas', icon: 'fa-chart-line' },
};

function parseCalendarParts(iso) {
  if (!iso) return { day: '—', month: '', weekday: '' };
  const dt = new Date(`${String(iso).slice(0, 10)}T12:00:00Z`);
  if (Number.isNaN(dt.getTime())) return { day: String(iso), month: '', weekday: '' };
  const day = new Intl.DateTimeFormat('es-MX', { day: '2-digit', timeZone: 'UTC' }).format(dt);
  const month = new Intl.DateTimeFormat('es-MX', { month: 'short', timeZone: 'UTC' })
    .format(dt)
    .replace('.', '')
    .toUpperCase();
  const weekday = new Intl.DateTimeFormat('es-MX', { weekday: 'short', timeZone: 'UTC' })
    .format(dt)
    .replace('.', '');
  return { day, month, weekday: weekday ? weekday.charAt(0).toUpperCase() + weekday.slice(1) : '' };
}

export default function MarketCatalystsStrip() {
  const [data, setData] = useState(null);
  const [category, setCategory] = useState('all');

  useEffect(() => {
    const ctrl = new AbortController();
    fetch('/api/market-catalysts?days=45&limit=12', { credentials: 'include', signal: ctrl.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((json) => {
        if (!ctrl.signal.aborted && json?.available) setData(json);
      })
      .catch(() => {});
    return () => ctrl.abort();
  }, []);

  if (!data?.events?.length) return null;

  const counts = {
    all: data.events.length,
    macro: data.events.filter((ev) => ev.category === 'macro').length,
    agro: data.events.filter((ev) => ev.category === 'agro').length,
    proteinas: data.events.filter((ev) => ev.category === 'proteinas').length,
  };

  const visible = data.events
    .filter((ev) => category === 'all' || ev.category === category)
    .slice(0, 6);

  return (
    <section id="ih-catalysts" className="ih-catalysts-section" data-ih-reveal aria-labelledby="ih-catalysts-title">
      <div className="ih-catalysts-head">
        <div className="ih-catalysts-head-copy">
          <span className="ih-eyebrow">
            <span className="ih-status-dot" aria-hidden="true" />
            Agenda que mueve precios
          </span>
          <h2 id="ih-catalysts-title">Próximos catalizadores de mercado.</h2>
          <p className="ih-catalysts-subtitle">
            Fechas clave de Banxico, Fed, INEGI y USDA que impactan dólar, tasas, ración y proteínas.
          </p>
        </div>

        <div className="ih-tabs ih-cat-tabs" role="group" aria-label="Filtrar catalizadores">
          {FILTROS.map((f) => (
            <button
              key={f.id}
              type="button"
              aria-pressed={category === f.id}
              onClick={() => setCategory(f.id)}
            >
              <span>{f.label}</span>
              <span className="ih-tab-count">{counts[f.id] ?? 0}</span>
            </button>
          ))}
        </div>
      </div>

      {visible.length > 0 ? (
        <div className="ih-catalysts-grid">
          {visible.map((ev) => {
            const cal = parseCalendarParts(ev.date);
            const catMeta = CATEGORY_META[ev.category] || { label: 'Mercado', icon: 'fa-calendar-days' };
            const isUrgent = Number.isFinite(ev.daysUntil) && ev.daysUntil <= 3;
            const isSoon = Number.isFinite(ev.daysUntil) && ev.daysUntil <= 5;
            const isHigh = String(ev.impact || '').toUpperCase() === 'ALTO';

            return (
              <article
                key={ev.id}
                className={`ih-cat-card cat-${ev.category || 'macro'}${isSoon ? ' soon' : ''}${isUrgent ? ' urgent' : ''}`}
              >
                <div className="ih-cat-header">
                  <div className="ih-cat-cal" aria-label={`${cal.day} ${cal.month}`}>
                    <strong>{cal.day}</strong>
                    <span>{cal.month}</span>
                  </div>

                  <div className="ih-cat-meta">
                    <span className="ih-cat-inst">
                      <i className={`fa-solid ${catMeta.icon}`} aria-hidden="true" />
                      {ev.institution}
                    </span>
                    <span className="ih-cat-time">
                      {cal.weekday ? `${cal.weekday} · ` : ''}
                      {ev.timeCdmx}
                    </span>
                  </div>

                  <div className="ih-cat-badges">
                    <span className={`ih-cat-count${isUrgent ? ' urgent' : ''}`}>{ev.countdownLabel}</span>
                    <span className={`ih-cat-impact ${isHigh ? 'high' : 'med'}`}>
                      {isHigh ? 'Alto' : ev.impact}
                    </span>
                  </div>
                </div>

                <div className="ih-cat-body">
                  <h3>{ev.title}</h3>
                  <p>{ev.whyItMatters}</p>
                </div>

                <div className="ih-cat-footer">
                  <span className="ih-cat-assets-label">Impacta en</span>
                  <div className="ih-cat-assets">
                    {(ev.assets || []).slice(0, 4).map((asset) => (
                      <span key={asset}>{asset}</span>
                    ))}
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      ) : (
        <div className="ih-cat-empty">
          <i className="fa-regular fa-calendar" aria-hidden="true" />
          <p>No hay catalizadores programados en esta categoría dentro de los próximos 45 días.</p>
        </div>
      )}

      <div className="ih-catalysts-foot">
        <div className="ih-catalysts-disclaimer">
          <i className="fa-solid fa-circle-info" aria-hidden="true" />
          <small>{data.disclaimer}</small>
        </div>
        <Link to="/orion" className="ih-button ih-pulse-cta">
          Preparar escenario en ORION <i className="fa-solid fa-arrow-right" aria-hidden="true" />
        </Link>
      </div>
    </section>
  );
}
