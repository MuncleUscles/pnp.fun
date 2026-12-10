import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {trackIconSvg} from '../scripts/initiative-pages.mjs';

// pnp.fun's home page lists the initiative's tracks inside the ethpq card. Each carries its drawing from ethpq.org,
// put in at build time from the one place the drawings are defined, and one short line on what the track is after.
test('each track in the home card has its drawing and one short line', () => {
  const html = fs.readFileSync(new URL('../public/open/index.html', import.meta.url), 'utf8');
  const start = html.indexOf('<div class="front-grid problem-directory initiative-directory">');
  const directory = html.slice(start, html.indexOf('</div>', start));
  const tracks = [...directory.matchAll(/<article><!-- track icon ([a-z0-9-]+) --><h3><a href="#\/problems\/([a-z0-9-]+)">[^<]+<\/a>(?: <em class="track-new">New<\/em>)?<\/h3><p>([^<]+)<\/p><p class="track-activity" data-activity="([a-z0-9-]+)">/g)];
  assert.equal(tracks.length, (directory.match(/<article>/g) ?? []).length);
  assert.ok(tracks.length >= 6);
  for (const [, icon, link, line, activity] of tracks) {
    assert.equal(icon, link);
    assert.equal(icon, activity);
    const svg = trackIconSvg(icon);
    assert.ok(svg.startsWith('<svg class="track-icon" viewBox="0 0 64 64" aria-hidden="true" focusable="false"><path '), icon);
    assert.ok(line.split(/\s+/).length <= 16, `${icon}: ${line}`);
  }
  assert.equal(trackIconSvg('no-such-track'), '');
});
