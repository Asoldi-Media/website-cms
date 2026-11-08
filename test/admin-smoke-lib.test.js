import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { parseHTML } from 'linkedom';
import { judgeAxe, pendingFileProblems, shrinkPending, shrinkCandidates } from '../scripts/admin-smoke/axe-pending.mjs';
import { fingerprint, createAxeCache } from '../scripts/admin-smoke/axe-cache.mjs';
import { classifyFlow } from '../scripts/admin-smoke/flows.mjs';
import { writePng, diffPng, overRatio } from '../scripts/admin-smoke/png-diff.mjs';
import { KEYBOARD_COVERAGE, NON_INTERACTIVE, uncoveredExports } from '../scripts/admin-smoke/gallery.mjs';
import { parseArgs, shrinkRefusal, smokeOptions } from '../scripts/admin-smoke/args.mjs';
import { routePaths } from '../scripts/admin-smoke/routes.mjs';

function solid(width, height, rgba) {
  const data = Buffer.alloc(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = rgba[0];
    data[i + 1] = rgba[1];
    data[i + 2] = rgba[2];
    data[i + 3] = rgba[3];
  }
  return writePng({ width, height, data });
}

test('axe pending excuses only nodes inside .cms-legacy, and only up to the listed count', () => {
  const pending = { home: { label: 2 } };
  const inside = { id: 'label', impact: 'critical', nodes: [{ legacy: true }, { legacy: true }] };
  const ok = judgeAxe({ routeId: 'home', violations: [inside], pending });
  assert.deepEqual(ok.failures, []);
  assert.match(ok.notes[0], /pending in a panel moved unchanged/);
  const over = judgeAxe({ routeId: 'home', violations: [{ id: 'label', impact: 'critical', nodes: [{ legacy: true }, { legacy: true }, { legacy: true }] }], pending });
  assert.equal(over.failures.length, 1);
  const outside = judgeAxe({ routeId: 'home', violations: [{ id: 'label', impact: 'critical', nodes: [{ legacy: false }] }], pending });
  assert.match(outside.failures[0], /outside \.cms-legacy/);
  const unlisted = judgeAxe({ routeId: 'blog', violations: [{ id: 'label', impact: 'serious', nodes: [{ legacy: true }] }], pending });
  assert.equal(unlisted.failures.length, 1);
  const pendingOne = { orders: { 'select-name': 1 } };
  const same = {
    id: 'select-name',
    impact: 'serious',
    nodes: [
      { legacy: true, signature: 'select.status' },
      { legacy: true, signature: 'select.status' },
      { legacy: true, signature: 'select.status' },
    ],
  };
  assert.deepEqual(judgeAxe({ routeId: 'orders', violations: [same], pending: pendingOne }).failures, []);
  const distinct = {
    id: 'select-name',
    impact: 'serious',
    nodes: [
      { legacy: true, signature: 'select.a' },
      { legacy: true, signature: 'select.b' },
      { legacy: true, signature: 'select.c' },
    ],
  };
  assert.equal(judgeAxe({ routeId: 'orders', violations: [distinct], pending: pendingOne }).failures.length, 1);
});

test('shrink lowers a count, never raises one, and drops a zero', () => {
  const pending = { home: { label: 5, 'select-name': 3 }, blog: { label: 2 } };
  const next = shrinkPending(pending, { home: { label: 2, 'select-name': 9 } });
  assert.deepEqual(next.home, { label: 2, 'select-name': 3 });
  assert.deepEqual(next.blog, { label: 2 });
  const dropped = shrinkPending(pending, { home: { label: 0, 'select-name': 3 }, blog: { label: 0 } });
  assert.deepEqual(dropped, { home: { 'select-name': 3 } });
  const candidates = shrinkCandidates(pending, { home: { label: 2 } }, ['home']);
  assert.ok(candidates.some((c) => c.rule === 'label' && c.count === 2 && c.allowed === 5));
});

function dom(html) {
  return parseHTML(`<!doctype html><html><body>${html}</body></html>`).document.body;
}

test('a page structure collapses repeated rows, and one scan is shared', async () => {
  const row = (n, text) => `<tr class="r"><td class="c">${text}${n}</td></tr>`;
  const body = (n) => dom(`<table>${Array.from({ length: n }, (_, i) => row(i, 'Ull')).join('')}</table>`);
  assert.equal(fingerprint(body(3), 1440), fingerprint(body(7), 1440));
  assert.notEqual(fingerprint(body(3), 1440), fingerprint(body(3), 390));
  const colored = dom('<p style="color: #111; top: 4px">Ull</p>');
  const other = dom('<p style="color: #222; top: 9px">Votter</p>');
  const sameText = dom('<p style="color: #111">Annen tekst</p>');
  assert.notEqual(fingerprint(colored, 1440), fingerprint(other, 1440));
  assert.equal(fingerprint(colored, 1440), fingerprint(sameText, 1440));
  const named = dom('<button aria-label="Lagre">x</button>');
  const otherName = dom('<button aria-label="Slett">x</button>');
  const unnamed = dom('<button>x</button>');
  assert.equal(fingerprint(named, 1440), fingerprint(otherName, 1440));
  assert.notEqual(fingerprint(named, 1440), fingerprint(unnamed, 1440));
  let calls = 0;
  const cache = createAxeCache();
  const run = () => {
    calls += 1;
    return new Promise((resolve) => setTimeout(() => resolve('scan'), 40));
  };
  const [a, b] = await Promise.all([cache.scan('k', run), cache.scan('k', run)]);
  assert.equal(calls, 1);
  assert.equal(a.value, 'scan');
  assert.equal(b.value, 'scan');
  assert.equal(a.reused || b.reused, true);
  const again = await cache.scan('k', run);
  assert.equal(again.reused, true);
  assert.equal(calls, 1);
});

test('every flow a preset names is implemented, pending, or not in this version', () => {
  const dir = new URL('./fixtures/presets/', import.meta.url);
  for (const id of readdirSync(dir)) {
    const preset = JSON.parse(readFileSync(new URL(`${id}/preset.json`, dir), 'utf8'));
    for (const name of preset.expect?.flows || []) assert.notEqual(classifyFlow(name), 'unknown', `${id} ${name}`);
  }
  assert.equal(classifyFlow('toggle-feature-ui'), 'pending');
  assert.equal(classifyFlow('approve-post'), 'not in this version');
  assert.equal(classifyFlow('product-variants'), 'implemented');
  assert.equal(classifyFlow('nope'), 'unknown');
});

test('png diff: equal is 0, a changed block is over 0.5 percent, a different size fails', () => {
  const a = solid(10, 10, [255, 255, 255, 255]);
  const same = diffPng(a, solid(10, 10, [255, 255, 255, 255]));
  assert.equal(same.ratio, 0);
  assert.equal(overRatio(same, 0.005), false);
  const data = Buffer.alloc(10 * 10 * 4, 255);
  for (let i = 0; i < 8; i += 1) data[i] = 0;
  const changed = diffPng(a, writePng({ width: 10, height: 10, data }));
  assert.ok(changed.ratio > 0.005);
  assert.equal(overRatio(changed, 0.005), true);
  const sized = diffPng(a, solid(8, 8, [255, 255, 255, 255]));
  assert.equal(sized.sameSize, false);
  assert.equal(overRatio(sized, 0.005), true);
});

test('every ui export is covered, and dropping one entry is caught', () => {
  assert.deepEqual(uncoveredExports(), []);
  const coverage = { ...KEYBOARD_COVERAGE };
  delete coverage.Button;
  assert.ok(uncoveredExports(undefined, coverage, NON_INTERACTIVE).includes('Button'));
  assert.ok(NON_INTERACTIVE.includes('Page'));
});

test('smoke options and the route list', () => {
  const parsed = parseArgs(['--preset', 'shop-normal,it-services', '--no-flows', '--jobs', '2']);
  assert.equal(parsed.preset, 'shop-normal,it-services');
  assert.equal(parsed['no-flows'], 'true');
  const options = smokeOptions(['--preset', 'shop-normal,it-services', '--widths', '1440', '--no-flows', '--jobs', '2', '--shrink-pending'], { cpus: 8 });
  assert.deepEqual(options.presets, ['shop-normal', 'it-services']);
  assert.deepEqual(options.widths, [1440]);
  assert.equal(options.flows, false);
  assert.equal(options.jobs, 2);
  assert.equal(options.shrinkPending, true);
  const defaults = smokeOptions([], { cpus: 8 });
  assert.equal(defaults.presets, 'all');
  assert.equal(defaults.jobs, 4);
  assert.deepEqual(defaults.widths, [1440, 390]);
  assert.deepEqual(defaults.axeWidths, [1440, 390]);
  const routes = routePaths();
  assert.ok(routes.some((r) => r.path === '/products/new'));
  assert.ok(routes.some((r) => r.id === 'blog.item' && r.path === '/blog/1'));
  assert.ok(routes.every((r) => !r.path.includes(':')));
  assert.equal(routes.some((r) => r.route.redirect), false);
  const pending = JSON.parse(readFileSync(new URL('../scripts/admin-smoke/axe-pending.json', import.meta.url), 'utf8'));
  assert.deepEqual(pending, {});
});

test('the pending file names known routes, axe rule ids and positive counts only', () => {
  const pending = JSON.parse(readFileSync(new URL('../scripts/admin-smoke/axe-pending.json', import.meta.url), 'utf8'));
  const ids = routePaths().map((r) => r.id);
  assert.deepEqual(pendingFileProblems(pending, ids), []);
  assert.ok(pendingFileProblems({ ...pending, 'no.such.route': { label: 1 } }, ids).some((p) => p.includes('unknown route')));
  assert.ok(pendingFileProblems({ ...pending, home: { label: 0 } }, ids).some((p) => p.includes('count 0')));
  assert.ok(pendingFileProblems({ ...pending, home: { 'color-contrast': 2 } }, ids).some((p) => p.includes('color-contrast')));
  assert.ok(pendingFileProblems({ ...pending, home: {} }, ids).some((p) => p.includes('no rules')));
});

test('--shrink-pending is refused unless every preset runs at both widths', () => {
  const run = (argv) => shrinkRefusal(smokeOptions(argv, { cpus: 8 }));
  assert.equal(run([]), '');
  assert.equal(run(['--preset', 'all', '--shrink-pending']), '');
  assert.match(run(['--preset', 'it-services', '--shrink-pending']), /--preset all/);
  assert.match(run(['--shrink-pending', '--widths', '1440']), /1440 and 390/);
  assert.match(run(['--shrink-pending', '--axe-widths', '1440']), /1440 and 390/);
});
