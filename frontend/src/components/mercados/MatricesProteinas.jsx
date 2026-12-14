import { useMemo, useState } from 'react';
import { nombreEs } from '../../lib/paises-es.js';
import {
  ALT_SIN_MEDIR, ANIO as ANIO_PROT, DIETA_MUNDO, FAMILIAS_ALT, topesColumna,
} from '../../lib/proteinas-mapa.js';

const COLS_MATRIZ = [
  { id: 'prod', txt: 'Produce', uni: 'Mt', ancla: 'pm-prod' },
  { id: 'cons', txt: 'Consume', uni: 'Mt', ancla: 'pm-cons' },
  { id: 'auto', txt: 'Autosuf.', uni: '%' },
  { id: 'kg', txt: 'Por persona', uni: 'kg/año' },
];

export function MatrizProteinas({ filas, mundo, proteinas: catalogo }) {
  const [orden, setOrden] = useState({ col: 'prod', dir: -1 });

  const ordenadas = useMemo(() => {
    const valor = (f) => {
      if (orden.col === 'ne') return nombreEs(f.ne);
      if (COLS_MATRIZ.some((c) => c.id === orden.col)) return f[orden.col] ?? -1;
      return f.porProteina[orden.col]?.prod ?? -1;
    };
    return [...filas].sort((a, b) => {
      const va = valor(a);
      const vb = valor(b);
      return typeof va === 'string' ? orden.dir * va.localeCompare(vb, 'es') : orden.dir * (va - vb);
    });
  }, [filas, orden]);

  const ordenar = (col) => setOrden((o) => (
    o.col === col ? { col, dir: -o.dir } : { col, dir: col === 'ne' ? 1 : -1 }
  ));

  const aria = (col) => (orden.col !== col ? 'none' : orden.dir === 1 ? 'ascending' : 'descending');
  const Cabecera = ({ col, clase, children }) => (
    <th className={`${clase || ''}${orden.col === col ? ' es-orden' : ''}`} aria-sort={aria(col)} scope="col">
      <button type="button" onClick={() => ordenar(col)}>
        {children}
        <i className={`fas ${orden.col !== col ? 'fa-sort' : orden.dir === 1 ? 'fa-sort-up' : 'fa-sort-down'}`} aria-hidden="true" />
      </button>
    </th>
  );

  const mt = (v) => (
    v >= 10 ? v.toFixed(0)
      : v >= 1 ? v.toFixed(1)
        : v >= 0.01 ? v.toFixed(2)
          : v > 0 ? '<0.01' : '0'
  );

  const Fila = ({ f, destacada }) => (
    <tr className={destacada || undefined}>
      <th className="pm-pais" scope="row">{f.ne === 'MUNDO' ? 'Mundo' : nombreEs(f.ne)}</th>
      <td className="pm-prod"><span className="pm-monto">{mt(f.prod)}</span></td>
      <td className="pm-cons"><span className="pm-monto">{mt(f.cons)}</span></td>
      <td className="pm-auto">
        {f.auto != null ? (
          <>
            <span className="pm-monto">{f.auto.toFixed(0)}<em>%</em></span>
            <span className="pm-auto-barra">
              <i style={{ width: `${Math.min(100, (f.auto / 200) * 100)}%` }} />
              <u aria-hidden="true" />
            </span>
          </>
        ) : <span className="pm-nulo">—</span>}
      </td>
      <td className="pm-kg"><span className="pm-monto">{f.kg != null ? f.kg.toFixed(0) : '—'}</span></td>
      {catalogo.map(([clave]) => {
        const c = f.porProteina[clave];
        return (
          <td key={clave} className="pm-esp">
            {c.prod > 0 || c.cons > 0 ? (
              <>
                <span className="pm-monto">{mt(c.prod)}</span>
                <span className="pm-sub">come {mt(c.cons)}</span>
              </>
            ) : <span className="pm-nulo">—</span>}
          </td>
        );
      })}
    </tr>
  );

  return (
    <div className="grain-table-scroll pm-scroll">
      <table className="pm-matriz">
        <caption>Producción y consumo de carne y huevo por país, en millones de toneladas. Pulsa una cabecera para ordenar.</caption>
        <thead>
          <tr>
            <Cabecera col="ne" clase="pm-pais">País</Cabecera>
            {COLS_MATRIZ.map((c) => (
              <Cabecera key={c.id} col={c.id} clase={c.ancla}>
                {c.txt}<small>{c.uni}</small>
              </Cabecera>
            ))}
            {catalogo.map(([clave, nombre]) => (
              <Cabecera key={clave} col={clave} clase="pm-esp">
                {nombre}<small>Mt</small>
              </Cabecera>
            ))}
          </tr>
        </thead>
        <tbody>
          <Fila f={mundo} destacada="es-mundo" />
          {ordenadas.map((f) => <Fila key={f.ne} f={f} destacada={f.ne === 'Mexico' ? 'es-mexico' : null} />)}
        </tbody>
      </table>
    </div>
  );
}

export function CatalogoAlt({ mundo }) {
  return (
    <>
      <ol className="ca-grid">
        {FAMILIAS_ALT.map((f) => {
          const g = mundo.g[f.clave];
          const pct = mundo.pct[f.clave];
          return (
            <li key={f.clave} className={`ca-ficha es-${f.grupo} fam-${f.clave}`}>
              <header>
                <span className="ca-icono"><i className={`fas ${f.icono}`} aria-hidden="true" /></span>
                <div>
                  <h4>{f.nombre}</h4>
                  <p className="ca-que">{f.que}</p>
                </div>
              </header>

              <div className="ca-cifra">
                <strong>{g != null ? g.toFixed(2) : '—'}<em>g/día</em></strong>
                <span>
                  <i style={{ width: `${Math.min(100, (pct ?? 0) * 2.4)}%` }} />
                </span>
                <b>{pct != null ? `${pct.toFixed(1)}%` : '—'}<small> de la proteína mundial</small></b>
              </div>

              {f.detalle && (
                <ul className="ca-detalle">
                  {f.detalle.map(([clave, etiqueta]) => (
                    <li key={clave}>
                      <span>{etiqueta}</span>
                      <b>{mundo.g[f.clave] && DIETA_MUNDO[clave] != null ? `${DIETA_MUNDO[clave].toFixed(2)} g` : '—'}</b>
                      <em>
                        {DIETA_MUNDO[clave] != null && mundo.g[f.clave]
                          ? `${((DIETA_MUNDO[clave] / mundo.g[f.clave]) * 100).toFixed(0)}% de la familia`
                          : ''}
                      </em>
                    </li>
                  ))}
                </ul>
              )}

              <p className="ca-lectura">{f.lectura}</p>
              <p className="ca-mercado"><i className="fas fa-chart-line" aria-hidden="true" />{f.mercado}</p>

              <span className={`ca-tag es-${f.grupo}`}>
                {f.grupo === 'sustituta' ? 'Sustituye a la carne' : 'Proteína de acompañamiento'}
              </span>
            </li>
          );
        })}
      </ol>

      <div className="ca-sinmedir">
        <h4>
          <i className="fas fa-circle-question" aria-hidden="true" />
          Y las que existen pero la FAO no mide
        </h4>
        <p>
          Estas cuatro son las que suelen llamarse «proteínas alternativas» en el
          sector, y ninguna tiene fila propia en las hojas de balance. No se les pone
          cifra por país porque no la hay: lo que circula son estimaciones de
          consultora que no se pueden poner en la misma tabla que lo demás.
        </p>
        <ol>
          {ALT_SIN_MEDIR.map((a) => (
            <li key={a.nombre}>
              <span className="ca-sm-icono"><i className={`fas ${a.icono}`} aria-hidden="true" /></span>
              <div>
                <b>{a.nombre}</b>
                <em>{a.que}</em>
                <small><i className="fas fa-ban" aria-hidden="true" /> {a.porque}</small>
              </div>
            </li>
          ))}
        </ol>
      </div>
    </>
  );
}

const BANDAS_CALOR = 5;

export function MatrizAlternativas({ filas, mundo }) {
  const [orden, setOrden] = useState({ col: 'pctNoGanadera', dir: -1 });
  const [unidad, setUnidad] = useState('g');
  const [busca, setBusca] = useState('');

  const visibles = useMemo(() => {
    const q = busca.trim().toLowerCase();
    const plano = (s) => s.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
    const filtradas = q ? filas.filter((f) => plano(f.pais).includes(plano(q))) : filas;

    const valor = (f) => {
      if (orden.col === 'pais') return f.pais;
      if (f.g[orden.col] !== undefined) return f.g[orden.col] ?? -1;
      return f[orden.col] ?? -1;
    };
    return [...filtradas].sort((a, b) => {
      const va = valor(a);
      const vb = valor(b);
      return typeof va === 'string' ? orden.dir * va.localeCompare(vb, 'es') : orden.dir * (va - vb);
    });
  }, [filas, orden, busca]);

  const topes = useMemo(() => topesColumna(filas), [filas]);

  const ordenar = (col) => setOrden((o) => (
    o.col === col ? { col, dir: -o.dir } : { col, dir: col === 'pais' ? 1 : -1 }
  ));

  const aria = (col) => (orden.col !== col ? 'none' : orden.dir === 1 ? 'ascending' : 'descending');
  const Cabecera = ({ col, clase, children, titulo }) => (
    <th className={`${clase || ''}${orden.col === col ? ' es-orden' : ''}`} aria-sort={aria(col)} scope="col" title={titulo}>
      <button type="button" onClick={() => ordenar(col)}>
        {children}
        <i className={`fas ${orden.col !== col ? 'fa-sort' : orden.dir === 1 ? 'fa-sort-up' : 'fa-sort-down'}`} aria-hidden="true" />
      </button>
    </th>
  );

  const gr = (v) => (v == null ? null : v >= 10 ? v.toFixed(1) : v.toFixed(2));

  const Celda = ({ fila, fam }) => {
    const v = fila.g[fam.clave];
    if (v == null) return <td className={`ma-cel fam-${fam.clave}`}><span className="ma-nulo">—</span></td>;

    const tope = topes[fam.clave] || 1;
    const banda = Math.min(BANDAS_CALOR, Math.ceil(Math.sqrt(v / tope) * BANDAS_CALOR)) || 1;
    const esDom = fila.dominante?.clave === fam.clave;

    return (
      <td
        className={`ma-cel fam-${fam.clave} ma-b${banda}${esDom ? ' es-dominante' : ''}`}
        title={esDom ? `${fam.nombre}: la mayor fuente alternativa de ${fila.pais}` : undefined}
      >
        <span className="ma-val">
          {unidad === 'g' ? gr(v) : fila.pct[fam.clave].toFixed(1)}
          <em>{unidad === 'g' ? 'g' : '%'}</em>
        </span>
      </td>
    );
  };

  const Fila = ({ f, destacada }) => (
    <tr className={destacada || undefined}>
      <th className="ma-pais" scope="row">
        {f.pais}
        {f.dominante && <small>{f.dominante.corto}</small>}
      </th>
      <td className="ma-no-gan">
        <span className="ma-val">{f.pctNoGanadera.toFixed(0)}<em>%</em></span>
        <span className="ma-ng-barra" aria-hidden="true">
          <i className="es-veg" style={{ width: `${(f.total ? ((f.noGanadera - (f.g.pescado || 0) - (f.g.alga || 0)) / f.total) * 100 : 0)}%` }} />
          <i className="es-agua" style={{ width: `${(f.total ? (((f.g.pescado || 0) + (f.g.alga || 0)) / f.total) * 100 : 0)}%` }} />
        </span>
      </td>
      <td className="ma-total"><span className="ma-val">{f.total.toFixed(0)}<em>g</em></span></td>
      {FAMILIAS_ALT.map((fam) => <Celda key={fam.clave} fila={f} fam={fam} />)}
    </tr>
  );

  return (
    <>
      <div className="ma-controles">
        <div className="ma-busca">
          <i className="fas fa-magnifying-glass" aria-hidden="true" />
          <input
            type="search"
            value={busca}
            onChange={(e) => setBusca(e.target.value)}
            placeholder="Buscar país…"
            aria-label="Filtrar la matriz por nombre de país"
          />
        </div>
        <div className="ma-unidad" role="group" aria-label="Unidad de las celdas">
          {[['g', 'Gramos al día'], ['pct', '% de su proteína']].map(([id, txt]) => (
            <button key={id} type="button" className={unidad === id ? 'active' : ''} onClick={() => setUnidad(id)}>
              {txt}
            </button>
          ))}
        </div>
        <span className="ma-cuenta">
          {visibles.length === filas.length
            ? `${filas.length} países`
            : `${visibles.length} de ${filas.length}`}
        </span>
      </div>

      <div className="ma-leyenda">
        <span><i className="ma-sw es-veg" aria-hidden="true" /> Vegetal</span>
        <span><i className="ma-sw es-agua" aria-hidden="true" /> Acuática</span>
        <span className="ma-leyenda-calor">
          Menos
          {Array.from({ length: BANDAS_CALOR }, (_, i) => (
            <i key={i} className={`ma-sw fam-cereal ma-b${i + 1}`} aria-hidden="true" />
          ))}
          Más <small>· dentro de cada columna</small>
        </span>
        <span className="ma-leyenda-dom"><i className="ma-sw es-dom" aria-hidden="true" /> Familia dominante del país</span>
      </div>

      <div className="grain-table-scroll ma-scroll">
        <table className="ma-matriz">
          <caption>
            Proteína alternativa por país y familia, en gramos por habitante y día, año {ANIO_PROT}.
            Pulsa una cabecera para ordenar por esa columna.
          </caption>
          <thead>
            <tr>
              <Cabecera col="pais" clase="ma-pais">País</Cabecera>
              <Cabecera col="pctNoGanadera" clase="ma-no-gan" titulo="Vegetal, pescado y algas sobre el total de proteína del país">
                No ganadera<small>%</small>
              </Cabecera>
              <Cabecera col="total" clase="ma-total" titulo="Toda la proteína de la dieta, de cualquier origen">
                Dieta<small>g/día</small>
              </Cabecera>
              {FAMILIAS_ALT.map((f) => (
                <Cabecera key={f.clave} col={f.clave} clase={`ma-cel fam-${f.clave}`} titulo={f.que}>
                  {f.corto}<small>{unidad === 'g' ? 'g/día' : '% dieta'}</small>
                </Cabecera>
              ))}
            </tr>
          </thead>
          <tbody>
            <Fila f={mundo} destacada="es-mundo" />
            {visibles.map((f) => <Fila key={f.ne} f={f} destacada={f.ne === 'Mexico' ? 'es-mexico' : null} />)}
            {!visibles.length && (
              <tr className="ma-vacio">
                <td colSpan={3 + FAMILIAS_ALT.length}>
                  Ningún país coincide con «{busca}». La FAO publica {filas.length} de los 177 del mapa.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </>
  );
}
