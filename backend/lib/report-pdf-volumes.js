'use strict';
const { createHash } = require('node:crypto');
const { PDFDocument, PDFName, PDFArray, PDFDict, PDFString, PDFHexString } = require('pdf-lib');
const JSZip = require('jszip');
const { reportVolumeRanges, REPORT_VOLUME_PAGES, reportVolumeArchiveName } = require('../../shared/report-volumes.mjs');
const { isPanorama } = require('../../shared/report-panorama.mjs');
const {isExecutivePanorama,PANORAMA_PDF_MAX_PAGES}=require('../../shared/report-panorama-edition.mjs');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[char]));
const invalid = () => Object.assign(Error('No se pudo segmentar el informe conservando su navegación.'), { code:'REPORT_VOLUMES_INVALID', status:422 });

function destination(dict, context) {
  const direct = dict.get(PDFName.of('Dest'));
  if (direct) return context.lookup(direct);
  const action = dict.lookupMaybe(PDFName.of('A'), PDFDict);
  return action?.get(PDFName.of('S'))?.toString() === '/GoTo' ? context.lookup(action.get(PDFName.of('D'))) : null;
}

// Remove internal link references before copyPages: otherwise the copier also
// imports off-volume pages as hidden objects. Rebuild the links after copying.
function inspectNavigation(source) {
  const pages = source.getPages(), indices = new Map(pages.map((page, index) => [page.ref.toString(), index]));
  const pageOf = dest => dest instanceof PDFArray ? indices.get(dest.get(0)?.toString()) : undefined;
  const links = pages.map(page => {
    const annotations = page.node.Annots();
    if (!annotations) return [];
    const kept = [], internal = [];
    for (const ref of annotations.asArray()) {
      const annotation = source.context.lookup(ref, PDFDict);
      const dest = destination(annotation, source.context);
      if (!dest) { kept.push(ref); continue; }
      const target = pageOf(dest), rect = annotation.lookupMaybe(PDFName.of('Rect'), PDFArray);
      if (!Number.isInteger(target) || !rect || rect.size() !== 4) throw invalid();
      internal.push({ target, rect: rect.asArray().map(value => value.asNumber()) });
    }
    if (kept.length) page.node.set(PDFName.of('Annots'), source.context.obj(kept));
    else page.node.delete(PDFName.of('Annots'));
    return internal;
  });
  const outline = [], visited = new Set();
  function walk(ref, depth = 0) {
    while (ref && depth < 12 && outline.length < 512) {
      if (visited.has(ref.toString())) break;
      visited.add(ref.toString());
      const node = source.context.lookup(ref, PDFDict), title = source.context.lookup(node.get(PDFName.of('Title')));
      const target = pageOf(destination(node, source.context));
      if (title?.decodeText && Number.isInteger(target)) outline.push({ title:title.decodeText(), target });
      walk(node.get(PDFName.of('First')), depth + 1);
      ref = node.get(PDFName.of('Next'));
    }
  }
  const root = source.catalog.lookupMaybe(PDFName.of('Outlines'), PDFDict);
  walk(root?.get(PDFName.of('First')));
  return { links, outline };
}

function setTarget(dict, target, document, range, names) {
  if (target >= range.firstPage - 1 && target < range.lastPage) {
    dict.set(PDFName.of('Dest'), document.context.obj([document.getPage(target - range.firstPage + 1).ref, PDFName.of('Fit')]));
  } else {
    const volume = Math.floor(target / REPORT_VOLUME_PAGES);
    dict.set(PDFName.of('A'), document.context.obj({ S:PDFName.of('GoToR'), F:PDFString.of(names[volume]), D:[target % REPORT_VOLUME_PAGES, PDFName.of('Fit')], NewWindow:true }));
  }
}

async function splitReportPdf(buffer, { filename = 'VALLNews-Panorama.pdf' } = {}) {
  if (!Buffer.isBuffer(buffer) || !/^[A-Za-z0-9_.-]{1,160}\.pdf$/i.test(filename)) throw invalid();
  const source = await PDFDocument.load(buffer, { updateMetadata:false });
  const totalPages = source.getPageCount(), ranges = reportVolumeRanges(totalPages);
  if (!ranges.length) throw invalid();
  if (ranges.length === 1) return { totalPages, maxPages:REPORT_VOLUME_PAGES, outline:[], originalSha256:hash(buffer), volumes:[{ ...ranges[0], filename, buffer, sha256:hash(buffer) }] };
  const { links, outline } = inspectNavigation(source);
  const stem = filename.replace(/\.pdf$/i, '').slice(0, 82);
  const names = ranges.map(range => `${stem}-tomo-${String(range.number).padStart(2,'0')}-de-${String(ranges.length).padStart(2,'0')}.pdf`);
  const volumes = [];
  for (const range of ranges) {
    const document = await PDFDocument.create();
    const copied = await document.copyPages(source, Array.from({length:range.pageCount},(_,i)=>range.firstPage-1+i));
    copied.forEach(page => document.addPage(page));
    for (let local = 0; local < copied.length; local++) {
      for (const link of links[range.firstPage - 1 + local]) {
        const annotation = document.context.obj({ Type:'Annot', Subtype:'Link', Rect:link.rect, Border:[0,0,0] });
        setTarget(annotation, link.target, document, range, names);
        const page = copied[local].node;
        const annotations = page.Annots() || document.context.obj([]);
        annotations.push(document.context.register(annotation));
        page.set(PDFName.of('Annots'), annotations);
      }
    }
    const rows = [{ title:`Tomo ${range.number} / ${ranges.length} · ${range.firstPage}-${range.lastPage} / ${totalPages}`, target:range.firstPage-1 }, ...outline];
    const root = document.context.obj({ Type:'Outlines', Count:rows.length }), rootRef = document.context.register(root);
    const nodes = rows.map(row => { const node=document.context.obj({ Title:PDFHexString.fromText(row.title), Parent:rootRef });setTarget(node,row.target,document,range,names);return node; });
    const refs = nodes.map(node => document.context.register(node));
    nodes.forEach((node,i)=>{if(i)node.set(PDFName.of('Prev'),refs[i-1]);if(i+1<refs.length)node.set(PDFName.of('Next'),refs[i+1]);});
    root.set(PDFName.of('First'),refs[0]);root.set(PDFName.of('Last'),refs.at(-1));document.catalog.set(PDFName.of('Outlines'),rootRef);
    document.setTitle(`${source.getTitle() || 'VALLNews'} · Tomo ${range.number} de ${ranges.length} · ${range.firstPage}-${range.lastPage} de ${totalPages}`);
    document.setAuthor(source.getAuthor() || 'VALLNEWS');
    document.setSubject('Páginas originales conservadas; sin remaquetar, recortar ni rasterizar contenido.');
    const bytes = Buffer.from(await document.save());
    volumes.push({ ...range, filename:names[range.number-1], buffer:bytes, sha256:hash(bytes) });
  }
  return { totalPages, maxPages:REPORT_VOLUME_PAGES, originalSha256:hash(buffer), outline, volumes };
}

function volumeIndexHtml(parts, title) {
  const rows = parts.volumes.map(v=>`<li><a href="${escape(v.filename)}">Tomo ${v.number} de ${parts.volumes.length}</a><span>Páginas originales ${v.firstPage}-${v.lastPage} · ${v.pageCount} páginas</span></li>`).join('');
  const chapters = parts.outline.map(row=>{const v=parts.volumes[Math.floor(row.target/REPORT_VOLUME_PAGES)];return `<li><a href="${escape(v.filename)}#page=${row.target%REPORT_VOLUME_PAGES+1}">${escape(row.title)}</a><span>Tomo ${v.number} · página original ${row.target+1}</span></li>`;}).join('');
  return `<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(title)}</title><style>body{font:16px/1.6 system-ui;margin:40px auto;padding:0 24px;max-width:840px;color:#193758}header{border-bottom:4px solid #168780}li{padding:12px 0;border-bottom:1px solid #d5e0e7}a{color:#124f75;font-weight:650}span{display:block;font-size:14px;color:#586b78}</style><header><strong>VALLNEWS</strong><h1>${escape(title)}</h1></header><p>Edición completa en tomos de hasta 25 páginas. Todas las páginas originales están incluidas, con sus gráficas, tablas, datos, fechas y fuentes. Extrae los archivos en la misma carpeta para navegar entre tomos.</p><p>La numeración impresa corresponde al informe completo (${parts.totalPages} páginas); el visor de cada tomo utiliza su numeración local.</p><ol>${rows}</ol><h2>Índice por capítulos</h2><ol>${chapters}</ol></html>`;
}

async function reportPdfVolumeArchive(buffer, options) {
  const parts = await splitReportPdf(buffer, options);
  if (parts.volumes.length === 1) return { buffer, filename:options.filename, mime:'application/pdf', parts };
  const zip = new JSZip();
  for (const volume of parts.volumes) zip.file(volume.filename, volume.buffer);
  zip.file('ABRIR-INDICE.html', volumeIndexHtml(parts, options.title || 'Panorama general VALLNews'));
  zip.file('manifest.json', JSON.stringify({ totalPages:parts.totalPages, maxPages:parts.maxPages, originalSha256:parts.originalSha256, volumes:parts.volumes.map(({buffer:_,...volume})=>volume) }, null, 2));
  return { buffer:await zip.generateAsync({ type:'nodebuffer', compression:'DEFLATE', compressionOptions:{level:6} }), filename:reportVolumeArchiveName(options.filename), mime:'application/zip', parts };
}

async function reportPdfAttachments(buffer, { report, filename } = {}) {
  if(report && isExecutivePanorama(report)){
    const document=await PDFDocument.load(buffer,{updateMetadata:false});
    if(document.getPageCount()>PANORAMA_PDF_MAX_PAGES)throw Object.assign(Error('El panorama ejecutivo supera el límite de 30 páginas.'),{code:'REPORT_PANORAMA_PAGE_LIMIT',status:422});
    return [{filename,content:buffer,contentType:'application/pdf'}];
  }
  if (!report || !isPanorama(report)) return [{ filename, content:buffer, contentType:'application/pdf' }];
  const parts = await splitReportPdf(buffer, { filename });
  return parts.volumes.map(v=>({ filename:v.filename, content:v.buffer, contentType:'application/pdf', volume:{number:v.number,total:parts.volumes.length,firstPage:v.firstPage,lastPage:v.lastPage,totalPages:parts.totalPages} }));
}
module.exports = { splitReportPdf, reportPdfVolumeArchive, reportPdfAttachments };
