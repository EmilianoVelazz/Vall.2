'use strict';
const { externalGet } = require('../lib/http');
const INDICATORS = [
    {id:'gdp_growth',code:'NY.GDP.MKTP.KD.ZG',label:'Crecimiento real del PIB',unit:'%'},
    {id:'unemployment',code:'SL.UEM.TOTL.ZS',label:'Desempleo',unit:'%'},
    {id:'trade_share',code:'NE.TRD.GNFS.ZS',label:'Comercio exterior / PIB',unit:'%'},
    {id:'remittances',code:'BX.TRF.PWKR.CD.DT',label:'Remesas recibidas',unit:'USD'},
    {id:'gdp_per_capita',code:'NY.GDP.PCAP.CD',label:'PIB por habitante',unit:'USD'},
    {id:'population',code:'SP.POP.TOTL',label:'Población',unit:'personas'},
];
const BANXICO_COYUNTURA_IDS = ['SF61745','SF43783','SF331451','SF43936','SP30578','SP74625','SP56337','SP56386','SP66540','SR17692','SE27803'];
const BANXICO_SIE_URL = 'https://www.banxico.org.mx/SieInternet/';
const finite = value => typeof value === 'number' && Number.isFinite(value);

function parseBanxicoRows(datos, cutoffDate, { monthly = false, positiveOnly = false } = {}) {
    const byPeriod = new Map();
    for (const row of Array.isArray(datos) ? datos : []) {
        const match = String(row?.fecha || '').trim().match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
        const raw = String(row?.dato || '').trim().replace(/,/g, '');
        if (!match || !/^-?\d+(?:\.\d+)?$/.test(raw)) continue;
        const iso = `${match[3]}-${match[2]}-${match[1]}`;
        const ms = Date.parse(iso);
        if (!finite(ms) || new Date(ms).toISOString().slice(0, 10) !== iso || iso > cutoffDate) continue;
        const value = Number(raw);
        if (!finite(value) || (positiveOnly && value <= 0)) continue;
        const period = monthly ? iso.slice(0, 7) : iso;
        byPeriod.set(period, value);
    }
    return [...byPeriod.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([period, value]) => ({ period, value }));
}

function yoyMonthlySeries(points) {
    const map = new Map(points.map(item => [item.period, item.value]));
    const out = [];
    for (const { period, value } of points) {
        const year = Number(period.slice(0, 4));
        const priorPeriod = `${year - 1}${period.slice(4)}`;
        const base = map.get(priorPeriod);
        if (finite(base) && base > 0) {
            out.push({ period, value: Number(((value / base - 1) * 100).toPrecision(12)) });
        }
    }
    return out;
}

function compactDailySeries(points, maxPoints = 90) {
    if (points.length <= maxPoints) return points;
    const recent = points.slice(-45);
    const older = points.slice(0, -45);
    const byMonth = new Map();
    for (const point of older) byMonth.set(point.period.slice(0, 7), point);
    return [...byMonth.values(), ...recent].slice(-maxPoints);
}

function buildCoyunturaItem({ id, seriesId, label, unit, cadence, source, url, points, maxPoints = 24 }) {
    if (!points.length) return null;
    const last = points.at(-1);
    const prev = points.length >= 2 ? points.at(-2) : null;
    const isPercent = unit === '%';
    const change = prev
        ? (isPercent ? Number((last.value - prev.value).toPrecision(12)) : (prev.value > 0 ? Number(((last.value / prev.value - 1) * 100).toPrecision(12)) : null))
        : null;
    return {
        id,
        seriesId,
        label,
        unit,
        cadence,
        value: last.value,
        period: last.period,
        previousValue: prev ? prev.value : null,
        previousPeriod: prev ? prev.period : null,
        change,
        changeUnit: isPercent ? 'p. p.' : '%',
        series: cadence === 'daily' ? compactDailySeries(points, maxPoints) : points.slice(-maxPoints),
        source,
        url: url || BANXICO_SIE_URL,
    };
}

function parseBanxicoCoyuntura(payload, cutoffDate) {
    const list = Array.isArray(payload?.bmx?.series) ? payload.bmx.series : [];
    if (!list.length) return [];
    const byId = new Map(list.map(item => [item?.idSerie, item]));
    const items = [];

    const inflacion = parseBanxicoRows(byId.get('SP30578')?.datos, cutoffDate, { monthly: true });
    if (inflacion.length) items.push(buildCoyunturaItem({
        id: 'mx_cpi_yoy', seriesId: 'SP30578', label: 'Inflación anual INPC general', unit: '%', cadence: 'monthly',
        source: 'INEGI vía Banxico SIE (SP30578)', url: 'https://www.banxico.org.mx/SieInternet/consultarDirectorioInternetAction.do?sector=8&accion=consultarCuadro&idCuadro=CP151&locale=es',
        points: inflacion, maxPoints: 24,
    }));

    const subyacenteIdx = parseBanxicoRows(byId.get('SP74625')?.datos, cutoffDate, { monthly: true, positiveOnly: true });
    const subyacenteYoy = yoyMonthlySeries(subyacenteIdx);
    if (subyacenteYoy.length) items.push(buildCoyunturaItem({
        id: 'mx_core_cpi_yoy', seriesId: 'SP74625', label: 'Inflación anual subyacente', unit: '%', cadence: 'monthly',
        source: 'INEGI vía Banxico SIE (SP74625 · var. anual)', url: 'https://www.banxico.org.mx/SieInternet/consultarDirectorioInternetAction.do?sector=8&accion=consultarCuadro&idCuadro=CP151&locale=es',
        points: subyacenteYoy, maxPoints: 24,
    }));

    const agroYoy = yoyMonthlySeries(parseBanxicoRows(byId.get('SP56337')?.datos, cutoffDate, { monthly: true, positiveOnly: true }));
    if (agroYoy.length) items.push(buildCoyunturaItem({
        id: 'mx_agro_cpi_yoy', seriesId: 'SP56337', label: 'Inflación anual agropecuaria (INPC)', unit: '%', cadence: 'monthly',
        source: 'INEGI vía Banxico SIE (SP56337 · var. anual)', url: 'https://www.banxico.org.mx/SieInternet/consultarDirectorioInternetAction.do?sector=8&accion=consultarCuadro&idCuadro=CP151&locale=es',
        points: agroYoy, maxPoints: 24,
    }));

    const pecuarioYoy = yoyMonthlySeries(parseBanxicoRows(byId.get('SP56386')?.datos, cutoffDate, { monthly: true, positiveOnly: true }));
    if (pecuarioYoy.length) items.push(buildCoyunturaItem({
        id: 'mx_livestock_cpi_yoy', seriesId: 'SP56386', label: 'Inflación anual pecuaria (INPC)', unit: '%', cadence: 'monthly',
        source: 'INEGI vía Banxico SIE (SP56386 · var. anual)', url: 'https://www.banxico.org.mx/SieInternet/consultarDirectorioInternetAction.do?sector=8&accion=consultarCuadro&idCuadro=CP151&locale=es',
        points: pecuarioYoy, maxPoints: 24,
    }));

    const alimentosYoy = yoyMonthlySeries(parseBanxicoRows(byId.get('SP66540')?.datos, cutoffDate, { monthly: true, positiveOnly: true }));
    if (alimentosYoy.length) items.push(buildCoyunturaItem({
        id: 'mx_food_cpi_yoy', seriesId: 'SP66540', label: 'Inflación anual alimentos y bebidas (INPC)', unit: '%', cadence: 'monthly',
        source: 'INEGI vía Banxico SIE (SP66540 · var. anual)', url: 'https://www.banxico.org.mx/SieInternet/consultarDirectorioInternetAction.do?sector=8&accion=consultarCuadro&idCuadro=CP151&locale=es',
        points: alimentosYoy, maxPoints: 24,
    }));

    const policyRate = parseBanxicoRows(byId.get('SF61745')?.datos, cutoffDate);
    if (policyRate.length) items.push(buildCoyunturaItem({
        id: 'mx_policy_rate', seriesId: 'SF61745', label: 'Tasa objetivo Banxico', unit: '%', cadence: 'daily',
        source: 'Banxico SIE (SF61745)', url: 'https://www.banxico.org.mx/SieInternet/consultarDirectorioInternetAction.do?sector=18&accion=consultarCuadroAnalitico&idCuadro=CA51&locale=es',
        points: policyRate, maxPoints: 90,
    }));

    const tiie28 = parseBanxicoRows(byId.get('SF43783')?.datos, cutoffDate);
    if (tiie28.length) items.push(buildCoyunturaItem({
        id: 'mx_tiie_28', seriesId: 'SF43783', label: 'TIIE a 28 días', unit: '%', cadence: 'daily',
        source: 'Banxico SIE (SF43783)', url: 'https://www.banxico.org.mx/SieInternet/consultarDirectorioInternetAction.do?sector=18&accion=consultarCuadro&idCuadro=CF101&locale=es',
        points: tiie28, maxPoints: 90,
    }));

    const tiieFondeo = parseBanxicoRows(byId.get('SF331451')?.datos, cutoffDate);
    if (tiieFondeo.length) items.push(buildCoyunturaItem({
        id: 'mx_tiie_fondeo', seriesId: 'SF331451', label: 'TIIE de Fondeo a 1 día', unit: '%', cadence: 'daily',
        source: 'Banxico SIE (SF331451)', url: 'https://www.banxico.org.mx/SieInternet/consultarDirectorioInternetAction.do?sector=18&accion=consultarCuadro&idCuadro=CF101&locale=es',
        points: tiieFondeo, maxPoints: 90,
    }));

    const cetes28 = parseBanxicoRows(byId.get('SF43936')?.datos, cutoffDate);
    if (cetes28.length) items.push(buildCoyunturaItem({
        id: 'mx_cetes_28', seriesId: 'SF43936', label: 'CETES a 28 días (subasta)', unit: '%', cadence: 'weekly',
        source: 'Banxico SIE (SF43936)', url: 'https://www.banxico.org.mx/SieInternet/consultarDirectorioInternetAction.do?sector=22&accion=consultarCuadro&idCuadro=CF107&locale=es',
        points: cetes28, maxPoints: 52,
    }));

    const igaeIdx = parseBanxicoRows(byId.get('SR17692')?.datos, cutoffDate, { monthly: true, positiveOnly: true });
    const igaeYoy = yoyMonthlySeries(igaeIdx);
    if (igaeYoy.length) items.push(buildCoyunturaItem({
        id: 'mx_igae_yoy', seriesId: 'SR17692', label: 'IGAE · actividad económica (var. anual)', unit: '%', cadence: 'monthly',
        source: 'INEGI vía Banxico SIE (SR17692 · Base 2018)', url: 'https://www.banxico.org.mx/SieInternet/consultarDirectorioInternetAction.do?sector=2&accion=consultarCuadro&idCuadro=CR199&locale=es',
        points: igaeYoy, maxPoints: 24,
    }));

    const remesas = parseBanxicoRows(byId.get('SE27803')?.datos, cutoffDate, { monthly: true, positiveOnly: true });
    if (remesas.length) items.push(buildCoyunturaItem({
        id: 'mx_remittances_monthly', seriesId: 'SE27803', label: 'Remesas familiares mensuales', unit: 'millones USD', cadence: 'monthly',
        source: 'Banxico SIE (SE27803)', url: 'https://www.banxico.org.mx/SieInternet/consultarDirectorioInternetAction.do?sector=1&accion=consultarCuadro&idCuadro=CE81&locale=es',
        points: remesas, maxPoints: 24,
    }));

    return items.filter(Boolean);
}

function createMexicoMacro({get=externalGet,now=()=>new Date(),banxicoToken} = {}) {
    let cache;
    async function load() {
        const time=now(),year=time.getUTCFullYear(),cutoffDate=time.toISOString().slice(0,10);
        if(cache && time.getTime()-Date.parse(cache.timestamp)<86400000) return cache;
        const token = banxicoToken !== undefined ? banxicoToken : (process.env.BANXICO_TOKEN || '');
        const [settled, coyuntura] = await Promise.all([
            Promise.allSettled(INDICATORS.map(async meta=>{
                const response=await get(`https://api.worldbank.org/v2/country/MEX/indicator/${meta.code}?format=json&per_page=12&date=${year-7}:${year}`,{},12000);
                if(!response.ok) throw Error('Banco Mundial no disponible');
                const payload=await response.json();
                const rows=(Array.isArray(payload?.[1]) ? payload[1] : []).filter(row=>typeof row?.value==='number' && Number.isFinite(row.value) && /^\d{4}$/.test(String(row.date)) && Number(row.date)<=year).sort((a,b)=>Number(b.date)-Number(a.date));
                if(!rows.length) throw Error('Sin observación');
                return {...meta,value:rows[0].value,period:String(rows[0].date),series:rows.map(row=>({period:String(row.date),value:row.value})).reverse(),source:'Banco Mundial',url:`https://data.worldbank.org/indicator/${meta.code}?locations=MX`};
            })),
            (async () => {
                if (!token) return [];
                try {
                    const startDate = `${year - 3}-01-01`;
                    const url = `https://www.banxico.org.mx/SieAPIRest/service/v1/series/${BANXICO_COYUNTURA_IDS.join(',')}/datos/${startDate}/${cutoffDate}`;
                    const response = await get(url, { 'Bmx-Token': token, Accept: 'application/json' }, 12000);
                    if (!response.ok) return [];
                    return parseBanxicoCoyuntura(await response.json(), cutoffDate);
                } catch {
                    return [];
                }
            })(),
        ]);
        const indicators=settled.filter(item=>item.status==='fulfilled').map(item=>item.value);
        if(!indicators.length && !coyuntura.length) {if(cache) return {...cache,stale:true};throw Error('No se pudo obtener el panorama macroeconómico de México.');}
        cache={timestamp:time.toISOString(),indicators,coyuntura,unavailable:INDICATORS.length-indicators.length,note:'Indicadores anuales (Banco Mundial) y coyuntura oficial mensual/diaria (Banxico SIE / INEGI); cada cifra conserva su periodo y frecuencia.'};
        return cache;
    }
    return {load};
}
module.exports={createMexicoMacro,getMexicoMacro:createMexicoMacro().load,parseBanxicoCoyuntura,BANXICO_COYUNTURA_IDS};
