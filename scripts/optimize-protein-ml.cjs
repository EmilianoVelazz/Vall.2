'use strict';

// ============================================================================
// Optimizador Causal Walk-Forward de Hiperparámetros ML (Presupuesto de tiempo)
//
// Evalúa configuraciones del motor estructural + ensamble sobre el corpus local
// completo (147 series, ~56,807 observaciones) usando exclusivamente métricas
// walk-forward purgadas fuera de muestra (cero fuga futura).
//
// Uso:
//   node scripts/optimize-protein-ml.cjs --minutes=60
// ============================================================================

const fs = require('node:fs');
const path = require('node:path');
const { buildProteinMLReport } = require('../backend/ml/protein-ml-engine');

const ROOT = path.resolve(__dirname, '..');
const CORPUS_PATH = path.join(ROOT, 'backend', 'cache', 'protein-ml-training-corpus.json');
const OUT_DIR = path.join(ROOT, 'output');
const OUT_PATH = path.join(OUT_DIR, `ml-tuning-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}.json`);

const minutesArg = process.argv.find(arg => arg.startsWith('--minutes='));
const BUDGET_MINUTES = Math.max(1, Math.min(180, Number(minutesArg?.split('=')[1]) || 60));
const BUDGET_MS = BUDGET_MINUTES * 60 * 1000;

if (!fs.existsSync(CORPUS_PATH)) {
    console.error('[ml-tune] No existe backend/cache/protein-ml-training-corpus.json. Ejecuta primero npm run ml:local:improve.');
    process.exit(1);
}

const corpus = JSON.parse(fs.readFileSync(CORPUS_PATH, 'utf8'));
const seriesCatalog = Array.isArray(corpus.seriesCatalog) ? corpus.seriesCatalog : [];
const exogenousPools = corpus.exogenousPools || {};
const now = Date.now();

// Espacio de búsqueda causal bien regularizado (evita sobreajuste)
const GRID = {
    ridge: [0.8, 1.5, 2.5, 4.0, 6.5, 10.0],
    decay: [0.975, 0.985, 0.99, 0.995, 0.998],
    emaSpan: [6, 9, 12, 16, 20],
    retClamp: [0.12, 0.16, 0.22, 0.28],
};

function buildCandidates() {
    const list = [
        // Baseline actual (Trial 0)
        { ridge: 2.5, decay: 0.99, emaSpan: 12, retClamp: 0.22 },
    ];
    // Barrido de coordenadas desde el baseline
    for (const ridge of GRID.ridge) if (ridge !== 2.5) list.push({ ridge, decay: 0.99, emaSpan: 12, retClamp: 0.22 });
    for (const decay of GRID.decay) if (decay !== 0.99) list.push({ ridge: 2.5, decay, emaSpan: 12, retClamp: 0.22 });
    for (const emaSpan of GRID.emaSpan) if (emaSpan !== 12) list.push({ ridge: 2.5, decay: 0.99, emaSpan, retClamp: 0.22 });
    for (const retClamp of GRID.retClamp) if (retClamp !== 0.22) list.push({ ridge: 2.5, decay: 0.99, emaSpan: 12, retClamp });

    // Combinaciones completas ordenadas determinísticamente (PRNG fijo)
    let seed = 20261214;
    const rand = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
    const seen = new Set(list.map(c => JSON.stringify(c)));
    const all = [];
    for (const ridge of GRID.ridge) {
        for (const decay of GRID.decay) {
            for (const emaSpan of GRID.emaSpan) {
                for (const retClamp of GRID.retClamp) {
                    const cfg = { ridge, decay, emaSpan, retClamp };
                    const key = JSON.stringify(cfg);
                    if (!seen.has(key)) {
                        seen.add(key);
                        all.push(cfg);
                    }
                }
            }
        }
    }
    for (let i = all.length - 1; i > 0; i--) {
        const j = Math.floor(rand() * (i + 1));
        [all[i], all[j]] = [all[j], all[i]];
    }
    return [...list, ...all];
}

function scoreReport(report) {
    const s = report.stats || {};
    const active = Number(s.activeModels || 0);
    const mx = Number(s.abstentionDiagnostics?.byRegion?.MX?.publishedSeries || 0);
    const eu = Number(s.abstentionDiagnostics?.byRegion?.EU?.publishedSeries || 0);
    const wf = Number(s.avgWalkForwardDirectionalAccuracyPct || 0);
    const brier = Number(s.avgBrierScore ?? 0.25);
    const maeImp = Number(s.avgMaeImprovementPct || 0);
    // Función objetivo balanceada: premia cobertura real (especialmente MX),
    // precisión walk-forward, mejora MAE y penaliza Brier alto.
    const score = (active * 1.4) + (mx * 1.8) + (wf * 0.6) + (maeImp * 0.8) - (brier * 180);
    return {
        score: Number(score.toFixed(4)),
        activeModels: active,
        mxPublished: mx,
        euPublished: eu,
        wfAccPct: wf,
        brierScore: brier,
        maeImprovementPct: maeImp,
    };
}

function evaluateCandidate(cfg) {
    process.env.VALL_ML_STRUCT_RIDGE = String(cfg.ridge);
    process.env.VALL_ML_STRUCT_DECAY = String(cfg.decay);
    process.env.VALL_ML_STRUCT_EMA_SPAN = String(cfg.emaSpan);
    process.env.VALL_ML_STRUCT_RET_CLAMP = String(cfg.retClamp);
    const t0 = Date.now();
    const report = buildProteinMLReport({
        seriesCatalog,
        exogenousPools,
        now,
    });
    const elapsedMs = Date.now() - t0;
    return { metrics: scoreReport(report), elapsedMs };
}

function saveState(state) {
    fs.mkdirSync(OUT_DIR, { recursive: true });
    fs.writeFileSync(OUT_PATH, JSON.stringify(state, null, 2), 'utf8');
}

const startedAt = Date.now();
const deadline = startedAt + BUDGET_MS;
const candidates = buildCandidates();
const history = [];
let baseline = null;
let best = null;

console.log(`[ml-tune] Iniciando optimización causal walk-forward (${BUDGET_MINUTES} min máx · ${candidates.length} configuraciones candidatas · ${seriesCatalog.length} series).`);

for (let i = 0; i < candidates.length; i++) {
    if (i > 0 && Date.now() >= deadline) {
        console.log(`[ml-tune] Presupuesto de ${BUDGET_MINUTES} min alcanzado tras ${i} ensayos.`);
        break;
    }
    const cfg = candidates[i];
    const { metrics, elapsedMs } = evaluateCandidate(cfg);
    const trial = { trial: i, cfg, ...metrics, elapsedMs };
    history.push(trial);

    if (i === 0) {
        baseline = trial;
        best = trial;
        console.log(`[ml-tune] Baseline #0 (${(elapsedMs / 1000).toFixed(1)}s): active=${metrics.activeModels} MX=${metrics.mxPublished} WF=${metrics.wfAccPct}% Brier=${metrics.brierScore} MAE=+${metrics.maeImprovementPct}% score=${metrics.score}`);
    } else if (metrics.score > best.score && metrics.brierScore <= baseline.brierScore + 0.005 && metrics.activeModels >= baseline.activeModels) {
        best = trial;
        console.log(`[ml-tune] ★ NUEVO MEJOR #${i} (${(elapsedMs / 1000).toFixed(1)}s): cfg=${JSON.stringify(cfg)} -> active=${metrics.activeModels} MX=${metrics.mxPublished} WF=${metrics.wfAccPct}% Brier=${metrics.brierScore} MAE=+${metrics.maeImprovementPct}% score=${metrics.score}`);
    } else if (i % 10 === 0) {
        const minElapsed = ((Date.now() - startedAt) / 60000).toFixed(1);
        console.log(`[ml-tune] Progreso #${i}/${candidates.length} (${minElapsed}/${BUDGET_MINUTES} min) · mejor=#${best.trial} active=${best.activeModels} MX=${best.mxPublished} score=${best.score}`);
    }

    saveState({
        startedAt: new Date(startedAt).toISOString(),
        updatedAt: new Date().toISOString(),
        budgetMinutes: BUDGET_MINUTES,
        completedTrials: history.length,
        totalCandidates: candidates.length,
        baseline,
        best,
        top5: [...history].sort((a, b) => b.score - a.score).slice(0, 5),
    });
}

console.log('\n[ml-tune] ── RESUMEN FINAL ──');
console.log('[ml-tune] Baseline:', JSON.stringify(baseline));
console.log('[ml-tune] Mejor:   ', JSON.stringify(best));
console.log(`[ml-tune] Reporte guardado en: ${OUT_PATH}`);
