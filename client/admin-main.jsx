/**
 * Vite entry. Mounts the admin shell for the prebuilt /admin SPA; #/__ui opens the design-system
 * gallery for support sessions. It mounts AdminApp itself, with the unscoped admin.css: the page is
 * the admin. React hosts use the ClientCMS export instead, which brings the scoped stylesheet.
 */
import { lazy, Suspense, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { AdminApp } from './app/AdminApp.jsx';
import { api, getToken } from './api.js';
import './ui/tokens.css';
import './admin.css';
import { watchLegacyPanels } from './panels/shared/legacy-watch.js';

const UiGallery = lazy(() => import('./ui/UiGallery.jsx'));
const GALLERY_HASH = '#/__ui';

function useHash() {
  const [hash, setHash] = useState(() => window.location.hash);
  useEffect(() => {
    const onChange = () => setHash(window.location.hash);
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);
  return hash;
}

/** The gallery is for Asoldi support (SSO) and local sessions only; everyone else gets the admin. */
function GalleryGate() {
  const [allowed, setAllowed] = useState(null);
  useEffect(() => {
    if (!getToken()) {
      setAllowed(false);
      return;
    }
    api.get('/admin/me', { quiet: true }).then((me) => setAllowed(me?.support === true)).catch(() => setAllowed(false));
  }, []);
  if (allowed === null) return null;
  if (!allowed) return <AdminApp />;
  return (
    <Suspense fallback={null}>
      <UiGallery />
    </Suspense>
  );
}

function Root() {
  const hash = useHash();
  return hash.startsWith(GALLERY_HASH) ? <GalleryGate /> : <AdminApp />;
}

const root = document.getElementById('root');
if (!root)
    throw new Error('Admin root #root is missing');
watchLegacyPanels();
createRoot(root).render(<Root />);
