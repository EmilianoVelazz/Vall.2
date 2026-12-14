'use strict';
const crypto=require('node:crypto');
const {compactPanoramaPart,PANORAMA_VERSION,PANORAMA_MAX_BYTES}=require('../../shared/report-panorama.mjs');
async function composePanorama(snapshot){
 if(!snapshot?.reports?.some(item=>item.key==='overview'))return snapshot;
 const sources=[['finance',snapshot]],candidates=(snapshot.reports || []).filter(item=>['equities','bonds','fx','daily_news'].includes(item.key)).map(report=>({area:'finance',report})),valid=candidates.filter(({report})=>report && Number.isFinite(Date.parse(report.generatedAt)) && Date.parse(report.generatedAt)<=Date.now());
 if(!valid.length)return snapshot;
 const cutoff=new Date(Math.max(...valid.map(({report})=>Date.parse(report.generatedAt)))).toISOString();
 const parts=valid.map(({area,report})=>compactPanoramaPart(report,area,cutoff)),fingerprint=crypto.createHash('sha256').update(JSON.stringify(parts)).digest('hex'),prior=snapshot.reports.find(item=>item.key==='overview');
 if(prior.panoramaVersion===PANORAMA_VERSION && prior.panoramaFingerprint===fingerprint)return snapshot;
 const links=[...new Map(parts.flatMap(item=>item.sourceLinks || []).map(item=>[item.url,item])).values()],report={...prior,collection:'finance',title:'Panorama de Finanzas',eyebrow:'Informe integrado · Bolsa, Bonos, Divisas y Noticias financieras',objective:'Reunir los informes de Bolsa, Bonos, Divisas y Noticias financieras con fechas, unidades, contexto y repercusiones para el negocio.',generatedAt:cutoff,panoramaVersion:PANORAMA_VERSION,panoramaFingerprint:fingerprint,panoramaParts:parts,panoramaMissing:sources.filter(([,value])=>!value?.reports?.length).map(([area])=>area),summary:'Panorama de Bolsa, Bonos, Divisas y Noticias financieras. Cada capítulo conserva el corte y la frecuencia de sus datos.',closing:'Contrastar los mercados financieros con obligaciones, moneda funcional, vencimientos y exposición de la empresa.',sourceSnapshot:null,dailyReferences:undefined,marketHistory:undefined,sessionObservations:undefined,metrics:[],tables:[],visuals:[],sections:[],content:'',takeaways:[],watchlist:[],sources:[...new Set(parts.flatMap(item=>item.sources || []))],sourceLinks:links.slice(0,192)};
 if(Buffer.byteLength(JSON.stringify(report))>PANORAMA_MAX_BYTES)throw Error('La composición integrada supera el límite de evidencia de Panorama.');
 return {...snapshot,reports:snapshot.reports.map(item=>item.key==='overview' ? report : item)};
}
const composedSnapshots=new WeakMap();
async function withPanorama(snapshot){
 if(!snapshot || typeof snapshot!=='object')return snapshot;
 const previous=composedSnapshots.get(snapshot);
 if(previous)return previous.work;
 const work=composePanorama(snapshot),entry={work};composedSnapshots.set(snapshot,entry);
 try{return await work;}catch(error){if(composedSnapshots.get(snapshot)===entry)composedSnapshots.delete(snapshot);throw error;}
}
function composeMexicoPanorama(snapshot,{financeSnapshot}={}){
 if(financeSnapshot)snapshot=require('./report-master-benchmarks').alignMexicoSnapshotBenchmarks(snapshot,financeSnapshot);
 const prior=snapshot?.reports?.find(item=>item.key==='mx_overview');if(!prior)return snapshot;
 const rawOriginal=prior.panoramaParts ? prior.panoramaParts.find(item=>item.key==='mx_overview') : prior;
 const bolsa=snapshot.reports.find(item=>item.key==='mx_bolsa');
 // Avoid showing a stale USD/MXN from a preserved mx_overview when mx_bolsa has a fresher market cut.
 const stripOldFx=items=>Array.isArray(items) ? items.filter(item=>item?.unit!=='MXN por 1 USD') : items;
 const original=rawOriginal && bolsa?.dailyReferences?.length && Date.parse(bolsa.generatedAt)>Date.parse(rawOriginal.generatedAt)
  ? {...rawOriginal,dailyReferences:bolsa.dailyReferences,...(Array.isArray(rawOriginal.marketHistory) ? {marketHistory:stripOldFx(rawOriginal.marketHistory)} : {}),...(Array.isArray(rawOriginal.sessionObservations) ? {sessionObservations:stripOldFx(rawOriginal.sessionObservations)} : {}),generatedAt:bolsa.generatedAt}
  : rawOriginal;
 const candidates=[original,...snapshot.reports.filter(item=>['mx_bolsa','mx_proteins','mx_production'].includes(item.key))].filter(item=>item && Number.isFinite(Date.parse(item.generatedAt)) && Date.parse(item.generatedAt)<=Date.now());
 if(!candidates.length)return snapshot;
 const cutoff=new Date(Math.max(...candidates.map(item=>Date.parse(item.generatedAt)))).toISOString(),parts=candidates.map(item=>compactPanoramaPart(item,'mexico',cutoff)),fingerprint=crypto.createHash('sha256').update(JSON.stringify(parts)).digest('hex');
 if(prior.panoramaVersion===PANORAMA_VERSION && prior.panoramaFingerprint===fingerprint)return snapshot;
 const report={...prior,collection:'mexico',generatedAt:cutoff,panoramaVersion:PANORAMA_VERSION,panoramaFingerprint:fingerprint,panoramaParts:parts,summary:'Panorama nacional con economía, exposición cambiaria, proteínas y producción regional. Cada capítulo conserva su fecha y frecuencia.',tables:[],visuals:[],metrics:[],sections:[],sourceLinks:[...new Map(parts.flatMap(item=>item.sourceLinks || []).map(item=>[item.url,item])).values()],sources:[...new Set(parts.flatMap(item=>item.sources || []))]};
 if(Buffer.byteLength(JSON.stringify(report))>PANORAMA_MAX_BYTES)throw Error('El panorama de México supera el límite de evidencia.');
 return {...snapshot,reports:snapshot.reports.map(item=>item.key==='mx_overview' ? report : item)};
}
module.exports={composePanorama,withPanorama,composeMexicoPanorama};
