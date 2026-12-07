import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {agentApps, agentAppsMarkup, setAgentAppLinks} from '../public/open/agent-apps.mjs';
import {agentPrompt, agentTracks, initiativeAgentPrompt} from '../public/open/agent-guide.mjs';
import {publishInitiativePages} from '../scripts/initiative-pages.mjs';

const tricky = 'Read https://pnp.fun/changelog.json?a=1&b=2\n\nProve “x + y ≥ 0” & submit — 100% <done> "now" #1';
const param = {claude:'q', codex:'prompt', 'grok-build':'text', antigravity:'prompt'};
const unescape = text => text.replaceAll('&quot;','"').replaceAll('&gt;','>').replaceAll('&lt;','<').replaceAll('&amp;','&');

test('every app link carries the exact instructions', () => {
  assert.deepEqual(agentApps.map(app => app.id), ['claude', 'codex', 'grok-build', 'antigravity']);
  for (const prompt of [tricky, agentPrompt(), initiativeAgentPrompt(), agentPrompt(agentTracks[0])]) {
    for (const app of agentApps) {
      const url = new URL(app.href(prompt));
      assert.equal(url.searchParams.get(param[app.id]), prompt, app.id);
      assert.deepEqual([...url.searchParams.keys()], [param[app.id]], app.id);
    }
  }
  assert.ok(agentApps.find(app => app.id === 'claude').href('x').startsWith('claude://code/new?q='));
  assert.ok(agentApps.find(app => app.id === 'codex').href('x').startsWith('codex://new?prompt='));
  assert.ok(agentApps.find(app => app.id === 'grok-build').href('x').startsWith('https://cursor.com/link/prompt?text='));
  assert.ok(agentApps.find(app => app.id === 'antigravity').href('x').startsWith('antigravity://open?prompt='));
});

test('the longest prompt stays within the apps\' link limits', () => {
  // Claude takes about 14,000 characters and Cursor's web link about 8,000 once encoded.
  for (const app of agentApps) assert.ok(app.href(initiativeAgentPrompt()).length < 8000, app.id);
});

test('the row is escaped markup with one labelled list and the web link in a new tab', () => {
  const html = agentAppsMarkup(tricky, 'x-open-in');
  assert.equal(html.match(/<a class="open-in-app"/g).length, 4);
  assert.ok(html.includes('<p class="open-in-label" id="x-open-in">Open in</p><ul class="open-in-apps" aria-labelledby="x-open-in">'));
  assert.equal(html.match(/target="_blank" rel="noopener"/g).length, 1);
  assert.ok(html.includes('data-app="grok-build" href="https://cursor.com/link/prompt?text=') && html.includes('target="_blank" rel="noopener">Grok Build</a>'));
  assert.ok(!/<done>|"now"/.test(html));
  for (const [, id, href] of html.matchAll(/data-app="([^"]+)" href="([^"]+)"/g))
    assert.equal(new URL(unescape(href)).searchParams.get(param[id]), tricky, id);
});

test('changing the instructions repoints every link', () => {
  const links = agentApps.map(app => ({dataset:{app:app.id}, href:'stale'}));
  links.push({dataset:{app:'unknown'}, href:'kept'});
  setAgentAppLinks({querySelectorAll: selector => (assert.equal(selector, 'a[data-app]'), links)}, tricky);
  for (const [i, app] of agentApps.entries()) assert.equal(links[i].href, app.href(tricky));
  assert.equal(links[4].href, 'kept');
  setAgentAppLinks(null, tricky);
});

test('both agent cards lead with the row, then Copy; the instructions are folded below', () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'pnp-agent-apps-'));
  // The pnp.fun copy is a redirect once the page has moved; ask for the full page to check both.
  publishInitiativePages(out, 'abc123', undefined, true, undefined, undefined, {redirected:false});
  for (const file of ['ethereum-pq/index.html', 'ethpq/index.html']) {
    const html = fs.readFileSync(path.join(out, file), 'utf8');
    const text = html.indexOf('id="pq-agent-instructions"'), row = html.indexOf('class="open-in"'), copy = html.indexOf('id="pq-copy"');
    assert.ok(row > 0 && row < copy && copy < text, file);
    assert.ok(html.slice(copy, text).includes('<details class="fold agent-prompt">'), file);
    assert.ok(html.includes('href="claude://code/new?q=' + encodeURIComponent(initiativeAgentPrompt()) + '"'), file);
    assert.ok(html.includes('aria-labelledby="pq-open-in"'), file);
  }
  fs.rmSync(out, {recursive:true, force:true});
  const template = fs.readFileSync('public/open/index.html', 'utf8');
  assert.ok(template.indexOf('<!-- agent prompt -->') < template.indexOf('<!-- agent apps -->') && template.indexOf('<!-- agent apps -->') < template.indexOf('id="copy"'));
  assert.match(fs.readFileSync('scripts/build-open-site.mjs', 'utf8'), /replace\('<!-- agent apps -->', agentAppsMarkup\(agentPrompt\(\),'open-in'\)\)/);
});
