'use strict';
process.env.NODE_ENV='test';
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto'),express=require('express');
const {createBillingStore}=require('../backend/services/billing-store');
const {createBillingRouter}=require('../backend/routes/billing');
const {createBillingProvider}=require('../backend/services/billing-provider');
async function main(){
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'vall-billing-tests-')),store=createBillingStore({mode:'local',directory}),app=express();
 app.use('/api/billing',createBillingRouter({store,provider:createBillingProvider({env:{}}),authenticate:(req,res,next)=>{const owner=req.get('X-Test-Owner');if(!owner)return res.sendStatus(401);req.user={sub:owner,email:owner+'@example.invalid'};next();}}));
 const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
 const base='http://127.0.0.1:'+server.address().port+'/api/billing';
 async function request(route='',body,owner='billing-owner-a',extra={}){const r=await fetch(base+route,{method:body?'POST':'GET',headers:{...(owner?{'X-Test-Owner':owner}:{}),'Content-Type':'application/json',...extra},body:body?JSON.stringify(body):undefined});const raw=await r.text();return {status:r.status,headers:r.headers,data:JSON.parse(raw||'{}')};}
 try{
  const denied=await fetch(base);assert.equal(denied.status,401);
  const initial=await request();assert.equal(initial.status,200);assert.match(initial.headers.get('cache-control'),/private.*no-store/);assert.deepEqual(initial.data.methods,[]);assert.equal(initial.data.plans[0].amount,40000);assert.equal(initial.data.plans[1].amount,130000);assert.equal(initial.data.stripeTestReady,false);
  assert.equal((await request('/demo-methods',{card:'visa',consent:false})).status,400);
  const forbiddenNumber='4242'.repeat(4);
  assert.equal((await request('/demo-methods',{card:'visa',consent:true,cardNumber:forbiddenNumber,cvv:'123'})).status,400);
  assert.equal((await request('/demo-methods',{card:forbiddenNumber,consent:true})).status,400);
  for(const card of ['__proto__','constructor','toString'])assert.equal((await request('/demo-methods',{card,consent:true},'billing-prototype-owner')).status,400);
  assert.equal((await request('/demo-methods',{card:'visa',consent:true},'billing-owner-a',{Origin:'https://attacker.invalid'})).status,403);
  const added=await request('/demo-methods',{card:'visa',consent:true});assert.equal(added.status,201);const id=added.data.method.id;
  assert.equal((await request('/demo-methods',{card:'visa',consent:true})).data.method.id,id);
  const exposed=JSON.stringify((await request()).data);assert(!/provider_ref|owner_hash|stripe_customer|consent_version/.test(exposed));assert(!exposed.includes(forbiddenNumber));
  assert.deepEqual((await request('',undefined,'billing-owner-b')).data.methods,[]);
  assert.equal((await request('/simulate',{planId:'plus',methodId:id,idempotencyKey:crypto.randomUUID()},'billing-owner-b')).status,404);
  assert.equal((await request('/remove-method',{id},'billing-owner-b')).status,404);
  const key=crypto.randomUUID(),payload={planId:'plus',methodId:id,idempotencyKey:key};
  assert.equal((await request('/simulate',{...payload,amount:1})).status,400);
  const paid=await request('/simulate',payload);assert.equal(paid.status,200);assert.equal(paid.data.simulation.amount,130000);assert.equal(paid.data.simulation.status,'succeeded');assert.equal(paid.data.simulation.simulated,true);
  assert.equal((await request('/simulate',payload)).data.simulation.id,paid.data.simulation.id);
  assert.equal((await request('/simulate',{...payload,planId:'standard'})).status,409);
  for(const [card,status]of [['declined','declined'],['authentication','requires_action']]){const result=await request('/demo-methods',{card,consent:true});const simulation=await request('/simulate',{planId:'standard',methodId:result.data.method.id,idempotencyKey:crypto.randomUUID()});assert.equal(simulation.data.simulation.status,status);assert.equal(simulation.data.simulation.amount,40000);}
  assert.equal((await request()).data.history.length,3);
  const owner=crypto.createHash('sha256').update('vall-billing-v1:billing-owner-a').digest('hex');assert.equal((await createBillingStore({mode:'local',directory}).list('billing_simulations',owner)).length,3);
  assert.equal((await request('/stripe/setup',{consent:true})).status,503);assert.equal((await request('/stripe/complete',{sessionId:'cs_test_otherAccount'})).status,404);
  assert.equal((await request('/remove-method',{id})).status,200);assert.equal((await request()).data.methods.some(m=>m.id===id),false);assert.equal((await request()).data.history.length,3);
  assert(!(await fs.readFile(path.join(directory,'metadata.json'),'utf8')).includes(forbiddenNumber));
  let calls=0;
  const disabled=createBillingProvider({env:{STRIPE_SECRET_KEY:'sk_live_fixture'},get:async()=>{calls++;}});assert.equal(disabled.ready(),false);await assert.rejects(disabled.createCustomer(owner));assert.equal(calls,0);
  const provider=createBillingProvider({env:{STRIPE_SECRET_KEY:'sk_test_fixture'},get:async(url,opts)=>{calls++;assert(url.startsWith('https://api.stripe.com/v1/'));assert(!String(opts.body).includes(forbiddenNumber));return {ok:true,json:async()=>url.endsWith('/customers')?{id:'cus_fixture',livemode:false}:{url:'https://evil.invalid/checkout',livemode:false}};}});
  assert.equal(await provider.createCustomer(owner),'cus_fixture');await assert.rejects(provider.setup(owner,'cus_fixture'));
  const stolen=createBillingProvider({env:{STRIPE_SECRET_KEY:'sk_test_fixture'},get:async()=>({ok:true,json:async()=>({mode:'setup',status:'complete',livemode:false,customer:'cus_other',metadata:{vall_owner_hash:owner}})})});await assert.rejects(stolen.complete(owner,'cus_fixture','cs_test_fixture'));
  const session={mode:'setup',status:'complete',livemode:false,customer:'cus_fixture',metadata:{vall_owner_hash:owner},setup_intent:{status:'succeeded',customer:'cus_fixture',livemode:false,payment_method:{id:'pm_fixture',type:'card',customer:'cus_fixture',livemode:false,card:{brand:'visa',last4:'4242',exp_month:12,exp_year:2035,fingerprint:'never-expose'}}}};
  const verified=createBillingProvider({env:{STRIPE_SECRET_KEY:'sk_test_fixture'},get:async()=>({ok:true,json:async()=>session})});
  assert.deepEqual(await verified.complete(owner,'cus_fixture','cs_test_fixture'),{provider_ref:'pm_fixture',brand:'visa',last4:'4242',exp_month:12,exp_year:2035,scenario:'approved'});
  session.setup_intent.payment_method.livemode=true;await assert.rejects(verified.complete(owner,'cus_fixture','cs_test_fixture'));session.setup_intent.payment_method.livemode=false;
  session.metadata.vall_owner_hash='another-owner';await assert.rejects(verified.complete(owner,'cus_fixture','cs_test_fixture'));
  const upstream=createBillingProvider({env:{STRIPE_SECRET_KEY:'sk_test_fixture'},get:async()=>({ok:false,json:async()=>({error:{message:'PRIVATE UPSTREAM SECRET'}})})});await assert.rejects(upstream.createCustomer(owner),error=>!error.message.includes('SECRET'));
  console.log('Pagos: aislamiento entre cuentas, datos sensibles rechazados, consentimiento, precios del servidor, tres resultados, idempotencia, persistencia, eliminación, origen y proveedor de pruebas verificados; cero cargos.');
 }finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));const relative=path.relative(os.tmpdir(),directory);assert(relative&&!relative.startsWith('..')&&!path.isAbsolute(relative)&&path.basename(directory).startsWith('vall-billing-tests-'));await fs.rm(directory,{recursive:true,force:true});}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
