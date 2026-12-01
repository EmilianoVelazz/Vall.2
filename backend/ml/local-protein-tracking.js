'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {validatedPriceSeries}=require('./validated-series');
const hash=value=>crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const identity=series=>hash([series.species,series.countryCode||series.country,series.market,series.category||series.basis,series.priceBasis,series.unit,series.cadence,series.source]);
const mean=values=>values.length?values.reduce((a,b)=>a+b,0)/values.length:null;
const round=value=>Number.isFinite(value)?Number(value.toFixed(3)):null;
function summarize(records){
 const directional=records.filter(r=>r.directionalHit!=null),pairs=records.filter(r=>r.lastValue>0),base=mean(pairs.map(r=>Math.abs(r.lastValue-r.actualValue)/r.actualValue)),error=mean(pairs.map(r=>Math.abs(r.predictedValue-r.actualValue)/r.actualValue));
 const covered=records.filter(r=>r.intervalCovered!=null);
 return {evaluations:records.length,directionalEvaluations:directional.length,directionalHitRatePct:directional.length?round(mean(directional.map(r=>r.directionalHit))*100):null,avgMapePct:records.length?round(mean(records.map(r=>r.percentageError))):null,avgBrierScore:round(mean(directional.map(r=>(r.probabilityUp-r.actualUp)**2))),baselineImprovementPct:base>0?round((1-error/base)*100):null,conformal80CoveragePct:covered.length?round(mean(covered.map(r=>Number(r.intervalCovered)))*100):null};
}
function reviewLocalProteinForecasts({journal={schemaVersion:1,predictions:[],evaluations:[]},artifact,seriesCatalog=[],now=Date.now()}={}){
 const result=structuredClone(journal),seen=new Set(result.predictions.map(r=>r.id)),today=new Date(now).toISOString().slice(0,10),issued=Date.parse(artifact?.generatedAt);
 const variant=artifact?.forecasts?.some(s=>(s.horizons || []).some(h=>h.validation?.probabilityCalibration?.selectionProtocol))?'causal_calibration_gated_12_2pct':'uncalibrated_or_legacy';
 const series=new Map(seriesCatalog.map(s=>[s.symbol,s]));
 for(const forecast of artifact?.forecasts || [])for(const h of forecast.horizons || []){
  const source=series.get(forecast.symbol);if(!source||!h.eligible||!(issued<=now&&now<Date.parse(h.targetDate))||!Number.isFinite(h.projectedValue)||h.projectedValue<=0)continue;
  const id=hash([artifact.version,variant,forecast.symbol,h.code,h.targetDate,artifact.generatedAt]);if(seen.has(id))continue;seen.add(id);
  result.predictions.push({id,variant,modelVersion:artifact.version,symbol:forecast.symbol,species:forecast.species,region:forecast.region,identity:identity(source),unit:forecast.unit,cadence:source.cadence,horizonCode:h.code,generatedAt:artifact.generatedAt,firstSeenAt:new Date(now).toISOString(),targetAt:h.targetDate,predictedValue:h.projectedValue,lastValue:forecast.lastValue,probabilityUp:h.probUpPct/100,lower:h.low80,upper:h.high80});
 }
 const evaluated=new Set(result.evaluations.map(r=>r.id));let awaiting=0,future=0,revised=0;
 for(const pred of result.predictions){
  if(evaluated.has(pred.id)||pred.modelVersion!==artifact?.version||pred.variant!==variant)continue;
  if(pred.targetAt>today){future++;continue;}
  const source=series.get(pred.symbol);if(!source||identity(source)!==pred.identity){awaiting++;continue;}
  const points=validatedPriceSeries(source.points,now),maxLag=pred.cadence==='daily'?3:pred.cadence==='weekly'?0:31;
  const actual=points.find(point=>point.date>=pred.targetAt&&(Date.parse(point.date)-Date.parse(pred.targetAt))/86400000<=maxLag&&(pred.cadence!=='monthly'||point.date.slice(0,7)===pred.targetAt.slice(0,7)));
  if(!actual){awaiting++;continue;}
  if(Math.max(Date.parse(pred.generatedAt),Date.parse(pred.firstSeenAt))>=Date.parse(pred.targetAt)){revised++;continue;}
  const change=(actual.value-pred.lastValue)/pred.lastValue,flat=Math.abs(change)<.0005,actualUp=Number(change>0);
  result.evaluations.push({...pred,actualValue:actual.value,evaluatedAt:actual.date,evaluatedOn:new Date(now).toISOString(),actualUp,flatActual:flat,directionalHit:flat?null:Number(Number(pred.probabilityUp>=.5)===actualUp),percentageError:Math.abs(pred.predictedValue-actual.value)/actual.value*100,intervalCovered:Number.isFinite(pred.lower)&&Number.isFinite(pred.upper)?actual.value>=pred.lower&&actual.value<=pred.upper:null});evaluated.add(pred.id);
 }
 const changed=result.evaluations.filter(r=>r.modelVersion===artifact?.version&&r.variant===variant&&(series.get(r.symbol)?.points?.some(point=>point.date===r.evaluatedAt&&point.value!==r.actualValue)||series.get(r.symbol)?.revisions?.some(point=>point.date===r.evaluatedAt)));
 const changedIds=new Set(changed.map(r=>r.id));
 const unique=new Map();for(const record of result.evaluations.filter(r=>r.modelVersion===artifact?.version&&r.variant===variant&&!changedIds.has(r.id)).sort((a,b)=>a.generatedAt.localeCompare(b.generatedAt))){const key=[record.symbol,record.horizonCode,record.targetAt,record.identity].join('|');if(!unique.has(key))unique.set(key,record);}
 const current=[...unique.values()],by=field=>Object.fromEntries([...new Set(current.map(r=>r[field]))].map(key=>[key,summarize(current.filter(r=>r[field]===key))]));
 const audit={localOnly:true,origin:'local_prospective_journal',generatedAt:new Date(now).toISOString(),summary:{...summarize(current),totalEvaluated:current.length,modelVersion:artifact?.version,variant,evaluationScope:'prospective_current_model_only',awaitingObservation:awaiting,futureTargets:future,invalidProspectiveRecords:revised,revisedObservations:changed.length,trackedPredictions:result.predictions.filter(r=>r.modelVersion===artifact?.version&&r.variant===variant).length},bySpecies:by('species'),byRegion:by('region'),byHorizon:by('horizonCode'),feedbackBySymbol:by('symbol'),recentEvaluations:current.slice(-25).reverse()};
 return {journal:result,audit};
}
function atomicWrite(file,data){fs.mkdirSync(path.dirname(file),{recursive:true});const tmp=file+'.'+crypto.randomUUID()+'.tmp';try{fs.writeFileSync(tmp,JSON.stringify(data),{flag:'wx',mode:0o600});fs.renameSync(tmp,file);}finally{try{fs.unlinkSync(tmp);}catch{/* no temporary file remains */}}}
let cached=null,lastReview=0;
function updateLocalProteinTracking({artifact,seriesCatalog,now=Date.now(),force=false}={}){
 if(process.env.PROTEIN_ML_LOCAL_ONLY!=='true')throw Error('El seguimiento requiere el modo ML local.');
 if(!force&&cached&&now-lastReview<60000)return cached;
 const folder=path.resolve(__dirname,'../cache'),file=path.join(folder,'protein-local-journal.json');let journal;
 try{journal=JSON.parse(fs.readFileSync(file,'utf8'));}catch(error){if(error.code!=='ENOENT')throw error;}
 if(!seriesCatalog)seriesCatalog=JSON.parse(fs.readFileSync(path.join(folder,'protein-ml-training-corpus.json'),'utf8')).seriesCatalog;
 const release=require('./local-protein-lock').acquireLocalProteinLock(file+'.lock');
 try{try{journal=JSON.parse(fs.readFileSync(file,'utf8'));}catch(error){if(error.code!=='ENOENT')throw error;}
 const reviewed=reviewLocalProteinForecasts({journal,artifact,seriesCatalog,now});atomicWrite(file,reviewed.journal);atomicWrite(path.join(folder,'protein-ml-closed-loop-audit.json'),reviewed.audit);cached=reviewed.audit;lastReview=now;return cached;}finally{release();}
}
module.exports={reviewLocalProteinForecasts,updateLocalProteinTracking,atomicWrite};
