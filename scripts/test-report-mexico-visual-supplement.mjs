import assert from 'node:assert/strict';
import {mexicoVisualSupplement} from '../shared/report-mexico-visual-supplement.mjs';

const report={collection:'mexico',generatedAt:'2026-12-07T15:30:00.000Z'};
const annual=(title,unit,values)=>({type:'bar',title:title+' · observaciones anuales',unit,bars:values.map(([label,value])=>({label,value}))});
const macro={visuals:[
 annual('PIB por habitante','USD',[['2021',10000],['2022',11000],['2023',12000],['2025',13000],['2027',99999]]),
 annual('Población','Millones de personas',[['2021',125],['2022',126],['2023',127],['2025',128]]),
 annual('Remesas recibidas','Miles de millones de USD',[['2021',10],['2022',12],['2023',15],['2025',30]]),
 annual('Desempleo','%',[['2021',4],['2022',3.5],['2023',4.25],['2025',4.1]]),
]};
const dates=['2026-11-20','2026-11-27','2026-12-03','2026-12-04'];
const stocks={references:['Gruma','Bimbo','Walmart México','FEMSA','Cemex CPO','Grupo México','GAP','ASUR'].map(label=>({label,unit:'MXN por acción',points:dates.map((date,index)=>({date,value:[100,110,115,121][index]}))}))};
stocks.references.push({label:'USD/MXN',unit:'MXN por 1 USD',points:dates.map((date,index)=>({date,value:19+index*.1}))});
const item=(category,state,value,basis='No disponible en esta consulta nacional',date='2026-12-02')=>({category,state,unit:'MXN/kg',basis,source:'Fuente de prueba',cadence:'daily',periodLabel:date,last:{date,value},points:[{date,value}]});
const proteins={references:[
 ...Array.from({length:8},(_,i)=>item('Cerdo','Estado '+i,20+i)),
 ...Array.from({length:8},(_,i)=>({...item('Res','Estado '+i,40+i,'Ganado bovino en pie'),unit:'MXN/kg vivo',cadence:'weekly'})),
 ...Array.from({length:2},(_,i)=>({...item('Pollo','Estado '+i,50+i,'Pollo físico de mayoreo'),points:[{date:'2026-11-26',value:48+i},{date:'2026-12-02',value:50+i}]})),
 ...Array.from({length:8},(_,i)=>item('Huevo','Estado '+i,30+i,'El huevo no se comercializa en rastro',i?'2026-12-02':'2026-11-25')),
 // A different commercial stage and a future observation must not join the
 // bovine price cohort or change its selected extremes.
 item('Res','Canal',9999,'Canal'),item('Res','Futuro',9999,'Ganado bovino en pie','2026-12-08'),
]};
const production={visuals:['Maíz','Trigo','Soya','Minería'].map(title=>({title:title+' · registro',periodLabel:title==='Minería'?'2024':'2025',mexicoAllBars:[10,20,30,40,50,60].map((value,index)=>({label:'Estado '+index,value:title==='Minería'?value/1e9:value}))}))};
const chapters=[['mx_overview',macro],['mx_bolsa',stocks],['mx_proteins',proteins],['mx_production',production]].map(([key,model])=>({componentReport:{key},model}));
const before=JSON.stringify(chapters),pages=mexicoVisualSupplement(report,chapters);
assert.deepEqual(pages.map(page=>page.id),['economy','stocks','proteins','production']);
assert(pages.every(page=>page.visuals.length===4));
assert.deepEqual(pages[0].visuals[2].bars.map(bar=>bar.label),['2022','2023'],'No se interpola el año ausente 2024 para calcular 2025.');
assert(Math.abs(pages[0].visuals[2].bars[0].value-20)<1e-9);assert.equal(pages[0].visuals[2].bars[1].value,25);
assert.deepEqual(pages[0].visuals[3].bars,[{label:'2022',value:-.5},{label:'2023',value:.75}],'El cambio en desempleo usa puntos porcentuales, no variación porcentual.');
assert(pages[0].visuals[0].bars.every(bar=>Number(bar.label)<=2026));
assert(pages[1].visuals[0].series.every(series=>series.points[0].value===100));
assert(pages[1].visuals[2].bars.every(bar=>Math.abs(bar.value-10)<1e-9),'La comparación semanal usa las mismas fechas en toda la muestra.');
const [pig,beef,chicken,egg]=pages[2].visuals;
assert.equal(pig.unit,'Días desde fecha reportada');
assert(pig.bars.every(bar=>bar.value===5),'La etapa desconocida genera vigencia, sin ranking de precios.');
assert.equal(beef.unit,'MXN/kg vivo');assert.equal(beef.bars.length,6);assert(beef.bars.every(bar=>bar.value<=47));
assert.equal(chicken.type,'line');assert(chicken.series.every(series=>series.points.length===2));
assert(egg.bars.some(bar=>bar.value===12));
for(const visual of pages[3].visuals){
 assert(Math.abs(visual.bars.reduce((sum,bar)=>sum+bar.value,0)-100)<1e-9,'La base incluye todas las entidades registradas.');
 assert(Math.abs(visual.bars[0].value-60/210*100)<1e-9);
 assert(Math.abs(visual.bars.at(-1).value-10/210*100)<1e-9,'El resto no desaparece al seleccionar las cinco entidades principales.');
}
assert.equal(JSON.stringify(chapters),before,'La edición visual no modifica los datos del lector.');
const dirty=structuredClone(chapters);
for(const item of dirty[1].model.references)item.points.push({date:'2026-12-08',value:999999},{date:'2026-02-30',value:999999});
dirty[2].model.references.push(item('Cerdo','Fecha inexistente',9999,undefined,'2026-02-30'));
assert.deepEqual(mexicoVisualSupplement(report,dirty),pages,'Fechas futuras e inexistentes se excluyen.');
const conflict=structuredClone(chapters);conflict[0].model.visuals[0].bars.push({label:'2023',value:8888});
assert(!mexicoVisualSupplement(report,conflict)[0].visuals[0].bars.some(bar=>bar.label==='2023'),'Los registros anuales contradictorios no se eligen arbitrariamente.');
assert.deepEqual(mexicoVisualSupplement({...report,collection:'finance'},chapters),[]);
assert.deepEqual(mexicoVisualSupplement(report,[]),[],'No se rellenan páginas sin evidencia.');
console.log('México: 4 páginas y 16 gráficas; años, p. p., cohortes, fechas y denominadores verificados.');
