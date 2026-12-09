/**
 * Server-rendered storefront pages (work without JavaScript).
 * Angrerettloven §8: seller identity, total incl. MVA and delivery, payment, delivery
 * time and withdrawal info + form are shown before the order button.
 * Copy comes from server/i18n. With no `strings` argument the pages render Norwegian,
 * which is what a version 1 site serves.
 */
import { formatMinor, fmt, localizeSetting, storefrontStrings } from '../i18n/index.js';
import { productVariants, variantLabel, variantPricing, variantStockQty } from './product.js';
import { WITHDRAWAL_FORM_PATH, legalCard, lineName, notifyFormFragment, sellerLine, totalsTable as totalsHtml } from './fragments.js';
import { descriptionHtml } from '../catalog.js';
import { isDescriptionMarkup } from '../description.js';

/** HTML-escape a value. */
export function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
}

/** True when `text` can sit in single quotes inside a double-quoted attribute without changing the page. */
function plainConfirm(text) {
  if (/['"\\&<>`]/.test(text)) return false;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x20 || code === 0x7f || code === 0x2028 || code === 0x2029) return false;
  }
  return true;
}

/**
 * `return confirm(...)` for a double-quoted HTML attribute.
 * Plain text stays in single quotes, so a page that already used that sentence does not change.
 * @param {unknown} value
 */
export function confirmAttr(value) {
  const text = String(value ?? '');
  // The wrapping quotes are part of the attribute. Escaping them would change pages that have no special characters.
  if (plainConfirm(text)) return `return confirm('${text}')`;
  const literal = JSON.stringify(text)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
  return esc(`return confirm(${literal})`);
}

function stringsOf(strings) {
  return strings || storefrontStrings('nb');
}

function money(minor, currency, strings) {
  return esc(formatMinor(minor, currency, stringsOf(strings)));
}

function major(value, currency, strings) {
  return money(Math.round(Number(value) * (currency === 'jpy' ? 1 : 100)), currency, strings);
}

function testBanner(copy) {
  return `<div class="err"><strong>${esc(copy.common.testModeLabel)}</strong> ${esc(copy.common.testModeBody)}</div>`;
}

/**
 * Page shell for the storefront pages. When `shell` is set, the body is handed to that
 * renderer and the legacy document is not built.
 * @param {object} options
 */
export function layout({ title, body, siteName, accent = '#111827', cartCount = 0, head = '', shell = null, kind = '', strings = null }) {
  const copy = stringsOf(strings);
  if (shell) return shell.render({ title, body, kind, siteName, strings: copy, head });
  return `<!doctype html><html lang="${esc(copy.locale.html)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)} \u2013 ${esc(siteName || copy.common.siteFallback)}</title>${head}
<style>
:root{--a:${esc(accent)}}*{box-sizing:border-box}body{margin:0;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#f6f6f4;color:#1b1b1b;line-height:1.45}
header{background:#fff;border-bottom:1px solid #e4e4e0}header .in{max-width:960px;margin:0 auto;padding:12px 16px;display:flex;justify-content:space-between;align-items:center}
header a{color:inherit;text-decoration:none;font-weight:600}.cartlink{border:1px solid #ddd;border-radius:999px;padding:6px 12px;font-size:.92rem}
main{max-width:960px;margin:24px auto;padding:0 16px}.card{background:#fff;border:1px solid #e4e4e0;border-radius:14px;padding:20px;margin-bottom:16px}
.grid{display:grid;gap:20px;grid-template-columns:1fr}@media(min-width:800px){.grid{grid-template-columns:1.1fr .9fr}}
h1{font-size:1.45rem;margin:0 0 6px}h2{font-size:1.1rem;margin:0 0 10px}.muted{color:#666;font-size:.92rem}.small{font-size:.84rem}
.price{font-size:1.3rem;font-weight:700;margin:10px 0}.was{text-decoration:line-through;color:#888;font-weight:400;font-size:1rem;margin-left:8px}.sale{color:#b42318}
img.hero{width:100%;border-radius:12px}label{display:block;margin:12px 0 6px;font-weight:600;font-size:.92rem}
input,select,textarea{width:100%;padding:10px;border:1px solid #ccc;border-radius:8px;font:inherit;background:#fff}textarea{min-height:70px}
input[type=checkbox],input[type=radio]{width:auto;margin-right:8px}.check{display:flex;align-items:flex-start;font-weight:400;margin:8px 0}
.btn{display:inline-block;border:0;border-radius:10px;padding:12px 16px;font-size:1rem;font-weight:600;cursor:pointer;background:var(--a);color:#fff;text-decoration:none;text-align:center}
.btn.block{display:block;width:100%;margin-top:10px}.btn.ghost{background:#fff;color:#1b1b1b;border:1px solid #ccc}.btn.small{padding:6px 10px;font-size:.85rem}
.btn.stripe{background:#635bff}.btn.paypal{background:#ffc439;color:#111}.err{background:#fde8e8;color:#8a1c1c;padding:10px 12px;border-radius:8px;margin:0 0 12px}
.ok{background:#e7f6ec;color:#14532d;padding:10px 12px;border-radius:8px;margin:0 0 12px}table{width:100%;border-collapse:collapse}td,th{padding:8px 4px;border-bottom:1px solid #eee;text-align:left;vertical-align:top}
td.r,th.r{text-align:right;white-space:nowrap}.row{display:flex;gap:8px;align-items:center}.row>*{flex:1}.slots{display:flex;flex-wrap:wrap;gap:8px}.slots label{flex:0 0 auto;margin:0;border:1px solid #ccc;border-radius:8px;padding:8px 10px;font-weight:500}
.tot td{border:0;padding:4px}.tot .big td{font-size:1.15rem;font-weight:700;border-top:1px solid #ddd;padding-top:8px}.seller{font-size:.84rem;color:#555}
.stars{color:#c58b00}.review{border-top:1px solid #eee;padding:10px 0}a{color:var(--a)}
</style></head><body><header><div class="in"><a href="/">${esc(siteName || copy.common.siteFallback)}</a><a class="cartlink" href="/api/cms/cart">${esc(copy.common.cartLink)}${cartCount ? ` (${cartCount})` : ''}</a></div></header><main>${body}</main></body></html>`;
}

function errorList(errors) {
  return (errors || []).map((e) => `<div class="err">${esc(e.message || e)}</div>`).join('');
}

function priceBlock(product, variant, currency, now, copy) {
  const p = variantPricing(product, variant, now);
  if (p.price == null) return '';
  const suffix = product.kind === 'subscription' ? ` / ${copy.common.intervals[product.subscription.interval] || copy.common.intervals.month}` : '';
  if (!p.onSale) return `<p class="price">${major(p.price, currency, copy)}${suffix}</p>`;
  const until = product.saleTo ? ` \u00b7 ${esc(fmt(copy.product.saleUntil, { date: new Date(product.saleTo).toLocaleDateString(copy.locale.intl) }))}` : '';
  const before = copy.product.beforePrice.replace('{price}', major(p.beforePrice, currency, copy));
  return `<p class="price sale">${major(p.price, currency, copy)}${suffix}<span class="was">${major(p.regular, currency, copy)}</span></p><p class="muted small">${before}${until}</p>`;
}

/** Product page with variants, booking slots, reviews and add to cart. */
export function productPage({ product, settings, providers, siteName, cartCount, error = '', variantId = '', date = '', slots = null, reviews = [], rating = null, jsonLd = null, now = Date.now(), shell = null, kind = '', strings = null, notify = false, notified = false }) {
  const copy = stringsOf(strings);
  const currency = settings.currency;
  const accent = settings.checkout.accentColor;
  if (!product) return layout({ title: copy.product.notFoundTitle, siteName, accent, cartCount, shell, kind, strings: copy, body: `<div class="card"><h1>${esc(copy.product.notFoundTitle)}</h1><p class="muted">${esc(copy.product.notFoundBody)}</p></div>` });
  const variants = productVariants(product);
  const chosen = variants.find((v) => v.id === variantId) || variants[0];
  const head = jsonLd ? `<script type="application/ld+json">${JSON.stringify(jsonLd).replace(/</g, '\\u003c')}</script>` : '';
  let buy;
  if (product.contactInsteadOfPrice || typeof product.price === 'string' || (product.plan && product.plan.ctaMode !== 'buy')) {
    buy = `<p class="muted">${esc(copy.product.contactToOrder)}</p>`;
  } else if (!providers.length && !(product.kind === 'booking' && settings.bookings.payMode !== 'prepay')) {
    buy = `<p class="muted">${esc(copy.product.orderingNotSetUp)}</p>`;
  } else {
    const fields = [];
    if (product.variants?.length) {
      fields.push(`<label for="variant">${esc(product.options.map((o) => o.name).join(' / '))}</label><select id="variant" name="variant" required>${variants
        .map((v) => {
          const p = variantPricing(product, v, now);
          const qty = variantStockQty(product, v);
          const out = product.backorders !== 'yes' && typeof qty === 'number' && qty <= 0;
          return `<option value="${esc(v.id)}"${v.id === chosen.id ? ' selected' : ''}${out ? ' disabled' : ''}>${esc(variantLabel(v))} \u2013 ${major(p.price, currency, copy)}${out ? esc(copy.product.soldOutSuffix) : ''}</option>`;
        })
        .join('')}</select>`);
    }
    if (product.kind === 'giftcard') {
      const amounts = product.giftcard.amounts;
      fields.push(`<label for="gcamount">${esc(copy.product.amount)}</label><select id="gcamount" name="giftcardAmount">${amounts.map((a) => `<option value="${a}">${major(a, currency, copy)}</option>`).join('')}${product.giftcard.allowCustom ? `<option value="custom">${esc(copy.product.customAmount)}</option>` : ''}</select>`);
      if (product.giftcard.allowCustom) fields.push(`<label for="gccustom">${esc(fmt(copy.product.customAmountRange, { min: product.giftcard.min, max: product.giftcard.max }))}</label><input id="gccustom" name="giftcardCustom" inputmode="decimal">`);
      fields.push(`<label for="gcname">${esc(copy.product.recipientName)}</label><input id="gcname" name="recipientName" maxlength="80"><label for="gcemail">${esc(copy.product.recipientEmail)}</label><input id="gcemail" type="email" name="recipientEmail" maxlength="160"><label for="gcmsg">${esc(copy.product.greeting)}</label><textarea id="gcmsg" name="giftcardMessage" maxlength="300"></textarea>`);
    }
    if (product.kind === 'booking') {
      const staff = settings.bookings.staff.filter((person) => person.active && (!product.booking.staffIds.length || product.booking.staffIds.includes(person.id)));
      const slotHtml = slots === null
        ? `<p class="muted">${esc(copy.product.pickDate)}</p>`
        : slots.length
          ? `<div class="slots">${slots.map((slot, i) => `<label><input type="radio" name="slot" value="${esc(slot.start)}"${i === 0 ? ' required' : ''}> ${esc(slot.time)}</label>`).join('')}</div>`
          : `<p class="muted">${esc(copy.product.noSlots)}</p>`;
      const slotLabel = product.booking.durationMinutes ? fmt(copy.product.slotsDuration, { minutes: product.booking.durationMinutes }) : copy.product.slots;
      fields.push(`<label for="date">${esc(copy.product.date)}</label><input id="date" type="date" name="date" value="${esc(date)}" onchange="var u=new URL(location.href);u.searchParams.set('date',this.value);location.href=u"><noscript><button class="btn ghost small" formaction="" formmethod="get">${esc(copy.product.showTimes)}</button></noscript>`);
      fields.push(`<label>${esc(slotLabel)}</label>${slotHtml}`);
      if (staff.length > 1) fields.push(`<label for="staff">${esc(copy.product.staff)}</label><select id="staff" name="staffId"><option value="">${esc(copy.product.firstAvailable)}</option>${staff.map((person) => `<option value="${esc(person.id)}">${esc(person.name)}</option>`).join('')}</select>`);
    }
    if (product.kind !== 'giftcard' && product.kind !== 'subscription' && !(product.kind === 'booking' && product.booking.capacity <= 1)) {
      const qty = variantStockQty(product, chosen);
      const max = Math.min(settings.checkout.maxQuantity, product.maxPerOrder || Infinity, product.backorders !== 'yes' && typeof qty === 'number' ? Math.max(1, qty) : Infinity);
      fields.push(`<label for="qty">${esc(product.kind === 'booking' ? copy.product.seats : copy.product.quantity)}</label><input id="qty" type="number" name="quantity" min="1" max="${max}" value="1" required>`);
    }
    const extras = (product.extraOptions || []).filter((o) => String(o.price ?? '').trim() !== '' && !Number.isNaN(Number(String(o.price).replace(',', '.'))));
    if (extras.length) fields.push(`<label>${esc(copy.product.extras)}</label>${extras.map((o) => `<label class="check"><input type="checkbox" name="extras" value="${esc(o.name)}"> ${esc(o.name)} (+${major(Number(String(o.price).replace(',', '.')), currency, copy)})</label>`).join('')}`);
    const canBuy = product.kind !== 'booking' || (slots && slots.length);
    buy = `<form method="post" action="/api/cms/cart/add"><input type="hidden" name="product" value="${esc(product.id)}">${fields.join('')}
<button class="btn block" type="submit"${canBuy ? '' : ' disabled'}>${esc(product.kind === 'booking' ? copy.product.pickSlot : copy.product.addToCart)}</button></form>`;
  }
  const reviewHtml = product.reviewsEnabled
    ? `<div class="card"><h2>${esc(copy.product.reviews)}${rating && rating.count ? ` <span class="stars">${copy.product.star.repeat(Math.round(rating.average))}</span> <span class="muted small">${rating.average.toFixed(1)} ${esc(copy.product.ofFive)} (${rating.count})</span>` : ''}</h2>
${reviews.map((r) => `<div class="review"><span class="stars">${copy.product.star.repeat(r.rating)}${copy.product.starEmpty.repeat(5 - r.rating)}</span> <strong>${esc(r.name)}</strong>${r.verified ? ` <span class="muted small">${esc(copy.product.verified)}</span>` : ''}<p>${esc(r.text)}</p>${r.reply ? `<p class="muted small">${esc(fmt(copy.product.shopReply, { reply: r.reply }))}</p>` : ''}</div>`).join('') || `<p class="muted">${esc(copy.product.noReviews)}</p>`}
<details><summary>${esc(copy.product.writeReview)}</summary><form method="post" action="/api/cms/reviews"><input type="hidden" name="product" value="${esc(product.id)}">
<label for="rv-r">${esc(copy.product.rating)}</label><select id="rv-r" name="rating">${[5, 4, 3, 2, 1].map((n) => `<option value="${n}">${n} ${esc(copy.product.star)}</option>`).join('')}</select>
<label for="rv-n">${esc(copy.product.name)}</label><input id="rv-n" name="name" maxlength="80" required><label for="rv-e">${esc(copy.product.emailHidden)}</label><input id="rv-e" type="email" name="email" maxlength="160" required>
<label for="rv-t">${esc(copy.product.review)}</label><textarea id="rv-t" name="text" maxlength="2000" required></textarea><p class="muted small">${esc(copy.product.reviewModeration)}</p><button class="btn" type="submit">${esc(copy.product.sendReview)}</button></form></details></div>`
    : '';
  const subscription = product.kind === 'subscription' && product.subscription.trialDays
    ? `<p class="muted">${esc(fmt(copy.product.trial, { days: product.subscription.trialDays }))}</p>`
    : product.kind === 'subscription'
      ? `<p class="muted">${esc(copy.product.renews)}</p>`
      : '';
  const notifyHtml = notifyFormFragment({ product, strings: copy, notify, notified });
  const body = `${settings.orders.testMode ? testBanner(copy) : ''}${error ? `<div class="err">${esc(error)}</div>` : ''}<div class="grid"><div>${product.imageUrl ? `<img class="hero" src="${esc(chosen.imageUrl || product.imageUrl)}" alt="${esc(product.name)}">` : ''}</div>
<div><div class="card"><h1>${esc(product.name)}</h1>${product.subtitle ? `<p class="muted">${esc(product.subtitle)}</p>` : ''}
${product.kind === 'giftcard' ? '' : priceBlock(product, chosen, currency, now, copy)}
${subscription}
${buy}${notifyHtml}
${product.description ? (isDescriptionMarkup(product.description) ? descriptionHtml(product.description) : `<p>${esc(product.description)}</p>`) : ''}
${product.included?.length ? `<ul>${product.included.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>` : ''}
${product.allergens ? `<p class="muted small">${esc(fmt(copy.product.allergens, { text: product.allergens }))}</p>` : ''}
<p class="muted small">${esc(copy.product.vatIncluded)}</p></div></div></div>${reviewHtml}`;
  return layout({ title: product.name, siteName, accent, cartCount, body, head, shell, kind, strings: copy });
}

/**
 * Subtotal, discounts, shipping, MVA and total rows.
 * @param {object} priced
 * @param {object} [strings]
 * @param {{money?: (minor: number, currency: string) => string}} [options]
 */
export function totalsTable(priced, strings, options) {
  return totalsHtml(priced, strings, options);
}

/** Cart and checkout page with the legal seller details. */
export function cartPage({ priced, cart, settings, providers, siteName, cartCount, errors = [], notice = '', seller, consentHtml, shell = null, kind = '', strings = null }) {
  const copy = stringsOf(strings);
  const c = settings.currency;
  const accent = settings.checkout.accentColor;
  if (!priced.lines.length) {
    return layout({ title: copy.cart.title, siteName, accent, cartCount, shell, kind, strings: copy, body: `${errorList(errors)}<div class="card"><h1>${esc(copy.cart.emptyTitle)}</h1><p class="muted">${esc(copy.cart.emptyText)}</p><a class="btn" href="/">${esc(copy.cart.continueShopping)}</a></div>` });
  }
  const linesHtml = priced.lines
    .map((l) => `<tr><td>${lineName(l, copy)}</td><td class="r"><form method="post" action="/api/cms/cart/update" class="row" style="justify-content:flex-end"><input type="hidden" name="key" value="${esc(l.key)}"><input type="number" name="quantity" min="0" value="${l.quantity}" style="width:70px;flex:0 0 70px"${l.booking || l.giftcard || l.recurring ? ' readonly' : ''}><button class="btn ghost small" type="submit">${esc(copy.cart.update)}</button></form></td>
<td class="r">${l.discountMinor ? `<span class="was" style="margin:0">${money(l.lineGrossMinor, c, copy)}</span><br>` : ''}${money(l.lineTotalMinor, c, copy)}</td>
<td class="r"><form method="post" action="/api/cms/cart/remove"><input type="hidden" name="key" value="${esc(l.key)}"><button class="btn ghost small" type="submit" aria-label="${esc(copy.cart.remove)}">${copy.cart.removeMark}</button></form></td></tr>`)
    .join('');
  const codes = priced.appliedCodes.map((code) => `<form method="post" action="/api/cms/cart/code/remove" style="display:inline"><input type="hidden" name="code" value="${esc(code)}"><button class="btn ghost small" type="submit">${esc(code)} ${copy.cart.removeMark}</button></form>`).join(' ');
  const cards = priced.giftcardPayments.map((g) => `<form method="post" action="/api/cms/cart/giftcard/remove" style="display:inline"><input type="hidden" name="code" value="${esc(g.code)}"><button class="btn ghost small" type="submit">${esc(fmt(copy.cart.appliedGiftCard, { last4: g.last4 }))} ${copy.cart.removeMark}</button></form>`).join(' ');
  const ship = priced.shipping;
  const countryNames = new Intl.DisplayNames([copy.locale.html], { type: 'region' });
  const shipHtml = ship.required
    ? `<div class="card"><h2>${esc(copy.cart.delivery)}</h2><form method="post" action="/api/cms/cart/options"><label for="country">${esc(copy.cart.country)}</label><select id="country" name="country" onchange="this.form.submit()">${ship.countries
        .filter((cc) => cc !== '*')
        .map((cc) => `<option value="${esc(cc)}"${cc === priced.country ? ' selected' : ''}>${esc(countryNames.of(cc) || cc)}</option>`)
        .join('')}${ship.countries.includes('*') ? `<option value="${esc(priced.country)}" selected>${esc(countryNames.of(priced.country) || priced.country)}</option>` : ''}</select>
${ship.methods.length ? `<label>${esc(copy.cart.method)}</label>${ship.methods.map((m) => `<label class="check"><input type="radio" name="method" value="${esc(m.id)}"${ship.method?.id === m.id ? ' checked' : ''} onchange="this.form.submit()"> <span>${esc(m.name)} \u2013 ${m.amountMinor ? money(m.amountMinor, c, copy) : esc(copy.common.free)}${m.estimateMaxDays ? ` <span class="muted small">${esc(fmt(copy.cart.businessDays, { min: m.estimateMinDays || 1, max: m.estimateMaxDays }))}</span>` : ''}${m.pickupAddress ? `<br><span class="muted small">${esc(m.pickupAddress)}</span>` : ''}</span></label>`).join('')}` : `<p class="err">${esc(copy.cart.noShipping)}</p>`}
<noscript><button class="btn ghost small" type="submit">${esc(copy.cart.updateShipping)}</button></noscript></form></div>`
    : '';
  const zeroToPay = priced.amountDueMinor <= 0 && !priced.trialDays && priced.giftcardPayments.length > 0;
  const onlyBookings = priced.lines.every((l) => l.booking);
  const reserveOk = onlyBookings && settings.bookings.payMode !== 'prepay';
  const prepayOk = !(onlyBookings && settings.bookings.payMode === 'reserve');
  const usable = providers.filter((p) => !(priced.requiresStripe && p !== 'stripe'));
  const buttonText = localizeSetting(settings.checkout.buttonText, 'buttonText', copy);
  const buttons = [];
  if (zeroToPay) buttons.push(`<button class="btn block" type="submit" name="provider" value="giftcard">${esc(buttonText)}</button>`);
  else {
    if (prepayOk && usable.includes('stripe')) buttons.push(`<button class="btn block stripe" type="submit" name="provider" value="stripe">${esc(buttonText)}${copy.checkout.payCard}${priced.mode === 'subscription' ? copy.checkout.subscriptionSuffix : ''}</button>`);
    if (prepayOk && usable.includes('paypal')) buttons.push(`<button class="btn block paypal" type="submit" name="provider" value="paypal">${esc(buttonText)}${copy.checkout.payPaypal}</button>`);
    if (reserveOk) buttons.push(`<button class="btn block ghost" type="submit" name="provider" value="reserve">${esc(copy.checkout.reserve)}</button>`);
  }
  const needsEmail = zeroToPay || reserveOk;
  const needsAddress = zeroToPay && ship.required && ship.method?.type !== 'pickup';
  const emailLabel = needsEmail ? copy.checkout.email : copy.checkout.emailOptional;
  const checkout = priced.ok && buttons.length
    ? `<form method="post" action="/api/cms/checkout">
<label for="email">${esc(emailLabel)}</label><input id="email" type="email" name="email" value="${esc(cart.email)}" maxlength="160"${needsEmail ? ' required' : ''}>
${reserveOk || needsAddress ? `<label for="name">${esc(copy.checkout.name)}</label><input id="name" name="name" maxlength="120"${needsAddress ? ' required' : ''}>` : ''}
${reserveOk ? `<label for="phone">${esc(copy.checkout.phone)}</label><input id="phone" name="phone" maxlength="40">` : ''}
${needsAddress ? `<label for="line">${esc(copy.checkout.address)}</label><input id="line" name="line" maxlength="160" autocomplete="street-address" required><label for="postal">${esc(copy.checkout.postal)}</label><input id="postal" name="postal" maxlength="12" autocomplete="postal-code" required><label for="city">${esc(copy.checkout.city)}</label><input id="city" name="city" maxlength="80" autocomplete="address-level2" required>` : ''}
<label for="note">${esc(copy.checkout.note)}</label><textarea id="note" name="note" maxlength="500">${esc(cart.note)}</textarea>
${consentHtml !== undefined ? consentHtml : settings.checkout.reminderConsent ? `<label class="check"><input type="checkbox" name="consent" value="1"${cart.consent ? ' checked' : ''}> <span class="small">${esc(localizeSetting(settings.checkout.reminderText, 'reminderText', copy))}</span></label>` : ''}
${legalCard(settings, copy)}
${buttons.join('')}</form>`
    : !priced.ok
      ? `<p class="err">${esc(copy.checkout.fixErrors)}</p>`
      : `<p class="muted">${esc(copy.checkout.paymentNotSetUp)}</p>`;
  const body = `${settings.orders.testMode ? testBanner(copy) : ''}${notice ? `<div class="ok">${esc(notice)}</div>` : ''}${errorList(errors)}
<div class="grid"><div><div class="card"><h1>${esc(copy.cart.title)}</h1><table><thead><tr><th>${esc(copy.cart.item)}</th><th class="r">${esc(copy.cart.quantity)}</th><th class="r">${esc(copy.cart.sum)}</th><th></th></tr></thead><tbody>${linesHtml}</tbody></table>
<div class="row" style="margin-top:12px"><form method="post" action="/api/cms/cart/code" class="row"><input name="code" placeholder="${esc(copy.cart.discountCode)}" maxlength="40" aria-label="${esc(copy.cart.discountCode)}"><button class="btn ghost small" type="submit" style="flex:0 0 auto">${esc(copy.cart.apply)}</button></form>
<form method="post" action="/api/cms/cart/giftcard" class="row"><input name="code" placeholder="${esc(copy.cart.giftCardCode)}" maxlength="40" aria-label="${esc(copy.cart.giftCardCode)}"><button class="btn ghost small" type="submit" style="flex:0 0 auto">${esc(copy.cart.apply)}</button></form></div>
<p>${codes} ${cards}</p></div>${shipHtml}</div>
<div><div class="card"><h2>${esc(copy.cart.summary)}</h2>${totalsTable(priced, copy)}${checkout}</div>
${sellerLine(seller, copy)}</div></div>`;
  return layout({ title: copy.cart.title, siteName, accent, cartCount, body, shell, kind, strings: copy });
}

/** Thank-you or failed-payment page after checkout. */
export function resultPage({ ok, siteName, settings, message = '', order = null, pending = false, shell = null, kind = '', strings = null }) {
  const copy = stringsOf(strings);
  const accent = settings?.checkout?.accentColor;
  if (!ok) {
    const title = pending ? copy.result.pendingTitle : copy.result.failedTitle;
    const heading = pending ? copy.result.pendingHeading : copy.result.failedTitle;
    return layout({
      title,
      siteName,
      accent,
      shell,
      kind,
      strings: copy,
      body: `<div class="card"><h1>${esc(heading)}</h1><p class="muted">${esc(message || copy.result.failedDefault)}</p>${pending ? `<p><a class="btn" href="">${esc(copy.result.checkAgain)}</a></p>` : `<a class="btn ghost" href="/api/cms/cart">${esc(copy.result.backToCart)}</a>`}</div>`,
    });
  }
  const c = String(order?.currency || 'nok').toLowerCase();
  const lines = (order?.lines || []).map((l) => `<tr><td>${l.quantity} \u00d7 ${lineName(l, copy)}</td><td class="r">${money(l.lineTotalMinor, c, copy)}</td></tr>`).join('');
  const text = message || (order?.paymentProvider === 'reserve' ? copy.result.reserved : copy.result.paid);
  const shipping = order?.shippingMinor ? `<tr><td>${esc(order.shippingMethod?.name ? fmt(copy.cart.shippingNamed, { name: order.shippingMethod.name }) : copy.cart.shipping)}</td><td class="r">${money(order.shippingMinor, c, copy)}</td></tr>` : '';
  return layout({
    title: copy.result.thanksTitle,
    siteName,
    accent,
    shell,
    kind,
    strings: copy,
    body: `<div class="card"><h1>${esc(copy.result.thanksHeading)}</h1><p>${esc(copy.result.orderNumber)} <strong>${esc(order?.number || '')}</strong>. ${esc(text)}</p>
${lines ? `<table>${lines}${shipping}<tr><td><strong>${esc(copy.cart.total)}</strong></td><td class="r"><strong>${money(order.totalMinor, c, copy)}</strong></td></tr></table>` : ''}
<p class="muted small">${esc(copy.result.changedMind)} <a href="${WITHDRAWAL_FORM_PATH}?order=${esc(order?.number || '')}">${esc(copy.result.formLink)}</a>. ${esc(copy.result.seeOrders)} <a href="/api/cms/account">${esc(copy.result.myPage)}</a>.</p><a class="btn" href="/">${esc(copy.result.backToShop)}</a></div>`,
  });
}

/** Simple message page in the storefront style. */
export function messagePage({ title, text, siteName, settings, ok = true, html = '', shell = null, kind = '', strings = null }) {
  const copy = stringsOf(strings);
  return layout({ title, siteName, accent: settings?.checkout?.accentColor, shell, kind, strings: copy, body: `<div class="card"><h1>${esc(title)}</h1>${text ? `<p class="${ok ? '' : 'err'}">${esc(text)}</p>` : ''}${html}<p><a href="/">${esc(copy.common.backToFront)}</a></p></div>` });
}
