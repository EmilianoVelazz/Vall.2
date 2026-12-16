// Caché ligera en memoria (stale-while-revalidate) con deduplicación en vuelo
// para evitar pantallas de carga repetidas al navegar entre secciones de la SPA.

const MAX_ENTRIES = 48;
const store = new Map();
const inflight = new Map();

function pruneIfNeeded() {
  if (store.size <= MAX_ENTRIES) return;
  const oldestKey = store.keys().next().value;
  if (oldestKey !== undefined) store.delete(oldestKey);
}

export function peekCachedJson(key) {
  const entry = store.get(key);
  return entry ? entry.data : null;
}

export function invalidateCachedJson(key) {
  store.delete(String(key));
}

export function isCacheFresh(key, ttlMs = 90_000) {
  const entry = store.get(key);
  if (!entry) return false;
  return (Date.now() - entry.at) < ttlMs;
}

export async function fetchJsonSWR(url, { ttlMs = 90_000, credentials = 'include', force = false, signal } = {}) {
  const key = String(url);
  if (!force && isCacheFresh(key, ttlMs)) {
    return store.get(key).data;
  }

  let promise = inflight.get(key);
  if (!promise) {
    promise = fetch(url, { credentials })
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json();
      })
      .then((json) => {
        store.set(key, { data: json, at: Date.now() });
        pruneIfNeeded();
        return json;
      })
      .finally(() => {
        inflight.delete(key);
      });
    inflight.set(key, promise);
  }

  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(new DOMException('Aborted', 'AbortError'));

  return new Promise((resolve, reject) => {
    const onAbort = () => reject(new DOMException('Aborted', 'AbortError'));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (val) => { signal.removeEventListener('abort', onAbort); resolve(val); },
      (err) => { signal.removeEventListener('abort', onAbort); reject(err); },
    );
  });
}
