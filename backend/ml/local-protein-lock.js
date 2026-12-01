'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
function acquireLocalProteinLock(file){
 fs.mkdirSync(path.dirname(file),{recursive:true});
 if(fs.existsSync(file)){
  const previous=JSON.parse(fs.readFileSync(file,'utf8'));let alive=Number.isInteger(previous.pid)&&previous.pid>0;
  if(alive)try{process.kill(previous.pid,0);}catch(error){if(error.code==='ESRCH')alive=false;}
  if(alive)throw Object.assign(Error('Hay una operación local en curso.'),{code:'ML_LOCAL_BUSY'});
  fs.unlinkSync(file);
 }
 const id=crypto.randomUUID(),handle=fs.openSync(file,'wx',0o600);try{fs.writeFileSync(handle,JSON.stringify({id,pid:process.pid,startedAt:new Date().toISOString()}));}finally{fs.closeSync(handle);}
 return ()=>{try{if(JSON.parse(fs.readFileSync(file,'utf8')).id===id)fs.unlinkSync(file);}catch(error){if(error.code!=='ENOENT')throw error;}};
}
module.exports={acquireLocalProteinLock};
