// A compact visual extension of Mexico's own published chapters. Annual,
// market and physical-price observations retain separate dates and units.
const DAY=86400000;
const finite=value=>typeof value==='number' && Number.isFinite(value);
const sourceLabel=items=>[...new Set(items.map(item=>item.source?.split(' · ')[0]).filter(Boolean))].join(' / ');
function observations(points,cutoff){
 const values=new Map(),conflicts=new Set();
 for(const point of points || []){
  const time=Date.parse(point?.date);
  if(!/^\d{4}-\d{2}-\d{2}$/.test(point?.date || '') || !finite(point.value) || !finite(time) || time>cutoff || new Date(time).toISOString().slice(0,10)!==point.date)continue;
  if(values.has(point.date) && values.get(point.date)!==point.value)conflicts.add(point.date);
  values.set(point.date,point.value);
 }
 return new Map([...values].filter(([date])=>!conflicts.has(date)).sort(([a],[b])=>a.localeCompare(b)));
}
function common(items,cutoff){
 if(!items.length)return null;
 const sets=items.map(item=>observations(item.points,cutoff)),dates=[...sets[0].keys()].filter(date=>sets.every(set=>set.has(date)));
 return dates.length>=2?{sets,dates}:null;
}
function annual(model,label,cutoff,{title=label,change=false,percentagePoints=false}={}){
 const visual=model?.visuals?.find(item=>item.type==='bar' && item.title.split(' · ')[0]===label);if(!visual)return null;
 const year=new Date(cutoff).getUTCFullYear(),values=new Map(),conflicts=new Set();
 for(const bar of visual.bars || [])if(/^\d{4}$/.test(bar.label) && Number(bar.label)<=year && finite(bar.value)){
  if(values.has(bar.label) && values.get(bar.label)!==bar.value)conflicts.add(bar.label);
  values.set(bar.label,bar.value);
 }
 const rows=[...values].filter(([period])=>!conflicts.has(period)).sort(([a],[b])=>a.localeCompare(b));
 const bars=change?rows.flatMap(([period,value],index)=>{
  const previous=rows[index-1];if(!previous || Number(period)!==Number(previous[0])+1 || !percentagePoints && previous[1]<=0)return [];
  return [{label:period,value:percentagePoints?value-previous[1]:(value/previous[1]-1)*100}];
 }):rows.map(([label,value])=>({label,value}));
 if(bars.length<2)return null;
 return {type:'bar',title,panoramaOriginalTitle:change ? undefined : visual.title,unit:change?percentagePoints?'Cambio anual · p. p.':'Variación anual · %':visual.unit,source:'Banco Mundial',displayDigits:percentagePoints?3:2,bars,reading:`Periodos ${bars[0].label} / ${bars.at(-1).label}. ${change?'Cambio frente al año inmediato anterior; se omiten pares incompletos.':'Observaciones anuales, no cifras de la sesión.'}${label==='PIB por habitante'?' USD corrientes, sin ajuste de poder adquisitivo.':''}`};
}
function indexed(title,items,cutoff){
 const group=common(items,cutoff);if(items.length<2 || !group || group.sets.some(set=>set.get(group.dates[0])<=0))return null;
 const {dates,sets}=group;
 return {type:'line',title,unit:'Índice base común 100',source:'Yahoo Finance',series:items.map((item,index)=>({label:item.displayLabel || item.label,points:dates.map(date=>({date,value:sets[index].get(date)/sets[index].get(dates[0])*100}))})),reading:`${dates[0]} / ${dates.at(-1)}. Misma base y fechas. Comparación de precios de la muestra; no es un índice sectorial.`};
}
function stockChanges(items,cutoff){
 const group=common(items,cutoff);if(!group)return null;
 const {dates,sets}=group,end=dates.at(-1),target=Date.parse(end)-7*DAY,base=dates.filter(date=>Date.parse(date)<=target).at(-1);
 if(!base || target-Date.parse(base)>7*DAY || sets.some(set=>set.get(base)<=0))return null;
 const ranked=items.map((item,index)=>({label:item.displayLabel || item.label,value:(sets[index].get(end)/sets[index].get(base)-1)*100})).sort((a,b)=>b.value-a.value),bars=ranked.length>6?[...ranked.slice(0,3),...ranked.slice(-3)]:ranked;
 return {type:'bar',title:'Emisoras · contraste semanal',unit:'Variación del precio · %',source:'Yahoo Finance',displayDigits:2,bars,reading:`${base} / ${end}. ${ranked.length>6?'Tres mayores y tres menores cambios de la muestra.':'Muestra de emisoras disponibles.'} No representa toda la BMV.`};
}
function exchange(item,cutoff){
 if(!item)return null;
 const points=[...observations(item.points,cutoff)].map(([date,value])=>({date,value}));if(points.length<2)return null;
 const isBanxicoFix=/Banxico.*FIX|SF43718/i.test((item.source || '')+' '+(item.label || ''));
 return {type:'line',title:isBanxicoFix ? 'USD/MXN · Banxico FIX (SF43718)' : 'USD/MXN · referencia de mercado',unit:'MXN por 1 USD',source:item.source || 'Yahoo Finance',series:[{label:'USD/MXN',points}],reading:isBanxicoFix ? `${points[0].date} / ${points.at(-1).date}. Tipo de cambio FIX oficial publicado por Banco de México (SF43718); referencia oficial, no cotización bancaria ejecutable.` : `${points[0].date} / ${points.at(-1).date}. Puede incluir referencia intradía; confirmar una cotización operable antes de presupuestar.`};
}
const uncertainBasis=value=>{
 const text=String(value || '').trim();
 if(!text)return true;
 if(/huevo no se comercializa en rastro/i.test(text))return false;
 return /no disponible|no se comercializa|no declarad|sin especificar|mezcla de tipos|presentaciones distintas|no comparables/i.test(text);
};
const validPeriod=value=>/^\d{4}-\d{2}(?:-\d{2})?$/.test(value || '') && finite(Date.parse(value)) && new Date(Date.parse(value)).toISOString().slice(0,value.length)===value;
function protein(species,model,cutoff){
 const items=(model?.references || []).filter(item=>item.category===species && finite(item.last?.value) && item.last.value>0 && validPeriod(item.last.date) && Date.parse(item.last.date)<=cutoff),groups=new Map();
 for(const item of items){const key=JSON.stringify([item.unit,item.basis,item.periodLabel,item.cadence,item.source]);if(!groups.has(key))groups.set(key,[]);groups.get(key).push(item);}
 const known=[...groups.values()].filter(group=>group.length>=2 && !uncertainBasis(group[0].basis)).sort((a,b)=>b.length-a.length || b[0].last.date.localeCompare(a[0].last.date))[0];
 if(known){
  const ordered=known.toSorted((a,b)=>a.last.value-b.last.value),selected=ordered.length>6?[...ordered.slice(0,3),...ordered.slice(-3)]:ordered,reference=known[0];
  const history=known.length<=4?common(known,cutoff):null;
  if(history)return {type:'line',title:species+' · trayectoria comparable',unit:reference.unit,source:sourceLabel(known),series:known.map((item,index)=>({label:item.state,points:history.dates.map(date=>({date,value:history.sets[index].get(date)}))})),reading:`${history.dates[0]} / ${history.dates.at(-1)}. ${reference.basis}. Fechas coincidentes; precio sin flete ni calidad homologada.`};
  return {type:'bar',title:species+' · referencias estatales',unit:reference.unit,source:sourceLabel(known),displayDigits:2,bars:selected.map(item=>({label:item.state,value:item.last.value})),reading:`${reference.periodLabel}. ${reference.basis}. ${ordered.length>6?'Tres valores inferiores y tres superiores. ':''}Plaza, calidad y flete pueden diferir.`};
 }
 // Unknown commercial stages must not turn into a price ranking or an
 // average. Compare the age of reported dates instead of comparing prices.
 const today=Date.parse(new Intl.DateTimeFormat('en-CA',{timeZone:'America/Mexico_City'}).format(new Date(cutoff))),latest=new Map();
 for(const item of items)if(/^\d{4}-\d{2}-\d{2}$/.test(item.last.date) && Date.parse(item.last.date)<=today && (!latest.has(item.state) || latest.get(item.state).last.date<item.last.date))latest.set(item.state,item);
 const dated=[...latest.values()].sort((a,b)=>a.last.date.localeCompare(b.last.date) || a.state.localeCompare(b.state,'es'));
 if(dated.length){
  const sample=dated.length>6?[...dated.slice(0,3),...dated.slice(-3)]:dated;
  return {type:'bar',title:species+' · vigencia de las referencias',unit:'Días desde fecha reportada',source:sourceLabel(items),displayDigits:0,bars:sample.map(item=>({label:item.state,value:Math.floor((today-Date.parse(item.last.date))/DAY)})),reading:`${dated.length} estados con fecha identificada. ${dated.length>6?'Muestra de fechas antiguas y recientes. ':''}Etapa sin confirmar: no se comparan precios. La frecuencia de la fuente se conserva en las tablas.`};
 }
 // A monthly period has no exact daily age. Retain it as coverage, rather
 // than inventing the publication day from the first day of the month.
 const publications=new Map();
 for(const item of items){const key=item.periodLabel;if(!publications.has(key))publications.set(key,new Set());publications.get(key).add(item.state);}
 const bars=[...publications].sort(([a],[b])=>a.localeCompare(b)).slice(-6).map(([label,states])=>({label:label.replace(' (fuente semanal)',' · semanal'),value:states.size}));
 if(!bars.length)return null;
 return {type:'bar',title:species+' · cobertura por publicación',unit:'Estados con referencia',source:sourceLabel(items),displayDigits:0,bars,reading:'La etapa comercial no está confirmada en estas referencias. Se muestra cobertura, sin ordenar precios ni calcular un promedio nacional.'};
}
function concentration(model,product,source,cutoff){
 const visual=model?.visuals?.find(item=>item.mexicoAllBars && item.title.split(' · ')[0]===product);if(!visual || !/^\d{4}$/.test(visual.periodLabel) || Number(visual.periodLabel)>new Date(cutoff).getUTCFullYear())return null;
 const values=new Map(),conflicts=new Set();
 for(const bar of visual.mexicoAllBars)if(finite(bar.value) && bar.value>0){if(values.has(bar.label) && values.get(bar.label)!==bar.value)conflicts.add(bar.label);values.set(bar.label,bar.value);}
 const rows=[...values].filter(([state])=>!conflicts.has(state)).sort((a,b)=>b[1]-a[1]),total=rows.reduce((sum,[,value])=>sum+value,0);if(rows.length<2 || total<=0)return null;
 const bars=rows.slice(0,5).map(([label,value])=>({label,value:value/total*100})),rest=rows.slice(5).reduce((sum,[,value])=>sum+value,0);if(rest>0)bars.push({label:'Otras entidades',value:rest/total*100});
 return {type:'bar',title:product+' · concentración territorial',unit:'Participación registrada · %',source,displayDigits:2,bars,reading:`Periodo ${visual.periodLabel}. Base: ${rows.length} entidades con ${product==='Minería'?'valor':'volumen'} positivo. Cinco principales y resto. ${product==='Minería'?'Es valor minero, no toneladas.':'No representa inventario disponible.'}`};
}
export function mexicoVisualSupplement(report,chapters){
 if((report.baseReport?.collection || report.collection)!=='mexico')return [];
 const cutoff=Date.parse(report.generatedAt);if(!finite(cutoff))return [];
 const models=Object.fromEntries(chapters.map(chapter=>[chapter.componentReport.key,chapter.model])),macro=models.mx_overview,stocks=(models.mx_bolsa?.references || []).filter(item=>item.unit==='MXN por acción'),pick=labels=>labels.map(label=>stocks.find(item=>item.label===label)).filter(Boolean);
 const pages=[
  {id:'economy',chapterKey:'mx_overview',title:'México · contexto económico de largo plazo',description:'Completa la lectura de demanda y entorno empresarial con las series anuales disponibles. Las magnitudes conservan su unidad; los cambios se calculan sólo entre años consecutivos publicados y no describen la sesión actual.',visuals:[
   annual(macro,'PIB por habitante',cutoff),annual(macro,'Población',cutoff),annual(macro,'Remesas recibidas',cutoff,{title:'Remesas · ritmo de crecimiento anual',change:true}),annual(macro,'Desempleo',cutoff,{title:'Desempleo · cambio entre años',change:true,percentagePoints:true}),
  ]},
  {id:'stocks',title:'México · emisoras y exposición al dólar',description:'Agrupa empresas para facilitar su lectura, sin construir carteras ni índices sectoriales. Las trayectorias usan una base común dentro de cada panel; USD/MXN conserva su nivel en pesos. Los precios por acción pueden ser referencias intradía.',visuals:[
   indexed('Alimentos y consumo · muestra',pick(['Gruma','Bimbo','Walmart México','FEMSA']),cutoff),indexed('Industria y aeropuertos · muestra',pick(['Cemex CPO','Grupo México','GAP','ASUR']),cutoff),stockChanges(stocks,cutoff),exchange(models.mx_bolsa?.references?.find(item=>item.unit==='MXN por 1 USD'),cutoff),
  ]},
  {id:'proteins',title:'Proteínas · comparabilidad y vigencia estatal',description:'Los precios se comparan sólo dentro de la misma especie, unidad, etapa, periodo, frecuencia y fuente. Cuando la etapa comercial no está confirmada, se muestra la antigüedad de las fechas reportadas. Las referencias no equivalen a un costo entregado.',visuals:['Cerdo','Res','Pollo','Huevo'].map(species=>protein(species,models.mx_proteins,cutoff))},
  {id:'production',title:'Producción · concentración por entidad',description:'Las participaciones usan toda la suma registrada disponible para cada producto, no sólo las entidades visibles. Los periodos agrícolas y mineros se mantienen separados. La concentración histórica ayuda a localizar regiones relevantes; no acredita oferta comercial actual.',visuals:[
   concentration(models.mx_production,'Maíz','DGSIAP',cutoff),concentration(models.mx_production,'Trigo','DGSIAP',cutoff),concentration(models.mx_production,'Soya','DGSIAP',cutoff),concentration(models.mx_production,'Minería','Servicio Geológico Mexicano',cutoff),
  ]},
 ];
 return pages.map(page=>({...page,visuals:page.visuals.filter(Boolean)})).filter(page=>page.visuals.length===4);
}
