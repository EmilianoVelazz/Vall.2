'use strict';

const assert = require('assert');
const { buildDeterministicReview, normalizeModelReview, validateSniimSnapshot, projectFirstSaleToRegional } = require('../backend/ai/ml-unsupervised');

const snapshot = {
    sniim: {
        ts: Date.now(),
        cerdo: { norte: 48.5, centro: 46.2, sur: 47.8 },
        res: { norte: 110, centro: 105.5, sur: 108 },
        pollo: { norte: 42, centro: 38.5, sur: 40 },
        huevo: { norte: 35.5, centro: 32, sur: 34.5 },
        _meta: { source: 'SNIIM', real_time: false, type: 'STATIC_REFERENCE' },
    },
    commodities: {},
};

const issues = validateSniimSnapshot(snapshot.sniim);
assert(issues.some(issue => issue.code === 'NON_REALTIME_SOURCE'));
assert(!issues.some(issue => issue.code === 'OUT_OF_RANGE'));
const review = buildDeterministicReview(snapshot);
assert.equal(review.status, 'review_required');
assert.equal(review.approval.approved, false);
assert.equal(review.source.realTime, false);
const normalized = normalizeModelReview({
    assessments: [{ metric: 'cerdo.centro', severity: 'critical', reason: 'Diferencia relevante.' }],
    proposedRules: [{ condition: 'Cambio extremo', proposal: 'Solicitar revisión humana.' }],
});
assert.equal(normalized.assessments.length, 1);
assert.equal(normalized.proposedRules.length, 1);
console.log('Market review tests: OK');

for (const invalid of [null, '', false]) {
    const malformed = structuredClone(snapshot.sniim); malformed.cerdo.centro = invalid;
    assert(validateSniimSnapshot(malformed).some(issue => issue.metric === 'cerdo.centro' && issue.code === 'MISSING_VALUE'));
}

const projected = projectFirstSaleToRegional({
    ts: 1765000000000,
    data: {
        source: 'SNIIM · mercado nacional',
        prices: {
            pork: { states: [{ stateCode: 'SON', price: 44 }, { stateCode: 'JAL', price: 46 }, { stateCode: 'YUC', price: 48 }] },
            beef: { states: [{ stateCode: 'CHH', price: 82 }, { stateCode: 'PUE', price: 85 }, { stateCode: 'VER', price: 80 }] },
            chicken: { states: [{ stateCode: 'NLE', price: 54 }, { stateCode: 'CMX', price: 56 }, { stateCode: 'OAX', price: 58 }] },
            egg: { states: [{ stateCode: 'DUR', price: 36 }, { stateCode: 'GUA', price: 38 }, { stateCode: 'TAB', price: 40 }] },
        },
    },
});
assert.equal(projected._meta.real_time, true);
assert.equal(projected.cerdo.norte, 44);
assert.equal(projected.cerdo.centro, 46);
assert.equal(projected.cerdo.sur, 48);
assert.equal(validateSniimSnapshot(projected).length, 0);
