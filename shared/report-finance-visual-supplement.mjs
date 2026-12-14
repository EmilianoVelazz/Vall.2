// Four focused views of already published evidence. No new quotes, forecasts,
// filled dates or currency-adjusted equity returns are introduced here.
const DAY=86400000;
const finite=value=>typeof value==='number' && Number.isFinite(value);
function daily(points,cutoff){
 const values=new Map(),conflicts=new Set();
 for(const point of points || []){
  const stamp=Date.parse(point?.date);
  if(!/^\d{4}-\d{2}-\d{2}$/.test(point?.date || '') || !finite(point.value) || !finite(stamp) || stamp>cutoff || new Date(stamp).toISOString().slice(0,10)!==point.date)continue;
  if(values.has(point.date) && values.get(point.date)!==point.value)conflicts.add(point.date);
  values.set(point.date,point.value);
 }
 return new Map([...values].filter(([date])=>!conflicts.has(date)).sort(([a],[b])=>a.localeCompare(b)));
}
function aligned(items,cutoff,days=184){
 if(items.length<2)return null;
 const sets=items.map(item=>daily(item.points,cutoff)),dates=[...sets[0].keys()].filter(date=>Date.parse(date)>=cutoff-days*DAY && sets.every(set=>set.has(date)));
 if(dates.length<2)return null;
 return {dates,sets,items};
}
const sourceLabel=items=>[...new Set(items.map(item=>item.source?.split(' · ')[0]).filter(Boolean))].join(' / ');
function indexed(title,items,cutoff,days=184){
 const group=aligned(items,cutoff,days);if(!group || group.sets.some(set=>set.get(group.dates[0])<=0))return null;
 const {dates,sets}=group;
 return {type:'line',title,unit:'Índice base común 100',source:sourceLabel(items),series:items.map((item,index)=>({label:item.label,points:dates.map(date=>({date,value:sets[index].get(date)/sets[index].get(dates[0])*100}))})),reading:`Base: ${dates[0]}. Cierre común: ${dates.at(-1)}. ${dates.length} observaciones coincidentes.`};
}
function levels(title,items,cutoff,unit='% anual'){
 const group=aligned(items,cutoff);if(!group)return null;
 const {dates,sets}=group;
 return {type:'line',title,unit,source:sourceLabel(items),series:items.map((item,index)=>({label:item.label.replace('Crédito ','').replace(' · OAS',''),points:dates.map(date=>({date,value:sets[index].get(date)}))})),reading:`Ventana común: ${dates[0]} / ${dates.at(-1)}. ${dates.length} observaciones; sin rellenar fechas.`};
}
function curveSlopes(items,cutoff){
 const group=aligned(items,cutoff);if(!group || items.length!==3)return null;
 const {dates,sets}=group;
 return {type:'line',title:'Pendiente de la curva estadounidense',unit:'Puntos base',source:sourceLabel(items),series:[{label:'10 años menos 2 años',points:dates.map(date=>({date,value:(sets[0].get(date)-sets[1].get(date))*100}))},{label:'10 años menos 3 meses',points:dates.map(date=>({date,value:(sets[0].get(date)-sets[2].get(date))*100}))}],reading:`${dates[0]} / ${dates.at(-1)}. Diferencia de tasas de la misma fecha. Cero separa curva positiva e invertida.`};
}
function returns(title,items,cutoff,days){
 const group=aligned(items,cutoff,200);if(!group)return null;
 const {dates,sets}=group,end=dates.at(-1),target=Date.parse(end)-days*DAY,base=dates.filter(date=>Date.parse(date)<=target).at(-1);
 if(!base || target-Date.parse(base)>7*DAY || sets.some(set=>set.get(base)<=0))return null;
 return {type:'bar',title,unit:'Variación del USD · %',source:sourceLabel(items),displayDigits:2,bars:items.map((item,index)=>({label:item.label.replace(/^USD\//,'').replace(/\/USD$/,''),value:Number(((sets[index].get(end)/sets[index].get(base)-1)*100).toFixed(2))})),reading:`${base} / ${end}. Positivo: el dólar gana valor. Negativo: el dólar pierde valor. Misma ventana para las ${items.length} monedas.`};
}
function endReturns(title,items,cutoff){
 const group=aligned(items,cutoff);if(!group || group.sets.some(set=>set.get(group.dates[0])<=0))return null;
 const {dates,sets}=group;
 return {type:'bar',title,unit:'Variación del índice · %',source:sourceLabel(items),displayDigits:2,bars:items.map((item,index)=>({label:item.label,value:Number(((sets[index].get(dates.at(-1))/sets[index].get(dates[0])-1)*100).toFixed(2))})),reading:`${dates[0]} / ${dates.at(-1)}. Misma fecha base y cierre; índices en moneda local.`};
}
export function financeVisualSupplement(report,chapters){
 if((report.baseReport?.collection || report.collection)!=='finance')return [];
 const cutoff=Date.parse(report.generatedAt);if(!finite(cutoff))return [];
 const models=Object.fromEntries(chapters.map(chapter=>[chapter.componentReport.key,chapter.model]));
 const equities=models.equities?.references || [],bonds=models.bonds?.references || [];
 const pick=(references,labels)=>labels.map(label=>references.find(item=>item.label===label)).filter(Boolean);
 const equity=labels=>pick(equities,labels),bond=labels=>pick(bonds,labels);
 // Start from the complete published references so the 180-day baseline is
 // available even when the existing six-month plot starts a session later.
 // Inversion is only used to express USD strength; raw quotes stay intact.
 const fx=pick(models.fx?.references || [],['USD/MXN','USD/BRL','USD/CAD','EUR/USD','GBP/USD','USD/JPY','USD/CNY','USD/CHF']).map(item=>({...item,points:item.points.filter(point=>point.value>0).map(point=>({...point,value:item.label.endsWith('/USD')?1/point.value:point.value}))}));
 const pages=[
  {id:'america',title:'América · liderazgo y rezagos bursátiles',description:'Una vista reciente de México y sus mercados de referencia. Los índices se comparan en moneda local, sin dividendos ni ajuste cambiario; no representan el rendimiento de una inversión convertida a pesos.',visuals:[
   indexed('México y Brasil frente al S&P 500',equity(['S&P 500','S&P/BMV IPC','Ibovespa']),cutoff),
   indexed('Canadá y sus dos segmentos bursátiles',equity(['S&P 500','S&P/TSX Composite','S&P/TSX Venture']),cutoff),
   indexed('Estados Unidos · últimas 12 semanas',equity(['S&P 500','Nasdaq 100','Dow Jones']),cutoff,84),
   endReturns('Balance de América · ventana común',equity(['S&P 500','S&P/BMV IPC','Ibovespa','S&P/TSX Composite']),cutoff),
  ]},
  {id:'international',title:'Europa y Asia · comparación regional',description:'Cada panel incluye al S&P 500 como referencia y utiliza una base común de 100. Compara trayectorias dentro del panel; las ventanas y las escalas pueden cambiar entre paneles. Los índices conservan su moneda local.',visuals:[
   indexed('Europa · España, Alemania y Francia',equity(['S&P 500','IBEX 35','DAX 40','CAC 40']),cutoff),
   indexed('Europa · Eurozona, Italia y Reino Unido',equity(['S&P 500','Euro Stoxx 50','FTSE MIB','FTSE 100']),cutoff),
   indexed('Asia · Japón, Corea y Hong Kong',equity(['S&P 500','Nikkei 225','KOSPI','Hang Seng']),cutoff),
   indexed('Asia · China continental y Taiwán',equity(['S&P 500','SSE Composite','SZSE Component','TAIEX']),cutoff),
  ]},
  {id:'rates',title:'Tasas · fondeo, curva y primas',description:'Amplía los movimientos recientes del costo financiero. Las tasas se expresan en porcentaje anual y los diferenciales en puntos base: 100 pb equivalen a un punto porcentual. Se usan únicamente fechas coincidentes de las fuentes.',visuals:[
   levels('Treasury · tramos corto y largo',bond(['Treasury 3 meses','Treasury 2 años','Treasury 10 años','Treasury 30 años']),cutoff),
   curveSlopes(bond(['Treasury 10 años','Treasury 2 años','Treasury 3 meses']),cutoff),
   levels('Fondeo · México y Estados Unidos',bond(['TIIE de fondeo','SOFR','Fed Funds efectiva']),cutoff),
   levels('Primas · crédito y riesgo país',bond(['Crédito grado de inversión · OAS','Crédito alto rendimiento · OAS','Riesgo país · EMBIG México']),cutoff,'Puntos base'),
  ]},
  {id:'currencies',title:'Divisas · intensidad del movimiento del dólar',description:`Las ${fx.length} monedas mantienen el mismo orden en los cuatro horizontes. EUR y GBP se invierten únicamente para expresar la fuerza del USD de forma consistente. Los porcentajes describen movimientos observados; las escalas de cada panel son propias.`,visuals:[
   returns('Última sesión común',fx,cutoff,1),returns('Última semana',fx,cutoff,7),returns('Último mes · 30 días',fx,cutoff,30),returns('Últimos seis meses · 180 días',fx,cutoff,180),
  ]},
 ];
 return pages.map(page=>({...page,visuals:page.visuals.filter(Boolean)})).filter(page=>page.visuals.length===4);
}
