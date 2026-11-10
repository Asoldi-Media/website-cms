// Files the tracker does not own are left to the static folder: extensionless files such as /.well-known/*, assets,
// and directories. HTML pages (a file or a directory index) still get the CMS runtimes, as they always did.
import test from 'node:test';
import assert from 'node:assert/strict';
import { SHELL_HEADER, trackerSeed, withTrackerSite } from './_tracker-site.js';

const MERCHANT = 'merchant-domain-association-bytes\n';
const TOKEN = 'plain-token-without-extension';
const FILES = {
  '.well-known/apple-developer-merchantid-domain-association': MERCHANT,
  'verification-token': TOKEN,
  'assets/site.css': 'body{color:#111}',
  'docs/index.html': '<!doctype html><html><head><title>Docs</title></head><body><p>DOCS_PAGE</p></body></html>',
  'index.html': '<!doctype html><html><head><title>Home</title></head><body><p>HOME_PAGE</p></body></html>',
};

for (const custom of [false, true]) {
  const mode = custom ? 'a custom server.js' : 'startSite';
  test(`extensionless files and assets are served byte for byte by static (${mode})`, async () => {
    await withTrackerSite(async ({ get }) => {
      for (const [url, body] of [
        ['/.well-known/apple-developer-merchantid-domain-association', MERCHANT],
        ['/verification-token', TOKEN],
        ['/assets/site.css', FILES['assets/site.css']],
      ]) {
        const full = await get(url);
        assert.equal(full.status, 200, url);
        assert.equal(full.text, body, url);
        assert.equal(full.headers.get('x-robots-tag'), null, url);
        const head = await get(url, { method: 'HEAD' });
        assert.equal(head.status, full.status, url);
        assert.equal(head.text, '', url);
      }
    }, { files: FILES, custom, seed: trackerSeed() });
  });

  test(`a directory with an index page is served as a page with the runtimes (${mode})`, async () => {
    await withTrackerSite(async ({ get }) => {
      for (const url of ['/docs', '/docs/', '/']) {
        const full = await get(url);
        assert.equal(full.status, 200, url);
        assert.match(full.text, url === '/' ? /HOME_PAGE/ : /DOCS_PAGE/);
        assert.match(full.text, /\/api\/cms\//, `${url}: runtimes injected`);
        const head = await get(url, { method: 'HEAD' });
        assert.equal(head.status, full.status, url);
      }
    }, { files: FILES, custom, seed: trackerSeed() });
  });
}

test('a path that is no file, no directory and no route goes on to the 404 and never through the tracker', async () => {
  await withTrackerSite(async ({ get }) => {
    const missing = await get('/.well-known/not-there');
    assert.equal(missing.status, 404);
    assert.ok(missing.text.includes(SHELL_HEADER));
    assert.equal(missing.headers.get('etag'), null);
  }, { files: FILES });
});
