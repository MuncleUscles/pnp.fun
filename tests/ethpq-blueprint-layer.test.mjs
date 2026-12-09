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
  // The hero keeps the site's picture and wording: nothing here restyles the headline or the image.
  assert.equal(/want-headline|initiative-hero\s*>?\s*img|track-strip|size-row/.test(layer), false);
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
