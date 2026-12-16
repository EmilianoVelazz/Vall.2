import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App.jsx';
import {precargarRuta} from './lib/routePrefetch.js';
import { AuthProvider } from './context/AuthContext.jsx';
import '../../assets/css/mobile-experience.css';

const mount=()=>createRoot(document.getElementById('root')).render(
  <BrowserRouter future={{ v7_startTransition: true }}>
    <AuthProvider>
      <App />
    </AuthProvider>
  </BrowserRouter>
);

// Keep the prerendered home and public pages visible until their interactive modules are ready.
const isPublicContentRoute = /^\/(?:soluciones\/|metodologia$|contacto$)/.test(window.location.pathname);
if (window.location.pathname === '/') precargarRuta('/').then(mount, mount);
else if (isPublicContentRoute) import('./components/PublicSite.jsx').then(mount, mount);
else mount();

if ('serviceWorker' in navigator && window.isSecureContext) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/assets/sw.js', { scope: '/' }).catch(() => {});
  }, { once: true });
}
