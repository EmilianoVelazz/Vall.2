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
  const {fetchMexicoSniimHistory,fetchDgAgriMultiYear,refreshToday}=require('./train-protein-ml.cjs');refreshToday();
  console.log('[local] Ampliando SNIIM (36 meses) y DG AGRI Europa (cerdo, res, pollo, huevo). No hay conexión de escritura a la base compartida.');
  const mexican=await fetchMexicoSniimHistory({monthsBack:36,maxPlazasPerSpecies:24,requestText:cachedSource});
  if(!mexican.length)throw Error('No se recuperaron históricos mexicanos; se conserva el modelo anterior.');
  let european=[];
  try{european=await fetchDgAgriMultiYear();}catch(error){console.warn('[local] DG AGRI no disponible, se conserva catálogo previo:',error.message);}
  const keepBase=original.seriesCatalog.filter(s=>s.region!=='MX'&&(!european.length||!String(s.symbol||'').startsWith('EU-DGAGRI-')));
  corpus={...original,generatedAt:new Date().toISOString(),seriesCatalog:[...keepBase,...european,...mexican]};atomicWrite(candidateFile,corpus);
  console.log('[local] '+JSON.stringify({mexicanSeries:mexican.length,europeanDgAgriSeries:european.length,observations:mexican.reduce((sum,s)=>sum+s.points.length,0),entities:new Set(mexican.map(s=>s.stateCode)).size}));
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
