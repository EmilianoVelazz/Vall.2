/* global AudioWorkletProcessor, registerProcessor, sampleRate */

// Procesador de captura en hilo dedicado de audio para Gemini Live.
// Acumula bloques de 128 muestras hasta completar ~21 ms (1024 muestras a 48 kHz),
// remuestrea a PCM16 mono de 16 kHz, calcula el nivel RMS y transfiere el buffer
// sin copias al hilo principal.
const DEFAULT_INPUT_RATE = 16000;
const DEFAULT_CHUNK_SAMPLES = 1024;

function clampInt16(sample) {
  return Math.max(-32768, Math.min(32767, sample * 32768));
}

function resampleToPcm16(input, sourceRate, targetRate) {
  if (sourceRate === targetRate) {
    const output = new Int16Array(input.length);
    for (let i = 0; i < input.length; i += 1) {
      output[i] = clampInt16(input[i]);
    }
    return output;
  }
  const ratio = sourceRate / targetRate;
  const length = Math.max(1, Math.round(input.length / ratio));
  const output = new Int16Array(length);
  for (let i = 0; i < length; i += 1) {
    const start = Math.floor(i * ratio);
    const end = Math.min(input.length, Math.max(start + 1, Math.floor((i + 1) * ratio)));
    let total = 0;
    for (let j = start; j < end; j += 1) total += input[j];
    output[i] = clampInt16(total / (end - start));
  }
  return output;
}

function computeRms(pcm) {
  if (!pcm.length) return 0;
  let sumSquares = 0;
  for (let i = 0; i < pcm.length; i += 1) {
    const normalized = pcm[i] / 32768;
    sumSquares += normalized * normalized;
  }
  return Math.sqrt(sumSquares / pcm.length);
}

class GeminiLiveCaptureProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const opts = options?.processorOptions || {};
    this._targetRate = Number(opts.targetSampleRate) > 0 ? Number(opts.targetSampleRate) : DEFAULT_INPUT_RATE;
    this._chunkSize = Number(opts.chunkSize) >= 128 ? Number(opts.chunkSize) : DEFAULT_CHUNK_SAMPLES;
    this._buffer = new Float32Array(this._chunkSize);
    this._offset = 0;
    this._stopped = false;

    this.port.onmessage = (event) => {
      if (event?.data?.type === 'stop') {
        this._stopped = true;
      }
    };
  }

  _flush() {
    if (!this._offset) return;
    const chunk = this._offset === this._chunkSize
      ? this._buffer
      : this._buffer.subarray(0, this._offset);
    const pcm = resampleToPcm16(chunk, sampleRate, this._targetRate);
    const level = computeRms(pcm);
    this._offset = 0;
    this.port.postMessage({ pcm: pcm.buffer, level }, [pcm.buffer]);
  }

  process(inputs) {
    if (this._stopped) return false;
    const channel = inputs?.[0]?.[0];
    if (!channel || !channel.length) return true;

    let readIndex = 0;
    while (readIndex < channel.length) {
      const space = this._chunkSize - this._offset;
      const toCopy = Math.min(space, channel.length - readIndex);
      this._buffer.set(channel.subarray(readIndex, readIndex + toCopy), this._offset);
      this._offset += toCopy;
      readIndex += toCopy;
      if (this._offset >= this._chunkSize) {
        this._flush();
      }
    }
    return true;
  }
}

registerProcessor('gemini-live-capture', GeminiLiveCaptureProcessor);
