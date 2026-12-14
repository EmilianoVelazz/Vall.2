const list=value=>Array.isArray(value) ? value : [];
const number=value=>value.toLocaleString('es-MX',{maximumFractionDigits:3});
const signed=(value,unit)=>(value>0 ? '↑ +' : value<0 ? '↓ ' : '→ ')+number(value)+' '+unit;
const fold=value=>String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
function published(reference,cutoff){
 const age=Date.parse(cutoff)-Date.parse(reference.last?.date);
 return Number.isFinite(reference.last?.value) && age>=0 && age<=({daily:7,weekly:21,monthly:70,auction:14}[reference.cadence] || 7)*86400000;
}
function matchSignalEntry(pool,area,test,cutoff,period){
 const matches=pool.filter(({reference,chapter})=>chapter.componentReport.collection===area && test(reference) && published(reference,cutoff))
  .toSorted((a,b)=>(Date.parse(b.reference.last?.date) || 0)-(Date.parse(a.reference.last?.date) || 0));
 if(matches.length<=1)return matches[0] || null;
 return matches.find(({reference})=>reference.periods?.[period] && list(reference.points).filter(point=>point.date>='2020-01-01').length>=2)
  || matches.find(({reference})=>list(reference.points).filter(point=>point.date>='2020-01-01').length>=2)
  || matches[0];
}
export function panoramaSignals(chapters,{scope='finance',cutoff,weekly=false,t=value=>value}={}){
 const pool=chapters.flatMap(chapter=>list(chapter.model?.references).map(reference=>({reference,chapter}))),selected=[],used=new Set(),period=weekly ? 'week' : 'day';
 const take=(key,area,test,unit)=>{
  const entry=matchSignalEntry(pool,area,test,cutoff,period);if(!entry)return;
  const {reference:item,chapter}=entry,id=JSON.stringify([item.label,item.unit,item.source]);if(used.has(id))return;used.add(id);
  const change=item.periods?.[period],amount=change ? unit==='pb' ? (change.last-change.base)*100 : change.value : null;
  selected.push({id:key,chapterId:chapter.id,label:item.displayLabel || item.label,reference:item.label,value:number(item.last.value),numericValue:item.last.value,unit:item.unit,date:item.last.date,kind:'market',cadence:item.cadence,source:item.source,url:item.url,change:Number.isFinite(amount) ? signed(amount,unit || '%') : null,numericChange:amount,changeUnit:unit || '%',baseDate:change?.baseDate || null,baseValue:change?.base ?? null,points:list(item.points).filter(point=>point.date>='2020-01-01'),note:item.basis || ''});
 };
 if(scope==='finance'){
  take('sp500','finance',item=>item.symbol==='^GSPC');take('treasury10','finance',item=>/treasury 10 a/.test(fold(item.label)),'pb');
  take('sofr','finance',item=>/^sofr/.test(fold(item.label)),'pb');take('usdmxn','finance',item=>/^USD\/MXN/.test(item.label));
  // Risk signals belong to the equity context rather than its index universe.
  const equity=chapters.find(chapter=>chapter.model?.equityExecutive),vix=equity?.model.equityExecutive.signals?.find(item=>/vix/i.test(item.label));
  if(vix && published(vix,cutoff)){pool.push({reference:vix,chapter:equity});take('vix','finance',item=>item===vix);}
  const dollar=equity?.model.equityExecutive.signals?.find(item=>/dxy/i.test(item.label) || item.symbol==='DX-Y.NYB');
  if(dollar && published(dollar,cutoff)){pool.push({reference:dollar,chapter:equity});take('dxy','finance',item=>item===dollar);}
 }
 if(scope!=='mexico'){
  // Prefer EIA spot when available; otherwise fall back to CME/NYMEX futures used in energy_metals.
  take('wti','markets',item=>item.symbol==='EIA-WTI-SPOT');
  if(!selected.some(item=>item.id==='wti'))take('wti','markets',item=>item.symbol==='CL=F');
  take('corn','markets',item=>item.symbol==='ZC=F');
  if(scope==='markets'){
   take('gas','markets',item=>item.symbol==='EIA-HENRY-SPOT');
   if(!selected.some(item=>item.id==='gas'))take('gas','markets',item=>item.symbol==='NG=F');
   take('copper','markets',item=>item.symbol==='HG=F');
   take('gold','markets',item=>item.symbol==='GC=F');
  }
  take('pork','markets',item=>/cutout/.test(fold(item.label)) && /porcin|cerdo/.test(fold(item.label)) && item.country==='Estados Unidos');
  if(scope==='markets')take('mexico-corn','markets',item=>item.country==='México' && /maiz/.test(fold(item.label)));
 }else{
  take('usdmxn','mexico',item=>item.unit==='MXN por 1 USD');
  take('mx-bolsa','mexico',item=>/^s&p\/bmv ipc|^bolsa mexicana de valores/.test(fold(item.label)));
  take('mx-pork','mexico',item=>/\bcerdo\b/.test(fold(item.label)));
  take('mx-chicken','mexico',item=>/pollo/.test(fold(item.label)));take('mx-egg','mexico',item=>/huevo/.test(fold(item.label)));
  const macro=chapters.find(chapter=>chapter.componentReport.key==='mx_overview');
  const coyunturaTable=macro?.model.results?.find(table=>table.title.startsWith('Coyuntura macroeconómica'));
  let coyunturaAdded=0;
  if(coyunturaTable?.rows?.length){
   const findSeries=label=>macro.model.visuals?.filter(v=>v.type==='line').flatMap(v=>v.series || []).find(s=>s.label===label)?.points || [];
   const parseNum=text=>{const clean=String(text ?? '').replace(/,/g,'').trim();return /^-?\d+(?:\.\d+)?$/.test(clean) ? Number(clean) : null;};
   const parseSigned=text=>{const m=String(text ?? '').match(/([+-]?\d+(?:\.\d+)?)/);return m ? Number(m[1]) : null;};
   for(const [id,matchLabel,cadence,note] of [
    ['mx-cpi','Inflación anual INPC general','monthly','Publicación mensual oficial de INEGI vía Banxico SIE (SP30578).'],
    ['mx-policy-rate','Tasa objetivo Banxico','daily','Tasa objetivo de política monetaria oficial (Banxico SIE · SF61745).'],
   ]){
    const row=coyunturaTable.rows.find(item=>item[0]===matchLabel);if(!row)continue;
    const val=parseNum(row[1]);if(!Number.isFinite(val))continue;
    const pts=list(findSeries(matchLabel)).filter(p=>Number.isFinite(p.value) && p.date>='2020-01-01');
    let delta=parseSigned(row[5]),changeText=row[5] && row[5]!=='—' ? row[5] : null;
    const priorMatch=String(row[4] || '').match(/\(([^)]+)\)/);
    let baseDate=priorMatch?.[1] || null,baseValue=parseNum(String(row[4] || '').split(' (')[0]);
    if(weekly && cadence==='daily'){
     const targetMs=Date.parse(row[3])-7*86400000;
     const weekBase=[...pts].reverse().find(p=>Date.parse(p.date)<=targetMs && targetMs-Date.parse(p.date)<=4*86400000);
     if(weekBase && Number.isFinite(weekBase.value)){
      delta=Number((val-weekBase.value).toPrecision(12));
      changeText=signed(delta,'p. p.');
      baseDate=weekBase.date;
      baseValue=weekBase.value;
     } else {
      delta=null;changeText=null;baseDate=null;baseValue=null;
     }
    }
    selected.push({id,chapterId:macro.id,label:t(matchLabel),value:number(val),numericValue:val,unit:row[2],date:row[3],kind:'market',cadence,change:changeText,numericChange:delta,changeUnit:'p. p.',baseDate,baseValue,points:pts,source:row[7] || 'Banxico SIE',note:t(note)});
    coyunturaAdded++;
   }
  }
  const annualNames=coyunturaAdded>=2 ? ['Crecimiento real del PIB'] : ['Crecimiento real del PIB','Desempleo','Remesas recibidas'];
  for(const name of annualNames){
   const visual=macro?.model.visuals.find(item=>item.type==='bar' && item.title.startsWith(name)),points=list(visual?.bars).filter(point=>/^20\d{2}$/.test(point.label) && point.label>='2020' && point.label<=cutoff.slice(0,4) && Number.isFinite(point.value)).map(point=>({date:point.label,value:point.value})).toSorted((a,b)=>a.date.localeCompare(b.date)),last=points.at(-1),base=points.at(-2);if(!last)continue;
   const amount=base ? visual.unit==='%' ? last.value-base.value : base.value>0 ? (last.value/base.value-1)*100 : null : null;
   selected.push({id:'macro-'+name,chapterId:macro.id,label:t(name),value:number(last.value),numericValue:last.value,unit:visual.unit,date:last.date,kind:'structural',cadence:'annual',change:Number.isFinite(amount) ? signed(amount,visual.unit==='%' ? 'p. p.' : '%') : null,numericChange:amount,changeUnit:visual.unit==='%' ? 'p. p.' : '%',baseDate:base?.date || null,baseValue:base?.value ?? null,points,source:macro.componentReport.sources?.[0] || '',note:t('Observaciones anuales; no son movimientos de la sesión.')});
  }
 }
 return selected.slice(0,8);
}
export function panoramaImplications(signals,chapters,{t=value=>value}={}){
 const read=item=>item.label+' '+(Number.isFinite(item.numericChange) ? item.numericChange>0 ? 'sube' : item.numericChange<0 ? 'baja' : 'sin cambio' : 'con publicación disponible')+' ('+(item.baseDate ? item.baseDate+' / ' : '')+item.date+')',effects=[];
 const cash=signals.filter(item=>['usdmxn','sofr','treasury10','mx-policy-rate'].includes(item.id)),energy=signals.filter(item=>['wti','gas'].includes(item.id)),metals=signals.filter(item=>['copper','gold'].includes(item.id)),agri=signals.filter(item=>['corn','pork','mx-pork','mx-chicken','mx-egg','mexico-corn'].includes(item.id)),structure=signals.filter(item=>item.kind==='structural');
 const inputs=agri.length ? agri : energy;
 if(cash.length)effects.push({heading:t('Tesorería · moneda y fondeo'),body:t(cash.map(read).join('; ')+'. Contrastar pagos y cobros netos por moneda con los contratos de deuda próximos a reajustarse. El efecto depende del saldo, referencia y diferencial pactados.')});
 if(inputs.length)effects.push({heading:t('Compras · reposición y costos'),body:t(inputs.slice(0,3).map(read).join('; ')+'. Revisar primero los contratos y compras próximos a fijarse. Vincular cada referencia con el producto comprado, calidad, moneda y entrega; estas trayectorias no constituyen un margen conjunto.')});
 if(structure.length)effects.push({heading:t('Dirección · demanda y exposición regional'),body:t('Contexto anual: '+structure.map(read).join('; ')+'. Contrastar el presupuesto con pedidos y continuidad de proveedores actuales; los datos anuales describen estructura, no la demanda de hoy.')});
 else {
  const equity=chapters.find(chapter=>chapter.model?.equityExecutive);
  if(equity)effects.push({heading:t('Dirección · riesgo y concentración'),body:t((equity.model.equityExecutive.risk?.label || 'Revisar riesgo de mercado')+'. Contrastar concentración por país y sector con volatilidad y crédito del mismo periodo. Identificar vencimientos y decisiones corporativas documentadas antes de modificar la exposición.')});
 }
 if(effects.length<3 && energy.length && inputs!==energy)effects.push({heading:t('Logística · energía y fletes'),body:t(energy.map(read).join('; ')+'. Evaluar el traslado a diésel, cadena de frío y tarifas de flete antes de comprometer entregas o contratos de suministro.')});
 if(effects.length<3 && metals.length)effects.push({heading:t('Industria · metales y cobertura'),body:t(metals.map(read).join('; ')+'. Contrastar insumos metálicos, inversiones de capital y coberturas de valor con inventarios y presupuestos vigentes.')});
 return effects.slice(0,3);
}
