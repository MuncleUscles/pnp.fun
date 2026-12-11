#!/usr/bin/env node
// Deterministic builder for `model-stats.json` (published at `https://ethpq.org/model-stats.json`
// and `https://pnp.fun/ethereum-pq/model-stats.json`). Invoked automatically during
// `build-open-site.mjs`, and runnable standalone (`--fetch-live`) to refresh the committed
// Day-1 snapshot `public/open/model-stats.json`.
// Attribution metadata is strictly informational and never affects review or research credit.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFile, spawnSync} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {sha256} from '../src/open-research.mjs';
import {CANONICAL_FAMILIES, CANONICAL_HARNESSES, HARNESS_LABELS, formatHarnessLabel, normalizeAgentAttribution} from '../src/agent-attribution.mjs';
import {withContributionHistory} from '../public/open/contribution-pages.mjs';

const execFileAsync = promisify(execFile);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// The model charts keep the four Lean tracks they were built for; the proof library also covers pq-theory.
export const MODEL_STATS_LEAN_TRACKS = [
  'post-quantum-signatures',
  'keccak-proving',
  'verified-ethereum',
  'pq-evm-blueprints',
];

export const MODEL_STATS_TRACKS = [...MODEL_STATS_LEAN_TRACKS, 'pq-ratchets'];

export const RATCHET_TARGET_FAMILIES = [
  {
    id: 'keccak-f1600',
    label: 'Keccak-f[1600]',
    targets: ['keccak-f1600-24r-evm', 'shake256-keccak-perm-evm', 'keccak24'],
  },
  {
    id: 'ethfalcon',
    label: 'ETHFALCON',
    targets: [
      'ethfalcon-nttfw512-evm',
      'ethfalcon-nttinv512-evm',
      'ethfalcon-normalize512-evm',
      'ethfalcon-core-evm',
      'ethfalcon-ntt64-norm-evm',
    ],
  },
  {
    id: 'ethdilithium',
    label: 'ETHDILITHIUM',
    targets: [
      'ethdilithium-nttfw256-evm',
      'ethdilithium-nttinv256-evm',
      'ethdilithium-bitunpack-evm',
      'mldsa-nttfw256-packed-evm',
      'mldsa-nttinv256-packed-evm',
      'mldsa-unpackz256-packed-evm',
      'mldsa-ntt64-norm-evm',
    ],
  },
  {
    id: 'leansphincs',
    label: 'leanSPHINCS',
    targets: ['leansphincs-144bit-wotsc-leaf-evm', 'sphincs-fors-wots-evm'],
  },
  {
    id: 'leanpcs',
    label: 'leanPCS',
    targets: [
      'leanpcs-gf128-mulfield-coset8-evm',
      'leanpcs-privacy-piop-sumcheck-evm',
      'whir-johnson128-coset8-evm',
      'whir-pcs-fold-evm',
    ],
  },
];

const TRACK_LABELS = {
  'pq-evm-blueprints': 'Blueprints & EthLib',
  'post-quantum-signatures': 'Signatures',
  'keccak-proving': 'Keccak',
  'verified-ethereum': 'Protocol Soundness',
  'pq-ratchets': 'EVM & Circuit Ratchets',
};

const UNIT_BY_METRIC = {exec_gas: 'gas', and_gates: 'AND gates'};
const parseWhole = value => {
  if (typeof value === 'number') return Number.isSafeInteger(value) ? value : NaN;
  const digits = String(value ?? '').replace(/[^0-9]/g, '');
  const n = digits ? Number(digits) : NaN;
  return Number.isSafeInteger(n) ? n : NaN;
};

function readJsonIfExists(file) {
  if (!file || !fs.existsSync(file)) return null;
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch { return null; }
}

export function loadBundledModelStats(rendererRoot = root) {
  return readJsonIfExists(path.join(rendererRoot, 'public/open/model-stats.json'));
}

function loadBundledJson(rendererRoot, rel) {
  return readJsonIfExists(path.join(rendererRoot, rel)) ?? readJsonIfExists(path.join(root, rel));
}

const NO_LAZY_ENV = {...process.env, GIT_NO_LAZY_FETCH: '1'};

function resolveGitRef(repoDir, candidates) {
  if (!repoDir || !fs.existsSync(path.join(repoDir, '.git'))) return null;
  for (const candidate of candidates) {
    const check = spawnSync('git', ['-C', repoDir, 'rev-parse', '--verify', '--quiet', `${candidate}^{tree}`], {encoding: 'utf8', env: NO_LAZY_ENV});
    if (check.status === 0) return candidate;
  }
  return null;
}

function gitBatchReadSpecs(repoDir, specs) {
  const out = new Map();
  if (!specs.length) return out;
  for (let i = 0; i < specs.length; i += 40) {
    const chunk = specs.slice(i, i + 40);
    const batch = spawnSync('git', ['-C', repoDir, 'cat-file', '--batch'], {
      input: chunk.join('\n') + '\n',
      maxBuffer: 128 * 1024 * 1024,
      env: NO_LAZY_ENV,
    });
    if (batch.status !== 0 || !batch.stdout) continue;
    const buf = batch.stdout;
    let offset = 0;
    let specIdx = 0;
    while (offset < buf.length && specIdx < chunk.length) {
      const nl = buf.indexOf(10, offset);
      if (nl < 0) break;
      const header = buf.subarray(offset, nl).toString('utf8');
      offset = nl + 1;
      const spec = chunk[specIdx++];
      if (header.endsWith(' missing')) continue;
      const size = Number(header.split(' ')[2]);
      if (!Number.isSafeInteger(size) || size < 0 || offset + size > buf.length) break;
      out.set(spec, buf.subarray(offset, offset + size));
      offset += size + (buf[offset + size] === 10 ? 1 : 0);
    }
  }
  return out;
}

function readGitCoAuthoredTrailers(repoDir, researchRef) {
  const bySubPath = new Map();
  if (!repoDir || !researchRef || !fs.existsSync(path.join(repoDir, '.git'))) return bySubPath;
  const log = spawnSync(
    'git',
    ['-C', repoDir, 'log', '--grep=Co-Authored-By:', '-i', '--format=COMMIT:%H%n%b===END===', researchRef],
    {encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, env: NO_LAZY_ENV},
  );
  if (log.status !== 0 || !log.stdout) return bySubPath;
  for (const block of log.stdout.split('===END===')) {
    const lines = block.trim().split('\n');
    if (!lines[0]?.startsWith('COMMIT:')) continue;
    const hash = lines[0].slice(7).trim();
    const trailers = lines.slice(1).map(l => l.trim()).filter(l => /^co-authored-by:/i.test(l));
    if (!trailers.length || !/^[0-9a-f]{40}$/.test(hash)) continue;
    const diff = spawnSync('git', ['-C', repoDir, 'diff-tree', '--no-commit-id', '--name-only', '-r', hash], {encoding: 'utf8', env: NO_LAZY_ENV});
    if (diff.status !== 0 || !diff.stdout) continue;
    for (const file of diff.stdout.split('\n').map(s => s.trim())) {
      if (file.startsWith('research/submissions/') && file.endsWith('.json') && !bySubPath.has(file)) {
        bySubPath.set(file, trailers);
      }
    }
  }
  return bySubPath;
}

/**
 * Read submission metadata (`research/submissions/*.json`), small artifact hashes (`<= 64 KB`),
 * `Co-Authored-By:` trailers (when commit history is available), and `origin/evidence` entries
 * from a track checkout. Uses `GIT_NO_LAZY_FETCH=1` so partial clones never make network requests.
 */
export function readTrackAttributionSources(repoDir, {maxBlobBytes = 65536, maxReportBytes = 16 * 1024 * 1024} = {}) {
  const submissionsByPath = new Map();
  const submissionsByArtifactHash = new Map();
  const trailersBySubPath = new Map();
  const evidenceRows = [];
  const evidenceById = new Map();

  if (!repoDir || !fs.existsSync(repoDir)) {
    return {submissionsByPath, submissionsByArtifactHash, trailersBySubPath, evidenceRows, evidenceById};
  }

  // 1. Working tree `research/submissions/` and `research/artifacts/` + `research/notes/`
  const subDir = path.join(repoDir, 'research/submissions');
  if (fs.existsSync(subDir)) {
    for (const name of fs.readdirSync(subDir).filter(n => n.endsWith('.json')).sort()) {
      const rel = `research/submissions/${name}`;
      try {
        const sub = JSON.parse(fs.readFileSync(path.join(subDir, name), 'utf8'));
        submissionsByPath.set(rel, sub);
        const artRel = sub?.evidence?.artifact_path;
        if (typeof artRel === 'string' && /^research\/(?:artifacts|notes)\/[a-z0-9][a-z0-9-]*\.(?:json|md)$/.test(artRel)) {
          const artFile = path.join(repoDir, artRel);
          if (fs.existsSync(artFile) && fs.statSync(artFile).size <= maxReportBytes) {
            submissionsByArtifactHash.set(sha256(fs.readFileSync(artFile)), {path: rel, submission: sub});
          }
        }
      } catch {}
    }
  }

  // 2. Git `origin/research` (or `research`) tree blobs without `-l` or lazy fetches.
  const researchRef = resolveGitRef(repoDir, ['refs/remotes/origin/research', 'refs/heads/research']);
  if (researchRef) {
    const ls = spawnSync('git', ['-C', repoDir, 'ls-tree', '-r', researchRef, '--', 'research'], {
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
      env: NO_LAZY_ENV,
    });
    if (ls.status === 0 && ls.stdout) {
      const oids = [];
      const pathByOid = new Map();
      const artOidByPath = new Map();
      for (const line of ls.stdout.split('\n')) {
        const m = /^\d+\s+blob\s+([0-9a-f]{40})\t(.+)$/.exec(line.trim());
        if (!m) continue;
        const [, oid, rel] = m;
        if (rel.startsWith('research/submissions/') && rel.endsWith('.json')) {
          if (!submissionsByPath.has(rel)) {
            oids.push(oid);
            pathByOid.set(oid, rel);
          }
        } else if (/^research\/(?:artifacts|notes)\/[a-z0-9][a-z0-9-]*\.(?:json|md)$/.test(rel)) {
          oids.push(oid);
          artOidByPath.set(rel, oid);
        }
      }
      const blobs = gitBatchReadSpecs(repoDir, [...new Set(oids)]);
      for (const [oid, rel] of pathByOid) {
        const bytes = blobs.get(oid);
        if (!bytes || bytes.length > maxBlobBytes) continue;
        try {
          submissionsByPath.set(rel, JSON.parse(bytes.toString('utf8')));
        } catch {}
      }
      for (const [rel, sub] of submissionsByPath) {
        const artRel = sub?.evidence?.artifact_path;
        const artOid = typeof artRel === 'string' ? artOidByPath.get(artRel) : null;
        const artBytes = artOid ? blobs.get(artOid) : null;
        if (artBytes && artBytes.length <= maxReportBytes) {
          const hash = sha256(artBytes);
          if (!submissionsByArtifactHash.has(hash)) submissionsByArtifactHash.set(hash, {path: rel, submission: sub});
        }
      }
    }
    for (const [rel, trailers] of readGitCoAuthoredTrailers(repoDir, researchRef)) {
      trailersBySubPath.set(rel, trailers);
    }
  }

  // 3. Git `origin/evidence` (`index.json` + local `reports/<id>.json`) without lazy fetches.
  const evidenceRef = resolveGitRef(repoDir, ['refs/remotes/origin/evidence', 'refs/heads/evidence']);
  if (evidenceRef) {
    const ls = spawnSync('git', ['-C', repoDir, 'ls-tree', '-r', evidenceRef, '--', 'index.json', 'reports'], {
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
      env: NO_LAZY_ENV,
    });
    if (ls.status === 0 && ls.stdout) {
      const oidByPath = new Map();
      for (const line of ls.stdout.split('\n')) {
        const m = /^\d+\s+blob\s+([0-9a-f]{40})\t(.+)$/.exec(line.trim());
        if (m) oidByPath.set(m[2], m[1]);
      }
      const idxOid = oidByPath.get('index.json');
      if (idxOid) {
        const idxBuf = gitBatchReadSpecs(repoDir, [idxOid]).get(idxOid);
        let entries = [];
        try { entries = JSON.parse(idxBuf?.toString('utf8') ?? '{}').entries ?? []; } catch {}
        const credited = entries.filter(e => e && e.status === 'credited' && typeof e.id === 'string');
        const repOids = credited
          .map(e => typeof e.report === 'string' ? oidByPath.get(e.report) : null)
          .filter(Boolean);
        const repBufs = gitBatchReadSpecs(repoDir, repOids);
        for (const e of credited) {
          const repOid = typeof e.report === 'string' ? oidByPath.get(e.report) : null;
          const repBuf = repOid ? repBufs.get(repOid) : null;
          let rep = null;
          if (repBuf && repBuf.length <= maxReportBytes) {
            try { rep = JSON.parse(repBuf.toString('utf8')); } catch {}
          }
          const ev = rep?.attestation?.evidence;
          const recEv = rep?.record?.evidence;
          const ratchet = ev?.ratchet ?? recEv?.ratchet ?? null;
          const submissionPath = typeof ev?.submission_path === 'string' ? ev.submission_path : null;
          const submission = ev?.submission ?? (submissionPath ? submissionsByPath.get(submissionPath) : null) ?? null;
          const artifactHash = ev?.artifact_hash ?? recEv?.artifact_hash ?? null;
          const bundleHash = ev?.bundle_hash ?? recEv?.bundle_hash ?? null;
          const at = rep?.completedAt ?? ev?.comment_created_at ?? e.updatedAt ?? null;
          const githubAuthorId = ev?.github_author_id ?? recEv?.github_author_id ?? null;
          const deps = Array.isArray(e.dependencies)
            ? [...e.dependencies]
            : (Array.isArray(recEv?.dependencies) ? [...recEv.dependencies] : []);
          const info = {
            id: e.id,
            pr: Number(e.pr),
            status: 'credited',
            evidenceKind: e.evidenceKind ?? recEv?.evidence_kind ?? 'formal',
            title: e.title ?? e.id,
            wallet: e.wallet ?? recEv?.wallet ?? null,
            githubAuthorId: githubAuthorId ? String(githubAuthorId) : undefined,
            at,
            submissionPath,
            submission,
            artifactHash,
            bundleHash,
            ratchet: ratchet && typeof ratchet === 'object' ? {
              id: ratchet.id,
              metric: ratchet.metric,
              metricValue: ratchet.metric_value,
            } : null,
            dependencyIds: deps,
            evidence: {
              artifact_hash: artifactHash,
              bundle_hash: bundleHash,
              statement_hash: ev?.statement_hash ?? recEv?.statement_hash ?? null,
              evidence_kind: e.evidenceKind ?? recEv?.evidence_kind ?? 'formal',
            },
          };
          evidenceById.set(e.id, info);
          evidenceRows.push(info);
        }
      }
    }
  }

  return {submissionsByPath, submissionsByArtifactHash, trailersBySubPath, evidenceRows, evidenceById};
}

function matchSubmissionForRow(row, src) {
  if (row?.submission && typeof row.submission === 'object') {
    return {path: row.submissionPath ?? null, submission: row.submission};
  }
  const evInfo = src.evidenceById.get(row.id);
  if (evInfo?.submission) {
    return {path: evInfo.submissionPath ?? null, submission: evInfo.submission};
  }
  const artHash = row?.evidence?.artifact_hash ?? row?.evidence?.bundle_hash ?? row?.bundleHash;
  if (typeof artHash === 'string' && src.submissionsByArtifactHash.has(artHash)) {
    return src.submissionsByArtifactHash.get(artHash);
  }
  if (evInfo?.submissionPath && src.submissionsByPath.has(evInfo.submissionPath)) {
    return {path: evInfo.submissionPath, submission: src.submissionsByPath.get(evInfo.submissionPath)};
  }
  // Deterministic fallback for large ratchet artifacts on shallow partial clones: match unique
  // `(ratchet.id, wallet, title/claim)` across `research/submissions/*.json`.
  const ratchetId = row?.ratchet?.id;
  const wallet = typeof row?.wallet === 'string' ? row.wallet.toLowerCase() : null;
  if (ratchetId && wallet) {
    const matches = [];
    for (const [subPath, sub] of src.submissionsByPath) {
      if (sub?.evidence?.ratchet !== ratchetId) continue;
      if (String(sub?.attribution?.wallet || '').toLowerCase() !== wallet) continue;
      if (row.title && sub.title === row.title) {
        matches.push({path: subPath, submission: sub});
        continue;
      }
      if (row.claim && sub.claim === row.claim) {
        matches.push({path: subPath, submission: sub});
      }
    }
    if (matches.length === 1) return matches[0];
  }
  return null;
}

function emptyBucketCounters() {
  return {
    creditedResults: 0,
    solvedMilestones: 0,
    upstreamMerges: 0,
    proofLegoCitations: 0,
    ratchetRecords: 0,
  };
}

function sortFamilyRows(rows) {
  const rank = new Map(CANONICAL_FAMILIES.map((f, i) => [f, i]));
  return [...rows].sort((a, b) => {
    const aUn = a.family === 'Unspecified' ? 1 : 0;
    const bUn = b.family === 'Unspecified' ? 1 : 0;
    if (aUn !== bUn) return aUn - bUn;
    return b.creditedResults - a.creditedResults
      || b.proofLegoCitations - a.proofLegoCitations
      || b.solvedMilestones - a.solvedMilestones
      || b.upstreamMerges - a.upstreamMerges
      || (rank.get(a.family) ?? 999) - (rank.get(b.family) ?? 999)
      || a.family.localeCompare(b.family);
  });
}

function sortHarnessRows(rows) {
  const rank = new Map(CANONICAL_HARNESSES.map((h, i) => [h, i]));
  return [...rows].sort((a, b) => {
    const aUn = a.harness === 'unspecified' ? 1 : 0;
    const bUn = b.harness === 'unspecified' ? 1 : 0;
    if (aUn !== bUn) return aUn - bUn;
    return b.creditedResults - a.creditedResults
      || b.proofLegoCitations - a.proofLegoCitations
      || b.solvedMilestones - a.solvedMilestones
      || b.upstreamMerges - a.upstreamMerges
      || (rank.get(a.harness) ?? 999) - (rank.get(b.harness) ?? 999)
      || a.harness.localeCompare(b.harness);
  });
}

/**
 * Build deterministic `model-stats.json` across the 5 active tracks (`4` Lean + `pq-ratchets`).
 */
export function buildModelStats({
  feeds = {},
  trackProblems = {},
  trackCheckouts = {},
  profileLabels = [],
  bricksIndex = null,
  ratchetHistory = null,
  bounties = null,
  goals = null,
  baseline = null,
  generatedAt = null,
} = {}) {
  const effectiveRatchetHistory = ratchetHistory ?? loadBundledJson(root, 'public/open/ratchet-history.json') ?? {records: []};
  const effectiveBounties = bounties ?? loadBundledJson(root, 'public/open/bounties.json') ?? {};
  const effectiveGoals = goals ?? loadBundledJson(root, 'public/open/research-goals.json') ?? {tracks: []};

  const authorById = new Map(
    (Array.isArray(profileLabels) ? profileLabels : [])
      .filter(row => (row?.id ?? row?.githubAuthorId) && row?.login)
      .map(row => [String(row.id ?? row.githubAuthorId), String(row.login)]),
  );
  const brickByTrackId = new Map();
  const brickByTrackPr = new Map();
  for (const b of bricksIndex?.bricks ?? []) {
    if (b?.track && b?.id) brickByTrackId.set(`${b.track}:${b.id}`, b);
    if (b?.track && Number.isSafeInteger(Number(b.pr))) brickByTrackPr.set(`${b.track}#${Number(b.pr)}`, b);
  }
  const ratchetHistByPr = new Map(
    (effectiveRatchetHistory?.records ?? [])
      .filter(r => Number.isSafeInteger(Number(r?.pr)))
      .map(r => [Number(r.pr), r]),
  );

  const baselineByTrackId = new Map();
  const baselineByTrackPr = new Map();
  for (const c of baseline?.contributions ?? []) {
    if (!c?.track) continue;
    if (c.id) baselineByTrackId.set(`${c.track}:${c.id}`, c);
    if (Number.isSafeInteger(Number(c.pr))) baselineByTrackPr.set(`${c.track}#${Number(c.pr)}`, c);
  }

  const allContributions = [];
  const contribByTrackId = new Map();
  const contribByTrackPr = new Map();
  let maxTimestamp = 0;

  for (const track of MODEL_STATS_TRACKS) {
    const repoDir = trackCheckouts?.[track] || null;
    const src = readTrackAttributionSources(repoDir);
    const feed = feeds?.[track];
    const feedRows = Array.isArray(feed?.rows) ? feed.rows : [];
    const needFallback = feedRows.length === 0 || (Number(feed?.count) > 0 && feedRows.length < Number(feed.count) / 2);

    const rowMap = new Map();
    if (needFallback) {
      for (const c of baseline?.contributions ?? []) {
        if (c.track === track) {
          rowMap.set(c.id, {
            id: c.id,
            pr: c.pr,
            status: 'credited',
            evidenceKind: c.kind ?? 'formal',
            author: c.contributor,
            submittedAt: c.at ?? null,
            ...(c.ratchetTarget ? {ratchet: {id: c.ratchetTarget, metricValue: c.ratchetValue}} : {}),
          });
        }
      }
      if (track !== 'pq-ratchets' && !src.evidenceRows.length) {
        for (const b of bricksIndex?.bricks ?? []) {
          if (b.track === track && !rowMap.has(b.id)) {
            rowMap.set(b.id, {
              id: b.id,
              pr: b.pr,
              status: 'credited',
              evidenceKind: 'formal',
              author: b.author,
              submittedAt: b.submittedAt ?? null,
              dependencyIds: b.dependencies ?? [],
              evidence: {bundle_hash: b.bundleHash, artifact_hash: b.bundleHash, statement_hash: b.statementHash},
            });
          }
        }
      }
      for (const r of src.evidenceRows) rowMap.set(r.id, r);
      for (const r of feedRows) rowMap.set(r.id, r);
    } else {
      // Supplement live feed with any newly credited `origin/evidence` records not yet in feed.
      for (const r of src.evidenceRows) rowMap.set(r.id, r);
      for (const r of feedRows) rowMap.set(r.id, r);
    }

    if (feed?.checkedAt && Number.isFinite(Date.parse(feed.checkedAt))) {
      maxTimestamp = Math.max(maxTimestamp, Date.parse(feed.checkedAt));
    }

    const creditedRows = [...rowMap.values()].filter(r => r?.status === 'credited');
    for (const row of creditedRows) {
      const id = row.id;
      const prNum = Number(row.pr ?? (/^pr-([1-9][0-9]*)-/.exec(id || '')?.[1]));
      const pr = Number.isSafeInteger(prNum) && prNum > 0 ? prNum : null;
      const evInfo = src.evidenceById.get(id) ?? null;
      const prior = baselineByTrackId.get(`${track}:${id}`) ?? (pr ? baselineByTrackPr.get(`${track}#${pr}`) : null) ?? null;
      const brick = brickByTrackId.get(`${track}:${id}`) ?? (pr ? brickByTrackPr.get(`${track}#${pr}`) : null) ?? null;
      const rHist = track === 'pq-ratchets' && pr ? ratchetHistByPr.get(pr) : null;

      const matched = matchSubmissionForRow(row, src);
      const sub = matched?.submission ?? null;
      const subPath = matched?.path ?? evInfo?.submissionPath ?? prior?.submissionPath ?? null;
      const gitTrailers = (subPath && src.trailersBySubPath.get(subPath)) || prior?.commitTrailers || null;

      let norm = normalizeAgentAttribution({
        agent: sub?.attribution?.agent,
        contributions: sub?.attribution?.contributions,
        commitTrailers: gitTrailers,
      });
      // When neither submission nor trailer is available in a shallow build, preserve baseline attribution.
      if (!sub && !gitTrailers && prior) {
        norm = {
          family: prior.family || 'Unspecified',
          model: prior.model ?? null,
          harness: prior.harness ?? null,
          source: prior.source || 'none',
        };
      }

      const contributor = (row.githubAuthorId && authorById.get(String(row.githubAuthorId)))
        || (evInfo?.githubAuthorId && authorById.get(String(evInfo.githubAuthorId)))
        || rHist?.by
        || row.author
        || brick?.author
        || prior?.contributor
        || (typeof row.wallet === 'string' ? row.wallet.slice(0, 10) : 'contributor');

      const at = rHist?.at
        || row.submittedAt
        || evInfo?.at
        || brick?.submittedAt
        || prior?.at
        || null;
      if (at && Number.isFinite(Date.parse(at))) {
        maxTimestamp = Math.max(maxTimestamp, Date.parse(at));
      }

      const kind = row.evidenceKind ?? row.evidence?.evidence_kind ?? evInfo?.evidenceKind ?? prior?.kind ?? 'formal';
      const ratchetTarget = row.ratchet?.id ?? evInfo?.ratchet?.id ?? rHist?.target ?? prior?.ratchetTarget ?? null;
      const rawRatchetVal = row.ratchet?.metricValue ?? evInfo?.ratchet?.metricValue ?? rHist?.value ?? prior?.ratchetValue;
      const ratchetValue = Number.isSafeInteger(Number(rawRatchetVal)) ? Number(rawRatchetVal) : null;

      const entry = {
        id,
        track,
        pr,
        kind,
        contributor,
        at,
        family: norm.family,
        model: norm.model,
        harness: norm.harness,
        source: norm.source,
        ...(Array.isArray(gitTrailers) && gitTrailers.length ? {commitTrailers: gitTrailers} : {}),
        ...(ratchetTarget ? {ratchetTarget, ratchetValue} : {}),
        dependencyIds: Array.isArray(row.dependencyIds) ? row.dependencyIds : (evInfo?.dependencyIds ?? []),
      };
      allContributions.push(entry);
      contribByTrackId.set(`${track}:${id}`, entry);
      if (pr !== null) contribByTrackPr.set(`${track}#${pr}`, entry);
    }
  }

  allContributions.sort((a, b) =>
    a.track.localeCompare(b.track)
    || (a.pr ?? 0) - (b.pr ?? 0)
    || a.id.localeCompare(b.id),
  );

  // Scoreboard accumulators per track and overall
  const leanFamilyMaps = new Map(MODEL_STATS_LEAN_TRACKS.map(t => [t, new Map()]));
  const leanHarnessMaps = new Map(MODEL_STATS_LEAN_TRACKS.map(t => [t, new Map()]));
  const allLeanFamilyMap = new Map();
  const allLeanHarnessMap = new Map();
  const overallFamilyMap = new Map();
  const overallHarnessMap = new Map();

  const bump = (map, key, field, delta = 1) => {
    if (!map.has(key)) map.set(key, emptyBucketCounters());
    map.get(key)[field] += delta;
  };

  for (const c of allContributions) {
    const hKey = c.harness || 'unspecified';
    bump(overallFamilyMap, c.family, 'creditedResults', 1);
    bump(overallHarnessMap, hKey, 'creditedResults', 1);
    if (c.kind === 'ratchet') {
      bump(overallFamilyMap, c.family, 'ratchetRecords', 1);
      bump(overallHarnessMap, hKey, 'ratchetRecords', 1);
    }
    if (MODEL_STATS_LEAN_TRACKS.includes(c.track)) {
      bump(allLeanFamilyMap, c.family, 'creditedResults', 1);
      bump(allLeanHarnessMap, hKey, 'creditedResults', 1);
      bump(leanFamilyMaps.get(c.track), c.family, 'creditedResults', 1);
      bump(leanHarnessMaps.get(c.track), hKey, 'creditedResults', 1);
    }
  }

  // Join 3: `research-goals.json` (solved milestones + upstream merges into ethereum/EthLib)
  for (const track of MODEL_STATS_LEAN_TRACKS) {
    const goalTrack = (effectiveGoals?.tracks ?? []).find(gt => gt.id === track);
    for (const goal of goalTrack?.goals ?? []) {
      if (goal.state !== 'proved' && goal.state !== 'refuted') continue;
      const pr = Number(goal.pr);
      if (!Number.isSafeInteger(pr) || pr <= 0) continue;
      const c = contribByTrackPr.get(`${track}#${pr}`);
      if (!c) continue;
      const hKey = c.harness || 'unspecified';
      bump(overallFamilyMap, c.family, 'solvedMilestones', 1);
      bump(overallHarnessMap, hKey, 'solvedMilestones', 1);
      bump(allLeanFamilyMap, c.family, 'solvedMilestones', 1);
      bump(allLeanHarnessMap, hKey, 'solvedMilestones', 1);
      bump(leanFamilyMaps.get(track), c.family, 'solvedMilestones', 1);
      bump(leanHarnessMaps.get(track), hKey, 'solvedMilestones', 1);

      if (typeof goal.changed === 'string' && /^https:\/\/github\.com\/ethereum\/EthLib\//i.test(goal.changed)) {
        bump(overallFamilyMap, c.family, 'upstreamMerges', 1);
        bump(overallHarnessMap, hKey, 'upstreamMerges', 1);
        bump(allLeanFamilyMap, c.family, 'upstreamMerges', 1);
        bump(allLeanHarnessMap, hKey, 'upstreamMerges', 1);
        bump(leanFamilyMaps.get(track), c.family, 'upstreamMerges', 1);
        bump(leanHarnessMaps.get(track), hKey, 'upstreamMerges', 1);
      }
    }
  }

  // Join 4: `bricks.json` Proof LEGO citations (downstream dependency edges per originating contribution)
  for (const track of MODEL_STATS_LEAN_TRACKS) {
    const trackBricks = (bricksIndex?.bricks ?? []).filter(b => b.track === track);
    if (trackBricks.length) {
      for (const brick of trackBricks) {
        const citations = Number(brick.usedByCount ?? (Array.isArray(brick.usedBy) ? brick.usedBy.length : 0));
        if (!(citations > 0)) continue;
        const c = contribByTrackId.get(`${track}:${brick.id}`)
          ?? (Number.isSafeInteger(Number(brick.pr)) ? contribByTrackPr.get(`${track}#${Number(brick.pr)}`) : null);
        if (!c) continue;
        const hKey = c.harness || 'unspecified';
        bump(overallFamilyMap, c.family, 'proofLegoCitations', citations);
        bump(overallHarnessMap, hKey, 'proofLegoCitations', citations);
        bump(allLeanFamilyMap, c.family, 'proofLegoCitations', citations);
        bump(allLeanHarnessMap, hKey, 'proofLegoCitations', citations);
        bump(leanFamilyMaps.get(track), c.family, 'proofLegoCitations', citations);
        bump(leanHarnessMaps.get(track), hKey, 'proofLegoCitations', citations);
      }
    } else {
      // Fixture fallback when `bricksIndex` is omitted: count downstream `dependencyIds` edges.
      for (const c of allContributions) {
        if (c.track !== track) continue;
        for (const depId of c.dependencyIds ?? []) {
          const target = contribByTrackId.get(`${track}:${depId}`);
          if (!target) continue;
          const hKey = target.harness || 'unspecified';
          bump(overallFamilyMap, target.family, 'proofLegoCitations', 1);
          bump(overallHarnessMap, hKey, 'proofLegoCitations', 1);
          bump(allLeanFamilyMap, target.family, 'proofLegoCitations', 1);
          bump(allLeanHarnessMap, hKey, 'proofLegoCitations', 1);
          bump(leanFamilyMaps.get(track), target.family, 'proofLegoCitations', 1);
          bump(leanHarnessMaps.get(track), hKey, 'proofLegoCitations', 1);
        }
      }
    }
  }

  const toFamilyRows = map => sortFamilyRows(
    [...map.entries()].map(([family, stats]) => ({family, ...stats})),
  );
  const toHarnessRows = map => sortHarnessRows(
    [...map.entries()].map(([harness, stats]) => ({harness, label: formatHarnessLabel(harness), ...stats})),
  );

  // Join 2: Ratchet frontier step-chart series grouped by target family
  const bountiesTargets = Array.isArray(effectiveBounties?.ratchets?.targets) ? effectiveBounties.ratchets.targets : [];
  const targetMetaById = new Map(bountiesTargets.map(t => [t.id, t]));
  const ratchetContribByTargetPr = new Map();
  for (const c of allContributions) {
    if (c.track !== 'pq-ratchets' || !c.ratchetTarget || c.pr === null) continue;
    ratchetContribByTargetPr.set(`${c.ratchetTarget}#${c.pr}`, c);
  }
  const recordsByTarget = new Map();
  for (const c of allContributions) {
    if (c.track !== 'pq-ratchets' || c.kind !== 'ratchet' || !c.ratchetTarget || c.ratchetValue === null) continue;
    if (!recordsByTarget.has(c.ratchetTarget)) recordsByTarget.set(c.ratchetTarget, []);
    recordsByTarget.get(c.ratchetTarget).push({
      pr: c.pr,
      contributor: c.contributor,
      at: c.at,
      value: c.ratchetValue,
      family: c.family,
      model: c.model,
      harness: c.harness,
      source: c.source,
    });
  }
  // Also merge any `ratchet-history.json` entries when live `feeds` did not cover them.
  for (const h of effectiveRatchetHistory?.records ?? []) {
    if (!h?.target || !Number.isSafeInteger(Number(h.pr)) || !Number.isSafeInteger(Number(h.value))) continue;
    if (!recordsByTarget.has(h.target)) recordsByTarget.set(h.target, []);
    const list = recordsByTarget.get(h.target);
    if (!list.some(item => item.pr === Number(h.pr))) {
      const c = ratchetContribByTargetPr.get(`${h.target}#${Number(h.pr)}`) ?? contribByTrackPr.get(`pq-ratchets#${Number(h.pr)}`);
      list.push({
        pr: Number(h.pr),
        contributor: c?.contributor ?? h.by ?? 'contributor',
        at: h.at ?? c?.at ?? null,
        value: Number(h.value),
        family: c?.family ?? 'Unspecified',
        model: c?.model ?? null,
        harness: c?.harness ?? null,
        source: c?.source ?? 'none',
      });
    }
  }

  const assignedTargets = new Set();
  const buildTargetEntry = targetId => {
    assignedTargets.add(targetId);
    const meta = targetMetaById.get(targetId) ?? {};
    const baselineVal = parseWhole(meta.baseline_value ?? meta.baseline);
    const minStepVal = parseWhole(meta.min_step_delta ?? meta.minStep);
    const unit = UNIT_BY_METRIC[meta.metric] ?? 'gas';
    const raw = [...(recordsByTarget.get(targetId) ?? [])].sort((a, b) =>
      b.value - a.value
      || (Date.parse(a.at || '') || 0) - (Date.parse(b.at || '') || 0)
      || (a.pr ?? 0) - (b.pr ?? 0),
    );
    let prevBest = Number.isSafeInteger(baselineVal) && baselineVal > 0 ? baselineVal : (raw[0]?.value ?? 0);
    const records = raw.map(r => {
      const delta = prevBest > r.value ? prevBest - r.value : 0;
      if (r.value < prevBest) prevBest = r.value;
      return {
        pr: r.pr,
        url: `https://github.com/MuncleUscles/pq-ratchets/pull/${r.pr}`,
        contributor: r.contributor,
        at: r.at,
        value: r.value,
        delta,
        family: r.family,
        model: r.model,
        harness: r.harness,
        source: r.source,
      };
    });
    const best = records.length ? Math.min(...records.map(r => r.value)) : (Number.isSafeInteger(baselineVal) ? baselineVal : null);
    return {
      id: targetId,
      name: targetId,
      metric: meta.metric ?? 'exec_gas',
      unit,
      baseline: Number.isSafeInteger(baselineVal) ? baselineVal : null,
      best,
      minStep: Number.isSafeInteger(minStepVal) ? minStepVal : null,
      status: meta.status ?? 'open',
      records,
    };
  };

  const frontierFamilies = RATCHET_TARGET_FAMILIES.map(group => ({
    id: group.id,
    label: group.label,
    targets: group.targets
      .filter(id => targetMetaById.has(id) || recordsByTarget.has(id))
      .map(buildTargetEntry),
  })).filter(group => group.targets.length > 0);

  // Include any future uncategorized ratchet target cleanly without dropping it.
  const remainingTargets = [...new Set([...targetMetaById.keys(), ...recordsByTarget.keys()])]
    .filter(id => !assignedTargets.has(id))
    .sort();
  if (remainingTargets.length) {
    frontierFamilies.push({
      id: 'other',
      label: 'Other targets',
      targets: remainingTargets.map(buildTargetEntry),
    });
  }

  const totalCredited = allContributions.length;
  const unspecifiedCredited = allContributions.filter(c => c.family === 'Unspecified').length;
  const stamp = generatedAt
    || (maxTimestamp > 0 ? new Date(maxTimestamp).toISOString() : baseline?.generatedAt ?? '2026-12-08T00:00:00.000Z');

  return {
    version: 1,
    generatedAt: stamp,
    tracks: MODEL_STATS_TRACKS,
    leanTracks: MODEL_STATS_LEAN_TRACKS,
    families: CANONICAL_FAMILIES,
    harnesses: CANONICAL_HARNESSES,
    summary: {
      totalCredited,
      attributedCredited: totalCredited - unspecifiedCredited,
      unspecifiedCredited,
      byFamily: toFamilyRows(overallFamilyMap),
      byHarness: toHarnessRows(overallHarnessMap),
    },
    leanScoreboard: {
      allTracks: {
        byFamily: toFamilyRows(allLeanFamilyMap),
        byHarness: toHarnessRows(allLeanHarnessMap),
      },
      tracks: Object.fromEntries(MODEL_STATS_LEAN_TRACKS.map(track => [
        track,
        {
          label: TRACK_LABELS[track] ?? track,
          byFamily: toFamilyRows(leanFamilyMaps.get(track)),
          byHarness: toHarnessRows(leanHarnessMaps.get(track)),
        },
      ])),
    },
    ratchetFrontier: {
      track: 'pq-ratchets',
      families: frontierFamilies,
    },
    contributions: allContributions.map(({dependencyIds: _deps, ...rest}) => rest),
  };
}

export function buildAndWriteModelStats({
  destination,
  feeds = {},
  trackProblems = {},
  trackConfigs = null,
  profileLabels = [],
  bricksIndex = null,
  ratchetHistory = null,
  bounties = null,
  goals = null,
  rendererRoot = root,
  baseline = undefined,
  generatedAt = null,
} = {}) {
  const effectiveBaseline = baseline === undefined ? loadBundledModelStats(rendererRoot) : baseline;
  const trackCheckouts = {};
  if (trackConfigs) {
    for (const id of MODEL_STATS_TRACKS) {
      const dir = path.join(trackConfigs, id);
      if (fs.existsSync(dir)) trackCheckouts[id] = dir;
    }
  }
  const stats = buildModelStats({
    feeds,
    trackProblems,
    trackCheckouts,
    profileLabels,
    bricksIndex,
    ratchetHistory: ratchetHistory ?? loadBundledJson(rendererRoot, 'public/open/ratchet-history.json'),
    bounties: bounties ?? loadBundledJson(rendererRoot, 'public/open/bounties.json'),
    goals: goals ?? loadBundledJson(rendererRoot, 'public/open/research-goals.json'),
    baseline: effectiveBaseline,
    generatedAt,
  });
  if (destination) {
    const payload = JSON.stringify(stats, null, 2) + '\n';
    for (const rel of ['model-stats.json', 'ethereum-pq/model-stats.json', 'ethpq/model-stats.json']) {
      const target = path.join(destination, rel);
      fs.mkdirSync(path.dirname(target), {recursive: true});
      fs.writeFileSync(target, payload);
    }
  }
  return stats;
}

async function runCli(argv) {
  let outFile = path.join(root, 'public/open/model-stats.json');
  let trackConfigs = null;
  let fetchLive = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out' && argv[i + 1]) outFile = path.resolve(argv[++i]);
    else if (argv[i] === '--track-configs' && argv[i + 1]) trackConfigs = path.resolve(argv[++i]);
    else if (argv[i] === '--fetch-live') fetchLive = true;
    else throw Error('Usage: build-model-stats.mjs [--out FILE] [--track-configs DIR] [--fetch-live]');
  }

  let feeds = {};
  let profileLabels = [];
  let tempDir = null;
  try {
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
        console.warn('Warning: live problem.json/archive fetch failed, falling back to git/baseline:', error.message);
      }

      if (!trackConfigs) {
        tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pnp-model-stats-tracks-'));
        trackConfigs = tempDir;
        await Promise.all(MODEL_STATS_TRACKS.map(async id => {
          const dir = path.join(tempDir, id);
          try {
            // Clone main without a partial filter first, fetch full depth=1 evidence (index + reports),
            // then fetch research history with blob limit 64 KB for submission JSONs and trailers.
            await execFileAsync('git', ['clone', '--depth=1', '-b', 'main', `https://github.com/MuncleUscles/${id}.git`, dir]);
            try {
              await execFileAsync('git', ['-C', dir, 'fetch', '--depth=1', 'origin', 'evidence:refs/remotes/origin/evidence']);
            } catch {}
            await execFileAsync('git', ['-C', dir, 'fetch', '--filter=blob:limit=65536', 'origin', 'research:refs/remotes/origin/research']);
          } catch (error) {
            console.warn('Warning: failed to clone', id, error.message);
          }
        }));
      }
    }

    const trackCheckouts = {};
    if (trackConfigs) {
      for (const id of MODEL_STATS_TRACKS) {
        const dir = path.join(trackConfigs, id);
        if (fs.existsSync(dir)) trackCheckouts[id] = dir;
      }
    }

    const bricksIndex = loadBundledJson(root, 'public/open/bricks.json');
    const stats = buildModelStats({
      feeds,
      trackCheckouts,
      profileLabels,
      bricksIndex,
      baseline: loadBundledModelStats(root),
    });
    fs.mkdirSync(path.dirname(outFile), {recursive: true});
    fs.writeFileSync(outFile, JSON.stringify(stats, null, 2) + '\n');
    console.log(JSON.stringify({
      outFile,
      totalCredited: stats.summary.totalCredited,
      attributedCredited: stats.summary.attributedCredited,
      unspecifiedCredited: stats.summary.unspecifiedCredited,
      byFamily: stats.summary.byFamily,
      byHarness: stats.summary.byHarness,
      ratchetTargetsWithRecords: stats.ratchetFrontier.families.flatMap(f => f.targets).filter(t => t.records.length > 0).length,
    }, null, 2));
  } finally {
    if (tempDir) fs.rmSync(tempDir, {recursive: true, force: true});
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await runCli(process.argv.slice(2));
}
