import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {createRequire} from 'node:module';
import {getDocument} from '../node_modules/pdfjs-dist/legacy/build/pdf.mjs';
import {weeklyReport} from '../shared/report-weekly.mjs';
import {availablePresentationModel,missingReportValue,hasPublishedReportData} from '../shared/report-available-data.mjs';
import {createReportDraft} from '../frontend/src/lib/reportCreation.js';
import {panoramaSignals} from '../shared/report-panorama-signals.mjs';
const require=createRequire(import.meta.url);process.env.NODE_ENV='test';process.env.VALL_REPORT_EMAIL_AUTOMATION_ENABLED='false';process.env.JWT_SECRET||='panorama-test-fixture-only-at-least-32-bytes';
const {composePanorama,composeMexicoPanorama}=require('../backend/lib/report-panorama'),{composeMarketOverview}=require('../backend/lib/report-market-overview'),{_test}=require('../backend/routes/export'),{normalizeReport}=require('../backend/services/user-report-store'),{makeReportWorkbook}=require('../backend/lib/report-workbook'),{publicXlsxSheet}=require('../backend/lib/report-public-xlsx');
const snapshots={};for(const [area,file] of [['finance','finance_executive_reports'],['markets','market_executive_reports'],['mexico','mexico-executive-reports']])snapshots[area]=JSON.parse(await fs.readFile('backend/cache/'+file+'.json','utf8'));
const original=JSON.stringify(snapshots),markets=composeMarketOverview(snapshots.markets),mexico=composeMexicoPanorama(snapshots.mexico),finance=await composePanorama(snapshots.finance,{marketsSnapshot:markets,mexicoSnapshot:mexico});
assert.equal(composeMarketOverview(markets).reports[0].marketOverviewFingerprint,markets.reports[0].marketOverviewFingerprint,'Stable market composition');assert(composeMexicoPanorama(mexico)===mexico,'Stable Mexico composition');
assert.equal(JSON.stringify(snapshots),original,'Source cuts remain immutable');
const folder='output/panoramas-completos';await fs.mkdir(folder,{recursive:true});await fs.mkdir('output/pdf',{recursive:true});const results=[];
for(const [area,snapshot,key] of [['finance',finance,'overview'],['markets',markets,'overview'],['mexico',mexico,'mx_overview']]){
 const report=snapshot.reports.find(item=>item.key===key),model=weeklyReport(report),desk=availablePresentationModel(model).panorama;
 assert(desk);assert.equal(desk.scope,area);assert.equal(model.panorama.chapters.length,4);assert(desk.signals.length>=5);
 assert.equal(model.panorama.chapters.length,report.panoramaParts.length,'Canonical evidence retains every specialized report, including empty news chapters');
 const shownIds=new Set(desk.chapters.map(chapter=>chapter.id)),omitted=[];
 assert.equal(shownIds.size,desk.chapters.length,'No duplicate visible chapters');
 for(const chapter of model.panorama.chapters){
  const published=chapter.kind==='news' ? chapter.news.length>0 : hasPublishedReportData(chapter.model);
  assert.equal(shownIds.has(chapter.id),published,chapter.id+': presentation includes published evidence and omits empty chapters');
  if(!published)omitted.push(chapter.id);
 }
 assert.equal(new Set(desk.signals.map(item=>item.id)).size,desk.signals.length);
 if(area!=='finance')assert(desk.chapters.every(chapter=>chapter.componentReport?.collection===area || chapter.kind==='news'),'No cross-area contamination');
 for(const signal of desk.signals){assert(Number.isFinite(signal.numericValue));assert(signal.value && signal.unit && signal.date);assert(desk.chapters.some(chapter=>chapter.id===signal.chapterId));assert(signal.points.every(point=>Number.isFinite(point.value) && point.date>='2020'));if(signal.change){assert(signal.baseDate<signal.date);const expected=signal.changeUnit==='pb' || signal.changeUnit==='p. p.' ? (signal.numericValue-signal.baseValue)*(signal.changeUnit==='pb' ? 100 : 1) : (signal.numericValue/signal.baseValue-1)*100;assert(Math.abs(signal.numericChange-expected)<1e-8,'Correct % / pb / percentage-point arithmetic');}if(signal.kind==='structural'){assert.equal(signal.cadence,'annual');assert(/^20\d{2}$/.test(signal.date));}}
 for(const chapter of desk.chapters.filter(item=>item.model)){const specialist=availablePresentationModel(weeklyReport(chapter.componentReport)),integrated=availablePresentationModel(chapter.model);assert.equal(integrated.results.length,specialist.results.length);assert.equal(integrated.visuals.length,specialist.visuals.length);for(const table of integrated.results)for(const row of table.rows)assert(row.every(cell=>!missingReportValue(cell)),'No empty table cells');}
 for(const chapter of desk.chapters){
  const component=chapter.componentReport;let original=snapshots[component.collection].reports.find(item=>item.key===component.key);
  if(original.panoramaParts)original=original.panoramaParts.find(item=>item.key===component.key);
  const independent=weeklyReport({...original,collection:component.collection});
  for(const field of ['results','visuals','newsExecutive'])assert.equal(JSON.stringify(chapter.model[field]),JSON.stringify(independent[field]),chapter.id+': full published '+field+' must match the independent report');
 }
 const weekly=weeklyReport({...report,analysisPeriod:'weekly'}).panorama;for(const signal of weekly.signals.filter(item=>item.kind==='market' && item.change))assert(Date.parse(signal.date)-Date.parse(signal.baseDate)>=7*86400000,'Weekly changes never reuse a daily base');
 for(const copy of [normalizeReport(createReportDraft(area,report).report),_test.executivePayload(report)]){const saved=weeklyReport(copy).panorama;assert.equal(saved.chapters.length,model.panorama.chapters.length);assert.deepEqual(saved.signals,model.panorama.signals,'Private save and download preserve exact signals');}
 const noCharts=weeklyReport({...report,personalization:{sections:{charts:false}}}).panorama;assert(noCharts.signals.every(item=>item.points.length===0));assert.equal(weeklyReport({...report,personalization:{sections:{indicators:false}}}).panorama.signals.length,0);assert.equal(weeklyReport({...report,personalization:{sections:{risks:false}}}).panorama.implications.length,0);
 const bytes=await _test.makeExecutivePdf(report.title,report),task=getDocument({data:new Uint8Array(bytes),useSystemFonts:true,isEvalSupported:false}),pdf=await task.promise;let text='',indexLinks=0,backLinks=0;
 for(let i=1;i<=pdf.numPages;i++){const page=await pdf.getPage(i),items=(await page.getTextContent()).items.filter(item=>item.str.trim());for(const item of items){assert(item.transform[4]>=20 && item.transform[4]+item.width<=page.view[2]-18,'No horizontal clipping: '+area+' / '+i+' / '+item.str);assert(item.transform[5]>=20,'No bottom overflow');}text+=items.map(item=>item.str).join(' ')+' ';const annotations=await page.getAnnotations();for(const annotation of annotations.filter(item=>item.dest)){const target=await pdf.getPageIndex(annotation.dest[0]);assert(target>=1 && target<pdf.numPages);if(target===1 && i>2)backLinks++;else indexLinks++;}}
 const expectedChapters=desk.chapters.length+(text.includes('Complemento gráfico') ? 1 : 0);
 assert.equal(indexLinks,expectedChapters,'Every index link targets a real chapter');assert.equal(backLinks,Math.max(0,pdf.numPages-2),'Every page after the index includes a return-to-index link');for(const signal of (['finance','mexico'].includes(area) ? desk.signals.slice(0,6) : desk.signals.slice(0,6))){assert(text.includes(signal.label));assert(text.includes(signal.value));}assert(text.includes('Implicaciones para el negocio'));assert(!/NaN|Infinity|\(cid:/.test(text));
 const cover=(await (await pdf.getPage(1)).getTextContent()).items.map(item=>item.str).join(' '),index=(await (await pdf.getPage(2)).getTextContent()).items.map(item=>item.str).join(' ');
 if(['finance','mexico','markets'].includes(area)){assert(cover.includes('EDICIÓN EJECUTIVA · HASTA 30 PÁGINAS') && cover.includes('CAPÍTULOS'),'Daily executive panoramas display the 30-page branded cover');assert(pdf.numPages<=30,'Daily executive panorama stays within 30 pages');}
 else{assert(cover.includes('EDICIÓN INTEGRAL') && cover.includes('CAPÍTULOS'),'A dedicated branded cover precedes the content');}
 assert(index.includes('Índice de contenidos'),'The index has a dedicated opening page');
 const outlines=await pdf.getOutline();assert.equal(outlines.length,expectedChapters+3,'Cover, index, executive opening and all chapters have PDF bookmarks');
 await fs.writeFile(folder+'/'+area+'.pdf',bytes);await fs.writeFile('output/pdf/panorama-completo-'+area+'.pdf',bytes);await fs.writeFile(folder+'/'+area+'.json',JSON.stringify(report));await task.destroy();
 const workbook=await makeReportWorkbook(report),rows=await publicXlsxSheet(workbook,'Señales del panorama',{maxRows:100,maxColumns:12});assert.equal(rows.length,desk.signals.length+1);for(const [index,signal] of desk.signals.entries())assert.equal(rows[index+1][1],signal.numericValue);await fs.writeFile(folder+'/'+area+'.xlsx',workbook);
 const weeklyBytes=await _test.makeExecutivePdf(report.title,{...report,analysisPeriod:'weekly'});assert(weeklyBytes.reportPageCount>3 && weeklyBytes.reportPageCount<=(['finance','mexico','markets'].includes(area) ? 30 : 200));await fs.writeFile(folder+'/'+area+'-semanal.pdf',weeklyBytes);
 results.push({area,canonicalChapters:model.panorama.chapters.length,chapters:desk.chapters.length,omittedEmptyChapters:omitted,signals:desk.signals.length,pages:pdf.numPages,weeklyPages:weeklyBytes.reportPageCount,bytes:bytes.length});console.log(JSON.stringify(results.at(-1)));
}
const stale={label:'WTI',symbol:'EIA-WTI-SPOT',last:{date:'2018-01-01',value:50},points:[],periods:{},cadence:'daily'};
assert.equal(panoramaSignals([{id:'test',componentReport:{collection:'markets'},model:{references:[stale]}}],{scope:'markets',cutoff:'2026-11-05T18:00:00Z'}).length,0,'Stale prices never enter the executive signals');
const foreign=finance.reports.find(item=>item.key==='overview').panoramaParts.find(part=>part.collection==='finance');assert.throws(()=>weeklyReport({...mexico.reports.find(item=>item.key==='mx_overview'),panoramaParts:[foreign]}),'A Mexico panorama cannot include finance components');
const {renderIndividualReportPdf}=require('../backend/lib/report-pdf-page-limit');let renders=0;
const largeModel={results:[{title:'Contenido completo',columns:['Referencia','Valor'],rows:Array.from({length:500},(_,i)=>['Fila '+i,i])}],visuals:[],metrics:[],blocks:[]},complete=Buffer.from('whole-report');Object.defineProperty(complete,'reportPageCount',{value:30});
assert.equal(await renderIndividualReportPdf({report:{panoramaMember:true,panoramaPrint:'complete'},model:largeModel,render:async model=>{renders++;assert.equal(model.results[0].rows.length,500);return complete;},renderCompact:()=>{throw Error('A complete chapter cannot select a smaller edition');}}),complete);assert.equal(renders,1,'Long chapters render once, without repeated compact editions');
await fs.writeFile(folder+'/validation.json',JSON.stringify(results,null,2));console.log('Tres panoramas: capítulos especializados intactos, señales verificables, periodos diferenciados, escenarios condicionales, índices PDF navegables y Excel numérico.');
