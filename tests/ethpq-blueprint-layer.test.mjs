import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import map from '../public/open/results-map.json' with {type:'json'};
import audiences from '../public/open/audiences.json' with {type:'json'};
import bounties from '../public/open/bounties.json' with {type:'json'};
import {resultsMapMarkup} from '../public/open/results-map.mjs';
import {audienceRows, helpsMarkup} from '../public/open/audiences.mjs';

const css = fs.readFileSync(new URL('../public/open/style.css', import.meta.url), 'utf8');
const page = fs.readFileSync(new URL('../public/open/initiative-page.mjs', import.meta.url), 'utf8');
const start = css.indexOf('/* ethpq.org, the blueprint layer');
const layer = css.slice(start);

// Every rule of the layer, with the at-rules it sits in peeled off: [selector list, declarations].
function rules(source) {
  const out = [], text = source.replace(/\/\*[\s\S]*?\*\//g, '');
  let depth = 0, from = 0, selector = '';
  for (let at = 0; at < text.length; at++) {
    if (text[at] === '{') {
      const head = text.slice(from, at).trim();
      if (head.startsWith('@')) { from = at + 1; continue; }
      selector = head; depth = 1; from = at + 1;
      while (depth && ++at < text.length) depth += text[at] === '{' ? 1 : text[at] === '}' ? -1 : 0;
      out.push([selector, text.slice(from, at)]); from = at + 1;
    } else if (text[at] === '}') from = at + 1;
  }
  return out;
}

test('the blueprint layer closes the stylesheet and touches only the ethpq theme', () => {
  assert.ok(start > 0, 'the layer is in the stylesheet');
  const found = rules(layer);
  assert.ok(found.length > 60, 'the layer was read as rules');
  for (const [selectors] of found) for (const selector of selectors.split(/,(?![^()]*\))/)) assert.match(selector.trim(), /^(:root)?\.theme-ethpq(?![\w-])/, selector.trim());
});

test('the layer brings in no picture and no font: it is drawn from the site’s own tokens', () => {
  assert.equal(/url\(/.test(layer), false);
  assert.equal(/@font-face|@import|font-family/.test(layer), false);
  // The hero keeps the site's wording and the size figure its bytes: the layer places them, it does not redraw them.
  assert.equal(/want-headline|size-row/.test(layer), false);
});

test('from 901 px the menu is one bar that stays at the top, on the static pages and the app alike', () => {
  const wide = layer.slice(layer.indexOf('@media (min-width: 901px) {\n  :root.theme-ethpq { scroll-padding-top'));
  const bar = rules(wide).find(([selector]) => selector === ':root.theme-ethpq :is(.initiative-header, .masthead)');
  assert.ok(bar && /position: sticky; top: 12px;/.test(bar[1]) && /width: fit-content/.test(bar[1]));
  // The line that says where it runs stays in the footer; the bar holds the mark, the name, the links and the button.
  assert.match(wide, /:is\(\.initiative-header, \.masthead\) \.lockup \.run-on \{ display: none; \}/);
});

test('rails and section lines are placed against the page, so they need no viewport units', () => {
  const rail = rules(layer).find(([selector]) => selector === '.theme-ethpq body::before');
  assert.ok(rail && /left: var\(--bp-inset\); right: var\(--bp-inset\)/.test(rail[1]) && /pointer-events: none/.test(rail[1]));
  const line = rules(layer).find(([selector]) => selector.includes('> :is(section, .motto-band)::before'));
  assert.ok(line && /position: absolute/.test(line[1]) && /pointer-events: none/.test(line[1]));
  assert.equal(/\d(vw|vh)\b/.test(rail[1] + line[1].replace(/100vmax/g, '')), false);
});

test('the results map opens on every result: no project type is picked until someone picks one', () => {
  const rows = audienceRows(audiences, map, bounties);
  const helps = helpsMarkup(rows, {research:'research/'});
  assert.equal(helps.split('aria-pressed="false"').length - 1, rows.length);
  assert.equal(helps.includes('aria-pressed="true"'), false);
  const markup = resultsMapMarkup(map);
  assert.match(markup, /<p class="map-showing" hidden>/);
  // The page script only pins a group from a click or a key press, never while it sets the map up.
  assert.match(page, /let pinned = null,/);
  const pins = [...page.matchAll(/\bpin\(\{key:/g)].map(match => page.lastIndexOf('addEventListener(', match.index));
  assert.ok(pins.length >= 2 && pins.every(at => at > 0));
});

// Part two: the pieces the layer needs in the markup. Built once, read by the tests below.
import os from 'node:os';
import path from 'node:path';
import {publishInitiativePages} from '../scripts/initiative-pages.mjs';
const built = (() => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'pnp-layer-'));
  publishInitiativePages(out, 'abc123', undefined, false, undefined, undefined);
  const read = file => fs.readFileSync(path.join(out, file), 'utf8');
  const pages = {home:read('ethpq/index.html'), research:read('ethpq/research/index.html'), changelog:read('ethpq/changelog/index.html'), commons:read('ethpq/commons/index.html'), pnp:read('changelog/index.html')};
  fs.rmSync(out, {recursive:true, force:true});
  return pages;
})();

test('every ethpq page ends on the same footer: the line, three short lists, the name, the fine print', () => {
  for (const html of [built.home, built.research, built.changelog, built.commons]) {
    const foot = /<footer>([\s\S]*?)<\/footer>/.exec(html)[1];
    assert.match(foot, /^<div class="foot-about"><p class="foot-line">For a post-quantum Ethereum\.<\/p><\/div><nav class="foot-links" aria-label="Site">/);
    assert.deepEqual([...foot.matchAll(/<div><p>([^<]+)<\/p>/g)].map(match => match[1]), ['Research', 'Take part', 'Project']);
    assert.match(foot, /<a class="foot-mark" href="[^"]*" aria-label="ethpq home"><span aria-hidden="true">eth<span>pq<\/span><\/span><\/a>/);
    assert.match(foot, /Not affiliated with the Ethereum Foundation\./);
    assert.match(foot, /Judged by GenLayer/);
    // No link twice, nothing that reads as a price, and the wording rules of the page hold here too.
    const links = [...foot.matchAll(/<a [^>]*href="([^"]+)"/g)].map(match => match[1]).filter(href => !/^(\.\.\/|\.\/)?$/.test(href));
    assert.equal(new Set(links).size, links.length, links.join(' '));
    assert.doesNotMatch(foot.replace(/<[^>]+>/g, ' '), /\b(token|price|GEN)\b|royalt|payout|Wave|Season|partner|verif/i);
  }
  // pnp.fun keeps its own footer and gets none of this.
  assert.equal(/foot-links|foot-mark|menu-toggle|motto-actions/.test(built.pnp), false);
});

test('the phone menu is a button that only exists once the script is there to work it', () => {
  for (const html of [built.home, built.research, built.changelog]) {
    assert.match(html, /<button type="button" class="menu-toggle" aria-expanded="false" aria-controls="main-navigation" hidden>Menu<\/button><nav id="main-navigation" aria-label="Main navigation">/);
    const script = /<\/header><script>([\s\S]*?)<\/script>/.exec(html)[1];
    assert.match(script, /b\.hidden=false/);
    assert.match(script, /Escape/);
  }
  // Without the script the button stays hidden and the links stay as they were: the phone rules ask for the button.
  const phone = layer.slice(layer.lastIndexOf('@media (max-width: 900px)'));
  assert.match(phone, /\.menu-toggle:not\(\[hidden\]\) ~ :is\(nav, \.button, \.header-actions\) \{ display: none; \}/);
  assert.equal(/\.menu-toggle(?!:not\(\[hidden\]\))[^{]*~[^{]*nav[^{]*\{[^}]*display: none/.test(phone), false);
});

test('the closing band offers the two next steps on ethpq, and the map turns as a globe there only', () => {
  const actions = /<p class="motto-actions">(.*?)<\/p>/.exec(built.home)[1];
  assert.deepEqual([...actions.matchAll(/>([^<]+)<\/a>/g)].map(match => match[1].replace(/\d+/, 'N')), ['Send my agent at it', 'All N open problems']);
  assert.match(page, /if \(document\.documentElement\.classList\.contains\('theme-ethpq'\)\) resultsGlobe\(/);
  const globe = fs.readFileSync(new URL('../public/open/results-globe.mjs', import.meta.url), 'utf8');
  // The globe is drawn from the map's own dots: it fetches nothing and pins nothing.
  assert.equal(/fetch\(|import\(|\bpin\(/.test(globe), false);
  assert.match(globe, /prefers-reduced-motion|still/);
});
