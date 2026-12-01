'use strict';
// Read-only audit: never trains/publishes active artifacts, updates the shared DB or sends mail.
const fs=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto');
const {loadCachedProteinML,getProteinMLContextForQuery}=require('../backend/ml/protein-ml-engine');
const {loadCachedPredictiveShowcase}=require('../backend/ml/predictive-showcase');
const {getReportReasoningContext,getChatReasoningContext}=require('../backend/ai/loopus-knowledge');
const {MODEL_VERSION}=require('../backend/ml/protein-forecast-policy');
const root=path.resolve(__dirname,'..'),folder=path.join(root,'output/ml-audit-20261201');
const read=async file=>JSON.parse(await fs.readFile(path.join(root,'backend/cache',file+'.json'),'utf8'));
async function publishedEuropeanDates(){
 require('../backend/lib/tls-trust').configureSystemTrust();
 const specs=[['pigmeat/prices',{memberStateCodes:'ES,DE,FR,NL,PL',pigClasses:'E'},row=>row.pigClass==='E'],['beef/prices',{memberStateCodes:'DE,FR',productCodes:'AR3'},row=>row.productCode==='AR3'],['poultry/egg/prices',{memberStateCodes:'DE,NL',farmingMethods:'Barn'},row=>row.farmingMethod==='Barn']];
 return Promise.all(specs.map(async([endpoint,params,accept])=>{
  const date=new Date(Date.now()-45*86400000).toISOString().slice(0,10).split('-').reverse().join('/');
  const url='https://api.tech.ec.europa.eu/agrifood/api/'+endpoint+'?'+new URLSearchParams({...params,beginDate:date,endDate:new Date().toISOString().slice(0,10).split('-').reverse().join('/')});
  try{const response=await fetch(url,{signal:AbortSignal.timeout(20000)});if(!response.ok)return {endpoint,status:response.status};const rows=await response.json(),dates={};for(const row of Array.isArray(rows)?rows:[]){if(!accept(row))continue;const match=String(row.endDate || '').match(/^(\d{2})\/(\d{2})\/(\d{4})$/);if(!match)continue;const date=match[3]+'-'+match[2]+'-'+match[1];if(date<=new Date().toISOString().slice(0,10)&&(!dates[row.memberStateCode]||date>dates[row.memberStateCode]))dates[row.memberStateCode]=date;}return {endpoint,status:200,latestPublishedDates:dates,url};}catch{return {endpoint,status:'unavailable'};}
 }));
}
async function databaseSummary(){
 require('dotenv').config({path:path.join(root,'backend/.env'),quiet:true});
 require('dotenv').config({path:path.join(root,'.env.local'),quiet:true});
 require('../backend/lib/tls-trust').configureSystemTrust();
 const url=process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL,key=process.env.SUPABASE_SERVICE_ROLE_KEY;
 if(!url||!key)return {status:'not_configured'};
 const db=require('@supabase/supabase-js').createClient(url,key,{auth:{persistSession:false,autoRefreshToken:false},global:{fetch:(u,options={})=>fetch(u,{...options,signal:AbortSignal.timeout(20000)})}});
 try{
  const runs=await db.from('forecast_runs').select('id,created_at,cutoff_at',{count:'exact'}).eq('model_version',MODEL_VERSION).order('created_at',{ascending:false}).limit(1000);
  if(runs.error)return {status:'query_failed',code:runs.error.code || 'unknown'};
  const ids=(runs.data || []).map(row=>row.id),predictions=[],evaluations=[];
  for(let i=0;i<ids.length;i+=100){const result=await db.from('forecast_predictions').select('id,symbol,interval_code,generated_at,target_at,horizon_code').in('forecast_run_id',ids.slice(i,i+100));if(result.error)return {status:'predictions_query_failed',code:result.error.code || 'unknown'};predictions.push(...result.data);}
  const predictionIds=predictions.map(row=>row.id);
  for(let i=0;i<predictionIds.length;i+=100){const result=await db.from('forecast_evaluations').select('prediction_id,evaluated_observation_at,created_at').in('prediction_id',predictionIds.slice(i,i+100));if(result.error)return {status:'evaluations_query_failed',code:result.error.code || 'unknown'};evaluations.push(...result.data);}
  const evaluated=new Set(evaluations.map(row=>row.prediction_id)),today=new Date().toISOString().slice(0,10),due=predictions.filter(row=>row.target_at<=today&&!evaluated.has(row.id));
  const markets=new Map();for(const pred of due){const groupKey=pred.symbol+'|'+pred.interval_code;if(!markets.has(groupKey))markets.set(groupKey,[]);markets.get(groupKey).push(pred);}
  const observedCoverage=await Promise.all([...markets.values()].slice(0,30).map(async rows=>{
   const first=rows[0],target=rows.map(row=>row.target_at).sort()[0];
   const observed=await db.from('forecast_observations').select('value,observed_at').eq('symbol',first.symbol).eq('interval_code',first.interval_code).gte('observed_at',target).lte('observed_at',today).order('observed_at',{ascending:false}).limit(1).maybeSingle();
   const last=observed.data,usable=!observed.error&&Number.isFinite(Number(last?.value))&&Number(last?.value)>0;
   return {symbol:first.symbol,due:rows.length,readyForEvaluation:usable?rows.filter(row=>row.target_at<=last.observed_at).length:0,latestObservedAfterTarget:usable?last.observed_at:null,sourceCheck:observed.error?'failed':'checked'};
  }));
  return {status:'connected_read_only',modelVersion:MODEL_VERSION,totalRuns:runs.count,inspectedRuns:ids.length,predictions:predictions.length,evaluations:evaluations.length,unevaluatedDue:due.length,observedCoverage,prospectiveIssuedBeforeTarget:predictions.filter(row=>Date.parse(row.generated_at)<Date.parse(row.target_at)).length,earliestPendingTarget:due.map(row=>row.target_at).sort()[0] || null,latestRunAt:runs.data?.[0]?.created_at || null,scope:'Current-version global market models only; no private user data selected.'};
 }catch{return {status:'unavailable'};}
}
async function main(){
 await fs.mkdir(folder,{recursive:true});
 const raw=await read('protein-ml-forecasts'),protein=loadCachedProteinML(),audit=await read('protein-ml-closed-loop-audit'),showcaseRaw=await read('ml-predictions-showcase'),showcase=loadCachedPredictiveShowcase(),corpus=await read('protein-ml-training-corpus');
 const active=(protein?.forecasts || []).filter(row=>row.available),horizons=active.flatMap(row=>row.horizons.map(h=>({symbol:row.symbol,species:row.species,country:row.country,market:row.market,unit:row.unit,cutoff:row.lastDate,horizon:h.code,targetDate:h.targetDate,validation:h.validation})));
 const numericErrors=horizons.filter(h=>!(h.validation.maeImprovementPct>0&&h.validation.brierSkillPct>0&&h.validation.walkForwardDirectionalAccuracyPct>h.validation.baselineAccuracyPct+1));
 const queries=['Predice huevo en Puebla para una semana','Predice huevo en Veracruz para una semana','Predice pollo en Polonia para una semana','Predice pollo en Polonia para tres meses','Predice res en Brasil para una semana'];
 const contextChecks=queries.map(query=>{const text=getProteinMLContextForQuery(query);return {query,hasForecast:/->.*objetivo/.test(text),coverageGap:text.includes('No hay pronósticos validados'),length:text.length,sha256:crypto.createHash('sha256').update(text).digest('hex')};});
 const message='Predice el huevo en Puebla para una semana';
 const reportGuide=getReportReasoningContext({area:'Mercados',key:'proteins',depth:'detailed'}),chatGuide=getChatReasoningContext({message,plan:require('../backend/ai/query-planner').planQuery({message})});
 const result={checkedAt:new Date().toISOString(),scope:'Local read-only audit. Historical scores are not prospective performance.',protein:{version:protein?.version,generatedAt:raw.generatedAt,trainingCutoffAt:raw.trainingCutoffAt,sourceSeries:protein?.forecasts?.length,activeSeries:active.length,abstainedSeries:protein?.stats?.abstainedSeries,abstentionDiagnostics:protein?.stats?.abstentionDiagnostics,publishedHorizons:horizons.length,totalObservations:raw.stats.totalObservationsIngested,historicalDirectionalAccuracyPct:raw.stats.avgWalkForwardDirectionalAccuracyPct,historicalMeanMaeImprovementPct:raw.stats.avgMaeImprovementPct,invalidPublicationMetrics:numericErrors.length,probabilityHorizonsNotBeatingConstantHalf:horizons.filter(h=>h.validation.brierScore>=.25).map(h=>({symbol:h.symbol,horizon:h.horizon,brier:h.validation.brierScore})),smallDirectionalSamples:horizons.filter(h=>h.validation.evalWindows<30).map(h=>({symbol:h.symbol,horizon:h.horizon,windows:h.validation.evalWindows})),corpusSeries:corpus.seriesCatalog.length,exogenousSeries:Object.keys(corpus.exogenousPools).length,horizons},prospective:{generatedAt:audit.generatedAt,...audit.summary},general:{generatedAt:showcaseRaw.generatedAt,rawEligible:showcaseRaw.summary.eligibleModelsCount,currentEligible:showcase?.summary?.eligibleModelsCount,expiredOrInvalidTargets:showcase?.assets.flatMap(a=>a.horizons.filter(h=>h.historicallyEligible&&!h.eligible).map(h=>({symbol:a.symbol,horizon:h.horizon,target:h.targetDate,reasons:h.publicationReasons})))},integration:{contextChecks,chatReceivesProteinGuide:chatGuide.includes('VALL-PROTEÍNAS'),reportsReceiveProteinGuide:reportGuide.includes('VALL-PROTEÍNAS'),reportGuideLength:reportGuide.length}};
 if(process.argv.includes('--monthly')){
  const {dataPoints}=require('./train-forecast-local.cjs'),{trainTemporalModel}=require('../backend/ml/temporal-training'),cache=await read('commodity-cache');
  result.monthlyHistorical=[];
  for(const [symbol,entry]of Object.entries(cache)){
   const data=entry.data;if(!Array.isArray(data?.data)||!data.unit)continue;
   const cleaned=dataPoints(data.data,Date.now());
   for(const horizon of [1,3,6]){const model=trainTemporalModel(cleaned.points,{horizon,now:Date.now()});result.monthlyHistorical.push({symbol,unit:data.unit,horizon,observations:cleaned.points.length,cutoff:cleaned.points.at(-1)?.date,eligible:model.eligible,reason:model.reason,evaluation:model.evaluation});}
   console.log('[monthly] '+symbol+' validated locally; no model published.');
  }
 }
 if(process.argv.includes('--database'))result.database=await databaseSummary();
 if(process.argv.includes('--sources'))result.sourcePublicationCheck=await publishedEuropeanDates();
 await fs.writeFile(path.join(folder,'audit.json'),JSON.stringify(result,null,2));
 console.log(JSON.stringify({file:path.join(folder,'audit.json'),protein:{active:active.length,total:protein?.forecasts.length,horizons:horizons.length,invalidMetrics:numericErrors.length},prospectiveEvaluated:result.prospective.totalEvaluated,general:result.general,database:result.database,monthlyAccepted:result.monthlyHistorical?.filter(row=>row.eligible).length,monthlyEvaluated:result.monthlyHistorical?.length}));
}
if(require.main===module)main().catch(error=>{console.error(error.code || error.message);process.exitCode=1;});
module.exports={databaseSummary};
