/**
 * #/home, where the admin opens: a greeting, the dashboard for staff (checklist, web-order
 * numbers, to-dos and the latest orders) and shortcuts to every area this user can open.
 */
import { ArrowRight } from 'lucide-react';
import { Link } from '../../app/router.js';
import { useT } from '../../i18n/index.js';
import { Card, Page } from '../../ui/Layout.jsx';
import { HomePage } from './HomePage.jsx';
import './texts.js';

/** The landing page after sign-in. */
export function HomeScreen({ ctx, title }) {
  const { t } = useT();
  const shortcuts = ctx.groups.filter((group) => group.id !== 'home');
  const name = ctx.actor?.name || ctx.actor?.username || '';
  const staff = ctx.rank === 'admin' || ctx.rank === 'employee';
  return (
    <Page title={title} subtitle={name ? t('home.greeting', { name }) : t('home.greetingNoName')}>
      <div className="space-y-6">
        {staff ? <HomePage ctx={ctx} /> : null}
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
