'use strict';
const clamp=p=>Math.min(.98,Math.max(.02,p));
const candidates=[1,.75,.5,.25,0].flatMap(weight=>[{weight,toward:'neutral'},{weight,toward:'prior'}]);
function fitCalibration(rows,asOf){
 const known=rows.filter(row=>row.targetDate<=asOf&&Number.isFinite(row.rawProbabilityUp??row.probabilityUp)&&[0,1].includes(row.actualUp));
 if(known.length<12||!known.some(row=>row.actualUp===0)||!known.some(row=>row.actualUp===1))return {weight:1,toward:'neutral',samples:known.length,trainedThrough:known.at(-1)?.targetDate || null};
 let best={weight:1,toward:'neutral'},score=Infinity;
 for(const candidate of candidates){const loss=known.reduce((sum,row)=>sum+(applyCalibration(row.rawProbabilityUp??row.probabilityUp,row.baselineProbabilityUp,candidate)-row.actualUp)**2,0)/known.length+.01*(1-candidate.weight)**2;
  if(loss<score-1e-12){score=loss;best=candidate;}
 }
 return {...best,samples:known.length,trainedThrough:known.map(row=>row.targetDate).sort().at(-1)};
}
function applyCalibration(probability,prior,fit){const toward=fit.toward==='prior'&&Number.isFinite(prior)?prior:.5;return clamp(fit.weight*probability+(1-fit.weight)*toward);}
function calibrateMetaResult(meta,asOf,prior=.5){
 if(!meta?.available)return meta;
 const raw=meta.evaluationWindows || [],windows=[];
 const gate=(history,cutoff)=>{const known=history.filter(row=>row.targetDate<=cutoff&&row.calibrationSamples>=12);if(known.length<12)return false;const loss=key=>known.reduce((sum,row)=>sum+(row[key]-row.actualUp)**2,0)/known.length;return loss('candidateProbabilityUp')<loss('rawProbabilityUp')*.98;};
 for(const row of raw){const fit=fitCalibration(raw.filter(other=>other.cutoff<row.cutoff),row.cutoff),candidate=applyCalibration(row.probabilityUp,row.baselineProbabilityUp,fit),adopt=gate(windows,row.cutoff);windows.push({...row,rawProbabilityUp:row.probabilityUp,candidateProbabilityUp:candidate,calibrationSamples:fit.samples,probabilityUp:adopt?candidate:row.probabilityUp,calibrationTrainedThrough:fit.trainedThrough});}
 if(!windows.length||windows.some(row=>![0,1].includes(row.actualUp)))return meta;
 const mean=values=>values.reduce((a,b)=>a+b,0)/values.length,round=(v,n=4)=>Number(v.toFixed(n));
 const brier=mean(windows.map(row=>(row.probabilityUp-row.actualUp)**2)),rawBrier=mean(windows.map(row=>(row.rawProbabilityUp-row.actualUp)**2));
 const baseline=mean(windows.map(row=>(row.baselineProbabilityUp-row.actualUp)**2)),fit=fitCalibration(raw,asOf),adopt=gate(windows,asOf),p=adopt?applyCalibration(meta.probUp,prior,fit):meta.probUp;
 return {...meta,probUp:round(p),probUpPct:round(p*100,1),probDownPct:round((1-p)*100,1),directionalAccuracyPct:round(mean(windows.map(row=>Number(Number(row.probabilityUp>=.5)===row.actualUp)))*100,1),brierScore:round(brier),brierSkillPct:baseline>0?round((1-brier/baseline)*100,1):null,neutralBrierSkillPct:round((1-brier/.25)*100,1),evaluationWindows:windows,calibration:{method:'causal_regularized_shrink_v1',...fit,adopted:adopt&&fit.weight<1,selectionProtocol:'at_least_12_closed_candidate_results_and_2pct_brier_gain',rawBrierScore:round(rawBrier),calibratedBrierScore:round(brier),improvementPct:rawBrier>0?round((1-brier/rawBrier)*100,2):null}};
}
module.exports={fitCalibration,applyCalibration,calibrateMetaResult};
