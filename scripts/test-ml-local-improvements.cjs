'use strict';
const assert=require('node:assert/strict');
const {fitCalibration,calibrateMetaResult}=require('../backend/ml/probability-calibration');
const {reviewLocalProteinForecasts}=require('../backend/ml/local-protein-tracking');
{
 const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{acquireLocalProteinLock}=require('../backend/ml/local-protein-lock');
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'vall-local-ml-lock-')),file=path.join(directory,'test.lock');
 try{const release=acquireLocalProteinLock(file);try{assert.throws(()=>acquireLocalProteinLock(file),error=>error.code==='ML_LOCAL_BUSY');}finally{release();}const next=acquireLocalProteinLock(file);next();}finally{fs.rmdirSync(directory);}
}
assert.equal(require('../backend/services/mexico-price-scope').stateFromMarket('Edo. Méx. : Tlalnepantla').code,'MEX');
const date=index=>new Date(Date.UTC(2026,0,index+1)).toISOString().slice(0,10);
const rows=Array.from({length:60},(_,i)=>({cutoff:date(i*2),targetDate:date(i*2+1),probabilityUp:.95,baselineProbabilityUp:.5,actualUp:i%2}));
const calibrated=calibrateMetaResult({available:true,probUp:.95,evaluationWindows:rows},date(130),.5);
assert(calibrated.calibration.calibratedBrierScore<calibrated.calibration.rawBrierScore);
assert(calibrated.probUp<.95&&calibrated.probUp>=.5);
for(const row of calibrated.evaluationWindows)assert(!row.calibrationTrainedThrough||row.calibrationTrainedThrough<=row.cutoff);
const cutoff=rows[20].cutoff,changed=rows.map(row=>row.targetDate>cutoff?{...row,actualUp:1-row.actualUp}:row);
const mutation=calibrateMetaResult({available:true,probUp:.95,evaluationWindows:changed},date(130),.5);
assert.equal(mutation.evaluationWindows[20].probabilityUp,calibrated.evaluationWindows[20].probabilityUp,'Los resultados futuros no alteran la calibración pasada');
assert.equal(fitCalibration(rows.slice(0,5),date(50)).weight,1,'Una muestra corta conserva el modelo original');
const series={symbol:'LOCAL-MX',species:'huevo',region:'MX',countryCode:'MX',market:'Plaza sintética Puebla',category:'Huevo blanco mayoreo',priceBasis:'wholesale',unit:'MXN/kg',cadence:'weekly',source:'Fuente de prueba',points:[{date:'2026-01-01',value:100}]};
const artifact={version:'SYNTHETIC-V8',generatedAt:'2026-01-02T12:00:00Z',forecasts:[{...series,lastValue:100,horizons:[{code:'1w',targetDate:'2026-01-09',eligible:true,projectedValue:105,probUpPct:60,low80:95,high80:115}]}]};
const initial=reviewLocalProteinForecasts({artifact,seriesCatalog:[series],now:Date.parse('2026-01-02T13:00:00Z')});
assert.equal(initial.audit.summary.trackedPredictions,1);assert.equal(initial.audit.summary.futureTargets,1);assert.equal(initial.audit.summary.directionalHitRatePct,null);
assert.equal(initial.audit.evaluationCoverage.totalDue,0,'Objetivos futuros no deben entrar en cobertura vencida');
const due=reviewLocalProteinForecasts({journal:initial.journal,artifact,seriesCatalog:[series],now:Date.parse('2026-01-10')});assert.equal(due.audit.summary.awaitingObservation,1);assert.equal(due.audit.summary.totalEvaluated,0);
assert.equal(due.audit.evaluationCoverage.totalDue,1);assert.equal(due.audit.evaluationCoverage.pending,1);
assert.equal(due.audit.evaluationCoverage.awaitingObservation,1);assert.equal(due.audit.evaluationCoverage.bySpecies.huevo.pending,1);
const observed={...series,points:[...series.points,{date:'2026-01-09',value:110},{date:'2026-01-15',value:999}]};
const evaluated=reviewLocalProteinForecasts({journal:due.journal,artifact,seriesCatalog:[observed],now:Date.parse('2026-01-10')});assert.equal(evaluated.audit.summary.totalEvaluated,1);assert.equal(evaluated.audit.recentEvaluations[0].actualValue,110);
assert.equal(evaluated.audit.evaluationCoverage.evaluated,1);assert.equal(evaluated.audit.evaluationCoverage.pending,0);
assert.equal(evaluated.audit.summary.baselineImprovementPct,50);
const unitMismatch=reviewLocalProteinForecasts({journal:initial.journal,artifact,seriesCatalog:[{...observed,unit:'USD/kg'}],now:Date.parse('2026-01-10')});assert.equal(unitMismatch.audit.summary.totalEvaluated,0);
const wrongWeek=reviewLocalProteinForecasts({journal:initial.journal,artifact,seriesCatalog:[{...observed,points:[{date:'2026-01-16',value:110}]}],now:Date.parse('2026-01-17')});assert.equal(wrongWeek.audit.summary.totalEvaluated,0,'El precio de otra semana no valida el objetivo que falta');
const late=reviewLocalProteinForecasts({artifact,seriesCatalog:[observed],now:Date.parse('2026-01-10')});assert.equal(late.journal.predictions.length,0,'No reconstruir un pronóstico vencido como si fuera prospectivo');
const revision=reviewLocalProteinForecasts({journal:evaluated.journal,artifact,seriesCatalog:[{...observed,points:[{date:'2026-01-09',value:120}]}],now:Date.parse('2026-01-11')});
assert.equal(revision.audit.summary.totalEvaluated,0);assert.equal(revision.audit.summary.revisedObservations,1);assert.equal(revision.journal.evaluations[0].actualValue,110,'La evaluación original se conserva inmutable');
const again=reviewLocalProteinForecasts({journal:evaluated.journal,artifact,seriesCatalog:[observed],now:Date.parse('2026-01-10')});assert.equal(again.journal.evaluations.length,1);
const sniimSeries={...series,symbol:'MX-SNIIM-CERDO-JAL-12345678',species:'cerdo',category:'Canal de cerdo · Suprema',
 countryCode:'MX',stateCode:'JAL',currency:'MXN',priceBasis:'carcass',source:'SNIIM · Secretaría de Economía México',
 url:'https://www.economia-sniim.gob.mx/SNIIM-Pecuarios-Nacionales/e_Can.asp',cadence:'daily'};
const sniimArtifact={...artifact,forecasts:[{...sniimSeries,lastValue:100,horizons:[{code:'1w',targetDate:'2026-01-09',
 eligible:true,projectedValue:105,probUpPct:60,low80:95,high80:115}]}]};
const sniimIssued=reviewLocalProteinForecasts({artifact:sniimArtifact,seriesCatalog:[{...sniimSeries,points:[{date:'2026-01-01',value:100}]}],
 now:Date.parse('2026-01-02T13:00:00Z')});
const sniimLate=reviewLocalProteinForecasts({journal:sniimIssued.journal,artifact:sniimArtifact,seriesCatalog:[{...sniimSeries,
 points:[{date:'2026-01-01',value:100},{date:'2026-01-10',value:110}]}],now:Date.parse('2026-01-10')});
assert.equal(sniimLate.audit.summary.totalEvaluated,0,'SNIIM no usa la cotización del día siguiente como resultado');
assert.equal(sniimLate.audit.summary.awaitingExactTarget,1);
assert.equal(sniimLate.audit.summary.awaitingExactTargetBySpecies.cerdo,1);
assert.equal(sniimLate.audit.evaluationCoverage.bySpecies.cerdo.awaitingObservation,1);
const sniimExact=reviewLocalProteinForecasts({journal:sniimIssued.journal,artifact:sniimArtifact,seriesCatalog:[{...sniimSeries,
 points:[{date:'2026-01-01',value:100},{date:'2026-01-09',value:108}]}],now:Date.parse('2026-01-10')});
assert.equal(sniimExact.audit.summary.totalEvaluated,1,'SNIIM se evalúa cuando hay dato exacto para el objetivo');
assert.equal(sniimExact.audit.recentEvaluations[0].actualValue,108);
assert.equal(sniimExact.audit.evaluationCoverage.evaluated,1);
const rangeProxy=reviewLocalProteinForecasts({journal:sniimIssued.journal,artifact:sniimArtifact,seriesCatalog:[{
 ...sniimSeries,priceType:'reported_range',points:[{date:'2026-01-01',value:100},{date:'2026-01-09',value:108}],
}],now:Date.parse('2026-01-10')});
assert.equal(rangeProxy.audit.summary.totalEvaluated,0,'El centro de un rango SNIIM no es un resultado puntual observado');
assert.equal(rangeProxy.audit.evaluationCoverage.awaitingObservation,1);
const rangeWithOldExactEvaluation=reviewLocalProteinForecasts({journal:sniimExact.journal,artifact:sniimArtifact,seriesCatalog:[{
 ...sniimSeries,priceType:'reported_range',points:[{date:'2026-01-01',value:100},{date:'2026-01-09',value:108}],
}],now:Date.parse('2026-01-10')});
assert.equal(rangeWithOldExactEvaluation.audit.summary.totalEvaluated,0,'Una evaluación histórica del punto medio no se considera observación exacta');
assert.equal(rangeWithOldExactEvaluation.audit.evaluationCoverage.awaitingObservation,1);
const oldNextDayEvaluation={...sniimIssued.journal.predictions[0],actualValue:110,evaluatedAt:'2026-01-10',
 evaluatedOn:'2026-01-10T00:00:00.000Z',actualUp:1,flatActual:false,directionalHit:1,percentageError:4.545,
 intervalCovered:true};
const repairedSniim=reviewLocalProteinForecasts({journal:{...sniimIssued.journal,evaluations:[oldNextDayEvaluation]},
 artifact:sniimArtifact,seriesCatalog:[{...sniimSeries,points:[{date:'2026-01-01',value:100},
 {date:'2026-01-09',value:108},{date:'2026-01-10',value:110}]}],now:Date.parse('2026-01-10')});
assert.equal(repairedSniim.audit.summary.totalEvaluated,1,'La evaluación SNIIM anterior con fecha desplazada sale de las métricas');
assert.equal(repairedSniim.audit.recentEvaluations[0].actualValue,108,'Se conserva el valor correspondiente al objetivo exacto');
assert.equal(repairedSniim.journal.evaluations.length,2,'El registro histórico anterior se conserva inmutable');
const nonSniimLate=reviewLocalProteinForecasts({journal:initial.journal,artifact,seriesCatalog:[{...series,
 points:[...series.points,{date:'2026-01-10',value:110}]}],now:Date.parse('2026-01-10')});
assert.equal(nonSniimLate.audit.summary.totalEvaluated,1,'Se conserva la tolerancia existente para otras fuentes');
const secondArtifact={...artifact,generatedAt:'2026-01-03T12:00:00Z'};
const second=reviewLocalProteinForecasts({journal:initial.journal,artifact:secondArtifact,seriesCatalog:[series],now:Date.parse('2026-01-03T13:00:00Z')});
const double=reviewLocalProteinForecasts({journal:second.journal,artifact:secondArtifact,seriesCatalog:[observed],now:Date.parse('2026-01-10')});assert.equal(double.audit.summary.totalEvaluated,1,'Un objetivo se cuenta una vez aunque se emita en dos cortes');
process.env.PROTEIN_ML_LOCAL_ONLY='true';
require('../backend/ml/protein-ml-closed-loop').evaluateDueProteinPredictions().then(result=>assert.equal(result.status,'disabled','El ciclo local no abre la base compartida')).catch(error=>{console.error(error);process.exitCode=1;});
console.log('Calibración causal, comparación 50/50, seguimiento local, identidad/unidades, ausencia de anticipación, revisiones e idempotencia: OK.');
(async()=>{
 const {fetchMexicoSniimHistory,refreshToday}=require('./train-protein-ml.cjs');refreshToday(Date.parse('2026-12-01'));
 const markets=['AGS: Rastro A','AGS: Rastro B','Edo. Méx. : Atizapán'];
 const html=places=>'<table>'+places.map(m=>'<tr><td>'+m+'</td></tr>'+Array.from({length:23},(_,i)=>'<tr><td>'+String(i+1).padStart(2,'0')+'/11/2026</td><td>Supremo</td><td>65</td><td>70</td><td>80</td><td>-</td><td>-</td></tr>').join('')).join('')+'</table>';
 const request=places=>async url=>url.includes('Var=Por')?html(places):'<table></table>';
 const all=await fetchMexicoSniimHistory({monthsBack:1,maxPlazasPerSpecies:24,requestText:request(markets)}),reverse=await fetchMexicoSniimHistory({monthsBack:1,maxPlazasPerSpecies:24,requestText:request([...markets].reverse())});
 assert.equal(all.length,3);for(const source of all)assert.equal(reverse.find(item=>item.market===source.market).symbol,source.symbol,'Reordenar plazas no cambia la identidad histórica');
 const balanced=await fetchMexicoSniimHistory({monthsBack:1,maxPlazasPerSpecies:2,requestText:request(markets)});assert.deepEqual(balanced.map(s=>s.stateCode).sort(),['AGS','MEX']);
 assert(all.every(s=>s.category==='Canal de cerdo · Supremo'&&s.unit==='MXN/kg'&&s.points.length===23));
 const weekly=await fetchMexicoSniimHistory({monthsBack:1,maxPlazasPerSpecies:24,minObservations:1,requestText:async url=>url.includes('e_Hue.asp')?'<table><tr><td>PUE: Central de Puebla</td></tr><tr><td>25/11/2026</td><td>Huevo blanco</td><td>Mayoreo</td><td>35</td><td>36</td><td>35.5</td></tr></table>':'<table></table>'});
 assert.equal(weekly.length,1);assert.equal(weekly[0].points.length,1,'El observador acepta una publicación nueva sin exigir historia para reentrenar');assert.equal(weekly[0].stateCode,'PUE');
 console.log('Históricos: identidad estable, presentación exacta y selección de entidades independientes: OK.');
})().catch(error=>{console.error(error);process.exitCode=1;});
