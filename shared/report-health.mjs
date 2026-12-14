import {sessionEvidence,sessionNews} from './report-session-evidence.mjs';
import {structuralEvidence} from './report-structural-evidence.mjs';
const DAY=86400000;
const LABELS={empty:'Sin datos',preserved:'Conservado',partial:'Parcial',updated:'Actualizado',stale:'Desactualizado',historical:'Histórico',undated:'Sin fecha'};
const validDate=value=>typeof value==='string' && Number.isFinite(Date.parse(value)) && /^\d{4}-\d{2}-\d{2}/.test(value) && new Date(Date.parse(value.slice(0,10))).toISOString().slice(0,10)===value.slice(0,10);
const monthlyDate=value=>typeof value==='string' && /^\d{4}-(?:0[1-9]|1[0-2])$/.test(value);
const coverageOf=references=>{
  const tracked=references.filter(item=>item.status!=='unconnected' && item.status!=='catalog');
  return {total:tracked.length,available:tracked.filter(item=>item.status!=='missing').length,
    missing:tracked.filter(item=>item.status==='missing').length,stale:tracked.filter(item=>item.status==='stale').length,
    preserved:tracked.filter(item=>item.status==='preserved').length,historical:tracked.filter(item=>item.status==='historical').length,
    unconnected:references.filter(item=>item.status==='unconnected').length,
    catalog:references.filter(item=>item.status==='catalog').length};
};
const observedTime=(value,cadence)=>cadence==='monthly' && monthlyDate(value) ? Date.UTC(Number(value.slice(0,4)),Number(value.slice(5,7)),0,23,59,59,999) : Date.parse(value);
const businessDays=(from,to)=>{
  const first=Date.parse(from.slice(0,10)),last=Date.parse(new Date(to).toISOString().slice(0,10));
  if(last-first>7*DAY)return 6;
  let days=0;for(let date=first+DAY;date<=last;date+=DAY)if(![0,6].includes(new Date(date).getUTCDay()))days++;
  return days;
};
function panoramaHealth(report,now){
  const generated=Date.parse(report.generatedAt),cutoff=Number.isFinite(generated)?Math.min(now,generated):now;
  // Compositions are flat and bounded by the report contract. Reject nested,
  // cyclic or future chapters rather than presenting them as observed data.
  const children=report.panoramaParts.slice(0,12).map(part=>part&&typeof part==='object'&&!Array.isArray(part.panoramaParts)&&Number.isFinite(Date.parse(part.generatedAt))&&Date.parse(part.generatedAt)<=cutoff
    ? {part,health:reportHealth(part,now)} : {part:null,health:{state:'empty',asOf:'',references:[]}});
  const available=children.filter(item=>item.health.state!=='empty'),states=available.map(item=>item.health.state);
  let state;
  if(!available.length)state='empty';
  else if(report.periodType==='annual'||states.every(value=>value==='historical'))state='historical';
  else if(report.dataStatus?.state==='preserved')state='preserved';
  else if(available.length!==report.panoramaParts.length||report.panoramaMissing?.length||report.dataStatus?.state==='partial')state='partial';
  else if(states.every(value=>value==='updated'))state='updated';
  else if(states.every(value=>value==='preserved'))state='preserved';
  else if(states.every(value=>value==='stale'||value==='historical'))state='stale';
  else if(states.every(value=>value==='undated'))state='undated';
  else state='partial';
  const references=children.flatMap(({part,health})=>health.references.map(reference=>({...reference,collection:part.collection,reportKey:part.key,reportTitle:part.title})));
  return {state,label:LABELS[state],asOf:available.map(item=>item.health.asOf).filter(Boolean).sort().at(-1)||'',generatedAt:report.generatedAt||'',
    references,coverage:coverageOf(references),
    chapterCount:report.panoramaParts.length,availableChapters:available.length};
}
export function reportHealth(report,now=Date.now()){
  if(Array.isArray(report?.panoramaParts))return panoramaHealth(report,now);
  const generated=Date.parse(report?.generatedAt),cutoff=Number.isFinite(generated) ? Math.min(now,generated) : now;
  const grouped=new Map();
  for(const item of [...sessionEvidence(report || {}),...(report?.sourceSnapshot?.equities || []).map(item=>({...item,unit:'puntos'})),...(report?.sourceSnapshot?.bonds || []).map(item=>({...item,unit:'%'})),...(report?.marketHistory || []),...(report?.equityObservations || []),...(report?.bondObservations || []),...(report?.dailyReferences || []),...(report?.annualReferences || [])]){
    const label=item.label || item.id,unit=item.unit || (report.key==='bonds'?'%':report.key==='equities'?'puntos':'');
    const aliases=[...grouped.entries()].filter(([,prior])=>(prior.label || prior.id)===label && prior.unit===unit && (!prior.market || !item.market || prior.market===item.market));
    // Daily projections may omit market metadata. Do not count them again or mix distinct markets.
    if(!item.market && aliases.length>1)continue;
    const key=aliases.length===1 ? aliases[0][0] : [label,unit,item.market].join('|'),prior=grouped.get(key);
    const points=[...(item.points || item.series || []),...(item.last ? [item.last] : [])];
    grouped.set(key,prior ? {...item,...prior,kind:prior.kind || item.kind,quoteStatus:prior.quoteStatus || item.quoteStatus,evidenceOrigin:prior.evidenceOrigin || item.evidenceOrigin,releaseCadence:prior.releaseCadence || item.releaseCadence,cadence:prior.cadence || item.cadence,market:prior.market || item.market,points:[...prior.points,...points]} : {...item,unit,points});
  }
  const quotes=[...grouped.values()].filter(item=>item.kind!=='informational'),available=quotes.flatMap(item=>{
    const points=item.points.filter(point=>Number.isFinite(point.value)&&(validDate(point.date)||item.cadence==='monthly' && monthlyDate(point.date))&&observedTime(point.date,item.cadence)<=cutoff).sort((a,b)=>Date.parse(a.date)-Date.parse(b.date));
    return points.length ? [{...item,last:points.at(-1)}] : [];
  });
  const news=sessionNews(report || {}).filter(item=>item.title && validDate(item.publishedAt) && Date.parse(item.publishedAt)<=cutoff);
  const structural=structuralEvidence(report).structuralReferences || [];
  const dates=[...available.map(item=>item.last.date),...news.map(item=>item.publishedAt),...structural.map(item=>item.period)].sort((a,b)=>Date.parse(a)-Date.parse(b));
  const tablePrice=(report?.tables || []).some(table=>table.rows?.some(row=>row.some(cell=>/\d[\d.,]*\s+(?:MXN|USD|EUR|BRL|PEN|CAD)\//.test(String(cell)))));
  const context=report?.periodType==='annual'||['mx_production','mx_overview'].includes(report?.baseReport?.key || report?.key);
  const data=structural.length>0 || available.length>0 || news.length>0 || tablePrice || (!quotes.length || context) && ((report?.metrics || []).some(item=>/\d/.test(String(item.value))) || (report?.tables || []).some(table=>table.rows?.some(row=>row.some(cell=>typeof cell==='number'||/\d/.test(String(cell))))));
  const identity=item=>[item.id || item.label,item.unit,item.market].join('|'),observed=new Map(available.map(item=>[identity(item),item]));
  const isCatalog=item=>item.evidenceOrigin==='catalog';
  const isUnconnected=item=>item.quoteStatus==='not-connected' && !observed.has(identity(item));
  const liveAvailable=available.filter(item=>!isCatalog(item));
  const trackedQuotes=quotes.filter(item=>!isUnconnected(item) && !isCatalog(item));
  const retained=liveAvailable.filter(item=>item.quoteStatus==='preserved').length;
  const fresh=item=>{const cadence=item.releaseCadence || item.cadence;return cadence==='annual' ? now-Date.parse(item.last.date)<=370*DAY : cadence==='monthly' ? now-observedTime(item.last.date,cadence)<=45*DAY : cadence==='auction' ? now-Date.parse(item.last.date)<=32*DAY : cadence==='weekly' ? now-Date.parse(item.last.date)<=10*DAY : businessDays(item.last.date,now)<=1;};
  const recent=liveAvailable.filter(fresh).length+news.filter(item=>businessDays(item.publishedAt,now)<=1).length,total=liveAvailable.length+news.length;
  const references=quotes.map(item=>{
    const quote=observed.get(identity(item)),status=isCatalog(item) ? 'catalog' : !quote ? (item.quoteStatus==='not-connected' ? 'unconnected' : 'missing') : report?.periodType==='annual' ? 'historical' : item.quoteStatus==='preserved' || report?.dataStatus?.state==='preserved' ? 'preserved' : fresh(quote) ? 'updated' : 'stale';
    return {label:item.label || item.id || 'Referencia',source:item.source || '',unit:item.unit || '',cadence:item.cadence || '',date:quote?.last.date || '',status};
  });
  references.push(...news.map(item=>({label:item.title,source:item.source || '',unit:'',cadence:'news',date:item.publishedAt,status:businessDays(item.publishedAt,now)<=1 ? 'updated' : 'stale'})));
  references.push(...structural.map(item=>({...item,date:item.period,status:'historical'})));
  const state=!data?'empty':report?.periodType==='annual'||structural.length && !available.length && !news.length?'historical':report?.dataStatus?.state==='preserved'?'preserved':!dates.length?'undated':!recent?'stale':report?.dataStatus?.state==='partial'||retained||recent<total||trackedQuotes.length>liveAvailable.length?'partial':'updated';
  return {state,label:LABELS[state],asOf:dates.at(-1)?.slice(0,10) || '',generatedAt:report?.generatedAt || '',references,coverage:coverageOf(references),
    ...(structural.length ? {periodLabel:[...new Set(structural.map(item=>item.period))].sort().join(' · ')} : {})};
}
