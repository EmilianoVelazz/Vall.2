'use strict';
const fs = require('node:fs'), path = require('node:path');
const { CACHE_DIR } = require('../lib/config');
const { writeJsonAtomicSync } = require('../lib/atomic-json');
const { acquireLocalProteinLock } = require('./local-protein-lock');
const { VALIDATION_PROTOCOL, MODEL_VERSION } = require('./protein-forecast-policy');
const { hash, FAMILIES, artifactForecasts, emptyLaboratory, captureForecasts, reviewForecasts, compareModels } = require('./ml-laboratory');
const ACTIVE_FILES = { protein: 'protein-ml-forecasts.json', general: 'ml-predictions-showcase.json' };
const conflict = message => Object.assign(Error(message), { status: 409, code: 'ML_LAB_CONFLICT' });
function readJson(file, fallback = null, maxBytes = 16 * 1024 * 1024) {
    try {
        if (fs.statSync(file).size > maxBytes) throw Error('Artefacto ML demasiado grande.');
        return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (error) { if (error.code === 'ENOENT') return fallback; throw error; }
}

function createMlOperationsStore({ folder = CACHE_DIR, localOnly = () => process.env.PROTEIN_ML_LOCAL_ONLY === 'true' && process.env.VALL_ML_LOCAL_ONLY === 'true' } = {}) {
    const stateFile = path.join(folder, 'ml-laboratory.json'), archive = path.join(folder, 'ml-laboratory-artifacts');
    const activeFile = family => { if (!FAMILIES.has(family)) throw Object.assign(Error('Familia inválida.'), { status: 400 }); return path.join(folder, ACTIVE_FILES[family]); };
    const artifactFile = id => { if (!/^[a-f0-9]{64}$/.test(id || '')) throw conflict('Identificador inválido.'); return path.join(archive, id + '.json'); };
    function readState() {
        const state = readJson(stateFile, emptyLaboratory());
        if (state.schemaVersion !== 1 || !state.models || !state.experiments || !['predictions', 'evaluations', 'revisions', 'history'].every(k => Array.isArray(state[k]))) throw Error('El historial del laboratorio requiere revisión.');
        return state;
    }
    function persist(state) { writeJsonAtomicSync(stateFile, state); }
    function snapshot(artifact) {
        const id = hash(artifact), file = artifactFile(id);
        if (!fs.existsSync(file)) writeJsonAtomicSync(file, artifact);
        else if (hash(readJson(file)) !== id) throw conflict('La copia del modelo no supera la verificación de integridad.');
        return id;
    }
    function readSnapshot(id) {
        const artifact = readJson(artifactFile(id));
        if (!artifact || hash(artifact) !== id) throw conflict('No se pudo verificar la copia del modelo.');
        return artifact;
    }
    function validArtifact(family, artifact, now) {
        if (!artifact || (family === 'protein' && (artifact.version !== MODEL_VERSION || artifact.validationProtocol !== VALIDATION_PROTOCOL))
            || !artifactForecasts(family, artifact, now).length) throw conflict('El modelo no tiene pronósticos vigentes con el formato validado.');
    }
    function register(state, family, role, artifact, now) {
        validArtifact(family, artifact, now);
        const experiment = state.experiments[family] ||= {};
        const key = role === 'active' ? 'activeModelId' : 'candidateModelId';
        const recipe = /^[a-f0-9]{64}$/.test(artifact.trainingRecipeHash || '') ? artifact.trainingRecipeHash
            : hash(['legacy_recipe_unknown', artifact.version || artifact.temporalModelVersion, artifact.validationProtocol]);
        const current = state.models[experiment[key]];
        const revision = snapshot(artifact);
        const id = current?.recipe === recipe ? current.id : hash([family, role, recipe, new Date(now).toISOString()]);
        state.models[id] = { id, family, recipe, recipeVerified: /^[a-f0-9]{64}$/.test(artifact.trainingRecipeHash || ''), revision,
            version: artifact.version || artifact.temporalModelVersion || 'ML general', generatedAt: artifact.generatedAt,
            registeredAt: current?.id === id ? current.registeredAt : new Date(now).toISOString() };
        if (experiment[key] && experiment[key] !== id) state.history.push({ action: role + '_changed', family, at: new Date(now).toISOString(), previousId: experiment[key], modelId: id });
        experiment[key] = id;
        return captureForecasts(state, { family, modelId: id, artifact, now });
    }
    function recover(state) {
        const pending = state.pendingSwap;
        if (!pending) return state;
        const current = readJson(activeFile(pending.family));
        const revision = hash(current);
        if (revision === pending.nextRevision) {
            state.experiments[pending.family] = pending.nextExperiment;
            state.history.push(pending.event);
        } else if (revision !== pending.previousRevision) throw conflict('El modelo cambió durante una operación pendiente. Se requiere revisar su integridad.');
        delete state.pendingSwap; persist(state); return state;
    }
    function mutate(run) {
        if (!localOnly()) throw Object.assign(Error('Las acciones del laboratorio están habilitadas únicamente en el entorno local.'), { status: 403, code: 'ML_LAB_LOCAL_ONLY' });
        const release = acquireLocalProteinLock(stateFile + '.lock');
        try { const state = recover(readState()); const result = run(state); persist(result); return result; }
        finally { release(); }
    }
    function catalogs() {
        const corpus = readJson(path.join(folder, 'protein-ml-training-corpus.json'));
        const general = readJson(activeFile('general'));
        return { protein: Array.isArray(corpus?.seriesCatalog) ? corpus.seriesCatalog : [],
            general: (general?.assets || []).map(s => ({ ...s, points: s.recentHistory || [] })) };
    }
    function review(now = Date.now()) {
        return mutate(initial => {
            let state = initial;
            for (const family of FAMILIES) {
                const artifact = readJson(activeFile(family));
                // An expired cache is still shown in health; it cannot create retrospective forecasts.
                if (artifactForecasts(family, artifact, now).length) state = register(state, family, 'active', artifact, now);
                const candidate = state.models[state.experiments[family]?.candidateModelId];
                if (candidate) state = captureForecasts(state, { family, modelId: candidate.id, artifact: readSnapshot(candidate.revision), now });
            }
            return reviewForecasts(state, { catalogs: catalogs(), now });
        });
    }
    function registerCandidate(family, artifact, now = Date.now()) {
        activeFile(family);
        return mutate(initial => {
            let state = initial;
            const current = readJson(activeFile(family));
            if (artifactForecasts(family, current, now).length) state = register(state, family, 'active', current, now);
            if (hash(current) === hash(artifact)) throw conflict('El candidato es idéntico al modelo activo.');
            state = register(state, family, 'candidate', artifact, now);
            state.history.push({ action: 'candidate_registered', family, at: new Date(now).toISOString(), modelId: state.experiments[family].candidateModelId });
            return reviewForecasts(state, { catalogs: catalogs(), now });
        });
    }
    function summary(now = Date.now()) {
        const state = readState();
        // A new deployment can show the actual serving model immediately,
        // without fabricating a laboratory history or writing during a GET.
        for (const family of FAMILIES) {
            if (state.models[state.experiments[family]?.activeModelId]) continue;
            const artifact = readJson(activeFile(family));
            if (!artifact || !Number.isFinite(Date.parse(artifact.generatedAt))) continue;
            const revision = hash(artifact), id = hash([family, 'observed_serving_model', revision]);
            state.models[id] = { id, family, revision, version: artifact.version || artifact.temporalModelVersion || 'ML general',
                generatedAt: artifact.generatedAt, recipeVerified: false, observedOnly: true };
            state.experiments[family] = { ...state.experiments[family], activeModelId: id };
        }
        return { localActionsEnabled: localOnly(), reviewedAt: state.reviewedAt || null,
            families: [...FAMILIES].map(family => {
                const comparison = compareModels(state, family, now);
                const reasons = [...comparison.promotion.reasons];
                const candidate = comparison.candidate && readSnapshot(comparison.candidate.revision);
                if (candidate && (!artifactForecasts(family, candidate, now).length || now - Date.parse(candidate.generatedAt) > 36 * 3600000)) reasons.push('candidate_stale');
                if (comparison.candidate && !comparison.candidate.recipeVerified) reasons.push('unknown_candidate_recipe');
                if (comparison.active && comparison.candidate?.revision === comparison.active.revision) reasons.push('identical_model');
                if (comparison.active) {
                    const current = readJson(activeFile(family));
                    if (hash(current) !== comparison.active.revision) reasons.push('active_changed');
                    if (candidate) {
                        const scopes = new Set(artifactForecasts(family, candidate, now).map(p => p.symbol + '|' + p.horizon));
                        if (artifactForecasts(family, current, now).some(p => !scopes.has(p.symbol + '|' + p.horizon))) reasons.push('coverage_lost');
                    }
                }
                if (state.pendingSwap) reasons.push('pending_recovery');
                return { ...comparison, rollbackAvailable: Boolean(state.experiments[family]?.rollbackRevision), rollbackRevision: state.experiments[family]?.rollbackRevision || null,
                    promotion: { eligible: reasons.length === 0, reasons: [...new Set(reasons)] } };
            }), history: state.history.slice(-30).reverse() };
    }
    function swap({ family, expectedRevision, rollback = false, now = Date.now() }) {
        activeFile(family);
        return mutate(state => {
            const exp = state.experiments[family] || {}, current = readJson(activeFile(family));
            const currentRevision = hash(current);
            const candidate = state.models[exp.candidateModelId];
            const nextId = rollback ? exp.rollbackModelId : candidate?.id;
            const nextRevision = rollback ? exp.rollbackRevision : candidate?.revision;
            if (!nextRevision || expectedRevision !== nextRevision) throw conflict('El modelo seleccionado cambió. Actualiza el panel antes de continuar.');
            if (currentRevision !== state.models[exp.activeModelId]?.revision) throw conflict('El modelo activo cambió fuera del laboratorio. Revisa el estado antes de continuar.');
            if (!rollback && !summary(now).families.find(f => f.family === family)?.promotion.eligible) throw conflict('El candidato aún no acredita los requisitos para activarse.');
            const next = readSnapshot(nextRevision);
            if (!rollback) {
                validArtifact(family, next, now);
                const currentScopes = new Set(artifactForecasts(family, current, now).map(p => p.symbol + '|' + p.horizon));
                const nextScopes = new Set(artifactForecasts(family, next, now).map(p => p.symbol + '|' + p.horizon));
                if ([...currentScopes].some(scope => !nextScopes.has(scope))) throw conflict('El candidato deja mercados vigentes sin cobertura.');
            }
            snapshot(current);
            const nextExperiment = { ...exp, activeModelId: nextId, candidateModelId: null,
                rollbackModelId: exp.activeModelId, rollbackRevision: currentRevision };
            const event = { action: rollback ? 'rolled_back' : 'activated', family, at: new Date(now).toISOString(), modelId: nextId,
                previousId: exp.activeModelId, revision: nextRevision };
            state.pendingSwap = { family, previousRevision: currentRevision, nextRevision, nextExperiment, event };
            persist(state); // Recoverable across a crash between the two atomic file replacements.
            writeJsonAtomicSync(activeFile(family), next);
            state.experiments[family] = nextExperiment; state.history.push(event); delete state.pendingSwap;
            return state;
        });
    }
    return { readState, summary, review, registerCandidate, swap, catalogs, activeFile };
}

const mlOperationsStore = createMlOperationsStore();
function startLocalMlLabMonitor() {
    if (process.env.VALL_ML_LOCAL_ONLY !== 'true' || process.env.PROTEIN_ML_LOCAL_ONLY !== 'true' || process.env.NODE_ENV === 'test') return null;
    const run = () => { try { mlOperationsStore.review(); } catch (error) { if (error.code !== 'ML_LOCAL_BUSY') console.warn('[ml-lab] Revisión pendiente; se conserva el historial.'); } };
    const initial = setTimeout(run, 15000), interval = setInterval(run, 15 * 60 * 1000);
    initial.unref(); interval.unref();
    return { stop() { clearTimeout(initial); clearInterval(interval); } };
}
module.exports = { createMlOperationsStore, mlOperationsStore, readJson, startLocalMlLabMonitor };
