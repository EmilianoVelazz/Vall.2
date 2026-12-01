'use strict';
const fs=require('node:fs'),path=require('node:path');
const {validatedPriceSeries}=require('./validated-series');
const {atomicWrite,updateLocalProteinTracking}=require('./local-protein-tracking');
let running=null;
async function refreshLocalProteinObservations(){
 if(process.env.PROTEIN_ML_LOCAL_ONLY!=='true'||process.env.VALL_REPORT_STORAGE_LOCAL_ONLY!=='true')return {status:'disabled'};
 if(fs.existsSync(path.resolve(__dirname,'../cache/.protein-local-improve.lock')))return {status:'training_in_progress'};
 if(running)return running;
 running=(async()=>{
  const cache=path.resolve(__dirname,'../cache'),file=path.join(cache,'protein-ml-training-corpus.json'),corpus=JSON.parse(fs.readFileSync(file,'utf8'));
  const {fetchMexicoSniimHistory,refreshToday,fetchDgAgriMultiYear,fetchUsdaAmsDaily}=require('../../scripts/train-protein-ml.cjs');const today=refreshToday();
  const loaded=await Promise.allSettled([fetchMexicoSniimHistory({monthsBack:2,maxPlazasPerSpecies:128,minObservations:1}),fetchDgAgriMultiYear({recentOnly:true}),fetchUsdaAmsDaily({recentOnly:true})]);
  const mexico=loaded[0].status==='fulfilled'?loaded[0].value:[],europe=loaded[1].status==='fulfilled'?loaded[1].value:[],us=(loaded[2].status==='fulfilled'?loaded[2].value.series:[]).map(series=>({...series,points:series.points.filter(point=>point.date<today)}));
  const recent=[...mexico,...europe,...us],bySymbol=new Map(recent.map(s=>[s.symbol,s]));let additions=0,revisions=0;
  corpus.seriesCatalog=corpus.seriesCatalog.map(series=>{
   const fresh=bySymbol.get(series.symbol);if(!fresh||fresh.unit!==series.unit||fresh.market!==series.market||fresh.category!==series.category||fresh.source!==series.source||fresh.priceBasis!==series.priceBasis||fresh.cadence!==series.cadence||fresh.species!==series.species||fresh.countryCode!==series.countryCode)return series;
   const old=new Map(series.points.map(point=>[point.date,point.value])),changes=fresh.points.filter(point=>old.has(point.date)&&old.get(point.date)!==point.value);
   additions+=fresh.points.filter(point=>!old.has(point.date)).length;revisions+=changes.length;
   return {...series,points:validatedPriceSeries([...series.points,...fresh.points]),revisions:[...(series.revisions || []),...changes.map(point=>({...point,previousValue:old.get(point.date),detectedAt:new Date().toISOString()}))]};
  });
  if(additions||revisions){corpus.observedAt=new Date().toISOString();atomicWrite(file,corpus);}
  const artifact=JSON.parse(fs.readFileSync(path.join(cache,'protein-ml-forecasts.json'),'utf8'));
  const audit=updateLocalProteinTracking({artifact,seriesCatalog:corpus.seriesCatalog,force:true});
  const sources={mexico:mexico.length,europe:europe.length,us:us.length},needed=new Set(artifact.forecasts.filter(series=>series.available).map(series=>({MX:'mexico',EU:'europe',US:'us'})[series.region]).filter(Boolean));
  const missingSources=[...needed].filter(source=>!sources[source]);
  const missingModelSeries=artifact.forecasts.filter(series=>series.available&&['MX','US','EU'].includes(series.region)&&!bySymbol.has(series.symbol)).map(series=>series.symbol);
  const status={status:loaded.some(result=>result.status==='rejected')||missingSources.length||missingModelSeries.length?'partial':'ready',localOnly:true,checkedAt:new Date().toISOString(),sources,missingSources,missingModelSeries,newObservations:additions,revisions,evaluated:audit.summary.totalEvaluated};atomicWrite(path.join(cache,'protein-local-observer.json'),status);return status;
 })().finally(()=>{running=null;});return running;
}
function startLocalProteinObserver(){
 if(process.env.PROTEIN_ML_LOCAL_ONLY!=='true'||process.env.VALL_REPORT_STORAGE_LOCAL_ONLY!=='true')return null;
 const run=()=>void refreshLocalProteinObservations().then(result=>console.log('[ML local observaciones] '+JSON.stringify(result))).catch(()=>console.warn('[ML local observaciones] No se pudo actualizar; se conserva el histórico local.'));
 const start=setTimeout(run,5000),interval=setInterval(run,6*3600000);start.unref();interval.unref();return {stop(){clearTimeout(start);clearInterval(interval);}};
}
module.exports={refreshLocalProteinObservations,startLocalProteinObserver};
