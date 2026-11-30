// Normalized grain purchasing comparison (USD/t and MXN/kg approx.).
// Pure arithmetic mass & currency conversion: never includes local basis,
// freight, tariffs, moisture, or grade adjustments.
const DAY = 86400000;
const LB = 0.45359237;

const number = (value, maxDecimals = 2) => value.toLocaleString('es-MX', {
  minimumFractionDigits: maxDecimals === 2 ? 2 : 0,
  maximumFractionDigits: maxDecimals,
});

const fold = value => String(value || '')
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '')
  .toLowerCase();

function bushelWeightLb(item) {
  const text = fold(`${item.label || ''} ${item.symbol || ''} ${item.ticker || ''}`);
  if (/\b(maiz|corn|sorgo|sorghum)\b|zc=f/.test(text)) return 56;
  if (/\b(soya|soja|soy|trigo|wheat)\b|zs=f|zw=f|ke=f/.test(text)) return 60;
  if (/\b(avena|oat)\b|zo=f/.test(text)) return 32;
  if (/\b(cebada|barley)\b/.test(text)) return 48;
  return null;
}

function grainGroup(item) {
  const text = fold(`${item.label || ''} ${item.symbol || ''} ${item.ticker || ''}`);
  if (/\b(maiz|corn)\b|zc=f/.test(text)) return 'Maíz';
  if (/\b(harina|pellets|meal|aceite de soya|soybean oil)\b|zm=f|zl=f/.test(text)) return 'Coproductos soya';
  if (/\b(soya|soja|soy)\b|zs=f/.test(text)) return 'Soya';
  if (/\b(trigo|wheat)\b|zw=f|ke=f/.test(text)) return 'Trigo';
  if (/\b(sorgo|sorghum)\b/.test(text)) return 'Sorgo';
  if (/\b(cebada|barley)\b/.test(text)) return 'Cebada';
  if (/\b(arroz|rice)\b|zr=f/.test(text)) return 'Arroz';
  return 'Otros granos';
}

const GROUP_ORDER = ['Maíz', 'Soya', 'Coproductos soya', 'Trigo', 'Sorgo', 'Cebada', 'Arroz', 'Otros granos'];
const COUNTRY_ORDER = ['México', 'Estados Unidos', 'Brasil', 'Argentina', 'Francia', 'España', 'Mar Negro'];

function hasValidFx(fx, cutoff) {
  if (!fx || !fx.source || !/^https:\/\//.test(fx.url || '') || fx.base !== 'USD' || fx.rates?.USD !== 1) {
    return false;
  }
  const fxTime = Date.parse(fx.observedAt);
  const end = Date.parse(cutoff);
  if (!Number.isFinite(fxTime) || !Number.isFinite(end)) return false;
  return fxTime <= end && end - fxTime <= 3 * DAY;
}

export function grainUsdPerTonne(item, fx, cutoff) {
  if (!item || item.evidenceOrigin === 'catalog' || !(item.last?.value > 0)) return null;
  const date = String(item.last?.date || '');
  const end = Date.parse(cutoff);
  const time = Date.parse(date);
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(date)
    || !Number.isFinite(end)
    || !Number.isFinite(time)
    || new Date(time).toISOString().slice(0, 10) !== date
    || time > end
    || end - time > ({ daily: 7, weekly: 21, monthly: 70 }[item.cadence] || 14) * DAY
  ) {
    return null;
  }

  const unit = String(item.unit || '').trim();
  const match = unit.match(/^(USD|US¢|EUR|MXN|BRL|ZAR|CNY|CAD|ARS)\/(t|mt|t corta|short ton|bu|lb|cwt|kg|saco 60 kg)$/i);
  if (!match) return null;

  const rawCurrency = match[1].toUpperCase() === 'US¢' ? 'US¢' : match[1].toUpperCase();
  const denom = match[2].toLowerCase();

  let tonnesPerUnit = null;
  let massRule = '';
  if (denom === 't' || denom === 'mt') {
    tonnesPerUnit = 1;
    massRule = '1 t métrica';
  } else if (denom === 't corta' || denom === 'short ton') {
    tonnesPerUnit = (2000 * LB) / 1000;
    massRule = '2,000 lb/t corta';
  } else if (denom === 'kg') {
    tonnesPerUnit = 0.001;
    massRule = '1,000 kg/t';
  } else if (denom === 'saco 60 kg') {
    tonnesPerUnit = 0.06;
    massRule = '60 kg/saco';
  } else if (denom === 'lb') {
    tonnesPerUnit = LB / 1000;
    massRule = '2,204.62 lb/t';
  } else if (denom === 'cwt') {
    tonnesPerUnit = (100 * LB) / 1000;
    massRule = '100 lb/cwt';
  } else if (denom === 'bu') {
    const lb = bushelWeightLb(item);
    if (!lb) return null;
    tonnesPerUnit = (lb * LB) / 1000;
    massRule = `${lb} lb/bu`;
  }
  if (!(tonnesPerUnit > 0)) return null;

  const isCents = rawCurrency === 'US¢';
  const code = isCents ? 'USD' : rawCurrency;
  const rate = code === 'USD' ? 1 : Number(fx?.rates?.[code]);
  if (!(rate > 0)) return null;
  if (code !== 'USD' && !hasValidFx(fx, cutoff)) return null;

  const usdValue = item.last.value / (isCents ? 100 : 1) / rate / tonnesPerUnit;
  if (!Number.isFinite(usdValue) || usdValue <= 0) return null;

  return {
    usdPerTonne: usdValue,
    tonnesPerUnit,
    massRule,
    rate,
    code,
    fxDate: code === 'USD' ? null : fx.observedAt.slice(0, 10),
  };
}

export function grainPurchasingMatrix(references, { fx, cutoff, t = value => value } = {}) {
  const validFx = hasValidFx(fx, cutoff);
  const mxnPerUsd = validFx ? Number(fx?.rates?.MXN) : NaN;
  const hasMxn = Number.isFinite(mxnPerUsd) && mxnPerUsd > 0;
  const fxDate = validFx && fx?.observedAt ? fx.observedAt.slice(0, 10) : null;

  const rows = (Array.isArray(references) ? references : [])
    .flatMap(item => {
      const converted = grainUsdPerTonne(item, fx, cutoff);
      return converted ? [{ item, group: grainGroup(item), ...converted }] : [];
    })
    .toSorted((a, b) => {
      const gDiff = GROUP_ORDER.indexOf(a.group) - GROUP_ORDER.indexOf(b.group);
      if (gDiff !== 0) return gDiff;
      const cA = COUNTRY_ORDER.indexOf(a.item.country);
      const cB = COUNTRY_ORDER.indexOf(b.item.country);
      const cDiff = (cA < 0 ? 99 : cA) - (cB < 0 ? 99 : cB);
      if (cDiff !== 0) return cDiff;
      return String(a.item.label || '').localeCompare(String(b.item.label || ''), 'es');
    });

  if (rows.length < 2) return null;

  const table = {
    title: t(hasMxn
      ? 'Matriz de compras · equivalencia en USD/t y MXN/kg'
      : 'Matriz de compras · equivalencia en USD/t'),
    grainUsdMatrix: true,
    printGroup: 'grain-purchasing',
    columns: (hasMxn
      ? ['Grano / país', 'Referencia', 'Precio original', 'USD/t', 'MXN/kg aprox.', 'Fecha precio / FX']
      : ['Grano / país', 'Referencia', 'Precio original', 'USD/t', 'Fecha precio / FX']
    ).map(t),
    rows: rows.map(row => {
      const dateCell = row.item.last.date + (row.fxDate || (hasMxn && fxDate) ? `\nFX ${row.fxDate || fxDate}` : '');
      const base = [
        `${t(row.group)} · ${t(row.item.country || 'Internacional')}`,
        t(row.item.label),
        `${number(row.item.last.value, 3)} ${row.item.unit}`,
        number(row.usdPerTonne, 2),
      ];
      return hasMxn
        ? [...base, number((row.usdPerTonne * mxnPerUsd) / 1000, 2), dateCell]
        : [...base, dateCell];
    }),
    note: t('Conversión aritmética de moneda y masa a tonelada métrica (maíz/sorgo: 56 lb/bu; soya/trigo: 60 lb/bu; harina: 2,000 lb/t corta; saco Brasil: 60 kg). No incluye base local, flete, aranceles ni diferencias de calidad o humedad; no equivale a precio entregado.'),
  };

  const annexTable = {
    title: t('Matriz granos USD/t · cálculo y trazabilidad'),
    columns: [
      'Referencia', 'Precio original', 'Unidad original', 'Regla de masa',
      'Moneda por USD', 'USD/t', 'Fecha del precio', 'Fecha FX', 'Fuente FX', 'Fuente del precio',
    ].map(t),
    rows: rows.map(row => [
      row.item.label,
      row.item.last.value,
      row.item.unit,
      row.massRule,
      row.rate,
      Number(row.usdPerTonne.toFixed(2)),
      row.item.last.date,
      row.fxDate,
      row.fxDate ? fx.source : 'USD original',
      row.item.source,
    ]),
  };

  return { table, annexTable, count: rows.length };
}
