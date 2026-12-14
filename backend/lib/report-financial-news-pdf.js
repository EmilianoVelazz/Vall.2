'use strict';
function makeFinancialNewsPdf(title,report,helpers){
 const {PDFDocument,weekly:model,pdfPageHeader,pdfExecutiveFooter,pdfPersonalization}=helpers,{t=value=>value,locale='es-MX'}=helpers.localization || {},desk=model.newsExecutive;
 return new Promise((resolve,reject)=>{
  const flow=helpers.panoramaFlow,doc=flow?.document || new PDFDocument({size:'A4',margins:{top:32,bottom:40,left:35,right:35},bufferPages:true,info:{Title:title,Author:'VALLNEWS'}}),chunks=[];let page=flow?.page || 1,y=flow?.started?flow.y+14:65;const x=flow?36:35,w=doc.page.width-2*x,bottom=doc.page.height-78,ink='#193758',muted='#5c7285',line='#d4e0e8';
  if(!flow){doc.on('data',chunk=>chunks.push(chunk));doc.on('error',reject);doc.on('end',()=>{const bytes=Buffer.concat(chunks);Object.defineProperty(bytes,'reportPageCount',{value:page});resolve(bytes);});}
  doc._vallPdfDataOnly=true;doc._vallPdfPersonalization=pdfPersonalization(report);
  const write=(text,left,top,width,size=9,bold=false,color=ink,options={})=>doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(size).fillColor(color).text(t(String(text)),left,top,{width,lineGap:2,...options});
  const height=(text,width,size=9,bold=false)=>doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(size).heightOfString(t(String(text)),{width,lineGap:2});
  const stamp=value=>new Date(value).toLocaleString(locale,{timeZone:'America/Mexico_City',dateStyle:'medium',timeStyle:'short'});
  const header=()=>{doc._vallPdfPageNumber=page;pdfPageHeader(doc,t(desk.titleLabel || 'Daily News · Inteligencia financiera').toUpperCase());};
  const next=()=>{pdfExecutiveFooter(doc,page);doc.addPage();page++;if(flow)flow.page=page;header();y=65;};
  const band=label=>{doc.rect(x,y,w,15).fill(ink);write(label,x+6,y+2,w-12,8.5,true,'#ffffff');y+=18;};
  const cardSize=item=>{
   const titleHeight=height(item.title,w-16,10,true),descriptionHeight=item.description ? height(item.description,w-16,8.2)+4 : 0,col=(w-30)/2,analysisHeight=Math.max(height(item.effect,col,8),report.personalization?.sections?.risks===false ? 0 : height(item.watch,col,8));
   return {titleHeight,descriptionHeight,col,cardHeight:titleHeight+descriptionHeight+analysisHeight+70+(item.language==='original' ? 9 : 0)};
  };
  try{
   if(flow){if(y+220>bottom)next();if(!flow.started){header();flow.started=true;}flow.starts.push({id:flow.chapterId,page:page-1,y});}else header();write(report.title || title,x,y,w,15,true);y+=22;write(desk.date+' · '+desk.stories.length+' '+t('noticias')+' · '+desk.sourceCount+' '+t('fuentes')+' · '+t('Corte')+': '+stamp(report.generatedAt),x,y,w,8,false,muted);y+=15;
   write(model.summary,x,y,w,8.5);y+=height(model.summary,w,8.5)+6;write(desk.note,x,y,w,7.5,false,muted);y+=height(desk.note,w,7.5)+9;
   for(const panel of model.decisionSummary?.panels || []){const text=panel.heading+': '+panel.body;write(text,x,y,w,8.2);y+=height(text,w,8.2)+5;}
   if(!desk.stories.length){band(t('Cobertura del día'));write(report.newsStatus==='unavailable' ? t('Las fuentes no respondieron en esta consulta. Vuelve a consultar; no se sustituyen con noticias de fechas anteriores.') : t('No hay publicaciones financieras del día disponibles en las fuentes recuperadas.'),x,y,w,10);}
   if(report.panoramaMember && report.panoramaPrint==='daily30' && !helpers.dailyNewsFullWidth){
    const gap=10,cw=(w-gap)/2,items=desk.groups.flatMap(group=>group.stories.map(item=>({...item,topicLabel:group.label}))),risks=report.personalization?.sections?.risks!==false;
    const metadata=item=>(item.sourceType==='primary'?t('Comunicado oficial'):t('Publicación periodística'))+' · '+stamp(item.publishedAt);
    const sourceLabel=item=>t('Leer publicación')+' · '+item.source+(item.corroboratingSources?.length?' · +'+item.corroboratingSources.length+' '+t('fuentes'):'');
    const measure=item=>({topic:height(item.topicLabel,cw-16,7.5,true),meta:height(metadata(item),cw-16,7.5),title:height(item.title,cw-16,10,true),original:item.language==='original'?height(t('Titular en su idioma original'),cw-16,7.5)+4:0,description:item.description?height(item.description,cw-16,8.2)+5:0,effect:height(item.effect,cw-16,8),watch:risks?height(item.watch,cw-16,8):0,channel:height(item.channel,cw-24,8,true),source:height(sourceLabel(item),cw-16,7.5)});
    const cardHeight=size=>size.topic+size.meta+size.title+size.original+size.description+size.effect+size.watch+size.channel+size.source+(risks?76:58);
    for(let start=0;start<items.length;start+=2){
     const row=items.slice(start,start+2),sizes=row.map(measure),h=Math.max(...sizes.map(cardHeight));
     if(y+h>bottom)next();
     if(y+h>bottom){if(!flow){resolve(makeFinancialNewsPdf(title,report,{...helpers,dailyNewsFullWidth:true}));doc.end();return;}throw Object.assign(Error('La noticia no cabe en una tarjeta legible.'),{code:'REPORT_NEWS_LAYOUT_OVERFLOW'});}
     const top=y;
     row.forEach((item,index)=>{
      const left=x+index*(cw+gap),size=sizes[index];let cursor=top+8;
      doc.roundedRect(left,top,cw,h,4).fillAndStroke('#ffffff',line);
      write(item.topicLabel,left+8,cursor,cw-16,7.5,true);cursor+=size.topic+4;
      write(metadata(item),left+8,cursor,cw-16,7.5,false,muted);cursor+=size.meta+5;
      write(item.title,left+8,cursor,cw-16,10,true);cursor+=size.title+5;
      if(size.original){write(t('Titular en su idioma original'),left+8,cursor,cw-16,7.5,false,muted);cursor+=size.original;}
      if(item.description){write(item.description,left+8,cursor,cw-16,8.2);cursor+=size.description;}
      doc.rect(left+8,cursor,cw-16,size.channel+5).fill('#edf2f6');write(item.channel,left+12,cursor+2,cw-24,8,true);cursor+=size.channel+10;
      write(t('Posibles repercusiones'),left+8,cursor,cw-16,8,true);cursor+=13;write(item.effect,left+8,cursor,cw-16,8);cursor+=size.effect+6;
      if(risks){write(t('Qué vigilar'),left+8,cursor,cw-16,8,true);cursor+=13;write(item.watch,left+8,cursor,cw-16,8);cursor+=size.watch+5;}
      if(report.personalization?.sections?.sources!==false)write(sourceLabel(item),left+8,top+h-size.source-7,cw-16,7.5,false,'#52728e',{link:item.url});
     });
     y=top+h+gap;
    }
   }else for(const group of desk.groups){
    if(y+cardSize(group.stories[0]).cardHeight+18>bottom)next();band(group.label);
    for(const item of group.stories){
     const {titleHeight,descriptionHeight,col,cardHeight}=cardSize(item);
     if(y+cardHeight>bottom){next();band(group.label+' · '+t('continuación'));}
     const top=y;doc.roundedRect(x,top,w,cardHeight,4).fillAndStroke('#ffffff',line);write((item.sourceType==='primary' ? t('Comunicado oficial') : t('Publicación periodística'))+' · '+stamp(item.publishedAt),x+8,y+5,w-16,7.5,false,muted);y+=17;write(item.title,x+8,y,w-16,10,true);y+=titleHeight+4;
     if(item.language==='original'){write(t('Titular en su idioma original'),x+8,y,w-16,7.5,false,muted);y+=9;}
     if(item.description){write(item.description,x+8,y,w-16,8.2);y+=descriptionHeight;}
     doc.rect(x+8,y,w-16,15).fill('#edf2f6');write(item.channel,x+14,y+2,w-28,8,true);y+=18;
     write(t('Posibles repercusiones'),x+8,y,col,8,true);if(report.personalization?.sections?.risks!==false)write(t('Qué vigilar'),x+22+col,y,col,8,true);y+=12;write(item.effect,x+8,y,col,8);if(report.personalization?.sections?.risks!==false)write(item.watch,x+22+col,y,col,8);
     const linkY=top+cardHeight-13;if(report.personalization?.sections?.sources!==false)write(t('Leer publicación')+' · '+item.source+(item.corroboratingSources?.length ? ' · +'+item.corroboratingSources.length+' '+t('fuentes') : ''),x+8,linkY,w-16,7.5,false,'#52728e',{link:item.url});y=top+cardHeight+5;
    }
   }
   pdfExecutiveFooter(doc,page);if(flow){flow.y=y;flow.page=page;resolve();}else doc.end();
  }catch(error){doc.end();reject(error);}
 });
}
module.exports={makeFinancialNewsPdf};
