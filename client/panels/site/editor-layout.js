/** Device frame and inspector layout for the visual editor. Pure: no React, no DOM. */

export const DEVICE_WIDTHS = Object.freeze({ desktop: 1280, tablet: 768, phone: 390 });

/** Viewport widths where the inspector changes presentation. `drawer` is the first side width; `sheet` is the phone width. */
export const BREAKPOINTS = Object.freeze({ drawer: 1280, sheet: 390 });

const PADDING = 12;
const MIN_SCALE = 0.2;
const MAX_SCALE = 1;

function positive(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function roundTo(value, digits) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function deviceWidth(device) {
  if (device === 'desktop' || device === 'tablet' || device === 'phone') return DEVICE_WIDTHS[device];
  return DEVICE_WIDTHS.desktop;
}

/**
 * Frame at the device's true width, scaled down to fit the canvas and never enlarged.
 * A missing or unusable canvas is the desktop frame at scale 1 with no offset.
 * @param {string} device
 * @param {number} canvasWidth
 * @param {number} canvasHeight
 */
export function deviceFrame(device, canvasWidth, canvasHeight) {
  if (!positive(canvasWidth) || !positive(canvasHeight)) {
    return {
      width: DEVICE_WIDTHS.desktop,
      height: positive(canvasHeight) ? canvasHeight : 0,
      scale: 1,
      offsetX: 0,
    };
  }
  const width = deviceWidth(device);
  const raw = (canvasWidth - 2 * PADDING) / width;
  let scale = roundTo(Math.min(MAX_SCALE, Math.max(MIN_SCALE, raw)), 4);
  if (scale < MIN_SCALE) scale = MIN_SCALE;
  if (scale > MAX_SCALE) scale = MAX_SCALE;
  const offsetX = Math.max(0, (canvasWidth - width * scale) / 2);
  return { width, height: canvasHeight / scale, scale, offsetX };
}

/**
 * Where the inspector and the block list sit for this viewport.
 * Non-finite widths keep the inspector beside the canvas.
 * @param {number} viewportWidth
 */
export function layoutMode(viewportWidth) {
  const palette = 'popover';
  if (!Number.isFinite(viewportWidth)) return { inspector: 'side', palette };
  if (viewportWidth <= BREAKPOINTS.sheet) return { inspector: 'sheet', palette };
  if (viewportWidth < BREAKPOINTS.drawer) return { inspector: 'drawer', palette };
  return { inspector: 'side', palette };
}

/**
 * Inline style for the iframe wrapper. Width, height and margin are rounded to 2 decimals.
 * Scale 1 omits the transform so the frame is not resampled.
 * @param {{ width?: number, height?: number, scale?: number, offsetX?: number }} frame
 */
export function frameStyle(frame) {
  const width = Number(frame?.width);
  const height = Number(frame?.height);
  const marginLeft = Number(frame?.offsetX);
  const scale = Number(frame?.scale);
  const style = {
    width: roundTo(Number.isFinite(width) && width > 0 ? width : 0, 2),
    height: roundTo(Number.isFinite(height) && height > 0 ? height : 0, 2),
    transformOrigin: 'top left',
    marginLeft: roundTo(Number.isFinite(marginLeft) && marginLeft > 0 ? marginLeft : 0, 2),
  };
  const shown = roundTo(Number.isFinite(scale) ? scale : 1, 4);
  if (shown !== 1) style.transform = `scale(${shown})`;
  return style;
}

/**
 * i18n key for a device button. Unknown devices use the desktop label.
 * @param {string} device
 */
export function deviceLabelKey(device) {
  if (device === 'tablet' || device === 'phone') return `siteEditor.device.${device}`;
  return 'siteEditor.device.desktop';
}

/**
 * Inspector chrome. The drawer and the sheet are non-modal panels: no scrim, no focus
 * trap and no aria-modal, so the header (the blocks control) and the preview keep
 * receiving clicks and keyboard focus.
 * @param {string} presentation
 */
export function inspectorChrome(presentation) {
  if (presentation === 'drawer' || presentation === 'sheet') {
    return {
      role: 'dialog',
      modal: false,
      scrim: false,
      trapFocus: false,
      blocksReachable: true,
      previewClickable: true,
    };
  }
  return {
    role: 'complementary',
    modal: false,
    scrim: false,
    trapFocus: false,
    blocksReachable: true,
    previewClickable: true,
  };
}

/**
 * Drawer and sheet render only with a selection, and stay hidden after they are
 * dismissed until the preview is clicked again or the reopen control is used.
 * Side always shows the column.
 * @param {{ presentation?: string, selected?: object | null, panelHidden?: boolean }} state
 */
export function inspectorShown({ presentation, selected, panelHidden }) {
  if (presentation === 'side') return true;
  if (!selected || panelHidden) return false;
  return presentation === 'drawer' || presentation === 'sheet';
}

/**
 * True when the panel was dismissed but its selection is still held, so a button
 * in the header can bring it back without a click in the preview.
 * @param {{ presentation?: string, selected?: object | null, panelHidden?: boolean }} state
 */
export function inspectorCanReopen({ presentation, selected, panelHidden }) {
  if (presentation !== 'drawer' && presentation !== 'sheet') return false;
  return Boolean(selected) && Boolean(panelHidden);
}

/**
 * Closing the drawer or the sheet only hides the panel. The selected element and
 * section stay so a block can still be inserted. Side clears the selection.
 * @param {{ presentation?: string, selected?: object | null, selectedSection?: string }} state
 */
export function applyInspectorClose({ presentation, selected, selectedSection }) {
  if (presentation === 'drawer' || presentation === 'sheet') {
    return {
      selected: selected ?? null,
      selectedSection: selectedSection || '',
      panelHidden: true,
    };
  }
  return { selected: null, selectedSection: '', panelHidden: false };
}

/** A click in the preview selects that element and shows the panel again. */
export function applyPreviewSelect(selection) {
  const selected = selection || null;
  return {
    selected,
    selectedSection: selected?.sectionKey || '',
    panelHidden: false,
  };
}

/**
 * Id of the control that should take focus when the panel opens.
 * Never the close button.
 * @param {object | null | undefined} selected
 */
export function inspectorAutofocusId(selected) {
  if (!selected) return '';
  const lock = selected.lock;
  if (lock?.locked) {
    if (lock.reason === 'cms-slot' && /price/i.test(String(lock.slot || '')) && lock.productId) return 'inspector-product-price';
    return 'inspector-open-tab';
  }
  const kind = selected.kind;
  if (kind === 'text' || kind === 'price' || kind === 'link') return 'inspector-text';
  if (kind === 'media' || selected.mediaKey) return 'inspector-media';
  if (kind === 'section' || selected.mediaIsSection) return 'inspector-section';
  return 'inspector-ask';
}

/**
 * Blocks popover. A click into the preview iframe blurs the window and does not
 * count as an outside press, so `window-blur` closes the list.
 * @param {boolean} open
 * @param {string} action `toggle`, `window-blur`, `escape`, `outside` or `close`
 */
export function nextPaletteOpen(open, action) {
  if (action === 'toggle') return !open;
  if (action === 'window-blur' || action === 'escape' || action === 'outside' || action === 'close') return false;
  return Boolean(open);
}
