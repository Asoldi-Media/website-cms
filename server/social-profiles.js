/**
 * Social profile links: six https addresses stored in the `social` section of site-settings.json.
 *
 * The settings spec already seeds that section (settings-spec.js). An owner save stamps `social`
 * in the edit map, so a later spec leaves the saved addresses alone. Empty text clears one network.
 * A value that is not an https address on that network is rejected; it is never rewritten.
 * read() leaves such a stored value blank. A save that omits a network keeps the stored text.
 *
 * `social.link` is filled here. The contract registry already reserves the name, so it stays out of
 * the live slot list until that release (the same way review slots are filled early).
 */
import { sectionHash } from './settings-spec.js';
import { publicConfig } from './public-config.js';
import { indexHtml, Splicer } from './html-splice.js';

export const SOCIAL_NETWORKS = Object.freeze(['facebook', 'instagram', 'linkedin', 'tiktok', 'youtube', 'x']);
export const SOCIAL_LINK_SLOT = 'social.link';

const HOSTS = Object.freeze({
    facebook: ['facebook.com', 'fb.com', 'fb.me'],
    instagram: ['instagram.com'],
    linkedin: ['linkedin.com'],
    tiktok: ['tiktok.com'],
    youtube: ['youtube.com', 'youtu.be'],
    x: ['x.com', 'twitter.com'],
});
const MAX_URL = 300;

function hasControl(value) {
    for (let i = 0; i < value.length; i += 1) {
        const code = value.charCodeAt(i);
        if (code <= 31 || code === 127)
            return true;
    }
    return false;
}

const plain = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

function hostOk(hostname, roots) {
    const host = String(hostname || '').toLowerCase().replace(/\.$/, '');
    return roots.some((root) => {
        if (host !== root && !host.endsWith(`.${root}`))
            return false;
        // l.<root> and lm.<root> are redirectors (l.facebook.com, lm.facebook.com, and the same on every root).
        const prefix = host === root ? '' : host.slice(0, -(root.length + 1));
        const label = prefix.split('.').pop();
        return label !== 'l' && label !== 'lm';
    });
}

/** The trimmed https address, or '' when it is empty or not allowed for `net`. */
export function profileUrl(net, value) {
    if (!Object.hasOwn(HOSTS, net) || typeof value !== 'string')
        return '';
    if (value.length > MAX_URL || hasControl(value) || value.includes('\\'))
        return '';
    const trimmed = value.trim();
    // Node's URL parser accepts https:/host and https:/\host and stores them as written.
    // A browser treats those as relative links, so the raw text has to start with https://.
    if (!trimmed || !/^https:\/\//i.test(trimmed))
        return '';
    let parsed;
    try {
        parsed = new URL(trimmed);
    }
    catch {
        return '';
    }
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.port)
        return '';
    if (!hostOk(parsed.hostname, HOSTS[net]))
        return '';
    return trimmed;
}

/** All six networks. '' where nothing is stored or the stored text cannot be published. */
export function socialForm(raw) {
    const input = plain(raw) ? raw : {};
    const out = {};
    for (const net of SOCIAL_NETWORKS)
        out[net] = profileUrl(net, Object.hasOwn(input, net) ? input[net] : '');
    return out;
}

/** Only addresses that pass the host rules. Extra keys are dropped. */
export function publishedSocial(raw) {
    const form = socialForm(raw);
    const out = {};
    for (const net of SOCIAL_NETWORKS) {
        if (form[net])
            out[net] = form[net];
    }
    return out;
}

/**
 * Check a save. `{ ok: true, values }` holds only the networks the body sent (`''` clears one).
 * `{ ok: false, errors: { network: 'url'|'text' } }` rejects the body; nothing is rewritten.
 */
export function validateSocial(input) {
    if (!plain(input))
        return { ok: false, errors: { social: 'text' } };
    const errors = {};
    const values = {};
    for (const net of SOCIAL_NETWORKS) {
        if (!Object.hasOwn(input, net))
            continue;
        const raw = input[net];
        if (typeof raw !== 'string') {
            errors[net] = 'text';
            continue;
        }
        if (!raw.trim()) {
            if (hasControl(raw) || raw.length > MAX_URL)
                errors[net] = 'url';
            else
                values[net] = '';
            continue;
        }
        const url = profileUrl(net, raw);
        if (!url)
            errors[net] = 'url';
        else
            values[net] = url;
    }
    return Object.keys(errors).length ? { ok: false, errors } : { ok: true, values };
}

/**
 * Store for the social section. `siteSettings` is createSiteSettings(); `settingsSpec` gives
 * stampEdited and locked. read() is the form (every network, blanks included). A stored value
 * that fails the host rules is blank here. published() is the map a page and the public profile may show.
 */
export function createSocialSettings({ siteSettings, settingsSpec, clock = () => Date.now() }) {
    const read = () => {
        const values = socialForm(siteSettings.read().social);
        return { values, rev: sectionHash(values) };
    };
    const published = () => publishedSocial(siteSettings.read().social);

    function write(input, expectedRev) {
        const checked = validateSocial(input);
        if (!checked.ok)
            return { status: 400, body: { message: 'Invalid settings', errors: checked.errors } };
        return settingsSpec.locked(() => {
            const current = read();
            if (expectedRev !== undefined && String(expectedRev) !== current.rev)
                return { status: 409, body: { message: 'The settings changed since you opened the page.', ...current } };
            // The form blanks a value it cannot publish, so an omitted network keeps the stored text.
            const rawSocial = siteSettings.read().social;
            const previous = plain(rawSocial) ? rawSocial : {};
            const stored = {};
            for (const net of SOCIAL_NETWORKS) {
                if (Object.hasOwn(checked.values, net)) {
                    if (checked.values[net])
                        stored[net] = checked.values[net];
                }
                else if (Object.hasOwn(previous, net) && typeof previous[net] === 'string' && previous[net])
                    stored[net] = previous[net];
            }
            siteSettings.write('social', stored, new Date(clock()).toISOString());
            settingsSpec.stampEdited('social');
            const values = socialForm(stored);
            return { status: 200, body: { values, rev: sectionHash(values) } };
        });
    }

    return { read, write, published };
}

/**
 * Public profile. `name` comes from the public-config allowlist. Contact is only the general
 * settings e-mail and phone. Social is only saved profile addresses. Nothing else is copied.
 */
export function siteProfile({ config, contact, social } = {}) {
    const name = publicConfig(config).name;
    const email = typeof contact?.email === 'string' ? contact.email.trim() : '';
    const phone = typeof contact?.phone === 'string' ? contact.phone.trim() : '';
    const out = {
        name: typeof name === 'string' ? name : '',
        contact: {},
        social: publishedSocial(social),
    };
    if (email)
        out.contact.email = email;
    if (phone)
        out.contact.phone = phone;
    return out;
}

const SLOT = 'data-cms-slot';
const SOCIAL_ATTR = 'data-cms-social';
const MISSING = 'data-cms-missing';

/**
 * Fill `[data-cms-slot="social.link"][data-cms-social="<net>"]`. A saved address becomes `href`
 * with `rel="noopener noreferrer"`; `target` is left as the template wrote it. An empty network
 * is hidden the same way other fillers hide an empty slot.
 */
export function fillSocialSlots(html, profiles) {
    const source = String(html ?? '');
    if (!source.includes(SOCIAL_LINK_SLOT))
        return source;
    const links = publishedSocial(profiles);
    const index = indexHtml(source);
    const sp = new Splicer(index);
    for (const el of index.elements) {
        if (el.attribs[SLOT] !== SOCIAL_LINK_SLOT)
            continue;
        const net = String(el.attribs[SOCIAL_ATTR] || '').trim().toLowerCase();
        const url = Object.hasOwn(links, net) && typeof links[net] === 'string' ? links[net] : '';
        if (!url) {
            if (el.attribs[MISSING] === 'keep')
                continue;
            if (!('hidden' in el.attribs))
                sp.setAttr(el, 'hidden', true);
            if (!el.void)
                sp.setInner(el, '');
            continue;
        }
        sp.setAttr(el, 'href', url);
        sp.setAttr(el, 'rel', 'noopener noreferrer');
        if ('hidden' in el.attribs)
            sp.setAttr(el, 'hidden', null);
    }
    return sp.edits.length ? sp.apply() : source;
}
