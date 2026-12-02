import {useCallback,useEffect,useRef,useState} from 'react';
import {Link,useSearchParams} from 'react-router-dom';
import {apiGet,apiPost} from '../api/client.js';
import catalog from '../../../shared/billing-plans.json';
import './AccountBilling.css';

const money=amount=>new Intl.NumberFormat('es-MX',{style:'currency',currency:'MXN',maximumFractionDigits:0}).format(amount/100);
const statusLabel={succeeded:'Aprobado · simulación',declined:'Rechazado · simulación',requires_action:'Requiere autenticación · simulación'};
const brandLabel={visa:'Visa',mastercard:'Mastercard',amex:'American Express'};
function unwrap(result){if(!result.ok||result.data?.success!==true)throw Error(result.data?.error||'No se pudo completar la operación.');return result.data;}

export default function AccountBilling({view,accountEmail}){
 const [params]=useSearchParams(),[data,setData]=useState(null),[loading,setLoading]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const [card,setCard]=useState('visa'),[consent,setConsent]=useState(false),[method,setMethod]=useState(''),[plan,setPlan]=useState(catalog.plans.some(p=>p.id===params.get('plan'))?params.get('plan'):'standard');
 const epoch=useRef(0),attempt=useRef(null),returnRequest=useRef(null);
 const headers={'X-VALL-Account':accountEmail||''};
 const load=useCallback(async()=>{
  if(!accountEmail)return;const ticket=epoch.current;setLoading(true);setError('');
  try{const result=unwrap(await apiGet('/api/billing',{cache:'no-store',headers:{'X-VALL-Account':accountEmail}}));if(ticket!==epoch.current)return;
   if(result.accountEmail?.toLowerCase()!==accountEmail.toLowerCase())throw Error('La sesión cambió. Recarga tu cuenta para continuar.');
   setData(result);setMethod(previous=>result.methods.some(m=>m.id===previous)?previous:result.methods[0]?.id||'');
  }catch(e){if(ticket===epoch.current){setData(null);setError(e.message);}}finally{if(ticket===epoch.current)setLoading(false);}
 },[accountEmail]);
 useEffect(()=>{const ticket=++epoch.current;setData(null);setMethod('');setConsent(false);setNotice('');setError('');setBusy(false);attempt.current=null;return()=>{epoch.current=ticket+1;};},[accountEmail]);
 useEffect(()=>{if(view==='pagos')void load();},[view,load]);
 useEffect(()=>{const selected=params.get('plan');if(catalog.plans.some(p=>p.id===selected)){setPlan(selected);attempt.current=null;}},[params]);
 const sessionId=params.get('session_id'),returned=params.get('billing_return');
 useEffect(()=>{
  if(view!=='pagos'||returned!=='success'||!/^cs_test_[A-Za-z0-9]+$/.test(sessionId||'')||!accountEmail)return;
  let active=true;const key=accountEmail+'|'+sessionId;setBusy(true);
  if(returnRequest.current?.key!==key)returnRequest.current={key,promise:apiPost('/api/billing/stripe/complete',{sessionId},{headers:{'X-VALL-Account':accountEmail},timeoutMs:45000}).then(unwrap)};
  returnRequest.current.promise.then(()=>{if(active){setNotice('Método de pruebas verificado y guardado.');void load();}}).catch(e=>{if(active)setError(e.message);}).finally(()=>{if(active)setBusy(false);});
  return()=>{active=false;};
 },[sessionId,returned,accountEmail,view,load]);
 async function action(work,message){const ticket=epoch.current;setBusy(true);setError('');setNotice('');try{await work();if(ticket!==epoch.current)return;setNotice(message);await load();}catch(e){if(ticket===epoch.current)setError(e.message);}finally{if(ticket===epoch.current)setBusy(false);}}
 async function saveDemo(event){event.preventDefault();await action(async()=>{unwrap(await apiPost('/api/billing/demo-methods',{card,consent},{headers}));setConsent(false);},'Tarjeta ficticia guardada para tus pruebas.');}
 async function simulate(event){event.preventDefault();const key=plan+'|'+method;if(attempt.current?.key!==key)attempt.current={key,id:crypto.randomUUID()};await action(async()=>{const result=unwrap(await apiPost('/api/billing/simulate',{planId:plan,methodId:method,idempotencyKey:attempt.current.id},{headers}));setNotice(statusLabel[result.simulation.status]);attempt.current=null;},'Simulación registrada. Consulta el resultado en el historial.');}
 async function setupStripe(){const ticket=epoch.current;await action(async()=>{const result=unwrap(await apiPost('/api/billing/stripe/setup',{consent},{headers,timeoutMs:45000}));if(ticket!==epoch.current)return;const url=new URL(result.url);if(url.protocol!=='https:'||url.hostname!=='checkout.stripe.com')throw Error('El destino del proveedor no es válido.');window.location.assign(url.href);},'Abriendo la página segura de pruebas de Stripe…');}
 if(view==='planes')return <div className="ac-billing">
  <div className="ac-plan-intro"><i className="fa-solid fa-layer-group" aria-hidden="true"/><p>Elige tu referencia mensual y prueba el recorrido de pago. La simulación no activa una suscripción ni genera cargos.</p></div>
  <div className="ac-plans">{catalog.plans.map((item,index)=><section key={item.id} className={'ac-plan'+(index?' ac-plan--plus':'')}>
   <div className="ac-plan-top"><span className="ac-icon"><i className={'fa-solid '+(index?'fa-star':'fa-chart-line')} aria-hidden="true"/></span><span className="ac-badge">Mensual</span></div>
   <span className="ac-eyebrow">VALLNEWS</span><h3>{item.name}</h3><p>{index?'Una perspectiva más amplia para tu operación.':'Una base para comprender tus mercados.'}</p>
   <div className="ac-plan-price">{money(item.amount)}<small>MXN / mes</small></div>
   <p className="ac-copy">La prueba no modifica tu acceso actual. Los beneficios de cada plan se definirán antes de habilitar la contratación.</p>
   <Link className={'ac-btn'+(index?'':' ac-btn-secondary')} to={'/configuracion?seccion=pagos&plan='+item.id}>Probar plan {item.name}<i className="fa-solid fa-arrow-right" aria-hidden="true"/></Link>
  </section>)}</div>
 </div>;
 return <div className="ac-billing">
  <div className="ac-billing-banner"><i className="fa-solid fa-flask" aria-hidden="true"/><div><strong>Simulación de pagos</strong><p>Solo tarjetas ficticias. No se mueve dinero y tu acceso actual no cambia.</p></div><span className="ac-badge">Sin cargos</span></div>
  {error&&<div className="ac-billing-message is-error" role="alert">{error}<button className="ac-btn ac-btn-secondary" onClick={()=>void load()} disabled={busy||loading}>Reintentar</button></div>}
  {notice&&<p className="ac-billing-message" role="status">{notice}</p>}
  {returned==='cancel'&&<p className="ac-copy" role="status">Regresaste de Stripe sin confirmar un nuevo método.</p>}
  {loading&&!data&&<p className="ac-copy" role="status">Consultando tus métodos de prueba…</p>}
  {data&&<>
   <div className="ac-billing-grid">
    <section className="ac-panel"><div className="ac-billing-heading"><span className="ac-icon"><i className="fa-solid fa-credit-card" aria-hidden="true"/></span><div><h3>Mis tarjetas de prueba</h3><p>Visibles únicamente en tu cuenta.</p></div></div>
     {data.methods.length?<ul className="ac-billing-methods">{data.methods.map(item=><li key={item.id}>
      <span className="ac-billing-card-mark">{brandLabel[item.brand]||item.brand}</span><div><strong>•••• {item.last4}</strong><small>Vence {String(item.expMonth).padStart(2,'0')}/{item.expYear} · {item.provider==='demo'?'Ficticia':'Stripe · pruebas'}</small></div>
      <button type="button" className="ac-billing-remove" aria-label={`Eliminar ${brandLabel[item.brand]||item.brand} terminada en ${item.last4}`} disabled={busy} onClick={()=>void action(async()=>unwrap(await apiPost('/api/billing/remove-method',{id:item.id},{headers})),'Método de prueba eliminado.')}>Eliminar</button>
     </li>)}</ul>:<p className="ac-billing-empty-copy">Aún no tienes métodos guardados. Agrega una tarjeta ficticia para empezar.</p>}
     <form onSubmit={saveDemo}><label className="ac-field">Tarjeta ficticia<select value={card} onChange={e=>setCard(e.target.value)} disabled={busy}>{data.demoCards.map(item=><option key={item.id} value={item.id}>{item.label} · •••• {item.last4}</option>)}</select></label>
      <label className="ac-billing-consent"><input type="checkbox" checked={consent} onChange={e=>setConsent(e.target.checked)} disabled={busy}/>Acepto guardar este método de prueba para simular pagos. No autorizo cargos reales.</label>
      <button type="submit" className="ac-btn" disabled={!consent||busy||data.methods.length>=8}>{busy?'Procesando…':'Guardar tarjeta ficticia'}</button>
     </form>
    </section>
    <section className="ac-panel"><div className="ac-billing-heading"><span className="ac-icon"><i className="fa-solid fa-receipt" aria-hidden="true"/></span><div><h3>Probar un pago</h3><p>El importe corresponde al plan seleccionado.</p></div></div>
     <form onSubmit={simulate}><label className="ac-field">Plan<select value={plan} onChange={e=>{setPlan(e.target.value);attempt.current=null;}} disabled={busy}>{catalog.plans.map(item=><option key={item.id} value={item.id}>{item.name} · {money(item.amount)} MXN / mes</option>)}</select></label>
      <label className="ac-field">Método de prueba<select value={method} onChange={e=>{setMethod(e.target.value);attempt.current=null;}} disabled={busy||!data.methods.length}>{!data.methods.length&&<option value="">Agrega una tarjeta ficticia</option>}{data.methods.map(item=><option key={item.id} value={item.id}>{brandLabel[item.brand]||item.brand} · •••• {item.last4}</option>)}</select></label>
      <div className="ac-billing-total"><span>Total de prueba</span><strong>{money(catalog.plans.find(p=>p.id===plan)?.amount||0)} <small>MXN</small></strong><p>Periodicidad del plan: mensual. Este intento no crea una renovación.</p></div>
      <button type="submit" className="ac-btn" disabled={!method||busy}>{busy?'Procesando…':'Simular pago'}</button>
     </form>
    </section>
   </div>
   <section className="ac-panel"><div className="ac-billing-heading"><span className="ac-icon"><i className="fa-solid fa-clock-rotate-left" aria-hidden="true"/></span><div><h3>Historial de simulaciones</h3><p>Estos registros son de prueba; no son facturas ni comprobantes bancarios.</p></div></div>
    {data.history.length?<div className="ac-billing-table-wrap"><table className="ac-billing-table"><thead><tr><th>Fecha</th><th>Plan</th><th>Método</th><th>Importe</th><th>Resultado</th></tr></thead><tbody>{data.history.map(item=><tr key={item.id}><td>{new Date(item.createdAt).toLocaleString('es-MX',{dateStyle:'short',timeStyle:'short'})}</td><td>{catalog.plans.find(p=>p.id===item.planId)?.name}</td><td>{brandLabel[item.brand]||item.brand} •••• {item.last4}</td><td>{money(item.amount)} MXN</td><td><span className={'ac-billing-status is-'+item.status}>{statusLabel[item.status]}</span></td></tr>)}</tbody></table></div>:<p className="ac-billing-empty-copy">Tu primer intento aparecerá aquí.</p>}
   </section>
   <section className="ac-panel ac-billing-security"><i className="fa-solid fa-shield-halved" aria-hidden="true"/><div><h3>Registro seguro con Stripe</h3><p>El registro con Stripe está preparado para tarjetas de prueba. Cuando se configure, se introducirán en su página segura; VALLNews conservará solo la referencia, marca, vencimiento y últimos cuatro dígitos.</p>
    <p>{data.stripeTestReady?'Usa únicamente tarjetas de prueba de Stripe.':'Pendiente: configurar la cuenta y clave de pruebas de Stripe en el servidor.'}</p>
    <button type="button" className="ac-btn ac-btn-secondary" disabled={!data.stripeTestReady||!consent||busy} onClick={()=>void setupStripe()}>Registrar tarjeta en Stripe · pruebas</button>
    {!consent&&data.stripeTestReady&&<small>Marca primero la autorización de guardado de prueba.</small>}
   </div></section>
   <p className="ac-billing-storage"><i className="fa-solid fa-lock" aria-hidden="true"/>{data.storage==='dokploy'?'Metadatos de prueba guardados en la base de Dokploy.':'Metadatos de prueba guardados en este entorno local.'} Nunca guardamos número completo ni código de seguridad.</p>
  </>}
 </div>;
}
