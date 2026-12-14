'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { CACHE_DIR } = require('../lib/config');
const { usableProteinAudit } = require('./protein-audit-policy');
const AUDIT_FILE = path.join(CACHE_DIR, 'protein-ml-closed-loop-audit.json');

function readAudit() {
    try {
        const file = fs.existsSync(AUDIT_FILE) ? AUDIT_FILE : path.join(__dirname, '../cache/protein-ml-closed-loop-audit.json');
        if (fs.statSync(file).size > 2 * 1024 * 1024) return null;
        return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch { return null; }
}

const metric = (value, min = -Infinity, max = Infinity) =>
    typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max ? value : null;

function proteinProspectiveSummary(artifact, { now = Date.now(), audit } = {}) {
    if (!artifact?.version) return null;
    const source = audit !== undefined ? audit : readAudit();
    const summary = source?.summary;
    if (!usableProteinAudit(source, { artifact, now })) return null;
    return {
        modelVersion: summary.modelVersion,
        variant: summary.variant || null,
        checkedAt: source.generatedAt,
        scope: 'protein_model_current_version',
        origin: source.localOnly ? 'local_prospective_journal' : 'shared_prospective_audit',
        evaluated: summary.totalEvaluated,
        directionalEvaluations: metric(summary.directionalEvaluations, 0, summary.totalEvaluated),
        futureTargets: metric(summary.futureTargets, 0),
        directionalHitRatePct: metric(summary.directionalHitRatePct, 0, 100),
        conformal80CoveragePct: metric(summary.conformal80CoveragePct, 0, 100),
        baselineImprovementPct: metric(summary.baselineImprovementPct, -Infinity, 100),
        avgMapePct: metric(summary.avgMapePct, 0),
        avgBrierScore: metric(summary.avgBrierScore, 0, 1),
        evidenceStatus: summary.totalEvaluated >= 30 ? 'monitoring' : 'insufficient_sample',
        note: 'Resultados observados de la versión de VALL-Proteínas; no todas las series del informe tienen resultados evaluados. Una muestra pequeña no demuestra una mejora sostenida.',
    };
}

module.exports = { proteinProspectiveSummary };
