import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { NavLink, Link, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext.jsx';
import useIdioma, { IDIOMAS } from '../lib/idioma.js';
import { apiPost } from '../api/client.js';
import { writeOrionReportHandoff } from '../lib/orionHandoff.js';
import './Header.css';

/*
 * Cabecera compartida: barra superior fina + rail lateral de secciones.
 *
 * Antes eran DOS filas completas (logo con eslogan centrado, y debajo los
 * enlaces separados por líneas verticales), unos 118 px de alto fijo en todas
 * las rutas. Ahora la barra mide 52 px y las secciones viven en un rail
 * vertical de 68 px, así que el contenido recupera altura de pantalla, que es
 * lo que escasea en las páginas de datos.
 *
 * El rail es `position: fixed`, y el desplazamiento del contenido lo hace
 * `body.vn-rail { padding-left }` — se pone al montar y se quita al desmontar,
 * el mismo patrón que el piloto oscuro. Los modales `position: fixed` a 100vw
 * siguen cubriendo la pantalla entera a propósito: son superposiciones.
 *
 * Sigue usando <Link>/<NavLink>: la navegación ocurre dentro de la SPA, sin
 * recargar el documento ni volver a descargar CSS y datos.
 */

/* `tono` es la familia de color de sección de base.css, validada para visión
   con deficiencia de color. Se reutiliza aquí para que el indicador del rail
   diga de qué sección se trata también por color, no solo por posición. */
/* `corto` es lo que se pinta en el rail, que solo tiene 68 px de ancho.
   "Geopolítica" no cabe y salía recortada con puntos suspensivos, que es la
   peor de las opciones: ocupa lo mismo y además no se lee. La abreviatura va
   explícita, y el nombre completo se conserva en `texto` para el cajón móvil,
   la paleta de comandos y el título accesible del enlace. */
/* `claves` son sinónimos para la paleta: lo que uno teclea buscando una sección
   casi nunca es su nombre. "dólar" o "tipo de cambio" llevan a México, "bolsa"
   o "tasas" a Finanzas. Van sin acentos porque la comparación se hace sobre
   texto aplanado. */
const SECCIONES = [
  { a: '/inicio', icono: 'fa-house', texto: 'Inicio', tono: null, claves: 'portada home principal resumen' },
  { a: '/informes', icono: 'fa-file-lines', texto: 'Informes', tono: 'finanzas', claves: 'reportes ejecutivos biblioteca decisiones pdf exportar evidencia' },
  { a: '/finanzas', icono: 'fa-chart-line', texto: 'Finanzas', tono: 'finanzas', claves: 'bolsa tasas deuda bonos divisas banxico tiie acciones' },
  { a: '/mercados', icono: 'fa-globe', texto: 'Mercados', tono: 'mercados', claves: 'commodities materias primas petroleo wti maiz granos cobre indices proteinas carne cerdo res pollo huevo sniim radar ml' },
  { a: '/mexico', icono: 'fa-flag', texto: 'México', tono: 'mexico', claves: 'peso dolar tipo de cambio inflacion nacional mxn' },
  { a: '/noticias', icono: 'fa-newspaper', texto: 'Noticias', tono: null, claves: 'actualidad titulares noticias mexico mundo finanzas bolsa cosechas agricultura ganaderia' },
  { a: '/orion', icono: 'fa-wand-magic-sparkles', texto: 'ORION', tono: 'ai', claves: 'orion asistente inteligencia artificial chat analisis prediccion' },
];

/* Fuera del rail pero alcanzables desde la paleta: sacarlas del menú no debería
   dejar la página sin ninguna puerta de entrada. Ajustes tiene además el avatar
   de la barra. */
const OTRAS = [
  { a: '/configuracion', icono: 'fa-gear', texto: 'Configuración', tono: null, claves: 'ajustes tema cuenta preferencias perfil' },
];

/**
 * Marca en el nombre el trozo que coincide con lo tecleado.
 *
 * Se compara sobre el texto aplanado pero se recorta el ORIGINAL, para no
 * devolver "Mexico" donde pone "México". Los índices cuadran porque quitar una
 * tilde de un carácter precompuesto deja un carácter: si algún día entrara
 * texto ya descompuesto, el resaltado se correría una letra —feo, no roto.
 *
 * Devuelve el texto tal cual cuando la coincidencia vino por sinónimo o por
 * letras sueltas: ahí no hay un tramo continuo que marcar.
 */
function resaltar(texto, consulta) {
  const q = plano(consulta.trim());
  if (!q) return texto;
  const i = plano(texto).indexOf(q);
  if (i < 0) return texto;
  return (
    <>
      {texto.slice(0, i)}
      <mark className="vn-paleta-marca">{texto.slice(i, i + q.length)}</mark>
      {texto.slice(i + q.length)}
    </>
  );
}

/** Sin acentos ni mayúsculas: buscar "mexico" tiene que encontrar "México".
    El rango de marcas diacriticas va escapado y no con los caracteres
    literales: son combinantes invisibles, y cualquier reguardado del archivo con
    otra codificación los destruye sin dejar rastro en el diff. */
const plano = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

const DESCRIPCIONES = {
  '/inicio': 'El panorama de mercados, noticias y producción',
  '/informes': 'Crea, revisa y comparte tus reportes',
  '/finanzas': 'Acciones, bonos y divisas en perspectiva',
  '/mercados': 'Granos, ganado y materias primas',
  '/mexico': 'Economía y actividad productiva de México',
  '/noticias': 'Actualidad para entender tu sector',
  '/orion': 'Conecta tus preguntas con precios y contexto',
  '/configuracion': 'Tu cuenta y tus preferencias',
};

function Lupa() {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5" /><path d="m16 16 4.5 4.5" /></svg>;
}

export default function Header() {
  const [menuOpen, setMenuOpen] = useState(false);
  const [paletaOpen, setPaletaOpen] = useState(false);
  const [consulta, setConsulta] = useState('');
  const [marcado, setMarcado] = useState(0);
  const [compacto, setCompacto] = useState(() => window.innerWidth <= 1100);

  const menuButtonRef = useRef(null);
  const navRef = useRef(null);
  const listaRef = useRef(null);
  const inputRef = useRef(null);
  const paletaRef = useRef(null);
  const busquedaButtonRef = useRef(null);
  const idiomaRef = useRef(null);
  const navigate = useNavigate();
  const { pathname } = useLocation();
  // Una ruta retirada temporalmente del rail puede seguir abierta desde un
  // marcador. En ese caso la cabecera se mantiene neutral, sin fingir que el
  // usuario se encuentra en Inicio.
  const seccionActual = SECCIONES.find((seccion) => seccion.a === pathname) || { texto: 'VALLNews', tono: null };

  const { user, logout } = useAuth();
  const [idioma, cambiarIdioma] = useIdioma();
  const [idiomaOpen, setIdiomaOpen] = useState(false);
  const idiomaActual = IDIOMAS.find((item) => item.lang === idioma) || IDIOMAS[0];

  useEffect(() => {
    if (!idiomaOpen) return undefined;
    const cerrar = (event) => {
      if (event.type === 'keydown' && event.key !== 'Escape') return;
      if (event.type !== 'keydown' && idiomaRef.current?.contains(event.target)) return;
      setIdiomaOpen(false);
    };
    document.addEventListener('pointerdown', cerrar);
    document.addEventListener('keydown', cerrar);
    return () => {
      document.removeEventListener('pointerdown', cerrar);
      document.removeEventListener('keydown', cerrar);
    };
  }, [idiomaOpen]);

  // ── Rail: desplaza el contenido mientras esta cabecera esté montada ─────────
  useLayoutEffect(() => {
    document.body.classList.add('vn-rail');
    return () => document.body.classList.remove('vn-rail');
  }, []);

  // ── Aguja: un único indicador que se desliza al elemento activo ─────────────
  /* Antes cada elemento activo dibujaba su propia barrita con un ::before. Con
     una sola que se mueve, el cambio de sección se ve —el ojo sigue la barra— y
     además desaparece el salto entre dos marcas distintas.
     Se mide el DOM en vez de calcularlo: la altura del elemento depende de si la
     etiqueta cabe en una línea o en dos, y eso solo lo sabe el navegador.
     useLayoutEffect y no useEffect: midiendo después de pintar se ve un
     fotograma con la aguja en el sitio anterior. */
  const [aguja, setAguja] = useState(null);
  useLayoutEffect(() => {
    const lista = listaRef.current;
    if (!lista) return undefined;
    const medir = () => {
      const activo = lista.querySelector('.vn-nav-item.activo');
      setAguja(activo ? { y: activo.offsetTop, alto: activo.offsetHeight } : null);
    };
    medir();
    // El rail cambia de forma al pasar a cajón móvil y al reflotar las
    // etiquetas; sin observarlo la aguja se queda donde estaba.
    if (typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(medir);
    ro.observe(lista);
    return () => ro.disconnect();
  }, [pathname]);

  // ── Cerrar sesión ───────────────────────────────────────────────────────────
  /* Confirmar la revocación del servidor antes de limpiar el contexto local.
     Si falla, conservar la sesión y mostrar una opción de reintento. */
  const [saliendo, setSaliendo] = useState(false);
  const [logoutError,setLogoutError]=useState('');
  const cerrarSesion = useCallback(async () => {
    if (saliendo) return;
    setSaliendo(true);
    setLogoutError('');
    try {const result=await apiPost('/api/logout',{});if(!result.ok || !result.data?.success)throw Error('No se pudo confirmar el cierre de sesión. Reintenta.');}catch(error){setLogoutError(error.message);setSaliendo(false);return;}
    logout();
    navigate('/', { replace: true });
  }, [saliendo, logout, navigate]);

  // ── Menú móvil: bloqueo de scroll, foco atrapado y Escape ───────────────────
  useEffect(() => {
    document.body.style.overflow = menuOpen ? 'hidden' : '';
    let firstFocusFrame, focusFrame;
    if (menuOpen) firstFocusFrame = requestAnimationFrame(() => {
      focusFrame = requestAnimationFrame(() => navRef.current?.querySelector('a[href]')?.focus());
    });

    const handleKeyDown = (event) => {
      if (!menuOpen) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        setMenuOpen(false);
        requestAnimationFrame(() => menuButtonRef.current?.focus());
        return;
      }
      if (event.key !== 'Tab') return;
      const focusable = [...(navRef.current?.querySelectorAll('a[href], button:not([disabled])') || [])];
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    const handleResize = () => {
      setCompacto(window.innerWidth <= 1100);
      if (window.innerWidth > 1100) setMenuOpen(false);
    };

    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('resize', handleResize, { passive: true });
    return () => {
      cancelAnimationFrame(firstFocusFrame);
      cancelAnimationFrame(focusFrame);
      document.body.style.overflow = '';
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('resize', handleResize);
    };
  }, [menuOpen]);

  useEffect(() => {
    if (!idiomaOpen) return undefined;
    // Espera al primer cuadro de la transición de visibilidad del menú móvil.
    const focusSelected = () => idiomaRef.current?.querySelector('[aria-selected="true"]')?.focus();
    let focusFrame;
    const firstFrame = requestAnimationFrame(() => {
      focusFrame = requestAnimationFrame(focusSelected);
    });
    // La transición dura 240 ms. El respaldo también funciona si el navegador
    // suspende los cuadros de animación de una pestaña en segundo plano.
    const fallback = window.setTimeout(focusSelected, menuOpen ? 260 : 0);
    return () => { cancelAnimationFrame(firstFrame); cancelAnimationFrame(focusFrame); window.clearTimeout(fallback); };
  }, [idiomaOpen, menuOpen]);

  // ── Paleta de comandos: ⌘K / Ctrl+K ────────────────────────────────────────
  /* El buscador navega por secciones y acciones. Los sinónimos permiten
     descubrir un destino por tema sin depender de su nombre en el menú. */
  const abrirPaleta = useCallback(() => {
    setMenuOpen(false);
    setIdiomaOpen(false);
    setConsulta('');
    setMarcado(0);
    setPaletaOpen(true);
  }, []);

  useEffect(() => {
    const atajo = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        if (document.querySelector('[aria-modal="true"]:not(#vn-search-dialog)')) return;
        e.preventDefault();
        setMenuOpen(false);
        setIdiomaOpen(false);
        setPaletaOpen((abierta) => {
          if (abierta) return false;
          setConsulta('');
          setMarcado(0);
          return true;
        });
      }
    };
    document.addEventListener('keydown', atajo);
    return () => document.removeEventListener('keydown', atajo);
  }, []);

  const preguntarOrion = useCallback((prompt, titulo = 'Consulta desde Paleta de Comandos') => {
    const accountEmail = typeof user === 'string' ? user : (user?.email || '');
    writeOrionReportHandoff({
      accountEmail,
      source: 'command-palette',
      title: titulo,
      prompt,
      createdAt: new Date().toISOString(),
    });
    navigate('/orion');
  }, [navigate, user]);

  /* Atajos directos a los motores de inteligencia y análisis de ORION. */
  const INTELIGENCIA = useMemo(() => [
    {
      id: 'intel-margenes', icono: 'fa-scale-balanced', tono: 'mercados',
      texto: 'Márgenes Netos y TIIE Banxico',
      descripcion: 'Desglose por kg con pasta de soya ZM=F, base física MX y TIIE 28d en vivo',
      claves: 'margen margenes neto tiie banxico pasta soya maiz racion fcr cerdo res pollo huevo',
      a: '/mercados',
    },
    {
      id: 'intel-backtest', icono: 'fa-clock-rotate-left', tono: 'mercados',
      texto: 'Backtesting de Compras (64 semanas)',
      descripcion: 'Spot semanal vs. cobertura oportunista guiada por señales VALLNews',
      claves: 'backtest backtesting cobertura spot compra ahorro historico percentil',
      a: '/mercados',
    },
    {
      id: 'intel-observatorio', icono: 'fa-satellite-dish', tono: 'mercados',
      texto: 'Observatorio de Calidad y Frescura',
      descripcion: 'Auditoría en vivo de fuentes oficiales (SNIIM, USDA, DG AGRI, CEPEA, FRED)',
      claves: 'observatorio frescura fuentes sniim usda cepea dg agri odepa midagri fred calidad ml',
      a: '/mercados',
    },
    {
      id: 'orion-atribucion', icono: 'fa-wand-magic-sparkles', tono: 'ai',
      texto: 'ORION · ¿Qué movió los márgenes en 30 días?',
      descripcion: 'Atribución automática entre precio MX, granos y USD/MXN',
      claves: 'atribucion 30 dias movimiento margen fx tipo cambio granos porque subio bajo',
      hacer: () => preguntarOrion(
        'Haz un resumen ejecutivo de la atribución de márgenes de los últimos 30 días (cerdo, res, pollo y huevo), separando efecto precio físico MX, maíz/pasta de soya y tipo de cambio USD/MXN.',
        'Atribución de márgenes 30d',
      ),
      cerrar: true,
    },
    {
      id: 'orion-cobertura', icono: 'fa-bolt', tono: 'ai',
      texto: 'ORION · Estrategia de compra y cobertura hoy',
      descripcion: 'Cruza percentiles 52s, paridad de importación y backtesting 64s',
      claves: 'estrategia compra cobertura oportunidad importar paridad recomendacion',
      hacer: () => preguntarOrion(
        'Con base en los márgenes netos tras TIIE, percentiles de 52 semanas, paridad de importación y backtesting de 64 semanas, ¿en qué especie conviene adelantar compra hoy y dónde conviene esperar?',
        'Estrategia de compra y cobertura',
      ),
      cerrar: true,
    },
  ], [preguntarOrion]);

  /* Un solo acceso permite encontrar el selector desde la búsqueda, sin
     duplicar las seis opciones en cada consulta. */
  const ACCIONES = useMemo(() => [
    {
      id: 'idioma', icono: 'fa-globe', tono: null,
      texto: 'Cambiar idioma', descripcion: 'Elige el idioma de la app y de tus exportaciones', claves: 'idioma idiomas language languages traducir traduccion español ingles inglés english frances francés français italiano deutsch japones japonés 日本語',
      hacer: () => { setMenuOpen(compacto); setIdiomaOpen(true); }, cerrar: true,
    },
    {
      id: 'salir', icono: 'fa-arrow-right-from-bracket', tono: null,
      texto: 'Cerrar sesión', claves: 'salir logout desconectar cuenta',
      hacer: cerrarSesion, cerrar: true,
    },
  ], [cerrarSesion, compacto]);

  const TODO = useMemo(
    () => [
      ...SECCIONES.map((d) => ({ ...d, grupo: 'Secciones' })),
      ...INTELIGENCIA.map((d) => ({ ...d, grupo: 'Inteligencia y Atajos' })),
      ...OTRAS.map((d) => ({ ...d, grupo: 'Otras páginas' })),
      ...ACCIONES.map((d) => ({ ...d, grupo: 'Acciones' })),
    ],
    [INTELIGENCIA, ACCIONES]
  );

  /* Puntuación. Antes era un `includes` sobre el nombre y nada más: escribir
     "dolar" no encontraba México, y "geo" sí encontraba Geopolítica solo porque
     el nombre empieza igual. Ahora se mira también la lista de sinónimos, y en
     último lugar se acepta que las letras aparezcan EN ORDEN aunque no sean
     seguidas ("gpl" → Geopolítica), que es lo que hace que teclear rápido
     funcione. El número que devuelve es la calidad de la coincidencia, para
     que lo mejor quede arriba y no lo primero que se declaró. */
  const puntuar = useCallback((destino, q) => {
    const nombre = plano(destino.texto);
    if (nombre === q) return 100;
    if (nombre.startsWith(q)) return 90;
    if (nombre.includes(q)) return 75;
    const claves = plano(destino.claves || '');
    if (claves.split(/\s+/).some((k) => k.startsWith(q))) return 60;
    if (claves.includes(q)) return 45;
    let i = 0;
    for (const c of nombre) if (c === q[i]) i++;
    return i === q.length ? 20 : 0;
  }, []);

  const resultados = useMemo(() => {
    const raw = consulta.trim();
    const q = plano(raw);
    if (!q) return TODO;
    const matched = TODO
      .map((d) => ({ d, p: puntuar(d, q) }))
      .filter((x) => x.p > 0)
      .sort((a, b) => b.p - a.p)
      .map((x) => x.d);
    if (raw.length >= 3) {
      matched.push({
        id: 'orion-consulta-libre',
        icono: 'fa-wand-magic-sparkles',
        tono: 'ai',
        grupo: 'ORION AI',
        texto: `Preguntar a ORION: “${raw.slice(0, 72)}${raw.length > 72 ? '…' : ''}”`,
        descripcion: 'Abre el chat de ORION con esta consulta pre-cargada',
        hacer: () => preguntarOrion(raw, 'Consulta rápida desde Ctrl+K'),
        cerrar: true,
      });
    }
    return matched;
  }, [consulta, TODO, puntuar, preguntarOrion]);

  /* La lista se pinta por grupos, pero el teclado recorre una sola secuencia:
     por eso el índice del marcado es el de `resultados` y los encabezados se
     insertan al pintar. Con la lista ordenada por puntuación, los grupos solo
     aparecen si el orden no los mezcla, así que al buscar se muestran planos. */
  const agrupados = useMemo(() => {
    if (consulta.trim()) return [{ grupo: null, items: resultados }];
    const orden = ['Secciones', 'Inteligencia y Atajos', 'Otras páginas', 'Acciones'];
    return orden
      .map((grupo) => ({ grupo, items: resultados.filter((d) => d.grupo === grupo) }))
      .filter((g) => g.items.length);
  }, [consulta, resultados]);

  useEffect(() => {
    if (!paletaOpen) return undefined;
    const previousFocus = document.activeElement;
    const searchButton = busquedaButtonRef.current;
    const previousOverflow = document.body.style.overflow;
    const rootStyle = document.documentElement.style;
    const previousRootOverflow = rootStyle.overflow;
    const previousGutter = rootStyle.scrollbarGutter;
    document.body.style.overflow = 'hidden';
    rootStyle.scrollbarGutter = 'stable';
    rootStyle.overflow = 'hidden';
    const focusFrame = requestAnimationFrame(() => inputRef.current?.focus());
    const keepFocus = (event) => {
      if (!paletaRef.current?.contains(event.target)) inputRef.current?.focus();
    };
    document.addEventListener('focusin', keepFocus);
    return () => {
      cancelAnimationFrame(focusFrame);
      document.removeEventListener('focusin', keepFocus);
      document.body.style.overflow = previousOverflow;
      rootStyle.overflow = previousRootOverflow;
      rootStyle.scrollbarGutter = previousGutter;
      if (previousFocus?.isConnected && !previousFocus.closest('[inert]')) previousFocus.focus();
      else searchButton?.focus();
    };
  }, [paletaOpen]);

  useEffect(() => {
    if (paletaOpen) paletaRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [marcado, paletaOpen]);

  const ejecutar = useCallback((destino) => {
    if (!destino) return;
    if (destino.hacer) {
      if (destino.cerrar !== false) setPaletaOpen(false);
      destino.hacer();
      return;
    }
    setPaletaOpen(false);
    navigate(destino.a);
  }, [navigate]);

  const teclasPaleta = (e) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'Escape') { e.preventDefault(); setPaletaOpen(false); return; }
    if (e.key === 'Tab') {
      const focusable = [...paletaRef.current.querySelectorAll('input, button:not([disabled])')];
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last?.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first?.focus(); }
      return;
    }
    // Los accesos y el cierre conservan su Enter nativo; las flechas navegan
    // los resultados desde el campo de búsqueda.
    if (e.target !== inputRef.current) return;
    const n = resultados.length;
    if (e.key === 'ArrowDown') { e.preventDefault(); setMarcado((i) => (i + 1) % Math.max(n, 1)); return; }
    if (e.key === 'ArrowUp') { e.preventDefault(); setMarcado((i) => (i - 1 + n) % Math.max(n, 1)); return; }
    if (e.key === 'Home') { e.preventDefault(); setMarcado(0); return; }
    if (e.key === 'End') { e.preventDefault(); setMarcado(Math.max(n - 1, 0)); return; }
    if (e.key === 'Enter') { e.preventDefault(); ejecutar(resultados[marcado]); }
  };

  const closeMenu = () => setMenuOpen(false);

  return (
    <>
      <header className="vn-topbar">
        <div className="vn-topbar-identidad">
          <Link className="vn-brand" to="/inicio">
            <span className="vn-rail-cap" aria-hidden="true">
              <img className="vn-brand-logo" src="/assets/img/brand/logo.png" alt="" width="52" height="36" />
            </span>
            <span className="vn-brand-txt">VALLNews</span>
          </Link>

          <span
            className="vn-contexto"
            style={seccionActual.tono ? { '--tono': `var(--sec-${seccionActual.tono})` } : undefined}
            aria-label={`Sección actual: ${seccionActual.texto}`}
          >
            <span className="vn-contexto-punto" aria-hidden="true" />
            <span className="vn-contexto-etq">Sección</span>
            <strong>{seccionActual.texto}</strong>
          </span>
        </div>

        <button
          type="button"
          ref={busquedaButtonRef}
          className="vn-cmd"
          onClick={abrirPaleta}
          aria-label="Buscar en VALLNEWS"
          aria-haspopup="dialog"
          aria-expanded={paletaOpen}
          aria-controls={paletaOpen ? 'vn-search-dialog' : undefined}
          title="Explorar secciones · Ctrl+K o ⌘K"
        >
          <span className="vn-cmd-icono" aria-hidden="true">
            <Lupa />
          </span>
          <span className="vn-cmd-copy">
            <span className="vn-cmd-txt">Explora VALLNEWS</span>
          </span>
          <kbd className="vn-cmd-kbd">Ctrl <span>K</span></kbd>
        </button>

        <div className="vn-topbar-acciones">
          {/* La inicial del correo en vez de un icono de persona genérico: es el
              único dato real que hay del usuario y confirma con qué cuenta se
              está dentro, que es justo lo que se viene a mirar aquí. */}
          <Link to="/configuracion" className="vn-cuenta" title={user ? `Cuenta: ${user}` : 'Configuración de cuenta'}>
            <span className="vn-cuenta-inicial" aria-hidden="true">
              <i className="fas fa-user" />
            </span>
            <span className="vn-sr">{user ? `Cuenta de ${user}. Ir a configuración` : 'Configuración de cuenta'}</span>
          </Link>

          <button
            ref={menuButtonRef}
            className={`vn-hamburger${menuOpen ? ' vn-ham-open' : ''}`}
            type="button"
            aria-label={menuOpen ? 'Cerrar menú' : 'Abrir menú'}
            aria-controls="vn-react-primary-navigation"
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen((open) => !open)}
          >
            <span /><span /><span />
          </button>
        </div>

      <nav
        ref={navRef}
        id="vn-react-primary-navigation"
        className={`vn-nav${menuOpen ? ' vn-nav-open' : ''}`}
        aria-label="Navegación principal"
        inert={compacto && !menuOpen ? '' : undefined}
      >
        <div className="vn-nav-lista" ref={listaRef}>
          {/* La aguja va ANTES que los enlaces para quedar por debajo de ellos
              sin necesidad de z-index. Sale del marcado cuando no hay sección
              activa (una ruta que no esté en el rail), en vez de quedarse
              apuntando a un sitio que ya no corresponde. */}
          {aguja && (
            <span
              className="vn-nav-aguja"
              aria-hidden="true"
              style={{
                '--y': `${aguja.y}px`,
                '--alto': `${aguja.alto}px`,
                '--tono': seccionActual.tono ? `var(--sec-${seccionActual.tono})` : '#7fb2e6',
              }}
            />
          )}
          {SECCIONES.map(({ a, icono, texto, corto, tono }) => (
            <NavLink
              key={a}
              to={a}
              className={({ isActive }) => `vn-nav-item${isActive ? ' activo' : ''}`}
              style={tono ? { '--tono': `var(--sec-${tono})` } : undefined}
              onClick={closeMenu}
              title={texto}
            >
              <i className={`fas ${icono}`} aria-hidden="true" />
              {/* Dos etiquetas, una visible cada vez: el rail estrecho usa la
                  abreviatura y el cajón móvil, que tiene sitio de sobra, el
                  nombre completo. La que no se ve queda oculta a la vista pero
                  legible por lector de pantalla, así que la navegación asistida
                  nunca oye "Geopol.". */}
              <span className="vn-nav-txt vn-nav-corto" aria-hidden="true">{corto || texto}</span>
              <span className="vn-nav-txt vn-nav-largo">{texto}</span>
            </NavLink>
          ))}
        </div>

        {/* ── Pie del rail ──────────────────────────────────────────────────
            El rail tenía secciones arriba y dos tercios de alto vacíos debajo.
            Aquí viven el idioma y la salida, separados de la navegación porque
            no son destinos: son acciones globales. */}
        <div className="vn-nav-pie">
          <div className={`vn-idioma notranslate${idiomaOpen ? ' abierto' : ''}`} translate="no" ref={idiomaRef}>
            <button
              type="button"
              className="vn-nav-item vn-nav-accion vn-idioma-boton"
              onClick={() => setIdiomaOpen((abierto) => !abierto)}
              title={`Idioma: ${idiomaActual.nombre}`}
              aria-haspopup="listbox"
              aria-expanded={idiomaOpen}
            >
              <i className="fas fa-globe vn-idioma-globo" aria-hidden="true" />
              <span className="vn-nav-txt">{idiomaActual.code}</span>
            </button>
            {idiomaOpen && (
              <div className="vn-idioma-menu" role="listbox" aria-label="Idioma de la página">
                <div className="vn-idioma-titulo">Idioma</div>
                {IDIOMAS.map((opcion) => (
                  <button
                    key={opcion.lang}
                    type="button"
                    role="option"
                    aria-selected={opcion.lang === idioma}
                    className={opcion.lang === idioma ? 'activo' : ''}
                    onClick={() => { setIdiomaOpen(false); cambiarIdioma(opcion.lang); }}
                  >
                    <span aria-hidden="true">{opcion.bandera}</span>
                    <strong>{opcion.nombre}</strong>
                    <small>{opcion.code}</small>
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Ajustes salió del rail el 2026-08-18. Se llega por el avatar de la
              barra y por la paleta; no hacía falta una tercera puerta. */}
          <button
            type="button"
            className="vn-nav-item vn-nav-accion vn-nav-salir"
            onClick={cerrarSesion}
            disabled={saliendo}
            title={user ? `Cerrar la sesión de ${user}` : 'Cerrar sesión'}
          >
            <i className={`fas ${saliendo ? 'fa-circle-notch vn-girando' : 'fa-arrow-right-from-bracket'}`} aria-hidden="true" />
            <span className="vn-nav-txt">{saliendo ? 'Saliendo' : 'Salir'}</span>
          </button>
        </div>
      </nav>
      </header>
      {logoutError && <p role="alert" style={{padding:'10px 16px',margin:0,background:'#472b32',color:'#fff'}}>{logoutError}</p>}

      {paletaOpen && (
        <div
          className="vn-paleta-fondo"
          role="presentation"
          onMouseDown={(e) => { if (e.target === e.currentTarget) setPaletaOpen(false); }}
        >
          <div
            ref={paletaRef}
            id="vn-search-dialog"
            className="vn-paleta"
            role="dialog"
            aria-modal="true"
            aria-labelledby="vn-search-title"
            aria-describedby="vn-search-description"
            onKeyDown={teclasPaleta}
          >
            <div className="vn-search-heading">
              <div>
                <span className="vn-search-eyebrow">TU SIGUIENTE PERSPECTIVA</span>
                <h2 id="vn-search-title">Explora VALLNEWS</h2>
                <p id="vn-search-description">Encuentra una sección o una acción de la plataforma.</p>
              </div>
              <button className="vn-search-close" type="button" onClick={() => setPaletaOpen(false)} aria-label="Cerrar búsqueda">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg>
              </button>
            </div>
            <div className="vn-paleta-campo">
              <Lupa />
              <input
                ref={inputRef}
                type="text"
                value={consulta}
                onChange={(e) => { setConsulta(e.target.value); setMarcado(0); }}
                placeholder="Prueba con bolsa, cerdo o reportes…"
                aria-label="Buscar sección o acción"
                role="combobox"
                aria-autocomplete="list"
                aria-expanded="true"
                aria-controls="vn-search-results"
                aria-activedescendant={resultados.length ? `vn-search-option-${marcado}` : undefined}
                autoComplete="off"
                spellCheck="false"
              />
              {consulta && (
                <button
                  type="button"
                  className="vn-paleta-limpiar"
                  onClick={() => { setConsulta(''); inputRef.current?.focus(); }}
                  aria-label="Borrar la búsqueda"
                >
                  <i className="fas fa-xmark" aria-hidden="true" />
                </button>
              )}
              <kbd>ESC</kbd>
            </div>

            {!consulta.trim() && (
              <div className="vn-search-shortcuts" role="group" aria-label="Accesos rápidos">
                {['/mercados', '/noticias', '/orion'].map((a) => {
                  const d = TODO.find(item => item.a === a);
                  return <button key={a} type="button" onClick={() => ejecutar(d)}><i className={`fas ${d.icono}`} aria-hidden="true" />{d.texto}<span aria-hidden="true">↗</span></button>;
                })}
              </div>
            )}
            <div className="vn-search-summary" role="status" aria-live="polite">
              <span>{consulta.trim() ? 'Resultados de búsqueda' : 'Explora la plataforma'}</span>
              <span><span className="notranslate" translate="no">{resultados.length}</span>{' '}<span>{resultados.length === 1 ? 'destino' : 'destinos'}</span></span>
            </div>

            <ul id="vn-search-results" className="vn-paleta-lista" role="listbox" aria-label="Resultados">
              {agrupados.map(({ grupo, items }) => (
                <Fragment key={grupo || '_'}>
                  {grupo && <li className="vn-paleta-grupo" role="presentation">{grupo}</li>}
                  {items.map((d) => {
                    // El índice es el de la lista PLANA: el teclado recorre una
                    // sola secuencia aunque se pinte separada por grupos.
                    const i = resultados.indexOf(d);
                    return (
                      <li key={d.a || d.id} role="presentation">
                        <button
                          type="button"
                          role="option"
                          id={`vn-search-option-${i}`}
                          aria-selected={i === marcado}
                          className={`vn-paleta-item${i === marcado ? ' marcado' : ''}`}
                          onMouseEnter={() => setMarcado(i)}
                          onFocus={() => setMarcado(i)}
                          onClick={() => ejecutar(d)}
                          style={d.tono ? { '--tono': `var(--sec-${d.tono})` } : undefined}
                        >
                          <i className={`fas ${d.icono}`} aria-hidden="true" />
                          <span className="vn-paleta-txt"><strong>{resaltar(d.texto, consulta)}</strong><small>{d.descripcion || DESCRIPCIONES[d.a] || 'Finaliza tu sesión en este dispositivo'}</small></span>
                          <span className="vn-search-open" aria-hidden="true">↗</span>
                        </button>
                      </li>
                    );
                  })}
                </Fragment>
              ))}
              {!resultados.length && (
                <li className="vn-paleta-vacio" role="presentation">
                  <Lupa />
                  <p>Nada coincide con «{consulta.trim()}».</p>
                  {/* Decir qué se puede buscar es más útil que decir que no hay
                      nada: aquí no hay índice de artículos, solo secciones y
                      acciones, y conviene que se note. */}
                  <small>Explora por tema. Prueba con «dólar», «bolsa», «cerdo» o «reportes».</small>
                </li>
              )}
            </ul>

            <div className="vn-paleta-pie">
              <span><kbd>↑</kbd><kbd>↓</kbd> moverse</span>
              <span><kbd>↵</kbd> abrir</span>
              <span><kbd>esc</kbd> cerrar</span>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
