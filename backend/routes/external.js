'use strict';
const express      = require('express');
const rateLimit    = require('express-rate-limit');

const { externalGet, gdeltFetch } = require('../lib/http');
const { verifyToken, requireSessionOrInternal } = require('./auth');
const { analysisLimiter, analysisWork, analysisCacheKey, proteinAnalysisInput } = require('../lib/private-analysis');
const { boundedJson } = require('../lib/resource-limits');
const { BoundedCache, createSingleFlight } = require('../lib/bounded-cache');
const { z, validateRequest } = require('../lib/validate-request');

const router = express.Router();
const externalFlight = createSingleFlight(32);
const avNewsLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 45,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Demasiadas consultas de noticias. Espera unos minutos.' },
});
const ALLOWED_AV_TOPICS = new Set([
    'blockchain', 'earnings', 'ipo', 'mergers_and_acquisitions', 'financial_markets',
    'economy_fiscal', 'economy_monetary', 'economy_macro', 'energy_transportation',
    'finance', 'life_sciences', 'manufacturing', 'real_estate', 'retail_wholesale',
    'technology', 'commodities',
]);

function sanitizeBoldHtml(value) {
    return String(value || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;')
        .replace(/&lt;(\/?)b&gt;/gi, '<$1b>')
        .slice(0, 12000);
}


// Utilidad FIFO: limita el tamaño de los Map de caché
function boundedSet(map, key, value, maxSize = 150) {
    if (map.size >= maxSize) {
        const oldest = map.keys().next().value;
        map.delete(oldest);
    }
    map.set(key, value);
}

const BANXICO_TOKEN = process.env.BANXICO_TOKEN || '';

// ── Banxico proxy ─────────────────────────────────────────────────────────────
const _bnxCache = new Map();
const BNX_TTL   = 6 * 60 * 60 * 1000;

// Circuit breaker: evita spam de logs cuando el token es inválido
let _bnxCircuitOpen  = false;
let _bnxCircuitUntil = 0;
const BNX_CIRCUIT_MS = 6 * 60 * 60 * 1000; // 6 horas — un log por turno de caché

const banxicoSerieParamsSchema = z.object({
    serie: z.string().trim().regex(/^[A-Za-z0-9]{2,32}$/, 'Serie Banxico inválida'),
});
const banxicoHistoryQuerySchema = z.object({
    start: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, 'Fecha start inválida. Usa YYYY-MM-DD.'),
    end: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, 'Fecha end inválida. Usa YYYY-MM-DD.'),
});

router.get(
    '/banxico/:serie/history',
    requireSessionOrInternal,
    validateRequest({ params: banxicoSerieParamsSchema, query: banxicoHistoryQuerySchema }),
    async (req, res) => {
    const { serie } = req.validated.params;
    const { start, end } = req.validated.query;
    const startDate = new Date(`${start}T00:00:00Z`);
    const endDate = new Date(`${end}T00:00:00Z`);
    if (Number.isNaN(startDate.getTime()) || Number.isNaN(endDate.getTime()) || startDate > endDate || endDate - startDate > 20 * 366 * 86400000) {
        return res.status(400).json({ error: 'El periodo debe ser válido y no superar 20 años.', code: 'INVALID_QUERY' });
    }
    const cacheKey = `${serie}:${start}:${end}`;
    const hit = _bnxCache.get(cacheKey);
    if (hit && Date.now() - hit.ts < BNX_TTL) return res.json(hit.data);
    try {
        const payload = await externalFlight(`bnx-hist:${cacheKey}`, async () => {
            const url = `https://www.banxico.org.mx/SieAPIRest/service/v1/series/${serie}/datos/${start}/${end}`;
            const response = await externalGet(url, { 'Bmx-Token': BANXICO_TOKEN }, 20000);
            const data = await response.json();
            if (data?.error || !Array.isArray(data?.bmx?.series?.[0]?.datos)) {
                throw new Error(data?.error?.mensaje || 'Respuesta histórica inválida de Banxico');
            }
            boundedSet(_bnxCache, cacheKey, { ts: Date.now(), data }, 100);
            return data;
        });
        res.json(payload);
    } catch (error) {
        console.error('/api/banxico history:', error.message);
        if (hit) return res.json(hit.data);
        res.status(502).json({ error: 'No se pudo obtener el histórico de Banxico.' });
    }
});

/*
 * Último dato de una serie del SIE de Banxico.
 *
 * El cuerpo de este handler estaba VACÍO: la ruta existía, aceptaba la petición
 * y no respondía nunca. Cada VDS.banxico() se quedaba colgado hasta que el
 * AbortController de data-service lo cortaba a los 9 s, y en la consola solo se
 * veía `net::ERR_ABORTED`. Son tres llamadas por carga de Finanzas — TIIE
 * (SF43783), FIX (SF43718) e inflación anual (SP30578) — o sea 27 s de esperas
 * inútiles y tres recuadros vacíos, sin ningún error que señalara la causa.
 *
 * Que el cuerpo se borró y no que nunca existiera lo delata el circuit breaker
 * de aquí arriba, que quedó declarado y sin usar. Un comentario en el marcado
 * llegó a atribuirlo a que "las series de Banxico no responden"; no era Banxico.
 *
 * Se devuelve el payload del SIE tal cual porque el cliente lo lee crudo:
 * data-service.js hace j.bmx.series[0].datos[0].dato.
 */
router.get(
    '/banxico/:serie',
    requireSessionOrInternal,
    validateRequest({ params: banxicoSerieParamsSchema }),
    async (req, res) => {
    const { serie } = req.validated.params;

    const hit = _bnxCache.get(serie);
    if (hit && Date.now() - hit.ts < BNX_TTL) {
        res.set('Cache-Control', 'private, max-age=3600');
        return res.json(hit.data);
    }

    if (!BANXICO_TOKEN) {
        // Sin token no hay nada que intentar; responder rápido es mejor que
        // dejar al cliente esperando al AbortController.
        return res.status(503).json({ error: 'BANXICO_TOKEN no configurado en el servidor.' });
    }

    // Con el token inválido, Banxico rechaza todas las series por igual: se
    // corta durante un turno de caché en vez de repetir el fallo por serie.
    if (_bnxCircuitOpen && Date.now() < _bnxCircuitUntil) {
        if (hit) return res.json(hit.data);
        return res.status(503).json({ error: 'Banxico no disponible temporalmente.' });
    }

    try {
        const result = await externalFlight(`bnx-spot:${serie}`, async () => {
            const url = `https://www.banxico.org.mx/SieAPIRest/service/v1/series/${serie}/datos/oportuno`;
            const response = await externalGet(url, { 'Bmx-Token': BANXICO_TOKEN }, 20000);
            const payload = await response.json();
            return { status: response.status, payload };
        });
        const { status: respStatus, payload } = result;

        if (respStatus === 401 || respStatus === 403) {
            _bnxCircuitOpen = true;
            _bnxCircuitUntil = Date.now() + BNX_CIRCUIT_MS;
            console.error('/api/banxico: token rechazado; se abre el circuito 6 h');
            if (hit) return res.json(hit.data);
            return res.status(502).json({ error: 'Banxico rechazó las credenciales.' });
        }
        if (payload?.error || !Array.isArray(payload?.bmx?.series?.[0]?.datos)) {
            throw new Error(payload?.error?.mensaje || 'Respuesta inválida de Banxico');
        }

        _bnxCircuitOpen = false;
        boundedSet(_bnxCache, serie, { ts: Date.now(), data: payload }, 100);
        res.set('Cache-Control', 'public, s-maxage=21600, stale-while-revalidate=43200');
        res.json(payload);
    } catch (error) {
        console.error(`/api/banxico/${serie}:`, error.message);
        // Antes que nada, un dato viejo: estas series se publican una vez al día.
        if (hit) return res.json(hit.data);
        res.status(502).json({ error: 'No se pudo obtener la serie de Banxico.' });
    }
});

// ── USDA NASS Proxy ────────────────────────────────────────────────────────
const _usdaCache = new Map();
const USDA_TTL = 12 * 60 * 60 * 1000;
const USDA_NASS_KEY = process.env.USDA_NASS_KEY || '';
const ALLOWED_USDA_COMMODITIES = new Set(['CORN', 'SOYBEANS', 'WHEAT', 'COTTON', 'SORGHUM', 'RICE']);

const usdaCropQuerySchema = z.object({
    commodity: z.string().trim().transform(v => v.toUpperCase()).pipe(z.enum([...ALLOWED_USDA_COMMODITIES])).optional(),
});

router.get('/usda/crop-progress', verifyToken, validateRequest({ query: usdaCropQuerySchema }), async (req, res) => {
    const commodity = req.validated.query.commodity || 'CORN';
    const cacheKey = `usda_cp_${commodity}`;
    const hit = _usdaCache.get(cacheKey);
    
    if (hit && Date.now() - hit.ts < USDA_TTL) return res.json(hit.data);
    if (!USDA_NASS_KEY) return res.status(503).json({ error: 'USDA_NASS_KEY no configurado.' });

    try {
        const currentYear = new Date().getFullYear();
        const fetchUsdaYear = async (year) => {
            const url = `https://quickstats.nass.usda.gov/api/api_GET/?key=${encodeURIComponent(USDA_NASS_KEY)}&commodity_desc=${encodeURIComponent(commodity)}&statisticcat_desc=CONDITION&agg_level_desc=NATIONAL&year=${year}&freq_desc=WEEKLY&format=JSON`;
            const response = await externalGet(url, { Accept: 'application/json' }, 15000);
            if (!response.ok) throw new Error(`USDA NASS HTTP ${response.status}`);
            const payload = await response.json();
            if (!payload || !Array.isArray(payload.data)) return [];
            return payload.data.filter(d => d.state_alpha === 'US' && (d.unit_desc === 'PCT EXCELLENT' || d.unit_desc === 'PCT GOOD'));
        };

        let nationalData = await fetchUsdaYear(currentYear);
        if (!nationalData.length) {
            nationalData = await fetchUsdaYear(currentYear - 1);
        }

        boundedSet(_usdaCache, cacheKey, { ts: Date.now(), data: nationalData }, 20);
        res.set('Cache-Control', 'public, s-maxage=43200, stale-while-revalidate=86400');
        res.json(nationalData);
    } catch (error) {
        console.error('/api/usda/crop-progress:', error.message);
        if (hit) return res.json(hit.data);
        // Fallback robusto en caso de que NASS falle o esté en mantenimiento
        res.status(502).json({ error: 'No se pudo obtener el reporte del USDA.' });
    }
});

// ── PROTEÍNAS: USDA AMS (LMPR Datamart público, sin clave requerida) ────────
const _amsCache = new Map();
const AMS_TTL = 6 * 60 * 60 * 1000;

function parseUsdNumber(value) {
    const num = Number.parseFloat(String(value ?? '').replace(/,/g, ''));
    return Number.isFinite(num) ? num : null;
}

router.get('/usda/ams/cutout', async (req, res) => {
    const cacheKey = 'ams_cutout';
    const hit = _amsCache.get(cacheKey);
    if (hit && Date.now() - hit.ts < AMS_TTL) return res.json(hit.data);

    try {
        const [porkRes, beefRes] = await Promise.all([
            externalGet('https://mpr.datamart.ams.usda.gov/services/v1.1/reports/2498/Cutout%20and%20Primal%20Values?lastReports=1', { Accept: 'application/json' }, 12000),
            externalGet('https://mpr.datamart.ams.usda.gov/services/v1.1/reports/2453/Current%20Cutout%20Values?lastReports=1', { Accept: 'application/json' }, 12000),
        ]);
        if (!porkRes.ok || !beefRes.ok) {
            throw new Error(`USDA AMS LMPR HTTP ${porkRes.status}/${beefRes.status}`);
        }
        const [porkJson, beefJson] = await Promise.all([porkRes.json(), beefRes.json()]);
        const porkRow = porkJson?.results?.[0];
        const beefRow = beefJson?.results?.[0];
        const porkCutout = parseUsdNumber(porkRow?.pork_carcass);
        const beefChoice = parseUsdNumber(beefRow?.choice_600_900_current);
        const beefSelect = parseUsdNumber(beefRow?.select_600_900_current);
        if (porkCutout === null && beefChoice === null) {
            throw new Error('Respuesta sin cotizaciones de cutout del USDA AMS');
        }

        const payload = {
            _meta: {
                source: 'USDA AMS · Livestock Mandatory Reporting (LM_PK602 / LM_XB403)',
                real_time: true,
                type: 'REAL_DATA',
                unit: 'USD/cwt',
                pork_report_date: porkRow?.report_date || null,
                beef_report_date: beefRow?.report_date || null,
                disclaimer: 'Valores oficiales FOB planta publicados por USDA AMS Datamart (USD por quintal / cwt).',
            },
            data: {
                pork_cutout: porkCutout,
                beef_cutout: beefChoice,
                beef_select_cutout: beefSelect,
                pork_primals: porkRow ? {
                    loin: parseUsdNumber(porkRow.pork_loin),
                    butt: parseUsdNumber(porkRow.pork_butt),
                    picnic: parseUsdNumber(porkRow.pork_picnic),
                    rib: parseUsdNumber(porkRow.pork_rib),
                    ham: parseUsdNumber(porkRow.pork_ham),
                    belly: parseUsdNumber(porkRow.pork_belly),
                } : null,
            },
        };

        boundedSet(_amsCache, cacheKey, { ts: Date.now(), data: payload }, 10);
        res.set('Cache-Control', 'public, s-maxage=21600, stale-while-revalidate=43200');
        return res.json(payload);
    } catch (error) {
        console.error('/api/usda/ams/cutout:', error.message);
        if (hit) return res.json(hit.data);
        return res.status(502).json({ error: 'No se pudo consultar el cutout oficial de USDA AMS.' });
    }
});

// ── PROTEÍNAS: INEGI API — Precios Reales al Consumidor (México) ───────────
// API v1 del BIE (Banco de Información Económica): NO requiere API key.
// Series: SP1 = INPC general, pero usamos genéricos específicos de carne.
// Indicadores: 
//   628194 = Pollo (precio promedio MXN/kg)
//   628229 = Huevo (precio promedio MXN/kg) 
//   628191 = Carne de cerdo (precio promedio MXN/kg)
//   628188 = Carne de res (precio promedio MXN/kg)
const _inegiCache = new Map();
const INEGI_TTL = 12 * 60 * 60 * 1000;
const INEGI_TOKEN = process.env.INEGI_TOKEN || '';

router.get('/inegi/precios-carne', requireSessionOrInternal, async (req, res) => {
    const cacheKey = 'inegi_carne';
    const hit = _inegiCache.get(cacheKey);
    if (hit && Date.now() - hit.ts < INEGI_TTL) return res.json(hit.data);

    // Series del INPC agropecuario (subíndices de precios reales)
    const series = {
        pollo: '628194',
        huevo: '628229',
        cerdo: '628191',
        res: '628188'
    };

    const resultado = {
        _meta: {
            source: 'INEGI — Banco de Información Económica',
            real_time: true,
            type: 'REAL_DATA',
            disclaimer: 'Precios promedio al consumidor en MXN/kg. Levantamiento físico en puntos de venta. Datos reales, no estimaciones.',
            frequency: 'Mensual'
        },
        precios: {}
    };

    try {
        const fetchPromises = Object.entries(series).map(async ([nombre, serie]) => {
            try {
                const url = INEGI_TOKEN 
                    ? `https://www.inegi.org.mx/app/api/indicadores/desarrolladores/jsonxml/INDICATOR/${serie}/es/0700/false/BIE/2.0/${INEGI_TOKEN}?type=json`
                    : `https://www.inegi.org.mx/app/api/indicadores/desarrolladores/jsonxml/INDICATOR/${serie}/es/0700/true/BIE/2.0/0?type=json`;
                const response = await externalGet(url, {}, 8000);
                const data = await response.json();
                const observations = data?.Series?.[0]?.OBSERVATIONS || [];
                if (observations.length > 0) {
                    const ultimo = observations[observations.length - 1];
                    return {
                        nombre,
                        data: {
                            valor: parseFloat(ultimo.OBS_VALUE),
                            periodo: ultimo.TIME_PERIOD,
                            unidad: 'MXN/kg'
                        }
                    };
                }
                throw new Error('No observations');
            } catch (e) {
                console.warn(`[INEGI] Error obteniendo serie ${nombre}:`, e.message);
                throw e;
            }
        });

        const results = await Promise.allSettled(fetchPromises);
        results.forEach(res => {
            if (res.status === 'fulfilled' && res.value) {
                resultado.precios[res.value.nombre] = res.value.data;
            }
        });

        resultado._meta.real_time = Object.keys(resultado.precios).length > 0;
        if (Object.keys(resultado.precios).length === 0) {
            resultado._meta.type = 'API_ERROR';
            resultado._meta.disclaimer = 'No se pudieron obtener datos del INEGI. Posible mantenimiento del servidor.';
        }

        boundedSet(_inegiCache, cacheKey, { ts: Date.now(), data: resultado }, 10);
        res.json(resultado);
    } catch (error) {
        console.error('/api/inegi/precios-carne:', error.message);
        if (hit) return res.json(hit.data);
        res.status(502).json({ error: 'No se pudo conectar con el INEGI.' });
    }
});

// ── PROTEÍNAS: Banco Mundial — Precios Internacionales de Referencia ───────
// API pública gratuita, NO requiere key.
// Commodity prices "Pink Sheet" — precios mensuales REALES de mercado.
const _wbCache = new Map();
const WB_TTL = 24 * 60 * 60 * 1000; // 24h — se actualiza mensualmente

router.get('/worldbank/commodity-prices', async (req, res) => {
    const cacheKey = 'wb_meat';
    const hit = _wbCache.get(cacheKey);
    if (hit && Date.now() - hit.ts < WB_TTL) return res.json(hit.data);

    const resultado = {
        _meta: {
            source: 'Banco Mundial — Commodity Markets (Pink Sheet)',
            real_time: true,
            type: 'REAL_DATA',
            disclaimer: 'Precios internacionales de referencia observados mensualmente. Datos reales, NO estimaciones.',
            frequency: 'Mensual'
        },
        prices: {}
    };

    try {
        // El Banco Mundial publica un Excel/CSV mensual. Usamos su API de indicadores.
        // AG.PRD.LVSK.XD = Livestock production index
        // Endpoint alternativo: CMO (Commodity Markets Outlook) data
        const url = 'https://api.worldbank.org/v2/country/WLD/indicator/AG.PRD.LVSK.XD?format=json&per_page=12&date=2020:2026';
        const response = await externalGet(url, {}, 15000);
        const data = await response.json();
        
        if (data && data[1] && Array.isArray(data[1])) {
            resultado.prices.livestock_index = data[1]
                .filter(d => d.value !== null)
                .map(d => ({ year: d.date, value: d.value }))
                .reverse();
            resultado._meta.real_time = true;
        }

        boundedSet(_wbCache, cacheKey, { ts: Date.now(), data: resultado }, 10);
        res.json(resultado);
    } catch (error) {
        console.error('/api/worldbank/commodity-prices:', error.message);
        if (hit) return res.json(hit.data);
        resultado._meta.type = 'API_ERROR';
        res.status(502).json(resultado);
    }
});

// ── PROTEÍNAS: BLS — Precios al Consumidor de Carne en EE.UU. ─────────────
// API v1: NO requiere key (límite 25 queries/día). Datos REALES de supermercados.
const _blsCache = new Map();
const BLS_TTL = 24 * 60 * 60 * 1000;

router.get('/bls/meat-prices', verifyToken, async (req, res) => {
    const cacheKey = 'bls_meat';
    const hit = _blsCache.get(cacheKey);
    if (hit && Date.now() - hit.ts < BLS_TTL) return res.json(hit.data);

    // Series IDs de BLS Average Price Data para proteínas (contrastadas con BLS/FRED):
    // APU0000703112 = Ground beef (100% beef), per lb
    // APU0000FF1101 = Chicken breast, boneless, per lb
    // APU0000708111 = Eggs, grade A, large, per doz
    // APU0000FD3101 = All pork chops, per lb
    const seriesIds = ['APU0000703112', 'APU0000FF1101', 'APU0000708111', 'APU0000FD3101'];
    const nombres = {
        APU0000703112: 'beef',
        APU0000FF1101: 'chicken',
        APU0000708111: 'eggs',
        APU0000FD3101: 'pork',
    };
    const year = new Date().getFullYear();

    const resultado = {
        _meta: {
            source: 'Bureau of Labor Statistics (BLS) — Consumer Price Index',
            real_time: true,
            type: 'REAL_DATA',
            disclaimer: 'Precios promedio al consumidor en supermercados de EE.UU. (USD). Datos REALES por muestreo estadístico.',
            frequency: 'Mensual'
        },
        prices: {}
    };

    try {
        // BLS API v2 (con o sin key)
        const BLS_KEY = process.env.BLS_API_KEY || '';
        const body = JSON.stringify({
            seriesid: seriesIds,
            startyear: String(year - 1),
            endyear: String(year),
            registrationkey: BLS_KEY || undefined
        });
        
        const response = await fetch('https://api.bls.gov/publicAPI/v2/timeseries/data/', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Accept: 'application/json',
                'User-Agent': 'Mozilla/5.0 (compatible; VALLNews/1.0)',
            },
            body,
            signal: AbortSignal.timeout(20000),
        });
        if (!response.ok) throw new Error(`BLS HTTP ${response.status}`);
        const data = await response.json();

        if (data?.Results?.series) {
            for (const serie of data.Results.series) {
                const nombre = nombres[serie.seriesID] || serie.seriesID;
                const unidad = nombre === 'eggs' ? 'USD/dozen' : 'USD/lb';
                const puntos = (serie.data || [])
                    .filter(d => /^M(?:0[1-9]|1[0-2])$/.test(String(d?.period || '')) && Number.isFinite(parseFloat(d?.value)))
                    .slice(0, 6)
                    .map(d => ({
                        periodo: `${d.year}-${d.period.replace('M', '')}`,
                        valor: parseFloat(d.value),
                        unidad
                    }));
                if (puntos.length > 0) {
                    resultado.prices[nombre] = {
                        ultimo: puntos[0].valor,
                        periodo: puntos[0].periodo,
                        historico: puntos,
                        unidad
                    };
                }
            }
        }

        resultado._meta.real_time = Object.keys(resultado.prices).length > 0;
        if (Object.keys(resultado.prices).length === 0) {
            resultado._meta.type = 'API_ERROR';
            resultado._meta.disclaimer = 'No se pudieron obtener datos del BLS. Límite diario de consultas posiblemente alcanzado.';
        }

        boundedSet(_blsCache, cacheKey, { ts: Date.now(), data: resultado }, 10);
        res.set('Cache-Control', 'public, s-maxage=43200, stale-while-revalidate=86400');
        res.json(resultado);
    } catch (error) {
        console.error('/api/bls/meat-prices:', error.message);
        if (hit) return res.json(hit.data);
        res.status(502).json({ error: 'No se pudo conectar con el BLS.' });
    }
});

// ── SANIDAD: WOAH/OIE — Alertas Sanitarias Globales ────────────────────────
// Gripe Aviar, Peste Porcina Africana, etc. API WAHIS pública.
const _woahCache = new Map();
const WOAH_TTL = 6 * 60 * 60 * 1000;

router.get('/woah/alerts', async (req, res) => {
    const cacheKey = 'woah_alerts';
    const hit = _woahCache.get(cacheKey);
    if (hit && Date.now() - hit.ts < WOAH_TTL) return res.json(hit.data);

    const resultado = {
        _meta: {
            source: 'WOAH/OIE — World Animal Health Information System (WAHIS)',
            real_time: true,
            type: 'REAL_DATA',
            disclaimer: 'Notificaciones oficiales de brotes de enfermedades animales reportadas por gobiernos nacionales.',
            frequency: 'Continua'
        },
        alerts: []
    };

    try {
        // WAHIS API pública
        const url = 'https://wahis.woah.org/api/v1/pi/event/filtered?pageNumber=1&pageSize=10&eventStatuses=CONFIRMED&diseaseNames=African%20swine%20fever,Highly%20pathogenic%20avian%20influenza';
        const response = await externalGet(url, { Accept: 'application/json' }, 15000);
        const data = await response.json();

        if (data?.content && Array.isArray(data.content)) {
            resultado.alerts = data.content.slice(0, 10).map(e => ({
                disease: e.diseaseName || 'Unknown',
                country: e.countryName || 'Unknown',
                date: e.reportDate || e.startDate,
                status: e.eventStatus,
                species: e.animalSpecies || 'Unknown'
            }));
        }

        resultado._meta.real_time = resultado.alerts.length > 0;
        boundedSet(_woahCache, cacheKey, { ts: Date.now(), data: resultado }, 10);
        res.set('Cache-Control', 'public, s-maxage=14400, stale-while-revalidate=28800');
        res.json(resultado);
    } catch (error) {
        console.error('/api/woah/alerts:', error.message);
        if (hit) return res.json(hit.data);
        resultado._meta.type = 'API_ERROR';
        resultado._meta.disclaimer = 'No se pudo conectar con WAHIS/OIE.';
        res.json(resultado);
    }
});

// ── PROTEÍNAS: SIAP (Producción México) — Referencia Estática ──────────────
router.get('/siap/produccion', async (req, res) => {
    res.json({
        _meta: {
            source: 'SIAP (Servicio de Información Agroalimentaria y Pesquera)',
            real_time: false,
            type: 'STATIC_REFERENCE',
            disclaimer: 'Valores del cierre 2024. Para datos actualizados: datos.gob.mx',
            data_vintage: '2024-12',
        },
        toneladas_mensuales: { cerdo: 145000, res: 180000, pollo: 320000 }
    });
});

// ── PROTEÍNAS: OECD-FAO (Macrotendencias) — Referencia Estática ────────────
router.get('/fao/outlook', async (req, res) => {
    res.json({
        _meta: {
            source: 'OECD-FAO Agricultural Outlook',
            real_time: false,
            type: 'STATIC_REFERENCE',
            disclaimer: 'Proyecciones 2023-2032. Son estimaciones de la OECD-FAO.',
            publication_year: 2023,
        },
        proyeccion_2030: { crecimiento_cerdo_asia: '4.5%', demanda_res_usa: '-1.2%' }
    });
});

// Rutas de bonos soberanos (BCE, OCDE/FRED, ChinaBond, spreads y tasas MX) modularizadas en routes/bonds.js.
router.use(require('./bonds'));

/* ═══════════════════════════════════════════════════════════════════════════
 * Endpoints que el cliente llamaba y que no existían.
 *
 * Los cuatro devolvían 404 en cada carga. No se veía roto nada porque todas las
 * secciones caen a una capa de respaldo cuando la fuente falla: las noticias
 * pasan a contenido sintético etiquetado "(ref.)" o "Análisis VALL", y los
 * recuadros de cripto y divisas se quedan simplemente vacíos. Es decir, la
 * página aparentaba funcionar mientras servía datos inventados.
 *
 * En el caso de /gdelt el borrado dejó rastro: server.js sigue anunciando la
 * ruta en el log de arranque, pero el handler no estaba — el mismo patrón que
 * el de /banxico/:serie.
 *
 * Todos responden con la forma CRUDA del proveedor, porque data-service.js y
 * finanzas-page.js ya la desmenuzan tal cual (j.articles, data.rates.MXN,
 * data.market_cap_percentage.btc…). Reformatear aquí obligaría a tocar el
 * cliente sin ganar nada.
 * ═══════════════════════════════════════════════════════════════════════════ */

/** Cachea la respuesta de un proveedor y sirve lo viejo antes que un error. */
function cacheSimple(ttlMs) {
    const store = new Map();
    return {
        get(clave) {
            const hit = store.get(clave);
            return hit && Date.now() - hit.ts < ttlMs ? hit.data : null;
        },
        stale(clave) { return store.get(clave)?.data ?? null; },
        set(clave, data) { boundedSet(store, clave, { ts: Date.now(), data }, 80); },
    };
}

// ── /api/gdelt ────────────────────────────────────────────────────────────────
// GDELT limita por IP con ventanas cortas y responde 429 con facilidad, así que
// las peticiones se serializan y se espacian. El cliente ya encola por su lado
// (data-service.js), pero en serverless cada instancia arranca con su propio
// contador y ahí es donde se dispara el rate-limit.
const _gdeltCache = cacheSimple(15 * 60 * 1000);
// GDELT no publica su límite, pero por debajo de ~5 s entre peticiones empieza a
// devolver 429. Geopolítica sola encadena una decena de consultas por carga.
//
// AVISO: desde la red de desarrollo GDELT responde 429 SIEMPRE, incluso en la
// primera petición tras arrancar el backend en frío, así que este endpoint no se
// ha podido validar con datos reales aquí — solo que degrada bien. Encaja con la
// intercepción de TLS de esta red. En Vercel, con otra IP de salida, debería
// funcionar; conviene comprobarlo tras el primer despliegue.
const GDELT_MIN_MS = 5000;
const GDELT_CASTIGO_MS = 2 * 60 * 1000;
const GDELT_MAX_QUEUED = 10;
let _gdeltLastAt = 0;
let _gdeltBloqueadoHasta = 0;
let _gdeltCola = Promise.resolve();
let _gdeltPendientes = 0;

const gdeltQuerySchema = z.object({
    query: z.string().trim().min(1, 'Falta el parámetro query.').max(300),
    mode: z.string().trim().regex(/^[A-Za-z]{1,32}$/, 'Modo inválido.').optional(),
    maxrecords: z.coerce.number().int().min(1).max(75).optional(),
});

router.get('/gdelt', verifyToken, validateRequest({ query: gdeltQuerySchema }), async (req, res) => {
    const query = req.validated.query.query;
    const mode = req.validated.query.mode || 'ArtList';
    const maxrecords = req.validated.query.maxrecords ?? 10;

    const clave = `${query}|${mode}|${maxrecords}`;
    const fresco = _gdeltCache.get(clave);
    if (fresco) {
        res.set('Cache-Control', 'public, s-maxage=10800, stale-while-revalidate=21600');
        return res.json(fresco);
    }

    // Tras un 429, insistir solo empeora el castigo: durante la ventana de
    // bloqueo se responde con lo cacheado sin tocar a GDELT.
    if (Date.now() < _gdeltBloqueadoHasta) {
        const viejo = _gdeltCache.stale(clave);
        return res.status(viejo ? 200 : 503).json(viejo || { articles: [], error: 'GDELT limitando peticiones.' });
    }

    if (_gdeltPendientes >= GDELT_MAX_QUEUED) {
        const viejo = _gdeltCache.stale(clave);
        if (viejo) return res.json(viejo);
        res.set('Retry-After', '5');
        return res.status(503).json({ articles: [], error: 'Cola de GDELT saturada. Intenta en unos segundos.' });
    }

    _gdeltPendientes++;
    try {
        const gdeltTask = _gdeltCola.then(async () => {
            if (req.aborted || res.destroyed) return null;
            const cacheado = _gdeltCache.get(clave);
            if (cacheado) return cacheado;

            const espera = GDELT_MIN_MS - (Date.now() - _gdeltLastAt);
            if (espera > 0) await new Promise((r) => setTimeout(r, espera));
            if (req.aborted || res.destroyed) return null;
            _gdeltLastAt = Date.now();

            const qs = new URLSearchParams({
                query, mode, maxrecords: String(maxrecords), format: 'json', sort: 'DateDesc',
            });
            const payload = await gdeltFetch(`https://api.gdeltproject.org/api/v2/doc/doc?${qs}`);
            _gdeltCache.set(clave, payload);
            return payload;
        });
        _gdeltCola = gdeltTask.catch(() => {});
        const data = await gdeltTask;
        if (data === null || res.headersSent || res.destroyed) return;
        res.json(data);
    } catch (error) {
        if (/429|timeout/i.test(error.message)) _gdeltBloqueadoHasta = Date.now() + GDELT_CASTIGO_MS;
        console.error('/api/gdelt:', error.message);
        const viejo = _gdeltCache.stale(clave);
        if (viejo) return res.json(viejo);
        res.status(502).json({ articles: [], error: 'GDELT no disponible.' });
    } finally {
        _gdeltPendientes--;
    }
});

// ── /api/finnhub-news ─────────────────────────────────────────────────────────
const FINNHUB_TOKEN = process.env.FINNHUB_TOKEN || '';
const _finnhubCache = cacheSimple(10 * 60 * 1000);
const FINNHUB_CATEGORIAS = new Set(['general', 'forex', 'crypto', 'merger']);

const finnhubNewsQuerySchema = z.object({
    category: z.enum([...FINNHUB_CATEGORIAS]).optional(),
});

router.get('/finnhub-news', requireSessionOrInternal, validateRequest({ query: finnhubNewsQuerySchema }), async (req, res) => {
    const category = req.validated.query.category || 'general';
    const fresco = _finnhubCache.get(category);
    if (fresco) {
        res.set('Cache-Control', 'private, max-age=600');
        return res.json(fresco);
    }
    if (!FINNHUB_TOKEN) return res.status(503).json({ error: 'FINNHUB_TOKEN no configurado.' });

    try {
        const payload = await externalFlight(`finnhub:${category}`, async () => {
            const url = `https://finnhub.io/api/v1/news?category=${category}&token=${encodeURIComponent(FINNHUB_TOKEN)}`;
            const response = await externalGet(url, {}, 10000);
            const data = await response.json();
            if (!Array.isArray(data)) throw new Error(data?.error || 'Respuesta inesperada de Finnhub');
            _finnhubCache.set(category, data);
            return data;
        });
        res.json(payload);
    } catch (error) {
        console.error('/api/finnhub-news:', error.message);
        const viejo = _finnhubCache.stale(category);
        if (viejo) return res.json(viejo);
        res.status(502).json({ error: 'Finnhub no disponible.' });
    }
});

// ── /api/alphavantage-news ────────────────────────────────────────────────────
// El plan gratuito son 25 peticiones AL DÍA, así que la caché es de horas: sin
// ella, una sola sesión con varias recargas agota la cuota del día entero.
const ALPHA_VANTAGE_KEY = process.env.ALPHA_VANTAGE_KEY || '';
const _avNewsCache = cacheSimple(3 * 60 * 60 * 1000);

// Además del tope diario, el plan gratuito limita a 1 petición por segundo, y
// Mercados dispara varias a la vez (granos, energía, metales). Llegaban juntas y
// Alpha Vantage las rechazaba TODAS con un 200 y un {Information} de cortesía.
const AV_MIN_MS = 1200;
const AV_MAX_QUEUED = 10;
let _avLastAt = 0;
let _avCola = Promise.resolve();
let _avPendientes = 0;

/* Freno de cuota. El plan gratuito son 25 peticiones AL DÍA, y esa cuota la
   COMPARTEN estos titulares con los precios de maíz y trigo de /api/commodity,
   que usan la misma clave. Una petición rechazada por cuota gasta cupo igual.

   La respuesta {Information} no se cachea a propósito —dejaría el panel en
   blanco durante horas—, pero el efecto colateral era que cada carga de Inicio
   y de México volvía a preguntar y volvía a gastar. Con esto, tras el primer
   rechazo por cuota se deja de llamar durante una hora y se sirve lo último
   bueno que haya, que es justo lo que protege a los precios. */
const AV_CUOTA_MS = 60 * 60 * 1000;
let _avBloqueadoHasta = 0;
const _esCuota = (msg) => /rate limit|higher api call|premium|per day|thank you for using/i.test(msg || '');

router.get('/alphavantage-news', requireSessionOrInternal, avNewsLimiter, async (req, res) => {
    const rawTopics = String(req.query.topics || 'financial_markets').slice(0, 120);
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 10, 1), 50);
    const topicList = rawTopics.split(',').map(t => t.trim().toLowerCase()).filter(Boolean).slice(0, 6);
    if (!topicList.length || topicList.some(t => !ALLOWED_AV_TOPICS.has(t))) {
        return res.status(400).json({ error: 'Temas inválidos.' });
    }
    const topics = topicList.join(',');

    const clave = `${topics}|${limit}`;
    const fresco = _avNewsCache.get(clave);
    if (fresco) {
        res.set('Cache-Control', 'private, max-age=600');
        return res.json(fresco);
    }
    if (!ALPHA_VANTAGE_KEY) return res.status(503).json({ error: 'ALPHA_VANTAGE_KEY no configurada.' });

    // Cuota agotada: no se vuelve a gastar cupo, que lo necesitan los precios.
    if (Date.now() < _avBloqueadoHasta) {
        const viejo = _avNewsCache.stale(clave);
        return res.status(viejo ? 200 : 503).json(viejo || { feed: [], error: 'Cuota de Alpha Vantage agotada.' });
    }

    if (_avPendientes >= AV_MAX_QUEUED) {
        const viejo = _avNewsCache.stale(clave);
        if (viejo) return res.json(viejo);
        res.set('Retry-After', '5');
        return res.status(503).json({ feed: [], error: 'Cola de Alpha Vantage saturada.' });
    }

    _avPendientes++;
    try {
        const avTask = _avCola.then(async () => {
            if (req.aborted || res.destroyed) return null;
            const cacheado = _avNewsCache.get(clave);
            if (cacheado) return cacheado;

            const espera = AV_MIN_MS - (Date.now() - _avLastAt);
            if (espera > 0) await new Promise((r) => setTimeout(r, espera));
            if (req.aborted || res.destroyed) return null;
            _avLastAt = Date.now();

            const qs = new URLSearchParams({
                function: 'NEWS_SENTIMENT', topics, limit: String(limit), apikey: ALPHA_VANTAGE_KEY,
            });
            const response = await externalGet(`https://www.alphavantage.co/query?${qs}`, {}, 12000);
            const cuerpo = await response.json();
            // Alpha Vantage responde 200 con {Information} o {Note} al pasarse de
            // cuota; cachearlo dejaría el panel en blanco durante horas.
            if (cuerpo?.Information || cuerpo?.Note) throw new Error(cuerpo.Information || cuerpo.Note);
            if (!Array.isArray(cuerpo?.feed)) throw new Error('Respuesta sin feed');
            _avNewsCache.set(clave, cuerpo);
            return cuerpo;
        });
        _avCola = avTask.catch(() => {});
        const payload = await avTask;
        if (payload === null || res.headersSent || res.destroyed) return;
        res.json(payload);
    } catch (error) {
        if (_esCuota(error.message)) {
            _avBloqueadoHasta = Date.now() + AV_CUOTA_MS;
            console.warn('/api/alphavantage-news: cuota agotada, en pausa 1 h para no gastar el cupo de los precios.');
        } else {
            console.error('/api/alphavantage-news:', error.message);
        }
        const viejo = _avNewsCache.stale(clave);
        if (viejo) return res.json(viejo);
        res.status(502).json({ error: 'Alpha Vantage no disponible.' });
    } finally {
        _avPendientes--;
    }
});

// ── /api/crypto-global ────────────────────────────────────────────────────────
// Dominancia de BTC y capitalización total. CoinGecko no pide clave para esto.
const _cryptoCache = cacheSimple(10 * 60 * 1000);

router.get('/crypto-global', async (req, res) => {
    const fresco = _cryptoCache.get('global');
    if (fresco) return res.json(fresco);
    try {
        const payload = await externalFlight('crypto:global', async () => {
            const response = await externalGet('https://api.coingecko.com/api/v3/global', {}, 10000);
            const data = await response.json();
            if (!data?.data?.market_cap_percentage) throw new Error('Respuesta inesperada de CoinGecko');
            _cryptoCache.set('global', data);
            return data;
        });
        res.json(payload);
    } catch (error) {
        console.error('/api/crypto-global:', error.message);
        const viejo = _cryptoCache.stale('global');
        if (viejo) return res.json(viejo);
        res.status(502).json({ error: 'CoinGecko no disponible.' });
    }
});

// ── /api/exchange-rates ───────────────────────────────────────────────────────
// Base USD. open.er-api.com es la variante abierta de ExchangeRate-API: no pide
// clave y actualiza una vez al día, de ahí la caché larga.
const _fxCache = cacheSimple(60 * 60 * 1000);

router.get('/exchange-rates', async (req, res) => {
    const fresco = _fxCache.get('usd');
    if (fresco) return res.json(fresco);
    try {
        const payload = await externalFlight('fx:usd', async () => {
            const response = await externalGet('https://open.er-api.com/v6/latest/USD', {}, 10000);
            const data = await response.json();
            if (!data?.rates?.MXN) throw new Error('Respuesta sin tipos de cambio');
            // La cotización puntual no incluye variación. Frankfurter aporta los dos
            // últimos cierres hábiles de una misma serie para colorear el mapa sin
            // mezclar niveles de proveedores distintos.
            try {
                const end = new Date();
                const start = new Date(end);
                start.setUTCDate(start.getUTCDate() - 10);
                const iso = date => date.toISOString().slice(0,10);
                const historyResponse = await externalGet(`https://api.frankfurter.app/${iso(start)}..${iso(end)}?from=USD`, {}, 10000);
                const contentType = String(historyResponse.headers?.get?.('content-type') || '');
                if (!historyResponse.ok || !contentType.includes('json')) {
                    throw new Error(`Frankfurter respondió HTTP ${historyResponse.status} (${contentType || 'sin content-type'})`);
                }
                const historyPayload = await historyResponse.json();
                const dates = Object.keys(historyPayload?.rates || {}).sort();
                if (dates.length >= 2) {
                    const currentDate = dates[dates.length - 1];
                    const previousDate = dates[dates.length - 2];
                    data.comparison = {
                        source: 'Frankfurter · BCE',
                        currentDate,
                        previousDate,
                        currentRates: { USD:1, ...historyPayload.rates[currentDate] },
                        previousRates: { USD:1, ...historyPayload.rates[previousDate] },
                    };
                }
            } catch (comparisonError) {
                console.warn('/api/exchange-rates comparación diaria:', comparisonError.message);
            }
            data.stale=false;
            data.retrievedAt=new Date().toISOString();
            _fxCache.set('usd', data);
            return data;
        });
        res.json(payload);
    } catch (error) {
        console.error('/api/exchange-rates:', error.message);
        const viejo = _fxCache.stale('usd');
        if (viejo) {res.set('Cache-Control','no-store');return res.json({...viejo,stale:true});}
        res.status(502).json({ error: 'Proveedor de divisas no disponible.' });
    }
});

// ── /api/country-currencies ──────────────────────────────────────────────────
// Catálogo geográfico para el conversor cartográfico. Los tipos de cambio se
// consultan por separado en /exchange-rates; aquí sólo se relaciona cada país
// con sus monedas oficiales y nombres localizados.
const _countryCurrencyCache = cacheSimple(24 * 60 * 60 * 1000);

router.get('/country-currencies', async (req, res) => {
    const fresh = _countryCurrencyCache.get('all');
    if (fresh) return res.json(fresh);
    try {
        const response = await externalGet(
            'https://countries.dev/countries?fields=name,alpha2Code,region,subregion,currencies,flag&limit=300',
            {},
            15000
        );
        const payload = await response.json();
        if (!Array.isArray(payload) || !payload.length) throw new Error('Catálogo de países vacío');
        const countries = payload.map(country => ({
            code: country.alpha2Code || '',
            name: country.name || '',
            officialName: country.name || '',
            spanishName: country.name || '',
            region: country.region || '',
            subregion: country.subregion || '',
            flag: country.flag || '',
            currencies: (country.currencies || []).map(detail => ({
                code: detail?.code || '',
                name: detail?.name || detail?.code || '',
                symbol: detail?.symbol || detail?.code || '',
            })).filter(currency => currency.code),
        })).filter(country => country.name && country.currencies.length);
        const result = { updatedAt: new Date().toISOString(), countries };
        _countryCurrencyCache.set('all', result);
        res.json(result);
    } catch (error) {
        console.error('/api/country-currencies:', error.message);
        const stale = _countryCurrencyCache.stale('all');
        if (stale) return res.json(stale);
        res.status(502).json({ error: 'Catálogo internacional de monedas no disponible.' });
    }
});

// ── /api/open-interest ────────────────────────────────────────────────────
// Interés abierto y posicionamiento de los granos de Chicago, del COT que la
// CFTC publica cada viernes con datos al martes.
//
// Por qué la CFTC y no el CME: el interés abierto diario lo publica el propio
// CME, pero detrás de descargas de pago o de un scraping que se rompe solo. El
// COT es un dataset público en Socrata, sin clave, y trae algo que el dato del
// CME no tiene — el desglose POR TIPO DE OPERADOR, que es lo que convierte un
// número de contratos en una lectura: no es lo mismo que el interés abierto
// suba porque los fondos abren largos que porque la industria cubre cosecha.
//
// Se paga un precio por ello y la vista lo dice: el dato tiene tres días de
// rezago cuando sale y hasta diez al final de la semana. Sirve para leer
// posicionamiento, no para operar intradía.
//
// Informe LEGACY y FUTURES ONLY, de los cuatro que publica la CFTC. Legacy
// porque sus tres categorías —no comerciales, comerciales y no reportables— son
// las que se leen sin un glosario delante; futures only porque el simulador de
// al lado ya trata las opciones aparte y sumarlas aquí mezclaría dos cosas que
// la sección presenta separadas.
// Agrupados por la pestaña que los enseña. Granos van los tres de Chicago;
// Proteínas, los dos contratos que la sección ya cotiza de verdad —cerdo y res—
// más el becerro de engorda: es el INSUMO de la res, y esa pestaña modela
// justamente la cadena de engorda con su conversión alimenticia, así que su
// posicionamiento se lee junto al del animal terminado y no aparte.
//
// Pollo y huevo no están y no es un olvido: no tienen futuros en ningún
// mercado, así que no hay interés abierto que enseñar. La vista lo dice en vez
// de dejar dos huecos sin explicación.
const COT_CONTRATOS = {
    granos: {
        maiz:  { codigo: '002602', nombre: 'Maíz' },
        trigo: { codigo: '001602', nombre: 'Trigo' },
        soja:  { codigo: '005602', nombre: 'Soja' },
    },
    proteinas: {
        cerdo:   { codigo: '054642', nombre: 'Cerdo' },
        res:     { codigo: '057642', nombre: 'Res' },
        becerro: { codigo: '061641', nombre: 'Becerro de engorda' },
    },
};

const COT_CAMPOS = [
    'report_date_as_yyyy_mm_dd', 'market_and_exchange_names', 'open_interest_all',
    'noncomm_positions_long_all', 'noncomm_positions_short_all',
    'comm_positions_long_all', 'comm_positions_short_all',
    'nonrept_positions_long_all', 'nonrept_positions_short_all',
];

// Un año de historia: es lo que hace falta para situar el interés abierto de hoy
// en su propio rango anual, que es la única forma de saber si 1.7 millones de
// contratos es mucho o poco. En un dato semanal son 53 filas por grano.
const COT_SEMANAS = 53;
const _cotCache = cacheSimple(12 * 60 * 60 * 1000);

const numCot = (v) => { const n = Number(v); return Number.isFinite(n) ? n : null; };

const espera = (ms) => new Promise((r) => setTimeout(r, ms));

/* Un reintento y no más. Lanzando los seis contratos a la vez se vio fallar la
   tanda ENTERA con `fetch failed` —error de red, no respuesta de la CFTC— y a
   los pocos segundos funcionar sin tocar nada. Encaja con la intercepción de
   TLS de esta red, que es la misma razón por la que GDELT se serializa más
   arriba en este archivo. Con seis peticiones en serie y un reintento, un
   tropiezo suelto deja de vaciar el panel. */
async function pedirCot(url, intento = 0) {
    try {
        const r = await fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(20000) });
        if (!r.ok) throw new Error(`CFTC ${r.status}`);
        return await r.json();
    } catch (e) {
        if (intento > 0) throw e;
        await espera(600);
        return pedirCot(url, intento + 1);
    }
}

async function cotDeContrato(codigo) {
    const url = 'https://publicreporting.cftc.gov/resource/6dca-aqww.json'
        + `?cftc_contract_market_code=${encodeURIComponent(codigo)}`
        + `&%24select=${encodeURIComponent(COT_CAMPOS.join(','))}`
        + '&%24order=report_date_as_yyyy_mm_dd%20DESC'
        + `&%24limit=${COT_SEMANAS}`;

    const filas = await pedirCot(url);
    if (!Array.isArray(filas) || !filas.length) throw new Error('sin filas');

    /* Socrata devuelve la fecha como instante ISO ('2026-08-18T00:00:00.000').
       Se recorta al día: la hora es siempre medianoche y no significa nada, y
       dejarla haría que el cliente la reinterpretara en su zona horaria y
       enseñara el martes como lunes en toda América. */
    const puntos = filas.map((f) => ({
        fecha: String(f.report_date_as_yyyy_mm_dd || '').slice(0, 10),
        oi: numCot(f.open_interest_all),
        gestores: { largos: numCot(f.noncomm_positions_long_all), cortos: numCot(f.noncomm_positions_short_all) },
        comerciales: { largos: numCot(f.comm_positions_long_all), cortos: numCot(f.comm_positions_short_all) },
        pequenos: { largos: numCot(f.nonrept_positions_long_all), cortos: numCot(f.nonrept_positions_short_all) },
    })).filter((p) => p.fecha && p.oi > 0);

    if (!puntos.length) throw new Error('sin interés abierto');
    /* Ascendente: la vista dibuja una línea de tiempo y el orden de Socrata es
       el inverso, el más reciente primero. */
    puntos.reverse();
    return { contrato: String(filas[0].market_and_exchange_names || '').trim(), puntos };
}

router.get('/open-interest', async (req, res) => {
    const cacheado = _cotCache.get('todo');
    if (cacheado) return res.json(cacheado);

    try {
        /* Los seis contratos en UN endpoint y no una familia en cada uno: la
           respuesta entera son ~53 KB, se cachea 12 h y así abrir una pestaña
           deja servida a la otra. Partirlo obligaría a pedir dos veces lo que
           la CFTC publica de una sola vez, el mismo viernes.

           En SERIE y espaciados, que es lo contrario de lo que pedía el
           instinto: en paralelo la tanda entera falló de golpe. Cuesta unos
           segundos más una vez cada 12 h y a cambio el panel no desaparece. */
        const planas = [];
        for (const [familia, contratos] of Object.entries(COT_CONTRATOS)) {
            for (const [clave, def] of Object.entries(contratos)) planas.push({ familia, clave, def });
        }

        const familias = {};
        for (const { familia, clave, def } of planas) {
            try {
                const valor = await cotDeContrato(def.codigo);
                (familias[familia] ||= {})[clave] = { nombre: def.nombre, ...valor };
            } catch (e) {
                /* `fetch failed` a secas no dice nada: el motivo real de undici
                   vive en `cause`, y sin él un fallo de red se confunde con uno
                   de la API. */
                const causa = e?.cause?.message || e?.cause?.code || '';
                console.error(`/api/open-interest ${familia}/${clave}:`, e?.message || e, causa && `· ${causa}`);
            }
            await espera(250);
        }

        /* Con uno solo que llegue, esa familia ya dice algo, y los que falten se
           quedan fuera en vez de tumbar el bloque entero. Si no llega ninguno es
           un fallo de verdad y se trata como tal: nunca se responde 200 con el
           objeto vacío, que es como un panel se queda en blanco sin explicar por
           qué —el modo de fallar que ya costó caro en Finanzas—. */
        if (!Object.keys(familias).length) throw new Error('ningún contrato disponible');

        const data = {
            fuente: 'CFTC · Commitments of Traders (Legacy, futures only)',
            actualizado: new Date().toISOString(),
            familias,
        };
        _cotCache.set('todo', data);
        res.json(data);
    } catch (error) {
        console.error('/api/open-interest:', error.message);
        const viejo = _cotCache.stale('todo');
        if (viejo) return res.json(viejo);
        res.status(502).json({ error: 'El COT de la CFTC no está disponible.' });
    }
});

// ── PROTEÍNAS: Proyecto Loopus · datos reales y aprendizaje supervisado ─────
// Genera un insight de IA consumiendo los datos verificados, y lo cachea.
const _aiInsightCache = new BoundedCache({ maxEntries: 64, maxBytes: 1024 * 1024 });
const AI_INSIGHT_TTL = 2 * 60 * 60 * 1000; // 2 horas

router.post('/ml/insight-proteinas', verifyToken, analysisLimiter, boundedJson({ limit: '10kb' }), analysisWork(async (req, res) => {
    let input;
    try { input = proteinAnalysisInput(req.body); }
    catch (error) { return res.status(400).json({ success: false, error: error.message }); }
    const cacheKey = analysisCacheKey(req, input);
    const hit = _aiInsightCache.get(cacheKey);
    if (hit && Date.now() - hit.ts < AI_INSIGHT_TTL) {
        return res.json({ insight: hit.insight });
    }

    try {
        const { orchestrator } = require('../ai/orchestrator');
        
        const contextData = `
DATOS NUMÉRICOS PROPORCIONADOS POR EL CLIENTE (no constituyen por sí mismos evidencia verificada):
- Referencia INEGI (México al consumidor): Cerdo ${input.porkMxn ?? '?'} MXN/kg
- Referencia CME Lean Hogs (Futuros): ${input.hogsUsd ?? '?'} USD/lb
- Referencia BLS (EE.UU. al consumidor): Beef ${input.beefUsd ?? '?'} USD/lb
- Referencia WOAH: ${input.alerts} alertas proporcionadas; fecha y fuente no comprobadas aquí.
- Referencia Maíz: ${input.cornUsd ?? '?'} USD/bu
        `.trim();

        const prompt = `Eres Proyecto Loopus, el sistema de aprendizaje de VALL AI especializado en mercados pecuarios.
Genera una lectura condicional de los datos numéricos proporcionados (máximo 3 líneas). No los declares verificados ni los presentes como cotizaciones vigentes sin fuente y fecha comprobadas.
Usa formato HTML (<b> para negritas). No uses saludos ni introducciones, ve directo al grano.
ENFOQUE: Detectar oportunidades de rentabilidad, exportación o presiones inflacionarias/sanitarias.`;

        // Llamamos al orquestador para que aplique las REGLAS NEURONALES y memoria RAG
        const result = await orchestrator.generateStructured({
            message: prompt,
            context: contextData,
            mode: 'executive',
            tier: 'flash',
            taskType: 'decision'
        });

        const insight = sanitizeBoldHtml(result.text);
        
        _aiInsightCache.set(cacheKey, { ts: Date.now(), insight });
        res.json({ insight });
    } catch (e) {
        console.error('[Loopus Insight Error]:', e.message);
        res.json({ 
            insight: `<b>Proyecto Loopus:</b> Procesando divergencias... ` +
            (input.hogsUsd != null ? `Referencia de futuros proporcionada: ${input.hogsUsd}. ` : '') +
            (input.alerts > 0 ? `Se proporcionaron ${input.alerts} alertas para revisar.` : 'Sin alertas verificadas en esta consulta.')
        });
    }
}));

module.exports = router;
