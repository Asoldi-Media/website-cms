import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyAddress, guardedRequest, OUTBOUND_BODY_CAP, OUTBOUND_TIMEOUT_MS } from '../server/integrations/net-guard.js';

const PUBLIC = '203.0.113.10';

test('classifyAddress names local and private ranges, including mapped IPv6', () => {
  assert.equal(classifyAddress('203.0.113.10'), 'public');
  assert.equal(classifyAddress('172.32.0.1'), 'public');
  assert.equal(classifyAddress('100.128.0.1'), 'public');
  assert.equal(classifyAddress('8.8.8.8'), 'public');
  assert.equal(classifyAddress('127.0.0.1'), 'loopback');
  assert.equal(classifyAddress('10.0.0.5'), 'private');
  assert.equal(classifyAddress('192.168.1.20'), 'private');
  assert.equal(classifyAddress('172.16.0.1'), 'private');
  assert.equal(classifyAddress('172.31.255.255'), 'private');
  assert.equal(classifyAddress('169.254.169.254'), 'link-local');
  assert.equal(classifyAddress('100.64.1.1'), 'cgnat');
  assert.equal(classifyAddress('224.0.0.1'), 'multicast');
  assert.equal(classifyAddress('0.0.0.0'), 'unspecified');
  assert.equal(classifyAddress('255.255.255.255'), 'invalid');
  assert.equal(classifyAddress('::1'), 'loopback');
  assert.equal(classifyAddress('::'), 'unspecified');
  assert.equal(classifyAddress('::ffff:127.0.0.1'), 'loopback');
  assert.equal(classifyAddress('::ffff:10.0.0.5'), 'private');
  assert.equal(classifyAddress('fd00::1'), 'private');
  assert.equal(classifyAddress('fe80::1'), 'link-local');
  assert.equal(classifyAddress('ff02::1'), 'multicast');
  assert.equal(classifyAddress('64:ff9b::7f00:1'), 'loopback');
  assert.equal(classifyAddress('2002:7f00:1::'), 'loopback');
  assert.equal(classifyAddress('not-an-ip'), 'invalid');
});

test('private and local targets are rejected before any connection', async () => {
  const urls = [
    'https://169.254.169.254/latest',
    'https://127.0.0.1/',
    'https://10.0.0.5/hook',
    'https://[::1]/hook',
    'https://[::ffff:127.0.0.1]/hook',
  ];
  for (const url of urls) {
    let called = 0;
    await assert.rejects(
      () => guardedRequest({
        url,
        resolve: async () => { throw new Error('resolve should not run for an address literal'); },
        request: async () => { called += 1; return { status: 200, body: '' }; },
      }),
      (error) => error.code === 'blocked_address',
      url,
    );
    assert.equal(called, 0, url);
  }
  let called = 0;
  await assert.rejects(
    () => guardedRequest({
      url: 'https://hooks.example.invalid/hook',
      resolve: async () => '192.168.8.4',
      request: async () => { called += 1; return { status: 200, body: '' }; },
    }),
    (error) => error.code === 'blocked_address',
  );
  assert.equal(called, 0);
});

test('a rebinding resolver is consulted once and the transport is pinned to that address', async () => {
  let lookups = 0;
  const seen = [];
  const result = await guardedRequest({
    url: 'https://hooks.example.invalid/hook',
    resolve: async () => {
      lookups += 1;
      return lookups === 1 ? PUBLIC : '127.0.0.1';
    },
    request: async (options) => {
      seen.push(options);
      return { status: 200, body: 'ok' };
    },
  });
  assert.equal(result.status, 200);
  assert.equal(lookups, 1);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].ip, PUBLIC);
  assert.equal(seen[0].servername, 'hooks.example.invalid');
  assert.equal(seen[0].headers.host, 'hooks.example.invalid');
  assert.equal(seen[0].protocol, 'https:');
  assert.equal(seen[0].port, 443);
  assert.equal(seen[0].timeoutMs, OUTBOUND_TIMEOUT_MS);
});

test('http is refused unless the test flag is set, redirects are not followed, and the body is capped', async () => {
  let called = 0;
  const request = async (options) => {
    called += 1;
    return { status: 302, body: 'x'.repeat(OUTBOUND_BODY_CAP + 5000), headers: { location: 'http://127.0.0.1/' } };
  };
  await assert.rejects(
    () => guardedRequest({ url: 'http://hooks.example.invalid/hook', resolve: async () => PUBLIC, request }),
    (error) => error.code === 'https_only',
  );
  assert.equal(called, 0);
  const redirected = await guardedRequest({
    url: 'https://hooks.example.invalid/hook',
    resolve: async () => PUBLIC,
    request,
  });
  assert.equal(called, 1);
  assert.equal(redirected.status, 302);
  assert.equal(redirected.redirected, true);
  assert.equal(redirected.body.length, OUTBOUND_BODY_CAP);
  const insecure = await guardedRequest({
    url: 'http://hooks.example.invalid/hook',
    allowInsecureForTests: true,
    resolve: async () => PUBLIC,
    request: async (options) => {
      assert.equal(options.protocol, 'http:');
      assert.equal(options.ip, PUBLIC);
      return { status: 200, body: 'ok' };
    },
  });
  assert.equal(insecure.status, 200);
});
