import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  applyBargeInGate,
  base64Pcm16,
  pcm16Base64,
  resamplePcm16,
} from '../frontend/src/lib/geminiLive.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// 1. Verificar que geminiLive.js ya no usa ScriptProcessorNode y carga AudioWorklet.
const geminiLiveSource = fs.readFileSync(path.join(ROOT, 'frontend/src/lib/geminiLive.js'), 'utf8');
assert.ok(!geminiLiveSource.includes('createScriptProcessor'), 'geminiLive.js no debe usar createScriptProcessor');
assert.match(geminiLiveSource, /AudioWorkletNode/, 'geminiLive.js debe instanciar AudioWorkletNode');
assert.match(geminiLiveSource, /geminiLiveWorklet\.js\?url&no-inline/, 'geminiLive.js debe cargar el worklet como asset estático sin inline base64');

// 2. Round-trip PCM16 <-> Base64 y remuestreo 48 kHz -> 16 kHz.
const originalPcm = new Int16Array([0, 16384, -16384, 32767, -32768]);
const decoded = base64Pcm16(pcm16Base64(originalPcm));
assert.equal(decoded.length, originalPcm.length);
assert.ok(Math.abs(decoded[1] - 0.5) < 1e-4);
assert.ok(Math.abs(decoded[2] + 0.5) < 1e-4);
assert.ok(Math.abs(decoded[4] + 1.0) < 1e-4);

const sine48k = new Float32Array(1024).fill(0.5);
const downsampled = resamplePcm16(sine48k, 48000);
assert.equal(downsampled.length, Math.round(1024 / 3));
assert.ok(Math.abs(downsampled[0] - 16384) <= 1);

// 3. Compuerta de barge-in contra eco de bocinas.
const quietVoice = new Int16Array([300, -300, 250, -250]);
const gatedWhileSpeaking = applyBargeInGate(quietVoice, 0.02, true);
assert.deepEqual([...gatedWhileSpeaking], [0, 0, 0, 0], 'Eco bajo mientras habla ORION debe silenciarse');
const passedLoudBargeIn = applyBargeInGate(quietVoice, 0.08, true);
assert.deepEqual([...passedLoudBargeIn], [...quietVoice], 'Voz fuerte debe conservar barge-in');
const passedWhileListening = applyBargeInGate(quietVoice, 0.02, false);
assert.deepEqual([...passedWhileListening], [...quietVoice], 'Audio bajo mientras escucha debe pasar intacto');

// 4. Prueba directa del AudioWorkletProcessor real en entorno simulado de Worklet.
const previousGlobals = {
  AudioWorkletProcessor: globalThis.AudioWorkletProcessor,
  registerProcessor: globalThis.registerProcessor,
  sampleRate: globalThis.sampleRate,
};

let registeredName = null;
let RegisteredProcessor = null;

try {
  globalThis.sampleRate = 48000;
  globalThis.AudioWorkletProcessor = class MockAudioWorkletProcessor {
    constructor() {
      this.posted = [];
      this.port = {
        onmessage: null,
        postMessage: (data, transfer) => {
          this.posted.push({ data, transfer });
        },
      };
    }
  };
  globalThis.registerProcessor = (name, ctor) => {
    registeredName = name;
    RegisteredProcessor = ctor;
  };

  await import('../frontend/src/lib/geminiLiveWorklet.js');

  assert.equal(registeredName, 'gemini-live-capture');
  assert.equal(typeof RegisteredProcessor, 'function');

  const proc = new RegisteredProcessor({
    processorOptions: { targetSampleRate: 16000, chunkSize: 1024 },
  });

  // Entrada vacía o desconectada no debe fallar ni detener el procesador.
  assert.equal(proc.process([[]]), true);
  assert.equal(proc.posted.length, 0);

  // 7 bloques de 128 muestras = 896 muestras (< 1024): todavía no emite paquete.
  const block = new Float32Array(128).fill(0.25);
  for (let i = 0; i < 7; i += 1) {
    assert.equal(proc.process([[block]]), true);
  }
  assert.equal(proc.posted.length, 0);

  // 8º bloque completa 1024 muestras (~21.3 ms a 48 kHz) y transfiere el PCM remuestreado.
  assert.equal(proc.process([[block]]), true);
  assert.equal(proc.posted.length, 1);
  const { data, transfer } = proc.posted[0];
  assert.ok(data.pcm instanceof ArrayBuffer, 'Debe publicar ArrayBuffer');
  assert.deepEqual(transfer, [data.pcm], 'Debe transferir el buffer sin copias');
  const pcmOut = new Int16Array(data.pcm);
  assert.equal(pcmOut.length, Math.round(1024 / 3));
  assert.ok(Math.abs(pcmOut[0] - 8192) <= 1, 'Nivel PCM16 esperado para 0.25');
  assert.ok(Math.abs(data.level - 0.25) < 0.005, 'Nivel RMS esperado ~0.25');

  // Señal de parada limpia.
  proc.port.onmessage({ data: { type: 'stop' } });
  assert.equal(proc.process([[block]]), false, 'Tras stop el worklet debe devolver false');
} finally {
  if (previousGlobals.AudioWorkletProcessor === undefined) delete globalThis.AudioWorkletProcessor;
  else globalThis.AudioWorkletProcessor = previousGlobals.AudioWorkletProcessor;
  if (previousGlobals.registerProcessor === undefined) delete globalThis.registerProcessor;
  else globalThis.registerProcessor = previousGlobals.registerProcessor;
  if (previousGlobals.sampleRate === undefined) delete globalThis.sampleRate;
  else globalThis.sampleRate = previousGlobals.sampleRate;
}

console.log('Gemini Live AudioWorklet: remuestreo, transferencia, compuerta barge-in y cierre limpio OK.');
