import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkDictionaries, checkSource, needsTranslation, runCheck } from '../scripts/i18n-check.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const parser = createRequire(path.join(ROOT, 'package.json'))('@babel/parser');
const nbKeys = new Set(['nav.orders', 'rank.admin', 'rank.writer']);
const rules = (code, allow = ['Asoldi']) => checkSource(code, 'x.jsx', { parser, nbKeys, allow }).map((v) => `${v.rule}:${v.text}`);

test('flags visible text, text props and rendered strings that do not come from t()', () => {
  assert.deepEqual(rules('const A = () => <p>Hei verden</p>;'), ['jsx-text:Hei verden']);
  assert.deepEqual(rules('const A = () => <input placeholder="Søk" aria-label="Søk i ordrer" />;'), ['attr-literal:placeholder="Søk"', 'attr-literal:aria-label="Søk i ordrer"']);
  assert.deepEqual(rules('const A = ({ ok }) => <Field label={ok ? "Ja" : "Nei"} title={`Tittel`} />;'), ['attr-literal:label="Ja"', 'attr-literal:label="Nei"', 'attr-literal:title="Tittel"']);
  assert.deepEqual(rules("const A = ({ n }) => <p>{n > 1 ? 'Mange' : 'En'}{n && 'Noen'}{['Liste']}{'x: ' + n}</p>;"), ['jsx-literal:Mange', 'jsx-literal:En', 'jsx-literal:Noen', 'jsx-literal:Liste', 'jsx-literal:x:']);
  assert.deepEqual(rules('const A = (d) => <p>{d.toLocaleDateString()}{d.toLocaleString(undefined)}{d.toLocaleTimeString("nb-NO")}</p>;'), ['locale-missing:toLocaleDateString()', 'locale-missing:toLocaleString()']);
});

test('passes t(), brand names, symbols, class names and values that are not shown', () => {
  assert.deepEqual(rules(`
    const A = ({ t, tab, n }) => (
      <div className="flex gap-2" id="main" data-x="Hei">
        <p title={t('nav.orders')}>{t('nav.orders')} · {n} → – {'·'}</p>
        <span>Asoldi</span>
        {tab === 'orders' ? <b>{t('rank.admin')}</b> : null}
        <Select options={[{ value: 'a', label: t('rank.writer') }]} />
        {t(\`rank.\${tab}\`)}
      </div>
    );
  `), []);
  assert.equal(needsTranslation('Levert av Asoldi', ['Asoldi']), true);
  assert.equal(needsTranslation('Asoldi · Stripe', ['Asoldi', 'Stripe']), false);
  assert.equal(needsTranslation('12:00 – 14:00', []), false);
});

test('unknown keys: t() must use a key from nb.json', () => {
  assert.deepEqual(rules("const A = ({ t }) => <p>{t('nav.ordres')}{t(`missing.${'x'}`)}</p>;"), ['unknown-key:nav.ordres', 'unknown-key:missing.…']);
});

test('dictionaries: en.json must carry every nb.json key and plural form, and nothing else', () => {
  const ok = checkDictionaries({ a: 'A', b: { one: '1', other: 'n' } }, { a: 'A', b: { one: '1', other: 'n' } });
  assert.deepEqual(ok.violations, []);
  assert.equal(ok.coverage, 1);
  const bad = checkDictionaries({ a: 'A', b: { one: '1', other: 'n' }, c: 'C' }, { a: 'A', b: 'n', d: 'D' });
  assert.deepEqual(bad.violations.map((v) => `${v.rule}:${v.text}`), ['missing-en:b', 'missing-en:c', 'extra-en:d']);
  assert.equal(bad.coverage, 1 / 3);
});

test('the admin passes: 0 findings outside the unchanged panels, and en.json covers every nb.json key', () => {
  const result = runCheck({ parser });
  assert.deepEqual(result.failures, []);
  assert.equal(result.strict.violations, 0);
  assert.equal(result.coverage, 1);
  // The shell, the settings frame and the landing page are among the clean files.
  for (const file of ['client/app/Shell.jsx', 'client/app/AdminApp.jsx', 'client/panels/settings/screens.jsx', 'client/panels/settings/StaffPanel.jsx', 'client/panels/home/screens.jsx', 'client/ui/DataTable.jsx']) {
    assert.equal(result.byFile[file], 0, file);
  }
  const pending = JSON.parse(readFileSync(path.join(ROOT, 'scripts/i18n-check.pending.json'), 'utf8'));
  for (const file of Object.keys(pending)) assert.match(file, /^client\/panels\//, `${file}: only unchanged panels may wait`);
  for (const file of ['client/app/Shell.jsx', 'client/panels/settings/screens.jsx', 'client/panels/home/screens.jsx']) assert.ok(!(file in pending), file);
});

test('negative control: a new literal, a grown pending count or a stale entry fails the run', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'cms-i18n-check-'));
  try {
    mkdirSync(path.join(root, 'client/i18n'), { recursive: true });
    mkdirSync(path.join(root, 'client/panels/old'), { recursive: true });
    writeFileSync(path.join(root, 'client/i18n/nb.json'), JSON.stringify({ 'a.b': 'A' }));
    writeFileSync(path.join(root, 'client/i18n/en.json'), JSON.stringify({ 'a.b': 'A' }));
    writeFileSync(path.join(root, 'client/i18n/allowlist.json'), '[]');
    writeFileSync(path.join(root, 'client/panels/old/Old.jsx'), 'export const Old = () => <div><p>En</p><p>To</p></div>;');
    writeFileSync(path.join(root, 'client/New.jsx'), "export const New = ({ t }) => <p>{t('a.b')}</p>;");
    assert.deepEqual(runCheck({ root, parser, pending: { 'client/panels/old/Old.jsx': 2 } }).failures, []);
    // The old panel grows a literal: over its pending count.
    writeFileSync(path.join(root, 'client/panels/old/Old.jsx'), 'export const Old = () => <div><p>En</p><p>To</p><p>Tre</p></div>;');
    assert.equal(runCheck({ root, parser, pending: { 'client/panels/old/Old.jsx': 2 } }).failures.length, 3);
    // A new file is never pending.
    writeFileSync(path.join(root, 'client/New.jsx'), 'export const New = () => <p>Hei</p>;');
    assert.deepEqual(runCheck({ root, parser, pending: { 'client/panels/old/Old.jsx': 3 } }).failures.map((v) => v.file), ['client/New.jsx']);
    // A pending entry for a file that is gone.
    writeFileSync(path.join(root, 'client/New.jsx'), "export const New = ({ t }) => <p>{t('a.b')}</p>;");
    assert.deepEqual(runCheck({ root, parser, pending: { 'client/panels/old/Old.jsx': 3, 'client/panels/gone.jsx': 1 } }).failures.map((v) => v.rule), ['stale-pending']);
    // A missing English text.
    writeFileSync(path.join(root, 'client/i18n/en.json'), '{}');
    assert.deepEqual(runCheck({ root, parser, pending: { 'client/panels/old/Old.jsx': 3 } }).failures.map((v) => v.rule), ['missing-en']);
  }
  finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('npm run test:ui-lint runs the check and exits 0', () => {
  const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.scripts['test:ui-lint'], 'node scripts/i18n-check.mjs');
  const out = execFileSync(process.execPath, [path.join(ROOT, 'scripts/i18n-check.mjs')], { cwd: ROOT, encoding: 'utf8' });
  assert.match(out, /i18n-check: 0 violation\(s\) in \d+ checked file\(s\)/);
  assert.match(out, /en\.json covers 100\.0% of \d+ nb\.json keys/);
});
