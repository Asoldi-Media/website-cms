import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { classifyAddress, guardedRequest, OUTBOUND_BODY_CAP, OUTBOUND_TIMEOUT_MS } from '../server/integrations/net-guard.js';

const PUBLIC = '93.184.216.34';

test('classifyAddress names local and private ranges, including mapped IPv6', () => {
  assert.equal(classifyAddress('93.184.216.34'), 'public');
  assert.equal(classifyAddress('172.32.0.1'), 'public');
  assert.equal(classifyAddress('100.128.0.1'), 'public');
  assert.equal(classifyAddress('8.8.8.8'), 'public');
  assert.equal(classifyAddress('192.0.0.8'), 'reserved');
  assert.equal(classifyAddress('192.0.2.1'), 'reserved');
  assert.equal(classifyAddress('198.18.0.1'), 'reserved');
  assert.equal(classifyAddress('198.19.255.1'), 'reserved');
  assert.equal(classifyAddress('198.51.100.10'), 'reserved');
  assert.equal(classifyAddress('203.0.113.10'), 'reserved');
  assert.equal(classifyAddress('2001::1'), 'reserved');
  assert.equal(classifyAddress('2001:db8::1'), 'reserved');
  assert.equal(classifyAddress('64:ff9b:1::1'), 'reserved');
  assert.equal(classifyAddress('100::1'), 'reserved');
  assert.equal(classifyAddress('::ffff:0:8.8.8.8'), 'reserved');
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
    'https://192.0.0.8/',
    'https://192.0.2.1/',
    'https://198.18.0.1/',
    'https://198.19.255.1/',
    'https://198.51.100.10/',
    'https://203.0.113.10/',
    'https://[2001::1]/',
    'https://[2001:db8::1]/',
    'https://[64:ff9b:1::1]/',
    'https://[100::1]/',
    'https://[::ffff:0:8.8.8.8]/',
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
  assert.ok(seen[0].timeoutMs <= OUTBOUND_TIMEOUT_MS && seen[0].timeoutMs > OUTBOUND_TIMEOUT_MS - 5000);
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

test('every resolved address is vetted, and a connect error tries the next', async () => {
  let called = 0;
  await assert.rejects(
    () => guardedRequest({
      url: 'https://hooks.example.invalid/hook',
      resolve: async () => [PUBLIC, '10.0.0.5'],
      request: async () => { called += 1; return { status: 200, body: '' }; },
    }),
    (error) => error.code === 'blocked_address',
  );
  await assert.rejects(
    () => guardedRequest({
      url: 'https://hooks.example.invalid/hook',
      resolve: async () => ['10.0.0.5', PUBLIC],
      request: async () => { called += 1; return { status: 200, body: '' }; },
    }),
    (error) => error.code === 'blocked_address',
  );
  assert.equal(called, 0);
  const seen = [];
  const result = await guardedRequest({
    url: 'https://hooks.example.invalid/hook',
    resolve: async () => [PUBLIC, '8.8.8.8'],
    request: async (options) => {
      seen.push(options.ip);
      if (seen.length === 1) {
        const error = new Error('refused');
        error.code = 'ECONNREFUSED';
        throw error;
      }
      return { status: 200, body: 'ok' };
    },
  });
  assert.deepEqual(seen, [PUBLIC, '8.8.8.8']);
  assert.equal(result.status, 200);
  const once = [];
  await assert.rejects(
    () => guardedRequest({
      url: 'https://hooks.example.invalid/hook',
      resolve: async () => [PUBLIC, '8.8.8.8'],
      request: async (options) => {
        once.push(options.ip);
        const error = new Error('timeout');
        error.code = 'timeout';
        throw error;
      },
    }),
    (error) => error.code === 'timeout',
  );
  assert.deepEqual(once, [PUBLIC]);
});

test('an IP literal is not sent as the TLS server name', async () => {
  const seen = [];
  const result = await guardedRequest({
    url: `https://${PUBLIC}/hook`,
    request: async (options) => {
      seen.push(options);
      return { status: 200, body: '' };
    },
  });
  assert.equal(result.status, 200);
  assert.equal(seen[0].ip, PUBLIC);
  assert.equal(seen[0].servername, undefined);
  assert.equal(seen[0].headers.connection, 'close');
});

test('a slow drip ends on the overall deadline and a byte already read counts as a response', async () => {
  let connection = '';
  let wrote = false;
  const server = http.createServer((req, res) => {
    connection = String(req.headers.connection || '');
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.write('hello');
    wrote = true;
    const drip = setInterval(() => {
      try { res.write('.'); }
      catch { clearInterval(drip); }
    }, 40);
    res.on('close', () => clearInterval(drip));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  let armed = null;
  let arms = 0;
  let cleared = false;
  try {
    const pending = guardedRequest({
      url: `http://127.0.0.1:${port}/hook`,
      allowInsecureForTests: true,
      timeoutMs: 60_000,
      armTimer: (fn, ms) => {
        arms += 1;
        armed = { fn, ms };
        return 1;
      },
      clearTimer: () => { cleared = true; },
    });
    const start = Date.now();
    while ((!armed || !wrote) && Date.now() - start < 2000) await new Promise((resolve) => setTimeout(resolve, 10));
    assert.ok(armed, 'the deadline timer is armed');
    assert.equal(armed.ms, 60_000);
    assert.equal(arms, 1);
    await new Promise((resolve) => setTimeout(resolve, 30));
    armed.fn();
    const result = await Promise.race([
      pending,
      new Promise((_, reject) => setTimeout(() => reject(new Error('hung')), 1000)),
    ]);
    assert.equal(result.status, 200);
    assert.ok(result.body.length >= 1);
    assert.equal(cleared, true);
    assert.equal(arms, 1, 'a drip does not arm another timer');
    assert.equal(connection, 'close');
  }
  finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

function listen(handler) {
  const server = http.createServer(handler);
  const sockets = new Set();
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({
      port: server.address().port,
      close() {
        for (const socket of sockets) socket.destroy();
        return new Promise((done) => server.close(done));
      },
    }));
  });
}

/** The call settles once, inside `ms`, or the test fails as a hang. */
async function settleOnce(pending, ms = 2000) {
  let settled = 0;
  const tracked = pending.then(
    (value) => { settled += 1; return { ok: true, value }; },
    (error) => { settled += 1; return { ok: false, error }; },
  );
  const result = await Promise.race([
    tracked,
    new Promise((_, reject) => setTimeout(() => reject(new Error('hung')), ms)),
  ]);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(settled, 1);
  return result;
}

test('a response larger than 64 KB settles once, including when it arrives in chunks', async () => {
  const single = await listen((req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('x'.repeat(200 * 1024));
  });
  const chunked = await listen((req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain' });
    const chunk = 'y'.repeat(20 * 1024);
    for (let i = 0; i < 10; i += 1) res.write(chunk);
    res.end();
  });
  try {
    for (const server of [single, chunked]) {
      const started = Date.now();
      const result = await settleOnce(guardedRequest({
        url: `http://127.0.0.1:${server.port}/hook`,
        allowInsecureForTests: true,
        timeoutMs: 1000,
      }));
      assert.equal(result.ok, true);
      assert.equal(result.value.status, 200);
      assert.equal(result.value.body.length, OUTBOUND_BODY_CAP);
      assert.ok(Date.now() - started < 1000, 'the cap settles before the deadline');
    }
  }
  finally {
    await single.close();
    await chunked.close();
  }
});

test('a slow drip, silence, and a reset all settle once inside the deadline', async () => {
  const beforeHeaders = await listen((req, res) => {
    const bytes = Buffer.from('HTTP/1.1 200 OK\r\n');
    let at = 0;
    const drip = setInterval(() => {
      if (at >= 8) return;
      try { req.socket.write(bytes.subarray(at, at + 1)); at += 1; }
      catch { clearInterval(drip); }
    }, 150);
    req.on('close', () => clearInterval(drip));
    res.on('close', () => clearInterval(drip));
  });
  const afterHeaders = await listen((req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.write('z');
    const drip = setInterval(() => {
      try { res.write('.'); }
      catch { clearInterval(drip); }
    }, 40);
    res.on('close', () => clearInterval(drip));
  });
  const silent = await listen(() => {});
  const reset = await listen((req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.destroy();
  });
  try {
    const slow = [
      ['before headers', beforeHeaders, false],
      ['after headers', afterHeaders, true],
      ['no response', silent, false],
    ];
    for (const [label, server, body] of slow) {
      const started = Date.now();
      const result = await settleOnce(guardedRequest({
        url: `http://127.0.0.1:${server.port}/hook`,
        allowInsecureForTests: true,
        timeoutMs: 1000,
      }));
      const elapsed = Date.now() - started;
      assert.ok(elapsed < 1800, `${label} hung (${elapsed}ms)`);
      assert.ok(elapsed >= 700, `${label} settled too early (${elapsed}ms)`);
      if (body) {
        assert.equal(result.ok, true, label);
        assert.equal(result.value.status, 200, label);
        assert.ok(result.value.body.length >= 1, label);
      }
      else {
        assert.equal(result.ok, false, label);
        assert.equal(result.error.code, 'timeout', label);
      }
    }
    const started = Date.now();
    const result = await settleOnce(guardedRequest({
      url: `http://127.0.0.1:${reset.port}/hook`,
      allowInsecureForTests: true,
      timeoutMs: 1000,
    }));
    assert.ok(Date.now() - started < 1000, 'a reset after headers hung');
    assert.equal(result.ok, false);
    assert.equal(result.error.code, 'ECONNRESET');
  }
  finally {
    await beforeHeaders.close();
    await afterHeaders.close();
    await silent.close();
    await reset.close();
  }
});

test('a resolve that never returns is bounded by the same deadline', async () => {
  let requested = 0;
  const started = Date.now();
  const result = await settleOnce(guardedRequest({
    url: 'https://hooks.example.invalid/hook',
    timeoutMs: 300,
    resolve: () => new Promise(() => {}),
    request: async () => { requested += 1; return { status: 200, body: '' }; },
  }), 1500);
  const elapsed = Date.now() - started;
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'timeout');
  assert.equal(requested, 0);
  assert.ok(elapsed < 1000, `resolve waited ${elapsed}ms`);
  assert.ok(elapsed >= 250, `resolve returned in ${elapsed}ms`);
});
