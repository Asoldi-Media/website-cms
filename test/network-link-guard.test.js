/**
 * A post link to a host that left the partner network is plain text.
 * A link the client added to any other host is left untouched.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { postFragment } from '../server/content-fragments.js';
import { storefrontStrings } from '../server/i18n/index.js';
import { createPartnerLinks, guardNetworkLinks, networkHost } from '../server/partner-links.js';
import { makeContext, fillPost } from '../server/ssr-fill.js';

const LEFT = 'https://left.example.invalid/om';
const STAY = 'https://stay.example.invalid/besok';
const MINE = 'https://client.example.invalid/egen';
const BODY = `<p>Se <a href="${LEFT}">Left &amp; co</a> og <a href="${MINE}">vår egen</a> og <a href="${STAY}">Stay</a>.</p>`;

function post() {
  return {
    title: 'Et notat',
    slug: 'et-notat',
    publishedAt: '2026-04-01T10:00:00.000Z',
    blocks: [{ type: 'html', html: BODY }],
  };
}

test('an empty departed set returns the same string, including one with no network links', () => {
  assert.equal(guardNetworkLinks(BODY, []), BODY);
  assert.equal(guardNetworkLinks(BODY, undefined), BODY);
  assert.equal(guardNetworkLinks(BODY, ['other.example.invalid']), BODY);
  const plain = '<p>Ingen lenke, bare æøå.</p>';
  assert.equal(guardNetworkLinks(plain, ['left.example.invalid']), plain);
});

test('a host that left becomes plain text and a client link to another host stays a link', () => {
  const out = guardNetworkLinks(BODY, ['left.example.invalid']);
  assert.equal(out.includes('href="https://left.example.invalid/om"'), false);
  assert.equal(out.includes('Left &amp; co'), true);
  assert.equal(out.includes(`href="${MINE}"`), true);
  assert.equal(out.includes(`href="${STAY}"`), true);
  assert.equal(out, BODY.replace(`<a href="${LEFT}">Left &amp; co</a>`, 'Left &amp; co'));
});

test('www and an international name are the same host, and a current partner stays linked', () => {
  const idn = 'https://blåbær.example.invalid/sti';
  const html = `<p><a href="${idn}">Blåbær</a> <a href="https://www.stay.example.invalid/x">Stay</a> <a href="${MINE}">Mine</a></p>`;
  const host = networkHost('https://www.Blåbær.example.invalid/annen');
  assert.equal(host, networkHost(idn));
  const out = guardNetworkLinks(html, [host]);
  assert.equal(out.startsWith('<p>Blåbær '), true);
  assert.equal(out.includes('href="https://www.stay.example.invalid/x"'), true);
  assert.equal(out.includes(`href="${MINE}"`), true);
  assert.equal(guardNetworkLinks(html, []), html);
});

test('the post renderer and the template filler apply the guard and leave other posts unchanged', () => {
  const strings = storefrontStrings('nb');
  const bare = postFragment({ post: post(), ctx: { locale: 'nb-NO' }, strings });
  const idle = postFragment({ post: post(), ctx: { locale: 'nb-NO', departedNetworkHosts: [] }, strings });
  assert.equal(idle, bare);
  assert.equal(bare.includes(`href="${LEFT}"`), true);
  assert.equal(bare.includes(`href="${MINE}"`), true);
  const guarded = postFragment({ post: post(), ctx: { locale: 'nb-NO', departedNetworkHosts: ['left.example.invalid'] }, strings });
  assert.equal(guarded.includes(`href="${LEFT}"`), false);
  assert.equal(guarded.includes('Left &amp; co'), true);
  assert.equal(guarded.includes(`href="${MINE}"`), true);
  assert.equal(guarded.includes(`href="${STAY}"`), true);

  const template = '<html><body><article><div data-cms-slot="post.body">demo</div></article></body></html>';
  const seed = { version: 2, site: { language: 'nb', locale: 'nb-NO' } };
  const same = fillPost(template, { post: post(), ctx: makeContext(seed) }).html;
  const withEmpty = fillPost(template, { post: post(), ctx: { ...makeContext(seed), departedNetworkHosts: [] } }).html;
  assert.equal(withEmpty, same);
  const changed = fillPost(template, { post: post(), ctx: { ...makeContext(seed), departedNetworkHosts: ['left.example.invalid'] } }).html;
  assert.equal(changed.includes(`href="${LEFT}"`), false);
  assert.equal(changed.includes(`href="${MINE}"`), true);
  assert.equal(changed.includes('Left &amp; co'), true);
});

test('after a partner drops off the pulled list, only that host is unlinked', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'partner-guard-'));
  const replies = [
    { enabled: true, links: [{ href: LEFT, anchor: 'Left' }, { href: STAY, anchor: 'Stay' }] },
    { enabled: true, links: [{ href: `https://www.stay.example.invalid/ny`, anchor: 'Stay' }] },
    { status: 404, body: { code: 'disabled' } },
  ];
  let cursor = 0;
  try {
    const links = createPartnerLinks({
      dataPath: root,
      hubUrl: 'https://hub.example.invalid',
      siteKey: 'site-key-1',
      peekConfig: () => ({ linkNetwork: { enabled: true } }),
      getConfig: async () => ({ linkNetwork: { enabled: true } }),
      featureOn: () => true,
      log: { warn() {} },
      fetchImpl: async () => {
        const reply = replies[cursor];
        cursor += 1;
        return {
          status: reply.status || 200,
          headers: { get: () => null },
          json: async () => reply.body || reply,
          body: { cancel: async () => {} },
        };
      },
    });
    await links.pull();
    assert.deepEqual(links.departedHosts(), []);
    const strings = storefrontStrings('nb');
    const before = postFragment({ post: post(), ctx: { locale: 'nb-NO', departedNetworkHosts: links.departedHosts() }, strings });
    const untouched = postFragment({ post: post(), ctx: { locale: 'nb-NO' }, strings });
    assert.equal(before, untouched);

    await links.pull();
    const departed = links.departedHosts();
    assert.deepEqual(departed, ['left.example.invalid']);
    const after = postFragment({ post: post(), ctx: { locale: 'nb-NO', departedNetworkHosts: departed }, strings });
    assert.equal(after.includes(`href="${LEFT}"`), false);
    assert.equal(after.includes(`href="${STAY}"`), true);
    assert.equal(after.includes(`href="${MINE}"`), true);

    await links.pull();
    const gone = links.departedHosts().sort();
    assert.deepEqual(gone, ['left.example.invalid', 'stay.example.invalid']);
    const plain = guardNetworkLinks(BODY, gone);
    assert.equal(plain.includes(`href="${LEFT}"`), false);
    assert.equal(plain.includes(`href="${STAY}"`), false);
    assert.equal(plain.includes(`href="${MINE}"`), true);
    assert.equal(plain.includes('Left &amp; co'), true);
    assert.equal(plain.includes('Stay'), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
