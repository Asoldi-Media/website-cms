/**
 * Service-picker wizards.
 *
 * The stored shape is canonical: steps of single, multi or text, then a final
 * contact step. A brief field-list is normalised on read (server/cms-spec-schema.js).
 * The public wizard omits final.destination. A submission walks the next graph,
 * refuses a filled honeypot and a path the graph cannot produce, and is stored
 * in the inbox or a list. forms.wizard is off until the site switches it on.
 */
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { writeJsonAtomic } from './atomic-write.js';
import { normalizeWizard } from './cms-spec-schema.js';
import { siteSettingsPath } from './settings-spec.js';
import { clientIp, createRateLimiter } from './shop/storefront.js';
import { wizardRuntimeScript } from './wizard-runtime.js';

const ID_RE = /^[a-z0-9][a-z0-9_-]{0,59}$/;
const STEP_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const TAG_RE = /^[a-z0-9-]{1,40}$/;
const CONTACT = ['name', 'email', 'phone', 'message'];
const TYPES = new Set(['single', 'multi', 'text']);
const EMAIL_RE = /^[^\s@<>"']{1,64}@[^\s@<>"']{1,190}\.[A-Za-z]{2,24}$/;
const PHONE_RE = /^[+0-9()\s./-]{5,40}$/;
const FIELD_MAX = { name: 120, email: 254, phone: 40, message: 4000 };

/**
 * The contact fields of a submission: only keys in `final.fields`, each cut to its length
 * limit by refusal (too long is invalid, not truncated). An email or phone is required when
 * the wizard asks for one, and any that is given must be well formed.
 * @param {object} wizard
 * @param {object} raw
 * @returns {{ ok: true, contact: object } | { ok: false }}
 */
export function checkContactFields(wizard, raw) {
    const allowed = Array.isArray(wizard?.final?.fields) ? wizard.final.fields.filter((key) => CONTACT.includes(key)) : [];
    const values = {};
    for (const key of allowed) {
        const value = raw[key];
        if (value === undefined || value === null || value === '') {
            values[key] = '';
            continue;
        }
        if (typeof value !== 'string') return { ok: false };
        const text = value.trim();
        if (text.length > FIELD_MAX[key]) return { ok: false };
        if (key === 'email' && text && !EMAIL_RE.test(text)) return { ok: false };
        if (key === 'phone' && text && !PHONE_RE.test(text)) return { ok: false };
        values[key] = text;
    }
    const wantsContact = allowed.includes('email') || allowed.includes('phone');
    if (wantsContact && !values.email && !values.phone) return { ok: false };
    return { ok: true, contact: { name: values.name || '', email: values.email || '', sms: values.phone || '', message: values.message || '' } };
}

function readJson(file, fallback) {
    try {
        return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : fallback;
    }
    catch {
        return fallback;
    }
}

/** {dataPath}/cms/wizards.json */
export function wizardsPath(dataPath) {
    return join(String(dataPath || ''), 'cms', 'wizards.json');
}

function add(list, code) {
    if (!list.includes(code)) list.push(code);
}

function implicitNext(steps, index) {
    return index + 1 < steps.length ? steps[index + 1].id : 'final';
}

function edgesOf(steps) {
    const edges = new Map();
    steps.forEach((step, index) => {
        const fallback = step.next || implicitNext(steps, index);
        if (step.type === 'single')
            edges.set(step.id, (step.options || []).map((option) => option.next || fallback));
        else
            edges.set(step.id, [fallback]);
    });
    return edges;
}

/**
 * Codes for a wizard. `wizard-unreachable-step` is a warning and does not fail
 * the wizard. Every other code is an error. A fixture may name one code; more
 * than one may be reported.
 * @param {object} input
 * @returns {{ ok: boolean, errors: string[], warnings: string[], wizard: object }}
 */
export function validateWizard(input) {
    const wizard = normalizeWizard(input);
    const errors = [];
    const warnings = [];
    if (!ID_RE.test(String(wizard?.id || '')) || wizard.id === 'final') add(errors, 'wizard-bad-id');
    const title = String(wizard?.title ?? '');
    if (!title || title.length > 120) add(errors, 'wizard-bad-id');
    const steps = Array.isArray(wizard?.steps) ? wizard.steps : [];
    if (steps.length < 1 || steps.length > 30) add(errors, 'wizard-bad-id');
    const seen = new Set();
    for (const step of steps) {
        const id = String(step?.id || '');
        if (!STEP_RE.test(id) || id === 'final') add(errors, 'wizard-bad-id');
        if (seen.has(id)) add(errors, 'wizard-duplicate-step');
        seen.add(id);
        if (!TYPES.has(step?.type)) add(errors, 'wizard-bad-id');
        const question = String(step?.question ?? '');
        if (!question || question.length > 200) add(errors, 'wizard-bad-id');
        if (step?.type === 'text') continue;
        const options = Array.isArray(step?.options) ? step.options : [];
        if (options.length < 1 || options.length > 20) add(errors, 'wizard-bad-id');
        const optionIds = new Set();
        for (const option of options) {
            const optionId = String(option?.id || '');
            if (!STEP_RE.test(optionId) || optionId === 'final' || optionIds.has(optionId)) add(errors, 'wizard-bad-id');
            optionIds.add(optionId);
            const label = String(option?.label ?? '');
            if (!label || label.length > 80) add(errors, 'wizard-bad-id');
            if (option?.tag !== undefined && !TAG_RE.test(String(option.tag))) add(errors, 'wizard-bad-id');
            if (option?.next !== undefined && option.next !== 'final' && !STEP_RE.test(String(option.next))) add(errors, 'wizard-unknown-next');
        }
    }
    const fields = Array.isArray(wizard?.final?.fields) ? wizard.final.fields : [];
    if (!fields.length || fields.some((key, index) => !CONTACT.includes(key) || fields.indexOf(key) !== index))
        add(errors, 'wizard-bad-id');
    if (!fields.includes('email') && !fields.includes('phone')) add(errors, 'wizard-no-contact-field');
    const destination = wizard?.final?.destination;
    const submitText = String(wizard?.final?.submitText ?? '');
    if (!destination || (destination.type !== 'inbox' && destination.type !== 'list') || submitText.length > 40)
        add(errors, 'wizard-bad-id');
    if (destination?.type === 'list' && !String(destination.listId || '').trim()) add(errors, 'wizard-bad-id');
    const known = new Set(steps.map((step) => step.id));
    const edges = edgesOf(steps);
    const color = new Map();
    const walk = (id) => {
        if (!id || id === 'final') return;
        if (!known.has(id)) {
            add(errors, 'wizard-unknown-next');
            return;
        }
        if (color.get(id) === 1) {
            add(errors, 'wizard-cycle');
            return;
        }
        if (color.get(id) === 2) return;
        color.set(id, 1);
        for (const next of edges.get(id) || []) walk(next);
        color.set(id, 2);
    };
    if (steps.length) walk(steps[0].id);
    const reached = new Set(color.keys());
    for (const step of steps) if (!color.has(step.id)) walk(step.id);
    for (const step of steps) if (!reached.has(step.id)) add(warnings, 'wizard-unreachable-step');
    return { ok: errors.length === 0, errors, warnings, wizard };
}

/**
 * The next step id for one answer, or `final`.
 * @param {object} wizard
 * @param {object} step
 * @param {string} [optionId]
 * @returns {string}
 */
export function nextStepId(wizard, step, optionId) {
    const steps = Array.isArray(wizard?.steps) ? wizard.steps : [];
    const index = steps.findIndex((row) => row.id === step?.id);
    const fallback = step?.next || implicitNext(steps, Math.max(0, index));
    if (!step || step.type === 'text' || step.type === 'multi') return fallback;
    const option = (step.options || []).find((row) => row.id === optionId);
    return option?.next || fallback;
}

/**
 * Walk answers from the first step. A step the graph does not offer is `bad-path`.
 * @param {object} wizard
 * @param {Array<object>} answers
 * @returns {{ ok: true, summary: object[] } | { ok: false, code: string }}
 */
export function walkWizardPath(wizard, answers) {
    const steps = Array.isArray(wizard?.steps) ? wizard.steps : [];
    const byId = new Map(steps.map((step) => [step.id, step]));
    let current = steps[0] || null;
    const summary = [];
    const rows = Array.isArray(answers) ? answers : [];
    for (const answer of rows) {
        if (!current || String(answer?.stepId || '') !== current.id) return { ok: false, code: 'bad-path' };
        let value;
        const tags = [];
        let optionId = '';
        if (current.type === 'text') {
            value = String(answer?.text ?? '');
            if (value.length > 1000) return { ok: false, code: 'bad-path' };
        }
        else {
            const ids = Array.isArray(answer?.optionIds) ? answer.optionIds.map(String) : [];
            const options = current.options || [];
            if (new Set(ids).size !== ids.length) return { ok: false, code: 'bad-path' };
            if (current.type === 'single' && ids.length !== 1) return { ok: false, code: 'bad-path' };
            if (!ids.length || ids.some((id) => !options.some((option) => option.id === id))) return { ok: false, code: 'bad-path' };
            const chosen = options.filter((option) => ids.includes(option.id));
            value = chosen.map((option) => option.label).join(', ');
            for (const option of chosen) if (option.tag) tags.push(option.tag);
            optionId = ids[0];
        }
        summary.push({ step: current.id, question: current.question, value, tags });
        const next = nextStepId(wizard, current, optionId);
        if (next === 'final') {
            current = null;
            continue;
        }
        current = byId.get(next) || null;
        if (!current) return { ok: false, code: 'bad-path' };
    }
    if (current) return { ok: false, code: 'bad-path' };
    return { ok: true, summary };
}

/** The public wizard: the canonical shape without `final.destination`. */
export function publicWizard(input) {
    const wizard = normalizeWizard(input);
    if (!wizard?.final || typeof wizard.final !== 'object') return wizard;
    const final = { ...wizard.final };
    delete final.destination;
    return { ...wizard, final };
}

/**
 * Read, validate and submit wizards for one site.
 * @param {object} options
 * @returns {object}
 */
export function createWizards({ dataPath, store, events, enabled = async () => false } = {}) {
    const file = wizardsPath(dataPath);
    const limited = createRateLimiter({ max: 5, windowMs: 15 * 60 * 1000 });

    function readRaw() {
        const saved = readJson(file, null);
        if (Array.isArray(saved)) return saved;
        const seeded = readJson(siteSettingsPath(dataPath), null);
        return Array.isArray(seeded?.sections?.wizards) ? seeded.sections.wizards : [];
    }

    function find(id) {
        return readRaw().find((row) => row && row.id === id) || null;
    }

    async function gate() {
        if (await enabled()) return null;
        return { status: 404, body: { code: 'disabled' } };
    }

    async function getPublic(id) {
        const blocked = await gate();
        if (blocked) return blocked;
        const row = find(id);
        if (!row) return { status: 404, body: { code: 'not-found' } };
        return { status: 200, body: publicWizard(row) };
    }

    async function submit(id, body, ip) {
        const blocked = await gate();
        if (blocked) return blocked;
        const row = find(id);
        if (!row) return { status: 404, body: { code: 'not-found' } };
        if (limited(String(ip || ''))) return { status: 429, body: { ok: false, code: 'rate-limit' } };
        if (String(body?.hp ?? '').trim()) return { status: 400, body: { ok: false, code: 'rejected' } };
        const wizard = normalizeWizard(row);
        const walked = walkWizardPath(wizard, body?.answers);
        if (!walked.ok) return { status: 400, body: { ok: false, code: walked.code } };
        const fields = body?.fields && typeof body.fields === 'object' && !Array.isArray(body.fields) ? body.fields : {};
        const checkedFields = checkContactFields(wizard, fields);
        if (!checkedFields.ok) return { status: 400, body: { ok: false, code: 'invalid' } };
        const destination = wizard.final?.destination || { type: 'inbox', listId: '' };
        const contact = checkedFields.contact;
        let stored;
        if (destination.type === 'list' && contact.email.trim()) {
            const result = store.upsertLead({
                ...contact,
                listId: String(destination.listId || ''),
                source: wizard.title || wizard.id,
                formId: wizard.id,
                extra: { answers: walked.summary },
            });
            if (!result.ok) return { status: 400, body: { ok: false, code: 'invalid' } };
            stored = { kind: 'lead', id: result.lead.id };
            if (result.created)
                events?.emit('lead.created', { lead: { id: result.lead.id, email: result.lead.email, listId: result.lead.listId }, form: { id: wizard.id, purpose: 'contact', destination: 'list' } });
        }
        else {
            const result = store.createSubmission({
                formId: wizard.id,
                formLabel: wizard.title || '',
                purpose: 'contact',
                ...contact,
                extra: { answers: walked.summary },
            });
            if (!result.ok) return { status: 400, body: { ok: false, code: 'invalid' } };
            stored = { kind: 'submission', id: result.submission.id };
        }
        events?.emit('form.submitted', { formId: wizard.id, purpose: 'contact', destination: destination.type === 'list' && stored.kind === 'lead' ? 'list' : 'inbox', kind: stored.kind, id: stored.id });
        return { status: 200, body: { ok: true, id: stored.id } };
    }

    async function list() {
        const blocked = await gate();
        if (blocked) return blocked;
        return { status: 200, body: { wizards: readRaw().map((row) => normalizeWizard(row)) } };
    }

    async function save(id, body) {
        const blocked = await gate();
        if (blocked) return blocked;
        const checked = validateWizard({ ...(body && typeof body === 'object' ? body : {}), id });
        if (!checked.ok) return { status: 400, body: { ok: false, codes: checked.errors } };
        const rows = readRaw().filter((row) => row?.id !== id);
        rows.push(checked.wizard);
        writeJsonAtomic(file, rows);
        return { status: 200, body: { ok: true, wizard: checked.wizard } };
    }

    async function script() {
        const blocked = await gate();
        if (blocked) return blocked;
        return { status: 200, body: wizardRuntimeScript() };
    }

    return { getPublic, submit, list, save, script, readRaw };
}

/**
 * Public and admin wizard routes.
 * @param {import('express').Router} router
 * @param {ReturnType<typeof createWizards>} service
 * @param {{ adminAuth: Function }} deps
 */
export function mountWizardRoutes(router, service, { adminAuth } = {}) {
    router.get('/wizard-runtime.js', async (_req, res) => {
        const result = await service.script();
        if (result.status !== 200) {
            res.status(result.status).json(result.body);
            return;
        }
        res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
        res.setHeader('Cache-Control', 'public, max-age=300');
        res.send(result.body);
    });
    router.get('/admin/wizards', adminAuth, async (_req, res) => {
        const result = await service.list();
        res.status(result.status).json(result.body);
    });
    router.put('/admin/wizards/:id', adminAuth, async (req, res) => {
        const result = await service.save(req.params.id, req.body);
        res.status(result.status).json(result.body);
    });
    router.get('/wizards/:id', async (req, res) => {
        const result = await service.getPublic(req.params.id);
        res.status(result.status).json(result.body);
    });
    router.post('/wizards/:id/submit', async (req, res) => {
        const result = await service.submit(req.params.id, req.body, clientIp(req));
        res.status(result.status).json(result.body);
    });
}
