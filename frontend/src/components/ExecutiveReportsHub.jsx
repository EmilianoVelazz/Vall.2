import {readReportSelection,saveReportSelection} from '../lib/reportReadingMemory.js';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { startGeminiLive, supportsGeminiLive } from '../lib/geminiLive.js';
import {
  normalizePreferences,
  reportPreferencesChanged,
} from '../lib/executiveReportPreferences.js';
import { reportEditionPreferences, visibleReportEdition, reportAiFocusSignature, reportHasContent } from '../lib/reportAiPreferences.js';
import { reportLayout } from '../lib/reportLayout.js';
import {reportPresentation,REPORT_PRESENTATION_VERSION} from '../lib/reportPresentation.js';
import { requestReportPdf,requestReportFile } from '../lib/reportPdf.js';
import {createReportPdfCache} from '../lib/reportPdfCache.js';
import {reportDownloadName} from '../../../shared/report-download-name.mjs';
import useIdioma,{leerIdioma,IDIOMAS} from '../lib/idioma.js';
import {useLocalizedReport} from '../lib/useLocalizedReport.js';
import {reportEmailState} from '../lib/reportEmailState.js';
import {useReportText} from '../lib/reportLocale.jsx';
import { reportJsonRequest,verifyReportOwner } from '../lib/reportRequest.js';
import { isReportDocument, isReportLibrary } from '../lib/reportDataValidation.js';
import { useReportPreferences } from '../lib/useReportPreferences.js';
import './ExecutiveReportsHub.css';
import ReportWorkspace from './ReportWorkspace.jsx';
import { ReportReader, reportText, reportChapters, cutLabel } from './ReportReaderView.jsx';
import { createReportDraft } from '../lib/reportCreation.js';
import REPORT_COLLECTIONS from '../../../shared/report-collections.json';
import CREATION_FIELDS from '../../../shared/report-creation-fields.json';
import { readReportDraft, writeReportDraft, discardReportDraft } from '../lib/reportDraftSession.js';

export { ReportReader };

const AREAS = REPORT_COLLECTIONS;

const DEFAULT_DELIVERY = Object.freeze({ enabled: false, frequency: 'daily', time: '08:00', weekday: 1, dataQualityPolicy: 'warn' });
const DELIVERY_FREQUENCIES = [
  ['twice_daily', 'Con cada corte disponible (06:00 y 14:00)'],
  ['daily', 'Todos los días'],
  ['weekdays', 'De lunes a viernes'],
  ['weekly', 'Una vez por semana'],
];
const DELIVERY_DAYS = [
  [1, 'Lunes'], [2, 'Martes'], [3, 'Miércoles'], [4, 'Jueves'], [5, 'Viernes'], [6, 'Sábado'], [0, 'Domingo'],
];
const DELIVERY_HOURS = Array.from({ length: 24 }, (_, hour) => {
  const value = `${String(hour).padStart(2, '0')}:00`;
  return [value, value];
});

function deliveryDraft(schedule) {
  return { ...DEFAULT_DELIVERY, ...(schedule?.delivery || {}), dataQualityPolicy: schedule?.preferences?.dataQualityPolicy === 'block' ? 'block' : 'warn', enabled: Boolean(schedule?.delivery) };
}

function deliveryDescription(delivery) {
  if (!delivery?.enabled) return 'No recibirás envíos automáticos de este informe.';
  if (delivery.frequency === 'twice_daily') return 'Se prepara una edición nueva al terminar cada corte: 06:00 y 14:00.';
  const frequency = DELIVERY_FREQUENCIES.find(([key]) => key === delivery.frequency)?.[1] || 'Todos los días';
  const day = delivery.frequency === 'weekly'
    ? ` · ${DELIVERY_DAYS.find(([key]) => key === Number(delivery.weekday))?.[1] || 'Lunes'}`
    : '';
  return `${frequency}${day} a las ${delivery.time} (hora de Ciudad de México).`;
}

function ReportOrigin({report}) {
  const t=useReportText();
  return report.baseReport ? <p className="erh-report-origin">{t('Reporte base de')} {t(AREAS[report.baseReport.collection]?.label)}: <b>{report.baseReport.title}</b> · {cutLabel(report.baseReport.generatedAt,t.locale,t)}</p> : null;
}

export default function ExecutiveReportsHub({onAnnex, visible = true}) {
  const presentationVersion=REPORT_PRESENTATION_VERSION;
  const [language]=useIdioma();
  const [requestedEdition] = useState(() => new URLSearchParams(window.location.search).get('informe') || '');
  const [resumeSelection,setResumeSelection]=useState(null),[readingOwner,setReadingOwner]=useState('');
  const resumedOwner=useRef(''),resumeRef=useRef(null);
  const [area, setArea] = useState(() => requestedEdition ? 'mine' : 'finance');
  const [reportSets, setReportSets] = useState({ finance: null, markets: null });
  const [selected, setSelected] = useState({ finance: null, markets: null });
  const selectedRef=useRef(selected);selectedRef.current=selected;
  const [pendingCuts,setPendingCuts]=useState({});
  const manualRefresh=useRef(false);
  const [loadingArea, setLoadingArea] = useState('');
  const [refreshingArea,setRefreshingArea]=useState('');
  const libraryFetchedAt=useRef({});
  const loading = loadingArea === area;
  const [libraryError, setLibraryError] = useState({area:'',message:''});
  const [opening, setOpening] = useState({ id: '', pending: false, error: '' });
  const [status, setStatus] = useState('Elige una familia para consultar el último corte.');
  const [reader, setReader] = useState(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [pdfPreviewUrl, setPdfPreviewUrl] = useState('');
  const [pdfPreviewLoading, setPdfPreviewLoading] = useState(false);
  const [pdfPreviewError,setPdfPreviewError]=useState('');
  const [downloadingPdf, setDownloadingPdf] = useState(false);
  const [downloadingData,setDownloadingData]=useState(false);
  const [creationOpen, setCreationOpen] = useState(false);
  const [deliveryOpen,setDeliveryOpen]=useState(false);
  const [deliveryFeedback,setDeliveryFeedback]=useState({kind:'',message:''});
  const [mailStatus,setMailStatus]=useState(null);
  const [mailStatusLoading,setMailStatusLoading]=useState(false);
  const [mailStatusReload,setMailStatusReload]=useState(0);
  const [scheduleLoading,setScheduleLoading]=useState(false);
  const [scheduleLoadError,setScheduleLoadError]=useState('');
  const [scheduleReload,setScheduleReload]=useState(0);
  const [deleteTarget,setDeleteTarget]=useState(null);
  const [deletingReport,setDeletingReport]=useState(false);
  const [deleteError,setDeleteError]=useState('');
  const { preferences, ready: preferencesHydrated, email: accountEmail, setPreferences } = useReportPreferences();
  const [sendingEmail, setSendingEmail] = useState(false);
  const [emailSchedules, setEmailSchedules] = useState([]);
  const [schedulingEmail, setSchedulingEmail] = useState(false);
  const [delivery, setDelivery] = useState(() => ({ ...DEFAULT_DELIVERY }));
  const [deliveryCategory,setDeliveryCategory]=useState('finance');
  const [deliveryTargets,setDeliveryTargets]=useState([]);
  const [deliveryUseAi,setDeliveryUseAi]=useState(false);
  const [deliveryCatalogLoading,setDeliveryCatalogLoading]=useState(false);
  const [deliveryCatalogError,setDeliveryCatalogError]=useState('');
  const [deliveryCatalogReload,setDeliveryCatalogReload]=useState(0);
  const [recipientChoice,setRecipientChoice]=useState({mode:'account',email:''});
  const [reloadVersion, setReloadVersion] = useState(0);
  const currentEdition = useRef('');
  const mounted = useRef(true);
  const openRequest = useRef(0);
  const libraryRequest = useRef(null);
  const editionRequest = useRef(null);
  const saveRequest = useRef(null);
  const deleteRequest = useRef(null);
  const creationId = useRef('');
  const saveIntent = useRef(null);
  const loadedDraftOwner = useRef('');
  const deliveryRequest = useRef(null);
  const deliveryChangeVersion=useRef(0);
  const deliveryDraftSignature=useRef('');
  const previewRequest = useRef(null);
  const downloadRequest = useRef(null);
  const pdfArtifact=useRef(null);
  const [pdfCache]=useState(()=>createReportPdfCache());
  useEffect(()=>()=>pdfCache.clear(),[pdfCache]);
  const openedLink = useRef('');
  const reportAccount = useRef(accountEmail);
  useEffect(() => {
    if (reportAccount.current === accountEmail) return;
    pdfCache.clear();
    reportAccount.current = accountEmail; openRequest.current++;resumedOwner.current='';resumeRef.current=null;setResumeSelection(null);setReadingOwner('');
    for (const request of [aiRequest, libraryRequest, editionRequest, saveRequest, deleteRequest, deliveryRequest, previewRequest, downloadRequest]) { request.current?.abort(); request.current=null; }
    setAiGenerating(false);setSavingContent(false);setPdfPreviewLoading(false);setDownloadingPdf(false);setDownloadingData(false);setLoadingArea('');setLibraryError({area:'',message:''});setOpening({id:'',pending:false,error:''});
    setAiBefore(null);setAiError('');setAiInstructions('');setDraftPreferences(null);setCreationOverrides([]);aiMaterial.current=null;
    setSaveIssue('');setRecoverableDraft(null);setDraftStorageStatus('idle');creationId.current='';saveIntent.current=null;loadedDraftOwner.current='';
    setSelected({finance:null,markets:null,mexico:null,mine:null});
    setPendingCuts({});
    setReportSets(current => ({ ...current, mine: null }));
    setContentDraft(null);
    // Public collections already reload when accountEmail changes. Private
    // editions need a second pass after clearing the previous owner's cache.
    if(area==='mine')setReloadVersion(value => value + 1);
    setCreationOpen(false);
    setDeleteTarget(null);setDeletingReport(false);setDeleteError('');
    setDeliveryOpen(false);setDeliveryFeedback({kind:'',message:''});setSendingEmail(false);setSchedulingEmail(false);
    setMailStatus(null);setMailStatusLoading(false);
    setRecipientChoice({mode:'account',email:''});
  }, [accountEmail,area,pdfCache]);

  const [contentDraft,setContentDraft]=useState(null);
  const draftRef = useRef(null);
  draftRef.current = contentDraft;
  const [savingContent,setSavingContent]=useState(false);
  const [aiInstructions,setAiInstructions]=useState('');
  const [aiTone,setAiTone]=useState('professional');
  const [draftPreferences,setDraftPreferences]=useState(null);
  const [creationOverrides,setCreationOverrides]=useState([]);
  const [saveIssue,setSaveIssue]=useState('');
  const [recoverableDraft,setRecoverableDraft]=useState(null);
  const [draftStorageStatus,setDraftStorageStatus]=useState('idle');
  const aiMaterial=useRef(null);
  const [aiGenerating,setAiGenerating]=useState(false);
  const [aiError,setAiError]=useState('');
  const [aiBefore,setAiBefore]=useState(null);
  const aiRequest=useRef(null);
  const saveUncertain=['uncertain','account'].includes(saveIssue);
  const reports = saveIssue==='account' || (area==='mine' && reportAccount.current!==accountEmail) ? [] : reportSets[area]?.data || [];
  useEffect(()=>{
    if(saveIssue!=='account') return;
    pdfCache.clear();
    for(const request of [aiRequest,libraryRequest,editionRequest,deleteRequest,deliveryRequest,previewRequest,downloadRequest]) request.current?.abort();
    reader?.stop?.().catch(()=>{});setReader(null);setEmailSchedules([]);
    setCreationOpen(false);setDeliveryOpen(false);setDeleteTarget(null);setPreviewOpen(false);
  },[saveIssue,reader,pdfCache]);
  useEffect(()=>()=>{ for (const request of [aiRequest, libraryRequest, editionRequest, saveRequest, deleteRequest, deliveryRequest, previewRequest, downloadRequest]) request.current?.abort(); },[]);

  useEffect(()=>{
    if(!preferencesHydrated || !accountEmail || resumedOwner.current===accountEmail)return;
    resumedOwner.current=accountEmail;setReadingOwner(accountEmail);
    const remembered=requestedEdition ? null : readReportSelection(accountEmail);
    resumeRef.current=remembered ? {...remembered,owner:accountEmail} : null;setResumeSelection(resumeRef.current);
    if(remembered){setSelected(current=>({...current,[remembered.area]:null}));setArea(remembered.area);}else if(!requestedEdition)setArea('finance');
  },[preferencesHydrated,accountEmail,requestedEdition]);
  const resumedReport=resumeSelection?.owner===accountEmail && resumeSelection.area===area ? reports.find(report=>(report.editionId || report.key)===resumeSelection.key) : null;
  const baseActive = selected[area] || (area==='mine' ? null : resumedReport || reports[0]) || null;
  useEffect(()=>{
    if(!accountEmail || !baseActive || contentDraft || saveIssue==='account' || readingOwner!==accountEmail)return;
    saveReportSelection(accountEmail,{area,key:baseActive.editionId || baseActive.key});
  },[accountEmail,baseActive,area,contentDraft,saveIssue,readingOwner]);
  const editorPreferences = useMemo(()=>draftPreferences || reportEditionPreferences(baseActive,preferences),[draftPreferences,baseActive,preferences]);
  const visibleActive=useMemo(()=>reportPresentation(visibleReportEdition(contentDraft || baseActive,editorPreferences)),[contentDraft,baseActive,editorPreferences]);
  const active = reportAccount.current===accountEmail && saveIssue!=='account' ? visibleActive : null;
  const chapters=useMemo(()=>reportChapters(active),[active]);
  const outputTitle=active ? `VALLNEWS · ${AREAS[area].label} · ${active.title}` : '';
  const localized=useLocalizedReport(active,outputTitle,language,accountEmail);
  const isPersonalized = reportPreferencesChanged(editorPreferences);
  const generationInstructions=aiInstructions.trim() || (creationOverrides.length ? 'Crea un informe con los datos disponibles, orientado a las preferencias que elegí. Señala la información que falta para tomar decisiones.' : '');
  const aiPending = Boolean(contentDraft && (active?.aiEdition ? (
    reportAiFocusSignature(active.aiEdition.preferences) !== reportAiFocusSignature(editorPreferences)
    || JSON.stringify(creationOverrides)!==JSON.stringify(active.aiEdition.preferenceOverrides || [])
    || (
      generationInstructions !== (active.aiEdition.instructions || '').trim()
      || aiTone !== (active.aiEdition.tone || 'professional')
    )
  ) : Boolean(generationInstructions)));
  const updateCreationPreference=(key,value)=>{
    if(!contentDraft || aiGenerating || savingContent || saveUncertain || !CREATION_FIELDS.includes(key)) return;
    const automatic=(['audience','depth','decisionHorizon','confidentiality'].includes(key) && value==='auto') || (key==='customTitle' && !String(value).trim());
    if(!automatic || key==='customTitle') setDraftPreferences(current=>key.startsWith('sections.')
      ? {...(current || editorPreferences),sections:{...(current || editorPreferences).sections,[key.slice(9)]:value}}
      : {...(current || editorPreferences),[key]:value});
    setCreationOverrides(current=>CREATION_FIELDS.filter(field=>field===key ? !automatic : current.includes(field)));
    setAiError('');
  };
  const scheduleSource=active?.baseReport ? {area:active.baseReport.collection,reportKey:active.baseReport.key} : baseActive && !baseActive.userEdition ? {area,reportKey:baseActive.key} : null;
  const activeSchedule=scheduleSource ? emailSchedules.find(schedule=>schedule.area===scheduleSource.area && schedule.reportKey===scheduleSource.reportKey) : null;
  const deliverySelectedSchedules=emailSchedules.filter(schedule=>deliveryTargets.includes(schedule.area+':'+schedule.reportKey));
  const deliveryActiveSchedule=deliveryTargets.length===1 ? deliverySelectedSchedules[0] : null;
  const recipientEmail=recipientChoice.mode==='other' ? recipientChoice.email.trim().toLowerCase() : accountEmail;
  const recipientValid=Boolean(recipientEmail && recipientEmail.length<=254 && /^[^\s@,;<>]+@(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(recipientEmail));
  const nextRefreshAt = reportSets[area]?.nextRefreshAt;
  // A corrected publication can retain its key, timestamp and edition number.
  // Cache the complete selected source, so its PDF never survives a data change.
  const editionKey=useMemo(()=>JSON.stringify([presentationVersion,language,area,accountEmail,baseActive,preferences,draftPreferences,contentDraft]),[presentationVersion,language,area,accountEmail,baseActive,preferences,draftPreferences,contentDraft]);
  currentEdition.current = editionKey;

  const sessionStorage=()=>{try {return window.sessionStorage;} catch {return null;}};
  const draftRecord=()=>({version:1,owner:accountEmail.toLowerCase(),creationId:creationId.current,report:contentDraft,material:aiMaterial.current || contentDraft,preferences:editorPreferences,overrides:creationOverrides,instructions:aiInstructions,tone:aiTone,undo:aiBefore,saveIntent:saveIntent.current,saveIssue:savingContent || saveUncertain ? 'uncertain' : saveIssue});
  useEffect(()=>{
    if(!accountEmail || !preferencesHydrated || loadedDraftOwner.current===accountEmail) return;
    loadedDraftOwner.current=accountEmail;
    const recovered=readReportDraft(sessionStorage(),accountEmail);
    setRecoverableDraft(recovered.record);setDraftStorageStatus(recovered.status);
  },[accountEmail,preferencesHydrated]);
  useEffect(()=>{
    if(!contentDraft || !accountEmail || loadedDraftOwner.current!==accountEmail) return undefined;
    const flush=()=>setDraftStorageStatus(writeReportDraft(sessionStorage(),accountEmail,draftRecord()) ? 'saved' : 'unavailable');
    const timer=window.setTimeout(flush,500);
    const flushOnLeave=()=>{window.clearTimeout(timer);writeReportDraft(sessionStorage(),accountEmail,draftRecord());};
    window.addEventListener('pagehide',flushOnLeave);
    window.addEventListener('beforeunload',flushOnLeave);
    return ()=>{window.clearTimeout(timer);window.removeEventListener('pagehide',flushOnLeave);window.removeEventListener('beforeunload',flushOnLeave);};
    // Cada cambio del pedido o de su resultado se conserva en esta pestaña con debounce.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[accountEmail,contentDraft,draftPreferences,creationOverrides,aiInstructions,aiTone,aiBefore,saveIssue,savingContent]);
  useEffect(()=>{
    if(!contentDraft || draftStorageStatus!=='unavailable') return undefined;
    const protect=event=>{event.preventDefault();event.returnValue='';};
    window.addEventListener('beforeunload',protect);
    return ()=>window.removeEventListener('beforeunload',protect);
  },[contentDraft,draftStorageStatus]);
  const resumeDraft=()=>{
    if(!recoverableDraft || contentDraft || aiGenerating || savingContent) return;
    const record=recoverableDraft;
    cancelOpening();setArea('mine');setSelected(current=>({...current,mine:null}));
    creationId.current=record.creationId;saveIntent.current=record.saveIntent || null;aiMaterial.current=record.material;
    setContentDraft(record.report);setDraftPreferences(record.preferences);setCreationOverrides(record.overrides);setAiInstructions(record.instructions);setAiTone(record.tone);
    setSaveIssue(record.saveIntent ? 'uncertain' : '');setAiBefore(record.undo || null);setAiError('');setRecoverableDraft(null);
    setStatus(record.saveIntent ? 'Recuperamos el borrador. Reintenta el guardado para comprobar el mismo informe, sin crear duplicados.' : 'Borrador recuperado. Puedes continuar donde te quedaste.');
  };
  const pauseDraft=()=>{
    if(!contentDraft || aiGenerating || savingContent) return;
    const record=draftRecord();
    if(!writeReportDraft(sessionStorage(),accountEmail,record)) {setDraftStorageStatus('unavailable');setStatus('Este navegador no pudo conservar el borrador. Mantén esta pestaña abierta y guarda el informe antes de salir.');return;}
    setRecoverableDraft(record);setContentDraft(null);setDraftPreferences(null);setCreationOverrides([]);setAiBefore(null);setAiError('');setAiInstructions('');setSaveIssue('');
    aiMaterial.current=null;saveIntent.current=null;creationId.current='';
    setStatus('Tu borrador queda en esta pestaña. Puedes revisar la biblioteca y continuar después.');
  };

  useEffect(() => () => { reader?.stop?.().catch(() => {}); }, [reader]);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => () => { if (pdfPreviewUrl) URL.revokeObjectURL(pdfPreviewUrl); }, [pdfPreviewUrl]);

  useEffect(() => {
    setEmailSchedules([]);setScheduleLoadError('');
    if(!accountEmail) {setScheduleLoading(false);return undefined;}
    const controller = new AbortController();
    setScheduleLoading(true);
    reportJsonRequest('/api/report-email-schedules',{signal:controller.signal},{expectedOwner:accountEmail,errorMessage:'No pudimos consultar tus programaciones.'})
      .then(payload=>{if(!Array.isArray(payload.data)) throw Error('La lista de programaciones está incompleta.');if(!controller.signal.aborted) setEmailSchedules(payload.data);})
      .catch(error=>{if(!controller.signal.aborted) {if(error.code==='REPORT_ACCOUNT_CHANGED') setSaveIssue('account');setScheduleLoadError(error.message);}})
      .finally(()=>{if(!controller.signal.aborted) setScheduleLoading(false);});
    return () => controller.abort();
  }, [accountEmail,scheduleReload]);

  useEffect(() => {
    if (!deliveryOpen || !accountEmail) return undefined;
    const controller=new AbortController();
    setMailStatusLoading(true);setMailStatus(null);
    reportJsonRequest('/api/report-email/status',{signal:controller.signal},{expectedOwner:accountEmail,timeoutMs:10000,errorMessage:'No pudimos comprobar el servidor de correo.'})
      .then(payload=>{
        if(typeof payload.mail?.configured!=='boolean') throw Error('El servidor no dispone de la comprobación de correo actualizada.');
        if(controller.signal.aborted) return;
        setMailStatus(payload.mail);
        if(payload.mail.configured) {
          setDeliveryFeedback(current=>current.code==='REPORT_EMAIL_NOT_CONFIGURED' || current.message==='El envío por correo aún no está configurado en el servidor.' ? {kind:'',message:''} : current);
          setStatus(current=>current==='El envío por correo aún no está configurado en el servidor.' || current.startsWith('El servidor no tiene configurado el correo:') ? 'Configuración de correo comprobada.' : current);
        }
      })
      .catch(error=>{if(!controller.signal.aborted) {if(error.code==='REPORT_ACCOUNT_CHANGED') setSaveIssue('account');setMailStatus({configured:null,message:error.message});}})
      .finally(()=>{if(!controller.signal.aborted) setMailStatusLoading(false);});
    return ()=>controller.abort();
  },[deliveryOpen,accountEmail,mailStatusReload]);

  useEffect(()=>{
    if(!deliveryOpen || !accountEmail) return undefined;
    const controller=new AbortController();let timer,running=false;
    const refresh=async()=>{
      if(running || controller.signal.aborted) return;
      running=true;clearTimeout(timer);
      const version=deliveryChangeVersion.current;
      try {
        const [scheduled,mail]=await Promise.all([
          reportJsonRequest('/api/report-email-schedules',{signal:controller.signal},{expectedOwner:accountEmail,timeoutMs:10000,errorMessage:'No pudimos consultar tus programaciones.'}),
          reportJsonRequest('/api/report-email/status',{signal:controller.signal},{expectedOwner:accountEmail,timeoutMs:10000,errorMessage:'No pudimos comprobar el servidor de correo.'}),
        ]);
        if(!controller.signal.aborted && version===deliveryChangeVersion.current) {
          if(Array.isArray(scheduled.data)) {setEmailSchedules(scheduled.data);setScheduleLoadError('');}
          if(typeof mail.mail?.configured==='boolean') setMailStatus(mail.mail);
        }
      } catch(error) {if(!controller.signal.aborted && error.code==='REPORT_ACCOUNT_CHANGED') setSaveIssue('account');}
      finally {running=false;if(!controller.signal.aborted) timer=setTimeout(refresh,30000);}
    };
    timer=setTimeout(refresh,30000);window.addEventListener('focus',refresh);
    return ()=>{controller.abort();clearTimeout(timer);window.removeEventListener('focus',refresh);};
  },[deliveryOpen,accountEmail]);

  useEffect(()=>{
    if(!deliveryOpen || !accountEmail) return undefined;
    setDeliveryCatalogError('');
    if(reportSets[deliveryCategory]?.data) {setDeliveryCatalogLoading(false);return undefined;}
    const controller=new AbortController();
    setDeliveryCatalogLoading(true);
    reportJsonRequest(AREAS[deliveryCategory].endpoint,{signal:controller.signal},{timeoutMs:60000,errorMessage:'No se pudieron cargar los informes de esta categoría.'})
      .then(payload=>{if(!isReportLibrary(payload.data)) throw Error('Biblioteca incompleta.');if(!controller.signal.aborted) setReportSets(current=>({...current,[deliveryCategory]:payload}));})
      .catch(error=>{if(!controller.signal.aborted) setDeliveryCatalogError(error.message);})
      .finally(()=>{if(!controller.signal.aborted) setDeliveryCatalogLoading(false);});
    return ()=>controller.abort();
  },[deliveryOpen,accountEmail,deliveryCategory,deliveryCatalogReload,reportSets]);

  useEffect(() => {
    const signature=JSON.stringify([accountEmail,scheduleSource?.area,scheduleSource?.reportKey,activeSchedule?.delivery,activeSchedule?.recipientEmail,activeSchedule?.preferences?.emailRecipient]);
    if(deliveryDraftSignature.current===signature) return;
    deliveryDraftSignature.current=signature;
    setDelivery(deliveryDraft(activeSchedule));
    const target=activeSchedule?.recipientEmail || activeSchedule?.preferences?.emailRecipient;
    setRecipientChoice(target && target.toLowerCase()!==accountEmail?.toLowerCase() ? {mode:'other',email:target} : {mode:'account',email:''});
  }, [scheduleSource?.area, scheduleSource?.reportKey, activeSchedule,accountEmail]);

  useEffect(() => {
    previewRequest.current?.abort();previewRequest.current=null;setPdfPreviewLoading(false);
    pdfArtifact.current=null;
    setPdfPreviewUrl('');
    setPdfPreviewError('');
  }, [editionKey]);

  useEffect(() => {
    if(!accountEmail)return undefined;
    const cached = reportSets[area];
    if (area==='mine' && cached && !cached.partial) {
      // Al sincronizar la cuenta puede cancelarse una consulta mientras su
      // respuesta ya está disponible. La biblioteca debe mostrar ese corte.
      setLoadingArea(current => current === area ? '' : current);
      return;
    }
    const controller = new AbortController();
    libraryRequest.current = controller;
    const requestedManually=manualRefresh.current;manualRefresh.current=false;
    libraryFetchedAt.current[area]=Date.now();
    setRefreshingArea(area);
    setLoadingArea(cached?.data?.length ? '' : area);
    setLibraryError({area:'',message:''});
    if (!draftRef.current && !cached?.data?.length) setStatus('Consultando los informes…');
    // Un corte puede regenerarse manualmente durante una transición editorial.
    // No reutilizamos una respuesta privada de minutos atrás porque mostraría
    // una hora de generación y un contenido distintos al informe disponible.
    reportJsonRequest(AREAS[area].endpoint, { signal: controller.signal }, { expectedOwner:area==='mine' ? accountEmail : undefined, timeoutMs:area==='mine' ? 20000 : 60000, errorMessage: 'No fue posible cargar los informes.', timeoutMessage: 'La biblioteca tardó demasiado. Vuelve a intentar la carga.' })
      .then(payload => {
        if (!isReportLibrary(payload.data,area==='mine')) throw new Error('La biblioteca devolvió una respuesta incompleta. Vuelve a intentar la carga.');
        if (controller.signal.aborted) return;
        setReportSets(current => ({ ...current, [area]: payload }));
        if(area!=='mine') {
          const preferred=resumeRef.current?.owner===accountEmail && resumeRef.current.area===area ? resumeRef.current.key : '';
          const prior=selectedRef.current[area],updated=payload.data.find(report=>report.key===(prior?.key || preferred)) || payload.data[0] || null;
          const expandedGrains=area==='markets' && updated?.key==='grains' && (updated.commodityCatalogVersion || 0)>(prior?.commodityCatalogVersion || 0);
          if(prior && !requestedManually && !expandedGrains && JSON.stringify(updated)!==JSON.stringify(prior))setPendingCuts(current=>({...current,[area]:updated}));
          else {setSelected(current=>JSON.stringify(updated)===JSON.stringify(current[area])?current:{...current,[area]:updated});setPendingCuts(current=>({...current,[area]:null}));}
        }
        if (!draftRef.current) setStatus(payload.data.length ? 'Elige un informe para consultarlo o descargarlo.' : AREAS[area].empty);
      })
      .catch(error => { if (!controller.signal.aborted) {if(error.code==='REPORT_ACCOUNT_CHANGED') setSaveIssue('account');setLibraryError({area,message:error.message || AREAS[area].empty});if(!draftRef.current) setStatus(error.message || AREAS[area].empty);} })
      .finally(() => { if (libraryRequest.current === controller) { libraryRequest.current=null; if (!controller.signal.aborted) {setLoadingArea('');setRefreshingArea('');} } });
    return () => { controller.abort(); };
    // La petición pertenece al área que estaba activa al iniciarse. Los cambios
    // de carga no son dependencias: si lo fueran, limpiarían esta petición antes
    // de que pudiera pintar su respuesta.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [area, reloadVersion, accountEmail,presentationVersion]);

  useEffect(()=>{
    if(!visible || area==='mine')return undefined;
    const refresh=()=>{
      if(document.visibilityState==='hidden' || draftRef.current || libraryRequest.current || Date.now()-(libraryFetchedAt.current[area] || 0)<60000)return;
      setReloadVersion(value=>value+1);
    };
    const timer=setInterval(refresh,60000);
    window.addEventListener('focus',refresh);document.addEventListener('visibilitychange',refresh);
    return ()=>{clearInterval(timer);window.removeEventListener('focus',refresh);document.removeEventListener('visibilitychange',refresh);};
  },[visible,area]);

  const openSavedReport = useCallback(async report => {
    editionRequest.current?.abort();
    const controller = new AbortController(), owner = accountEmail;
    editionRequest.current=controller;
    const request = ++openRequest.current;
    setSelected(current=>({...current,mine:null}));
    setOpening({id:report.editionId,title:report.title || 'tu informe',pending:true,error:''});
    setStatus('Abriendo el contenido completo de tu informe…');
    try {
      const payload=await reportJsonRequest('/api/user-reports/'+encodeURIComponent(report.editionId),{signal:controller.signal},{expectedOwner:owner,errorMessage:'No se pudo abrir tu informe.',timeoutMessage:'El informe tardó demasiado en cargar. Puedes reintentar la apertura.'});
      if (!isReportDocument(payload.data) || payload.data.editionId!==report.editionId || !Array.isArray(payload.data.sections) || !reportHasContent(payload.data) || !Number.isInteger(payload.data.editionVersion) || payload.data.editionVersion<1) throw Error('El servidor devolvió un informe incompleto. Reintenta la apertura.');
      if (!mounted.current || controller.signal.aborted || request!==openRequest.current || reportAccount.current!==owner) return;
      setSelected(current=>({...current,mine:payload.data}));
      setOpening({id:'',pending:false,error:''});setStatus(`Tu informe: ${payload.data.title}.`);
    } catch(error) {
      if (mounted.current && !controller.signal.aborted && request===openRequest.current && reportAccount.current===owner) {
        if(error.code==='REPORT_ACCOUNT_CHANGED') setSaveIssue('account');
        setOpening({id:report.editionId,title:report.title || 'tu informe',pending:false,error:error.message});setStatus(error.message);
      }
    } finally { if(editionRequest.current===controller) editionRequest.current=null; }
  }, [accountEmail]);

  useEffect(() => {
    if (saveIssue==='account' || area!=='mine' || !accountEmail || contentDraft || selected.mine || opening.id) return;
    const linkKey=accountEmail+':'+requestedEdition;
    const fromLink=requestedEdition && openedLink.current!==linkKey;
    const report=fromLink ? {editionId:requestedEdition} : reportSets.mine?.data?.find(item=>resumeSelection?.owner===accountEmail && item.editionId===resumeSelection.key) || reportSets.mine?.data?.[0];
    if (!report) return;
    if (fromLink) openedLink.current=linkKey;
    void openSavedReport(report);
  }, [area,accountEmail,contentDraft,selected.mine,opening.id,requestedEdition,reportSets.mine,openSavedReport,saveIssue,resumeSelection]);

  const cancelOpening = () => {
    openRequest.current++;editionRequest.current?.abort();editionRequest.current=null;
    setOpening({id:'',pending:false,error:''});
  };

  const changeArea = nextArea => {
    if(saveIssue==='account') return;
    if(aiGenerating) {setStatus('Espera a que termine la IA o cancela la generación.');return;}
    if(contentDraft) {setStatus('Guarda o cancela la edición antes de cambiar de colección.');return;}
    if (requestedEdition) openedLink.current = accountEmail + ':' + requestedEdition;
    cancelOpening();
    if (reader) { reader.stop?.().catch(() => {}); setReader(null); }
    setPreviewOpen(false);
    setDraftPreferences(null);setCreationOverrides([]);setAiBefore(null);setAiError('');setAiInstructions('');aiMaterial.current=null;
    setArea(nextArea);
  };

  const selectReport = async report => {
    if(saveIssue==='account') return;
    if(aiGenerating) {setStatus('Espera a que termine la IA o cancela la generación.');return;}
    if(contentDraft) {setStatus('Guarda o cancela la edición antes de abrir otro informe.');return;}
    if (requestedEdition) openedLink.current = accountEmail + ':' + requestedEdition;
    setDraftPreferences(null);setCreationOverrides([]);setAiBefore(null);setAiError('');setAiInstructions('');aiMaterial.current=null;
    if(report.editionId) {
      await openSavedReport(report);
      return;
    }
    cancelOpening();
    setPendingCuts(current=>({...current,[area]:null}));
    setSelected(current => ({ ...current, [area]: report }));
    setStatus(`Vista previa lista: ${report.title}.`);
  };
  const restoreTables=()=>{
    if(contentDraft || aiGenerating || savingContent || saveIssue==='account' || !accountEmail)return;
    const restore=current=>({...current,sections:{...current.sections,tables:true}});
    setPreferences(restore);
    setDraftPreferences(current=>restore(current || editorPreferences));
    setStatus('Tablas de datos activadas para la lectura y las descargas.');
  };
  const newReport=()=>{
    if(saveIssue==='account') return;
    if(aiGenerating) {setStatus('Espera a que termine la IA o cancela la generación.');return;}
    if(contentDraft) {setStatus('Guarda o cancela tu edición actual antes de crear otro informe.');return;}
    if (!accountEmail) {setStatus('Inicia sesión para crear y guardar tus informes.');return;}
    if(recoverableDraft) {setStatus('Continúa o descarta tu borrador pendiente antes de crear otro informe.');return;}
    setCreationOpen(true);
  };
  const startReport=(collection,base)=>{
    if (saveIssue==='account' || !accountEmail || contentDraft || recoverableDraft || aiGenerating) return;
    const draft=createReportDraft(collection,base,preferences);
    if (requestedEdition) openedLink.current = accountEmail + ':' + requestedEdition;
    cancelOpening();
    reader?.stop?.().catch(()=>{});setReader(null);setPreviewOpen(false);setCreationOpen(false);
    setDraftPreferences(draft.preferences);setCreationOverrides([]);setAiInstructions('');setAiTone('professional');setAiBefore(null);setAiError('');aiMaterial.current=draft.report;
    creationId.current=draft.creationId;saveIntent.current=null;setSaveIssue('');
    setSelected(current=>({...current,mine:null}));setArea('mine');setContentDraft(draft.report);
    setStatus(base ? `Base seleccionada: ${base.title}. Escribe qué necesitas y pulsa Generar con IA.` : 'Escribe qué informe necesitas y genéralo con IA.');
  };
  const saveContent=async(copy=false)=>{
    if(saveIssue==='account' || !contentDraft || !accountEmail || saveRequest.current || aiGenerating) return;
    if(aiPending) {setStatus('Genera tu nuevo pedido antes de guardar la edición.');return;}
    if(copy) {creationId.current=crypto.randomUUID();saveIntent.current=null;}
    if(!creationId.current) creationId.current=crypto.randomUUID();
    const intent=saveIntent.current || {creationId:creationId.current,report:JSON.parse(JSON.stringify(active))};
    saveIntent.current=intent;
    const owner = accountEmail,controller=new AbortController();saveRequest.current=controller;
    setSavingContent(true);setSaveIssue('');setStatus('Guardando tu informe…');
    try {const payload=await reportJsonRequest('/api/user-reports',{method:'POST',signal:controller.signal,headers:{'Content-Type':'application/json'},body:JSON.stringify({...intent,expectedOwner:owner})},{timeoutMs:30000,errorMessage:'No se pudo confirmar el guardado. Tu borrador sigue disponible.',timeoutMessage:'El guardado tardó demasiado. Conservamos tu borrador. Reintenta para comprobar el mismo informe sin crear duplicados.'});
      if(!isReportDocument(payload.data) || payload.data.editionId!==intent.creationId || !Array.isArray(payload.data.sections) || !reportHasContent(payload.data) || !Number.isInteger(payload.data.editionVersion) || payload.data.editionVersion<1) throw Error('No se pudo confirmar el guardado completo. Tu borrador sigue disponible; reintenta el guardado.');
      if (!mounted.current || controller.signal.aborted || reportAccount.current !== owner) return;
      const saved=payload.data;
      discardReportDraft(sessionStorage(),owner);creationId.current='';saveIntent.current=null;setSaveIssue('');setRecoverableDraft(null);setDraftStorageStatus('empty');
      libraryRequest.current?.abort();libraryRequest.current=null;setLoadingArea('');
      setAiBefore(null);setAiError('');setDraftPreferences(null);setCreationOverrides([]);aiMaterial.current=null;setSelected(current=>({...current,mine:saved}));setContentDraft(null);setArea('mine');
      setReportSets(current=>({...current,mine:{...current.mine,success:true,partial:!current.mine || Boolean(current.mine.partial),storage:payload.storage || current.mine?.storage,data:[{key:saved.key,editionId:saved.editionId,editionVersion:saved.editionVersion,title:saved.title,eyebrow:'Tu informe guardado',updatedAt:saved.updatedAt,userEdition:true},...(current.mine?.data || []).filter(report=>report.editionId!==saved.editionId)]}}));setReloadVersion(value=>value+1);
      setStatus(`Informe guardado: ${payload.data.title}. Ya está disponible en Mis informes.`);
    } catch(error) {if (mounted.current && !controller.signal.aborted && reportAccount.current === owner) {
      const definite=error.status && error.status<500;
      if(definite) saveIntent.current=null;
      setSaveIssue(error.code==='REPORT_ACCOUNT_CHANGED' ? 'account' : error.code==='REPORT_CREATION_CONFLICT' ? 'conflict' : error.code==='REPORT_CREATION_REMOVED' ? 'removed' : error.status===401 ? 'session' : definite ? '' : 'uncertain');setStatus(error.message);
    }}
    finally {if(saveRequest.current===controller) {saveRequest.current=null;if (mounted.current) setSavingContent(false);}}
  };

  const generateAi=async()=>{
    if(!contentDraft || aiRequest.current || savingContent || saveUncertain || !preferencesHydrated) return;
    if(!accountEmail) {setAiError('Inicia sesión para generar tu informe.');return;}
    if(!generationInstructions) {setAiError('Describe qué necesitas o elige las opciones de tu informe.');return;}
    const owner=accountEmail,controller=new AbortController();
    const source=JSON.parse(JSON.stringify(contentDraft || baseActive));
    if(!source.userEdition && area!=='mine') source.collection=area;
    // Mantén los datos del material inicial para poder volver a incluir bloques
    // en otra generación durante esta edición, aunque la IA los haya excluido.
    if(aiMaterial.current) for(const key of ['metrics','visuals','tables','sources','sourceLinks','watchlist']) source[key]=aiMaterial.current[key] || [];
    const before={draft:JSON.parse(JSON.stringify(contentDraft)),preferences:contentDraft.aiEdition?.preferences || editorPreferences,overrides:contentDraft.aiEdition?.preferenceOverrides || creationOverrides,material:aiMaterial.current,instructions:contentDraft.aiEdition?.instructions || aiInstructions,tone:contentDraft.aiEdition?.tone || aiTone};
    const configuration=normalizePreferences(editorPreferences);
    aiRequest.current=controller;setAiGenerating(true);setAiError('');setStatus('ORION está generando tu versión personalizada…');
    try {
      const payload=await reportJsonRequest('/api/user-reports/generate',{method:'POST',headers:{'Content-Type':'application/json'},signal:controller.signal,body:JSON.stringify({expectedOwner:owner,report:source,instructions:generationInstructions,preferences:configuration,options:{tone:aiTone,mode:'instructions',preferenceOverrides:creationOverrides}})},{timeoutMs:100000,timeoutMessage:'La generación tardó demasiado. Tu informe sigue disponible; puedes intentarlo de nuevo.',errorMessage:'No se pudo generar una versión. Tu informe sigue disponible.'});
      if(!isReportDocument(payload.data) || !Array.isArray(payload.data.sections) || !payload.data.sections.some(section=>typeof section?.text==='string' && section.text.trim())) throw Error('La IA devolvió una edición incompleta. Tu informe anterior sigue disponible.');
      if(!mounted.current || controller.signal.aborted || reportAccount.current!==owner) return;
      setAiBefore(before);aiMaterial.current=source;setDraftPreferences(normalizePreferences(payload.data.aiEdition?.preferences || payload.data.personalization || configuration));setAiTone(payload.data.aiEdition?.tone || aiTone);
      setContentDraft({...payload.data,key:source.key,editionId:source.editionId,editionVersion:source.editionVersion});
      setPreviewOpen(false);
      setStatus('Versión generada con IA. Revísala en la lectura; puedes pedir más cambios o guardar tu informe.');
    } catch(error) {
      if(mounted.current && reportAccount.current===owner && aiRequest.current===controller) {
        if(controller.signal.aborted) setStatus('Generación cancelada. Se conserva tu versión anterior.');
        else {const message=error.name==='TimeoutError' ? 'La generación tardó demasiado. Tu informe sigue disponible; puedes intentarlo de nuevo.' : error.message;if(error.code==='REPORT_ACCOUNT_CHANGED') setSaveIssue('account');setAiError(message);setStatus(message);}
      }
    } finally {if(aiRequest.current===controller) {aiRequest.current=null;if(mounted.current) setAiGenerating(false);}}
  };
  const undoAi=()=>{if(!aiBefore || aiGenerating || savingContent || saveUncertain) return;setContentDraft(aiBefore.draft);setDraftPreferences(aiBefore.preferences);setCreationOverrides(aiBefore.overrides);setAiInstructions(aiBefore.instructions || '');setAiTone(aiBefore.tone || 'professional');aiMaterial.current=aiBefore.material;setAiBefore(null);setAiError('');setStatus('Restaurada la versión anterior a la generación de IA.');};
  const cancelCreation=()=>{
    if(savingContent) return;
    const origin=contentDraft?.baseReport;
    aiRequest.current?.abort();aiRequest.current=null;setAiGenerating(false);
    discardReportDraft(sessionStorage(),accountEmail);setRecoverableDraft(null);
    creationId.current='';saveIntent.current=null;setSaveIssue('');setDraftStorageStatus('empty');
    setContentDraft(null);setDraftPreferences(null);setCreationOverrides([]);aiMaterial.current=null;
    setAiBefore(null);setAiError('');setAiInstructions('');setPreviewOpen(false);
    if(origin?.collection && AREAS[origin.collection]) {
      const base=reportSets[origin.collection]?.data?.find(report=>report.key===origin.key);
      if(base) setSelected(current=>({...current,[origin.collection]:base}));
      setArea(origin.collection);
    }
    setStatus('Creación cancelada. Tus informes guardados siguen disponibles.');
  };
  const requestDelete=report=>{
    if(area!=='mine' || !accountEmail || !report?.editionId || aiGenerating || savingContent || deletingReport) return;
    if(contentDraft) {setStatus('Guarda o cancela tu edición antes de eliminar un informe.');return;}
    setDeleteTarget(report);setDeleteError('');
  };
  const deleteReport=async()=>{
    if(!deleteTarget || deleteRequest.current || contentDraft || !accountEmail) return;
    const target=deleteTarget,owner=accountEmail,controller=new AbortController();deleteRequest.current=controller;
    setDeletingReport(true);setDeleteError('');
    try {
      const payload=await reportJsonRequest('/api/user-reports/'+encodeURIComponent(target.editionId),{method:'DELETE',signal:controller.signal,headers:{'Content-Type':'application/json'},body:JSON.stringify({version:target.editionVersion,expectedOwner:owner})},{errorMessage:'No se pudo eliminar el informe.',timeoutMessage:'No pudimos confirmar la eliminación. Actualiza Mis informes antes de volver a intentar.'});
      if(payload.data?.editionId!==target.editionId) throw Error('No pudimos confirmar qué informe se eliminó. Actualiza Mis informes.');
      if(!mounted.current || controller.signal.aborted || reportAccount.current!==owner) return;
      libraryRequest.current?.abort();libraryRequest.current=null;setLoadingArea('');
      if(selected.mine?.editionId===target.editionId || opening.id===target.editionId) {
        cancelOpening();reader?.stop?.().catch(()=>{});setReader(null);setPreviewOpen(false);
        setSelected(current=>({...current,mine:current.mine?.editionId===target.editionId ? null : current.mine}));
        setDraftPreferences(null);setCreationOverrides([]);setAiBefore(null);setAiError('');setAiInstructions('');aiMaterial.current=null;
      }
      setReportSets(current=>({...current,mine:{...current.mine,data:(current.mine?.data || []).filter(report=>report.editionId!==target.editionId)}}));
      const url=new URL(window.location.href);
      if(url.searchParams.get('informe')===target.editionId) {url.searchParams.delete('informe');window.history.replaceState(window.history.state,'',url.pathname+url.search+url.hash);openedLink.current=owner+':'+requestedEdition;}
      setDeleteTarget(null);setStatus(`Informe eliminado: ${target.title}.`);
    } catch(error) {if(mounted.current && !controller.signal.aborted && reportAccount.current===owner) {if(error.code==='REPORT_ACCOUNT_CHANGED') setSaveIssue('account');setDeleteError(error.message);}}
    finally {if(deleteRequest.current===controller) {deleteRequest.current=null;if(mounted.current) setDeletingReport(false);}}
  };
  const updateDelivery = (key, value) => setDelivery(current => ({ ...current, [key]: value }));
  const runDeliveryAction=async(kind,message,operation)=>{
    if(saveIssue==='account' || deliveryRequest.current || !accountEmail) return;
    const owner=accountEmail,controller=new AbortController();deliveryRequest.current=controller;
    deliveryChangeVersion.current++;
    if(kind==='email') setSendingEmail(true);else setSchedulingEmail(true);
    setDeliveryFeedback({kind:'loading',message});setStatus(message);
    try {
      const result=await operation(controller.signal);
      if(!mounted.current || controller.signal.aborted || reportAccount.current!==owner) return;
      result.apply?.();setDeliveryFeedback({kind:'success',message:result.message,messageKey:result.messageKey,parameters:result.parameters,nextRunAt:result.nextRunAt});setStatus(result.message);
    } catch(error) {
      if(mounted.current && !controller.signal.aborted && reportAccount.current===owner) {if(error.code==='REPORT_ACCOUNT_CHANGED') setSaveIssue('account');setDeliveryFeedback({kind:'error',message:error.message,code:error.code});setStatus(error.message);}
    } finally {if(deliveryRequest.current===controller) {deliveryRequest.current=null;if(mounted.current) {setSendingEmail(false);setSchedulingEmail(false);}}}
  };

  const sendPdfByEmail=()=>{
    if(reportEmailState({active,accountEmail,sessionChanged:saveIssue==='account',sendingEmail,schedulingEmail,pdfPreviewLoading,downloadingPdf,downloadingData,localizingReport:localized.pending,localizationError:localized.error,recipientValid,mailStatusLoading,mailStatus,aiEditorProps:{pending:aiPending,generating:aiGenerating}}).disabled) return;
    const report=active,language=leerIdioma();
    return runDeliveryAction('email','Generando y enviando el PDF…',async signal=>{
      const payload=await reportJsonRequest('/api/report-email',{method:'POST',signal,headers:{'Content-Type':'application/json','X-VALL-Report-Language':language},body:JSON.stringify({expectedOwner:accountEmail,language,title:`VALLNEWS · ${AREAS[area].label} · ${report.title}`,content:reportText(report),executiveReport:report,recipientEmail})},{timeoutMs:language==='es' ? 60000 : 150000,errorMessage:'No se pudo enviar el informe.',timeoutMessage:'No pudimos confirmar el envío. Revisa el correo de destino antes de volver a intentar.'});
      if(payload.language!==language) throw Error('El servidor no confirmó el idioma del envío. Comprueba el correo recibido antes de volver a enviarlo.');
      return {message:`PDF enviado a ${payload.email || recipientEmail}.`,messageKey:'PDF enviado a {email}.',parameters:{email:payload.email || recipientEmail}};
    });
  };

  const schedulePdfEmail=()=>{
    if(!deliveryTargets.length || scheduleLoading || scheduleLoadError || (deliveryUseAi && aiPending) || aiGenerating) return;
    if(!delivery.enabled) {
      if(deliveryActiveSchedule) return cancelPdfSchedule(deliveryActiveSchedule);
      const message='Los envíos automáticos siguen desactivados para este informe.';
      setDeliveryFeedback({kind:'success',message});setStatus(message);return;
    }
    if(!recipientValid) return;
    const language=leerIdioma();
    const editing=Boolean(contentDraft);
    const savedAi=active?.aiEdition || activeSchedule?.preferences?.aiCustomization || {};
    const instructions=editing ? generationInstructions : savedAi.instructions || '';
    const byRequest=editing ? Boolean(instructions.trim()) : savedAi.mode==='instructions';
    const overrides=editing ? creationOverrides : savedAi.preferenceOverrides || [];
    const ai=deliveryUseAi ? {enabled:true,instructions,tone:editing ? aiTone : savedAi.tone || 'professional',...(byRequest ? {mode:'instructions'} : {}),...(overrides.length ? {preferenceOverrides:overrides} : {})} : {enabled:false};
    const selection=deliveryTargets.map(key=>{
      const [selectedArea,reportKey]=key.split(':');
      const current=scheduleSource?.area===selectedArea && scheduleSource?.reportKey===reportKey;
      return {area:selectedArea,reportKey,preferences:{...(current ? editorPreferences : normalizePreferences({...preferences,customTitle:''})),dataQualityPolicy:delivery.dataQualityPolicy},ai};
    });
    return runDeliveryAction('schedule','Programando la entrega…',async signal=>{
      const multiple=selection.length>1;
      const payload=await reportJsonRequest('/api/report-email-schedules'+(multiple?'/batch':''),{method:'POST',signal,headers:{'Content-Type':'application/json'},body:JSON.stringify({expectedOwner:accountEmail,language,...(multiple?{reports:selection}:selection[0]),delivery,dataQualityPolicy:delivery.dataQualityPolicy,recipientEmail})},{errorMessage:'No se pudo programar el informe.'});
      const saved=multiple ? payload.schedules : [payload.schedule];
      if(!Array.isArray(saved)||saved.length!==selection.length||selection.some(source=>!saved.some(row=>row?.nextRunAt&&row.area===source.area&&row.reportKey===source.reportKey))) throw Error('No pudimos confirmar la programación del informe.');
      const nextRunAt=saved.map(row=>row.nextRunAt).sort()[0];
      return {message:`Entrega activada para ${recipientEmail}. Próximo envío: ${new Date(nextRunAt).toLocaleString('es-MX',{dateStyle:'medium',timeStyle:'short',timeZone:'America/Mexico_City'})}, hora de Ciudad de México.`,messageKey:'Entrega activada para {email}. Próximo envío: {date}, hora de Ciudad de México.',parameters:{email:recipientEmail},nextRunAt,apply:()=>setEmailSchedules(current=>[...current.filter(item=>!selection.some(source=>item.area===source.area&&item.reportKey===source.reportKey)),...saved])};
    });
  };

  const cancelPdfSchedule=(schedule=activeSchedule)=>{
    if(!schedule) return;
    return runDeliveryAction('schedule','Cancelando programación…',async signal=>{
      await reportJsonRequest('/api/report-email-schedules/cancel',{method:'POST',signal,headers:{'Content-Type':'application/json'},body:JSON.stringify({expectedOwner:accountEmail,area:schedule.area,reportKey:schedule.reportKey})},{errorMessage:'No se pudo cancelar la programación.'});
      return {message:'Se canceló el envío automático de este informe.',apply:()=>{
        setEmailSchedules(current=>current.filter(item=>!(item.area===schedule.area && item.reportKey===schedule.reportKey)));
        if(schedule.area===scheduleSource?.area && schedule.reportKey===scheduleSource?.reportKey) setDelivery(current=>({...current,enabled:false}));
      }};
    });
  };

  const openPdfPreview = async () => {
    if (!active || !accountEmail || previewRequest.current || downloadRequest.current || localized.pending || localized.error || aiPending || aiGenerating) return;
    const requestedLanguage=leerIdioma();
    const edition = currentEdition.current,controller=new AbortController();previewRequest.current=controller;
    setPdfPreviewLoading(true);
    setPdfPreviewError('');
    setStatus('Generando la vista previa del PDF…');
    try {
      const cached=pdfArtifact.current || pdfCache.get(accountEmail,edition,requestedLanguage);
      // Cached bytes need a fresh ownership check. New exports already check
      // the expected account on the server before producing any private bytes.
      if(cached)await verifyReportOwner(accountEmail,controller.signal);
      if(edition!==currentEdition.current || requestedLanguage!==leerIdioma()) return;
      if(pdfPreviewUrl && pdfArtifact.current?.language===requestedLanguage && pdfArtifact.current.edition===edition) return;
      const blob=cached?.language===requestedLanguage && cached.edition===edition ? cached.blob : await requestReportPdf(active,outputTitle,'',fetch,{signal:controller.signal,expectedOwner:accountEmail,language:requestedLanguage});
      if (!mounted.current || controller.signal.aborted) return;
      if (edition !== currentEdition.current || requestedLanguage!==leerIdioma()) { setStatus('La edición o el idioma cambió durante la generación. Genera el PDF de la versión actual.'); return; }
      setPdfPreviewUrl(URL.createObjectURL(blob));
      pdfArtifact.current={blob,language:requestedLanguage,edition};
      pdfCache.set(accountEmail,edition,requestedLanguage,blob);
      setStatus('Vista previa PDF lista. Esta copia no cambia el informe base.');
    } catch (error) { if (mounted.current && !controller.signal.aborted) {if(error.code==='REPORT_ACCOUNT_CHANGED') setSaveIssue('account');const message=error.message || 'No se pudo generar la vista previa del PDF.';setPdfPreviewError(message);setStatus(message);} }
    finally { if (previewRequest.current===controller) {previewRequest.current=null;if (mounted.current) setPdfPreviewLoading(false);} }
  };

  const openPdfFile=async event=>{
    event.preventDefault();
    if(!pdfPreviewUrl || !accountEmail) return;
    const owner=accountEmail,edition=currentEdition.current,selectedLanguage=leerIdioma();
    try {
      await verifyReportOwner(owner);
      if(!mounted.current || reportAccount.current!==owner || edition!==currentEdition.current || selectedLanguage!==leerIdioma()) return;
      window.open(pdfPreviewUrl,'_blank','noopener,noreferrer');
    } catch(error) {if(mounted.current && reportAccount.current===owner) {if(error.code==='REPORT_ACCOUNT_CHANGED') setSaveIssue('account');setStatus(error.message);}}
  };

  const downloadPdf = async event => {
    if (!active || !accountEmail || downloadRequest.current || previewRequest.current || localized.pending || localized.error || event.currentTarget.disabled || aiPending || aiGenerating) return;
    const button = event.currentTarget;
    const owner=accountEmail,language=leerIdioma(),controller=new AbortController();downloadRequest.current=controller;setDownloadingPdf(true);
    setStatus('Preparando PDF…');
    try {
      // Se descarga exactamente la edición revisada, sin sustituirla por otro
      // corte entre la vista previa y el clic. El visor y la descarga comparten bytes.
      const reportToExport=active,edition=currentEdition.current;
      const cached=pdfArtifact.current || pdfCache.get(owner,edition,language);
      if(cached)await verifyReportOwner(owner,controller.signal);
      if(edition!==currentEdition.current || language!==leerIdioma()) return;
      const blob=cached?.language===language && cached.edition===edition ? cached.blob : await requestReportPdf(reportToExport,outputTitle,'',fetch,{signal:controller.signal,expectedOwner:owner,language});
      if (!mounted.current || controller.signal.aborted || reportAccount.current!==owner || language!==leerIdioma() || edition!==currentEdition.current) return;
      pdfArtifact.current={blob,language,edition};
      pdfCache.set(owner,edition,language,blob);
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url; link.download = reportDownloadName(reportToExport,'pdf',{language,title:localized.report?.title});
      document.body.append(link); link.click(); link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
      setStatus('PDF listo para descargar.');
    } catch (error) { if(mounted.current && !controller.signal.aborted && reportAccount.current===owner) {if(error.code==='REPORT_ACCOUNT_CHANGED') setSaveIssue('account');setStatus(error.message || 'No se pudo descargar el PDF.');} }
    finally { if(downloadRequest.current===controller) {downloadRequest.current=null;if(mounted.current) setDownloadingPdf(false);} button.disabled = false; }
  };

  const downloadData = async (format='csv') => {
    if(!['csv','xlsx'].includes(format))return;
    if (!active || downloadRequest.current || aiPending || aiGenerating) return;
    const owner=accountEmail,language=leerIdioma(),report=active,controller=new AbortController();downloadRequest.current=controller;setDownloadingData(true);setStatus('Preparando datos en el idioma seleccionado…');
    try {
      await verifyReportOwner(owner,controller.signal);
      const blob=await requestReportFile(report,report.title,reportText(report),format,fetch,{signal:controller.signal,expectedOwner:owner,language});
      if(!mounted.current || controller.signal.aborted || reportAccount.current!==owner || language!==leerIdioma()) return;
      const url=URL.createObjectURL(blob),link=document.createElement('a');link.href=url;link.download=reportDownloadName(report,format,{language,title:localized.report?.title});
      document.body.append(link);link.click();link.remove();window.setTimeout(()=>URL.revokeObjectURL(url),1000);
      setStatus('Datos estructurados listos para abrir en Excel o una hoja de cálculo.');
    } catch(error) {if(mounted.current && !controller.signal.aborted && reportAccount.current===owner) {if(error.code==='REPORT_ACCOUNT_CHANGED') setSaveIssue('account');setStatus(error.message || 'No se pudieron exportar los datos.');}}
    finally {if(downloadRequest.current===controller) {downloadRequest.current=null;if(mounted.current) setDownloadingData(false);}}
  };

  const listen = async event => {
    if (!active) return;
    const button = event.currentTarget;
    if (reader) {
      await reader.stop?.().catch(() => {});
      setReader(null);
      setStatus('Lectura detenida.');
      return;
    }
    if (!supportsGeminiLive()) { setStatus('La lectura con ORION requiere HTTPS y un navegador compatible.'); return; }
    button.disabled = true;
    setStatus('Conectando con ORION…');
    try {
      const session = await startGeminiLive({
        captureMicrophone: false,
        onState: state => setStatus({ connecting: 'Conectando con ORION…', listening: 'ORION está listo para leer el informe.', speaking: 'ORION está leyendo el informe…' }[state] || 'Lectura finalizada.'),
        onError: message => { setReader(null); setStatus(`Lectura no disponible: ${message}`); },
      });
      setReader(session);
      session.speak(`Lee en voz alta este informe ejecutivo de ${AREAS[area].label} de manera clara, natural y profesional. No agregues cifras, fuentes o consejos que no estén en el texto. ${reportText(active)}`);
    } catch (error) { setStatus(error.message || 'No se pudo iniciar ORION.'); }
    finally { button.disabled = false; }
  };

  const retryReports = () => {
    manualRefresh.current=true;
    if(area==='mine')setReportSets(current => ({ ...current, [area]: null }));
    setReloadVersion(current => current + 1);
  };

  return <ReportWorkspace
    onAnnex={onAnnex} pendingCut={pendingCuts[area]} applyPendingCut={()=>{const next=pendingCuts[area];if(next){setSelected(current=>({...current,[area]:next}));setPendingCuts(current=>({...current,[area]:null}));}}}
    deliveryOpen={deliveryOpen} openDelivery={()=>{if(saveIssue!=='account' && !aiGenerating && !savingContent && accountEmail) {setDeliveryFeedback({kind:'',message:''});setDeliveryCategory(scheduleSource?.area || 'finance');setDeliveryTargets(scheduleSource?[scheduleSource.area+':'+scheduleSource.reportKey]:[]);setDeliveryUseAi(activeSchedule?.preferences?.aiCustomization?.enabled ?? Boolean(active?.aiEdition));setDelivery(deliveryDraft(activeSchedule));setDeliveryOpen(true);}}} closeDelivery={()=>{if(!sendingEmail && !schedulingEmail) setDeliveryOpen(false);}}
    deliveryFeedback={deliveryFeedback} scheduleSource={scheduleSource} emailSchedules={emailSchedules} cancelPdfSchedule={cancelPdfSchedule}
    mailStatus={mailStatus} mailStatusLoading={mailStatusLoading} retryMailStatus={()=>setMailStatusReload(value=>value+1)}
    recipientChoice={recipientChoice} recipientEmail={recipientEmail} recipientValid={recipientValid} updateRecipientChoice={(key,value)=>{setRecipientChoice(current=>({...current,[key]:value}));setDeliveryFeedback({kind:'',message:''});}}
    scheduleLoading={scheduleLoading} scheduleLoadError={scheduleLoadError} retrySchedules={()=>setScheduleReload(value=>value+1)}
    deliveryCategory={deliveryCategory} setDeliveryCategory={setDeliveryCategory} deliveryTargets={deliveryTargets}
    toggleDeliveryTarget={key=>setDeliveryTargets(current=>current.includes(key)?current.filter(item=>item!==key):[...current,key])}
    selectDeliveryCategory={rows=>setDeliveryTargets(current=>[...new Set([...current,...rows.map(row=>deliveryCategory+':'+row.key)])])}
    deliveryCatalogLoading={deliveryCatalogLoading} deliveryCatalogError={deliveryCatalogError} retryDeliveryCatalog={()=>setDeliveryCatalogReload(value=>value+1)}
    deliveryUseAi={deliveryUseAi} setDeliveryUseAi={setDeliveryUseAi} deliveryActiveSchedule={deliveryActiveSchedule}
    refreshAfterDeleteError={()=>{if(!deletingReport) {setDeleteTarget(null);setDeleteError('');cancelOpening();setSelected(current=>({...current,mine:null}));retryReports();}}}
    deleteTarget={deleteTarget} deletingReport={deletingReport} deleteError={deleteError} requestDelete={requestDelete} deleteReport={deleteReport} closeDelete={()=>{if(!deletingReport) {setDeleteTarget(null);setDeleteError('');}}}
    creationOpen={creationOpen} closeCreation={()=>setCreationOpen(false)} startReport={startReport}
    sessionChanged={saveIssue==='account'}
    recoverableDraft={saveIssue!=='account' && recoverableDraft?.owner===accountEmail?.toLowerCase() ? recoverableDraft : null} resumeDraft={resumeDraft} discardRecovery={()=>{discardReportDraft(sessionStorage(),accountEmail);setRecoverableDraft(null);setDraftStorageStatus('empty');}}
    saveIssue={saveIssue} draftStorageStatus={draftStorageStatus} pauseDraft={pauseDraft}
    contentDraft={contentDraft} newReport={newReport} saveContent={saveContent} savingContent={savingContent} cancelCreation={cancelCreation}
    aiEditorProps={{account:accountEmail,instructions:aiInstructions,onInstructions:value=>{if(savingContent || saveUncertain) return;setAiInstructions(value);setAiError('');},pending:aiPending,onGenerate:generateAi,onCancel:()=>aiRequest.current?.abort(),onUndo:undoAi,generating:aiGenerating,disabled:savingContent || saveUncertain || !accountEmail || !preferencesHydrated,error:aiError,canUndo:Boolean(aiBefore),canGenerate:Boolean(generationInstructions),report:contentDraft || baseActive,material:aiMaterial.current || contentDraft,preferences:editorPreferences,overrideFields:creationOverrides,onPreference:updateCreationPreference,onReleasePreferences:()=>{if(!aiGenerating && !savingContent && !saveUncertain) {setCreationOverrides([]);setAiError('');}}}}
    areas={AREAS} area={area} changeArea={changeArea} reports={reports} reportSets={reportSets}
    active={active} baseActive={baseActive} selectReport={selectReport} loading={loading}
    libraryError={libraryError.area===area ? libraryError.message : ''}
    opening={saveIssue==='account' ? {id:'',pending:false,error:''} : opening} retryOpening={()=>openSavedReport({editionId:opening.id,title:opening.title})}
    status={status} retryReports={retryReports} refreshingReports={refreshingArea===area} nextRefreshAt={nextRefreshAt} cut={cutLabel(active?.generatedAt)}
    preferences={preferences} preferencesHydrated={preferencesHydrated} isPersonalized={isPersonalized}
    restoreTables={restoreTables}
    delivery={delivery} updateDelivery={updateDelivery} deliveryDescription={deliveryDescription(delivery)}
    deliveryFrequencies={DELIVERY_FREQUENCIES} deliveryHours={DELIVERY_HOURS} deliveryDays={DELIVERY_DAYS}
    activeSchedule={activeSchedule} schedulingEmail={schedulingEmail} schedulePdfEmail={schedulePdfEmail}
    sendPdfByEmail={sendPdfByEmail} sendingEmail={sendingEmail} accountEmail={accountEmail}
    pdfPreviewUrl={pdfArtifact.current?.language===language && pdfArtifact.current.edition===currentEdition.current ? pdfPreviewUrl : ''} pdfPreviewLoading={pdfPreviewLoading} pdfPreviewError={pdfPreviewError} pdfPreviewKey={currentEdition.current} openPdfPreview={openPdfPreview} openPdfFile={openPdfFile}
    localizedReport={localized.report} localizingReport={localized.pending} localizationError={localized.error} retryLocalization={localized.retry}
    downloadPdf={downloadPdf} downloadingPdf={downloadingPdf} downloadingData={downloadingData} downloadData={downloadData} reader={reader} listen={listen}
    language={language} languageName={IDIOMAS.find(item=>item.lang===language)?.nombre || language}
    previewOpen={previewOpen} setPreviewOpen={setPreviewOpen} chapters={chapters}
    renderReport={(report, prefix) => <><ReportOrigin report={report} /><ReportReader report={report} prefix={prefix} /></>}
  />;
}
