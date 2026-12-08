/** Media library: upload with the rights tick, metadata, and delete after a usage check. */
import { useEffect, useMemo, useState } from 'react';
import { FileText, Film, Image as ImageIcon, Music, X } from 'lucide-react';
import { api } from '../../api.js';
import { useT } from '../../i18n/index.js';
import {
  Banner, Button, Card, Checkbox, EmptyState, Field, FilterChips, IconButton, Input, KpiTile,
  SaveBar, SearchInput, Skeleton, SupportDisclosure, Textarea, useConfirm, useDirty, useSupport, useToast,
} from '../../ui/index.js';
import {
  CREDIT_MAX, CAPTION_MAX, canDeleteMedia, clampMediaText, deletableItems, fileOverLimit,
  filterMedia, findMediaUses, formatBytes, mediaForm, setMediaField, uploadAllowed,
} from './media-model.js';
import './texts.js';

const FILTERS = ['all', 'image', 'video', 'audio', 'document'];

async function loadLibrary() {
  const data = await api.get('/media', { quiet: true });
  return {
    items: Array.isArray(data?.items) ? data.items : [],
    maxBytes: Number(data?.maxBytes) || 25 * 1024 * 1024,
  };
}

async function loadUsage() {
  const [products, posts] = await Promise.all([
    api.get('/products', { quiet: true }).catch(() => []),
    api.get('/admin/posts', { quiet: true }).catch(() => []),
  ]);
  return {
    products: Array.isArray(products) ? products : [],
    posts: Array.isArray(posts) ? posts : [],
  };
}

function KindMark({ kind }) {
  const Icon = kind === 'video' ? Film : kind === 'audio' ? Music : kind === 'document' ? FileText : ImageIcon;
  return <Icon size={28} aria-hidden="true" />;
}

function MediaThumb({ item }) {
  if (item.kind === 'image') {
    return <img src={item.url} alt="" className="h-full w-full object-cover" />;
  }
  if (item.kind === 'video') {
    return <video src={item.url} muted className="h-full w-full object-cover" />;
  }
  return (
    <span className="flex h-full w-full items-center justify-center text-muted">
      <KindMark kind={item.kind} />
    </span>
  );
}

/**
 * The media library. Pass `items` to render a fixture. Otherwise the page reads GET /media.
 * Upload is POST /media. A change is PATCH /media/:name. Delete is DELETE /media/:name
 * after products and posts are checked for the file.
 * @param {object} [props]
 * @param {object[]|undefined} [props.items]
 * @param {string} [props.problem]
 * @param {number} [props.maxBytes]
 * @param {() => Promise<{items: object[], maxBytes: number}>} [props.load]
 * @param {object} [props.actor]
 * @param {boolean} [props.support]
 */
export function MediaPage({ items: itemsProp, problem = '', maxBytes: maxProp, load = loadLibrary, actor, support = false }) {
  const { t } = useT();
  const sessionSupport = useSupport() || support === true;
  const { show } = useToast();
  const external = itemsProp !== undefined || problem !== '';
  const [items, setItems] = useState(Array.isArray(itemsProp) ? itemsProp : null);
  const [maxBytes, setMaxBytes] = useState(Number(maxProp) || 25 * 1024 * 1024);
  const [error, setError] = useState(problem);
  const [loading, setLoading] = useState(!external);
  const [attempt, setAttempt] = useState(0);
  const [filter, setFilter] = useState('all');
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState([]);
  const [selected, setSelected] = useState('');
  const [rights, setRights] = useState(false);
  const [uploadCredit, setUploadCredit] = useState('');
  const [uploadCaption, setUploadCaption] = useState('');
  const [busy, setBusy] = useState(false);
  const [ask, askDialog] = useConfirm();
  const canDelete = canDeleteMedia(actor);
  const allowed = uploadAllowed({ rights, support: sessionSupport });

  useEffect(() => {
    if (external) return undefined;
    let live = true;
    setLoading(true);
    Promise.resolve()
      .then(() => load())
      .then((data) => {
        if (!live) return;
        setItems(Array.isArray(data?.items) ? data.items : []);
        if (data?.maxBytes) setMaxBytes(Number(data.maxBytes));
        setError('');
      })
      .catch((err) => {
        if (!live) return;
        setItems(null);
        setError(err?.message || t('siteMedia.loadFailed'));
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => { live = false; };
  }, [external, load, attempt, t]);

  const list = Array.isArray(items) ? items : [];
  const visible = useMemo(() => filterMedia(list, { kind: filter, query }), [list, filter, query]);
  const selectedItem = selected ? list.find((item) => item.name === selected) || null : null;
  const total = list.reduce((sum, item) => sum + (Number(item.size) || 0), 0);
  const filtering = filter !== 'all' || Boolean(query.trim());
  const state = error && !items ? 'error' : list.length ? 'list' : 'empty';

  async function onFiles(fileList) {
    if (!uploadAllowed({ rights, support: sessionSupport })) {
      setError(t('siteMedia.rightsRequired'));
      return;
    }
    const files = Array.from(fileList || []).filter(Boolean);
    if (!files.length) return;
    const tooBig = fileOverLimit(files, maxBytes);
    if (tooBig) {
      setError(t('siteMedia.tooBig', { name: tooBig.name, size: formatBytes(maxBytes) }));
      return;
    }
    const body = new FormData();
    files.forEach((file) => body.append('files', file));
    if (rights) body.append('rightsConfirmed', 'true');
    const credit = clampMediaText(uploadCredit, CREDIT_MAX);
    const caption = clampMediaText(uploadCaption, CAPTION_MAX);
    if (credit) body.append('credit', credit);
    if (caption) body.append('caption', caption);
    setBusy(true);
    try {
      const data = await api.post('/media', body, { quiet: true });
      const added = Array.isArray(data?.items) ? data.items : [];
      setItems((current) => [...added, ...(current || [])]);
      setError('');
      show({ tone: 'success', message: t('siteMedia.uploadedDone') });
    } catch (err) {
      setError(err?.message || t('siteMedia.uploadFailed'));
    } finally {
      setBusy(false);
    }
  }

  async function askDelete(candidates) {
    const targets = deletableItems(candidates);
    if (!canDelete || !targets.length || busy) return;
    const corpus = await loadUsage();
    const uses = targets.flatMap((item) => findMediaUses(item, corpus));
    const names = targets.map((item) => item.name).join(', ');
    const where = uses.map((hit) => t(hit.kind === 'post' ? 'siteMedia.usagePost' : 'siteMedia.usageProduct', { label: hit.label })).join(', ');
    const ok = await ask({
      title: targets.length > 1 ? t('siteMedia.bulkTitle') : t('siteMedia.deleteTitle'),
      message: uses.length ? t('siteMedia.deleteUsed', { names, where }) : t('siteMedia.deleteMessage', { names }),
      confirmLabel: t('siteMedia.delete'),
      tone: 'danger',
    });
    if (!ok) return;
    setBusy(true);
    const removed = [];
    try {
      for (const item of targets) {
        await api.del(`/media/${encodeURIComponent(item.name)}`, { quiet: true });
        removed.push(item.name);
      }
      setError('');
    } catch (err) {
      setError(err?.message || t('siteMedia.saveFailed'));
    } finally {
      if (removed.length) {
        setItems((current) => (current || []).filter((item) => !removed.includes(item.name)));
        setPicked((namesNow) => namesNow.filter((name) => !removed.includes(name)));
        setSelected((name) => (removed.includes(name) ? '' : name));
      }
      setBusy(false);
    }
  }

  async function patchItem(name, patch) {
    const data = await api.patch(`/media/${encodeURIComponent(name)}`, patch, { quiet: true });
    const next = data?.item;
    if (next?.name) {
      setItems((current) => (current || []).map((item) => (item.name === name ? next : item)));
      setSelected(next.name);
      show({ tone: 'success', message: t('siteMedia.saved') });
    }
    return next;
  }

  if (loading && !items) return <Skeleton lines={6} />;
  if (error && !items) {
    return (
      <div data-screen="media" data-state="error" className="min-w-0 max-w-full">
        <Banner tone="danger" action={external ? null : <Button onClick={() => setAttempt((n) => n + 1)}>{t('siteMedia.retry')}</Button>}>
          {error}
        </Banner>
      </div>
    );
  }

  const pickedItems = list.filter((item) => picked.includes(item.name));

  return (
    <div data-screen="media" data-state={state} className="min-w-0 max-w-full space-y-4">
      {askDialog}
      <p className="text-sm text-muted">{t('siteMedia.intro', { count: list.length, size: formatBytes(total) })}</p>
      <div className="grid grid-cols-2 gap-3">
        <KpiTile label={t('siteMedia.kpiFiles')} value={String(list.length)} />
        <KpiTile label={t('siteMedia.kpiSize')} value={formatBytes(total)} />
      </div>
      <Card title={t('siteMedia.uploadTitle')}>
        <div
          className="space-y-3"
          onDragOver={(event) => event.preventDefault()}
          onDrop={(event) => {
            event.preventDefault();
            void onFiles(event.dataTransfer?.files);
          }}
        >
          <p className="text-sm text-fg">{t('siteMedia.drop')}</p>
          <p className="text-xs text-muted">{t('siteMedia.limits', { size: formatBytes(maxBytes) })}</p>
          <Checkbox label={t('siteMedia.rights')} hint={t('siteMedia.rightsHint')} checked={rights} onChange={setRights} />
          <SupportDisclosure>
            <p>{t('siteMedia.supportUpload')}</p>
          </SupportDisclosure>
          <Input
            id="upload-credit"
            label={t('siteMedia.credit')}
            hint={t('siteMedia.creditHint')}
            value={uploadCredit}
            maxLength={CREDIT_MAX}
            onChange={(value) => setUploadCredit(clampMediaText(value, CREDIT_MAX))}
          />
          <Textarea
            id="upload-caption"
            label={t('siteMedia.caption')}
            hint={t('siteMedia.captionHint')}
            value={uploadCaption}
            maxLength={CAPTION_MAX}
            rows={3}
            onChange={(value) => setUploadCaption(clampMediaText(value, CAPTION_MAX))}
          />
          <Field label={t('siteMedia.file')} id="upload-file">
            {(control) => (
              <input
                {...control}
                type="file"
                multiple
                disabled={!allowed || busy}
                onChange={(event) => {
                  const files = event.target.files;
                  event.target.value = '';
                  void onFiles(files);
                }}
                className="block w-full max-w-full text-sm text-fg"
              />
            )}
          </Field>
        </div>
      </Card>
      {error ? <Banner tone="danger">{error}</Banner> : null}
      <div className="flex min-w-0 flex-col gap-3">
        <FilterChips
          label={t('siteMedia.filters')}
          chips={FILTERS.map((id) => ({ id, label: t(`siteMedia.filter.${id}`) }))}
          value={filter}
          onChange={setFilter}
        />
        <SearchInput label={t('siteMedia.search')} placeholder={t('siteMedia.searchPlaceholder')} value={query} onChange={setQuery} className="max-w-full" />
      </div>
      {canDelete && pickedItems.length ? (
        <div role="region" aria-label={t('siteMedia.selectedRegion')} className="flex flex-wrap items-center gap-2">
          <span className="text-sm text-fg">{t('siteMedia.selected', { count: pickedItems.length })}</span>
          <Button variant="danger-soft" disabled={busy} onClick={() => { void askDelete(pickedItems); }}>{t('siteMedia.delete')}</Button>
        </div>
      ) : null}
      <div className={`grid min-w-0 gap-4 ${selectedItem ? 'lg:grid-cols-[minmax(0,1fr)_20rem]' : ''}`}>
        <div className="min-w-0">
          {visible.length ? (
            <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
              {visible.map((item) => {
                const on = selected === item.name;
                const chosen = picked.includes(item.name);
                return (
                  <li key={item.name} className="min-w-0 space-y-1" data-file={item.name}>
                    {canDelete && item.origin !== 'site' ? (
                      <Checkbox
                        label={t('siteMedia.select', { name: item.name })}
                        checked={chosen}
                        onChange={(checked) => setPicked((names) => (checked ? [...names, item.name] : names.filter((name) => name !== item.name)))}
                      />
                    ) : null}
                    <button
                      type="button"
                      aria-pressed={on}
                      onClick={() => setSelected(on ? '' : item.name)}
                      className={`cms-focus w-full overflow-hidden rounded-cms border text-left ${on ? 'border-2 border-accent' : 'border-subtle'}`}
                    >
                      <span className="block aspect-square bg-surface-2">
                        <MediaThumb item={item} />
                      </span>
                      <span className="block px-2 py-1">
                        <span className="block truncate text-xs text-fg">{item.name}</span>
                        <span className="block text-[11px] text-muted">{formatBytes(item.size)}</span>
                        {item.width && item.height ? <span className="block text-[11px] text-muted">{item.width} × {item.height}</span> : null}
                        {item.credit || item.caption ? <span className="block truncate text-[11px] text-muted">{item.credit || item.caption}</span> : null}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : (
            <EmptyState
              title={filtering ? t('siteMedia.noMatchTitle') : t('siteMedia.emptyTitle')}
              text={filtering ? t('siteMedia.noMatchText') : t('siteMedia.emptyText')}
            />
          )}
        </div>
        {selectedItem ? (
          <MediaEditor
            key={selectedItem.name}
            item={selectedItem}
            canDelete={canDelete}
            busy={busy}
            onPatch={patchItem}
            onDelete={() => askDelete([selectedItem])}
            onClose={() => setSelected('')}
          />
        ) : null}
      </div>
    </div>
  );
}

function MediaEditor({ item, canDelete, busy, onPatch, onDelete, onClose }) {
  const { t, fmt } = useT();
  const { show } = useToast();
  const base = useMemo(() => mediaForm(item), [item]);
  const [form, setForm] = useState(base);
  const [saving, setSaving] = useState(false);
  const [copied, setCopied] = useState(false);
  const dirty = useDirty(base, form);
  const locked = item.origin === 'site';
  const absolute = typeof window !== 'undefined' && item.url ? `${window.location.origin}${item.url}` : String(item.url || '');
  const kind = ['image', 'video', 'audio', 'document'].includes(item.kind) ? item.kind : 'other';

  async function save() {
    if (locked || saving) return;
    setSaving(true);
    try {
      await onPatch(item.name, {
        alt: form.alt,
        rename: form.name !== item.name ? form.name : undefined,
        credit: form.credit,
        caption: form.caption,
        rightsConfirmed: form.rights,
      });
    } catch (err) {
      show({ tone: 'danger', message: err?.message || t('siteMedia.saveFailed') });
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card
      title={t('siteMedia.details')}
      actions={<IconButton label={t('siteMedia.close')} icon={X} onClick={onClose} />}
    >
      <div className="space-y-3">
        {!locked ? <SaveBar dirty={dirty} saving={saving} onSave={() => { void save(); }} onDiscard={() => setForm(base)} /> : null}
        <div className="aspect-video overflow-hidden rounded-cms-sm bg-surface-2">
          {item.kind === 'video' ? <video src={item.url} controls className="h-full w-full" /> : item.kind === 'audio' ? <audio src={item.url} controls className="mt-8 w-full" /> : <MediaThumb item={item} />}
        </div>
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
          <dt className="text-muted">{t('siteMedia.type')}</dt>
          <dd className="break-words text-fg">{t(`siteMedia.kind.${kind}`)}{item.mime ? ` · ${item.mime}` : ''}</dd>
          <dt className="text-muted">{t('siteMedia.size')}</dt>
          <dd className="text-fg">{formatBytes(item.size)}</dd>
          <dt className="text-muted">{t('siteMedia.dimensions')}</dt>
          <dd className="text-fg">{item.width && item.height ? `${item.width} × ${item.height}` : t('sitePages.none')}</dd>
          <dt className="text-muted">{item.origin === 'site' ? t('siteMedia.fromSite') : t('siteMedia.uploaded')}</dt>
          <dd className="text-fg">{item.origin === 'site' ? t('siteMedia.fromSite') : (item.createdAt ? fmt.date(item.createdAt) : t('sitePages.none'))}</dd>
          {item.uploadedBy ? (
            <>
              <dt className="text-muted">{t('siteMedia.by')}</dt>
              <dd className="break-words text-fg">{item.uploadedBy}</dd>
            </>
          ) : null}
        </dl>
        <p className="text-sm text-fg">{item.rightsConfirmed ? t('siteMedia.rightsYes') : t('siteMedia.rightsNo')}</p>
        {item.rightsConfirmed ? (
          <SupportDisclosure>
            <p>{t('siteMedia.supportRights', { by: item.rightsConfirmed.by || '', at: item.rightsConfirmed.at || '' })}</p>
          </SupportDisclosure>
        ) : null}
        <div className="flex items-end gap-2">
          <Input label={t('siteMedia.url')} value={absolute} readOnly onChange={() => {}} className="min-w-0 flex-1" />
          <Button
            onClick={() => {
              const write = navigator.clipboard?.writeText?.(absolute);
              Promise.resolve(write).then(() => {
                setCopied(true);
                show({ tone: 'success', message: t('siteMedia.copied') });
              }).catch(() => setCopied(false));
            }}
          >
            {copied ? t('siteMedia.copied') : t('siteMedia.copy')}
          </Button>
        </div>
        {locked ? <p className="text-sm text-muted">{t('siteMedia.siteLocked')}</p> : (
          <>
            <Input label={t('siteMedia.fileName')} value={form.name} onChange={(value) => setForm((current) => setMediaField(current, 'name', value))} />
            <Input label={t('siteMedia.alt')} value={form.alt} onChange={(value) => setForm((current) => setMediaField(current, 'alt', value))} />
            <Input label={t('siteMedia.credit')} hint={t('siteMedia.creditHint')} value={form.credit} maxLength={CREDIT_MAX} onChange={(value) => setForm((current) => setMediaField(current, 'credit', value))} />
            <Textarea label={t('siteMedia.caption')} hint={t('siteMedia.captionHint')} value={form.caption} maxLength={CAPTION_MAX} rows={3} onChange={(value) => setForm((current) => setMediaField(current, 'caption', value))} />
            <Checkbox label={t('siteMedia.rights')} checked={form.rights} onChange={(value) => setForm((current) => setMediaField(current, 'rights', value))} />
            {canDelete ? <Button variant="danger-soft" disabled={busy || saving} onClick={() => { void onDelete(); }}>{t('siteMedia.delete')}</Button> : null}
          </>
        )}
      </div>
    </Card>
  );
}

