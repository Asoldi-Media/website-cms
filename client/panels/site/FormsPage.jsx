/** Forms on the site: where each one sends its answers. */
import { useEffect, useState } from 'react';
import { api } from '../../api.js';
import { Link } from '../../app/router.js';
import { useT } from '../../i18n/index.js';
import { Banner, Button, Card, EmptyState, KpiTile, Skeleton } from '../../ui/index.js';
import { formsByDestination, purposeKey } from './forms-model.js';
import './texts.js';

async function loadSite() {
  return api.get('/site', { quiet: true });
}

/**
 * The form list. Pass `site` to render a fixture. Otherwise the page reads GET /site.
 * @param {object} [props]
 * @param {string} [props.siteName]
 * @param {object|null|undefined} [props.site] preloaded site. undefined reads the server.
 * @param {string} [props.problem] error text for the error state
 * @param {() => Promise<object>} [props.load]
 * @param {string} [props.selectedId] inbox form used to filter the inbox
 * @param {(id: string) => void} [props.onSelectForm]
 */
export function FormsPage({ siteName = '', site: siteProp, problem = '', load = loadSite, selectedId = '', onSelectForm }) {
  const { t, fmt } = useT();
  const external = siteProp !== undefined || problem !== '';
  const [site, setSite] = useState(siteProp && typeof siteProp === 'object' ? siteProp : null);
  const [error, setError] = useState(problem);
  const [loading, setLoading] = useState(!external);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (external) return undefined;
    let live = true;
    setLoading(true);
    Promise.resolve()
      .then(() => load())
      .then((data) => {
        if (!live) return;
        setSite(data && typeof data === 'object' ? data : { forms: [] });
        setError('');
      })
      .catch((err) => {
        if (!live) return;
        setSite(null);
        setError(err?.message || t('siteForms.loadFailed'));
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => { live = false; };
  }, [external, load, attempt, t]);

  if (loading && !site) return <Skeleton lines={5} />;
  if (error && !site) {
    return (
      <div data-screen="forms" data-state="error" className="min-w-0 max-w-full">
        <Banner tone="danger" action={external ? null : <Button onClick={() => setAttempt((n) => n + 1)}>{t('siteForms.retry')}</Button>}>
          {error}
        </Banner>
      </div>
    );
  }

  const forms = Array.isArray(site?.forms) ? site.forms : [];
  const { list, inbox } = formsByDestination(forms);
  const signupCount = list.reduce((sum, form) => sum + (Number(form.count) || 0), 0);
  const inboxUnread = inbox.reduce((sum, form) => sum + (Number(form.unread) || 0), 0);
  const name = siteName || site?.site?.name || t('siteForms.thisSite');
  const when = site?.generatedAt ? fmt.date(site.generatedAt) : '';
  const state = error && !site ? 'error' : forms.length ? 'list' : 'empty';

  return (
    <div data-screen="forms" data-state={state} className="min-w-0 max-w-full space-y-4">
      <p className="text-sm text-muted">
        {t('siteForms.intro', { name })}
        {when ? ` ${t('copy.pagesStructure', { date: when })}` : ''}
      </p>
      <div className="grid grid-cols-2 gap-3">
        <KpiTile label={t('siteForms.kpiSignups')} value={String(signupCount)} />
        <KpiTile label={t('siteForms.kpiInbox')} value={String(inboxUnread)} />
      </div>
      {error ? (
        <Banner tone="danger" action={external ? null : <Button onClick={() => setAttempt((n) => n + 1)}>{t('siteForms.retry')}</Button>}>
          {error}
        </Banner>
      ) : null}
      <div className="grid gap-4 md:grid-cols-2">
        <FormColumn
          title={t('siteForms.signupsTitle')}
          empty={t('siteForms.signupsEmpty')}
          forms={list}
          selectedId=""
          onSelect={null}
          countLabel={(form) => t('siteForms.signups', { count: Number(form.count) || 0 })}
        />
        <FormColumn
          title={t('siteForms.inboxTitle')}
          empty={t('siteForms.inboxEmpty')}
          forms={inbox}
          selectedId={selectedId}
          onSelect={onSelectForm}
          countLabel={(form) => {
            const received = t('siteForms.received', { count: Number(form.count) || 0 });
            const fresh = Number(form.unread) || 0;
            return fresh ? `${received} · ${t('siteForms.unread', { count: fresh })}` : received;
          }}
        />
      </div>
      <Link to="/site/pages" className="cms-focus inline-flex text-sm font-medium text-accent-text underline">{t('siteForms.openPages')}</Link>
    </div>
  );
}

function FormColumn({ title, empty, forms, selectedId, onSelect, countLabel }) {
  const { t } = useT();
  return (
    <Card title={title}>
      {forms.length ? (
        <ul className="space-y-3">
          {forms.map((form) => {
            const selected = selectedId && selectedId === form.id;
            const label = (
              <span className="min-w-0">
                <span className="block font-medium text-fg">{form.label}</span>
                <span className="mt-0.5 block text-xs text-muted">
                  {t(`siteForms.purpose.${purposeKey(form.purpose)}`)}
                  {form.destination?.type === 'list' ? ` · ${t('siteForms.toList', { list: form.destination.listName || t('siteForms.purpose.other') })}` : ''}
                  {` · ${countLabel(form)}`}
                </span>
                {form.pages?.length ? <span className="mt-0.5 block break-words text-xs text-muted">{t('siteForms.onPages', { pages: form.pages.join(', ') })}</span> : null}
              </span>
            );
            return (
              <li key={form.id}>
                {onSelect ? (
                  <button type="button" aria-pressed={selected ? 'true' : 'false'} onClick={() => onSelect(form.id)} className="cms-focus w-full rounded-cms-sm text-left">
                    {label}
                  </button>
                ) : label}
              </li>
            );
          })}
        </ul>
      ) : (
        <EmptyState title={empty} />
      )}
    </Card>
  );
}
