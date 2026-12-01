'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {createRequire}=require('node:module');
const {MODEL_VERSION,VALIDATION_PROTOCOL}=require('../backend/ml/protein-forecast-policy');
const {publishableShowcase}=require('../backend/ml/showcase-publication');
const now=Date.parse('2026-12-01T18:00:00Z');
const horizon=(code,value)=>({code,targetDate:code==='1w'?'2026-12-04':code==='1m'?'2026-12-25':'2027-02-25',eligible:true,projectedValue:value,probUpPct:60,probDownPct:40,expectedChangePct:1,low80:value-1,high80:value+1,direction:'ALZA',horizonLabel:code,validation:{protocol:VALIDATION_PROTOCOL}});
const series=(symbol,species,countryCode,country,region,market,basis,horizons)=>({symbol,label:symbol,species,countryCode,country,region,regionLabel:region,market,basis,unit:'MXN/kg',cadence:'weekly',lastValue:100,lastDate:'2026-11-27',available:true,horizons,primaryForecast:horizons[0],anomaly:{isAnomaly:true}});
const artifact={version:MODEL_VERSION,validationProtocol:VALIDATION_PROTOCOL,generatedAt:'2026-11-30T18:00:00Z',stats:{},forecasts:[
 series('ONLY-VERACRUZ-EGG','huevo','MX','México','MX','VER: Mercado Malibrán','Huevo mayoreo',[horizon('1w',1117)]),
 series('ONLY-POLAND-CHICKEN','pollo','PL','Polonia','EU','Polonia','Pollo entero mayoreo',[horizon('1m',2227),horizon('3m',3337)]),
 series('ONLY-USA-FUTURES','cerdo','US','Estados Unidos','US','CME','Futuros CME',[horizon('1w',4447)]),
 series('ONLY-USA-CARCASS','cerdo','US','Estados Unidos','US','USDA','Canal mayoreo cutout',[horizon('1w',5557)]),
],transmission:{topElasticities:[{target:'UNRELATED-TARGET',driver:'WRONG-DRIVER',elasticity:1}]}};
const file=path.resolve('backend/ml/protein-ml-engine.js'),realRequire=createRequire(file),box={exports:{}};
class TestDate extends Date{constructor(...args){super(...(args.length?args:[now]));}static now(){return now;}}
vm.runInNewContext(fs.readFileSync(file,'utf8'),{module:box,__dirname:path.dirname(file),Date:TestDate,console,Buffer,process,require(name){
 if(name==='node:fs')return {...fs,existsSync:f=>String(f).endsWith('protein-ml-forecasts.json')||fs.existsSync(f),statSync:f=>String(f).endsWith('protein-ml-forecasts.json')?{mtimeMs:1}:fs.statSync(f),readFileSync:(f,...args)=>String(f).endsWith('protein-ml-forecasts.json')?JSON.stringify(artifact):fs.readFileSync(f,...args)};
 return realRequire(name);
}});
const context=box.exports.getProteinMLContextForQuery;
assert.equal(context('Resume los ingresos y tasas de interés'),'', 'La palabra res no debe coincidir dentro de resumen o interés');
for(const query of ['Predice huevo en Puebla para una semana','Predice huevo en Veracruz para un mes','Predice pollo en Polonia para una semana','Predice res en Perú para una semana','Predice huevo por docena en Veracruz para una semana']){
 const result=context(query);assert(result.includes('No hay pronósticos validados'),query);assert(!/->.*objetivo/.test(result),query);assert(!result.includes('WRONG-DRIVER'),query);
}
assert(context('Predice huevo en Veracruz para una semana').includes('objetivo 1117'));
assert(!/->.*objetivo/.test(context('Predice huevo en Puebla para una semana sin sustituirlo por Veracruz')));
const quarterly=context('Predice pollo en Polonia para tres meses');assert(quarterly.includes('objetivo 3337'));assert(!quarterly.includes('objetivo 2227'));
const physical=context('Predice cerdo en canal físico de Estados Unidos para una semana');assert(physical.includes('objetivo 5557'));assert(!physical.includes('ONLY-USA-FUTURES'));
assert(!/\d/.test(context('Predice huevo en Veracruz para una semana',{stripNumbers:true})));
assert(!context('Cuál es el margen del huevo en Veracruz').includes('Postura:'));

const snapshot={generatedAt:'2026-11-30T18:00:00Z',summary:{},assets:[{symbol:'USD-MONTHLY',interval:'1mo',cutoff:'2026-09-01',horizons:[{horizon:1,eligible:true,forecast:{value:10,lowerBound:9,upperBound:11}}]},{symbol:'VALID-WEEKLY',interval:'1wk',cutoff:'2026-11-27',horizons:[{horizon:1,eligible:true,forecast:{value:20,lowerBound:19,upperBound:21}}]}]};
const original=JSON.stringify(snapshot),valid=publishableShowcase(snapshot,now);
assert.equal(valid.summary.eligibleModelsCount,1);assert.equal(valid.assets[0].horizons[0].forecast,null);
assert(valid.assets[0].horizons[0].publicationReasons.includes('target_not_in_future'));
assert.equal(valid.assets[1].horizons[0].targetDate,'2026-12-04');
assert.equal(publishableShowcase(snapshot,Date.parse('2026-12-05')).summary.eligibleModelsCount,0,'La vigencia cambia aunque el archivo no cambie');
assert.equal(publishableShowcase({...snapshot,generatedAt:'2027-01-01'},now).summary.eligibleModelsCount,0);
assert.equal(JSON.stringify(snapshot),original);
const {validatedPriceSeries}=require('../backend/ml/validated-series');
const bad=[{date:'2026-11-01',value:100},{date:'2026-11-01',value:100},{date:'2026-11-02',value:101},{date:'2026-11-02',value:102},{date:'2026-11-03',value:true},{date:'2026-11-04',value:[100]},{date:'2026-11-05',value:' '},{date:'2026-02-31',value:100},{date:'2027-01-01',value:100}];
assert.deepEqual(validatedPriceSeries(bad,now),[{date:'2026-11-01',value:100}]);
assert.deepEqual(validatedPriceSeries([...bad].reverse(),now),validatedPriceSeries(bad,now),'El orden no resuelve arbitrariamente una contradicción');
const {forecastProteinSeries}=require('../backend/ml/protein-ml-engine');
assert.equal(forecastProteinSeries({symbol:'SYNTHETIC',species:'cerdo',region:'MX',points:bad},{},{now}).observations,1);
assert.equal(require('../backend/ml/multivariate-forecast').alignMultivariateSeries(bad,{},now).target.length,1);
console.log('ML context: ubicación, país, presentación, horizonte, abstención, ausencia de márgenes supuestos, caducidad y caché sin mutación OK.');
