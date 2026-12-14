import { diasDelCot } from '../../lib/mercados.js';
import { mxnFmt } from '../../lib/mercadosDatos.js';

function MiniSerie({ valores, etiqueta }) {
  const W = 220;
  const H = 44;
  const P = 4;
  const min = Math.min(...valores);
  const max = Math.max(...valores);
  const span = max - min || 1;
  const x = (i) => P + (i * (W - P * 2)) / (valores.length - 1);
  const y = (v) => H - P - ((v - min) / span) * (H - P * 2);

  const linea = valores.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join(' ');
  const area = `${linea} L${x(valores.length - 1).toFixed(1)} ${H} L${x(0).toFixed(1)} ${H} Z`;

  return (
    <svg className="oi-spark" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={etiqueta}>
      <path className="oi-spark-area" d={area} />
      <path className="oi-spark-linea" d={linea} vectorEffect="non-scaling-stroke" />
      <circle
        className="oi-spark-hoy"
        cx={x(valores.length - 1)}
        cy={y(valores[valores.length - 1])}
        r="2.6"
      />
    </svg>
  );
}

export default function PanelOpenInterest({ oi, nota }) {
  if (!oi) return null;
  const rezago = diasDelCot(oi.fecha);
  const id = `oi-${oi.familia}-t`;

  return (
    <section className="oi-panel" aria-labelledby={id}>
      <header className="oi-head">
        <div>
          <span className="grain-outlook-kicker">
            <i className="fas fa-layer-group" aria-hidden="true" /> Estructura del mercado
          </span>
          <h3 id={id}>Interés abierto: cuánto dinero sigue comprometido</h3>
          <p>
            El <b>interés abierto</b> son los contratos que siguen vivos, no los que se
            operaron hoy: solo sube cuando entran un comprador y un vendedor nuevos a la
            vez, así que mide <b>compromiso</b> y no actividad. Al lado va quién lo tiene
            —fondos, industria o pequeños—, que es lo que convierte el número en una lectura.
            {nota && <> {nota}</>}
          </p>
        </div>
        <div className="oi-sello">
          <small>CFTC · COT</small>
          <b>{oi.fecha}</b>
          <small>
            {rezago != null ? `${rezago} ${rezago === 1 ? 'día' : 'días'} de rezago` : 'corte semanal'}
          </small>
        </div>
      </header>

      <div className="oi-grid">
        {oi.contratos.map((g) => (
          <article className="oi-card" key={g.clave}>
            <header className="oi-card-head">
              <h4>{g.nombre}</h4>
              <span className="oi-contrato">{g.contrato}</span>
            </header>

            <div className="oi-cifra">
              <strong>{mxnFmt(g.oi)}</strong>
              <em>contratos abiertos</em>
              <span className="oi-var">
                <i
                  className={`fas ${g.oiVar >= 0 ? 'fa-arrow-up' : 'fa-arrow-down'}`}
                  aria-hidden="true"
                />
                {g.oiVar >= 0 ? '+' : ''}{g.oiVar.toFixed(1)}% en la semana
              </span>
            </div>

            <MiniSerie
              valores={g.serie.map((p) => p.oi)}
              etiqueta={`Interés abierto de ${g.nombre.toLowerCase()}, últimas ${g.serie.length} semanas`}
            />
            {g.rangoOi && (
              <p className="oi-rango">
                Rango del año: {mxnFmt(g.rangoOi.min)} – {mxnFmt(g.rangoOi.max)} ·
                hoy en el <b>{g.rangoOi.pct.toFixed(0)}%</b> de esa banda.
              </p>
            )}

            <div className="oi-cats">
              <div className="oi-cats-cab">
                <span>Posición neta</span>
                <span>corto ← → largo</span>
                <span>semana</span>
              </div>
              {g.categorias.map((c) => (
                <div className="oi-cat" key={c.clave} title={c.ayuda}>
                  <span className="oi-cat-nombre">{c.nombre}</span>
                  <b className={c.neto >= 0 ? 'es-largo' : 'es-corto'}>
                    {c.neto >= 0 ? '+' : '−'}{mxnFmt(Math.abs(c.neto))}
                  </b>
                  <span className="oi-barra">
                    <i
                      className={c.neto >= 0 ? 'es-largo' : 'es-corto'}
                      style={{ width: `${(Math.abs(c.neto) / g.escalaNeto) * 50}%` }}
                    />
                  </span>
                  <small className={c.cambio >= 0 ? 'es-largo' : 'es-corto'}>
                    {c.cambio >= 0 ? '+' : '−'}{mxnFmt(Math.abs(c.cambio))}
                  </small>
                </div>
              ))}
            </div>

            <p className="oi-lectura"><i className="fas fa-quote-left" aria-hidden="true" />{g.lectura}</p>
          </article>
        ))}
      </div>

      <p className="mkt-sim-pie">
        <i className="fas fa-triangle-exclamation" aria-hidden="true" />
        <span>
          <b>Es un dato semanal y con rezago.</b> La CFTC publica el COT cada viernes
          con corte al <b>martes</b> anterior, así que la foto tiene tres días cuando sale
          y hasta diez al final de la semana. Sirve para leer posicionamiento —quién está
          de qué lado y si se está moviendo—, nunca para operar sobre el precio de hoy.
          Informe <i>Legacy, futures only</i>: no incluye las opciones que valoran los
          simuladores de abajo.
        </span>
      </p>
    </section>
  );
}
