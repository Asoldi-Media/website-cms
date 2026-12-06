/** Wizard builder: step list, option branching and a preview. Shown in the forms area. */
import { useEffect, useState } from 'react';
import { api } from '../../api.js';
import { t } from '../../i18n/index.js';

function blank() {
  return {
    id: 'wizard',
    title: '',
    steps: [{ id: 's1', question: '', type: 'single', options: [{ id: 'o1', label: '', next: 'final' }] }],
    final: { fields: ['name', 'email', 'phone', 'message'], destination: { type: 'inbox', listId: '' }, submitText: 'Send' },
  };
}

function targets(wizard, stepId) {
  return [...wizard.steps.map((step) => step.id).filter((id) => id !== stepId), 'final'];
}

/** Editor for the site's wizards. Renders nothing while the feature is off. */
export function WizardBuilder({ enabled = false }) {
  const [wizards, setWizards] = useState([]);
  const [current, setCurrent] = useState(null);
  const [notice, setNotice] = useState('');
  useEffect(() => {
    if (!enabled) return undefined;
    let gone = false;
    api.get('/admin/wizards', { quiet: true }).then((data) => {
      if (gone) return;
      const rows = Array.isArray(data?.wizards) ? data.wizards : [];
      setWizards(rows);
      setCurrent(rows[0] ? JSON.parse(JSON.stringify(rows[0])) : blank());
    }).catch(() => { if (!gone) setCurrent(blank()); });
    return () => { gone = true; };
  }, [enabled]);
  if (!enabled || !current) return null;
  const updateStep = (index, patch) => {
    const steps = current.steps.map((step, i) => (i === index ? { ...step, ...patch } : step));
    setCurrent({ ...current, steps });
  };
  async function save(event) {
    event.preventDefault();
    try {
      const result = await api.put(`/admin/wizards/${encodeURIComponent(current.id)}`, current, { quiet: true });
      setNotice(t('wizard.saved'));
      if (result?.wizard) setCurrent(result.wizard);
    }
    catch (error) {
      const codes = Array.isArray(error?.body?.codes) ? error.body.codes.join(', ') : '';
      setNotice(codes ? `${t('wizard.error')} ${codes}` : t('wizard.error'));
    }
  }
  return (
    <form onSubmit={save} className="mt-8 space-y-4">
      <h2 className="text-base font-medium text-neutral-900">{t('wizard.heading')}</h2>
      {wizards.length === 0 ? <p>{t('wizard.empty')}</p> : null}
      <label className="block text-sm text-neutral-700">
        {t('requests.field.title')}
        <input className="mt-1 w-full rounded-md border border-neutral-200 px-3 py-2" value={current.title} onChange={(event) => setCurrent({ ...current, title: event.target.value })} />
      </label>
      <div className="space-y-4">
        <h3 className="text-sm font-medium text-neutral-800">{t('wizard.steps')}</h3>
        {current.steps.map((step, index) => (
          <fieldset key={step.id} className="space-y-2 rounded-md border border-neutral-200 p-3">
            <legend>{t('wizard.stepLabel', { n: String(index + 1) })}</legend>
            <label className="block text-sm text-neutral-700">
              {t('wizard.question')}
              <input className="mt-1 w-full rounded-md border border-neutral-200 px-3 py-2" value={step.question} onChange={(event) => updateStep(index, { question: event.target.value })} />
            </label>
            <label className="block text-sm text-neutral-700">
              {t('requests.type')}
              <select className="mt-1 w-full rounded-md border border-neutral-200 px-3 py-2" value={step.type} onChange={(event) => updateStep(index, { type: event.target.value, options: event.target.value === 'text' ? undefined : (step.options || [{ id: 'o1', label: '', next: 'final' }]) })}>
                <option value="single">{t('wizard.type.single')}</option>
                <option value="multi">{t('wizard.type.multi')}</option>
                <option value="text">{t('wizard.type.text')}</option>
              </select>
            </label>
            {step.type !== 'text' ? (step.options || []).map((option, optionIndex) => (
              <div key={option.id} className="grid grid-cols-2 gap-2">
                <label className="block text-sm text-neutral-700">
                  {t('wizard.option')}
                  <input className="mt-1 w-full rounded-md border border-neutral-200 px-3 py-2" value={option.label} onChange={(event) => {
                    const options = step.options.map((row, i) => (i === optionIndex ? { ...row, label: event.target.value } : row));
                    updateStep(index, { options });
                  }} />
                </label>
                <label className="block text-sm text-neutral-700">
                  {t('wizard.next')}
                  <select className="mt-1 w-full rounded-md border border-neutral-200 px-3 py-2" value={option.next || 'final'} onChange={(event) => {
                    const options = step.options.map((row, i) => (i === optionIndex ? { ...row, next: event.target.value } : row));
                    updateStep(index, { options });
                  }}>
                    {targets(current, step.id).map((id) => <option key={id} value={id}>{id === 'final' ? t('wizard.final') : id}</option>)}
                  </select>
                </label>
              </div>
            )) : null}
            {step.type !== 'text' ? (
              <button type="button" className="rounded-md border border-neutral-200 px-3 py-1.5 text-sm" onClick={() => updateStep(index, { options: [...(step.options || []), { id: `o${(step.options || []).length + 1}`, label: '', next: 'final' }] })}>
                {t('wizard.addOption')}
              </button>
            ) : null}
          </fieldset>
        ))}
        <button type="button" className="rounded-md border border-neutral-200 px-3 py-1.5 text-sm" onClick={() => setCurrent({ ...current, steps: [...current.steps, { id: `s${current.steps.length + 1}`, question: '', type: 'single', options: [{ id: 'o1', label: '', next: 'final' }] }] })}>
          {t('wizard.addStep')}
        </button>
      </div>
      <div>
        <h3 className="text-sm font-medium text-neutral-800">{t('wizard.preview')}</h3>
        <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm text-neutral-700">
          {current.steps.map((step) => <li key={step.id}>{step.question}</li>)}
        </ol>
      </div>
      <button type="submit" className="rounded-md bg-neutral-900 px-3 py-2 text-sm text-white">{t('wizard.save')}</button>
      {notice ? <p>{notice}</p> : null}
    </form>
  );
}
