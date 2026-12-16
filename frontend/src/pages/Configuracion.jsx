import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import Header from '../components/Header.jsx';
import ConstelacionOrion from '../components/ConstelacionOrion.jsx';
import Footer from '../components/Footer.jsx';
import usePageStyles from '../lib/usePageStyles.js';
import { useReducedMotion } from '../lib/useInicioMotion.js';
import { apiPost } from '../api/client.js';
import { useAuth } from '../context/AuthContext.jsx';
import useIdioma, { IDIOMAS } from '../lib/idioma.js';
import { ESQUELETO } from '../lib/hojasComunes.js';
import { readMarginThresholds, writeMarginThresholds } from '../lib/marginThresholdAlerts.js';
import './Configuracion.css';

const AdminLoopus = lazy(() => import('../components/AdminLoopus.jsx'));
const AdminProfiles = lazy(() => import('../components/AdminProfiles.jsx'));
const AdminHealthPanel = lazy(() => import('../components/AdminHealthPanel.jsx'));
const AccountBilling = lazy(() => import('../components/AccountBilling.jsx'));
const ExecutiveAlertsPanel = lazy(() => import('../components/ExecutiveAlertsPanel.jsx'));

const SECTIONS = [
  { id: 'inicio', group: 'cuenta', label: 'Mi cuenta', icon: 'fa-house', hint: 'Resumen ejecutivo de tu identidad, seguridad y preferencias en VALLNews.', terms: 'resumen principal cuenta' },
  { id: 'personal', group: 'cuenta', label: 'Información personal', icon: 'fa-user', hint: 'Tu identidad y los datos de contacto asociados a tu perfil.', terms: 'perfil nombre correo teléfono empresa país' },
  { id: 'negocio', group: 'cuenta', label: 'Mi negocio y ORION', icon: 'fa-store', hint: 'Define las proteínas, mercados y moneda habitual de tu operación.', terms: 'negocio proteínas res cerdo pollo huevo moneda mercados orion' },
  { id: 'alertas', group: 'cuenta', label: 'Alertas ejecutivas', icon: 'fa-bell', hint: 'Umbrales automáticos por correo para USD/MXN, paridad y riesgo sanitario.', terms: 'alertas correo notificaciones dolar fx paridad sanidad nlp' },
  { id: 'seguridad', group: 'cuenta', label: 'Seguridad y contraseña', icon: 'fa-shield-halved', hint: 'Controla tus credenciales y la protección de acceso a la plataforma.', terms: 'acceso clave cambiar contraseña' },
  { id: 'planes', group: 'plataforma', label: 'Planes', icon: 'fa-layer-group', hint: 'Comparativa de niveles Estándar y Plus de VALLNews.', terms: 'suscripción estandar plus beneficios' },
  { id: 'pagos', group: 'plataforma', label: 'Pagos y facturación', icon: 'fa-credit-card', hint: 'Gestión de métodos de pago, historial de cobros y comprobantes fiscales.', terms: 'tarjetas cobros recibos factura pago' },
  { id: 'privacidad', group: 'plataforma', label: 'Datos y privacidad', icon: 'fa-fingerprint', hint: 'Transparencia sobre tu perfil, portabilidad en JSON y trazabilidad de ORION.', terms: 'exportar descargar datos privacidad información' },
  { id: 'preferencias', group: 'plataforma', label: 'Preferencias', icon: 'fa-sliders', hint: 'Idioma de lectura y configuración general del entorno.', terms: 'idioma español ingles orion asistente' },
];

const PROFILE_SECTION = {
  id: 'perfiles',
  group: 'admin',
  label: 'Perfiles de acceso',
  icon: 'fa-users',
  hint: 'Administración centralizada de cuentas y restablecimiento de credenciales.',
  terms: 'usuarios perfiles acceso cuentas restablecer contraseña',
};

const LOOPUS_SECTION = {
  id: 'loopus',
  group: 'admin',
  label: 'Proyecto Loopus',
  icon: 'fa-brain',
  hint: 'Revisión y gobernanza de reglas analíticas propuestas para ORION.',
  terms: 'loopus aprendizaje ml reglas propuestas ia',
};

const HEALTH_SECTION = {
  id: 'salud',
  group: 'admin',
  label: 'Salud operativa',
  icon: 'fa-heart-pulse',
  hint: 'Latencia API p50/p95, frescura de informes ejecutivos, worker y cobertura del Observatorio ML.',
  terms: 'salud operativa health latencia p95 telemetria worker observatorio ml',
};

const NAV_GROUPS = [
  { id: 'cuenta', label: 'Cuenta y operación' },
  { id: 'plataforma', label: 'Suscripción y entorno' },
  { id: 'admin', label: 'Administración' },
];

const OVERVIEW_CARDS = [
  {
    id: 'personal',
    index: '01',
    kicker: 'Identidad',
    title: 'Tu información, a tu manera',
    text: 'Revisa tu nombre, correo corporativo, organización y datos de contacto.',
    action: 'Administrar información',
  },
  {
    id: 'seguridad',
    index: '02',
    kicker: 'Protección',
    title: 'Cuida el acceso a tu cuenta',
    text: 'Actualiza tu contraseña y verifica el método de autenticación activo.',
    action: 'Revisar seguridad',
  },
  {
    id: 'planes',
    index: '03',
    kicker: 'Suscripción',
    title: 'Estándar y Plus',
    text: 'Consulta la arquitectura de planes de VALLNews y su disponibilidad.',
    action: 'Explorar planes',
  },
  {
    id: 'privacidad',
    index: '04',
    kicker: 'Gobernanza',
    title: 'Tus datos bajo una misma vista',
    text: 'Audita la información almacenada en tu perfil y exporta una copia en JSON.',
    action: 'Revisar mis datos',
  },
];

const EMPTY_PERSONAL = { phone: '', organization: '', position: '', country: '' };
const BUSINESS_PRODUCTS = [
  ['beef', 'Res'],
  ['pork', 'Cerdo'],
  ['eggs', 'Huevo'],
  ['poultry', 'Pollo'],
];

const clean = value => (typeof value === 'string' ? value : '');
const normalize = value => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

function getPasswordStrength(value) {
  if (!value) return null;
  let score = 0;
  if (value.length >= 8) score += 1;
  if (value.length >= 12) score += 1;
  if (/[a-z]/.test(value) && /[A-Z]/.test(value)) score += 1;
  if (/\d/.test(value) && /[^A-Za-z0-9]/.test(value)) score += 1;
  const levels = [
    { level: 1, label: 'Insuficiente — mínimo 8 caracteres', tone: 'weak' },
    { level: 1, label: 'Básica — agrega mayúsculas o símbolos', tone: 'weak' },
    { level: 2, label: 'Aceptable — recomendada de 12+ caracteres', tone: 'fair' },
    { level: 3, label: 'Sólida', tone: 'good' },
    { level: 4, label: 'Alta seguridad', tone: 'strong' },
  ];
  return value.length < 8 ? levels[0] : levels[Math.min(4, Math.max(1, score))];
}

function Icon({ name }) {
  if (name === 'orion') {
    return <ConstelacionOrion className="ac-constellation ac-constellation--icon" label="Constelación de ORION" />;
  }
  return <i className={`fa-solid ${name}`} aria-hidden="true" />;
}

function Panel({ title, intro, icon, badge, children, className = '', onPointerMove }) {
  return (
    <section
      className={`ac-panel ac-interactive ${className}`.trim()}
      data-ac-animate="panel"
      onPointerMove={onPointerMove}
    >
      <div className="ac-panel-heading">
        <span className="ac-icon"><Icon name={icon} /></span>
        <div className="ac-panel-title-wrap">
          <div className="ac-panel-title-row">
            <h3>{title}</h3>
            {badge && <span className="ac-badge">{badge}</span>}
          </div>
          {intro && <p>{intro}</p>}
        </div>
      </div>
      {children}
    </section>
  );
}

function AccountAvatar({ name, large = false }) {
  const initials = name.trim().split(/\s+/).slice(0, 2).map(word => word[0]).join('').toUpperCase() || 'V';
  return (
    <span className={`ac-avatar${large ? ' ac-avatar--large' : ''}`} aria-hidden="true">
      {initials}
    </span>
  );
}

async function profileRequest(body, signal, accountEmail = '') {
  const headers = {
    ...(accountEmail ? { 'X-VALL-Account': accountEmail } : {}),
    ...(body ? { 'Content-Type': 'application/json' } : {}),
  };
  const response = await fetch('/api/profile', {
    credentials: 'include',
    cache: 'no-store',
    signal,
    ...(Object.keys(headers).length ? { headers } : {}),
    ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || !payload.success || !payload.profile) {
    throw new Error(payload.error || 'No se pudo conectar con tu perfil.');
  }
  return payload.profile;
}

export default function Configuracion() {
  usePageStyles(ESQUELETO);
  const reducedMotion = useReducedMotion();
  const { user } = useAuth();
  const [idioma, cambiarIdioma] = useIdioma();
  const [params, setParams] = useSearchParams();
  const [search, setSearch] = useState('');
  const [profile, setProfile] = useState(null);
  const [name, setName] = useState('');
  const [personal, setPersonal] = useState(EMPTY_PERSONAL);
  const [business, setBusiness] = useState({ products: [], markets: '', currency: '', role: 'merchant' });
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [reload, setReload] = useState(0);
  const [saving, setSaving] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [passwords, setPasswords] = useState({ actual: '', nueva: '', confirmar: '' });
  const [visiblePasswords, setVisiblePasswords] = useState({});
  const [changing, setChanging] = useState(false);
  const [notice, setNotice] = useState(null);

  const heading = useRef(null);
  const focusSection = useRef(false);
  const workspaceRef = useRef(null);

  const email = profile?.email || user || '';
  const displayName = profile?.displayName || (email ? email.split('@')[0] : 'Tu cuenta');
  const role = profile?.role === 'admin' ? 'Administrador' : profile ? 'Usuario' : 'Cuenta VALLNews';
  const sections = profile?.role === 'admin' ? [...SECTIONS, PROFILE_SECTION, LOOPUS_SECTION, HEALTH_SECTION] : SECTIONS;
  const active = sections.find(item => item.id === params.get('seccion')) || SECTIONS[0];
  const matches = search.trim()
    ? sections.filter(item => normalize(`${item.label} ${item.terms}`).includes(normalize(search.trim())))
    : [];
  const activeLanguageLabel = IDIOMAS.find(item => item.lang === idioma)?.nombre || idioma;
  const configuredProductsCount = business.products.length;
  const passwordStrength = getPasswordStrength(passwords.nueva);

  const handleCardPointerMove = useCallback(event => {
    if (reducedMotion || event.pointerType === 'touch') return;
    const card = event.currentTarget;
    const rect = card.getBoundingClientRect();
    card.style.setProperty('--mx', `${Math.round(event.clientX - rect.left)}px`);
    card.style.setProperty('--my', `${Math.round(event.clientY - rect.top)}px`);
  }, [reducedMotion]);

  useEffect(() => {
    const title = document.title;
    document.title = 'Mi cuenta | VALLNews';
    document.body.classList.add('vn-account');
    return () => {
      document.title = title;
      document.body.classList.remove('vn-account');
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 18_000);
    let mounted = true;
    setProfile(null);
    setLoading(true);
    setLoadError('');
    profileRequest(null, controller.signal, user || '')
      .then(value => {
        if (!mounted) return;
        if (user && value.email && value.email.toLowerCase() !== String(user).toLowerCase()) {
          setLoadError('La sesión cambió de cuenta. Recarga para sincronizar tu perfil.');
          return;
        }
        setProfile(value);
        setName(value.displayName || '');
        setPersonal(
          Object.fromEntries(
            Object.keys(EMPTY_PERSONAL).map(key => [key, clean(value.preferences?.personal?.[key])])
          )
        );
        const saved = value.preferences?.businessProfile || {};
        setBusiness({
          products: Array.isArray(saved.products) ? saved.products : [],
          markets: Array.isArray(saved.markets) ? saved.markets.join(', ') : '',
          currency: saved.currency || '',
          role: saved.role || 'merchant',
        });
      })
      .catch(error => {
        if (mounted) {
          setLoadError(
            error.name === 'AbortError'
              ? 'Tu perfil está tardando en responder. Vuelve a intentarlo.'
              : error.message
          );
        }
      })
      .finally(() => {
        clearTimeout(timer);
        if (mounted) setLoading(false);
      });
    return () => {
      mounted = false;
      clearTimeout(timer);
      controller.abort();
    };
  }, [reload, user]);

  useEffect(() => {
    if (focusSection.current) {
      heading.current?.focus({ preventScroll: true });
      focusSection.current = false;
    }
    setNotice(null);
    setPasswords({ actual: '', nueva: '', confirmar: '' });
    setVisiblePasswords({});
  }, [active.id]);

  // Choreographed entrance for section panels and cards using dynamic Anime.js
  useEffect(() => {
    if (reducedMotion || !workspaceRef.current) return undefined;
    const targets = workspaceRef.current.querySelectorAll('[data-ac-animate]');
    if (!targets.length) return undefined;

    let cancelled = false;
    let scope = null;
    import('animejs').then(({ animate, createScope, stagger }) => {
      if (cancelled || !workspaceRef.current) return;
      scope = createScope({ root: workspaceRef.current }).add(() => {
        animate('[data-ac-animate]', {
          opacity: [0, 1],
          translateY: [14, 0],
          scale: [0.99, 1],
          duration: 480,
          delay: stagger(55, { start: 20 }),
          ease: 'outQuart',
        });
      });
    }).catch(() => {});

    return () => {
      cancelled = true;
      scope?.revert();
    };
  }, [active.id, reducedMotion]);

  const handleExportPlantBackup = () => {
    const key = email || 'default';
    let plantProfile = null;
    try {
      const raw = window.localStorage.getItem(`vallnews:plant-profile:${key}`);
      plantProfile = raw ? JSON.parse(raw) : null;
    } catch { plantProfile = null; }
    const thresholds = readMarginThresholds(key);
    const backup = {
      schema: 'vallnews-plant-backup-v1',
      exportedAt: new Date().toISOString(),
      account: key,
      plantProfile,
      thresholds,
    };
    const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `vallnews-planta-umbrales-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setNotice({ type: 'ok', message: 'Respaldo de perfil de planta y umbrales descargado.' });
  };

  const handleImportPlantBackup = (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result || '{}'));
        if (!parsed || typeof parsed !== 'object' || (!parsed.plantProfile && !parsed.thresholds)) {
          throw new Error('Archivo JSON inválido para respaldo de planta.');
        }
        const key = email || 'default';
        if (parsed.plantProfile && typeof parsed.plantProfile === 'object' && !Array.isArray(parsed.plantProfile)) {
          const vol = Number(parsed.plantProfile.volumeTons);
          const basis = Number(parsed.plantProfile.basisUsd);
          const rawTiie = parsed.plantProfile.tiiePct;
          const tiie = rawTiie == null || rawTiie === '' ? null : Number(rawTiie);
          const validSpecies = new Set(['cerdo', 'res', 'pollo', 'huevo']);
          const safeProfile = {
            volumeTons: Number.isFinite(vol) ? Math.min(50000, Math.max(1, Math.round(vol))) : 50,
            basisUsd: Number.isFinite(basis) ? Math.min(250, Math.max(0, Math.round(basis))) : 38,
            tiiePct: tiie != null && Number.isFinite(tiie) ? Math.min(40, Math.max(0, Number(tiie.toFixed(2)))) : null,
            selectedBtSpecies: validSpecies.has(parsed.plantProfile.selectedBtSpecies) ? parsed.plantProfile.selectedBtSpecies : 'res',
          };
          window.localStorage.setItem(`vallnews:plant-profile:${key}`, JSON.stringify(safeProfile));
        }
        if (parsed.thresholds && typeof parsed.thresholds === 'object') {
          writeMarginThresholds(key, parsed.thresholds);
        }
        setNotice({ type: 'ok', message: 'Perfil de planta y umbrales restaurados correctamente.' });
      } catch (err) {
        setNotice({ type: 'error', message: err.message || 'No se pudo importar el respaldo JSON.' });
      }
    };
    reader.readAsText(file);
  };

  function go(id) {
    focusSection.current = true;
    setSearch('');
    setParams(id === 'inicio' ? {} : { seccion: id });
  }

  async function saveProfile(event) {
    event.preventDefault();
    if (!profile || saving) return;
    if (!name.trim()) return setNotice({ type: 'error', message: 'Escribe un nombre para mostrar.' });
    setSaving(true);
    setNotice(null);
    try {
      const value = await profileRequest({
        displayName: name.trim(),
        preferences: {
          personal: Object.fromEntries(
            Object.entries(personal).map(([key, itemValue]) => [key, itemValue.trim()])
          ),
        },
      }, undefined, user || '');
      setProfile(value);
      setName(value.displayName || '');
      try {
        localStorage.removeItem('vn_display_name');
      } catch {
        /* storage unavailable */
      }
      setNotice({ type: 'ok', message: 'Tus datos se guardaron en tu cuenta.' });
    } catch (error) {
      setNotice({ type: 'error', message: error.message });
    } finally {
      setSaving(false);
    }
  }

  async function toggleTrainingOptIn() {
    if (!profile || saving) return;
    const nextValue = !profile.trainingOptIn;
    setSaving(true);
    setNotice(null);
    try {
      const value = await profileRequest({ trainingOptIn: nextValue }, undefined, user || '');
      setProfile(value);
      setNotice({
        type: 'ok',
        message: value.trainingOptIn
          ? 'Preferencia de entrenamiento activada para futuras conversaciones de ORION.'
          : 'Preferencia de entrenamiento desactivada. Tus próximas conversaciones no se usarán para entrenamiento.',
      });
    } catch (error) {
      setNotice({ type: 'error', message: error.message });
    } finally {
      setSaving(false);
    }
  }

  async function saveBusiness(event) {
    event.preventDefault();
    if (!profile || saving) return;
    setSaving(true);
    setNotice(null);
    try {
      const saved = {
        ...business,
        markets: business.markets
          .split(',')
          .map(value => value.trim())
          .filter(Boolean)
          .slice(0, 10),
      };
      setProfile(await profileRequest({ preferences: { businessProfile: saved } }, undefined, user || ''));
      setNotice({ type: 'ok', message: 'ORION usará estas preferencias en tus próximas consultas.' });
    } catch (error) {
      setNotice({ type: 'error', message: error.message });
    } finally {
      setSaving(false);
    }
  }

  async function changePassword(event) {
    event.preventDefault();
    setNotice(null);
    if (passwords.nueva !== passwords.confirmar) {
      return setNotice({ type: 'error', message: 'Las contraseñas nuevas no coinciden.' });
    }
    if (passwords.actual === passwords.nueva) {
      return setNotice({ type: 'error', message: 'Elige una contraseña diferente a la actual.' });
    }
    setChanging(true);
    try {
      const { ok, data } = await apiPost('/api/change-password', {
        currentPassword: passwords.actual,
        newPassword: passwords.nueva,
      });
      if (!ok || !data?.success) throw new Error(data?.error || 'No se pudo cambiar la contraseña.');
      setPasswords({ actual: '', nueva: '', confirmar: '' });
      setVisiblePasswords({});
      setNotice({ type: 'ok', message: 'Contraseña actualizada correctamente.' });
    } catch (error) {
      setNotice({ type: 'error', message: error.message || 'No se pudo conectar. Vuelve a intentarlo.' });
    } finally {
      setChanging(false);
    }
  }

  async function downloadProfile() {
    setExporting(true);
    setNotice(null);
    try {
      const current = await profileRequest();
      // Export only the authenticated profile, never credentials or browser storage.
      const content = {
        platform: 'VALLNews',
        exportedAt: new Date().toISOString(),
        profile: {
          email: current.email,
          displayName: current.displayName,
          role: current.role,
          preferences: current.preferences,
          trainingOptIn: current.trainingOptIn,
        },
      };
      const url = URL.createObjectURL(new Blob([JSON.stringify(content, null, 2)], { type: 'application/json' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = 'vallnews-mi-perfil.json';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setNotice({ type: 'ok', message: 'La copia de tu perfil está lista para descargar.' });
    } catch (error) {
      setNotice({ type: 'error', message: error.message });
    } finally {
      setExporting(false);
    }
  }

  const passwordField = (key, label, autocomplete) => (
    <label className="ac-field" key={key}>
      {label}
      <span className="ac-password-input">
        <input
          aria-label={label}
          type={visiblePasswords[key] ? 'text' : 'password'}
          required
          minLength={key === 'actual' ? undefined : 8}
          maxLength={256}
          autoComplete={autocomplete}
          value={passwords[key]}
          onChange={event => setPasswords(previous => ({ ...previous, [key]: event.target.value }))}
        />
        <button
          type="button"
          aria-label={`${visiblePasswords[key] ? 'Ocultar' : 'Mostrar'} ${label.toLowerCase()}`}
          aria-pressed={!!visiblePasswords[key]}
          onClick={() => setVisiblePasswords(previous => ({ ...previous, [key]: !previous[key] }))}
        >
          <Icon name={visiblePasswords[key] ? 'fa-eye-slash' : 'fa-eye'} />
        </button>
      </span>
    </label>
  );

  return (
    <>
      <Header />
      <main className="ac-main">
        <aside className="ac-sidebar">
          <div className="ac-sidebar-title">
            <span className="ac-icon ac-icon--brand"><Icon name="fa-sliders" /></span>
            <div>
              <span>VALLNEWS</span>
              <strong>Centro de cuenta</strong>
            </div>
          </div>

          <nav aria-label="Configuración de cuenta">
            {NAV_GROUPS.map(group => {
              const items = sections.filter(item => item.group === group.id);
              if (!items.length) return null;
              return (
                <div className="ac-nav-group" key={group.id}>
                  <span className="ac-nav-group-label">{group.label}</span>
                  <div className="ac-nav-list">
                    {items.map(item => (
                      <button
                        type="button"
                        key={item.id}
                        aria-current={active.id === item.id ? 'page' : undefined}
                        onClick={() => go(item.id)}
                      >
                        <span className="ac-nav-icon"><Icon name={item.icon} /></span>
                        <span className="ac-nav-label">{item.label}</span>
                        {active.id === item.id && <Icon name="fa-chevron-right" />}
                      </button>
                    ))}
                  </div>
                </div>
              );
            })}
          </nav>

          <div className="ac-sidebar-note">
            <Icon name="fa-lock" />
            <p>Sesión cifrada. Los cambios de perfil se sincronizan directamente con tu cuenta.</p>
          </div>
        </aside>

        <div className="ac-workspace" ref={workspaceRef}>
          <header className="ac-page-heading">
            <div className="ac-heading-copy">
              <span className="ac-eyebrow">Centro de cuenta · VALLNews</span>
              <h1>Configuración</h1>
            </div>
            <div className="ac-account-chip">
              <AccountAvatar name={displayName} />
              <span className="ac-account-chip-meta">
                <strong>{displayName}</strong>
                {displayName.trim().toLowerCase() !== role.trim().toLowerCase() && (
                  <small>{role}</small>
                )}
              </span>
            </div>
          </header>

          <div className="ac-search-wrap">
            <div className="ac-search">
              <Icon name="fa-magnifying-glass" />
              <input
                type="search"
                aria-label="Buscar en configuración"
                placeholder="Buscar ajuste: contraseña, negocio, pagos, privacidad…"
                value={search}
                onChange={event => setSearch(event.target.value)}
              />
              {search && (
                <button
                  type="button"
                  aria-label="Limpiar búsqueda de ajustes"
                  onClick={() => setSearch('')}
                >
                  <Icon name="fa-xmark" />
                </button>
              )}
            </div>

            {search.trim() && (
              <div className="ac-search-results" aria-label="Resultados de ajustes">
                {matches.length ? (
                  matches.map(item => (
                    <button type="button" key={item.id} onClick={() => go(item.id)}>
                      <span className="ac-search-result-icon"><Icon name={item.icon} /></span>
                      <span className="ac-search-result-copy">
                        <strong>{item.label}</strong>
                        <small>{item.hint}</small>
                      </span>
                      <Icon name="fa-arrow-right" />
                    </button>
                  ))
                ) : (
                  <p role="status">No encontramos ese ajuste. Prueba con «perfil», «contraseña» o «pagos».</p>
                )}
              </div>
            )}
          </div>

          {loading && (
            <div className="ac-load-status" role="status">
              <span className="ac-load-dot" aria-hidden="true" />
              Consultando tu perfil…
            </div>
          )}

          {loadError && (
            <div className="ac-message ac-message--error" role="alert">
              <Icon name="fa-circle-info" />
              <span>{loadError}</span>
              <button type="button" onClick={() => setReload(value => value + 1)}>Reintentar</button>
            </div>
          )}

          <div className="ac-section-heading" key={`head-${active.id}`} data-ac-animate="heading">
            <div className="ac-section-heading-row">
              <span className="ac-section-pill">
                <Icon name={active.icon} />
                <span>{NAV_GROUPS.find(g => g.id === active.group)?.label || 'Cuenta'}</span>
              </span>
            </div>
            <h2 ref={heading} tabIndex={-1}>{active.label}</h2>
            <p>{active.hint}</p>
          </div>

          {notice && (
            <div
              className={`ac-message ac-message--${notice.type}`}
              role={notice.type === 'error' ? 'alert' : 'status'}
            >
              <Icon name={notice.type === 'ok' ? 'fa-circle-check' : 'fa-circle-info'} />
              <span>{notice.message}</span>
            </div>
          )}

          {active.id === 'perfiles' && profile?.role === 'admin' && (
            <div className="ac-admin-stage" data-ac-animate="panel">
              <Suspense fallback={<p className="ac-load-status" role="status">Cargando perfiles de acceso…</p>}>
                <AdminProfiles />
              </Suspense>
            </div>
          )}

          {active.id === 'loopus' && profile?.role === 'admin' && (
            <div className="ac-admin-stage" data-ac-animate="panel">
              <Suspense fallback={<p className="ac-load-status" role="status">Cargando Proyecto Loopus…</p>}>
                <AdminLoopus />
              </Suspense>
            </div>
          )}

          {active.id === 'salud' && profile?.role === 'admin' && (
            <div className="ac-admin-stage" data-ac-animate="panel">
              <Suspense fallback={<p className="ac-load-status" role="status">Cargando diagnóstico operativo…</p>}>
                <AdminHealthPanel />
              </Suspense>
            </div>
          )}

          {active.id === 'inicio' && (
            <>
              <section
                className="ac-welcome ac-interactive"
                data-ac-animate="hero"
                onPointerMove={handleCardPointerMove}
              >
                <div className="ac-welcome-main">
                  <AccountAvatar name={displayName} large />
                  <div className="ac-welcome-copy">
                    <div className="ac-welcome-eyebrow-row">
                      <span className="ac-eyebrow">Expediente de cuenta</span>
                      <span className="ac-status-live">
                        <span className="ac-status-dot" aria-hidden="true" />
                        Sesión activa
                      </span>
                    </div>
                    <h3>{displayName}</h3>
                    <p>{email || 'Correo no disponible'}</p>
                  </div>
                  <button className="ac-btn ac-btn-secondary" type="button" onClick={() => go('personal')}>
                    Editar perfil
                    <Icon name="fa-arrow-right" />
                  </button>
                </div>

                <div className="ac-welcome-metrics">
                  <div className="ac-metric-cell">
                    <span>Nivel de acceso</span>
                    <strong><Icon name="fa-user-check" />{role}</strong>
                  </div>
                  <div className="ac-metric-cell">
                    <span>Idioma activo</span>
                    <strong><Icon name="fa-language" />{activeLanguageLabel}</strong>
                  </div>
                  <div className="ac-metric-cell">
                    <span>Contexto ORION</span>
                    <strong>
                      <Icon name="fa-store" />
                      {configuredProductsCount
                        ? `${configuredProductsCount} ${configuredProductsCount === 1 ? 'proteína activa' : 'proteínas activas'}`
                        : 'Sin preferencias fijas'}
                    </strong>
                  </div>
                </div>
              </section>

              <div className="ac-overview-grid">
                {OVERVIEW_CARDS.map(card => {
                  const section = SECTIONS.find(item => item.id === card.id);
                  return (
                    <article
                      className="ac-overview-card ac-interactive"
                      key={card.id}
                      data-ac-animate="card"
                      onPointerMove={handleCardPointerMove}
                    >
                      <div className="ac-card-top">
                        <span className="ac-icon"><Icon name={section.icon} /></span>
                        <span className="ac-card-index">{card.index}</span>
                      </div>
                      <span className="ac-card-kicker">{card.kicker}</span>
                      <h3>{card.title}</h3>
                      <p>{card.text}</p>
                      <button type="button" onClick={() => go(card.id)}>
                        <span>{card.action}</span>
                        <Icon name="fa-arrow-right" />
                      </button>
                    </article>
                  );
                })}
              </div>

              <div className="ac-quick-row" data-ac-animate="quick">
                <span className="ac-quick-label">Accesos directos</span>
                <div className="ac-quick-actions">
                  <button type="button" onClick={() => go('negocio')}>
                    <Icon name="fa-store" />
                    Mi negocio y ORION
                  </button>
                  <button type="button" onClick={() => go('pagos')}>
                    <Icon name="fa-credit-card" />
                    Pagos y facturación
                  </button>
                  <button type="button" onClick={() => go('preferencias')}>
                    <Icon name="fa-language" />
                    Idioma y preferencias
                  </button>
                </div>
              </div>
            </>
          )}

          {active.id === 'alertas' && (
            <Suspense fallback={<p className="ac-load-status" role="status">Cargando alertas ejecutivas…</p>}>
              <ExecutiveAlertsPanel />
            </Suspense>
          )}
          {active.id === 'negocio' && (
            <Panel
              icon="fa-store"
              title="Perfil comercial de ORION"
              intro="Estas preferencias orientan las respuestas. Puedes cambiarlas o vaciarlas; cada consulta puede indicar otro producto o mercado."
              onPointerMove={handleCardPointerMove}
            >
              <form onSubmit={saveBusiness}>
                <fieldset disabled={!profile || loading || saving}>
                  <div className="ac-fields">
                    <div className="ac-field ac-field--full">
                      <span>Proteínas habituales</span>
                      <div className="ac-protein-grid">
                        {BUSINESS_PRODUCTS.map(([id, label]) => (
                          <label className="ac-protein-tile" key={id}>
                            <input
                              type="checkbox"
                              checked={business.products.includes(id)}
                              onChange={event =>
                                setBusiness(previous => ({
                                  ...previous,
                                  products: event.target.checked
                                    ? [...previous.products, id]
                                    : previous.products.filter(value => value !== id),
                                }))
                              }
                            />
                            {label}
                          </label>
                        ))}
                      </div>
                    </div>

                    <label className="ac-field ac-field--full">
                      Países o mercados habituales
                      <input
                        maxLength={800}
                        placeholder="México, Brasil, Estados Unidos, mundial"
                        value={business.markets}
                        onChange={event => setBusiness(previous => ({ ...previous, markets: event.target.value }))}
                      />
                      <small>Separados por comas. No se usan como ubicación de una cotización si no la indicas.</small>
                    </label>

                    <label className="ac-field">
                      Moneda preferida
                      <select
                        value={business.currency}
                        onChange={event => setBusiness(previous => ({ ...previous, currency: event.target.value }))}
                      >
                        <option value="">Preguntar en cada ejercicio</option>
                        {['MXN', 'USD', 'EUR', 'CAD', 'BRL', 'GBP'].map(code => (
                          <option key={code} value={code}>{code}</option>
                        ))}
                      </select>
                    </label>

                    <label className="ac-field">
                      Actividad
                      <select
                        value={business.role}
                        onChange={event => setBusiness(previous => ({ ...previous, role: event.target.value }))}
                      >
                        <option value="merchant">Comercialización</option>
                        <option value="buyer">Compras</option>
                        <option value="producer">Producción</option>
                        <option value="investor">Inversión</option>
                      </select>
                    </label>
                  </div>

                  <div className="ac-form-actions">
                    <span>No guarda precios como cotizaciones actuales.</span>
                    <button className="ac-btn" type="submit">
                      {saving ? 'Guardando…' : 'Guardar negocio'}
                      <Icon name="fa-check" />
                    </button>
                  </div>
                </fieldset>
              </form>
            </Panel>
          )}

          {active.id === 'personal' && (
            <div className="ac-content-grid">
              <Panel
                icon="fa-address-card"
                title="Información de tu perfil"
                intro="Los campos de contacto son opcionales. Completa solo lo que necesites."
                onPointerMove={handleCardPointerMove}
              >
                <form onSubmit={saveProfile}>
                  <fieldset disabled={!profile || loading || saving}>
                    <div className="ac-fields">
                      <label className="ac-field">
                        Nombre para mostrar
                        <input
                          required
                          maxLength={80}
                          autoComplete="name"
                          value={name}
                          onChange={event => setName(event.target.value)}
                        />
                      </label>
                      <label className="ac-field">
                        Correo de acceso
                        <input aria-label="Correo de acceso" type="email" value={email} readOnly />
                        <small>Este correo identifica tu cuenta y no se modifica aquí.</small>
                      </label>
                      <label className="ac-field">
                        Teléfono de contacto
                        <input
                          type="tel"
                          maxLength={40}
                          autoComplete="tel"
                          placeholder="Opcional"
                          value={personal.phone}
                          onChange={event => setPersonal(previous => ({ ...previous, phone: event.target.value }))}
                        />
                      </label>
                      <label className="ac-field">
                        País o región
                        <input
                          maxLength={80}
                          autoComplete="country-name"
                          placeholder="Opcional"
                          value={personal.country}
                          onChange={event => setPersonal(previous => ({ ...previous, country: event.target.value }))}
                        />
                      </label>
                      <label className="ac-field">
                        Empresa u organización
                        <input
                          maxLength={100}
                          autoComplete="organization"
                          placeholder="Opcional"
                          value={personal.organization}
                          onChange={event => setPersonal(previous => ({ ...previous, organization: event.target.value }))}
                        />
                      </label>
                      <label className="ac-field">
                        Cargo o actividad
                        <input
                          maxLength={100}
                          autoComplete="organization-title"
                          placeholder="Opcional"
                          value={personal.position}
                          onChange={event => setPersonal(previous => ({ ...previous, position: event.target.value }))}
                        />
                      </label>
                    </div>
                    <div className="ac-form-actions">
                      <span>Se guarda en el perfil de tu cuenta.</span>
                      <button className="ac-btn" type="submit">
                        {saving ? 'Guardando…' : 'Guardar información'}
                        <Icon name="fa-check" />
                      </button>
                    </div>
                  </fieldset>
                </form>
              </Panel>

              <div className="ac-side-stack">
                <Panel icon="fa-envelope" title="Tu cuenta de acceso" onPointerMove={handleCardPointerMove}>
                  <div className="ac-data-row">
                    <span>Correo</span>
                    <strong>{email || 'No disponible'}</strong>
                  </div>
                  <div className="ac-data-row">
                    <span>Tipo de acceso</span>
                    <strong>{role}</strong>
                  </div>
                </Panel>

                <Panel icon="fa-shield-halved" title="Información y seguridad" onPointerMove={handleCardPointerMove}>
                  <p className="ac-copy">Para cambiar tu contraseña, visita Seguridad y contraseña.</p>
                  <button className="ac-text-btn" type="button" onClick={() => go('seguridad')}>
                    <span>Ir a seguridad</span>
                    <Icon name="fa-arrow-right" />
                  </button>
                </Panel>
              </div>
            </div>
          )}

          {active.id === 'seguridad' && (
            <div className="ac-content-grid">
              <Panel
                icon="fa-key"
                title="Cambiar contraseña"
                intro="Confirma tu contraseña actual y define una nueva credencial de acceso."
                onPointerMove={handleCardPointerMove}
              >
                <form onSubmit={changePassword}>
                  <fieldset disabled={changing}>
                    <div className="ac-password-fields">
                      {passwordField('actual', 'Contraseña actual', 'current-password')}
                      {passwordField('nueva', 'Nueva contraseña', 'new-password')}
                      {passwordStrength && (
                        <div className={`ac-strength ac-strength--${passwordStrength.tone}`} aria-live="polite">
                          <div className="ac-strength-bars" aria-hidden="true">
                            {[1, 2, 3, 4].map(step => (
                              <span
                                key={step}
                                className={step <= passwordStrength.level ? 'is-filled' : ''}
                              />
                            ))}
                          </div>
                          <small>{passwordStrength.label}</small>
                        </div>
                      )}
                      {passwordField('confirmar', 'Confirmar nueva contraseña', 'new-password')}
                    </div>
                    <p className="ac-field-hint">
                      Mínimo 8 caracteres. Usa una contraseña larga y distinta a la de otras cuentas.
                    </p>
                    <div className="ac-form-actions">
                      <span>El cambio invalida la credencial anterior de inmediato.</span>
                      <button className="ac-btn" type="submit">
                        {changing ? 'Actualizando…' : 'Actualizar contraseña'}
                        <Icon name="fa-key" />
                      </button>
                    </div>
                  </fieldset>
                </form>
              </Panel>

              <div className="ac-side-stack">
                <Panel icon="fa-lock" title="Acceso a VALLNews" onPointerMove={handleCardPointerMove}>
                  <div className="ac-data-row">
                    <span>Cuenta</span>
                    <strong>{email || 'No disponible'}</strong>
                  </div>
                  <div className="ac-data-row">
                    <span>Método de acceso</span>
                    <strong>Correo y contraseña</strong>
                  </div>
                </Panel>

                <Panel icon="fa-shield" title="Criterios de seguridad" onPointerMove={handleCardPointerMove}>
                  <ul className="ac-list">
                    <li>Combina varias palabras, números o símbolos.</li>
                    <li>Evita tu nombre y datos fáciles de adivinar.</li>
                    <li>No compartas tu contraseña con otras personas.</li>
                  </ul>
                </Panel>
              </div>
            </div>
          )}

          {['planes', 'pagos'].includes(active.id) && (
            <Suspense fallback={<p className="ac-load-status" role="status">Cargando facturación y planes…</p>}>
              <AccountBilling key={user || ''} view={active.id} accountEmail={user || email} />
            </Suspense>
          )}

          {active.id === 'privacidad' && (
            <div className="ac-content-grid">
              <div className="ac-side-stack">
                <Panel
                  icon="fa-database"
                  title="Información guardada en tu perfil"
                  intro="Tu nombre, correo, datos de contacto opcionales y preferencias de la plataforma."
                  onPointerMove={handleCardPointerMove}
                >
                  <div className="ac-data-row">
                    <span>Identidad</span>
                    <strong>Nombre y correo de acceso</strong>
                  </div>
                  <div className="ac-data-row">
                    <span>Datos opcionales</span>
                    <strong>Contacto, país, organización y actividad</strong>
                  </div>
                  <div className="ac-data-row">
                    <span>Preferencias</span>
                    <strong>Idioma y ajustes que hayas guardado</strong>
                  </div>
                  <button className="ac-text-btn" type="button" onClick={() => go('personal')}>
                    <span>Revisar información personal</span>
                    <Icon name="fa-arrow-right" />
                  </button>
                </Panel>

                <Panel
                  icon="fa-download"
                  title="Descargar mi perfil"
                  intro="Obtén una copia de la información de tu cuenta en formato JSON."
                  onPointerMove={handleCardPointerMove}
                >
                  <p className="ac-copy">
                    La copia incluye los datos y preferencias del perfil. El historial de conversaciones y los informes
                    no forman parte de esta descarga.
                  </p>
                  <button
                    className="ac-btn"
                    type="button"
                    disabled={loading || !profile || exporting}
                    onClick={downloadProfile}
                  >
                    {exporting ? 'Preparando copia…' : 'Descargar mis datos'}
                    <Icon name="fa-download" />
                  </button>
                </Panel>

                <Panel
                  icon="fa-sliders"
                  title="Respaldo de planta y umbrales (JSON)"
                  intro="Exporta o restaura tu volumen mensual, base física, TIIE y umbrales de alerta para usarlos en otro equipo."
                  onPointerMove={handleCardPointerMove}
                >
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.6rem', alignItems: 'center' }}>
                    <button className="ac-secondary-btn" type="button" onClick={handleExportPlantBackup}>
                      Exportar planta y umbrales
                      <Icon name="fa-file-export" />
                    </button>
                    <label className="ac-secondary-btn" style={{ cursor: 'pointer', margin: 0 }}>
                      Importar respaldo JSON
                      <Icon name="fa-file-import" />
                      <input type="file" accept="application/json,.json" hidden onChange={handleImportPlantBackup} />
                    </label>
                  </div>
                </Panel>
              </div>

              <div className="ac-side-stack">
                <Panel icon="orion" title="Datos y ORION" onPointerMove={handleCardPointerMove}>
                  <p className="ac-copy">
                    Las conversaciones y consultas de ORION pueden conservarse para mantener el historial y la
                    trazabilidad del análisis.
                  </p>
                  <div className="ac-data-row">
                    <span>Preferencia de entrenamiento del perfil</span>
                    <strong>{profile ? (profile.trainingOptIn ? 'Activada' : 'Desactivada') : 'No disponible'}</strong>
                  </div>
                  <p className="ac-field-hint">
                    Controla si tus futuras conversaciones con ORION pueden usarse para mejorar el modelo. Cambiarlo no
                    elimina tu historial guardado.
                  </p>
                  <button
                    className="ac-secondary-btn"
                    type="button"
                    disabled={loading || !profile || saving}
                    aria-pressed={Boolean(profile?.trainingOptIn)}
                    onClick={toggleTrainingOptIn}
                  >
                    {saving
                      ? 'Guardando preferencia…'
                      : profile?.trainingOptIn
                        ? 'Desactivar entrenamiento'
                        : 'Activar entrenamiento'}
                  </button>
                  <Link className="ac-text-btn" to="/orion">
                    <span>Abrir ORION</span>
                    <Icon name="fa-arrow-right" />
                  </Link>
                </Panel>

                <Panel icon="fa-circle-info" title="Control de tus datos" onPointerMove={handleCardPointerMove}>
                  <p className="ac-copy">
                    Puedes modificar o vaciar los campos opcionales de Información personal y guardar el perfil. La
                    eliminación completa de la cuenta aún no está disponible desde esta pantalla.
                  </p>
                </Panel>
              </div>
            </div>
          )}

          {active.id === 'preferencias' && (
            <div className="ac-content-grid">
              <Panel
                icon="fa-language"
                title="Idioma de la plataforma"
                intro="Elige el idioma que quieres usar al navegar por VALLNews."
                onPointerMove={handleCardPointerMove}
              >
                <label className="ac-field">
                  Idioma de la página
                  <select value={idioma} onChange={event => cambiarIdioma(event.target.value)}>
                    {IDIOMAS.map(item => (
                      <option key={item.lang} value={item.lang}>
                        {item.bandera} {item.nombre}
                      </option>
                    ))}
                  </select>
                </label>
                <p className="ac-field-hint">El cambio se aplica a la plataforma y recarga la página.</p>
              </Panel>

              <Panel icon="orion" title="Tu asistente ORION" onPointerMove={handleCardPointerMove}>
                <div className="ac-orion">
                  <div className="ac-orion-emblem">
                    <ConstelacionOrion className="ac-constellation" label="Constelación de ORION" />
                  </div>
                  <div>
                    <strong>Análisis con contexto</strong>
                    <p>Tu asistente para consultar mercados y trabajar con los datos de VALLNews.</p>
                  </div>
                </div>
                <Link className="ac-text-btn" to="/orion">
                  <span>Ir a ORION</span>
                  <Icon name="fa-arrow-right" />
                </Link>
              </Panel>
            </div>
          )}

          <p className="ac-bottom-note">
            <Icon name="fa-lock" />
            Los ajustes de esta pantalla corresponden a tu cuenta de VALLNews.
          </p>
        </div>
      </main>
      <Footer />
    </>
  );
}
