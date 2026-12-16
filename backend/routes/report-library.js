'use strict';
const express=require('express');
const {verifyToken}=require('./auth');
const {annualLibrary}=require('../services/annual-report-library');
const catalog=require('../../shared/report-library.json');
const {z,validateRequest}=require('../lib/validate-request');

const annualReportsQuerySchema=z.object({
    year:z.string().regex(/^202[2-5]$/),
}).passthrough();

const router=express.Router();
router.get('/report-library',verifyToken,(req,res)=>res.json({success:true,years:catalog.years,reports:catalog.reports,total:catalog.years.length*Object.values(catalog.reports).reduce((sum,reports)=>sum+Object.keys(reports).length,0)}));
router.get('/annual-reports',verifyToken,validateRequest({query:annualReportsQuerySchema,queryError:'Selecciona 2022, 2023, 2024 o 2025.'}),async(req,res)=>{
    const year=Number(req.validated.query.year);
    try {const library=await annualLibrary.get();res.json({success:true,year,data:library.years[year],generatedAt:library.generatedAt});}
    catch {res.status(503).json({success:false,error:'No se pudo preparar la librería histórica. Puedes volver a intentarlo.'});}
});
module.exports=router;
