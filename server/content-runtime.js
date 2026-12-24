/**
 * Browser runtime for `data-cms-slot` (runtime version 6). Runs after the asoldi hydrator.
 *
 * Version 1 pages (no `window.__CMS__`) behave as they always did: the page is filled from `/api/cms/catalog` and
 * `/api/cms/posts`, and an unknown product or post falls back to the first one.
 *
 * A page the server filled (`<html data-cms-ssr>`) is left alone: the runtime only refreshes the cart badge, and after a
 * client-side navigation (`cms:navigated` on window) the listings too. On a version 2 page (`__CMS__.ssr` or
 * `__CMS__.contract >= 2`) an unknown product or post is never replaced by the first one; its slots are hidden.
 *
 * `window.__CMS__ = {routes, locale, currency, ssr, contract}` is written by the server (`cmsConfigTag`).
 */

/** The `<script>` tag that carries the runtime configuration, or '' when there is none. */
export function cmsConfigTag(config) {
    if (!config || typeof config !== 'object')
        return '';
    const out = {};
    if (config.routes && typeof config.routes === 'object')
        out.routes = config.routes;
    if (typeof config.locale === 'string' && config.locale)
        out.locale = config.locale;
    if (typeof config.currency === 'string' && config.currency)
        out.currency = config.currency;
    if (config.ssr)
        out.ssr = true;
    if (Number.isInteger(config.contract))
        out.contract = config.contract;
    if (!Object.keys(out).length)
        return '';
    const json = JSON.stringify(out)
        .replace(/</g, '\\u003c')
        .replace(/>/g, '\\u003e')
        .replace(/&/g, '\\u0026')
        .split(String.fromCharCode(0x2028)).join('\\u2028')
        .split(String.fromCharCode(0x2029)).join('\\u2029');
    return `<script>window.__CMS__=${json};</script>`;
}

/** The runtime configuration of a seed: routes, locale, currency, contract version and whether the server fills pages. */
export function cmsRuntimeConfig(seed, { ssr = false } = {}) {
    if (!seed || Number(seed.version) < 2)
        return null;
    return {
        routes: seed.routes ? Object.fromEntries(Object.entries(seed.routes).filter(([, value]) => typeof value === 'string')) : {},
        locale: seed.site?.locale || '',
        currency: seed.site?.currency || '',
        ssr: !!ssr,
        contract: Number(seed.contract?.version) || 2,
    };
}

/** The browser script served at /api/cms/content-runtime.js. */
export function contentRuntimeScript() {
    return `(function(){
if (window.__cmsContentRuntime) return; window.__cmsContentRuntime = true;
var SLOT='data-cms-slot';
var WHEN='data-cms-when';
var CFG=window.__CMS__||{};
var V2=!!CFG.ssr||(Number(CFG.contract)||0)>=2;
var ROUTES=CFG.routes||{};
var LOCALE=CFG.locale||'';
var CURRENCY=CFG.currency||'';
var BS=String.fromCharCode(92);
var SPECIAL='.*+?^$'+'{}()|[]/'+BS;
function compact(v){ return String(v==null?'':v).replace(/\\s+/g,' ').trim(); }
function isSsr(){ return document.documentElement.hasAttribute('data-cms-ssr'); }
function escH(s){ return String(s==null?'':s).split('&').join('&amp;').split('<').join('&lt;').split('>').join('&gt;').split('"').join('&quot;'); }
function X(s){ return V2?escH(s):s; }
function badUrl(u){
  var t=''; var raw=String(u==null?'':u);
  for (var i=0;i<raw.length;i++){ if (raw.charCodeAt(i)>32) t+=raw.charAt(i); }
  t=t.toLowerCase();
  return t.indexOf('javascript:')===0 || t.indexOf('vbscript:')===0 || t.indexOf('data:')===0;
}
function safeHtml(html){
  var tpl=document.createElement('template');
  tpl.innerHTML=html;
  var kill=tpl.content.querySelectorAll('script,style,iframe,object,embed,link,meta,base,form,svg,math,noscript');
  for (var i=0;i<kill.length;i++) if (kill[i].parentNode) kill[i].parentNode.removeChild(kill[i]);
  var all=tpl.content.querySelectorAll('*');
  for (var j=0;j<all.length;j++){
    var el=all[j]; var names=[];
    for (var k=0;k<el.attributes.length;k++) names.push(el.attributes[k].name);
    for (var n=0;n<names.length;n++){
      var low=names[n].toLowerCase();
      var url=low==='href' || low==='src' || low==='action' || low==='formaction' || low==='xlink:href';
      if (low.indexOf('on')===0 || low==='style' || low==='srcdoc' || (url && badUrl(el.getAttribute(names[n])))) el.removeAttribute(names[n]);
    }
  }
  var box=document.createElement('div');
  box.appendChild(tpl.content);
  return box.innerHTML;
}
function money(price){
  if (price==null || price==='') return '';
  if (V2 && LOCALE && CURRENCY){
    var amount=typeof price==='number'?price:Number(String(price).replace(/\\s/g,'').replace(',','.'));
    if (isFinite(amount)){ try { return new Intl.NumberFormat(LOCALE,{style:'currency',currency:CURRENCY}).format(amount); } catch(e){} }
  }
  if (typeof price==='number' && isFinite(price)) return price.toLocaleString('nb-NO')+' kr';
  var raw=String(price).trim();
  var n=Number(raw.replace(/\\s/g,'').replace(',','.'));
  if (isFinite(n) && /^-?\\d/.test(raw)) return n.toLocaleString('nb-NO')+' kr';
  return raw;
}
function dateText(when){
  if (V2 && LOCALE){ try { return new Date(when).toLocaleDateString(LOCALE,{dateStyle:'medium',timeZone:'UTC'}); } catch(e){} }
  return new Date(when).toLocaleDateString('nb-NO');
}
function routeHref(key, id, fallback){
  var pattern=ROUTES[key];
  if (!pattern) return fallback;
  return pattern.replace(/:[A-Za-z]+/g, encodeURIComponent(String(id)));
}
function escRe(s){
  var o='';
  for (var i=0;i<s.length;i++){ var c=s.charAt(i); o+=(SPECIAL.indexOf(c)>=0?BS:'')+c; }
  return o;
}
function patternRe(pattern){
  var parts=String(pattern).split(/:[A-Za-z]+/).map(escRe);
  return new RegExp('^'+parts.join('[^/]+')+'/?$');
}
function kindOf(){
  var b=document.getElementsByTagName('body')[0];
  var k=compact(b && (b.getAttribute('data-asoldi-page-kind')||b.getAttribute('data-cms-page-kind')));
  if (k) return k;
  var p=location.pathname.replace(/\\/+$/,'')||'/';
  if (V2){
    if (ROUTES.product && patternRe(ROUTES.product).test(p)) return 'product-page';
    if (ROUTES.blogCategory && patternRe(ROUTES.blogCategory).test(p)) return 'blog-category';
    if (ROUTES.blogPost && patternRe(ROUTES.blogPost).test(p)) return 'blog-post';
    if (ROUTES.productIndex && p===ROUTES.productIndex.replace(/\\/+$/,'')) return 'product-index';
    if (ROUTES.blogIndex && p===ROUTES.blogIndex.replace(/\\/+$/,'')) return 'blog-index';
  }
  if (/^\\/products\\/[^/]+$/.test(p)) return 'product-page';
  if (/^\\/(?:blog\\/category|blogg\\/kategori|blog\\/kategori|blog\\/kategorie)\\/[^/]+$/.test(p)) return 'blog-category';
  if (/^\\/blog\\/[^/]+$/.test(p)) return 'blog-post';
  if (p==='/products') return 'product-index';
  if (p==='/blog') return 'blog-index';
  return '';
}
function lastSeg(){
  var parts=location.pathname.replace(/\\/+$/,'').split('/').filter(Boolean);
  return decodeURIComponent(parts[parts.length-1]||'');
}
function nodes(root, slot){
  root=root||document;
  var q='['+SLOT+'="'+slot+'"]';
  if (root===document) return Array.prototype.slice.call(document.querySelectorAll(q));
  var out=[];
  if (root.getAttribute && root.getAttribute(SLOT)===slot) out.push(root);
  var found=root.querySelectorAll && root.querySelectorAll(q);
  if (found) for (var i=0;i<found.length;i++) out.push(found[i]);
  return out;
}
function setHidden(el, hidden){
  if (hidden){ if (!el.hasAttribute('hidden')) el.setAttribute('hidden','hidden'); }
  else if (el.hasAttribute('hidden')) el.removeAttribute('hidden');
}
function setSlot(root, slot, opts){
  opts=opts||{};
  var els=nodes(root, slot);
  for (var i=0;i<els.length;i++){
    var el=els[i];
    if (opts.show===false){ setHidden(el,true); continue; }
    setHidden(el,false);
    if (opts.src!=null){
      if (el.tagName==='IMG'){ if (el.getAttribute('src')!==opts.src) el.setAttribute('src', opts.src); }
      else el.style.backgroundImage='url('+opts.src+')';
      if (!opts.src) setHidden(el,true);
    }
    if (opts.href!=null){
      if (el.tagName==='A'){ if (el.getAttribute('href')!==opts.href) el.setAttribute('href', opts.href); }
      else { var a=el.querySelector('a'); if (a && a.getAttribute('href')!==opts.href) a.setAttribute('href', opts.href); }
    }
    if (opts.html!=null){ var h=opts.html; if (opts.flow && /^(P|H[1-6]|SPAN|A|LABEL|BUTTON|EM|STRONG|B|I|SMALL)$/.test(el.tagName)) h=h.replace(/<\\/p>\\s*<p>/g,'<br><br>').replace(/^<p>/,'').replace(/<\\/p>$/,''); if (el.innerHTML!==h) el.innerHTML=h; }
    else if (opts.text!=null){ if (el.textContent!==opts.text) el.textContent=opts.text; }
  }
}
function hideAll(root, prefix){
  var all=(root||document).querySelectorAll('['+SLOT+'^="'+prefix+'"]');
  for (var i=0;i<all.length;i++) setHidden(all[i],true);
}
function applyWhen(type){
  var t=compact(type)||'normal';
  var all=document.querySelectorAll('['+WHEN+']');
  for (var i=0;i<all.length;i++){
    var el=all[i];
    var allowed=compact(el.getAttribute(WHEN)).split('|').map(function(s){return s.trim();}).filter(Boolean);
    if (!allowed.length) continue;
    setHidden(el, !(allowed.indexOf(t)>=0 || allowed.indexOf('all')>=0));
  }
}
function catName(product, cats){
  var id=compact(product && product.categoryId);
  if (!id) return '';
  for (var i=0;i<(cats||[]).length;i++) if (String(cats[i].id)===id) return compact(cats[i].name);
  return '';
}
function fillProduct(product, cats, root){
  root=root||document;
  if (!product && V2){ hideAll(root,'product.'); return; }
  var contact=!!(product && product.contactInsteadOfPrice);
  var soldOut=!!(product && product.soldOut);
  var v0=product && product.variants && product.variants[0];
  var priceText=contact?'':(compact(product && product.priceLabel)||money(v0 && v0.price!=null?v0.price:(product && product.price)));
  var compare=contact?'':(v0 && v0.onSale?String(v0.regularPrice):compact(product && product.comparePrice));
  if (V2 && v0){ compare=(!contact && v0.onSale && typeof v0.beforePrice==='number' && v0.beforePrice>v0.price)?String(v0.beforePrice):''; }
  if (root===document) applyWhen(product && product.productType);
  setSlot(root,'product.name',{text:compact(product && product.name)});
  setSlot(root,'product.subtitle',{text:compact(product && product.subtitle),show:!!compact(product && product.subtitle)});
  setSlot(root,'product.image',{src:compact(product && product.imageUrl),show:!!compact(product && product.imageUrl)});
  setSlot(root,'product.price',{text:priceText,show:!contact && !!priceText});
  setSlot(root,'product.comparePrice',{text:compare?money(compare):'',show:!!compare});
  setSlot(root,'product.contactInsteadOfPrice',{text:compact(product && product.cta)||'Kontakt oss',show:contact});
  var descHtml=product && product.descriptionHtml;
  if (descHtml) setSlot(root,'product.description',{html:safeHtml(descHtml),flow:true,show:!!compact(descHtml)});
  else { var desc=compact(product && product.description); setSlot(root,'product.description',{html:desc?'<p>'+X(desc)+'</p>':'',flow:true,show:!!desc}); }
  var included=(product && product.included)||[];
  setSlot(root,'product.included',{html:included.length?'<ul>'+included.map(function(l){return '<li>'+X(compact(l))+'</li>';}).join('')+'</ul>':'',show:included.length>0});
  setSlot(root,'product.allergens',{text:compact(product && product.allergens),show:!!compact(product && product.allergens)});
  var extras=(product && product.extraTexts)||[];
  setSlot(root,'product.extraTexts',{html:extras.length?extras.map(function(l){return '<p>'+X(compact(l))+'</p>';}).join(''):'',show:extras.length>0});
  var options=(product && product.extraOptions)||[];
  setSlot(root,'product.extraOptions',{html:options.length?'<ul>'+options.map(function(o){return '<li>'+X(compact(o.name))+(o.price?' — '+X(money(o.price)):'')+'</li>';}).join('')+'</ul>':'',show:options.length>0});
  var href=routeHref('product', compact(product && product.id), '/products/'+compact(product && product.id));
  var buyHref=product && product.buyable?'/api/cms/shop/product/'+encodeURIComponent(compact(product.id)):href;
  setSlot(root,'product.cta',{text:compact(product && product.cta)||'Kjøp',href:buyHref,show:!contact});
  setSlot(root,'product.stockQty',{text:product && product.stockQty!=='' && product.stockQty!=null?String(product.stockQty):'',show:product && product.stockQty!=='' && product.stockQty!=null});
  setSlot(root,'product.soldOut',{text:soldOut?'Utsolgt':'',show:soldOut});
  var cn=catName(product,cats);
  setSlot(root,'product.category',{text:cn,show:!!cn});
  setSlot(root,'product.href',{href:href});
}
function postBody(post){
  function headingText(s){
    var raw=String(s==null?'':s).replace(/\\s+/g,' ').trim();
    if (!raw || (raw.indexOf('<')<0 && raw.indexOf('>')<0)) return raw;
    return raw.split('&').join('&amp;').split('<').join('&lt;').split('>').join('&gt;').split('"').join('&quot;');
  }
  var blocks=(post && post.blocks)||[];
  return blocks.map(function(b){
    if (b && b.type==='image' && b.url){ if (V2 && badUrl(b.url)) return ''; return '<figure><img src="'+String(b.url).replace(/"/g,'&quot;')+'" alt="'+compact(b.alt).replace(/"/g,'&quot;')+'"></figure>'; }
    if (b && b.type==='heading'){ var lvl=Number(b.level)===3?3:2; return '<h'+lvl+'>'+headingText(b.text)+'</h'+lvl+'>'; }
    if (b && b.type==='quote') return '<blockquote>'+headingText(b.text)+'</blockquote>';
    var raw=String((b && (b.text||b.html))||'');
    return V2?safeHtml(raw):raw;
  }).join('\\n');
}
function coverUrl(post){
  if (post && compact(post.featuredImage)) return compact(post.featuredImage);
  var blocks=(post && post.blocks)||[];
  for (var i=0;i<blocks.length;i++){
    if (blocks[i] && blocks[i].type==='image' && compact(blocks[i].url)) return compact(blocks[i].url);
  }
  return '';
}
function excerpt(post){
  if (post && compact(post.excerpt)) {
    var written=compact(post.excerpt);
    return written.length>160?written.slice(0,159)+'…':written;
  }
  var blocks=(post && post.blocks)||[];
  var first=null;
  for (var i=0;i<blocks.length;i++) if (blocks[i] && blocks[i].type!=='image'){ first=blocks[i]; break; }
  var text=compact(String((first && first.text)||'').replace(/<[^>]+>/g,' '));
  return text.length>160?text.slice(0,159)+'…':text;
}
function fillPost(post){
  if (!post && V2){ hideAll(document,'post.'); return; }
  setSlot(document,'post.title',{text:compact(post && post.title)});
  setSlot(document,'post.slug',{text:compact(post && post.slug)});
  setSlot(document,'post.authorName',{text:compact(post && post.authorName),show:!!compact(post && post.authorName)});
  var when=compact(post && post.publishedAt);
  setSlot(document,'post.publishedAt',{text:when?dateText(when):'',show:!!when});
  var body=postBody(post);
  setSlot(document,'post.body',{html:body,show:!!body});
  setSlot(document,'post.href',{href:routeHref('blogPost', compact((post && post.slug)||(post && post.id)), '/blog/'+compact((post && post.slug)||(post && post.id)))});
}
function cloneListing(items, fillFn, scope){
  scope=scope||document;
  var tpl=scope.querySelector('['+SLOT+'="listing.item"]');
  var empty=scope.querySelector('['+SLOT+'="listing.empty"]');
  if (!tpl) return;
  var parent=tpl.parentNode;
  var html=tpl.outerHTML;
  tpl.parentNode.removeChild(tpl);
  if (!items.length){ if (empty) empty.removeAttribute('hidden'); return; }
  if (empty) empty.setAttribute('hidden','hidden');
  for (var i=0;i<items.length;i++){
    parent.insertAdjacentHTML('beforeend', html);
    var clone=parent.lastElementChild;
    clone.removeAttribute('hidden');
    fillFn(clone, items[i]);
  }
}
function hideExtra(parent){
  if (!parent) return;
  var kids=parent.children;
  for (var i=0;i<kids.length;i++){
    var el=kids[i];
    if (el.getAttribute(SLOT)==='listing.item') continue;
    if (el.querySelector('img') && compact(el.textContent)) el.setAttribute('hidden','hidden');
  }
}
function pickProduct(products){
  var id=lastSeg();
  for (var i=0;i<(products||[]).length;i++){
    if (String(products[i].id)===id) return products[i];
  }
  return V2?null:((products&&products[0])||null);
}
function pickPost(posts){
  var slug=lastSeg();
  for (var i=0;i<(posts||[]).length;i++){
    if (String(posts[i].slug)===slug || String(posts[i].id)===slug) return posts[i];
  }
  return V2?null:((posts&&posts[0])||null);
}
function cartBadge(ssr){
  var m=document.cookie.match(/(?:^|; )asoldi_cart_count=(\\d+)/);
  var n=m?Number(m[1]):0;
  var slots=nodes(document,'cart.count');
  setSlot(document,'cart.count',{text:String(n),show:n>0});
  if (!ssr) setSlot(document,'cart.link',{href:ROUTES.cart||'/api/cms/cart'});
  if (V2 || slots.length || nodes(document,'cart.link').length || !n || document.getElementById('asoldi-cart-fab')) return;
  var a=document.createElement('a');
  a.id='asoldi-cart-fab';
  a.href='/api/cms/cart';
  a.setAttribute('aria-label','Handlekurv ('+n+')');
  a.style.cssText='position:fixed;right:18px;bottom:18px;z-index:2147483000;display:flex;align-items:center;gap:6px;padding:10px 14px;border-radius:999px;background:#111;color:#fff;font:600 15px/1 system-ui,sans-serif;text-decoration:none;box-shadow:0 4px 14px rgba(0,0,0,.25)';
  a.innerHTML='<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="9" cy="20" r="1.5"/><circle cx="18" cy="20" r="1.5"/><path d="M2 3h3l2.7 12.4a2 2 0 0 0 2 1.6h7.6a2 2 0 0 0 2-1.6L21 7H6"/></svg><span>'+n+'</span>';
  document.body.appendChild(a);
}
function fillProductItem(clone, item){
  setSlot(clone,'listing.item.name',{text:compact(item.name)});
  setSlot(clone,'listing.item.image',{src:compact(item.imageUrl),show:!!compact(item.imageUrl)});
  var contact=!!item.contactInsteadOfPrice;
  setSlot(clone,'listing.item.price',{text:contact?(compact(item.cta)||'Kontakt'):(compact(item.priceLabel)||money(item.price)),show:contact||item.price!=null||!!compact(item.priceLabel)});
  var href=routeHref('product', compact(item.id), '/products/'+compact(item.id));
  setSlot(clone,'listing.item.href',{href:href});
  if (clone.tagName==='A') clone.setAttribute('href', href);
}
function fillPostItem(clone, item){
  setSlot(clone,'listing.item.name',{text:compact(item.title)});
  var cover=coverUrl(item);
  setSlot(clone,'listing.item.image',{src:cover,show:!!cover});
  var href=routeHref('blogPost', compact(item.slug), '/blog/'+compact(item.slug));
  setSlot(clone,'listing.item.href',{href:href});
  if (clone.tagName==='A') clone.setAttribute('href', href);
  setSlot(clone,'listing.item.excerpt',{text:excerpt(item),show:!!excerpt(item)});
  var when=compact(item.publishedAt);
  setSlot(clone,'listing.item.date',{text:when?dateText(when):'',show:!!when});
  setSlot(clone,'listing.item.author',{text:compact(item.authorName),show:!!compact(item.authorName)});
}
function listingQuery(root){
  var out={source:'',category:'',ids:[],limit:0};
  var raw=root.getAttribute('data-cms-listing')||'';
  raw.split('&').forEach(function(pair){
    var kv=pair.split('='); var key=kv[0]; var val=decodeURIComponent((kv[1]||'').replace(/\\+/g,' '));
    if (key==='source') out.source=val;
    else if (key==='category') out.category=val;
    else if (key==='ids') out.ids=val.split(',').map(compact).filter(Boolean);
    else if (key==='limit') out.limit=Number(val)||0;
  });
  return out;
}
function selectItems(all, q, isPost, cats){
  var items=(all||[]).slice();
  if (q.ids.length){
    var by={}; items.forEach(function(it){ by[String(isPost?(it.slug||it.id):it.id)]=it; });
    items=q.ids.map(function(id){ return by[id]; }).filter(Boolean);
  }
  if (!isPost && q.category){
    var want=q.category.toLowerCase();
    var ids={}; (cats||[]).forEach(function(c){ if (String(c.id).toLowerCase()===want || compact(c.name).toLowerCase()===want) ids[String(c.id)]=1; });
    items=items.filter(function(it){ return ids[String(it.categoryId)]; });
  }
  if (q.limit) items=items.slice(0,q.limit);
  return items;
}
function fillListingRoots(products, posts, cats){
  var roots=document.querySelectorAll('[data-cms-listing]');
  for (var i=0;i<roots.length;i++){
    var root=roots[i];
    var q=listingQuery(root);
    var isPost=q.source==='posts';
    var items=selectItems(isPost?posts:products, q, isPost, cats);
    var extras=root.querySelectorAll('[data-cms-listing-extra]');
    if (items.length) for (var e=0;e<extras.length;e++) extras[e].parentNode.removeChild(extras[e]);
    cloneListing(items, isPost?fillPostItem:fillProductItem, root);
  }
}
function fillPinned(products, cats){
  var els=document.querySelectorAll('[data-cms-item]');
  for (var i=0;i<els.length;i++){
    var el=els[i];
    var m=/^product:([\\w-]+)$/.exec(el.getAttribute('data-cms-item')||'');
    if (!m) continue;
    var found=null;
    for (var j=0;j<(products||[]).length;j++) if (String(products[j].id)===m[1]) found=products[j];
    if (!found){ if (el.getAttribute('data-cms-missing')!=='keep') setHidden(el,true); continue; }
    setHidden(el,false);
    fillProduct(found, cats, el);
    fillProductItem(el, found);
  }
}
function emitCommerce(detail){
  try {
    var q = window.__cmsCommerce;
    if (!q || typeof q.length === 'number') {
      if (!q) q = window.__cmsCommerce = [];
      q.push(detail);
    } else if (typeof q.push === 'function') q.push(detail);
    document.dispatchEvent(new CustomEvent('cms:commerce', { detail: detail }));
  } catch (e) {}
}
function cleanPath(){
  var p = location.pathname || '/';
  while (p.length > 1 && p.charAt(p.length - 1) === '/') p = p.slice(0, -1);
  return p;
}
function commerceSignals(){
  try {
    var kind = kindOf();
    var path = cleanPath();
    var orderLink = document.querySelector('a[href*="order="]');
    var orderNumber = '';
    if (orderLink) {
      var href = orderLink.getAttribute('href') || '';
      var q = href.split('order=')[1] || '';
      orderNumber = decodeURIComponent((q.split('&')[0] || '').split('#')[0]);
    }
    if ((kind === 'order-confirmation' || path.slice(-16) === '/checkout/return') && orderNumber) {
      emitCommerce({ name: 'purchase', orderNumber: orderNumber, eventId: 'order_' + orderNumber });
    } else if (kind === 'checkout' || path.slice(-9) === '/checkout') {
      emitCommerce({ name: 'begin_checkout' });
    } else if (kind === 'product-page' || kind === 'product-detail') {
      emitCommerce({ name: 'view_item', item: lastSeg() });
    }
  } catch (e) {}
}
function discountNotice(){
  try {
    var search = location.search || '';
    if (search.indexOf('cms_discount=invalid') < 0) return;
    if (document.querySelector('.cms-discount-notice')) return;
    var slot = document.querySelector('[data-cms-slot="cart.count"]');
    if (!slot || !slot.parentNode) return;
    var note = document.createElement('p');
    note.className = 'cms-discount-notice';
    note.textContent = 'This code is not valid.';
    slot.parentNode.insertBefore(note, slot.nextSibling);
  } catch (e) {}
}
function run(mode){
  var ssr=mode!=='nav' && isSsr();
  cartBadge(ssr);
  commerceSignals();
  discountNotice();
  if (ssr) return;
  var kind=kindOf();
  var wantsRoots=V2 && (document.querySelector('[data-cms-listing]') || document.querySelector('[data-cms-item]'));
  if (mode==='nav') { kind=''; if (!wantsRoots) return; }
  if (!kind && !wantsRoots) return;
  var catalogP=fetch('/api/cms/catalog',{credentials:'same-origin'}).then(function(r){return r.ok?r.json():{products:[],categories:[]};}).catch(function(){return {products:[],categories:[]};});
  var postsP=fetch('/api/cms/posts',{credentials:'same-origin'}).then(function(r){return r.ok?r.json():[];}).catch(function(){return [];});
  Promise.all([catalogP, postsP]).then(function(pair){
    var catalog=pair[0]||{};
    var posts=Array.isArray(pair[1])?pair[1]:[];
    var products=catalog.products||[];
    var cats=catalog.categories||[];
    if (wantsRoots){ fillListingRoots(products, posts, cats); fillPinned(products, cats); }
    if (kind==='product-page' || kind==='product-detail') fillProduct(pickProduct(products), cats);
    else if (kind==='blog-post') fillPost(pickPost(posts));
    else if (kind==='product-index' && !(V2 && document.querySelector('[data-cms-listing]'))){
      var tpl=document.querySelector('['+SLOT+'="listing.item"]');
      if (tpl) hideExtra(tpl.parentNode);
      cloneListing(products, fillProductItem);
    } else if (kind==='blog-index' && !(V2 && document.querySelector('[data-cms-listing]'))){
      var tpl2=document.querySelector('['+SLOT+'="listing.item"]');
      if (tpl2) hideExtra(tpl2.parentNode);
      cloneListing(posts, fillPostItem);
    } else if (kind==='blog-category' && !(V2 && document.querySelector('[data-cms-listing]'))){
      var tpl3=document.querySelector('['+SLOT+'="listing.item"]');
      if (tpl3) hideExtra(tpl3.parentNode);
      var want=lastSeg().toLowerCase();
      cloneListing(posts.filter(function(post){
        var list=post && post.categories;
        if (!list || !list.length) return false;
        for (var i=0;i<list.length;i++) if (String(list[i]).toLowerCase()===want) return true;
        return false;
      }), fillPostItem);
    }
  });
}
document.addEventListener('cms:command', function(e){
  var cmd = e.detail && e.detail.command;
  if (cmd === 'cart.add') emitCommerce({ name: 'add_to_cart' });
}, true);
document.addEventListener('submit', function(e){
  var form = e.target;
  var action = (form && form.getAttribute && form.getAttribute('action')) || '';
  if (action.indexOf('/cart/add') >= 0) emitCommerce({ name: 'add_to_cart' });
}, true);
window.__cmsContentRefresh=function(){ run('nav'); };
window.addEventListener('cms:navigated', function(){ run('nav'); });
if (document.readyState==='loading') document.addEventListener('DOMContentLoaded', function(){ run(); });
else run();
})();`;
}
