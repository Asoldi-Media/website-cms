/** Inbox of form messages: search, export, read or unread, and delete. */
import { useEffect, useState } from 'react';
import { Mail, MailOpen } from 'lucide-react';
import { api } from '../../api.js';
import { useT } from '../../i18n/index.js';
import { Banner, Button, Card, EmptyState, IconButton, KpiTile, Skeleton, useConfirm } from '../../ui/index.js';
import { inboxCsv, unreadTotal, visibleSubmissions } from './forms-model.js';
import './texts.js';

async function loadSubmissions() {
  const rows = await api.get('/submissions', { quiet: true });
  return Array.isArray(rows) ? rows : [];
}

function saveCsv(text) {
  const blob = new Blob([text], { type: 'text/csv' });
  const url = URL.createObjectURL(blob);
  Object.assign(document.createElement('a'), { href: url, download: 'inbox.csv' }).click();
  URL.revokeObjectURL(url);
}

/**
 * The inbox. Pass `submissions` to render a fixture. Otherwise the page reads GET /submissions.
 * Delete calls DELETE /submissions/:id, the same store path the personal-data registry uses.
 * @param {object} [props]
 * @param {object[]|null|undefined} [props.submissions]
 * @param {string} [props.problem]
 * @param {() => Promise<object[]>} [props.load]
 * @param {string} [props.formFilter]
 * @param {() => void} [props.onClearFilter]
 */
export function InboxPage({ submissions: rowsProp, problem = '', load = loadSubmissions, formFilter = '', onClearFilter }) {
  const { t, fmt } = useT();
  const external = rowsProp !== undefined || problem !== '';
  const [rows, setRows] = useState(Array.isArray(rowsProp) ? rowsProp : null);
  const [error, setError] = useState(problem);
  const [loading, setLoading] = useState(!external);
  const [attempt, setAttempt] = useState(0);
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [ask, askDialog] = useConfirm();

  useEffect(() => {
    if (external) return undefined;
    let live = true;
    setLoading(true);
    Promise.resolve()
      .then(() => load())
      .then((data) => {
        if (!live) return;
        setRows(Array.isArray(data) ? data : []);
        setError('');
      })
      .catch((err) => {
        if (!live) return;
        setRows(null);
        setError(err?.message || t('siteInbox.loadFailed'));
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => { live = false; };
  }, [external, load, attempt, t]);

  if (loading && !rows) return <Skeleton lines={5} />;
  if (error && !rows) {
    return (
      <div data-screen="inbox" data-state="error" className="min-w-0 max-w-full">
        {askDialog}
        <Banner tone="danger" action={external ? null : <Button onClick={() => setAttempt((n) => n + 1)}>{t('siteInbox.retry')}</Button>}>
          {error}
        </Banner>
      </div>
    );
  }

  const list = Array.isArray(rows) ? rows : [];
  const visible = visibleSubmissions(list, { formId: formFilter, query });
  const unread = unreadTotal(list);
  const filtering = Boolean(formFilter || query.trim());
  const state = error && !rows ? 'error' : list.length ? 'list' : 'empty';

  async function markRead(id, read) {
    if (busy) return;
    setBusy(true);
    try {
      await api.put(`/submissions/${encodeURIComponent(id)}`, { read }, { quiet: true });
      setRows((current) => (current || []).map((row) => (row.id === id ? { ...row, read } : row)));
      setError('');
    } catch (err) {
      setError(err?.message || t('siteInbox.loadFailed'));
    } finally {
      setBusy(false);
    }
  }

  async function remove(row) {
    if (busy) return;
    const ok = await ask({ title: t('siteInbox.deleteTitle'), message: t('siteInbox.deleteMessage'), confirmLabel: t('siteInbox.delete'), tone: 'danger' });
    if (!ok) return;
    setBusy(true);
    try {
      await api.del(`/submissions/${encodeURIComponent(row.id)}`, { quiet: true });
      setRows((current) => (current || []).filter((item) => item.id !== row.id));
      setError('');
    } catch (err) {
      setError(err?.message || t('siteInbox.loadFailed'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div data-screen="inbox" data-state={state} className="min-w-0 max-w-full space-y-4">
      {askDialog}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h2 className="text-base font-semibold text-fg">
          {t('siteInbox.title')}
          {unread ? ` · ${t('siteForms.unread', { count: unread })}` : ''}
          {formFilter ? <span className="text-muted"> · {t('siteInbox.filtered')}</span> : null}
        </h2>
        <div className="flex flex-wrap items-center gap-2">
          <Button onClick={() => saveCsv(inboxCsv(visible))}>{t('siteInbox.export')}</Button>
          {formFilter ? <Button onClick={() => onClearFilter?.()}>{t('siteInbox.showAll')}</Button> : null}
        </div>
      </div>
      <div className="max-w-xs">
        <KpiTile label={t('siteInbox.kpiUnread')} value={String(unread)} />
      </div>
      {error ? (
        <Banner tone="danger" action={external && !rows ? null : <Button onClick={() => setAttempt((n) => n + 1)}>{t('siteInbox.retry')}</Button>}>
          {error}
        </Banner>
      ) : null}
      <Card padded={false}>
        <div className="border-b border-subtle p-3">
          <SearchBox value={query} onChange={setQuery} />
        </div>
        {visible.length ? (
          <ul className="divide-y divide-subtle">
            {visible.map((row) => (
              <li key={row.id} className={row.read ? 'bg-surface' : 'bg-accent-soft'} data-read={row.read ? 'yes' : 'no'}>
                <div className="flex flex-wrap items-start justify-between gap-2 p-4">
                  <div className="min-w-0">
                    <p className="flex flex-wrap items-center gap-2 text-sm font-medium text-fg">
                      {row.read ? null : <span className="h-2 w-2 rounded-full bg-accent" aria-hidden="true" />}
                      {row.name || row.email || t('siteInbox.anonymous')}
                      {row.email ? <a href={`mailto:${row.email}`} className="cms-focus break-all text-xs font-medium text-accent-text underline">{row.email}</a> : null}
                      {row.sms ? <span className="text-xs text-muted">{row.sms}</span> : null}
                    </p>
                    <p className="mt-0.5 break-words text-xs text-muted">
                      {row.formLabel || row.formId}
                      {row.page ? ` · ${row.page}` : ''}
                      {row.createdAt ? ` · ${fmt.dateTime(row.createdAt)}` : ''}
                      {row.forwarded ? ` · ${t('siteInbox.emailed')}` : ''}
                    </p>
                  </div>
                  <div className="flex items-center gap-1">
                    <IconButton
                      label={row.read ? t('siteInbox.markUnread') : t('siteInbox.markRead')}
                      icon={row.read ? MailOpen : Mail}
                      disabled={busy}
                      onClick={() => { void markRead(row.id, !row.read); }}
                    />
                    <Button size="sm" variant="danger-soft" disabled={busy} onClick={() => { void remove(row); }}>{t('siteInbox.delete')}</Button>
                  </div>
                </div>
                {row.subject ? <p className="px-4 text-sm font-medium text-fg">{row.subject}</p> : null}
                {row.message ? <p className="whitespace-pre-wrap break-words px-4 pb-4 text-sm text-fg">{row.message}</p> : null}
                {row.extra && Object.keys(row.extra).length ? (
                  <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 px-4 pb-4 text-xs">
                    {Object.entries(row.extra).map(([key, value]) => (
                      <div key={key} className="contents">
                        <dt className="text-muted">{key}</dt>
                        <dd className="min-w-0 break-words text-fg">{String(value)}</dd>
                      </div>
                    ))}
                  </dl>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <div className="p-4">
            <EmptyState
              title={filtering ? t('siteInbox.noMatchTitle') : t('siteInbox.emptyTitle')}
              text={filtering ? t('siteInbox.noMatchText') : t('siteInbox.emptyText')}
            />
          </div>
        )}
      </Card>
    </div>
  );
}

function SearchBox({ value, onChange }) {
  const { t } = useT();
  return (
    <label className="block text-sm">
      <span className="mb-1 block text-[13px] font-medium text-fg">{t('siteInbox.search')}</span>
      <input
        type="search"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={t('siteInbox.searchPlaceholder')}
        className="cms-focus h-9 w-full max-w-full rounded-cms-sm border border-strong bg-surface px-3 text-sm text-fg"
      />
    </label>
  );
}
