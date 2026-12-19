// Client-side interactivity & zero-rebuild live auto-updating for `https://pnp.fun/rattle-json/`.
//
// Hydrates and continuously refreshes (every 25s while visible + on tab focus) from two fast live sources
// without waiting for a full `pages.yml` site rebuild:
//   1. Single-RPC GenLayer Studionet `ResearchV6.list_contribution_summaries(0, 64)` (1 `gen_call`, 0-second lag)
//   2. GitHub `evidence` CDN (`raw.githubusercontent.com/MuncleUscles/rattle-json-ratchets/evidence/index.json` +
//      cached `reports/<id>.json` fallback for PR titles, summaries, and dependency impact allocations)

import {createClient} from 'genlayer-js';
import {studionet} from 'genlayer-js/chains';
import {normalizeOpenRead} from '../../src/open-snapshot.mjs';
import {setAgentAppLinks} from './agent-apps.mjs';
import {readProfileLabels} from './profile-labels.mjs';
import {
  RATTLE_DEFAULT_BASELINE,
  RATTLE_DOM_BASELINE,
  RATTLE_DOM_MIN_STEP,
  RATTLE_DOM_V2_BASELINE,
  RATTLE_DOM_V2_MIN_STEP,
  RATTLE_TRACK_ID,
  creditedMinimizeStaircase,
  extractCtfScoreFromRow,
  extractDomMetricFromRow,
  extractDomV2MetricFromRow,
  extractMetricFromRow,
  formatDomFrontierSub,
  formatDomStatNote,
  formatDomV2FrontierSub,
  formatDomV2StatNote,
  mergeLiveArenaFeeds,
  rattleDomRaceChartSvg,
  rattleDomStepChartSvg,
  rattleDomV2RaceChartSvg,
  rattleDomV2StepChartSvg,
  rattleLeaderboardRowsMarkup,
  rattlePromptForTarget,
  rattleRaceChartSvg,
  rattleStepChartSvg,
  rattleSubmissionsMarkup,
  rowFromEvidenceEntry,
  rowFromSummaryItem,
  sortRowsOldestFirst,
  stretchTargetsMarkup,
} from './rattle-arena-page.mjs';
import {initiativeTrackScope, selectionStandings, v6TrackSummary} from './standings.mjs';
import deployments from './wallet-tracks.json' with {type: 'json'};

const baseline = Number(document.body?.dataset?.rattleBaseline) || RATTLE_DEFAULT_BASELINE;
const domBaseline = Number(document.body?.dataset?.rattleDomBaseline) || RATTLE_DOM_BASELINE;
const domV2Baseline = Number(document.body?.dataset?.rattleDomV2Baseline) || RATTLE_DOM_V2_BASELINE;
const EVIDENCE_RAW_BASE = `https://raw.githubusercontent.com/MuncleUscles/${RATTLE_TRACK_ID}/evidence`;
const REPORT_CACHE_KEY = 'rattle_arena_report_meta_v1';
const AUTO_POLL_INTERVAL_MS = 25_000;

// 0. Mobile menu toggle
const menuBtn = document.querySelector('.masthead .menu-toggle');
if (menuBtn) {
  menuBtn.addEventListener('click', () => {
    const open = menuBtn.getAttribute('aria-expanded') === 'true';
    menuBtn.setAttribute('aria-expanded', open ? 'false' : 'true');
  });
}

// 1. Interactive "Send your agent" target selector + clipboard copy
const targetSelect = document.getElementById('rattle-agent-target');
const promptBox = document.getElementById('rattle-agent-instructions');
const copyBtn = document.getElementById('rattle-copy');
const copyStatus = document.getElementById('rattle-copy-status');

if (targetSelect && promptBox) {
  targetSelect.addEventListener('change', () => {
    promptBox.value = rattlePromptForTarget(targetSelect.value);
    setAgentAppLinks(promptBox.closest('.agent-card'), promptBox.value);
    if (copyStatus) copyStatus.textContent = '';
  });
}

if (copyBtn && promptBox) {
  copyBtn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(promptBox.value);
      if (copyStatus) copyStatus.textContent = 'Copied. Paste these instructions directly into Claude Code, Codex, or Cursor.';
    } catch {
      promptBox.focus();
      promptBox.select();
      if (copyStatus) copyStatus.textContent = 'Selected — press Cmd/Ctrl+C to copy.';
    }
  });
}

// 2. Live hydration & continuous auto-refresh of Charts, Stretch Tiers, Ledger Strip, Leaderboard & Submissions
const profileMap = new Map();
const reportMetaCache = new Map();
let publishedFeed = null;
let latestEvidenceRows = [];
let latestChainRows = [];
let latestFeed = null;
let latestStandingsRows = null;
let studioClient = null;
let syncInFlight = false;
let lastSyncAt = 0;

try {
  const cached = JSON.parse(sessionStorage.getItem(REPORT_CACHE_KEY) || '{}');
  if (cached && typeof cached === 'object') {
    for (const [k, v] of Object.entries(cached)) {
      if (v && typeof v === 'object') reportMetaCache.set(k, v);
    }
  }
} catch {
  // Ignore sessionStorage restrictions in private/sandboxed contexts.
}

function persistReportMetaCache() {
  try {
    const obj = {};
    for (const [k, v] of reportMetaCache.entries()) obj[k] = v;
    sessionStorage.setItem(REPORT_CACHE_KEY, JSON.stringify(obj));
  } catch {
    // Ignore storage quota / privacy mode errors.
  }
}

function absorbProfiles(entries) {
  if (!entries) return;
  if (Array.isArray(entries)) {
    for (const p of entries) {
      if (p?.id && p?.login) profileMap.set(String(p.id), String(p.login));
    }
    return;
  }
  if (typeof entries === 'object') {
    for (const [k, v] of Object.entries(entries)) {
      const login = typeof v === 'string' ? v : (v?.login ?? v?.handle);
      if (k && login) profileMap.set(String(k), String(login));
    }
  }
}

async function resolveMissingFeedProfiles(feed) {
  const rows = Array.isArray(feed?.rows) ? feed.rows : [];
  const missing = [...new Set(rows.map(r => String(r?.githubAuthorId ?? '')).filter(id => /^\d+$/.test(id) && !profileMap.has(id)))];
  if (!missing.length) return false;
  try {
    const resolved = await readProfileLabels(missing);
    if (Array.isArray(resolved) && resolved.length) {
      absorbProfiles(resolved);
      return true;
    }
  } catch {
    // Ignore transient GitHub API rate-limit errors in client browsers.
  }
  return false;
}

function updateLiveSyncBadge(sourceLabel = '') {
  const el = document.getElementById('rattle-live-sync');
  if (!el) return;
  const now = new Date();
  const hhmmss = now.toLocaleTimeString([], {hour: '2-digit', minute: '2-digit', second: '2-digit'});
  el.textContent = 'LIVE RATTLE + ANTT ARENA · AUTO';
  el.title = `Auto-updating every 25s without site rebuilds${sourceLabel ? ` (${sourceLabel})` : ''} · last synced ${hhmmss}`;
}

function renderLiveArena() {
  const rows = Array.isArray(latestFeed?.rows) ? latestFeed.rows : [];
  const credited = rows.filter(r => r.status === 'credited');
  const bestByWallet = new Map();
  const domBestByWallet = new Map();
  const domV2BestByWallet = new Map();
  const countByAuthor = new Map();
  let bestCtf = 0;

  for (const row of sortRowsOldestFirst(credited)) {
    const authorKey = String(row.githubAuthorId ?? '');
    if (authorKey) countByAuthor.set(authorKey, (countByAuthor.get(authorKey) ?? 0) + 1);
    const dv2 = extractDomV2MetricFromRow(row);
    if (dv2) {
      const w = String(row.evidence?.wallet ?? row.wallet ?? '').toLowerCase();
      if (w && (!domV2BestByWallet.has(w) || dv2 < domV2BestByWallet.get(w))) domV2BestByWallet.set(w, dv2);
      if (authorKey && (!domV2BestByWallet.has(authorKey) || dv2 < domV2BestByWallet.get(authorKey))) domV2BestByWallet.set(authorKey, dv2);
    }
    const dm = extractDomMetricFromRow(row);
    if (dm) {
      const w = String(row.evidence?.wallet ?? row.wallet ?? '').toLowerCase();
      if (w && (!domBestByWallet.has(w) || dm < domBestByWallet.get(w))) domBestByWallet.set(w, dm);
      if (authorKey && (!domBestByWallet.has(authorKey) || dm < domBestByWallet.get(authorKey))) domBestByWallet.set(authorKey, dm);
    }
    const m = extractMetricFromRow(row);
    if (m) {
      const w = String(row.evidence?.wallet ?? row.wallet ?? '').toLowerCase();
      if (w && (!bestByWallet.has(w) || m < bestByWallet.get(w))) bestByWallet.set(w, m);
      if (authorKey && (!bestByWallet.has(authorKey) || m < bestByWallet.get(authorKey))) bestByWallet.set(authorKey, m);
    }
    const ctf = extractCtfScoreFromRow(row);
    if (ctf > bestCtf) bestCtf = ctf;
  }

  const valStaircase = creditedMinimizeStaircase(credited, extractMetricFromRow, baseline);
  const domStaircase = creditedMinimizeStaircase(credited, extractDomMetricFromRow, domBaseline);
  const domV2Staircase = creditedMinimizeStaircase(credited, extractDomV2MetricFromRow, domV2Baseline);
  const bestMetric = valStaircase.incumbentRow ? valStaircase.incumbent : null;
  const bestRow = valStaircase.incumbentRow;
  const stepRecords = valStaircase.steps;
  const bestDomMetric = domStaircase.incumbentRow ? domStaircase.incumbent : null;
  const bestDomRow = domStaircase.incumbentRow;
  const domStepRecords = domStaircase.steps;
  const bestDomV2Metric = domV2Staircase.incumbentRow ? domV2Staircase.incumbent : null;
  const bestDomV2Row = domV2Staircase.incumbentRow;
  const domV2StepRecords = domV2Staircase.steps;

  // Hydrate Boss Level 2 (Primary): Universal 9-File DOM (`rfc8259-dom-tape-x86-v2`)
  const domV2StatBest = document.getElementById('rattle-dom-v2-stat-best');
  const domV2StatNote = document.getElementById('rattle-dom-v2-stat-note');
  const domV2ActiveInline = document.getElementById('rattle-dom-v2-active-inline');
  const domV2StretchBox = document.getElementById('rattle-dom-v2-stretch-targets');
  const domV2RaceBox = document.getElementById('rattle-dom-v2-race-chart');
  const domV2StepBox = document.getElementById('rattle-dom-v2-step-chart');

  const activeDomV2Record = bestDomV2Metric ?? domV2Baseline;
  if (domV2ActiveInline) domV2ActiveInline.textContent = activeDomV2Record.toLocaleString('en-US');
  if (domV2StretchBox) domV2StretchBox.innerHTML = stretchTargetsMarkup(activeDomV2Record, RATTLE_DOM_V2_MIN_STEP, 'rattle-dom-v2-tier');
  if (domV2StatBest) {
    domV2StatBest.textContent = activeDomV2Record.toLocaleString('en-US');
    if (domV2StatNote) {
      domV2StatNote.textContent = formatDomV2StatNote(bestDomV2Metric, bestDomV2Row?.pr);
    }
  }
  if (domV2RaceBox) {
    domV2RaceBox.innerHTML = rattleDomV2RaceChartSvg({
      baseline: domV2Baseline,
      best: bestDomV2Metric,
      bestSub: formatDomV2FrontierSub(bestDomV2Metric, bestDomV2Row?.pr),
    });
  }
  if (domV2StepBox) {
    domV2StepBox.innerHTML = rattleDomV2StepChartSvg(domV2StepRecords, domV2Baseline);
  }

  // Hydrate Main Track: Full 64-bit DOM Tape (`rfc8259-dom-tape-x86`)
  const domStatBest = document.getElementById('rattle-dom-stat-best');
  const domStatNote = document.getElementById('rattle-dom-stat-note');
  const domActiveInline = document.getElementById('rattle-dom-active-inline');
  const domStretchBox = document.getElementById('rattle-dom-stretch-targets');
  const domRaceBox = document.getElementById('rattle-dom-race-chart');
  const domStepBox = document.getElementById('rattle-dom-step-chart');

  const activeDomRecord = bestDomMetric ?? domBaseline;
  if (domActiveInline) domActiveInline.textContent = activeDomRecord.toLocaleString('en-US');
  if (domStretchBox) domStretchBox.innerHTML = stretchTargetsMarkup(activeDomRecord, RATTLE_DOM_MIN_STEP, 'rattle-dom-tier');
  if (domStatBest) {
    domStatBest.textContent = activeDomRecord.toLocaleString('en-US');
    if (domStatNote && bestDomMetric) {
      domStatNote.textContent = formatDomStatNote(bestDomMetric, bestDomRow?.pr);
    }
  }
  if (domRaceBox) {
    domRaceBox.innerHTML = rattleDomRaceChartSvg({
      baseline: domBaseline,
      best: bestDomMetric,
      bestSub: formatDomFrontierSub(bestDomMetric, bestDomRow?.pr),
    });
  }
  if (domStepBox) {
    domStepBox.innerHTML = rattleDomStepChartSvg(domStepRecords, domBaseline);
  }

  // Hydrate Track 2: Validator & 7-Counter Summary (`rfc8259-json-x86` / `rfc8259-json-x86-v2`)
  const statBest = document.getElementById('rattle-stat-best');
  const statBestNote = document.getElementById('rattle-stat-best-note');
  const statCtf = document.getElementById('rattle-stat-ctf');
  const statCount = document.getElementById('rattle-stat-count');
  const activeInline = document.getElementById('rattle-active-inline');
  const stretchBox = document.getElementById('rattle-stretch-targets');

  const activeRecord = bestMetric ?? baseline;
  if (activeInline) activeInline.textContent = activeRecord.toLocaleString('en-US');
  if (stretchBox) stretchBox.innerHTML = stretchTargetsMarkup(activeRecord);

  if (statBest && bestMetric) {
    statBest.textContent = bestMetric.toLocaleString('en-US');
    if (statBestNote) {
      statBestNote.textContent = bestRow?.pr
        ? `Track 2 · Validator record (PR #${bestRow.pr})`
        : 'Track 2 · Validator record (cycles / KiB)';
    }
  }
  if (statCtf) statCtf.textContent = `${bestCtf} / 2`;
  if (statCount && credited.length > 0) {
    statCount.textContent = `${credited.length.toLocaleString('en-US')} credited rung${credited.length === 1 ? '' : 's'} · proof kernels broken`;
  }

  const chartBox = document.getElementById('rattle-race-chart');
  if (chartBox) {
    chartBox.innerHTML = rattleRaceChartSvg({
      baseline,
      best: bestMetric,
      bestSub: bestMetric
        ? `${(baseline / bestMetric).toFixed(2)}× faster than Rung 0${bestRow?.pr ? ` · PR #${bestRow.pr}` : ''} · 0 axioms · dual-kernel verified`
        : null,
    });
  }

  const stepBox = document.getElementById('rattle-step-chart');
  if (stepBox) {
    stepBox.innerHTML = rattleStepChartSvg(stepRecords, baseline);
  }

  // Recompute standings from live merged feed, falling back to published standings.json
  let rankRows = latestStandingsRows;
  if (latestFeed) {
    const computed = selectionStandings([
      initiativeTrackScope(RATTLE_TRACK_ID, v6TrackSummary(latestFeed, latestFeed)),
    ]);
    if (computed?.rows?.length) rankRows = computed.rows;
  }

  const lbBody = document.getElementById('rattle-leaderboard-body');
  if (lbBody && Array.isArray(rankRows)) {
    lbBody.innerHTML = rattleLeaderboardRowsMarkup(rankRows, profileMap, bestByWallet, countByAuthor, domBestByWallet, domV2BestByWallet);
  }

  const feedList = document.getElementById('rattle-submissions-list');
  if (feedList && latestFeed) {
    feedList.innerHTML = rattleSubmissionsMarkup(rows, profileMap);
  }
}

function recomputeAndRender(sourceLabel = '') {
  latestFeed = mergeLiveArenaFeeds({
    publishedFeed,
    evidenceRows: latestEvidenceRows,
    chainRows: latestChainRows,
  });
  renderLiveArena();
  if (sourceLabel) updateLiveSyncBadge(sourceLabel);
  resolveMissingFeedProfiles(latestFeed).then(updated => {
    if (updated) renderLiveArena();
  });
}

// Single-RPC Studionet reader (`list_contribution_summaries` returns up to 64 full summary headers in 1 gen_call).
async function fetchChainSummaryRows(ledger) {
  if (!studioClient) studioClient = createClient({chain: studionet});
  const callPage = async offset => {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const raw = await studioClient.readContract({
          address: ledger,
          functionName: 'list_contribution_summaries',
          args: [offset, 64],
        });
        return normalizeOpenRead(raw);
      } catch (err) {
        if (attempt === 0) {
          await new Promise(r => setTimeout(r, 1400 + Math.floor(Math.random() * 600)));
          continue;
        }
        throw err;
      }
    }
    return null;
  };

  const rows = [];
  let offset = 0;
  for (let pageIdx = 0; pageIdx < 4; pageIdx++) {
    const page = await callPage(offset);
    const items = Array.isArray(page?.items) ? page.items : [];
    for (let i = 0; i < items.length; i++) {
      const row = rowFromSummaryItem(items[i], offset + i);
      if (row) rows.push(row);
    }
    const next = page?.next_offset;
    if (!Number.isInteger(next) || next <= offset) break;
    offset = next;
  }
  return rows;
}

// Fast GitHub `evidence` branch CDN reader (`<50ms`, zero Studionet RPC slots, full PR titles & impact allocations).
async function fetchEvidenceLiveRows(ledger) {
  const res = await fetch(`${EVIDENCE_RAW_BASE}/index.json`, {
    cache: 'no-cache',
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) return null;
  const indexJson = await res.json();
  const entries = (Array.isArray(indexJson?.entries) ? indexJson.entries : []).filter(
    e => !ledger || String(e?.contract ?? '').toLowerCase() === ledger.toLowerCase(),
  );

  // Known ratchet blocks from publishedFeed or 1-RPC chainRows skip fetching individual report JSONs.
  const knownRatchetById = new Map();
  for (const r of Array.isArray(publishedFeed?.rows) ? publishedFeed.rows : []) {
    if (r?.id && r?.ratchet) knownRatchetById.set(String(r.id), r);
  }
  for (const r of latestChainRows) {
    if (r?.id && r?.ratchet) knownRatchetById.set(String(r.id), r);
  }

  const missingReportEntries = entries
    .filter(e => e?.id && e?.report && !reportMetaCache.has(e.id) && !knownRatchetById.has(String(e.id)))
    .slice(0, 12);

  if (missingReportEntries.length > 0) {
    await Promise.all(
      missingReportEntries.map(async entry => {
        try {
          const repPath = String(entry.report).replace(/^\/+/, '');
          const repRes = await fetch(`${EVIDENCE_RAW_BASE}/${repPath}`, {
            cache: 'force-cache',
            signal: AbortSignal.timeout(8000),
          });
          if (!repRes.ok) return;
          const rep = await repRes.json();
          const ev =
            typeof rep?.evidenceJSON === 'string'
              ? JSON.parse(rep.evidenceJSON)
              : (rep?.record?.evidence ?? {});
          const card = rep?.record?.prior_card ?? {};
          const meta = {
            ratchet: ev?.ratchet ?? card?.ratchet ?? null,
            summary: ev?.claim ?? card?.claim ?? '',
            formalStatement: ev?.formal_statement ?? card?.formal_statement ?? '',
            submittedAt: ev?.claim_comment_created_at ?? rep?.commentCreatedAt ?? entry?.updatedAt ?? entry?.prCreatedAt ?? '',
          };
          if (meta.ratchet) reportMetaCache.set(String(entry.id), meta);
        } catch {
          // Individual report fetch failure falls back cleanly to chainRows / title regex.
        }
      }),
    );
    persistReportMetaCache();
  }

  return entries
    .slice()
    .reverse()
    .map(entry => {
      const id = String(entry?.id ?? '');
      const meta = reportMetaCache.get(id) ?? knownRatchetById.get(id) ?? null;
      return rowFromEvidenceEntry(entry, meta);
    })
    .filter(Boolean);
}

async function syncLiveArena() {
  if (syncInFlight) return;
  const ledger = deployments[RATTLE_TRACK_ID]?.ledger ?? '';
  const hasLiveLedger = /^0x[0-9a-fA-F]{40}$/.test(ledger) && !/^0x1{40}$/i.test(ledger);
  if (!hasLiveLedger) return;

  syncInFlight = true;
  lastSyncAt = Date.now();
  try {
    let updatedSources = [];
    const chainPromise = fetchChainSummaryRows(ledger)
      .then(rows => {
        if (Array.isArray(rows) && rows.length) {
          latestChainRows = rows;
          updatedSources.push('Studionet 1-RPC');
          recomputeAndRender(updatedSources.join(' + '));
        }
      })
      .catch(() => null);

    const evidencePromise = fetchEvidenceLiveRows(ledger)
      .then(rows => {
        if (Array.isArray(rows) && rows.length) {
          latestEvidenceRows = rows;
          updatedSources.push('GitHub evidence');
          recomputeAndRender(updatedSources.join(' + '));
        }
      })
      .catch(() => null);

    await Promise.all([chainPromise, evidencePromise]);
  } finally {
    syncInFlight = false;
  }
}

async function bootArena() {
  // Kick off published snapshot hydration and live Studionet + GitHub evidence sync concurrently
  const snapshotPromise = (async () => {
    try {
      const [probRes, standRes, contribRes] = await Promise.all([
        fetch('/problem.json', {cache: 'no-cache', signal: AbortSignal.timeout(8000)}).catch(() => null),
        fetch('/standings.json', {cache: 'no-cache', signal: AbortSignal.timeout(8000)}).catch(() => null),
        fetch('/contributors.json', {cache: 'no-cache', signal: AbortSignal.timeout(8000)}).catch(() => null),
      ]);
      if (probRes?.ok) {
        const prob = await probRes.json();
        if (prob?.profileLabels) absorbProfiles(prob.profileLabels);
        if (prob?.trackActivity?.[RATTLE_TRACK_ID]) publishedFeed = prob.trackActivity[RATTLE_TRACK_ID];
      }
      if (contribRes?.ok) {
        const contrib = await contribRes.json();
        if (contrib?.labels) absorbProfiles(contrib.labels);
      }
      if (standRes?.ok) {
        const stand = await standRes.json();
        const sel = stand?.selections?.[RATTLE_TRACK_ID];
        if (Array.isArray(sel?.rows)) latestStandingsRows = sel.rows;
      }
      recomputeAndRender();
    } catch {
      // Static HTML already contains build-time state.
    }
  })();

  await Promise.all([snapshotPromise, syncLiveArena()]);

  // Auto-poll every 25s while tab is visible + refresh immediately when switching back to the tab
  setInterval(() => {
    if (document.visibilityState !== 'hidden') syncLiveArena();
  }, AUTO_POLL_INTERVAL_MS);

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && Date.now() - lastSyncAt > 10_000) {
      syncLiveArena();
    }
  });
}

bootArena();
