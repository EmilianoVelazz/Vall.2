'use strict';
function normalizeNumericToken(token) {
    let normalized = String(token || '').trim();
    if (!normalized) return '';
    const hasComma = normalized.includes(',');
    const hasDot = normalized.includes('.');
    if (hasComma && hasDot) {
        if (normalized.lastIndexOf(',') > normalized.lastIndexOf('.')) {
            normalized = normalized.replace(/\./g, '').replace(',', '.');
        } else {
            normalized = normalized.replace(/,/g, '');
        }
    } else if (hasComma) {
        if (/^\d{1,3}(?:,\d{3})+$/.test(normalized)) normalized = normalized.replace(/,/g, '');
        else normalized = normalized.replace(/,/g, '.');
    } else if (hasDot) {
        if (/^\d{1,3}(?:\.\d{3}){2,}$/.test(normalized)) normalized = normalized.replace(/\./g, '');
    }
    if (normalized.includes('.')) {
        normalized = normalized.replace(/(\.\d*?[1-9])0+$/, '$1').replace(/\.0+$/, '');
    }
    return normalized;
}
function numericTokens(value) {
    return new Set((String(value).match(/\d+(?:[.,]\d+)*/g)||[]).map(normalizeNumericToken).filter(Boolean));
}
module.exports={numericTokens,normalizeNumericToken};
