import test from 'node:test';
import assert from 'node:assert/strict';
import { domainToASCII } from 'node:url';
import { normalizeBlockV2 } from '../server/posts/model.js';
import { sanitizePulled } from '../server/sanitize.js';
import { htmlToPostBlocks } from '../server/seo-sanitize.js';

const routes = ['/', '/kontakt', '/blogg'];
const domains = ['partner.example'];

function blocks(html, extra = {}) {
  return htmlToPostBlocks(html, { allowedExternalDomains: domains, rel: 'noopener nofollow', knownRoutes: routes, ...extra });
}

function htmlOf(list) {
  return list.map((block) => (block.type === 'heading' ? `<h${block.level}>${block.text}</h${block.level}>` : block.text)).join('');
}

test('keeps the allowed tags, known routes, an https allow-list host and the item rel', () => {
  const html = [
    '<h2>Tegn på fukt</h2>',
    '<h3>I kjelleren</h3>',
    '<p>Se etter <strong>mørke</strong> flekker og <em>lukt</em> æøå.</p>',
    '<p>Les <a href="/kontakt" rel="sponsored">kontaktsiden</a>',
    ' og <a href="https://partner.example/rad">partneren</a>.</p>',
    '<ul><li>Lukt</li><li>Flekker</li></ul>',
    '<ol><li>Ett</li></ol>',
  ].join('');
  const list = blocks(html);
  assert.deepEqual(list.map((block) => block.type), ['heading', 'heading', 'text', 'text', 'text', 'text']);
  assert.equal(list[0].level, 2);
  assert.equal(list[0].text, 'Tegn på fukt');
  assert.equal(list[1].level, 3);
  assert.equal(list[2].text.includes('æøå'), true);
  assert.equal(list[2].text.includes('<strong>'), true);
  assert.match(list[3].text, /href="\/kontakt"/);
  assert.match(list[3].text, /href="https:\/\/partner\.example\/rad"/);
  assert.match(list[3].text, /rel="noopener nofollow"/);
  assert.equal(list[3].text.includes('sponsored'), false);
  assert.match(list[4].text, /<ul><li>Lukt<\/li><li>Flekker<\/li><\/ul>/);
  assert.match(list[5].text, /<ol><li>Ett<\/li><\/ol>/);
  assert.deepEqual(list.map((block) => block.id), ['auto-1', 'auto-2', 'auto-3', 'auto-4', 'auto-5', 'auto-6']);

  const again = blocks(htmlOf(list));
  assert.deepEqual(again, list);

  const stored = normalizeBlockV2(list[3], 3, sanitizePulled);
  assert.match(stored.text, /rel="noopener nofollow"/);
  assert.match(stored.text, /href="https:\/\/partner\.example\/rad"/);
  assert.equal(stored.text.includes('sponsored'), false);
  assert.equal(normalizeBlockV2(list[3], 3).text.includes('rel='), false);
  const storedAgain = normalizeBlockV2(stored, 3, sanitizePulled);
  assert.equal(storedAgain.text, stored.text);
});

test('drops unsafe links and keeps their text', () => {
  const html = [
    '<p>',
    '<a href="javascript:alert(1)">skript</a> ',
    '<a href="http://partner.example/rad">http</a> ',
    '<a href="//partner.example/rad">protokoll</a> ',
    '<a href="https://user:pass@partner.example/rad">bruker</a> ',
    '<a href="https://partner.example:8443/rad">port</a> ',
    '<a href="https://partner.example.evil/rad">lignende</a> ',
    '<a href="https://www.partner.example/rad">www</a> ',
    '<a href="/hemmelig">ukjent</a> ',
    '<a href="/kontakt/../admin">opp</a> ',
    '<a href="/kontakt/%2e%2e/admin">kodet</a>',
    '</p>',
  ].join('');
  const [block] = blocks(html);
  assert.equal(block.text.includes('href='), false);
  assert.equal(block.text.includes('javascript'), false);
  assert.equal(block.text.includes('http://'), false);
  for (const word of ['skript', 'http', 'protokoll', 'bruker', 'port', 'lignende', 'www', 'ukjent', 'opp', 'kodet']) {
    assert.equal(block.text.includes(word), true, word);
  }
});

test('drops script and style content, unwraps h1 and ignores an unknown host', () => {
  const [block] = blocks('<h1>Overskrift</h1><script>alert("stjal")</script><style>body{color:red}</style><p>Etter æøå</p><img src="https://partner.example/a.png" alt="kart">');
  const text = htmlOf(blocks('<h1>Overskrift</h1><script>alert("stjal")</script><style>body{color:red}</style><p>Etter æøå</p>'));
  assert.equal(text.includes('stjal'), false);
  assert.equal(text.includes('color'), false);
  assert.equal(text.includes('<h1'), false);
  assert.equal(text.includes('<img'), false);
  assert.equal(text.includes('Overskrift'), true);
  assert.equal(text.includes('æøå'), true);
  assert.equal(block.text.includes('<img'), false);
});

test('an international hostname matches only its own ASCII form', () => {
  const host = 'blåbær.example';
  const ascii = domainToASCII(host);
  const [kept] = blocks(`<p><a href="https://${ascii}/om">bær</a></p>`, { allowedExternalDomains: [host], rel: '' });
  assert.match(kept.text, new RegExp(`href="https://${ascii}/om"`));
  assert.equal(kept.text.includes('rel='), false);
  const [dropped] = blocks(`<p><a href="https://${ascii}.evil/om">bær</a></p>`, { allowedExternalDomains: [host] });
  assert.equal(dropped.text.includes('href='), false);
  assert.equal(dropped.text.includes('bær'), true);
});

test('an unclosed link does not swallow the next block, and only the first external link is kept', () => {
  const [first, rest] = blocks('<p>Start <a href="/kontakt">Kontakt<p>Resten av teksten.</p>');
  assert.match(first.text, /href="\/kontakt"/);
  assert.equal(first.text.includes('Resten'), false);
  assert.equal(rest.text.includes('Resten'), true);
  assert.equal(rest.text.includes('<a'), false);
  const many = blocks('<p><a href="https://a.example/">A</a> og <a href="https://b.example/">B</a></p>', { allowedExternalDomains: ['a.example', 'b.example'] });
  const html = htmlOf(many);
  assert.equal((html.match(/href="https:/g) || []).length, 1);
  assert.equal(html.includes('B'), true);
});

test('without allowedExternalDomains no external link is kept', () => {
  const html = '<p><a href="https://partner.example/rad">ute</a> <a href="/kontakt">inne</a></p>';
  const [block] = htmlToPostBlocks(html, { knownRoutes: routes, rel: 'nofollow' });
  assert.equal(block.text.includes('partner.example'), false);
  assert.equal(block.text.includes('https:'), false);
  assert.match(block.text, /href="\/kontakt"/);
  assert.equal(block.text.includes('ute'), true);
});

test('an open link closes at a tag other than a, strong or em', () => {
  const html = '<p>Start <a href="/kontakt">Kontakt<h4>Del</h4>Resten av teksten.</p>';
  const text = htmlOf(blocks(html));
  assert.match(text, /<a href="\/kontakt">Kontakt<\/a>/);
  assert.equal(text.includes('Resten'), true);
  const anchor = text.match(/<a\b[^>]*>([\s\S]*?)<\/a>/);
  assert.equal(anchor[1].includes('Resten'), false);
});

test('an unclosed strong does not nest the next paragraph', () => {
  const list = blocks('<p><strong>Viktig<p>Resten av teksten.</p><p>Mer tekst.</p>');
  const html = htmlOf(list);
  assert.doesNotMatch(html, /<p>(?:(?!<\/p>)[\s\S])*<p>/);
  assert.equal(html.includes('Resten av teksten'), true);
  assert.equal(html.includes('<strong>Resten'), false);
});
