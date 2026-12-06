/** Product editor: main column, sidebar, save bar. Claims are read and never written. */
import { Component, useEffect, useRef, useState } from 'react';
import { api } from '../../api.js';
import { navigate, setLeaveAsk } from '../../app/router.js';
import { useT } from '../../i18n/index.js';
import {
  Banner,
  Button,
  Card,
  Checkbox,
  DateInput,
  Input,
  NumberInput,
  Page,
  ProductPicker,
  RichTextMini,
  SaveBar,
  Section,
  Select,
  Skeleton,
  Stack,
  TagPicker,
  Textarea,
  Toggle,
  useConfirm,
  useDirty,
  useToast,
} from '../../ui/index.js';
import { MediaGallery } from './MediaGallery.jsx';
import { VariantMatrix } from './VariantMatrix.jsx';
import {
  PRODUCT_KINDS,
  blankProduct,
  canPublish,
  customRowErrors,
  formFromProduct,
  payloadFromForm,
  validateForm,
} from './product-editor-model.js';
import './texts.js';

const AVAILABILITY = ['in_stock', 'preorder', 'coming_soon'];

function copyForm(form) {
  return JSON.parse(JSON.stringify(form));
}

function meaningfulRows(rows) {
  return (rows || []).filter((row) => {
    if (String(row?.key ?? '').trim()) return true;
    const value = row?.value;
    if (typeof value === 'number' || typeof value === 'boolean') return true;
    if (Array.isArray(value)) return value.some((item) => String(item ?? '').trim());
    return String(value ?? '').trim() !== '';
  });
}

async function defaultLoad(productId) {
  const [products, categories] = await Promise.all([
    api.get('/products', { quiet: true }),
    api.get('/categories', { quiet: true }),
  ]);
  const list = Array.isArray(products) ? products : [];
  const product = productId ? list.find((item) => String(item?.id) === String(productId)) || null : null;
  const others = list
    .filter((item) => item && String(item.id) !== String(productId || ''))
    .map((item) => ({
      id: String(item.id),
      name: item.name || String(item.id),
      imageUrl: item.imageUrl || '',
      collectionIds: Array.isArray(item.collectionIds) ? item.collectionIds.map(String) : [],
    }));
  return { product, categories: Array.isArray(categories) ? categories : [], others };
}

function capIds(ids, max, selfId) {
  const out = [];
  const seen = new Set();
  for (const item of ids || []) {
    const id = String(item ?? '').trim();
    if (!id || id === selfId || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    if (out.length >= max) break;
  }
  return out;
}

function plainNumber(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (value === '' || value == null) return null;
  if (typeof value === 'string' && /^\d+([.,]\d+)?$/.test(value.trim())) {
    const n = Number(value.trim().replace(',', '.'));
    return Number.isFinite(n) ? n : null;
  }
  return undefined;
}

class DescriptionField extends Component {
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

function CustomValue({ row, onValue, error, t }) {
  if (Array.isArray(row.value) || (row.value && typeof row.value === 'object')) {
    const shown = Array.isArray(row.value) ? row.value.join('\n') : JSON.stringify(row.value);
    return (
      <Textarea
        label={t('products.custom.value')}
        value={shown}
        error={error}
        onChange={(text) => onValue(Array.isArray(row.value) ? text.split('\n') : text)}
      />
    );
  }
  if (row.type === 'boolean') {
    return <Toggle label={t('products.custom.value')} checked={row.value === true} onChange={onValue} />;
  }
  if (row.type === 'number') {
    return (
      <NumberInput
        label={t('products.custom.value')}
        value={typeof row.value === 'number' ? row.value : null}
        error={error}
        onChange={(n) => onValue(n == null ? '' : n)}
      />
    );
  }
  if (row.type === 'date') {
    return <DateInput label={t('products.custom.value')} value={typeof row.value === 'string' ? row.value : ''} error={error} onChange={onValue} />;
  }
  if (row.type === 'longtext') {
    return <Textarea label={t('products.custom.value')} value={row.value == null ? '' : String(row.value)} error={error} onChange={onValue} />;
  }
  return (
    <Input
      label={t('products.custom.value')}
      type={row.type === 'url' ? 'url' : 'text'}
      value={row.value == null ? '' : String(row.value)}
      error={error}
      onChange={onValue}
    />
  );
}

/**
 * Reads a regulated product's sign-off. Renders nothing when the product has no claims.
 * @param {object} props
 * @param {object} [props.product]
 */
export function ClaimsSlot({ product }) {
  const { t } = useT();
  const claims = product?.claims;
  const regulated = Boolean(claims && claims.regulated);
  return (
    <div data-slot="claims">
      {regulated ? (
        <Banner
          tone={claims.signoff ? 'success' : 'warning'}
          title={claims.signoff ? t('products.editor.claimsSigned') : t('products.editor.claimsNeeded')}
        >
          {claims.signoff
            ? t('products.editor.claimsSignedText', { by: claims.signoff.by || '' })
            : t('products.editor.claimsNeededText')}
        </Banner>
      ) : null}
    </div>
  );
}

/**
 * #/products/new and #/products/:id.
 * @param {object} props
 * @param {object} props.ctx
 * @param {string|null} [props.id]
 * @param {(id: string|null) => Promise<object>} [props.load]
 * @param {(payload: object, id: string) => Promise<object>} [props.save]
 * @param {(id: string) => Promise<void>} [props.remove]
 * @param {(error: Error) => void} [props.onFail]
 */
export function ProductEditor({ ctx, id, load, save, remove, onFail }) {
  const { t } = useT();
  const toast = useToast();
  const [ask, confirmElement] = useConfirm();
  const [form, setForm] = useState(null);
  const [initial, setInitial] = useState(null);
  const [product, setProduct] = useState(null);
  const [categories, setCategories] = useState([]);
  const [others, setOthers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [missing, setMissing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [banner, setBanner] = useState('');
  const [tried, setTried] = useState(false);
  const [handleNote, setHandleNote] = useState('');
  const [handleBad, setHandleBad] = useState(false);
  const [categoryName, setCategoryName] = useState('');
  const [categoryBusy, setCategoryBusy] = useState(false);
  const validRef = useRef(true);
  const failRef = useRef(onFail);
  failRef.current = onFail;
  const dirty = useDirty(initial, form);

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
        const loaded = data?.product || null;
        if (id && !loaded) {
          setMissing(true);
          setLoading(false);
          return;
        }
        const next = loaded ? formFromProduct(loaded) : blankProduct();
        setProduct(loaded);
        setForm(next);
        setInitial(copyForm(next));
        setCategories(Array.isArray(data?.categories) ? data.categories : []);
        setOthers(Array.isArray(data?.others) ? data.others : []);
        setBanner('');
        setLoading(false);
      })
      .catch((error) => {
        if (!live) return;
        if (Number(error?.status) !== 401 && failRef.current) {
          failRef.current(error);
          return;
        }
        setBanner(error?.message || t('products.editor.loadFailed'));
        setLoading(false);
      });
    return () => { live = false; };
  }, [id, load, t]);

  useEffect(() => {
    if (!form || form.variantsValid === validRef.current) return;
    setForm((current) => (
      current && current.variantsValid !== validRef.current ? { ...current, variantsValid: validRef.current } : current
    ));
  }, [form]);

  function patch(partial) {
    setForm((current) => (current ? { ...current, ...partial } : current));
  }

  function setRow(index, partial) {
    setForm((current) => {
      if (!current) return current;
      return {
        ...current,
        customRows: current.customRows.map((row, i) => (i === index ? { ...row, ...partial } : row)),
      };
    });
  }

  async function persist(status) {
    if (!form || saving) return;
    const next = { ...form, status, customRows: meaningfulRows(form.customRows) };
    const problems = validateForm(next);
    const customProblems = customRowErrors(next.customRows);
    setTried(true);
    if (problems.length || customProblems.length) return;
    if (status === 'active' && !canPublish(next, product)) return;
    setSaving(true);
    setBanner('');
    try {
      const payload = payloadFromForm(next);
      const existing = id || '';
      const saved = save ? await save(payload, existing) : await (existing
        ? api.put(`/products/${encodeURIComponent(existing)}`, payload, { quiet: true })
        : api.post('/products', payload, { quiet: true }));
      const savedProduct = saved && saved.id ? saved : null;
      toast.show({ tone: 'success', message: t('products.editor.saved') });
      if (savedProduct) {
        const snapshot = formFromProduct(savedProduct);
        setProduct(savedProduct);
        setForm(snapshot);
        setInitial(copyForm(snapshot));
      }
      else {
        setForm(next);
        setInitial(copyForm(next));
      }
      if (!existing && savedProduct?.id) navigate(`/products/${encodeURIComponent(savedProduct.id)}`, { replace: true });
    }
    catch (error) {
      setBanner(error?.message || t('products.editor.saveFailed'));
    }
    finally {
      setSaving(false);
    }
  }

  async function onDelete() {
    if (!id) return;
    const ok = await ask({
      title: t('products.editor.deleteTitle'),
      message: t('products.editor.deleteText'),
      confirmLabel: t('products.editor.deleteConfirm'),
      tone: 'danger',
    });
    if (!ok) return;
    try {
      if (remove) await remove(id);
      else await api.del(`/products/${encodeURIComponent(id)}`, { quiet: true });
      toast.show({ tone: 'success', message: t('products.editor.deleted') });
      navigate('/products', { replace: true });
    }
    catch (error) {
      setBanner(error?.message || t('products.editor.saveFailed'));
    }
  }

  async function onHandleBlur() {
    const handle = String(form?.handle || '').trim();
    if (!handle) {
      setHandleNote('');
      setHandleBad(false);
      return;
    }
    try {
      const result = await api.get(
        `/products/${encodeURIComponent(id || 'new')}/handle-check?handle=${encodeURIComponent(handle)}`,
        { quiet: true },
      );
      setHandleBad(!result?.available);
      setHandleNote(result?.available
        ? t('products.editor.handleAvailable')
        : t('products.editor.handleTaken', { suggestion: result?.suggestion || '' }));
    }
    catch (error) {
      setHandleBad(true);
      setHandleNote(error?.message || t('products.editor.handleInvalid'));
    }
  }

  async function addCategory() {
    const name = categoryName.trim();
    if (!name || categoryBusy) return;
    setCategoryBusy(true);
    try {
      const created = await api.post('/categories', { name }, { quiet: true });
      if (created?.id) {
        setCategories((list) => [...list, created]);
        setForm((current) => (current ? {
          ...current,
          categoryIds: capIds([...current.categoryIds, String(created.id)], 20, ''),
        } : current));
        setCategoryName('');
      }
    }
    catch (error) {
      setBanner(error?.message || t('products.editor.saveFailed'));
    }
    finally {
      setCategoryBusy(false);
    }
  }

  const title = id ? t('products.editor.titleEdit') : t('products.editor.titleNew');
  if (loading || !form) {
    return (
      <Page title={title} back={{ href: '#/products', label: t('products.editor.back') }}>
        {missing || banner ? <Banner tone="danger">{banner || t('products.editor.missing')}</Banner> : <Skeleton />}
        {confirmElement}
      </Page>
    );
  }

  const issues = tried ? validateForm(form) : [];
  const rowIssues = customRowErrors(form.customRows);
  const publishable = canPublish(form, product) && customRowErrors(meaningfulRows(form.customRows)).length === 0;
  const selfId = id || product?.id || '';
  const fieldError = (field, key) => (issues.some((item) => item.field === field) ? t(key) : undefined);
  const kindOptions = PRODUCT_KINDS.map((value) => ({ value, label: t(`products.editor.kind.${value}`) }));
  const availabilityOptions = AVAILABILITY.map((value) => ({ value, label: t(`products.editor.availability.${value}`) }));
  const typeOptions = ['text', 'longtext', 'number', 'boolean', 'date', 'url', 'color'].map((value) => ({
    value,
    label: t(`products.custom.type.${value}`),
  }));
  const suggestions = [...new Set(others.flatMap((item) => item.collectionIds || []))];
  const known = others.map((item) => ({ id: item.id, name: item.name, imageUrl: item.imageUrl }));
  const searchProducts = (query) => {
    const q = String(query || '').trim().toLowerCase();
    return Promise.resolve(known.filter((item) => !q || String(item.name).toLowerCase().includes(q)));
  };
  const priceNumber = plainNumber(form.price);
  const saleNumber = plainNumber(form.salePrice);
  const hasVariants = Array.isArray(form.variants) && form.variants.length > 0;
  const tooMany = rowIssues.some((item) => item.code === 'too-many');

  return (
    <Page
      title={form.name.trim() || title}
      back={{ href: '#/products', label: t('products.editor.back') }}
      actions={id ? <Button variant="danger-soft" onClick={onDelete}>{t('products.editor.delete')}</Button> : null}
    >
      <div data-screen="product-editor">
        <SaveBar dirty={dirty} saving={saving} onSave={() => persist(form.status)} onDiscard={() => initial && setForm(copyForm(initial))} />
        {banner ? <Banner tone="danger">{banner}</Banner> : null}
        {confirmElement}
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
          <Stack gap={4}>
            <Card title={t('products.editor.basics')}>
              <Stack gap={3}>
                <Input label={t('products.name')} value={form.name} required error={fieldError('name', 'products.editor.nameRequired')} onChange={(name) => patch({ name })} />
                <Input label={t('products.editor.subtitle')} value={form.subtitle} onChange={(subtitle) => patch({ subtitle })} />
                <Input label={t('products.sku')} value={form.sku} onChange={(sku) => patch({ sku })} />
                <Input label={t('products.editor.brand')} value={form.brand} onChange={(brand) => patch({ brand })} />
                <Select label={t('products.editor.kind')} value={form.kind} options={kindOptions} onChange={(kind) => patch({ kind })} />
                {priceNumber === undefined ? (
                  <Input label={t('products.price')} value={String(form.price ?? '')} disabled={form.contactInsteadOfPrice} error={fieldError('price', 'products.editor.priceInvalid')} onChange={(price) => patch({ price })} />
                ) : (
                  <NumberInput label={t('products.price')} value={priceNumber} min={0} disabled={form.contactInsteadOfPrice} error={fieldError('price', 'products.editor.priceInvalid')} onChange={(n) => patch({ price: n == null ? '' : n })} />
                )}
                <Input label={t('products.editor.comparePrice')} value={String(form.comparePrice ?? '')} onChange={(comparePrice) => patch({ comparePrice })} />
                {saleNumber === undefined ? (
                  <Input label={t('products.editor.salePrice')} value={String(form.salePrice ?? '')} onChange={(salePrice) => patch({ salePrice })} />
                ) : (
                  <NumberInput label={t('products.editor.salePrice')} value={saleNumber} min={0} onChange={(n) => patch({ salePrice: n == null ? '' : n })} />
                )}
                <Toggle label={t('products.editor.contactInstead')} checked={form.contactInsteadOfPrice} onChange={(contactInsteadOfPrice) => patch({ contactInsteadOfPrice })} />
                <Input
                  label={t('products.editor.handle')}
                  value={form.handle}
                  error={handleBad ? handleNote : undefined}
                  hint={handleBad ? undefined : handleNote || undefined}
                  onChange={(handle) => patch({ handle })}
                  onBlur={onHandleBlur}
                />
              </Stack>
            </Card>
            <Card title={t('products.editor.description')}>
              <DescriptionField label={t('products.editor.description')} value={form.description} onChange={(description) => patch({ description })} />
            </Card>
            <Card title={t('products.editor.media')}>
              <MediaGallery images={form.images} authHeaders={ctx?.authHeaders} onChange={(images) => patch({ images })} />
            </Card>
            <Card title={t('products.editor.custom')}>
              <Stack gap={3}>
                {tooMany ? <Banner tone="warning">{t('products.custom.tooMany')}</Banner> : null}
                {form.customRows.map((row, index) => {
                  const keyIssue = rowIssues.find((item) => item.index === index && (item.code === 'bad-key' || item.code === 'duplicate'));
                  const valueIssue = rowIssues.find((item) => item.index === index && item.code === 'too-long');
                  const started = String(row.key ?? '').trim() !== '' || (Array.isArray(row.value) ? row.value.some((item) => String(item ?? '').trim()) : String(row.value ?? '').trim() !== '');
                  const keyError = started && keyIssue ? t(keyIssue.code === 'duplicate' ? 'products.custom.duplicate' : 'products.custom.badKey') : undefined;
                  return (
                    <div key={`custom-${index}`} className="grid gap-2 rounded-cms border border-subtle p-3 md:grid-cols-2">
                      <Input label={t('products.custom.key')} value={row.key} error={keyError} onChange={(key) => setRow(index, { key })} />
                      <Select label={t('products.custom.type')} value={row.type} options={typeOptions} onChange={(type) => setRow(index, { type })} />
                      <CustomValue row={row} error={valueIssue ? t('products.custom.tooLong') : undefined} t={t} onValue={(value) => setRow(index, { value })} />
                      <Button variant="plain" onClick={() => patch({ customRows: form.customRows.filter((_, i) => i !== index) })}>
                        {t('products.custom.remove')}
                      </Button>
                    </div>
                  );
                })}
                <Button
                  variant="secondary"
                  disabled={form.customRows.length >= 30}
                  onClick={() => patch({ customRows: [...form.customRows, { key: '', type: 'text', value: '' }] })}
                >
                  {t('products.custom.add')}
                </Button>
              </Stack>
            </Card>
            <Card title={t('products.variants')}>
              <VariantMatrix
                options={form.options}
                variants={form.variants}
                onChange={(next) => patch({ options: next.options, variants: next.variants })}
                onValidity={(valid) => { validRef.current = valid; }}
              />
            </Card>
            <Card title={t('products.editor.stock')}>
              <Stack gap={3}>
                {hasVariants ? null : (
                  <NumberInput
                    label={t('products.editor.stockQty')}
                    value={plainNumber(form.stockQty) ?? null}
                    min={0}
                    onChange={(n) => patch({ stockQty: n == null ? '' : n, soldOut: false })}
                  />
                )}
                <NumberInput
                  label={t('products.editor.lowStockAt')}
                  value={plainNumber(form.lowStockAt) ?? null}
                  min={0}
                  onChange={(n) => patch({ lowStockAt: n == null ? '' : n })}
                />
                <Toggle label={t('products.editor.backorders')} checked={form.backorders === 'yes'} onChange={(on) => patch({ backorders: on ? 'yes' : 'no' })} />
              </Stack>
            </Card>
            <details className="rounded-cms border border-subtle bg-surface px-4 py-3 shadow-cms">
              <summary className="cursor-pointer text-sm font-semibold">{t('products.editor.seo')}</summary>
              <div className="mt-3">
                <Section title={t('products.editor.seo')}>
                  <Stack gap={3}>
                    <Input label={t('products.editor.seoTitle')} value={form.seo?.title || ''} maxLength={70} onChange={(value) => patch({ seo: { ...form.seo, title: value } })} />
                    <Textarea label={t('products.editor.seoDescription')} value={form.seo?.description || ''} maxLength={320} rows={3} onChange={(value) => patch({ seo: { ...form.seo, description: value } })} />
                  </Stack>
                </Section>
              </div>
            </details>
          </Stack>
          <Stack gap={4}>
            <Card title={t('products.editor.status')}>
              <Stack gap={3}>
                <Select
                  label={t('products.status')}
                  value={form.status}
                  options={[
                    { value: 'draft', label: t('products.statusDraft') },
                    { value: 'active', label: t('products.statusActive') },
                  ]}
                  onChange={(status) => patch({ status })}
                />
                <Stack direction="row" gap={2} wrap>
                  <Button variant="primary" disabled={!publishable || saving} onClick={() => persist('active')}>{t('products.editor.publish')}</Button>
                  <Button disabled={saving} onClick={() => persist('draft')}>{t('products.editor.saveDraft')}</Button>
                </Stack>
              </Stack>
            </Card>
            <Card title={t('products.editor.categories')}>
              <Stack gap={2}>
                {categories.length ? categories.map((category) => (
                  <Checkbox
                    key={category.id}
                    label={category.name || String(category.id)}
                    checked={form.categoryIds.includes(String(category.id))}
                    onChange={(on) => patch({
                      categoryIds: on
                        ? capIds([...form.categoryIds, String(category.id)], 20, '')
                        : form.categoryIds.filter((item) => item !== String(category.id)),
                    })}
                  />
                )) : <p className="text-sm text-muted">{t('products.editor.noCategories')}</p>}
                <Input label={t('products.editor.categoryName')} value={categoryName} onChange={setCategoryName} />
                <Button variant="secondary" disabled={categoryBusy || !categoryName.trim()} onClick={addCategory}>{t('products.editor.addCategory')}</Button>
              </Stack>
            </Card>
            <Card title={t('products.editor.collections')}>
              <TagPicker label={t('products.editor.collections')} value={form.collectionIds} suggestions={suggestions} onChange={(ids) => patch({ collectionIds: capIds(ids, 50, '') })} />
            </Card>
            <Card title={t('products.editor.availability')}>
              <Stack gap={3}>
                <Select label={t('products.editor.availability')} value={form.availability} options={availabilityOptions} onChange={(availability) => patch({ availability })} />
                {form.availability === 'in_stock' ? null : (
                  <DateInput label={t('products.editor.availableFrom')} value={form.availableFrom} error={fieldError('availableFrom', 'products.editor.dateInvalid')} onChange={(availableFrom) => patch({ availableFrom })} />
                )}
              </Stack>
            </Card>
            <Card title={t('products.editor.related')}>
              <ProductPicker label={t('products.editor.related')} value={form.relatedIds} known={known} search={searchProducts} onChange={(ids) => patch({ relatedIds: capIds(ids, 20, selfId) })} />
            </Card>
            <Card title={t('products.editor.upsell')}>
              <ProductPicker label={t('products.editor.upsell')} value={form.upsellIds} known={known} search={searchProducts} onChange={(ids) => patch({ upsellIds: capIds(ids, 20, selfId) })} />
            </Card>
            <Card title={t('products.editor.crossSell')}>
              <ProductPicker label={t('products.editor.crossSell')} value={form.crossSellIds} known={known} search={searchProducts} onChange={(ids) => patch({ crossSellIds: capIds(ids, 20, selfId) })} />
            </Card>
            <ClaimsSlot product={product} />
          </Stack>
        </div>
      </div>
    </Page>
  );
}
