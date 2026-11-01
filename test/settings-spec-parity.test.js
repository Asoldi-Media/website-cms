import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import * as cmsSchema from '../server/settings-spec-schema.js';
import { featureRegistry } from '../server/features.js';

const CASES = JSON.parse(readFileSync(new URL('./fixtures/settings-spec-cases.json', import.meta.url), 'utf8')).cases;
const registry = featureRegistry();

test('settings spec schema: every fixture case validates as the fixture says', () => {
  assert.ok(CASES.length >= 40);
  for (const row of CASES) {
    const result = cmsSchema.validateCmsSpec(row.spec, { registry });
    assert.equal(result.ok, row.ok, `${row.name}: ${JSON.stringify(result.errors.slice(0, 3))}`);
    if (!row.ok) assert.ok(result.errors.every((e) => typeof e.path === 'string' && e.message), row.name);
  }
});

test('settings spec schema: exact error paths for writers', () => {
  const unknownKey = cmsSchema.validateCmsSpec({ featureSpec: { defaults: { 'shop.foo': true } } }, { registry });
  assert.equal(unknownKey.errors[0].path, 'featureSpec.defaults.shop.foo');
  const service = cmsSchema.validateCmsSpec({ featureSpec: { grantServices: ['nettbutikk'] } }, { registry });
  assert.equal(service.errors[0].path, 'featureSpec.grantServices[0]');
  const steps = cmsSchema.validateCmsSpec({ sections: { email: { recovery: { steps: [{ delayMinutes: 1440 }, { delayMinutes: 60 }] } } } }, { registry });
  assert.equal(steps.errors[0].path, 'sections.email.recovery.steps[1].delayMinutes');
  assert.equal(cmsSchema.isSectionName('toString'), false, 'own names only');
});

// With the hub's source next to this repository (CMS_HUB_SOURCE_DIR=<hub checkout>), the two validators
// must agree on every case: same ok, same errors in the same order, same section list and prompt text.
const hubDir = process.env.CMS_HUB_SOURCE_DIR ? path.resolve(process.env.CMS_HUB_SOURCE_DIR) : '';
const hubFile = hubDir ? path.join(hubDir, 'lib', 'cms-spec-schema.js') : '';

test('settings spec schema: the CMS port and the hub validator give the same answers', { skip: hubFile && existsSync(hubFile) ? false : 'CMS_HUB_SOURCE_DIR is not set to a hub checkout' }, async () => {
  const hubSchema = await import(pathToFileURL(hubFile).href);
  assert.deepEqual([...cmsSchema.SECTION_NAMES], [...hubSchema.SECTION_NAMES]);
  assert.equal(cmsSchema.CMS_SPEC_SCHEMA_VERSION, hubSchema.CMS_SPEC_SCHEMA_VERSION);
  for (const row of CASES) {
    assert.deepEqual(cmsSchema.validateCmsSpec(row.spec, { registry }), hubSchema.validateCmsSpec(row.spec, { registry }), row.name);
  }
  assert.deepEqual(cmsSchema.sectionPromptLines(), hubSchema.sectionPromptLines());
});
