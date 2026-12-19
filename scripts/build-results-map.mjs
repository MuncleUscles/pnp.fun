#!/usr/bin/env node
// Deterministic in-memory builder for `results-map.json` + `result-targets.json`.
// Preserves all baseline nodes, coordinates, edges, and target metadata, and appends new
// credited results from live feeds, track `origin/evidence:index.json`, and `research-goals.json`
// (`ported` + settled goals with `changed`) so the map and upstream register never drift.
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NO_LAZY_ENV = {...process.env, GIT_NO_LAZY_FETCH: '1'};
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));

export const RESULTS_MAP_TRACKS = [
  'post-quantum-signatures',
  'keccak-proving',
  'verified-ethereum',
  'pq-evm-blueprints',
  'pq-ratchets',
  'pq-theory',
];

const TRACK_SET = new Set(RESULTS_MAP_TRACKS);

function readJsonIfExists(file) {
  if (!file || !fs.existsSync(file)) return null;
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch { return null; }
}

export function loadBundledResultsMap(rendererRoot = root) {
  return readJsonIfExists(path.join(rendererRoot, 'public/open/results-map.json'))
    ?? readJsonIfExists(path.join(root, 'public/open/results-map.json'));
}

export function loadBundledResultTargets(rendererRoot = root) {
  return readJsonIfExists(path.join(rendererRoot, 'public/open/result-targets.json'))
    ?? readJsonIfExists(path.join(root, 'public/open/result-targets.json'));
}

function normalizeAuthorMap(profileLabels) {
  const map = new Map();
  if (Array.isArray(profileLabels)) {
    for (const row of profileLabels) {
      const id = row?.id ?? row?.githubAuthorId;
      if (id !== undefined && id !== null && typeof row?.login === 'string' && row.login.trim()) {
        map.set(String(id), row.login.trim());
      }
    }
  } else if (profileLabels && typeof profileLabels === 'object') {
    for (const [id, login] of Object.entries(profileLabels)) {
      if (typeof login === 'string' && login.trim()) map.set(String(id), login.trim());
    }
  }
  return map;
}

function resolveGitRef(repoDir, candidates) {
  if (!repoDir || !fs.existsSync(path.join(repoDir, '.git'))) return null;
  for (const candidate of candidates) {
    const check = spawnSync('git', ['-C', repoDir, 'rev-parse', '--verify', '--quiet', `${candidate}^{tree}`], {
      encoding: 'utf8',
      env: NO_LAZY_ENV,
    });
    if (check.status === 0) return candidate;
  }
  return null;
}

function readEvidenceIndexEntries(repoDir) {
  const ref = resolveGitRef(repoDir, ['refs/remotes/origin/evidence', 'refs/heads/evidence']);
  if (!ref) return [];
  const show = spawnSync('git', ['-C', repoDir, 'show', `${ref}:index.json`], {
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    env: NO_LAZY_ENV,
  });
  if (show.status !== 0 || !show.stdout) return [];
  try {
    const parsed = JSON.parse(show.stdout);
    return Array.isArray(parsed?.entries) ? parsed.entries : [];
  } catch {
    return [];
  }
}

function resolveTrackDir(trackConfigs, track) {
  if (!trackConfigs) return null;
  if (typeof trackConfigs === 'string') {
    const dir = path.join(trackConfigs, track);
    return fs.existsSync(dir) ? dir : null;
  }
  if (typeof trackConfigs === 'object' && typeof trackConfigs[track] === 'string') {
    return fs.existsSync(trackConfigs[track]) ? trackConfigs[track] : null;
  }
  return null;
}

function classifyForm(track, evidenceKind) {
  const kind = String(evidenceKind ?? '').toLowerCase();
  if (track === 'pq-ratchets' || kind === 'ratchet' || kind === 'bytecode') return 'bytecode';
  if (kind === 'research-note' || kind === 'note' || kind === 'counterexample' || kind === 'failed-approach') return 'note';
  return 'lean';
}

function parseTimestampMs(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value;
  if (typeof value !== 'string' || !value.trim()) return NaN;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : NaN;
}

export function inferTargetIndex(targets, {title = '', track = '', changed = '', upstream = ''} = {}) {
  const indexByName = new Map((targets ?? []).map((t, i) => [t.name, i]));
  const pick = name => (indexByName.has(name) ? indexByName.get(name) : -1);

  const urls = `${changed || ''} ${upstream || ''}`;
  if (/github\.com\/ethereum\/EthLib\b/i.test(urls)) return pick('EthLib');
  if (/github\.com\/leanEthereum\/leanVM\b/i.test(urls)) return pick('leanVM');
  if (/github\.com\/nconsigny\/EVM-SPHINCs-Parameters\b/i.test(urls)) return pick('SPHINCS- study');
  if (/github\.com\/ZKNoxHQ\/(?:ETHDILITHIUM|ETHFALCON)\b/i.test(urls)) return pick('ML-DSA · Falcon');
  if (/github\.com\/leanEthereum\/leanSpec\b/i.test(urls)) return pick('XMSS · leanSig');

  const text = String(title ?? '');
  if (/\bEIP[- ]?8288\b/i.test(text)) return pick('EIP-8288');
  if (/\bEIP[- ]?8479\b|\bpeerdas\b|\bleanda\b|variable[- ]size\s+blob/i.test(text)) return pick('EIP-8479');
  if (/\bEIP[- ]?8504\b/i.test(text)) return pick('EIP-8504');
  if (/\bEIP[- ]?(?:8141|8298)\b/i.test(text)) return pick('EIP-8141 · 8298');
  if (/\b(?:leanvm|lean-vm|whir|leanpcs|gkr|zkdsl|koalabear|one-prover|recursion|multilinear|sumcheck)\b/i.test(text)) return pick('leanVM');
  if (/\b(?:ethlib|chainconfig|attester\s+slashing|consolidation\s+request|remotesigningapi|eip3076|discv5|whoareyou|uvarint|protobuf|base32|snappy|rlp|ssz|devp2p|fork[- ]choice|beacon|gloas|electra|hegot[aá]|fulu|deneb|capella|bellatrix|altair|phase0|soundness\.md|precompile)\b/i.test(text)) return pick('EthLib');
  if (/\b(?:sphincs|fors\+c|pors\+fp|wots\+c|fors|pors|wots)\b/i.test(text)) return pick('SPHINCS- study');
  if (/\b(?:keccak|shake256|fips[- ]?202|chi[- ]?layer|rho[- ]?pi|theta[- ]?step|iota[- ]?round)\b/i.test(text)) return pick('Keccak-256');
  if (/\b(?:falcon|ethfalcon|ml-dsa|mldsa|dilithium|ethdilithium|ntt(?:fw|inv)?(?:64|256|512)|bitunpack|aerie)\b/i.test(text)) return pick('ML-DSA · Falcon');
  if (/\b(?:xmss|leansig|leanxmss|top-bottom|poseidon2|ots\.golf|optimalots)\b/i.test(text)) return pick('XMSS · leanSig');

  if (track === 'pq-evm-blueprints' && /\b(?:ethlib|evm|consensus|networking|p2p|execution|validator|slashing|gossip|blob|frame|opcode|gas|trie|sstore|json-rpc|engine|builder|relay|codec|decode|encode)\b/i.test(text)) {
    return pick('EthLib');
  }
  if (track === 'keccak-proving') return pick('Keccak-256');
  return -1;
}

function round1(value) {
  return Math.round(value * 10) / 10;
}

function clamp(value, lo, hi) {
  return Math.max(lo, Math.min(hi, value));
}

function computeClusterCentroids(baselineNodes, layout, targets) {
  const sums = new Map();
  for (let i = 0; i < baselineNodes.length; i++) {
    const t = baselineNodes[i].target;
    const pt = layout.xy[i];
    if (!pt) continue;
    const cur = sums.get(t) ?? {x: 0, y: 0, n: 0};
    cur.x += pt[0];
    cur.y += pt[1];
    cur.n += 1;
    sums.set(t, cur);
  }
  const labelByName = new Map((layout.labels ?? []).map(l => [l.name, l]));
  const centroids = new Map();
  for (const t of [-1, ...targets.map((_, i) => i)]) {
    const s = sums.get(t);
    if (s && s.n > 0) {
      centroids.set(t, [s.x / s.n, s.y / s.n]);
    } else {
      const name = t >= 0 ? targets[t]?.name : 'No named target';
      const label = labelByName.get(name);
      centroids.set(t, label ? [label.x, label.y] : [layout.w / 2, layout.h / 2]);
    }
  }
  return centroids;
}

function placeInLayout(layout, centroids, targetIdx, rankInCluster) {
  const [cx, cy] = centroids.get(targetIdx) ?? [layout.w / 2, layout.h / 2];
  const pad = Math.max(16, Math.ceil((layout.base + layout.grow) * 2));
  const step = layout.base * 2.4;
  const maxR = Math.min(layout.w, layout.h) * 0.22;
  const rawR = step * Math.sqrt(rankInCluster + 1);
  const r = rawR <= maxR ? rawR : (step + ((rawR - step) % Math.max(step, maxR - step)));
  const theta = rankInCluster * GOLDEN_ANGLE + (targetIdx + 2) * 0.6180339887;
  const x = round1(clamp(cx + r * Math.cos(theta), pad, layout.w - pad));
  const y = round1(clamp(cy + r * Math.sin(theta), pad, layout.h - pad));
  return [x, y];
}

function deriveResultTargets(map, baselineTargets) {
  const tracks = {};
  if (baselineTargets?.tracks && typeof baselineTargets.tracks === 'object') {
    for (const [track, prs] of Object.entries(baselineTargets.tracks)) {
      tracks[track] = {...prs};
    }
  }
  for (const track of RESULTS_MAP_TRACKS) {
    if (!tracks[track]) tracks[track] = {};
  }
  for (const node of map.nodes) {
    if (node.target >= 0 && map.targets[node.target]) {
      if (!tracks[node.track]) tracks[node.track] = {};
      tracks[node.track][String(node.pr)] = map.targets[node.target].name;
    }
  }
  return {generated: map.generated, tracks};
}

export function validateResultsMap(map, resultTargets) {
  const {counts, nodes, edges, targets, layouts} = map;
  if (nodes.length !== counts.results) throw Error(`results-map invariant failed: nodes.length (${nodes.length}) !== counts.results (${counts.results})`);
  if (counts.lean + counts.note + counts.bytecode !== counts.results) throw Error('results-map invariant failed: form counts do not sum to results');
  if (edges.length !== counts.links) throw Error(`results-map invariant failed: edges.length (${edges.length}) !== counts.links (${counts.links})`);
  for (const [a, b] of edges) {
    if (!Number.isInteger(a) || !Number.isInteger(b) || a === b || a < 0 || b < 0 || a >= nodes.length || b >= nodes.length) {
      throw Error(`results-map invariant failed: invalid edge [${a}, ${b}]`);
    }
  }
  const targetSum = targets.reduce((sum, t) => sum + t.results, 0);
  if (targetSum + counts.untargeted !== counts.results) {
    throw Error(`results-map invariant failed: target sum (${targetSum}) + untargeted (${counts.untargeted}) !== results (${counts.results})`);
  }
  for (const [name, layout] of [['wide', layouts.wide], ['tall', layouts.tall]]) {
    if (layout.xy.length !== nodes.length) throw Error(`results-map invariant failed: ${name}.xy.length (${layout.xy.length}) !== nodes.length (${nodes.length})`);
    for (const [x, y] of layout.xy) {
      if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x > layout.w || y > layout.h) {
        throw Error(`results-map invariant failed: ${name} point [${x}, ${y}] out of bounds [0..${layout.w}, 0..${layout.h}]`);
      }
    }
  }
  if (resultTargets) {
    const names = new Set(targets.map(t => t.name));
    for (const [track, prs] of Object.entries(resultTargets.tracks ?? {})) {
      for (const [pr, name] of Object.entries(prs)) {
        if (!names.has(name) || !/^\d+$/.test(pr)) {
          throw Error(`result-targets invariant failed: invalid entry ${track}#${pr} -> ${name}`);
        }
      }
    }
  }
}

export function buildResultsMap({
  feeds = {},
  trackConfigs = null,
  profileLabels = [],
  bricksIndex = null,
  goals = null,
  baseline = undefined,
  resultTargetsBaseline = undefined,
  rendererRoot = root,
  generatedAt = null,
} = {}) {
  const effectiveBaseline = baseline === undefined ? loadBundledResultsMap(rendererRoot) : baseline;
  const effectiveTargetsBaseline = resultTargetsBaseline === undefined ? loadBundledResultTargets(rendererRoot) : resultTargetsBaseline;
  if (!effectiveBaseline || !Array.isArray(effectiveBaseline.nodes)) {
    throw Error('Baseline results-map.json is required to build live results map');
  }

  const authorById = normalizeAuthorMap(profileLabels);
  const baselineIndexByKey = new Map();
  for (let i = 0; i < effectiveBaseline.nodes.length; i++) {
    const n = effectiveBaseline.nodes[i];
    baselineIndexByKey.set(`${n.track}#${Number(n.pr)}`, i);
  }

  const idToTrackPr = new Map();
  const bricksByKey = new Map();
  if (Array.isArray(bricksIndex?.bricks)) {
    for (const brick of bricksIndex.bricks) {
      if (!TRACK_SET.has(brick?.track)) continue;
      const pr = Number(brick.pr);
      if (Number.isSafeInteger(pr) && pr > 0) {
        const key = `${brick.track}#${pr}`;
        if (brick.id) idToTrackPr.set(`${brick.track}:${brick.id}`, key);
        if (!bricksByKey.has(key)) bricksByKey.set(key, brick);
      }
    }
  }

  const candidates = new Map();
  const upsertCandidate = (track, prNum, patch) => {
    if (!TRACK_SET.has(track)) return;
    const pr = Number(prNum);
    if (!Number.isSafeInteger(pr) || pr <= 0) return;
    const key = `${track}#${pr}`;
    if (patch.id) idToTrackPr.set(`${track}:${patch.id}`, key);
    if (baselineIndexByKey.has(key)) return;
    const existing = candidates.get(key) ?? {
      track,
      pr,
      title: '',
      atMs: NaN,
      by: '',
      evidenceKind: '',
      changed: '',
      upstream: '',
      dependencyIds: new Set(),
    };
    if (patch.title && !existing.title) existing.title = String(patch.title).trim();
    const ms = parseTimestampMs(patch.at);
    if (Number.isFinite(ms) && (!Number.isFinite(existing.atMs) || ms < existing.atMs)) existing.atMs = ms;
    if (patch.by && !existing.by) existing.by = String(patch.by).trim();
    if (patch.evidenceKind && !existing.evidenceKind) existing.evidenceKind = String(patch.evidenceKind).trim();
    if (patch.changed && !existing.changed) existing.changed = String(patch.changed).trim();
    if (patch.upstream && !existing.upstream) existing.upstream = String(patch.upstream).trim();
    for (const dep of patch.dependencyIds ?? []) {
      if (typeof dep === 'string' && dep.trim()) existing.dependencyIds.add(dep.trim());
    }
    candidates.set(key, existing);
  };

  // (a) Live feeds[track].rows
  for (const track of RESULTS_MAP_TRACKS) {
    const rows = Array.isArray(feeds?.[track]?.rows) ? feeds[track].rows : [];
    for (const row of rows) {
      if (!row) continue;
      const pr = Number(row.pr);
      if (row.id && Number.isSafeInteger(pr) && pr > 0) {
        idToTrackPr.set(`${track}:${row.id}`, `${track}#${pr}`);
      }
      if (row.status !== 'credited') continue;
      const by = (row.githubAuthorId && authorById.get(String(row.githubAuthorId)))
        || row.author
        || row.githubLogin
        || '';
      const deps = Array.isArray(row.dependencyIds)
        ? row.dependencyIds
        : Array.isArray(row.dependencies)
          ? row.dependencies
          : Array.isArray(row.edges)
            ? row.edges.map(e => e?.target).filter(Boolean)
            : [];
      upsertCandidate(track, pr, {
        id: row.id,
        title: row.title,
        at: row.at ?? row.creditedAt ?? row.mergedAt ?? row.updatedAt ?? row.submittedAt ?? null,
        by,
        evidenceKind: row.evidenceKind ?? row.evidence?.evidence_kind ?? '',
        dependencyIds: deps,
      });
    }
  }

  // (b) origin/evidence:index.json in trackConfigs[track]
  for (const track of RESULTS_MAP_TRACKS) {
    const repoDir = resolveTrackDir(trackConfigs, track);
    if (!repoDir) continue;
    for (const entry of readEvidenceIndexEntries(repoDir)) {
      if (!entry) continue;
      const pr = Number(entry.pr);
      if (entry.id && Number.isSafeInteger(pr) && pr > 0) {
        idToTrackPr.set(`${track}:${entry.id}`, `${track}#${pr}`);
      }
      if (entry.status !== 'credited') continue;
      const by = (entry.githubAuthorId && authorById.get(String(entry.githubAuthorId)))
        || entry.author
        || '';
      upsertCandidate(track, pr, {
        id: entry.id,
        title: entry.title,
        at: entry.updatedAt ?? entry.creditedAt ?? entry.completedAt ?? null,
        by,
        evidenceKind: entry.evidenceKind ?? '',
        dependencyIds: Array.isArray(entry.dependencies) ? entry.dependencies : [],
      });
    }
  }

  // (c) goals.ported + settled goals.tracks entries with `changed`
  if (goals && typeof goals === 'object') {
    for (const item of Array.isArray(goals.ported) ? goals.ported : []) {
      if (!item || !TRACK_SET.has(item.track)) continue;
      upsertCandidate(item.track, item.pr, {
        title: item.short || '',
        by: item.by || '',
        changed: item.changed || '',
        upstream: item.upstream || '',
      });
    }
    for (const trackEntry of Array.isArray(goals.tracks) ? goals.tracks : []) {
      if (!trackEntry || !TRACK_SET.has(trackEntry.id)) continue;
      for (const goal of Array.isArray(trackEntry.goals) ? trackEntry.goals : []) {
        if (!goal || (goal.state !== 'proved' && goal.state !== 'refuted') || !goal.changed) continue;
        upsertCandidate(trackEntry.id, goal.pr, {
          title: goal.short || goal.plain || '',
          by: goal.by || '',
          changed: goal.changed || '',
          upstream: goal.upstream || '',
        });
      }
    }
  }

  // If no new nodes were found, return the baseline intact.
  if (candidates.size === 0) {
    return {
      resultsMap: effectiveBaseline,
      resultTargets: effectiveTargetsBaseline ?? deriveResultTargets(effectiveBaseline, null),
    };
  }

  // Enrich candidates from bricksIndex (author, title, timestamp, dependencies).
  for (const [key, cand] of candidates) {
    const brick = bricksByKey.get(key);
    if (!brick) continue;
    if (!cand.title && brick.title) cand.title = String(brick.title).trim();
    if (!cand.by && brick.author) cand.by = String(brick.author).trim();
    if (!Number.isFinite(cand.atMs) && brick.submittedAt) {
      const ms = parseTimestampMs(brick.submittedAt);
      if (Number.isFinite(ms)) cand.atMs = ms;
    }
    if (!cand.evidenceKind) cand.evidenceKind = 'formal';
    for (const dep of brick.dependencies ?? []) {
      if (typeof dep === 'string' && dep.trim()) cand.dependencyIds.add(dep.trim());
    }
  }

  const firstMs = parseTimestampMs(effectiveBaseline.first);
  const baselineLastMs = parseTimestampMs(effectiveBaseline.last);
  const generatedAtMs = parseTimestampMs(generatedAt);
  let maxMs = Number.isFinite(baselineLastMs) ? baselineLastMs : 0;
  if (Number.isFinite(generatedAtMs) && generatedAtMs > maxMs) maxMs = generatedAtMs;
  for (const cand of candidates.values()) {
    if (Number.isFinite(cand.atMs) && cand.atMs > maxMs) maxMs = cand.atMs;
  }

  const fallbackNewMs = Number.isFinite(maxMs) && maxMs > 0 ? maxMs : Date.now();
  const sortedCandidates = [...candidates.values()].sort((a, b) => {
    const ta = Number.isFinite(a.atMs) ? a.atMs : fallbackNewMs;
    const tb = Number.isFinite(b.atMs) ? b.atMs : fallbackNewMs;
    return ta - tb || a.track.localeCompare(b.track) || a.pr - b.pr;
  });

  // Clone baseline structures without mutating inputs.
  const nodes = effectiveBaseline.nodes.map(n => ({...n}));
  const edges = effectiveBaseline.edges.map(([a, b]) => [a, b]);
  const targets = effectiveBaseline.targets.map(t => ({...t}));
  const layouts = {
    wide: {
      ...effectiveBaseline.layouts.wide,
      xy: effectiveBaseline.layouts.wide.xy.map(([x, y]) => [x, y]),
      labels: effectiveBaseline.layouts.wide.labels.map(l => ({...l})),
    },
    tall: {
      ...effectiveBaseline.layouts.tall,
      xy: effectiveBaseline.layouts.tall.xy.map(([x, y]) => [x, y]),
      labels: effectiveBaseline.layouts.tall.labels.map(l => ({...l})),
    },
  };

  const wideCentroids = computeClusterCentroids(effectiveBaseline.nodes, effectiveBaseline.layouts.wide, targets);
  const tallCentroids = computeClusterCentroids(effectiveBaseline.nodes, effectiveBaseline.layouts.tall, targets);
  const clusterAppendedCount = new Map();
  const nodeIndexByKey = new Map(baselineIndexByKey);
  const newNodeEntries = [];

  for (const cand of sortedCandidates) {
    const key = `${cand.track}#${cand.pr}`;
    const target = inferTargetIndex(targets, {
      title: cand.title,
      track: cand.track,
      changed: cand.changed,
      upstream: cand.upstream,
    });
    const form = classifyForm(cand.track, cand.evidenceKind);
    const tsMs = Number.isFinite(cand.atMs) ? cand.atMs : fallbackNewMs;
    const t = Number.isFinite(firstMs) ? Math.max(0, Math.round((tsMs - firstMs) / 60000)) : 0;
    const nodeIdx = nodes.length;
    const node = {
      title: (cand.title || `${cand.track}#${cand.pr}`).slice(0, 180),
      track: cand.track,
      target,
      form,
      pr: cand.pr,
      by: cand.by || 'contributor',
      used: 0,
      t,
    };
    nodes.push(node);
    nodeIndexByKey.set(key, nodeIdx);
    newNodeEntries.push({nodeIdx, cand});

    const rank = clusterAppendedCount.get(target) ?? 0;
    clusterAppendedCount.set(target, rank + 1);
    layouts.wide.xy.push(placeInLayout(layouts.wide, wideCentroids, target, rank));
    layouts.tall.xy.push(placeInLayout(layouts.tall, tallCentroids, target, rank));
  }

  // Append new dependency edges [fromIdx, toIdx] (fromIdx builds on toIdx) and recompute `used`.
  const edgeSet = new Set(edges.map(([a, b]) => `${a}:${b}`));
  for (const {nodeIdx, cand} of newNodeEntries) {
    for (const depId of cand.dependencyIds) {
      let depKey = idToTrackPr.get(`${cand.track}:${depId}`);
      if (!depKey) {
        const m = /^pr-(\d+)(?:-|$)/.exec(depId);
        if (m) depKey = `${cand.track}#${Number(m[1])}`;
      }
      if (!depKey) continue;
      const depIdx = nodeIndexByKey.get(depKey);
      if (depIdx === undefined || depIdx === nodeIdx) continue;
      const ek = `${nodeIdx}:${depIdx}`;
      if (edgeSet.has(ek)) continue;
      edgeSet.add(ek);
      edges.push([nodeIdx, depIdx]);
    }
  }

  const usedCounts = new Array(nodes.length).fill(0);
  for (const [, toIdx] of edges) usedCounts[toIdx] += 1;
  for (let i = 0; i < nodes.length; i++) nodes[i].used = usedCounts[i];

  // Recompute counts & per-target stats.
  let lean = 0, note = 0, bytecode = 0, untargeted = 0;
  const allContributors = new Set();
  const targetStats = targets.map(() => ({results: 0, lean: 0, contributors: new Set()}));
  for (const node of nodes) {
    allContributors.add(node.by);
    if (node.form === 'lean') lean += 1;
    else if (node.form === 'note') note += 1;
    else if (node.form === 'bytecode') bytecode += 1;
    if (node.target === -1) {
      untargeted += 1;
    } else if (targetStats[node.target]) {
      targetStats[node.target].results += 1;
      if (node.form === 'lean') targetStats[node.target].lean += 1;
      targetStats[node.target].contributors.add(node.by);
    }
  }
  for (let i = 0; i < targets.length; i++) {
    targets[i].results = targetStats[i].results;
    targets[i].lean = targetStats[i].lean;
    targets[i].contributors = targetStats[i].contributors.size;
  }

  const hasNewerTs = Number.isFinite(maxMs) && (!Number.isFinite(baselineLastMs) || maxMs > baselineLastMs);
  const last = hasNewerTs ? new Date(maxMs).toISOString().slice(0, 16) + 'Z' : effectiveBaseline.last;
  const generated = hasNewerTs ? new Date(maxMs).toISOString().slice(0, 10) : effectiveBaseline.generated;

  const resultsMap = {
    ...effectiveBaseline,
    generated,
    last,
    counts: {
      results: nodes.length,
      contributors: allContributors.size,
      links: edges.length,
      lean,
      note,
      bytecode,
      untargeted,
    },
    targets,
    nodes,
    edges,
    layouts,
  };
  const resultTargets = deriveResultTargets(resultsMap, effectiveTargetsBaseline);
  validateResultsMap(resultsMap, resultTargets);
  return {resultsMap, resultTargets};
}
