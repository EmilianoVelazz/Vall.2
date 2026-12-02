'use strict';
const fs=require('node:fs'),path=require('node:path');
require('dotenv').config({path:path.resolve(__dirname,'../.env.local'),quiet:true});
require('dotenv').config({path:path.resolve(__dirname,'../backend/.env'),quiet:true});
require('../backend/lib/tls-trust').configureSystemTrust();
(async()=>{
 const db=await require('../backend/lib/database-connection').connectDatabase();
 if(!db)throw Object.assign(Error('Configura la conexión PostgreSQL de Dokploy en el entorno seguro del servidor para aplicar la migración.'),{code:'DB_NOT_CONFIGURED'});
 try{await db.query(fs.readFileSync(path.resolve(__dirname,'../backend/db/migrations/027_billing_simulation.sql'),'utf8'));console.log('Tablas privadas de simulación creadas; acceso anónimo cerrado.');}
 catch(error){await db.query('ROLLBACK').catch(()=>{});throw error;}finally{await db.end();}
})().catch(error=>{console.error('Migración de pagos no aplicada:',error.code||'DB_UNAVAILABLE');process.exitCode=1;});
