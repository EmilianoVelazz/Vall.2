import { useEffect, useState } from 'react';

export default function NetworkStatusBanner() {
  const [online, setOnline] = useState(() => (typeof navigator !== 'undefined' ? navigator.onLine !== false : true));
  const [justReconnected, setJustReconnected] = useState(false);

  useEffect(() => {
    let timer = null;
    const handleOffline = () => {
      if (timer) clearTimeout(timer);
      setJustReconnected(false);
      setOnline(false);
    };
    const handleOnline = () => {
      setOnline(true);
      setJustReconnected(true);
      timer = setTimeout(() => setJustReconnected(false), 3600);
    };
    window.addEventListener('offline', handleOffline);
    window.addEventListener('online', handleOnline);
    return () => {
      if (timer) clearTimeout(timer);
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('online', handleOnline);
    };
  }, []);

  if (online && !justReconnected) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      style={{
        position: 'fixed',
        bottom: '16px',
        left: '50%',
        transform: 'translateX(-50%)',
        zIndex: 9999,
        display: 'inline-flex',
        alignItems: 'center',
        gap: '8px',
        padding: '10px 16px',
        borderRadius: '999px',
        fontSize: '12px',
        fontWeight: 600,
        letterSpacing: '0.01em',
        boxShadow: '0 10px 28px rgba(0, 0, 0, 0.35)',
        background: online ? '#065f46' : '#7f1d1d',
        color: online ? '#d1fae5' : '#fee2e2',
        border: `1px solid ${online ? 'rgba(52, 211, 153, 0.5)' : 'rgba(248, 113, 113, 0.5)'}`,
        maxWidth: 'calc(100vw - 32px)',
      }}
    >
      <i className={`fa-solid ${online ? 'fa-wifi' : 'fa-triangle-exclamation'}`} aria-hidden="true" />
      <span>
        {online
          ? 'Conexión restablecida — datos en vivo disponibles.'
          : 'Sin conexión a internet — mostrando datos en caché hasta reconectar.'}
      </span>
    </div>
  );
}
