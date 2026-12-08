/** Subscriptions: status, next renewal, pause and cancel. */
import { useEffect, useState } from 'react';
import { api } from '../../api.js';
import { useT } from '../../i18n/index.js';
import { statusMap } from '../../i18n/status.js';
import { Badge, Banner, Button, DataTable, EmptyState, Page, StatusBadge, useConfirm as useAsk } from '../../ui/index.js';
import { cancelPayload, filterSubscriptions, subscriptionEnded } from './subscription-form.js';
import './texts.js';

function intervalText(t, interval, count) {
  const safe = Math.max(1, Number(count) || 1);
  if (interval === 'day') return t('subscriptionPage.every.day', { count: safe });
  if (interval === 'week') return t('subscriptionPage.every.week', { count: safe });
  if (interval === 'month') return t('subscriptionPage.every.month', { count: safe });
  if (interval === 'year') return t('subscriptionPage.every.year', { count: safe });
  return t('ui.unknown');
}

function lineText(t, row) {
  const lines = Array.isArray(row?.lines) ? row.lines : [];
  if (!lines.length) return '–';
  return lines.map((line) => t('subscriptionPage.line', { qty: line.quantity, name: line.name })).join(', ');
}

/**
 * #/marketing/subscriptions. Staff can read the list. Only the owner can pause or cancel.
 * @param {object} props
 * @param {string} props.title
 * @param {boolean} [props.isOwner]
 */
export function SubscriptionsPage({ title, isOwner = false }) {
  const { t, fmt } = useT();
  const [ask, askElement] = useAsk();
  const [rows, setRows] = useState(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState(null);
  const [query, setQuery] = useState('');
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let live = true;
    setError('');
    api.get('/shop/admin/subscriptions', { quiet: true }).then((body) => {
      if (!live) return;
      if (!Array.isArray(body)) {
        setRows([]);
        setError(t('subscriptionPage.loadFailed'));
        return;
      }
      setRows(body);
    }).catch((err) => {
      if (!live) return;
      setRows([]);
      setError(err?.message || t('subscriptionPage.loadFailed'));
    });
    return () => { live = false; };
  }, [tick, t]);

  const list = Array.isArray(rows) ? rows : [];
  const shown = filterSubscriptions(list, query);
  const state = error ? 'error' : rows === null ? 'loading' : list.length ? 'list' : 'empty';

  async function runCancel(row, atPeriodEnd, dialog) {
    if (!isOwner) return;
    const ok = await ask(dialog);
    if (!ok) return;
    setNotice(null);
    try {
      await api.post(`/shop/admin/subscriptions/${row.id}/cancel`, cancelPayload(atPeriodEnd), { quiet: true });
      setTick((n) => n + 1);
    } catch (err) {
      setNotice({ tone: 'danger', text: err?.message || t('subscriptionPage.saveFailed') });
    }
  }

  const columns = [
    { key: 'what', label: t('subscriptionPage.colWhat'), primary: true, render: (row) => <span className="break-words">{lineText(t, row)}</span> },
    {
      key: 'who',
      label: t('subscriptionPage.colWho'),
      render: (row) => <span className="break-words">{row.name || '–'}{row.email ? <span className="text-muted">{` · ${row.email}`}</span> : null}</span>,
    },
    { key: 'every', label: t('subscriptionPage.colEvery'), render: (row) => intervalText(t, row.interval, row.intervalCount) },
    { key: 'next', label: t('subscriptionPage.colNext'), render: (row) => (row.currentPeriodEnd ? fmt.date(row.currentPeriodEnd) : '–') },
    {
      key: 'status',
      label: t('subscriptionPage.colStatus'),
      render: (row) => (
        <span className="inline-flex max-w-full flex-wrap items-center gap-1">
          <StatusBadge status={row.status} map={statusMap('subscription')} />
          {row.cancelAtPeriodEnd ? <Badge tone="warning">{t('subscriptionPage.ending')}</Badge> : null}
        </span>
      ),
    },
    {
      key: 'meta',
      label: t('subscriptionPage.colMeta'),
      hideOnMobile: true,
      render: (row) => (
        <span className="break-words">
          {t('subscriptionPage.renewals', { count: Array.isArray(row.renewals) ? row.renewals.length : 0 })}
          {' · '}
          {t('subscriptionPage.order', { number: String(row.orderNumber ?? '') })}
        </span>
      ),
    },
    {
      key: 'actions',
      label: t('subscriptionPage.colActions'),
      render: (row) => {
        const ended = subscriptionEnded(row);
        const ending = Boolean(row.cancelAtPeriodEnd);
        if (!isOwner || ended) return null;
        return (
          <div data-id={row.id} className="flex max-w-full flex-wrap gap-1">
            {!ending && row.status !== 'paused' ? (
              <Button size="sm" data-action="pause" onClick={() => {
                void runCancel(row, true, {
                  title: t('subscriptionPage.pauseTitle'),
                  message: t('subscriptionPage.pauseText'),
                  confirmLabel: t('subscriptionPage.pause'),
                });
              }}
              >{t('subscriptionPage.pause')}</Button>
            ) : null}
            {!ending ? (
              <Button size="sm" data-action="end-period" onClick={() => {
                void runCancel(row, true, {
                  title: t('subscriptionPage.endPeriodTitle'),
                  message: t('subscriptionPage.endPeriodText'),
                  confirmLabel: t('subscriptionPage.endPeriod'),
                });
              }}
              >{t('subscriptionPage.endPeriod')}</Button>
            ) : null}
            <Button size="sm" variant="danger-soft" data-action="end-now" onClick={() => {
              void runCancel(row, false, {
                title: t('subscriptionPage.endNowTitle'),
                message: t('subscriptionPage.endNowText'),
                confirmLabel: t('subscriptionPage.endNow'),
                tone: 'danger',
              });
            }}
            >{t('subscriptionPage.endNow')}</Button>
          </div>
        );
      },
    },
  ];

  return (
    <Page title={title}>
      <div data-marketing="subscriptions" data-state={state} className="min-w-0 max-w-full space-y-4">
        {askElement}
        {isOwner ? null : <Banner tone="warning">{t('subscriptionPage.ownerOnly')}</Banner>}
        {notice ? <Banner tone={notice.tone}>{notice.text}</Banner> : null}
        {error ? <Banner tone="danger">{error}</Banner> : null}
        {error ? null : (
          <DataTable
            label={t('subscriptionPage.listLabel')}
            columns={columns}
            rows={shown}
            loading={rows === null}
            search={{ label: t('subscriptionPage.searchLabel'), placeholder: t('subscriptionPage.searchPlaceholder'), value: query, onChange: setQuery }}
            empty={query
              ? <p className="px-4 py-8 text-center text-sm text-muted">{t('subscriptionPage.noMatches')}</p>
              : <EmptyState title={t('subscriptionPage.emptyTitle')} text={t('subscriptionPage.emptyText')} />}
          />
        )}
      </div>
    </Page>
  );
}
