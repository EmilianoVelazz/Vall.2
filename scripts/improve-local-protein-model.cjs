'use strict';
process.env.PROTEIN_ML_LOCAL_ONLY='true';process.env.VALL_ML_LOCAL_ONLY='true';process.env.VALL_REPORT_STORAGE_LOCAL_ONLY='true';process.env.RUN_BACKGROUND_JOBS='false';process.env.VALL_REPORT_EMAIL_AUTOMATION_ENABLED='false';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const root=path.resolve(__dirname,'..'),cache=path.join(root,'backend/cache');
const outputArg=process.argv.find(arg=>arg.startsWith('--output-dir='));
const folder=path.resolve(root,outputArg?outputArg.slice('--output-dir='.length):'output/ml-improvements-'+new Date().toISOString().slice(0,10).replace(/-/g,''));
if(!folder.startsWith(path.join(root,'output')+path.sep))throw Error('El resultado local debe quedar dentro de output/.');
fs.mkdirSync(folder,{recursive:true});
const {atomicWrite,updateLocalProteinTracking}=require('../backend/ml/local-protein-tracking');
const read=file=>JSON.parse(fs.readFileSync(path.join(cache,file),'utf8'));
async function cachedSource(url,options){
 const dir=path.join(cache,'mexico-protein-history-responses');fs.mkdirSync(dir,{recursive:true});const file=path.join(dir,crypto.createHash('sha256').update(url).digest('hex')+'.json');
 let previous;try{previous=JSON.parse(fs.readFileSync(file,'utf8'));}catch(error){if(error.code!=='ENOENT')throw error;}
 const query=new URL(url).searchParams,current=query.get('anio')+'-'+query.get('mes')===new Date().toISOString().slice(0,7);
 if(previous&&Date.now()-Date.parse(previous.retrievedAt)<(current?6*3600000:30*86400000))return previous.html;
 try{const response=await fetch(url,{signal:AbortSignal.timeout(options.timeoutMs),headers:{'User-Agent':'VALLNews-ML-Local/1.0'}});if(!response.ok)throw Error('HTTP '+response.status);const html=Buffer.from(await response.arrayBuffer()).toString('latin1');if(html.length>12*1024*1024||!/<table/i.test(html))throw Error('Sin tabla verificable');atomicWrite(file,{url,retrievedAt:new Date().toISOString(),html});return html;}catch(error){if(previous)return previous.html;throw error;}
}
async function main(){
 if(!process.argv.includes('--review-only')){const release=require('../backend/ml/local-protein-lock').acquireLocalProteinLock(path.join(cache,'.protein-local-improve.lock'));process.once('exit',release);}
 for(const file of ['protein-ml-forecasts.json','protein-ml-training-corpus.json','protein-ml-closed-loop-audit.json']){const target=path.join(folder,file+'.before');if(!fs.existsSync(target))fs.copyFileSync(path.join(cache,file),target);}
 const original=read('protein-ml-training-corpus.json'),old=read('protein-ml-forecasts.json'),candidateFile=path.join(folder,'candidate-corpus.json');
 if(process.argv.includes('--review-only')){console.log(JSON.stringify(updateLocalProteinTracking({artifact:old,force:true}).summary));return;}
 let corpus=fs.existsSync(candidateFile)?JSON.parse(fs.readFileSync(candidateFile,'utf8')):original;
 if(!process.argv.includes('--train-from-corpus')){
  const {fetchMexicoSniimHistory,fetchDgAgriMultiYear,fetchUsdaAmsDaily,fetchFredSeries,refreshToday}=require('./train-protein-ml.cjs');refreshToday();
  console.log('[local] Ampliando SNIIM (48-60 meses, hasta 32 plazas/especie), DG AGRI Europa, USDA AMS y FRED. Sin escrituras a la base compartida.');
  const mexican=await fetchMexicoSniimHistory({monthsBack:48,maxPlazasPerSpecies:32,requestText:cachedSource});
  if(!mexican.length)throw Error('No se recuperaron históricos mexicanos; se conserva el modelo anterior.');
  let european=[];
  try{european=await fetchDgAgriMultiYear();}catch(error){console.warn('[local] DG AGRI no disponible, se conserva catálogo previo:',error.message);}
  let usdaBundle={series:[],spreads:{}};
  try{usdaBundle=await fetchUsdaAmsDaily()||{series:[],spreads:{}};}catch(error){console.warn('[local] USDA AMS no disponible, se conserva catálogo previo:',error.message);}
  const LIVE_REGIONAL_META={
   'CEPEA-181':{species:'pollo',region:'LATAM',country:'Brasil',countryCode:'BR',cadence:'daily',priceBasis:'wholesale'},
   'CEPEA-130':{species:'pollo',region:'LATAM',country:'Brasil',countryCode:'BR',cadence:'daily',priceBasis:'wholesale'},
   'AR-CATTLE-0':{species:'res',region:'LATAM',country:'Argentina',countryCode:'AR',cadence:'daily',priceBasis:'carcass'},
   'AR-CATTLE-1':{species:'res',region:'LATAM',country:'Argentina',countryCode:'AR',cadence:'daily',priceBasis:'carcass'},
   'CL-RETAIL-0':{species:'pollo',region:'LATAM',country:'Chile',countryCode:'CL',cadence:'weekly',priceBasis:'retail'},
   'CL-RETAIL-1':{species:'pollo',region:'LATAM',country:'Chile',countryCode:'CL',cadence:'weekly',priceBasis:'retail'},
   'CL-RETAIL-2':{species:'huevo',region:'LATAM',country:'Chile',countryCode:'CL',cadence:'weekly',priceBasis:'retail'},
   'CL-RETAIL-3':{species:'cerdo',region:'LATAM',country:'Chile',countryCode:'CL',cadence:'weekly',priceBasis:'retail'},
   'CL-RETAIL-4':{species:'res',region:'LATAM',country:'Chile',countryCode:'CL',cadence:'weekly',priceBasis:'retail'},
   'CO-CHICKEN-0':{species:'pollo',region:'LATAM',country:'Colombia',countryCode:'CO',cadence:'weekly',priceBasis:'wholesale'},
   'CO-CHICKEN-1':{species:'pollo',region:'LATAM',country:'Colombia',countryCode:'CO',cadence:'weekly',priceBasis:'wholesale'},
   'PE-AVES-0':{species:'pollo',region:'LATAM',country:'Perú',countryCode:'PE',cadence:'daily',priceBasis:'wholesale'},
   'PE-AVES-1':{species:'pollo',region:'LATAM',country:'Perú',countryCode:'PE',cadence:'daily',priceBasis:'retail'},
   'PE-AVES-2':{species:'huevo',region:'LATAM',country:'Perú',countryCode:'PE',cadence:'daily',priceBasis:'wholesale'},
   'QC-PORK-GLOBAL':{species:'cerdo',region:'GLOBAL',country:'Canadá',countryCode:'CA',cadence:'daily',priceBasis:'carcass'},
   'RNM-31458':{species:'huevo',region:'EU',country:'Francia',countryCode:'FR',cadence:'daily',priceBasis:'wholesale'},
   'RNM-720156':{species:'pollo',region:'EU',country:'Francia',countryCode:'FR',cadence:'weekly',priceBasis:'wholesale'},
   'RNM-1470156':{species:'pollo',region:'EU',country:'Francia',countryCode:'FR',cadence:'weekly',priceBasis:'wholesale'},
  };
  let liveRegionalSeries=[];
  try{
   const {loadProteinPrices}=require('../backend/lib/report-protein-prices');
   const prevBySym=new Map((original.seriesCatalog||[]).map(s=>[s.symbol,s]));
   const previousQuotes=[...prevBySym.values()].filter(s=>LIVE_REGIONAL_META[s.symbol]).map(s=>({ticker:s.symbol,country:s.country,label:s.label,unit:s.unit,cadence:s.cadence,series:s.points||[]}));
   const liveRes=await loadProteinPrices({previous:previousQuotes,timeoutMs:15000});
   const liveList=Array.isArray(liveRes)?liveRes:(liveRes?.quotes||[]);
   for(const q of liveList){
    const meta=LIVE_REGIONAL_META[q.ticker];if(!meta||!Array.isArray(q.series)||!q.series.length)continue;
    const prev=prevBySym.get(q.ticker);
    const byDate=new Map();
    for(const pt of [...(prev?.points||[]),...q.series]){if(pt?.date&&Number.isFinite(pt.value)&&pt.value>0)byDate.set(pt.date,{date:pt.date,value:pt.value});}
    const mergedPoints=[...byDate.values()].sort((a,b)=>a.date.localeCompare(b.date));
    if(mergedPoints.length)liveRegionalSeries.push({symbol:q.ticker,label:q.label||prev?.label||q.ticker,species:meta.species,region:meta.region,country:meta.country,countryCode:meta.countryCode,market:q.market||prev?.market||meta.country,unit:q.unit||prev?.unit||'',currency:q.currency||prev?.currency||'',cadence:meta.cadence,priceBasis:meta.priceBasis,basis:q.basis||prev?.basis||'',source:q.source||prev?.source||'Official Feed',url:q.url||prev?.url||null,points:mergedPoints});
   }
  }catch(error){console.warn('[local] Conectores regionales LATAM/CEPEA/RNM no disponibles, se conserva catálogo previo:',error.message);}
  const updatedExog={...(original.exogenousPools||{}),...(usdaBundle.spreads||{})};
  const fredExogDefs=[['USDMXN','DEXMXUS','2018-01-01'],['DIESEL','GASDESW','2018-01-01'],['NATGAS','DHHNGSP','2018-01-01'],['DXY','DTWEXBGS','2015-01-01'],['US_FOOD_CPI','CUSR0000SAF11','2015-01-01'],['SOYBEANS','PSOYBUSDM','2015-01-01'],['USDBRL','DEXBZUS','2018-01-01']];
  const fredExogSettled=await Promise.allSettled(fredExogDefs.map(async([k,id,minDate])=>[k,await fetchFredSeries(id,{minDate})]));
  let refreshedExogCount=0;
  for(const r of fredExogSettled){if(r.status==='fulfilled'&&r.value[1]?.length>=12){updatedExog[r.value[0]]=r.value[1];refreshedExogCount++;}}
  const usdaSymbols=new Set((usdaBundle.series||[]).map(s=>s.symbol));
  const liveRegionalSymbols=new Set(liveRegionalSeries.map(s=>s.symbol));
  const keepBase=original.seriesCatalog.filter(s=>s.region!=='MX'&&(!european.length||!String(s.symbol||'').startsWith('EU-DGAGRI-'))&&!usdaSymbols.has(s.symbol)&&!liveRegionalSymbols.has(s.symbol));
  corpus={...original,generatedAt:new Date().toISOString(),exogenousPools:updatedExog,seriesCatalog:[...keepBase,...(usdaBundle.series||[]),...liveRegionalSeries,...european,...mexican]};atomicWrite(candidateFile,corpus);
  console.log('[local] '+JSON.stringify({mexicanSeries:mexican.length,europeanDgAgriSeries:european.length,usdaAmsSeries:(usdaBundle.series||[]).length,liveRegionalSeries:liveRegionalSeries.length,refreshedFredExog:refreshedExogCount,totalSeries:corpus.seriesCatalog.length,observations:corpus.seriesCatalog.reduce((sum,s)=>sum+(s.points?.length||0),0),entities:new Set(mexican.map(s=>s.stateCode)).size}));
  if(process.argv.includes('--ingest-only'))return;
 }
 const {buildProteinMLReport}=require('../backend/ml/protein-ml-engine'),now=Date.now();
 console.log('[local] Entrenando candidato calibrado con información pública; correos y escrituras compartidas desactivados.');
 const prospective=require('../backend/ml/local-protein-tracking').reviewLocalProteinForecasts({journal:read('protein-local-journal.json'),artifact:old,seriesCatalog:corpus.seriesCatalog,now}).audit;
 const artifact=buildProteinMLReport({seriesCatalog:corpus.seriesCatalog,exogenousPools:corpus.exogenousPools,closedLoopFeedback:prospective,nlpEvents:old.nlpEvents,now,onProgress:({completed,total,symbol})=>console.log(`[local ML] ${completed+1}/${total} ${symbol}`)});
 artifact.trainingCutoffAt=new Date(now).toISOString();artifact.generatedAt=new Date().toISOString();artifact.localOnly=true;
 const comparisons=artifact.forecasts.flatMap(series=>[...(series.horizons || []),...(series.rejectedHorizons || [])].filter(h=>h.validation?.probabilityCalibration).map(h=>({symbol:series.symbol,code:h.code,eligible:Boolean(h.eligible),...h.validation.probabilityCalibration})));
 atomicWrite(path.join(folder,'calibration-comparison.json'),comparisons);atomicWrite(path.join(folder,'candidate-model.json'),artifact);
 if(!artifact.stats.activeModels)throw Error('El candidato no tiene series publicables; no se activa.');
 const {loadCachedProteinML}=require('../backend/ml/protein-ml-engine');
 const validated=loadCachedProteinML(path.join(folder,'candidate-model.json'));
 if(!validated||validated.stats.activeModels!==artifact.stats.activeModels)throw Error('El candidato no supera la comprobación de vigencia.');
 atomicWrite(path.join(folder,'comparison.json'),{checkedAt:new Date().toISOString(),scope:'Data refresh and historically validated candidate; not a prospective accuracy gain claim.',
  previous:{generatedAt:old.generatedAt,observations:old.stats.totalObservationsIngested,activeNow:loadCachedProteinML()?.stats.activeModels},
  candidate:{generatedAt:artifact.generatedAt,observations:artifact.stats.totalObservationsIngested,activeNow:validated.stats.activeModels,byRegion:validated.summary.byRegion},
  prospective:prospective.summary});
 // Observations may advance, but a model candidate never replaces the active model here.
 atomicWrite(path.join(cache,'protein-ml-training-corpus.json'),corpus);
 const {mlOperationsStore}=require('../backend/ml/ml-operations-store');
 mlOperationsStore.registerCandidate('protein',artifact);
 const audit=updateLocalProteinTracking({artifact:old,seriesCatalog:corpus.seriesCatalog,force:true});
 const summary={localOnly:true,staged:true,version:artifact.version,stats:artifact.stats,mexicoSeries:corpus.seriesCatalog.filter(s=>s.region==='MX').length,localProspective:audit.summary};atomicWrite(path.join(folder,'result.json'),summary);console.log('[local result] '+JSON.stringify(summary));
}
main().catch(error=>{console.error(error.code || error.message);process.exitCode=1;});
