// The generated system email templates: eight design-token fixtures x nine templates x two
// languages all pass the quality gate; token resolution and contrast; snapshots; the template store.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { GENERATOR_VERSION, SYSTEM_TEMPLATES, SYSTEM_TEMPLATE_KEYS, contrastRatio, generateSystemTemplate, generateSystemTemplates, isMarketingKind, normalizeHex, readableTextOn, resolveDesign } from '../server/email/brand-templates.js';
import { checkEmail, htmlToText, renderEmail } from '../server/email/render.js';
import { createEmailTemplateStore, mergeFieldsMeta } from '../server/email-templates.js';

const FIXTURES = JSON.parse(readFileSync(new URL('./fixtures/email/design-tokens.json', import.meta.url), 'utf8'));
const SNAPSHOT_DIR = new URL('./fixtures/email/snapshots/', import.meta.url);
const IDENTITY = { legalName: 'Eksempel Handel AS', orgNumber: '123 456 780', address: 'Eksempelgata 1, 0000 Testby', email: 'post@example.com' };
const VALUES = {
  firstName: 'Kari',
  shopName: 'Eksempelbutikken',
  shopUrl: 'https://shop.example.com',
  recoveryUrl: 'https://shop.example.com/api/cms/cart',
  confirmUrl: 'https://shop.example.com/api/cms/email/confirm?token=abc',
  productUrl: 'https://shop.example.com/p/1',
  googleReviewUrl: 'https://reviews.example.com/r/1',
  discountCode: 'HEI10',
  discountText: 'for 10 % avslag',
  discountExpires: '2026-12-01',
  cartLines: '<table role="presentation" width="100%"><tr><td><img src="https://images.example.com/p.png" alt="Lue" width="64"></td><td>Lue</td></tr></table>',
  cartTotal: '300 kr',
  orderNumber: '1001',
  productName: 'Lue',
  lastOrderDate: '2026-08-01',
  lastProductName: 'Votter',
  reviewButtons: '<a href="https://shop.example.com/review?r=5" style="display:inline-block;padding:8px 12px;color:#FFFFFF;background-color:#1E2A5A;">5</a>',
};

function designFor(fixture) {
  return resolveDesign({ design: fixture.design, seed: fixture.seed, shopAccent: fixture.shopAccent, siteName: fixture.siteName });
}

function buttons(html) {
  return [...html.matchAll(/<a\b[^>]*style="([^"]*)"[^>]*>/g)]
    .map((m) => ({ bg: normalizeHex((/background-color:\s*([^;]+)/i.exec(m[1]) || [])[1]), fg: normalizeHex((/(?:^|;)\s*color:\s*([^;]+)/i.exec(m[1]) || [])[1]) }))
    .filter((b) => b.bg && b.fg);
}

test('nine system templates exist with their kinds; marketing kinds are everything but the double opt-in', () => {
  assert.deepEqual(SYSTEM_TEMPLATE_KEYS, ['cart-recovery-1', 'cart-recovery-2', 'cart-recovery-3', 'welcome', 'double-opt-in', 'review-request', 'winback', 'back-in-stock', 'campaign-base']);
  assert.equal(SYSTEM_TEMPLATE_KEYS.filter((k) => isMarketingKind(SYSTEM_TEMPLATES[k].kind)).length, 8);
  assert.equal(isMarketingKind('double-opt-in'), false);
  assert.equal(isMarketingKind('test'), false);
  assert.equal(isMarketingKind('campaign'), true);
});

for (const fixture of FIXTURES) {
  test(`fixture ${fixture.id}: all nine templates pass checkEmail in both languages (size, links, alt text, button contrast, text part)`, () => {
    const design = designFor(fixture);
    for (const language of ['nb', 'en']) {
      for (const template of generateSystemTemplates({ design, language, siteName: fixture.siteName })) {
        const mail = renderEmail(template, { identity: IDENTITY, design, values: VALUES, kind: template.kind });
        const where = `${fixture.id}/${language}/${template.key}`;
        assert.deepEqual(mail.check.errors, [], where);
        assert.ok(Buffer.byteLength(mail.html) < 100 * 1024, where);
        assert.ok(mail.text.length >= 200, `${where}: text part ${mail.text.length}`);
        assert.ok(mail.subject.length > 0 && mail.subject.length <= 150, where);
        for (const href of [...mail.html.matchAll(/<a\b[^>]*href="([^"]*)"/g)].map((m) => m[1])) assert.match(href, /^(https?:\/\/|\{\{)/, `${where}: ${href}`);
        for (const tag of mail.html.match(/<img\b[^>]*>/g) || []) assert.match(tag, /alt="[^"]+"/, `${where}: ${tag}`);
        const found = buttons(mail.html);
        assert.ok(found.length >= 1 || template.key === 'review-request', `${where}: a button`);
        for (const b of found) assert.ok(contrastRatio(b.bg, b.fg) >= 4.5, `${where}: button ${b.fg} on ${b.bg}`);
        assert.equal(/class="/.test(template.html), false, 'inline styles only, no class names');
        assert.equal(/<script/i.test(template.html), false);
      }
    }
  });
}

test('every marketing template names the seller (legal name, organisation number, address) and the unsubscribe link', () => {
  const design = designFor(FIXTURES[0]);
  for (const template of generateSystemTemplates({ design, language: 'nb', siteName: 'x' })) {
    const mail = renderEmail(template, { identity: IDENTITY, design, values: VALUES });
    if (!isMarketingKind(template.kind)) continue;
    assert.ok(mail.html.includes('Eksempel Handel AS'), template.key);
    assert.ok(mail.html.includes('123 456 780'), template.key);
    assert.ok(mail.html.includes('Eksempelgata 1, 0000 Testby'), template.key);
    assert.ok(mail.html.includes('{{unsubscribeUrl}}'), `${template.key}: the hub fills the link`);
    assert.ok(mail.text.includes('Eksempel Handel AS'), `${template.key}: also in the text version`);
  }
});

test('an empty seller block and no identity fails marketing templates with sender_identity_missing, not the double opt-in', () => {
  const design = designFor(FIXTURES[0]);
  for (const template of generateSystemTemplates({ design, language: 'nb', siteName: 'x' })) {
    const mail = renderEmail(template, { identity: { legalName: '', orgNumber: '', address: '', email: '' }, design, values: VALUES });
    const codes = mail.check.errors.map((e) => e.code);
    if (isMarketingKind(template.kind)) assert.deepEqual(codes, ['sender_identity_missing'], template.key);
    else assert.deepEqual(codes, [], template.key);
  }
  // An address override replaces only the address line.
  const overridden = resolveDesign({ design: { addressOverride: 'Postboks 1, 0000 Testby' } });
  const html = renderEmail(generateSystemTemplate('welcome', { design: overridden }), { identity: IDENTITY, design: overridden, values: VALUES }).html;
  assert.ok(html.includes('Postboks 1, 0000 Testby'));
  assert.equal(html.includes('Eksempelgata 1'), false);
  assert.ok(html.includes('Eksempel Handel AS'));
});

test('copy is product neutral: no health or effect claims anywhere in the generated templates', () => {
  const design = designFor(FIXTURES[0]);
  const claims = /\b(helse|health|kur|cure|behandl|treat|lindr|relie|heal|medisin|medicine|effekt|effective|clinically|klinisk|vitamin|kosttilskudd|supplement|gevinst|guaranteed|garantert|resultat)/i;
  for (const language of ['nb', 'en']) {
    for (const template of generateSystemTemplates({ design, language, siteName: 'x' })) {
      assert.equal(claims.test(htmlToText(template.html)), false, `${language}/${template.key}: ${claims.exec(htmlToText(template.html))?.[0]}`);
      assert.equal(claims.test(template.subject), false, template.key);
    }
  }
});

test('design tokens: the owner settings win over the seed, then the shop accent, then the defaults', () => {
  const seed = { brand: { logoText: 'SEED', colors: { primary: '#0B6E7F' } }, theme: { colors: { accent: '#7A4B1F', background: '#EEEEEE' } } };
  assert.equal(resolveDesign({ design: { accent: '#112233' }, seed, shopAccent: '#445566' }).accent, '#112233');
  assert.equal(resolveDesign({ design: {}, seed, shopAccent: '#445566' }).accent, '#0B6E7F', 'brand colour before theme colour');
  assert.equal(resolveDesign({ design: {}, seed: { theme: { colors: { accent: '#7A4B1F' } } }, shopAccent: '#445566' }).accent, '#7A4B1F');
  assert.equal(resolveDesign({ design: {}, seed: null, shopAccent: '#445566' }).accent, '#445566');
  assert.equal(resolveDesign({}).accent, '#1E2A5A');
  assert.equal(resolveDesign({ design: { accent: '#abc' } }).accent, '#AABBCC', 'short hex is expanded');
  assert.equal(resolveDesign({ design: { accent: 'javascript:1' } }).accent, '#1E2A5A', 'a non-colour falls through');
  assert.equal(resolveDesign({ design: { logoUrl: 'http://insecure.example.com/l.png' } }).logoUrl, '', 'only https logos');
  assert.equal(resolveDesign({ design: { font: 'Evil;}</style><script>' } }).font.includes('<'), false);
  assert.equal(resolveDesign({ design: { radius: 99 } }).radius, 32);
});

test('contrast: an accent text that fails 4.5 is replaced; weak text and muted colours are repaired', () => {
  const yellow = resolveDesign({ design: { accent: '#F2C200', accentText: '#FFFFFF' } });
  assert.ok(contrastRatio(yellow.accent, yellow.accentText) >= 4.5);
  assert.equal(yellow.accentText, readableTextOn('#F2C200'));
  const dark = resolveDesign({ design: { accent: '#111111' } });
  assert.equal(dark.accentText, '#FFFFFF');
  const weak = resolveDesign({ design: { text: '#cccccc', muted: '#dddddd', surface: '#ffffff' } });
  assert.ok(contrastRatio(weak.text, weak.surface) >= 4.5);
  assert.ok(contrastRatio(weak.muted, weak.surface) >= 4.5);
  assert.ok(contrastRatio(weak.link, weak.surface) >= 4.5);
  // Every colour in every fixture reads on its surface.
  for (const fixture of FIXTURES) {
    const d = designFor(fixture);
    assert.ok(contrastRatio(d.accent, d.accentText) >= 4.5, fixture.id);
    assert.ok(contrastRatio(d.text, d.surface) >= 4.5, fixture.id);
  }
});

test('template agnostic: the seed class names are never read, and the same tokens give the same html', () => {
  const withClasses = designFor(FIXTURES.find((f) => f.id === 'dental'));
  const stripped = JSON.parse(JSON.stringify(FIXTURES.find((f) => f.id === 'dental')));
  delete stripped.seed.theme.classes;
  const without = designFor(stripped);
  assert.deepEqual(withClasses, without);
  const a = generateSystemTemplate('welcome', { design: withClasses, language: 'nb', siteName: 'x' }).html;
  assert.equal(a, generateSystemTemplate('welcome', { design: without, language: 'nb', siteName: 'x' }).html);
  assert.equal(a.includes('btn-teal'), false);
  assert.equal(a, generateSystemTemplate('welcome', { design: withClasses, language: 'nb', siteName: 'x' }).html, 'deterministic');
});

test('footer markers wrap the tail, the sender and the links, and the year stays outside the links', () => {
  const design = designFor(FIXTURES[0]);
  for (const language of ['nb', 'en']) {
    for (const template of generateSystemTemplates({ design, language, siteName: 'x' })) {
      const html = template.html;
      for (const name of ['cms:footer-tail', 'cms:footer-sender', 'cms:footer-links']) {
        assert.ok(html.includes(`<!--${name}-->`) && html.includes(`<!--/${name}-->`), `${language}/${template.key} ${name}`);
      }
      const linksAt = html.indexOf('<!--cms:footer-links-->');
      const linksEnd = html.indexOf('<!--/cms:footer-links-->');
      assert.equal(html.slice(linksAt, linksEnd).includes('{{year}}'), false, `${language}/${template.key}`);
      assert.ok(html.slice(linksEnd, linksEnd + 40).includes('{{year}}'), `${language}/${template.key}`);
      const visible = html.replace(/<!--\/?cms:footer-(?:tail|sender|links)-->/g, '');
      assert.ok(visible.includes(language === 'nb' ? 'Du får denne e-posten' : 'You receive this email'));
      assert.ok(visible.includes(language === 'nb' ? 'Avsender:' : 'Sender:'));
      assert.ok(visible.includes('{{preferencesUrl}}'));
    }
  }
});

test('snapshots: the generator output per fixture is pinned (UPDATE_EMAIL_SNAPSHOTS=1 rewrites them)', () => {
  const update = process.env.UPDATE_EMAIL_SNAPSHOTS === '1';
  const manifest = {};
  for (const fixture of FIXTURES) {
    const design = designFor(fixture);
    const templates = generateSystemTemplates({ design, language: fixture.language, siteName: fixture.siteName });
    manifest[fixture.id] = Object.fromEntries(templates.map((t) => [t.key, createHash('sha256').update(t.html.replace(/\r\n/g, '\n')).digest('hex')]));
    const file = new URL(`${fixture.id}.campaign-base.html`, SNAPSHOT_DIR);
    const html = templates.find((t) => t.key === 'campaign-base').html;
    if (update) {
      mkdirSync(SNAPSHOT_DIR, { recursive: true });
      writeFileSync(file, html);
    } else {
      assert.equal(readFileSync(file, 'utf8').replace(/\r\n/g, '\n'), html.replace(/\r\n/g, '\n'), `${fixture.id} campaign-base snapshot`);
    }
  }
  const manifestFile = new URL('manifest.json', SNAPSHOT_DIR);
  const body = `${JSON.stringify({ generator: GENERATOR_VERSION, templates: manifest }, null, 2)}\n`;
  if (update) writeFileSync(manifestFile, body);
  else assert.deepEqual(JSON.parse(readFileSync(manifestFile, 'utf8')), JSON.parse(body), 'a generator change needs new snapshots and a new GENERATOR_VERSION');
});

test('template store: system rows are seeded once, an owner row is never touched, reset restores the generator output, delete is refused', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'cms-email-system-'));
  try {
    const store = createEmailTemplateStore(dir);
    const own = store.save({ name: 'Min velkomst', key: 'welcome', html: '<p>Hei {{firstName}}</p>' });
    assert.equal(own.ok, true);
    const design = designFor(FIXTURES[0]);
    const generated = generateSystemTemplates({ design, language: 'nb', siteName: 'x' });
    const added = store.seedSystem(generated);
    assert.equal(added.length, 8, 'welcome already exists as the owner row');
    assert.equal(store.seedSystem(generated).length, 0, 'once');
    assert.equal(store.getById('welcome').html, '<p>Hei {{firstName}}</p>');
    assert.equal(store.getById('welcome').system, undefined, 'the owner row stays an ordinary row');
    const row = store.getById('campaign-base');
    assert.equal(row.system, true);
    assert.equal(row.kind, 'campaign');
    assert.equal(row.version, GENERATOR_VERSION);
    assert.equal(row.html, generated.find((t) => t.key === 'campaign-base').html);
    // An edit marks it; a save without a change does not.
    assert.equal('edited' in store.save({ ...row }).template, false);
    const edited = store.save({ ...row, html: `${row.html}<!-- mine -->`, key: 'other', kind: 'x', system: false });
    assert.equal(edited.template.edited, true);
    assert.equal(edited.template.key, 'campaign-base', 'a system row keeps its key');
    assert.equal(edited.template.kind, 'campaign');
    assert.equal(edited.template.system, true);
    assert.equal(store.delete('campaign-base').ok, false);
    assert.equal(store.delete('campaign-base').code, 'system_template');
    const reset = store.resetSystem('campaign-base', generated.find((t) => t.key === 'campaign-base'));
    assert.equal(reset.html, row.html, 'reset restores the generator output');
    assert.equal('edited' in reset, false);
    assert.equal(reset.id, row.id);
    assert.equal(store.resetSystem('campaign-base', generated[0]), null, 'a mismatched key is refused');
    // The list is what the editor loads.
    assert.equal(store.list().filter((t) => t.system).length, 8);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a legacy template store keeps its row shape (no system, kind or version fields)', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'cms-email-legacy-'));
  try {
    const store = createEmailTemplateStore(dir);
    const saved = store.save({ name: 'Gammel', html: '<p>x</p>', system: true, kind: 'welcome', version: 3 });
    assert.deepEqual(Object.keys(saved.template).sort(), ['createdAt', 'grapesProject', 'html', 'id', 'key', 'name', 'preheader', 'preset', 'subject', 'updatedAt']);
    assert.equal(mergeFieldsMeta().length, 4);
    assert.equal(mergeFieldsMeta({ engine: true }).length > 20, true);
    assert.ok(mergeFieldsMeta({ engine: true }).some((f) => f.token === '{{senderLegalName}}'));
    assert.equal(existsSync(path.join(dir, 'cms', 'email-templates.json')), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('checkEmail on a generated template catches a template with its button colours broken', () => {
  const design = designFor(FIXTURES[0]);
  const html = generateSystemTemplate('welcome', { design }).html.replace(/color:#[0-9A-F]{6};background-color/g, `color:${design.accent};background-color`);
  assert.ok(checkEmail(html, { kind: 'welcome', identity: IDENTITY }).errors.some((e) => e.code === 'button_contrast'));
});
