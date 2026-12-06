/** Blog list at #/blog. Search, status and category run on the loaded posts. */
import { useEffect, useRef, useState } from 'react';
import { api } from '../../api.js';
import { navigate } from '../../app/router.js';
import { useT } from '../../i18n/index.js';
import { statusMap } from '../../i18n/status.js';
import { Badge, Banner, Button, DataTable, EmptyState, Select, Skeleton, StatusBadge } from '../../ui/index.js';
import { filterPosts, listQuery, taxonomyOf } from './posts-model.js';
import './texts.js';

async function defaultLoad() {
  const data = await api.get('/admin/posts', { quiet: true });
  return Array.isArray(data) ? data : [];
}

/**
 * The post table. `load` defaults to GET /admin/posts.
 * A failed first load calls onFail so the screen can show the previous form.
 * @param {object} [props]
 * @param {() => Promise<object[]>} [props.load]
 * @param {(error: Error) => void} [props.onFail]
 */
export function PostsPage({ load = defaultLoad, onFail, autoPosts = false }) {
  const { t, fmt } = useT();
  const failRef = useRef(onFail);
  failRef.current = onFail;
  const seen = useRef(false);
  const [posts, setPosts] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('all');
  const [category, setCategory] = useState('');

  useEffect(() => {
    let live = true;
    setLoading(true);
    Promise.resolve()
      .then(() => load())
      .then((data) => {
        if (!live) return;
        seen.current = true;
        setPosts(Array.isArray(data) ? data : []);
        setError(null);
        setLoading(false);
      })
      .catch((err) => {
        if (!live) return;
        if (Number(err?.status) !== 401 && !seen.current && failRef.current) {
          failRef.current(err);
          return;
        }
        setError(err);
        setLoading(false);
      });
    return () => { live = false; };
  }, [load, attempt]);

  if (loading && !posts) return <Skeleton lines={6} />;

  const list = Array.isArray(posts) ? posts : [];
  const query = listQuery({ q, status, category });
  const rows = filterPosts(list, query);
  const taxonomy = taxonomyOf(list);
  const filtering = Boolean(query.q || query.status !== 'all' || query.category);
  const map = statusMap('post');
  const chips = [
    { id: 'all', label: t('blog.list.all') },
    { id: 'draft', label: t('status.post.draft') },
    { id: 'pending', label: t('status.post.pending') },
    { id: 'scheduled', label: t('status.post.scheduled') },
    { id: 'published', label: t('status.post.published') },
  ];
  const columns = [
    {
      key: 'title',
      label: t('blog.list.title'),
      primary: true,
      render: (row) => <a href={`#/blog/${encodeURIComponent(row.id)}`}>{row.title}</a>,
    },
    {
      key: 'status',
      label: t('blog.list.status'),
      render: (row) => (
        <span className="inline-flex flex-wrap items-center gap-1">
          <StatusBadge status={row.status} map={map} />
          {row.status === 'pending' ? <Badge tone="warning">{t('blog.list.waiting')}</Badge> : null}
        </span>
      ),
    },
    { key: 'author', label: t('blog.list.author'), render: (row) => row.authorName || '–' },
    { key: 'categories', label: t('blog.list.categories'), render: (row) => (row.categories || []).join(', ') || '–' },
    { key: 'updated', label: t('blog.list.updated'), render: (row) => fmt.dateTime(row.updatedAt) || '–' },
  ];

  return (
    <div data-screen="posts">
      <AutoPostsSetting active={autoPosts === true} />
      <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
        <Select
          label={t('blog.list.category')}
          value={category}
          placeholder={t('blog.list.allCategories')}
          options={taxonomy.categories.map((name) => ({ value: name, label: name }))}
          onChange={setCategory}
        />
        <Button variant="primary" onClick={() => navigate('/blog/new')}>{t('blog.list.new')}</Button>
      </div>
      {error ? (
        <Banner tone="danger" className="mb-3" action={<Button onClick={() => setAttempt((n) => n + 1)}>{t('blog.list.retry')}</Button>}>
          {error?.message || t('blog.list.loadFailed')}
        </Banner>
      ) : null}
      <DataTable
        label={t('blog.list.table')}
        columns={columns}
        rows={rows}
        search={{
          label: t('blog.list.search'),
          placeholder: t('blog.list.searchPlaceholder'),
          value: q,
          onChange: setQ,
        }}
        filters={{ label: t('blog.list.filters'), chips, value: status, onChange: setStatus }}
        empty={(
          <EmptyState
            title={filtering ? t('blog.list.noMatchTitle') : t('blog.list.emptyTitle')}
            text={filtering ? t('blog.list.noMatchText') : t('blog.list.emptyText')}
          />
        )}
      />
    </div>
  );
}

/**
 * How many finished posts may go out in a week. Rendered only when this site pulls posts.
 * The hooks always run; a site without the feature never asks for the setting.
 * @param {{active: boolean}} props
 */
function AutoPostsSetting({ active }) {
  const { t } = useT();
  const [setting, setSetting] = useState(null);
  const [value, setValue] = useState('1');
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!active) return undefined;
    let live = true;
    api.get('/admin/blog/auto', { quiet: true })
      .then((data) => {
        if (!live) return;
        if (data && data.enabled === true) {
          setSetting({ enabled: true, postsPerWeek: data.postsPerWeek });
          if ([0, 1, 2, 3].includes(data.postsPerWeek)) setValue(String(data.postsPerWeek));
        } else {
          setSetting({ enabled: false });
        }
      })
      .catch(() => {
        if (live) setSetting({ enabled: false });
      });
    return () => { live = false; };
  }, [active]);

  if (!active || setting?.enabled !== true) return null;

  async function save(event) {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    setNote('');
    try {
      const saved = await api.put('/admin/blog/auto', { postsPerWeek: Number(value) }, { quiet: true });
      if ([0, 1, 2, 3].includes(saved?.postsPerWeek)) setValue(String(saved.postsPerWeek));
      setNote(t('blog.auto.saved'));
    } catch {
      setNote(t('blog.auto.saveFailed'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className="mb-3 flex flex-wrap items-end gap-2" onSubmit={save} data-setting="posts-per-week">
      <Select
        label={t('blog.auto.perWeek')}
        hint={t('blog.auto.hint')}
        value={value}
        options={[0, 1, 2, 3].map((n) => ({ value: String(n), label: t(`blog.auto.n.${n}`) }))}
        onChange={setValue}
      />
      <Button type="submit" disabled={saving}>{t('blog.auto.save')}</Button>
      {note ? <p className="mb-2 text-sm text-slate-600">{note}</p> : null}
    </form>
  );
}
