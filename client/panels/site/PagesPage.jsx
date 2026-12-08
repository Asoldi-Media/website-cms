/** Page list: kind, search visibility, and a link into the site editor. */
import { useEffect, useState } from 'react';
import { api } from '../../api.js';
import { toHash } from '../../app/router.js';
import { useT } from '../../i18n/index.js';
import { Badge, Banner, Button, Card, DataTable, EmptyState, Skeleton } from '../../ui/index.js';
import { filterPages, formsOnPage, kindKey, kindTone, pageSeoStatus, pagesView, sortPages } from './forms-model.js';
import './texts.js';

async function loadPages() {
  const data = await api.get('/content-pages', { quiet: true });
  const site = await api.get('/site', { quiet: true }).catch(() => null);
  return pagesView(data, site);
}

/**
 * The pages list. Pass `data` to render a fixture. Otherwise the page reads GET /content-pages
 * and GET /site (forms on each page, and the search rules).
 * Edit goes to the site editor on that route. The editor itself is unchanged.
 * @param {object} [props]
 * @param {object|null|undefined} [props.data]
 * @param {string} [props.problem]
 * @param {() => Promise<object>} [props.load]
 * @param {(route: string) => void} [props.onOpenPage]
 */
export function PagesPage({ data: dataProp, problem = '', load = loadPages, onOpenPage }) {
  const { t, fmt } = useT();
  const external = dataProp !== undefined || problem !== '';
  const [data, setData] = useState(dataProp && typeof dataProp === 'object' ? pagesView(dataProp, dataProp) : null);
  const [error, setError] = useState(problem);
  const [loading, setLoading] = useState(!external);
  const [attempt, setAttempt] = useState(0);
  const [query, setQuery] = useState('');

  useEffect(() => {
    if (external) return undefined;
    let live = true;
    setLoading(true);
    Promise.resolve()
      .then(() => load())
      .then((next) => {
        if (!live) return;
        setData(next && next.pages ? next : pagesView(next, null));
        setError('');
      })
      .catch((err) => {
        if (!live) return;
        setData(null);
        setError(err?.message || t('sitePages.loadFailed'));
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => { live = false; };
  }, [external, load, attempt, t]);

  if (loading && !data) return <Skeleton lines={6} />;
  if (error && !data) {
    return (
      <div data-screen="pages" data-state="error" className="min-w-0 max-w-full">
        <Banner tone="danger" action={external ? null : <Button onClick={() => setAttempt((n) => n + 1)}>{t('sitePages.retry')}</Button>}>
          {error}
        </Banner>
      </div>
    );
  }

  const view = data || { pages: [], content: [], forms: [], seoPages: [], generatedAt: '', siteName: '' };
  const sorted = sortPages(view.pages);
  const rows = filterPages(sorted, query);
  const filtering = Boolean(String(query || '').trim());
  const when = view.generatedAt ? fmt.date(view.generatedAt) : '';
  const state = error && !data ? 'error' : view.pages.length ? 'list' : 'empty';
  const columns = [
    {
      key: 'title',
      label: t('sitePages.colTitle'),
      primary: true,
      render: (page) => (
        <a href={toHash('/site', { route: page.route })} onClick={(event) => openEditor(event, page.route)} className="cms-focus font-medium text-fg underline">
          {page.title || page.route}
        </a>
      ),
    },
    { key: 'route', label: t('sitePages.colRoute'), render: (page) => <span className="break-all">{page.route}</span> },
    {
      key: 'kind',
      label: t('sitePages.colKind'),
      render: (page) => <Badge tone={kindTone(page.kind, page.isTemplate)}>{t(`sitePages.kind.${kindKey(page.kind)}`)}</Badge>,
    },
    {
      key: 'seo',
      label: t('sitePages.colSeo'),
      render: (page) => {
        const status = pageSeoStatus(page, view.seoPages);
        const tone = status === 'ready' ? 'success' : status === 'missing' ? 'warning' : status === 'hidden' ? 'neutral' : 'accent';
        return <Badge tone={tone} data-seo={status}>{t(`sitePages.seo.${status}`)}</Badge>;
      },
    },
    { key: 'menu', label: t('sitePages.colMenu'), render: (page) => (page.inNav ? t('sitePages.inNavYes') : t('sitePages.inNavNo')) },
    {
      key: 'forms',
      label: t('sitePages.colForms'),
      render: (page) => {
        const names = formsOnPage(view.forms, page.route).map((form) => form.label).filter(Boolean);
        return names.length ? names.join(', ') : t('sitePages.none');
      },
    },
    {
      key: 'actions',
      label: t('sitePages.edit'),
      render: (page) => (
        <span className="inline-flex flex-wrap gap-2">
          <a href={page.route || '/'} className="cms-focus text-sm font-medium text-accent-text underline">{t('sitePages.view')}</a>
          <a href={toHash('/site', { route: page.route })} onClick={(event) => openEditor(event, page.route)} className="cms-focus text-sm font-medium text-accent-text underline">{t('sitePages.edit')}</a>
        </span>
      ),
    },
  ];

  function openEditor(event, route) {
    if (!onOpenPage) return;
    event.preventDefault();
    onOpenPage(route);
  }

  const contentColumns = [
    { key: 'path', label: t('sitePages.colUrl'), primary: true, render: (row) => <span className="break-all">{row.path}</span> },
    { key: 'kind', label: t('sitePages.colKind'), render: (row) => <Badge tone={kindTone(row.kind, false)}>{t(`sitePages.kind.${kindKey(row.kind)}`)}</Badge> },
    {
      key: 'source',
      label: t('sitePages.colRenders'),
      render: (row) => (row.source === 'client' ? t('sitePages.sourceClient', { route: row.route || '' }) : t('sitePages.sourceCms')),
    },
  ];

  return (
    <div data-screen="pages" data-state={state} className="min-w-0 max-w-full space-y-4">
      <p className="text-sm text-muted">
        {t('sitePages.intro')}
        {when ? ` ${t('copy.pagesStructure', { date: when })}` : ''}
      </p>
      <p className="text-sm text-muted">{t('sitePages.templateNote')}</p>
      {error ? (
        <Banner tone="danger" action={external ? null : <Button onClick={() => setAttempt((n) => n + 1)}>{t('sitePages.retry')}</Button>}>
          {error}
        </Banner>
      ) : null}
      <DataTable
        label={t('sitePages.table')}
        columns={columns}
        rows={rows}
        rowKey={(page) => page.route}
        search={{
          label: t('sitePages.search'),
          placeholder: t('sitePages.searchPlaceholder'),
          value: query,
          onChange: setQuery,
        }}
        empty={(
          <EmptyState
            title={filtering ? t('sitePages.noMatchTitle') : t('sitePages.emptyTitle')}
            text={filtering ? t('sitePages.noMatchText') : (error ? '' : t('sitePages.emptyText'))}
          />
        )}
      />
      <Card title={t('sitePages.coverageTitle')} padded={false}>
        <p className="px-4 pt-3 text-sm text-muted">{t('sitePages.coverageIntro')}</p>
        <DataTable
          label={t('sitePages.coverageTable')}
          columns={contentColumns}
          rows={view.content}
          rowKey={(row) => row.kind || row.path}
          empty={<EmptyState title={t('sitePages.emptyTitle')} />}
        />
      </Card>
    </div>
  );
}
