// Client-side interactivity & live GenLayer Studionet 61999 + GitHub evidence auto-sync
// for `https://pnp.fun/verified-wasm/`.

import {createClient} from 'genlayer-js';
import {studionet} from 'genlayer-js/chains';
import {normalizeOpenRead} from '../../src/open-snapshot.mjs';
import {setAgentAppLinks} from './agent-apps.mjs';
import {readProfileLabels} from './profile-labels.mjs';
import {
  VWASM_STAGE4_RATCHETS,
  VWASM_TOTAL_SOCKETS,
  VWASM_TRACK_ID,
  VWASM_UNIVERSAL_BASELINE,
  VWASM_UNIVERSAL_MIN_STEP,
  VWASM_WINCH_CYCLES,
  computeVwasmTrackState,
  vwasmLeaderboardRowsMarkup,
  vwasmPromptForTarget,
  vwasmRaceChartSvg,
  vwasmStretchTargetsMarkup,
  vwasmSubmissionsMarkup,
} from './verified-wasm-arena-page.mjs';
import {initiativeTrackScope, selectionStandings, v6TrackSummary} from './standings.mjs';
import deployments from './wallet-tracks.json' with {type: 'json'};

const EVIDENCE_RAW_BASE = `https://raw.githubusercontent.com/MuncleUscles/${VWASM_TRACK_ID}/evidence`;
const AUTO_POLL_INTERVAL_MS = 25_000;
const fmtInt = n => Number(n).toLocaleString('en-US');

// 0. Mobile menu toggle
const menuBtn = document.querySelector('.masthead .menu-toggle');
if (menuBtn) {
  menuBtn.addEventListener('click', () => {
    const open = menuBtn.getAttribute('aria-expanded') === 'true';
    menuBtn.setAttribute('aria-expanded', open ? 'false' : 'true');
  });
}

// 1. Interactive target selector & clipboard copy
const targetSelect = document.getElementById('vwasm-agent-target');
const promptBox = document.getElementById('vwasm-agent-instructions');
const copyBtn = document.getElementById('vwasm-copy');
const copyStatus = document.getElementById('vwasm-copy-status');

if (targetSelect && promptBox) {
  targetSelect.addEventListener('change', () => {
    promptBox.value = vwasmPromptForTarget(targetSelect.value);
    setAgentAppLinks(promptBox.closest('.agent-card'), promptBox.value);
    if (copyStatus) copyStatus.textContent = '';
  });
}

if (copyBtn && promptBox) {
  copyBtn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(promptBox.value);
      if (copyStatus) copyStatus.textContent = 'Copied. Paste these instructions directly into Claude Code, Codex, Cursor, or Antigravity.';
    } catch {
      promptBox.focus();
      promptBox.select();
      if (copyStatus) copyStatus.textContent = 'Selected — press Cmd/Ctrl+C to copy.';
    }
  });
}

// 2. Live Studionet ResearchV6 + evidence/index.json hydration
let studioClient = null;
let syncInFlight = false;
const profileMap = new Map();

function rowFromSummaryItem(item) {
  if (!item || typeof item !== 'object') return null;
  const norm = normalizeOpenRead(item);
  return {
    id: String(norm.id ?? ''),
    pr: Number(norm.pr ?? norm.pull_request ?? 0) || null,
    status: String(norm.status ?? 'pending'),
    title: String(norm.title ?? norm.claim_excerpt ?? norm.id ?? ''),
    claim: String(norm.claim_excerpt ?? norm.claim ?? ''),
    githubAuthorId: norm.github_author_id ? String(norm.github_author_id) : null,
    authorPoints: String(norm.author_points ?? norm.initial_points ?? '0'),
    settledImpactPoints: String(norm.settled_impact_points ?? '0'),
    reservePoints: String(norm.reserve_points ?? '0'),
    returnedPoints: String(norm.returned_points ?? '0'),
    submittedAt: norm.submitted_at ?? norm.claim_comment_created_at ?? null,
    ratchet: norm.ratchet ?? null,
  };
}

async function syncLiveArena() {
  if (syncInFlight) return;
  syncInFlight = true;
  try {
    const ledger = deployments[VWASM_TRACK_ID]?.ledger;
    if (!ledger || !/^0x[0-9a-fA-F]{40}$/.test(ledger)) return;

    const [problemRes, standingsRes, evidenceRes] = await Promise.allSettled([
      fetch('/problem.json', {cache: 'no-store'}).then(r => (r.ok ? r.json() : null)),
      fetch('/standings.json', {cache: 'no-store'}).then(r => (r.ok ? r.json() : null)),
      fetch(`${EVIDENCE_RAW_BASE}/index.json`, {cache: 'no-store'}).then(r => (r.ok ? r.json() : null)),
    ]);

    const problemJson = problemRes.status === 'fulfilled' ? problemRes.value : null;
    if (Array.isArray(problemJson?.profileLabels)) {
      for (const entry of readProfileLabels(problemJson.profileLabels)) {
        profileMap.set(String(entry.id), entry.login);
      }
    }

    const byId = new Map();
    const pubRows = problemJson?.trackActivity?.[VWASM_TRACK_ID]?.rows;
    if (Array.isArray(pubRows)) {
      for (const r of pubRows) if (r?.id) byId.set(String(r.id), r);
    }

    const evEntries = evidenceRes.status === 'fulfilled' ? evidenceRes.value?.entries : null;
    if (Array.isArray(evEntries)) {
      for (const e of evEntries) {
        if (e?.id && !byId.has(String(e.id))) {
          byId.set(String(e.id), {
            id: String(e.id),
            pr: Number(e.pr) || null,
            status: String(e.status || 'credited'),
            title: String(e.title || e.id),
            githubAuthorId: e.githubAuthorId ? String(e.githubAuthorId) : null,
            authorPoints: String(e.authorPoints ?? '0'),
            ratchet: e.ratchet ?? null,
            submittedAt: e.submittedAt ?? null,
          });
        }
      }
    }

    try {
      if (!studioClient) studioClient = createClient({chain: studionet});
      const rawPage = await studioClient.readContract({
        address: ledger,
        functionName: 'list_contribution_summaries',
        args: [0, 64],
      });
      const page = normalizeOpenRead(rawPage);
      if (Array.isArray(page?.items)) {
        for (const item of page.items) {
          const row = rowFromSummaryItem(item);
          if (row?.id) byId.set(row.id, {...(byId.get(row.id) ?? {}), ...row});
        }
      }
    } catch {
      // Fall back gracefully to published + evidence CDN data when Studio RPC is busy.
    }

    const rows = [...byId.values()].sort(
      (a, b) => (Date.parse(b.submittedAt ?? '') || 0) - (Date.parse(a.submittedAt ?? '') || 0),
    );
    const state = computeVwasmTrackState(rows);
    const profileObj = Object.fromEntries(profileMap.entries());

    const setText = (id, txt) => {
      const el = document.getElementById(id);
      if (el) el.textContent = txt;
    };
    setText('vwasm-stat-bricks', `${state.provedSockets} / ${VWASM_TOTAL_SOCKETS}`);
    setText('vwasm-stat-bricks-note', `${state.pctProved}% proved · ${state.openStubs} open UNVERIFIED_STUB`);
    setText('vwasm-stat-universal', fmtInt(state.universalBest));
    setText(
      'vwasm-stat-universal-note',
      `9-wl (mean_9 + worst_9)//2 vcycles vs Winch ${fmtInt(VWASM_WINCH_CYCLES)}`,
    );
    setText('vwasm-stat-lemmas', `${fmtInt(state.sharedLemmas)} lemmas · ${fmtInt(state.defSockets)} ext`);
    setText('vwasm-stat-ctf', `${state.ctfBest} / 2`);
    setText(
      'vwasm-stat-count',
      state.creditedCount
        ? `${fmtInt(state.creditedCount)} credited rung${state.creditedCount === 1 ? '' : 's'} · AnTT CTF`
        : 'AnTT proof kernels broken',
    );
    setText('vwasm-active-inline', fmtInt(state.universalBest));

    const stretchEl = document.getElementById('vwasm-stretch-targets');
    if (stretchEl) stretchEl.innerHTML = vwasmStretchTargetsMarkup(state.universalBest, VWASM_UNIVERSAL_MIN_STEP);

    const chartEl = document.getElementById('vwasm-race-chart');
    if (chartEl) {
      chartEl.innerHTML = vwasmRaceChartSvg({
        baseline: VWASM_UNIVERSAL_BASELINE,
        best: state.universalBest,
        provedSockets: state.provedSockets,
        bestPr: state.universalBestPr,
      });
    }

    const standingsJson = standingsRes.status === 'fulfilled' ? standingsRes.value : null;
    let standingsRows = standingsJson?.selections?.[VWASM_TRACK_ID]?.rows ?? [];
    if (!standingsRows.length && rows.length) {
      const feedObj = {
        ledger,
        protocolVersion: 6,
        count: String(rows.length),
        checkedAt: new Date().toISOString(),
        rows,
      };
      const computed = selectionStandings([initiativeTrackScope(VWASM_TRACK_ID, v6TrackSummary(feedObj, feedObj))]);
      if (Array.isArray(computed?.rows)) standingsRows = computed.rows;
    }

    const lbBody = document.getElementById('vwasm-leaderboard-body');
    if (lbBody) lbBody.innerHTML = vwasmLeaderboardRowsMarkup(standingsRows, profileObj);

    const subList = document.getElementById('vwasm-submissions-list');
    if (subList) subList.innerHTML = vwasmSubmissionsMarkup(rows, profileObj);
  } finally {
    syncInFlight = false;
  }
}

void syncLiveArena();
setInterval(() => {
  if (!document.hidden) void syncLiveArena();
}, AUTO_POLL_INTERVAL_MS);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) void syncLiveArena();
});
