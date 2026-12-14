import { useMemo, useState } from 'react';
import {
  precioEnUnidad, simularOpcion, subyacentesDe, volatilidadHistorica,
} from '../../lib/mercados.js';
import { mxnFmt } from '../../lib/mercadosDatos.js';
import { SalidaSim } from './MercadosPiezas.jsx';

const COPIA_FAMILIA = {
  granos: {
    etiquetaSelect: 'Grano',
    elige: 'el grano',
    vendedor: 'productor',
    comprador: 'importador',
    compradores: 'el importador, el engordador, el molino',
    queSeCubre: 'cubrir cosecha',
    queSeCompra: 'grano',
  },
  proteinas: {
    etiquetaSelect: 'Proteína',
    elige: 'la proteína',
    vendedor: 'engordador',
    comprador: 'empacador',
    compradores: 'el empacador, el procesador, la cadena que compra carne',
    queSeCubre: 'cubrir una engorda',
    queSeCompra: 'carne',
  },
};

const COPIA_OPCION = {
  put: {
    iconoKicker: 'fa-umbrella',
    kicker: (f) => `Cobertura de venta · ${f.vendedor}`,
    titulo: 'Qué cuesta ponerle un suelo a tu precio',
    intro: (f) => (
      <>
        Un <b>put</b> te paga la caída si el mercado se hunde y te deja la subida si no.
        Elige {f.elige}, hasta dónde quieres protegerte y cuánto volumen tienes:
        el simulador calcula la <b>prima</b>, el <b>precio mínimo</b> que te queda
        garantizado y lo que cuesta la cobertura completa.
      </>
    ),
    presets: (f) => [
      [90, 'Barata', '90%', 'Solo cubre caídas fuertes: prima baja, suelo lejos'],
      [95, 'Habitual', '95%', `El equilibrio que más se usa para ${f.queSeCubre}`],
      [100, 'Completa', '100%', 'Protege desde el precio de hoy: la prima más cara'],
    ],
    strikeIni: 95,
    strikeMin: 70,
    strikeMax: 110,
    strikeLbl: 'Precio protegido',
    strikeAyuda: (k) => (k >= 100
      ? 'protege desde el primer centavo de caída.'
      : `empieza a pagar cuando el mercado cae más de un ${100 - k}%.`),
    volumenQue: 'Cuántas toneladas quieres cubrir.',
    primaTitulo: 'Prima del put',
    limiteIcono: 'fa-hand-holding-dollar',
    limiteTitulo: 'Precio mínimo garantizado',
    limiteCuenta: (s) => `${s.strikeMT.toFixed(2)} strike − ${s.primaMT.toFixed(2)} prima`,
    limiteNota: (s) => `Un ${Math.abs(s.limitePct).toFixed(1)}% por debajo del futuro de hoy. `
      + 'Por aquí no bajas, pases lo que pases.',
    probCuenta: (s) => `N(−d₂) · delta ${s.delta.toFixed(3)}`,
    colPago: 'Paga el put',
    diferencia: (e) => e.efectivo - e.sinCobertura,
    escenarioPie: 'no caiga',
    sesgo: (f) => `los strikes bajos —los que compra un ${f.vendedor}—`,
  },
  call: {
    iconoKicker: 'fa-cart-shopping',
    kicker: (f) => `Cobertura de compra · ${f.comprador}`,
    titulo: 'Qué cuesta ponerle un techo a tu precio',
    intro: (f) => (
      <>
        Un <b>call</b> te paga la subida si el mercado se dispara y te deja la baja si no.
        Es la cobertura del que <b>compra</b> {f.queSeCompra} —{f.compradores}—:
        elige {f.elige}, hasta dónde aguantas que suba y cuánto volumen
        necesitas, y el simulador calcula la <b>prima</b>, el <b>precio máximo</b> que te
        queda garantizado y lo que cuesta la cobertura completa.
      </>
    ),
    presets: () => [
      [110, 'Barata', '110%', 'Solo cubre subidas fuertes: prima baja, techo lejos'],
      [105, 'Habitual', '105%', 'El equilibrio que más se usa para cubrir compras'],
      [100, 'Completa', '100%', 'Protege desde el precio de hoy: la prima más cara'],
    ],
    strikeIni: 105,
    strikeMin: 90,
    strikeMax: 130,
    strikeLbl: 'Precio tope',
    strikeAyuda: (k) => (k <= 100
      ? 'protege desde el primer centavo de subida.'
      : `empieza a pagar cuando el mercado sube más de un ${k - 100}%.`),
    volumenQue: 'Cuántas toneladas necesitas comprar.',
    primaTitulo: 'Prima del call',
    limiteIcono: 'fa-file-invoice-dollar',
    limiteTitulo: 'Precio máximo garantizado',
    limiteCuenta: (s) => `${s.strikeMT.toFixed(2)} strike + ${s.primaMT.toFixed(2)} prima`,
    limiteNota: (s) => `Un ${Math.abs(s.limitePct).toFixed(1)}% por encima del futuro de hoy. `
      + 'Por aquí no subes, pase lo que pase.',
    probCuenta: (s) => `N(d₂) · delta ${s.delta.toFixed(3)}`,
    colPago: 'Paga el call',
    diferencia: (e) => e.sinCobertura - e.efectivo,
    escenarioPie: 'no suba',
    sesgo: (f) => `los strikes altos —los que compra un ${f.comprador}—`,
  },
};

export function useSimuladorOpcion(tipo, familia, fuente, fx) {
  const inicial = subyacentesDe(familia)[0][0];
  const [subyacente, setSubyacente] = useState(inicial);
  const [strike, setStrike] = useState(COPIA_OPCION[tipo].strikeIni);
  const [meses, setMeses] = useState(6);
  const [vol, setVol] = useState(null);
  const [tasa, setTasa] = useState(4.5);
  const [ton, setTon] = useState(500);

  const dato = fuente?.[subyacente];
  const volHist = useMemo(() => volatilidadHistorica(dato?.hist), [dato]);
  const volUsada = vol ?? (volHist != null ? Math.round(volHist * 10) / 10 : 25);

  const comun = useMemo(
    () => ({ tipo, subyacente, precio: dato?.precio, meses, vol: volUsada, tasa, toneladas: ton, fx }),
    [tipo, subyacente, dato?.precio, meses, volUsada, tasa, ton, fx],
  );
  const sim = useMemo(
    () => simularOpcion({ ...comun, strikePct: strike }),
    [comun, strike],
  );
  const base = useMemo(
    () => simularOpcion({ ...comun, strikePct: 100 }),
    [comun],
  );

  return {
    familia, subyacente, strike, meses, vol, tasa, ton,
    setStrike, setMeses, setVol, setTasa, setTon,
    elegirSubyacente: (k) => { setSubyacente(k); setVol(null); },
    volHist, volUsada, sim, base,
  };
}

export function SimuladorOpcion({ tipo, s }) {
  const c = COPIA_OPCION[tipo];
  const f = COPIA_FAMILIA[s.familia];
  const { sim, base } = s;
  if (!sim) return null;

  const id = `${s.familia}-${tipo}-sim-t`;

  return (
    <section className="mkt-sim es-granos" aria-labelledby={id}>
      <header className="mkt-sim-head">
        <div>
          <span className="grain-outlook-kicker">
            <i className={`fas ${c.iconoKicker}`} aria-hidden="true" /> {c.kicker(f)}
          </span>
          <h3 id={id}>{c.titulo}</h3>
          <p>{c.intro(f)}</p>
        </div>
        <div className="mkt-sim-moneda">
          <label>
            <span>{f.etiquetaSelect}</span>
            <select value={s.subyacente} onChange={(e) => s.elegirSubyacente(e.target.value)}>
              {subyacentesDe(s.familia).map(([k, g]) => (
                <option key={k} value={k}>{g.nombre}</option>
              ))}
            </select>
          </label>
          <small>
            Futuro hoy: ${sim.futuroMT.toFixed(2)}/MT
            {sim.unidad && ` · ${precioEnUnidad(sim.unidad, sim.precioUnidad)}`}
          </small>
        </div>
      </header>

      <div className="mkt-sim-cuerpo">
        <div className="mkt-sim-controles">
          <div className="mkt-sim-grupo">
            <h4><i className="fas fa-shield-halved" aria-hidden="true" /> La cobertura</h4>
            <p className="mkt-sim-que">
              Hasta dónde quieres protegerte y por cuánto tiempo. Un strike más{' '}
              {tipo === 'put' ? 'alto' : 'bajo'} protege antes y cuesta más.
            </p>
            <div className="mkt-sim-presets">
              {c.presets(f).map(([v, txt, delta, ayuda]) => (
                <button
                  key={v}
                  type="button"
                  title={ayuda}
                  className={s.strike === v ? 'is-activo' : undefined}
                  onClick={() => s.setStrike(v)}
                >
                  {txt}<em>{delta}</em>
                </button>
              ))}
            </div>
            <label className="mkt-sim-slider">
              <span className="mkt-sim-lbl">{c.strikeLbl}<em>% del futuro de hoy</em></span>
              <input
                type="range" min={c.strikeMin} max={c.strikeMax} step="1" value={s.strike}
                onChange={(e) => s.setStrike(+e.target.value)}
              />
              <b>{s.strike}%</b>
            </label>
            <label className="mkt-sim-slider">
              <span className="mkt-sim-lbl">Plazo<em>hasta el vencimiento</em></span>
              <input
                type="range" min="1" max="12" step="1" value={s.meses}
                onChange={(e) => s.setMeses(+e.target.value)}
              />
              <b>{s.meses} m</b>
            </label>
            <p className="mkt-sim-ayuda">
              Strike: ${sim.strikeMT.toFixed(2)}/MT
              {sim.unidad && ` (${precioEnUnidad(sim.unidad, sim.strikeUnidad)})`}
              {' — '}
              {c.strikeAyuda(s.strike)}
            </p>
          </div>

          <div className="mkt-sim-grupo">
            <h4><i className="fas fa-weight-hanging" aria-hidden="true" /> Tu volumen</h4>
            <p className="mkt-sim-que">{c.volumenQue}</p>
            <label className="mkt-sim-slider">
              <span className="mkt-sim-lbl">Toneladas<em>a cubrir</em></span>
              <input
                type="range" min="50" max="10000" step="50" value={s.ton}
                onChange={(e) => s.setTon(+e.target.value)}
              />
              <b>{mxnFmt(s.ton)}</b>
            </label>
            <p className="mkt-sim-ayuda">
              Son <b>{sim.contratos.toFixed(1)} contratos</b> del CME: cada uno son{' '}
              {mxnFmt(sim.unidadesPorContrato)} {sim.unidadLarga}, o sea{' '}
              {sim.toneladasPorContrato.toFixed(1)} toneladas de {sim.nombre.toLowerCase()}.
              El mercado solo vende contratos enteros.
            </p>
          </div>

          <div className="mkt-sim-grupo">
            <h4><i className="fas fa-wave-square" aria-hidden="true" /> Los supuestos</h4>
            <p className="mkt-sim-que">
              Los dos números que no vienen del tablero. Cámbialos si tienes una
              referencia mejor.
            </p>
            <label className="mkt-sim-slider">
              <span className="mkt-sim-lbl">Volatilidad<em>% anual</em></span>
              <input
                type="range" min="5" max="80" step="0.5" value={s.volUsada}
                onChange={(e) => s.setVol(+e.target.value)}
              />
              <b>{s.volUsada.toFixed(1)}%</b>
            </label>
            <label className="mkt-sim-slider">
              <span className="mkt-sim-lbl">Tasa de interés<em>% anual, USD</em></span>
              <input
                type="range" min="0" max="12" step="0.25" value={s.tasa}
                onChange={(e) => s.setTasa(+e.target.value)}
              />
              <b>{s.tasa.toFixed(2)}%</b>
            </label>
            <p className="mkt-sim-ayuda">
              {s.volHist != null ? (
                <>
                  La histórica {sim.de} es{' '}
                  <b>{s.volHist.toFixed(1)}%</b>, calculada con los seis meses de la
                  serie —son cinco rendimientos, así que es orientativa—.
                  {s.vol != null && (
                    <>
                      {' '}
                      <button type="button" className="put-reset" onClick={() => s.setVol(null)}>
                        Volver a la histórica
                      </button>
                    </>
                  )}
                </>
              ) : (
                <>
                  No hay serie suficiente para calcular la volatilidad de {sim.nombre.toLowerCase()}:
                  el <b>25%</b> es solo un punto de partida, no un dato de mercado. Ajústalo.
                </>
              )}
            </p>
          </div>
        </div>

        <div className="mkt-sim-salidas">
          <SalidaSim
            icono="fa-receipt"
            titulo={c.primaTitulo}
            valor={sim.primaMT}
            base={base?.primaMT}
            unidad={`USD por tonelada${sim.unidad ? ` · ${precioEnUnidad(sim.unidad, sim.primaUnidad, 3)}` : ''}`}
            cuenta={`Black-76 · F ${sim.futuroMT.toFixed(2)} · K ${sim.strikeMT.toFixed(2)} · σ ${s.volUsada.toFixed(1)}% · ${s.meses}m`}
            nota={`Es el ${sim.costoPct.toFixed(1)}% del valor de la tonelada.`}
            formato={(v) => `$${v.toFixed(2)}`}
            etiquetaBase="Protegiendo el 100%"
          />
          <SalidaSim
            icono={c.limiteIcono}
            titulo={c.limiteTitulo}
            valor={sim.limiteMT}
            base={base?.limiteMT}
            unidad="USD por tonelada"
            cuenta={c.limiteCuenta(sim)}
            nota={c.limiteNota(sim)}
            formato={(v) => `$${v.toFixed(2)}`}
            etiquetaBase="Protegiendo el 100%"
            destacado
          />
          <SalidaSim
            icono="fa-sack-dollar"
            titulo="Costo de la cobertura"
            valor={sim.costoTotal}
            base={base?.costoTotal}
            unidad={sim.costoTotalMxn != null ? `USD · ${mxnFmt(sim.costoTotalMxn)} MXN` : 'USD'}
            cuenta={`${sim.primaMT.toFixed(2)} × ${mxnFmt(s.ton)} toneladas`}
            nota="Se paga por adelantado y no se recupera, ejerzas o no."
            formato={(v) => `$${mxnFmt(v)}`}
            etiquetaBase="Protegiendo el 100%"
          />
          <SalidaSim
            icono="fa-percent"
            titulo="Probabilidad de ejercerlo"
            valor={sim.probEjercicio}
            base={base?.probEjercicio}
            unidad="implícita en el precio"
            cuenta={c.probCuenta(sim)}
            nota="Es la probabilidad neutral al riesgo que implica la propia fórmula, no un pronóstico del mercado físico."
            formato={(v) => `${v.toFixed(1)}%`}
            etiquetaBase="Protegiendo el 100%"
          />
        </div>
      </div>

      <div className="put-esc-marco">
        <h4 className="put-esc-titulo">
          <i className="fas fa-table-list" aria-hidden="true" /> Qué pasa en cada escenario
        </h4>
        <div className="put-esc-scroll">
          <table className="put-esc">
            <thead>
              <tr>
                <th scope="col">Si el mercado…</th>
                <th scope="col">Futuro<em>USD/MT</em></th>
                <th scope="col">Sin cobertura<em>USD/MT</em></th>
                <th scope="col">{c.colPago}<em>USD/MT</em></th>
                <th scope="col">Con cobertura<em>USD/MT</em></th>
                <th scope="col">Diferencia<em>USD/MT</em></th>
              </tr>
            </thead>
            <tbody>
              {sim.escenarios.map((e) => {
                const dif = c.diferencia(e);
                return (
                  <tr key={e.mov} className={e.mov === 0 ? 'es-hoy' : undefined}>
                    <th scope="row">
                      {e.mov === 0 ? 'se queda igual' : e.mov < 0 ? `cae ${Math.abs(e.mov)}%` : `sube ${e.mov}%`}
                    </th>
                    <td>{e.futuroFinal.toFixed(2)}</td>
                    <td>{e.sinCobertura.toFixed(2)}</td>
                    <td className={e.pago > 0 ? 'es-paga' : undefined}>
                      {e.pago > 0 ? `+${e.pago.toFixed(2)}` : '—'}
                    </td>
                    <td><b>{e.efectivo.toFixed(2)}</b></td>
                    <td className={dif >= 0 ? 'es-favor' : 'es-contra'}>
                      {dif >= 0 ? '+' : ''}{dif.toFixed(2)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="put-esc-pie">
          La cobertura cuesta ${sim.primaMT.toFixed(2)}/MT pase lo que pase: por eso la
          última columna es negativa mientras el mercado {c.escenarioPie}. Se paga por no
          tener que adivinar cuál de estas filas va a ocurrir.
        </p>
      </div>

      <p className="mkt-sim-pie">
        <i className="fas fa-triangle-exclamation" aria-hidden="true" />
        <span>
          <b>Es una prima teórica, no una cotización.</b> El proyecto no tiene ningún
          feed de primas de opciones: esto es Black-76 sobre el futuro que sí cotiza,
          con la volatilidad calculada de su propia serie. El mercado real cobra más,
          por la horquilla y porque {c.sesgo(f)} se pagan con sobreprecio. Además
          Black-76 valora una opción europea y las del CME son americanas, así que
          esta cifra es un <b>suelo</b> de lo que te van a pedir, nunca un techo.
          Para operar, pide la prima a tu bróker.
        </span>
      </p>
    </section>
  );
}
