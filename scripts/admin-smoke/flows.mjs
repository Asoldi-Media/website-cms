/* global Buffer, localStorage, location */
/**
 * The flows a preset names in expect.flows. Each one checks the result through the API.
 * approve-post and discount-link are not in this version: they are notes, not failures.
 * toggle-feature-ui runs, and a failure there is a note until the settings rebuild.
 */
export const NOT_IN_THIS_VERSION = new Set(['approve-post', 'discount-link']);
export const PENDING_FLOWS = Object.freeze({
  'toggle-feature-ui': 'the Funksjoner page still saves shop modules; the feature switches come with the settings rebuild',
});
export const IMPLEMENTED_FLOWS = new Set(['product-variants', 'product-edit', 'publish-post', 'post-edit', 'ship-order', 'toggle-feature', 'toggle-feature-ui', 'discount-code']);

/** implemented, pending, not in this version, or unknown. */
export function classifyFlow(name) {
  if (IMPLEMENTED_FLOWS.has(name)) return PENDING_FLOWS[name] ? 'pending' : 'implemented';
  if (NOT_IN_THIS_VERSION.has(name)) return 'not in this version';
  return 'unknown';
}

const FEATURE_ROUTES = {
  blog: '/blog',
  'reviews.onsite': '/reviews',
  'shop.discounts': '/marketing/discounts',
  'shop.giftcards': '/marketing/giftcards',
  'shop.subscriptions': '/marketing/subscriptions',
  'shop.bookings': '/bookings',
};

async function json(page, url, { method = 'GET', headers, form, data } = {}) {
  const res = await page.request.fetch(url, {
    method,
    headers: data ? { ...headers, 'content-type': 'application/json' } : headers,
    form,
    data: data ? JSON.stringify(data) : undefined,
  });
  const body = await res.json().catch(() => null);
  return { status: res.status(), data: body };
}

/** Run the listed flows on an already signed-in admin page. One flow throwing does not stop the next. */
export async function runFlows(page, { flows = [], origin, token, ok, fail, note }) {
  const headers = { Authorization: `Bearer ${token}` };
  for (const name of flows) {
    try {
      if (NOT_IN_THIS_VERSION.has(name)) {
        note(`${name}: not in this version`);
        continue;
      }
      if (name === 'product-variants') await productVariants(page, { origin, headers, ok, fail });
      else if (name === 'product-edit') await productEdit(page, { origin, headers, ok, fail });
      else if (name === 'publish-post') await publishPost(page, { origin, ok, fail });
      else if (name === 'post-edit') await postEdit(page, { origin, headers, ok, fail });
      else if (name === 'ship-order') await shipOrder(page, { origin, headers, ok, fail });
      else if (name === 'toggle-feature') await toggleFeature(page, { origin, headers, ok, fail });
      else if (name === 'toggle-feature-ui') await toggleFeatureUi(page, { origin, headers, ok, note });
      else if (name === 'discount-code') await discountCode(page, { origin, headers, ok, fail });
      else fail(`unknown flow "${name}"`);
    }
    catch (error) {
      if (PENDING_FLOWS[name]) note(`${name}: ${PENDING_FLOWS[name]}`);
      else fail(`${name}: ${error?.message || error}`);
    }
  }
}

async function productVariants(page, { origin, headers, ok, fail }) {
  await page.evaluate(() => { try { localStorage.setItem('cms.products.legacy', '1'); } catch { /* a private window may block the store */ } });
  try {
    await page.evaluate(() => { location.hash = '#/'; });
    await page.evaluate(() => { location.hash = '#/products'; });
    await page.getByRole('button', { name: 'Add product' }).click({ timeout: 15000 });
    const field = (label) => page.locator('label', { hasText: new RegExp(`^${label}$`) }).locator('xpath=..').locator('input, textarea').first();
    await field('Name').fill('Rutevest');
    await field('Price').fill('199');
    await page.locator('summary', { hasText: 'Advanced' }).click();
    await page.getByLabel(/Varianter/).fill('Størrelse: S, M, L');
    await page.getByRole('button', { name: 'Lag varianter' }).click();
    await page.getByRole('button', { name: 'Publish' }).click();
    await page.getByRole('button', { name: 'Add product' }).waitFor({ timeout: 15000 });
    const { data } = await json(page, `${origin}/api/cms/products`, { headers });
    const product = (Array.isArray(data) ? data : []).find((p) => p.name === 'Rutevest');
    if (product && Array.isArray(product.variants) && product.variants.length === 3) ok('product-variants: the API has Rutevest with 3 variants');
    else fail(`product-variants: API product ${JSON.stringify(product ? { name: product.name, variants: (product.variants || []).length } : null)}`);
  }
  finally {
    await page.evaluate(() => { try { localStorage.removeItem('cms.products.legacy'); } catch { /* a private window may block the store */ } });
  }
}

async function productEdit(page, { origin, headers, ok, fail }) {
  await page.evaluate(() => { try { localStorage.removeItem('cms.products.legacy'); } catch { /* a private window may block the store */ } });
  await page.evaluate(() => { location.hash = '#/'; });
  await page.evaluate(() => { location.hash = '#/products'; });
  await page.getByRole('button', { name: 'Nytt produkt' }).click({ timeout: 15000 });
  await page.getByLabel(/^Navn( \*)?$/).fill('Testbord');
  await page.getByLabel('Pris', { exact: true }).fill('100');
  await page.getByRole('button', { name: 'Legg til egenskap' }).click();
  await page.getByLabel('Navn på egenskap', { exact: true }).fill('Farge');
  const values = page.getByLabel('Verdier', { exact: true });
  await values.fill('Hvit, Svart');
  await values.press('Enter');
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  await page.locator('input[type="file"]').first().setInputFiles({ name: 'prikk.png', mimeType: 'image/png', buffer: png });
  await page.getByLabel('Alternativ tekst').waitFor({ timeout: 15000 });
  await page.getByLabel('Kategorinavn').fill('Testgruppe');
  await page.getByRole('button', { name: 'Legg til kategori' }).click();
  await page.getByRole('checkbox', { name: 'Testgruppe' }).check();
  await page.getByRole('button', { name: 'Publiser' }).click();
  await page.getByText('Produktet er lagret').waitFor({ timeout: 15000 });
  const { data } = await json(page, `${origin}/api/cms/products`, { headers });
  const product = (Array.isArray(data) ? data : []).find((p) => p.name === 'Testbord');
  const images = Array.isArray(product?.images) ? product.images.length : 0;
  const variants = Array.isArray(product?.variants) ? product.variants.length : 0;
  if (product && product.status === 'active' && variants === 2 && images === 1) ok('product-edit: Testbord is active with 2 variants and 1 image');
  else fail(`product-edit: API product ${JSON.stringify(product ? { name: product.name, status: product.status, variants, images } : null)}`);
}

async function publishPost(page, { origin, ok, fail }) {
  const title = 'Notat fra roykproven';
  await page.evaluate(() => { try { localStorage.setItem('cms.blog.legacy', '1'); } catch { /* a private window may block the store */ } });
  try {
    await page.evaluate(() => { location.hash = '#/'; });
    await page.evaluate(() => { location.hash = '#/blog'; });
    await page.getByRole('button', { name: 'New post' }).click({ timeout: 15000 });
    await page.getByPlaceholder('Title').fill(title);
    await page.locator('select').filter({ has: page.locator('option[value="published"]') }).first().selectOption('published');
    await page.getByRole('button', { name: 'Publish' }).click();
    const { data } = await json(page, `${origin}/api/cms/posts`);
    const post = (Array.isArray(data) ? data : []).find((p) => p.title === title);
    if (post) ok('publish-post: the public post list has the new post');
    else fail('publish-post: GET /api/cms/posts does not list the new post');
  } finally {
    await page.evaluate(() => { try { localStorage.removeItem('cms.blog.legacy'); } catch { /* a private window may block the store */ } });
  }
}

async function postEdit(page, { origin, headers, ok, fail }) {
  await page.evaluate(() => { try { localStorage.removeItem('cms.blog.legacy'); } catch { /* a private window may block the store */ } });
  await page.evaluate(() => { location.hash = '#/'; });
  await page.evaluate(() => { location.hash = '#/blog'; });
  await page.getByRole('button', { name: 'Nytt innlegg', exact: true }).click({ timeout: 15000 });
  await page.getByLabel(/^Tittel( \*)?$/).fill('Testinnlegg');
  const body = page.getByRole('textbox', { name: 'Innhold', exact: true });
  await body.click({ timeout: 15000 });
  await body.pressSequentially('En kort linje.');
  const categories = page.getByRole('combobox', { name: 'Kategorier', exact: true });
  await categories.click();
  await categories.pressSequentially('Nyheter');
  await categories.press('ArrowDown');
  await categories.press('Enter');
  await page.getByRole('button', { name: 'Lagre', exact: true }).click();
  await page.waitForFunction(() => /#\/blog\/(?!new(?:$|\?))/.test(location.hash), null, { timeout: 15000 });
  await page.getByRole('button', { name: 'Send til godkjenning', exact: true }).click({ timeout: 15000 });
  await page.getByText('Sendt til godkjenning').waitFor({ timeout: 15000 });
  const { data } = await json(page, `${origin}/api/cms/admin/posts`, { headers });
  const post = (Array.isArray(data) ? data : []).find((p) => p.title === 'Testinnlegg');
  if (post && post.status === 'pending') ok('post-edit: Testinnlegg is pending');
  else fail(`post-edit: API post ${JSON.stringify(post ? { title: post.title, status: post.status } : null)}`);
}

async function shipOrder(page, { origin, headers, ok, fail }) {
  await page.evaluate(() => { location.hash = '#/orders'; });
  try {
    // The order number opens the detail drawer; its ship section has the button that marks the order as shipped.
    await page.getByRole('button', { name: '1001' }).first().click({ timeout: 15000 });
    const drawer = page.getByRole('dialog');
    await drawer.getByRole('button', { name: /^(Mark as shipped|Merk som sendt)$/ }).first().click({ timeout: 15000 });
  }
  catch (error) {
    fail(`ship-order: could not set order 1001 to shipped (${error.message || error})`);
    return;
  }
  await page.waitForTimeout(800);
  const { data } = await json(page, `${origin}/api/cms/orders`, { headers });
  const order = (Array.isArray(data) ? data : data?.orders || []).find((o) => String(o.number) === '1001');
  if (order?.status === 'shipped') ok('ship-order: the API says order 1001 is shipped');
  else fail(`ship-order: API status is ${order?.status || 'missing'}`);
}

async function reloadShell(page, route) {
  await page.reload();
  await page.waitForSelector('nav[aria-label="Hovedmeny"] a', { timeout: 20000 });
  await page.evaluate((hash) => { location.hash = `#${hash}`; }, route);
  await page.waitForTimeout(400);
}

/** Switch a client key through PUT /api/cms/features and check the shell follows. */
async function toggleFeature(page, { origin, headers, ok, fail }) {
  const before = await json(page, `${origin}/api/cms/features`, { headers });
  const nodes = before.data?.nodes || [];
  const chosen = nodes.find((n) => n.key === 'blog' && n.canToggle && n.effective)
    || nodes.find((n) => n.canToggle && n.effective && FEATURE_ROUTES[n.key]);
  if (!chosen) {
    fail('toggle-feature: no client key with a route is on and can be switched');
    return;
  }
  const route = FEATURE_ROUTES[chosen.key];
  const off = await json(page, `${origin}/api/cms/features`, { method: 'PUT', headers, data: { rev: before.data.rev, set: { [chosen.key]: false } } });
  if (off.status !== 200) {
    fail(`toggle-feature: PUT ${chosen.key} off returned ${off.status}`);
    return;
  }
  await reloadShell(page, route);
  const locked = await page.getByText('Ikke aktivert').count();
  const menu = (await page.locator('nav[aria-label="Hovedmeny"] > ul > li > a').allTextContents()).map((s) => s.trim());
  const groupGone = chosen.key === 'blog' && !menu.includes('Innhold');
  if (!locked && !groupGone) {
    fail(`toggle-feature: ${chosen.key} is off, but ${route} is not locked and the menu is ${JSON.stringify(menu)}`);
    return;
  }
  const on = await json(page, `${origin}/api/cms/features`, { method: 'PUT', headers, data: { rev: off.data?.rev, set: { [chosen.key]: true } } });
  if (on.status !== 200) {
    fail(`toggle-feature: PUT ${chosen.key} on returned ${on.status}`);
    return;
  }
  await reloadShell(page, route);
  if (await page.getByText('Ikke aktivert').count()) {
    fail(`toggle-feature: ${chosen.key} is on again but ${route} still says Ikke aktivert`);
    return;
  }
  ok(`toggle-feature: ${chosen.key} off and on, and the shell followed`);
}

/** The Funksjoner page switch. Pending until that page writes the feature tree. */
async function toggleFeatureUi(page, { origin, headers, ok, note }) {
  const before = await json(page, `${origin}/api/cms/features`, { headers });
  const nodes = before.data?.nodes || [];
  await page.evaluate(() => { location.hash = '#/settings/features'; });
  await page.getByRole('button', { name: 'Lagre' }).waitFor({ timeout: 15000 }).catch(() => {});
  let chosen = null;
  let control = null;
  for (const node of nodes) {
    if (!node.canToggle || !node.effective || !node.labelNb) continue;
    const box = page.getByRole('checkbox', { name: node.labelNb });
    const sw = page.getByRole('switch', { name: node.labelNb });
    if (await sw.count()) { chosen = node; control = sw.first(); break; }
    if (await box.count()) { chosen = node; control = box.first(); break; }
  }
  if (!chosen) {
    note(`toggle-feature-ui: ${PENDING_FLOWS['toggle-feature-ui']}`);
    return;
  }
  const was = chosen.effective;
  await control.click();
  const save = page.getByRole('button', { name: 'Lagre' });
  if (await save.count()) await save.click();
  await page.waitForTimeout(400);
  const after = await json(page, `${origin}/api/cms/features`, { headers });
  const now = (after.data?.nodes || []).find((n) => n.key === chosen.key);
  if (!now || now.effective === was) {
    note(`toggle-feature-ui: ${PENDING_FLOWS['toggle-feature-ui']}`);
    return;
  }
  ok('toggle-feature-ui passes: take it off PENDING_FLOWS');
  await control.click();
  if (await save.count()) await save.click();
}

async function discountCode(page, { origin, headers, ok, fail }) {
  const { data: products } = await json(page, `${origin}/api/cms/products`, { headers });
  const product = (Array.isArray(products) ? products : []).find((p) => p.kind !== 'booking' && p.kind !== 'giftcard' && p.kind !== 'subscription' && !(p.options || []).length && !p.plan);
  if (!product) {
    fail('discount-code: no product without options to put in the cart');
    return;
  }
  await page.request.post(`${origin}/api/cms/cart/add`, { form: { product: product.id, quantity: '1' } });
  const before = (await json(page, `${origin}/api/cms/cart.json`)).data || {};
  await page.request.post(`${origin}/api/cms/cart/code`, { form: { code: 'VINTER10' } });
  const after = (await json(page, `${origin}/api/cms/cart.json`)).data || {};
  const expected = Math.round(Number(before.subtotalMinor || 0) * 10 / 100);
  const dropped = Number(before.totalMinor) - Number(after.totalMinor);
  if (after.discountMinor === expected && dropped === after.discountMinor && expected > 0) ok(`discount-code: VINTER10 takes ${expected} minor off the total`);
  else fail(`discount-code: before ${before.subtotalMinor}/${before.totalMinor}, after discount ${after.discountMinor} total ${after.totalMinor}, expected ${expected}`);
}
