import test from 'node:test';
import assert from 'node:assert/strict';
import { discountPayload, automationLock, delayMinutesFrom, delayParts, engineActive, rowMayContact, stepProblem, stepsPayload } from '../client/panels/shared/email-admin-rules.js';

test('a delay is stored as whole minutes and shown in the largest fitting unit', () => {
  assert.equal(delayMinutesFrom(1, 'hours'), 60);
  assert.equal(delayMinutesFrom('14', 'days'), 20160);
  assert.equal(delayMinutesFrom('90', 'minutes'), 90);
  assert.equal(delayMinutesFrom('1,5', 'hours'), 90);
  assert.equal(delayMinutesFrom('', 'hours'), null);
  assert.equal(delayMinutesFrom(1.5, 'minutes'), null, 'a fraction of a minute is not a whole minute');
  assert.deepEqual(delayParts(60), { amount: 1, unit: 'hours' });
  assert.deepEqual(delayParts(20160), { amount: 14, unit: 'days' });
  assert.deepEqual(delayParts(90), { amount: 90, unit: 'minutes' });
});

test('step validation rejects a delay that is not longer than the one before it', () => {
  // 2 hours (120 min) then 60 minutes: the server answers 400; the form must refuse this first.
  const shrinking = stepProblem([
    { amount: 2, unit: 'hours' },
    { amount: 60, unit: 'minutes' },
  ]);
  assert.equal(shrinking?.code, 'order');
  assert.equal(shrinking?.index, 1);
  assert.equal(stepProblem([
    { amount: 1, unit: 'hours' },
    { amount: 1, unit: 'hours' },
  ])?.code, 'order', 'equal delays are not increasing');
  assert.equal(stepProblem([{ amount: 10, unit: 'minutes' }])?.code, 'range', 'under 30 minutes');
  assert.equal(stepProblem([{ amount: 31, unit: 'days' }])?.code, 'range', 'over 30 days');
  assert.equal(stepProblem([])?.code, 'count');
  const saved = [
    { amount: 1, unit: 'hours', template: 'cart-recovery-1', discount: { type: 'none' } },
    { amount: 14, unit: 'days', template: 'cart-recovery-2', discount: { type: 'none' } },
  ];
  assert.equal(stepProblem(saved), null);
  assert.deepEqual(stepsPayload(saved).map((step) => step.delayMinutes), [60, 20160]);
});

test('a feature that is off or held by the plan locks the switch; a missing node does not', () => {
  assert.deepEqual(automationLock(null, 'email.automations.welcome'), { locked: false, node: null });
  const off = { key: 'email.automations.welcome', effective: false, lock: null, state: 'off' };
  assert.equal(automationLock([off], 'email.automations.welcome').locked, true);
  const held = { key: 'email.automations.winback', effective: false, lock: 'plan', state: 'notEntitled' };
  assert.equal(automationLock([held], 'email.automations.winback').locked, true);
  const on = { key: 'email.automations.abandonedCart', effective: true, lock: null, state: 'on' };
  assert.equal(automationLock([on], 'email.automations.abandonedCart').locked, false);
});

test('a row without consent, or with a masked address, offers no contact action', () => {
  assert.equal(rowMayContact({ contactable: true, email: 'kari@example.com' }), true);
  assert.equal(rowMayContact({ contactable: false, email: 'k***@example.com' }), false);
  assert.equal(rowMayContact({ contactable: true, email: 'k***@example.com' }), false, 'a mask is never a contact address');
  assert.equal(rowMayContact({ contactable: true, email: '' }), false);
  assert.equal(rowMayContact(null), false);
});

test('the cart screens stay on the old list unless the engine is on', () => {
  assert.equal(engineActive('engine'), true);
  assert.equal(engineActive('local'), true);
  assert.equal(engineActive('paused'), true);
  assert.equal(engineActive('legacy'), false);
  assert.equal(engineActive('unknown'), false);
  assert.equal(engineActive(''), false);
});

test('a decimal delay that is a whole number of minutes is accepted', () => {
  assert.equal(delayMinutesFrom('2,2', 'days'), 3168);
  assert.equal(delayMinutesFrom('1.1', 'hours'), 66);
  assert.equal(delayMinutesFrom('2.2', 'days'), 3168);
  assert.equal(delayMinutesFrom('0.0001', 'days'), null);
});

test('a percent discount is kept between 1 and 100', () => {
  assert.equal(discountPayload({ type: 'percent', value: 150, validDays: 7 }).value, 100);
  assert.equal(discountPayload({ type: 'percent', value: '', validDays: 7 }).value, 1);
  assert.equal(discountPayload({ type: 'percent', value: 15, validDays: 7 }).value, 15);
  assert.equal(discountPayload({ type: 'free_shipping', value: 5 }).value, 0);
});
