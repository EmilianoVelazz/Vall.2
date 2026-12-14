import { useEffect, useRef, useState } from 'react';
import { apiGet, apiPost } from '../api/client.js';
import './MlOperationsPanel.css';

const number = (value, digits = 1) => typeof value === 'number' && Number.isFinite(value)
  ? value.toLocaleString('es-MX', { maximumFractionDigits: digits }) : '—';
const date = value => value && Number.isFinite(Date.parse(value))
  ? new Intl.DateTimeFormat('es-MX', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'America/Mexico_City' }).format(new Date(value)) : 'Sin corte verificado';
const REASONS = {
  no_candidate: 'Aún no se ha registrado un candidato.', insufficient_pairs: 'Faltan resultados compartidos entre ambos modelos.',
  insufficient_market_samples: 'Faltan ventanas independientes por mercado y horizonte.', no_price_advantage: 'No acredita una reducción mínima del error frente al actual y al último precio.',
  probabilities_regressed: 'Las probabilidades del candidato no superan los controles.', market_regression: 'Hay mercados con deterioro en la comparación.',
  uncertain_advantage: 'La diferencia observada todavía no tiene evidencia suficiente.', candidate_stale: 'El candidato necesita un corte reciente antes de activarse.',
  unknown_candidate_recipe: 'Falta la huella verificable del método de entrenamiento.', identical_model: 'El candidato es idéntico al modelo actual.',
  pending_recovery: 'Hay una operación pendiente de recuperar. Evalúa el estado antes de continuar.',
  active_changed: 'El modelo activo cambió. Evalúa el estado antes de continuar.', coverage_lost: 'El candidato deja mercados vigentes sin cobertura.',
};
const NAMES = { protein: 'Proteínas', general: 'Finanzas y materias primas' };
const SPECIES_NAMES = { cerdo: 'Cerdo', res: 'Res', pollo: 'Pollo', huevo: 'Huevo', sin_especie: 'Sin especie' };

export function MlHealthView({ health }) {
  return <div className="ml-ops-health">
    <div className="ml-ops-kpis">
      <article><span>Proteínas vigentes</span><strong>{number(health.protein.activeSeries, 0)}<small> / {number(health.protein.totalSeries, 0)} series</small></strong><p>{number(health.protein.activeHorizons, 0)} horizontes publicables</p></article>
      <article><span>Finanzas y materias primas</span><strong>{number(health.general.activeHorizons, 0)}<small> pronósticos</small></strong><p>{number(health.general.assets, 0)} activos revisados</p></article>
      <article><span>Conocimiento de ORION</span><strong>{number(health.knowledge.embedded, 0)}<small> / {number(health.knowledge.documents, 0)}</small></strong><p>Documentos vigentes con vector válido</p></article>
      <article><span>Resultados posteriores</span><strong>{number(health.protein.prospective?.evaluated, 0)}</strong><p>Evaluaciones verificadas de proteínas</p></article>
    </div>
    <div className="ml-ops-alerts" aria-label="Observaciones de salud">
      {health.alerts.length ? health.alerts.map(alert => <p key={alert.code} className={`ml-ops-alert ml-ops-alert--${alert.severity}`}><span aria-hidden="true">{alert.severity === 'error' ? '!' : '•'}</span>{alert.text}</p>) : <p className="ml-ops-alert">Los controles revisados están al día.</p>}
    </div>
    <div className="ml-ops-columns">
      <article className="ml-ops-card"><span className="ml-ops-eyebrow">VALIDACIÓN HISTÓRICA · PROTEÍNAS</span><h4>Cómo se comportó con el pasado</h4>
        <dl><div><dt>Acierto direccional</dt><dd>{number(health.protein.historical.directionalAccuracyPct)}%</dd></div><div><dt>Reducción del error frente a referencia</dt><dd>{number(health.protein.historical.maeImprovementPct)}%</dd></div></dl>
        <p>Estos resultados no representan el rendimiento observado después de publicar los pronósticos.</p><small>Entrenamiento: {date(health.protein.generatedAt)} · CDMX</small>
      </article>
      <article className="ml-ops-card"><span className="ml-ops-eyebrow">SEGUIMIENTO PROSPECTIVO · PROTEÍNAS</span><h4>Qué sucedió después de pronosticar</h4>
        <dl><div><dt>Resultados con dirección evaluable</dt><dd>{number(health.protein.prospective?.directionalEvaluations, 0)}</dd></div><div><dt>Error porcentual promedio</dt><dd>{number(health.protein.prospective?.avgMapePct, 2)}%</dd></div><div><dt>Mejora frente al último precio</dt><dd>{number(health.protein.prospective?.baselineImprovementPct, 2)}%</dd></div></dl>
        <p>Un resultado negativo indica más error que la referencia. Una muestra pequeña no demuestra mejora sostenida.</p>
      </article>
    </div>
    <section className="ml-ops-card"><h4>Cobertura de proteínas por región</h4><div className="ml-ops-region-grid">{health.protein.regions.map(region => <article key={region.region}><strong>{region.region}</strong><span>{region.active} de {region.series} series con pronóstico</span><small>{region.stale} con observaciones antiguas</small></article>)}</div></section>
    <section className="ml-ops-card"><h4>Estado de las fuentes</h4><p>La vigencia considera la frecuencia de cada serie; una referencia mensual no se trata como cotización diaria.</p>
      <div className="ml-ops-table" tabIndex={0} role="region" aria-label="Fuentes públicas de los modelos"><table><thead><tr><th>Fuente</th><th>Series</th><th>Por revisar</th><th>Última observación</th></tr></thead><tbody>{health.protein.sources.map(source => <tr key={source.name}><td>{source.name}</td><td>{source.series}</td><td>{source.stale || 'Al día'}</td><td>{source.latestDate || 'Sin fecha'}</td></tr>)}</tbody></table></div>
    </section><p className="ml-ops-privacy">{health.privacy}</p>
  </div>;
}

export function MlLaboratoryView({ comparison, localActionsEnabled, busy, onAction }) {
  const candidate = comparison.candidate, required = comparison.policy.minimumPairs;
  return <div className="ml-ops-laboratory">
    <article className="ml-ops-card ml-ops-experiment"><div><span className="ml-ops-eyebrow">COMPARACIÓN PROSPECTIVA · {NAMES[comparison.family]}</span><h4>{candidate ? 'Candidato en observación' : 'Listo para recibir un candidato'}</h4>
      <p>Los próximos entrenamientos locales se registran para comparar; el modelo actual sigue atendiendo informes y chat.</p></div>
      <span className={`ml-ops-status ${comparison.promotion.eligible ? 'ml-ops-status--ok' : ''}`}>{comparison.promotion.eligible ? 'Cumple los controles' : 'En observación'}</span>
    </article>
    <div className="ml-ops-kpis"><article><span>Pares sin solapamiento por serie</span><strong>{comparison.pairs}<small> / {required} mínimo</small></strong><progress max={required} value={Math.min(required, comparison.pairs)} aria-label="Progreso de resultados compartidos" /></article><article><span>Objetivos pendientes compartidos</span><strong>{comparison.pending}</strong><p>Se evaluarán cuando exista un precio posterior verificable</p></article><article><span>Ventanas sin pareja</span><strong>{comparison.unmatched}</strong><p>Se conservan, pero no prueban ventaja comparativa</p></article></div>
    <div className="ml-ops-columns"><article className="ml-ops-card"><h4>Modelo actual</h4><p>{comparison.active?.version || 'Sin registrar'}</p><small>Corte: {date(comparison.active?.generatedAt)}</small></article><article className="ml-ops-card"><h4>Candidato</h4><p>{candidate?.version || 'A la espera del próximo entrenamiento de prueba'}</p><small>Corte: {date(candidate?.generatedAt)}</small></article></div>
    <section className="ml-ops-card"><h4>Comparación en las mismas ventanas</h4><p>Mismo mercado, presentación, unidad, corte, horizonte y fecha objetivo. Los resultados revisados o solapados no cuentan como evidencia independiente.</p>
      <div className="ml-ops-table" tabIndex={0} role="region" aria-label="Modelo actual contra candidato y último precio"><table><thead><tr><th>Métrica</th><th>Actual</th><th>Candidato</th><th>Último precio</th></tr></thead><tbody>
        <tr><th>Error porcentual promedio</th><td>{number(comparison.activeScore.mapePct, 2)}%</td><td>{number(comparison.candidateScore.mapePct, 2)}%</td><td>{number(comparison.baselineScore.mapePct, 2)}%</td></tr>
        <tr><th>Acierto de dirección</th><td>{number(comparison.activeScore.directionAccuracyPct)}%</td><td>{number(comparison.candidateScore.directionAccuracyPct)}%</td><td>Referencia constante</td></tr>
        <tr><th>Error de probabilidades · menor es mejor</th><td>{number(comparison.activeScore.brier, 4)}</td><td>{number(comparison.candidateScore.brier, 4)}</td><td>No asigna probabilidades</td></tr>
      </tbody></table></div>
      {!comparison.pairs && <p className="ml-ops-empty">Todavía no hay resultados compartidos suficientes. No se rellenan con pruebas sintéticas ni con predicciones creadas después del resultado.</p>}
    </section>
    {comparison.family === 'protein' && <section className="ml-ops-card"><h4>Precisión pareada por especie y horizonte</h4>
      <p>Cada resultado compara el mismo objetivo contra el modelo activo, el candidato y el último precio conocido. Las ventanas se cuentan sin solapamiento dentro de cada mercado; mercados distintos no implican resultados estadísticamente independientes.</p>
      {comparison.speciesHorizon?.length
        ? <div className="ml-ops-table" tabIndex={0} role="region" aria-label="Comparación pareada por especie y horizonte"><table><thead><tr>
          <th>Especie</th><th>Horizonte</th><th>Mercados con pares</th><th>Ventanas pareadas</th>
          <th>MAPE actual</th><th>MAPE candidato</th><th>MAPE último precio</th><th>Candidato vs actual</th><th>Candidato vs último</th>
        </tr></thead><tbody>{comparison.speciesHorizon.map(row => <tr key={`${row.species}-${row.horizon}`}>
          <td>{SPECIES_NAMES[row.species] || row.species}</td><td>{row.horizon}</td><td>{row.marketsWithPairs} / {row.markets}</td><td>{row.pairs}</td>
          <td>{number(row.active.mapePct, 2)}%</td><td>{number(row.candidate.mapePct, 2)}%</td><td>{number(row.baseline.mapePct, 2)}%</td>
          <td>{number(row.improvementVsActivePct, 2)}%</td><td>{number(row.improvementVsBaselinePct, 2)}%</td>
        </tr>)}</tbody></table></div>
        : <p className="ml-ops-empty">No hay pronósticos vigentes del modelo activo y del candidato para desglosar por especie y horizonte.</p>}
      <small>Una mejora positiva significa menos error porcentual del candidato. Un porcentaje negativo indica deterioro; la tabla informa evidencia, no garantiza resultados futuros.</small>
    </section>}
    <section className="ml-ops-card"><h4>Condiciones para activar una mejora</h4><p>Al menos {required} pares independientes, {comparison.policy.minimumPairsPerMarket} por mercado y horizonte, reducción de error de {comparison.policy.minimumImprovementPct}% frente a ambas referencias y evidencia de ventaja en la comparación.</p>
      <ul className="ml-ops-reasons">{comparison.promotion.reasons.map(reason => <li key={reason}>{REASONS[reason] || 'Hay un control pendiente de revisión.'}</li>)}</ul>
      <div className="ml-ops-actions"><button type="button" className="ac-btn" disabled={!localActionsEnabled || busy || !comparison.promotion.eligible} onClick={() => onAction('activate', comparison.family, candidate?.revision)}>Activar candidato local</button>
        <button type="button" className="ac-btn ac-btn-secondary" disabled={!localActionsEnabled || busy || !comparison.rollbackAvailable} onClick={() => onAction('rollback', comparison.family, comparison.rollbackRevision)}>Restablecer versión anterior</button></div>
      <small>La activación conserva una copia verificable para volver atrás. No modifica la versión publicada.</small>
    </section>
    {comparison.groups.length > 0 && <section className="ml-ops-card"><h4>Resultados por mercado y horizonte</h4><div className="ml-ops-table" tabIndex={0} role="region" aria-label="Evaluación por mercado"><table><thead><tr><th>Serie</th><th>Horizonte</th><th>Pares</th><th>Error actual</th><th>Error candidato</th></tr></thead><tbody>{comparison.groups.map(g => <tr key={`${g.symbol}-${g.horizon}`}><td>{g.symbol}</td><td>{g.horizon}</td><td>{g.pairs}</td><td>{number(g.active.mapePct, 2)}%</td><td>{number(g.candidate.mapePct, 2)}%</td></tr>)}</tbody></table></div></section>}
  </div>;
}

export default function MlOperationsPanel({ view }) {
  const [payload, setPayload] = useState(null), [family, setFamily] = useState('protein');
  const [loading, setLoading] = useState(true), [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState(''), [revision, setRevision] = useState(0);
  const actionController = useRef(null);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true); setError('');
    apiGet('/api/admin/ml-operations', { signal: controller.signal, cache: 'no-store' }).then(({ ok, data }) => {
      if (!ok || !data?.health || !Array.isArray(data?.laboratory?.families)) throw Error(data?.error || 'No se pudo verificar el panel.');
      setPayload(data);
    }).catch(e => { if (!controller.signal.aborted) setError(e.message); }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => { controller.abort(); actionController.current?.abort(); };
  }, [revision]);
  async function act(action, selectedFamily, expectedRevision) {
    if (busy) return;
    setBusy(true); setError(''); setNotice('');
    const controller = new AbortController(); actionController.current = controller;
    try {
      const { ok, data } = await apiPost('/api/admin/ml-lab/' + action, { family: selectedFamily, expectedRevision }, { signal: controller.signal });
      if (!ok || !data.success) throw Error(data.error || 'No se completó la revisión.');
      setPayload(data); setNotice(action === 'review' ? 'Datos revisados. Se conservaron los pronósticos originales.' : action === 'activate' ? 'Candidato activado en local; copia anterior conservada.' : 'Versión anterior restablecida en local.');
    } catch (e) { if (!controller.signal.aborted) setError(e.message); }
    finally { if (!controller.signal.aborted) setBusy(false); }
  }
  if (loading) return <p className="ml-ops-empty" role="status">Verificando modelos y fuentes…</p>;
  return <section className="ml-ops" aria-label={view === 'operations' ? 'Salud de modelos y datos' : 'Laboratorio de comparación ML'}>
    {error && <div><p className="ml-ops-alert ml-ops-alert--error" role="alert">{error}</p><button className="ac-btn ac-btn-secondary" type="button" onClick={() => setRevision(r => r + 1)}>Reintentar</button></div>}{notice && <p className="ml-ops-alert" role="status">{notice}</p>}
    {payload && <><header className="ml-ops-heading"><div><span className="ml-ops-eyebrow">CONTROL DE CALIDAD · VALLNEWS</span><h3>{view === 'operations' ? 'Modelos y datos, bajo observación.' : 'Las mejoras se demuestran con resultados.'}</h3><p>Revisión: {date(payload.health.checkedAt)} · CDMX</p></div><div className="ml-ops-actions"><button type="button" className="ac-btn ac-btn-secondary" disabled={busy} onClick={() => setRevision(r => r + 1)}>Actualizar panel</button><button type="button" className="ac-btn ac-btn-secondary" disabled={busy || !payload.laboratory.localActionsEnabled} onClick={() => act('review')}>{busy ? 'Evaluando…' : 'Evaluar datos disponibles'}</button></div></header>
      {!payload.laboratory.localActionsEnabled && <p className="ml-ops-empty">Panel de consulta. Las acciones de comparación y activación están restringidas al entorno local.</p>}
      {view === 'operations' ? <MlHealthView health={payload.health} /> : <><div className="ml-ops-family" role="group" aria-label="Familia de modelos">{payload.laboratory.families.map(item => <button key={item.family} type="button" aria-pressed={family === item.family} onClick={() => setFamily(item.family)}>{NAMES[item.family]}</button>)}</div>
        <MlLaboratoryView comparison={payload.laboratory.families.find(f => f.family === family)} localActionsEnabled={payload.laboratory.localActionsEnabled} busy={busy} onAction={act} /></>}
    </>}
  </section>;
}
