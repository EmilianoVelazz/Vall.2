/*
 * Arranca backend (:3101) y React/Vite (:5273) juntos.
 *
 * Express sirve la API y /assets; las pantallas actuales son componentes de
 * React. Vite sirve la SPA y consume el backend mediante su proxy.
 *
 * Los puertos son PROPIOS de VALLNews y no los 3001/5173 de siempre: el 5173 lo
 * toma cualquier otro proyecto con Vite de esta maquina, y con los dos abiertos
 * a la vez el segundo saltaba de puerto solo, dejando el proxy apuntando a un
 * backend que no era el suyo. Este archivo es la unica fuente de los puertos:
 * se los pasa a Vite (VN_WEB_PORT/VN_API_PORT, que lee vite.config.js) y al
 * backend (PORT y SPA_ORIGIN, para que sus redirecciones a la SPA acierten).
 * Para moverlos sin tocar codigo: VN_API_PORT=... VN_WEB_PORT=... npm run dev
 *
 * Vite se lanza con `node frontend/node_modules/vite/bin/vite.js` y NO con
 * npm.cmd: spawn de npm.cmd falla con EINVAL en Node moderno sobre Windows.
 */
import { spawn, spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const VITE = path.join(ROOT, 'frontend', 'node_modules', 'vite', 'bin', 'vite.js');

const PUERTO_API = Number(process.env.VN_API_PORT) || 3101;
const PUERTO_WEB = Number(process.env.VN_WEB_PORT) || 5273;
const HOST_WEB = process.env.VN_WEB_HOST || '127.0.0.1';

/* Avisa ANTES de lanzar nada. Si no, Express muere con un EADDRINUSE enterrado
   entre el ruido de arranque y Vite se queda solo, sirviendo una app cuyo proxy
   no responde: parece un fallo del codigo y es un puerto ocupado. */
async function puertoEnUsoEnHost(net, puerto, host) {
    return new Promise(resolve => {
        const s = net.createServer();
        s.once('error', err => {
            if (err.code === 'EADDRINUSE') return resolve(true);
            // Ignora hosts no soportados en esta máquina (ej. IPv6 deshabilitado)
            resolve(false);
        });
        s.once('listening', () => s.close(() => resolve(false)));
        if (host) s.listen(puerto, host);
        else s.listen(puerto);
    });
}

async function ocupado(puerto) {
    const net = await import('net');
    for (const host of ['127.0.0.1', '::', '0.0.0.0']) {
        if (await puertoEnUsoEnHost(net, puerto, host)) return true;
    }
    return false;
}

if (!fs.existsSync(VITE)) {
    console.error('\n  No encuentro Vite. Instala las dependencias del frontend:\n');
    console.error('      cd frontend && npm install\n');
    process.exit(1);
}

const COLOR = { backend: '\x1b[36m', react: '\x1b[35m', reset: '\x1b[0m' };
const hijos = [];

function lanzar(nombre, args, cwd, env) {
    const marca = `${COLOR[nombre]}[${nombre}]${COLOR.reset} `;
    let p;
    try {
        const trustFlags = process.execArgv.filter(flag => flag === '--use-system-ca');
        p = spawn(process.execPath, [...trustFlags, ...args], { cwd, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...env } });
    } catch (error) {
        console.error(`${marca}no se pudo iniciar: ${error.message}`);
        cerrar(1);
        return;
    }
    const pinta = (buf) => String(buf).split('\n').filter(Boolean).forEach(l => console.log(marca + l));
    p.stdout.on('data', pinta);
    p.stderr.on('data', pinta);
    p.on('error', error => {
        console.error(`${marca}no se pudo iniciar: ${error.message}`);
        cerrar(1);
    });
    p.on('exit', (code) => {
        if (!cerrando) {
            console.log(`${marca}terminado (codigo ${code})`);
            cerrar(code || 1);
        }
    });
    hijos.push(p);
    return p;
}

let cerrando = false;
function cerrar(code = 0) {
    if (cerrando) return;
    cerrando = true;
    const vivos = hijos.filter(p => p && p.exitCode === null && !p.killed);
    for (const p of vivos) {
        try { p.kill('SIGTERM'); } catch { /* ya murio */ }
    }
    if (!vivos.length) {
        process.exit(code);
        return;
    }
    const esperas = vivos.map(p => new Promise(resolve => {
        if (p.exitCode !== null) return resolve();
        p.once('exit', () => resolve());
    }));
    const limite = new Promise(resolve => setTimeout(resolve, 2500));
    Promise.race([Promise.all(esperas), limite]).then(() => {
        if (process.platform === 'win32') {
            for (const p of vivos) {
                if (p.exitCode === null && p.pid) {
                    try { spawnSync('taskkill', ['/PID', String(p.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* ignorar */ }
                }
            }
        } else {
            for (const p of vivos) {
                if (p.exitCode === null) {
                    try { p.kill('SIGKILL'); } catch { /* ignorar */ }
                }
            }
        }
        process.exit(code);
    });
}
process.on('SIGINT', () => cerrar());
process.on('SIGTERM', () => cerrar());

for (const [puerto, quien] of [[PUERTO_API, 'backend'], [PUERTO_WEB, 'React']]) {
    if (await ocupado(puerto)) {
        console.error(`\n  El puerto ${puerto} (${quien}) ya esta ocupado por otro proceso.\n`);
        console.error('  Cierra lo que lo use, o elige otros puertos:\n');
        console.error('      $env:VN_API_PORT=3102; $env:VN_WEB_PORT=5274; npm run dev\n');
        process.exit(1);
    }
}

/* SPA_ORIGIN es a donde el backend redirige /finanzas y demas rutas de la SPA.
   Su valor por defecto vive en server.js y no conoce estos puertos, asi que hay
   que pasarselo: sin esto, esas redirecciones mandan al puerto de otro proyecto. */
const SPA_HOST = HOST_WEB === '0.0.0.0' ? 'localhost' : HOST_WEB;
lanzar('backend', [path.join(ROOT, 'backend', 'server.js')], ROOT, {
    PORT: String(PUERTO_API),
    SPA_ORIGIN: process.env.SPA_ORIGIN || `http://${SPA_HOST}:${PUERTO_WEB}`,
    // La instancia local sirve la interfaz y las consultas. El entrenamiento y
    // la actualización programada se ejecutan en producción; activar aquí sólo
    // cuando se quiera probar esos trabajos expresamente.
    RUN_BACKGROUND_JOBS: process.env.RUN_BACKGROUND_JOBS || 'false',
    VALL_REPORT_STORAGE_LOCAL_ONLY: process.env.VALL_REPORT_STORAGE_LOCAL_ONLY || 'true',
    PROTEIN_ML_LOCAL_ONLY: process.env.PROTEIN_ML_LOCAL_ONLY || 'true',
    VALL_ML_LOCAL_ONLY: process.env.VALL_ML_LOCAL_ONLY || 'true',
});
lanzar('react', [VITE, '--host', HOST_WEB, '--port', String(PUERTO_WEB)], path.join(ROOT, 'frontend'), {
    VN_WEB_PORT: String(PUERTO_WEB),
    VN_API_PORT: String(PUERTO_API),
});

setTimeout(() => {
    console.log('');
    console.log('  ────────────────────────────────────────────────');
    const hostVisible = HOST_WEB === '0.0.0.0' ? '<IP-de-esta-PC>' : HOST_WEB;
    console.log(`   Abre  \x1b[1mhttp://${hostVisible}:${PUERTO_WEB}\x1b[0m   ← React`);
    console.log(`   El :${PUERTO_API} es el backend; sirve los .html antiguos.`);
    console.log('  ────────────────────────────────────────────────');
    console.log('');
}, 2500);
