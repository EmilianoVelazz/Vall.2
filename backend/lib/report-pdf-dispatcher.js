'use strict';

const { makeCompanyDashboardPdf } = require('./report-company-dashboard-pdf');
const { renderIndividualReportPdf } = require('./report-pdf-page-limit');

function resolveWeeklyModel(report, layout, daily) {
    return layout?.composition === 'weekly-sheet'
        || daily?.annualReport
        || (!report?.aiEdition && !report?.editionId && daily?.results?.length)
        ? daily
        : null;
}

async function dispatchExecutiveReportPdf({
    title,
    report,
    layout,
    daily,
    helpers,
    renderPart,
    t,
    source,
}) {
    const weekly = resolveWeeklyModel(report, layout, daily);
    const chartGeometry = await import('../../shared/report-chart-geometry.mjs');
    const enrichedHelpers = { ...helpers, layout, chartGeometry };

    if (weekly?.panorama) {
        return require('./report-panorama-pdf').makePanoramaPdf(title, report, {
            weekly,
            chartGeometry,
            PDFDocument: helpers.PDFDocument,
            pdfPersonalization: helpers.pdfPersonalization,
            pdfPageHeader: helpers.pdfPageHeader,
            pdfExecutiveFooter: helpers.pdfExecutiveFooter,
            localization: helpers.localization,
            renderPart,
        });
    }

    const renderCompact = async edition => {
        const { compactChartReadings } = await import('../../shared/report-chart-layout.mjs');
        const charts = compactChartReadings(edition.visuals || []);
        const model = { ...edition, visuals: charts.visuals, chartNotes: charts.notes };
        const metrics = (model.metrics?.length ? model.metrics : daily.metrics) || report.metrics;
        const extraTables = report.userEdition && !report.baseReport
            ? (report.tables || []).filter(table => !model.results?.some(result => result.title === table.title))
            : [];
        const tables = model.results?.length
            ? [...model.results, ...extraTables]
            : (model.tables?.length ? model.tables : report.tables);
        return makeCompanyDashboardPdf(
            title,
            { ...report, metrics, visuals: model.visuals, tables },
            { ...enrichedHelpers, weekly: model, causes: daily.causes },
        );
    };

    const render = edition => {
        const specialized = { ...enrichedHelpers, weekly: edition };
        if (edition?.newsExecutive) {
            return require('./report-financial-news-pdf').makeFinancialNewsPdf(title, report, specialized);
        }
        if (edition?.equityExecutive && !report.personalization?.customized) {
            return require('./report-equity-executive-pdf').makeEquityExecutivePdf(title, report, specialized);
        }
        if (edition?.bondExecutive && !report.personalization?.customized) {
            return require('./report-bond-executive-pdf').makeBondExecutivePdf(title, report, specialized);
        }
        if (edition?.fxExecutive && !report.personalization?.customized) {
            return require('./report-fx-executive-pdf').makeFxExecutivePdf(title, report, specialized);
        }
        return renderCompact(edition);
    };

    if (weekly) {
        return renderIndividualReportPdf({
            report,
            model: weekly,
            render,
            renderCompact,
            ...(t ? { t } : {}),
            ...(source ? { source } : {}),
            completeFirst: Boolean(
                weekly.newsExecutive
                || weekly.equityExecutive
                || weekly.bondExecutive
                || weekly.fxExecutive
                || report.panoramaMember,
            ),
        });
    }

    return makeCompanyDashboardPdf(title, report, { ...enrichedHelpers, weekly, causes: daily.causes });
}

module.exports = { dispatchExecutiveReportPdf, resolveWeeklyModel };
