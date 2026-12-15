// ============================================================================
// Motor determinista de simulación de Paridad de Importación (VALLNews)
// Calcula costo internado (FOB + flete + arancel), spread contra mediana
// nacional SNIIM e impacto financiero por lote (tráiler/contenedor).
// ============================================================================

export function simulateImportParityRow({
  origin,
  mexicoPriceMxnKg,
  baseUsdMxn,
  baseFreightUsdKg = 0.2,
  usdMxn,
  tariffPct = 0,
  freightDeltaUsdKg = 0,
  lotTons = 20,
}) {
  const mxPrice = Number(mexicoPriceMxnKg);
  const fobBase = Number(origin?.fobMxnKg);
  const fxBase = Number(baseUsdMxn);
  const fxSim = Number(usdMxn);
  if (!Number.isFinite(mxPrice) || !Number.isFinite(fobBase) || !Number.isFinite(fxBase) || fxBase <= 0 || !Number.isFinite(fxSim) || fxSim <= 0) {
    return null;
  }

  const fxScale = fxSim / fxBase;
  const fobSimMxnKg = fobBase * fxScale;
  const effectiveFreightUsdKg = Math.max(0, Number(baseFreightUsdKg || 0) + Number(freightDeltaUsdKg || 0));
  const freightMxnKg = effectiveFreightUsdKg * fxSim;
  const cleanTariff = Math.max(0, Math.min(50, Number(tariffPct) || 0));
  const tariffMxnKg = fobSimMxnKg * (cleanTariff / 100);
  const landedMxnKg = fobSimMxnKg + freightMxnKg + tariffMxnKg;
  const spreadMxnKg = mxPrice - landedMxnKg;
  const spreadPct = landedMxnKg > 0 ? (spreadMxnKg / landedMxnKg) * 100 : 0;
  const lotKg = Math.max(1, Number(lotTons) || 20) * 1000;
  const lotImpactMxn = spreadMxnKg * lotKg;

  let verdict = 'NEUTRO';
  let verdictLabel = 'Paridad / Neutro';
  if (spreadPct >= 8) {
    verdict = 'IMPORTAR';
    verdictLabel = 'Ventaja importación';
  } else if (spreadPct <= -5) {
    verdict = 'NACIONAL';
    verdictLabel = 'Ventaja nacional';
  }

  return {
    symbol: origin.symbol,
    label: origin.label,
    originCountry: origin.originCountry,
    originType: origin.originType,
    rawPrice: origin.rawPrice,
    rawUnit: origin.rawUnit,
    observedAt: origin.observedAt,
    fobSimMxnKg: Number(fobSimMxnKg.toFixed(2)),
    freightUsdKg: Number(effectiveFreightUsdKg.toFixed(2)),
    freightMxnKg: Number(freightMxnKg.toFixed(2)),
    tariffMxnKg: Number(tariffMxnKg.toFixed(2)),
    landedMxnKg: Number(landedMxnKg.toFixed(2)),
    spreadMxnKg: Number(spreadMxnKg.toFixed(2)),
    spreadPct: Number(spreadPct.toFixed(1)),
    lotImpactMxn: Math.round(lotImpactMxn),
    verdict,
    verdictLabel,
  };
}
