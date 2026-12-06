/**
 * Labelled rich-text field. The editor chunk loads the first time the field is shown.
 */
import { lazy, Suspense, useId } from 'react';
import { Field } from './Field.jsx';
import { Skeleton } from './Feedback.jsx';

/**
 * Vite compiles the glob into a dynamic import of the editor, so TipTap stays out of the shell.
 * The UI test renderer has no TipTap build, and a direct import() would make it resolve the package.
 */
function editorLoaders() {
  try {
    return import.meta.glob('./richtext/RichTextEditor.jsx');
  }
  catch {
    return null;
  }
}

const RichTextEditor = lazy(() => {
  const load = editorLoaders()?.['./richtext/RichTextEditor.jsx'];
  if (load)
    return load();
  // Same module, for a bundler that does not compile import.meta.glob. A missing file stays on the skeleton.
  return import(`./richtext/${'RichTextEditor.jsx'}`).catch(() => new Promise(() => {}));
});

/**
 * RichTextMini: a labelled HTML field. `value` and `onChange` are HTML strings.
 * @param {object} props
 * @param {string} props.label
 * @param {string} props.value
 * @param {(html: string) => void} props.onChange
 * @param {string} [props.hint]
 * @param {string} [props.error]
 * @param {string} [props.id]
 * @param {boolean} [props.disabled]
 * @param {boolean} [props.required]
 * @param {string} [props.minHeightClass]
 */
export function RichTextMini({ label, value, onChange, hint, error, id, disabled, required, minHeightClass }) {
  const auto = useId();
  const controlId = id || `rt${auto.replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const labelId = `${controlId}-label`;
  return (
    <Field label={<span id={labelId}>{label}</span>} hint={hint} error={error} required={required} id={controlId}>
      {(control) => (
        <Suspense fallback={<Skeleton />}>
          <RichTextEditor
            value={value}
            onChange={onChange}
            disabled={disabled}
            required={required}
            minHeightClass={minHeightClass}
            controlId={control.id}
            labelId={labelId}
            describedBy={control['aria-describedby']}
            invalid={control['aria-invalid']}
          />
        </Suspense>
      )}
    </Field>
  );
}
