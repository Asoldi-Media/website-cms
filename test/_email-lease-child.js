// One CMS process for test/email-lease.test.js: ticks the email engine of a shared data folder once
// per simulated minute and prints a summary of its ticks as JSON.
import { createEmailEngine } from '../server/email/index.js';

const [dataPath, hubUrl, siteKey, t0, minutes] = process.argv.slice(2);
const T0 = Number(t0);
let now = T0;
const raw = {
  name: 'Butikk',
  features: { ecommerce: true, emailMarketing: true },
  email: { api: 1, enabled: true, provisioned: true, kinds: ['cart-recovery', 'test'], campaigns: { allowed: false, reason: 'free_plan' }, sender: { mode: 'asoldi', fromName: 'Butikk', fromAddress: 'kunder@asoldi.com' }, suspended: false, paused: false },
};
const listeners = [];
let last = null;
const hubConfig = {
  linked: true,
  onChange: (fn) => listeners.push(fn),
  async get() {
    const config = { ...raw };
    for (const fn of listeners) await fn({ config, raw, source: 'hub' });
    last = config;
    return config;
  },
  answered: (config) => config === last,
};

const engine = createEmailEngine({ dataPath, hubUrl, siteKey, hubConfig, clock: () => now, log: { warn() {}, log() {} } });
engine.registerRenderer('cart-recovery', {
  render: (row) => ({ payload: { to: { email: row.email }, subject: 'Du glemte noe', html: '<p>Hei <a href="{{unsubscribeUrl}}">x</a></p>', text: 'Hei {{unsubscribeUrl}}' } }),
});

const summary = { pid: process.pid, ran: 0, busy: 0, other: {}, sent: 0 };
for (let m = 0; m < Number(minutes); m += 1) {
  now = T0 + m * 60_000;
  const result = await engine.tick({ now });
  if (result.ran) {
    summary.ran += 1;
    summary.sent += result.sent || 0;
  } else if (result.reason === 'busy') {
    summary.busy += 1;
  } else {
    summary.other[result.reason] = (summary.other[result.reason] || 0) + 1;
  }
}
process.stdout.write(JSON.stringify(summary));
