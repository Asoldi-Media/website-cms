/**
 * Public consent runtime. The page holds the config; this file stays cacheable.
 * Third-party scripts are added only after the visitor's choice.
 */
export function consentRuntimeScript() {
    return `(function(){
if (window.__cmsConsentRuntime) return;
window.__cmsConsentRuntime = true;
var cfgEl = document.getElementById('cms-consent-config');
if (!cfgEl) return;
var cfg;
try { cfg = JSON.parse(cfgEl.textContent || ''); } catch (e) { return; }
if (!cfg || typeof cfg !== 'object') return;
var pending = [];
var live = false;
var current = { analytics: false, marketing: false };
var banner = null;
var opener = null;
var slash = String.fromCharCode(92);

function readChoice(){
  try {
    var m = document.cookie.match(/(?:^|; )cms_consent=([^;]*)/);
    if (!m) return null;
    var d = JSON.parse(decodeURIComponent(m[1]));
    if (!d || typeof d !== 'object') return null;
    return { v: Number(d.v) || 0, analytics: d.analytics === true, marketing: d.marketing === true };
  } catch (e) { return null; }
}
function hookQueue(){
  var q = window.__cmsCommerce;
  window.__cmsCommerce = { push: function(detail){ pending.push(detail); if (live) flush(); } };
  if (q && typeof q.length === 'number') for (var i = 0; i < q.length; i++) pending.push(q[i]);
}
function sendCommerce(detail){
  if (!detail) return;
  var name = detail.name || detail.event || '';
  var params = {};
  if (name === 'purchase') {
    params.transaction_id = detail.orderNumber || detail.transaction_id || '';
    if (typeof detail.valueMinor === 'number') params.value = detail.valueMinor / 100;
    if (detail.currency) params.currency = detail.currency;
  }
  if (current.analytics && window.gtag) {
    if (name === 'purchase') window.gtag('event', 'purchase', params);
    else if (name === 'view_item' || name === 'add_to_cart' || name === 'begin_checkout') window.gtag('event', name, {});
  }
  if (current.marketing && window.fbq) {
    var map = { view_item: 'ViewContent', add_to_cart: 'AddToCart', begin_checkout: 'InitiateCheckout', purchase: 'Purchase' };
    if (map[name]) window.fbq('track', map[name], params, name === 'purchase' && detail.eventId ? { eventID: detail.eventId } : undefined);
  }
}
function flush(){
  if (!live) return;
  while (pending.length) sendCommerce(pending.shift());
}
function scriptsOff(){
  return (location.search || '').indexOf('cms-noscripts=1') >= 0;
}
function runCode(code){
  var broken = '<' + slash + '/script';
  var text = String(code || '');
  while (text.indexOf(broken) !== -1) text = text.split(broken).join('</script');
  var holder = document.createElement('template');
  holder.innerHTML = text;
  var found = holder.content.querySelectorAll('script');
  if (!found.length) {
    var inline = document.createElement('script');
    inline.text = text;
    document.head.appendChild(inline);
    return;
  }
  for (var i = 0; i < found.length; i++) {
    var s = document.createElement('script');
    var src = found[i].getAttribute('src');
    if (src) s.src = src;
    else s.text = found[i].textContent || '';
    document.head.appendChild(s);
  }
}
function runScripts(choice){
  if (scriptsOff()) return;
  var nodes = document.querySelectorAll('script[type="text/plain"][data-cms-consent]');
  for (var i = 0; i < nodes.length; i++) {
    var el = nodes[i];
    if (el.getAttribute('data-cms-consent-on') === '1') continue;
    var cat = el.getAttribute('data-cms-consent');
    var ok = cat === 'necessary' || (cat === 'analytics' && choice.analytics) || (cat === 'marketing' && choice.marketing);
    if (!ok) continue;
    el.setAttribute('data-cms-consent-on', '1');
    runCode(el.textContent || '');
  }
}
function armGtag(id){
  if (window.__cmsGtag) return;
  window.__cmsGtag = true;
  window.dataLayer = window.dataLayer || [];
  window.gtag = function(){ window.dataLayer.push(arguments); };
  var denied = { analytics_storage: 'denied', ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied' };
  window.gtag('consent', 'default', denied);
  window.gtag('consent', 'update', {
    analytics_storage: 'granted',
    ad_storage: current.marketing ? 'granted' : 'denied',
    ad_user_data: current.marketing ? 'granted' : 'denied',
    ad_personalization: current.marketing ? 'granted' : 'denied'
  });
  window.gtag('js', new Date());
  window.gtag('config', id);
}
function armPixel(id){
  if (window.__cmsFbq) return;
  window.__cmsFbq = true;
  var n = window.fbq = function(){ n.callMethod ? n.callMethod.apply(n, arguments) : n.queue.push(arguments); };
  if (!window._fbq) window._fbq = n;
  n.push = n;
  n.loaded = true;
  n.version = '2.0';
  n.queue = [];
  window.fbq('init', id);
  window.fbq('track', 'PageView');
}
function appendLoaders(){
  if (window.__cmsGtag && !document.querySelector('script[src*="googletagmanager.com/gtag/js"]')) {
    var g = document.createElement('script');
    g.async = true;
    g.src = 'https://www.googletagmanager.com/gtag/js?id=' + encodeURIComponent(cfg.ga4 || '');
    document.head.appendChild(g);
  }
  if (window.__cmsFbq && !document.querySelector('script[src*="connect.facebook.net"]')) {
    var f = document.createElement('script');
    f.async = true;
    f.src = 'https://connect.facebook.net/en_US/fbevents.js';
    document.head.appendChild(f);
  }
}
function activate(choice){
  current = { analytics: choice.analytics === true, marketing: choice.marketing === true };
  runScripts(current);
  if (current.analytics && cfg.ga4) armGtag(cfg.ga4);
  if (current.marketing && cfg.meta) armPixel(cfg.meta);
  live = true;
  flush();
  appendLoaders();
}
function copy(){
  var lang = (document.documentElement.lang || '').toLowerCase();
  var nb = lang.indexOf('nb') === 0 || lang.indexOf('no') === 0;
  var pack = nb ? (cfg.text && cfg.text.nb) : (cfg.text && cfg.text.en);
  var en = (cfg.text && cfg.text.en) || {};
  pack = pack && (pack.title || pack.body) ? pack : en;
  return {
    title: (pack && pack.title) || en.title || 'Cookies and similar tools',
    body: (pack && pack.body) || en.body || 'Choose which tools this site may use. Necessary tools stay on.'
  };
}
function safeHref(url){
  var t = String(url || '');
  if (t.indexOf('/') === 0 && t.indexOf('//') !== 0) return t;
  if (t.indexOf('https://') === 0 || t.indexOf('http://') === 0) return t;
  return '';
}
function focusables(){
  if (!banner) return [];
  var all = banner.querySelectorAll('button, a[href], input, select, textarea');
  var out = [];
  for (var i = 0; i < all.length; i++) {
    var el = all[i];
    if (el.disabled) continue;
    if (el.closest && el.closest('[hidden]')) continue;
    out.push(el);
  }
  return out;
}
function closeBanner(){
  if (banner && banner.parentNode) banner.parentNode.removeChild(banner);
  banner = null;
  if (opener && opener.focus) { try { opener.focus(); } catch (e) {} }
  opener = null;
}
function choose(next){
  var body = JSON.stringify({ analytics: next.analytics === true, marketing: next.marketing === true, version: cfg.version || 1 });
  fetch('/api/cms/consent', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: body, credentials: 'same-origin' })
    .then(function(res){ if (!res || !res.ok) return; closeBanner(); activate(next); })
    .catch(function(){});
}
function check(name, text, on, disabled){
  var label = document.createElement('label');
  var input = document.createElement('input');
  input.type = 'checkbox';
  input.name = name;
  input.checked = on === true;
  input.disabled = disabled === true;
  label.appendChild(input);
  label.appendChild(document.createTextNode(' ' + text));
  return label;
}
function showBanner(){
  if (banner) return;
  opener = document.activeElement;
  var text = copy();
  banner = document.createElement('div');
  banner.setAttribute('data-cms-consent-banner', '');
  banner.setAttribute('role', 'dialog');
  banner.setAttribute('aria-modal', 'true');
  banner.setAttribute('aria-labelledby', 'cms-consent-title');
  var style = document.createElement('style');
  style.textContent = ':where([data-cms-consent-banner]){position:fixed;left:0;right:0;bottom:0;z-index:2147483647;box-sizing:border-box;margin:0;padding:16px;background:#fff;color:#111;border-top:1px solid #111}:where([data-cms-consent-banner] *){box-sizing:border-box}:where([data-cms-consent-banner] button){font-size:1rem;font-weight:600;line-height:1.2;padding:10px 16px;min-height:44px;margin:4px 8px 4px 0;background:#fff;color:#111;border:1px solid #111;border-radius:0;cursor:pointer}:where([data-cms-consent-banner] a){color:#111}';
  var title = document.createElement('p');
  title.id = 'cms-consent-title';
  title.textContent = text.title;
  var body = document.createElement('p');
  body.textContent = text.body;
  var href = safeHref(cfg.privacyUrl);
  var privacy = null;
  if (href) {
    privacy = document.createElement('a');
    privacy.href = href;
    privacy.textContent = 'Privacy';
  }
  var actions = document.createElement('div');
  function choiceButton(label, pick){
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'cms-consent-choice';
    b.textContent = label;
    b.addEventListener('click', pick);
    return b;
  }
  var accept = choiceButton('Godta alle', function(){ choose({ analytics: true, marketing: true }); });
  var necessary = choiceButton('Kun nødvendige', function(){ choose({ analytics: false, marketing: false }); });
  var settingsBtn = choiceButton('Innstillinger', function(){
    var open = panel.hidden;
    panel.hidden = !open;
    settingsBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) {
      var box = panel.querySelector('input:not([disabled])');
      if (box) { try { box.focus(); } catch (e) {} }
    }
  });
  settingsBtn.setAttribute('aria-expanded', 'false');
  settingsBtn.setAttribute('aria-controls', 'cms-consent-panel');
  actions.appendChild(accept);
  actions.appendChild(necessary);
  actions.appendChild(settingsBtn);
  var panel = document.createElement('div');
  panel.id = 'cms-consent-panel';
  panel.setAttribute('data-cms-consent-panel', '');
  panel.hidden = true;
  panel.appendChild(check('necessary', 'Necessary', true, true));
  panel.appendChild(check('analytics', 'Analytics', false, false));
  panel.appendChild(check('marketing', 'Marketing', false, false));
  panel.appendChild(check('embeds', 'Embedded content', false, false));
  var save = choiceButton('Save', function(){
    choose({
      analytics: !!(panel.querySelector('input[name="analytics"]') || {}).checked,
      marketing: !!(panel.querySelector('input[name="marketing"]') || {}).checked
    });
  });
  panel.appendChild(save);
  banner.appendChild(style);
  banner.appendChild(title);
  banner.appendChild(body);
  if (privacy) banner.appendChild(privacy);
  banner.appendChild(actions);
  banner.appendChild(panel);
  document.body.appendChild(banner);
  try { accept.focus(); } catch (e) {}
}
function onKey(e){
  if (!banner) return;
  if (e.key === 'Escape') { try { e.preventDefault(); } catch (err) {} choose({ analytics: false, marketing: false }); return; }
  if (e.key !== 'Tab') return;
  var list = focusables();
  if (!list.length) { try { e.preventDefault(); } catch (err) {} return; }
  var first = list[0];
  var last = list[list.length - 1];
  if (e.shiftKey && document.activeElement === first) { try { e.preventDefault(); } catch (err) {} try { last.focus(); } catch (err2) {} }
  else if (!e.shiftKey && document.activeElement === last) { try { e.preventDefault(); } catch (err) {} try { first.focus(); } catch (err2) {} }
}
document.addEventListener('keydown', onKey, true);
document.addEventListener('click', function(e){
  var t = e.target && e.target.closest && e.target.closest('[data-cms-slot="consent.open"]');
  if (!t) return;
  e.preventDefault();
  showBanner();
}, true);
hookQueue();
runScripts({ analytics: false, marketing: false });
var saved = readChoice();
if (saved && saved.v === (cfg.version || 1)) activate(saved);
else if (cfg.banner) showBanner();
})();`;
}
