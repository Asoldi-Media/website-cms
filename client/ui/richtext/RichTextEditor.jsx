/**
 * TipTap field for the markup the product description allows.
 * Unknown tags and attributes are dropped by the schema. The server sanitizer stays the authority.
 */
import { useEffect, useMemo } from 'react';
import { EditorContent, useEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { Bold, CornerDownLeft, Heading2, Heading3, Heading4, Italic, Link as LinkIcon, List, ListOrdered, Quote, Redo2, Undo2 } from 'lucide-react';
import { t } from '../../i18n/index.js';
import { IconButton } from '../Button.jsx';
import { Skeleton } from '../Feedback.jsx';
import { cx } from '../cx.js';

function allowedHref(url) {
  const value = String(url ?? '').trim();
  return /^(https?:|mailto:|tel:)/i.test(value);
}

const extensions = [
  StarterKit.configure({
    heading: { levels: [2, 3, 4] },
    link: {
      openOnClick: false,
      autolink: true,
      protocols: ['http', 'https', 'mailto', 'tel'],
      HTMLAttributes: { target: null, rel: null, class: null },
      isAllowedUri: (url) => allowedHref(url),
    },
    code: false,
    codeBlock: false,
    strike: false,
    underline: false,
    horizontalRule: false,
    dropcursor: false,
    gapcursor: false,
    trailingNode: false,
  }),
];

function editorHtml(editor) {
  if (!editor || editor.destroyed || editor.isDestroyed || editor.isEmpty)
    return '';
  const html = editor.getHTML();
  return html === '<p></p>' ? '' : html;
}

/**
 * The loaded editor. Props are the field wiring from RichTextMini.
 * @param {object} props
 */
export default function RichTextEditor({ value, onChange, disabled, required, minHeightClass, controlId, labelId, describedBy, invalid }) {
  const editorProps = useMemo(() => ({
    attributes: {
      id: controlId,
      role: 'textbox',
      'aria-multiline': 'true',
      'aria-labelledby': labelId,
      ...(describedBy ? { 'aria-describedby': describedBy } : {}),
      ...(invalid ? { 'aria-invalid': 'true' } : {}),
      ...(required ? { 'aria-required': 'true' } : {}),
      class: cx('px-3 py-2 text-sm leading-relaxed text-fg outline-none', minHeightClass || 'min-h-28'),
    },
  }), [controlId, labelId, describedBy, invalid, required, minHeightClass]);
  const editor = useEditor({
    extensions,
    content: value || '',
    editable: !disabled,
    shouldRerenderOnTransaction: true,
    editorProps,
    onUpdate: ({ editor: current }) => onChange?.(editorHtml(current)),
  });
  // TipTap 3 builds the editor first and mounts its view later: until then every command is unusable.
  const ready = Boolean(editor) && !editor.destroyed && !editor.isDestroyed;
  useEffect(() => {
    if (!ready)
      return;
    const next = value || '';
    if (next === editorHtml(editor))
      return;
    editor.chain().setContent(next === '<p></p>' ? '' : next, { emitUpdate: false }).run();
  }, [editor, ready, value]);
  useEffect(() => {
    if (!ready)
      return;
    if (editor.isEditable !== !disabled)
      editor.setEditable(!disabled, false);
  }, [editor, ready, disabled]);
  if (!editor)
    return <Skeleton />;
  const run = (command) => command(editor.chain().focus()).run();
  const buttons = [
    { label: t('richtext.bold'), icon: Bold, pressed: editor.isActive('bold'), onClick: () => run((chain) => chain.toggleBold()) },
    { label: t('richtext.italic'), icon: Italic, pressed: editor.isActive('italic'), onClick: () => run((chain) => chain.toggleItalic()) },
    { label: t('richtext.heading2'), icon: Heading2, pressed: editor.isActive('heading', { level: 2 }), onClick: () => run((chain) => chain.toggleHeading({ level: 2 })) },
    { label: t('richtext.heading3'), icon: Heading3, pressed: editor.isActive('heading', { level: 3 }), onClick: () => run((chain) => chain.toggleHeading({ level: 3 })) },
    { label: t('richtext.heading4'), icon: Heading4, pressed: editor.isActive('heading', { level: 4 }), onClick: () => run((chain) => chain.toggleHeading({ level: 4 })) },
    { label: t('richtext.bulletList'), icon: List, pressed: editor.isActive('bulletList'), onClick: () => run((chain) => chain.toggleBulletList()) },
    { label: t('richtext.orderedList'), icon: ListOrdered, pressed: editor.isActive('orderedList'), onClick: () => run((chain) => chain.toggleOrderedList()) },
    { label: t('richtext.quote'), icon: Quote, pressed: editor.isActive('blockquote'), onClick: () => run((chain) => chain.toggleBlockquote()) },
    {
      label: t('richtext.link'),
      icon: LinkIcon,
      pressed: editor.isActive('link'),
      onClick: () => {
        const previous = editor.getAttributes('link').href || '';
        const entered = window.prompt(t('richtext.linkPrompt'), previous);
        if (entered == null)
          return;
        const href = entered.trim();
        if (!href) {
          run((chain) => chain.unsetLink());
          return;
        }
        run((chain) => chain.extendMarkRange('link').setLink({ href }));
      },
    },
    { label: t('richtext.hardBreak'), icon: CornerDownLeft, onClick: () => run((chain) => chain.setHardBreak()) },
    { label: t('richtext.undo'), icon: Undo2, disabled: !editor.can().undo(), onClick: () => run((chain) => chain.undo()) },
    { label: t('richtext.redo'), icon: Redo2, disabled: !editor.can().redo(), onClick: () => run((chain) => chain.redo()) },
  ];
  return (
    <div className={cx('overflow-hidden rounded-cms-sm border bg-surface', invalid ? 'border-danger' : 'border-strong', disabled && 'opacity-60')}>
      <div role="toolbar" aria-label={t('richtext.toolbar')} className="flex flex-wrap gap-0.5 border-b border-subtle p-1">
        {buttons.map((button) => (
          <IconButton key={button.label} label={button.label} icon={button.icon} size="sm" pressed={button.pressed} disabled={disabled || button.disabled} onClick={button.onClick} />
        ))}
      </div>
      <EditorContent editor={editor} />
    </div>
  );
}
