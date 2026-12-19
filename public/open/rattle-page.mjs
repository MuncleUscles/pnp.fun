// Client-side interactivity & live GenLayer Studionet ledger hydration for `https://pnp.fun/rattle-json/`.

import {createClient} from 'genlayer-js';
import {studionet} from 'genlayer-js/chains';
import {createDashboardReaders} from '../../src/dashboard-read.mjs';
import {setAgentAppLinks} from './agent-apps.mjs';
import {readTrackFeed} from './problem-directory.mjs';
import {readProfileLabels} from './profile-labels.mjs';
import {
  RATTLE_DEFAULT_BASELINE,
  RATTLE_DOM_BASELINE,
  RATTLE_DOM_MIN_STEP,
  RATTLE_TRACK_ID,
  extractCtfScoreFromRow,
  extractDomMetricFromRow,
  extractMetricFromRow,
  rattleDomRaceChartSvg,
  rattleDomStepChartSvg,
  rattleLeaderboardRowsMarkup,
  rattlePromptForTarget,
  rattleRaceChartSvg,
  rattleStepChartSvg,
  rattleSubmissionsMarkup,
  sortRowsOldestFirst,
  stretchTargetsMarkup,
} from './rattle-arena-page.mjs';
import {initiativeTrackScope, selectionStandings, v6TrackSummary} from './standings.mjs';
import deployments from './wallet-tracks.json' with {type: 'json'};

const baseline = Number(document.body?.dataset?.rattleBaseline) || RATTLE_DEFAULT_BASELINE;
const domBaseline = Number(document.body?.dataset?.rattleDomBaseline) || RATTLE_DOM_BASELINE;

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

// 2. Live hydration of Race Chart, Step-Down Frontier, Ledger Strip, Leaderboard & Submissions
const profileMap = new Map();
let latestFeed = null;
let latestStandingsRows = null;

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

function renderLiveArena() {
  const rows = Array.isArray(latestFeed?.rows) ? latestFeed.rows : [];
  const credited = rows.filter(r => r.status === 'credited');
  const bestByWallet = new Map();
  const domBestByWallet = new Map();
  const countByAuthor = new Map();
  let bestMetric = null;
  let bestRow = null;
  let bestDomMetric = null;
  let bestDomRow = null;
  let bestCtf = 0;
  const stepRecords = [];
  const domStepRecords = [];

  for (const row of sortRowsOldestFirst(credited)) {
    const authorKey = String(row.githubAuthorId ?? '');
    if (authorKey) countByAuthor.set(authorKey, (countByAuthor.get(authorKey) ?? 0) + 1);
    const dm = extractDomMetricFromRow(row);
    if (dm) {
      const w = String(row.evidence?.wallet ?? row.wallet ?? '').toLowerCase();
      if (w && (!domBestByWallet.has(w) || dm < domBestByWallet.get(w))) domBestByWallet.set(w, dm);
      if (authorKey && (!domBestByWallet.has(authorKey) || dm < domBestByWallet.get(authorKey))) domBestByWallet.set(authorKey, dm);
      if (!bestDomMetric || dm < bestDomMetric) {
        bestDomMetric = dm;
        bestDomRow = row;
        domStepRecords.push({label: row.pr ? `PR #${row.pr}` : 'Record', cycles: dm});
      }
    }
    const m = extractMetricFromRow(row);
    if (m) {
      const w = String(row.evidence?.wallet ?? row.wallet ?? '').toLowerCase();
      if (w && (!bestByWallet.has(w) || m < bestByWallet.get(w))) bestByWallet.set(w, m);
      if (authorKey && (!bestByWallet.has(authorKey) || m < bestByWallet.get(authorKey))) bestByWallet.set(authorKey, m);
      if (!bestMetric || m < bestMetric) {
        bestMetric = m;
        bestRow = row;
        stepRecords.push({label: row.pr ? `PR #${row.pr}` : 'Record', cycles: m});
      }
    }
    const ctf = extractCtfScoreFromRow(row);
    if (ctf > bestCtf) bestCtf = ctf;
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
      domStatNote.textContent = bestDomRow?.pr
        ? `Main Track · Full DOM Tape record (PR #${bestDomRow.pr})`
        : 'Main Track · Full DOM Tape record (cycles / KiB)';
    }
  }
  if (domRaceBox) {
    domRaceBox.innerHTML = rattleDomRaceChartSvg({
      baseline: domBaseline,
      best: bestDomMetric,
      bestSub: bestDomMetric
        ? `${(40609 / bestDomMetric).toFixed(2)}× faster than serde_json::Value${bestDomRow?.pr ? ` · PR #${bestDomRow.pr}` : ''} · 0 axioms · C & Rust linkable`
        : null,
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
    statCount.textContent = `${credited.length.toLocaleString('en-US')} credited rung${credited.length === 1 ? '' : 's'} · AnTT kernels broken`;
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

  // Recompute standings from live feed if available, falling back to published standings.json
  let rankRows = latestStandingsRows;
  if (latestFeed) {
    const computed = selectionStandings([
      initiativeTrackScope(RATTLE_TRACK_ID, v6TrackSummary(latestFeed, latestFeed)),
    ]);
    if (computed?.rows?.length) rankRows = computed.rows;
  }

  const lbBody = document.getElementById('rattle-leaderboard-body');
  if (lbBody && Array.isArray(rankRows)) {
    lbBody.innerHTML = rattleLeaderboardRowsMarkup(rankRows, profileMap, bestByWallet, countByAuthor, domBestByWallet);
  }

  const feedList = document.getElementById('rattle-submissions-list');
  if (feedList && latestFeed) {
    feedList.innerHTML = rattleSubmissionsMarkup(rows, profileMap);
  }
}

async function hydrateFromPublishedAndChain() {
  try {
    const [probRes, standRes, contribRes] = await Promise.all([
      fetch('/problem.json', {cache: 'no-cache', signal: AbortSignal.timeout(8000)}).catch(() => null),
      fetch('/standings.json', {cache: 'no-cache', signal: AbortSignal.timeout(8000)}).catch(() => null),
      fetch('/contributors.json', {cache: 'no-cache', signal: AbortSignal.timeout(8000)}).catch(() => null),
    ]);
    if (probRes?.ok) {
      const prob = await probRes.json();
      if (prob?.profileLabels) absorbProfiles(prob.profileLabels);
      if (prob?.trackActivity?.[RATTLE_TRACK_ID]) latestFeed = prob.trackActivity[RATTLE_TRACK_ID];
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
    renderLiveArena();
    if (latestFeed && (await resolveMissingFeedProfiles(latestFeed))) renderLiveArena();
  } catch {
    // Static HTML already contains build-time state.
  }

  // Poll live GenLayer Studionet ResearchV6 contract when deployed (skip placeholder 0x1111... address)
  const ledger = deployments[RATTLE_TRACK_ID]?.ledger ?? '';
  if (!/^0x[0-9a-fA-F]{40}$/.test(ledger) || /^0x1{40}$/i.test(ledger)) return;
  try {
    const {trackReads} = createDashboardReaders({
      client: createClient({chain: studionet}),
      trackContracts: {[RATTLE_TRACK_ID]: ledger},
    });
    const liveFeed = await readTrackFeed(RATTLE_TRACK_ID, trackReads[RATTLE_TRACK_ID], {
      unchangedPage: latestFeed?.rows,
    });
    if (liveFeed) {
      latestFeed = liveFeed;
      renderLiveArena();
      if (await resolveMissingFeedProfiles(liveFeed)) renderLiveArena();
    }
  } catch {
    // Keep published snapshot state on RPC busy/offline.
  }
}

hydrateFromPublishedAndChain();
