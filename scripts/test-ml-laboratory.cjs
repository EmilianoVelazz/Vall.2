'use strict';
process.env.NODE_ENV = 'test';
const assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { MODEL_VERSION, VALIDATION_PROTOCOL } = require('../backend/ml/protein-forecast-policy');
const { hash, emptyLaboratory, captureForecasts, reviewForecasts, compareModels, artifactForecasts } = require('../backend/ml/ml-laboratory');
const { createMlOperationsStore } = require('../backend/ml/ml-operations-store');
const { buildMlHealth } = require('../backend/ml/ml-health');
const now = Date.parse('2026-12-10T12:00:00Z');
const date = ms => new Date(ms).toISOString().slice(0, 10);
const series = { symbol: 'MX-EGG', label: 'Huevo México', species: 'huevo', region: 'MX', countryCode: 'MX', country: 'México',
    market: 'Veracruz', basis: 'Mayoreo', source: 'Fuente pública', unit: 'MXN/kg', cadence: 'weekly' };
function artifact(cutoff, value, recipe, target, probability = 80) {
    return { version: MODEL_VERSION, validationProtocol: VALIDATION_PROTOCOL, localOnly: true, trainingRecipeHash: recipe.repeat(64),
        generatedAt: new Date(Date.parse(cutoff) + 12 * 3600000).toISOString(), forecasts: [{ ...series, lastDate: cutoff, lastValue: 100,
            horizons: [{ code: '1w', targetDate: target, eligible: true, projectedValue: value, probUpPct: probability, low80: 80, high80: 120, validation: { protocol: VALIDATION_PROTOCOL } }] }] };
}
const results = [];
function check(name, run) { run(); results.push({ name, passed: true }); }
const current = artifact('2026-12-10', 104, 'a', '2026-12-17', 65), candidate = artifact('2026-12-10', 108, 'b', '2026-12-17');
function historical(state, a, b, total = 36) {
    const points = [{ date: '2025-12-01', value: 100 }];
    for (let i = 0; i < total; i++) {
        const origin = Date.parse('2026-01-01') + i * 7 * 86400000, cutoff = date(origin), target = date(origin + 4 * 86400000), up = i % 2 === 0;
        const actual = up ? 110 : 90;
        const first = artifact(cutoff, up ? 104 : 96, 'a', target, up ? 65 : 35);
        const second = artifact(cutoff, up ? 108 : 92, 'b', target, up ? 80 : 20);
        state = captureForecasts(state, { family: 'protein', modelId: a, artifact: first, now: origin + 13 * 3600000 });
        state = captureForecasts(state, { family: 'protein', modelId: b, artifact: second, now: origin + 13 * 3600000 });
        points.push({ date: target, value: actual });
    }
    return { state: reviewForecasts(state, { catalogs: { protein: [{ ...series, points }] }, now }), points };
}
let state = emptyLaboratory();
state.models = { a: { id: 'a', family: 'protein' }, b: { id: 'b', family: 'protein' } };
state.experiments.protein = { activeModelId: 'a', candidateModelId: 'b' };
check('Captura previa al objetivo e inmutabilidad', () => {
    const registered = captureForecasts(state, { family: 'protein', modelId: 'a', artifact: current, now });
    const changed = artifact('2026-12-10', 999, 'a', '2026-12-17');
    const again = captureForecasts(registered, { family: 'protein', modelId: 'a', artifact: changed, now: now + 1000 });
    assert.equal(again.predictions.length, 1); assert.equal(again.predictions[0].value, 104);
    assert.equal(captureForecasts(state, { family: 'protein', modelId: 'a', artifact: current, now: Date.parse('2026-12-18') }).predictions.length, 0);
});
const history = historical(state, 'a', 'b');
check('Ventaja comparada contra dos referencias', () => {
    const comparison = compareModels(history.state, 'protein', now);
    assert.equal(comparison.pairs, 36); assert(comparison.promotion.eligible);
    assert(comparison.candidateScore.mapePct < comparison.activeScore.mapePct);
    assert(comparison.candidateScore.mapePct < comparison.baselineScore.mapePct);
    assert.equal(comparison.speciesHorizon.length, 1);
    assert.deepEqual(
        { species: comparison.speciesHorizon[0].species, horizon: comparison.speciesHorizon[0].horizon,
            markets: comparison.speciesHorizon[0].markets, marketsWithPairs: comparison.speciesHorizon[0].marketsWithPairs,
            pairs: comparison.speciesHorizon[0].pairs },
        { species: 'huevo', horizon: '1w', markets: 1, marketsWithPairs: 1, pairs: 36 },
    );
    assert(comparison.speciesHorizon[0].improvementVsActivePct > 0);
    assert(comparison.speciesHorizon[0].improvementVsBaselinePct > 0);
});
check('Muestra pequeña, errores peores y calibración degradada bloquean activación', () => {
    assert(!compareModels(historical(state, 'a', 'b', 3).state, 'protein', now).promotion.eligible);
    const worse = structuredClone(history.state);
    for (const p of worse.predictions.filter(p => p.modelId === 'b')) p.value = 150;
    assert(!compareModels(worse, 'protein', now).promotion.eligible);
    const probability = structuredClone(history.state);
    for (const p of probability.predictions.filter(p => p.modelId === 'b')) p.probability = .5;
    assert(compareModels(probability, 'protein', now).promotion.reasons.includes('probabilities_regressed'));
    const untested = structuredClone(history.state);
    untested.predictions.push({ ...untested.predictions[0], id: 'new-market', identity: 'new-identity', symbol: 'MX-NEW', window: 'new-window', modelId: 'b' });
    assert(compareModels(untested, 'protein', now).promotion.reasons.includes('insufficient_market_samples'), 'Un mercado sin pareja no puede ocultarse tras el buen resultado de otros.');
});
check('Unidades, predicciones tardías y fechas futuras no acreditan ventaja', () => {
    const changed = structuredClone(history.state);
    for (const p of changed.predictions.filter(p => p.modelId === 'b')) p.firstSeenAt = '2027-01-01';
    assert.equal(compareModels(changed, 'protein', now).pairs, 0);
    const future = structuredClone(history.state);
    for (const e of future.evaluations) e.recordedAt = '2027-01-01';
    assert.equal(compareModels(future, 'protein', now).pairs, 0);
    const mismatch = reviewForecasts({ ...history.state, evaluations: [] }, { catalogs: { protein: [{ ...series, unit: 'USD/kg', points: history.points }] }, now });
    assert.equal(mismatch.evaluations.length, 0);
});
check('Revisiones se excluyen y la evaluación original no se reescribe', () => {
    const revised = reviewForecasts(history.state, { catalogs: { protein: [{ ...series, points: history.points.map((p, i) => i === 1 ? { ...p, value: 999 } : p) }] }, now });
    assert.equal(revised.revisions.length, 2); assert.equal(revised.evaluations[0].actual, history.state.evaluations[0].actual);
    assert.equal(compareModels(revised, 'protein', now).pairs, 35);
});
check('Ventanas solapadas no inflan la muestra', () => {
    const repeated = structuredClone(history.state), original = repeated.predictions[0], ev = repeated.evaluations[0];
    for (const p of history.state.predictions.slice(0, 2)) {
        const id = p.id + '-overlap', window = 'overlap';
        repeated.predictions.push({ ...p, id, window, cutoff: date(Date.parse(original.cutoff) + 86400000) });
        repeated.evaluations.push({ ...ev, predictionId: id });
    }
    assert.equal(compareModels(repeated, 'protein', now).pairs, 36);
});
check('El desglose pareado separa cada especie y horizonte', () => {
    const separated = structuredClone(history.state);
    for (const prediction of separated.predictions) {
        prediction.symbol = 'MX-SNIIM-HUEVO-VER';
        delete prediction.species;
    }
    const legacyComparison = compareModels(separated, 'protein', now);
    assert.equal(legacyComparison.speciesHorizon[0].species, 'huevo', 'Legacy windows infer species from their canonical protein symbol.');
    const originals = [...separated.predictions];
    for (const prediction of originals) {
        const id = prediction.id + '-pork-2w';
        separated.predictions.push({ ...prediction, id, symbol: 'MX-PORK', species: 'cerdo', identity: 'pork-identity',
            horizon: '2w', window: prediction.window + '-pork-2w' });
        const evaluation = separated.evaluations.find(row => row.predictionId === prediction.id);
        if (evaluation) separated.evaluations.push({ ...evaluation, predictionId: id });
    }
    const comparison = compareModels(separated, 'protein', now);
    assert.equal(comparison.speciesHorizon.length, 2);
    assert.deepEqual(comparison.speciesHorizon.map(row => `${row.species}:${row.horizon}:${row.pairs}`), ['cerdo:2w:36', 'huevo:1w:36']);
});
check('Finanzas y materias primas conservan objetivos y referencias comparables', () => {
    let general = emptyLaboratory();
    general.models = { a: { id: 'a', family: 'general' }, b: { id: 'b', family: 'general' } };
    general.experiments.general = { activeModelId: 'a', candidateModelId: 'b' };
    const asset = { symbol: 'ZC=F', label: 'Maíz', unit: 'USD/ton', source: 'Fuente pública', interval: '1d', cutoff: '2026-12-09', lastValue: 100 };
    const model = value => ({ generatedAt: '2026-12-10T12:00:00Z', assets: [{ ...asset, horizons: [{ horizon: 3, eligible: true, forecast: { value, lowerBound: 80, upperBound: 120 } }] }] });
    for (const [id, value] of [['a', 104], ['b', 108]]) general = captureForecasts(general, { family: 'general', modelId: id, artifact: model(value), now });
    assert.equal(general.predictions[0].targetAt, '2026-12-14');
    general = reviewForecasts(general, { catalogs: { general: [{ ...asset, points: [{ date: '2026-12-14', value: 110 }] }] }, now: Date.parse('2026-12-15') });
    const comparison = compareModels(general, 'general', Date.parse('2026-12-15'));
    assert.equal(comparison.pairs, 1); assert.equal(comparison.candidateScore.brier, null);
    assert(comparison.candidateScore.mapePct < comparison.activeScore.mapePct); assert(!comparison.promotion.eligible);
    const arx = model(104);
    arx.multivariateModels = [{ id: 'ARX-CORN', target: 'ZC=F', eligible: true, cutoff: '2026-12-09', lastValue: 100,
        horizon: 3, forecast: { value: 105, lowerBound: 80, upperBound: 120 } }];
    const signals = artifactForecasts('general', arx, now);
    assert.equal(signals.length, 2); assert(signals.some(s => s.horizon === 'ARX 3'));
});

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vall-ml-lab-'));
try {
    const save = (name, value) => fs.writeFileSync(path.join(root, name), JSON.stringify(value));
    save('protein-ml-forecasts.json', current); save('protein-ml-training-corpus.json', { seriesCatalog: [{ ...series, points: [{ date: '2026-12-10', value: 100 }] }] });
    const store = createMlOperationsStore({ folder: root, localOnly: () => true });
    check('Un despliegue nuevo muestra el modelo activo sin inventar historial ni escribir', () => {
        const readonly = createMlOperationsStore({ folder: root, localOnly: () => false });
        const before = fs.existsSync(path.join(root, 'ml-laboratory.json'));
        const view = readonly.summary(now).families[0];
        assert.equal(view.active.version, MODEL_VERSION); assert.equal(view.pairs, 0); assert(!view.candidate);
        assert.equal(fs.existsSync(path.join(root, 'ml-laboratory.json')), before);
    });
    check('El candidato no sustituye al modelo activo', () => {
        store.registerCandidate('protein', candidate, now);
        assert.equal(hash(JSON.parse(fs.readFileSync(path.join(root, 'protein-ml-forecasts.json')))), hash(current));
        const summary = store.summary(now).families[0];
        assert.equal(summary.pairs, 0); assert(summary.pending > 0);
        assert.throws(() => store.swap({ family: 'protein', expectedRevision: hash(candidate), now }), e => e.status === 409);
    });
    let stored = store.readState(), experiment = stored.experiments.protein;
    stored = historical(stored, experiment.activeModelId, experiment.candidateModelId).state;
    save('ml-laboratory.json', stored);
    check('Un candidato antiguo no se activa aunque su historial sea favorable', () => {
        assert(store.summary(now + 40 * 3600000).families[0].promotion.reasons.includes('candidate_stale'));
        assert.throws(() => store.swap({ family: 'protein', expectedRevision: hash(candidate), now: now + 40 * 3600000 }), e => e.status === 409);
    });
    check('Activación condicionada y reversión verificable', () => {
        store.swap({ family: 'protein', expectedRevision: hash(candidate), now });
        assert.equal(hash(JSON.parse(fs.readFileSync(path.join(root, 'protein-ml-forecasts.json')))), hash(candidate));
        const ready = store.summary(now).families[0]; assert(ready.rollbackAvailable);
        store.swap({ family: 'protein', expectedRevision: ready.rollbackRevision, rollback: true, now });
        assert.equal(hash(JSON.parse(fs.readFileSync(path.join(root, 'protein-ml-forecasts.json')))), hash(current));
        assert(store.readState().history.some(e => e.action === 'rolled_back'));
    });
    check('Modelos modificados, referencias obsoletas y acceso no local se rechazan', () => {
        assert.throws(() => store.swap({ family: 'protein', expectedRevision: '0'.repeat(64), rollback: true, now }), e => e.status === 409);
        assert.throws(() => store.registerCandidate('protein', { ...candidate, version: 'old' }, now));
        assert.throws(() => store.registerCandidate('../../escape', candidate, now));
        const readonly = createMlOperationsStore({ folder: root, localOnly: () => false });
        assert.throws(() => readonly.review(now), e => e.status === 403);
        assert.throws(() => readonly.swap({ family: 'protein', expectedRevision: hash(candidate), now }), e => e.status === 403);
    });
    check('Recuperación de una activación interrumpida', () => {
        let pending = store.readState(); const exp = pending.experiments.protein;
        const next = { ...exp, activeModelId: exp.rollbackModelId };
        pending.pendingSwap = { family: 'protein', previousRevision: hash(current), nextRevision: hash(candidate), nextExperiment: next,
            event: { action: 'recovered_fixture', family: 'protein' } };
        save('ml-laboratory.json', pending); save('protein-ml-forecasts.json', candidate);
        store.review(now);
        pending = store.readState(); assert(!pending.pendingSwap); assert(pending.history.some(e => e.action === 'recovered_fixture'));
    });
} finally {
    assert(path.dirname(root) === os.tmpdir() && path.basename(root).startsWith('vall-ml-lab-'));
    fs.rmSync(root, { recursive: true, force: true });
}
check('Salud sin datos privados ni porcentajes inventados', () => {
    const health = buildMlHealth({ protein: { ...current, owner_email: 'PRIVATE_SENTINEL' }, general: null,
        corpus: { seriesCatalog: [{ ...series, points: [{ date: '2026-12-10', value: 100 }] }] }, index: { docs: [] }, audit: null, now });
    assert.equal(health.protein.prospective, null); assert(!JSON.stringify(health).includes('PRIVATE_SENTINEL'));
    assert(health.alerts.some(a => a.code === 'general_missing'));
});
console.log(JSON.stringify({ passed: true, checks: results.length, results }));
