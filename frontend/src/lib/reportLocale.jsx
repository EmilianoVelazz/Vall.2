import { createContext, useContext, useEffect, useMemo, useSyncExternalStore } from 'react';

const LANGUAGES = {
  es: { name: 'Español', locale: 'es-MX', index: -1 },
  en: { name: 'English', locale: 'en-US', index: 0 },
  fr: { name: 'Français', locale: 'fr-FR', index: 1 },
  it: { name: 'Italiano', locale: 'it-IT', index: 2 },
  de: { name: 'Deutsch', locale: 'de-DE', index: 3 },
  ja: { name: '日本語', locale: 'ja-JP', index: 4 },
};

const originalLabels = new Map();
let loadedLabels = null;
let loadingPromise = null;
let version = 0;
const listeners = new Set();

function subscribeCatalog(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function ensureReportLanguageCatalog() {
  if (loadedLabels) return Promise.resolve(loadedLabels);
  loadingPromise ||= import('../../../shared/report-languages.json')
    .then((mod) => {
      loadedLabels = (mod.default || mod).labels || {};
      originalLabels.clear();
      version += 1;
      listeners.forEach((listener) => listener());
      return loadedLabels;
    })
    .finally(() => {
      loadingPromise = null;
    });
  return loadingPromise;
}

export function reportText(language = 'es') {
  const definition = LANGUAGES[language] || LANGUAGES.es;
  const labels = loadedLabels || {};
  if (!originalLabels.has(language) && loadedLabels) {
    originalLabels.set(
      language,
      new Map(
        language === 'es'
          ? []
          : Object.entries(labels).flatMap(([original, values]) =>
              values[definition.index] ? [[values[definition.index], original]] : [],
            ),
      ),
    );
  }
  const originals = originalLabels.get(language) || new Map();
  const t = (value, parameters = {}) => {
    const text = String(value ?? '');
    const translated = language === 'es' ? text : labels[text]?.[definition.index] || text;
    return translated.replace(/\{(\w+)\}/g, (match, key) => String(parameters[key] ?? match));
  };
  t.locale = definition.locale;
  t.language = Object.hasOwn(LANGUAGES, language) ? language : 'es';
  t.has = (value) => language === 'es' || Boolean(labels[String(value)]?.[definition.index]);
  t.source = (value) => originals.get(value) || value;
  return t;
}

export function useReportTextFor(language = 'es') {
  const currentVersion = useSyncExternalStore(subscribeCatalog, () => version, () => version);
  useEffect(() => {
    if (language && language !== 'es' && !loadedLabels) {
      void ensureReportLanguageCatalog().catch(() => {});
    }
  }, [language]);
  return useMemo(() => {
    void currentVersion;
    return reportText(language);
  }, [language, currentVersion]);
}

export const ReportLocaleContext = createContext(reportText());
export const useReportText = () => useContext(ReportLocaleContext);
