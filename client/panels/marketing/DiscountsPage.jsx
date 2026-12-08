/** Discounts: list, usage, a code link, and the editor in a drawer. */
import { useEffect, useMemo, useState } from 'react';
import { api } from '../../api.js';
import { useT } from '../../i18n/index.js';
import { Badge, Banner, Button, Combobox, DataTable, Drawer, EmptyState, Input, KpiTile, Page, SaveBar, Select, Toggle, Checkbox, useConfirm as useAsk, useDirty, useToast } from '../../ui/index.js';
import { discountForm, discountHasLink, discountPayload, discountShareLink, emptyDiscount } from './discount-form.js';
import './texts.js';

function copy(value) {
  return JSON.parse(JSON.stringify(value));
}

function offerText(t, row) {
  const type = row?.type;
  let value = '';
  if (type === 'percent') value = t('discountPage.value.percent', { value: row.value });
  else if (type === 'amount') value = t('discountPage.value.amount', { value: row.value });
  else if (type === 'fixed_product') value = t('discountPage.value.fixedProduct', { value: row.value });
  else if (type === 'tiered') {
    const tiers = Array.isArray(row.tiers) ? row.tiers : [];
    value = tiers.map((tier) => t('discountPage.tierBit', { qty: tier.minQty, percent: tier.percent })).join(', ');
  } else if (type === 'bxgy') {
    const rule = row.bxgy || {};
    value = t('discountPage.value.bxgy', { buy: rule.buyQty, get: rule.getQty, percent: rule.getPercent });
  } else if (type === 'free_shipping') value = t('discountPage.value.freeShipping');
  const min = Number(row?.minSubtotal) ? t('discountPage.minNote', { amount: row.minSubtotal }) : '';
  return `${value}${min}`;
}

function usageText(t, row) {
  const count = Number(row?.usedCount) || 0;
  const limit = Number(row?.usageLimit) || 0;
  return limit ? t('discountPage.usedOf', { count, limit }) : t('discountPage.used', { count });
}

function IdPicker({ label, hint, items, value, onChange }) {
  const options = (Array.isArray(items) ? items : []).map((item) => ({ value: item.id, label: item.name || item.id }));
  return <Combobox label={label} hint={hint} multiple options={options} value={Array.isArray(value) ? value : []} onChange={onChange} />;
}

/**
 * #/marketing/discounts. Staff can read the list. Only the owner can change a discount.
 * @param {object} props
 * @param {string} props.title
 * @param {boolean} [props.isOwner]
 */
export function DiscountsPage({ title, isOwner = false }) {
  const { t, fmt } = useT();
  const toast = useToast();
  const [ask, askElement] = useAsk();
  const untouched = useMemo(() => emptyDiscount(), []);
  const [rows, setRows] = useState(null);
  const [products, setProducts] = useState([]);
  const [categories, setCategories] = useState([]);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState(null);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  const [editor, setEditor] = useState(null);
  const [initial, setInitial] = useState(null);
  const [saving, setSaving] = useState(false);
  const [tick, setTick] = useState(0);
  const dirty = useDirty(editor ? initial : untouched, editor || untouched);

  useEffect(() => {
    let live = true;
    setError('');
    api.get('/shop/admin/discounts', { quiet: true }).then((body) => {
      if (!live) return;
      if (!Array.isArray(body)) {
        setRows([]);
        setError(t('discountPage.loadFailed'));
        return;
      }
      setRows(body);
    }).catch((err) => {
      if (!live) return;
      setRows([]);
      setError(err?.message || t('discountPage.loadFailed'));
    });
    api.get('/products', { quiet: true }).then((body) => {
      if (live && Array.isArray(body)) setProducts(body);
    }).catch(() => {});
    api.get('/categories', { quiet: true }).then((body) => {
      if (live && Array.isArray(body)) setCategories(body);
    }).catch(() => {});
    return () => { live = false; };
  }, [tick, t]);

  const list = Array.isArray(rows) ? rows : [];
  const shown = list.filter((row) => {
    if (filter === 'code' && row.method !== 'code') return false;
    if (filter === 'automatic' && row.method !== 'automatic') return false;
    const needle = query.trim().toLowerCase();
    if (!needle) return true;
    return `${row.code || ''} ${row.title || ''}`.toLowerCase().includes(needle);
  });
  const state = error ? 'error' : rows === null ? 'loading' : list.length ? 'list' : 'empty';

  function openEditor(row) {
    const form = row ? discountForm(row) : emptyDiscount();
    setInitial(copy(form));
    setEditor(copy(form));
    setNotice(null);
  }

  function patch(partial) {
    setEditor((form) => (form ? { ...form, ...partial } : form));
  }

  function patchIn(key, partial) {
    setEditor((form) => (form ? { ...form, [key]: { ...form[key], ...partial } } : form));
  }

  async function closeEditor() {
    if (dirty) {
      const ok = await ask({
        title: t('discountPage.leaveTitle'),
        message: t('discountPage.leaveText'),
        confirmLabel: t('discountPage.leaveConfirm'),
        tone: 'danger',
      });
      if (!ok) return;
    }
    setEditor(null);
  }

  async function save() {
    if (!editor || saving || !isOwner) return;
    setSaving(true);
    setNotice(null);
    try {
      const body = discountPayload(editor);
      if (editor.id) await api.put(`/shop/admin/discounts/${editor.id}`, body, { quiet: true });
      else await api.post('/shop/admin/discounts', body, { quiet: true });
      setEditor(null);
      setTick((n) => n + 1);
    } catch (err) {
      setNotice({ tone: 'danger', text: err?.message || t('discountPage.saveFailed') });
    } finally {
      setSaving(false);
    }
  }

  async function toggle(row) {
    if (!isOwner) return;
    setNotice(null);
    try {
      await api.put(`/shop/admin/discounts/${row.id}`, { active: !row.active }, { quiet: true });
      setTick((n) => n + 1);
    } catch (err) {
      setNotice({ tone: 'danger', text: err?.message || t('discountPage.saveFailed') });
    }
  }

  async function remove(row) {
    if (!isOwner) return;
    const ok = await ask({
      title: t('discountPage.deleteTitle'),
      message: t('discountPage.deleteText', { name: row.code || row.title || '' }),
      confirmLabel: t('discountPage.delete'),
      tone: 'danger',
    });
    if (!ok) return;
    setNotice(null);
    try {
      await api.del(`/shop/admin/discounts/${row.id}`, { quiet: true });
      setTick((n) => n + 1);
    } catch (err) {
      setNotice({ tone: 'danger', text: err?.message || t('discountPage.saveFailed') });
    }
  }

  async function copyLink(row) {
    const link = discountShareLink(row.code, typeof window !== 'undefined' ? window.location.origin : '');
    try {
      await navigator.clipboard.writeText(link);
      const text = t('discountPage.copied');
      setNotice({ tone: 'success', text });
      toast.show({ tone: 'success', message: text });
    } catch {
      const text = t('discountPage.copyFailed');
      setNotice({ tone: 'warning', text });
      toast.show({ tone: 'warning', message: text });
    }
  }

  const columns = [
    {
      key: 'code',
      label: t('discountPage.colCode'),
      primary: true,
      render: (row) => <span className="break-all font-mono">{row.method === 'code' ? (row.code || '–') : t('discountPage.automatic')}</span>,
    },
    { key: 'title', label: t('discountPage.colTitle'), render: (row) => <span className="break-words">{row.title || '–'}</span> },
    { key: 'offer', label: t('discountPage.colOffer'), render: (row) => <span className="break-words">{offerText(t, row) || '–'}</span> },
    { key: 'usage', label: t('discountPage.colUsage'), render: (row) => usageText(t, row) },
    { key: 'ends', label: t('discountPage.colEnds'), hideOnMobile: true, render: (row) => (row.endsAt ? fmt.date(row.endsAt) : '–') },
    {
      key: 'status',
      label: t('discountPage.colStatus'),
      render: (row) => <Badge tone={row.active ? 'success' : 'neutral'}>{row.active ? t('discountPage.active') : t('discountPage.inactive')}</Badge>,
    },
    {
      key: 'actions',
      label: t('discountPage.colActions'),
      render: (row) => (
        <div data-id={row.id} className="flex max-w-full flex-wrap gap-1">
          {discountHasLink(row) ? <Button size="sm" data-action="copy-link" onClick={() => { void copyLink(row); }}>{t('discountPage.copyLink')}</Button> : null}
          {isOwner ? <Button size="sm" data-action="toggle" onClick={() => { void toggle(row); }}>{row.active ? t('discountPage.turnOff') : t('discountPage.turnOn')}</Button> : null}
          {isOwner ? <Button size="sm" data-action="edit" onClick={() => openEditor(row)}>{t('discountPage.edit')}</Button> : null}
          {isOwner ? <Button size="sm" variant="danger-soft" data-action="delete" onClick={() => { void remove(row); }}>{t('discountPage.delete')}</Button> : null}
        </div>
      ),
    },
  ];

  const form = editor;
  const showValue = form && ['percent', 'amount', 'fixed_product'].includes(form.type);
  const showScope = form && !['bxgy', 'free_shipping'].includes(form.type);

  return (
    <Page
      title={title}
      actions={isOwner ? <Button variant="primary" data-action="new" onClick={() => openEditor(null)}>{t('discountPage.new')}</Button> : null}
    >
      <div data-marketing="discounts" data-state={state} className="min-w-0 max-w-full space-y-4">
        {askElement}
        {isOwner ? null : <Banner tone="warning">{t('discountPage.ownerOnly')}</Banner>}
        {notice ? <Banner tone={notice.tone}>{notice.text}</Banner> : null}
        {error ? <Banner tone="danger">{error}</Banner> : null}
        {Array.isArray(rows) && !error ? (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <KpiTile label={t('discountPage.kpiAll')} value={fmt.number(list.length)} />
            <KpiTile label={t('discountPage.kpiOn')} value={fmt.number(list.filter((row) => row.active).length)} />
            <KpiTile label={t('discountPage.kpiUsed')} value={fmt.number(list.reduce((sum, row) => sum + (Number(row.usedCount) || 0), 0))} />
          </div>
        ) : null}
        {error ? null : (
          <DataTable
            label={t('discountPage.listLabel')}
            columns={columns}
            rows={shown}
            loading={rows === null}
            search={{ label: t('discountPage.searchLabel'), placeholder: t('discountPage.searchPlaceholder'), value: query, onChange: setQuery }}
            filters={{
              label: t('discountPage.filterLabel'),
              value: filter,
              onChange: setFilter,
              chips: [
                { id: 'all', label: t('discountPage.filterAll') },
                { id: 'code', label: t('discountPage.filterCode') },
                { id: 'automatic', label: t('discountPage.filterAutomatic') },
              ],
            }}
            empty={query || filter !== 'all'
              ? <p className="px-4 py-8 text-center text-sm text-muted">{t('discountPage.noMatches')}</p>
              : <EmptyState title={t('discountPage.emptyTitle')} text={t('discountPage.emptyText')} />}
          />
        )}
        <Drawer
          open={Boolean(form)}
          title={form?.id ? t('discountPage.editTitle') : t('discountPage.newTitle')}
          onClose={() => { void closeEditor(); }}
          footer={form ? (
            <>
              <Button variant="secondary" onClick={() => { void closeEditor(); }}>{t('common.cancel')}</Button>
              <Button variant="primary" data-action="save" loading={saving} disabled={!isOwner} onClick={() => { void save(); }}>{t('discountPage.save')}</Button>
            </>
          ) : null}
        >
          {form ? (
            <div className="min-w-0 space-y-4">
              <SaveBar dirty={dirty} saving={saving} onSave={() => { void save(); }} onDiscard={() => { setEditor(copy(initial)); setNotice(null); }} />
              {form.id ? <p className="text-sm text-muted">{usageText(t, form)}</p> : null}
              <Select
                label={t('discountPage.method')}
                value={form.method}
                onChange={(value) => patch({ method: value })}
                options={[
                  { value: 'code', label: t('discountPage.methodCode') },
                  { value: 'automatic', label: t('discountPage.methodAutomatic') },
                ]}
              />
              {form.method === 'code' ? (
                <Input label={t('discountPage.code')} value={form.code} onChange={(value) => patch({ code: value.toUpperCase() })} inputClassName="font-mono uppercase" />
              ) : null}
              <Input label={t('discountPage.name')} hint={t('discountPage.nameHint')} value={form.title} onChange={(value) => patch({ title: value })} />
              <Select
                label={t('discountPage.type')}
                value={form.type}
                onChange={(value) => patch({ type: value })}
                options={[
                  { value: 'percent', label: t('discountPage.type.percent') },
                  { value: 'amount', label: t('discountPage.type.amount') },
                  { value: 'fixed_product', label: t('discountPage.type.fixedProduct') },
                  { value: 'tiered', label: t('discountPage.type.tiered') },
                  { value: 'bxgy', label: t('discountPage.type.bxgy') },
                  { value: 'free_shipping', label: t('discountPage.type.freeShipping') },
                ]}
              />
              {showValue ? (
                <Input
                  label={form.type === 'percent' ? t('discountPage.valuePercent') : t('discountPage.valueAmount')}
                  type="number"
                  min="0"
                  value={form.value}
                  onChange={(value) => patch({ value })}
                />
              ) : null}
              <Input label={t('discountPage.minSubtotal')} type="number" min="0" value={form.minSubtotal} onChange={(value) => patch({ minSubtotal: value })} />
              {form.type === 'tiered' ? (
                <div className="min-w-0 space-y-2">
                  <h3 className="text-sm font-semibold">{t('discountPage.tiersTitle')}</h3>
                  {(Array.isArray(form.tiers) ? form.tiers : []).map((tier, index) => (
                    <div key={index} className="flex min-w-0 flex-wrap items-end gap-2">
                      <Input className="min-w-0 flex-1" label={t('discountPage.tierQty', { n: index + 1 })} type="number" min="1" value={tier.minQty} onChange={(value) => patch({ tiers: form.tiers.map((item, i) => (i === index ? { ...item, minQty: value } : item)) })} />
                      <Input className="min-w-0 flex-1" label={t('discountPage.tierPercent', { n: index + 1 })} type="number" min="0" max="100" value={tier.percent} onChange={(value) => patch({ tiers: form.tiers.map((item, i) => (i === index ? { ...item, percent: value } : item)) })} />
                      <Button size="sm" variant="plain" onClick={() => patch({ tiers: form.tiers.filter((_, i) => i !== index) })}>{t('discountPage.tierRemove')}</Button>
                    </div>
                  ))}
                  <Button size="sm" variant="secondary" onClick={() => patch({ tiers: [...(form.tiers || []), { minQty: (Number(form.tiers?.at(-1)?.minQty) || 1) + 1, percent: 15 }] })}>{t('discountPage.tierAdd')}</Button>
                </div>
              ) : null}
              {form.type === 'bxgy' ? (
                <div className="min-w-0 space-y-3">
                  <Input label={t('discountPage.buyQty')} type="number" min="1" value={form.bxgy.buyQty} onChange={(value) => patchIn('bxgy', { buyQty: value })} />
                  <Input label={t('discountPage.getQty')} type="number" min="1" value={form.bxgy.getQty} onChange={(value) => patchIn('bxgy', { getQty: value })} />
                  <Input label={t('discountPage.getPercent')} hint={t('discountPage.getPercentHint')} type="number" min="1" max="100" value={form.bxgy.getPercent} onChange={(value) => patchIn('bxgy', { getPercent: value })} />
                  <IdPicker label={t('discountPage.buyProducts')} hint={t('discountPage.buyProductsHint')} items={products} value={form.bxgy.buyProductIds} onChange={(value) => patchIn('bxgy', { buyProductIds: value })} />
                  <IdPicker label={t('discountPage.getProducts')} hint={t('discountPage.getProductsHint')} items={products} value={form.bxgy.getProductIds} onChange={(value) => patchIn('bxgy', { getProductIds: value })} />
                  <Input label={t('discountPage.maxUses')} hint={t('discountPage.maxUsesHint')} type="number" min="0" value={form.bxgy.maxUses} onChange={(value) => patchIn('bxgy', { maxUses: value })} />
                </div>
              ) : null}
              {showScope ? (
                <div className="min-w-0 space-y-3">
                  <IdPicker label={t('discountPage.products')} hint={t('discountPage.productsHint')} items={products} value={form.appliesTo.productIds} onChange={(value) => patchIn('appliesTo', { productIds: value })} />
                  <IdPicker label={t('discountPage.categories')} hint={t('discountPage.categoriesHint')} items={categories} value={form.appliesTo.categoryIds} onChange={(value) => patchIn('appliesTo', { categoryIds: value })} />
                  <IdPicker label={t('discountPage.excluded')} hint={t('discountPage.excludedHint')} items={products} value={form.appliesTo.excludeProductIds} onChange={(value) => patchIn('appliesTo', { excludeProductIds: value })} />
                </div>
              ) : null}
              <Input label={t('discountPage.starts')} type="datetime-local" value={form.startsAt} onChange={(value) => patch({ startsAt: value })} />
              <Input label={t('discountPage.ends')} type="datetime-local" value={form.endsAt} onChange={(value) => patch({ endsAt: value })} />
              <Input label={t('discountPage.usageLimit')} hint={t('discountPage.usageLimitHint')} type="number" min="0" value={form.usageLimit} onChange={(value) => patch({ usageLimit: value })} />
              <Input label={t('discountPage.usagePerEmail')} type="number" min="0" value={form.usageLimitPerEmail} onChange={(value) => patch({ usageLimitPerEmail: value })} />
              <Toggle label={t('discountPage.activeToggle')} checked={Boolean(form.active)} onChange={(value) => patch({ active: value })} />
              {showScope ? <Checkbox label={t('discountPage.excludeSale')} checked={Boolean(form.appliesTo.excludeSale)} onChange={(value) => patchIn('appliesTo', { excludeSale: value })} /> : null}
              <p className="text-sm text-muted">{t('discountPage.combines')}</p>
              <Checkbox label={t('discountPage.combineProduct')} checked={Boolean(form.combinesWith.product)} onChange={(value) => patchIn('combinesWith', { product: value })} />
              <Checkbox label={t('discountPage.combineOrder')} checked={Boolean(form.combinesWith.order)} onChange={(value) => patchIn('combinesWith', { order: value })} />
              <Checkbox label={t('discountPage.combineShipping')} checked={Boolean(form.combinesWith.shipping)} onChange={(value) => patchIn('combinesWith', { shipping: value })} />
            </div>
          ) : null}
        </Drawer>
      </div>
    </Page>
  );
}
