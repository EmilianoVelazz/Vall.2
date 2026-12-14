// Curated views of existing evidence, retained once in the executive PDF.
// All source points, units, commercial qualifiers and notes remain intact.
const finite=value=>typeof value==='number' && Number.isFinite(value);
const definitions=[
 {id:'grains',key:'grains',title:'Granos · futuros y referencia física',description:'Los paneles separan cereales, harina de soya, China y una plaza física mexicana. Cada uno conserva su unidad y base comercial. Una referencia de futuros no sustituye el precio físico, el flete ni la calidad contratada.',figures:[
  ['Cereales CBOT · futuros',v=>v.commodityWindow==='recent' && v.unit==='US¢/bu'],
  ['Harina de soya CBOT · futuros',v=>v.commodityWindow==='recent' && v.unit==='USD/t corta'],
  ['Granos Dalian · futuros en China',v=>v.commodityWindow==='recent' && v.unit==='CNY/t'],
  ['Maíz blanco · Guadalajara',v=>v.commodityWindow==='recent' && /Guadalajara/.test(v.title)],
 ]},
 {id:'energy',key:'energy_metals',title:'Energía · referencias físicas y futuros',description:'Separa petróleo físico de futuros continuos y conserva las unidades de cada mercado de gas. Las trayectorias describen referencias publicadas, no tarifas industriales ni precios entregados a la empresa.',figures:[
  ['WTI y Brent · futuros recientes',v=>v.commodityWindow==='recent' && v.unit==='USD/bbl'],
  ['WTI y Brent · físicos EIA',v=>v.commodityWindow==='recent' && v.unit==='USD/barril'],
  ['Gas TTF · futuros europeos',v=>v.commodityWindow==='recent' && v.unit==='EUR/MWh'],
  ['Gas Henry Hub · futuros',v=>v.commodityWindow==='recent' && v.unit==='USD/MMBtu' && /Futuros/.test(v.title)],
 ]},
 {id:'metals',key:'energy_metals',title:'Metales y transporte · exposición a insumos',description:'Las comparaciones relativas usan una base común de 100; cobre y diésel conservan sus unidades de precio. Los paneles separan productos y escalas. Una variación de futuros no equivale al cambio de una tarifa, una factura o un costo de fabricación.',figures:[
  ['Cobre COMEX · referencia de futuros',v=>v.commodityWindow==='recent' && v.unit==='USD/lb'],
  ['Aluminio y hierro · cambio relativo',v=>v.commodityWindow==='relative' && /USD\/t ·/.test(v.title)],
  ['Oro y plata · cambio relativo',v=>v.commodityWindow==='relative' && /USD\/oz troy/.test(v.title)],
  ['Diésel ULSD · futuros y transporte',v=>v.commodityWindow==='recent' && v.unit==='USD/gal'],
 ]},
 {id:'proteins',key:'proteins',title:'Proteínas · precios físicos y alimento',description:'Las tres referencias físicas mantienen especie, etapa, frecuencia y unidad. El panel de cerdo y alimento usa futuros normalizados y conserva su carácter separado: no estima margen pecuario, costo de una ración ni una cotización física.',figures:[
  ['Cerdo · cutout negociado USDA',v=>v.proteinSpecies==='Porcino'],
  ['Res · Choice 600-900 lb USDA',v=>v.proteinSpecies==='Vacuno'],
  ['Huevo · índice móvil de 5 días USDA',v=>v.proteinSpecies==='Huevo'],
  ['Cerdo y alimento · futuros desde 2020',v=>v.commodityWindow==='feed'],
 ]},
];
export function marketsVisualSupplement(report,chapters){
 if((report.baseReport?.collection || report.collection)!=='markets' || !Number.isFinite(Date.parse(report.generatedAt)) || report.personalization?.sections?.charts===false)return [];
 const cutoff=Date.parse(report.generatedAt);
 return definitions.flatMap(definition=>{
  const chapter=chapters.find(chapter=>chapter.componentReport.key===definition.key),model=chapter?.model;if(!model)return [];
  const visuals=definition.figures.flatMap(([title,matches])=>{
   const visual=model.visuals.find(matches);if(!visual)return [];
   if(visual.type==='line' && (!visual.series?.length || visual.series.length>4 || visual.series.some(series=>series.points.length<2 || series.points.some(point=>!finite(point.value) || !Number.isFinite(Date.parse(point.date)) || Date.parse(point.date)>cutoff))))return [];
   if(visual.type==='bar' && (!visual.bars?.length || visual.bars.length>8 || visual.bars.some(bar=>!finite(bar.value))))return [];
   if(!['line','bar'].includes(visual.type))return [];
   const references=(model.references || []).filter(item=>visual.series?.some(series=>series.label===item.label)),sources=[...new Set(references.map(item=>item.source?.split(' · ')[0]).filter(Boolean))];
   const dates=(visual.series || []).flatMap(series=>series.points.map(point=>point.date)).sort(),period=dates.length && !visual.proteinSpecies && visual.commodityWindow!=='feed'?dates[0]+' / '+dates.at(-1)+'. ':'';
   return [{...visual,title,panoramaOriginalTitle:visual.title,source:visual.source || sources.join(' / ') || chapter.componentReport.sourceLinks?.[0]?.label || 'Fuentes del capítulo',reading:period+(visual.note || visual.reading || ''),note:''}];
  });
  return visuals.length===4?[{id:definition.id,chapterKey:definition.key,title:definition.title,description:definition.description,visuals}]:[];
 });
}
