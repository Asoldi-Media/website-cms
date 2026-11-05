import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as legacyName from '../server/settings-spec-schema.js';
import * as schema from '../server/cms-spec-schema.js';
import { featureRegistry } from '../server/features.js';

const registry = featureRegistry();
const validate = (sections) => schema.validateCmsSpec({ sections }, { registry });

test('cms spec schema: the old module name re-exports the same validator', () => {
  assert.equal(legacyName.validateCmsSpec, schema.validateCmsSpec);
  assert.deepEqual(Object.keys(legacyName).sort(), Object.keys(schema).sort());
});

test('cms spec schema: privacy.retention.mode takes report or delete and nothing else', () => {
  assert.ok(schema.SECTION_NAMES.includes('privacy'));
  assert.equal(validate({ privacy: { retention: { mode: 'report' } } }).ok, true);
  assert.equal(validate({ privacy: { retention: { mode: 'delete' } } }).ok, true);
  assert.equal(validate({ privacy: {} }).ok, true, 'a section may be sent without the key');
  const bad = validate({ privacy: { retention: { mode: 'purge' } } });
  assert.equal(bad.ok, false);
  assert.equal(bad.errors[0].path, 'sections.privacy.retention.mode');
  const extra = validate({ privacy: { retention: { mode: 'report', days: 30 } } });
  assert.equal(extra.ok, false, 'an unlisted field is an error');
  assert.equal(extra.errors[0].path, 'sections.privacy.retention.days');
});

test('cms spec schema: sections stay append-only and the privacy section comes last', () => {
  const names = [...schema.SECTION_NAMES];
  assert.equal(names.at(-1), 'privacy');
  for (const old of ['general', 'shop.seller', 'shop.tax', 'shop.shipping', 'customFields', 'contentTypes', 'blog', 'compliance', 'wizards', 'email']) {
    assert.ok(names.includes(old), old);
  }
});

test('cms spec schema: owners are area words and the prompt line carries them', () => {
  assert.equal(schema.SECTION_OWNERS.email, 'email');
  assert.equal(schema.SECTION_OWNERS.privacy, 'cms');
  assert.deepEqual([...new Set(Object.values(schema.SECTION_OWNERS))].sort(), ['cms', 'email']);
  const line = `Owners: ${schema.SECTION_NAMES.map((name) => `${name}=${schema.SECTION_OWNERS[name]}`).join(' ')}`;
  assert.match(line, /^Owners: general=cms /);
  assert.match(line, / email=email privacy=cms$/);
});

test('cms spec schema: the file carries no planning words, so a byte copy in a public repo is clean (negative control: the old text had them)', () => {
  const source = readFileSync(new URL('../server/cms-spec-schema.js', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /\bWS\d/);
  assert.doesNotMatch(source, /'WS[0-9]'/);
});
