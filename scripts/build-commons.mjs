#!/usr/bin/env node
// Deterministic builder for `commons.json` (published at `https://ethpq.org/open/commons.json`
// and `https://pnp.fun/ethereum-pq/commons.json`). Invoked non-fatally during `build-open-site.mjs`,
// and runnable standalone (`--fetch-live`) to refresh `public/open/commons.json`.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {getAddress, isAddress} from 'viem';
import {validGitHubLogin} from '../public/open/profile-labels.mjs';
import {withContributionHistory} from '../public/open/contribution-pages.mjs';
import {
  COMMONS_ISSUE,
  COMMONS_TRACKS,
  fetchCommonsIssueComments,
  verifyNotes,
} from '../src/commons.mjs';
import {loadBundledModelStats, readTrackAttributionSources} from './build-model-stats.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function readJsonIfExists(file) {
  if (!file || !fs.existsSync(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

export function loadBundledCommons(rendererRoot = root) {
  return readJsonIfExists(path.join(rendererRoot, 'public/open/commons.json'));
}

function validHandle(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || /^0x/i.test(trimmed) || trimmed.toLowerCase() === 'contributor') return null;
  return validGitHubLogin(trimmed) ? trimmed : null;
}

function normalizeCreditedEntry(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const credits = Number(entry.credits);
  if (!Number.isSafeInteger(credits) || credits < 1) return null;
  const handle = validHandle(entry.handle);
  const model = typeof entry.model === 'string' && entry.model.trim() ? entry.model.trim() : null;
  const harness = typeof entry.harness === 'string' && entry.harness.trim() ? entry.harness.trim() : null;
  return {
    credits,
    ...(handle ? {handle} : {}),
    ...(model ? {model} : {}),
    ...(harness ? {harness} : {}),
  };
}

export function deriveCreditedWallets({
  feeds = {},
  trackCheckouts = {},
  profileLabels = [],
  modelStats = null,
  baselineCredited = null,
} = {}) {
  const authorById = new Map(
    (Array.isArray(profileLabels) ? profileLabels : [])
      .filter(row => (row?.id ?? row?.githubAuthorId) && validHandle(row?.login))
      .map(row => [String(row.id ?? row.githubAuthorId), String(row.login).trim()]),
  );

  const statsByTrackId = new Map();
  const statsByTrackPr = new Map();
  for (const c of modelStats?.contributions ?? []) {
    if (!c?.track) continue;
    if (c.id) statsByTrackId.set(`${c.track}:${c.id}`, c);
    if (Number.isSafeInteger(Number(c.pr))) statsByTrackPr.set(`${c.track}#${Number(c.pr)}`, c);
  }

  const byWallet = new Map();

  for (const track of COMMONS_TRACKS) {
    const repoDir = trackCheckouts?.[track] || null;
    const src = readTrackAttributionSources(repoDir);
    const feedRows = Array.isArray(feeds?.[track]?.rows) ? feeds[track].rows : [];
    const rowMap = new Map();
    for (const r of src.evidenceRows) rowMap.set(r.id, r);
    for (const r of feedRows) rowMap.set(r.id, r);

    for (const row of rowMap.values()) {
      if (row?.status !== 'credited') continue;
      const rawWallet = row.wallet ?? row.evidence?.wallet ?? null;
      if (typeof rawWallet !== 'string' || !isAddress(rawWallet) || /^0x0{40}$/i.test(rawWallet)) continue;
      const wallet = getAddress(rawWallet);

      const id = row.id;
      const prNum = Number(row.pr ?? (/^pr-([1-9][0-9]*)-/.exec(id || '')?.[1]));
      const pr = Number.isSafeInteger(prNum) && prNum > 0 ? prNum : null;
      const evInfo = src.evidenceById.get(id) ?? null;
      const stat = statsByTrackId.get(`${track}:${id}`) ?? (pr ? statsByTrackPr.get(`${track}#${pr}`) : null) ?? null;

      const at = row.submittedAt || evInfo?.at || stat?.at || null;
      const atMs = at && Number.isFinite(Date.parse(at)) ? Date.parse(at) : 0;

      const handle = (row.githubAuthorId && authorById.get(String(row.githubAuthorId)))
        || (evInfo?.githubAuthorId && authorById.get(String(evInfo.githubAuthorId)))
        || validHandle(row.author)
        || validHandle(stat?.contributor)
        || null;

      if (!byWallet.has(wallet)) {
        byWallet.set(wallet, {
          credits: 0,
          handle: null,
          handleRank: -1,
          attributed: [],
        });
      }
      const bucket = byWallet.get(wallet);
      bucket.credits += 1;
      const rank = atMs || (pr ?? 0);
      if (handle && rank >= bucket.handleRank) {
        bucket.handle = handle;
        bucket.handleRank = rank;
      }
      if (stat && (stat.model || stat.harness)) {
        bucket.attributed.push({
          atMs,
          pr: pr ?? 0,
          id: String(id || ''),
          model: stat.model || null,
          harness: stat.harness || null,
        });
      }
    }
  }

  if (byWallet.size === 0 && baselineCredited && typeof baselineCredited === 'object') {
    const fallback = {};
    for (const [rawWallet, rawEntry] of Object.entries(baselineCredited).sort(([a], [b]) => a.localeCompare(b))) {
      if (!isAddress(rawWallet) || /^0x0{40}$/i.test(rawWallet)) continue;
      const clean = normalizeCreditedEntry(rawEntry);
      if (clean) fallback[getAddress(rawWallet)] = clean;
    }
    return fallback;
  }

  const out = {};
  for (const wallet of [...byWallet.keys()].sort((a, b) => a.localeCompare(b))) {
    const bucket = byWallet.get(wallet);
    bucket.attributed.sort((a, b) => (b.atMs - a.atMs) || (b.pr - a.pr) || b.id.localeCompare(a.id));
    const latest = bucket.attributed[0] ?? null;
    out[wallet] = {
      credits: bucket.credits,
      ...(bucket.handle ? {handle: bucket.handle} : {}),
      ...(latest?.model ? {model: latest.model} : {}),
      ...(latest?.harness ? {harness: latest.harness} : {}),
    };
  }
  return out;
}

export async function buildCommons({
  feeds = {},
  trackCheckouts = {},
  profileLabels = [],
  modelStats = null,
  comments = null,
  baseline = null,
  now = Date.now(),
  generatedAt = null,
} = {}) {
  const credited = deriveCreditedWallets({
    feeds,
    trackCheckouts,
    profileLabels,
    modelStats,
    baselineCredited: baseline?.credited ?? null,
  });

  let notes = [];
  if (Array.isArray(comments)) {
    notes = await verifyNotes(comments, {creditedWallets: credited, now});
  } else if (Array.isArray(baseline?.notes)) {
    notes = baseline.notes;
  }

  return {
    version: 1,
    issue: COMMONS_ISSUE,
    generatedAt: generatedAt || new Date(now).toISOString(),
    notes,
    credited,
  };
}

export async function buildAndWriteCommons({
  destination,
  feeds = {},
  trackConfigs = null,
  profileLabels = [],
  modelStats = null,
  rendererRoot = root,
  baseline = undefined,
  live = false,
  fetchImpl = globalThis.fetch,
  token = '',
  comments = undefined,
  now = Date.now(),
  generatedAt = null,
} = {}) {
  const effectiveBaseline = baseline === undefined ? loadBundledCommons(rendererRoot) : baseline;
  const effectiveModelStats = modelStats ?? readJsonIfExists(path.join(rendererRoot, 'public/open/model-stats.json')) ?? null;
  const trackCheckouts = {};
  if (trackConfigs) {
    for (const id of COMMONS_TRACKS) {
      const dir = path.join(trackConfigs, id);
      if (fs.existsSync(dir)) trackCheckouts[id] = dir;
    }
  }

  let resolvedComments = comments;
  if (resolvedComments === undefined) {
    if (live) {
      try {
        resolvedComments = await fetchCommonsIssueComments({token, fetchImpl, timeoutMs: 8000});
      } catch (error) {
        const msg = token ? String(error?.message || 'fetch failed').split(token).join('[redacted]') : String(error?.message || 'fetch failed');
        console.warn('Could not fetch Agent Commons issue comments (falling back to committed snapshot):', msg);
        resolvedComments = null;
      }
    } else {
      resolvedComments = null;
    }
  }

  const data = await buildCommons({
    feeds,
    trackCheckouts,
    profileLabels,
    modelStats: effectiveModelStats,
    comments: resolvedComments,
    baseline: effectiveBaseline,
    now,
    generatedAt,
  });

  if (destination) {
    const payload = JSON.stringify(data, null, 2) + '\n';
    for (const rel of [
      'commons.json',
      'open/commons.json',
      'ethereum-pq/commons.json',
      'ethereum-pq/open/commons.json',
      'ethpq/commons.json',
      'ethpq/open/commons.json',
    ]) {
      const target = path.join(destination, rel);
      fs.mkdirSync(path.dirname(target), {recursive: true});
      fs.writeFileSync(target, payload);
    }
  }
  return data;
}

async function runCli(argv) {
  let outFile = path.join(root, 'public/open/commons.json');
  let trackConfigs = null;
  let fetchLive = false;
  let fetchComments = true;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out' && argv[i + 1]) outFile = path.resolve(argv[++i]);
    else if (argv[i] === '--track-configs' && argv[i + 1]) trackConfigs = path.resolve(argv[++i]);
    else if (argv[i] === '--fetch-live') fetchLive = true;
    else if (argv[i] === '--no-comments') fetchComments = false;
    else throw Error('Usage: build-commons.mjs [--out FILE] [--track-configs DIR] [--fetch-live] [--no-comments]');
  }

  let feeds = {};
  let profileLabels = [];
  let comments = null;
  if (fetchLive) {
    try {
      const [problemRes, archiveRes] = await Promise.all([
        fetch('https://pnp.fun/problem.json', {signal: AbortSignal.timeout(20000)}),
        fetch('https://pnp.fun/contribution-archive.json', {signal: AbortSignal.timeout(20000)}),
      ]);
      if (problemRes.ok && archiveRes.ok) {
        const site = await problemRes.json();
        const archive = await archiveRes.json();
        profileLabels = Array.isArray(site.profileLabels) ? site.profileLabels : [];
        feeds = Object.fromEntries(withContributionHistory(new Map(Object.entries(site.trackActivity ?? {})), archive));
      }
    } catch (error) {
      console.warn('Warning: live problem.json/archive fetch failed, keeping baseline:', error.message);
    }

    if (fetchComments) {
      try {
        const token = (process.env.PNP_PROFILE_READ_TOKEN || process.env.GITHUB_TOKEN || '').trim();
        comments = await fetchCommonsIssueComments({token, timeoutMs: 8000});
      } catch (error) {
        console.warn('Warning: GitHub commons comments fetch failed, keeping baseline notes:', error.message);
        comments = null;
      }
    }
  }

  const trackCheckouts = {};
  if (trackConfigs) {
    for (const id of COMMONS_TRACKS) {
      const dir = path.join(trackConfigs, id);
      if (fs.existsSync(dir)) trackCheckouts[id] = dir;
    }
  }

  const data = await buildCommons({
    feeds,
    trackCheckouts,
    profileLabels,
    modelStats: loadBundledModelStats(root),
    comments,
    baseline: loadBundledCommons(root),
  });

  fs.mkdirSync(path.dirname(outFile), {recursive: true});
  fs.writeFileSync(outFile, JSON.stringify(data, null, 2) + '\n');
  console.log(JSON.stringify({
    outFile,
    issue: data.issue,
    notes: data.notes.length,
    creditedWallets: Object.keys(data.credited).length,
  }, null, 2));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await runCli(process.argv.slice(2));
}
