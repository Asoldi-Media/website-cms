/** Blog editor: one rich-text document, approval, preview and revisions. Claims are read and never written. */
import { Component, useEffect, useRef, useState } from 'react';
import { api } from '../../api.js';
import { navigate, setLeaveAsk } from '../../app/router.js';
import { useT } from '../../i18n/index.js';
import { statusMap } from '../../i18n/status.js';
import {
  Banner,
  Button,
  Card,
  DateInput,
  Input,
  Modal,
  Page,
  RichTextMini,
  SaveBar,
  Select,
  Skeleton,
  Stack,
  StatusBadge,
  TagPicker,
  Textarea,
  useConfirm,
  useDirty,
  useToast,
} from '../../ui/index.js';
import { MediaPicker } from '../shared/MediaPanel.jsx';
import { appendImage } from './blocks-convert.js';
import {
  approvalView,
  blankPost,
  canPublish,
  formFromPost,
  payloadFromForm,
  runApproval,
  taxonomyOf,
  validateForm,
} from './posts-model.js';
import './texts.js';

function copyForm(form) {
  return JSON.parse(JSON.stringify(form));
}

function pageOrigin() {
  try {
    const loc = globalThis.location;
    if (loc?.origin && loc.origin !== 'null') return loc.origin;
    if (loc?.href) return new URL(loc.href).origin;
  } catch {
    /* no location while the module is imported under node */
  }
  return '';
}

function splitWhen(value) {
  const text = String(value || '');
  const [date, time] = text.split('T');
  return { date: date || '', time: (time || '').slice(0, 5) };
}

function joinWhen(date, time) {
  if (!date) return '';
  return `${date}T${(time || '00:00').slice(0, 5)}`;
}

function approvalText(post, view, t, fmt) {
  if (view.state === 'rejected') return t('blog.editor.approvalRejected', { note: view.note || '' });
  if (view.state === 'pending') {
    const date = fmt.dateTime(post?.approval?.requestedAt) || '';
    const name = post?.approval?.requestedBy || '';
    if (date || name) return t('blog.editor.approvalWaiting', { date, name });
    return t('blog.list.waiting');
  }
  if (view.state === 'approved') return t('blog.editor.approvalApproved');
  if (post?.status === 'scheduled') return t('status.post.scheduled');
  if (post?.status === 'published') return t('status.post.published');
  return t('blog.editor.approvalDraft');
}

class ContentField extends Component {
  constructor(props) {
    super(props);
    this.state = { failed: false };
  }

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (this.state.failed) {
      return <Textarea label={this.props.label} value={this.props.value} onChange={this.props.onChange} />;
    }
    return <RichTextMini label={this.props.label} value={this.props.value} onChange={this.props.onChange} />;
  }
}

/**
 * Reads a regulated post's sign-off. Renders nothing when the post has no claims.
 * @param {object} props
 * @param {object} [props.post]
 */
export function ClaimsSlot({ post }) {
  const { t } = useT();
  const claims = post?.claims;
  const regulated = Boolean(claims && claims.regulated);
  return (
    <div data-slot="claims">
      {regulated ? (
        <Banner
          tone={claims.signoff ? 'success' : 'warning'}
          title={claims.signoff ? t('blog.editor.claimsSigned') : t('blog.editor.claimsNeeded')}
        >
          {claims.signoff
            ? t('blog.editor.claimsSignedText', { by: claims.signoff.by || '' })
            : t('blog.editor.claimsNeededText')}
        </Banner>
      ) : null}
    </div>
  );
}

async function defaultLoad(postId) {
  const posts = await api.get('/admin/posts', { quiet: true });
  const list = Array.isArray(posts) ? posts : [];
  const post = postId ? list.find((item) => String(item?.id) === String(postId)) || null : null;
  return { post, posts: list };
}

function defaultSave(payload, existingId) {
  if (existingId) return api.put(`/admin/posts/${encodeURIComponent(existingId)}`, payload, { quiet: true });
  return api.post('/admin/posts', payload, { quiet: true });
}

const defaultActions = {
  preview(current, hours) {
    return api.post(`/admin/posts/${encodeURIComponent(current.id)}/preview-link`, { hours: Number(hours) || 24 }, { quiet: true });
  },
  submit(current) {
    return api.post(`/admin/posts/${encodeURIComponent(current.id)}/submit`, {}, { quiet: true });
  },
  approve(current) {
    return api.post(`/admin/posts/${encodeURIComponent(current.id)}/approve`, {}, { quiet: true });
  },
  reject(current, note) {
    return api.post(`/admin/posts/${encodeURIComponent(current.id)}/reject`, { note: note || '' }, { quiet: true });
  },
  revisions(current) {
    return api.get(`/admin/posts/${encodeURIComponent(current.id)}/revisions`, { quiet: true });
  },
  restore(current, n) {
    return api.post(`/admin/posts/${encodeURIComponent(current.id)}/revisions/${encodeURIComponent(n)}/restore`, {}, { quiet: true });
  },
  remove(current) {
    return api.del(`/admin/posts/${encodeURIComponent(current.id)}`, { quiet: true });
  },
};

/**
 * #/blog/new and #/blog/:id.
 * @param {object} props
 * @param {object} props.ctx
 * @param {string|null} [props.id]
 * @param {(id: string|null) => Promise<{post: object|null, posts: object[]}>} [props.load]
 * @param {(payload: object, id: string) => Promise<object>} [props.save]
 * @param {object} [props.actions]
 * @param {(error: Error) => void} [props.onFail]
 */
export function PostEditor({ ctx, id, load, save, actions, onFail }) {
  const { t, fmt } = useT();
  const toast = useToast();
  const [ask, confirmElement] = useConfirm();
  const [form, setForm] = useState(null);
  const [initial, setInitial] = useState(null);
  const [post, setPost] = useState(null);
  const [posts, setPosts] = useState([]);
  const [revisions, setRevisions] = useState([]);
  const [loading, setLoading] = useState(true);
  const [missing, setMissing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [busy, setBusy] = useState(false);
  const [banner, setBanner] = useState('');
  const [statusLine, setStatusLine] = useState('');
  const [tried, setTried] = useState(false);
  const [picker, setPicker] = useState('');
  const [hours, setHours] = useState('24');
  const [preview, setPreview] = useState(null);
  const [rejectOpen, setRejectOpen] = useState(false);
  const [rejectNote, setRejectNote] = useState('');
  const failRef = useRef(onFail);
  failRef.current = onFail;
  const actionsRef = useRef(actions);
  actionsRef.current = actions;
  const dirty = useDirty(initial, form);
  const savedId = id || post?.id || '';

  function currentActions() {
    return { ...defaultActions, ...(actionsRef.current || {}) };
  }

  function applyServerPost(saved) {
    if (!saved || typeof saved !== 'object') return;
    const next = formFromPost(saved);
    setPost(saved);
    setForm(next);
    setInitial(copyForm(next));
  }

  useEffect(() => {
    if (!dirty) return undefined;
    // shortcut: cleanup drops the shell's leave question, upgrade when the router can stack ask functions
    setLeaveAsk(() => ask({
      title: t('leave.title'),
      message: t('leave.text'),
      confirmLabel: t('leave.confirm'),
      cancelLabel: t('leave.cancel'),
      tone: 'danger',
    }));
    return () => setLeaveAsk(null);
  }, [dirty, ask, t]);

  useEffect(() => {
    let live = true;
    setLoading(true);
    setMissing(false);
    const run = load || defaultLoad;
    Promise.resolve()
      .then(() => run(id || null))
      .then((data) => {
        if (!live) return;
        const loaded = data?.post || null;
        if (id && !loaded) {
          setMissing(true);
          setLoading(false);
          return;
        }
        const next = loaded ? formFromPost(loaded) : blankPost(ctx?.actor);
        setPost(loaded);
        setPosts(Array.isArray(data?.posts) ? data.posts : []);
        setForm(next);
        setInitial(copyForm(next));
        setBanner('');
        setPreview(null);
        setLoading(false);
      })
      .catch((error) => {
        if (!live) return;
        if (Number(error?.status) !== 401 && failRef.current) {
          failRef.current(error);
          return;
        }
        setBanner(error?.message || t('blog.editor.loadFailed'));
        setLoading(false);
      });
    return () => { live = false; };
  }, [id, load, t, ctx?.actor]);

  const revisionsId = post && !missing && !loading ? savedId : '';
  useEffect(() => {
    if (!revisionsId) {
      setRevisions([]);
      return undefined;
    }
    let live = true;
    Promise.resolve()
      .then(() => currentActions().revisions({ id: revisionsId }))
      .then((rows) => { if (live) setRevisions(Array.isArray(rows) ? rows : []); })
      .catch(() => { if (live) setRevisions([]); });
    return () => { live = false; };
  }, [revisionsId]);

  function patch(partial) {
    setForm((current) => (current ? { ...current, ...partial } : current));
  }

  async function persist() {
    if (!form || saving) return;
    const problems = validateForm(form);
    setTried(true);
    if (problems.length) return;
    if (form.status === 'published' && !canPublish(form, post)) return;
    setSaving(true);
    setBanner('');
    try {
      const payload = payloadFromForm(form, post?.blocks || []);
      const existing = id || '';
      const saved = save ? await save(payload, existing) : await defaultSave(payload, existing);
      toast.show({ tone: 'success', message: t('blog.editor.saved') });
      setStatusLine(t('blog.editor.saved'));
      if (saved && saved.id) {
        applyServerPost(saved);
        if (!existing) navigate(`/blog/${encodeURIComponent(saved.id)}`, { replace: true });
      } else {
        setInitial(copyForm(form));
      }
    } catch (error) {
      setBanner(error?.message || t('blog.editor.saveFailed'));
    } finally {
      setSaving(false);
    }
  }

  async function runAction(kind, note) {
    if (busy) return;
    const current = post && post.id ? post : null;
    if (!current) {
      setBanner(t('blog.editor.saveFirst'));
      return;
    }
    setBusy(true);
    setBanner('');
    const result = await runApproval(currentActions(), current, kind, note);
    setBusy(false);
    if (result.message) {
      setBanner(result.message);
      return;
    }
    applyServerPost(result.post);
    if (kind === 'approve') setStatusLine(t('blog.editor.approvedDone'));
    else if (kind === 'reject') setStatusLine(t('blog.editor.rejectedDone'));
    else setStatusLine(t('blog.editor.submitted'));
  }

  async function onDelete() {
    if (!savedId) return;
    const ok = await ask({
      title: t('blog.editor.deleteTitle'),
      message: t('blog.editor.deleteText'),
      confirmLabel: t('blog.editor.deleteConfirm'),
      tone: 'danger',
    });
    if (!ok) return;
    try {
      await currentActions().remove({ id: savedId });
      toast.show({ tone: 'success', message: t('blog.editor.deleted') });
      navigate('/blog', { replace: true });
    } catch (error) {
      setBanner(error?.message || t('blog.editor.saveFailed'));
    }
  }

  async function onRestore(n) {
    const ok = await ask({
      title: t('blog.editor.restoreTitle'),
      message: t('blog.editor.restoreText'),
      confirmLabel: t('blog.editor.restoreConfirm'),
      tone: 'danger',
    });
    if (!ok) return;
    try {
      const restored = await currentActions().restore({ id: savedId }, n);
      applyServerPost(restored);
      const rows = await currentActions().revisions(restored && restored.id ? restored : { id: savedId });
      setRevisions(Array.isArray(rows) ? rows : []);
      setStatusLine(t('blog.editor.restored'));
      setBanner('');
    } catch (error) {
      setBanner(error?.message || t('blog.editor.saveFailed'));
    }
  }

  async function onPreview() {
    if (!savedId) return;
    setBanner('');
    try {
      const data = await currentActions().preview({ id: savedId }, hours);
      const path = String(data?.url || '');
      setPreview({
        url: `${pageOrigin()}${path.startsWith('/') ? path : `/${path}`}`,
        expiresAt: data?.expiresAt || '',
      });
      setStatusLine(t('blog.editor.previewReady'));
    } catch (error) {
      setBanner(error?.message || t('blog.editor.saveFailed'));
    }
  }

  async function onCopy() {
    if (!preview?.url) return;
    try {
      await navigator.clipboard.writeText(preview.url);
      setStatusLine(t('blog.editor.previewCopied'));
    } catch {
      setBanner(t('blog.editor.previewCopyFailed'));
    }
  }

  async function confirmReject() {
    const note = rejectNote.slice(0, 300);
    setRejectOpen(false);
    await runAction('reject', note);
  }

  const title = id ? t('blog.editor.titleEdit') : t('blog.editor.titleNew');
  if (loading || !form) {
    return (
      <Page title={title} back={{ href: '#/blog', label: t('blog.editor.back') }}>
        {missing || banner ? <Banner tone="danger">{banner || t('blog.editor.missing')}</Banner> : <Skeleton />}
        {confirmElement}
      </Page>
    );
  }

  const view = approvalView({ ...post, status: post?.status || form.status }, ctx?.actor);
  const publishable = canPublish(form, post);
  const issues = tried ? validateForm(form) : [];
  const fieldError = (field, key) => (issues.some((item) => item.field === field) ? t(key) : undefined);
  const excerptError = form.excerpt.length > 300 ? t('blog.editor.excerptTooLong') : fieldError('excerpt', 'blog.editor.excerptTooLong');
  const when = splitWhen(form.scheduledAt);
  const taxonomy = taxonomyOf(posts);
  const map = statusMap('post');
  const statusOptions = [
    { value: 'draft', label: t('status.post.draft') },
    { value: 'scheduled', label: t('status.post.scheduled') },
    { value: 'published', label: t('status.post.published'), disabled: !publishable },
  ];
  if (form.status === 'pending') statusOptions.unshift({ value: 'pending', label: t('status.post.pending') });
  const hourOptions = [
    { value: '1', label: t('blog.hours.1') },
    { value: '24', label: t('blog.hours.24') },
    { value: '168', label: t('blog.hours.168') },
  ];
  const authHeaders = ctx?.authHeaders || (() => ({}));

  return (
    <Page
      title={form.title.trim() || title}
      back={{ href: '#/blog', label: t('blog.editor.back') }}
      actions={savedId ? <Button variant="danger-soft" onClick={onDelete}>{t('blog.editor.delete')}</Button> : null}
    >
      <div data-screen="post-editor">
        <p role="status" aria-live="polite">{statusLine}</p>
        <SaveBar dirty={dirty} saving={saving} onSave={persist} onDiscard={() => initial && setForm(copyForm(initial))} />
        {banner ? <Banner tone="danger">{banner}</Banner> : null}
        {confirmElement}
        <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
          <Stack gap={4}>
            <Card title={t('blog.editor.basics')}>
              <Stack gap={3}>
                <Input label={t('blog.editor.title')} value={form.title} required error={fieldError('title', 'blog.editor.titleRequired')} onChange={(value) => patch({ title: value })} />
                <Input label={t('blog.editor.slug')} hint={t('blog.editor.slugHint')} value={form.slug} onChange={(value) => patch({ slug: value })} />
                <Textarea label={t('blog.editor.excerpt')} hint={t('blog.editor.excerptHint', { count: form.excerpt.length })} value={form.excerpt} error={excerptError} rows={3} onChange={(value) => patch({ excerpt: value })} />
              </Stack>
            </Card>
            <Card title={t('blog.editor.content')} actions={<Button onClick={() => setPicker('body')}>{t('blog.editor.insertImage')}</Button>}>
              <Stack gap={3}>
                <ContentField label={t('blog.editor.content')} value={form.html} onChange={(html) => patch({ html })} />
                {post?.readingMinutes ? <p className="text-sm text-muted">{t('blog.editor.reading', { minutes: post.readingMinutes })}</p> : null}
              </Stack>
            </Card>
            <Card title={t('blog.editor.cover')}>
              <Stack gap={3}>
                {form.featuredImage ? <img src={form.featuredImage} alt="" className="h-24 w-24 rounded-cms object-cover" /> : null}
                <Stack direction="row" gap={2}>
                  <Button onClick={() => setPicker('cover')}>{t('blog.editor.coverChoose')}</Button>
                  {form.featuredImage ? <Button onClick={() => patch({ featuredImage: '' })}>{t('blog.editor.coverRemove')}</Button> : null}
                </Stack>
              </Stack>
            </Card>
          </Stack>
          <Stack gap={4}>
            <Card title={t('blog.editor.approval')}>
              <Stack gap={3}>
                <StatusBadge status={post?.status || form.status} map={map} />
                <p>{approvalText(post, view, t, fmt)}</p>
                <ClaimsSlot post={post} />
                {view.canSubmit ? <Button onClick={() => runAction('submit')} disabled={busy}>{t('blog.editor.submit')}</Button> : null}
                {view.canApprove ? <Button variant="primary" onClick={() => runAction('approve')} disabled={busy}>{t('blog.editor.approve')}</Button> : null}
                {view.canReject ? <Button onClick={() => setRejectOpen(true)} disabled={busy}>{t('blog.editor.reject')}</Button> : null}
              </Stack>
            </Card>
            <Card title={t('blog.editor.publish')}>
              <Stack gap={3}>
                <Select
                  label={t('blog.editor.status')}
                  value={form.status}
                  options={statusOptions}
                  disabled={!view.canEdit}
                  onChange={(value) => patch({ status: value })}
                />
                {form.status === 'scheduled' ? (
                  <>
                    <DateInput
                      label={t('blog.editor.scheduleDate')}
                      hint={t('blog.editor.scheduleHint')}
                      value={when.date}
                      error={fieldError('scheduledAt', 'blog.editor.scheduleRequired')}
                      disabled={!view.canEdit}
                      onChange={(date) => patch({ scheduledAt: joinWhen(date, when.time) })}
                    />
                    <Input
                      type="time"
                      label={t('blog.editor.scheduleTime')}
                      value={when.time}
                      disabled={!view.canEdit}
                      onChange={(time) => patch({ scheduledAt: joinWhen(when.date, time) })}
                    />
                  </>
                ) : null}
                <p className="text-sm text-muted">{t('blog.editor.author')}: {form.authorName || ctx?.actor?.name || ctx?.actor?.username || ''}</p>
              </Stack>
            </Card>
            <Card title={t('blog.editor.taxonomy')}>
              <Stack gap={3}>
                <TagPicker label={t('blog.editor.categories')} value={form.categories} suggestions={taxonomy.categories} onChange={(categories) => patch({ categories })} />
                <TagPicker label={t('blog.editor.tags')} value={form.tags} suggestions={taxonomy.tags} onChange={(tags) => patch({ tags })} />
              </Stack>
            </Card>
            {savedId ? (
              <Card title={t('blog.editor.preview')}>
                <Stack gap={3}>
                  {view.showPublicUrl && post?.slug ? <a href={`/blog/${post.slug}`}>{t('blog.editor.viewSite')}</a> : null}
                  <Select label={t('blog.editor.previewHours')} value={hours} options={hourOptions} onChange={setHours} />
                  <Button onClick={onPreview}>{t('blog.editor.previewCreate')}</Button>
                  {preview ? (
                    <>
                      <Input label={t('blog.editor.previewUrl')} value={preview.url} readOnly onChange={() => {}} />
                      <Button onClick={onCopy}>{t('blog.editor.previewCopy')}</Button>
                      {preview.expiresAt ? <p className="text-sm text-muted">{t('blog.editor.previewExpiry', { when: fmt.dateTime(preview.expiresAt) })}</p> : null}
                    </>
                  ) : null}
                </Stack>
              </Card>
            ) : null}
            {savedId ? (
              <Card title={t('blog.editor.revisions')}>
                {revisions.length ? (
                  <ul className="space-y-2">
                    {revisions.map((row) => (
                      <li key={row.n} className="flex flex-wrap items-center justify-between gap-2 text-sm">
                        <span>{t('blog.editor.revisionLine', { n: row.n, date: fmt.dateTime(row.savedAt) || '', who: row.savedBy || '', status: statusLabelSafe(map, row.status, t) })}</span>
                        <Button size="sm" onClick={() => onRestore(row.n)}>{t('blog.editor.restoreN', { n: row.n })}</Button>
                      </li>
                    ))}
                  </ul>
                ) : <p className="text-sm text-muted">{t('blog.editor.noRevisions')}</p>}
              </Card>
            ) : null}
          </Stack>
        </div>
        <Modal
          open={rejectOpen}
          title={t('blog.editor.rejectTitle')}
          onClose={() => setRejectOpen(false)}
          footer={(
            <>
              <Button onClick={() => setRejectOpen(false)}>{t('common.cancel')}</Button>
              <Button variant="danger" onClick={confirmReject}>{t('blog.editor.rejectConfirm')}</Button>
            </>
          )}
        >
          <Textarea label={t('blog.editor.rejectNote')} value={rejectNote} maxLength={300} onChange={setRejectNote} />
        </Modal>
        {picker === 'body' ? (
          <MediaPicker
            authHeaders={authHeaders}
            open
            title={t('blog.editor.pickImage')}
            kind="image"
            onClose={() => setPicker('')}
            onPick={(item) => {
              setPicker('');
              if (!item?.url) return;
              setForm((current) => (current ? { ...current, html: appendImage(current.html, item.url, item.alt || '') } : current));
            }}
          />
        ) : null}
        {picker === 'cover' ? (
          <MediaPicker
            authHeaders={authHeaders}
            open
            title={t('blog.editor.pickImage')}
            kind="image"
            onClose={() => setPicker('')}
            onPick={(item) => {
              setPicker('');
              if (item?.url) patch({ featuredImage: item.url });
            }}
          />
        ) : null}
      </div>
    </Page>
  );
}

function statusLabelSafe(map, status, t) {
  return map?.[status]?.label || t('ui.unknown');
}
