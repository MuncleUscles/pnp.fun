import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {leadingTarget, ringPlaces} from '../public/open/results-globe.mjs';
import {resultsMapTips} from '../public/open/results-map.mjs';

// A node of the map's hover data is [title, track, target, …]; `changed` lists the nodes changed upstream.
const nodes = targets => targets.map(target => ['', '', target]);

test('the globe opens on the target whose results changed the most upstream', () => {
  assert.equal(leadingTarget({nodes: nodes([0, 1, 1, 2, 1]), changed: [0, 1, 2]}), 1);
  // Results that name no target never lead, however many of them changed.
  assert.equal(leadingTarget({nodes: nodes([-1, -1, -1, 3]), changed: [0, 1, 2, 3]}), 3);
  assert.equal(leadingTarget({nodes: nodes([-1, -1]), changed: [0, 1]}), null);
  // No change upstream, a shared lead, or a list that is not one: the flat map's own middle group stays in front.
  assert.equal(leadingTarget({nodes: nodes([0, 1])}), null);
  assert.equal(leadingTarget({nodes: nodes([0, 1]), changed: []}), null);
  assert.equal(leadingTarget({nodes: nodes([0, 1]), changed: [0, 1]}), null);
  assert.equal(leadingTarget({nodes: nodes([0, 1]), changed: 'x'}), null);
  assert.equal(leadingTarget({nodes: nodes([0, 1]), changed: [7]}), null);
  assert.equal(leadingTarget(undefined), null);
});

test('on the published map that target is EthLib', () => {
  const read = name => JSON.parse(fs.readFileSync(new URL('../public/open/' + name, import.meta.url), 'utf8'));
  const map = read('results-map.json'), goals = read('research-goals.json');
  const changed = goals.tracks.flatMap(track => track.goals.filter(goal => goal.changed).map(goal => ({track: track.id, pr: goal.pr, href: goal.changed})))
    .concat(goals.ported.map(item => ({track: item.track, pr: item.pr, href: item.changed})));
  assert.equal(map.targets[leadingTarget(resultsMapTips(map, {}, changed))].name, 'EthLib');
});

test('the other groups stand in a ring round the one in front, clear of it and of each other', () => {
  const apart = (a, b) => Math.acos(Math.max(-1, Math.min(1, Math.cos(a.turn) * Math.cos(b.turn) + Math.sin(a.turn) * Math.sin(b.turn) * Math.cos(a.around - b.around))));
  for (const [leadHalf, halves] of [[.18, [.34, .21, .18, .16, .16, .2, .12, .12, .11, .08]], [.3, [.3, .3, .3, .3, .3, .3]], [.1, [.05]], [.2, []]]) {
    const others = halves.map((half, index) => ({half, bearing: -3 + index * 6 / Math.max(1, halves.length)}));
    const places = ringPlaces(leadHalf, others);
    assert.equal(places.length, others.length);
    places.forEach((place, index) => {
      // Clear of the group in front, and on the near side of the sphere.
      assert.ok(place.turn - others[index].half > leadHalf, 'clears the middle');
      assert.ok(place.turn + others[index].half < Math.PI / 2, 'stays on the near side');
      places.forEach((other, at) => { if (at > index) assert.ok(apart(place, other) > others[index].half + others[at].half, `groups ${index} and ${at} overlap`); });
    });
    // Every outer edge is on one circle.
    const edges = places.map((place, index) => place.turn + others[index].half);
    if (edges.length) assert.ok(Math.max(...edges) - Math.min(...edges) < 1e-9);
    // The flat map's order round its middle is kept.
    const turned = places.map(place => place.around - (places[0]?.around ?? 0));
    assert.deepEqual([...turned].sort((a, b) => a - b), turned);
  }
});

test('the globe keeps its two per-frame savings: one glow for all lit dots, and no easing in the style sheet', () => {
  const css = fs.readFileSync(new URL('../public/open/style.css', import.meta.url), 'utf8');
  const globe = fs.readFileSync(new URL('../public/open/results-globe.mjs', import.meta.url), 'utf8');
  // A glow filter on each lit dot is redrawn every frame; on the globe one group carries it for all of them.
  assert.ok(css.includes('.theme-ethpq .results-map.globe .map-dots circle.changed { filter: none; }'));
  assert.match(css, /\.theme-ethpq \.results-map\.globe \.map-glow \{ filter: drop-shadow\([^}]+pointer-events: none; \}/);
  assert.ok(globe.includes("glow.setAttribute('class', 'map-glow')"));
  // The rule that holds the easing off must not wait on a class: measured, a conditional one saves nothing.
  assert.ok(css.includes('.theme-ethpq .results-map.globe svg, .theme-ethpq .results-map.globe svg * { transition: none; }'));
  assert.ok(css.includes('.theme-ethpq .results-map.globe .map-dots circle.off { transform: none; }'));
  // The replay's pop-in is drawn by the script instead, and the frame loop stays awake for it.
  assert.ok(globe.includes('popping.set(index, now)') && globe.includes('swaying() || popping()'));
});
