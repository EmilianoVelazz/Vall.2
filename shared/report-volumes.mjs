export const REPORT_VOLUME_PAGES = 25;
export function reportVolumeRanges(totalPages) {
  if (!Number.isInteger(totalPages) || totalPages < 1) return [];
  return Array.from({ length: Math.ceil(totalPages / REPORT_VOLUME_PAGES) }, (_, index) => ({
    number: index + 1, firstPage: index * REPORT_VOLUME_PAGES + 1,
    lastPage: Math.min(totalPages, (index + 1) * REPORT_VOLUME_PAGES),
    pageCount: Math.min(REPORT_VOLUME_PAGES, totalPages - index * REPORT_VOLUME_PAGES),
  }));
}
export function reportVolumeArchiveName(name) {
  return String(name).replace(/\.pdf$/i, '').slice(0, 90) + '-tomos.zip';
}
