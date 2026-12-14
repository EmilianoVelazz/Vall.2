'use strict';
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const {createRequire} = require('node:module');
const {PROTEIN_ML_VERSION} = require('../backend/ml/protein-ml-engine');
const {physicalSeriesKey,priceIdentity} = require('../backend/ml/forecast-journal');
const file = path.resolve(__dirname, '../backend/ml/protein-ml-closed-loop.js');
const realRequire = createRequire(file), moduleBox = {exports: {}};
let cached;
vm.runInNewContext(fs.readFileSync(file, 'utf8'), {module: moduleBox, __dirname: path.dirname(file), console,
    process: {env: {}}, Buffer, setTimeout, clearTimeout,
    require(name) {
        if (name === 'node:fs') return {mkdirSync() {}, writeFileSync(_file, data) {cached = JSON.parse(data);}};
        if (name === '../lib/atomic-json') return {writeJsonAtomicSync(_file, data) {cached = JSON.parse(JSON.stringify(data));}};
        if (name === 'dotenv') return {config() {}};
        if (name === '../lib/tls-trust') return {configureSystemTrust() {}};
        if (name === './protein-ml-engine') return {PROTEIN_ML_VERSION};
        return realRequire(name);
    },
});
const good = {id: 'evaluation', actual_value: 110, percentage_error: 4, interval_covered: true,
    evaluated_observation_at: '2026-10-10', created_at: '2026-10-11T00:00:00Z',
    forecast_predictions: {symbol: 'MX-VERIFIED', interval_code: '1wk', horizon_code: '1w',
        generated_at: '2026-10-01T12:00:00Z', target_at: '2026-10-10', predicted_value: 105,
        probability_up: .6, evidence: {lastValue: 100}, forecast_runs: {model_version: PROTEIN_ML_VERSION,
            created_at: '2026-10-01T12:00:00Z', parameters: {species: 'cerdo', region: 'MX', variant: 'causal_calibration_gated_12_2pct'}}}};
const clone = () => JSON.parse(JSON.stringify(good));
const old = clone(); old.forecast_predictions.forecast_runs.model_version = 'marranas-ml-v6.0';
const audit = clone(); audit.forecast_predictions.forecast_runs.model_version += ':audit';
const late = clone(); late.forecast_predictions.forecast_runs.created_at = '2026-10-11';
const unknown = clone(); delete unknown.forecast_predictions.generated_at;
const undatedActual = clone(); delete undatedActual.evaluated_observation_at;
const prematureActual = clone(); prematureActual.evaluated_observation_at = '2026-10-09';
const prematureEvaluation = clone(); prematureEvaluation.created_at = '2026-10-09';
const rangeProxy=clone();rangeProxy.forecast_predictions.symbol='MX-SNIIM-CERDO-JAL-12345678';
const rows = [old, audit, late, unknown, undatedActual, prematureActual, prematureEvaluation, rangeProxy, good];
const query = {select() {return this;}, or() {return this;}, order() {return this;}, async limit() {return {data: rows, error: null};}};
async function main() {
    const coverageSnapshot={generatedAt:'2026-10-12T00:00:00.000Z',totalDue:2,evaluated:1,pending:1,awaitingObservation:1,bySpecies:{cerdo:{totalDue:2,evaluated:1,pending:1,awaitingObservation:1}},byHorizon:{}};
    const result = await moduleBox.exports.buildClosedLoopAuditAndFeedback({supabase: {from() {return query;}}, now: Date.parse('2026-10-12'),evaluationCoverage:coverageSnapshot});
    assert.equal(result.summary.totalEvaluated, 1);
    assert.equal(result.summary.excludedUnverified, 8);
    assert.equal(result.summary.evaluationScope, 'prospective_current_model_only');
    assert.equal(result.feedbackBySymbol['MX-VERIFIED'].evaluations, 1);
    assert.equal(result.summary.baselineImprovementPct,50,'El error porcentual del pronóstico reduce a la mitad la referencia inmóvil en este caso sintético');
    assert.equal(result.byHorizon['1w'].evaluations,1);
    assert.equal(result.recentEvaluations[0].generatedAt,good.forecast_predictions.generated_at);
    assert.equal(cached.summary.totalEvaluated, 1);
    assert.deepEqual(result.evaluationCoverage,coverageSnapshot);
    assert.deepEqual(cached.evaluationCoverage,coverageSnapshot);
    const invalid=clone();invalid.actual_value=0;
    const scaled=clone();scaled.forecast_predictions.symbol='SCALED';scaled.actual_value*=1000;scaled.forecast_predictions.predicted_value*=1000;scaled.forecast_predictions.evidence.lastValue*=1000;
    scaled.interval_covered=null;
    rows.splice(0,rows.length,invalid,good,scaled);
    const mixed=await moduleBox.exports.buildClosedLoopAuditAndFeedback({supabase:{from(){return query;}},now:Date.parse('2026-10-12')});
    assert.equal(mixed.summary.totalEvaluated,2,'Un registro inválido no debe ocultar el válido de la misma ventana');
    assert.equal(mixed.summary.baselineImprovementPct,50,'Cambiar moneda o escala no debe alterar la mejora porcentual');
    assert.equal(mixed.summary.conformal80CoveragePct,100,'Una cobertura desconocida no cuenta como fallo');
    const unknownCoverage=clone();unknownCoverage.interval_covered=null;unknownCoverage.forecast_predictions.symbol='UNKNOWN';
    rows.splice(0,rows.length,unknownCoverage,scaled);
    const withoutCoverage=await moduleBox.exports.buildClosedLoopAuditAndFeedback({supabase:{from(){return query;}},now:Date.parse('2026-10-12')});
    assert.equal(withoutCoverage.summary.conformal80CoveragePct,null);
    assert.equal(withoutCoverage.summary.calibration.bandScale,1,'Una cobertura ausente no debe ampliar las bandas');
    const inserted=[],due=[{id:'valid',target_at:'2026-10-10',predicted_value:105,lower_bound:null,upper_bound:null},{id:'invalid',target_at:'2026-10-10',predicted_value:null}];
    const evaluationDb={from(table){return {select(){return this;},lte(){return this;},gte(){return this;},eq(){return this;},or(){return this;},order(){return this;},in(){return Promise.resolve({data:[]});},limit(){return table==='forecast_predictions'?Promise.resolve({data:due}):this;},maybeSingle(){return Promise.resolve({data:{value:110,observed_at:'2026-10-10'}});},upsert(record){inserted.push(record);return Promise.resolve({error:null});}};}};
    const evaluated=await moduleBox.exports.evaluateDueProteinPredictions({supabase:evaluationDb,now:Date.parse('2026-10-12')});
    assert.equal(evaluated.evaluated,1);assert.equal(evaluated.skipped,1);assert.equal(inserted[0].interval_covered,null,'No convierte una banda ausente en un fallo');

    const identity={productId:'poultry',countryCode:'MX',stateCode:'JAL',market:'Guadalajara',category:'Pollo entero · Blanco',
        priceBasis:'whole',unit:'MXN/kg',currency:'MXN',frequency:'daily',source:'SNIIM · Secretaría de Economía México',
        sourceEndpoint:'https://www.economia-sniim.gob.mx/SNIIM-Pecuarios-Nacionales/e_Ent.asp'};
    const physicalKey=physicalSeriesKey(identity);
    assert.equal(physicalKey,physicalSeriesKey(Object.fromEntries(Object.entries(identity).reverse())),
        'La clave de serie no debe depender del orden de las propiedades');
    assert.equal(physicalKey,physicalSeriesKey(priceIdentity({...identity,date:'2026-10-10',value:100,verified:true,url:identity.sourceEndpoint})),
        'El entrenamiento y el archivo físico deben compartir la misma identidad');
    const physicalPrediction={id:'physical',symbol:'MX-SNIIM-POLLO-JAL-12345678',interval_code:'1d',target_at:'2026-10-10',
        predicted_value:108,lower_bound:105,upper_bound:111,evidence:{physicalSeriesKey:physicalKey}};
    const physicalCalls=[];
    const physicalDb={from(table){
        physicalCalls.push(['from',table]);
        const builder={
            select(){return this;},
            lte(){return this;},gte(){return this;},eq(field,value){physicalCalls.push(['eq',table,field,value]);return this;},
            or(){return this;},order(){return this;},
            in(){return Promise.resolve({data:[],error:null});},
            limit(){return table==='forecast_predictions'?Promise.resolve({data:[physicalPrediction],error:null}):this;},
            maybeSingle(){return Promise.resolve({data:{identity},error:null});},
            then(resolve,reject){
                return Promise.resolve({data:[{date:'2026-10-10',value:109.5}],error:null}).then(resolve,reject);
            },
            upsert(record){physicalCalls.push(['upsert',record]);return Promise.resolve({error:null});},
        };
        return builder;
    }};
    const physicalResult=await moduleBox.exports.evaluateDueProteinPredictions({supabase:physicalDb,now:Date.parse('2026-10-12')});
    const physicalEvaluation=physicalCalls.find(call=>call[0]==='upsert')?.[1];
    assert.equal(physicalResult.evaluated,1,'Evalúa el pronóstico con el historial físico SNIIM');
    assert.equal(physicalEvaluation.actual_value,109.5);
    assert.equal(physicalEvaluation.evaluated_observation_at,'2026-10-10');
    assert(physicalCalls.some(call=>call[0]==='from'&&call[1]==='orion_market_observations'));
    assert(physicalCalls.some(call=>call[0]==='eq'&&call[1]==='orion_market_observations'&&call[2]==='revised'&&call[3]===false),
        'No usa una observación revisada como resultado real');

    const lateOnlyDb={from(table){
        const builder=physicalDb.from(table);
        if(table==='orion_market_observations')builder.then=(resolve,reject)=>
            Promise.resolve({data:[{date:'2026-10-11',value:109.5}],error:null}).then(resolve,reject);
        return builder;
    }};
    const lateOnly=await moduleBox.exports.evaluateDueProteinPredictions({supabase:lateOnlyDb,now:Date.parse('2026-10-12')});
    assert.equal(lateOnly.evaluated,0,'Una cotización de otro día no debe sustituir el valor de la fecha objetivo');
    assert.equal(lateOnly.skipped,1,'Si falta precio en la fecha objetivo, la predicción permanece sin evaluar');

    const rejectedPhysicalDb={...physicalDb,from(table){
        if(table==='orion_market_series')return {...physicalDb.from(table),maybeSingle:()=>Promise.resolve({
            data:{identity:{...identity,source:'Fuente no verificada'}},error:null,
        })};
        if(table==='forecast_predictions')return {...physicalDb.from(table),limit:()=>Promise.resolve({data:[physicalPrediction],error:null})};
        if(table==='forecast_evaluations')return {...physicalDb.from(table),in:()=>Promise.resolve({data:[],error:null})};
        throw Error(`No debe consultar observaciones tras rechazar procedencia: ${table}`);
    }};
    const rejectedPhysical=await moduleBox.exports.evaluateDueProteinPredictions({supabase:rejectedPhysicalDb,now:Date.parse('2026-10-12')});
    assert.equal(rejectedPhysical.evaluated,0);
    assert.equal(rejectedPhysical.skipped,1,'No degrada a otra fuente si la serie física no está verificada');

    let rangeAlreadyEvaluated=false;
    const rangePrediction={id:'range',symbol:'MX-SNIIM-CERDO-JAL-12345678',interval_code:'1d',target_at:'2026-10-10',
        predicted_value:108,lower_bound:105,upper_bound:111,evidence:{},
        forecast_runs:{model_version:PROTEIN_ML_VERSION,parameters:{species:'cerdo'}}};
    let rangeObservationQuery=false;
    const rangeDb={from(table){
        const builder={
            select(){return this;},lte(){return this;},gte(){return this;},eq(){return this;},or(){return this;},order(){return this;},
            in(){return Promise.resolve({data:rangeAlreadyEvaluated?[{prediction_id:'range'}]:[],error:null});},
            limit(){return table==='forecast_predictions'?Promise.resolve({data:[rangePrediction],error:null}):this;},
            then(resolve,reject){rangeObservationQuery=true;return Promise.resolve({data:[{observed_at:'2026-10-10',value:109}],error:null}).then(resolve,reject);},
            upsert(){throw Error('No debe evaluar un punto medio de rango');},
        };
        return builder;
    }};
    const rangeResult=await moduleBox.exports.evaluateDueProteinPredictions({supabase:rangeDb,now:Date.parse('2026-10-12')});
    assert.equal(rangeResult.evaluated,0);
    assert.equal(rangeResult.coverage.pending,1);
    assert.equal(rangeResult.coverage.awaitingObservation,1);
    assert.equal(rangeObservationQuery,false,'No consulta como observación exacta el punto medio histórico');
    rangeAlreadyEvaluated=true;
    const legacyRangeResult=await moduleBox.exports.evaluateDueProteinPredictions({supabase:rangeDb,now:Date.parse('2026-10-12')});
    assert.equal(legacyRangeResult.coverage.evaluated,0,'Las evaluaciones anteriores con el punto medio no cuentan como observaciones reales');
    assert.equal(legacyRangeResult.coverage.awaitingObservation,1);

    const currentPredictions=[
        {id:'already',symbol:'ALREADY',target_at:'2026-10-10',generated_at:'2026-10-01',horizon_code:'1w',interval_code:'1wk',predicted_value:100,
            forecast_runs:{model_version:PROTEIN_ML_VERSION,parameters:{species:'cerdo'}}},
        {id:'observed',symbol:'OBSERVED',target_at:'2026-10-10',generated_at:'2026-10-01',horizon_code:'1w',interval_code:'1wk',predicted_value:100,
            forecast_runs:{model_version:PROTEIN_ML_VERSION,parameters:{species:'cerdo'}}},
        {id:'waiting',symbol:'WAITING',target_at:'2026-10-10',generated_at:'2026-10-01',horizon_code:'1d',interval_code:'1d',predicted_value:100,
            forecast_runs:{model_version:PROTEIN_ML_VERSION,parameters:{species:'huevo'}}},
    ];
    const coverageDb={from(table){
        let symbol='';
        const builder={
            select(){return this;},lte(){return this;},gte(){return this;},eq(field,value){if(field==='symbol')symbol=value;return this;},
            or(){return this;},order(){return this;},in(){return Promise.resolve({data:[{prediction_id:'already'}],error:null});},
            limit(){return table==='forecast_predictions'?Promise.resolve({data:currentPredictions,error:null}):this;},
            then(resolve,reject){
                const data=table==='forecast_observations'&&symbol==='WAITING'
                    ? []
                    : table==='forecast_observations' ? [{observed_at:'2026-10-10',value:105}] : [];
                return Promise.resolve({data,error:null}).then(resolve,reject);
            },
            upsert(){return Promise.resolve({error:null});},
        };
        return builder;
    }};
    const withCoverage=await moduleBox.exports.evaluateDueProteinPredictions({supabase:coverageDb,now:Date.parse('2026-10-12')});
    assert.equal(withCoverage.coverage.totalDue,3);
    assert.equal(withCoverage.coverage.evaluated,2);
    assert.equal(withCoverage.coverage.pending,1);
    assert.equal(withCoverage.coverage.awaitingObservation,1);
    assert.equal(withCoverage.coverage.bySpecies.cerdo.evaluated,2);
    assert.equal(withCoverage.coverage.byHorizon['1d'].awaitingObservation,1);
    console.log('Closed-loop: modelos anteriores, retrospectivas, predicciones tardías y fechas ausentes excluidos de las métricas prospectivas.');
}
main().catch(error => {console.error(error); process.exitCode = 1;});
