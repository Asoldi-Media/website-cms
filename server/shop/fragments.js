/**
 * Storefront HTML for the page shell, and the legal snippets the legacy cart page shares with it.
 * Values from the shop, the cart and the request are escaped. Rich text goes through the sanitizer.
 */
import { formatLocal } from './bookings.js';
import { minorFactor } from './money.js';
import { productVariants, subscriptionTerms, variantLabel, variantPricing, variantStockQty } from './product.js';
import { isPublicProduct } from '../catalog.js';
import { descriptionText } from '../description.js';
import { fmt, formatMinor, localizeSetting, storefrontStrings } from '../i18n/index.js';
import { noticeFragment } from '../page-shell.js';
import { buildPath } from '../routes-map.js';
import { esc, richText, safeUrl } from '../sanitize.js';
import { relatedProducts } from '../ssr-fill.js';
import { themeClass } from '../theme-css.js';

/** The customer withdrawal form (angreskjema) every site serves. */
export const WITHDRAWAL_FORM_PATH = '/api/cms/angreskjema';

/** Norwegian strings when the caller does not pass a table. */
function table(strings) {
  return strings || storefrontStrings('nb');
}

/** A stored default delivery name in the site language. A name the owner wrote is kept. */
function shippingName(name, strings) {
  return localizeSetting(name, 'defaultMethod', strings);
}

/** Escaped currency text. `money`, when given, is used instead of the table's formatter. */
function showMoney(strings, money) {
  return money || ((minor, currency) => esc(formatMinor(minor, currency, strings)));
}

/** A major amount (as entered on the product) as escaped currency text. */
function majorText(value, currency, strings) {
  return esc(formatMinor(Math.round(Number(value) * minorFactor(currency)), currency, strings));
}

/** `cms-btn`, the theme's button class, and the secondary modifier when asked. */
function btnClass(seed, secondary = false) {
  const theme = themeClass(seed, 'button');
  return `cms-btn${secondary ? ' cms-btn--secondary' : ''}${theme ? ` ${theme}` : ''}`;
}

function testNotice(settings, strings) {
  if (!settings?.orders?.testMode) return '';
  return noticeFragment(`${strings.common.testModeLabel} ${strings.common.testModeBody}`, { tone: 'error' });
}

function errorNotices(errors) {
  return (errors || []).map((error) => noticeFragment(error?.message || error, { tone: 'error' })).join('');
}

function productHref(id, routes) {
  return buildPath('product', { slug: id }, routes) || '/';
}

function contactHref(seed) {
  const page = (seed?.pages || []).find((item) => item?.kind === 'contact' && typeof item.route === 'string' && item.route.startsWith('/'));
  return page?.route || '/';
}

/** A booking time as the line shows it: `formatLocal` for Norwegian, the same parts in the page language otherwise. */
function bookingTime(iso, strings) {
  if (strings.locale.html === 'nb') return formatLocal(iso);
  return new Date(iso).toLocaleString(strings.locale.intl, { timeZone: 'Europe/Oslo', weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
}

/**
 * The line title used in the cart, the checkout and the confirmation: name, variant, extras,
 * booking time, gift-card recipient and renewal. With Norwegian strings this is the legacy line.
 * @param {object} line
 * @param {object} [strings]
 */
export function lineName(line, strings) {
  const s = table(strings);
  let out = esc(line?.name);
  if (line?.variantLabel) out += ` <span class="muted">\u2013 ${esc(line.variantLabel)}</span>`;
  if (line?.extras?.length) out += `<br><span class="muted small">${esc(line.extras.join(', '))}</span>`;
  if (line?.booking) out += `<br><span class="muted small">${esc(bookingTime(line.booking.start, s))}</span>`;
  if (line?.giftcard?.recipientName) out += `<br><span class="muted small">${esc(fmt(s.cart.lineFor, { name: line.giftcard.recipientName }))}</span>`;
  if (line?.recurring) {
    const interval = s.common.intervals[line.recurring.interval] || s.common.intervals.month;
    out += `<br><span class="muted small">${esc(fmt(s.cart.renewsEvery, { interval }))}</span>`;
  }
  return out;
}

/**
 * Subtotal, discounts, shipping, VAT and total. With Norwegian strings and the default money
 * formatter this is the legacy totals table.
 * @param {object} priced
 * @param {object} [strings]
 * @param {{money?: (minor: number, currency: string) => string}} [options]
 */
export function totalsTable(priced, strings, { money = null } = {}) {
  const s = table(strings);
  const show = showMoney(s, money);
  const c = priced.currency;
  const rows = [`<tr><td>${esc(s.cart.subtotal)}</td><td class="r">${show(priced.subtotalMinor, c)}</td></tr>`];
  for (const discount of priced.discounts) {
    if (discount.amountMinor) rows.push(`<tr><td>${esc(fmt(s.cart.discount, { title: discount.title || discount.code }))}</td><td class="r">\u2212${show(discount.amountMinor, c)}</td></tr>`);
  }
  if (priced.shipping.required) {
    const label = priced.shipping.method ? fmt(s.cart.shippingNamed, { name: shippingName(priced.shipping.method.name, s) }) : s.cart.shipping;
    rows.push(`<tr><td>${esc(label)}</td><td class="r">${priced.shipping.amountMinor ? show(priced.shipping.amountMinor, c) : esc(s.common.free)}</td></tr>`);
  }
  rows.push(`<tr class="big"><td>${esc(s.cart.total)}</td><td class="r">${show(priced.totalMinor, c)}</td></tr>`);
  for (const tax of priced.taxLines) {
    if (tax.taxMinor) rows.push(`<tr><td class="muted small">${esc(fmt(s.cart.vatOf, { rate: tax.rate }))}</td><td class="r muted small">${show(tax.taxMinor, c)}</td></tr>`);
  }
  for (const card of priced.giftcardPayments) rows.push(`<tr><td>${esc(fmt(s.cart.appliedGiftCard, { last4: card.last4 }))}</td><td class="r">\u2212${show(card.amountMinor, c)}</td></tr>`);
  if (priced.giftcardPayments.length || priced.trialDays) rows.push(`<tr class="big"><td>${esc(s.cart.dueNow)}</td><td class="r">${show(priced.amountDueMinor, c)}</td></tr>`);
  return `<table class="tot">${rows.join('')}</table>`;
}

/**
 * The legacy seller line (`<p class="seller">`). Empty when there is no seller.
 * @param {object} seller
 * @param {object} [strings]
 */
export function sellerLine(seller, strings) {
  if (!seller) return '';
  const s = table(strings).legal;
  let text = esc(seller.name);
  if (seller.orgNumber) {
    text += ` \u00b7 ${s.orgPrefix} ${esc(seller.orgNumber)}`;
    if (seller.vatRegistered) text += s.vatSuffix;
  }
  if (seller.address) text += ` \u00b7 ${esc(seller.address)}`;
  if (seller.email) text += ` \u00b7 ${esc(seller.email)}`;
  if (seller.phone) text += ` \u00b7 ${esc(seller.phone)}`;
  return `<p class="seller">${text}</p>`;
}

/**
 * The terms paragraph from the legacy legal card, including the terms link when one is set.
 * @param {object} settings
 * @param {object} [strings]
 */
export function termsParagraph(settings, strings) {
  const s = table(strings);
  const text = localizeSetting(settings?.checkout?.termsText, 'terms', s);
  const url = settings?.checkout?.termsUrl;
  const link = url ? ` <a href="${esc(url)}" target="_blank" rel="noopener">${esc(s.legal.readTerms)}</a>` : '';
  return `<p class="small">${esc(text)}${link}</p>`;
}

/**
 * The withdrawal paragraph from the legacy legal card, including the form link.
 * @param {object} settings
 * @param {object} [strings]
 */
export function withdrawalParagraph(settings, strings) {
  const s = table(strings);
  const text = localizeSetting(settings?.checkout?.withdrawalText, 'withdrawal', s);
  return `<p class="small"><strong>${esc(s.withdrawal.label)}</strong> ${esc(text)} <a href="${WITHDRAWAL_FORM_PATH}" target="_blank" rel="noopener">${esc(s.withdrawal.form)}</a></p>`;
}

/**
 * The terms checkbox from the legacy legal card.
 * @param {object} [strings]
 */
export function termsCheckbox(strings) {
  const s = table(strings);
  return `<label class="check"><input type="checkbox" name="terms" value="1" required> <span class="small">${esc(s.legal.termsCheckbox)}</span></label>`;
}

/** The legal card the legacy cart page wraps around the three snippets. */
function legalCard(settings, strings) {
  return `<div class="card" style="background:#fafaf8;margin:12px 0 0">${termsParagraph(settings, strings)}
${withdrawalParagraph(settings, strings)}
${termsCheckbox(strings)}</div>`;
}

function priceHtml(product, variant, currency, strings, now) {
  const s = table(strings);
  const pricing = variantPricing(product, variant, now);
  if (pricing.price == null) return '';
  const terms = subscriptionTerms(product);
  const suffix = terms ? ` / ${esc(s.common.intervals[terms.interval] || s.common.intervals.month)}` : '';
  const current = majorText(pricing.price, currency, s);
  if (!pricing.onSale) return `<p class="price">${current}${suffix}</p>`;
  const until = product.saleTo ? ` \u00b7 ${esc(fmt(s.product.saleUntil, { date: new Date(product.saleTo).toLocaleDateString(s.locale.intl) }))}` : '';
  return `<p class="price sale">${current}${suffix}<span class="was">${majorText(pricing.regular, currency, s)}</span></p><p class="muted small">${esc(fmt(s.product.beforePrice, { price: formatMinor(Math.round(Number(pricing.beforePrice) * minorFactor(currency)), currency, s) }))}${until}</p>`;
}

function hiddenInput(name, value) {
  return `<input type="hidden" name="${esc(name)}" value="${esc(value)}">`;
}

/**
 * The notify-me form, or the thanks line after a sign-up. Empty when neither flag is set,
 * so every other product state stays as it was.
 * @param {object} options
 */
export function notifyFormFragment({ product, strings, notify = false, notified = false } = {}) {
  if (!notify && !notified) return '';
  const s = table(strings);
  const done = notified ? `<p>${esc(s.product.notifyDone)}</p>` : '';
  if (!notify || !product) return done;
  const label = s.product.notifyConsent;
  return `${done}<form method="post" action="/api/cms/email/waitlist" enctype="application/x-www-form-urlencoded">${hiddenInput('productId', product.id)}<label for="notify-email">${esc(s.product.notifyEmail)}</label><input id="notify-email" type="email" name="email" maxlength="320" required autocomplete="email"><label class="check"><input type="checkbox" name="consent" value="1" required> <span>${esc(label)}</span></label>${hiddenInput('consentText', label)}<input type="hidden" name="_gotcha" value=""><button class="${btnClass(null)}" type="submit">${esc(s.product.notifySubmit)}</button></form>`;
}

/**
 * Variant, quantity, price, stock, booking, gift card and extras, or the closed and display states.
 * The form posts to `/api/cms/cart/add`. The date picker is its own GET form.
 * `notify` adds the waitlist form. `notified` adds the thanks line.
 * @param {object} options
 */
export function productBuyFragment({ product, settings, providers = [], strings, routes, shopMode = 'sell', variantId = '', date = '', slots = null, now = Date.now(), seed = null, contact = '', notify = false, notified = false } = {}) {
  const s = table(strings);
  const currency = settings?.currency;
  const href = contact || contactHref(seed);
  const link = `<p><a class="${btnClass(seed, true)}" href="${esc(href)}">${esc(s.product.contact)}</a></p>`;
  if (shopMode === 'none') return '';
  const extra = notifyFormFragment({ product, strings: s, notify, notified });
  if (shopMode === 'closed') return `<p>${esc(s.product.comingSoon)}</p>${link}${extra}`;
  if (shopMode === 'display') return `${link}${extra}`;
  if (!product) return '';
  if (product.contactInsteadOfPrice || typeof product.price === 'string' || (product.plan && product.plan.ctaMode !== 'buy')) return `<p>${esc(s.product.contactToOrder)}</p>${link}${extra}`;
  const variants = productVariants(product);
  const chosen = variants.find((variant) => variant.id === variantId) || variants[0];
  const fields = [priceHtml(product, chosen, currency, s, now)];
  const qty = chosen ? variantStockQty(product, chosen) : null;
  if (product.backorders !== 'yes' && typeof qty === 'number') {
    if (qty <= 0) fields.push(`<p>${esc(s.product.soldOut)}</p>`);
    else if (qty <= (settings.checkout.lowStockAt ?? 3)) fields.push(`<p>${esc(fmt(s.product.lowStock, { count: qty }))}</p>`);
  }
  if (product.kind === 'booking') {
    const path = productHref(product.id, routes);
    fields.push(`<form method="get" action="${esc(path)}">${chosen && chosen.id !== 'default' ? hiddenInput('variant', chosen.id) : ''}<label for="date">${esc(s.product.date)}</label><input id="date" type="date" name="date" value="${esc(date)}"><button class="${btnClass(seed, true)}" type="submit">${esc(s.product.showTimes)}</button></form>`);
  }
  const controls = [];
  if (product.variants?.length) {
    const legend = esc(product.options.map((option) => option.name).join(' / '));
    if (variants.length <= 4) {
      const radios = variants.map((variant) => {
        const pricing = variantPricing(product, variant, now);
        const stock = variantStockQty(product, variant);
        const out = product.backorders !== 'yes' && typeof stock === 'number' && stock <= 0;
        return `<label class="check"><input type="radio" name="variant" value="${esc(variant.id)}"${variant.id === chosen?.id ? ' checked' : ''}${out ? ' disabled' : ''}${variants.length === 1 ? ' required' : ''}> <span>${esc(variantLabel(variant))} \u2013 ${majorText(pricing.price, currency, s)}${out ? esc(s.product.soldOutSuffix) : ''}</span></label>`;
      }).join('');
      controls.push(`<fieldset><legend>${legend}</legend>${radios}</fieldset>`);
    } else {
      const options = variants.map((variant) => {
        const pricing = variantPricing(product, variant, now);
        const stock = variantStockQty(product, variant);
        const out = product.backorders !== 'yes' && typeof stock === 'number' && stock <= 0;
        return `<option value="${esc(variant.id)}"${variant.id === chosen?.id ? ' selected' : ''}${out ? ' disabled' : ''}>${esc(variantLabel(variant))} \u2013 ${majorText(pricing.price, currency, s)}${out ? esc(s.product.soldOutSuffix) : ''}</option>`;
      }).join('');
      controls.push(`<label for="variant">${legend}</label><select id="variant" name="variant" required>${options}</select>`);
    }
  }
  if (product.kind === 'giftcard') {
    const amounts = product.giftcard.amounts;
    controls.push(`<label for="gcamount">${esc(s.product.amount)}</label><select id="gcamount" name="giftcardAmount">${amounts.map((amount) => `<option value="${amount}">${majorText(amount, currency, s)}</option>`).join('')}${product.giftcard.allowCustom ? `<option value="custom">${esc(s.product.customAmount)}</option>` : ''}</select>`);
    if (product.giftcard.allowCustom) controls.push(`<label for="gccustom">${esc(fmt(s.product.customAmountRange, { min: product.giftcard.min, max: product.giftcard.max }))}</label><input id="gccustom" name="giftcardCustom" inputmode="decimal" autocomplete="off">`);
    controls.push(`<label for="gcname">${esc(s.product.recipientName)}</label><input id="gcname" name="recipientName" maxlength="80" autocomplete="name"><label for="gcemail">${esc(s.product.recipientEmail)}</label><input id="gcemail" type="email" name="recipientEmail" maxlength="160" autocomplete="email"><label for="gcmsg">${esc(s.product.greeting)}</label><textarea id="gcmsg" name="giftcardMessage" maxlength="300" autocomplete="off"></textarea>`);
  }
  if (product.kind === 'booking') {
    const staff = (settings.bookings?.staff || []).filter((person) => person.active && (!product.booking.staffIds.length || product.booking.staffIds.includes(person.id)));
    const slotHtml = slots === null
      ? `<p>${esc(s.product.pickDate)}</p>`
      : slots.length
        ? `<div class="slots">${slots.map((slot, index) => `<label><input type="radio" name="slot" value="${esc(slot.start)}"${index === 0 ? ' required' : ''}> ${esc(slot.time)}</label>`).join('')}</div>`
        : `<p>${esc(s.product.noSlots)}</p>`;
    const slotLabel = product.booking.durationMinutes ? fmt(s.product.slotsDuration, { minutes: product.booking.durationMinutes }) : s.product.slots;
    controls.push(`<p>${esc(slotLabel)}</p>${slotHtml}`);
    if (staff.length > 1) controls.push(`<label for="staff">${esc(s.product.staff)}</label><select id="staff" name="staffId"><option value="">${esc(s.product.firstAvailable)}</option>${staff.map((person) => `<option value="${esc(person.id)}">${esc(person.name)}</option>`).join('')}</select>`);
  }
  if (product.kind !== 'giftcard' && !subscriptionTerms(product) && !(product.kind === 'booking' && product.booking.capacity <= 1)) {
    const stock = variantStockQty(product, chosen);
    const max = Math.min(settings.checkout.maxQuantity, product.maxPerOrder || Infinity, product.backorders !== 'yes' && typeof stock === 'number' ? Math.max(1, stock) : Infinity);
    const label = product.kind === 'booking' ? s.product.seats : s.product.quantity;
    controls.push(`<label for="qty">${esc(label)}</label><input id="qty" type="number" name="quantity" min="1" max="${max}" value="1" required autocomplete="off">`);
  }
  const extras = (product.extraOptions || []).filter((option) => String(option.price ?? '').trim() !== '' && !Number.isNaN(Number(String(option.price).replace(',', '.'))));
  if (extras.length) {
    controls.push(`<fieldset><legend>${esc(s.product.extras)}</legend>${extras.map((option) => `<label class="check"><input type="checkbox" name="extras" value="${esc(option.name)}"> ${esc(option.name)} (+${majorText(Number(String(option.price).replace(',', '.')), currency, s)})</label>`).join('')}</fieldset>`);
  }
  const canBuy = product.kind !== 'booking' || (slots && slots.length);
  const label = product.kind === 'booking' ? s.product.pickSlot : s.product.addToCart;
  const reserveBooking = product.kind === 'booking' && settings.bookings?.payMode !== 'prepay';
  if (!providers.length && !reserveBooking) {
    return `${fields.join('')}<p>${esc(s.product.orderingNotSetUp)}</p>${link}${extra}`;
  }
  return `${fields.join('')}<form method="post" action="/api/cms/cart/add">${hiddenInput('product', product.id)}${controls.join('')}<button class="${btnClass(seed)}" type="submit"${canBuy ? '' : ' disabled'}>${esc(label)}</button></form>${extra}`;
}

function shortText(product) {
  const subtitle = String(product?.subtitle || '').replace(/\s+/g, ' ').trim();
  if (subtitle) return subtitle;
  const text = descriptionText(product?.description).replace(/\s+/g, ' ').trim();
  if (!text) return '';
  return text.length > 160 ? `${text.slice(0, 159)}\u2026` : text;
}

/**
 * The booking page: public booking products, or the closed and display states.
 * Shop mode `none` is a 404 from the storefront, not this fragment.
 * @param {object} options
 */
export function bookingFragment({ products = [], settings, strings, routes, shopMode = 'sell', seed = null, now = Date.now() } = {}) {
  const s = table(strings);
  const href = contactHref(seed);
  const link = `<p><a class="${btnClass(seed, true)}" href="${esc(href)}">${esc(s.product.contact)}</a></p>`;
  const title = `<h1>${esc(s.booking.title)}</h1>`;
  if (shopMode === 'closed') return `${title}<p>${esc(s.product.comingSoon)}</p>${link}`;
  if (shopMode === 'display') return `${title}${link}`;
  const currency = settings?.currency;
  const items = (products || []).filter((product) => product && product.kind === 'booking' && isPublicProduct(product));
  if (!items.length) return `${title}<p>${esc(s.booking.empty)}</p>`;
  const rows = items.map((product) => {
    const path = productHref(product.id, routes);
    const blurb = shortText(product);
    return `<li><a href="${esc(path)}">${esc(product.name)}</a>${blurb ? `<p>${esc(blurb)}</p>` : ''}${priceHtml(product, null, currency, s, now)}</li>`;
  }).join('');
  return `${title}<ul>${rows}</ul>`;
}

function productList(title, products, routes) {
  if (!products?.length) return '';
  const items = products.map((product) => `<li><a href="${esc(productHref(product.id, routes))}">${esc(product.name)}</a></li>`).join('');
  return `<section><h2>${esc(title)}</h2><ul>${items}</ul></section>`;
}

/**
 * The product body for the shell: image, name, price, buy form, description, reviews and related products.
 * @param {object} options
 */
export function productFragment({ product, products = [], settings, providers = [], strings, routes, shopMode = 'sell', reviews = [], rating = null, variantId = '', date = '', slots = null, now = Date.now(), seed = null, error = '', notify = false, notified = false } = {}) {
  const s = table(strings);
  if (!product) return `<h1>${esc(s.product.notFoundTitle)}</h1><p>${esc(s.product.notFoundBody)}</p>`;
  const variants = productVariants(product);
  const chosen = variants.find((variant) => variant.id === variantId) || variants[0];
  const image = safeUrl(chosen?.imageUrl || product.imageUrl);
  const stars = rating && rating.count ? ` <span>${esc(s.product.star.repeat(Math.round(rating.average)))}</span> <span>${esc(rating.average.toFixed(1))} ${esc(s.product.ofFive)} (${rating.count})</span>` : '';
  const reviewList = product.reviewsEnabled
    ? `<section><h2>${esc(s.product.reviews)}${stars}</h2>${reviews.map((review) => `<article><span>${esc(s.product.star.repeat(review.rating))}${esc(s.product.starEmpty.repeat(5 - review.rating))}</span> <strong>${esc(review.name)}</strong>${review.verified ? ` <span>${esc(s.product.verified)}</span>` : ''}<p>${esc(review.text)}</p>${review.reply ? `<p>${esc(fmt(s.product.shopReply, { reply: review.reply }))}</p>` : ''}</article>`).join('') || `<p>${esc(s.product.noReviews)}</p>`}<details><summary>${esc(s.product.writeReview)}</summary><form method="post" action="/api/cms/reviews">${hiddenInput('product', product.id)}<label for="rv-r">${esc(s.product.rating)}</label><select id="rv-r" name="rating">${[5, 4, 3, 2, 1].map((n) => `<option value="${n}">${n} ${esc(s.product.star)}</option>`).join('')}</select><label for="rv-n">${esc(s.product.name)}</label><input id="rv-n" name="name" maxlength="80" required autocomplete="name"><label for="rv-e">${esc(s.product.emailHidden)}</label><input id="rv-e" type="email" name="email" maxlength="160" required autocomplete="email"><label for="rv-t">${esc(s.product.review)}</label><textarea id="rv-t" name="text" maxlength="2000" required autocomplete="off"></textarea><p>${esc(s.product.reviewModeration)}</p><button class="${btnClass(seed)}" type="submit">${esc(s.product.sendReview)}</button></form></details></section>`
    : '';
  const related = relatedProducts(product, products).slice(0, 4);
  const terms = subscriptionTerms(product);
  const subscription = terms
    ? `<p>${terms.trialDays ? esc(fmt(s.product.trial, { days: terms.trialDays })) : esc(s.product.renews)}</p>`
    : '';
  return `${testNotice(settings, s)}${error ? noticeFragment(error, { tone: 'error' }) : ''}${image ? `<img src="${esc(image)}" alt="${esc(product.name)}">` : ''}<h1>${esc(product.name)}</h1>${product.subtitle ? `<p>${esc(product.subtitle)}</p>` : ''}${subscription}${productBuyFragment({ product, settings, providers, strings: s, routes, shopMode, variantId, date, slots, now, seed, notify, notified })}${product.description ? richText(product.description) : ''}${product.included?.length ? `<ul>${product.included.map((line) => `<li>${esc(line)}</li>`).join('')}</ul>` : ''}${product.allergens ? `<p>${esc(fmt(s.product.allergens, { text: product.allergens }))}</p>` : ''}<p>${esc(s.product.vatIncluded)}</p>${reviewList}${productList(s.product.related, related, routes)}`;
}

function crossSell(lines, products) {
  const inCart = new Set((lines || []).map((line) => String(line.productId)));
  const byId = new Map((products || []).map((product) => [String(product.id), product]));
  const out = [];
  const seen = new Set();
  for (const line of lines || []) {
    const product = byId.get(String(line.productId));
    if (!product) continue;
    for (const related of relatedProducts(product, products)) {
      const id = String(related.id);
      if (inCart.has(id) || seen.has(id)) continue;
      seen.add(id);
      out.push(related);
      if (out.length >= 4) return out;
    }
  }
  return out;
}

/**
 * The cart: lines, codes, gift cards, totals and a link on to checkout. No checkout form.
 * @param {object} options
 */
export function cartFragment({ priced, cart: _cart, settings, strings, routes, errors = [], notice = '', products = [], seed = null } = {}) {
  const s = table(strings);
  const show = showMoney(s);
  const currency = settings?.currency || priced?.currency;
  const head = `${testNotice(settings, s)}${notice ? noticeFragment(notice) : ''}${errorNotices(errors)}`;
  if (!priced?.lines?.length) {
    const href = routes?.productIndex || '/';
    return `${head}<h1>${esc(s.cart.emptyTitle)}</h1><p>${esc(s.cart.emptyText)}</p><p><a class="${btnClass(seed)}" href="${esc(href)}">${esc(s.cart.continueShopping)}</a></p>`;
  }
  const lines = priced.lines.map((line, index) => {
    const id = `qty-${index}`;
    const locked = line.booking || line.giftcard || line.recurring ? ' readonly' : '';
    return `<tr><td>${lineName(line, s)}</td><td><form method="post" action="/api/cms/cart/update">${hiddenInput('key', line.key)}<label class="cms-visually-hidden" for="${id}">${esc(s.cart.quantity)}</label><input id="${id}" type="number" name="quantity" min="0" value="${line.quantity}"${locked} autocomplete="off"><button class="${btnClass(seed, true)}" type="submit">${esc(s.cart.update)}</button></form></td><td>${line.discountMinor ? `<span class="cms-price-was">${show(line.lineGrossMinor, currency)}</span> ` : ''}${show(line.lineTotalMinor, currency)}</td><td><form method="post" action="/api/cms/cart/remove">${hiddenInput('key', line.key)}<button class="${btnClass(seed, true)}" type="submit" aria-label="${esc(s.cart.remove)}">${esc(s.cart.removeMark)}</button></form></td></tr>`;
  }).join('');
  const codes = (priced.appliedCodes || []).map((code) => `<form method="post" action="/api/cms/cart/code/remove">${hiddenInput('code', code)}<button class="${btnClass(seed, true)}" type="submit">${esc(code)} ${esc(s.cart.removeMark)}</button></form>`).join(' ');
  const cards = (priced.giftcardPayments || []).map((card) => `<form method="post" action="/api/cms/cart/giftcard/remove">${hiddenInput('code', card.code)}<button class="${btnClass(seed, true)}" type="submit">${esc(fmt(s.cart.appliedGiftCard, { last4: card.last4 }))} ${esc(s.cart.removeMark)}</button></form>`).join(' ');
  const continueHref = routes?.productIndex || '/';
  return `${head}<h1>${esc(s.cart.title)}</h1><table><thead><tr><th>${esc(s.cart.item)}</th><th>${esc(s.cart.quantity)}</th><th>${esc(s.cart.sum)}</th><th></th></tr></thead><tbody>${lines}</tbody></table><form method="post" action="/api/cms/cart/code"><label class="cms-visually-hidden" for="discount-code">${esc(s.cart.discountCode)}</label><input id="discount-code" name="code" maxlength="40" autocomplete="off"><button class="${btnClass(seed, true)}" type="submit">${esc(s.cart.apply)}</button></form><form method="post" action="/api/cms/cart/giftcard"><label class="cms-visually-hidden" for="gift-card-code">${esc(s.cart.giftCardCode)}</label><input id="gift-card-code" name="code" maxlength="40" autocomplete="off"><button class="${btnClass(seed, true)}" type="submit">${esc(s.cart.apply)}</button></form><p>${codes} ${cards}</p>${totalsTable(priced, s)}<p><a class="${btnClass(seed)}" href="${esc(routes?.checkout || '/')}">${esc(s.cart.toCheckout)}</a> <a href="${esc(continueHref)}">${esc(s.cart.continueShopping)}</a></p>${productList(s.cart.crossSell, crossSell(priced.lines, products), routes)}`;
}

function shippingFields(priced, settings, strings, seed) {
  const s = table(strings);
  const ship = priced.shipping;
  if (!ship?.required) return '';
  const currency = settings.currency;
  const names = new Intl.DisplayNames([s.locale.html], { type: 'region' });
  const show = showMoney(s);
  const countries = ship.countries.filter((code) => code !== '*').map((code) => `<option value="${esc(code)}"${code === priced.country ? ' selected' : ''}>${esc(names.of(code) || code)}</option>`).join('');
  const rest = ship.countries.includes('*') ? `<option value="${esc(priced.country)}" selected>${esc(names.of(priced.country) || priced.country)}</option>` : '';
  const change = "this.form.requestSubmit(this.form.querySelector('[name=next]'))";
  const methods = ship.methods.length
    ? `<fieldset><legend>${esc(s.cart.method)}</legend>${ship.methods.map((method) => `<label class="check"><input type="radio" name="method" value="${esc(method.id)}"${ship.method?.id === method.id ? ' checked' : ''} onchange="${change}"> <span>${esc(shippingName(method.name, s))} \u2013 ${method.amountMinor ? show(method.amountMinor, currency) : esc(s.common.free)}${method.estimateMaxDays ? ` ${esc(fmt(s.cart.businessDays, { min: method.estimateMinDays || 1, max: method.estimateMaxDays }))}` : ''}${method.pickupAddress ? `<br>${esc(method.pickupAddress)}` : ''}</span></label>`).join('')}</fieldset>`
    : noticeFragment(s.cart.noShipping, { tone: 'error' });
  return `<fieldset><legend>${esc(s.checkout.deliveryLegend)}</legend><label for="country">${esc(s.cart.country)}</label><select id="country" name="country" autocomplete="country" onchange="${change}">${countries}${rest}</select>${methods}<button class="${btnClass(seed, true)}" type="submit" formaction="/api/cms/cart/options" formnovalidate name="next" value="checkout">${esc(s.cart.updateShipping)}</button></fieldset>`;
}

/**
 * Checkout, one form: email first, then delivery, note, summary, the legal snippets, the honeypot
 * and the payment buttons. No payment button is rendered before the email fieldset.
 * @param {object} options
 */
export function checkoutFragment({ priced, cart, settings, providers = [], strings, routes, seller, consentHtml = '', privacyUrl = '', errors = [], notice = '', seed = null } = {}) {
  const s = table(strings);
  const head = `${testNotice(settings, s)}${notice ? noticeFragment(notice) : ''}${errorNotices(errors)}`;
  if (!priced?.lines?.length) {
    return `${head}<h1>${esc(s.checkout.title)}</h1><p>${esc(s.cart.emptyText)}</p><p><a class="${btnClass(seed)}" href="${esc(routes?.cart || '/')}">${esc(s.cart.title)}</a></p>`;
  }
  const ship = priced.shipping;
  const zeroToPay = priced.amountDueMinor <= 0 && !priced.trialDays && priced.giftcardPayments.length > 0;
  const onlyBookings = priced.lines.every((line) => line.booking);
  const reserveOk = onlyBookings && settings.bookings.payMode !== 'prepay';
  const prepayOk = !(onlyBookings && settings.bookings.payMode === 'reserve');
  const needsEmail = zeroToPay || reserveOk;
  const needsAddress = zeroToPay && ship.required && ship.method?.type !== 'pickup';
  const usable = providers.filter((provider) => !(priced.requiresStripe && provider !== 'stripe'));
  const buttonText = localizeSetting(settings.checkout.buttonText, 'buttonText', s);
  const buttons = [];
  if (priced.ok) {
    if (zeroToPay) buttons.push(`<button class="${btnClass(seed)}" type="submit" name="provider" value="giftcard">${esc(buttonText)}</button>`);
    else {
      if (prepayOk && usable.includes('stripe')) buttons.push(`<button class="${btnClass(seed)}" type="submit" name="provider" value="stripe">${esc(buttonText)}${esc(s.checkout.payCard)}${priced.mode === 'subscription' ? esc(s.checkout.subscriptionSuffix) : ''}</button>`);
      if (prepayOk && usable.includes('paypal')) buttons.push(`<button class="${btnClass(seed)}" type="submit" name="provider" value="paypal">${esc(buttonText)}${esc(s.checkout.payPaypal)}</button>`);
      if (reserveOk) buttons.push(`<button class="${btnClass(seed, true)}" type="submit" name="provider" value="reserve">${esc(s.checkout.reserve)}</button>`);
    }
  }
  const pay = !priced.ok
    ? noticeFragment(s.checkout.fixErrors, { tone: 'error' })
    : buttons.length
      ? buttons.join('')
      : `<p>${esc(s.checkout.paymentNotSetUp)}</p>`;
  const privacy = privacyUrl && !(consentHtml && consentHtml.includes(privacyUrl))
    ? ` <a href="${esc(privacyUrl)}">${esc(s.checkout.privacy)}</a>`
    : '';
  const reminder = !consentHtml && settings.checkout.reminderConsent
    ? `<label class="check"><input type="checkbox" name="consent" value="1"> <span class="small">${esc(localizeSetting(settings.checkout.reminderText, 'reminderText', s))}</span></label>`
    : '';
  const emailLabel = needsEmail ? s.checkout.email : s.checkout.emailOptional;
  const lines = priced.lines.map((line) => `<tr><td>${line.quantity} \u00d7 ${lineName(line, s)}</td><td>${showMoney(s)(line.lineTotalMinor, priced.currency)}</td></tr>`).join('');
  const nameField = reserveOk || needsAddress ? `<label for="name">${esc(s.checkout.name)}</label><input id="name" name="name" maxlength="120" autocomplete="name"${needsAddress ? ' required' : ''}>` : '';
  const phoneField = reserveOk ? `<label for="phone">${esc(s.checkout.phone)}</label><input id="phone" name="phone" type="tel" maxlength="40" autocomplete="tel">` : '';
  const addressFields = needsAddress
    ? `<label for="line">${esc(s.checkout.address)}</label><input id="line" name="line" maxlength="160" autocomplete="street-address" required><label for="postal">${esc(s.checkout.postal)}</label><input id="postal" name="postal" maxlength="12" autocomplete="postal-code" required><label for="city">${esc(s.checkout.city)}</label><input id="city" name="city" maxlength="80" autocomplete="address-level2" required>`
    : '';
  return `${head}<h1>${esc(s.checkout.title)}</h1><form method="post" action="/api/cms/checkout"><fieldset><legend>${esc(s.checkout.emailLegend)}</legend><label for="email">${esc(emailLabel)}</label><input id="email" type="email" name="email" autocomplete="email" maxlength="160" value="${esc(cart?.email || '')}"${needsEmail ? ' required' : ''}>${privacy}${consentHtml || ''}${reminder}</fieldset>${shippingFields(priced, settings, s, seed)}${nameField}${phoneField}${addressFields}<label for="note">${esc(s.checkout.note)}</label><textarea id="note" name="note" maxlength="500" autocomplete="off">${esc(cart?.note || '')}</textarea><h2>${esc(s.cart.summary)}</h2><table>${lines}</table>${totalsTable(priced, s)}${termsParagraph(settings, s)}${withdrawalParagraph(settings, s)}${termsCheckbox(s)}${sellerLine(seller, s)}<div class="cms-visually-hidden" aria-hidden="true"><label for="cms-website">${esc(s.checkout.honeypot)}</label><input id="cms-website" name="website" tabindex="-1" autocomplete="off"></div>${pay}</form>`;
}

/**
 * Order confirmation, the pending state, or the failed payment. The pending link goes to the
 * clean confirmation route.
 * @param {object} options
 */
export function resultFragment({ ok, pending = false, order = null, message = '', strings, routes, settings, seller, seed = null } = {}) {
  const s = table(strings);
  if (!ok) {
    const title = pending ? s.result.pendingHeading : s.result.failedTitle;
    const text = message || s.result.failedDefault;
    const link = pending
      ? `<p><a class="${btnClass(seed)}" href="${esc(routes?.orderConfirmation || '')}">${esc(s.result.checkAgain)}</a></p>`
      : `<p><a class="${btnClass(seed, true)}" href="${esc(routes?.checkout || '')}">${esc(s.result.backToCheckout)}</a></p>`;
    return `<h1>${esc(title)}</h1>${noticeFragment(text, { tone: pending ? 'info' : 'error' })}${link}`;
  }
  const currency = String(order?.currency || settings?.currency || 'nok').toLowerCase();
  const show = showMoney(s);
  const lines = (order?.lines || []).map((line) => `<tr><td>${line.quantity} \u00d7 ${lineName(line, s)}</td><td>${show(line.lineTotalMinor, currency)}</td></tr>`).join('');
  const shipping = order?.shippingMinor
    ? `<tr><td>${esc(order.shippingMethod?.name ? fmt(s.cart.shippingNamed, { name: shippingName(order.shippingMethod.name, s) }) : s.cart.shipping)}</td><td>${show(order.shippingMinor, currency)}</td></tr>`
    : '';
  const text = message || (order?.paymentProvider === 'reserve' ? s.result.reserved : s.result.paid);
  const address = order?.shippingAddress;
  const parts = address ? [address.line, [address.postal, address.city].filter(Boolean).join(' '), address.country].filter(Boolean) : [];
  const where = parts.length ? `<p>${esc(s.result.delivery)} ${esc(parts.join(', '))}</p>` : '';
  return `<h1>${esc(s.result.thanksHeading)}</h1><p>${esc(s.result.orderNumber)} <strong>${esc(order?.number || '')}</strong>. ${esc(text)}</p>${lines ? `<table>${lines}${shipping}<tr><td><strong>${esc(s.cart.total)}</strong></td><td><strong>${show(order.totalMinor, currency)}</strong></td></tr></table>` : ''}${where}${sellerLine(seller, s)}<p>${esc(s.result.changedMind)} <a href="${WITHDRAWAL_FORM_PATH}?order=${esc(order?.number || '')}">${esc(s.result.formLink)}</a>. ${esc(s.result.seeOrders)} <a href="${esc(routes?.account || '/')}">${esc(s.result.myPage)}</a>.</p><p><a class="${btnClass(seed)}" href="/">${esc(s.result.backToShop)}</a></p>`;
}

/**
 * A short message for the shell: a heading, the text (a notice when it is an error) and the HTML.
 * @param {object} options
 */
export function messageFragment({ title, text = '', ok = true, html = '', strings } = {}) {
  const s = table(strings);
  const body = text ? (ok ? `<p>${esc(text)}</p>` : noticeFragment(text, { tone: 'error' })) : '';
  return `<h1>${esc(title)}</h1>${body}${html || ''}<p><a href="/">${esc(s.common.backToFront)}</a></p>`;
}

export { legalCard };
