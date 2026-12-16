'use strict';
const express=require('express');
const {verifyToken}=require('./auth');
const {reportHistory}=require('../services/report-history-store');
const collections=require('../../shared/report-collections.json');
const {z,validateRequest}=require('../lib/validate-request');

const reportHistoryQuerySchema=z.object({
    area:z.enum(['finance','markets','mexico']).optional(),
    key:z.string().max(80).optional(),
    date:z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(v=>Number.isFinite(Date.parse(v))&&new Date(v).toISOString().slice(0,10)===v).optional(),
    cursor:z.string().max(160).optional(),
    limit:z.string().max(16).optional(),
}).passthrough().refine(data=>!data.key||(data.area&&collections[data.area].reportKeys.includes(data.key)),{message:'Clave de informe inválida.'});

const reportHistoryIdParamsSchema=z.object({
    id:z.string().min(1).max(160),
});

function createReportHistoryRouter({store=reportHistory,authenticate=verifyToken}={}){
    let seeded;
    const router=express.Router();router.use('/report-history',authenticate,(req,res,next)=>{res.set('Cache-Control','private, no-store');next();});
    router.get('/report-history',validateRequest({query:reportHistoryQuerySchema,queryError:'Revisa la familia, el informe y la fecha.'}),async(req,res)=>{
        const {area,key,date,cursor,limit}=req.validated.query;
        try{
            if(store.seedCurrent)await (seeded ||= Promise.resolve().then(()=>store.seedCurrent()).catch(error=>{seeded=undefined;throw error;}));
            if((cursor || limit) && store.listPage){const page=await store.listPage({area,key,date,cursor,limit});return res.json({success:true,...page,accountEmail:req.user?.email});}
            res.json({success:true,data:await store.list({area,key,date}),accountEmail:req.user?.email});
        }catch(error){res.status(error.status===400 ? 400 : 503).json({success:false,error:error.status===400 ? error.message : 'No se pudo consultar el historial.'});}
    });
    router.get('/report-history/:id',validateRequest({params:reportHistoryIdParamsSchema}),async(req,res)=>{try{const item=await store.get(req.validated.params.id);if(!item)return res.status(404).json({success:false,error:'La edición no está disponible.'});res.json({success:true,data:item.report});}catch(error){res.status(error.status || 503).json({success:false,error:error.status===400?error.message:'No se pudo abrir la edición.'});}});
    return router;
}
module.exports={createReportHistoryRouter};
