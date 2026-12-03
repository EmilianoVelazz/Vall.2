'use strict';

const { proteinProfile, COUNTRIES } = require('../services/protein-market-intelligence');
const { stateFromMarket } = require('../services/mexico-price-scope');
const { forecastRequest } = require('../ai/answer-strategy');

const fold = value => String(value || '').normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();

// A validated forecast is evidence only for its own location, presentation and horizon.
function proteinContextScope(query) {
    const positiveQuery = String(query || '').split(/\b(?:sin sustituir\w*|no sustitu\w*|no utilices|no uses|no incluyas|excluye|excepto)\b/i)[0];
    const profile = proteinProfile(positiveQuery);
    const request = forecastRequest(positiveQuery);
    const text = fold(positiveQuery);
    const explicit = [...text.matchAll(/\b(\d+|un|una|dos|tres|cuatro|seis)\s+(dias?|sesiones?|semanas?|mes(?:es)?)\b/g)].at(-1);
    const count = explicit ? ({ un: 1, una: 1, dos: 2, tres: 3, cuatro: 4, seis: 6 }[explicit[1]] || Number(explicit[1])) : null;
    const steps = request.horizon ?? (explicit ? count * (/^mes/.test(explicit[2]) ? 20 : /^semana/.test(explicit[2]) ? 5 : 1) : null);
    // Priorizar el horizonte explícito (p. ej. "una semana" o "dos semanas") sobre menciones históricas ("último trimestre").
    const horizonCode = steps != null
        ? ({ 5: '1w', 10: '2w', 20: '1m', 40: '2m', 60: '3m', 120: '6m' }[steps] || 'unsupported')
        : (/\bquincena(?:l)?\b/.test(text) ? '2w' : /\btrimestre\b/.test(text) ? '3m' : null);

    function matches(item) {
        const label = fold([item.label, item.market, item.basis, item.priceBasis, item.category, item.unit].join(' '));
        const sourceFold = fold(item.source);
        const country = item.countryCode || COUNTRIES.find(candidate => fold(candidate.name) === fold(item.country))?.code;
        if (profile.countries.length && !profile.countries.includes(country)) return false;
        if (profile.european && item.region !== 'EU') return false;
        if (profile.futures && !/future|futuro|\bcme\b/.test(label)) return false;
        if (!profile.futures
            && (profile.priceBasis || profile.mexicoStates.length || profile.mexicoCities.length || /\bfisico|rastro|mayoreo|menudeo/.test(text))
            && /future|futuro|\bcme\b/.test(label)) {
            return false;
        }
        const state = item.stateCode || stateFromMarket(item.market)?.code;
        if (profile.mexicoStates.length && !profile.mexicoStates.includes(state)) return false;
        if (profile.mexicoCities.length && !profile.mexicoCities.some(city => label.includes(fold(city.name)))) return false;

        const basis = profile.priceBasis;
        if (basis === 'live' && !/\ben pie\b|\bvivo\b|\blive\b/.test(label)) return false;
        if (basis === 'carcass' && !/canal|carcass|cutout/.test(fold([item.label, item.market, item.basis, item.category].join(' ')))) return false;
        if (basis === 'whole' && !/entero|whole|broiler/.test(label)) return false;
        if (basis === 'retail' && !/retail|menudeo|minorista|al publico/.test(label)) return false;
        if (basis === 'farm' && !/farm|granja|productor/.test(label)) return false;
        if (basis === 'pieces' && !/docena|dozen|caja|pieza|carton|charola/.test(fold(item.unit))) return false;
        // A broad carcass/whole-product index cannot stand in for a named cut or treatment.
        if (['cut', 'specific'].includes(basis)) return false;

        if (profile.commercialStages?.length === 1) {
            const stage = profile.commercialStages[0];
            if (stage === 'retail' && !/retail|menudeo|minorista/.test(label)) return false;
            if (stage === 'wholesale') {
                const isWholesale = item.priceBasis === 'wholesale'
                    || /wholesale|mayoreo|mayorista|cutout/.test(label)
                    || (/\bsniim\b/.test(sourceFold) && !/retail|menudeo|minorista/.test(label));
                if (!isWholesale) return false;
            }
        }
        return true;
    }

    return {
        profile,
        horizonCode,
        matches,
        query: positiveQuery,
        label: profile.countries.map(code => COUNTRIES.find(country => country.code === code)?.name || code).join(', '),
    };
}

function scopedProteinForecasts(artifact, query) {
    const scope = proteinContextScope(query);
    const ids = { pork: 'cerdo', beef: 'res', poultry: 'pollo', eggs: 'huevo' };
    const species = scope.profile.products.map(id => ids[id]).filter(Boolean);
    const forecasts = (artifact?.forecasts || [])
        .filter(item => item.available && item.primaryForecast && scope.matches(item) && (!species.length || species.includes(item.species)))
        .map(item => {
            if (!scope.horizonCode) return item;
            const forecast = (item.horizons || []).find(h => h.eligible && h.code === scope.horizonCode);
            return forecast ? { ...item, primaryForecast: forecast } : null;
        })
        .filter(Boolean);
    return { scope, forecasts, species };
}

module.exports = { proteinContextScope, scopedProteinForecasts };
