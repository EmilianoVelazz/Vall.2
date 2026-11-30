'use strict';
const fs=require('node:fs');
const path=require('node:path');
const PDFDocument=require('pdfkit');
const {dispatchExecutiveReportPdf,resolveWeeklyModel}=require('./report-pdf-dispatcher');
const {reportLayout}=require('./report-layout');
const {reportBrandHeader,reportBrandFooter}=require('./report-branding');

let cachedJpFonts=null;
function jpFonts() {
    if(!cachedJpFonts) {
        cachedJpFonts={
            regular:fs.readFileSync(path.join(__dirname,'../../assets/fonts/noto-jp/NotoSansJP-Regular.otf')),
            bold:fs.readFileSync(path.join(__dirname,'../../assets/fonts/noto-jp/NotoSansJP-Bold.otf')),
        };
    }
    return cachedJpFonts;
}

function localizedPdfDocument(localization) {
    const {language,locale}=localization;
    return class ReportDocument extends PDFDocument {
        constructor(options) {super({...options,lang:locale});}
        font(source,family,size) {
            if(language==='ja' && /^Helvetica/.test(source)) {
                const fonts=jpFonts();
                source=source.includes('Bold') ? fonts.bold : fonts.regular;
            }
            return super.font(source,family,size);
        }
    };
}
async function makeLocalizedReportPdf(title,report,localization,watermark) {
    const labels=localization.t;
    localization={...localization,t:(text,parameters)=>report.causeText?.[text] || labels(text,parameters)};
    const {t}=localization;
    const layout=reportLayout(report) || {collection:'mine',key:'manual',label:report.title,collectionLabel:'Mis informes',chartHeading:'Gráficas del informe'};
    const pdfPersonalization=value=>({audience:t('Comité directivo'),horizon:t('Corte actual'),confidentialityLabel:t('Uso interno'),...value.personalization});
    const pdfPageHeader=(document,label)=>reportBrandHeader(document,label,{t});
    const pdfExecutiveFooter=(document,page)=>{
        if(report.panoramaMember)return;
        reportBrandFooter(document,page,{t});
    };
    report=require('./report-daily-evidence').withDailyEvidence(report);
    const daily=(await import('../../shared/report-weekly.mjs')).weeklyReport(report,{t:localization.t,source:localization.source,number:value=>localization.t(value.toLocaleString('es-MX',{maximumFractionDigits:5}))});
    const weekly=resolveWeeklyModel(report,layout,daily);
    const pdfWatermark=document=>{
        if(report.panoramaMember || weekly?.commodityExecutive || weekly?.mexicoExecutive)return;
        for(const [index,data] of (localization.images || []).entries()) {
            document.addPage();const x=document.page.margins.left,width=document.page.width-x-document.page.margins.right;
            document.font('Helvetica-Bold').fontSize(11).text(`${t('Gráfica')} ${index+1}`,x,document.y,{width});document.moveDown();
            document.image(data,x,document.y,{fit:[width,document.page.height-document.y-85],align:'center'});
        }
        watermark(document);
    };
    const helpers={PDFDocument:localizedPdfDocument(localization),pdfPersonalization,pdfPageHeader,pdfExecutiveFooter,pdfWatermark,localization};
    return dispatchExecutiveReportPdf({
        title,
        report,
        layout,
        daily,
        helpers,
        renderPart:(partTitle,part)=>makeLocalizedReportPdf(partTitle,part,localization,watermark),
        t,
        source:localization.source,
    });
}
module.exports={makeLocalizedReportPdf};
