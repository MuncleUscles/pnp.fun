// Human-facing Composable Proof Library section rendered on `ethpq.org/research/`.
// Displays aggregate Proof LEGO metrics and the top load-bearing verified Lean bricks
// (`[Upstream types] -> [Theorem brick + collapsible Lean signature] -> [Downstream reuses & open milestones]`).
import {leanBlock} from './lean-highlight.mjs';

const escape = text => String(text ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const count = n => Number(n || 0).toLocaleString('en-US');
const formatKB = bytes => `${(Math.max(0, Number(bytes || 0)) / 1024).toFixed(1)} KB`;

const TRACK_LABELS = {
  'pq-evm-blueprints': 'Blueprints & EthLib',
  'post-quantum-signatures': 'Signatures',
  'keccak-proving': 'Keccak',
  'verified-ethereum': 'Protocol Soundness',
};

const TRACK_ORDER = [
  'pq-evm-blueprints',
  'post-quantum-signatures',
  'keccak-proving',
  'verified-ethereum',
];

// Keep ethpq.org/research/ free of disallowed terms across dynamic contribution titles/statements.
const BANNED_BRIEF_RE = /royalt|payout|management fee|Wave|Season|co-sponsor|used by|adopted|partner/i;

function sanitizeBriefText(text) {
  return String(text ?? '')
    .replace(/\b(?:Season|Wave)\s+[0-9.]+\b[:\s·—–-]*/gi, '')
    .replace(/\bused by\b/gi, 'built on by')
    .replace(/\badopted\b/gi, 'reused')
    .replace(/\bpartner\w*\b/gi, 'contributor')
    .replace(/\b(?:royalt\w*|payout\w*|co-sponsor\w*|management fee)\b/gi, 'credit')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function selectShowcaseBricks(bricks, limit = 8) {
  const chosen = [];
  const seenIds = new Set();
  for (const track of TRACK_ORDER) {
    const candidates = bricks.filter(b => b.track === track && !seenIds.has(b.id));
    for (const b of candidates.slice(0, 2)) {
      chosen.push(b);
      seenIds.add(b.id);
    }
  }
  for (const b of bricks) {
    if (chosen.length >= limit) break;
    if (seenIds.has(b.id)) continue;
    chosen.push(b);
    seenIds.add(b.id);
  }
  return chosen.slice(0, limit).sort((a, b) =>
    b.usedByCount - a.usedByCount ||
    b.transitiveUsedByCount - a.transitiveUsedByCount ||
    Number(BigInt(b.impactPointsEarned || '0') - BigInt(a.impactPointsEarned || '0')) ||
    b.chainDepth - a.chainDepth ||
    a.track.localeCompare(b.track) ||
    (b.pr ?? 0) - (a.pr ?? 0),
  );
}

function renderChips(items, fallbackLabel, maxItems = 3) {
  const list = (Array.isArray(items) ? items : [])
    .map(item => sanitizeBriefText(item))
    .filter(Boolean)
    .slice(0, maxItems);
  if (!list.length) return `<span class="brick-empty">${escape(fallbackLabel)}</span>`;
  return `<ul class="brick-chips">${list.map(item => `<li><code>${escape(item)}</code></li>`).join('')}</ul>`;
}

function renderBrickCard(brick) {
  const trackLabel = TRACK_LABELS[brick.track] ?? brick.track;
  const prHref = /^https:\/\/github\.com\/MuncleUscles\//.test(brick.url || '')
    ? brick.url
    : `https://github.com/MuncleUscles/${brick.track}`;
  const prLabel = brick.pr ? `${brick.track}#${brick.pr}` : brick.id;
  const title = sanitizeBriefText(brick.title || brick.theorem || brick.id);
  const rawStmt = brick.surfaceStatement || brick.formalStatement || '';
  const stmtSafe = rawStmt && !BANNED_BRIEF_RE.test(rawStmt) ? rawStmt : '';

  const inputSource = brick.sockets?.inputs?.length ? brick.sockets.inputs : brick.sockets?.upstreamSymbols;
  const inputsHtml = renderChips(inputSource, 'Closed Lean theorem', 3);

  const reuseCount = Number(brick.usedByCount || 0);
  const reuseLabel = reuseCount > 0
    ? `Built on by ${reuseCount} ${reuseCount === 1 ? 'proof' : 'proofs'}`
    : 'Ready to compose';
  const earned = BigInt(brick.impactPointsEarned || '0');
  const creditLine = earned > 0n
    ? `<span class="brick-credit">${count(earned.toString())} dependency credit</span>`
    : '';
  const milestones = (brick.plugsIntoOpenMilestones ?? []).slice(0, 2);
  const milestoneHtml = milestones.length
    ? `<p class="brick-milestones">Open targets: ${milestones.map(m => `<code>${escape(sanitizeBriefText(m.id))}</code>`).join(' ')}</p>`
    : '';

  const stmtFold = stmtSafe
    ? `<details class="fold brick-stmt"><summary>Lean statement</summary>${leanBlock(stmtSafe)}</details>`
    : '';

  return `<li class="brick-card">`
    + `<div class="brick-head"><span class="brick-track">${escape(trackLabel)}</span>`
    + `<span class="brick-meta"><a href="${escape(prHref)}">${escape(prLabel)}</a> · @${escape(sanitizeBriefText(brick.author || 'contributor'))} · ${escape(formatKB(brick.closureBytes))} closure · ${brick.closureCount}/${brick.limits?.maxImported ?? 32} bundles</span></div>`
    + `<h3><a href="${escape(prHref)}">${escape(title)}</a></h3>`
    + `<div class="brick-flow">`
    + `<div class="brick-col"><p class="brick-col-label">Inputs</p>${inputsHtml}</div>`
    + `<div class="brick-col"><p class="brick-col-label">Theorem brick</p><p class="brick-call"><code>${escape(brick.call)}</code></p>${stmtFold}</div>`
    + `<div class="brick-col"><p class="brick-col-label">Downstream</p><p class="brick-reuse"><strong>${escape(reuseLabel)}</strong>${creditLine ? ` · ${creditLine}` : ''}</p>${milestoneHtml}</div>`
    + `</div></li>`;
}

export function bricksLibraryMarkup(index) {
  if (!index || !Array.isArray(index.bricks) || !index.bricks.length) return '';
  const stats = index.stats ?? {};
  const maxImported = index.limits?.maxImported ?? 32;
  const maxClosureKB = Math.round((index.limits?.maxClosureBytes ?? 1048576) / 1024);
  const showcase = selectShowcaseBricks(index.bricks.map(b => ({...b, limits: index.limits})), 8);
  if (!showcase.length) return '';

  const statItems = [
    [count(stats.totalBricks ?? index.bricks.length), 'verified Lean bricks'],
    [count(stats.composedBricks ?? 0), `composed (${stats.maxChainHops ?? 0}-hop deepest chain)`],
    [count(stats.totalDownstreamReuses ?? 0), 'downstream reuses'],
    [count(stats.totalDependencyCreditPoints ?? '0'), 'dependency credit points'],
  ];

  const html = `<section id="bricks" class="research-section research-bricks" aria-labelledby="bricks-heading">`
    + `<h2 id="bricks-heading">Composable proof library</h2>`
    + `<ul class="status-counts bricks-stats">${statItems.map(([n, label]) => `<li><b>${escape(n)}</b>${escape(label)}</li>`).join('')}</ul>`
    + `<p class="section-lead">Verified Lean proofs act as typed bricks: later submissions import an earlier bundle by SHA-256 up to ${maxImported} bundles and ${count(maxClosureKB)} KB transitive closure, routing dependency credit automatically.</p>`
    + `<p class="bricks-links"><a class="text-link" href="/ethereum-pq/bricks.json">Machine index (JSON)</a><a class="text-link" href="/#/contributions?track=ethereum-pq">All submissions</a></p>`
    + `<ol class="brick-list">${showcase.map(renderBrickCard).join('')}</ol>`
    + `</section>`;
  return html;
}
