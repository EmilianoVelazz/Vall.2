'use strict';
const {externalGet}=require('./http');
const {dailyPoints}=require('./report-observations');
const BASE='https://open.bymadata.com.ar/vanoms-be-core/rest/api/bymadata/free/chart/index-historical-series/history';

function latestContinuousSegment(points) {
    if(points.length<2) return points;
    for(let i=points.length-1;i>0;i--) {
        const ratio=points[i].value/points[i-1].value;
        // A >75% single-session drop or >4x jump indicates an official index rebase
        // (e.g. BYMA's Oct 19, 2026 Merval scale transition). Never mix scales.
        if(ratio<0.25 || ratio>4) return points.slice(i);
    }
    return points;
}

function parseByma(payload,cutoff) {
    if(!payload || payload.s!=='ok' || !Array.isArray(payload.t) || !Array.isArray(payload.c) || payload.t.length!==payload.c.length) {
        throw Error('Histórico BYMA no válido');
    }
    const dayFormat=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Argentina/Buenos_Aires',year:'numeric',month:'2-digit',day:'2-digit'});
    const local=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Argentina/Buenos_Aires',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',hourCycle:'h23'}).format(new Date(cutoff));
    const localDay=local.slice(0,10),localHour=Number(local.slice(-2));
    const raw=payload.t.flatMap((stamp,index)=>{
        const value=payload.c[index];
        if(!Number.isFinite(stamp) || !Number.isFinite(value) || value<=0) return [];
        const date=dayFormat.format(new Date(stamp*1000));
        return date<localDay || (date===localDay && localHour>=18) ? [{date,value}] : [];
    });
    return latestContinuousSegment(dailyPoints(raw,cutoff));
}

async function loadByma(item,{get=externalGet,cutoff=new Date().toISOString(),start,end,timeoutMs=9000}={}) {
    const endMs=end ? Date.parse(end) : Date.parse(cutoff);
    const startMs=start ? Date.parse(start) : endMs-400*86400000;
    const symbol=item?.symbol || 'M';
    const url=`${BASE}?symbol=${encodeURIComponent(symbol)}&resolution=D&from=${Math.floor(startMs/1000)}&to=${Math.floor(endMs/1000)}`;
    const response=await get(url,{Accept:'application/json'},timeoutMs);
    if(!response.ok) throw Error('BYMA no disponible');
    const payload=await response.json();
    const series=parseByma(payload,cutoff),last=series.at(-1),previous=series.at(-2);
    if(!last) throw Error('BYMA sin cierres verificables');
    return {
        ...item,
        currency:'ARS',
        series,
        recentSeries:series.slice(-65),
        value:last.value,
        previous:previous?.value ?? null,
        change:previous ? (last.value/previous.value-1)*100 : null,
        source:'BYMA · índice Merval oficial',
        provider:'byma',
        url:'https://open.bymadata.com.ar/',
        dataUrl:BASE,
        cadence:'daily',
        unit:'puntos',
        basis:'Índice Merval oficial en BYMA (ARS), serie continua vigente. Cierre oficial; no se mezclan escalas anteriores a un rebase metodológico.',
        observedAt:last.date,
        retrievedAt:new Date().toISOString(),
    };
}

module.exports={parseByma,loadByma,latestContinuousSegment};
