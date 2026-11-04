import test from 'node:test';
import assert from 'node:assert/strict';

// A stand-in browser window: location, history and the hashchange listener the router installs.
const listeners = {};
const replaced = [];
const location = { pathname: '/admin', search: '', hash: '#/orders/123?tab=refunds' };
globalThis.window = {
  location,
  history: {
    replaceState(_state, _title, url) {
      replaced.push(url);
      location.hash = url.slice(url.indexOf('#'));
    },
  },
  addEventListener(type, fn) {
    listeners[type] = fn;
  },
};
/** What the browser does on a link, typed URL, back or forward: change the hash, then fire hashchange. */
async function browserGoes(hash) {
  location.hash = hash;
  await listeners.hashchange();
}

const { currentRoute, matchPath, navigate, parseHash, setLeaveAsk, subscribeRoute, toHash } = await import('../client/app/router.js');
const { registerLeaveGuard } = await import('../client/ui/dirty.js');

test('parseHash: path, query and decoded segments', () => {
  assert.deepEqual(parseHash('#/orders/123?tab=refunds'), { path: '/orders/123', query: { tab: 'refunds' }, hash: '#/orders/123?tab=refunds' });
  assert.deepEqual(parseHash(''), { path: '/', query: {}, hash: '#/' });
  assert.deepEqual(parseHash('#'), { path: '/', query: {}, hash: '#/' });
  assert.equal(parseHash('#/site?route=/om-oss').query.route, '/om-oss');
  assert.equal(parseHash('#/blog/%C3%A6%C3%B8%C3%A5').path, '/blog/æøå');
  assert.equal(parseHash('#/blog/%E0%A4%A').path, '/blog/%E0%A4%A', 'a broken escape is kept as typed');
  assert.deepEqual(parseHash('#/bookings?view=week&date=2026-11-10').query, { view: 'week', date: '2026-11-10' });
});

test('matchPath: parameters, a trailing wildcard and exact segment counts', () => {
  assert.deepEqual(matchPath('/orders/:id', '/orders/7'), { id: '7' });
  assert.equal(matchPath('/orders/:id', '/orders'), null);
  assert.equal(matchPath('/orders/:id', '/orders/7/x'), null);
  assert.deepEqual(matchPath('/marketing/email/templates/*', '/marketing/email/templates'), { '*': '' });
  assert.deepEqual(matchPath('/marketing/email/templates/*', '/marketing/email/templates/a/b'), { '*': 'a/b' });
  assert.equal(matchPath('/marketing/email/templates/*', '/marketing/email'), null);
  assert.deepEqual(matchPath('/home', '/home'), {});
});

test('toHash builds a hash and leaves out empty query values', () => {
  assert.equal(toHash('/site', { route: '/om-oss' }), '#/site?route=%2Fom-oss');
  assert.equal(toHash('orders', { tab: '', page: null }), '#/orders');
  assert.equal(parseHash(toHash('/site', { route: '/om-oss' })).query.route, '/om-oss');
});

test('the route on load is the hash in the address bar (a refreshed deep link stays)', () => {
  assert.equal(currentRoute().path, '/orders/123');
  assert.deepEqual(currentRoute().query, { tab: 'refunds' });
});

test('links, back and forward follow the hash; navigate sets it', async () => {
  navigate('/products');
  assert.equal(location.hash, '#/products');
  await listeners.hashchange();
  assert.equal(currentRoute().path, '/products');
  await browserGoes('#/orders/123?tab=refunds');
  assert.equal(currentRoute().path, '/orders/123', 'back to the previous deep link');
});

test('replace (a redirect) swaps the history entry without asking', async () => {
  const unregister = registerLeaveGuard(() => true);
  let asked = 0;
  setLeaveAsk(async () => {
    asked += 1;
    return false;
  });
  navigate('/home', { replace: true });
  assert.equal(replaced.at(-1), '/admin#/home');
  assert.equal(currentRoute().path, '/home');
  assert.equal(asked, 0);
  unregister();
  setLeaveAsk(null);
});

test('unsaved work: leaving asks first, and a "stay" puts the address back', async () => {
  await browserGoes('#/settings/store');
  const unregister = registerLeaveGuard(() => true);
  const questions = [];
  setLeaveAsk(async () => {
    questions.push(location.hash);
    return false;
  });
  await browserGoes('#/orders');
  assert.equal(questions.length, 1);
  assert.equal(currentRoute().path, '/settings/store', 'stayed');
  assert.equal(replaced.at(-1), '#/settings/store', 'the address bar shows the page again');
  setLeaveAsk(async () => true);
  await browserGoes('#/orders');
  assert.equal(currentRoute().path, '/orders', 'left after confirming');
  unregister();
  setLeaveAsk(null);
  await browserGoes('#/home');
  assert.equal(currentRoute().path, '/home', 'nothing unsaved: no question');
});

test('a host app that moved to /admin#/... without a hashchange: the first listener re-reads the address', async () => {
  await browserGoes('#/home');
  // React Router's <Link> uses pushState: the address changes and no hashchange fires.
  location.hash = '#/settings/payments';
  assert.equal(currentRoute().path, '/home', 'nothing has read the address yet');
  let heard = 0;
  const stop = subscribeRoute(() => {
    heard += 1;
  });
  assert.equal(currentRoute().path, '/settings/payments', 'the shell mounting reads the address');
  assert.equal(heard, 1, 'and its listener hears the change');
  // While the shell listens, another listener does not re-read: a hash change still goes through
  // hashchange and the leave guard.
  location.hash = '#/orders';
  const stopSecond = subscribeRoute(() => {});
  assert.equal(currentRoute().path, '/settings/payments');
  stopSecond();
  stop();
  // Unmounted and mounted again (the host navigated away and back): the address counts again.
  const stopAgain = subscribeRoute(() => {});
  assert.equal(currentRoute().path, '/orders');
  stopAgain();
  await browserGoes('#/home');
});

test('a host app that left the admin\'s page owns the address: its hash changes and late redirects are ignored', async () => {
  await browserGoes('#/home');
  const unregister = registerLeaveGuard(() => true);
  let asked = 0;
  setLeaveAsk(async () => {
    asked += 1;
    return false;
  });
  let heard = 0;
  const stop = subscribeRoute(() => {
    heard += 1;
  });
  // The user presses Back from /admin#/home to the host's '/', and the host unmounts the admin a
  // moment later (a router that renders in a transition): the hashchange reaches a mounted shell.
  location.pathname = '/';
  location.hash = '';
  const before = replaced.length;
  await listeners.hashchange();
  assert.equal(currentRoute().path, '/home', 'the host page is not read as an admin route');
  assert.equal(heard, 0, 'the shell hears nothing');
  assert.equal(asked, 0, 'no leave question on the host page');
  // The shell's redirect for '/' (or any other navigate) must not write '#/home' onto the host page.
  navigate('/home', { replace: true });
  navigate('/orders');
  assert.equal(replaced.length, before, 'no replaceState on the host page');
  assert.equal(location.hash, '', 'the host address keeps no admin hash');
  assert.equal(location.pathname, '/');
  stop();
  unregister();
  setLeaveAsk(null);
  // Back on the admin's page: the next shell mount notes it again and follows the address.
  location.pathname = '/admin';
  location.hash = '#/orders';
  const again = subscribeRoute(() => {});
  assert.equal(currentRoute().path, '/orders');
  await browserGoes('#/products');
  assert.equal(currentRoute().path, '/products');
  navigate('/home', { replace: true });
  assert.equal(replaced.at(-1), '/admin#/home');
  again();
});
