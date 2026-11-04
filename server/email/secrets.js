/**
 * The email engine's own secret: 32 random bytes in {dataPath}/cms/private/secrets/email-secret
 * (mode 0600), made once with an exclusive create so concurrent first starts agree on one value.
 * deriveKey(purpose) gives a separate key per use (HKDF-SHA256, info `asoldi-email:<purpose>`):
 * click tokens, the attribution cookie and the like. It is independent of the admin sign-in secret,
 * so a new admin secret never breaks links in mail that was already sent. It never leaves the
 * server and is never sent to the hub.
 */
import { hkdfSync, randomBytes } from 'crypto';
import { existsSync, mkdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { cmsSecretsDir, writeFileOnce } from '../secret.js';

export const EMAIL_SECRET_FILE = 'email-secret';
const SECRET_RE = /^[A-Za-z0-9_-]{43}$/;

/** {dataPath}/cms/private/secrets/email-secret */
export function emailSecretPath(dataPath) {
    return join(cmsSecretsDir(dataPath), EMAIL_SECRET_FILE);
}

function readSecret(file) {
    try {
        const text = readFileSync(file, 'utf8').trim();
        return SECRET_RE.test(text) ? text : '';
    }
    catch {
        return '';
    }
}

/** The 32-byte secret as a Buffer, made on first use. */
export function readOrCreateEmailSecret(dataPath) {
    if (!dataPath)
        throw new Error('The email secret needs a dataPath.');
    const file = emailSecretPath(dataPath);
    mkdirSync(cmsSecretsDir(dataPath), { recursive: true, mode: 0o700 });
    for (let attempt = 0; attempt < 3; attempt += 1) {
        const existing = existsSync(file) ? readSecret(file) : '';
        if (existing)
            return Buffer.from(existing, 'base64url');
        if (!existsSync(file) && writeFileOnce(file, `${randomBytes(32).toString('base64url')}\n`))
            continue;
        // Another process is writing it, or it is damaged: read it again shortly.
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
    const value = readSecret(file);
    if (!value)
        throw new Error('The email secret file is damaged; move it aside to make a new one (links in mail already sent stop working).');
    return Buffer.from(value, 'base64url');
}

/** A 32-byte key for one purpose, derived from the site's email secret. */
export function deriveKey(dataPath, purpose) {
    const name = String(purpose || '').trim();
    if (!/^[a-z0-9.-]{1,40}$/.test(name))
        throw new Error('deriveKey: purpose must be a short lower-case name.');
    return Buffer.from(hkdfSync('sha256', readOrCreateEmailSecret(dataPath), Buffer.alloc(0), `asoldi-email:${name}`, 32));
}

/** Secrets bound to one data folder: { deriveKey(purpose) }. */
export function createEmailSecrets({ dataPath }) {
    return { deriveKey: (purpose) => deriveKey(dataPath, purpose) };
}
