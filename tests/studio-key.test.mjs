import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {studioEndpoint} from '../github/runtime.mjs';
import {studioReadInterval, withStudioBatchPacing} from '../github/batch-studio-client.mjs';
import {assertNoStudioKey} from '../scripts/build-open-site.mjs';

const key = 'glk_' + 'test0123456789abcdef';

test('a Studio API key is sent as the last segment of the RPC address, and only when one is set', () => {
  assert.equal(studioEndpoint({}), undefined);
  assert.equal(studioEndpoint({STUDIO_API_KEY: ''}), undefined);
  assert.equal(studioEndpoint({STUDIO_API_KEY: key}), 'https://studio.genlayer.com/api/' + key);
  assert.equal(studioEndpoint({STUDIO_API_KEY: key + '\n'}), 'https://studio.genlayer.com/api/' + key);
  for (const bad of ['not-a-key', 'glk_', 'glk_has/slash-and-more', 'glk_has space in it', 'glk_query?x=1aaaaaa']) {
    assert.throws(() => studioEndpoint({STUDIO_API_KEY: bad}), error => !error.message.includes(bad));
  }
});

test('keyed jobs start ten reads a second, anonymous ones one every three seconds, and the gap can be set', () => {
  assert.equal(studioReadInterval({}), 3000);
  assert.equal(studioReadInterval({STUDIO_API_KEY: key}), 100);
  assert.equal(studioReadInterval({STUDIO_API_KEY: key, STUDIO_READ_INTERVAL_MS: ''}), 100);
  assert.equal(studioReadInterval({STUDIO_API_KEY: key, STUDIO_READ_INTERVAL_MS: '250'}), 250);
  assert.equal(studioReadInterval({STUDIO_READ_INTERVAL_MS: '3000'}), 3000);
  for (const bad of ['0', '50', '3001', '1e3', '1000ms', '-500', ' 500']) assert.throws(() => studioReadInterval({STUDIO_READ_INTERVAL_MS: bad}), /100 to 3000/);
});

test('the read queue uses the gap it is given', async () => {
  let clock = 0;
  const waits = [], starts = [];
  const stub = Object.fromEntries(['readContract', 'getTransaction', 'getChainId', 'request', 'writeContract'].map(name => [name, async () => { starts.push(clock); return name; }]));
  const paced = withStudioBatchPacing(stub, {now: () => clock, wait: async ms => { waits.push(ms); clock += ms; }, intervalMs: 250});
  await paced.readContract({}); await paced.readContract({}); await paced.getChainId();
  assert.deepEqual(starts, [0, 250, 500]);
  assert.deepEqual(waits, [250, 250]);
});

test('a site that contains the key is refused, without repeating the key', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-key-'));
  try {
    fs.mkdirSync(path.join(dir, 'ethereum-pq'));
    fs.writeFileSync(path.join(dir, 'index.html'), '<p>clean</p>');
    fs.writeFileSync(path.join(dir, 'ethereum-pq/activity.json'), '{"ok":true}');
    assertNoStudioKey(dir, key);
    assertNoStudioKey(dir, undefined);
    fs.writeFileSync(path.join(dir, 'ethereum-pq/activity.json'), JSON.stringify({error: 'POST https://studio.genlayer.com/api/' + key + ' failed'}));
    assert.throws(() => assertNoStudioKey(dir, key), error => error.message.includes('ethereum-pq/activity.json') && !error.message.includes(key));
  } finally { fs.rmSync(dir, {recursive: true, force: true}); }
});

test('only the build step receives the key, and no published script asks for it by address', () => {
  const yaml = fs.readFileSync('.github/workflows/pages.yml', 'utf8');
  assert.equal(yaml.match(/secrets\.STUDIO_API_KEY/g)?.length, 1);
  assert.match(yaml, /STUDIO_API_KEY: \$\{\{ secrets\.STUDIO_API_KEY \}\}\n {10}STUDIO_READ_INTERVAL_MS: \$\{\{ vars\.STUDIO_READ_INTERVAL_MS \}\}\n {8}run: node scripts\/build-open-site\.mjs /);
  for (const file of fs.readdirSync('public/open').filter(name => name.endsWith('.mjs'))) {
    const source = fs.readFileSync(path.join('public/open', file), 'utf8');
    assert.doesNotMatch(source, /studioEndpoint|github\/runtime\.mjs|glk_/, file);
  }
});
