import { estimarDiesel } from './mercados.js';

/* Los tres módulos, en un solo sitio.
   Los leen la portada (para pintar los recuadros) y la barra de navegación del
   detalle (para su título y sus pestañas). */
export const MODULOS = [
  {
    id: 'granos', clase: 'mhc-granos', icono: 'fa-seedling',
    categoria: 'Alimentación animal', intro: 'Del campo a la ración: sigue los precios y las señales que mueven el costo del alimento.',
    titulo: 'Granos & Forrajes', sub: 'Maíz · Soja · Trigo · CME', badge: 'CME',
    destacado: ['Maíz'], cta: 'Ver análisis de granos',
    desc: 'Maíz, soja y trigo de referencia CME/CBOT: el costo base de la alimentación animal en México.',
    foto: '/assets/img/markets/granos.webp',
  },
  {
    id: 'industriales', clase: 'mhc-industriales', icono: 'fa-industry',
    categoria: 'Ciclo industrial', intro: 'Conecta energía, transporte y materias primas para entender el costo de operar.',
    titulo: 'Energía & Metales', sub: 'WTI · Gas · Cobre · Aluminio', badge: 'NYMEX/LME',
    destacado: ['WTI'], cta: 'Ver energía y metales',
    desc: 'Petróleo, gas y diésel junto a cobre y aluminio: lo que cuesta mover y lo que cuesta construir, leídos como un solo ciclo industrial.',
    foto: '/assets/img/markets/industriales.webp',
  },
  {
    id: 'proteinas', clase: 'mhc-proteinas', icono: 'fa-drumstick-bite',
    categoria: 'Proteínas animales', intro: 'Explora cerdo, pollo, res y huevo con precios físicos y contexto de producción y consumo.',
    titulo: 'Mercado de Proteínas', sub: 'Cerdo · Pollo · Res · Huevo', badge: 'MÉXICO · SNIIM',
    destacado: ['Cerdo'], cta: 'Abrir tablero de proteínas',
    desc: 'Cotizaciones físicas nacionales verificadas (SNIIM + Porcicultura.com); el contexto global se muestra por separado.',
    foto: '/assets/img/markets/proteinas.webp',
  },
];

export const ESPECIES_META = {
  pork: {
    icono: 'fa-bacon', fao: 'cerdo',
    pie: 'La proteína que México más importa: produce dos de cada tres kilos que come.',
  },
  chicken: {
    icono: 'fa-drumstick-bite', fao: 'pollo',
    pie: 'La más eficiente del tablero: 1.75 kg de alimento por kilo de carne.',
  },
  beef: {
    icono: 'fa-cow', fao: 'res',
    pie: 'La más cara y la de ciclo más largo; México produce más de la que come.',
  },
  egg: {
    icono: 'fa-egg', fao: 'huevo',
    pie: 'La proteína animal más barata, y la que México come más que ningún país.',
  },
};

export const NOTAS_PROTEINAS = [
  { clase: 'gm-marca-muestra', texto: 'Remarcado: decide el mercado mexicano' },
  { clase: 'gm-sindato-muestra', texto: 'Gris: la fuente no publica ese país' },
];

export const RANGOS = [['1mo', '1M'], ['3mo', '3M'], ['6mo', '6M'], ['1y', '1A'], ['3y', '3A'], ['5y', '5A'], ['max', 'MAX']];
export const MODOS = [['candles', 'fa-chart-column', 'Velas'], ['line', 'fa-chart-line', 'Línea'], ['area', 'fa-chart-area', 'Área']];

export const INSTRUMENTOS_ENERGIA = {
  'CL=F': { name: 'Petróleo WTI', market: 'NYMEX · New York', key: 'wti', unit: '/bbl', icon: 'fa-oil-well' },
  'BZ=F': { name: 'Petróleo Brent', market: 'ICE Futures Europe', key: null, unit: '/bbl', icon: 'fa-droplet' },
  'NG=F': { name: 'Gas Natural Henry Hub', market: 'NYMEX · New York', key: 'gasnat', unit: '/MMBtu', icon: 'fa-fire-flame-curved' },
  'HO=F': { name: 'Diesel ULSD', market: 'NYMEX · New York', key: 'diesel', unit: '/gal', icon: 'fa-gas-pump' },
  'RB=F': { name: 'Gasolina RBOB', market: 'NYMEX · New York', key: null, unit: '/gal', icon: 'fa-gauge-high' },
};

export const INSTRUMENTOS_METALES = {
  'HG=F': { name: 'Cobre Grado A', market: 'COMEX · New York', key: 'cobre', unit: '/lb', icon: 'fa-bolt' },
  'ALI=F': { name: 'Aluminio primario', market: 'LME / COMEX', key: 'aluminio', unit: '/MT', icon: 'fa-layer-group' },
  'GC=F': { name: 'Oro', market: 'COMEX · New York', key: null, unit: '/oz', icon: 'fa-coins' },
  'SI=F': { name: 'Plata', market: 'COMEX · New York', key: null, unit: '/oz', icon: 'fa-circle' },
  'PL=F': { name: 'Platino', market: 'NYMEX · New York', key: null, unit: '/oz', icon: 'fa-gem' },
};

export const INSTRUMENTOS = {
  granos: {
    'ZC=F': { name: 'Maíz amarillo #2', market: 'CME · CBOT Chicago', key: 'maiz', unit: '/bu', icon: 'fa-seedling' },
    'ZS=F': { name: 'Soja en grano', market: 'CME · CBOT Chicago', key: 'soja', unit: '/MT', icon: 'fa-leaf' },
    'ZW=F': { name: 'Trigo SRW', market: 'CME · CBOT Chicago', key: 'trigo', unit: '/bu', icon: 'fa-wheat-awn' },
    'ZM=F': { name: 'Pasta de soja', market: 'CME · CBOT Chicago', key: null, unit: '', icon: 'fa-leaf' },
    'ZO=F': { name: 'Avena', market: 'CME · CBOT Chicago', key: null, unit: '', icon: 'fa-seedling' },
    'ZR=F': { name: 'Arroz rough', market: 'CME · CBOT Chicago', key: null, unit: '', icon: 'fa-bowl-rice' },
  },
  industriales: { ...INSTRUMENTOS_ENERGIA, ...INSTRUMENTOS_METALES },
};

export const GRUPOS_INSTRUMENTOS = {
  industriales: [
    ['Energéticos · NYMEX/ICE', INSTRUMENTOS_ENERGIA, 'energia'],
    ['Metales · LME/COMEX', INSTRUMENTOS_METALES, 'metales'],
  ],
};

export const TICKER_INICIAL = { granos: 'ZC=F', industriales: 'CL=F' };
export const DECIMALES = { gasnat: 3, aluminio: 0 };

export const num = (v, f = 0) => (Number.isFinite(parseFloat(v)) ? parseFloat(v) : f);
export const fmtPct = (v) => `${num(v) >= 0 ? '+' : ''}${num(v).toFixed(2)}%`;
export const mxnFmt = (v) => v.toLocaleString('es-MX', { maximumFractionDigits: 0 });

/* ── Carga de datos ─────────────────────────────────────────────────────────
   Devuelve el objeto `precios` con valor + _pct + _pct3m + _hist + _real. */
export async function cargarPrecios(VDS) {
  const [maiz, soja, wti, cobre, trigo, gasnat, aluminio, mxn, hogs, cattle] = await Promise.allSettled([
    VDS.commodityWithPct('CORN'), VDS.commodityWithPct('SOYBEANS'), VDS.commodityWithPct('CRUDE_OIL'),
    VDS.commodityWithPct('COPPER'), VDS.commodityWithPct('WHEAT'), VDS.commodityWithPct('NATURAL_GAS'),
    VDS.commodityWithPct('ALUMINUM'), VDS.usdmxn(),
    VDS.commodityWithPct('LEAN_HOGS'), VDS.commodityWithPct('LIVE_CATTLE'),
  ]);

  let tasas = null;
  try {
    const r = await fetch('/api/exchange-rates');
    if (r.ok) tasas = (await r.json())?.rates || null;
  } catch { /* sin divisas: el monitor se queda en USD */ }

  const val = (r) => (r.status === 'fulfilled' && r.value != null ? r.value : null);
  const d = {
    maiz: val(maiz), soja: val(soja), wti: val(wti), cobre: val(cobre), trigo: val(trigo),
    gasnat: val(gasnat), aluminio: val(aluminio),
  };
  const mxnRate = val(mxn);
  const hogsD = val(hogs);
  const cattleD = val(cattle);

  const REF = { maiz: '4.82', soja: '342.50', trigo: '5.30', wti: '70.00', gasnat: '2.450', cobre: '4.18', aluminio: '2400' };
  const precios = {};
  for (const [k, v] of Object.entries(d)) {
    const dec = DECIMALES[k] ?? 2;
    precios[k] = v ? v.price.toFixed(dec) : REF[k];
    precios[`${k}_pct`] = v?.pct ?? 0;
    precios[`${k}_pct3m`] = v?.pct3m ?? null;
    precios[`${k}_hist`] = v?.history ?? null;
    precios[`${k}_real`] = !!v;
  }

  // El sorgo no cotiza en el tablero: se estima como maíz × 0.92.
  precios.sorgo = d.maiz ? (d.maiz.price * 0.92).toFixed(2) : '4.43';
  precios.sorgo_pct = d.maiz?.pct ?? 0;

  const wtiHoy = d.wti?.price ?? 70;
  precios.diesel = estimarDiesel(wtiHoy).toFixed(2);
  const wtiPrevio = d.wti?.pct != null && d.wti.pct !== -100
    ? wtiHoy / (1 + d.wti.pct / 100)
    : null;
  precios.diesel_pct = wtiPrevio != null && wtiPrevio > 0
    ? +((estimarDiesel(wtiHoy) / estimarDiesel(wtiPrevio) - 1) * 100).toFixed(2)
    : 0;

  return { precios, mxnRate, hogsD, cattleD, tasas };
}

export async function cargarCotizacionesPuebla() {
  try {
    const response = await fetch('/api/sniim/primer-mercado', {
      credentials: 'include', cache: 'no-store',
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    const rawPrices = data?.prices || {};
    const prices = {};
    for (const key of ['pork', 'chicken', 'beef', 'egg']) {
      const item = rawPrices[key];
      const val = Number(item?.price);
      const statesCount = Array.isArray(item?.states) ? item.states.length : 0;
      prices[key] = {
        available: Number.isFinite(val) && val > 0,
        price: Number.isFinite(val) && val > 0 ? val : null,
        label: item?.label || key,
        unit: item?.unit || 'MXN/kg',
        date: item?.date || item?.states?.map((s) => s.date).filter(Boolean).sort().at(-1) || 'vigente',
        market: statesCount ? `México Nacional (${statesCount}/32 estados)` : 'México Nacional · SNIIM',
        level: item?.level || 'Mercado físico nacional',
      };
    }
    return {
      available: Boolean(data?.available),
      retrievedAt: data?.retrievedAt || null,
      market: { id: 'mexico-nacional', label: 'México Nacional · SNIIM + Porcicultura.com' },
      prices,
    };
  } catch (error) {
    return {
      available: false,
      market: { id: 'mexico-nacional', label: 'México Nacional · SNIIM' },
      prices: {},
      error: `No se pudo consultar SNIIM Nacional: ${error.message}`,
    };
  }
}
