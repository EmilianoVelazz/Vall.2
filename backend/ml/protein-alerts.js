'use strict';

// ============================================================================
// Generador de Alertas Tempranas VALL-Proteínas (MARRANAS)
// Extraído de protein-ml-engine.js: choques de volatilidad, señales direccionales,
// compresión de margen, arbitraje de paridad de importación y eventos NLP.
// ============================================================================

function buildProteinAlerts(artifact, { species = null, region = null, limit = 24, speciesMeta = {} } = {}) {
    if (!artifact || !Array.isArray(artifact.forecasts)) return [];
    const alerts = [];
    for (const item of artifact.forecasts) {
        if (!item?.available || !item.primaryForecast) continue;
        if (species && species !== 'all' && item.species !== species) continue;
        if (region && region !== 'ALL' && item.region !== region) continue;

        const p = item.primaryForecast;
        const wfAcc = p.validation?.walkForwardDirectionalAccuracyPct ?? null;
        const isShock = Boolean(item.anomaly?.isAnomaly || (item.regime?.volatilityRatio >= 1.45));
        const marginSqueeze = p.feedMarginZScore != null && p.feedMarginZScore <= -1.2;

        if (isShock) {
            alerts.push({
                id: `${item.symbol}-shock`,
                type: 'CHOQUE_VOLATILIDAD',
                severity: 'CRÍTICA',
                priority: 100 + (item.regime?.volatilityRatio || 1) * 10,
                symbol: item.symbol,
                label: item.label,
                species: item.species,
                region: item.region,
                country: item.country,
                unit: item.unit,
                lastValue: item.lastValue,
                lastDate: item.lastDate,
                direction: p.direction,
                probUpPct: p.probUpPct,
                probDownPct: p.probDownPct,
                title: `Choque de volatilidad / anomalía activa en ${item.speciesLabel}`,
                detail: `${item.label} registra expansión de rango (ratio vol ${item.regime?.volatilityRatio ?? '—'}x, MAD z=${item.anomaly?.madZScore ?? '—'}). Validar brotes sanitarios (H5N1/PPA) o disrupción de oferta antes de fijar precio.`,
            });
        }

        if (p.direction === 'ALZA' && (p.probUpPct >= 70 || (p.probUpPct >= 65 && p.confidence === 'Alta'))) {
            alerts.push({
                id: `${item.symbol}-alza`,
                type: 'ALZA_FUERTE',
                severity: p.probUpPct >= 78 ? 'CRÍTICA' : 'ALTA',
                priority: p.probUpPct + (p.confidence === 'Alta' ? 12 : 0) + (item.region === 'MX' ? 6 : 0),
                symbol: item.symbol,
                label: item.label,
                species: item.species,
                region: item.region,
                country: item.country,
                unit: item.unit,
                lastValue: item.lastValue,
                lastDate: item.lastDate,
                direction: p.direction,
                probUpPct: p.probUpPct,
                probDownPct: p.probDownPct,
                projectedValue: p.projectedValue,
                expectedChangePct: p.expectedChangePct,
                title: `Presión alcista (${p.probUpPct}% prob. subida) · ${item.country}`,
                detail: `${item.label}: corte ${item.lastValue} ${item.unit} → objetivo ${p.projectedValue} ${item.unit} (${p.expectedChangePct > 0 ? '+' : ''}${p.expectedChangePct}%, P80 [${p.low80}–${p.high80}])${wfAcc != null ? ` · WF ${wfAcc}%` : ''}. Evaluar cobertura anticipada.`,
            });
        } else if (p.direction === 'BAJA' && (p.probDownPct >= 70 || (p.probDownPct >= 65 && p.confidence === 'Alta'))) {
            alerts.push({
                id: `${item.symbol}-baja`,
                type: 'BAJA_FUERTE',
                severity: p.probDownPct >= 78 ? 'ALTA' : 'VIGILANCIA',
                priority: p.probDownPct + (p.confidence === 'Alta' ? 10 : 0) + (item.region === 'MX' ? 5 : 0),
                symbol: item.symbol,
                label: item.label,
                species: item.species,
                region: item.region,
                country: item.country,
                unit: item.unit,
                lastValue: item.lastValue,
                lastDate: item.lastDate,
                direction: p.direction,
                probUpPct: p.probUpPct,
                probDownPct: p.probDownPct,
                projectedValue: p.projectedValue,
                expectedChangePct: p.expectedChangePct,
                title: `Sesgo bajista / ventana de compra (${p.probDownPct}% prob. baja) · ${item.country}`,
                detail: `${item.label}: corte ${item.lastValue} ${item.unit} → objetivo ${p.projectedValue} ${item.unit} (${p.expectedChangePct > 0 ? '+' : ''}${p.expectedChangePct}%, P80 [${p.low80}–${p.high80}])${wfAcc != null ? ` · WF ${wfAcc}%` : ''}. Evitar sobre-inventario caro.`,
            });
        }

        if (marginSqueeze) {
            alerts.push({
                id: `${item.symbol}-margin`,
                type: 'MARGEN_COMPRIMIDO',
                severity: p.feedMarginZScore <= -1.8 ? 'ALTA' : 'VIGILANCIA',
                priority: 65 + Math.abs(p.feedMarginZScore) * 10,
                symbol: item.symbol,
                label: item.label,
                species: item.species,
                region: item.region,
                country: item.country,
                unit: item.unit,
                lastValue: item.lastValue,
                lastDate: item.lastDate,
                direction: p.direction,
                probUpPct: p.probUpPct,
                probDownPct: p.probDownPct,
                feedMarginZScore: p.feedMarginZScore,
                title: `Compresión de margen frente a ración (Z=${p.feedMarginZScore})`,
                detail: `${item.label}: el ratio precio/ración cayó a Z=${p.feedMarginZScore}. Históricamente anticipa menor encasetamiento/retención y presión alcista en el siguiente ciclo biológico.`,
            });
        }
    }

    if (artifact.importParity?.bySpecies && (!region || region === 'ALL' || region === 'MX')) {
        for (const [sp, spData] of Object.entries(artifact.importParity.bySpecies)) {
            if (species && species !== 'all' && sp !== species) continue;
            const c = spData?.primaryParity;
            if (!c || !Number.isFinite(c.spreadPct) || Math.abs(c.spreadPct) < 18) continue;
            const isExpensiveMx = c.spreadPct > 0;
            alerts.push({
                id: `PARITY-${sp}-${c.symbol}`,
                type: 'ARBITRAJE_IMPORTACION',
                severity: Math.abs(c.spreadPct) >= 30 ? 'ALTA' : 'VIGILANCIA',
                priority: 72 + Math.min(25, Math.abs(c.spreadPct) * 0.5),
                symbol: spData.mexicoBenchmark.symbol,
                label: spData.mexicoBenchmark.label,
                species: sp,
                region: 'MX',
                country: 'México',
                unit: 'MXN/kg',
                lastValue: spData.mexicoBenchmark.priceMxnKg,
                lastDate: spData.mexicoBenchmark.observedAt,
                direction: isExpensiveMx ? 'BAJA' : 'ALZA',
                probUpPct: null,
                probDownPct: null,
                contextOnly: true,
                title: isExpensiveMx
                    ? `Paridad de importación: México +${c.spreadPct}% arriba de ${c.originCountry}`
                    : `Paridad de importación: México ${c.spreadPct}% debajo de ${c.originCountry}`,
                detail: `SNIIM México ${spData.mexicoBenchmark.priceMxnKg} MXN/kg vs paridad puesta ${c.originCountry} ${c.landedMxnKg} MXN/kg (${c.conversionFormula}). ${isExpensiveMx ? 'Incentivo de importación puede actuar como techo de precio.' : 'Descuento mexicano frente a paridad externa da soporte al mercado local.'}`,
            });
        }
    }

    const activeNlpAlerts = artifact.nlpEvents;
    if (activeNlpAlerts?.bySpecies) {
        for (const [sp, ev] of Object.entries(activeNlpAlerts.bySpecies)) {
            if (species && species !== 'all' && sp !== species) continue;
            if (!ev || ev.riskScore < 35) continue;
            const regBucket = region && region !== 'ALL' ? activeNlpAlerts.bySpeciesRegion?.[sp]?.[region] : null;
            const target = regBucket && regBucket.eventCount > 0 ? regBucket : ev;
            if (region && region !== 'ALL' && (!regBucket || regBucket.riskScore < 25)) continue;
            const lead = target.topHeadlines?.[0];
            if (!lead) continue;
            alerts.push({
                id: `NLP-${sp}-${region || 'GLOBAL'}`,
                type: 'EVENTO_SANITARIO_NLP',
                severity: target.riskScore >= 70 ? 'CRÍTICA' : target.riskScore >= 45 ? 'ALTA' : 'VIGILANCIA',
                priority: 76 + target.riskScore * 0.35,
                symbol: `NLP-${sp.toUpperCase()}`,
                label: speciesMeta[sp]?.label || sp,
                species: sp,
                region: (region && region !== 'ALL') ? region : (lead.regions?.[0] || 'GLOBAL'),
                country: lead.source || 'Prensa internacional',
                unit: 'Índice NLP 0-100',
                lastValue: target.riskScore,
                lastDate: lead.publishedAt?.slice(0, 10) || activeNlpAlerts.generatedAt?.slice(0, 10),
                direction: target.bias === 'ALCISTA' ? 'ALZA' : target.bias === 'BAJISTA' ? 'BAJA' : 'LATERAL',
                probUpPct: null,
                probDownPct: null,
                contextOnly: true,
                title: `${target.dominantType || 'Evento Sanitario/Comercial'} (Riesgo NLP ${target.riskScore}/100 · ${target.bias})`,
                detail: `${lead.title} (${lead.source}, ${lead.publishedAt?.slice(0, 10)}). ${target.eventCount} noticias recientes detectadas en ventana de ${activeNlpAlerts.windowDays || 35} días.`,
                url: lead.url,
            });
        }
    }

    return alerts
        .sort((a, b) => b.priority - a.priority)
        .slice(0, limit);
}

module.exports = { buildProteinAlerts };
