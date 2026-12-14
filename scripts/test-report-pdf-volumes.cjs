'use strict';
process.env.NODE_ENV='test';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {pathToFileURL}=require('node:url');
const {PDFDocument,StandardFonts,PDFName,PDFHexString,PDFDict,PDFArray}=require('pdf-lib');
const JSZip=require('jszip');
const {splitReportPdf,reportPdfVolumeArchive,reportPdfAttachments}=require('../backend/lib/report-pdf-volumes');
const {reportVolumeRanges}=require('../shared/report-volumes.mjs');
async function fixture(count){
 const doc=await PDFDocument.create(),font=await doc.embedFont(StandardFonts.Helvetica);
 for(let n=1;n<=count;n++){const page=doc.addPage([595.28,841.89]);page.drawText(`PAGE ${n} DATA ${n*123.45} UNIT MXN DATE 2026-12-04`,{x:35,y:790,size:11,font});page.drawLine({start:{x:40,y:600},end:{x:300,y:600+n},thickness:2});}
 const link=doc.context.obj({Type:'Annot',Subtype:'Link',Rect:[35,700,300,720],Border:[0,0,0],Dest:[doc.getPage(count-1).ref,PDFName.of('Fit')]});doc.getPage(0).node.addAnnot(doc.context.register(link));
 const outline=doc.context.obj({Type:'Outlines',Count:1}),ref=doc.context.register(outline),entry=doc.context.register(doc.context.obj({Title:PDFHexString.fromText('Final chapter'),Parent:ref,Dest:[doc.getPage(count-1).ref,PDFName.of('Fit')]}));outline.set(PDFName.of('First'),entry);outline.set(PDFName.of('Last'),entry);doc.catalog.set(PDFName.of('Outlines'),ref);
 return Buffer.from(await doc.save());
}
function contentStreams(doc,page){const value=page.node.Contents();if(!value)return [];const items=value instanceof PDFArray?value.asArray():[value];return items.map(item=>crypto.createHash('sha256').update(doc.context.lookup(item).getContents()).digest('hex'));}
async function verify(source,parts){
 const original=await PDFDocument.load(source),flattened=[];
 for(const volume of parts.volumes){
  const doc=await PDFDocument.load(volume.buffer);assert(doc.getPageCount()<=25);assert.equal(doc.getPageCount(),volume.pageCount);
  doc.getPages().forEach((page,index)=>{const old=original.getPage(volume.firstPage-1+index);assert.deepEqual(page.getSize(),old.getSize());assert.deepEqual(contentStreams(doc,page),contentStreams(original,old),'Los comandos gráficos y de texto deben conservarse byte a byte.');flattened.push(volume.firstPage+index);});
 }
 assert.deepEqual(flattened,Array.from({length:original.getPageCount()},(_,i)=>i+1),'Todas las páginas aparecen una sola vez, en orden.');
 const {getDocument}=await import(pathToFileURL(require.resolve('pdfjs-dist/legacy/build/pdf.mjs')).href);
 const beforeTask=getDocument({data:new Uint8Array(source),isEvalSupported:false,useSystemFonts:true}),before=await beforeTask.promise;
 try{for(const volume of parts.volumes){const afterTask=getDocument({data:new Uint8Array(volume.buffer),isEvalSupported:false,useSystemFonts:true}),after=await afterTask.promise;try{for(let i=1;i<=after.numPages;i++){const left=await before.getPage(volume.firstPage+i-1),right=await after.getPage(i);const text=async page=>(await page.getTextContent()).items.map(x=>x.str).join('|');assert.equal(await text(right),await text(left));assert.deepEqual((await right.getOperatorList()).fnArray,(await left.getOperatorList()).fnArray);}}finally{await afterTask.destroy();}}}finally{await beforeTask.destroy();}
}
async function main(){
 assert.deepEqual(reportVolumeRanges(0),[]);assert.deepEqual(reportVolumeRanges(78).map(v=>v.pageCount),[25,25,25,3]);
 for(const count of [1,25,26,50,78]){
  const source=await fixture(count),parts=await splitReportPdf(source,{filename:'VALLNews-fixture.pdf'});await verify(source,parts);
  if(count<=25)assert(source.equals(parts.volumes[0].buffer));
  if(count===78){
   const archive=await reportPdfVolumeArchive(source,{filename:'VALLNews-fixture.pdf',title:'Panorama <seguro>'}),zip=await JSZip.loadAsync(archive.buffer);
   const index=await zip.file('ABRIR-INDICE.html').async('string');assert(index.includes('Panorama &lt;seguro&gt;'));assert(!index.includes('<seguro>'));
   assert.equal(zip.filter(name=>name.endsWith('.pdf')).length,4);assert.equal(JSON.parse(await zip.file('manifest.json').async('string')).totalPages,78);
   const first=await PDFDocument.load(parts.volumes[0].buffer),annotation=first.context.lookup(first.getPage(0).node.Annots().get(0),PDFDict),action=annotation.lookup(PDFName.of('A'),PDFDict);
   assert.equal(action.get(PDFName.of('S')).toString(),'/GoToR');assert.equal(action.get(PDFName.of('F')).decodeText(),parts.volumes[3].filename);assert.equal(action.lookup(PDFName.of('D'),PDFArray).get(0).asNumber(),2);
   const last=await PDFDocument.load(parts.volumes[3].buffer);assert(last.catalog.get(PDFName.of('Outlines')));
   const attachments=await reportPdfAttachments(source,{filename:'VALLNews-fixture.pdf',report:{key:'overview',collection:'markets',panoramaParts:[{}],panoramaPrint:'complete'}});assert.equal(attachments.length,4);
   await assert.rejects(reportPdfAttachments(source,{filename:'VALLNews-fixture.pdf',report:{key:'overview',collection:'markets',panoramaParts:[{}]}}),{code:'REPORT_PANORAMA_PAGE_LIMIT'});
   await assert.rejects(reportPdfAttachments(source,{filename:'VALLNews-fixture.pdf',report:{key:'overview',collection:'finance',panoramaParts:[{}]}}),{code:'REPORT_PANORAMA_PAGE_LIMIT'});
   assert.equal((await reportPdfAttachments(source,{filename:'individual.pdf',report:{key:'equities',collection:'finance'}})).length,1);
  }
 }
 await assert.rejects(splitReportPdf(await fixture(26),{filename:'../escape.pdf'}));
 await assert.rejects(splitReportPdf(Buffer.from('not pdf'),{filename:'invalid.pdf'}));
 const actual=process.argv.find(a=>a.startsWith('--source='))?.slice(9);
 if(actual){const source=fs.readFileSync(path.resolve(actual)),parts=await splitReportPdf(source,{filename:'VALLNews-real.pdf'});await verify(source,parts);console.log('Informe real: '+parts.totalPages+' páginas verificadas en '+parts.volumes.length+' tomos.');}
 console.log('Tomos PDF: límites 25, orden completo, texto y comandos gráficos idénticos, navegación interna/entre archivos, ZIP, índice y adjuntos verificados.');
}
main().catch(error=>{console.error(error);process.exitCode=1;});
