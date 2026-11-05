/**
 * Printable order sheets for staff: a packing slip per order, or one picking list over several orders.
 * Plain HTML with print CSS, no scripts and no outside files. Every value from an order is escaped.
 */

const KINDS = Object.freeze(['packing', 'picking']);

/** The sheet kinds `renderOrderSheets` knows. */
export const PRINT_KINDS = KINDS;

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

function address(order) {
  const a = order.shippingAddress || {};
  return [a.line, [a.postal, a.city].filter(Boolean).join(' '), a.country].filter(Boolean);
}

function lineText(line) {
  return `${esc(line.name)}${line.variantLabel ? ` (${esc(line.variantLabel)})` : ''}${line.sku ? ` <span class="sku">${esc(line.sku)}</span>` : ''}`;
}

function packingSlip(order) {
  const lines = (order.lines || []).filter((l) => l.kind !== 'giftcard' || l.quantity > 0);
  const rows = lines.map((l) => `<tr><td class="qty">${esc(l.quantity)}</td><td>${lineText(l)}</td><td class="box"></td></tr>`).join('');
  const where = address(order);
  return `<section class="sheet"><header><h1>Pakkseddel ${esc(order.number)}</h1><p>${esc(String(order.purchasedAt || '').slice(0, 10))}${order.test ? ' · TESTORDRE' : ''}</p></header>
<div class="cols"><div><h2>Til</h2><p>${esc(order.customerName)}${where.length ? `<br>${where.map(esc).join('<br>')}` : ''}${order.customerPhone ? `<br>${esc(order.customerPhone)}` : ''}</p></div>
<div><h2>Levering</h2><p>${esc(order.shippingMethod?.name || '')}${order.orderType ? `<br>${esc(order.orderType)}` : ''}</p></div></div>
<table><thead><tr><th>Antall</th><th>Vare</th><th>Pakket</th></tr></thead><tbody>${rows}</tbody></table>
${order.customNote ? `<p class="note"><strong>Merknad:</strong> ${esc(order.customNote)}</p>` : ''}</section>`;
}

function pickingList(orders) {
  const items = new Map();
  for (const order of orders) {
    for (const line of order.lines || []) {
      const key = `${line.productId}|${line.variantId}|${line.name}|${line.variantLabel}`;
      const row = items.get(key) || { line, quantity: 0, numbers: [] };
      row.quantity += line.quantity;
      row.numbers.push(order.number);
      items.set(key, row);
    }
  }
  const rows = [...items.values()]
    .sort((a, b) => String(a.line.sku || a.line.name).localeCompare(String(b.line.sku || b.line.name)))
    .map((r) => `<tr><td class="qty">${esc(r.quantity)}</td><td>${lineText(r.line)}</td><td>${r.numbers.map(esc).join(', ')}</td><td class="box"></td></tr>`)
    .join('');
  return `<section class="sheet"><header><h1>Plukkliste</h1><p>${orders.length} ordre</p></header>
<table><thead><tr><th>Antall</th><th>Vare</th><th>Ordre</th><th>Plukket</th></tr></thead><tbody>${rows}</tbody></table></section>`;
}

const CSS = 'body{font:14px/1.4 system-ui,sans-serif;margin:0;padding:16px;color:#111}h1{font-size:20px;margin:0}h2{font-size:12px;text-transform:uppercase;margin:12px 0 4px;color:#555}header{display:flex;justify-content:space-between;align-items:baseline;border-bottom:2px solid #111;padding-bottom:6px}.cols{display:flex;gap:32px}table{width:100%;border-collapse:collapse;margin-top:12px}th,td{text-align:left;border-bottom:1px solid #ccc;padding:6px 8px}.qty{width:64px;font-weight:700}.box{width:64px}.box::after{content:"";display:inline-block;width:18px;height:18px;border:2px solid #111}.sku{color:#555;font-size:12px}.note{margin-top:12px}.sheet{page-break-after:always;break-after:page}.sheet:last-child{page-break-after:auto;break-after:auto}@page{margin:12mm}@media print{body{padding:0}}';

/**
 * One HTML document: a packing slip per order (`packing`) or one picking list over all of them (`picking`).
 * `orders` are unified orders (server/orders.js toUnifiedOrder). Returns the HTML string.
 */
export function renderOrderSheets(orders, kind = 'packing') {
  if (!KINDS.includes(kind)) throw new Error(`Unknown print kind ${kind}.`);
  const body = kind === 'picking' ? pickingList(orders) : orders.map(packingSlip).join('\n');
  return `<!doctype html><html lang="nb"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${kind === 'picking' ? 'Plukkliste' : 'Pakkseddel'}</title><style>${CSS}</style></head><body>${body}</body></html>`;
}
