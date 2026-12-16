'use strict';
const express=require('express'),crypto=require('node:crypto'),rateLimit=require('express-rate-limit');
const {verifyToken}=require('./auth');
const {createBillingStore}=require('../services/billing-store');
const {createBillingProvider}=require('../services/billing-provider');
const catalog=require('../../shared/billing-plans.json');
const {mutationOriginGuard,originPolicy}=require('../lib/request-security');
const {z,validateRequest}=require('../lib/validate-request');
const ID=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const DEMO_CARDS={visa:{brand:'visa',last4:'4242',scenario:'approved',label:'Visa · crédito · aprobada'},mastercard:{brand:'mastercard',last4:'4444',scenario:'approved',label:'Mastercard · débito · aprobada'},declined:{brand:'visa',last4:'0002',scenario:'declined',label:'Visa · pago rechazado'},authentication:{brand:'visa',last4:'3155',scenario:'requires_action',label:'Visa · requiere autenticación'}};
const DEMO_CARD_IDS=Object.keys(DEMO_CARDS);
const PLAN_IDS=catalog.plans.map(p=>p.id);
const demoMethodBodySchema=z.strictObject({card:z.enum(DEMO_CARD_IDS),consent:z.literal(true)});
const simulateBodySchema=z.strictObject({planId:z.enum(PLAN_IDS),methodId:z.string().regex(ID),idempotencyKey:z.string().regex(ID)});
const removeMethodBodySchema=z.strictObject({id:z.string().regex(ID)});
const stripeSetupBodySchema=z.strictObject({consent:z.literal(true)});
const stripeCompleteBodySchema=z.strictObject({sessionId:z.string().regex(/^cs_test_[A-Za-z0-9]+$/)});
function fail(message,status=400){return Object.assign(Error(message),{status});}
const safeMethod=r=>({id:r.id,provider:r.provider,brand:r.brand,last4:r.last4,expMonth:r.exp_month,expYear:r.exp_year,createdAt:r.created_at,scenario:r.scenario});
const safeSimulation=r=>({id:r.id,planId:r.plan_id,amount:r.amount,currency:r.currency,status:r.status,brand:r.brand,last4:r.last4,createdAt:r.created_at,simulated:true});
function createBillingRouter({authenticate=verifyToken,store=createBillingStore(),provider=createBillingProvider()}={}){
 const router=express.Router();
 router.use(authenticate,(req,res,next)=>{res.set('Cache-Control','private, no-store');if(typeof req.user?.sub!=='string'||req.user.sub.length<8)return res.status(401).json({success:false,error:'Inicia sesión para consultar pagos.'});req.billingOwner=crypto.createHash('sha256').update('vall-billing-v1:'+req.user.sub).digest('hex');next();});
 router.use(mutationOriginGuard(originPolicy()));
 router.use(rateLimit({windowMs:60000,limit:30,keyGenerator:req=>req.billingOwner,standardHeaders:true,legacyHeaders:false}));
 router.use(express.json({limit:'2kb'}));
 const handle=fn=>async(req,res)=>{try{await fn(req,res);}catch(error){const status=[400,404,409].includes(error.status)?error.status:503;res.status(status).json({success:false,error:status===503?'El servicio de pagos de prueba no está disponible. Revisa la conexión y configuración del servidor.':error.message,code:status===503?'BILLING_UNAVAILABLE':undefined});}};
 async function customer(owner){let existing=(await store.list('billing_accounts',owner))[0];if(existing)return existing.stripe_customer_id;const id=await provider.createCustomer(owner);try{existing=await store.insert('billing_accounts',owner,{stripe_customer_id:id});}catch(error){if(error.code!=='BILLING_CONFLICT')throw error;existing=(await store.list('billing_accounts',owner))[0];}if(!existing)throw fail('No se pudo vincular la cuenta.',503);return existing.stripe_customer_id;}
 async function saveMethod(owner,value){const methods=await store.list('billing_payment_methods',owner);const prior=methods.find(m=>m.provider===value.provider&&m.provider_ref===value.provider_ref);if(prior)return prior;if(methods.length>=8)throw fail('Puedes guardar hasta ocho métodos de prueba.',409);try{return await store.insert('billing_payment_methods',owner,{id:crypto.randomUUID(),...value,consent_version:'save-method-test-v1'});}catch(error){if(error.code!=='BILLING_CONFLICT')throw error;const row=(await store.list('billing_payment_methods',owner)).find(m=>m.provider_ref===value.provider_ref&&m.provider===value.provider);if(!row)throw error;return row;}}
 router.get('/',handle(async(req,res)=>{
  const [methods,history]=await Promise.all([store.list('billing_payment_methods',req.billingOwner),store.list('billing_simulations',req.billingOwner)]);
  res.json({success:true,accountEmail:req.user.email,mode:'simulation',storage:store.mode==='database'?'dokploy':'local',currency:catalog.currency,interval:catalog.interval,plans:catalog.plans,demoCards:Object.entries(DEMO_CARDS).map(([id,c])=>({id,...c})),stripeTestReady:provider.ready(),methods:methods.map(safeMethod),history:history.slice(0,50).map(safeSimulation)});
 }));
 router.post('/demo-methods',validateRequest({body:demoMethodBodySchema,bodyError:'Selecciona una tarjeta ficticia, confirma el guardado de prueba y no envíes números de tarjeta ni códigos de seguridad.'}),handle(async(req,res)=>{const {card:cardKey}=req.validated.body;const card=DEMO_CARDS[cardKey];const saved=await saveMethod(req.billingOwner,{provider:'demo',provider_ref:'demo_'+cardKey,brand:card.brand,last4:card.last4,scenario:card.scenario,exp_month:12,exp_year:Math.max(2035,new Date().getUTCFullYear()+2)});res.status(201).json({success:true,method:safeMethod(saved)});}));
 router.post('/simulate',validateRequest({body:simulateBodySchema,bodyError:'Selecciona un plan y método de prueba válidos sin campos adicionales.'}),handle(async(req,res)=>{
  const {planId,methodId,idempotencyKey}=req.validated.body,plan=catalog.plans.find(p=>p.id===planId);
  if(!plan)throw fail('Selecciona un plan y método de prueba válidos.');
  const digest=crypto.createHash('sha256').update(planId+'|'+methodId).digest('hex'),prior=(await store.list('billing_simulations',req.billingOwner,{idempotency_key:idempotencyKey}))[0];
  if(prior){if(prior.request_digest!==digest)throw fail('Este intento ya se utilizó para otra simulación.',409);return res.json({success:true,simulation:safeSimulation(prior)});}
  const method=(await store.list('billing_payment_methods',req.billingOwner,{id:methodId}))[0];if(!method)throw fail('El método no está disponible para tu cuenta.',404);
  const statuses={approved:'succeeded',declined:'declined',requires_action:'requires_action'},value={id:crypto.randomUUID(),plan_id:plan.id,amount:plan.amount,currency:catalog.currency,status:statuses[method.scenario],payment_method_id:method.id,brand:method.brand,last4:method.last4,idempotency_key:idempotencyKey,request_digest:digest,simulated:true};
  let saved;try{saved=await store.insert('billing_simulations',req.billingOwner,value);}catch(error){if(error.code!=='BILLING_CONFLICT')throw error;saved=(await store.list('billing_simulations',req.billingOwner,{idempotency_key:idempotencyKey}))[0];if(!saved||saved.request_digest!==digest)throw fail('El intento cambió durante la simulación.',409);}
  res.json({success:true,simulation:safeSimulation(saved)});
 }));
 router.post('/remove-method',validateRequest({body:removeMethodBodySchema,bodyError:'El método no es válido.'}),handle(async(req,res)=>{const {id}=req.validated.body;const row=(await store.list('billing_payment_methods',req.billingOwner,{id}))[0];if(!row)throw fail('El método no está disponible para tu cuenta.',404);if(row.provider==='stripe_test'){const account=(await store.list('billing_accounts',req.billingOwner))[0];if(!account)throw fail('No se pudo verificar el método.',503);await provider.detach(account.stripe_customer_id,row.provider_ref);}await store.remove(req.billingOwner,row.id);res.json({success:true});}));
 router.post('/stripe/setup',validateRequest({body:stripeSetupBodySchema,bodyError:'Confirma que deseas guardar el método de prueba en Stripe.'}),handle(async(req,res)=>{res.json({success:true,url:await provider.setup(req.billingOwner,await customer(req.billingOwner))});}));
 router.post('/stripe/complete',validateRequest({body:stripeCompleteBodySchema,bodyError:'La sesión de pruebas no es válida.'}),handle(async(req,res)=>{const {sessionId}=req.validated.body;const account=(await store.list('billing_accounts',req.billingOwner))[0];if(!account)throw fail('No existe una sesión de pruebas para tu cuenta.',404);const card=await provider.complete(req.billingOwner,account.stripe_customer_id,sessionId);const saved=await saveMethod(req.billingOwner,{provider:'stripe_test',...card});res.json({success:true,method:safeMethod(saved)});}));
 return router;
}
module.exports={createBillingRouter};
