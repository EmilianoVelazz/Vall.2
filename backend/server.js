'use strict';
const fs   = require('fs');
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '.env'), quiet: true });
require('./lib/tls-trust').configureSystemTrust();

try {
    require('ssl-root-cas').inject();
    process.env._TLS_STRICT = '1';
    console.log('  [TLS] ssl-root-cas inyectado — verificación TLS completa.');
} catch {
    process.env._TLS_STRICT = '1';
    console.warn('  [TLS] ssl-root-cas no disponible; en Windows puede haber errores de CA intermedia.');
}

const express      = require('express');
const compression  = require('compression');
const cors         = require('cors');
const cookieParser = require('cookie-parser');
const rateLimit    = require('express-rate-limit');
const { originPolicy, securityHeaders, mutationOriginGuard, safeErrorHandler, hasBearerSecret } = require('./lib/request-security');
const { anonymousKey } = require('./lib/resource-limits');
const legacyRoutes = require('../shared/legacy-routes.json');
const {createSiteSeo}=require('./lib/site-seo');


// ── 4. Routers ────────────────────────────────────────────────────────────────
const  { router: authRouter, sessionClaims, isVerifiedAdmin } = require('./routes/auth');
const finanzasRouter                              = require('./routes/finanzas');
const { router: marketRouter, initCommodityWarmer, startMarketExecutiveReportsScheduler, refreshMarketExecutiveReports } = require('./routes/market');
const externalRouter                              = require('./routes/external');
const mercolleidaRouter                           = require('./routes/mercolleida');
const chatRouter                                  = require('./routes/chat');
const exportRouter                                = require('./routes/export');
const { router: attachmentsRouter }               = require('./routes/attachments');

const app  = express();
const PORT = process.env.PORT || 3101;
const isAllowedOrigin = originPolicy();
app.disable('x-powered-by');
// Detrás de un proxy propio (Traefik en Dokploy) req.ip sería la IP del proxy y
// todos los visitantes compartirían el mismo límite. Indicar cuántos saltos
// son de confianza; sin la variable no se confía en X-Forwarded-For.
if (process.env.TRUST_PROXY) {
    const rawProxy = String(process.env.TRUST_PROXY).trim();
    const lowered = rawProxy.toLowerCase();
    app.set('trust proxy', lowered === 'true' ? true : (lowered === 'false' || lowered === '0') ? false : (Number.isInteger(Number(rawProxy)) && Number(rawProxy) > 0 ? Number(rawProxy) : rawProxy));
}
app.use(securityHeaders);

const allowedOrigins = (process.env.ALLOWED_ORIGINS || 'http://localhost:3001')
    .split(',')
    .map(o => o.trim())
    .filter(Boolean);

app.use(compression());
app.use(cors({
    origin(origin, callback) {
        if (isAllowedOrigin(origin)) return callback(null, true);
        callback(Object.assign(new Error('Origen no permitido.'), { status: 403 }));
    },
    credentials: true,
    methods:      ['GET', 'POST', 'DELETE'],
    allowedHeaders: ['Content-Type', 'x-refresh-secret', 'Authorization', 'X-VALL-Account'],
    exposedHeaders: ['X-VALL-Account', 'X-VALL-Data-Status'],
}));

app.use(cookieParser());
app.use('/api', mutationOriginGuard(isAllowedOrigin));
// Exportación admite imágenes de gráficas; usa un límite propio antes del
// parser global pequeño que protege al resto de las rutas.
// ── Rate limiter (300 req/min por IP) ─────────────────────────────────────────
// Una sola carga de Finanzas dispara ~40-50 peticiones; Inicio ~17.
const apiLimiter = rateLimit({
    keyGenerator(req) {
        // Verificar la firma antes de separar cuentas que comparten una IP.
        // Un Authorization falsificado sigue usando el límite por IP.
        try { return `user:${sessionClaims(req).sub}`; }
        catch { return anonymousKey(req); }
    },
    windowMs: 60 * 1000,
    max: 300,
    skip: req => req.path === '/verify-token' || req.path === '/health',
    standardHeaders: true,
    legacyHeaders: false,
    message: { success: false, error: 'Demasiadas peticiones. Intenta en un momento.' },
});
app.use('/api', apiLimiter);

app.use('/api', exportRouter);
// Los adjuntos multimodales usan su propio límite y se conservan solo 30 minutos.
app.use('/api', attachmentsRouter);
// Chat usa un parser propio de 128 KB para historial y contexto. Debe montarse
// antes del parser global de 10 KB sin ampliar el resto de la API.
app.use('/api', chatRouter);
// Este router autentica el análisis de proteínas antes de leer su JSON y usa
// su propio parser acotado. No anteponerle el parser global sin autenticación.
app.use('/api', externalRouter);
// Los documentos tienen su propio límite antes del parser global pequeño.
app.use('/api', require('./routes/user-reports'));
app.use('/api', require('./routes/report-reader').router);
app.use('/api/profile', express.json({ limit: '16kb' }));
app.use(express.json({ limit: '10kb' }));

// ── Puentes hacia la SPA ──────────────────────────────────────────────────────
//
// Estas rutas redirigían a los .html de pages/, que desaparecieron al terminar
// la migración a React. Sin este puente, abrir /finanzas en este servidor daba
// "Cannot GET /pages/finanzas.html", y lo mismo cualquier enlace guardado.
//
// En desarrollo la app de React NO la sirve Express, sino Vite en su propio
// puerto (5273 por defecto; scripts/dev.mjs manda el real en SPA_ORIGIN), así
// que hay que mandar al usuario allí. En producción no se llega hasta aquí:
// vercel.json solo enruta /api a esta aplicación y el resto lo resuelve el
// index.html del bundle, de modo que ORIGEN_SPA queda vacío y la redirección
// es relativa.
const EN_DESARROLLO = process.env.NODE_ENV !== 'production' && !process.env.VERCEL;
const ORIGEN_SPA = process.env.SPA_ORIGIN || (EN_DESARROLLO ? 'http://localhost:5273' : '');

app.use(createSiteSeo({directory: !EN_DESARROLLO && !process.env.VERCEL ? path.join(__dirname,'../dist') : null,production:!EN_DESARROLLO}));

const RUTAS_SPA = {
    ...(ORIGEN_SPA ? { '/': '/', '/login': '/login' } : {}),
    '/inicio': '/inicio',
    '/informes': '/informes',
    '/finanzas': '/finanzas',
    '/mercados': '/mercados',
    '/mexico': '/mexico',
    '/noticias': '/noticias',
    '/mercado-proteinas': '/mercado-proteinas',
    '/configuracion': '/configuracion',
    '/orion': '/orion',
    '/vall-ai': '/orion',
    // Compartido con React para que los marcadores antiguos también funcionen
    // en producción. La sesión se valida en la SPA y en cada API privada.
    ...legacyRoutes,
};

// Sin ORIGEN_SPA la redirección es relativa: '/inicio' → '/inicio' sería un
// bucle infinito cuando este mismo servidor entrega la SPA (Docker/Dokploy).
Object.entries(RUTAS_SPA).filter(([desde, hacia]) => ORIGEN_SPA || desde !== hacia).forEach(([desde, hacia]) => {
    app.get(desde, (req, res) => {
        // Una redirección cacheada sobrevive a los cambios de enrutado y deja al
        // navegador yendo a una URL que ya no sirve.
        res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
        res.set('Pragma', 'no-cache');
        const query = req.originalUrl.includes('?') ? req.originalUrl.slice(req.originalUrl.indexOf('?')) : '';
        res.redirect(302, `${ORIGEN_SPA}${hacia}${query}`);
    });
});

// Durante desarrollo, nunca reutilizar HTML/CSS/JS anteriores. Esto evita que
// el navegador mantenga una versión visual vieja después de un rediseño.
app.use((req, res, next) => {
    if (EN_DESARROLLO && /\.(?:html|css|js)$/i.test(req.path)) {
        res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
        res.set('Pragma', 'no-cache');
        res.set('Expires', '0');
    }
    next();
});

// En desarrollo Vite reenvía /assets al backend. Limitar el directorio expuesto
// evita publicar por accidente el código del servidor, documentación y cachés.
app.use('/assets', express.static(path.join(__dirname, '..', 'assets'), {
    setHeaders: (res, pathPath) => {
        if (!EN_DESARROLLO && pathPath.endsWith('.css')) res.setHeader('Cache-Control','public, max-age=0, must-revalidate');
        if (pathPath.endsWith('.html')) {
            res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
            res.setHeader('Pragma', 'no-cache');
            res.setHeader('Expires', '0');
        }
    }
}));

// En un contenedor (Dokploy) no hay plataforma que entregue dist/: lo sirve
// Express con las mismas cabeceras de caché que vercel.json. En Vercel y en
// desarrollo esto queda apagado.
const DIST_DIR = path.join(__dirname, '..', 'dist');
const DIST_INDEX = path.join(DIST_DIR, 'index.html');
const SIRVE_SPA = !EN_DESARROLLO && !process.env.VERCEL && fs.existsSync(DIST_INDEX);
if (SIRVE_SPA) {
    app.use(express.static(DIST_DIR, {
        setHeaders: (res, filePath) => {
            const relativo = path.relative(DIST_DIR, filePath).split(path.sep).join('/');
            if (relativo.startsWith('vn-app/')) {
                res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
            } else if (/\.(?:html|css|js)$/i.test(relativo)) {
                res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
            }
        },
    }));
}




// ── Health check ──────────────────────────────────────────────────────────────
const { buildHealthPayload } = require('./lib/health-check');
app.get('/api/health', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    // Usar el socket real (nunca req.ip / X-Forwarded-For) para evitar falsificación de loopback bajo TRUST_PROXY.
    const socketIp = req.socket?.remoteAddress || '';
    const isLoopback = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(socketIp);
    const privileged = process.env.NODE_ENV !== 'production'
        || isLoopback
        || hasBearerSecret(req, process.env.CRON_SECRET)
        || await isVerifiedAdmin(req);
    const deep = privileged && (req.query.deep === '1' || req.query.deep === 'true');
    const strict = req.query.strict === '1' || req.query.strict === 'true';
    const payload = await buildHealthPayload({ deep });
    const httpStatus = strict && !payload.ok ? 503 : 200;
    if (!privileged) {
        return res.status(httpStatus).json({
            ok: payload.ok,
            status: payload.status,
            timestamp: payload.timestamp,
            uptime: payload.uptime,
        });
    }
    res.status(httpStatus).json(payload);
});

// ── Routers ───────────────────────────────────────────────────────────────────
app.use('/api', authRouter);
app.use('/api/billing', require('./routes/billing').createBillingRouter());
app.use('/api', require('./routes/admin-ml'));
app.use('/api', finanzasRouter);
app.use('/api', marketRouter);
app.use('/api', mercolleidaRouter);
const {router:mexicoReportsRouter}=require('./routes/mexico-reports');
const {mexicoReports}=require('./services/mexico-executive-reports');
app.use('/api',mexicoReportsRouter);
app.use('/api',require('./routes/report-history').createReportHistoryRouter());
app.use('/api',require('./routes/report-library'));

app.use('/api',require('./routes/morning-brief').router);
app.use('/api', require('./routes/alerts'));

// Vercel invoca esta ruta dos veces al día. CRON_SECRET viaja automáticamente
// como Bearer token. Finanzas y México conservan cortes a las 06:00 y 14:00;
// Mercados sólo renueva su edición cuando vence el corte del viernes a las 14:00.
app.get([
    '/api/executive-reports/refresh',
    '/api/executive-reports/refresh/morning',
    '/api/executive-reports/refresh/afternoon',
    '/api/executive-reports/refresh-content',
], require('./lib/report-refresh-handler').createReportRefreshHandler({
    finance:()=>finanzasRouter.refreshExecutiveReports(),
    markets:options=>refreshMarketExecutiveReports(undefined,options),
    mexico:()=>mexicoReports.refresh(),
    deliver:()=>exportRouter.runScheduledReportEmails?.(),
    review:()=>require('./ml/forecast-review-job').runForecastReview(),
}));

// Corte semanal de los complementos estatales: Vercel lo invoca los domingos
// a las 17:00 UTC, equivalentes a las 11:00 de Ciudad de México.
app.get('/api/livestock-prices/refresh', async (req, res) => {
    if (!hasBearerSecret(req, process.env.CRON_SECRET)) {
        return res.status(401).json({ success: false, error: 'No autorizado.' });
    }
    try {
        const { getWeeklyStateLivestockPrices } = require('./lib/weekly-state-livestock-service');
        const data = await getWeeklyStateLivestockPrices({ force: true });
        res.json({ success: true, retrievedAt: data.retrievedAt, expiresAt: data.expiresAt });
    } catch (error) {
        console.error('/api/livestock-prices/refresh:', error.message);
        res.status(502).json({ success: false, error: 'No se pudo actualizar el corte pecuario semanal.' });
    }
});

// ── Fallback de la SPA ────────────────────────────────────────────────────────
// React Router resuelve las rutas en el navegador; /api conserva su 404.
if (SIRVE_SPA) {
    app.get(/^(?!\/api(?:\/|$)).*/, (req, res) => {
        res.set('Cache-Control', 'public, max-age=0, must-revalidate');
        res.set('X-Robots-Tag','noindex');
        res.status(404).sendFile(path.join(DIST_DIR,'404.html'));
    });
}

// ── Error handler global ──────────────────────────────────────────────────────
 
app.use(safeErrorHandler);

// ── Commodity warmer ──────────────────────────────────────────────────────────
// Pasa true si server.js se ejecuta directamente (no como módulo serverless)
const RUN_BACKGROUND_JOBS = String(process.env.RUN_BACKGROUND_JOBS || 'true').toLowerCase() !== 'false'; // false en réplicas que solo sirven HTTP
if (require.main === module) require('./ml/protein-ml-engine').installBundledProteinModel();
initCommodityWarmer({
    runBackgroundJobs: require.main === module && RUN_BACKGROUND_JOBS,
    isServerless: Boolean(process.env.VERCEL),
});
// ── SNIIM warmer ──────────────────────────────────────────────────────────────
if (require.main === module && RUN_BACKGROUND_JOBS) {
    // Persistent cuts can predate the newly deployed content schema.
    void require('./lib/report-content-upgrade').upgradeReportContent({
        loadMarkets:()=>require('./services/market-report-store').load(),
        refreshNews:snapshot=>require('./routes/market').ensureMarketNewsCoverage(snapshot,{force:true}),
        loadMexico:()=>require('./services/mexico-report-store').load(),
        refreshMexico:()=>mexicoReports.refresh(),
    }).then(result=>console.log('[report-content-upgrade]',JSON.stringify(result))).catch(()=>console.warn('[report-content-upgrade] Se revisará en el siguiente corte.'));
    finanzasRouter.startExecutiveReportsScheduler?.();
    startMarketExecutiveReportsScheduler?.();
    exportRouter.startReportEmailScheduler?.();
    finanzasRouter.initDailyNewsWarmer?.();
    require('./lib/report-schedule').scheduleDailyReport(()=>mexicoReports.refresh(),'mexico-reports');
    require('./lib/report-schedule').scheduleDailyReport(()=>require('./ml/forecast-review-job').runForecastReview(),'orion-forecast-review');
    require('./lib/report-schedule').scheduleDailyReport(()=>require('./ml/protein-ml-closed-loop').runProteinClosedLoopCycle({retrain:true}),'marranas-ml-closed-loop');
    setTimeout(() => {
        require('./ml/protein-ml-closed-loop').runProteinClosedLoopCycle({ retrain: false }).catch(() => {});
    }, 90_000).unref?.();
    require('./ml/protein-ml-jobs').startProteinRetrainJobWorker();
    setInterval(()=>require('./ml/protein-nlp-events').fetchAndClassifyProteinNlpEvents().catch(()=>{}), 6 * 60 * 60 * 1000).unref?.();
    setInterval(()=>require('./services/proactive-alerts-service').dispatchProactiveAlerts().catch(()=>{}), 2 * 60 * 60 * 1000).unref?.();
    const { initSNIIMWarmer } = require('./lib/sniim-service');
    initSNIIMWarmer();
    const { initProteinSourceIngestion } = require('./lib/protein-source-ingestion');
    initProteinSourceIngestion(true);
    const { initGeminiWholesalePriceWarmer } = require('./lib/gemini-wholesale-price-service');
    initGeminiWholesalePriceWarmer();
    const { initWeeklyStateLivestockWarmer } = require('./lib/weekly-state-livestock-service');
    initWeeklyStateLivestockWarmer();
}

// ── Proyecto Loopus · aprendizaje continuo y control de integridad ────────────
if (require.main === module && RUN_BACKGROUND_JOBS) {
    try {
        const brainWorker = require('./ai/brain-worker');
        brainWorker.startWorker(); // Inicia el ciclo de aprendizaje autónomo
    } catch (e) {
        console.warn('  [Loopus] No se pudo iniciar el worker supervisado:', e.message);
    }
    try {
        const mlWorker = require('./ai/ml-unsupervised');
        mlWorker.startMLWorker(6); // Inicia el pipeline no supervisado (cada 6h)
    } catch (e) {
        console.warn('  [Loopus] No se pudo iniciar el motor no supervisado:', e.message);
    }
}

// ── Inicio del servidor ───────────────────────────────────────────────────────
if (require.main === module) {
    const localObserver = (RUN_BACKGROUND_JOBS || process.env.PROTEIN_ML_LOCAL_OBSERVER === 'true') && process.env.PROTEIN_ML_LOCAL_ONLY === 'true' && process.env.VALL_REPORT_STORAGE_LOCAL_ONLY === 'true' ? require('./ml/local-protein-observer').startLocalProteinObserver() : null;
    const server = app.listen(PORT, () => {
        // These public brand assets are identical for every report. Preparing
        // them once at startup keeps image decoding out of the first preview.
        setImmediate(()=>require('./lib/report-branding').prepareReportBranding().catch(()=>console.warn('[reports] La marca se preparará al generar el primer informe.')));
        console.log(`\n  VALLNEWS Backend · http://localhost:${PORT}`);
        console.log(`   GET  /api/finanzas          → Datos Finanzas (caché 24h)`);
        console.log(`   POST /api/finanzas/refresh   → Forzar actualización (requiere x-refresh-secret)`);
        console.log(`   GET  /api/noticias           → Noticias genéricas`);
        console.log(`   GET  /api/bmv-market         → Datos BMV en tiempo real`);
        console.log(`   GET  /api/banxico/:serie     → Proxy BANXICO SIE (sin CORS)`);
        console.log(`   GET  /api/gdelt              → Proxy GDELT (sin CORS, caché 6h)`);
        console.log(`   GET  /api/stock-history      → Proxy Yahoo Finance (velas OHLC)`);
        console.log(`   GET  /api/bond-yields        → Rendimientos de bonos globales`);
        console.log(`   GET  /api/mx-rates           → Curva de tasas México`);
        console.log(`   POST /api/chat               → ORION (Gemini)`);
        console.log(`   POST /api/ai-rich            → Respuesta estructurada ORION`);
        console.log(`   POST /api/ai-insight-stream  → Streaming SSE compatible/rico`);
        console.log(`   Orígenes CORS: ${allowedOrigins.join(', ')}\n`);
    });
    server.headersTimeout = 10000;
    server.requestTimeout = 210000;
    server.keepAliveTimeout = 5000;
    server.maxRequestsPerSocket = 1000;

    let shuttingDown = false;
    const gracefulShutdown = signal => {
        if (shuttingDown) return;
        shuttingDown = true;
        localObserver?.stop?.();
        console.log(`\n  [shutdown] Recibida señal ${signal}; cerrando conexiones activas...`);
        server.close(() => {
            console.log('  [shutdown] Servidor HTTP cerrado limpiamente.');
            process.exit(0);
        });
        setTimeout(() => {
            console.warn('  [shutdown] Tiempo de gracia agotado (8s); salida forzada.');
            process.exit(1);
        }, 8000).unref();
    };
    process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
    process.on('SIGINT', () => gracefulShutdown('SIGINT'));
}

module.exports = app;
