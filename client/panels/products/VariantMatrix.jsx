/** Options (up to three) and one row per combination. Untouched rows keep their stock. */
import { useState } from 'react';
import { useT } from '../../i18n/index.js';
import { Banner, Button, Input, NumberInput, Section, Toggle, useConfirm } from '../../ui/index.js';
import {
  bulkSet,
  combinationInfo,
  findDuplicate,
  renameOption,
  renameValue,
  syncVariants,
  updateVariant,
  validateOptions,
} from './variant-matrix-model.js';
import './texts.js';

function sameList(a, b) {
  return a.length === b.length && a.every((value, i) => value === b[i]);
}

/** Comma list. A trailing comma is not a value. Empty pieces in the middle are kept. */
function parseValues(text) {
  const raw = String(text ?? '');
  if (!raw.trim()) return [];
  const parts = raw.split(',');
  const values = [];
  for (let i = 0; i < parts.length; i += 1) {
    const trimmed = parts[i].trim();
    if (i === parts.length - 1 && trimmed === '' && parts.length > 1) continue;
    values.push(trimmed);
  }
  return values;
}

function applyName(options, variants, index, nextName) {
  const current = options[index]?.name == null ? '' : String(options[index].name);
  if (current === nextName) return { options, variants };
  const owners = options.filter((option) => (option?.name == null ? '' : String(option.name)) === current);
  if (owners.length === 1) return renameOption(options, variants, current, nextName);
  return {
    options: options.map((option, i) => (i === index ? { ...option, name: nextName } : option)),
    variants,
  };
}

function applyValues(options, variants, index, nextValues) {
  const option = options[index] || { name: '', values: [] };
  const name = option.name == null ? '' : String(option.name);
  const prev = Array.isArray(option.values) ? option.values : [];
  if (sameList(prev, nextValues)) return { options, variants };
  if (nextValues.length === prev.length) {
    const changes = [];
    for (let i = 0; i < prev.length; i += 1) {
      if (prev[i] !== nextValues[i]) changes.push([prev[i], nextValues[i]]);
    }
    if (!changes.length) return { options, variants };
    // Temps so two values can swap without one rename eating the other.
    let state = { options, variants };
    const temps = changes.map(([from], n) => {
      const temp = `\u0000${n}`;
      state = renameValue(state.options, state.variants, name, from, temp);
      return temp;
    });
    changes.forEach(([, to], n) => {
      state = renameValue(state.options, state.variants, name, temps[n], to);
    });
    return state;
  }
  let nextVariants = variants;
  if (prev.length === 0 && nextValues.some((value) => value !== '')) {
    const stamp = nextValues.find((value) => value !== '');
    nextVariants = variants.map((variant) => {
      const optionValues = variant?.optionValues || {};
      if (Object.prototype.hasOwnProperty.call(optionValues, name)) return variant;
      return { ...variant, optionValues: { ...optionValues, [name]: stamp } };
    });
  }
  if (nextValues.length === 0 && prev.length > 0 && !options.some((o, i) => i !== index && o?.name === name)) {
    nextVariants = variants.map((variant) => {
      if (!variant?.optionValues || !Object.prototype.hasOwnProperty.call(variant.optionValues, name)) return variant;
      const optionValues = { ...variant.optionValues };
      delete optionValues[name];
      return { ...variant, optionValues };
    });
  }
  const nextOptions = options.map((o, i) => (i === index ? { ...o, values: nextValues } : o));
  return { options: nextOptions, variants: syncVariants(nextOptions, nextVariants) };
}

function combinationLabel(options, variant) {
  const parts = [];
  const seen = new Set();
  for (const option of options) {
    const name = option?.name == null ? '' : String(option.name);
    if (seen.has(name)) continue;
    seen.add(name);
    const value = variant?.optionValues?.[name];
    if (value == null || value === '') continue;
    parts.push(String(value));
  }
  if (parts.length) return parts.join(' / ');
  return String(variant?.id ?? '');
}

function problemLines(options, issues, duplicateKey, capped, t) {
  const lines = [];
  for (const issue of issues) {
    const option = options[issue.optionIndex] || {};
    const name = option.name ?? '';
    if (issue.code === 'dup-option') lines.push(t('products.variants.dupOption', { name }));
    else if (issue.code === 'dup-value') lines.push(t('products.variants.dupValue', { value: option.values?.[issue.valueIndex] ?? '' }));
    else if (issue.code === 'empty-name') lines.push(t('products.variants.emptyName'));
    else if (issue.code === 'empty-value') lines.push(t('products.variants.emptyValue', { name }));
    else if (issue.code === 'too-many-options') lines.push(t('products.variants.tooMany'));
  }
  if (duplicateKey) lines.push(t('products.variants.dupCombo', { key: duplicateKey }));
  if (capped) lines.push(t('products.variants.capped'));
  return lines;
}

function optionHasStock(variants, name) {
  return variants.some((variant) => (
    typeof variant?.stockQty === 'number'
    && Number.isFinite(variant.stockQty)
    && Object.prototype.hasOwnProperty.call(variant?.optionValues || {}, name)
  ));
}

function stockValue(stockQty) {
  return typeof stockQty === 'number' && Number.isFinite(stockQty) ? stockQty : null;
}

function TextCell({ field, rowLabel, value, onValue, disabled, hideLabel, suffix, t }) {
  const named = t('products.variants.cell', { field, variant: rowLabel });
  return (
    <Input
      label={named}
      hideLabel={hideLabel}
      aria-label={named}
      value={value ?? ''}
      onChange={onValue}
      disabled={disabled}
      suffix={suffix || undefined}
    />
  );
}

function StockCell({ rowLabel, value, onValue, disabled, hideLabel, t }) {
  const named = t('products.variants.cell', { field: t('products.stock'), variant: rowLabel });
  return (
    <NumberInput
      label={named}
      hideLabel={hideLabel}
      aria-label={named}
      value={stockValue(value)}
      min={0}
      placeholder={t('products.stockUntracked')}
      disabled={disabled}
      onChange={(n) => onValue(n == null ? '' : n)}
    />
  );
}

function EnableCell({ rowLabel, checked, onValue, disabled, hideLabel, t }) {
  const named = t('products.variants.cell', { field: t('products.variants.enabled'), variant: rowLabel });
  return (
    <div className={hideLabel ? 'relative [&_label]:absolute [&_label]:h-px [&_label]:w-px [&_label]:overflow-hidden [&_label]:whitespace-nowrap' : undefined}>
      <Toggle label={named} checked={checked} disabled={disabled} onChange={onValue} />
    </div>
  );
}

/**
 * Edit up to three options and the generated variant rows.
 * @param {object} props
 * @param {object[]} props.options
 * @param {object[]} props.variants
 * @param {(next: { options: object[], variants: object[] }) => void} props.onChange
 * @param {(valid: boolean) => void} [props.onValidity]
 * @param {boolean} [props.disabled]
 * @param {string} [props.currency] suffix on price fields
 */
export function VariantMatrix({ options, variants, onChange, onValidity, disabled = false, currency }) {
  const { t } = useT();
  const [ask, confirmElement] = useConfirm();
  const [priceAll, setPriceAll] = useState('');
  const [stockAll, setStockAll] = useState(null);
  const [draft, setDraft] = useState(null);
  const list = Array.isArray(options) ? options : [];
  const rows = Array.isArray(variants) ? variants : [];
  const issues = validateOptions(list);
  const duplicateKey = findDuplicate(list, rows);
  const capped = combinationInfo(list).capped;
  const lines = problemLines(list, issues, duplicateKey, capped, t);
  onValidity?.(lines.length === 0);

  const emit = (next) => onChange?.({ options: next.options, variants: next.variants });
  const patchRow = (id, fields) => onChange?.({ options: list, variants: updateVariant(rows, id, fields) });

  function shown(index, kind, committed) {
    if (draft && draft.index === index && draft.kind === kind) return draft.text;
    return committed;
  }

  async function onRemove(index) {
    if (disabled) return;
    const option = list[index];
    const name = option?.name == null ? '' : String(option.name);
    if (optionHasStock(rows, name)) {
      const ok = await ask({
        title: t('products.variants.confirmTitle', { name: name.trim() || t('products.variants.optionName') }),
        message: t('products.variants.confirmMessage'),
        confirmLabel: t('products.variants.confirmRemove'),
        tone: 'danger',
      });
      if (!ok) return;
    }
    const nextOptions = list.filter((_, i) => i !== index);
    const stripped = nextOptions.some((option) => option?.name === name)
      ? rows
      : rows.map((variant) => {
        if (!variant?.optionValues || !Object.prototype.hasOwnProperty.call(variant.optionValues, name)) return variant;
        const optionValues = { ...variant.optionValues };
        delete optionValues[name];
        return { ...variant, optionValues };
      });
    setDraft(null);
    onChange?.({ options: nextOptions, variants: syncVariants(nextOptions, stripped) });
  }

  const editors = (variant, label, hideLabel) => {
    const id = variant.id;
    return [
      <TextCell key="sku" t={t} field={t('products.sku')} rowLabel={label} value={variant.sku} disabled={disabled} hideLabel={hideLabel} onValue={(text) => patchRow(id, { sku: text })} />,
      <TextCell key="price" t={t} field={t('products.price')} rowLabel={label} value={variant.price} disabled={disabled} hideLabel={hideLabel} suffix={currency} onValue={(text) => patchRow(id, { price: text })} />,
      <TextCell key="sale" t={t} field={t('products.variants.salePrice')} rowLabel={label} value={variant.salePrice} disabled={disabled} hideLabel={hideLabel} suffix={currency} onValue={(text) => patchRow(id, { salePrice: text })} />,
      <StockCell key="stock" t={t} rowLabel={label} value={variant.stockQty} disabled={disabled} hideLabel={hideLabel} onValue={(stockQty) => patchRow(id, { stockQty })} />,
      <TextCell key="barcode" t={t} field={t('products.variants.barcode')} rowLabel={label} value={variant.barcode} disabled={disabled} hideLabel={hideLabel} onValue={(text) => patchRow(id, { barcode: text })} />,
      <EnableCell key="enabled" t={t} rowLabel={label} checked={variant.enabled !== false} disabled={disabled} hideLabel={hideLabel} onValue={(enabled) => patchRow(id, { enabled })} />,
    ];
  };

  return (
    <div className="space-y-6">
      <Section title={t('products.variants.options')}>
        <div className="space-y-3">
          {list.map((option, index) => {
            const nameLabel = t('products.variants.optionName');
            const valuesLabel = t('products.variants.values');
            const removeName = t('products.variants.removeNamed', { name: String(option?.name ?? '').trim() || nameLabel });
            return (
              <div key={`option-${index}`} className="flex flex-col gap-3 rounded-cms border border-subtle p-3 md:flex-row md:items-end">
                <Input
                  className="md:w-48"
                  label={nameLabel}
                  aria-label={nameLabel}
                  value={shown(index, 'name', option?.name ?? '')}
                  disabled={disabled}
                  autoComplete="off"
                  onChange={(text) => {
                    setDraft({ index, kind: 'name', text });
                    const next = applyName(list, rows, index, text);
                    if (next.options !== list || next.variants !== rows) emit(next);
                  }}
                  onBlur={() => {
                    if (!draft || draft.index !== index || draft.kind !== 'name') return;
                    const trimmed = draft.text.trim();
                    setDraft(null);
                    if (trimmed !== String(option?.name ?? '')) emit(applyName(list, rows, index, trimmed));
                  }}
                />
                <Input
                  className="min-w-0 flex-1"
                  label={valuesLabel}
                  aria-label={valuesLabel}
                  hint={t('products.variants.valuesHint')}
                  value={shown(index, 'values', (Array.isArray(option?.values) ? option.values : []).join(', '))}
                  disabled={disabled}
                  autoComplete="off"
                  onChange={(text) => setDraft({ index, kind: 'values', text })}
                  onBlur={() => {
                    if (!draft || draft.index !== index || draft.kind !== 'values') return;
                    const text = draft.text;
                    setDraft(null);
                    const next = applyValues(list, rows, index, parseValues(text));
                    if (next.options !== list || next.variants !== rows) emit(next);
                  }}
                  onKeyDown={(event) => {
                    if (event.key !== 'Enter') return;
                    event.preventDefault();
                    event.currentTarget.blur();
                  }}
                />
                <Button variant="plain" disabled={disabled} aria-label={removeName} onClick={() => onRemove(index)}>
                  {t('products.variants.removeOption')}
                </Button>
              </div>
            );
          })}
        </div>
        <Button variant="secondary" disabled={disabled || list.length >= 3} onClick={() => {
          if (disabled || list.length >= 3) return;
          setDraft(null);
          onChange?.({ options: [...list, { name: '', values: [] }], variants: rows });
        }}
        >
          {t('products.variants.addOption')}
        </Button>
      </Section>

      {lines.length ? (
        <Banner tone="danger" title={t('products.variants.problemTitle')}>
          <ul className="list-disc pl-4">
            {lines.map((line, index) => <li key={`${index}-${line}`}>{line}</li>)}
          </ul>
        </Banner>
      ) : null}

      <Section title={t('products.variants')}>
        {rows.length ? (
          <div className="mb-3 flex flex-col gap-3 md:flex-row md:items-end">
            <div className="flex min-w-0 flex-1 items-end gap-2">
              <Input
                className="min-w-0 flex-1"
                label={t('products.variants.bulkPrice')}
                aria-label={t('products.variants.bulkPrice')}
                value={priceAll}
                onChange={setPriceAll}
                disabled={disabled}
                suffix={currency || undefined}
              />
              <Button disabled={disabled} onClick={() => onChange?.({ options: list, variants: bulkSet(rows, rows.map((variant) => variant.id), 'price', priceAll) })}>
                {t('products.variants.applyPrice')}
              </Button>
            </div>
            <div className="flex min-w-0 flex-1 items-end gap-2">
              <NumberInput
                className="min-w-0 flex-1"
                label={t('products.variants.bulkStock')}
                aria-label={t('products.variants.bulkStock')}
                value={stockAll}
                min={0}
                onChange={setStockAll}
                disabled={disabled}
              />
              <Button disabled={disabled} onClick={() => {
                const ids = rows.filter((variant) => variant.enabled !== false).map((variant) => variant.id);
                onChange?.({ options: list, variants: bulkSet(rows, ids, 'stockQty', stockAll == null ? '' : stockAll) });
              }}
              >
                {t('products.variants.applyStock')}
              </Button>
            </div>
          </div>
        ) : (
          <p className="text-sm text-muted">{t('products.variants.empty')}</p>
        )}

        {rows.length ? (
          <>
            <div className="hidden overflow-x-auto md:block">
              <table className="w-full border-collapse text-sm">
                <caption className="cms-sr-only">{t('products.variants.table')}</caption>
                <thead>
                  <tr className="border-b border-subtle text-left text-xs text-muted">
                    <th scope="col" className="px-3 py-2 font-semibold">{t('products.variants.variant')}</th>
                    <th scope="col" className="px-2 py-2 font-semibold">{t('products.sku')}</th>
                    <th scope="col" className="px-2 py-2 font-semibold">{t('products.price')}</th>
                    <th scope="col" className="px-2 py-2 font-semibold">{t('products.variants.salePrice')}</th>
                    <th scope="col" className="px-2 py-2 font-semibold">{t('products.stock')}</th>
                    <th scope="col" className="px-2 py-2 font-semibold">{t('products.variants.barcode')}</th>
                    <th scope="col" className="px-2 py-2 font-semibold">{t('products.variants.enabled')}</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((variant, index) => {
                    const label = combinationLabel(list, variant);
                    const [sku, price, sale, stock, barcode, enabled] = editors(variant, label, true);
                    return (
                      <tr key={`${variant.id}-${index}`} className="border-b border-subtle last:border-0">
                        <th scope="row" className="px-3 py-2 text-left align-top font-medium text-fg">{label}</th>
                        <td className="px-2 py-2 align-top">{sku}</td>
                        <td className="px-2 py-2 align-top">{price}</td>
                        <td className="px-2 py-2 align-top">{sale}</td>
                        <td className="px-2 py-2 align-top">{stock}</td>
                        <td className="px-2 py-2 align-top">{barcode}</td>
                        <td className="px-2 py-2 align-top">{enabled}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <ul className="space-y-3 md:hidden" aria-label={t('products.variants.table')}>
              {rows.map((variant, index) => {
                const label = combinationLabel(list, variant);
                return (
                  <li key={`card-${variant.id}-${index}`} className="space-y-2 rounded-cms border border-subtle bg-surface p-3">
                    <p className="text-sm font-medium text-fg">{label}</p>
                    {editors(variant, label, false)}
                  </li>
                );
              })}
            </ul>
          </>
        ) : null}
      </Section>
      {confirmElement}
    </div>
  );
}
