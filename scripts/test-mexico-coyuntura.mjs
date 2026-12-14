import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mexicoExecutiveReport } from '../shared/report-mexico-executive.mjs';
import { panoramaReport } from '../shared/report-panorama.mjs';

const require = createRequire(import.meta.url);
const { parseBanxicoCoyuntura } = require('../backend/services/mexico-macro');
const { buildMexicoReports } = require('../backend/services/mexico-executive-reports');
const { composeMexicoPanorama } = require('../backend/lib/report-panorama');
const { input, time } = require('./lib/mexico-report-fixture.cjs');

const samplePayload = {
  bmx: {
    series: [
      {
        idSerie: 'SP30578',
        datos: [
          { fecha: '01/08/2026', dato: '3.26' },
          { fecha: '01/09/2026', dato: '3.45' },
          { fecha: '01/10/2026', dato: '3.75' },
          { fecha: '01/12/2026', dato: '9.99' }, // future relative to 2026-10-12
          { fecha: '01/07/2026', dato: 'N/E' },
        ],
      },
      {
        idSerie: 'SP74625',
        datos: [
          { fecha: '01/08/2025', dato: '140.00' },
          { fecha: '01/09/2025', dato: '141.00' },
          { fecha: '01/10/2025', dato: '142.00' },
          { fecha: '01/08/2026', dato: '145.60' }, // +4.00% YoY
          { fecha: '01/09/2026', dato: '146.64' }, // +4.00% YoY
          { fecha: '01/10/2026', dato: '147.68' }, // +4.00% YoY
        ],
      },
      {
        idSerie: 'SF61745',
        datos: [
          { fecha: '08/10/2026', dato: '6.50' },
          { fecha: '09/10/2026', dato: '6.25' },
          { fecha: '12/10/2026', dato: '6.25' },
          { fecha: '15/10/2026', dato: '5.00' }, // future
        ],
      },
      {
        idSerie: 'SF43783',
        datos: [
          { fecha: '08/10/2026', dato: '6.70' },
          { fecha: '09/10/2026', dato: '6.51' },
          { fecha: '12/10/2026', dato: '6.45' },
        ],
      },
      {
        idSerie: 'SR17692',
        datos: [
          { fecha: '01/09/2025', dato: '100.0' },
          { fecha: '01/09/2026', dato: '103.5' }, // +3.5% YoY
        ],
      },
      {
        idSerie: 'SE27803',
        datos: [
          { fecha: '01/09/2026', dato: '5,000.0' },
          { fecha: '01/10/2026', dato: '5,500.0' }, // +10% MoM
        ],
      },
    ],
  },
};

const cutoff = '2026-10-12';
const parsed = parseBanxicoCoyuntura(samplePayload, cutoff);

const cpi = parsed.find(x => x.id === 'mx_cpi_yoy');
assert.equal(cpi.value, 3.75);
assert.equal(cpi.period, '2026-10');
assert.equal(cpi.change, 0.3);
assert.equal(cpi.changeUnit, 'p. p.');

const core = parsed.find(x => x.id === 'mx_core_cpi_yoy');
assert.equal(core.value, 4);
assert.equal(core.period, '2026-10');

const policy = parsed.find(x => x.id === 'mx_policy_rate');
assert.equal(policy.value, 6.25);
assert.equal(policy.period, '2026-10-12');
assert.equal(policy.change, 0);

const igae = parsed.find(x => x.id === 'mx_igae_yoy');
assert.equal(igae.value, 3.5);
assert.equal(igae.period, '2026-09');

const rem = parsed.find(x => x.id === 'mx_remittances_monthly');
assert.equal(rem.value, 5500);
assert.equal(rem.change, 10);
assert.equal(rem.changeUnit, '%');

// Build full Mexico reports with coyuntura and verify mx_overview + Panorama de México cover
const enrichedInput = structuredClone(input);
enrichedInput.macro.coyuntura = parsed;
const reports = buildMexicoReports(enrichedInput, time);
const overview = reports.find(r => r.key === 'mx_overview');
assert.ok(overview.tables.some(t => t.title === 'Coyuntura macroeconómica · Banxico e INEGI'));
assert.ok(overview.visuals.some(v => v.type === 'line' && v.title.includes('Inflación anual')));
assert.ok(overview.visuals.some(v => v.type === 'line' && v.title.includes('Tasas de referencia')));

const model = mexicoExecutiveReport(overview, { annexTables: [], visuals: [] });
assert.equal(model.results[0].title, 'Coyuntura macroeconómica · Banxico e INEGI', 'Coyuntura table should appear first in mx_overview');
assert.match(model.summary, /Coyuntura oficial vigente/);
assert.ok(model.visuals.some(v => v.mexicoWindow === 'coyuntura' && v.requiredInPrint));

const snapshot = composeMexicoPanorama({ generatedAt: time.toISOString(), reports });
const panorama = panoramaReport(snapshot.reports.find(r => r.key === 'mx_overview'));
const coverIds = panorama.panorama.signals.map(s => s.id);
assert.ok(coverIds.includes('mx-cpi'), 'Cover must include Inflación anual INPC general');
assert.ok(coverIds.includes('mx-policy-rate'), 'Cover must include Tasa objetivo Banxico');

console.log('Mexico coyuntura Banxico/INEGI tests passed.');
