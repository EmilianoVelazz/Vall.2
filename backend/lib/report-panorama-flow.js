'use strict';
const {weeklyReport}=require('../../shared/report-weekly.mjs');
const {availablePresentationModel}=require('../../shared/report-available-data.mjs');
const {executivePrintEdition,distributedSelection}=require('../../shared/report-print-edition.mjs');
const {compactChartReadings}=require('../../shared/report-chart-layout.mjs');
const {reportHealth}=require('../../shared/report-health.mjs');
const {reportLayout}=require('./report-layout');
const {withDailyEvidence}=require('./report-daily-evidence');
const {makeCompanyDashboardPdf}=require('./report-company-dashboard-pdf');
const {makeFinancialNewsPdf}=require('./report-financial-news-pdf');
const {financeVisualSupplement}=require('../../shared/report-finance-visual-supplement.mjs');
const {mexicoVisualSupplement}=require('../../shared/report-mexico-visual-supplement.mjs');
const {marketsVisualSupplement}=require('../../shared/report-markets-visual-supplement.mjs');

// All chapters write into one native PDF stream. Text, tables and vector plots
// can use the preceding chapter's remaining space without cropping any page.
async function makePanoramaFlow(report,chapters,helpers,budget){
 const document=new helpers.PDFDocument({size:'A4',margins:{top:36,left:36,right:36,bottom:48},bufferPages:true,info:{Title:report.title,Author:'VALLNEWS'}});
 const chunks=[],flow={document,page:1,y:65,started:false,starts:[],ends:[]};
 const completed=new Promise((resolve,reject)=>{document.on('data',chunk=>chunks.push(chunk));document.on('error',reject);document.on('end',()=>resolve(Buffer.concat(chunks)));});
 const profiles=[{rows:12,charts:1},{rows:24,charts:2},{rows:40,charts:3},{rows:64,charts:4},{rows:100,charts:6},{rows:160,charts:8},{rows:160,charts:10},{rows:200,charts:12}];
 const area=report.baseReport?.collection || report.collection,supplement=area==='markets'?marketsVisualSupplement(report,chapters):area==='mexico'?mexicoVisualSupplement(report,chapters):financeVisualSupplement(report,chapters);
 try{
  for(const chapter of chapters){
   flow.chapterId=chapter.id;
   const input=withDailyEvidence({...chapter.componentReport,panoramaMember:true,panoramaPrint:'daily30',analysisPeriod:report.analysisPeriod,personalization:{...report.personalization,customTitle:chapter.label}}),complete=availablePresentationModel(weeklyReport(input,helpers.localization || {})),reserved=new Set(supplement.filter(page=>page.chapterKey===chapter.componentReport.key).flatMap(page=>page.visuals.map(visual=>visual.panoramaOriginalTitle))),model=reserved.size?{...complete,visuals:complete.visuals.filter(visual=>!reserved.has(visual.title))}:complete,layout=reportLayout(input),common={...helpers,panoramaFlow:flow,layout,pdfExecutiveFooter:()=>{},pdfWatermark:()=>{}};
   if(model.newsExecutive){
    const stories=distributedSelection(model.newsExecutive.stories,Math.max(2,budget*2),item=>item.topic),ids=new Set(stories.map(item=>item.id)),groups=model.newsExecutive.groups.flatMap(group=>{const kept=group.stories.filter(item=>ids.has(item.id));return kept.length?[{...group,stories:kept}]:[];});
    await makeFinancialNewsPdf(chapter.label,input,{...common,weekly:{...model,newsExecutive:{...model.newsExecutive,stories,groups}}});
   }else{
    let edition=executivePrintEdition(model,{...profiles[Math.max(0,Math.min(7,budget-1))],compactOptions:true},helpers.localization || {});
    if(edition.summaryPanels.length===3){const health=reportHealth(input);edition={...edition,summaryPanels:[...edition.summaryPanels,{heading:'Cobertura y vigencia',body:`${health.coverage?.available || 0}/${health.coverage?.total || 0} referencias con dato. Estado: ${health.label}. Último dato: ${health.asOf || 'No disponible'}. Cada referencia conserva su fecha, unidad y frecuencia.`}]};}
    const selected=new Set(edition.visuals.map(item=>item.title)),charts=compactChartReadings(edition.visuals);
    edition={...edition,visuals:charts.visuals,chartNotes:charts.notes,panoramaAdditionalVisuals:model.visuals.filter(item=>!selected.has(item.title) && !item.bondEuropeOverview && !item.bondInternationalOverview)};
    await makeCompanyDashboardPdf(chapter.label,{...input,title:chapter.label,metrics:edition.metrics,visuals:edition.visuals,tables:edition.results},{...common,weekly:edition});
   }
   flow.ends.push({id:chapter.id,page:flow.page-1,y:flow.y});
  }
  const extraChapters=[];
  if(supplement.length){
   const startPage=flow.page;
   for(const page of supplement){
    document.addPage();flow.page++;flow.started=false;flow.chapterId=area+'-visual-'+page.id;
    const firstPage=flow.page,input={...report,title:page.title,panoramaMember:true,panoramaPrint:'daily30',metrics:[],visuals:page.visuals,tables:[]};
    await makeCompanyDashboardPdf(page.title,input,{...helpers,panoramaFlow:flow,layout:reportLayout(report),pdfExecutiveFooter:()=>{},pdfWatermark:()=>{},weekly:{focusedMarket:true,sessionReport:true,panoramaVisualPage:page,summaryPanels:[],blocks:[],visuals:page.visuals}});
    if(flow.page!==firstPage)throw Object.assign(Error('Cada lámina del complemento debe ocupar una sola página.'),{code:'REPORT_CHART_LAYOUT_OVERFLOW'});
   }
   extraChapters.push({id:area+'-visual-supplement',label:area==='markets'?'Complemento gráfico · Insumos y proteínas':area==='mexico'?'Complemento gráfico · Economía y actividad estatal':'Complemento gráfico · Bolsas, tasas y divisas',area:area==='markets'?'Mercados':area==='mexico'?'México':'Finanzas',generatedAt:report.generatedAt,startPage,startY:65,endPage:flow.page-1});
  }
  document.end();return {buffer:await completed,starts:flow.starts,ends:flow.ends,extraChapters};
 }catch(error){document.end();await completed.catch(()=>{});throw error;}
}
module.exports={makePanoramaFlow};
