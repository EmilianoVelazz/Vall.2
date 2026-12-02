'use strict';
const providerError=()=>Object.assign(Error('No se pudo completar la operación con el proveedor de pruebas. Intenta nuevamente.'),{status:503,code:'BILLING_PROVIDER_UNAVAILABLE'});
function createBillingProvider({env=process.env,get=fetch}={}){
 const ready=()=>/^sk_test_[A-Za-z0-9]+$/.test(env.STRIPE_SECRET_KEY||'');
 async function request(route,{method='GET',body,idempotencyKey}={}){
  if(!ready())throw Object.assign(Error('Configura una clave de pruebas de Stripe en el servidor para registrar tarjetas con el proveedor.'),{status:503,code:'BILLING_PROVIDER_NOT_CONFIGURED'});
  const response=await get('https://api.stripe.com/v1/'+route,{method,headers:{Authorization:'Bearer '+env.STRIPE_SECRET_KEY,...(body?{'Content-Type':'application/x-www-form-urlencoded'}:{}),...(idempotencyKey?{'Idempotency-Key':idempotencyKey}:{})},body:body?new URLSearchParams(body).toString():undefined,signal:AbortSignal.timeout(12000)});
  const data=await response.json().catch(()=>null);if(!response.ok||!data||data.livemode===true)throw providerError();return data;
 }
 function origin(){const url=new URL(env.BILLING_PUBLIC_ORIGIN||(env.NODE_ENV==='production'?'https://vallnews.com':'http://localhost:5273'));if(url.username||url.password||url.protocol!=='https:'&&!(env.NODE_ENV!=='production'&&url.protocol==='http:'&&['localhost','127.0.0.1'].includes(url.hostname)))throw providerError();return url.origin;}
 return {
  ready,
  async createCustomer(owner){const data=await request('customers',{method:'POST',body:{'metadata[vall_owner_hash]':owner},idempotencyKey:'vall_billing_customer_v1_'+owner});if(!/^cus_[A-Za-z0-9]+$/.test(data.id))throw providerError();return data.id;},
  async setup(owner,customer){
   const base=origin()+'/configuracion?seccion=pagos';
   const session=await request('checkout/sessions',{method:'POST',body:{mode:'setup',customer,'payment_method_types[0]':'card',currency:'mxn',success_url:base+'&billing_return=success&session_id={CHECKOUT_SESSION_ID}',cancel_url:base+'&billing_return=cancel','metadata[vall_owner_hash]':owner}});
   let url;try{url=new URL(session.url);}catch{throw providerError();}if(url.protocol!=='https:'||url.hostname!=='checkout.stripe.com'||url.username||url.password)throw providerError();return url.href;
  },
  async complete(owner,customer,sessionId){
   if(!/^cs_test_[A-Za-z0-9]+$/.test(sessionId))throw Object.assign(Error('La sesión de pruebas no es válida.'),{status:400});
   const session=await request('checkout/sessions/'+sessionId+'?expand%5B%5D=setup_intent.payment_method');
   const intent=session.setup_intent,pm=intent?.payment_method,card=pm?.card;
   if(session.livemode!==false||session.mode!=='setup'||session.status!=='complete'||session.customer!==customer||session.metadata?.vall_owner_hash!==owner||intent?.status!=='succeeded'||intent.customer!==customer||intent.livemode!==false||pm?.customer!==customer||pm?.livemode!==false||pm?.type!=='card'||!/^pm_[A-Za-z0-9]+$/.test(pm.id)||!card||!/^\d{4}$/.test(card.last4)||!['visa','mastercard','amex','discover','diners','jcb','unionpay','unknown'].includes(card.brand)||!Number.isInteger(card.exp_month)||card.exp_month<1||card.exp_month>12||!Number.isInteger(card.exp_year)||card.exp_year<new Date().getUTCFullYear())throw providerError();
   return {provider_ref:pm.id,brand:card.brand,last4:card.last4,exp_month:card.exp_month,exp_year:card.exp_year,scenario:'approved'};
  },
  async detach(customer,id){if(!/^pm_[A-Za-z0-9]+$/.test(id))throw providerError();const pm=await request('payment_methods/'+id);if(pm.customer!==customer||pm.livemode!==false)throw providerError();await request('payment_methods/'+id+'/detach',{method:'POST',body:{}});},
 };
}
module.exports={createBillingProvider};
