import { useState } from 'react';
import MapaGranos from '../MapaGranos.jsx';
import { CAMPANA, FUENTE } from '../../lib/produccion-granos.js';
import { BALANCE, COMERCIO, diasDeReserva, lecturaStock } from '../../lib/balance-granos.js';
import { PLAZAS, importeLocal, papelEnCultivo } from '../../lib/plazas-granos.js';
import { BU_POR_MT } from '../../lib/mercados.js';
import { fmtPct, mxnFmt, num } from '../../lib/mercadosDatos.js';
import { Minigrafica, TarjetaGrafica, Variacion } from './MercadosPiezas.jsx';
import PanelOpenInterest from './PanelOpenInterest.jsx';
import { SimuladorOpcion } from './SimuladorOpcion.jsx';

export default function PanelGranos({
  hora, granos, precios, mxnRate, tasas, cargando,
  tickers, setTickers, rangos, setRangos, modos, setModos, chartListo,
  openInterest, simPut, simCall,
}) {
  const [cultivoComercio, setCultivoComercio] = useState('maiz');

  const filasGranos = precios ? [
    { key: 'maiz', name: 'Maíz Amarillo #2', sub: 'CME · CBOT Chicago', price: precios.maiz, pct: precios.maiz_pct, pct3m: precios.maiz_pct3m, unit: '/bu' },
    { key: 'trigo', name: 'Trigo SRW Chicago', sub: 'CBOT · SRW', price: precios.trigo, pct: precios.trigo_pct, pct3m: precios.trigo_pct3m, unit: '/bu' },
    { key: 'soja', name: 'Soja en Grano', sub: 'CME · CBOT Chicago', price: precios.soja, pct: precios.soja_pct, pct3m: precios.soja_pct3m, unit: '/MT' },
    { key: 'sorgo', name: 'Sorgo Amarillo', sub: 'Est. Maíz ×0.92', price: precios.sorgo, pct: precios.sorgo_pct, pct3m: null, unit: '/bu' },
  ] : [];

  return (
    <div>
      <section className="grain-hero">
        <div className="grain-hero-copy">
          <div className="grain-eyebrow"><span /> VALL Agro Intelligence · CME/CBOT</div>
          <h1>Granos &amp; Forrajes</h1>
          <p>Precios, presión de insumos y señales de abastecimiento para decisiones de compra, cobertura y formulación pecuaria.</p>
          <div className="grain-hero-meta">
            <span><i className="fas fa-satellite-dish" /> Mercado activo</span>
            <span><i className="fas fa-seedling" /> 4 cultivos monitoreados</span>
            <span><i className="fas fa-clock" /> {hora ? `Actualizado ${hora}` : 'Actualizando…'}</span>
          </div>
        </div>
        <div className="grain-pressure-card">
          <small>Presión de granos</small>
          <strong>{granos ? `${granos.presion}/100` : '—'}</strong>
          <div><i style={{ width: `${granos?.presion ?? 0}%` }} /></div>
          <span>{granos?.etiquetaPresion || 'Calculando señal…'}</span>
        </div>
      </section>

      <div className="grain-kpi-grid">
        {[
          ['corn', 'fa-seedling', 'Maíz amarillo #2', precios?.maiz, precios?.maiz_pct, 'Energía de la ración', precios?.maiz_hist, precios?.maiz_pct3m],
          ['soy', 'fa-leaf', 'Soja / pasta', precios?.soja, precios?.soja_pct, 'Proteína y aminoácidos', precios?.soja_hist, precios?.soja_pct3m],
          ['wheat', 'fa-wheat-awn', 'Trigo CBOT', precios?.trigo, precios?.trigo_pct, 'Alimento y sustitución', precios?.trigo_hist, precios?.trigo_pct3m],
          ['sorghum', 'fa-plant-wilt', 'Sorgo estimado', precios?.sorgo, null, 'Alternativa energética', null, null],
        ].map(([cls, icono, titulo, precio, pct, nota, hist, pct3m]) => (
          <div className={`grain-kpi ${cls}`} key={cls}>
            <span className="grain-kpi-icon"><i className={`fas ${icono}`} /></span>
            <span>
              <small>{titulo}</small>
              <strong>
                {precio != null ? `$${num(precio).toFixed(2)}` : '—'}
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
          <span className="grain-kpi-icon"><i className="fas fa-dollar-sign" /></span>
          <span><small>USD/MXN</small><strong>{mxnRate ? `$${num(mxnRate).toFixed(4)}` : '—'}</strong><i>Traslado a costo local</i></span>
        </div>
      </div>

      <MapaGranos precios={precios} num={num} fmtPct={fmtPct} />
      <div className="grain-market-grid gmg-amplio">
        <TarjetaGrafica
          panel="granos" titulo="Curva de precios" precios={precios || {}}
          ticker={tickers.granos} onTicker={(t) => setTickers((s) => ({ ...s, granos: t }))}
          rango={rangos.granos} onRango={(r) => setRangos((s) => ({ ...s, granos: r }))}
          modo={modos.granos} onModo={(m) => setModos((s) => ({ ...s, granos: m }))}
          listo={chartListo}
        />
      </div>

      <section className="grain-balance" aria-labelledby="grain-balance-t">
        <header className="grain-balance-head">
          <div>
            <span className="grain-outlook-kicker">
              <i className="fas fa-warehouse" aria-hidden="true" /> Oferta, consumo y reservas
            </span>
            <h3 id="grain-balance-t">Cuánto grano hay en el mundo</h3>
            <p>
              Lo que decide el precio no es solo la cosecha, sino lo que queda guardado cuando
              termina la campaña. La relación entre existencias y consumo es el termómetro de
              tensión del mercado.
            </p>
          </div>
        </header>

        <div className="grain-balance-grid">
          {Object.entries(BALANCE).map(([clave, b]) => {
            const lec = lecturaStock(b.stockUso);
            const dias = diasDeReserva(clave);
            const saldo = b.existencias - b.inicial;
            return (
              <article className={`grain-balance-card es-${lec.tono}`} key={clave}>
                <header>
                  <h4>{b.nombre}</h4>
                  <span className="gb-tag">{lec.etiqueta}</span>
                </header>

                <div className="gb-barra" aria-hidden="true">
                  <i style={{ width: `${Math.min(100, (b.consumo / b.produccion) * 100)}%` }} />
                </div>
                <ul className="gb-lineas">
                  <li><b>Producción</b><em>{mxnFmt(b.produccion)}<i>Mt</i></em></li>
                  <li><b>Consumo</b><em>{mxnFmt(b.consumo)}<i>Mt</i></em></li>
                  {b.pienso != null && (
                    <li className="gb-pienso">
                      <b>De eso, a pienso</b>
                      <em>{Math.round((b.pienso / b.consumo) * 100)}<i>%</i></em>
                    </li>
                  )}
                  <li className="gb-sep">
                    <b>Existencias finales</b>
                    <em>{mxnFmt(b.existencias)}<i>Mt</i></em>
                  </li>
                </ul>

                <div className="gb-stock">
                  <div>
                    <small>Existencias / consumo</small>
                    <strong>{b.stockUso}%</strong>
                  </div>
                  <span>{dias} días de reserva</span>
                </div>

                <p className="gb-nota">
                  {lec.nota}
                  {' '}
                  {saldo >= 0
                    ? `La campaña cierra con ${mxnFmt(Math.abs(saldo))} Mt más que al empezar.`
                    : `La campaña se come ${mxnFmt(Math.abs(saldo))} Mt de las reservas.`}
                </p>
              </article>
            );
          })}
        </div>
      </section>

      <section className="grain-trade" aria-labelledby="grain-trade-t">
        <header className="grain-balance-head">
          <div>
            <span className="grain-outlook-kicker">
              <i className="fas fa-ship" aria-hidden="true" /> Comercio mundial
            </span>
            <h3 id="grain-trade-t">Quién vende y quién compra</h3>
            <p>Producir no es vender: estos son los seis mayores de cada lado en la campaña {CAMPANA}.</p>
          </div>
          <div className="grain-trade-tabs" role="group" aria-label="Elegir cultivo">
            {Object.entries(BALANCE).map(([clave, b]) => (
              <button
                key={clave}
                type="button"
                className={cultivoComercio === clave ? 'is-activo' : undefined}
                aria-pressed={cultivoComercio === clave}
                onClick={() => setCultivoComercio(clave)}
              >
                {b.nombre}
              </button>
            ))}
          </div>
        </header>

        {(() => {
          const c = COMERCIO[cultivoComercio];
          const lados = [
            ['Exportadores', 'fa-arrow-up-from-bracket', c.exportadores],
            ['Importadores', 'fa-arrow-down-to-bracket', c.importadores],
          ];
          return (
            <div className="grain-trade-grid">
              {lados.map(([titulo, icono, lista]) => {
                const tope = Math.max(...lista.map((x) => x.mt));
                return (
                  <div className="grain-trade-col" key={titulo}>
                    <h4><i className={`fas ${icono}`} aria-hidden="true" /> {titulo}</h4>
                    <ol>
                      {lista.map((x) => (
                        <li key={x.pais}>
                          <span className="gt-pais">{x.pais}</span>
                          <span className="gt-barra" aria-hidden="true">
                            <i style={{ width: `${(x.mt / tope) * 100}%` }} />
                          </span>
                          <span className="gt-mt">{x.mt}<em>Mt</em></span>
                        </li>
                      ))}
                    </ol>
                  </div>
                );
              })}
            </div>
          );
        })()}

        <p className="grain-trade-pie">
          <i className="fas fa-circle-info" aria-hidden="true" />
          Comercio mundial de {BALANCE[cultivoComercio].nombre.toLowerCase()}: {mxnFmt(BALANCE[cultivoComercio].comercio)} Mt,
          el {Math.round((BALANCE[cultivoComercio].comercio / BALANCE[cultivoComercio].produccion) * 100)}% de la
          producción. El resto se consume dentro del país que lo cosecha. Fuente: {FUENTE}.
        </p>
      </section>

      <section className="grain-panel grain-monitor-panel">
        <div className="grain-panel-head">
          <div>
            <small>Mercado de referencia</small>
            <h2>Monitor CME/CBOT por plaza</h2>
          </div>
          <span>Precio por tonelada · moneda local</span>
        </div>

        <div className="grain-table-scroll">
          <table className="cmt cmt-matriz">
            <thead>
              <tr>
                <th className="mz-cultivo">Commodity</th>
                <th className="mz-base">Chicago</th>
                <th className="mz-var">Var. mensual</th>
                {PLAZAS.map((p) => (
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
              {cargando && <tr><td colSpan={3 + PLAZAS.length} style={{ textAlign: 'center', color: 'var(--muted)', padding: '1.5rem' }}>Cargando datos…</td></tr>}
              {filasGranos.map((r) => {
                const usdMT = num(r.price) * (r.unit === '/MT' ? 1 : BU_POR_MT);
                return (
                  <tr key={r.key}>
                    <td className="mz-cultivo">
                      <div className="cmt-name">{r.name}</div>
                      <div className="cmt-sub">{r.sub}</div>
                    </td>
                    <td className="mz-base">
                      <div className="cmt-price">${num(r.price).toFixed(2)}<em>{r.unit}</em></div>
                      <div className="mz-usd">${usdMT.toFixed(0)} USD/MT</div>
                    </td>
                    <td className="mz-var">
                      <Variacion pct={r.pct} />
                      {r.pct3m != null && (
                        <div className="mz-3m">{num(r.pct3m) >= 0 ? '+' : ''}{num(r.pct3m).toFixed(1)}% 3M</div>
                      )}
                    </td>
                    {PLAZAS.map((p) => {
                      const tasa = tasas?.[p.moneda];
                      const papel = papelEnCultivo(COMERCIO, r.key, p.pais);
                      const local = tasa != null ? usdMT * num(tasa) : null;
                      return (
                        <td key={p.cod} className={`mz-plaza${papel ? ` es-${papel}` : ''}`}>
                          {local != null ? (
                            <>
                              <span className="mz-monto">{importeLocal(local, p.moneda)}</span>
                              {papel && (
                                <span className="mz-papel">
                                  <i className={`fas ${papel === 'exporta' ? 'fa-arrow-up-from-bracket' : 'fa-arrow-down-to-bracket'}`} aria-hidden="true" />
                                  {papel === 'exporta' ? 'vende' : 'compra'}
                                </span>
                              )}
                            </>
                          ) : <span className="mz-nulo">—</span>}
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
          Cada celda es la tonelada de Chicago convertida al tipo de cambio del día.
          «Vende» y «compra» señalan a las plazas que están entre los seis mayores exportadores
          o importadores de ese cultivo según el USDA — para la misma subida, unas cobran más y
          otras pagan más. El sorgo no aparece en esas tablas y va sin marcar.
          {!tasas && ' Sin conexión con el servicio de divisas: solo se muestra la referencia en dólares.'}
        </p>
        <div className="ia-insight">
          <i className="fas fa-robot" />
          <span>
            {precios
              ? `Maíz ${num(precios.maiz) > 5 ? 'sobre $5/bu — costos de ración elevados, evaluar cobertura.' : 'en rango moderado.'} `
                + `Soja $${precios.soja}/MT — proteína en ${num(precios.soja_pct) > 0 ? 'tendencia alcista' : 'corrección'}. `
                + `Sorgo estimado $${precios.sorgo}/bu (maíz ×0.92).`
              : 'Calculando análisis de granos…'}
          </span>
        </div>
      </section>
      <PanelOpenInterest oi={openInterest?.granos} />

      <SimuladorOpcion tipo="put" s={simPut} />
      <SimuladorOpcion tipo="call" s={simCall} />
    </div>
  );
}
