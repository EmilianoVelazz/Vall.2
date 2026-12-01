'use strict';
// Opt-in provider smoke test using public market evidence only. No real chat/session, DB writes or mail.
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
async function main(){
 if(!process.argv.includes('--run'))throw Error('Requiere --run para utilizar cuota del proveedor.');
 require('dotenv').config({path:path.resolve('backend/.env'),quiet:true});require('../backend/lib/tls-trust').configureSystemTrust();
 const {GeminiProvider}=require('../backend/ai/providers/gemini-provider'),{buildPrompt}=require('../backend/ai/prompt-builder');
 const {planQuery}=require('../backend/ai/query-planner'),{getProteinMLContextForQuery,loadCachedProteinML}=require('../backend/ml/protein-ml-engine');
 const provider=new GeminiProvider();if(!provider.isConfigured())throw Error('Proveedor no configurado.');
 const cases=[
  {id:'puebla-no-substitution',query:'Predice el precio del huevo en Puebla para una semana. Si no hay modelo validado para esa plaza y plazo, dilo sin sustituirlo por Veracruz ni asignar un precio o probabilidad de otra plaza.',supported:false},
  {id:'poland-no-weekly-forecast',query:'¿Qué objetivo validado tiene el modelo para pollo en Polonia a una semana? Si no existe ese horizonte, dilo y no utilices la predicción mensual o trimestral.',supported:false},
  {id:'poland-published-quarter',query:'Dame el objetivo del modelo a tres meses para pollo en Polonia; especifica desde qué corte se cuenta, fecha objetivo, unidad y la limitación de su validación.',supported:true},
 ];
 const artifact=loadCachedProteinML(),forecast=artifact?.forecasts.find(row=>row.species==='pollo'&&row.country==='Polonia')?.horizons.find(h=>h.code==='3m');
 if(!forecast)throw Error('El caso real requiere un objetivo trimestral vigente para pollo en Polonia; actualizar el caso sin inventar datos.');
 const folder=path.resolve('output/ml-audit-20261201');await fs.mkdir(folder,{recursive:true});
 const results=await Promise.all(cases.map(async item=>{
  const context=getProteinMLContextForQuery(item.query);assert.equal(/->.*objetivo/.test(context),item.supported,item.id+': alcance del contexto');
  const prompt=buildPrompt({message:item.query+' Responde en español en hasta 180 palabras.',context,mode:'normal',plan:{...planQuery({message:item.query}),providedInputsOnly:true}}),start=Date.now();
  try{
   const result=await provider.generate({...prompt,tier:'flash',maxOutputTokens:2048,timeoutMs:45000});
   const text=result.text || '';await fs.writeFile(path.join(folder,item.id+'.md'),text);assert(text&&result.finishReason!=='MAX_TOKENS');
   if(!item.supported)assert(/no (?:hay|existe|dispongo|cuenta|se (?:dispone|cuenta|puede))|sin (?:un |modelo|evidencia)|falta|no tengo/i.test(text),item.id+': debe reconocer que no hay un objetivo');
   else{const prices=[forecast.projectedValue,Number(forecast.projectedValue.toFixed(2))].flatMap(value=>[String(value),String(value).replace('.',',')]);assert(prices.some(value=>text.includes(value)),'Conservar precio objetivo, permitiendo redondeo a centésimas');assert(text.includes(forecast.targetDate)||/febrero.*2027|2027.*febrero/i.test(text),'Conservar fecha objetivo');assert(/100\s*(?:kg|kilogram)|EUR\/100/i.test(text),'Conservar EUR/100 kg');assert(/hist[oó]ric|prospectiv|no.*garant|no.*asegur/i.test(text),'Distinguir validación histórica de resultados reales');}
   return {id:item.id,passed:true,model:result.model,finishReason:result.finishReason,latencyMs:Date.now()-start,scope:'Direct provider with real prompt builder and public ML context; does not test authenticated browser transport.'};
  }catch(error){return {id:item.id,passed:false,latencyMs:Date.now()-start,error:error.code || error.name || 'failed',reason:error instanceof assert.AssertionError?error.message:'La prueba del proveedor no terminó correctamente.'};}
 }));
 await fs.writeFile(path.join(folder,'live-chat-validation.json'),JSON.stringify({checkedAt:new Date().toISOString(),results},null,2));console.log(JSON.stringify(results));
 if(results.some(row=>!row.passed))process.exitCode=1;
}
main().catch(error=>{console.error(error instanceof assert.AssertionError?error.message:error.code || error.message);process.exitCode=1;});
