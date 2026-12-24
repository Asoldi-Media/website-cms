/** Side inspector for the selected visual-editor element. */
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { Image as ImageIcon, X } from 'lucide-react';
import { t } from '../../i18n/index.js';
import { navigate, toHash } from '../../app/router.js';
import { IconButton } from '../../ui/index.js';
import { useOverlayFocus } from '../../ui/focus.js';
import { inspectorAutofocusId, inspectorChrome, inspectorShown } from './editor-layout.js';

function lockCopy(lock) {
  if (lock?.reason === 'menu-unbound')
    return t('copy.priceUnbound');
  if (lock?.reason === 'cms-slot' || lock?.reason === 'template') {
    return lock.tab === 'blog'
      ? 'Dette feltet styres av bloggen, ikke av sideinnholdet.'
      : 'Dette feltet styres av produkter, ikke av sideinnholdet.';
  }
  return 'Dette feltet kan ikke redigeres her.';
}
function Field({ id, label, children }) {
  return (<label htmlFor={id} className="block">
      <span className="block text-xs font-medium text-neutral-600 mb-1.5">{label}</span>
      {children}
    </label>);
}
const inputClass = 'w-full rounded-md border border-neutral-200 bg-white px-3 py-2 text-sm text-neutral-900 placeholder:text-neutral-400 focus:outline-none focus:ring-2 focus:ring-[#FF5B00]/30 focus:border-[#FF5B00]';

function focusAttr(selected, id) {
  return inspectorAutofocusId(selected) === id ? { 'data-autofocus': 'true' } : null;
}

/** Field values arrive from the preview and may not be strings. */
function asText(value) {
  const type = typeof value;
  if (type === 'string') return value;
  if (type === 'bigint' || type === 'boolean') return String(value);
  if (type === 'number' && Number.isFinite(value)) return String(value);
  return '';
}
const PRICE_CHARS = /[^0-9.,-]/g;

function selectionId(selected) {
  if (!selected) return '';
  return `${selected.key}|${selected.route}|${selected.kind}`;
}

function InspectorFields({ selected, text, href, price, textNode, hrefNode, priceNode, onText, onTextBlur, onHref, onHrefBlur, onPrice, onPickMedia, onSectionAction, onOpenTab, onProductPriceSave }) {
  const lock = selected.lock || { locked: false };
  const kind = selected.kind;
  return (<>
    {lock.locked ? (<div className="space-y-3">
        <p className="text-sm text-neutral-600">{lockCopy(lock)}</p>
        {lock.reason === 'cms-slot' && /price/i.test(lock.slot || '') && lock.productId ? (<Field id="inspector-product-price" label="Pris i produkter">
            <div className="flex gap-2">
              <input ref={priceNode} id="inspector-product-price" type="number" step="0.01" value={price} onChange={(e) => onPrice(e.target.value)} {...focusAttr(selected, 'inspector-product-price')} className={inputClass}/>
              <button type="button" onClick={() => onProductPriceSave(lock.productId, price)} className="shrink-0 px-3 py-2 rounded-md bg-[#FF5B00] text-white text-sm">
                Lagre
              </button>
            </div>
          </Field>) : null}
        <button id="inspector-open-tab" type="button" {...focusAttr(selected, 'inspector-open-tab')} onClick={() => onOpenTab?.(lock.tab === 'blog' ? 'blog' : 'ecommerce')} className="w-full px-3 py-2 rounded-md bg-neutral-900 text-white text-sm">
          {lock.tab === 'blog' ? 'Åpne Blogg' : 'Åpne Produkter'}
        </button>
      </div>) : null}

    {!lock.locked && (kind === 'text' || kind === 'price' || kind === 'link') ? (<Field id="inspector-text" label={kind === 'price' ? 'Pris' : 'Tekst'}>
        <textarea ref={textNode} id="inspector-text" {...focusAttr(selected, 'inspector-text')} value={text} rows={kind === 'price' ? 2 : 6} onChange={(e) => onText(e.target.value)} onBlur={onTextBlur} className={`${inputClass} resize-y min-h-[4.5rem]`}/>
      </Field>) : null}

    {!lock.locked && kind === 'link' ? (<Field id="inspector-href" label="Lenke">
        <input ref={hrefNode} id="inspector-href" type="text" value={href} placeholder="/kontakt" onChange={(e) => onHref(e.target.value)} onBlur={onHrefBlur} className={inputClass}/>
      </Field>) : null}

    {!lock.locked && (kind === 'media' || selected.mediaKey) ? (<div className="space-y-3">
        <p className="text-xs font-medium text-neutral-600">{kind === 'media' ? 'Bilde' : 'Bakgrunnsbilde'}</p>
        <div className="aspect-video rounded-md border border-neutral-200 bg-neutral-50 overflow-hidden flex items-center justify-center">
          {selected.mediaUrl ? (<img src={selected.mediaUrl} alt="" className="w-full h-full object-cover"/>) : (<ImageIcon size={28} className="text-neutral-400"/>)}
        </div>
        <button id="inspector-media" type="button" {...focusAttr(selected, 'inspector-media')} onClick={onPickMedia} className="w-full px-3 py-2 rounded-md bg-[#FF5B00] text-white text-sm">
          Bytt bilde
        </button>
      </div>) : null}

    {!lock.locked && (kind === 'section' || selected.mediaIsSection) ? (<div className="space-y-2">
        <p className="text-xs font-medium text-neutral-600">Seksjon</p>
        <div className="grid grid-cols-2 gap-2">
          <button id="inspector-section" type="button" {...focusAttr(selected, 'inspector-section')} onClick={() => onSectionAction('hide')} className="px-3 py-2 rounded-md border border-neutral-200 text-sm hover:bg-neutral-50">
            Skjul
          </button>
          <button type="button" onClick={() => onSectionAction('show')} className="px-3 py-2 rounded-md border border-neutral-200 text-sm hover:bg-neutral-50">
            Vis
          </button>
          <button type="button" onClick={() => onSectionAction('up')} className="px-3 py-2 rounded-md border border-neutral-200 text-sm hover:bg-neutral-50">
            Flytt opp
          </button>
          <button type="button" onClick={() => onSectionAction('down')} className="px-3 py-2 rounded-md border border-neutral-200 text-sm hover:bg-neutral-50">
            Flytt ned
          </button>
          <button type="button" onClick={() => onSectionAction('duplicate')} className="px-3 py-2 rounded-md border border-neutral-200 text-sm hover:bg-neutral-50">
            Dupliser
          </button>
          {selected.inserted ? (<button type="button" onClick={() => onSectionAction('remove')} className="px-3 py-2 rounded-md border border-red-200 text-sm text-red-700 hover:bg-red-50">
              Slett
            </button>) : null}
        </div>
      </div>) : null}

    <button id="inspector-ask" type="button" {...focusAttr(selected, 'inspector-ask')} onClick={() => {
        const ref = { route: selected.route || '/', selectorKey: selected.key || '', textExcerpt: String(selected.value || '').slice(0, 200) };
        navigate(toHash('/requests/new', { ref: JSON.stringify(ref) }));
    }} className="w-full px-3 py-2 rounded-md border border-neutral-200 text-sm hover:bg-neutral-50">
      {t('requests.askHere')}
    </button>
  </>);
}

function PanelHeading({ titleId, title, chip }) {
  return (<div className="min-w-0 flex-1">
    <h2 id={titleId} className="text-xs font-semibold uppercase tracking-wide text-neutral-500">{title}</h2>
    <p className="text-sm font-medium text-neutral-900 truncate">{chip}</p>
  </div>);
}

/**
 * Drawer or sheet. Neither is modal: no scrim, no focus trap.
 * Escape and the close button call onClose with `{ keyboard }`; onClose commits pending text first.
 * The drawer is an absolute layer (10) inside the stage, below the editor header (layer 20), so the
 * blocks list that opens from the header is never covered. Dialogs that must cover the editor use layer 50.
 * The sheet is not a layer at all: it is the last row of the stage, which the panel lays out as a
 * column on phones. It takes at most 60% of the stage, so the preview keeps the rest and the sheet
 * can never reach the header, however many rows the header wraps to.
 */
function InspectorFrame({ presentation, title, chip, onClose, children }) {
  const chrome = inspectorChrome(presentation);
  const ref = useRef(null);
  const titleId = useId();
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useOverlayFocus(ref, chrome.trapFocus, onClose);
  useEffect(() => {
    if (chrome.trapFocus) return undefined;
    const doc = globalThis.document;
    const previous = doc?.activeElement;
    ref.current?.querySelector?.('[data-autofocus]')?.focus?.();
    const onKey = (event) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      closeRef.current?.({ keyboard: true });
    };
    const node = ref.current;
    node?.addEventListener('keydown', onKey);
    return () => {
      node?.removeEventListener('keydown', onKey);
      if (previous && typeof previous.focus === 'function' && doc.contains?.(previous)) previous.focus();
    };
  }, [chrome.trapFocus]);
  const sheet = presentation === 'sheet';
  return (
    <div
      ref={ref}
      role={chrome.role}
      aria-modal={chrome.modal ? 'true' : undefined}
      aria-labelledby={titleId}
      tabIndex={-1}
      className={sheet
        ? 'flex max-h-[60%] min-h-0 shrink-0 flex-col overflow-hidden border-t border-neutral-200 bg-white text-neutral-900 shadow-cms-raised'
        : 'absolute inset-y-0 right-0 z-10 flex w-80 max-w-[calc(100%-3rem)] min-h-0 flex-col border-l border-neutral-200 bg-white text-neutral-900 shadow-cms-raised'}
    >
      <div className="flex shrink-0 items-center justify-between gap-3 border-b border-neutral-200 px-4 py-3">
        <PanelHeading titleId={titleId} title={title} chip={chip}/>
        <IconButton label={t('siteEditor.close')} icon={X} size="sm" onClick={(event) => onClose({ keyboard: event?.detail === 0 })}/>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-4">{children}</div>
    </div>
  );
}

/**
 * Fields for the element selected in the visual editor.
 * `presentation` is `side` (the column), `drawer` or `sheet`. The empty state is side only.
 * Text, link and price state live here so a presentation change does not wipe an uncommitted edit.
 */
export function SiteEditorInspector({ selected, onClose, onTextChange, onHrefChange, onPickMedia, onSectionAction, onOpenTab, onProductPriceSave, presentation = 'side', panelHidden = false }) {
  const id = selectionId(selected);
  const [seenId, setSeenId] = useState(id);
  const [text, setText] = useState(() => asText(selected?.value));
  const [href, setHref] = useState(() => asText(selected?.href));
  const [price, setPrice] = useState(() => asText(selected?.value).replace(PRICE_CHARS, ''));
  const [seenValue, setSeenValue] = useState(() => asText(selected?.value));
  const [seenHref, setSeenHref] = useState(() => asText(selected?.href));
  const textRef = useRef(text);
  const hrefRef = useRef(href);
  const pendingText = useRef(false);
  const pendingHref = useRef(false);
  const pendingPrice = useRef(false);
  if (seenId !== id) {
    pendingText.current = false;
    pendingHref.current = false;
    pendingPrice.current = false;
    setSeenId(id);
    setText(asText(selected?.value));
    setHref(asText(selected?.href));
    setPrice(asText(selected?.value).replace(PRICE_CHARS, ''));
    setSeenValue(asText(selected?.value));
    setSeenHref(asText(selected?.href));
  } else if (selected) {
    // Same element, new value (for example after the preview reloaded): follow it
    // unless an edit that is not committed yet would be overwritten.
    const nextValue = asText(selected.value);
    const nextHref = asText(selected.href);
    if (nextValue !== seenValue) {
      setSeenValue(nextValue);
      if (!pendingText.current) setText(nextValue);
      if (!pendingPrice.current) setPrice(nextValue.replace(PRICE_CHARS, ''));
    }
    if (nextHref !== seenHref) {
      setSeenHref(nextHref);
      if (!pendingHref.current) setHref(nextHref);
    }
  }
  if (!pendingText.current) textRef.current = text;
  if (!pendingHref.current) hrefRef.current = href;
  const onTextChangeRef = useRef(onTextChange);
  const onHrefChangeRef = useRef(onHrefChange);
  onTextChangeRef.current = onTextChange;
  onHrefChangeRef.current = onHrefChange;

  const commitText = () => {
    if (!pendingText.current) return;
    pendingText.current = false;
    onTextChangeRef.current?.(textRef.current, { commit: true });
  };
  const commitHref = () => {
    if (!pendingHref.current) return;
    pendingHref.current = false;
    onHrefChangeRef.current?.(hrefRef.current, { commit: true });
  };
  const commitPending = () => {
    commitText();
    commitHref();
  };
  const commitRef = useRef(commitPending);
  commitRef.current = commitPending;
  const presentationRef = useRef(presentation);
  const textNode = useRef(null);
  const hrefNode = useRef(null);
  const priceNode = useRef(null);
  useLayoutEffect(() => {
    if (presentationRef.current !== presentation) {
      presentationRef.current = presentation;
      commitRef.current();
    }
    // A textarea stores its value as text. React clears that text while applying
    // children, so write the value again before paint.
    const write = (node, value) => {
      if (node && node.value !== value) node.value = value;
    };
    write(textNode.current, text);
    write(hrefNode.current, href);
    write(priceNode.current, price);
  });

  const requestClose = (how) => {
    commitPending();
    onClose?.(how);
  };
  const editText = (value) => {
    textRef.current = value;
    pendingText.current = true;
    setText(value);
    onTextChange?.(value, { commit: false });
  };
  const editHref = (value) => {
    hrefRef.current = value;
    pendingHref.current = true;
    setHref(value);
    onHrefChange?.(value, { commit: false });
  };

  const editPrice = (value) => {
    pendingPrice.current = true;
    setPrice(value);
  };
  const savePrice = (productId, value) => {
    pendingPrice.current = false;
    onProductPriceSave?.(productId, value);
  };

  const fields = selected ? (<InspectorFields selected={selected} text={text} href={href} price={price} textNode={textNode} hrefNode={hrefNode} priceNode={priceNode} onText={editText} onTextBlur={commitText} onHref={editHref} onHrefBlur={commitHref} onPrice={editPrice} onPickMedia={onPickMedia} onSectionAction={onSectionAction} onOpenTab={onOpenTab} onProductPriceSave={savePrice}/>) : null;
  const title = t('siteEditor.inspector.title');
  const chip = selected?.chip || 'Element';
  if (presentation === 'drawer' || presentation === 'sheet') {
    if (!inspectorShown({ presentation, selected, panelHidden })) return null;
    return (<InspectorFrame presentation={presentation} title={title} chip={chip} onClose={requestClose}>
      <div className="space-y-4">{fields}</div>
    </InspectorFrame>);
  }
  if (!selected) {
    return (<aside className="w-80 shrink-0 border-l border-neutral-200 bg-white flex flex-col min-h-0">
      <div className="px-4 py-3 border-b border-neutral-200">
        <p className="text-xs font-semibold uppercase tracking-wide text-neutral-500">Redigering</p>
      </div>
      <div className="flex-1 px-4 py-8 text-sm text-neutral-500">
        Klikk tekst, bilde eller en seksjon på siden. Innholdet redigeres her, ikke direkte på nettsiden.
      </div>
    </aside>);
  }
  return (<aside className="w-80 shrink-0 border-l border-neutral-200 bg-white flex flex-col min-h-0" aria-label="Innholdsredigering">
    <div className="px-4 py-3 border-b border-neutral-200 flex items-center gap-2">
      <div className="min-w-0 flex-1">
        <p className="text-xs font-semibold uppercase tracking-wide text-neutral-500">Redigering</p>
        <p className="text-sm font-medium text-neutral-900 truncate">{chip}</p>
      </div>
      <button type="button" onClick={() => requestClose()} className="p-1.5 rounded-md text-neutral-500 hover:bg-neutral-100 hover:text-neutral-900" aria-label="Lukk panel">
        <X size={16}/>
      </button>
    </div>
    <div className="flex-1 overflow-y-auto p-4 space-y-4">
      {fields}
    </div>
  </aside>);
}
