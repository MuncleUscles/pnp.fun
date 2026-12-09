import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import map from '../public/open/results-map.json' with {type:'json'};
import audiences from '../public/open/audiences.json' with {type:'json'};
import bounties from '../public/open/bounties.json' with {type:'json'};
import {resultsMapMarkup} from '../public/open/results-map.mjs';
import {audienceRows, helpsMarkup} from '../public/open/audiences.mjs';

const page = fs.readFileSync(new URL('../public/open/initiative-page.mjs', import.meta.url), 'utf8');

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
