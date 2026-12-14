import { useEffect, useRef, useState } from 'react';
import MktChart from '../MktChart.jsx';
import {
  DECIMALES, GRUPOS_INSTRUMENTOS, INSTRUMENTOS, MODOS, RANGOS, fmtPct, num,
} from '../../lib/mercadosDatos.js';

export function Minigrafica({ datos, etiqueta }) {
  if (!Array.isArray(datos) || datos.length < 2) return null;
  const min = Math.min(...datos);
  const max = Math.max(...datos);
  const rango = max - min || 1;
  const sube = datos[datos.length - 1] >= datos[0];
  const A = 92; const AL = 26; const M = 3;
  const puntos = datos.map((v, i) => [
    M + (i / (datos.length - 1)) * (A - M * 2),
    AL - M - ((v - min) / rango) * (AL - M * 2),
  ]);
  const linea = puntos.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  const area = `${M},${AL - M} ${linea} ${A - M},${AL - M}`;
  const [fx, fy] = puntos[puntos.length - 1];
  const tono = sube ? 'var(--mk-up)' : 'var(--mk-down)';
  return (
    <svg
      className="mkt-spark"
      viewBox={`0 0 ${A} ${AL}`}
      preserveAspectRatio="none"
      role="img"
      aria-label={`${etiqueta}: seis meses, de ${min} a ${max}`}
    >
      <polygon points={area} fill={tono} opacity=".13" />
      <polyline points={linea} fill="none" stroke={tono} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
      <circle cx={fx} cy={fy} r="2.4" fill={tono} />
    </svg>
  );
}

export function Variacion({ pct }) {
  const n = num(pct);
  return <div className={`cmt-pct ${n >= 0 ? 'up' : 'down'}`}>{fmtPct(n)}</div>;
}

export function TarjetaGrafica({ panel, titulo, precios, ticker, onTicker, rango, onRango, modo, onModo, listo }) {
  const meta = INSTRUMENTOS[panel][ticker];
  const precio = meta.key ? num(precios[meta.key], null) : null;
  const pct = meta.key ? num(precios[`${meta.key}_pct`], null) : null;
  const dec = DECIMALES[meta.key] ?? 2;
  const grupos = GRUPOS_INSTRUMENTOS[panel];

  const acento = grupos
    ? (grupos.find(([, lista]) => lista[ticker])?.[2] ?? 'granos')
    : panel;

  const opcion = ([t, m]) => <option key={t} value={t}>{m.name} · {t}</option>;

  return (
    <section className="grain-chart-card">
      <div className="grain-card-head">
        <div><small>Explorador histórico</small><h2>{titulo}</h2></div>
        <select className="chart-sel" value={ticker} onChange={(e) => onTicker(e.target.value)}>
          {grupos
            ? grupos.map(([etiqueta, lista]) => (
              <optgroup key={etiqueta} label={etiqueta}>
                {Object.entries(lista).map(opcion)}
              </optgroup>
            ))
            : Object.entries(INSTRUMENTOS[panel]).map(opcion)}
        </select>
      </div>

      <div className="grain-chart-snapshot">
        <span className="gcs-icon"><i className={`fas ${meta.icon}`} /></span>
        <div><small>{meta.market}</small><strong>{meta.name}</strong></div>
        <div className="gcs-price">
          <small>Último</small>
          <strong>{precio != null ? `$${precio.toFixed(dec)}${meta.unit}` : 'Histórico'}</strong>
        </div>
        <div className="gcs-change">
          <small>Variación mensual</small>
          <strong className={pct == null ? '' : pct >= 0 ? 'up' : 'down'}>
            {pct != null ? fmtPct(pct) : 'Consulta gráfica'}
          </strong>
        </div>
        <div className="gcs-status"><i /> Mercado de referencia</div>
      </div>

      <div className="grain-chart-toolbar">
        <div className="grain-view-switch">
          <span>Vista</span>
          {MODOS.map(([id, icono, texto]) => (
            <button key={id} type="button" className={modo === id ? 'active' : ''} onClick={() => onModo(id)}>
              <i className={`fas ${icono}`} /> {texto}
            </button>
          ))}
        </div>
        <div className="grain-period-control">
          <span>Periodo</span>
          <div className="chart-intervals">
            {RANGOS.map(([id, texto]) => (
              <button key={id} type="button" className={`chart-int-btn${rango === id ? ' active' : ''}`} onClick={() => onRango(id)}>
                {texto}
              </button>
            ))}
          </div>
        </div>
      </div>

      {listo
        ? <MktChart ticker={ticker} rango={rango} modo={modo} panel={acento} />
        : <div className="grain-chart-canvas" />}
    </section>
  );
}

export function useValorAnimado(valor, ms = 400) {
  const [mostrado, setMostrado] = useState(valor);
  const desde = useRef(valor);

  useEffect(() => {
    const sinMovimiento = typeof window !== 'undefined'
      && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const fin = valor;
    const ini = desde.current;

    if (sinMovimiento || !Number.isFinite(ini) || !Number.isFinite(fin) || ini === fin) {
      desde.current = fin;
      setMostrado(fin);
      return undefined;
    }

    let raf;
    const t0 = performance.now();
    const paso = (t) => {
      const p = Math.min(1, (t - t0) / ms);
      const e = 1 - (1 - p) ** 3;
      const actual = ini + (fin - ini) * e;
      desde.current = actual;
      setMostrado(actual);
      if (p < 1) raf = requestAnimationFrame(paso);
      else { desde.current = fin; setMostrado(fin); }
    };
    raf = requestAnimationFrame(paso);
    return () => cancelAnimationFrame(raf);
  }, [valor, ms]);

  return mostrado;
}

export function SalidaSim({ icono, titulo, valor, base, unidad, cuenta, nota, destacado, formato, etiquetaBase = 'Frente a hoy' }) {
  const animado = useValorAnimado(valor);
  const delta = Number.isFinite(base) && base !== 0 ? ((valor - base) / base) * 100 : null;
  const hayCambio = delta != null && Math.abs(delta) >= 0.5;

  return (
    <article className={`mkt-sim-salida${destacado ? ' es-total' : ''}`}>
      <header>
        <span className="mkt-sim-icono"><i className={`fas ${icono}`} aria-hidden="true" /></span>
        <h4>{titulo}</h4>
        {hayCambio && (
          <span className={`mkt-sim-delta ${delta > 0 ? 'es-sube' : 'es-baja'}`}>
            <i className={`fas ${delta > 0 ? 'fa-arrow-trend-up' : 'fa-arrow-trend-down'}`} aria-hidden="true" />
            {delta > 0 ? '+' : ''}{delta.toFixed(1)}%
          </span>
        )}
      </header>
      <strong>{formato(animado)}<em>{unidad}</em></strong>
      <code className="mkt-sim-cuenta">{cuenta}</code>
      <p>
        {nota}
        {hayCambio && (
          <span className="mkt-sim-vs">
            {' '}{etiquetaBase}: <b>{formato(base)}</b>.
          </span>
        )}
      </p>
    </article>
  );
}

export function Termometro({ icono, titulo, valor, niveles, nota, sentido = 'alto-malo' }) {
  const i = niveles.findIndex((n) => n.toLowerCase() === String(valor || '').toLowerCase());
  const pos = i < 0 ? null : i;
  const tono = pos == null ? 'nulo'
    : sentido === 'alto-bueno'
      ? ['malo', 'medio', 'bueno'][pos]
      : ['bueno', 'medio', 'malo'][pos];

  return (
    <article className={`mkt-term es-${tono}`}>
      <header>
        <span className="mkt-term-icono"><i className={`fas ${icono}`} aria-hidden="true" /></span>
        <h4>{titulo}</h4>
      </header>
      <strong>{valor || '—'}</strong>
      <ol className="mkt-term-escala" aria-label={`Escala: ${niveles.join(', ')}`}>
        {niveles.map((n, k) => (
          <li key={n} className={k === pos ? 'is-activo' : undefined} aria-current={k === pos ? 'true' : undefined}>
            <i aria-hidden="true" />
            <span>{n}</span>
          </li>
        ))}
      </ol>
      <p>{nota}</p>
    </article>
  );
}
