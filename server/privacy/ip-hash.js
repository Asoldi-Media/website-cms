/**
 * Salted hashes of IP addresses and other identifiers that must not be stored in clear.
 * The salt is 32 random bytes in {dataPath}/cms/private/secrets/pii-salt (mode 0600), made once.
 * ipHash(ip) = 'h:' + the first 32 hex characters of HMAC-SHA256(salt, ip). The same address on
 * the same site always gives the same hash; another site's hash never matches.
 */
import { createHmac, randomBytes } from 'crypto';
import { existsSync, mkdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { cmsSecretsDir, writeFileOnce } from '../secret.js';

export const PII_SALT_FILE = 'pii-salt';
const SALT_RE = /^[A-Za-z0-9_-]{43}$/;

/** {dataPath}/cms/private/secrets/pii-salt */
export function piiSaltPath(dataPath) {
    return join(cmsSecretsDir(dataPath), PII_SALT_FILE);
}

function readSalt(file) {
    try {
        const text = readFileSync(file, 'utf8').trim();
        return SALT_RE.test(text) ? text : '';
    }
    catch {
        return '';
    }
}

/** The salt, made on first use (concurrent first uses agree on one value). */
export function readOrCreatePiiSalt(dataPath) {
    if (!dataPath)
        throw new Error('The personal-data salt needs a dataPath.');
    mkdirSync(cmsSecretsDir(dataPath), { recursive: true, mode: 0o700 });
    const file = piiSaltPath(dataPath);
    for (let attempt = 0; attempt < 3; attempt += 1) {
        const existing = existsSync(file) ? readSalt(file) : '';
        if (existing)
            return existing;
        if (!existsSync(file))
            writeFileOnce(file, `${randomBytes(32).toString('base64url')}\n`);
        else
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
    const salt = readSalt(file);
    if (!salt)
        throw new Error('The personal-data salt file is damaged.');
    return salt;
}

/** A hasher bound to one site: { ipHash(ip) }. */
export function createPiiHasher({ dataPath }) {
    let salt = '';
    return {
        ipHash(ip) {
            const value = String(ip ?? '').trim();
            if (!value)
                return '';
            if (!salt)
                salt = readOrCreatePiiSalt(dataPath);
            return `h:${createHmac('sha256', salt).update(value).digest('hex').slice(0, 32)}`;
        },
    };
}
