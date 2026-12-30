import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  openNativeConfiguration,
  requireOpenConfiguration,
  STUDIO_META_CACHE_TTL_MS,
  withPolicyGrace,
} from '../src/open-research.mjs';
import {studioRead, readDelay, STUDIO_READ_BUSY} from '../github/studio-overload.mjs';
import {retryBackoffMs} from '../github/runtime.mjs';
import {movedProblem, OLD_POLICY_HASH} from './fixtures/open-v6-moved.mjs';

test('requireOpenConfiguration caches validated config/upgrade state only when cacheTtlMs > 0 and never caches failures', async t => {
  const {problem} = movedProblem(t);
  const config = openNativeConfiguration(problem);
  const upgradeState = {upgrader: problem.deployment.upgrader, current_code_hash: problem.deployment.codeHash, upgrades_frozen: false, code_revision: 1};
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pnp-meta-cache-'));
  t.after(() => fs.rmSync(tmpDir, {recursive: true, force: true}));
  const cacheFile = path.join(tmpDir, 'meta-cache.json');
  const now = Date.parse('2026-12-30T12:00:00Z');
  const scope = 'test-scope-' + Math.random().toString(36).slice(2);

  let calls = 0;
  const read = async method => {
    calls++;
    if (method === 'get_config') return config;
    if (method === 'get_upgrade_state') return upgradeState;
    throw Error('unexpected ' + method);
  };

  // Default (cacheTtlMs = 0) never caches.
  await requireOpenConfiguration(problem, read);
  await requireOpenConfiguration(problem, read);
  assert.equal(calls, 4);

  // Failures are never cached.
  calls = 0;
  await assert.rejects(
    requireOpenConfiguration(problem, async () => { calls++; return {...config, policy: 'f'.repeat(64)}; }, {cacheTtlMs: STUDIO_META_CACHE_TTL_MS, cacheFile, cacheScope: scope, now}),
    /mismatch/,
  );
  assert.equal(calls, 1);

  // Validated result is cached in memory and on disk for cacheTtlMs.
  calls = 0;
  const first = await requireOpenConfiguration(problem, read, {cacheTtlMs: STUDIO_META_CACHE_TTL_MS, cacheFile, cacheScope: scope, now});
  assert.equal(calls, 2);
  assert.deepEqual(first, config);
  const second = await requireOpenConfiguration(problem, read, {cacheTtlMs: STUDIO_META_CACHE_TTL_MS, cacheFile, cacheScope: scope, now: now + 60_000});
  assert.equal(calls, 2);
  assert.deepEqual(second, config);
  assert.ok(fs.existsSync(cacheFile), 'file cache written');

  // After TTL expires, reads again.
  await requireOpenConfiguration(problem, read, {cacheTtlMs: STUDIO_META_CACHE_TTL_MS, cacheFile, cacheScope: scope, now: now + STUDIO_META_CACHE_TTL_MS});
  assert.equal(calls, 4);
});

test('withPolicyGrace caches raw grace response, enforces deadline locally, and never caches RPC failures', async t => {
  const {problem} = movedProblem(t);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pnp-grace-cache-'));
  t.after(() => fs.rmSync(tmpDir, {recursive: true, force: true}));
  const cacheFile = path.join(tmpDir, 'grace-cache.json');
  const now = Date.parse('2026-12-30T12:00:00Z');
  const scope = 'grace-scope-' + Math.random().toString(36).slice(2);
  const untilSec = Math.floor(now / 1000) + 120;

  let calls = 0;
  // RPC failure is never cached.
  const failed = await withPolicyGrace(problem, async () => { calls++; throw Error('rpc down'); }, {now, cacheTtlMs: STUDIO_META_CACHE_TTL_MS, cacheFile, cacheScope: scope});
  assert.equal(failed.gracePolicy, null);
  assert.equal(calls, 1);

  // Subsequent success populates cache.
  const open = await withPolicyGrace(problem, async () => { calls++; return {previous: OLD_POLICY_HASH, until: untilSec, open: true}; }, {now, cacheTtlMs: STUDIO_META_CACHE_TTL_MS, cacheFile, cacheScope: scope});
  assert.equal(open.gracePolicy, OLD_POLICY_HASH);
  assert.equal(calls, 2);

  // Within cache TTL and before deadline: cache hit returns grace policy.
  const cachedOpen = await withPolicyGrace(problem, async () => { calls++; throw Error('should not read'); }, {now: now + 60_000, cacheTtlMs: STUDIO_META_CACHE_TTL_MS, cacheFile, cacheScope: scope});
  assert.equal(cachedOpen.gracePolicy, OLD_POLICY_HASH);
  assert.equal(calls, 2);

  // Within cache TTL but AFTER grace deadline: cache hit still closes grace locally.
  const cachedClosed = await withPolicyGrace(problem, async () => { calls++; throw Error('should not read'); }, {now: now + 180_000, cacheTtlMs: STUDIO_META_CACHE_TTL_MS, cacheFile, cacheScope: scope});
  assert.equal(cachedClosed.gracePolicy, null);
  assert.equal(calls, 2);
});

test('studioRead treats HTTP 429 as busy and retryBackoffMs applies exponential backoff with jitter', async t => {
  await assert.rejects(studioRead(async () => { throw Object.assign(Error('Too Many Requests'), {status: 429}); }), {code: STUDIO_READ_BUSY});
  t.mock.method(Math, 'random', () => 0.5);
  assert.deepEqual([1, 2, 3, 4].map(a => retryBackoffMs(a, {code: STUDIO_READ_BUSY})), [2250, 4500, 9000, 18000]);
  assert.equal(readDelay(10000, Object.assign(Error('timeout'), {name: 'TimeoutError'})), 9000);
});

test('public/open/app.mjs disables background Studio RPC auto-polling while keeping manual refresh and fallback', () => {
  const app = fs.readFileSync(new URL('../public/open/app.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(app, /setInterval\s*\(\s*refreshVisibleFeed/);
  assert.doesNotMatch(app, /addEventListener\s*\(\s*['"]visibilitychange['"]\s*,\s*refreshVisibleFeed/);
  assert.doesNotMatch(app, /addEventListener\s*\(\s*['"]hashchange['"]\s*,\s*refreshVisibleFeed/);
  assert.match(app, /if\(!currentView\?\.snapshot\)await refresh\(\);/);
  assert.match(app, /\$\('refresh-feed'\)\.addEventListener\('click', refreshFeed\);/);
  assert.match(app, /\$\('refresh'\)\.addEventListener\('click',refresh\);\$\('older'\)\.addEventListener\('click',earlier\);/);
});
