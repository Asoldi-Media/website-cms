import { spliceHtml } from './html-splice.js';

/**
 * Browser runtime for a service-picker wizard.
 *
 * The script is served at /api/cms/wizard-runtime.js and mounts into every
 * [data-cms-slot="form.wizard"][data-cms-wizard]. Controls take seed.theme.classes
 * when those exist, otherwise the class attribute of the page's first button and
 * first field, otherwise a :where() fallback. With no JavaScript the slot keeps
 * its contact link.
 */

/** A contact link for the slot while JavaScript is off. */
export function wizardFallbackHtml({ href = '/kontakt', label = 'Kontakt oss' } = {}) {
    const target = String(href || '/kontakt').replace(/["'<>]/g, '');
    const text = String(label || 'Kontakt oss').replace(/[<>]/g, '');
    return `<a href="${target || '/kontakt'}">${text}</a>`;
}

/** Host markup for one wizard: the slot plus the contact link. */
export function wizardSlotHtml(id, options) {
    return `<div data-cms-slot="form.wizard" data-cms-wizard="${String(id || '').replace(/"/g, '')}">${wizardFallbackHtml(options)}</div>`;
}

/** True when the page has a wizard slot. */
export function pageHasWizardSlot(html) {
    const source = String(html || '');
    return /data-cms-slot\s*=\s*["']form\.wizard["']/i.test(source) && /data-cms-wizard\s*=/i.test(source);
}

/** The script tag, including the marker injectOnce uses. */
export function wizardRuntimeTag() {
    return '<script src="/api/cms/wizard-runtime.js"></script>';
}

/** Put the no-JavaScript contact link into every wizard slot that has no markup of its own. */
export function fillEmptyWizardSlots(html, { href, label } = {}) {
    const fallback = wizardFallbackHtml({ href, label });
    return spliceHtml(html, (sp, index) => {
        for (const el of index.byAttribute('data-cms-slot')) {
            if (el.attribs['data-cms-slot'] !== 'form.wizard' || !('data-cms-wizard' in el.attribs) || el.void) continue;
            if (index.slice(el.innerStart, el.innerEnd).trim() !== '') continue;
            sp.setInner(el, fallback);
        }
    });
}

function isTextField(el) {
    const tag = String(el?.tagName || '').toLowerCase();
    if (tag === 'textarea' || tag === 'select') return true;
    if (tag !== 'input') return false;
    const type = String(el.getAttribute('type') || 'text').toLowerCase();
    return !['hidden', 'submit', 'button', 'reset', 'image'].includes(type);
}

function firstOutside(document, slot, selector, accept) {
    const all = document.querySelectorAll(selector);
    for (const el of all) {
        if (slot && slot.contains(el)) continue;
        if (accept && !accept(el)) continue;
        return el;
    }
    return null;
}

/**
 * Classes for the wizard's controls.
 * Theme classes win. Otherwise the page's first button-like element and first
 * field, outside the slot, lend their class attribute. With neither, `fallback`
 * is true and the runtime injects :where() CSS.
 * @param {Document} document
 * @param {object} [theme]
 * @param {Element} [slot]
 * @returns {{ button: string, input: string, fallback: boolean }}
 */
export function resolveControlClasses(document, theme, slot) {
    const themedButton = String(theme?.classes?.button || '').trim();
    const themedInput = String(theme?.classes?.input || '').trim();
    if (themedButton || themedInput) return { button: themedButton, input: themedInput, fallback: false };
    const buttonEl = firstOutside(document, slot, 'button, [role="button"], input[type="submit"], input[type="button"]');
    const inputEl = firstOutside(document, slot, 'input, textarea, select', isTextField);
    const button = buttonEl?.getAttribute?.('class') || '';
    const input = inputEl?.getAttribute?.('class') || '';
    if (button || input) return { button, input, fallback: false };
    return { button: '', input: '', fallback: true };
}

function injectFallbackStyle(document) {
    if (document.querySelector('style[data-cms-wizard-fallback]')) return;
    const style = document.createElement('style');
    style.setAttribute('data-cms-wizard-fallback', '');
    style.textContent = ':where([data-cms-slot="form.wizard"]) button,:where([data-cms-slot="form.wizard"]) input,:where([data-cms-slot="form.wizard"]) textarea,:where([data-cms-slot="form.wizard"]) select{font:inherit;padding:.4rem .6rem}';
    (document.head || document.documentElement).appendChild(style);
}

function readTheme() {
    const host = typeof globalThis === 'undefined' ? null : globalThis;
    const cms = host && host.__CMS__;
    return cms && cms.theme ? cms.theme : null;
}

/**
 * The next step after one answer, or `final`.
 * @param {object} wizard
 * @param {object} step
 * @param {string} [optionId]
 * @returns {string}
 */
export function nextOf(wizard, step, optionId) {
    const steps = Array.isArray(wizard?.steps) ? wizard.steps : [];
    const index = steps.findIndex((row) => row.id === step?.id);
    const fallback = step?.next || (index + 1 < steps.length ? steps[index + 1].id : 'final');
    if (!step || step.type === 'text' || step.type === 'multi') return fallback;
    const option = (step.options || []).find((row) => row.id === optionId);
    return (option && option.next) || fallback;
}

function applyClass(el, name) {
    if (name) el.setAttribute('class', name);
}

/**
 * Paint every slot of this wizard. `theme` is seed.theme (classes.button / classes.input).
 * A wizard id mounts only the slots that name it. Each slot keeps its own answers.
 * @param {Document} document
 * @param {{ wizard: object, theme?: object, onSubmit?: Function }} options
 * @returns {{ mounted: boolean, classes?: object }}
 */
export function mountWizard(document, { wizard, theme = null, onSubmit = null } = {}) {
    const wanted = wizard && typeof wizard.id === 'string' ? wizard.id : '';
    const all = [...document.querySelectorAll('[data-cms-slot="form.wizard"][data-cms-wizard]')];
    const slots = wanted ? all.filter((slot) => slot.getAttribute('data-cms-wizard') === wanted) : all.slice(0, 1);
    if (!slots.length || !wizard || !Array.isArray(wizard.steps) || !wizard.steps.length) return { mounted: false };
    // Class donors are the page's own controls, never a control inside a wizard slot.
    const outsideSlots = { contains: (el) => all.some((slot) => slot.contains(el)) };
    const classes = resolveControlClasses(document, theme, outsideSlots);
    if (classes.fallback) injectFallbackStyle(document);
    const byId = new Map(wizard.steps.map((step) => [step.id, step]));
    const mountSlot = (slot, index) => {
        // Question controls sit outside a form, so a name would be shared by every wizard on the page.
        const prefix = `wz${index}-`;
        const answers = [];
        let current = wizard.steps[0];
        let finished = false;
        const paint = () => {
            slot.textContent = '';
            const box = document.createElement('fieldset');
            if (!finished) {
                const legend = document.createElement('legend');
                legend.setAttribute('data-cms-wizard-question', '');
                legend.textContent = current.question || '';
                box.appendChild(legend);
                if (current.type === 'text') {
                    const area = document.createElement('textarea');
                    area.id = `${prefix}${current.id}-text`;
                    applyClass(area, classes.input);
                    area.setAttribute('data-cms-wizard-text', '');
                    box.appendChild(area);
                }
                else {
                    for (const option of current.options || []) {
                        const label = document.createElement('label');
                        const input = document.createElement('input');
                        const controlId = `${prefix}${current.id}-${option.id}`;
                        input.type = current.type === 'multi' ? 'checkbox' : 'radio';
                        input.name = `${prefix}${current.type === 'multi' ? option.id : current.id}`;
                        input.id = controlId;
                        input.value = option.id;
                        applyClass(input, classes.input);
                        label.setAttribute('for', controlId);
                        label.appendChild(input);
                        label.appendChild(document.createTextNode(option.label || ''));
                        box.appendChild(label);
                    }
                }
                const button = document.createElement('button');
                button.type = 'button';
                button.textContent = 'OK';
                applyClass(button, classes.button);
                button.addEventListener('click', () => {
                    let optionId = '';
                    let text = '';
                    if (current.type === 'text') text = box.querySelector('textarea')?.value || '';
                    else {
                        const picked = [...box.querySelectorAll('input:checked')].map((el) => el.value);
                        if (picked.length < 1) return;
                        if (current.type === 'single' && picked.length !== 1) return;
                        optionId = picked[0] || '';
                    }
                    const row = current.type === 'text' ? { stepId: current.id, text } : { stepId: current.id, optionIds: current.type === 'multi' ? [...box.querySelectorAll('input:checked')].map((el) => el.value) : [optionId] };
                    answers.push(row);
                    const next = nextOf(wizard, current, optionId);
                    if (next === 'final' || !byId.has(next)) {
                        finished = true;
                        paint();
                        return;
                    }
                    current = byId.get(next);
                    paint();
                });
                box.appendChild(button);
            }
            else {
                const form = document.createElement('form');
                for (const key of wizard.final?.fields || []) {
                    const input = document.createElement(key === 'message' ? 'textarea' : 'input');
                    if (key !== 'message') input.type = key === 'email' ? 'email' : key === 'phone' ? 'tel' : 'text';
                    input.name = key;
                    input.id = `${prefix}field-${key}`;
                    applyClass(input, classes.input);
                    form.appendChild(input);
                }
                const trap = document.createElement('input');
                trap.name = 'hp';
                trap.type = 'text';
                trap.tabIndex = -1;
                trap.setAttribute('autocomplete', 'off');
                trap.setAttribute('aria-hidden', 'true');
                form.appendChild(trap);
                const button = document.createElement('button');
                button.type = 'submit';
                button.textContent = wizard.final?.submitText || 'OK';
                applyClass(button, classes.button);
                form.appendChild(button);
                const status = document.createElement('p');
                status.setAttribute('data-cms-wizard-status', '');
                status.setAttribute('role', 'alert');
                form.appendChild(status);
                form.addEventListener('submit', (event) => {
                    event.preventDefault();
                    const fields = {};
                    for (const key of wizard.final?.fields || []) fields[key] = form.querySelector(`[name="${key}"]`)?.value || '';
                    const payload = { answers, fields, hp: form.querySelector('[name="hp"]')?.value || '' };
                    if (onSubmit) onSubmit(payload);
                    else {
                        const id = slot.getAttribute('data-cms-wizard');
                        const note = form.querySelector('[data-cms-wizard-status]');
                        const send = form.querySelector('button[type="submit"]');
                        if (send.disabled) return;
                        send.disabled = true;
                        note.textContent = '';
                        fetch(`/api/cms/wizards/${encodeURIComponent(id)}/submit`, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(payload), credentials: 'same-origin' })
                            .then((response) => {
                                if (response.ok) {
                                    slot.textContent = '';
                                    const done = document.createElement('p');
                                    done.setAttribute('data-cms-wizard-done', '');
                                    done.setAttribute('role', 'status');
                                    done.textContent = wizard.final?.successText || 'Takk! Vi tar kontakt.';
                                    slot.appendChild(done);
                                    return;
                                }
                                send.disabled = false;
                                note.textContent = response.status === 429
                                    ? (wizard.final?.limitText || 'For mange forsøk. Prøv igjen senere.')
                                    : (wizard.final?.errorText || 'Kunne ikke sende. Sjekk feltene og prøv igjen.');
                            })
                            .catch(() => {
                                send.disabled = false;
                                note.textContent = wizard.final?.errorText || 'Kunne ikke sende. Sjekk feltene og prøv igjen.';
                            });
                    }
                });
                box.appendChild(form);
            }
            slot.appendChild(box);
        };
        paint();
    };
    for (const slot of slots) mountSlot(slot, all.indexOf(slot));
    return { mounted: true, classes };
}

/**
 * Fetch each distinct wizard id once and mount every slot that names it.
 * A missing or failed wizard leaves that slot's contact link in place.
 * @param {Document} document
 * @param {Function} [fetchImpl]
 * @returns {Promise<void>}
 */
export function bootWizards(document, fetchImpl) {
    const load = typeof fetchImpl === 'function' ? fetchImpl : fetch;
    const seen = new Set();
    const ids = [];
    for (const slot of document.querySelectorAll('[data-cms-slot="form.wizard"][data-cms-wizard]')) {
        const id = slot.getAttribute('data-cms-wizard') || '';
        if (!id || seen.has(id)) continue;
        seen.add(id);
        ids.push(id);
    }
    return Promise.all(ids.map((id) => load(`/api/cms/wizards/${encodeURIComponent(id)}`, { credentials: 'same-origin' })
        .then((response) => (response && response.ok ? response.json() : null))
        .then((row) => {
            if (row && Array.isArray(row.steps) && row.steps.length) mountWizard(document, { wizard: row, theme: readTheme() });
        })
        .catch(() => {})));
}

/** The browser script. The same functions the tests call are inlined into it. */
export function wizardRuntimeScript() {
    const body = [isTextField, firstOutside, resolveControlClasses, injectFallbackStyle, readTheme, nextOf, applyClass, mountWizard, bootWizards].map((fn) => fn.toString()).join('\n');
    return `(() => {\n${body}\nbootWizards(document);\n})();\n`;
}
