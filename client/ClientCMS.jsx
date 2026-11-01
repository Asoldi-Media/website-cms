/**
 * Client CMS admin, the package export '@damianhch/client-cms/ClientCMS'. Mount it on the /admin
 * route with the API at /api/cms: <Route path="/admin" element={<ClientCMS />} />. It renders the
 * admin shell (app/AdminApp.jsx) with its own hash router (#/orders, #/settings/payments, ...) and
 * brings its own stylesheet (admin-dist/client-cms.css, built with the admin). Those rules apply only
 * while the admin is mounted (app/scope.js), so the host needs no Tailwind setup for the admin and
 * its other pages keep their own look.
 */
import { useEffect, useLayoutEffect } from 'react';
import { AdminApp } from './app/AdminApp.jsx';
import { enterAdminScope } from './app/scope.js';
import '../admin-dist/client-cms.css';

// Before the first paint in the browser; a server render runs no effects.
const useBeforePaint = typeof window === 'undefined' ? useEffect : useLayoutEffect;

/** The client admin: sign-in, then the shell with the areas the site and the user's rank allow. */
export function ClientCMS() {
  useBeforePaint(() => enterAdminScope(), []);
  return <AdminApp />;
}

export default ClientCMS;
