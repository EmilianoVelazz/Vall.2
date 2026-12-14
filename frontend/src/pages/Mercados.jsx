import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { fetchJsonSWR, peekCachedJson } from '../lib/clientSWR.js';
import Header from '../components/Header.jsx';
import Footer from '../components/Footer.jsx';
import ModuleEntryCards from '../components/ModuleEntryCards.jsx';
import { DATOS, ESQUELETO, LIGHTWEIGHT_CHARTS, MAPA_MUNDIAL } from '../lib/hojasComunes.js';
import { startPolling } from '../lib/startPolling.js';
import { balanceDe } from '../lib/proteinas-mapa.js';
import usePageStyles from '../lib/usePageStyles.js';
import loadScripts, { globalLegado } from '../lib/loadScripts.js';
import {
  calcIPI, datosProteinas, inteligenciaEnergia, inteligenciaGranos,
  inteligenciaMetales, procesarOpenInterest,
} from '../lib/mercados.js';
import {
  MODULOS, TICKER_INICIAL, cargarCotizacionesPuebla, cargarPrecios, fmtPct, num,
} from '../lib/mercadosDatos.js';
import { Minigrafica } from '../components/mercados/MercadosPiezas.jsx';
import { useSimuladorOpcion } from '../components/mercados/SimuladorOpcion.jsx';
const PanelGranos = lazy(() => import('../components/mercados/PanelGranos.jsx'));
const PanelIndustriales = lazy(() => import('../components/mercados/PanelIndustriales.jsx'));
const PanelProteinas = lazy(() => import('../components/mercados/PanelProteinas.jsx'));
import './Mercados.css';

const HOJAS_BASE = [
  ...ESQUELETO,
  '/assets/css/mercados-redesign-v2.css?v=1',
];

const LIBS = [
  ...DATOS,
  MAPA_MUNDIAL,
];
const LIB_CHART = [LIGHTWEIGHT_CHARTS];

const MS_REFRESCO = 20 * 60 * 1000;
const CLAVE_TAB = 'mkt_active_tab';

export default function Mercados() {
  const [pestana, setPestana] = useState(() => {
    try {
      const guardada = localStorage.getItem(CLAVE_TAB);
      const validas = ['general', ...MODULOS.map((m) => m.id)];
      const RENOMBRADAS = { energia: 'industriales', metales: 'industriales' };
      const id = RENOMBRADAS[guardada] || guardada;
      return validas.includes(id) ? id : 'general';
    } catch { return 'general'; }
  });

  usePageStyles(HOJAS_BASE);

  const abrirPestana = useCallback((id, subir = false) => {
    if (id !== 'general' && !MODULOS.some((modulo) => modulo.id === id)) return;
    setPestana(id);
    if (subir) window.scrollTo({ top: 0, behavior: 'auto' });
  }, []);

  const [datos, setDatos] = useState(null);
  const [chartListo, setChartListo] = useState(false);
  const [hora, setHora] = useState('');

  const [tickers, setTickers] = useState(TICKER_INICIAL);
  const [rangos, setRangos] = useState({ granos: '1y', industriales: '1y' });
  const [modos, setModos] = useState({ granos: 'candles', industriales: 'candles' });

  useEffect(() => {
    try { localStorage.setItem(CLAVE_TAB, pestana); } catch { /* sin almacenamiento */ }
  }, [pestana]);

  useEffect(() => {
    document.documentElement.classList.add('vn-dark-mercados');
    document.body.classList.add('vn-dark-mercados');
    return () => {
      document.documentElement.classList.remove('vn-dark-mercados');
      document.body.classList.remove('vn-dark-mercados');
    };
  }, []);

  useEffect(() => {
    loadScripts(LIB_CHART).then(() => setChartListo(true)).catch((e) => console.error('Mercados: LightweightCharts', e));
  }, []);

  useEffect(() => {
    let vivo = true;
    let stop = null;

    const ejecutar = async (VDS) => {
      const ahora = new Date();
      const h = ahora.toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit' });
      const [d, commercialPrices] = await Promise.all([
        cargarPrecios(VDS),
        cargarCotizacionesPuebla(),
      ]);
      if (!vivo) return;
      setDatos({ ...d, commercialPrices });
      setHora(h);
    };

    (async () => {
      try {
        await loadScripts(LIBS);
      } catch (e) { console.error('Mercados: no se pudo cargar data-service', e); return; }
      if (!vivo) return;

      const VDS = globalLegado('VDS');
      if (!VDS) { console.error('Mercados: data-service.js no expuso VDS.'); return; }

      stop = startPolling(() => ejecutar(VDS), MS_REFRESCO, { onError: (error) => console.error('Mercados:', error) });
    })();

    return () => { vivo = false; stop?.(); };
  }, []);

  const precios = datos?.precios;
  const mxnRate = datos?.mxnRate;
  const tasas = datos?.tasas;

  const ipi = useMemo(() => (precios ? calcIPI(precios) : null), [precios]);
  const granos = useMemo(() => (precios ? inteligenciaGranos(precios, mxnRate) : null), [precios, mxnRate]);
  const energia = useMemo(() => (precios ? inteligenciaEnergia(precios, mxnRate) : null), [precios, mxnRate]);
  const metales = useMemo(() => (precios ? inteligenciaMetales(precios, mxnRate) : null), [precios, mxnRate]);
  const proteinas = useMemo(
    () => (precios ? datosProteinas(
      precios, mxnRate, datos.hogsD, datos.cattleD, null, null, datos.commercialPrices, true,
    ) : null),
    [precios, mxnRate, datos],
  );

  const fuenteGranos = useMemo(() => ({
    maiz: { precio: precios?.maiz, hist: precios?.maiz_hist },
    trigo: { precio: precios?.trigo, hist: precios?.trigo_hist },
    soja: { precio: precios?.soja, hist: precios?.soja_hist },
  }), [precios]);

  const fuenteProteinas = useMemo(() => ({
    cerdo: { precio: datos?.hogsD?.price, hist: datos?.hogsD?.history },
    res: { precio: datos?.cattleD?.price, hist: datos?.cattleD?.history },
  }), [datos]);

  const simPut = useSimuladorOpcion('put', 'granos', fuenteGranos, mxnRate);
  const simCall = useSimuladorOpcion('call', 'granos', fuenteGranos, mxnRate);
  const simPutProt = useSimuladorOpcion('put', 'proteinas', fuenteProteinas, mxnRate);
  const simCallProt = useSimuladorOpcion('call', 'proteinas', fuenteProteinas, mxnRate);

  const [openInterest, setOpenInterest] = useState(() => {
    const bruto = peekCachedJson('/api/open-interest');
    if (!bruto) return null;
    const oiGranos = procesarOpenInterest(bruto, 'granos');
    const oiProteinas = procesarOpenInterest(bruto, 'proteinas');
    return (oiGranos || oiProteinas) ? { granos: oiGranos, proteinas: oiProteinas } : null;
  });
  useEffect(() => {
    if ((pestana !== 'granos' && pestana !== 'proteinas') || openInterest) return;
    let vivo = true;
    (async () => {
      try {
        const bruto = await fetchJsonSWR('/api/open-interest', { ttlMs: 120_000, credentials: 'same-origin' });
        if (!vivo) return;
        const oiGranos = procesarOpenInterest(bruto, 'granos');
        const oiProteinas = procesarOpenInterest(bruto, 'proteinas');
        if (oiGranos || oiProteinas) setOpenInterest({ granos: oiGranos, proteinas: oiProteinas });
      } catch (e) {
        console.warn('[mercados] interés abierto no disponible:', e.message);
      }
    })();
    return () => { vivo = false; };
  }, [pestana, openInterest]);

  const balanceMx = useMemo(() => balanceDe('Mexico'), []);
  const cargando = !precios;

  return (
    <>
      <Header />
      <div className="hdr-divider" />

      <div className="mkt-ticker">
        <div className="ticker-inner">
          {[...Array(2)].flatMap((_, rep) => [
            ['Maíz', precios?.maiz, precios?.maiz_pct, 2],
            ['Soja', precios?.soja, precios?.soja_pct, 2],
            ['Trigo', precios?.trigo, precios?.trigo_pct, 2],
            ['Sorgo', precios?.sorgo, precios?.sorgo_pct, 2],
            ['WTI', precios?.wti, precios?.wti_pct, 2],
            ['Gas Nat.', precios?.gasnat, precios?.gasnat_pct, 3],
            ['Cobre', precios?.cobre, precios?.cobre_pct, 2],
            ['Aluminio', precios?.aluminio, precios?.aluminio_pct, 0],
            ['USD/MXN', mxnRate, null, 2],
          ].map(([lbl, precio, pct, dec], i) => (
            <div className="tk-item" key={`${rep}-${i}`}>
              <span className="tk-lbl">{lbl}</span>
              <span className="tk-val">{precio != null ? `$${num(precio).toFixed(dec)}` : '–'}</span>
              {pct != null && <span className={`tk-pct ${num(pct) >= 0 ? 'up' : 'down'}`}>{fmtPct(pct)}</span>}
            </div>
          )))}
        </div>
      </div>

      <div className={`mkt-wrap${pestana === 'general' ? ' mkt-cards-overview' : ''}`}>
        {pestana !== 'general' && (() => {
          const activo = MODULOS.find((m) => m.id === pestana);
          if (!activo) return null;
          return (
            <section className={`mkt-detail-nav mdn-${activo.id}`} aria-labelledby="mkt-detail-title">
              <button
                className="mkt-detail-back"
                type="button"
                onClick={() => abrirPestana('general', true)}
              >
                <i className="fas fa-arrow-left" aria-hidden="true" />
                <span>Volver al resumen</span>
              </button>

              <div className="mkt-detail-heading">
                <span className="mkt-detail-eyebrow">{activo.sub}</span>
                <h2 id="mkt-detail-title">{activo.titulo}</h2>
                <p>{activo.desc}</p>
              </div>

              <nav
                className="mkt-detail-tabs"
                aria-label="Apartados de Mercados"
                style={{ '--tabs': MODULOS.length }}
              >
                {MODULOS.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    className={m.id === pestana ? 'is-active' : undefined}
                    aria-current={m.id === pestana ? 'page' : undefined}
                    onClick={() => abrirPestana(m.id, true)}
                  >
                    <i className={`fas ${m.icono}`} aria-hidden="true" />
                    <span>{m.titulo.replace('Mercado de ', '')}</span>
                  </button>
                ))}
              </nav>
            </section>
          );
        })()}

        {pestana === 'general' && (
          <div>
            <div className="hub-hero">
              <div className="hub-hero-accent-mkt" />
              <div className="hub-hero-beam-mkt" />
              <div style={{ position: 'relative', zIndex: 1 }}>
                <div className="hub-hero-eyebrow"><div className="hub-hero-dot-w" />VALLNews · Mercado de Insumos</div>
                <div className="hub-hero-title">Mercados</div>
                <div className="hub-hero-sub">
                  <span className="live-dot" />
                  Granos · Energía y Metales · Proteínas &nbsp;·&nbsp;
                  <span style={{ fontFamily: "'JetBrains Mono',monospace", fontSize: '.6rem' }}>{hora || '-'}</span>
                </div>
              </div>
              <div style={{ position: 'relative', zIndex: 1, display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '.5rem' }}>
                <div className="hub-hero-live-mkt"><div className="hub-live-dot-mkt" />Datos en vivo</div>
                <span style={{ fontSize: '.54rem', fontWeight: 700, padding: '.2rem .7rem', borderRadius: 20, background: 'rgba(255,255,255,.12)', color: 'rgba(255,255,255,.8)', border: '1px solid rgba(255,255,255,.18)', fontFamily: "'JetBrains Mono',monospace" }}>
                  IPI {ipi ? ipi.score : '-'}/100
                </span>
              </div>
            </div>

            <ModuleEntryCards modulos={MODULOS} label="Explorar mercados" onOpen={(id) => abrirPestana(id, true)} cotizaciones={{
              granos: {
                etiqueta: 'Maíz', precio: precios?.maiz, unidad: 'USD / bushel', verificado: precios?.maiz_real,
                estado: cargando ? 'Cargando cotización…' : precios.maiz_real ? 'Cotización disponible' : 'Valor de referencia',
                grafica: precios?.maiz_real && precios.maiz_hist?.length >= 2 && precios.maiz_hist.every(Number.isFinite)
                  ? <Minigrafica datos={precios.maiz_hist} etiqueta="Maíz" /> : null,
              },
              industriales: {
                etiqueta: 'Petróleo WTI', precio: precios?.wti, unidad: 'USD / barril', verificado: precios?.wti_real,
                estado: cargando ? 'Cargando cotización…' : precios.wti_real ? 'Cotización disponible' : 'Valor de referencia',
                grafica: precios?.wti_real && precios.wti_hist?.length >= 2 && precios.wti_hist.every(Number.isFinite)
                  ? <Minigrafica datos={precios.wti_hist} etiqueta="WTI" /> : null,
              },
              proteinas: {
                etiqueta: 'Cerdo · mercado físico', precio: proteinas?.precios.pork, unidad: 'MXN / kg · Nacional', verificado: proteinas?.real.pork,
                estado: cargando ? 'Cargando cotización…' : proteinas?.real.pork ? 'Promedio nacional SNIIM' : 'Sin cotización verificada',
              },
            }} />
          </div>
        )}

        <Suspense fallback={null}>
          {pestana === 'granos' && (
            <PanelGranos
              hora={hora} granos={granos} precios={precios} mxnRate={mxnRate} tasas={tasas} cargando={cargando}
              tickers={tickers} setTickers={setTickers} rangos={rangos} setRangos={setRangos}
              modos={modos} setModos={setModos} chartListo={chartListo}
              openInterest={openInterest} simPut={simPut} simCall={simCall}
            />
          )}

          {pestana === 'industriales' && (
            <PanelIndustriales
              hora={hora} energia={energia} metales={metales} precios={precios} mxnRate={mxnRate} tasas={tasas} cargando={cargando}
              tickers={tickers} setTickers={setTickers} rangos={rangos} setRangos={setRangos}
              modos={modos} setModos={setModos} chartListo={chartListo}
            />
          )}

          {pestana === 'proteinas' && (
            <PanelProteinas
              hora={hora} proteinas={proteinas} balanceMx={balanceMx}
              openInterest={openInterest} simPutProt={simPutProt} simCallProt={simCallProt}
            />
          )}
        </Suspense>
      </div>

      <Footer />
    </>
  );
}
