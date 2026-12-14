'use strict';
const fs=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto');
const {createClient}=require('@supabase/supabase-js');
const lockfile=require('proper-lockfile');
const {atomicFileReplace}=require('../lib/atomic-file-replace');
const {CACHE_DIR}=require('../lib/config');
const TABLES=new Set(['billing_accounts','billing_payment_methods','billing_simulations']);
const unavailable=()=>Object.assign(Error('El almacenamiento de pagos no está disponible. Revisa su configuración y migración.'),{status:503,code:'BILLING_STORAGE_UNAVAILABLE'});
function createBillingStore({mode=process.env.BILLING_STORE||(process.env.NODE_ENV==='production'||process.env.VERCEL?'database':'local'),directory=path.join(CACHE_DIR,'billing-demo'),client=null}={}){
 let remote=client;
 if(!['database','local'].includes(mode)||mode==='local'&&(process.env.NODE_ENV==='production'||process.env.VERCEL))throw unavailable();
 const localFile=path.join(directory,'metadata.json');
 async function local(work,write=false){
  await fs.mkdir(directory,{recursive:true,mode:0o700});
  const release=await lockfile.lock(directory,{realpath:false,retries:{retries:8,minTimeout:20,maxTimeout:150},stale:10000});
  try{
   let rows={};try{rows=JSON.parse(await fs.readFile(localFile,'utf8'));}catch(error){if(error.code!=='ENOENT')throw unavailable();}
   const result=await work(rows);if(!write)return result;const tmp=localFile+'.'+crypto.randomUUID()+'.tmp';
   try{await fs.writeFile(tmp,JSON.stringify(rows),{mode:0o600});await atomicFileReplace(tmp,localFile);}finally{try{await fs.unlink(tmp);}catch{/* ignore */}}return result;
  }finally{await release();}
 }
 function db(){
  if(!remote){const url=process.env.SUPABASE_URL,key=process.env.SUPABASE_SERVICE_ROLE_KEY;if(!url||!key)throw unavailable();
   require('../lib/tls-trust').configureSystemTrust();remote=createClient(url,key,{auth:{persistSession:false,autoRefreshToken:false}});
  }return remote;
 }
 async function run(query){const {data,error}=await query.abortSignal(AbortSignal.timeout(7000));if(error){if(error.code==='23505')throw Object.assign(unavailable(),{code:'BILLING_CONFLICT',status:409});throw unavailable();}return data;}
 function validate(table,owner){if(!TABLES.has(table)||!/^[a-f0-9]{64}$/.test(owner))throw unavailable();}
 async function list(table,owner,filters={}){
  validate(table,owner);
  if(mode==='local')return local(rows=>(rows[table]||[]).filter(r=>r.owner_hash===owner&&Object.entries(filters).every(([k,v])=>r[k]===v)).sort((a,b)=>b.created_at.localeCompare(a.created_at)).slice(0,100));
  let query=db().from(table).select('*').eq('owner_hash',owner);for(const [k,v]of Object.entries(filters))query=query.eq(k,v);
  return run(query.order('created_at',{ascending:false}).limit(100));
 }
 async function insert(table,owner,row){
  validate(table,owner);const value={...row,owner_hash:owner,created_at:new Date().toISOString()};
  if(mode==='local')return local(rows=>{
   const all=rows[table]||[];
   if(all.some(r=>r.owner_hash===owner&&(table==='billing_accounts'||table==='billing_payment_methods'&&r.provider_ref===row.provider_ref||table==='billing_simulations'&&r.idempotency_key===row.idempotency_key)))throw Object.assign(unavailable(),{status:409,code:'BILLING_CONFLICT'});
   rows[table]=[value,...all].filter((r,i,arr)=>r.owner_hash!==owner||arr.slice(0,i).filter(x=>x.owner_hash===owner).length<100);return value;
  },true);
  return (await run(db().from(table).insert(value).select('*')))[0];
 }
 async function remove(owner,id){
  validate('billing_payment_methods',owner);
  if(mode==='local')return local(rows=>{rows.billing_payment_methods=(rows.billing_payment_methods||[]).filter(r=>r.owner_hash!==owner||r.id!==id);},true);
  await run(db().from('billing_payment_methods').delete().eq('owner_hash',owner).eq('id',id));
 }
 return {mode,list,insert,remove};
}
module.exports={createBillingStore};
