import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext.jsx';
import { fetchJsonSWR, invalidateCachedJson } from '../lib/clientSWR.js';
import { ACTIVOS_INICIO, precio, porcentaje, fechaCotizacion } from '../lib/inicioMercados.js';
import { writeOrionReportHandoff } from '../lib/orionHandoff.js';
import './InicioWatchlist.css';

const STORAGE_PREFIX = 'vn_inicio_watchlist_v1:';
const DEFAULT_TICKERS = ['ZC=F', 'ZS=F', 'HE=F', '^MXX', '^GSPC'];
const MAX_WATCHLIST = 6;
const VALID_TICKERS = new Set(ACTIVOS_INICIO.map((a) => a.ticker));

function storageKey(email) {
  return `${STORAGE_PREFIX}${String(email || 'anon').trim().toLowerCase()}`;
}

function readSavedTickers(email) {
  try {
    const raw = window.localStorage.getItem(storageKey(email));
    if (!raw) return DEFAULT_TICKERS;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return DEFAULT_TICKERS;
    const clean = [...new Set(parsed.filter((t) => VALID_TICKERS.has(t)))].slice(0, MAX_WATCHLIST);
    return clean.length ? clean : DEFAULT_TICKERS;
  } catch {
    return DEFAULT_TICKERS;
  }
}

export default function InicioWatchlist({ quotes = {}, onSelect }) {
  const navigate = useNavigate();
  const { user } = useAuth();
  const [tickers, setTickers] = useState(() => readSavedTickers(user));
  const [editing, setEditing] = useState(false);

  useEffect(() => {
    setTickers(readSavedTickers(user));
    if (!user) return undefined;
    const ctrl = new AbortController();
    fetchJsonSWR('/api/profile', { ttlMs: 60_000, credentials: 'include', signal: ctrl.signal })
      .then((json) => {
        if (ctrl.signal.aborted) return;
        const remote = json?.profile?.preferences?.watchlist;
        if (!Array.isArray(remote)) return;
        const clean = [...new Set(remote.filter((t) => VALID_TICKERS.has(t)))].slice(0, MAX_WATCHLIST);
        if (!clean.length) return;
        setTickers(clean);
        try { window.localStorage.setItem(storageKey(user), JSON.stringify(clean)); } catch { /* noop */ }
      })
      .catch(() => {});
    return () => ctrl.abort();
  }, [user]);

  const persist = (next) => {
    setTickers(next);
    try {
      window.localStorage.setItem(storageKey(user), JSON.stringify(next));
    } catch { /* almacenamiento bloqueado */ }
    if (user) {
      fetch('/api/profile', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ preferences: { watchlist: next } }),
      })
        .then((res) => { if (res.ok) invalidateCachedJson('/api/profile'); })
        .catch(() => {});
    }
  };

  const toggleTicker = (ticker) => {
    if (tickers.includes(ticker)) {
      if (tickers.length <= 1) return;
      persist(tickers.filter((item) => item !== ticker));
      return;
    }
    if (tickers.length >= MAX_WATCHLIST) return;
    persist([...tickers, ticker]);
  };

  const resetDefaults = () => persist(DEFAULT_TICKERS);

  const items = useMemo(
    () => tickers
      .map((ticker) => ACTIVOS_INICIO.find((a) => a.ticker === ticker))
      .filter(Boolean),
    [tickers],
  );

  const sendToOrion = () => {
    const lines = items.map((asset) => {
      const q = quotes[asset.ticker];
      const val = precio(q?.price);
      const chg = porcentaje(q?.change);
      const dt = q?.date ? fechaCotizacion(q.date) : 'sin fecha';
      return `- ${asset.name} (${asset.ticker}): ${val} ${asset.unit} (${chg}, al ${dt})`;
    });
    const prompt = `Analiza el panorama actual de mi Watchlist ejecutiva y señala qué cruces o riesgos debo vigilar hoy:\n${lines.join('\n')}`;
    writeOrionReportHandoff({
      accountEmail: user || '',
      source: 'inicio-watchlist',
      title: 'Watchlist ejecutiva de Inicio',
      prompt,
      createdAt: Date.now(),
    });
    navigate('/orion');
  };

  return (
    <section className="ih-watchlist" aria-labelledby="ih-watchlist-title">
      <div className="ih-watchlist-head">
        <div>
          <span className="ih-eyebrow">Seguimiento rápido</span>
          <h2 id="ih-watchlist-title">Tu Watchlist ejecutiva</h2>
        </div>
        <div className="ih-watchlist-actions">
          <button
            type="button"
            className="ih-wl-btn"
            aria-expanded={editing}
            onClick={() => setEditing((v) => !v)}
          >
            <i className={`fa-solid ${editing ? 'fa-check' : 'fa-sliders'}`} aria-hidden="true" />
            <span>{editing ? 'Listo' : 'Personalizar'}</span>
          </button>
          <button
            type="button"
            className="ih-wl-btn ih-wl-btn-orion"
            onClick={sendToOrion}
          >
            <i className="fa-solid fa-sparkles" aria-hidden="true" />
            <span>Analizar en ORION</span>
          </button>
        </div>
      </div>

      {editing && (
        <div className="ih-watchlist-picker" role="region" aria-label="Elegir activos de Watchlist">
          <div className="ih-wl-picker-meta">
            <span>Elige hasta {MAX_WATCHLIST} activos ({tickers.length}/{MAX_WATCHLIST})</span>
            <button type="button" className="ih-wl-reset" onClick={resetDefaults}>
              Restaurar sugeridos
            </button>
          </div>
          <div className="ih-wl-chips">
            {ACTIVOS_INICIO.map((asset) => {
              const active = tickers.includes(asset.ticker);
              const disabled = !active && tickers.length >= MAX_WATCHLIST;
              return (
                <button
                  key={asset.ticker}
                  type="button"
                  className={`ih-wl-chip ${active ? 'active' : ''}`}
                  aria-pressed={active}
                  disabled={disabled}
                  onClick={() => toggleTicker(asset.ticker)}
                >
                  <i className={`fa-solid ${active ? 'fa-star' : 'fa-plus'}`} aria-hidden="true" />
                  <span>{asset.short}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      <div className="ih-watchlist-grid">
        {items.map((asset) => {
          const quote = quotes[asset.ticker];
          const chg = quote?.change;
          const chgClass = chg == null ? '' : chg < 0 ? 'ih-down' : chg > 0 ? 'ih-up' : '';
          return (
            <button
              key={asset.ticker}
              type="button"
              className="ih-wl-card"
              style={{ '--wl-accent': asset.color }}
              onClick={() => onSelect?.(asset.ticker)}
              aria-label={`Ver histórico de ${asset.name}`}
            >
              <span className="ih-wl-card-top">
                <span className="ih-wl-name">
                  <i className={`fa-solid ${asset.icon}`} aria-hidden="true" />
                  <strong>{asset.short}</strong>
                </span>
                <span className="ih-wl-ticker">{asset.ticker}</span>
              </span>
              <span className="ih-wl-card-val">
                <strong>{precio(quote?.price)}</strong>
                <small className={chgClass}>{porcentaje(chg)}</small>
              </span>
              <span className="ih-wl-card-foot">
                <span>{asset.unit}</span>
                <span>{quote?.date ? fechaCotizacion(quote.date) : '…'}</span>
              </span>
            </button>
          );
        })}
      </div>
    </section>
  );
}
