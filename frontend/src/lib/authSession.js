import { apiGet } from '../api/client.js';

function browserStorage() {
  try { return window.sessionStorage; } catch { return null; }
}

function clearSensitiveClientStorage() {
  if (typeof window === 'undefined') return;
  try {
    const prefixes = ['vn_ai_report_draft_', 'vn_ai_convs_', 'vn_ai_active_', 'vn_orion_'];
    const exact = new Set(['vn_display_name', 'vn_ai_convs', 'vn_ai_active']);
    for (const store of [window.localStorage, window.sessionStorage]) {
      if (!store) continue;
      const keys = [];
      for (let i = 0; i < store.length; i += 1) {
        const key = store.key(i);
        if (key && (exact.has(key) || prefixes.some(prefix => key.startsWith(prefix)))) keys.push(key);
      }
      keys.forEach(key => store.removeItem(key));
    }
  } catch { /* almacenamiento bloqueado */ }
}

// La cookie del servidor es la autoridad. El almacenamiento es opcional y una
// comprobación anterior no puede sobrescribir un login o logout más reciente.
export function createAuthSession({ verify = apiGet, storage = browserStorage() } = {}) {
  let state = { token: null, user: null, sessionChecked: false };
  let revision = 0;
  const listeners = new Set();
  const publish = next => {
    state = next;
    listeners.forEach(listener => listener());
  };
  const persist = email => {
    try {
      if (email !== null) {
        storage?.setItem('vn_auth', '1');
        storage?.setItem('vn_user', email);
      } else {
        storage?.removeItem('vn_auth');
        storage?.removeItem('vn_user');
        clearSensitiveClientStorage();
      }
    } catch { /* La sesión sigue funcionando con almacenamiento bloqueado. */ }
  };
  const apply = email => {
    persist(email);
    publish({ token: email !== null ? '1' : null, user: email, sessionChecked: true });
  };
  return {
    getSnapshot: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    login(email) { revision += 1; apply(email || ''); },
    logout() { revision += 1; apply(null); },
    async check(signal) {
      const current = ++revision;
      try {
        const { ok, status, data } = await verify('/api/verify-token', { signal, cache: 'no-store' });
        if (current !== revision || signal?.aborted) return;
        if (ok && data?.success === true) apply(data.email || '');
        else if (status === 429 || (status >= 500 && status < 600)) { if (!state.sessionChecked) publish({ ...state, sessionChecked: true }); }
        else apply(null);
      } catch {
        if (current !== revision || signal?.aborted) return;
        apply(null);
      }
    },
  };
}
