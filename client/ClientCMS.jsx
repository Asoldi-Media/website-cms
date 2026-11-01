/**
 * Client CMS admin, the package export '@damianhch/client-cms/ClientCMS'. Mount it on the /admin
 * route with the API at /api/cms: <Route path="/admin" element={<ClientCMS />} />. It renders the
 * admin shell (app/AdminApp.jsx) with its own hash router (#/orders, #/settings/payments, ...).
 */
import { AdminApp } from './app/AdminApp.jsx';
import './ui/tokens.css';

/** The client admin: sign-in, then the shell with the areas the site and the user's rank allow. */
export function ClientCMS() {
  return <AdminApp />;
}

export default ClientCMS;
