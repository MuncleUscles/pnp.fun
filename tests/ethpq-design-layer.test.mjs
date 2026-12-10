import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {ethpqAppShell, publishInitiativePages} from '../scripts/initiative-pages.mjs';

const file = name => fs.readFileSync(new URL(`../public/open/${name}`, import.meta.url), 'utf8');
const css = file('style.css'), design = file('assets/ethpq-design.js'), nav = file('assets/ethpq-nav.js'), page = file('initiative-page.mjs');
const menuAt = css.indexOf('/* ethpq.org, the menu '), layerAt = css.indexOf('/* ethpq.org, the home page layer ');
const menu = css.slice(menuAt, layerAt), layer = css.slice(layerAt);

const rendered = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ethpq-layer-'));
  publishInitiativePages(dir, 'abc123');
  const read = (...parts) => fs.readFileSync(path.join(dir, ...parts, 'index.html'), 'utf8');
  return {home: read('ethpq'), research: read('ethpq', 'research'), changelog: read('changelog')};
};
const htmlTag = html => html.match(/<html[^>]*>/)[0];
const attributes = tag => Object.fromEntries([...tag.matchAll(/ data-([a-z-]+)(?:="([^"]*)")?/g)].map(match => [match[1], match[2] ?? '']));
const kebab = key => key.replace(/[A-Z]/g, letter => '-' + letter.toLowerCase());

// Rules of a stylesheet as [selector list, at-rule it sits in]; comments and @font-face blocks are dropped.
const rules = text => {
  const out = [], clean = text.replace(/\/\*[\s\S]*?\*\//g, '');
  let depth = 0, start = 0, quote = '';
  const stack = [];
  for (let i = 0; i < clean.length; i++) {
    const c = clean[i];
    if (quote) { if (c === quote) quote = ''; continue; }
    if (c === '"' || c === "'") { quote = c; continue; }
    if (c === '{') { const head = clean.slice(start, i).trim(); stack.push(head); if (!head.startsWith('@')) out.push([head, stack.filter(h => h.startsWith('@')).join(' ')]); depth++; start = i + 1; }
    else if (c === '}') { stack.pop(); depth--; start = i + 1; }
    else if (c === ';') start = i + 1;
  }
  assert.equal(depth, 0, 'braces balance');
  return out;
};
const selectors = list => { const out = []; let depth = 0, from = 0; for (let i = 0; i <= list.length; i++) { const c = list[i]; if (c === '(') depth++; else if (c === ')') depth--; else if ((c === ',' && !depth) || i === list.length) { out.push(list.slice(from, i).trim()); from = i + 1; } } return out; };

test('every ethpq page carries the design picks from the start, the same ones the script sets', () => {
  const {home, research, changelog} = rendered();
  const picks = Function(`return ${design.match(/const PICKS = (\{[^}]*\})/)[1]}`)();
  assert.equal(Object.keys(picks).length, 17);
  // One look on every page: the home page, the static pages and the app's shell all carry the same picks.
  const app = ethpqAppShell(fs.readFileSync(new URL('../public/open/index.html', import.meta.url), 'utf8'));
  for (const html of [home, research, app]) {
    const onPage = attributes(htmlTag(html));
    for (const [key, value] of Object.entries(picks)) assert.equal(onPage[kebab(key)], value, key);
  }
  // Only the pages other than the home page are marked for the rules that name their titles and labels.
  assert.equal('inner' in attributes(htmlTag(home)), false);
  assert.ok(htmlTag(research).endsWith(' data-inner>') && htmlTag(app).endsWith(' data-inner>'));
  assert.equal(htmlTag(changelog), '<html lang="en">', 'pnp.fun pages carry nothing');
});

test('the other pages take the home page’s type from the stylesheet alone', () => {
  const at = layer.indexOf('/* ethpq.org, every page but the home page'), block = layer.slice(at);
  assert.ok(at > 0);
  const key = 'html.theme-ethpq:where([data-tone])[data-inner][data-type]';
  const found = rules(block);
  assert.ok(found.length >= 10, String(found.length));
  for (const [list] of found) for (const selector of selectors(list)) assert.ok(selector.startsWith(key), selector);
  // Titles in the serif at regular weight, nothing in capitals, and the column the home page measures by script.
  assert.ok(block.includes(`${key} h1 { font-family: var(--ts-head) !important; font-weight: var(--ts-head-w) !important;`));
  assert.equal(/text-transform: uppercase/.test(block), false);
  assert.ok(block.includes('--grid-w: calc(min(100% - 2 * var(--gutter), 100rem) - 2 * var(--grid-g)); --grid-in: calc(var(--inset) - var(--grid-g));'));
  // The app's header is a different element from the static pages' header; every bar rule names both.
  const before = layer.slice(0, at);
  assert.ok(before.split('.initiative-header.pn-bar').length > 30);
  assert.equal(before.split('.initiative-header.pn-bar').length, before.split('.masthead.pn-bar').length);
  // The inner pages need no script for this: neither script reads or sets the mark.
  assert.equal(design.includes('data-inner') || design.includes('dataset.inner') || nav.includes('data-inner'), false);
});

test('every ethpq page starts with the menu bar marked, and pnp.fun pages do not', () => {
  const {home, research, changelog} = rendered();
  for (const html of [home, research]) {
    assert.ok(htmlTag(html).startsWith('<html lang="en" class="theme-ethpq" data-nav-one data-nav-free'));
    assert.ok(html.includes('<header class="initiative-header pn-bar">'));
    const menuScript = html.indexOf('/assets/ethpq-nav.js?v=abc123" defer></script>'), layerScript = html.indexOf('/assets/ethpq-design.js?v=abc123" defer></script>');
    assert.ok(menuScript > 0 && layerScript > menuScript, 'the menu script, then the layer script');
  }
  assert.ok(changelog.includes('<header class="initiative-header">'));
  assert.ok(!changelog.includes('ethpq-nav.js'));
});

test('the two scripts write no rules into the page: the stylesheet holds them', () => {
  for (const script of [design, nav]) { assert.doesNotMatch(script, /createElement\('style'\)/); assert.doesNotMatch(script, /const css = `/); }
  assert.ok(menuAt > 0 && layerAt > menuAt, 'the menu comes first, then the home page layer, as the scripts ran');
  for (const name of ['.pn-toggle', '.pn-sheet', '.pn-drop', '.pn-logo', '.pn-acts', '.pn-twin']) assert.ok(menu.includes(name), name);
  for (const name of ['.pt-title', '.pt-grid', '.want-headline', '.track-strip', '.pn-bar', '--hero-fs', '--grid-w', '--grid-in']) assert.ok(layer.includes(name), name);
  assert.doesNotMatch(menu + layer, /\$\{/);
});

test('every rule of the home page layer is held to a page with the picks', () => {
  const found = rules(layer.replace(/@font-face\s*\{[^}]*\}/g, ''));
  assert.ok(found.length > 150, String(found.length));
  for (const [list] of found) for (const selector of selectors(list)) {
    // The reticle's own rules need no hold: its element exists only where the script draws it, on the home page.
    if (/^(from|to|\d+%)$/.test(selector) || selector.startsWith('.pt-grid')) continue;
    assert.ok(selector.startsWith('html.theme-ethpq:where([data-tone])'), selector);
  }
  assert.equal(layer.split('html.theme-ethpq').length, layer.split('html.theme-ethpq:where([data-tone])').length);
  assert.equal(css.slice(0, layerAt).includes('.pt-grid'), false, 'nothing outside the layer styles the reticle');
});

test('every rule of the menu is held to the ethpq theme or to the bar its script marks', () => {
  for (const [list] of rules(menu)) for (const selector of selectors(list)) assert.match(selector, /^html(\.theme-ethpq|\[data-nav-|:not\(\[data-nav-ready\]\))/, selector);
});

test('the layer loads its typefaces and pictures from the site itself', () => {
  const faces = [...layer.matchAll(/@font-face\s*\{[^}]*\}/g)].map(match => match[0]);
  assert.equal(faces.length, 3);
  for (const face of faces) {
    const url = face.match(/url\("([^"]+)"\)/)[1];
    assert.match(url, /^assets\/fonts\/[\w-]+\.woff2$/);
    assert.ok(fs.existsSync(new URL(`../public/open/${url}`, import.meta.url)), url);
  }
  assert.ok(fs.existsSync(new URL('../public/open/assets/fonts/Geist-LICENSE.txt', import.meta.url)));
  for (const [, url] of (menu + layer).matchAll(/url\(\s*["']?([^"')]+)/g)) assert.match(url, /^(data:image\/svg\+xml|assets\/|#pq-(dense|hatch)$)/, url.slice(0, 60));
  assert.doesNotMatch(menu + layer, /@import|fonts\.googleapis|fonts\.gstatic/);
});

test('the map measures its label boxes with the layer off, and puts it back', () => {
  const off = page.indexOf("root.removeAttribute('data-tone')"), measure = page.indexOf('getComputedTextLength()'), on = page.indexOf("root.setAttribute('data-tone', tone)");
  assert.ok(off > 0 && off < measure && measure < on);
});

test('titles are tagged as soon as the script runs, not only once every picture has loaded', () => {
  const first = design.indexOf('\n  retitle();'), onLoad = design.indexOf("addEventListener('load', () => { retitle();");
  assert.ok(first > 0 && first < onLoad);
  assert.match(design, /if \(!document\.querySelector\('\.initiative-agent'\)/, 'the script still runs on the home page only');
});

test('the home page keeps its six tracks, its footer line and the hero wording', () => {
  const {home} = rendered();
  const strip = home.match(/<nav class="track-strip"[^>]*>([\s\S]*?)<\/nav>/)[1];
  assert.equal(strip.split('<a ').length - 1, 6);
  assert.ok(home.includes('<p class="foot-line">For a post-quantum Ethereum.</p>'));
  assert.match(home.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' '), /I want your agent\./);
});

test('each track card ends on its number of results, counted from the map’s own file', async () => {
  const {default: map} = await import('../public/open/results-map.json', {with: {type: 'json'}});
  const {home} = rendered();
  const strip = home.match(/<nav class="track-strip"[^>]*>([\s\S]*?)<\/nav>/)[1];
  const cards = [...strip.matchAll(/<a id="track-([a-z0-9-]+)"[^>]*>([\s\S]*?)<\/a>/g)];
  assert.equal(cards.length, 6);
  let total = 0;
  for (const [, id, inner] of cards) {
    const n = map.nodes.filter(node => node.track === id).length; total += n;
    const count = inner.match(/<span class="track-count[^"]*">[\s\S]*<\/span>$/)?.[0];
    assert.ok(count, id + ': the count closes the card');
    if (n) assert.equal(count, `<span class="track-count"><b>${n.toLocaleString('en')}</b> ${n === 1 ? 'result' : 'results'}</span>`, id);
    else assert.equal(count, `<span class="track-count is-new">${inner.includes('class="track-new"') ? 'New track' : 'No results yet'}</span>`, id);
  }
  assert.equal(total, map.nodes.length, 'every result on the map belongs to one of the six tracks');
});

test('every page takes the brand guide’s palette: Line, Cream, Blue and Sheet, with gold left to gas figures', () => {
  const at = layer.indexOf('/* ethpq.org, the brand guide on every page'), block = layer.slice(at, layer.indexOf('/* ethpq.org, every page but the home page'));
  assert.ok(at > 0);
  const key = 'html.theme-ethpq:where([data-tone])[data-tone="dark"]';
  for (const [list] of rules(block)) for (const selector of selectors(list)) assert.ok(selector.startsWith(key), selector);
  // Only the guide's colours are named, and gold is not one of them here.
  const guide = new Set(['#0f0e0d', '#090908', '#181714', '#dcd5c6', '#958e7f', '#35322b', '#554e40', '#5f73d1']);
  const drawn = new Set(['#c4912a', '#d97348', '#5fae7f', '#7488e2', '#1e1c19', '#23211d', '#1a1916', '#161513', '#35322d']);   // attribute values matched in the library's drawing
  for (const colour of block.match(/#[0-9a-f]{6}\b/g)) assert.ok(guide.has(colour) || drawn.has(colour), colour);
  assert.ok(!/var\(--(?:p-)?gold\)|#d9a84a/.test(block) && !/gradient|text-transform|font-style/.test(block));
  assert.ok(block.includes(`${key} { --rule: #35322b; --paper: #dcd5c6; --light: #5f73d1;`));
  for (const rule of ['.flagship .pin { background: #5f73d1; color: #dcd5c6; }', '.lean .nm { color: #dcd5c6; }', '[data-track-accent] { --brick-accent: #5f73d1; }'])
    assert.ok(block.includes(`${key} ${rule}`), rule);
});

test('the cards use the site’s drawings with solid faces, and stay level across a row', () => {
  const at = layer.indexOf('/* The six tracks (Edgars'), block = layer.slice(at, layer.indexOf('/* ethpq.org, the brand guide on every page'));
  assert.ok(at > 0);
  const key = 'html.theme-ethpq:where([data-tone])[data-track-icons="solid"]';
  for (const [list] of rules(block)) for (const selector of selectors(list)) assert.ok(selector.startsWith(key), selector);
  assert.match(design, /trackIcons: 'solid'/);
  assert.ok(block.includes(`${key} .track-strip > a::before { display: none !important; }`), 'the stock icon is off');
  assert.ok(block.includes('path[fill="url(#pq-dense)"] { fill: #7488e2; }') && block.includes('path[fill="url(#pq-hatch)"] { fill: rgba(116, 136, 226, .26); }'), 'no hatching at this size');
  // The count is pinned to the foot of the card wherever cards stand side by side: the three-across grid starts at
  // 701 px, so the one-to-a-row layout (drawing beside the words) must stop at 700 px.
  assert.match(css, /@media \(max-width: 700px\) \{\n  \.track-strip \{ grid-template-columns: 1fr; \}/, 'the base grid is one column up to 700 px');
  const narrow = [...block.matchAll(/@media \(max-width: (\d+)px\)/g)].map(match => Number(match[1]));
  assert.deepEqual(narrow, [700]);
  assert.ok(block.includes('grid-template-rows: auto 1fr auto !important'), 'drawing, words that take the spare room, count');
  assert.ok(css.includes('\n.track-count { display: none; }\n'), 'no count where the layer is not on');
});
