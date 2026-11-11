/**
 * Admin shell: the sidebar (a top bar and a drawer below 1024 px), the user menu (language,
 * password, sign out) and the routed panel. Groups and routes come from the site's effective
 * features and the user's rank (access.js); panels load on demand (routes.js).
 */
import { Component, Suspense, lazy, useCallback, useEffect, useMemo, useState } from 'react';
import { BarChart3, CalendarDays, ExternalLink, Globe, Home, Lock, Megaphone, Menu as MenuIcon, Newspaper, Package, Settings, ShoppingCart, Star, User, Users } from 'lucide-react';
import { api, configureApi } from '../api.js';
import { useT } from '../i18n/index.js';
import { NO_SHOP_MODULES, shopModulesFrom } from '../shop-modules.js';
import { LockBadge } from '../ui/Badge.jsx';
import { Button, IconButton } from '../ui/Button.jsx';
import { Banner, EmptyState, Skeleton } from '../ui/Feedback.jsx';
import { Page } from '../ui/Layout.jsx';
import { SupportProvider } from '../ui/Support.jsx';
import { Drawer, Menu, useConfirm } from '../ui/Overlay.jsx';
import { cx } from '../ui/cx.js';
import { featuresAfterError, featuresFromLegacy, featuresFromResponse, navGroups, resolvePath, screenLock, settingsSections, switchOnPath } from './access.js';
import { PasswordDialog } from './PasswordDialog.jsx';
import { Link, navigate, setLeaveAsk, useRoute } from './router.js';
import { authHeaders } from './session.js';

const ICONS = { home: Home, orders: ShoppingCart, products: Package, customers: Users, bookings: CalendarDays, content: Newspaper, reviews: Star, marketing: Megaphone, site: Globe, analytics: BarChart3, settings: Settings };
const LINK = 'cms-focus flex w-full items-center gap-2.5 rounded-cms-sm px-2.5 py-2 text-left text-[13px] font-medium';
const SUBLINK = 'cms-focus block rounded-cms-sm px-2.5 py-1.5 text-[13px]';

const lazyScreens = new Map();
/** One React.lazy component per panel export, so routes that share a screen keep its state. */
function screenFor(route) {
  if (!lazyScreens.has(route.load)) lazyScreens.set(route.load, new Map());
  const byName = lazyScreens.get(route.load);
  if (!byName.has(route.screen)) {
    byName.set(route.screen, lazy(() => route.load().then((mod) => {
      if (typeof mod[route.screen] !== 'function') throw new Error(`Screen ${route.screen} is missing`);
      return { default: mod[route.screen] };
    })));
  }
  return byName.get(route.screen);
}

/** Keeps a failing panel (or a chunk that did not load) from blanking the whole admin. */
class ScreenBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { failed: false };
  }

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidUpdate(previous) {
    if (previous.resetKey !== this.props.resetKey && this.state.failed) this.setState({ failed: false });
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

/** The nav item a path belongs to: an exact match, else the longest nav path it starts with. */
function currentItem(groups, path) {
  let best = null;
  for (const item of groups.flatMap((g) => g.items)) {
    const exact = item.path === path;
    const under = path.startsWith(`${item.path}/`);
    if (exact) return item;
    if (under && (!best || item.path.length > best.path.length)) best = item;
  }
  return best;
}

function Nav({ groups, path, onNavigate }) {
  const { t } = useT();
  const active = currentItem(groups, path);
  return (
    <ul className="space-y-0.5">
      {groups.map((group) => {
        const Icon = ICONS[group.id] || Home;
        const open = active && group.items.includes(active);
        const single = group.items.length === 1;
        return (
          <li key={group.id}>
            <Link
              to={group.items[0].path}
              onClick={onNavigate}
              aria-current={single && open ? 'page' : undefined}
              className={cx(LINK, open ? 'bg-surface-2 text-fg' : 'text-fg hover:bg-surface-2')}
            >
              <Icon size={16} aria-hidden="true" className={cx('shrink-0', open ? 'text-accent-strong' : 'text-muted')} />
              <span className="truncate">{t(group.label)}</span>
            </Link>
            {open && !single ? (
              <ul className="ml-7 mt-0.5 space-y-0.5">
                {group.items.map((item) => (
                  <li key={item.id}>
                    <Link
                      to={item.path}
                      onClick={onNavigate}
                      aria-current={item === active ? 'page' : undefined}
                      className={cx(SUBLINK, item === active ? 'bg-surface-2 font-medium text-fg' : 'text-muted hover:bg-surface-2 hover:text-fg')}
                    >
                      {t(item.label)}
                    </Link>
                  </li>
                ))}
              </ul>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

function SettingsLink({ sections, path, onNavigate }) {
  const { t } = useT();
  if (!sections.length) return null;
  const open = path === '/settings' || path.startsWith('/settings/');
  return (
    <Link to="/settings" onClick={onNavigate} aria-current={open ? 'page' : undefined} className={cx(LINK, open ? 'bg-surface-2 text-fg' : 'text-fg hover:bg-surface-2')}>
      <Settings size={16} aria-hidden="true" className={cx('shrink-0', open ? 'text-accent-strong' : 'text-muted')} />
      <span className="truncate">{t('nav.settings')}</span>
    </Link>
  );
}

function Brand({ siteName }) {
  const { t } = useT();
  const name = siteName || t('app.title');
  return (
    <div className="flex min-w-0 items-center gap-2.5">
      <span aria-hidden="true" className="flex h-8 w-8 shrink-0 items-center justify-center rounded-cms-sm bg-accent-soft text-sm font-semibold text-accent-text">
        {name.trim().charAt(0).toUpperCase()}
      </span>
      <div className="min-w-0">
        <p className="truncate text-[15px] font-semibold leading-tight">{name}</p>
        <a href="/" className="cms-focus inline-flex items-center gap-1 rounded-cms-sm text-xs text-muted hover:text-fg">
          {t('app.viewSite')}
          <ExternalLink size={12} aria-hidden="true" />
        </a>
      </div>
    </div>
  );
}

function UserMenu({ actor, compact, onPassword, onSignOut }) {
  const { t, lang, setLang } = useT();
  const changeLang = (next) => {
    setLang(next);
    api.put('/admin/me', { lang: next }, { quiet: true }).catch(() => {});
  };
  const language = (code, nameKey) => ({
    id: `lang-${code}`,
    label: lang === code ? t('user.langActive', { name: t(nameKey) }) : t(nameKey),
    disabled: lang === code,
    onSelect: () => changeLang(code),
  });
  const items = [
    language('nb', 'user.langNb'),
    language('en', 'user.langEn'),
    { id: 'password', label: t('user.changePassword'), onSelect: onPassword },
    { id: 'logout', label: t('user.logout'), onSelect: onSignOut, tone: 'danger' },
  ];
  const label = t('user.menu', { name: actor.name || actor.username, rank: t(`rank.${actor.rank}`) });
  return <Menu label={label} items={items} icon={compact ? User : undefined} align={compact ? 'end' : 'start'} className={compact ? undefined : 'w-full [&>button]:w-full [&>button]:justify-start'} />;
}

/** "Ikke aktivert": why (a LockBadge), and a link to Funksjoner when the user can switch it back on there. */
function NotEnabled({ title, lock, switchOn }) {
  const { t } = useT();
  const badge = <LockBadge text={lock.text || t(lock.key)} />;
  const action = switchOn ? (
    <div className="flex flex-col items-center gap-3">
      {badge}
      <Link to={switchOn} className="cms-focus cms-motion inline-flex h-9 items-center rounded-cms-sm border border-strong bg-surface px-3.5 text-sm font-medium text-fg transition-colors hover:bg-surface-2">
        {t('locked.openFeatures')}
      </Link>
    </div>
  ) : badge;
  return (
    <Page title={title}>
      <EmptyState icon={Lock} title={t('locked.title')} text={lock.pending ? t('locked.pendingText') : t('locked.text')} action={action} />
    </Page>
  );
}

function Loading() {
  const { t } = useT();
  return (
    <Page>
      <Skeleton lines={4} label={t('app.loading')} />
    </Page>
  );
}

/** Features while GET /api/cms/features has not answered and there is nothing to keep: no areas. */
const NO_FEATURES = Object.freeze({ source: 'none', rev: null, effective: new Set(), nodes: new Map(), values: {} });

/**
 * The signed-in admin.
 * @param {object} props
 * @param {{username: string, name: string, rank: string, lang: string, support: boolean}} props.actor
 * @param {object|null} props.config GET /api/cms/config (null while it loads)
 * @param {() => void} props.onSignOut
 */
export function Shell({ actor, config, onSignOut }) {
  const { t } = useT();
  const location = useRoute();
  // undefined while loading, null for the legacy flags, 'failed' when the first request failed.
  const [tree, setTree] = useState(undefined);
  const [treeKey, setTreeKey] = useState(0);
  const [modules, setModules] = useState(null);
  const [loading, setLoading] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [confirm, confirmElement] = useConfirm();
  const rank = actor.rank;
  const staff = rank === 'admin' || rank === 'employee';

  useEffect(() => {
    configureApi({ onFeatureOff: () => setTreeKey((n) => n + 1) });
  }, []);

  // The feature tree; a CMS without the endpoint (404) or an answer of another shape uses the legacy
  // flags, and any other failure keeps the features already shown (featuresAfterError).
  useEffect(() => {
    let live = true;
    api.get('/features', { quiet: true })
      .then((body) => live && setTree(featuresFromResponse(body)))
      .catch((error) => live && setTree((previous) => featuresAfterError(error, previous)));
    return () => {
      live = false;
    };
  }, [treeKey]);

  const failed = tree === 'failed';
  const loaded = failed ? undefined : tree;
  const retryFeatures = useCallback(() => {
    setTree(undefined);
    setTreeKey((n) => n + 1);
  }, []);
  const legacyShop = loaded === null && Boolean(config?.features?.ecommerce) && staff;
  useEffect(() => {
    if (!legacyShop) return;
    api.get('/shop/admin/settings', { quiet: true })
      .then((data) => setModules(data && typeof data === 'object' ? shopModulesFrom(data.modules) : NO_SHOP_MODULES))
      .catch(() => setModules(NO_SHOP_MODULES));
  }, [legacyShop]);

  useEffect(() => {
    setLeaveAsk(() => confirm({ title: t('leave.title'), message: t('leave.text'), confirmLabel: t('leave.confirm'), cancelLabel: t('leave.cancel'), tone: 'danger' }));
    return () => setLeaveAsk(null);
  }, [confirm, t]);

  const ready = config !== null && loaded !== undefined && (!legacyShop || modules !== null);
  const features = useMemo(() => (failed ? NO_FEATURES : loaded || featuresFromLegacy(config, modules || NO_SHOP_MODULES)), [failed, loaded, config, modules]);
  const access = useMemo(() => ({ rank, effective: features.effective }), [rank, features]);
  const groups = useMemo(() => navGroups(access), [access]);
  const sections = useMemo(() => settingsSections(access), [access]);
  const resolved = useMemo(() => resolvePath(location.path, access), [location.path, access]);
  const lock = useMemo(() => screenLock(resolved, features), [resolved, features]);
  const siteName = config?.name || '';
  const catalogType = ['menu', 'tiers'].includes(config?.ecommerceCatalogType) ? config.ecommerceCatalogType
    : ['menu', 'tiers'].includes(features.values?.['shop.catalog']) ? features.values['shop.catalog'] : 'normal';

  useEffect(() => {
    if (ready && resolved.kind === 'redirect') navigate(resolved.to, { replace: true });
  }, [ready, resolved]);

  const title = resolved.kind === 'screen' ? t(resolved.route.label) : t('app.title');
  useEffect(() => {
    if (typeof document !== 'undefined') document.title = `${title} · ${siteName || t('app.title')}`;
  }, [title, siteName, t]);

  const onShopSaved = useCallback((next) => {
    if (loaded) setTreeKey((n) => n + 1);
    else if (next?.modules) setModules(shopModulesFrom(next.modules));
  }, [loaded]);

  const ctx = useMemo(() => ({
    actor,
    rank,
    isOwner: rank === 'admin',
    siteName,
    catalogType,
    features,
    effective: features.effective,
    sections,
    path: location.path,
    groups,
    authHeaders,
    loading,
    setLoading,
    onShopSaved,
  }), [actor, rank, siteName, catalogType, features, sections, location.path, groups, loading, onShopSaved]);

  let content;
  if (failed) {
    content = (
      <Page title={t('app.title')}>
        <Banner tone="danger" title={t('features.failedTitle')} action={<Button onClick={retryFeatures}>{t('features.retry')}</Button>}>
          {t('features.failedText')}
        </Banner>
      </Page>
    );
  }
  else if (!ready || resolved.kind === 'redirect') content = <Loading />;
  else if (resolved.kind === 'none') {
    content = (
      <Page title={t('member.title')}>
        <EmptyState icon={User} title={t('member.title')} text={t('member.text')} />
      </Page>
    );
  }
  else if (lock) content = <NotEnabled title={title} lock={lock} switchOn={switchOnPath(resolved.route, lock, features, access)} />;
  else {
    const Screen = screenFor(resolved.route);
    const failed = (
      <Page title={title}>
        <Banner tone="danger" title={t('error.screenTitle')} action={<Button onClick={() => window.location.reload()}>{t('error.reload')}</Button>}>
          {t('error.screenText')}
        </Banner>
      </Page>
    );
    content = (
      <ScreenBoundary resetKey={resolved.route.id} fallback={failed}>
        <Suspense fallback={<Loading />}>
          <Screen ctx={ctx} route={resolved.route} params={resolved.params} query={location.query} title={title} />
        </Suspense>
      </ScreenBoundary>
    );
  }

  const closeDrawer = () => setDrawer(false);
  const userMenu = (compact) => <UserMenu actor={actor} compact={compact} onPassword={() => setPasswordOpen(true)} onSignOut={onSignOut} />;
  return (
    <div className="min-h-screen bg-canvas">
      <aside aria-label={t('shell.sidebar')} className="fixed inset-y-0 left-0 z-30 hidden w-60 flex-col border-r border-subtle bg-surface lg:flex">
        <div className="space-y-3 border-b border-subtle px-3 py-4">
          <Brand siteName={siteName} />
          {userMenu(false)}
        </div>
        <nav aria-label={t('shell.mainNav')} className="flex-1 overflow-y-auto px-2 py-2">
          <Nav groups={groups} path={location.path} />
        </nav>
        <div className="border-t border-subtle px-2 py-2">
          <SettingsLink sections={sections} path={location.path} />
          <p className="px-2.5 pt-2 text-xs text-muted">{t('app.poweredBy')}</p>
        </div>
      </aside>
      <header className="sticky top-0 z-30 flex h-14 items-center gap-2 border-b border-subtle bg-surface px-3 lg:hidden">
        <IconButton label={t('shell.openMenu')} icon={MenuIcon} onClick={() => setDrawer(true)} aria-expanded={drawer} />
        <p className="min-w-0 flex-1 truncate text-[15px] font-semibold">{siteName || t('app.title')}</p>
        {userMenu(true)}
      </header>
      <Drawer open={drawer} side="left" title={t('shell.menu')} onClose={closeDrawer}>
        <div className="space-y-4">
          <Brand siteName={siteName} />
          <nav aria-label={t('shell.mainNav')}>
            <Nav groups={groups} path={location.path} onNavigate={closeDrawer} />
          </nav>
          <div className="border-t border-subtle pt-2">
            <SettingsLink sections={sections} path={location.path} onNavigate={closeDrawer} />
            <p className="px-2.5 pt-2 text-xs text-muted">{t('app.poweredBy')}</p>
          </div>
        </div>
      </Drawer>
      <SupportProvider value={actor.support}>
        <div className="min-w-0 lg:pl-60">{content}</div>
      </SupportProvider>
      <PasswordDialog open={passwordOpen} onClose={() => setPasswordOpen(false)} />
      {confirmElement}
    </div>
  );
}
