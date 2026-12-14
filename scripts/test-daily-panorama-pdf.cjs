'use strict';
process.env.NODE_ENV='test';process.env.RUN_BACKGROUND_JOBS='false';process.env.VALL_REPORT_EMAIL_AUTOMATION_ENABLED='false';process.env.JWT_SECRET='daily-panorama-fixture-only-not-for-real-access';
global.fetch=async()=>{throw Error('NETWORK_DISABLED_FOR_DAILY_PANORAMA_TEST');};
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),{pathToFileURL}=require('node:url'),{PDFDocument}=require('pdf-lib');
const {composePanorama,composeMexicoPanorama,withPanorama}=require('../backend/lib/report-panorama');
const {makeExecutivePdf,executivePayload}=require('../backend/routes/export')._test;
const {reportPdfAttachments}=require('../backend/lib/report-pdf-volumes'),{createReportBundleSender}=require('../backend/services/report-email-bundle');
const {reportLabels}=require('../backend/lib/report-language');
const {weeklyReport}=require('../shared/report-weekly.mjs');
async function main(){
 const read=name=>JSON.parse(fs.readFileSync(path.resolve('backend/cache',name),'utf8'));
 const raw={finance:read('finance_executive_reports.json'),mexico:read('mexico-executive-reports.json')},before=JSON.stringify(raw);
 const finance=await composePanorama(raw.finance),mexico=composeMexicoPanorama(raw.mexico);
 assert.equal((await withPanorama(raw.finance)).reports.find(r=>r.key==='overview').panoramaParts.length,4,'La composición no requiere consultar México ni Mercados.');
 const reports=[{area:'finance',executive:finance.reports.find(r=>r.key==='overview')},{area:'mexico',executive:mexico.reports.find(r=>r.key==='mx_overview')}];
 assert.deepEqual(reports[0].executive.panoramaParts.map(p=>p.key).sort(),['bonds','daily_news','equities','fx']);
 assert(reports[0].executive.panoramaParts.every(p=>p.collection==='finance'));assert.equal(reports[1].executive.panoramaParts.length,4);
 const {getDocument}=await import(pathToFileURL(require.resolve('pdfjs-dist/legacy/build/pdf.mjs')).href),buffers=new Map(),results=[];
 const folder=path.resolve('output/pdf/panoramas-ejecutivos-20261207');fs.mkdirSync(folder,{recursive:true});
 for(const item of reports){
  const report=executivePayload(item.executive),buffer=await makeExecutivePdf(report.title,report),task=getDocument({data:new Uint8Array(buffer),isEvalSupported:false,useSystemFonts:true}),pdf=await task.promise;
  try{
   assert(pdf.numPages<=30);const outline=await pdf.getOutline();assert.equal(outline.length,8,'Portada, índice, resumen, capítulos y complemento gráfico.');
   assert(outline.slice(3).every(item=>item.dest[1]?.name==='XYZ'),'El índice sitúa el capítulo en su posición exacta, incluso si comparte página.');
   let text='',internalLinks=0;for(let n=1;n<=pdf.numPages;n++){const page=await pdf.getPage(n),pageText=(await page.getTextContent()).items.map(x=>x.str).join(' ');assert(pageText.length>75,'Sin páginas vacías');text+=pageText+'\n';for(const link of await page.getAnnotations())if(link.dest){const target=await pdf.getPageIndex(link.dest[0]);assert(target>=0&&target<pdf.numPages);internalLinks++;}}
   assert(text.includes('HASTA 30 PÁGINAS'));assert(text.includes('El detalle completo permanece'));assert(internalLinks>=4);assert(text.includes('Disponibilidad y fechas por capítulo'));
   const normalized=text.replace(/\s+/g,' ').normalize('NFKC');
   {
    const supplement=outline.at(-1),first=await pdf.getPageIndex(supplement.dest[0]);
    assert.equal(pdf.numPages-first,4,'Cuatro páginas de análisis gráfico complementario.');
    for(let number=first+1;number<=pdf.numPages;number++){
     const pageText=(await (await pdf.getPage(number)).getTextContent()).items.map(item=>item.str).join(' ');
     assert.equal((pageText.match(/Unidad\s*:/g)||[]).length,4,'Cada lámina conserva sus cuatro gráficas completas.');
     assert(pageText.includes('Fuentes:'));
    }
   }
   for(const part of report.panoramaParts)for(const story of weeklyReport(part).newsExecutive?.stories || [])for(const value of [story.title,story.description,story.effect,story.watch].filter(Boolean))assert(normalized.includes(value.replace(/\s+/g,' ').normalize('NFKC')),'El PDF conserva la noticia completa y sus implicaciones: '+story.title);
   const filename='VALLNews-Panorama-'+(item.area==='finance'?'Finanzas':'Mexico')+'-2026-12-07.pdf';
   const attachments=await reportPdfAttachments(buffer,{report,filename});assert.equal(attachments.length,1);assert.strictEqual(attachments[0].content,buffer);
   fs.writeFileSync(path.join(folder,filename),buffer);buffers.set(item.area,buffer);results.push({area:item.area,pages:pdf.numPages,chapters:outline.slice(3).map(x=>x.title),chapterPositions:outline.slice(3).map(x=>({title:x.title,top:x.dest[3]})),internalLinks,filename});
  }finally{await task.destroy();}
 }
 assert.equal(JSON.stringify(raw),before,'El PDF ejecutivo no modifica ni elimina evidencia del lector.');
 let sends=0;const sender=createReportBundleSender({render:async(_title,report)=>buffers.get(report.collection),localize:async input=>({...input,...reportLabels('es')}),sender:()=> 'fixture@example.invalid',assets:()=>[],transport:()=>({sendMail:async mail=>{sends++;assert.equal(mail.attachments.length,2);return {accepted:[mail.to],messageId:'simulated-only'};},close(){}})});
 const prepared=await sender.prepare({recipient:'fixture@example.invalid',owner:'fixture@example.invalid',reports});assert.equal(sends,0);assert.equal(prepared.mail.attachments.length,2);assert(prepared.mail.attachments.every(a=>a.filename.endsWith('.pdf')));assert(!prepared.mail.text.includes('tomos de hasta 25'));
 const receipt=await sender.sendPrepared(prepared);assert.equal(sends,1);assert.equal(receipt.reportCount,2);assert.equal(receipt.attachmentNames.length,2);
 const oversized=await PDFDocument.create();for(let i=0;i<31;i++)oversized.addPage();await assert.rejects(reportPdfAttachments(Buffer.from(await oversized.save()),{report:reports[0].executive,filename:'oversized.pdf'}),{code:'REPORT_PANORAMA_PAGE_LIMIT'});
 fs.writeFileSync(path.join(folder,'verification.json'),JSON.stringify({results,sourceEvidenceUnchanged:true,simulatedEmail:{messages:sends,pdfAttachments:2},realEmailSent:false,oversizedPdfRejected:true},null,2));
 console.log(JSON.stringify({results,sourceEvidenceUnchanged:true,simulatedMessages:sends,attachments:2,realEmailSent:false}));
}
main().catch(error=>{console.error(error);process.exitCode=1;});
