/** New change request and the status list. The quota meter is display-only. */
import { useEffect, useMemo, useState } from 'react';
import { api } from '../../api.js';
import { t } from '../../i18n/index.js';
import { MediaPicker } from '../shared/MediaPanel.jsx';

const TYPES = ['text', 'image', 'section', 'page', 'function', 'other'];

/** The meter line, for example "4 av 4 endringer brukt denne måneden". */
export function meterText(quota, translate = t) {
  if (!quota || typeof quota !== 'object') return '';
  const used = String(quota.used ?? 0);
  if (quota.limit == null || quota.limit === '') return translate('requests.meterOpen', { used });
  return translate('requests.meter', { used, limit: String(quota.limit) });
}

function parseRef(value) {
  if (!value) return null;
  try {
    const parsed = JSON.parse(value);
    if (!parsed || typeof parsed !== 'object') return null;
    return {
      route: String(parsed.route || '/'),
      selectorKey: String(parsed.selectorKey || ''),
      textExcerpt: String(parsed.textExcerpt || '').slice(0, 200),
    };
  }
  catch {
    return null;
  }
}

/** Form and list. `initial` skips the fetch (tests). */
export function RequestsPage({ query = {}, view = 'list', initial = null }) {
  const ref = useMemo(() => parseRef(query.ref), [query.ref]);
  const [list, setList] = useState(initial);
  const [pages, setPages] = useState([]);
  const [notice, setNotice] = useState('');
  const [picker, setPicker] = useState(false);
  const [form, setForm] = useState(() => ({
    type: 'text',
    title: '',
    description: '',
    pageUrl: ref?.route || '/',
    priority: 'normal',
    attachments: [],
    elementRef: ref,
  }));
  useEffect(() => {
    if (initial) return undefined;
    let gone = false;
    api.get('/change-requests', { quiet: true }).then((data) => { if (!gone) setList(data); }).catch(() => { if (!gone) setList({ items: [], quota: null }); });
    api.get('/pages', { quiet: true }).then((data) => {
      if (gone) return;
      const rows = Array.isArray(data) ? data : [];
      setPages(rows.map((row) => (typeof row === 'string' ? row : row?.route || row?.path || '')).filter(Boolean));
    }).catch(() => {});
    return () => { gone = true; };
  }, [initial]);
  const pageChoices = [form.pageUrl, ...pages.filter((page) => page !== form.pageUrl)];
  const items = Array.isArray(list?.items) ? list.items : [];
  async function send(event) {
    event.preventDefault();
    const body = {
      type: form.type,
      title: form.title,
      description: form.description,
      pageUrl: form.pageUrl,
      priority: form.priority,
      attachments: form.attachments,
    };
    if (form.elementRef) body.elementRef = form.elementRef;
    try {
      const result = await api.post('/change-requests', body, { quiet: true });
      setNotice(result?.queued ? t('requests.queued') : t('requests.sent'));
      const next = await api.get('/change-requests', { quiet: true });
      setList(next);
    }
    catch {
      setNotice(t('requests.error'));
    }
  }
  return (
    <div className="space-y-6">
      <h1 className="text-xl font-semibold text-neutral-900">{t('requests.title')}</h1>
      {list?.quota ? <p data-request-meter="">{meterText(list.quota)}</p> : null}
      <form onSubmit={send} className="space-y-3" data-request-view={view}>
        <h2 className="text-base font-medium text-neutral-900">{t('requests.new')}</h2>
        <label className="block text-sm text-neutral-700">
          {t('requests.type')}
          <select className="mt-1 w-full rounded-md border border-neutral-200 px-3 py-2" value={form.type} onChange={(event) => setForm({ ...form, type: event.target.value })}>
            {TYPES.map((type) => <option key={type} value={type}>{t(`requests.type.${type}`)}</option>)}
          </select>
        </label>
        <label className="block text-sm text-neutral-700">
          {t('requests.field.title')}
          <input className="mt-1 w-full rounded-md border border-neutral-200 px-3 py-2" value={form.title} onChange={(event) => setForm({ ...form, title: event.target.value })} />
        </label>
        <label className="block text-sm text-neutral-700">
          {t('requests.field.description')}
          <textarea className="mt-1 w-full rounded-md border border-neutral-200 px-3 py-2" rows={4} value={form.description} onChange={(event) => setForm({ ...form, description: event.target.value })} />
        </label>
        <label className="block text-sm text-neutral-700">
          {t('requests.field.page')}
          <select className="mt-1 w-full rounded-md border border-neutral-200 px-3 py-2" value={form.pageUrl} onChange={(event) => setForm({ ...form, pageUrl: event.target.value })} data-request-page={form.pageUrl}>
            {pageChoices.map((page) => <option key={page} value={page}>{page}</option>)}
          </select>
        </label>
        <label className="block text-sm text-neutral-700">
          {t('requests.field.priority')}
          <select className="mt-1 w-full rounded-md border border-neutral-200 px-3 py-2" value={form.priority} onChange={(event) => setForm({ ...form, priority: event.target.value })}>
            <option value="normal">{t('requests.priority.normal')}</option>
            <option value="urgent">{t('requests.priority.urgent')}</option>
          </select>
        </label>
        {form.elementRef ? <p data-request-ref={form.elementRef.selectorKey}>{form.elementRef.selectorKey}</p> : null}
        <div className="flex flex-wrap gap-2">
          {form.attachments.map((url) => <span key={url} className="text-sm text-neutral-600">{url}</span>)}
        </div>
        <button type="button" className="rounded-md border border-neutral-200 px-3 py-2 text-sm" onClick={() => setPicker(true)}>{t('requests.attach')}</button>
        <button type="submit" className="rounded-md bg-neutral-900 px-3 py-2 text-sm text-white">{t('requests.send')}</button>
        {notice ? <p>{notice}</p> : null}
      </form>
      <section>
        <h2 className="text-base font-medium text-neutral-900">{t('requests.list')}</h2>
        {items.length === 0 ? <p>{t('requests.empty')}</p> : (
          <ul className="mt-2 space-y-2">
            {items.map((item) => (
              <li key={item.id} className="rounded-md border border-neutral-200 px-3 py-2">
                <p>{item.title}</p>
                <p className="text-sm text-neutral-600">{item.status}</p>
              </li>
            ))}
          </ul>
        )}
      </section>
      {picker ? (
        <MediaPicker open title={t('requests.pickMedia')} onClose={() => setPicker(false)} onPick={(item) => {
          const url = String(item?.url || '');
          if (url && !form.attachments.includes(url) && form.attachments.length < 10) setForm({ ...form, attachments: [...form.attachments, url] });
        }} />
      ) : null}
    </div>
  );
}
