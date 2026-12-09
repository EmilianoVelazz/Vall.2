/**
 * Cliente SSE modular para ORION (`/api/ai-insight-stream`).
 * Fase 1 de la migración progresiva de `assets/js/vall-ai-page-v4.js` a React:
 * centraliza parseo de eventos SSE, watchdog de inactividad (compatible con
 * heartbeats `: ping` cada 4.5s) y conservación de texto parcial ante cortes.
 */

const DEFAULT_IDLE_TIMEOUT_MS = 25000;

export async function streamOrionAnswer({
  payload,
  signal,
  idleTimeoutMs = DEFAULT_IDLE_TIMEOUT_MS,
  onText,
  onStatus,
  onUnauthorized,
  fetchImpl = fetch,
}) {
  const response = await fetchImpl('/api/ai-insight-stream', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
  });

  if (response.status === 401) {
    onUnauthorized?.();
    throw new Error('Tu sesión expiró. Vuelve a iniciar sesión.');
  }

  if (!response.ok || !response.body) {
    const data = await response.json().catch(() => ({}));
    throw new Error(data.error || `No fue posible consultar ORION (${response.status}).`);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let full = '';
  let rich = null;
  let route = null;

  const processEvents = (flushRemaining = false) => {
    buffer = buffer.replace(/\r\n/g, '\n');
    let split;
    while ((split = buffer.indexOf('\n\n')) >= 0) {
      const event = buffer.slice(0, split);
      buffer = buffer.slice(split + 2);
      const payloadText = event
        .split('\n')
        .filter((item) => item.startsWith('data:'))
        .map((item) => item.slice(5).trim())
        .join('\n');
      if (!payloadText) continue;

      let data;
      try {
        data = JSON.parse(payloadText);
      } catch {
        continue;
      }

      if (data.status) {
        onStatus?.(data.status, {
          detail: data.detail || '',
          tools: Array.isArray(data.tools) ? data.tools : [],
          completedTools: Array.isArray(data.completedTools) ? data.completedTools : [],
          failedTools: Array.isArray(data.failedTools) ? data.failedTools : [],
        });
      }

      if (data.error) {
        if (full) return { doneEarly: true };
        throw new Error(data.error);
      }

      if (data.text) {
        full += data.text;
        onText?.(full);
      }

      if (data.response) rich = data.response;

      if (data.done) {
        if (data.finalText) {
          full = data.finalText;
          onText?.(full);
        }
        route = {
          tier: data.tier,
          mode: data.mode,
          model: data.model,
          queryId: data.queryId,
          modelProfile: data.modelProfile,
          modelFallback: !!data.modelFallback,
          evidenceCount: data.evidenceCount,
          citations: data.citations,
          retrievalStrategy: data.retrievalStrategy,
        };
      }
    }

    if (flushRemaining && buffer.trim()) {
      buffer += '\n\n';
      return processEvents(false);
    }
    return null;
  };

  const readWithWatchdog = () =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const err = new Error('La conexión con ORION quedó inactiva. Intenta nuevamente.');
        err.code = 'STREAM_IDLE_TIMEOUT';
        try { reader.cancel().catch(() => {}); } catch { /* ignore */ }
        reject(err);
      }, idleTimeoutMs);

      reader.read().then(
        (chunk) => { clearTimeout(timer); resolve(chunk); },
        (err) => { clearTimeout(timer); reject(err); },
      );
    });

  while (true) {
    let chunk;
    try {
      chunk = await readWithWatchdog();
    } catch (err) {
      if (err?.code === 'STREAM_IDLE_TIMEOUT' && full) {
        const notice = '\n\n> **Conexión interrumpida:** se conservó la respuesta parcial recibida. Puedes pedir "continúa" o reintentar.';
        full += notice;
        onText?.(full);
        return { text: full, rich, route, interrupted: true };
      }
      throw err;
    }

    if (chunk.done) {
      buffer += decoder.decode();
      processEvents(true);
      break;
    }

    buffer += decoder.decode(chunk.value, { stream: true });
    const early = processEvents(false);
    if (early?.doneEarly) {
      try { reader.cancel().catch(() => {}); } catch { /* ignore */ }
      return { text: full, rich, route };
    }
  }

  if (!full && rich?.markdown) full = rich.markdown;
  if (!full) throw new Error('ORION no devolvió contenido. Intenta formular la pregunta nuevamente.');
  return { text: full, rich, route, interrupted: false };
}
