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
