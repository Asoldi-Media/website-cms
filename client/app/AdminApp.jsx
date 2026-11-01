/**
 * The client admin: sign-in, then the shell. Reads the site config (name, legacy feature flags),
 * checks the stored session with GET /api/cms/admin/me and applies the user's language.
 */
import { useCallback, useEffect, useState } from 'react';
import { api, configureApi, getToken, setToken } from '../api.js';
import { getLang, setLang, t as translateNow, useT } from '../i18n/index.js';
import { ToastProvider } from '../ui/Toast.jsx';
import { Button } from '../ui/Button.jsx';
import { Input } from '../ui/Field.jsx';
import { Skeleton } from '../ui/Feedback.jsx';
import { normalizeRank } from '../../server/ranks.js';
import { navigate } from './router.js';
import { Shell } from './Shell.jsx';
import { authErrorKey, paymentsReturnUrl, signIn } from './session.js';

/** The signed-in user as the shell needs it, from /admin/me or the sign-in answer. */
export function actorFrom(data = {}) {
  return {
    username: String(data.username || ''),
    name: String(data.name || data.username || ''),
    rank: normalizeRank(data.rank, 'member'),
    lang: typeof data.lang === 'string' ? data.lang : '',
    support: data.support === true,
  };
}

function ensureNoIndex() {
  if (typeof document === 'undefined' || document.querySelector('meta[name="robots"]')) return;
  const meta = document.createElement('meta');
  meta.name = 'robots';
  meta.content = 'noindex,nofollow';
  document.head.appendChild(meta);
}

function LoginScreen({ siteName, onSignedIn }) {
  const { t } = useT();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (event) => {
    event.preventDefault();
    setError('');
    setBusy(true);
    const result = await signIn(username, password);
    setBusy(false);
    if (!result.ok || !result.data.token) {
      setError(t(authErrorKey('login', result.status)));
      return;
    }
    setToken(result.data.token);
    onSignedIn();
  };
  return (
    <div className="flex min-h-screen items-center justify-center bg-canvas p-4 font-cms text-fg">
      <main className="w-full max-w-sm rounded-cms border border-subtle bg-surface p-6 shadow-cms sm:p-8">
        <p className="mb-1 truncate text-xs font-semibold uppercase tracking-wide text-muted">{siteName || t('app.title')}</p>
        <h1 className="mb-6 text-xl font-semibold">{t('login.title')}</h1>
        <form onSubmit={submit} className="space-y-4" noValidate>
          <Input label={t('login.username')} value={username} onChange={setUsername} autoComplete="username" required />
          <Input label={t('login.password')} type="password" value={password} onChange={setPassword} autoComplete="current-password" required />
          {error ? <p role="alert" className="text-sm text-danger-text">{error}</p> : null}
          <Button type="submit" variant="primary" fullWidth loading={busy} disabled={!username || !password}>
            {busy ? t('login.busy') : t('login.submit')}
          </Button>
        </form>
        <p className="mt-4 text-center">
          <a href="/" className="cms-focus rounded-cms-sm text-sm text-muted hover:text-fg">{t('login.back')}</a>
        </p>
      </main>
    </div>
  );
}

/** The whole admin. Mount it once; it brings its own hash router, toasts and language. */
export function AdminApp() {
  const { t } = useT();
  const [config, setConfig] = useState(null);
  const [session, setSession] = useState(() => (getToken() ? 'checking' : 'out'));

  useEffect(() => {
    const target = typeof window === 'undefined' ? null : paymentsReturnUrl(window.location);
    if (target) {
      // Drop ?payments= from the address, then let the router take #/settings/payments.
      window.history.replaceState(null, '', target);
      navigate(target.slice(target.indexOf('#')), { replace: true });
    }
    ensureNoIndex();
    setLang(getLang(), { remember: false });
    configureApi({ onUnauthorized: () => setSession('out'), text: (key, vars) => translateNow(key, vars) });
    api.get('/config', { quiet: true }).then((data) => setConfig(data && typeof data === 'object' ? data : {})).catch(() => setConfig({}));
  }, []);

  useEffect(() => {
    if (session !== 'checking') return;
    api.get('/admin/me', { quiet: true })
      .then((me) => {
        const actor = actorFrom(me);
        if (actor.lang) setLang(actor.lang);
        setSession(actor);
      })
      .catch(() => setSession('out'));
  }, [session]);

  const signOut = useCallback(() => {
    setToken('');
    setSession('out');
  }, []);

  let body;
  if (session === 'checking') body = <div className="mx-auto max-w-md p-8"><Skeleton lines={3} label={t('app.loading')} /></div>;
  else if (session === 'out') body = <LoginScreen siteName={config?.name || ''} onSignedIn={() => setSession('checking')} />;
  else body = <Shell actor={session} config={config} onSignOut={signOut} />;
  return (
    <ToastProvider>
      <div data-cms-admin="shell" className="min-h-screen bg-canvas font-cms text-fg">{body}</div>
    </ToastProvider>
  );
}
