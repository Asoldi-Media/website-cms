(function(){
if (window.__asoldiAnalytics) return; window.__asoldiAnalytics = true;
function rid(){ try { var a=new Uint8Array(12); crypto.getRandomValues(a); return Array.from(a).map(function(b){return b.toString(16).padStart(2,'0');}).join(''); } catch(e){ return String(Math.random()).slice(2)+Date.now(); } }
function read(k){ try { return localStorage.getItem(k)||''; } catch(e){ return ''; } }
function write(k,v){ try { localStorage.setItem(k,v); } catch(e){} }
var vid = read('asoldi_vid') || rid(); write('asoldi_vid', vid);
var sid = read('asoldi_sid') || rid();
var started = Number(read('asoldi_sid_at')||0);
if (!started || Date.now()-started > 30*60*1000) { sid = rid(); started = Date.now(); }
write('asoldi_sid', sid); write('asoldi_sid_at', String(started));
var ctaPath = "";
function norm(p){
  try {
    var u = new URL(p, location.origin);
    var x = u.pathname || '/';
    if (x.length > 1) x = x.replace(/\/+$/,'');
    return x.toLowerCase();
  } catch(e) { return String(p||'').toLowerCase(); }
}
var queue=[]; var sending=false;
function send(events){
  queue = queue.concat(events);
  if (sending) return;
  sending=true;
  var batch=queue.splice(0,20);
  fetch('/api/cms/analytics/collect', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ events: batch }), keepalive:true, credentials:'same-origin' })
    .catch(function(){})
    .then(function(){ sending=false; if (queue.length) send([]); });
}
function ev(type, extra){
  return Object.assign({
    type: type,
    visitorId: vid,
    sessionId: sid,
    path: location.pathname + location.search,
    referrer: document.referrer || '',
    ua: navigator.userAgent || '',
    host: location.host,
    at: new Date().toISOString()
  }, extra||{});
}
send([ev('pageview')]);
var last=Date.now();
setInterval(function(){ if (document.visibilityState==='hidden') return; send([ev('ping',{ ms: Date.now()-last })]); last=Date.now(); }, 15000);
document.addEventListener('visibilitychange', function(){ if (document.visibilityState==='hidden') send([ev('leave',{ ms: Date.now()-last })]); });
function track(el, command){
  var href = (el.getAttribute && el.getAttribute('href')) || '';
  var label = ((el.innerText || '') + ' ' + (el.getAttribute('aria-label') || '')).toLowerCase();
  if (ctaPath && href) {
    try {
      var abs = new URL(href, location.href);
      var n = norm(abs.pathname);
      var c = norm(ctaPath);
      if (n === c || (c !== '/' && n.indexOf(c + '/') === 0)) send([ev('cta', { href: abs.pathname })]);
    } catch (err) {}
  }
  var hrefLow = href.toLowerCase();
  if (command === 'cart.add' || /legg i (handle)?kurv|add to cart|kjøp nå|buy now/.test(label) || (/cart|handlekurv/.test(hrefLow) && !/checkout|kasse/.test(hrefLow))) {
    send([ev('add_to_cart')]);
  }
}
document.addEventListener('click', function(e){
  var el = e.target && e.target.closest && e.target.closest('a,button,[role=button]');
  if (!el) return;
  track(el, '');
}, true);
document.addEventListener('cms:command', function(e){
  var el = e.target; if (!el || !el.getAttribute) return;
  track(el, (e.detail && e.detail.command) || '');
}, true);
})();
