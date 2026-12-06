/**
 * Product editor form: the fields the server stores, plus custom-field rows and image order.
 * The payload is the POST/PUT body. It never includes claims.
 */

import { findDuplicate, validateOptions } from './variant-matrix-model.js';

export const IMAGE_CAP = 20;
export const CUSTOM_CAP = 30;
export const CUSTOM_STRING = 2000;
export const CUSTOM_LIST = 50;
/** Same kinds the server accepts. */
export const PRODUCT_KINDS = ['physical', 'digital', 'service', 'booking', 'subscription', 'giftcard'];
export const CUSTOM_TYPES = ['text', 'longtext', 'number', 'boolean', 'date', 'url', 'color'];
const KEY_RE = /^[a-z][a-z0-9_]{0,39}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const URL_RE = /^https?:\/\//i;
const AVAILABILITY = ['in_stock', 'preorder', 'coming_soon'];

function clone(value) {
  if (Array.isArray(value)) return value.map(clone);
  if (value && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value)) out[key] = clone(value[key]);
    return out;
  }
  return value;
}

function blankBooking() {
  return { durationMinutes: 60, bufferMinutes: 0, capacity: 1, staffIds: [], requiresConfirmation: false };
}

function blankSubscription() {
  return { interval: 'month', intervalCount: 1, trialDays: 0 };
}

function blankGiftcard() {
  return { amounts: [], allowCustom: false, min: 100, max: 10000 };
}

/** A new product form. Status starts as draft; publish switches it to active. */
export function blankProduct() {
  return {
    name: '',
    subtitle: '',
    sku: '',
    brand: '',
    kind: 'physical',
    price: '',
    comparePrice: '',
    salePrice: '',
    contactInsteadOfPrice: false,
    priceLabel: '',
    description: '',
    images: [],
    customRows: [],
    options: [],
    variants: [],
    variantsValid: true,
    stockQty: '',
    lowStockAt: '',
    backorders: 'no',
    status: 'draft',
    categoryIds: [],
    collectionIds: [],
    availability: 'in_stock',
    availableFrom: '',
    relatedIds: [],
    upsellIds: [],
    crossSellIds: [],
    handle: '',
    seo: { title: '', description: '', ogImage: '', noindex: false },
    tags: [],
    allergens: '',
    included: [],
    bullets: [],
    extraTexts: [],
    extraOptions: [],
    cta: '',
    productType: 'normal',
    soldOut: false,
    sortOrder: 0,
    taxClass: '',
    requiresShipping: true,
    barcode: '',
    weightGrams: '',
    saleFrom: '',
    saleTo: '',
    maxPerOrder: '',
    digitalFiles: [],
    downloadLimit: 5,
    downloadDays: 30,
    booking: blankBooking(),
    subscription: blankSubscription(),
    giftcard: blankGiftcard(),
    reviewsEnabled: true,
    plan: null,
    modifierGroups: [],
    translations: {},
  };
}

function validDate(text) {
  if (!DATE_RE.test(text)) return false;
  const [year, month, day] = text.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function inferType(value) {
  if (typeof value === 'boolean') return 'boolean';
  if (typeof value === 'number') return 'number';
  if (Array.isArray(value) || (value && typeof value === 'object')) return 'text';
  const text = value == null ? '' : String(value);
  if (COLOR_RE.test(text)) return 'color';
  if (validDate(text)) return 'date';
  if (URL_RE.test(text)) return 'url';
  if (text.length > 80 || text.includes('\n')) return 'longtext';
  return 'text';
}

function rowsFromCustom(custom) {
  if (!custom || typeof custom !== 'object' || Array.isArray(custom)) return [];
  return Object.entries(custom).map(([key, value]) => ({
    key,
    type: inferType(value),
    value: clone(value),
  }));
}

function imagesFromProduct(product) {
  const list = Array.isArray(product?.images) ? product.images : [];
  if (list.length) {
    return list.map((image) => ({
      url: image?.url || '',
      alt: image?.alt || '',
      credit: image?.credit || '',
      ...(image?.width ? { width: image.width } : {}),
      ...(image?.height ? { height: image.height } : {}),
    }));
  }
  if (product?.imageUrl) return [{ url: String(product.imageUrl), alt: '', credit: '' }];
  return [];
}

function categoryIdsFrom(product) {
  if (Array.isArray(product?.categoryIds) && product.categoryIds.length) return product.categoryIds.map(String);
  if (product?.categoryId) return [String(product.categoryId)];
  return [];
}

/** Stored product -> form. Claims are not copied. */
export function formFromProduct(product) {
  const form = blankProduct();
  const src = product && typeof product === 'object' ? product : null;
  if (!src) return form;
  for (const key of Object.keys(form)) {
    if (key === 'customRows' || key === 'images' || key === 'variantsValid' || key === 'categoryIds') continue;
    if (src[key] !== undefined) form[key] = clone(src[key]);
  }
  form.images = imagesFromProduct(src);
  form.customRows = rowsFromCustom(src.custom);
  form.categoryIds = categoryIdsFrom(src);
  form.variantsValid = true;
  if (!form.seo || typeof form.seo !== 'object') form.seo = { title: '', description: '', ogImage: '', noindex: false };
  return form;
}

function encodeCustom(row) {
  if (Array.isArray(row.value)) {
    return row.value.slice(0, CUSTOM_LIST).map((item) => (
      typeof item === 'number' && Number.isFinite(item) ? item : String(item ?? '').slice(0, CUSTOM_STRING)
    ));
  }
  if (row.value && typeof row.value === 'object') return clone(row.value);
  if (row.type === 'number') {
    if (typeof row.value === 'number' && Number.isFinite(row.value)) return row.value;
    if (row.value === '' || row.value == null) return undefined;
    const n = Number(String(row.value).replace(',', '.'));
    return Number.isFinite(n) ? n : undefined;
  }
  if (row.type === 'boolean') return row.value === true || row.value === 'true';
  if (row.value == null) return '';
  return String(row.value).slice(0, CUSTOM_STRING);
}

function customFromRows(rows) {
  const out = {};
  for (const row of Array.isArray(rows) ? rows : []) {
    if (Object.keys(out).length >= CUSTOM_CAP) break;
    const key = String(row?.key ?? '');
    if (!key) continue;
    const value = encodeCustom(row);
    if (value !== undefined) out[key] = value;
  }
  return out;
}

function idList(value, max) {
  const out = [];
  const seen = new Set();
  for (const item of Array.isArray(value) ? value : []) {
    const id = String(item ?? '').trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    if (out.length >= max) break;
  }
  return out;
}

function imagePayload(image) {
  const out = { url: String(image?.url || ''), alt: String(image?.alt || '') };
  if (image?.credit) out.credit = String(image.credit);
  const width = Number(image?.width);
  const height = Number(image?.height);
  if (Number.isInteger(width) && width > 0) out.width = width;
  if (Number.isInteger(height) && height > 0) out.height = height;
  return out;
}

/**
 * Body for POST/PUT /products. Only fields the server normalizes. Never sends claims.
 * @param {object} form
 */
export function payloadFromForm(form) {
  const src = form && typeof form === 'object' ? form : {};
  const images = (Array.isArray(src.images) ? src.images : []).slice(0, IMAGE_CAP).filter((image) => image?.url).map(imagePayload);
  const categoryIds = idList(src.categoryIds, 20);
  const body = {
    name: String(src.name ?? '').trim(),
    subtitle: String(src.subtitle ?? ''),
    sku: String(src.sku ?? ''),
    brand: String(src.brand ?? ''),
    kind: PRODUCT_KINDS.includes(src.kind) ? src.kind : 'physical',
    price: src.price === undefined || src.price === null ? '' : src.price,
    comparePrice: String(src.comparePrice ?? ''),
    salePrice: src.salePrice === undefined || src.salePrice === null ? '' : src.salePrice,
    contactInsteadOfPrice: Boolean(src.contactInsteadOfPrice),
    priceLabel: String(src.priceLabel ?? ''),
    description: String(src.description ?? ''),
    imageUrl: images[0]?.url || '',
    images,
    categoryId: categoryIds[0] || '',
    categoryIds,
    collectionIds: idList(src.collectionIds, 50),
    tags: Array.isArray(src.tags) ? src.tags.map((tag) => String(tag)) : [],
    relatedIds: idList(src.relatedIds, 20),
    upsellIds: idList(src.upsellIds, 20),
    crossSellIds: idList(src.crossSellIds, 20),
    custom: customFromRows(src.customRows),
    availability: AVAILABILITY.includes(src.availability) ? src.availability : 'in_stock',
    availableFrom: String(src.availableFrom ?? ''),
    seo: {
      title: String(src.seo?.title ?? ''),
      description: String(src.seo?.description ?? ''),
      ogImage: String(src.seo?.ogImage ?? ''),
      noindex: Boolean(src.seo?.noindex),
    },
    status: src.status === 'draft' ? 'draft' : 'active',
    options: clone(src.options || []),
    variants: clone(src.variants || []),
    stockQty: src.stockQty === undefined || src.stockQty === null ? '' : src.stockQty,
    lowStockAt: src.lowStockAt === undefined || src.lowStockAt === null ? '' : src.lowStockAt,
    backorders: src.backorders === 'yes' ? 'yes' : 'no',
    allergens: String(src.allergens ?? ''),
    included: clone(src.included || []),
    bullets: clone(src.bullets || src.included || []),
    extraTexts: clone(src.extraTexts || []),
    extraOptions: clone(src.extraOptions || []),
    cta: String(src.cta ?? ''),
    productType: src.productType || 'normal',
    soldOut: Boolean(src.soldOut),
    sortOrder: Number.isFinite(Number(src.sortOrder)) ? Number(src.sortOrder) : 0,
    taxClass: String(src.taxClass ?? ''),
    requiresShipping: Boolean(src.requiresShipping),
    barcode: String(src.barcode ?? ''),
    weightGrams: src.weightGrams === undefined || src.weightGrams === null ? '' : src.weightGrams,
    saleFrom: String(src.saleFrom ?? ''),
    saleTo: String(src.saleTo ?? ''),
    maxPerOrder: src.maxPerOrder === undefined || src.maxPerOrder === null ? '' : src.maxPerOrder,
    digitalFiles: clone(src.digitalFiles || []),
    downloadLimit: src.downloadLimit === undefined || src.downloadLimit === null || src.downloadLimit === '' ? 5 : src.downloadLimit,
    downloadDays: src.downloadDays === undefined || src.downloadDays === null || src.downloadDays === '' ? 30 : src.downloadDays,
    booking: clone(src.booking || blankBooking()),
    subscription: clone(src.subscription || blankSubscription()),
    giftcard: clone(src.giftcard || blankGiftcard()),
    reviewsEnabled: src.reviewsEnabled !== false,
    plan: src.plan ? clone(src.plan) : null,
    modifierGroups: clone(src.modifierGroups || []),
    translations: clone(src.translations || {}),
  };
  if (src.handle) body.handle = String(src.handle);
  delete body.claims;
  return body;
}

function priceOk(form) {
  if (form?.contactInsteadOfPrice) return true;
  const price = form?.price;
  if (typeof price === 'number') return Number.isFinite(price) && price >= 0;
  if (typeof price === 'string' && price.trim() !== '') {
    const text = price.trim().replace(',', '.');
    if (!/^\d+(\.\d+)?$/.test(text)) return false;
    const n = Number(text);
    return Number.isFinite(n) && n >= 0;
  }
  return false;
}

function variantsInvalid(form) {
  if (form?.variantsValid === false) return true;
  const options = Array.isArray(form?.options) ? form.options : [];
  if (validateOptions(options).length) return true;
  if (findDuplicate(options, form?.variants)) return true;
  return false;
}

/**
 * Problems that block a save. Codes: required, invalid.
 * @param {object} form
 * @returns {{field: string, code: string}[]}
 */
export function validateForm(form) {
  const issues = [];
  if (!String(form?.name ?? '').trim()) issues.push({ field: 'name', code: 'required' });
  if (!priceOk(form)) issues.push({ field: 'price', code: 'invalid' });
  if (variantsInvalid(form)) issues.push({ field: 'variants', code: 'invalid' });
  const from = String(form?.availableFrom ?? '').trim();
  if (from && !validDate(from)) issues.push({ field: 'availableFrom', code: 'invalid' });
  return issues;
}

/**
 * Publish stays off while the form is invalid, and while a regulated product has no sign-off.
 * A product with no claims is not held back.
 * @param {object} form
 * @param {object} [product]
 */
export function canPublish(form, product) {
  if (validateForm(form).length) return false;
  const claims = product?.claims;
  if (claims && claims.regulated === true && claims.signoff == null) return false;
  return true;
}

function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).filter((key) => value[key] !== undefined).sort().map((key) => `${JSON.stringify(key)}:${stable(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

/** True when the form differs from the snapshot taken at load or the last save. */
export function isDirty(initial, current) {
  return stable(initial) !== stable(current);
}

function valueOverLimit(row) {
  const value = row?.value;
  if (typeof value === 'string' && value.length > CUSTOM_STRING) return true;
  if (typeof value === 'number' && !Number.isFinite(value)) return true;
  if (Array.isArray(value)) {
    if (value.length > CUSTOM_LIST) return true;
    if (value.some((item) => typeof item === 'string' && item.length > CUSTOM_STRING)) return true;
  }
  return false;
}

/**
 * Bad or duplicate keys, values over the server limits, and more than 30 rows.
 * Codes: bad-key, duplicate, too-long, too-many.
 * @param {object[]} rows
 */
export function customRowErrors(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const issues = [];
  const seen = new Set();
  list.forEach((row, index) => {
    const key = String(row?.key ?? '');
    if (!KEY_RE.test(key)) issues.push({ index, field: 'custom.key', code: 'bad-key' });
    else if (seen.has(key)) issues.push({ index, field: 'custom.key', code: 'duplicate' });
    else seen.add(key);
    if (valueOverLimit(row)) issues.push({ index, field: 'custom.value', code: 'too-long' });
  });
  if (list.length > CUSTOM_CAP) issues.push({ field: 'custom', code: 'too-many' });
  return issues;
}

/** Move one image. The list length stays the same. Out-of-range indexes are ignored. */
export function moveImage(images, from, to) {
  const list = (Array.isArray(images) ? images : []).map((image) => ({ ...image }));
  const start = Number(from);
  const end = Number(to);
  if (!Number.isInteger(start) || !Number.isInteger(end)) return list;
  if (start < 0 || end < 0 || start >= list.length || end >= list.length || start === end) return list;
  const [item] = list.splice(start, 1);
  list.splice(end, 0, item);
  return list;
}

/** Drop one image. */
export function removeImage(images, index) {
  return (Array.isArray(images) ? images : []).filter((_, i) => i !== index).map((image) => ({ ...image }));
}

/** Set one image's alt text. */
export function setAlt(images, index, alt) {
  return (Array.isArray(images) ? images : []).map((image, i) => (
    i === index ? { ...image, alt: String(alt ?? '') } : { ...image }
  ));
}

/** Make this image the cover (index 0). The payload's imageUrl is that url. */
export function setCover(images, index) {
  return moveImage(images, index, 0);
}

/** Append images, stopping at 20. */
export function addImages(images, incoming) {
  const list = (Array.isArray(images) ? images : []).map((image) => ({ ...image }));
  for (const image of Array.isArray(incoming) ? incoming : []) {
    if (list.length >= IMAGE_CAP) break;
    if (!image?.url) continue;
    list.push({ ...image });
  }
  return list;
}
