#!/usr/bin/env node
// Deterministic builder for `bricks.json` (published at `https://ethpq.org/bricks.json` and
// `https://pnp.fun/ethereum-pq/bricks.json`). Invoked automatically during `build-open-site.mjs`,
// and runnable standalone to refresh the offline fallback `public/open/bricks.json`.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {LEAN_BRICK_TRACKS, buildBricksIndex} from '../src/bricks-index.mjs';
import {withContributionHistory} from '../public/open/contribution-pages.mjs';

const execFileAsync = promisify(execFile);

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function loadBundledBricks(rendererRoot = root) {
  const file = path.join(rendererRoot, 'public/open/bricks.json');
  if (!fs.existsSync(file)) return null;
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch { return null; }
}

export function buildAndWriteBricks({
  destination,
  feeds = {},
  trackProblems = {},
  trackConfigs = null,
  profileLabels = [],
  rendererRoot = root,
  baseline = undefined,
  generatedAt = null,
} = {}) {
  const effectiveBaseline = baseline === undefined ? loadBundledBricks(rendererRoot) : baseline;
  const trackCheckouts = {};
  if (trackConfigs) {
    for (const id of LEAN_BRICK_TRACKS) {
      const dir = path.join(trackConfigs, id);
      if (fs.existsSync(dir)) trackCheckouts[id] = dir;
    }
  }
  const index = buildBricksIndex({
    feeds,
    trackProblems,
    trackCheckouts,
    profileLabels,
    baseline: effectiveBaseline,
    generatedAt,
  });
  if (destination) {
    const payload = JSON.stringify(index) + '\n';
    for (const rel of ['bricks.json', 'ethereum-pq/bricks.json', 'ethpq/bricks.json']) {
      const target = path.join(destination, rel);
      fs.mkdirSync(path.dirname(target), {recursive: true});
      fs.writeFileSync(target, payload);
    }
  }
  return index;
}

async function runCli(argv) {
  let outFile = path.join(root, 'public/open/bricks.json');
  let trackConfigs = null;
  let fetchLive = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out' && argv[i + 1]) outFile = path.resolve(argv[++i]);
    else if (argv[i] === '--track-configs' && argv[i + 1]) trackConfigs = path.resolve(argv[++i]);
    else if (argv[i] === '--fetch-live') fetchLive = true;
    else throw Error('Usage: build-bricks-index.mjs [--out FILE] [--track-configs DIR] [--fetch-live]');
  }
  let feeds = {}, profileLabels = [], tempDir = null;
  try {
    if (fetchLive) {
      const [problemRes, archiveRes] = await Promise.all([
        fetch('https://pnp.fun/problem.json', {signal: AbortSignal.timeout(20000)}),
        fetch('https://pnp.fun/contribution-archive.json', {signal: AbortSignal.timeout(20000)}),
      ]);
      if (!problemRes.ok || !archiveRes.ok) throw Error('Failed to fetch live problem.json or contribution-archive.json');
      const site = await problemRes.json();
      const archive = await archiveRes.json();
      profileLabels = Array.isArray(site.profileLabels) ? site.profileLabels : [];
      feeds = Object.fromEntries(withContributionHistory(new Map(Object.entries(site.trackActivity ?? {})), archive));
      if (!trackConfigs) {
        tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pnp-bricks-tracks-'));
        trackConfigs = tempDir;
        await Promise.all(LEAN_BRICK_TRACKS.map(async id => {
          const dir = path.join(tempDir, id);
          await execFileAsync('git', ['clone', '--depth=1', '-b', 'main', `https://github.com/MuncleUscles/${id}.git`, dir]);
          await execFileAsync('git', ['-C', dir, 'fetch', '--depth=1', 'origin', 'research:refs/remotes/origin/research']);
          try {
            await execFileAsync('git', ['-C', dir, 'fetch', '--depth=1', 'origin', 'evidence:refs/remotes/origin/evidence']);
          } catch {}
        }));
      }
    }
    const trackCheckouts = {};
    if (trackConfigs) {
      for (const id of LEAN_BRICK_TRACKS) {
        const dir = path.join(trackConfigs, id);
        if (fs.existsSync(dir)) trackCheckouts[id] = dir;
      }
    }
    const index = buildBricksIndex({
      feeds,
      trackCheckouts,
      profileLabels,
      baseline: loadBundledBricks(root),
    });
    fs.mkdirSync(path.dirname(outFile), {recursive: true});
    fs.writeFileSync(outFile, JSON.stringify(index) + '\n');
    console.log(JSON.stringify({outFile, stats: index.stats, openMilestones: index.openMilestones.length}));
  } finally {
    if (tempDir) fs.rmSync(tempDir, {recursive: true, force: true});
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await runCli(process.argv.slice(2));
}
