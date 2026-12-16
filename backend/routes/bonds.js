'use strict';
const express = require('express');
const fs = require('node:fs');
const path = require('node:path');
const JSZip = require('jszip');
const { verifyToken } = require('./auth');
const { externalGet, yahooFetch, YF_UA } = require('../lib/http');
const { z, validateRequest } = require('../lib/validate-request');

const FIN_REPORTS_PATH = path.resolve(__dirname, '../cache/finance_executive_reports.json');
let _finBondsSnapCache = { sig: null, list: [], generatedAt: null };

function readFinanceBondsSnapshot() {
    try {
        if (!fs.existsSync(FIN_REPORTS_PATH)) return { list: [], generatedAt: null };
        const st = fs.statSync(FIN_REPORTS_PATH);
        const sig = `${st.mtimeMs}:${st.size}`;
        if (_finBondsSnapCache.sig === sig) return _finBondsSnapCache;
        const fin = JSON.parse(fs.readFileSync(FIN_REPORTS_PATH, 'utf8'));
        const bondsRep = (fin.reports || []).find(r => r.key === 'bonds');
        const list = Array.isArray(bondsRep?.sourceSnapshot?.bonds) ? bondsRep.sourceSnapshot.bonds : [];
        _finBondsSnapCache = { sig, list, generatedAt: fin.generatedAt || null };
        return _finBondsSnapCache;
    } catch {
        return { list: [], generatedAt: null };
    }
}

const router = express.Router();
const BANXICO_TOKEN = process.env.BANXICO_TOKEN || '';

function boundedSet(map, key, value, maxSize = 150) {
    if (map.size >= maxSize) {
        const oldest = map.keys().next().value;
        map.delete(oldest);
    }
    map.set(key, value);
}

// ── Histórico de tasas soberanas a 10 años del BCE ────────────────────────────
// Serie "long-term interest rate for convergence purposes" (criterio de
// Maastricht): rendimiento del bono soberano a 10 años, mensual, publicado por
// el BCE para los países de la UE. Es la única fuente pública y gratuita que
// cubre muchos mercados con histórico homogéneo, así que es la que permite que
// la línea del tiempo sea internacional y no solo de México y EE.UU.
const _ecbCache = new Map();
const ECB_TTL = 12 * 60 * 60 * 1000;

const ecbHistoryParamsSchema = z.object({
    area: z.string().trim().regex(/^[A-Za-z]{2}$/, 'Área BCE inválida').transform(v => v.toUpperCase()),
});
const yearsWindowQuerySchema = z.object({
    years: z.coerce.number().int().min(1).max(20).optional(),
});

router.get(
    '/ecb/:area/history',
    validateRequest({ params: ecbHistoryParamsSchema, query: yearsWindowQuerySchema }),
    async (req, res) => {
    const { area } = req.validated.params;
    const years = req.validated.query.years ?? 5;
    const n = years * 12;
    const cacheKey = `${area}:${n}`;
    const hit = _ecbCache.get(cacheKey);
    if (hit && Date.now() - hit.ts < ECB_TTL) return res.json(hit.data);

    try {
        const url = `https://data-api.ecb.europa.eu/service/data/IRS/M.${area}.L.L40.CI.0000.EUR.N.Z`
                  + `?format=jsondata&lastNObservations=${n}`;
        const r = await fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(20000) });
        if (!r.ok) throw new Error(`ECB ${r.status}`);
        const j = await r.json();

        const serieObj = j?.dataSets?.[0]?.series;
        if (!serieObj) throw new Error('sin series');
        const clave = Object.keys(serieObj)[0];
        const obs = serieObj[clave]?.observations || {};
        const periodos = j?.structure?.dimensions?.observation?.[0]?.values || [];
        const nombre = j?.structure?.dimensions?.series?.find(d => d.id === 'REF_AREA')?.values?.[0]?.name || area;

        const points = Object.keys(obs)
            .map(i => ({ date: periodos[+i]?.id || null, value: Array.isArray(obs[i]) ? obs[i][0] : null }))
            .filter(p => p.date && Number.isFinite(p.value));

        if (!points.length) throw new Error('sin observaciones');
        const data = { area, name: nombre, points };
        boundedSet(_ecbCache, cacheKey, { ts: Date.now(), data }, 80);
        res.json(data);
    } catch (error) {
        console.error(`/api/ecb/${area} history:`, error.message);
        if (hit) return res.json(hit.data);
        res.status(502).json({ error: 'No se pudo obtener el histórico del BCE.' });
    }
});

// ── Histórico soberano de Asia vía OCDE ────────────────────────────────────
// La OCDE expone la tasa soberana japonesa de largo plazo en SDMX sin clave.
// La lista cerrada evita convertir este endpoint en un proxy arbitrario.
const FRED_BOND_SERIES = new Set([
    'IRLTLT01JPM156N', // Japón · bono soberano a 10 años
]);
const OECD_BOND_AREAS = {
    IRLTLT01JPM156N: 'JPN',
};
const _fredBondCache = new Map();
const FRED_BOND_TTL = 12 * 60 * 60 * 1000;

async function fetchOecdLongRate(series, years) {
    const area = OECD_BOND_AREAS[series];
    if (!area) throw new Error('serie sin correspondencia OCDE');
    const cutoff = new Date();
    cutoff.setUTCFullYear(cutoff.getUTCFullYear() - years);
    // La consulta estable publicada por la OCDE devuelve la ventana disponible
    // desde agosto de 2021. Los periodos menores se recortan localmente para no
    // depender de variantes startPeriod que el servicio responde con HTTP 500.
    const startPeriod = '2021-08';
    // Codificar los puntos evita que el cliente HTTP elimine las dimensiones
    // comodín finales y provoque una respuesta 422 de SDMX.
    const emptyDimensions = '%2E%2E%2E%2E%2E';
    const url = 'https://sdmx.oecd.org/public/rest/data/'
        + `OECD.SDD.STES,DSD_STES@DF_FINMARK,4.0/${area}.M.IRLT.PA${emptyDimensions}`
        + `?startPeriod=${startPeriod}&dimensionAtObservation=AllDimensions`;
    // fetch/undici evita el bloqueo observado en el helper HTTPS heredado con
    // este host SDMX y AbortSignal aplica también durante DNS/TLS.
    const response = await fetch(url, {
        headers: { Accept: 'text/csv', 'User-Agent': YF_UA },
        signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw new Error(`OCDE ${response.status}`);
    const rows = (await response.text()).trim().split(/\r?\n/);
    const headers = rows.shift()?.split(',') || [];
    const dateIndex = headers.indexOf('TIME_PERIOD');
    const valueIndex = headers.indexOf('OBS_VALUE');
    if (dateIndex < 0 || valueIndex < 0) throw new Error('columnas OCDE ausentes');
    const points = rows.map(line => {
        const columns = line.split(',');
        const month = columns[dateIndex];
        const value = Number(columns[valueIndex]);
        return /^\d{4}-\d{2}$/.test(month) && Number.isFinite(value)
            ? { date: `${month}-01`, value }
            : null;
    }).filter(Boolean)
        .filter(point => new Date(`${point.date}T00:00:00Z`) >= cutoff)
        .sort((a, b) => a.date.localeCompare(b.date));
    if (!points.length) throw new Error('OCDE sin observaciones');
    return points;
}

const fredSeriesParamsSchema = z.object({
    series: z.string().trim().transform(v => v.toUpperCase()).pipe(z.enum([...FRED_BOND_SERIES])),
});

router.get(
    '/fred/:series/history',
    validateRequest({ params: fredSeriesParamsSchema, query: yearsWindowQuerySchema }),
    async (req, res) => {
    const { series } = req.validated.params;
    const years = req.validated.query.years ?? 5;
    const cacheKey = `${series}:${years}`;
    const hit = _fredBondCache.get(cacheKey);
    if (hit && Date.now() - hit.ts < FRED_BOND_TTL) return res.json(hit.data);

    try {
        const points = await fetchOecdLongRate(series, years);
        const data = { series, points, source: 'OCDE · Financial Markets' };
        boundedSet(_fredBondCache, cacheKey, { ts: Date.now(), data }, 40);
        return res.json(data);
    } catch (oecdError) {
        console.warn(`/api/fred/${series}: OCDE no disponible, se intenta FRED:`, oecdError.message);
    }

    try {
        const url = `https://fred.stlouisfed.org/graph/fredgraph.csv?id=${encodeURIComponent(series)}`;
        const response = await externalGet(url, { Accept: 'text/csv' }, 8000);
        if (!response.ok) throw new Error(`FRED ${response.status}`);
        const csv = await response.text();
        const cutoff = new Date();
        cutoff.setUTCFullYear(cutoff.getUTCFullYear() - years);

        const points = csv.trim().split(/\r?\n/).slice(1)
            .map(line => {
                const comma = line.indexOf(',');
                if (comma < 0) return null;
                const date = line.slice(0, comma).trim();
                const rawValue = line.slice(comma + 1).trim();
                const value = rawValue && rawValue !== '.' ? Number(rawValue) : NaN;
                const parsed = new Date(`${date}T00:00:00Z`);
                return /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(value) && parsed >= cutoff
                    ? { date, value }
                    : null;
            })
            .filter(Boolean);

        if (!points.length) throw new Error('sin observaciones');
        const data = { series, points, source: 'FRED · OECD' };
        boundedSet(_fredBondCache, cacheKey, { ts: Date.now(), data }, 40);
        res.json(data);
    } catch (error) {
        console.error(`/api/fred/${series} history:`, error.message);
        if (hit) return res.json(hit.data);
        res.status(502).json({ error: 'No se pudo obtener el histórico soberano de Asia.' });
    }
});

// ── Histórico del bono soberano chino a 10 años ─────────────────────────────
// ChinaBond/CCDC publica un XLSX anual con toda la curva oficial diaria. Se
// extrae únicamente el plazo 10Y; no se estiman días ni se interpolan valores.
const _chinaBondCache = new Map();
const CHINA_BOND_TTL = 12 * 60 * 60 * 1000;
const CHINA_BOND_CURVE_ID = '2c9081e50a2f9606010a3068cae70001';

function xlsxCell(rowXml, column) {
    const cell = rowXml.match(new RegExp(`<c[^>]*r="${column}\\d+"[^>]*>([\\s\\S]*?)<\\/c>`));
    if (!cell) return '';
    const value = cell[1].match(/<t[^>]*>([\s\S]*?)<\/t>/) || cell[1].match(/<v>([\s\S]*?)<\/v>/);
    return value ? value[1].trim() : '';
}

async function fetchChinaBondYear(year) {
    const qs = new URLSearchParams({
        locale: 'en_US', wrjxCBFlag: '0', ycDefId: CHINA_BOND_CURVE_ID,
        year: String(year), zblx: 'txy',
    });
    const response = await fetch(`https://yield.chinabond.com.cn/cbweb-mn/yc/downYearBzqx?${qs}`, {
        headers: { 'User-Agent': YF_UA, Accept: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
        signal: AbortSignal.timeout(30000),
    });
    if (!response.ok) throw new Error(`ChinaBond ${year}: ${response.status}`);
    const zip = await JSZip.loadAsync(Buffer.from(await response.arrayBuffer()));
    const worksheet = zip.file('xl/worksheets/sheet1.xml');
    if (!worksheet) throw new Error(`ChinaBond ${year}: hoja ausente`);
    const xml = await worksheet.async('string');
    return [...xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)].flatMap(match => {
        const row = match[1];
        const maturity = Number(xlsxCell(row, 'C'));
        if (maturity !== 10) return [];
        const rawDate = xlsxCell(row, 'A');
        const value = Number(xlsxCell(row, 'D'));
        const date = rawDate.replaceAll('/', '-');
        return /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(value) ? [{ date, value }] : [];
    });
}

const chinaBondQuerySchema = z.object({
    years: z.coerce.number().int().min(1).max(10).optional(),
});

router.get('/chinabond/history', verifyToken, validateRequest({ query: chinaBondQuerySchema }), async (req, res) => {
    const years = req.validated.query.years ?? 5;
    const hit = _chinaBondCache.get(years);
    if (hit && Date.now() - hit.ts < CHINA_BOND_TTL) return res.json(hit.data);

    const now = new Date();
    const cutoff = new Date(Date.UTC(now.getUTCFullYear() - years, now.getUTCMonth(), now.getUTCDate()));
    const annualYears = Array.from({ length: years + 1 }, (_, index) => now.getUTCFullYear() - index);
    try {
        const files = await Promise.allSettled(annualYears.map(fetchChinaBondYear));
        const byDate = new Map();
        files.forEach(result => {
            if (result.status !== 'fulfilled') return;
            result.value.forEach(point => {
                if (new Date(`${point.date}T00:00:00Z`) >= cutoff) byDate.set(point.date, point);
            });
        });
        const points = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
        if (!points.length) throw new Error('sin observaciones descargables');
        const data = { series: 'CGB10Y', name: 'China', points, source: 'ChinaBond · CCDC' };
        boundedSet(_chinaBondCache, years, { ts: Date.now(), data }, 12);
        res.json(data);
    } catch (error) {
        console.error('/api/chinabond/history:', error.message);
        if (hit) return res.json(hit.data);
        res.status(502).json({ error: 'No se pudo obtener el histórico oficial de ChinaBond.' });
    }
});

// ── Bond yields ───────────────────────────────────────────────────────────────
const _bondsCache = { ts: 0, data: null, status: null };
const BONDS_TTL   = 20 * 60 * 1000;

const _BOND_FALLBACK_RATES = {
    us3m:  { yield: 4.33, prev: 4.35 },
    us5y:  { yield: 4.35, prev: 4.38 },
    us10y: { yield: 4.51, prev: 4.48 },
    us30y: { yield: 4.95, prev: 4.92 },
    eu10y: { yield: 2.65, prev: 2.70 },
    mx:    { yield: 8.50, prev: 9.00 },
};

async function fetchYahooYield(ticker) {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?interval=1d&range=5d`;
    const r = await yahooFetch(url, {
        headers: { 'User-Agent': YF_UA, Accept: 'application/json' },
        signal: AbortSignal.timeout(7000),
    });
    if (!r.ok) throw new Error(`Yahoo ${r.status}`);
    const json   = await r.json();
    const result = json?.chart?.result?.[0];
    const meta   = result?.meta;
    if (!meta?.regularMarketPrice) throw new Error('sin precio');
    const closes = result?.indicators?.quote?.[0]?.close?.filter(v => v != null) || [];
    const prev   = closes.length >= 2 ? closes[closes.length - 2] : null;
    return { yield: meta.regularMarketPrice, prev };
}

async function fetchBanxicoYield(serie) {
    const end   = new Date();
    const start = new Date(end.getTime() - 14 * 24 * 60 * 60 * 1000);
    const fmt   = d => d.toISOString().slice(0, 10);
    const url   = `https://www.banxico.org.mx/SieAPIRest/service/v1/series/${serie}/datos/${fmt(start)}/${fmt(end)}`;
    const r = await externalGet(url, { 'Bmx-Token': BANXICO_TOKEN }, 7000);
    if (!r.ok) throw new Error(`Banxico ${r.status}`);
    const json  = await r.json();
    const datos = json?.bmx?.series?.[0]?.datos || [];
    const points = datos.map(d => ({ value: parseFloat(d.dato), date: d.fecha })).filter(d => !isNaN(d.value));
    if (!points.length) throw new Error('sin dato');
    const curr = points[points.length - 1];
    const prev = points.length >= 2 ? points[points.length - 2] : null;
    return { yield: curr.value, prev: prev?.value ?? null, date: curr.date || null };
}

async function fetchECBYield(seriesKey) {
    const url = `https://data-api.ecb.europa.eu/service/data/${seriesKey}?format=jsondata&lastNObservations=5`;
    const r = await fetch(url, {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(7000),
    });
    if (!r.ok) throw new Error(`ECB ${r.status}`);
    const json      = await r.json();
    const seriesObj = json?.dataSets?.[0]?.series;
    if (!seriesObj) throw new Error('sin series');
    const firstKey = Object.keys(seriesObj)[0];
    const obsObj   = seriesObj[firstKey]?.observations;
    if (!obsObj) throw new Error('sin obs');
    const obsVals  = Object.values(obsObj).map(v => (Array.isArray(v) ? v[0] : null)).filter(v => v != null);
    if (!obsVals.length) throw new Error('obs vacías');
    const curr = obsVals[obsVals.length - 1];
    const prev = obsVals.length >= 2 ? obsVals[obsVals.length - 2] : null;
    return { yield: curr, prev };
}

router.get('/bond-yields', async (req, res) => {
    if (_bondsCache.data && Date.now() - _bondsCache.ts < BONDS_TTL) {
        if (_bondsCache.status) res.set('X-VALL-Data-Status', _bondsCache.status);
        return res.json(_bondsCache.data);
    }

    try {
        const [us3m, us5y, us10y, us30y, euroArea, mxTiie] = await Promise.allSettled([
            fetchYahooYield('^IRX'),
            fetchYahooYield('^FVX'),
            fetchYahooYield('^TNX'),
            fetchYahooYield('^TYX'),
            fetchECBYield('YC/B.U2.EUR.4F.G_N_A.SV_C_YM.SR_10Y'),
            fetchBanxicoYield('SF43783'), // TIIE 28 días
        ]);

        const val     = r => r.status === 'fulfilled' ? r.value : null;
        const withFallback = (live, fallback) => live
            ? { ...live, fallback: false, isReference: false }
            : { ...fallback, fallback: true, isReference: true };
        const us3mBond = withFallback(val(us3m), _BOND_FALLBACK_RATES.us3m);
        const us5yBond = withFallback(val(us5y), _BOND_FALLBACK_RATES.us5y);
        const us10yBond = withFallback(val(us10y), _BOND_FALLBACK_RATES.us10y);
        const us30yBond = withFallback(val(us30y), _BOND_FALLBACK_RATES.us30y);
        const eu10yBond = withFallback(val(euroArea), _BOND_FALLBACK_RATES.eu10y);
        const mxYield = withFallback(val(mxTiie), _BOND_FALLBACK_RATES.mx);

        // Leer niveles soberanos verificados desde el caché ejecutivo de Finanzas
        // para Japón, Reino Unido, China, Brasil y Canadá en lugar de tasas fijas.
        const snapshotBond = (() => {
            try {
                const { list } = readFinanceBondsSnapshot();
                if (!list.length) return () => null;
                return (re) => {
                    const hit = list.find(b => re.test(String(b?.label || '')) && Number.isFinite(Number(b?.value)) && b?.unit !== 'pb');
                    if (!hit) return null;
                    const y = Number(hit.value);
                    const p = Number.isFinite(Number(hit.delta)) ? Number((y - Number(hit.delta) / 100).toFixed(4)) : y;
                    return { yield: y, prev: p, source: hit.source || 'Corte ejecutivo verificado', date: hit.date || null };
                };
            } catch { return () => null; }
        })();

        const jpSnap = snapshotBond(/jap[oó]n|japan/i);
        const gbSnap = snapshotBond(/reino\s+unido|uk\b|gilt/i);
        const cnSnap = snapshotBond(/china/i);
        const brSnap = snapshotBond(/brasil|brazil/i);
        const caSnap = snapshotBond(/canad[aá]/i);

        const data = [
            {
                key: 'us', country: 'Estados Unidos', flag: '🇺🇸', source: 'US Treasury / Yahoo Finance',
                bonds: [
                    { label: '3 meses', maturity: '3M',  ...us3mBond },
                    { label: '5 años',  maturity: '5Y',  ...us5yBond },
                    { label: '10 años', maturity: '10Y', ...us10yBond },
                    { label: '30 años', maturity: '30Y', ...us30yBond },
                ],
            },
            {
                key: 'eu', country: 'Zona Euro', flag: '🇪🇺', source: 'ECB Statistical Data Warehouse',
                bonds: [{ label: '10 años', maturity: '10Y', ...eu10yBond }],
            },
            { key: 'mx', country: 'México',      flag: '🇲🇽', source: 'Banxico SIE (TIIE 28 días)',      bonds: [{ label: 'TIIE 28D',     maturity: '28D', ...mxYield }] },
            { key: 'jp', country: 'Japón',       flag: '🇯🇵', source: jpSnap ? `${jpSnap.source}${jpSnap.date ? ` (${jpSnap.date})` : ''}` : 'Bank of Japan (referencia · sin corte diario)', bonds: [{ label: jpSnap ? 'Soberano 10A' : 'Tasa referencia', maturity: jpSnap ? '10Y' : 'OVN', yield: jpSnap ? jpSnap.yield : 0.50, prev: jpSnap ? jpSnap.prev : 0.50, fallback: !jpSnap, isReference: !jpSnap }] },
            { key: 'gb', country: 'Reino Unido', flag: '🇬🇧', source: gbSnap ? `${gbSnap.source}${gbSnap.date ? ` (${gbSnap.date})` : ''}` : 'Bank of England (referencia · sin corte diario)', bonds: [{ label: gbSnap ? 'Soberano 10A' : 'Tasa referencia', maturity: gbSnap ? '10Y' : 'OVN', yield: gbSnap ? gbSnap.yield : 4.50, prev: gbSnap ? gbSnap.prev : 4.50, fallback: !gbSnap, isReference: !gbSnap }] },
            { key: 'cn', country: 'China',       flag: '🇨🇳', source: cnSnap ? `${cnSnap.source}${cnSnap.date ? ` (${cnSnap.date})` : ''}` : "People's Bank of China (referencia · sin corte diario)", bonds: [{ label: cnSnap ? 'Soberano 10A' : 'LPR 1A ref.', maturity: cnSnap ? '10Y' : '1Y', yield: cnSnap ? cnSnap.yield : 3.45, prev: cnSnap ? cnSnap.prev : 3.45, fallback: !cnSnap, isReference: !cnSnap }] },
            { key: 'br', country: 'Brasil',      flag: '🇧🇷', source: brSnap ? `${brSnap.source}${brSnap.date ? ` (${brSnap.date})` : ''}` : 'Banco Central do Brasil (referencia · sin corte diario)', bonds: [{ label: brSnap ? 'Soberano 10A' : 'SELIC ref.', maturity: brSnap ? '10Y' : 'OVN', yield: brSnap ? brSnap.yield : 13.75, prev: brSnap ? brSnap.prev : 13.75, fallback: !brSnap, isReference: !brSnap }] },
            { key: 'ca', country: 'Canadá',      flag: '🇨🇦', source: caSnap ? `${caSnap.source}${caSnap.date ? ` (${caSnap.date})` : ''}` : 'Bank of Canada (referencia · sin corte diario)', bonds: [{ label: caSnap ? 'Soberano 10A' : 'Tasa referencia', maturity: caSnap ? '10Y' : 'OVN', yield: caSnap ? caSnap.yield : 4.25, prev: caSnap ? caSnap.prev : 4.25, fallback: !caSnap, isReference: !caSnap }] },
        ];

        const coreBonds = [us3mBond, us5yBond, us10yBond, us30yBond, eu10yBond, mxYield];
        const allBonds = data.flatMap(country => country.bonds || []);
        const dataStatus = coreBonds.every(bond => bond.fallback)
            ? 'fallback'
            : allBonds.some(bond => bond.fallback)
                ? 'partial'
                : 'live';

        _bondsCache.ts     = Date.now();
        _bondsCache.data   = data;
        _bondsCache.status = dataStatus;
        res.set('X-VALL-Data-Status', dataStatus);
        res.json(data);
    } catch (err) {
        console.error('/api/bond-yields error:', err.message);
        if (_bondsCache.data) {
            res.set('X-VALL-Data-Status', _bondsCache.status || 'stale');
            return res.json(_bondsCache.data);
        }
        res.status(502).json({ error: 'Error al cargar rendimientos de bonos.' });
    }
});

// ── Diferenciales de deuda soberana a 10 años ────────────────────────────────
//
// Alimenta la tabla de spreads al estilo World Government Bonds. La fuente es el
// portal de datos del BCE (dataflow IRS, "long-term interest rate for convergence
// purposes"), que publica el rendimiento a 10 años de cada país de la UE sin
// necesidad de clave. Todos los países europeos comparten el mismo corte, así que
// los diferenciales entre ellos son exactos.
//
// Estados Unidos se añade desde Yahoo (^TNX) porque el BCE no lo cubre. Su corte
// es diario, no mensual, y por eso viaja con su propio `period`: la vista debe
// mostrarlo para no dar a entender que ambas cifras son de la misma fecha.
const _spreadsCache = { ts: 0, data: null };
const SPREADS_TTL   = 6 * 60 * 60 * 1000; // el BCE publica una vez al mes

const SPREAD_COUNTRIES = [
    ['DE', 'Alemania',     '🇩🇪'], ['FR', 'Francia',    '🇫🇷'], ['IT', 'Italia',     '🇮🇹'],
    ['ES', 'España',       '🇪🇸'], ['NL', 'Países Bajos', '🇳🇱'], ['BE', 'Bélgica',   '🇧🇪'],
    ['AT', 'Austria',      '🇦🇹'], ['PT', 'Portugal',   '🇵🇹'], ['IE', 'Irlanda',    '🇮🇪'],
    ['FI', 'Finlandia',    '🇫🇮'], ['GR', 'Grecia',     '🇬🇷'], ['SK', 'Eslovaquia', '🇸🇰'],
    ['SI', 'Eslovenia',    '🇸🇮'], ['LT', 'Lituania',   '🇱🇹'], ['LV', 'Letonia',    '🇱🇻'],
    ['EE', 'Estonia',      '🇪🇪'], ['LU', 'Luxemburgo', '🇱🇺'], ['CY', 'Chipre',     '🇨🇾'],
    ['MT', 'Malta',        '🇲🇹'], ['HR', 'Croacia',    '🇭🇷'], ['BG', 'Bulgaria',   '🇧🇬'],
];

async function fetchEcbCountryYield(code) {
    const url = `https://data-api.ecb.europa.eu/service/data/IRS/M.${code}.L.L40.CI.0000.EUR.N.Z`
        + '?format=jsondata&lastNObservations=2';
    const r = await fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(12000) });
    if (!r.ok) throw new Error(`ECB ${r.status}`);
    const j = await r.json();
    const series = j?.dataSets?.[0]?.series;
    if (!series) throw new Error('sin series');
    const obs = series[Object.keys(series)[0]]?.observations;
    if (!obs) throw new Error('sin observaciones');
    // Las claves de observación son índices en texto ("0", "1"): hay que
    // ordenarlas numéricamente para no tomar la más antigua como la actual.
    const valores = Object.keys(obs)
        .sort((a, b) => Number(a) - Number(b))
        .map(k => (Array.isArray(obs[k]) ? obs[k][0] : null))
        .filter(v => Number.isFinite(v));
    if (!valores.length) throw new Error('sin valores');
    const periodos = j?.structure?.dimensions?.observation?.[0]?.values || [];
    return {
        yield: valores[valores.length - 1],
        prev:  valores.length >= 2 ? valores[valores.length - 2] : null,
        period: periodos[periodos.length - 1]?.id || null,
    };
}

router.get('/bond-spreads', async (req, res) => {
    if (_spreadsCache.data && Date.now() - _spreadsCache.ts < SPREADS_TTL)
        return res.json(_spreadsCache.data);

    try {
        const europeos = await Promise.allSettled(
            SPREAD_COUNTRIES.map(async ([code, name, flag]) => {
                const d = await fetchEcbCountryYield(code);
                return { code, name, flag, ...d, source: 'BCE · tasa de largo plazo (10 años)' };
            })
        );

        const countries = europeos
            .filter(r => r.status === 'fulfilled' && Number.isFinite(r.value.yield))
            .map(r => r.value);

        // China: curva soberana oficial ChinaBond/CCDC (con timeout acotado para no trabar la tabla).
        try {
            const currentYear = new Date().getUTCFullYear();
            const chinaFiles = await Promise.race([
                Promise.allSettled([
                    fetchChinaBondYear(currentYear),
                    fetchChinaBondYear(currentYear - 1),
                ]),
                new Promise(resolve => setTimeout(() => resolve([]), 4500)),
            ]);
            const chinaPoints = chinaFiles
                .filter(result => result.status === 'fulfilled')
                .flatMap(result => result.value)
                .sort((a, b) => a.date.localeCompare(b.date));
            const chinaLast = chinaPoints.at(-1);
            const chinaPrev = chinaPoints.at(-2);
            if (Number.isFinite(chinaLast?.value)) {
                countries.push({
                    code: 'CN', name: 'China', flag: '🇨🇳',
                    yield: chinaLast.value,
                    prev: Number.isFinite(chinaPrev?.value) ? chinaPrev.value : null,
                    period: chinaLast.date,
                    source: 'ChinaBond · CCDC (curva soberana oficial a 10 años)',
                });
            }
        } catch (e) {
            console.warn('/api/bond-spreads: sin ChinaBond:', e.message);
        }

        // Respaldo verificado desde el corte de Informes Ejecutivos de Finanzas si el BCE no respondió completo.
        if (countries.length < 5) {
            try {
                const { list: snapBonds, generatedAt: snapGeneratedAt } = readFinanceBondsSnapshot();
                if (snapBonds.length) {
                    const fallbackMap = [
                        ['DE', 'Alemania', '🇩🇪', /alemania|germany/i],
                        ['FR', 'Francia', '🇫🇷', /francia|france/i],
                        ['IT', 'Italia', '🇮🇹', /italia|italy/i],
                        ['ES', 'España', '🇪🇸', /espa[nñ]a|spain/i],
                        ['GB', 'Reino Unido', '🇬🇧', /reino\s+unido|uk\b/i],
                        ['JP', 'Japón', '🇯🇵', /jap[oó]n|japan/i],
                        ['MX', 'México', '🇲🇽', /m[eé]xico.*largo\s+plazo|mbono.*10|m[eé]xico.*10/i],
                        ['CA', 'Canadá', '🇨🇦', /canad[aá]/i],
                    ];
                    const existing = new Set(countries.map(c => c.code));
                    for (const [code, name, flag, re] of fallbackMap) {
                        if (existing.has(code)) continue;
                        const match = snapBonds.find(b => re.test(String(b?.label || '')) && Number.isFinite(Number(b?.value)) && b?.unit !== 'pb');
                        if (match) {
                            const val = Number(match.value);
                            const prev = Number.isFinite(Number(match.delta)) ? Number((val - Number(match.delta) / 100).toFixed(4)) : null;
                            countries.push({
                                code, name, flag, yield: val, prev,
                                period: match.date || String(snapGeneratedAt || '').slice(0, 10),
                                source: `${match.source || 'Corte verificado'} (caché ejecutivo)`,
                            });
                            existing.add(code);
                        }
                    }
                }
            } catch { /* sin respaldo en disco */ }
        }

        // Estados Unidos: corte diario, se etiqueta como tal.
        try {
            const us = await fetchYahooYield('^TNX');
            if (Number.isFinite(us?.yield)) {
                countries.push({
                    code: 'US', name: 'Estados Unidos', flag: '🇺🇸',
                    yield: us.yield, prev: us.prev,
                    period: new Date().toISOString().slice(0, 10),
                    source: 'Yahoo Finance · ^TNX (cierre diario)',
                });
            }
        } catch (e) {
            console.warn('/api/bond-spreads: sin ^TNX:', e.message);
        }

        if (!countries.length) throw new Error('ninguna fuente respondió');

        countries.sort((a, b) => a.yield - b.yield);
        const data = {
            countries,
            // Corte de los datos europeos, que son la mayoría de la tabla.
            asOf: countries.find(c => c.code === 'DE')?.period || countries[0].period,
            note: 'Los países europeos comparten el corte mensual del BCE. Estados Unidos usa cierre diario y China la curva soberana oficial de ChinaBond/CCDC; cada fila declara su fecha y fuente.',
        };

        _spreadsCache.ts   = Date.now();
        _spreadsCache.data = data;
        res.json(data);
    } catch (err) {
        console.error('/api/bond-spreads error:', err.message);
        if (_spreadsCache.data) return res.json(_spreadsCache.data);
        res.status(502).json({ error: 'No se pudieron obtener los diferenciales soberanos.' });
    }
});

// ── Curva de Tasas México (TIIE + Cetes + UDIBONOS) ──────────────────────────
const _mxRatesCache = { ts: 0, data: null };
const MX_RATES_TTL  = 30 * 60 * 1000;

// La página México y sus informes comparten datos y periodos de observación.
const {getMexicoMacro}=require('../services/mexico-macro');
router.get('/mexico-macro', async (req,res)=>{
    res.set('Cache-Control','public, s-maxage=86400, stale-while-revalidate=172800');
    try {res.json(await getMexicoMacro());}
    catch {res.status(502).json({error:'No se pudo obtener el panorama macroeconómico de México.'});}
});

router.get('/mx-rates', async (req, res) => {
    if (_mxRatesCache.data && Date.now() - _mxRatesCache.ts < MX_RATES_TTL)
        return res.json(_mxRatesCache.data);

    const [policy, t28, t91, t182, c28, c91, c182, c364] = await Promise.allSettled([
        fetchBanxicoYield('SF61745'),  // Tasa objetivo de Banxico
        fetchBanxicoYield('SF43783'),  // TIIE 28D
        fetchBanxicoYield('SF43878'),  // TIIE 91D
        fetchBanxicoYield('SF111916'), // TIIE 182D
        fetchBanxicoYield('SF43936'),  // Cetes 28D
        fetchBanxicoYield('SF43939'),  // Cetes 91D
        fetchBanxicoYield('SF43942'),  // Cetes 182D
        fetchBanxicoYield('SF43945'),  // Cetes 364D
    ]);

    const val = r => r.status === 'fulfilled' ? r.value : null;
    const tiie = [
        { label: '28D',  yield: val(t28)?.yield  ?? null, prev: val(t28)?.prev  ?? null },
        { label: '91D',  yield: val(t91)?.yield  ?? null, prev: val(t91)?.prev  ?? null },
        { label: '182D', yield: val(t182)?.yield ?? null, prev: val(t182)?.prev ?? null },
    ];
    const cetes = [
        { label: '28D',  yield: val(c28)?.yield  ?? null, prev: val(c28)?.prev  ?? null },
        { label: '91D',  yield: val(c91)?.yield  ?? null, prev: val(c91)?.prev  ?? null },
        { label: '182D', yield: val(c182)?.yield ?? null, prev: val(c182)?.prev ?? null },
        { label: '364D', yield: val(c364)?.yield ?? null, prev: val(c364)?.prev ?? null },
    ];

    const hasLive = [policy, t28, t91, t182, c28, c91, c182, c364].some(r => r.status === 'fulfilled');
    const latest = [policy, t28, t91, t182, c28, c91, c182, c364].map(val).find(Boolean);
    const data = { policyRate: val(policy), tiie, cetes, udibonos: [], source: hasLive ? 'banxico' : 'unavailable', date: latest?.date || null };

    if (hasLive) { _mxRatesCache.ts = Date.now(); _mxRatesCache.data = data; }
    res.json(data);
});

module.exports = router;
