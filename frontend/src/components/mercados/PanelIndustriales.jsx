import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  PLAZAS, PLAZAS_ENERGIA, PLAZAS_METALES, fmtMoneda, importeLocal,
} from '../../lib/plazas-granos.js';
import {
  LB_POR_MT, PRESUPUESTOS_METAL, aplicarEscenarioEnergia, estimarDiesel, impactoLabel,
} from '../../lib/mercados.js';
import { fmtPct, mxnFmt, num } from '../../lib/mercadosDatos.js';
import {
  Minigrafica, SalidaSim, TarjetaGrafica, Termometro, Variacion,
} from './MercadosPiezas.jsx';

export default function PanelIndustriales({
  hora, energia, metales, precios, mxnRate, tasas, cargando,
  tickers, setTickers, rangos, setRangos, modos, setModos, chartListo,
}) {
  const [kmFlete, setKmFlete] = useState(1000);
  const [monedaSim, setMonedaSim] = useState('MXN');
  const [fxDelta, setFxDelta] = useState(0);
  const [escenario, setEscenario] = useState(null);
  const [presetEscenario, setPresetEscenario] = useState('actual');
  const [presupuesto, setPresupuesto] = useState({ cobreT: 5, aluminioT: 20, fx: 18 });
  const [presetPresupuesto, setPresetPresupuesto] = useState('medium');

  useEffect(() => {
    if (!energia || !precios) return;
    const base = { wti: num(precios.wti, 70), gas: num(precios.gasnat, 2.5), fx: num(mxnRate, 18) };
    setEscenario(aplicarEscenarioEnergia(base, 'actual'));
    setPresupuesto((p) => ({ ...p, fx: num(mxnRate, 18) }));
  }, [energia, precios, mxnRate]);

  const aplicarPreset = useCallback((modo) => {
    if (!precios) return;
    setPresetEscenario(modo);
    setEscenario(aplicarEscenarioEnergia(
      { wti: num(precios.wti, 70), gas: num(precios.gasnat, 2.5), fx: num(mxnRate, 18) }, modo,
    ));
    setFxDelta({ relief: -3, actual: 0, stress: 6 }[modo] ?? 0);
  }, [precios, mxnRate]);

  const simulacion = useMemo(() => {
    if (!precios || !escenario) return null;
    const fxBase = num(tasas?.[monedaSim], monedaSim === 'USD' ? 1 : null);
    if (!fxBase) return null;
    const fx = fxBase * (1 + fxDelta / 100);

    const dieselGal = estimarDiesel(escenario.wti);
    const fxMxnReal = num(tasas?.MXN, num(mxnRate, 17));
    const fleteUsd = (dieselGal * 8.5) / fxMxnReal;
    const operacionUsd = dieselGal * 50 + escenario.gas * 5;

    const cobreMT = num(precios.cobre, 4.18) * LB_POR_MT;
    const aluminioMT = num(precios.aluminio, 2400);
    const costoCobre = presupuesto.cobreT * cobreMT;
    const costoAluminio = presupuesto.aluminioT * aluminioMT;
    const metalUsd = costoCobre + costoAluminio;

    const dieselHoy = estimarDiesel(num(precios.wti, 70));
    const baseHoy = {
      dieselGal: dieselHoy,
      fleteLocal: ((dieselHoy * 8.5) / fxMxnReal) * fxBase,
      operacionLocal: (dieselHoy * 50 + num(precios.gasnat, 2.5) * 5) * fxBase,
      metalLocal: (presupuesto.cobreT * cobreMT + presupuesto.aluminioT * aluminioMT) * fxBase,
    };

    return {
      fx, fxBase, dieselGal, fleteUsd, operacionUsd, metalUsd,
      cobreMT, aluminioMT, costoCobre, costoAluminio,
      parteCobre: metalUsd ? (costoCobre / metalUsd) * 100 : 0,
      baseHoy,
      local: (usd) => usd * fx,
    };
  }, [precios, escenario, presupuesto, tasas, monedaSim, fxDelta, mxnRate]);

  const cambiarPresupuesto = (campo, valor) => {
    setPresetPresupuesto('');
    setPresupuesto((p) => ({ ...p, [campo]: valor }));
  };

  const aplicarPresetPresupuesto = (modo) => {
    setPresetPresupuesto(modo);
    setPresupuesto({
      ...PRESUPUESTOS_METAL[modo],
      cobreT: PRESUPUESTOS_METAL[modo].cobre,
      aluminioT: PRESUPUESTOS_METAL[modo].aluminio,
      fx: num(mxnRate, 18),
    });
  };

  const filasEnergia = precios ? [
    { key: 'wti', name: 'Petróleo WTI', sub: 'NYMEX · New York', price: precios.wti, pct: precios.wti_pct, unit: '/bbl', dec: 2 },
    { key: 'gasnat', name: 'Gas Natural H.Hub', sub: 'NYMEX · MMBtu', price: precios.gasnat, pct: precios.gasnat_pct, unit: '/MMBtu', dec: 3 },
    { key: 'diesel', name: 'Diesel ULSD Est.', sub: 'NYMEX · Est.', price: precios.diesel, pct: precios.diesel_pct, unit: '/gal', dec: 2 },
  ] : [];

  const filasMetales = precios ? [
    { key: 'cobre', name: 'Cobre Grado A', sub: 'LME / COMEX', price: precios.cobre, pct: precios.cobre_pct, unit: '/lb', dec: 2, factor: LB_POR_MT },
    { key: 'aluminio', name: 'Aluminio Primario', sub: 'LME London', price: precios.aluminio, pct: precios.aluminio_pct, unit: '/MT', dec: 0, factor: 1 },
  ] : [];

  return (
    <div>
      <section className="energy-hero">
        <div className="grain-hero-copy">
          <div className="energy-eyebrow"><span /> VALL Industrial Intelligence · NYMEX/ICE · LME/COMEX</div>
          <h1>Energéticos &amp; Metales</h1>
          <p>Petróleo, gas y combustibles junto a cobre y aluminio: el costo de mover y el costo de construir, leídos como un solo ciclo industrial.</p>
          <div className="grain-hero-meta">
            <span><i className="fas fa-satellite-dish" /> Mercado global</span>
            <span><i className="fas fa-fire-flame-curved" /> 10 referencias monitoreadas</span>
            <span><i className="fas fa-clock" /> {hora ? `Actualizado ${hora}` : 'Actualizando…'}</span>
          </div>
        </div>
        <div className="mkt-hero-gauges">
          <div className="energy-pressure-card">
            <small>Presión logística</small>
            <strong>{energia ? `${energia.presion}/100` : '—'}</strong>
            <div><i style={{ width: `${energia?.presion ?? 0}%` }} /></div>
            <span>{energia?.etiquetaPresion || 'Calculando transmisión a costos…'}</span>
          </div>
          <div className="grain-pressure-card">
            <small>Ciclo industrial</small>
            <strong>{metales ? `${metales.score}/100` : '—'}</strong>
            <div><i style={{ width: `${metales?.score ?? 0}%` }} /></div>
            <span>{metales?.etiquetaCiclo || 'Calculando impulso…'}</span>
          </div>
        </div>
      </section>

      <h2 className="mkt-family-head mfh-energia">
        <i className="fas fa-oil-well" aria-hidden="true" />
        <span>Energéticos</span>
        <small>WTI · Gas natural · Diésel · Flete</small>
      </h2>

      <div className="grain-kpi-grid energy-kpi-grid">
        {[
          ['energy-wti', 'fa-oil-well', 'Petróleo WTI', precios?.wti, precios?.wti_pct, 2, 'Referencia de Norteamérica', precios?.wti_hist, precios?.wti_pct3m],
          ['energy-gas', 'fa-fire-flame-curved', 'Gas natural', precios?.gasnat, precios?.gasnat_pct, 3, 'Henry Hub · calefacción e industria', precios?.gasnat_hist, precios?.gasnat_pct3m],
          ['energy-diesel', 'fa-gas-pump', 'Diesel ULSD estimado', precios?.diesel, precios?.diesel_pct, 2, 'Combustible agrícola y transporte', precios?.diesel_hist, precios?.diesel_pct3m],
        ].map(([cls, icono, titulo, precio, pct, dec, nota, hist, pct3m]) => (
          <div className={`grain-kpi ${cls}`} key={cls}>
            <span className="grain-kpi-icon"><i className={`fas ${icono}`} /></span>
            <span>
              <small>{titulo}</small>
              <strong>
                {precio != null ? `$${num(precio).toFixed(dec)}` : '—'}
                {pct != null && <em className={num(pct) >= 0 ? 'up' : 'down'}> {fmtPct(pct)}</em>}
              </strong>
              <i>{nota}</i>
              {pct3m != null && (
                <b className="grain-kpi-3m">
                  <span>3 m</span>
                  <em className={num(pct3m) >= 0 ? 'up' : 'down'}>{fmtPct(pct3m)}</em>
                </b>
              )}
            </span>
            <Minigrafica datos={hist} etiqueta={titulo} />
          </div>
        ))}
        <div className="grain-kpi energy-freight">
          <span className="grain-kpi-icon"><i className="fas fa-truck-fast" /></span>
          <span><small>Flete México</small><strong>{energia ? `~${energia.flete.toFixed(0)} MXN` : '—'}</strong><i>Tonelada por cada 100 km</i></span>
        </div>
        <div className="grain-kpi energy-fx">
          <span className="grain-kpi-icon"><i className="fas fa-dollar-sign" /></span>
          <span><small>USD/MXN</small><strong>{mxnRate ? `$${num(mxnRate).toFixed(4)}` : '—'}</strong><i>Traslado del costo importado</i></span>
        </div>
      </div>

      <div className="grain-reading energy-reading">
        <span><i className="fas fa-bolt" /></span>
        <div><small>Lectura ejecutiva VALL</small><p>{energia?.lectura || 'Procesando petróleo, gas, combustibles y exposición logística…'}</p></div>
      </div>

      <h2 className="mkt-family-head mfh-metales">
        <i className="fas fa-layer-group" aria-hidden="true" />
        <span>Metales industriales</span>
        <small>Cobre · Aluminio · LME/COMEX</small>
      </h2>

      <div className="grain-kpi-grid">
        {[
          ['fa-bolt', 'Cobre Grado A', precios?.cobre, precios?.cobre_pct, 2, '/lb', 'Anticipa el ciclo global', precios?.cobre_hist, precios?.cobre_pct3m],
          ['fa-layer-group', 'Aluminio primario', precios?.aluminio, precios?.aluminio_pct, 0, '/MT', 'Energía y transformación', precios?.aluminio_hist, precios?.aluminio_pct3m],
        ].map(([icono, titulo, precio, pct, dec, unidad, nota, hist, pct3m]) => (
          <div className="grain-kpi" key={titulo}>
            <span className="grain-kpi-icon"><i className={`fas ${icono}`} /></span>
            <span>
              <small>{titulo}</small>
              <strong>
                {precio != null ? `$${num(precio).toFixed(dec)}${unidad}` : '—'}
                {pct != null && <em className={num(pct) >= 0 ? 'up' : 'down'}> {fmtPct(pct)}</em>}
              </strong>
              <i>{nota}</i>
              {pct3m != null && (
                <b className="grain-kpi-3m">
                  <span>3 m</span>
                  <em className={num(pct3m) >= 0 ? 'up' : 'down'}>{fmtPct(pct3m)}</em>
                </b>
              )}
            </span>
            <Minigrafica datos={hist} etiqueta={titulo} />
          </div>
        ))}
        <div className="grain-kpi fx">
          <span className="grain-kpi-icon"><i className="fas fa-scale-balanced" /></span>
          <span>
            <small>Ratio cobre / aluminio</small>
            <strong>{metales ? `${metales.ratio.toFixed(2)}×` : '—'}</strong>
            <i>Cobre por tonelada (×{LB_POR_MT} lb) · presión FX {metales?.presionFx || '—'}</i>
          </span>
        </div>
      </div>

      <div className="grain-reading">
        <span><i className="fas fa-industry" /></span>
        <div><small>Lectura ejecutiva VALL</small><p>{metales?.lectura || 'Procesando cobre, aluminio y ciclo industrial…'}</p></div>
      </div>

      <div className="grain-market-grid gmg-amplio">
        <TarjetaGrafica
          panel="industriales" titulo="Curva energética y de metales" precios={precios || {}}
          ticker={tickers.industriales} onTicker={(t) => setTickers((s) => ({ ...s, industriales: t }))}
          rango={rangos.industriales} onRango={(r) => setRangos((s) => ({ ...s, industriales: r }))}
          modo={modos.industriales} onModo={(m) => setModos((s) => ({ ...s, industriales: m }))}
          listo={chartListo}
        />
      </div>

      <section className="mkt-terms" aria-labelledby="mkt-terms-t">
        <header>
          <span className="grain-outlook-kicker">
            <i className="fas fa-gauge-high" aria-hidden="true" /> Estado del mercado
          </span>
          <h3 id="mkt-terms-t">Cómo se está comportando</h3>
          <p>Cada indicador marca en qué punto de su escala está hoy.</p>
        </header>

        <div className="mkt-terms-grid">
          <Termometro
            icono="fa-wave-square" titulo="Volatilidad de la energía"
            valor={energia?.volatilidad} niveles={['Baja', 'Media', 'Alta']}
            nota={energia?.notaVolatilidad || 'Cuánto se mueve el precio de mes a mes en WTI, gas y diésel. Cuanto más alto, menos fiable es presupuestar con el precio de hoy.'}
          />
          <Termometro
            icono="fa-route" titulo="Traslado a tus costos"
            valor={energia?.transmision} niveles={['Baja', 'Media', 'Alta']}
            nota={energia?.notaTransmision || 'Probabilidad de que la energía acabe encareciendo transporte, frío y operación.'}
          />
          <Termometro
            icono="fa-arrows-left-right" titulo="Dirección de los metales"
            valor={metales?.amplitud} niveles={['Contractiva', 'Mixta', 'Expansiva']}
            sentido="alto-bueno"
            nota={metales?.notaAmplitud || 'Si cobre y aluminio suben juntos, bajan juntos o van cada uno por su lado.'}
          />
          <Termometro
            icono="fa-chart-simple" titulo="Volatilidad del metal"
            valor={metales?.volatilidad} niveles={['Baja', 'Media', 'Alta']}
            nota={metales?.notaVolatilidad || 'Cuánto se mueve el precio del cobre y el aluminio de mes a mes.'}
          />
          <Termometro
            icono="fa-boxes-stacked" titulo="Demanda industrial"
            valor={metales?.demanda} niveles={['Débil', 'Neutral', 'Fuerte']}
            sentido="alto-bueno"
            nota={metales?.notaDemanda || 'El tirón de la industria sobre el metal. El cobre suele anticipar el ciclo económico.'}
          />
          <Termometro
            icono="fa-helmet-safety" titulo="Riesgo al invertir en equipo"
            valor={metales?.riesgoCapex} niveles={['Bajo', 'Medio', 'Alto']}
            nota={metales?.notaCapex || 'Cuánto riesgo añade el precio del metal y el tipo de cambio a comprar maquinaria ahora.'}
          />
        </div>
      </section>

      {(() => {
        const wti = num(precios?.wti);
        if (!wti) return null;
        const dieselGal = precios?.diesel != null ? num(precios.diesel) : estimarDiesel(precios?.wti);
        const porGalon = wti / 42;
        const fletePor100 = dieselGal * 8.5;
        const ruta = fletePor100 * (kmFlete / 100);
        const pasos = [
          { etiqueta: 'El barril de crudo', valor: `$${wti.toFixed(2)}`, unidad: 'por barril', porque: 'Precio del WTI, la referencia de Norteamérica.', op: null },
          { etiqueta: 'Repartido en galones', valor: `$${porGalon.toFixed(2)}`, unidad: 'por galón', porque: 'Un barril de petróleo son 42 galones.', op: '÷ 42' },
          { etiqueta: 'Ya convertido en diésel', valor: `$${dieselGal.toFixed(2)}`, unidad: 'por galón', porque: 'Refinarlo y llevarlo al surtidor añade un 30% más medio dólar.', op: '× 1.30 + 0.50' },
          { etiqueta: 'Cargado en el camión', valor: `$${fletePor100.toFixed(0)}`, unidad: 'MXN por tonelada / 100 km', porque: 'Cada dólar de diésel son 8.50 MXN de flete por tonelada cada 100 km.', op: '× 8.5' },
        ];
        return (
          <section className="mkt-chain es-energia mkt-chain-v2" aria-labelledby="energy-chain-t">
            <header className="mkt-chain-head">
              <div>
                <span className="mkt-chain-kicker">
                  <i className="fas fa-route" aria-hidden="true" /> Del crudo al camión
                </span>
                <h3 id="energy-chain-t">Por qué un barril en Texas encarece un viaje en Guanajuato</h3>
                <p className="mkt-chain-intro">
                  Cuatro pasos separan el precio del petróleo del costo de mover tu mercancía.
                  Estos son, con los números de hoy.
                </p>
              </div>
              <label className="mkt-chain-km">
                <span>Distancia del viaje</span>
                <select value={kmFlete} onChange={(e) => setKmFlete(Number(e.target.value))}>
                  <option value={500}>500 km</option>
                  <option value={1000}>1 000 km</option>
                  <option value={1500}>1 500 km</option>
                </select>
              </label>
            </header>

            <ol className="mkt-chain-steps">
              {pasos.map((p, i) => (
                <li key={p.etiqueta} className={i === pasos.length - 1 ? 'is-final' : undefined}>
                  <span className="mkt-chain-num" aria-hidden="true">{i + 1}</span>
                  <span className="mkt-chain-lbl">{p.etiqueta}</span>
                  <strong>{p.valor}<em>{p.unidad}</em></strong>
                  <span className="mkt-chain-porque">
                    {p.porque}
                    {p.op && <b className="mkt-chain-op">{p.op}</b>}
                  </span>
                </li>
              ))}
            </ol>

            <p className="mkt-chain-foot">
              <i className="fas fa-truck-fast" aria-hidden="true" />
              <span>
                <b>En resumen:</b> con el crudo a ${wti.toFixed(2)}, mover una tonelada
                {' '}{mxnFmt(kmFlete)} km cuesta <strong>${mxnFmt(ruta)} MXN</strong>.
                {' '}Si el barril subiera 10 dólares, ese mismo viaje pasaría a
                {' '}<strong>${mxnFmt(estimarDiesel(wti + 10) * 8.5 * (kmFlete / 100))} MXN</strong>.
                {precios?.diesel == null && ' El diésel no cotiza por separado: se estima del WTI con los pasos de arriba.'}
              </span>
            </p>
          </section>
        );
      })()}

      {(() => {
        const cobre = num(precios?.cobre);
        const fx = num(mxnRate);
        if (!cobre || !fx) return null;
        const usdMT = cobre * LB_POR_MT;
        const mxnMT = usdMT * fx;
        const porTonelada = mxnMT / 1000;
        const pasos = [
          ['Cobre COMEX', `$${cobre.toFixed(2)}`, '/lb', null],
          ['Tonelada en dólares', `$${mxnFmt(usdMT)}`, 'USD/MT', `× ${LB_POR_MT} lb/MT`],
          ['Tonelada en pesos', `$${mxnFmt(mxnMT)}`, 'MXN/MT', `× USD/MXN ${fx.toFixed(2)}`],
          ['Por kilogramo', `$${porTonelada.toFixed(2)}`, 'MXN/kg', '÷ 1 000 kg'],
        ];
        return (
          <section className="mkt-chain es-metales" aria-labelledby="metal-chain-t">
            <header className="mkt-chain-head">
              <div>
                <span className="mkt-chain-kicker">
                  <i className="fas fa-scale-balanced" aria-hidden="true" /> Unidad de compra
                </span>
                <h3 id="metal-chain-t">De la libra a la tonelada</h3>
              </div>
            </header>
            <ol className="mkt-chain-steps">
              {pasos.map(([etiqueta, valor, unidad, op], i) => (
                <li key={etiqueta} className={i === pasos.length - 1 ? 'is-final' : undefined}>
                  {op && <span className="mkt-chain-op">{op}</span>}
                  <span className="mkt-chain-lbl">{etiqueta}</span>
                  <strong>{valor}<em>{unidad}</em></strong>
                </li>
              ))}
            </ol>
            <p className="mkt-chain-foot">
              <i className="fas fa-boxes-stacked" aria-hidden="true" />
              El cobre se cotiza por libra y se contrata por tonelada: esta es la equivalencia con la
              que trabaja el presupuesto de más abajo.
              {precios?.cobre_real === false && ' El cobre usa precio de referencia, no cotización en vivo.'}
            </p>
          </section>
        );
      })()}

      {simulacion && escenario && (
        <section className="mkt-sim" aria-labelledby="mkt-sim-t">
          <header className="mkt-sim-head">
            <div>
              <span className="grain-outlook-kicker">
                <i className="fas fa-sliders" aria-hidden="true" /> Simulador
              </span>
              <h3 id="mkt-sim-t">Qué pasa con tus costos si cambia el mercado</h3>
              <p>
                Pon los precios y los volúmenes que quieras y el simulador calcula cuatro cosas:
                a cuánto sale el <b>diésel</b>, cuánto cuesta <b>mover una tonelada</b>,
                cuánto <b>operar un día</b> y cuánto <b>comprar el metal</b> —todo en la moneda
                que elijas y con la cuenta a la vista—.
              </p>
            </div>
            <div className="mkt-sim-moneda">
              <label>
                <span>Ver resultados en</span>
                <select value={monedaSim} onChange={(e) => setMonedaSim(e.target.value)}>
                  <option value="USD">USD · Dólar</option>
                  {PLAZAS.filter((p) => tasas?.[p.moneda] != null).map((p) => (
                    <option key={p.moneda} value={p.moneda}>{p.moneda} · {p.pais}</option>
                  ))}
                </select>
              </label>
              <small>
                {monedaSim === 'USD'
                  ? 'Moneda base de los mercados.'
                  : `1 USD = ${simulacion.fxBase.toFixed(simulacion.fxBase >= 100 ? 0 : 2)} ${monedaSim} hoy`}
              </small>
            </div>
          </header>

          <div className="mkt-sim-cuerpo">
            <div className="mkt-sim-controles">
              <div className="mkt-sim-grupo">
                <h4><i className="fas fa-oil-well" aria-hidden="true" /> Precios de la energía</h4>
                <p className="mkt-sim-que">Qué precio del petróleo y del gas quieres suponer.</p>
                <div className="mkt-sim-presets">
                  {[
                    ['relief', 'Alivio', '−10%', 'La energía baja un 10% y la moneda se aprecia un 3%'],
                    ['actual', 'Hoy', 'real', 'Los precios de cierre de hoy, sin tocar nada'],
                    ['stress', 'Estrés', '+15%', 'La energía sube un 15% y la moneda se deprecia un 6%'],
                  ].map(([id, txt, delta, ayuda]) => (
                    <button
                      key={id}
                      type="button"
                      title={ayuda}
                      className={presetEscenario === id ? 'is-activo' : undefined}
                      onClick={() => aplicarPreset(id)}
                    >
                      {txt}<em>{delta}</em>
                    </button>
                  ))}
                </div>
                <p className="mkt-sim-ayuda">
                  {presetEscenario === 'relief' && 'Escenario favorable: energía un 10% más barata y moneda más fuerte.'}
                  {presetEscenario === 'actual' && 'Los precios reales del mercado hoy.'}
                  {presetEscenario === 'stress' && 'Escenario adverso: energía un 15% más cara y moneda más débil.'}
                  {!presetEscenario && 'Valores a medida: los estás moviendo tú con las barras.'}
                </p>
                {[
                  ['wti', 'Petróleo WTI', 35, 150, 1, 'USD/barril', 0],
                  ['gas', 'Gas natural', 1, 12, 0.1, 'USD/MMBtu', 1],
                ].map(([campo, etiqueta, min, max, paso, unidad, dec]) => (
                  <label className="mkt-sim-slider" key={campo}>
                    <span className="mkt-sim-lbl">{etiqueta}<em>{unidad}</em></span>
                    <input
                      type="range" min={min} max={max} step={paso}
                      value={escenario[campo]}
                      onChange={(e) => { setPresetEscenario(''); setEscenario((s) => ({ ...s, [campo]: parseFloat(e.target.value) })); }}
                    />
                    <b>{escenario[campo].toFixed(dec)}</b>
                  </label>
                ))}
              </div>

              <div className="mkt-sim-grupo">
                <h4><i className="fas fa-layer-group" aria-hidden="true" /> Metal a comprar</h4>
                <p className="mkt-sim-que">Cuántas toneladas piensas comprar en el periodo.</p>
                <div className="mkt-sim-presets">
                  {Object.entries(PRESUPUESTOS_METAL).map(([id, v]) => {
                    const nombre = { light: 'Ligero', medium: 'Medio', intensive: 'Intensivo' }[id];
                    return (
                      <button
                        key={id}
                        type="button"
                        title={`${v.cobre} toneladas de cobre y ${v.aluminio} de aluminio`}
                        className={presetPresupuesto === id ? 'is-activo' : undefined}
                        onClick={() => aplicarPresetPresupuesto(id)}
                      >
                        {nombre}<em>{v.cobre}+{v.aluminio} t</em>
                      </button>
                    );
                  })}
                </div>
                {[
                  ['cobreT', 'Cobre', 0, 50, 1],
                  ['aluminioT', 'Aluminio', 0, 200, 1],
                ].map(([campo, etiqueta, min, max, paso]) => (
                  <label className="mkt-sim-slider" key={campo}>
                    <span className="mkt-sim-lbl">{etiqueta}<em>toneladas</em></span>
                    <input
                      type="range" min={min} max={max} step={paso}
                      value={presupuesto[campo]}
                      onChange={(e) => cambiarPresupuesto(campo, parseFloat(e.target.value))}
                    />
                    <b>{presupuesto[campo]} t</b>
                  </label>
                ))}
              </div>

              <div className="mkt-sim-grupo">
                <h4><i className="fas fa-money-bill-transfer" aria-hidden="true" /> Tipo de cambio</h4>
                <p className="mkt-sim-que">
                  Todo lo de arriba cotiza en dólares. Esto simula que tu moneda se
                  {' '}<b>debilite</b> (+) o se <b>fortalezca</b> (−) frente a él.
                </p>
                <label className="mkt-sim-slider">
                  <span className="mkt-sim-lbl">
                    Si la moneda se mueve
                    <em>{monedaSim === 'USD' ? 'no aplica al dólar' : 'frente al dólar'}</em>
                  </span>
                  <input
                    type="range" min={-20} max={20} step={1}
                    value={fxDelta}
                    disabled={monedaSim === 'USD'}
                    onChange={(e) => { setPresetEscenario(''); setFxDelta(parseFloat(e.target.value)); }}
                  />
                  <b className={fxDelta > 0 ? 'es-malo' : fxDelta < 0 ? 'es-bueno' : undefined}>
                    {fxDelta > 0 ? '+' : ''}{fxDelta}%
                  </b>
                </label>
                {monedaSim !== 'USD' && (
                  <p className="mkt-sim-ayuda">
                    {fxDelta === 0
                      ? `Con el tipo de cambio de hoy: 1 USD = ${simulacion.fxBase.toFixed(simulacion.fxBase >= 100 ? 0 : 2)} ${monedaSim}.`
                      : `Quedaría en 1 USD = ${simulacion.fx.toFixed(simulacion.fx >= 100 ? 0 : 2)} ${monedaSim}. ${fxDelta > 0 ? 'Todo lo importado sube.' : 'Todo lo importado baja.'}`}
                  </p>
                )}
              </div>
            </div>

            <div className="mkt-sim-salidas">
              {[
                {
                  icono: 'fa-gas-pump',
                  titulo: 'Diésel en surtidor',
                  valor: simulacion.dieselGal,
                  base: simulacion.baseHoy.dieselGal,
                  formato: (v) => `$${v.toFixed(2)}`,
                  unidad: 'USD/galón',
                  cuenta: `(${escenario.wti.toFixed(0)} ÷ 42) × 1.30 + 0.50`,
                  nota: 'El barril repartido en galones, más refino y logística.',
                },
                {
                  icono: 'fa-truck-fast',
                  titulo: 'Flete por tonelada',
                  valor: simulacion.local(simulacion.fleteUsd),
                  base: simulacion.baseHoy.fleteLocal,
                  formato: (v) => fmtMoneda(v, monedaSim),
                  unidad: `${monedaSim} / 100 km`,
                  cuenta: monedaSim === 'MXN'
                    ? `${simulacion.dieselGal.toFixed(2)} × 8.5`
                    : `${simulacion.dieselGal.toFixed(2)} × 8.5 MXN → ${monedaSim}`,
                  nota: monedaSim === 'MXN'
                    ? 'Cada dólar de diésel son 8.50 MXN por tonelada cada 100 km.'
                    : 'Referencia de la ruta mexicana, convertida a la moneda elegida.',
                },
                {
                  icono: 'fa-industry',
                  titulo: 'Operación de un día',
                  valor: simulacion.local(simulacion.operacionUsd),
                  base: simulacion.baseHoy.operacionLocal,
                  formato: (v) => fmtMoneda(v, monedaSim),
                  unidad: `${monedaSim} / día`,
                  cuenta: `(${simulacion.dieselGal.toFixed(2)} × 50 gal) + (${escenario.gas.toFixed(1)} × 5 MMBtu)`,
                  nota: 'Consumo indicativo de una planta tipo.',
                },
                {
                  icono: 'fa-cart-shopping',
                  titulo: 'Compra de metal',
                  valor: simulacion.local(simulacion.metalUsd),
                  base: simulacion.baseHoy.metalLocal,
                  formato: (v) => fmtMoneda(v, monedaSim),
                  unidad: monedaSim,
                  cuenta: `(${presupuesto.cobreT} t × $${mxnFmt(simulacion.cobreMT)}) + (${presupuesto.aluminioT} t × $${mxnFmt(simulacion.aluminioMT)})`,
                  nota: `${simulacion.parteCobre.toFixed(0)}% cobre · ${(100 - simulacion.parteCobre).toFixed(0)}% aluminio.`,
                  destacado: true,
                },
              ].map((s) => <SalidaSim key={s.titulo} {...s} />)}
            </div>
          </div>

          <p className="mkt-sim-pie">
            <i className="fas fa-circle-info" aria-hidden="true" />
            <span>
              <b>Qué se puede mover y qué no:</b> el petróleo, el gas, las toneladas de metal y el
              tipo de cambio. Los precios del <b>cobre y el aluminio</b> son siempre los de cierre
              de hoy —el simulador cambia cuánto compras, no a cuánto cotizan—. Los atajos
              «Alivio» y «Estrés» mueven a la vez la energía y la moneda, porque en un escenario
              real las dos cosas van juntas.
            </span>
          </p>
        </section>
      )}

      <section className="grain-panel energy-monitor-panel">
        <div className="grain-panel-head">
          <div>
            <small>Mercado de referencia</small>
            <h2>Monitor NYMEX por plaza</h2>
          </div>
          <span>Precio en su unidad · moneda local</span>
        </div>
        <div className="grain-table-scroll">
          <table className="cmt cmt-matriz">
            <thead>
              <tr>
                <th className="mz-cultivo">Commodity</th>
                <th className="mz-base">NYMEX</th>
                <th className="mz-var">Var. mensual</th>
                {PLAZAS_ENERGIA.map((p) => (
                  <th key={p.cod} className="mz-plaza">
                    <span className="mz-plaza-pais">{p.pais}</span>
                    <span className="mz-plaza-fx">
                      {p.moneda}
                      {tasas?.[p.moneda] != null && (
                        <em>{num(tasas[p.moneda]) >= 100
                          ? num(tasas[p.moneda]).toFixed(0)
                          : num(tasas[p.moneda]).toFixed(2)}</em>
                      )}
                    </span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {cargando && <tr><td colSpan={3 + PLAZAS_ENERGIA.length} style={{ textAlign: 'center', color: 'var(--muted)', padding: '1.5rem' }}>Cargando datos…</td></tr>}
              {filasEnergia.map((r) => {
                const imp = impactoLabel(r.key, r.pct);
                const usd = num(r.price);
                return (
                  <tr key={r.key}>
                    <td className="mz-cultivo">
                      <div className="cmt-name">{r.name}</div>
                      <div className="cmt-sub">{r.sub}</div>
                    </td>
                    <td className="mz-base">
                      <div className="cmt-price">${usd.toFixed(r.dec)}<em>{r.unit}</em></div>
                      <div className="mz-usd"><b className={`tono-${imp.tono}`}>{imp.lbl}</b></div>
                    </td>
                    <td className="mz-var"><Variacion pct={r.pct} /></td>
                    {PLAZAS_ENERGIA.map((p) => {
                      const tasa = tasas?.[p.moneda];
                      const local = tasa != null ? usd * num(tasa) : null;
                      return (
                        <td key={p.cod} className="mz-plaza">
                          {local != null
                            ? <span className="mz-monto">{importeLocal(local, p.moneda)}</span>
                            : <span className="mz-nulo">—</span>}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <p className="mz-pie">
          <i className="fas fa-circle-info" aria-hidden="true" />
          Cada celda es el precio de NYMEX en su propia unidad —barril, MMBtu o galón—
          convertido al tipo de cambio del día. No se marca quién vende y quién compra:
          a diferencia del grano, la plataforma no tiene una serie de comercio de crudo
          con la que respaldarlo.
          {!tasas && ' Sin conexión con el servicio de divisas: solo se muestra la referencia en dólares.'}
        </p>
        <div className="ia-insight">
          <i className="fas fa-robot" />
          <span>
            {precios
              ? `WTI $${precios.wti}/bbl · Diesel estimado $${precios.diesel}/gal → flete ~${(num(precios.diesel) * 8.5).toFixed(0)} MXN/ton·100km. `
                + (num(precios.wti) > 75 ? 'Presión alta en logística — revisar coberturas de combustible.' : 'Energéticos en zona moderada.')
              : 'Calculando análisis energético…'}
          </span>
        </div>
      </section>

      <section className="grain-panel">
        <div className="grain-panel-head">
          <div>
            <small>Mercado de referencia</small>
            <h2>Monitor LME/COMEX por plaza</h2>
          </div>
          <span>Precio por tonelada · moneda local</span>
        </div>
        <div className="grain-table-scroll">
          <table className="cmt cmt-matriz">
            <thead>
              <tr>
                <th className="mz-cultivo">Metal</th>
                <th className="mz-base">LME/COMEX</th>
                <th className="mz-var">Var. mensual</th>
                {PLAZAS_METALES.map((p) => (
                  <th key={p.cod} className="mz-plaza">
                    <span className="mz-plaza-pais">{p.pais}</span>
                    <span className="mz-plaza-fx">
                      {p.moneda}
                      {tasas?.[p.moneda] != null && (
                        <em>{num(tasas[p.moneda]) >= 100
                          ? num(tasas[p.moneda]).toFixed(0)
                          : num(tasas[p.moneda]).toFixed(2)}</em>
                      )}
                    </span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {cargando && <tr><td colSpan={3 + PLAZAS_METALES.length} style={{ textAlign: 'center', color: 'var(--muted)', padding: '1.5rem' }}>Cargando datos…</td></tr>}
              {filasMetales.map((r) => {
                const imp = impactoLabel(r.key, r.pct);
                const usdMT = num(r.price) * r.factor;
                return (
                  <tr key={r.key}>
                    <td className="mz-cultivo">
                      <div className="cmt-name">{r.name}</div>
                      <div className="cmt-sub">{r.sub}</div>
                    </td>
                    <td className="mz-base">
                      <div className="cmt-price">${num(r.price).toFixed(r.dec)}<em>{r.unit}</em></div>
                      <div className="mz-usd">${mxnFmt(usdMT)} USD/MT</div>
                    </td>
                    <td className="mz-var">
                      <Variacion pct={r.pct} />
                      <div className="mz-3m"><b className={`tono-${imp.tono}`}>{imp.lbl}</b></div>
                    </td>
                    {PLAZAS_METALES.map((p) => {
                      const tasa = tasas?.[p.moneda];
                      const local = tasa != null ? usdMT * num(tasa) : null;
                      return (
                        <td key={p.cod} className="mz-plaza">
                          {local != null
                            ? <span className="mz-monto">{importeLocal(local)}</span>
                            : <span className="mz-nulo">—</span>}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <p className="mz-pie">
          <i className="fas fa-circle-info" aria-hidden="true" />
          Todas las cifras son por tonelada: el cobre cotiza por libra y se pasa a tonelada
          (×{LB_POR_MT}) para que las dos filas se puedan comparar. Chile y Perú aparecen como
          productores —para ellos esta cotización es ingreso, no costo—.
          {!tasas && ' Sin conexión con el servicio de divisas: solo se muestra la referencia en dólares.'}
        </p>

        <div className="ia-insight"><i className="fas fa-robot" /><span>{metales?.callout || 'Calculando análisis de metales…'}</span></div>
      </section>
    </div>
  );
}
