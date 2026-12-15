import { Suspense, lazy, useMemo, useState } from 'react';
import MapaGranos from '../MapaGranos.jsx';
import ConsumoPersona from '../ConsumoPersona.jsx';
import CortesAnimal from '../CortesAnimal.jsx';
import { nombreEs } from '../../lib/paises-es.js';
import {
  ANIO as ANIO_PROT, ANIOS as ANIOS_PROT, ANIOS_ESTIMADOS as ESTIMADOS_PROT,
  ESCALA as ESCALA_PROT, FILA_MUNDO, FUENTE as FUENTE_PROT,
  fuenteDe as FUENTE_ANIO_PROT, METRICAS as METRICAS_PROT, ORIGENES_PROTEINAS,
  PROTEINAS as PROTEINAS_FAO, balanceDe, dietaDe, matrizAlternativas,
  paisesConBalance, proteinasDe, tablaPaises,
} from '../../lib/proteinas-mapa.js';
import {
  ESPECIES_PROTEINA, ESPECIE_A_FAO, NOMBRE_ESPECIE,
} from '../../lib/mercados.js';
import { ESPECIES_META, NOTAS_PROTEINAS } from '../../lib/mercadosDatos.js';
import {
  CatalogoAlt, MatrizAlternativas, MatrizProteinas,
} from './MatricesProteinas.jsx';
import PanelOpenInterest from './PanelOpenInterest.jsx';
import { SimuladorOpcion } from './SimuladorOpcion.jsx';
const ProteinMLRadar = lazy(() => import('../ProteinMLRadar.jsx'));
const MarginIntelligenceSuite = lazy(() => import('../MarginIntelligenceSuite.jsx'));
const ImportParitySimulator = lazy(() => import('../ImportParitySimulator.jsx'));
const DataObservatoryPanel = lazy(() => import('../DataObservatoryPanel.jsx'));

export default function PanelProteinas({
  hora, proteinas, balanceMx, openInterest, simPutProt, simCallProt,
}) {
  const [paisBalance, setPaisBalance] = useState('Mexico');
  const balancePais = useMemo(() => balanceDe(paisBalance), [paisBalance]);
  const paisesBalance = useMemo(() => paisesConBalance(), []);
  const dietaMx = useMemo(() => dietaDe('Mexico'), []);
  const dietaMundo = useMemo(() => dietaDe('MUNDO'), []);
  const tablaProteinas = useMemo(() => tablaPaises(), []);
  const alternativas = useMemo(() => matrizAlternativas(), []);

  return (
    <div className="mkt-proteinas">
      <section className="protein-hero">
        <div className="grain-hero-copy">
          <div className="grain-eyebrow"><span /> VALL Protein Intelligence</div>
          <h1>Mercado de Proteínas</h1>
          <p>
            Cotizaciones físicas nacionales verificadas (SNIIM y Porcicultura.com) para cerdo, pollo, res y huevo.
            Cada precio conserva fecha, cobertura estatal, unidad y nivel comercial; no se reemplaza con
            futuros internacionales ni estimaciones cuando falta una cotización local.
          </p>
          <div className="grain-hero-meta">
            <span><i className="fas fa-location-dot" /> México Nacional · MXN/kg físico</span>
            <span><i className="fas fa-globe" /> FAO · volumen {ANIO_PROT}</span>
            <span><i className="fas fa-clock" /> {hora ? `Actualizado ${hora}` : 'Actualizando…'}</span>
          </div>
        </div>

        <div className="mkt-hero-gauges">
          <div className="grain-pressure-card">
            <small>Presión de alimento</small>
            <strong>{proteinas ? `${proteinas.presionAlimento}/100` : '—'}</strong>
            <div><i style={{ width: `${proteinas?.presionAlimento ?? 0}%` }} /></div>
            <span>{proteinas?.etiquetaAlimento || 'Calculando…'}</span>
          </div>
          <div className="grain-pressure-card es-auto">
            <small>Autosuficiencia · México</small>
            <strong>{balanceMx?.auto != null ? `${balanceMx.auto.toFixed(0)}%` : '—'}</strong>
            <div><i style={{ width: `${Math.min(100, balanceMx?.auto ?? 0)}%` }} /></div>
            <span>
              {balanceMx
                ? `Produce ${balanceMx.prod.toFixed(1)} Mt y consume ${balanceMx.cons.toFixed(1)} Mt`
                : 'Calculando…'}
            </span>
          </div>
        </div>
      </section>

      <div className="grain-kpi-grid">
        {ESPECIES_PROTEINA.map((k) => {
          const quote = proteinas?.mercado?.[k];
          const available = Boolean(quote?.available && Number.isFinite(proteinas?.precios?.[k]));
          return (
            <div className="grain-kpi" key={k}>
              <span className="grain-kpi-icon"><i className={`fas ${ESPECIES_META[k].icono}`} /></span>
              <span>
                <small>
                  {quote?.label || NOMBRE_ESPECIE[k]}
                  {available && <b className="grain-kpi-ref" title="Cotización física nacional verificable (SNIIM / Porcicultura.com).">SNIIM MX</b>}
                </small>
                <strong>{available ? `$${proteinas.precios[k].toFixed(2)} ${quote.unit}` : 'Sin cotización'}</strong>
                <i>
                  {available
                    ? `${quote.market} · ${quote.date} · ${quote.level}`
                    : (quote?.error || 'No hay precio físico nacional verificable para este corte.')}
                </i>
              </span>
            </div>
          );
        })}
        <div className="grain-kpi fx">
          <span className="grain-kpi-icon"><i className="fas fa-dollar-sign" /></span>
          <span><small>USD/MXN</small><strong>{proteinas ? `${proteinas.fx.toFixed(4)}` : '—'}</strong><i>Aplica a granos; precios de carne son nativos MXN</i></span>
        </div>
      </div>

      <div className="grain-reading">
        <span><i className="fas fa-wand-magic-sparkles" /></span>
        <div><small>Lectura ejecutiva VALL</small><p>{proteinas?.lectura || 'Procesando precios y márgenes por especie…'}</p></div>
      </div>

      <MapaGranos
        origenes={ORIGENES_PROTEINAS}
        tono="proteinas"
        kicker="Producción y consumo"
        titulo="Quién produce la proteína y quién se la come"
        entradilla={`Cada país pintado por su volumen de carne y huevo. Cambia entre producción y consumo para ver quién tiene de sobra y quién necesita comprar, y recorre los años de ${ANIOS_PROT[0]} a ${ANIOS_PROT[ANIOS_PROT.length - 1]} para ver hacia dónde se ha movido; pasa el cursor para el desglose.`}
        datosDe={proteinasDe}
        escala={ESCALA_PROT}
        metricas={METRICAS_PROT}
        anios={ANIOS_PROT}
        anioInicial={Number(ANIO_PROT)}
        aniosEstimados={ESTIMADOS_PROT}
        notaEstimado={(a) => `${a} es una estimación, no dato medido: la FAO cierra sus hojas de balance en ${ANIO_PROT}, así que este año toma ese nivel y le aplica la variación de ${FUENTE_ANIO_PROT(a)}. Hay menos países con dato${a > 2024 ? ', y el huevo no tiene fuente para este año' : ''}.`}
        prefijoBanda="gm-q"
        unidad="Mt"
        leyendaTitulo="Color del país"
        notasEscala={NOTAS_PROTEINAS}
        pie={`Producción, suministro interno y consumo por habitante de carne de cerdo, pollo y res y de huevo, año a año de ${ANIOS_PROT[0]} a ${ANIOS_PROT[ANIOS_PROT.length - 1]}. De ${ANIOS_PROT[0]} a ${ANIO_PROT} el dato es de ${FUENTE_PROT}: 152 países. La escala de color es la misma en todos los años, así que un país que se oscurece está creciendo de verdad. ${ESTIMADOS_PROT.join(' y ')} van marcados como estimación: la FAO cierra sus hojas de balance en ${ANIO_PROT}, y esos años toman ese nivel movido por la variación del resto de la producción ganadera de FAOSTAT y del PSD del USDA — el nivel sigue siendo el de la FAO, solo se toma prestado el movimiento. Por eso pintan menos países (151 en producción y 75 en consumo para 2024; unos 72 para 2025) y el huevo no llega a 2025. Los grises no tienen dato en ese año, y no se rellenan con el valor del anterior. El precio de la sección es la referencia del CME, que es global: el mapa no la reparte por país.`}
      />
      <ConsumoPersona />
      <CortesAnimal />

      {balancePais && (() => {
        const tope = Math.max(...balancePais.filas.flatMap((f) => [f.prod, f.cons]));
        const nombrePais = nombreEs(paisBalance);
        return (
          <section className="prot-balance" aria-labelledby="prot-bal-t">
            <header className="grain-balance-head">
              <div>
                <span className="grain-map-kicker">
                  <i className="fas fa-scale-unbalanced-flip" aria-hidden="true" /> Balance nacional
                </span>
                <h3 id="prot-bal-t">Lo que {nombrePais} produce y lo que se come</h3>
                <p>
                  Producción frente a suministro interno, proteína a proteína, en {ANIO_PROT}.
                  Donde la barra de consumo pasa a la de producción, la diferencia se importa.
                </p>
                <label className="pb-pais mkt-pais-sel">
                  <span>País</span>
                  <select value={paisBalance} onChange={(e) => setPaisBalance(e.target.value)}>
                    {paisesBalance.map((p) => (
                      <option key={p.ne} value={p.ne}>{p.nombre}</option>
                    ))}
                  </select>
                </label>
              </div>
              <div className="pb-total">
                <small>Autosuficiencia</small>
                <strong>{balancePais.auto != null ? `${balancePais.auto.toFixed(0)}%` : '—'}</strong>
                <span>del total que consume</span>
              </div>
            </header>

            <ul className="pb-lista">
              {balancePais.filas.map((f) => {
                const estado = f.auto == null ? 'equilibrio'
                  : f.auto < 98 ? 'deficit'
                    : f.auto > 102 ? 'superavit' : 'equilibrio';
                const leyenda = { deficit: 'importa el resto', superavit: 'le sobra', equilibrio: 'en equilibrio' }[estado];
                const clave = ESPECIES_PROTEINA.find((k) => ESPECIE_A_FAO[k] === f.clave);
                return (
                  <li key={f.clave} className={`es-${estado}`}>
                    <span className="pb-nombre">
                      <i className={`fas ${ESPECIES_META[clave].icono}`} aria-hidden="true" />
                      {f.nombre}
                    </span>
                    <span className="pb-barras">
                      <span className="pb-fila">
                        <i className="pb-prod" style={{ width: `${(f.prod / tope) * 100}%` }} />
                        <em>Produce <b>{f.prod.toFixed(2)}</b> Mt</em>
                      </span>
                      <span className="pb-fila">
                        <i className="pb-cons" style={{ width: `${(f.cons / tope) * 100}%` }} />
                        <em>Consume <b>{f.cons.toFixed(2)}</b> Mt</em>
                      </span>
                    </span>
                    <span className="pb-auto">
                      <strong>{f.auto != null ? `${f.auto.toFixed(0)}%` : '—'}</strong>
                      <i>{leyenda}</i>
                    </span>
                    <span className="pb-kg">
                      <strong>{f.kg != null ? f.kg.toFixed(1) : '—'}</strong>
                      <i>kg por persona</i>
                    </span>
                  </li>
                );
              })}
            </ul>

            <p className="grain-trade-pie">
              <i className="fas fa-circle-info" aria-hidden="true" />
              «Consume» es el suministro interno de la FAO —producción más importación menos
              exportación—, no lo que se lleva a la mesa: eso es la columna de kilos por
              persona. Cifras de {ANIO_PROT}, {FUENTE_PROT}.
            </p>
          </section>
        );
      })()}

      <section className="prot-matriz" aria-labelledby="prot-mx-t">
        <header className="grain-balance-head">
          <div>
            <span className="grain-map-kicker">
              <i className="fas fa-table-list" aria-hidden="true" /> El mundo, país a país
            </span>
            <h3 id="prot-mx-t">Producción y consumo de los 152 países</h3>
            <p>
              Millones de toneladas en {ANIO_PROT}; la cifra pequeña de cada proteína es lo que
              ese país se come. Pulsa una cabecera para ordenar por esa columna.
            </p>
          </div>
          <div className="pb-total">
            <small>Cobertura</small>
            <strong>{tablaProteinas.length}</strong>
            <span>países con dato</span>
          </div>
        </header>

        <MatrizProteinas filas={tablaProteinas} mundo={FILA_MUNDO} proteinas={PROTEINAS_FAO} />

        <p className="grain-trade-pie">
          <i className="fas fa-circle-info" aria-hidden="true" />
          «Autosuf.» es cuánto del consumo sale del propio país: por debajo de 100 importa la
          diferencia, por encima le sobra. La barra está recortada al 200% para que las decenas
          de países que rondan el equilibrio sigan distinguiéndose; la cifra es exacta.
          Datos de {ANIO_PROT}, {FUENTE_PROT}.
        </p>
      </section>

      {dietaMx && dietaMundo && (
        <section className="prot-alt" aria-labelledby="prot-alt-t">
          <header className="grain-balance-head">
            <div>
              <span className="grain-map-kicker">
                <i className="fas fa-seedling" aria-hidden="true" /> Proteínas alternativas
              </span>
              <h3 id="prot-alt-t">Cuánta proteína no viene de la ganadería, y de dónde viene</h3>
              <p>
                Gramos de proteína por habitante y día, separados por procedencia. No es una
                previsión de mercado: es lo que la FAO midió que se comió en {ANIO_PROT}.
                «Alternativa» aquí significa una cosa concreta —proteína que no sale de una
                granja ganadera—, así que el pescado y las algas cuentan y la leche no.
              </p>
            </div>
            <div className="pb-total">
              <small>El mundo</small>
              <strong>{dietaMundo.pctNoGanadera.toFixed(0)}%</strong>
              <span>de su proteína, sin ganado</span>
            </div>
          </header>

          <div className="pa-grid">
            {[['México', dietaMx], ['Mundo', dietaMundo]].map(([nombre, d]) => {
              const agua = (d.pescado || 0) + (d.alga || 0);
              const mayor = d.familias[0]?.valor || 1;
              return (
                <div className="pa-tarjeta" key={nombre}>
                  <header>
                    <h4>{nombre}</h4>
                    <strong>{d.total.toFixed(1)}<em> g/día</em></strong>
                  </header>
                  <div className="pa-split">
                    <i className="pa-vegetal" style={{ width: `${(d.vegetal / d.total) * 100}%` }} />
                    <i className="pa-agua" style={{ width: `${(agua / d.total) * 100}%` }} />
                    <i className="pa-animal" style={{ width: `${d.pctGanadera}%` }} />
                  </div>
                  <ul className="pa-leyenda">
                    <li><i className="pa-vegetal" aria-hidden="true" /> Vegetal <b>{d.vegetal.toFixed(1)} g</b> <em>{((d.vegetal / d.total) * 100).toFixed(0)}%</em></li>
                    <li><i className="pa-agua" aria-hidden="true" /> Acuática <b>{agua.toFixed(1)} g</b> <em>{((agua / d.total) * 100).toFixed(0)}%</em></li>
                    <li><i className="pa-animal" aria-hidden="true" /> Ganadería <b>{d.ganadera.toFixed(1)} g</b> <em>{d.pctGanadera.toFixed(0)}%</em></li>
                  </ul>
                  <ol className="pa-familias">
                    {d.familias.map((f) => (
                      <li key={f.clave} className={`fam-${f.clave}`}>
                        <b><i className={`fas ${f.icono}`} aria-hidden="true" /> {f.nombre}</b>
                        <span><i style={{ width: `${(f.valor / mayor) * 100}%` }} /></span>
                        <em>{f.valor.toFixed(1)}<small>g</small></em>
                      </li>
                    ))}
                  </ol>
                </div>
              );
            })}
          </div>

          <div className="pa-sub">
            <h4 id="prot-alt-cat"><i className="fas fa-list-check" aria-hidden="true" /> Qué proteínas alternativas hay</h4>
            <p>
              Nueve familias con dato de la FAO, ordenadas por lo que pesan en la proteína
              del mundo. Las cuatro primeras y las dos acuáticas son sustitutas —se comen en
              lugar de carne—; las otras tres aportan proteína sin que nadie las coma por eso.
            </p>
          </div>
          <CatalogoAlt mundo={alternativas.mundo} />

          <div className="pa-sub" id="prot-alt-matriz">
            <h4><i className="fas fa-table-cells" aria-hidden="true" /> Cuánto se consume en cada país</h4>
            <p>
              Los {alternativas.filas.length} países que publica la FAO contra las nueve familias.
              Cada celda es lo que come un habitante al día; el tinte compara dentro de su columna
              y el recuadro marca la mayor fuente alternativa de ese país. Ordena por cualquier
              cabecera o busca uno concreto.
            </p>
          </div>
          <MatrizAlternativas filas={alternativas.filas} mundo={alternativas.mundo} />

          <p className="mkt-chain-foot">
            <i className="fas fa-circle-info" aria-hidden="true" />
            Dos tercios de la proteína del mundo ya son de fuera de la ganadería, y casi toda
            esa parte es cereal comido directamente, no producto sustituto. Para el tablero de
            esta sección importa por un motivo concreto: <strong>la soja que compite con la
            ración</strong>. Cada kilo que se come directo no pasa antes por un animal — y, con
            las conversiones de la cadena de arriba, ese paso cuesta
            entre {Math.min(...ESPECIES_PROTEINA.map((k) => proteinas?.economia[k].fcr ?? 0)).toFixed(1)} y{' '}
            {Math.max(...ESPECIES_PROTEINA.map((k) => proteinas?.economia[k].fcr ?? 0)).toFixed(1)} kg
            de alimento por kilo de producto. Datos de {ANIO_PROT}, {FUENTE_PROT}; los 25 países
            sin fila —Japón entre ellos— no los publica la fuente.
          </p>
        </section>
      )}

      <PanelOpenInterest
        oi={openInterest?.proteinas}
        nota={(
          <>
            Solo aparecen las que <b>cotizan</b>: el pollo y el huevo no tienen
            futuros en ningún mercado, así que no hay interés abierto que medir.
          </>
        )}
      />

      <SimuladorOpcion tipo="put" s={simPutProt} />
      <SimuladorOpcion tipo="call" s={simCallProt} />
      <Suspense fallback={null}>
        <MarginIntelligenceSuite />
        <ImportParitySimulator />
        <ProteinMLRadar />
        <DataObservatoryPanel />
      </Suspense>
    </div>
  );
}
