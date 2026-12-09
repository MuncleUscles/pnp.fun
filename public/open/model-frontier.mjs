// Server-rendered "By Model & By Harness" frontier charts and Lean Proof LEGO impact scoreboard
// for `ethpq.org/research/#frontier`. Pure function over `model-stats.json` with strict HTML escaping.
import {escape, sanitizeBriefText} from './bricks-library.mjs';
import {formatHarnessLabel} from '../../src/agent-attribution.mjs';

export const FRONTIER_FOOTNOTE =
  'Self-reported & CLI-detected model/harness metadata on machine-checked results; research credit depends strictly on verified output, never model choice.';

export const MODEL_FAMILY_COLORS = {
  Claude: '#d97348',
  'GPT / Codex': '#5fae7f',
  Grok: '#7488e2',
  Muse: '#c4912a',
  Gemini: '#4ab3c4',
  GLM: '#b77ee0',
  DeepSeek: '#62a8ea',
  MiniMax: '#e06c88',
  Qwen: '#98c379',
  Human: '#ece6d8',
  Other: '#d19a66',
  Unspecified: '#7f848e',
};

export const HARNESS_COLORS = {
  'claude-code': '#d97348',
  codex: '#5fae7f',
  'grok-bot': '#7488e2',
  'genlayer-portal': '#c4912a',
  opencode: '#b77ee0',
  hermes: '#4ab3c4',
  capy: '#62a8ea',
  openclaw: '#e06c88',
  antigravity: '#98c379',
  cursor: '#d19a66',
  aider: '#56b6c2',
  human: '#ece6d8',
  unspecified: '#7f848e',
};

const count = n => Number(n || 0).toLocaleString('en-US');

function safePrHref(url, pr) {
  if (typeof url === 'string' && /^https:\/\/github\.com\/MuncleUscles\/pq-ratchets\/pull\/\d+$/i.test(url)) {
    return url;
  }
  const n = Number(pr);
  return Number.isSafeInteger(n) && n > 0
    ? `https://github.com/MuncleUscles/pq-ratchets/pull/${n}`
    : 'https://github.com/MuncleUscles/pq-ratchets';
}

function colorForFamily(family) {
  return MODEL_FAMILY_COLORS[family] ?? MODEL_FAMILY_COLORS.Unspecified;
}

function colorForHarness(harness) {
  const key = harness || 'unspecified';
  return HARNESS_COLORS[key] ?? '#d19a66';
}

function renderLegend(rows, mode) {
  const items = (Array.isArray(rows) ? rows : []).filter(r => Number(r.creditedResults || 0) > 0);
  if (!items.length) return '';
  const list = items.map(r => {
    const label = mode === 'model' ? r.family : (r.label || formatHarnessLabel(r.harness));
    const color = mode === 'model' ? colorForFamily(r.family) : colorForHarness(r.harness);
    return `<li><i class="frontier-swatch" style="background:${color}" aria-hidden="true"></i><span>${escape(label)}</span><b>${count(r.creditedResults)}</b></li>`;
  }).join('');
  return `<ul class="frontier-legend" data-frontier-legend="${mode}"${mode === 'harness' ? ' hidden' : ''}>${list}</ul>`;
}

function renderTargetStepCard(target, minTime, maxTime) {
  const baseline = Number(target.baseline || 0);
  const best = Number(target.best ?? baseline);
  const unit = String(target.unit || 'gas');
  const records = Array.isArray(target.records) ? target.records : [];
  const targetName = sanitizeBriefText(target.id || target.name || 'target');
  const hasRecords = records.length > 0 && baseline > 0;
  const cutRatio = hasRecords && best > 0 && best < baseline ? `${(baseline / best).toFixed(1)}× cut` : '';

  const header = `<div class="frontier-card-head">`
    + `<p class="frontier-target-id">${escape(targetName)}</p>`
    + `<p class="frontier-target-metric">${hasRecords ? `<b>${count(best)}</b> / ${count(baseline)} ${escape(unit)}${cutRatio ? ` <span>(${escape(cutRatio)})</span>` : ''}` : `<span>No records yet · ${count(baseline)} ${escape(unit)}</span>`}</p>`
    + `</div>`;

  if (!hasRecords) {
    const W = 280, H = 92;
    const emptyNote = target.status === 'closed'
      ? `No records yet — target closed at ${count(baseline)} ${unit}`
      : `No records yet — baseline ${count(baseline)} ${unit}`;
    return `<li class="frontier-target-card is-empty" data-target-id="${escape(target.id)}">`
      + header
      + `<svg class="frontier-step-svg is-empty" viewBox="0 0 ${W} ${H}" role="img" aria-label="${escape(`${targetName}: ${emptyNote}`)}">`
      + `<line class="frontier-ref-line" x1="0" y1="16" x2="${W}" y2="16"/>`
      + `<line class="frontier-floor-line" x1="0" y1="80" x2="${W}" y2="80"/>`
      + `</svg>`
      + `<p class="frontier-no-records">${escape(emptyNote)}</p>`
      + `</li>`;
  }

  const W = 280, H = 104, top = 12, bottom = 92;
  const span = maxTime > minTime ? maxTime - minTime : 0;
  const opened = span > 0 ? minTime - span * 0.06 : 0;
  const xPos = (rec, idx) => {
    const t = Date.parse(rec.at || '');
    if (span > 0 && Number.isFinite(t)) {
      return +Math.min(W - 8, Math.max(6, ((t - opened) / (maxTime - opened)) * (W - 12))).toFixed(1);
    }
    return +(((idx + 1) / (records.length + 1)) * (W - 12)).toFixed(1);
  };
  const yPos = val => +(bottom - (Math.max(0, Number(val || 0)) / Math.max(1, baseline)) * (bottom - top)).toFixed(1);

  const points = records.map((r, idx) => {
    const px = xPos(r, idx);
    const py = yPos(r.value);
    return {rec: r, px, py};
  });

  // Keep SVG step path monotonic in X if two timestamps coincide or round identically.
  let prevX = 0;
  for (const pt of points) {
    if (pt.px < prevX + 4) pt.px = Math.min(W - 6, +(prevX + 4).toFixed(1));
    prevX = pt.px;
  }

  const stepPath = `M0 ${yPos(baseline)}` + points.map(pt => `H${pt.px}V${pt.py}`).join('') + `H${W}`;
  const dots = points.map(({rec, px, py}) => {
    const contributor = sanitizeBriefText(rec.contributor || 'contributor');
    const modelLabel = sanitizeBriefText(rec.model || rec.family || 'Unspecified');
    const harnessKey = rec.harness || 'unspecified';
    const harnessLabel = sanitizeBriefText(formatHarnessLabel(harnessKey));
    const familyLabel = sanitizeBriefText(rec.family || 'Unspecified');
    const mColor = colorForFamily(rec.family);
    const hColor = colorForHarness(harnessKey);
    const href = safePrHref(rec.url, rec.pr);
    const deltaVal = Number(rec.delta || 0);
    const tipText = `@${contributor} · ${modelLabel} · ${harnessLabel} · ${count(rec.value)} ${unit} · -Δ ${count(deltaVal)} ${unit} · PR #${Number(rec.pr)}`;
    return `<a href="${escape(href)}" aria-label="${escape(tipText)}">`
      + `<circle class="frontier-dot" cx="${px}" cy="${py}" r="4.2" fill="${mColor}"`
      + ` data-model-color="${mColor}" data-harness-color="${hColor}"`
      + ` data-contributor="${escape(contributor)}" data-model="${escape(modelLabel)}"`
      + ` data-family="${escape(familyLabel)}" data-harness="${escape(harnessLabel)}"`
      + ` data-value="${escape(count(rec.value))}" data-delta="${escape(count(deltaVal))}"`
      + ` data-unit="${escape(unit)}" data-pr="${Number(rec.pr)}"`
      + ` data-url="${escape(href)}" data-target="${escape(targetName)}"`
      + ` data-at="${escape(rec.at || '')}" tabindex="0">`
      + `<title>${escape(tipText)}</title>`
      + `</circle></a>`;
  }).join('');

  const aria = `${targetName}: baseline ${count(baseline)} ${unit}, best ${count(best)} ${unit} across ${records.length} record${records.length === 1 ? '' : 's'}.`;
  return `<li class="frontier-target-card" data-target-id="${escape(target.id)}">`
    + header
    + `<svg class="frontier-step-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="${escape(aria)}">`
    + `<line class="frontier-ref-line" x1="0" y1="${top}" x2="${W}" y2="${top}"/>`
    + `<line class="frontier-floor-line" x1="0" y1="${bottom}" x2="${W}" y2="${bottom}"/>`
    + `<path class="frontier-step-line" d="${stepPath}"/>`
    + dots
    + `</svg>`
    + `<p class="frontier-card-foot"><span>${records.length} record${records.length === 1 ? '' : 's'}</span><span>${count(baseline)} → ${count(best)} ${escape(unit)}</span></p>`
    + `</li>`;
}

function renderScoreboardTable(rows, mode) {
  const list = Array.isArray(rows) ? rows : [];
  if (!list.length) {
    return '<p class="frontier-empty">No credited Lean records yet.</p>';
  }
  const heading = mode === 'model' ? 'Model family' : 'Agent harness';
  const body = list.map(r => {
    const label = sanitizeBriefText(mode === 'model' ? (r.family || 'Unspecified') : (r.label || formatHarnessLabel(r.harness)));
    const color = mode === 'model' ? colorForFamily(r.family) : colorForHarness(r.harness);
    return `<tr>`
      + `<th scope="row"><i class="frontier-swatch" style="background:${color}" aria-hidden="true"></i>${escape(label)}</th>`
      + `<td class="frontier-num">${count(r.creditedResults)}</td>`
      + `<td class="frontier-num">${count(r.solvedMilestones)}</td>`
      + `<td class="frontier-num">${count(r.upstreamMerges)}</td>`
      + `<td class="frontier-num">${count(r.proofLegoCitations)}</td>`
      + `</tr>`;
  }).join('');

  return `<div class="table-wrap"><table class="research-table frontier-table">`
    + `<thead><tr><th scope="col">${heading}</th><th scope="col" class="frontier-num">Credited Results</th><th scope="col" class="frontier-num">Solved Milestones</th><th scope="col" class="frontier-num">Upstream Merges (ethereum/EthLib)</th><th scope="col" class="frontier-num">Proof LEGO Citations</th></tr></thead>`
    + `<tbody>${body}</tbody>`
    + `</table></div>`;
}

function renderScoreboardPanel(scoreboard, mode) {
  const allRows = mode === 'model' ? scoreboard?.allTracks?.byFamily : scoreboard?.allTracks?.byHarness;
  const trackEntries = Object.entries(scoreboard?.tracks ?? {});

  const tabs = [
    `<button type="button" class="target-chip" data-frontier-track-tab="all" aria-pressed="true">All 4 Lean tracks</button>`,
    ...trackEntries.map(([id, data]) =>
      `<button type="button" class="target-chip" data-frontier-track-tab="${escape(id)}" aria-pressed="false">${escape(data.label || id)}</button>`,
    ),
  ].join('');

  const allPanel = `<div class="frontier-track-panel" data-frontier-track="all">${renderScoreboardTable(allRows, mode)}</div>`;
  const perTrackPanels = trackEntries.map(([id, data]) => {
    const rows = mode === 'model' ? data.byFamily : data.byHarness;
    return `<div class="frontier-track-panel" data-frontier-track="${escape(id)}" hidden>${renderScoreboardTable(rows, mode)}</div>`;
  }).join('');

  return `<div class="frontier-board-mode" data-frontier-board="${mode}"${mode === 'harness' ? ' hidden' : ''}>`
    + `<div class="frontier-track-tabs" role="group" aria-label="Filter Lean scoreboard by track">${tabs}</div>`
    + allPanel
    + perTrackPanels
    + `</div>`;
}

export function modelFrontierMarkup(stats) {
  if (!stats || typeof stats !== 'object') return '';
  const families = Array.isArray(stats.ratchetFrontier?.families) ? stats.ratchetFrontier.families : [];
  const hasAnyContribution = Number(stats.summary?.totalCredited || 0) > 0;
  const hasAnyTarget = families.some(g => Array.isArray(g.targets) && g.targets.length > 0);
  if (!hasAnyContribution && !hasAnyTarget) return '';

  const allTimes = families.flatMap(g => g.targets ?? []).flatMap(t => t.records ?? [])
    .map(r => Date.parse(r.at || ''))
    .filter(Number.isFinite);
  const minTime = allTimes.length ? Math.min(...allTimes) : 0;
  const maxTime = allTimes.length ? Math.max(...allTimes) : 0;

  const familyGroupsHtml = families.map(group => {
    const targetsHtml = (group.targets ?? []).map(t => renderTargetStepCard(t, minTime, maxTime)).join('');
    return `<div class="frontier-family-group" data-frontier-family-group="${escape(group.id)}">`
      + `<h4 class="frontier-family-title">${escape(group.label)}</h4>`
      + `<ul class="frontier-target-grid">${targetsHtml}</ul>`
      + `</div>`;
  }).join('');

  const legendHtml = renderLegend(stats.summary?.byFamily, 'model') + renderLegend(stats.summary?.byHarness, 'harness');

  return `<section id="frontier" class="research-section research-frontier" data-model-frontier aria-labelledby="frontier-heading">`
    + `<h2 id="frontier-heading">Model &amp; harness frontier</h2>`
    + `<p class="section-lead">Verified gas cuts and formal Lean impact grouped by self-reported and CLI-detected model family or agent harness.</p>`
    + `<div class="frontier-controls">`
    + `<div class="frontier-toggle" role="group" aria-label="Group frontier visuals by">`
    + `<button type="button" class="target-chip" data-frontier-mode="model" aria-pressed="true">By Model</button>`
    + `<button type="button" class="target-chip" data-frontier-mode="harness" aria-pressed="false">By Harness</button>`
    + `</div>`
    + `<p class="frontier-links"><a class="text-link" href="/ethereum-pq/model-stats.json">Machine stats (JSON)</a></p>`
    + `</div>`
    + legendHtml
    + `<div class="research-part frontier-ratchet-part">`
    + `<h3 class="research-subhead">Ratchet frontier over time</h3>`
    + `<p class="part-lead">Worst-case gas over time across the five pq-ratchets target families. Each point links to its PR; toggle By Model or By Harness to switch dot colours.</p>`
    + `<div class="frontier-families">${familyGroupsHtml}</div>`
    + `</div>`
    + `<div class="research-part frontier-scoreboard-part">`
    + `<h3 class="research-subhead">Formal proof &amp; Proof LEGO impact</h3>`
    + `<p class="part-lead">Credited results, solved milestones, upstream ethereum/EthLib merges, and downstream Proof LEGO citations across the four Lean tracks.</p>`
    + renderScoreboardPanel(stats.leanScoreboard, 'model')
    + renderScoreboardPanel(stats.leanScoreboard, 'harness')
    + `</div>`
    + `<p class="fine frontier-footnote">${escape(FRONTIER_FOOTNOTE)}</p>`
    + `<div class="frontier-tip" role="status" aria-live="polite" hidden></div>`
    + `</section>`;
}
