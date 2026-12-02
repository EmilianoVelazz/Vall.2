'use strict';
/* global document, window */
process.env.NODE_ENV='test';
const express=require('express'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
const {chromium}=require('playwright');
const {createBillingStore}=require('../backend/services/billing-store');
const {createBillingRouter}=require('../backend/routes/billing');
async function main(){
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'vall-billing-ui-')),folder=path.resolve('output/billing-20261202');await fs.mkdir(folder,{recursive:true});
 let email='billing-ui@example.invalid',id='billing-ui-owner-a';const app=express(),store=createBillingStore({mode:'local',directory});
 app.use('/api/billing',createBillingRouter({store,authenticate:(req,res,next)=>{if(req.get('X-VALL-Account')!==email)return res.status(409).json({success:false,error:'La sesión cambió.'});req.user={sub:id,email};next();}}));
 app.use('/api',(req,res)=>{if(req.path==='/verify-token')return res.json({success:true,email});if(req.path==='/profile')return res.json({success:true,profile:{id,email,displayName:'Cuenta de prueba',role:'user',preferences:{}}});res.json({success:true,data:[],articles:[]});});
 app.use(express.static(path.resolve('dist')));app.use((req,res)=>res.sendFile(path.resolve('dist/index.html')));
 const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});let browser;
 try{
  browser=await chromium.launch({headless:true});const page=await browser.newPage({viewport:{width:1440,height:1080},reducedMotion:'reduce'}),errors=[];
  page.on('pageerror',e=>errors.push(e.message));page.setDefaultTimeout(20000);await page.route('**/*',route=>new URL(route.request().url()).hostname==='127.0.0.1'?route.continue():route.abort());
  const base='http://127.0.0.1:'+server.address().port;
  await page.goto(base+'/configuracion?seccion=planes');await page.getByRole('heading',{name:'Estándar',exact:true}).waitFor();assert((await page.locator('.ac-plans').innerText()).includes('$400'));assert((await page.locator('.ac-plans').innerText()).includes('$1,300'));
  await page.locator('.ac-plans').screenshot({path:path.join(folder,'plans-desktop.png')});
  await page.getByRole('link',{name:'Probar plan Plus'}).click();await page.getByRole('heading',{name:'Mis tarjetas de prueba'}).waitFor();
  const save=page.getByRole('button',{name:'Guardar tarjeta ficticia'});assert.equal(await save.isEnabled(),false);
  await page.getByLabel('Acepto guardar este método de prueba',{exact:false}).check();await save.click();await page.locator('.ac-billing-methods').getByText('•••• 4242',{exact:true}).waitFor();
  await page.getByRole('button',{name:'Simular pago',exact:true}).click();await page.getByRole('table').getByText('Aprobado · simulación',{exact:true}).waitFor();assert((await page.getByRole('table').innerText()).includes('$1,300'));
  await page.reload();await page.locator('.ac-billing-methods').getByText('•••• 4242',{exact:true}).waitFor();await page.getByRole('table').getByText('Aprobado · simulación',{exact:true}).waitFor();
  assert.equal(await page.locator('input[autocomplete="cc-number"],input[autocomplete="cc-csc"]').count(),0);
  assert.equal(await page.getByRole('button',{name:'Registrar tarjeta en Stripe · pruebas'}).isEnabled(),false);
  await page.locator('.ac-billing').screenshot({path:path.join(folder,'payments-desktop.png')});
  await page.setViewportSize({width:390,height:844});await page.locator('.ac-billing').screenshot({path:path.join(folder,'payments-mobile.png')});
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1));
  email='other-billing-ui@example.invalid';id='billing-ui-owner-b';await page.evaluate(()=>window.dispatchEvent(new Event('vn:session-refresh')));
  await page.getByText('Aún no tienes métodos guardados.',{exact:false}).waitFor();assert.equal(await page.locator('.ac-billing-methods').count(),0);assert.equal(await page.getByRole('table').count(),0);assert.deepEqual(errors,[]);
  const report={passed:true,desktop:true,mobile:true,prices:true,consent:true,saveAndReload:true,simulatedPayment:true,accountIsolation:true,noSensitiveCardInputs:true,realPayments:false,browserErrors:errors};await fs.writeFile(path.join(folder,'ui-verification.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report));
 }finally{await browser?.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));const relative=path.relative(os.tmpdir(),directory);assert(relative&&!relative.startsWith('..')&&!path.isAbsolute(relative)&&path.basename(directory).startsWith('vall-billing-ui-'));await fs.rm(directory,{recursive:true,force:true});}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
