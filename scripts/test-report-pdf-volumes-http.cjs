'use strict';
process.env.NODE_ENV='test';process.env.VERCEL='1';process.env.JWT_SECRET='pdf-volumes-http-fixture-not-production-32-bytes';process.env.VALL_REPORT_EMAIL_AUTOMATION_ENABLED='false';
for(const key of ['SUPABASE_URL','VITE_SUPABASE_URL','SUPABASE_SERVICE_ROLE_KEY','SUPABASE_DATABASE_URL','SUPABASE_PASSWORD','GEMINI_API_KEY','GMAIL_USER','GMAIL_PASS','RESEND_API_KEY','USER_PASSWORD','VALL_AUTH_PASSWORD'])process.env[key]='';
const assert=require('node:assert/strict'),express=require('express'),jwt=require('jsonwebtoken'),{PDFDocument}=require('pdf-lib');
const users=[{id:'volumes-a',email:'volumes-a@example.invalid',role:'user',active:true,credentialVersion:0},{id:'volumes-b',email:'volumes-b@example.invalid',role:'user',active:true,credentialVersion:0}];
require('../backend/services/user-profile-store').findById=async id=>users.find(item=>item.id===id)||null;
const {reportLabels}=require('../backend/lib/report-language');
const localize=async input=>({...input,...reportLabels(input.language),source:value=>value,translateText:value=>value});
require('../backend/services/report-translation').reportTranslator.localize=localize;
let renders=0;const documents=new Map();
const render=async(_title,report)=>{renders++;return documents.get(report.title==='Corto' ? 17 : 26);};
require('../backend/lib/report-executive-pdf').makeExecutivePdf=render;
const router=require('../backend/routes/export'),{createReportBundleSender}=require('../backend/services/report-email-bundle'),{requestReportFile}=require('../frontend/src/lib/reportPdf.js');
const cut='2026-12-04T15:00:00Z',panorama={key:'overview',collection:'markets',title:'Panorama completo',generatedAt:cut,panoramaParts:[{key:'grains',collection:'markets',title:'Granos',generatedAt:cut,summary:'Datos sintéticos, sin conexión a proveedores.'}]};
async function main(){
 for(const count of [17,26]){const doc=await PDFDocument.create();for(let n=0;n<count;n++)doc.addPage().drawText('SIMULACION '+(n+1));documents.set(count,Buffer.from(await doc.save()));}
 const app=express();app.use('/api',router);
 const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));}),base='http://127.0.0.1:'+server.address().port;
 const token=user=>jwt.sign({sub:user.id,email:user.email,role:user.role,credentialVersion:0},process.env.JWT_SECRET,{expiresIn:'5m'});
 const request=async(extra={},user=users[0],credential=token(user))=>fetch(base+'/api/report-export',{method:'POST',headers:{Authorization:'Bearer '+credential,'Content-Type':'application/json'},body:JSON.stringify({title:panorama.title,executiveReport:panorama,format:'pdf-volumes',response:'file',expectedOwner:users[0].email,...extra})});
 try{
  const response=await request();assert.equal(response.status,200);assert.match(response.headers.get('content-type'),/^application\/pdf/);assert.match(response.headers.get('content-disposition'),/\.pdf/);assert.match(response.headers.get('cache-control'),/private, no-store/);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()),documents.get(26),'Un cliente anterior que pide tomos recibe el PDF ejecutivo único.');
  const full=await request({format:'pdf'});assert.equal(full.status,200);assert.match(full.headers.get('content-type'),/^application\/pdf/);assert.deepEqual(Buffer.from(await full.arrayBuffer()),documents.get(26));assert.equal(renders,1,'El ZIP reutiliza el PDF privado completo; no sustituye su caché.');
  const result=await requestReportFile(panorama,panorama.title,'','pdf-volumes',(url,options)=>fetch(base+url,{...options,headers:{...options.headers,Authorization:'Bearer '+token(users[0])}}),{language:'es',expectedOwner:users[0].email});assert.match(result.downloadName,/\.pdf$/);assert.deepEqual(Buffer.from(await result.arrayBuffer()),documents.get(26));
  const short=await request({title:'Corto',executiveReport:{...panorama,title:'Corto'}});assert.equal(short.status,200);assert.match(short.headers.get('content-type'),/^application\/pdf/);assert.deepEqual(Buffer.from(await short.arrayBuffer()),documents.get(17));
  const rejected=await request({},users[0],'invalid');assert.equal(rejected.status,401);await rejected.arrayBuffer();
  const other=await request({},users[1]);assert.equal(other.status,409);await other.arrayBuffer();
  const specialized=await request({executiveReport:{...panorama,key:'fx',panoramaParts:undefined}});assert.equal(specialized.status,400);await specialized.arrayBuffer();
  let sends=0;const messages=[];
  const sender=createReportBundleSender({render,localize,assets:()=>[],sender:()=>users[0].email,transport:()=>({sendMail:async mail=>{sends++;messages.push(mail);return {accepted:[mail.to],messageId:'fixture-only'};},close(){}})});
  const prepared=await sender.prepare({recipient:users[0].email,owner:users[0].email,reports:[{area:'markets',executive:panorama}]});assert.equal(sends,0);assert.equal(prepared.sourceReportCount,1);assert.equal(prepared.mail.attachments.length,1);assert(!prepared.mail.text.includes('tomos de hasta 25 páginas'));assert(!prepared.mail.html.includes('tomos de hasta 25 páginas'));
  assert.deepEqual(prepared.mail.attachments[0].content,documents.get(26));
  const receipt=await sender.sendPrepared(prepared);assert.equal(sends,1);assert.equal(receipt.reportCount,1);assert.equal(receipt.attachmentNames.length,1);assert.equal(messages[0].cc,undefined);assert.equal(messages[0].bcc,undefined);
  console.log('Mercados HTTP/cliente/correo: un mismo PDF ejecutivo de 26 páginas, caché privado, nombre/MIME y correo único simulado; permisos y PDF corto verificados. Ningún correo real.');
 }finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
