'use strict';
const {REPORT_PDF_MAX_PAGES,PROTEIN_PDF_MAX_PAGES,THREE_PAGE_BUDGETS,executivePrintEdition,distributedSelection}=require('../../shared/report-print-edition.mjs');
const {availablePresentationModel,availableReportTables,hasPublishedReportData}=require('../../shared/report-available-data.mjs');
function derivativePageAllowance(model){
 const rows=(model.results || []).filter(table=>table.derivatives && table.printGroup!=='commodity-cftc').reduce((total,table)=>total+table.rows.length,0);
 return Math.ceil(Math.max(0,rows-12)/14);
}

// Select complete evidence before rendering; never crop pages or shrink fonts.
// Complete Panorama chapters bypass individual edition budgets. Saved executive
// print requests retain their compact behavior for compatibility.
async function renderIndividualReportPdf({report,model,render,renderCompact=render,completeFirst=false,t=value=>value,source=value=>value}){
 const archivedTablesOnly=Boolean(model?.mexicoExecutive && !report?.sourceSnapshot && !model?.results?.length && availableReportTables(report?.tables,{t,source}).length);
 if(!hasPublishedReportData(model) && !archivedTablesOnly)throw Object.assign(Error(t('No hay datos publicados para generar este informe.')),{status:422,code:'REPORT_DATA_UNAVAILABLE'});
 model=availablePresentationModel(model,{t,source});
 if(report.panoramaMember && report.panoramaPrint==='daily30'){
  const maxPages=Math.max(1,Math.min(8,report.panoramaPageBudget || 8));
  if(model.newsExecutive){
   for(let count=model.newsExecutive.stories.length;count>=1;count--){
    const stories=distributedSelection(model.newsExecutive.stories,count,item=>item.topic),ids=new Set(stories.map(item=>item.id)),groups=model.newsExecutive.groups.flatMap(group=>{const selected=group.stories.filter(item=>ids.has(item.id));return selected.length?[{...group,stories:selected}]:[];});
    const pdf=await render({...model,newsExecutive:{...model.newsExecutive,stories,groups}});if(pdf.reportPageCount<=maxPages)return pdf;
   }
  }else{
   for(const budget of [{rows:200,charts:12},{rows:160,charts:10},{rows:160,charts:8},{rows:160,charts:6},{rows:100,charts:4},{rows:64,charts:3},{rows:40,charts:2},{rows:24,charts:1},{rows:12,charts:1}]){
    const edition=executivePrintEdition(model,budget,{source,t}),selected=new Set(edition.visuals.map(visual=>visual.title));
    const pdf=await renderCompact({...edition,panoramaAdditionalVisuals:model.visuals.filter(visual=>!selected.has(visual.title))});if(pdf.reportPageCount<=maxPages)return pdf;
   }
  }
  throw Object.assign(Error('No se pudo preparar el capítulo ejecutivo dentro del presupuesto legible de páginas.'),{code:'REPORT_PANORAMA_CHAPTER_LIMIT',status:422});
 }
 if(report.panoramaMember && report.panoramaPrint!=='executive')return render(model);
 const isGlobalProtein=Boolean(model.commodityExecutive?.key==='proteins' && report?.proteinScope!=='US_ONLY');
 const isProtein=model.commodityExecutive?.key==='proteins';
 // Official bulletins contain multiple monthly option series per product.
 // Reserve readable pages for those mandatory rows instead of failing or
 // dropping contracts when the source publishes more than the seed sample.
 const derivativePages=derivativePageAllowance(model);
 const traceabilityPages=report.executiveBrief?.traceability ? 1 : 0;
 const maxBudgetPages=(isProtein ? PROTEIN_PDF_MAX_PAGES : model.bondExecutive ? 5 : model.equityExecutive ? 4 : REPORT_PDF_MAX_PAGES)+derivativePages+traceabilityPages;
 // Executive Mexico chapters use the same executive distribution as their
 // individual editions, keeping a small FX table beside the equities board.
 const mexicoChapter=report.panoramaMember && report.panoramaPrint==='executive' && model.mexicoExecutive;
 if(completeFirst && !mexicoChapter){const limit=model.newsExecutive ? REPORT_PDF_MAX_PAGES : maxBudgetPages;const pdf=await render(model);if(model.fxExecutive || pdf.reportPageCount<=limit)return pdf;}
 // Keep the sovereign curve and all core funding rates. International countries
 // share a compact board instead of separate global and European appendices.
 if(model.bondExecutive?.international?.references.length){
  const edition={...model,bondExecutive:{...model.bondExecutive,compactInternational:true}};
  const pdf=await render(edition);if(pdf.reportPageCount<=maxBudgetPages)return pdf;
 }
 if(model.newsExecutive){
  const maxNewsPages=REPORT_PDF_MAX_PAGES;
  let low=1,high=model.newsExecutive.stories.length-1,bestPdf=null;
  while(low<=high){
   const count=Math.ceil((low+high)/2);
   const stories=distributedSelection(model.newsExecutive.stories,count,item=>item.topic),ids=new Set(stories.map(item=>item.id)),groups=model.newsExecutive.groups.flatMap(group=>{const selected=group.stories.filter(item=>ids.has(item.id));return selected.length ? [{...group,stories:selected}] : [];}),edition={...model,newsExecutive:{...model.newsExecutive,stories,groups,sourceCount:new Set(stories.map(item=>item.source)).size}};
   const pdf=await render(edition);
   if(pdf.reportPageCount<=maxNewsPages){bestPdf=pdf;low=count+1;}
   else{high=count-1;}
  }
  if(bestPdf)return bestPdf;
 }else{
  const budgets=model.proteinPurchasing ? [{rows:64,charts:6,selectPrices:true},{rows:56,charts:6,selectPrices:true},{rows:48,charts:6,selectPrices:true},{rows:40,charts:6,selectPrices:true},{rows:32,charts:5,selectPrices:true},{rows:24,charts:4,selectPrices:true}] : isProtein ? [{rows:120,charts:4,selectPrices:true},{rows:96,charts:4,selectPrices:true},{rows:80,charts:4,selectPrices:true},{rows:64,charts:3,selectPrices:true},{rows:48,charts:3,selectPrices:true},{rows:32,charts:3,selectPrices:true},{rows:16,charts:2,selectPrices:true},...THREE_PAGE_BUDGETS] : model.mexicoExecutive ? [{rows:1000,charts:2},...THREE_PAGE_BUDGETS] : THREE_PAGE_BUDGETS;
  for(const budget of budgets){
   const edition=executivePrintEdition(model,budget,{source,t});
   if(model.mexicoExecutive)edition.mexicoAdditionalVisuals=model.visuals.filter(visual=>!edition.visuals.some(selected=>selected.title===visual.title));
   const pdf=await renderCompact(edition);
   if(pdf.reportPageCount<=maxBudgetPages){
    if(!model.proteinPurchasing && !isGlobalProtein && model.commodityExecutive?.key==='proteins' && pdf.reportPageCount>1){
     for(const charts of [3,2].filter(count=>count<edition.visuals.length)){
      const balanced=executivePrintEdition(model,{...budget,charts,selectPrices:true},{source,t});
      if(JSON.stringify(balanced.results)!==JSON.stringify(edition.results))continue;
      const shorter=await renderCompact(balanced);if(shorter.reportPageCount<pdf.reportPageCount)return shorter;
     }
    }
    if(model.annualReport && (report.baseReport?.key || report.key)==='fx' && pdf.reportPageCount>1){
     for(const charts of [2,1].filter(count=>count<edition.visuals.length)){
      const balanced=executivePrintEdition(model,{...budget,charts},{source,t});
      if(JSON.stringify(balanced.results)!==JSON.stringify(edition.results))continue;
      const shorter=await renderCompact(balanced);if(shorter.reportPageCount<pdf.reportPageCount)return shorter;
     }
    }
    if(model.mexicoExecutive && pdf.reportPageCount>1 && edition.visuals.length>2){
     const balanced=executivePrintEdition(model,{...budget,charts:2},{source,t});
     if(balanced.visuals.length<edition.visuals.length && JSON.stringify(balanced.results)===JSON.stringify(edition.results)){
      const shorter=await renderCompact(balanced);if(shorter.reportPageCount<pdf.reportPageCount)return shorter;
     }
    }
    return pdf;
   }
  }
 }
 throw Error(derivativePages ? t('No se pudo componer un PDF legible con todas las series de derivados.') : t(isProtein ? 'No se pudo componer un informe de proteínas legible de hasta seis páginas.' : 'No se pudo componer un PDF legible de hasta tres páginas.'));
}
module.exports={renderIndividualReportPdf,derivativePageAllowance};
