/**
 * The dashboard on #/home: a setup checklist, the web-order numbers, what needs attention and the
 * latest orders. It reads GET /api/cms/admin/dashboard; the numbers equal the sales report for the
 * same 30 days and are labelled "Nettbestillinger" because they count orders placed in the web shop.
 */
import { useCallback, useEffect, useState } from 'react';
import { Check, Circle } from 'lucide-react';
import { api } from '../../api.js';
import { Link } from '../../app/router.js';
import { useT } from '../../i18n/index.js';
import { Button } from '../../ui/Button.jsx';
import { Banner, Skeleton } from '../../ui/Feedback.jsx';
import { Card } from '../../ui/Layout.jsx';
import { KpiTile } from '../../ui/Kpi.jsx';
import { cx } from '../../ui/cx.js';
import './texts.js';

/** Where each to-do count leads. */
const TODO_LINKS = Object.freeze({
  toShip: '/orders?tab=unfulfilled',
  unpaid: '/orders?tab=unpaid',
  unreadMessages: '/site/forms',
  pendingReviews: '/reviews?tab=pending',
  pendingPosts: '/blog?tab=pending',
  lowStock: '/products',
  scheduledPosts: '/blog',
  openChangeRequests: '/requests',
});

/** The to-dos that have something to do, in the order they are shown. */
export function activeTodos(todos) {
  return Object.keys(TODO_LINKS).filter((key) => Number(todos?.[key]) > 0).map((key) => ({ key, count: Number(todos[key]), href: TODO_LINKS[key] }));
}

function Checklist({ items, onDismiss }) {
  const { t } = useT();
  const done = items.filter((item) => item.done).length;
  if (!items.length) return null;
  return (
    <Card title={t('homePage.checklist')} actions={<span className="text-[13px] text-muted">{t('homePage.checklistProgress', { done, total: items.length })}</span>} data-home="checklist">
      {done === items.length ? <p className="mb-3 text-sm text-success-text">{t('homePage.checklistDone')}</p> : null}
      <ul className="divide-y divide-[var(--cms-border)]">
        {items.map((item) => {
          const label = t(`homePage.check.${item.id}`);
          return (
            <li key={item.id} className="flex items-center gap-3 py-2.5" data-check={item.id} data-done={item.done ? 'true' : 'false'}>
              <span className={cx('flex h-5 w-5 shrink-0 items-center justify-center rounded-full', item.done ? 'bg-success-soft text-success-text' : 'text-muted')}>
                {item.done ? <Check size={14} aria-hidden="true" /> : <Circle size={14} aria-hidden="true" />}
                <span className="cms-sr-only">{item.done ? t('homePage.doneMark') : t('homePage.todoMark')}</span>
              </span>
              <Link to={item.href} className={cx('cms-focus min-w-0 flex-1 rounded-cms-sm text-sm', item.done ? 'text-muted line-through' : 'font-medium hover:underline')}>{label}</Link>
              <Button size="sm" variant="plain" aria-label={t('homePage.dismissItem', { item: label })} onClick={() => onDismiss(item.id)}>{t('homePage.dismiss')}</Button>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

function Numbers({ kpis, currency, showVisitors }) {
  const { t, fmt } = useT();
  return (
    <section aria-label={t('homePage.numbers')} data-home="numbers">
      <h2 className="mb-1 text-sm font-semibold">{t('homePage.numbers')}</h2>
      <p className="mb-3 text-[13px] text-muted">{t('homePage.numbersHint')}</p>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <KpiTile label={t('homePage.ordersToday')} value={fmt.number(kpis.webOrdersToday)} href="#/orders" />
        <KpiTile label={t('homePage.orders30d')} value={fmt.number(kpis.webOrders30d)} href="#/orders" />
        <KpiTile label={t('homePage.revenue30d')} value={fmt.money(kpis.webRevenue30dMinor, currency)} href="#/analytics" />
        {showVisitors ? <KpiTile label={t('homePage.visitors30d')} value={fmt.number(kpis.visitors30d)} hint={kpis.conversionRate30d ? `${t('homePage.conversion30d')}: ${fmt.number(kpis.conversionRate30d)} %` : undefined} href="#/analytics" /> : null}
      </div>
    </section>
  );
}

function Todos({ todos }) {
  const { t } = useT();
  const list = activeTodos(todos);
  return (
    <Card title={t('homePage.todos')} data-home="todos">
      {list.length ? (
        <ul className="space-y-1.5">
          {list.map((todo) => (
            <li key={todo.key}>
              <Link to={todo.href} className="cms-focus rounded-cms-sm text-sm font-medium hover:underline">{t(`homePage.todo.${todo.key}`, { count: todo.count })}</Link>
            </li>
          ))}
        </ul>
      ) : <p className="text-sm text-muted">{t('homePage.todoNone')}</p>}
    </Card>
  );
}

function Recent({ orders }) {
  const { t, fmt } = useT();
  return (
    <Card title={t('homePage.recent')} data-home="recent">
      {orders.length ? (
        <ul className="divide-y divide-[var(--cms-border)]">
          {orders.map((order) => (
            <li key={order.id} className="flex items-center justify-between gap-3 py-2 text-sm">
              <Link to={`/orders/${order.id}`} className="cms-focus rounded-cms-sm font-medium hover:underline">#{order.number}</Link>
              <span className="text-muted">{order.at ? fmt.date(order.at) : ''}</span>
              <span className="tabular-nums">{fmt.money(order.totalMinor, String(order.currency || 'NOK').toUpperCase())}</span>
            </li>
          ))}
        </ul>
      ) : <p className="text-sm text-muted">{t('homePage.recentNone')}</p>}
    </Card>
  );
}

/**
 * The dashboard body.
 * @param {{effective: Set<string>}} props.ctx shell context (effective features)
 */
export function HomePage({ ctx }) {
  const { t } = useT();
  const [state, setState] = useState({ status: 'loading', data: null });
  const load = useCallback(() => {
    api.get('/admin/dashboard', { quiet: true })
      .then((data) => setState({ status: 'ready', data }))
      .catch(() => setState({ status: 'failed', data: null }));
  }, []);
  useEffect(load, [load]);

  const dismiss = useCallback((id) => {
    setState((current) => (current.data ? { ...current, data: { ...current.data, checklist: current.data.checklist.filter((item) => item.id !== id) } } : current));
    api.post('/admin/dashboard/dismiss', { id }, { quiet: true }).catch(load);
  }, [load]);

  if (state.status === 'loading') return <Skeleton lines={4} label={t('app.loading')} />;
  if (state.status === 'failed') return <Banner tone="danger">{t('homePage.loadFailed')}</Banner>;
  const { checklist, kpis, todos, recentOrders, currency } = state.data;
  const shop = ctx.effective.has('shop');
  return (
    <div className="space-y-6">
      <Checklist items={checklist} onDismiss={dismiss} />
      {shop ? <Numbers kpis={kpis} currency={currency || 'NOK'} showVisitors={ctx.effective.has('analytics')} /> : null}
      <div className="grid gap-4 lg:grid-cols-2">
        <Todos todos={todos} />
        {shop ? <Recent orders={recentOrders} /> : null}
      </div>
    </div>
  );
}
