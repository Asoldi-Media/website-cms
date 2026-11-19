// One CMS process for test/email-key-lock.test.js: presses "Koble til e-post på nytt" (an owner
// provisioning run) `rounds` times on a shared data folder against the fake hub, with short random
// pauses, and prints the answer codes it got as JSON.
import { createEmailKey } from '../server/email/key.js';

const [dataPath, hubUrl, siteKey, t0, rounds] = process.argv.slice(2);
const key = createEmailKey({ dataPath, hubUrl, siteKey, clock: () => Number(t0), log: { warn() {}, log() {} } });
const codes = {};
for (let i = 0; i < Number(rounds); i += 1) {
  const result = await key.provision({ source: 'owner' });
  codes[result.code] = (codes[result.code] || 0) + 1;
  await new Promise((resolve) => setTimeout(resolve, Math.floor(Math.random() * 15)));
}
process.stdout.write(JSON.stringify({ pid: process.pid, codes }));
