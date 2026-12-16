// ============================================================================
// Alertas personalizadas por umbral de margen neto y costo de granos (VALLNews)
// Persistencia por cuenta en localStorage + evaluación determinista contra
// /api/livestock-margins para mostrarse tanto en /mercados como en /inicio.
// ============================================================================

import { invalidateCachedJson } from './clientSWR.js';

const STORAGE_PREFIX = 'vallnews:margin-thresholds:';

export const DEFAULT_MARGIN_THRESHOLDS = Object.freeze({
  speciesMinMargin: {
    res: null,
    cerdo: null,
    pollo: null,
    huevo: null,
  },
  maxCornUsdTon: null,
  maxSoyUsdTon: null,
});

function parsePositiveOrNull(value) {
  if (value === '' || value === null || value === undefined) return null;
  const num = Number(value);
  return Number.isFinite(num) && num >= 0 && num <= 10000 ? Number(num.toFixed(2)) : null;
}

export function normalizeThresholds(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const sp = src.speciesMinMargin && typeof src.speciesMinMargin === 'object' ? src.speciesMinMargin : {};
  return {
    speciesMinMargin: {
      res: parsePositiveOrNull(sp.res),
      cerdo: parsePositiveOrNull(sp.cerdo),
      pollo: parsePositiveOrNull(sp.pollo),
      huevo: parsePositiveOrNull(sp.huevo),
    },
    maxCornUsdTon: parsePositiveOrNull(src.maxCornUsdTon),
    maxSoyUsdTon: parsePositiveOrNull(src.maxSoyUsdTon),
  };
}

export function readMarginThresholds(accountEmail) {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return normalizeThresholds(null);
    const raw = window.localStorage.getItem(`${STORAGE_PREFIX}${accountEmail || 'default'}`);
    return raw ? normalizeThresholds(JSON.parse(raw)) : normalizeThresholds(null);
  } catch {
    return normalizeThresholds(null);
  }
}

export function writeMarginThresholds(accountEmail, thresholds) {
  const normalized = normalizeThresholds(thresholds);
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(`${STORAGE_PREFIX}${accountEmail || 'default'}`, JSON.stringify(normalized));
    }
  } catch { /* ignore storage quota errors */ }
  return normalized;
}

export function syncMarginThresholdsToProfile(thresholds) {
  if (typeof fetch !== 'function') return;
  const normalized = normalizeThresholds(thresholds);
  fetch('/api/profile', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ preferences: { marginThresholds: normalized } }),
  })
    .then((res) => { if (res.ok) invalidateCachedJson('/api/profile'); })
    .catch(() => {});
}

export function countActiveThresholds(thresholds) {
  const norm = normalizeThresholds(thresholds);
  let count = 0;
  for (const val of Object.values(norm.speciesMinMargin)) {
    if (val != null) count += 1;
  }
  if (norm.maxCornUsdTon != null) count += 1;
  if (norm.maxSoyUsdTon != null) count += 1;
  return count;
}

export function evaluateMarginThresholds(report, thresholds) {
  if (!report?.available) return [];
  const norm = normalizeThresholds(thresholds);
  const triggered = [];
  const speciesList = Array.isArray(report.species) ? report.species : [];

  for (const sp of speciesList) {
    const floor = norm.speciesMinMargin[sp.species];
    const current = Number(sp.netMarginAfterFinancingMxnKg);
    if (floor == null || !Number.isFinite(current)) continue;
    if (current < floor) {
      const gap = Number((floor - current).toFixed(2));
      const severe = current <= 0 || (floor > 0 && gap / floor >= 0.2);
      triggered.push({
        id: `custom-margin-${sp.species}`,
        severity: severe ? 'CRÍTICA' : 'ALTA',
        custom: true,
        species: sp.species,
        title: `Umbral roto · ${sp.label} ($${current.toFixed(2)} < $${floor.toFixed(2)} MXN/kg)`,
        detail: `El margen neto actual está $${gap.toFixed(2)} MXN/kg debajo de tu piso configurado (${sp.netMarginAfterFinancingPct ?? '—'}% neto tras TIIE).`,
      });
    }
  }

  const corn = Number(report.inputs?.cornUsdTon);
  if (norm.maxCornUsdTon != null && Number.isFinite(corn) && corn > norm.maxCornUsdTon) {
    const over = Number((corn - norm.maxCornUsdTon).toFixed(2));
    triggered.push({
      id: 'custom-input-corn',
      severity: over / Math.max(1, norm.maxCornUsdTon) >= 0.1 ? 'CRÍTICA' : 'ALTA',
      custom: true,
      species: 'granos',
      title: `Techo Maíz CBOT superado ($${corn.toFixed(2)} > $${norm.maxCornUsdTon.toFixed(2)} USD/t)`,
      detail: `El maíz físico de referencia supera tu techo en +$${over.toFixed(2)} USD/t. Evalúa coberturas o ajuste de mezcla.`,
    });
  }

  const soy = Number(report.inputs?.soyUsdTon);
  if (norm.maxSoyUsdTon != null && Number.isFinite(soy) && soy > norm.maxSoyUsdTon) {
    const over = Number((soy - norm.maxSoyUsdTon).toFixed(2));
    triggered.push({
      id: 'custom-input-soy',
      severity: over / Math.max(1, norm.maxSoyUsdTon) >= 0.1 ? 'CRÍTICA' : 'ALTA',
      custom: true,
      species: 'granos',
      title: `Techo Pasta de Soya superado ($${soy.toFixed(2)} > $${norm.maxSoyUsdTon.toFixed(2)} USD/t)`,
      detail: `La pasta de soya CBOT ZM=F supera tu techo en +$${over.toFixed(2)} USD/t. Presión directa sobre raciones de pollo y cerdo.`,
    });
  }

  return triggered.sort((a, b) => (a.severity === 'CRÍTICA' ? -1 : 1) - (b.severity === 'CRÍTICA' ? -1 : 1));
}
