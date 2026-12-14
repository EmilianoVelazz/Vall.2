'use strict';

const { MODEL_VERSION } = require('./protein-forecast-policy');
const CALIBRATED_VARIANT = 'causal_calibration_gated_12_2pct';
const variantFor = artifact => artifact?.forecasts?.some(s =>
    (s.horizons || []).some(h => h.validation?.probabilityCalibration?.selectionProtocol))
    ? CALIBRATED_VARIANT : 'uncalibrated_or_legacy';

function usableProteinAudit(audit, { artifact, now = Date.now() } = {}) {
    const s = audit?.summary, stamp = Date.parse(audit?.generatedAt);
    if (!s || audit.schemaVersion !== 1 || !['local_prospective_journal', 'database_prospective'].includes(audit.origin)
        || audit.testOnly || audit.synthetic || !Number.isFinite(stamp) || stamp > now || now - stamp > 14 * 86400000
        || s.modelVersion !== (artifact?.version || MODEL_VERSION)
        || s.evaluationScope !== 'prospective_current_model_only'
        || !Number.isInteger(s.totalEvaluated) || s.totalEvaluated < 0
        || !s.variant || (artifact && s.variant !== variantFor(artifact))) return false;
    if (artifact?.localOnly === true && audit.localOnly !== true) return false;
    if ((audit.origin === 'local_prospective_journal') !== (audit.localOnly === true)) return false;
    if ([audit.recentEvaluations, audit.calibrationRecords].some(rows => rows != null && !Array.isArray(rows))) return false;
    return ![...(audit.recentEvaluations || []), ...(audit.calibrationRecords || [])].some(r => !r || typeof r !== 'object' || r.synthetic || r.testOnly
        || /^(SYNTHETIC|FIXTURE|TEST)(?:$|[-_:])/i.test(String(r.symbol || '')));
}

module.exports = { CALIBRATED_VARIANT, variantFor, usableProteinAudit };
