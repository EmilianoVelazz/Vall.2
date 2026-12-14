import {isPanorama} from './report-panorama.mjs';

export const PANORAMA_PDF_MAX_PAGES=30;
export const PANORAMA_PDF_VERSION=9;
export const DAILY_PANORAMA_MAX_PAGES=PANORAMA_PDF_MAX_PAGES;
export const DAILY_PANORAMA_PDF_VERSION=PANORAMA_PDF_VERSION;
export function isExecutivePanorama(report){
 const area=report.baseReport?.collection || report.collection;
 return isPanorama(report) && report.panoramaPrint!=='complete' && ['finance','mexico','markets'].includes(area) && report.panoramaParts.every(part=>!part?.collection || part.collection===area);
}
export function isDailyPanorama(report){
 const area=report.baseReport?.collection || report.collection;
 return isExecutivePanorama(report) && ['finance','mexico'].includes(area);
}
export function usesPanoramaVolumes(report){return isPanorama(report) && !isExecutivePanorama(report);}
