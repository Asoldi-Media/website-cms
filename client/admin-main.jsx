/** Vite entry. Mounts ClientCMS for the prebuilt /admin SPA; #/__ui opens the design-system gallery for support sessions. */
import { lazy, Suspense, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { HelmetProvider } from 'react-helmet-async';
import { ClientCMS } from './ClientCMS.jsx';
import { api, getToken } from './api.js';
import './ui/tokens.css';
import './admin.css';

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
  if (!allowed) return <ClientCMS />;
  return (
    <Suspense fallback={null}>
      <UiGallery />
    </Suspense>
  );
}

function Root() {
  const hash = useHash();
  return hash.startsWith(GALLERY_HASH) ? <GalleryGate /> : <ClientCMS />;
}

const root = document.getElementById('root');
if (!root)
    throw new Error('Admin root #root is missing');
createRoot(root).render(<HelmetProvider>
    <Root />
  </HelmetProvider>);
