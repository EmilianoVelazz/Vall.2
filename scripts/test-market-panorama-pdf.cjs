'use strict';
process.env.NODE_ENV='test';process.env.RUN_BACKGROUND_JOBS='false';process.env.VALL_REPORT_EMAIL_AUTOMATION_ENABLED='false';process.env.JWT_SECRET='market-panorama-fixture-not-a-real-key';
global.fetch=async()=>{throw Error('NETWORK_DISABLED_FOR_MARKET_PANORAMA_TEST');};
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {composeMarketOverview}=require('../backend/lib/report-market-overview');
const {makeExecutivePdf,executivePayload}=require('../backend/routes/export')._test;
const {weeklyReport}=require('../shared/report-weekly.mjs');
const {availablePresentationModel,missingReportValue}=require('../shared/report-available-data.mjs');
const {marketsVisualSupplement}=require('../shared/report-markets-visual-supplement.mjs');
const {isExecutivePanorama,usesPanoramaVolumes}=require('../shared/report-panorama-edition.mjs');
const {reportPdfAttachments}=require('../backend/lib/report-pdf-volumes');
const {createReportBundleSender}=require('../backend/services/report-email-bundle');
const {reportLabels}=require('../backend/lib/report-language');
const {getDocument}=require('pdfjs-dist/legacy/build/pdf.mjs');
const normalize=value=>String(value).normalize('NFKC').replace(/[↑↓→]/g,'').replace(/\s/g,'');
async function main(){
 const raw=JSON.parse(fs.readFileSync('backend/cache/market_executive_reports.json','utf8')),before=JSON.stringify(raw),snapshot=composeMarketOverview(raw),base=snapshot.reports.find(report=>report.key==='overview'),results=[];
 let weeklyBytes,weeklyReportInput;
 for(const period of ['daily','weekly']){
  const report=executivePayload({...base,analysisPeriod:period}),model=availablePresentationModel(weeklyReport(report));
  assert(isExecutivePanorama(report));assert(!usesPanoramaVolumes(report));assert.equal(model.panorama.chapters.length,4);
  const supplement=marketsVisualSupplement(report,model.panorama.chapters);
  assert.equal(supplement.length,4);assert.equal(supplement.flatMap(page=>page.visuals).length,16);
  const modelBefore=JSON.stringify(model);
  for(const page of supplement)for(const visual of page.visuals){
   const original=model.panorama.chapters.find(chapter=>chapter.componentReport.key===page.chapterKey).model.visuals.find(item=>item.title===visual.panoramaOriginalTitle);
   assert.deepEqual(visual.series,original.series,'La selección conserva todos los puntos y las series de cada gráfica.');
   assert.deepEqual(visual.bars,original.bars);assert.equal(visual.unit,original.unit);assert(visual.reading.includes(original.note || original.reading || ''));
  }
  const started=Date.now(),bytes=await makeExecutivePdf(report.title,report),task=getDocument({data:new Uint8Array(bytes),isEvalSupported:false,useSystemFonts:true}),pdf=await task.promise;
  try{
   assert(pdf.numPages<=30);const outline=await pdf.getOutline();assert.equal(outline.length,8);
   const supplementStart=await pdf.getPageIndex(outline.at(-1).dest[0]);assert.equal(pdf.numPages-supplementStart,4);
   let text='',charts=0;
   for(let page=1;page<=pdf.numPages;page++){
    const content=(await (await pdf.getPage(page)).getTextContent()).items.map(item=>item.str).join(' ');assert(content.length>75);text+=content+'\n';charts+=(content.match(/Unidad\s*:/g)||[]).length;
    if(page>supplementStart)assert.equal((content.match(/Unidad\s*:/g)||[]).length,4);
   }
   const normalized=normalize(text);
   let derivativeRows=0;
   for(const chapter of model.panorama.chapters){
    const own=weeklyReport({...chapter.componentReport,analysisPeriod:period});
    for(const table of own.results.filter(table=>table.derivatives))for(const row of table.rows){
     derivativeRows++;
     for(const cell of row)if(!missingReportValue(cell) && String(cell).trim() && !/https?:\/\//.test(String(cell)))assert(normalized.includes(normalize(cell)),'Debe conservar los contratos y valores de derivados: '+cell);
    }
    for(const story of own.newsExecutive?.stories || [])for(const value of [story.title,story.description,story.effect,story.watch].filter(Boolean))assert(normalized.includes(normalize(value)),'Noticia e implicaciones completas: '+story.title);
   }
   assert(derivativeRows>70);assert(text.includes('Call'));assert(text.includes('Put'));assert(normalized.includes(normalize('No se traslada la historia de futuros')));
   assert(normalized.includes(normalize('Índice móvil de cinco días')));assert.equal(JSON.stringify(model),modelBefore);
   const attachments=await reportPdfAttachments(bytes,{report,filename:'VALLNews-Panorama-Mercados.pdf'});assert.equal(attachments.length,1);assert.strictEqual(attachments[0].content,bytes);
   if(period==='weekly'){
    assert(normalized.includes(normalize('EDICIÓN EJECUTIVA SEMANAL')));weeklyBytes=bytes;weeklyReportInput=report;
    fs.mkdirSync('output/pdf/panoramas-ejecutivos-20261207',{recursive:true});fs.writeFileSync('output/pdf/panoramas-ejecutivos-20261207/VALLNews-Panorama-Mercados-2026-12-07.pdf',bytes);
   }
   results.push({period,pages:pdf.numPages,charts,derivativeRows,elapsedMs:Date.now()-started});
  }finally{await task.destroy();}
 }
 assert.equal(JSON.stringify(raw),before,'El lector y Excel conservan su evidencia completa.');
 let sent=0;const sender=createReportBundleSender({render:async()=>weeklyBytes,localize:async input=>({...input,...reportLabels('es')}),sender:()=> 'fixture@example.invalid',assets:()=>[],transport:()=>({sendMail:async mail=>{sent++;assert.equal(mail.attachments.length,1);assert.strictEqual(mail.attachments[0].content,weeklyBytes);return {accepted:[mail.to],messageId:'simulated-only'};},close(){}})});
 const packet=await sender.prepare({recipient:'fixture@example.invalid',owner:'fixture@example.invalid',reports:[{area:'markets',executive:weeklyReportInput}]});assert.equal(sent,0);assert(!packet.mail.text.includes('tomos de hasta 25'));
 await sender.sendPrepared(packet);assert.equal(sent,1);
 const verification={results,sourceEvidenceUnchanged:true,simulatedEmails:sent,attachments:1,realEmailSent:false};
 fs.writeFileSync(path.resolve('output/panorama-flow-20261207/markets-verification.json'),JSON.stringify(verification,null,2));console.log(JSON.stringify(verification));
}
main().catch(error=>{console.error(error);process.exitCode=1;});
