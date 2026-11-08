/**
 * #/home, where the admin opens: a greeting, the shop overview when the site has a shop, and
 * shortcuts to every area this user can open.
 */
import { ArrowRight } from 'lucide-react';
import { Link, navigate } from '../../app/router.js';
import { useT } from '../../i18n/index.js';
import { Card, Page } from '../../ui/Layout.jsx';
import { ShopOverviewPanel } from '../shop/ShopOpsPanels.jsx';
import '../shared/legacy-panel.css';
import { useLegacyRepair } from '../shared/LegacyPanel.jsx';

/** Where the shop overview's tiles lead. */
const OVERVIEW_LINKS = { orders: '/orders', products: '/products', bookings: '/bookings', reviews: '/reviews', subscriptions: '/marketing/subscriptions', abandoned: '/orders/abandoned' };

/** The landing page after sign-in. */
export function HomeScreen({ ctx, title }) {
  const { t } = useT();
  useLegacyRepair();
  const shortcuts = ctx.groups.filter((group) => group.id !== 'home');
  const name = ctx.actor?.name || ctx.actor?.username || '';
  return (
    <Page title={title} subtitle={name ? t('home.greeting', { name }) : t('home.greetingNoName')}>
      <div className="space-y-6">
        {ctx.effective.has('shop') ? (
          <section aria-label={t('home.shop')} className="cms-legacy">
            <ShopOverviewPanel authHeaders={ctx.authHeaders} onOpen={(id) => navigate(OVERVIEW_LINKS[id] || '/orders')} />
          </section>
        ) : null}
        {shortcuts.length ? (
          <Card title={t('home.shortcuts')}>
            <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {shortcuts.map((group) => (
                <li key={group.id}>
                  <Link to={group.items[0].path} className="cms-focus flex items-center justify-between gap-2 rounded-cms-sm border border-subtle px-3 py-2.5 text-sm font-medium hover:bg-surface-2">
                    <span className="truncate">{t(group.label)}</span>
                    <ArrowRight size={16} aria-hidden="true" className="shrink-0 text-muted" />
                  </Link>
                </li>
              ))}
            </ul>
          </Card>
        ) : null}
      </div>
    </Page>
  );
}
