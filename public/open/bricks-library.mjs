// Human-facing Visual Proof LEGO Explorer rendered on `ethpq.org/` (teaser) and `ethpq.org/research/#bricks`.
// Also exports shared safe rendering helpers reused by `bricks-explorer.mjs` during client-side hydration.
import {leanBlock} from './lean-highlight.mjs';
import {judgedByMarkup} from './judged-by.mjs';

export const escape = text => String(text ?? '')
  .replaceAll('&', '&amp;')
  .replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;')
  .replaceAll("'", '&#39;');

export const count = n => Number(n || 0).toLocaleString('en-US');
export const formatKB = bytes => `${(Math.max(0, Number(bytes || 0)) / 1024).toFixed(1)} KB`;

export const TRACK_META = {
  'pq-evm-blueprints': {label: 'Blueprints & EthLib', slug: 'blueprints'},
  'post-quantum-signatures': {label: 'Signatures', slug: 'signatures'},
  'keccak-proving': {label: 'Keccak', slug: 'keccak'},
  'verified-ethereum': {label: 'Protocol Soundness', slug: 'soundness'},
  'pq-theory': {label: 'Theory', slug: 'theory'},
};

export const TRACK_LABELS = Object.fromEntries(
  Object.entries(TRACK_META).map(([id, meta]) => [id, meta.label]),
);

export const TRACK_ORDER = [
  'pq-evm-blueprints',
  'post-quantum-signatures',
  'keccak-proving',
  'verified-ethereum',
  'pq-theory',
];

// Keep ethpq.org/research/ free of disallowed terms across dynamic contribution titles/statements.
export const BANNED_BRIEF_RE = /royalt|payout|management fee|Wave|Season|co-sponsor|used by|adopted|partner/i;

export function sanitizeBriefText(text) {
  return String(text ?? '')
    .replace(/\b(?:Season|Wave)\s*[0-9.]*[.: \t—–-]*/gi, '')
    .replace(/(?:Season|Wave)/gi, '')
    .replace(/used by/gi, 'built on by')
    .replace(/adopted/gi, 'reused')
    .replace(/partner\w*/gi, 'contributor')
    .replace(/(?:royalt\w*|payout\w*|co-sponsor\w*|management fee)/gi, 'credit')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export function truncateText(text, maxLen = 78) {
  const s = String(text ?? '').trim();
  if (s.length <= maxLen) return s;
  const cut = s.slice(0, maxLen - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > maxLen * 0.55 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

export function safePrHref(brick) {
  return /^https:\/\/github\.com\/MuncleUscles\/[a-z0-9._-]+\/pull\/\d+/i.test(brick?.url || '')
    ? brick.url
    : `https://github.com/MuncleUscles/${encodeURIComponent(brick?.track || 'pq-evm-blueprints')}`;
}

function trackMeta(track) {
  return TRACK_META[track] ?? {label: track || 'Research', slug: 'blueprints'};
}

function compareBricksImpact(a, b) {
  return Number(b.usedByCount || 0) - Number(a.usedByCount || 0)
    || Number(b.transitiveUsedByCount || 0) - Number(a.transitiveUsedByCount || 0)
    || Number(BigInt(b.impactPointsEarned || '0') - BigInt(a.impactPointsEarned || '0'))
    || Number(b.chainDepth || 0) - Number(a.chainDepth || 0)
    || String(a.track || '').localeCompare(String(b.track || ''))
    || Number(b.pr || 0) - Number(a.pr || 0);
}

export function selectShowcaseBricks(bricks, limit = 12) {
  const chosen = [];
  const seenIds = new Set();
  const perTrack = Math.max(2, Math.ceil(limit / TRACK_ORDER.length));
  for (const track of TRACK_ORDER) {
    const candidates = bricks.filter(b => b.track === track && !seenIds.has(b.id));
    for (const b of candidates.slice(0, perTrack)) {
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
  return chosen.slice(0, limit).sort(compareBricksImpact);
}

function buildLinearChain(byId, startBrick, maxNodes = 3) {
  const chain = [];
  const seen = new Set();
  let cur = startBrick;
  while (cur && !seen.has(cur.id) && chain.length < maxNodes) {
    chain.push(cur);
    seen.add(cur.id);
    const deps = (cur.dependencies ?? [])
      .map(id => byId.get(id))
      .filter(dep => dep && !seen.has(dep.id))
      .sort((a, b) =>
        Number(b.chainDepth || 0) - Number(a.chainDepth || 0)
        || Number(b.usedByCount || 0) - Number(a.usedByCount || 0)
        || String(a.id).localeCompare(String(b.id)),
      );
    cur = deps[0] ?? null;
  }
  return chain;
}

export function buildTransitiveClosure(byId, startBrick, maxNodes = 10) {
  if (!startBrick) return {nodes: [], totalDependencies: 0};
  const visited = new Set([startBrick.id]);
  const layers = [{brick: startBrick, hop: 0}];
  const queue = [{brick: startBrick, hop: 0}];
  let totalDependencies = 0;

  while (queue.length) {
    const {brick, hop} = queue.shift();
    const deps = (brick.dependencies ?? [])
      .map(id => byId.get(id))
      .filter(Boolean)
      .sort((a, b) =>
        Number(b.chainDepth || 0) - Number(a.chainDepth || 0)
        || Number(b.usedByCount || 0) - Number(a.usedByCount || 0)
        || String(a.id).localeCompare(String(b.id)),
      );
    for (const dep of deps) {
      if (visited.has(dep.id)) continue;
      visited.add(dep.id);
      totalDependencies += 1;
      if (layers.length < maxNodes) {
        layers.push({brick: dep, hop: hop + 1});
      }
      queue.push({brick: dep, hop: hop + 1});
    }
  }
  return {nodes: layers, totalDependencies};
}

export function selectFeaturedChains(index, maxPerTower = 3) {
  const bricks = Array.isArray(index?.bricks) ? index.bricks : [];
  if (!bricks.length) return [];
  const byId = new Map(bricks.map(b => [b.id, b]));
  const towers = [];

  for (const track of TRACK_ORDER) {
    const inTrack = bricks.filter(b => b.track === track);
    if (!inTrack.length) continue;
    const ranked = [...inTrack].sort((a, b) => {
      const aResolved = (a.dependencies ?? []).some(id => byId.has(id)) ? 1 : 0;
      const bResolved = (b.dependencies ?? []).some(id => byId.has(id)) ? 1 : 0;
      return bResolved - aResolved
        || Math.min(Number(b.chainDepth || 0), 3) - Math.min(Number(a.chainDepth || 0), 3)
        || (Number(b.usedByCount || 0) > 0 ? 1 : 0) - (Number(a.usedByCount || 0) > 0 ? 1 : 0)
        || Number(b.closureCount || 1) - Number(a.closureCount || 1)
        || Number(b.usedByCount || 0) - Number(a.usedByCount || 0)
        || Number(BigInt(b.impactPointsEarned || '0') - BigInt(a.impactPointsEarned || '0'))
        || Number(b.pr || 0) - Number(a.pr || 0);
    });
    const head = ranked[0];
    const meta = trackMeta(track);
    towers.push({
      track,
      label: meta.label,
      slug: meta.slug,
      chain: buildLinearChain(byId, head, maxPerTower),
      head,
    });
  }
  return towers;
}

function renderChips(items, fallbackLabel, maxItems = 4) {
  const list = (Array.isArray(items) ? items : [])
    .map(item => sanitizeBriefText(item))
    .filter(Boolean)
    .slice(0, maxItems);
  if (!list.length) return `<span class="brick-empty">${escape(fallbackLabel)}</span>`;
  return `<ul class="brick-chips">${list.map(item => `<li><code>${escape(item)}</code></li>`).join('')}</ul>`;
}

function brickBadgeText(brick) {
  const reused = Number(brick.usedByCount || 0);
  const earned = BigInt(brick.impactPointsEarned || '0');
  if (reused > 0) return `built on by ${reused}`;
  if (earned > 0n) return `${count(earned.toString())} credit`;
  return `${Math.max(1, Number(brick.closureCount || 1))} ${Number(brick.closureCount || 1) === 1 ? 'bundle' : 'bundles'}`;
}

const TRACK_COLORS = {
  blueprints: '#c4912a',
  signatures: '#7488e2',
  keccak: '#d97348',
  soundness: '#5fae7f',
  theory: '#a3b5e5',
};

export function bricksTeaserMarkup(index) {
  if (!index || !Array.isArray(index.bricks) || !index.bricks.length) return '';
  // The drawing below has room for four towers, so the teaser shows the first four tracks in TRACK_ORDER.
  const towers = selectFeaturedChains(index, 3).slice(0, 4);
  if (!towers.length) return '';

  const stats = index.stats ?? {};
  const totalBricks = count(stats.totalBricks ?? index.bricks.length);
  const statLine = [
    [totalBricks, 'verified Lean proofs'],
    [count(stats.composedBricks ?? 0), 'build on an earlier proof'],
    [count(stats.totalDownstreamReuses ?? 0), 'reuses by later proofs'],
    [count(stats.totalDependencyCreditPoints ?? '0'), 'credit points from reuse'],
  ];

  // Visual 4-column Proof LEGO SVG (each brick has top studs, track accent bar, snap connector, and links to #brick=<id>).
  const colW = 265, colGap = 20, padX = 12, brickW = colW - padX * 2, brickH = 68, brickGap = 22;
  const statsBar = `<rect x="0" y="2" width="1120" height="38" rx="6" fill="#1e1c19" stroke="#35322d"/>`
    + statLine.map(([n, label], i) => {
      const sx = 24 + i * 276;
      return `<text x="${sx}" y="26" class="lego-svg-stat"><tspan class="lego-svg-stat-num">${escape(n)}</tspan> ${escape(label)}</text>`;
    }).join('');

  const columnsSvg = towers.map((tower, colIdx) => {
    const x = colIdx * (colW + colGap);
    const color = TRACK_COLORS[tower.slug] ?? '#c4912a';
    const hops = Math.max(0, Number(tower.head.chainDepth || tower.chain.length - 1));
    const hopsLabel = hops > 0 ? `${hops}-hop stack` : `${tower.chain[0].closureCount || 1} bundle`;
    const towerY = 52;
    const towerH = 330;

    const bricksSvg = tower.chain.map((b, idx) => {
      const bx = x + padX;
      const by = towerY + 46 + idx * (brickH + brickGap);
      const bColor = TRACK_COLORS[trackMeta(b.track).slug] ?? color;
      const prTag = b.pr ? `#${b.pr}` : b.id;
      const author = truncateText(sanitizeBriefText(b.author || 'contributor'), 14);
      const title = truncateText(sanitizeBriefText(b.title || b.theorem || b.id), 33);
      const thm = truncateText(sanitizeBriefText(b.theorem || b.id), 30);
      const pill = brickBadgeText(b);

      const studs = [0, 1, 2, 3].map(s =>
        `<rect class="lego-stud" x="${bx + 12 + s * 22}" y="${by - 5}" width="15" height="5" rx="2" fill="${bColor}" fill-opacity="0.72"/>`,
      ).join('');

      const connector = idx < tower.chain.length - 1
        ? `<line x1="${bx + brickW / 2}" y1="${by + brickH}" x2="${bx + brickW / 2}" y2="${by + brickH + brickGap}" stroke="${bColor}" stroke-width="1.5" stroke-opacity="0.7"/>`
          + `<rect x="${bx + brickW / 2 - 33}" y="${by + brickH + 4}" width="66" height="14" rx="7" fill="#161513" stroke="#35322d"/>`
          + `<text x="${bx + brickW / 2}" y="${by + brickH + 14}" text-anchor="middle" class="lego-svg-snap">builds on</text>`
        : '';

      return `<a href="/ethereum-pq/research/#brick=${encodeURIComponent(b.id)}">`
        + studs
        + `<rect class="lego-svg-card" x="${bx}" y="${by}" width="${brickW}" height="${brickH}" rx="4" fill="#23211d" stroke="${bColor}" stroke-opacity="0.55"/>`
        + `<rect x="${bx}" y="${by}" width="4" height="${brickH}" rx="2" fill="${bColor}"/>`
        + `<text x="${bx + 11}" y="${by + 17}" class="lego-svg-meta">${escape(prTag)} · @${escape(author)}</text>`
        + `<text x="${bx + brickW - 9}" y="${by + 17}" text-anchor="end" class="lego-svg-pill" fill="${bColor}">${escape(pill)}</text>`
        + `<text x="${bx + 11}" y="${by + 37}" class="lego-svg-title">${escape(title)}</text>`
        + `<text x="${bx + 11}" y="${by + 56}" class="lego-svg-thm">${escape(thm)}</text>`
        + `</a>${connector}`;
    }).join('');

    return `<g class="lego-svg-col">`
      + `<rect x="${x}" y="${towerY}" width="${colW}" height="${towerH}" rx="6" fill="#1a1916" stroke="#35322d"/>`
      + `<rect x="${x}" y="${towerY}" width="${colW}" height="3" rx="2" fill="${color}"/>`
      + `<text x="${x + 12}" y="${towerY + 26}" class="lego-svg-track">${escape(tower.label)}</text>`
      + `<text x="${x + colW - 12}" y="${towerY + 26}" text-anchor="end" class="lego-svg-hops" fill="${color}">${escape(hopsLabel)}</text>`
      + `<line x1="${x + 12}" y1="${towerY + 35}" x2="${x + colW - 12}" y2="${towerY + 35}" stroke="#35322d"/>`
      + bricksSvg
      + `</g>`;
  }).join('');

  return `<section id="bricks-teaser" class="initiative-bricks" aria-labelledby="bricks-teaser-heading">`
    + `<h2 id="bricks-teaser-heading">Composable proofs</h2>`
    + `<p class="section-lead">${escape(totalBricks)} verified Lean proofs. A later proof imports an earlier one, and credit goes back to its author.</p>`
    + `<div class="lego-towers-wrap"><svg class="lego-towers-svg" viewBox="0 0 1120 390" role="img" aria-label="Stacks of proofs that build on each other, across Blueprints, Signatures, Keccak and Protocol Soundness">${statsBar}${columnsSvg}</svg></div>`
    + `<p class="actions bricks-teaser-actions"><a class="button secondary" href="/ethereum-pq/research/#bricks">Explore the proof library</a><a class="text-link" href="/ethereum-pq/bricks.json">JSON</a></p>`
    + `</section>`;
}

export function renderClosureStackHtml(activeBrick, byId, limits = {}) {
  if (!activeBrick) return '';
  const maxImported = limits.maxImported ?? 32;
  const maxClosureBytes = limits.maxClosureBytes ?? 1048576;
  const maxClosureKB = Math.round(maxClosureBytes / 1024);
  const closureBytes = Math.max(0, Number(activeBrick.closureBytes || activeBrick.sourceBytes || 0));
  const pct = Math.min(100, Math.max(3, Math.round((closureBytes / Math.max(1, maxClosureBytes)) * 100)));
  const {nodes, totalDependencies} = buildTransitiveClosure(byId, activeBrick, 8);
  const hiddenCount = Math.max(0, totalDependencies - (nodes.length - 1));

  const stackCards = nodes.map(({brick, hop}, idx) => {
    const m = trackMeta(brick.track);
    const prTag = brick.pr ? `#${brick.pr}` : brick.id;
    const author = sanitizeBriefText(brick.author || 'contributor');
    const title = truncateText(sanitizeBriefText(brick.title || brick.theorem || brick.id), 92);
    const thm = sanitizeBriefText(brick.theorem || brick.id);
    const roleTag = hop === 0 ? 'Selected proof' : hop === 1 ? 'Direct import' : `Depth ${hop}`;
    const isSelected = brick.id === activeBrick.id;
    const connector = idx < nodes.length - 1
      ? `<div class="lego-connector" aria-hidden="true"><span>builds on</span></div>`
      : '';
    return `<button type="button" class="lego-brick is-stack${isSelected ? ' is-active' : ''}" data-track-accent="${escape(m.slug)}" data-brick-id="${escape(brick.id)}" aria-pressed="${isSelected ? 'true' : 'false'}">`
      + `<span class="lego-studs" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span>`
      + `<span class="lego-body">`
      + `<span class="lego-meta"><span><span class="lego-track-dot" aria-hidden="true"></span>${escape(m.label)} · ${escape(prTag)} · @${escape(author)}</span><span class="lego-pill">${escape(roleTag)}</span></span>`
      + `<strong class="lego-title">${escape(title)}</strong>`
      + `<code class="lego-thm">${escape(thm)}</code>`
      + `</span></button>${connector}`;
  }).join('');

  const hiddenNote = hiddenCount > 0
    ? `<p class="fine bricks-overflow">+ ${hiddenCount} deeper transitive ${hiddenCount === 1 ? 'dependency' : 'dependencies'} inside the ${activeBrick.closureCount}-bundle closure.</p>`
    : '';

  return `<div class="bricks-stack-head">`
    + `<div><p class="brick-col-label">What it builds on</p><p class="bricks-budget-text">${escape(formatKB(closureBytes))} / ${escape(count(maxClosureKB))} KB closure · ${Math.max(1, Number(activeBrick.closureCount || 1))}/${maxImported} bundles</p></div>`
    + `<div class="bricks-budget-bar" role="img" aria-label="Closure byte budget ${pct}% used"><span style="width:${pct}%"></span></div>`
    + `</div>`
    + `<div class="lego-stack is-interactive">${stackCards}</div>`
    + hiddenNote;
}

export function renderMiniBrickCardHtml(brick, activeId) {
  const m = trackMeta(brick.track);
  const prTag = brick.pr ? `#${brick.pr}` : brick.id;
  const author = sanitizeBriefText(brick.author || 'contributor');
  const title = truncateText(sanitizeBriefText(brick.title || brick.theorem || brick.id), 72);
  const thm = truncateText(sanitizeBriefText(brick.theorem || brick.id), 36);
  const active = brick.id === activeId;
  return `<li><button type="button" class="lego-brick is-mini${active ? ' is-active' : ''}" data-track-accent="${escape(m.slug)}" data-brick-id="${escape(brick.id)}" aria-pressed="${active ? 'true' : 'false'}">`
    + `<span class="lego-studs" aria-hidden="true"><i></i><i></i><i></i></span>`
    + `<span class="lego-body">`
    + `<span class="lego-meta"><span>${escape(m.label)} · ${escape(prTag)}</span><span class="lego-pill">${escape(brickBadgeText(brick))}</span></span>`
    + `<strong class="lego-title">${escape(title)}</strong>`
    + `<span class="lego-mini-foot"><code>${escape(thm)}</code><span>@${escape(author)}</span></span>`
    + `</span></button></li>`;
}

export function renderInspectorHtml(brick, byId, limits = {}) {
  if (!brick) return '<p class="brick-empty">Select a proof to see its signature and the command to build on it.</p>';
  const m = trackMeta(brick.track);
  const prHref = safePrHref(brick);
  const judged = judgedByMarkup(brick.track, brick.id, limits.appBase);
  const prLabel = brick.pr ? `${brick.track}#${brick.pr}` : brick.id;
  const author = sanitizeBriefText(brick.author || 'contributor');
  const title = sanitizeBriefText(brick.title || brick.theorem || brick.id);
  const rawStmt = brick.surfaceStatement || brick.formalStatement || '';
  const stmtSafe = rawStmt && !BANNED_BRIEF_RE.test(rawStmt) ? rawStmt : '';
  const maxImported = limits.maxImported ?? 32;

  const reuseCount = Number(brick.usedByCount || 0);
  const transitiveCount = Number(brick.transitiveUsedByCount || 0);
  const reuseLabel = reuseCount > 0
    ? `Built on by ${reuseCount} direct (${transitiveCount} transitive)`
    : 'Ready to compose';
  const earned = BigInt(brick.impactPointsEarned || '0');
  const creditHtml = earned > 0n
    ? `<span class="brick-credit">${count(earned.toString())} dependency credit</span>`
    : '';

  const inputSource = brick.sockets?.inputs?.length ? brick.sockets.inputs : brick.sockets?.upstreamSymbols;
  const inputsHtml = renderChips(inputSource, 'Closed Lean theorem', 5);
  const outputsHtml = renderChips(brick.sockets?.outputs, brick.theorem || 'Prop', 4);
  const milestones = (brick.plugsIntoOpenMilestones ?? []).slice(0, 3);
  const milestoneHtml = milestones.length
    ? `<div class="brick-detail-group"><p class="brick-col-label">Plugs into open targets</p><ul class="brick-chips">${milestones.map(ms => `<li><code>${escape(sanitizeBriefText(ms.id))}</code></li>`).join('')}</ul></div>`
    : '';

  const deps = (brick.dependencies ?? []).map(id => byId.get(id)).filter(Boolean);
  const depsHtml = deps.length
    ? `<div class="brick-detail-group"><p class="brick-col-label">Builds on (${deps.length})</p><div class="brick-rel-links">${deps.map(d => `<button type="button" class="brick-rel-btn" data-brick-id="${escape(d.id)}">#${escape(d.pr || '?')} · ${escape(truncateText(sanitizeBriefText(d.theorem || d.id), 30))}</button>`).join('')}</div></div>`
    : '';

  const usedByBricks = (brick.usedBy ?? []).map(id => byId.get(id)).filter(Boolean).slice(0, 8);
  const usedByHtml = usedByBricks.length
    ? `<div class="brick-detail-group"><p class="brick-col-label">Built on by (${reuseCount})</p><div class="brick-rel-links">${usedByBricks.map(u => `<button type="button" class="brick-rel-btn" data-brick-id="${escape(u.id)}">#${escape(u.pr || '?')} · ${escape(truncateText(sanitizeBriefText(u.theorem || u.id), 30))}</button>`).join('')}</div></div>`
    : '';

  const callSafe = sanitizeBriefText(brick.rootCall || brick.call);
  const snapCmd = `pnp snap ${brick.id} research/submissions/my-proof.json`;
  const stmtFold = stmtSafe
    ? `<details class="fold brick-stmt" open><summary>Lean statement</summary>${leanBlock(stmtSafe)}</details>`
    : '';

  return `<div class="brick-inspector-card" data-track-accent="${escape(m.slug)}">`
    + `<div class="brick-head"><span class="brick-track">${escape(m.label)}</span>`
    + `<span class="brick-meta"><a href="${escape(prHref)}">${escape(prLabel)}</a> · @${escape(author)} · ${escape(formatKB(brick.closureBytes))} · ${Math.max(1, Number(brick.closureCount || 1))}/${maxImported} bundles · depth ${Number(brick.chainDepth || 0)}</span></div>`
    + `<h3><a href="${escape(prHref)}">${escape(title)}</a></h3>`
    + `<p class="brick-reuse"><strong>${escape(reuseLabel)}</strong>${creditHtml ? ` · ${creditHtml}` : ''}</p>${judged ? `<p class="brick-judged">${judged}</p>` : ''}`
    + `<div class="brick-detail-group"><p class="brick-col-label">Verified Lean call</p><p class="brick-call"><code>${escape(callSafe)}</code></p></div>`
    + `<div class="brick-detail-group"><p class="brick-col-label">Wire into a new submission</p><div class="brick-snap-row"><code class="brick-snap-cmd">${escape(snapCmd)}</code><button type="button" class="brick-copy-btn" data-copy-snap="${escape(snapCmd)}">Copy snap</button></div></div>`
    + `<div class="brick-detail-cols">`
    + `<div><p class="brick-col-label">Inputs / upstream</p>${inputsHtml}</div>`
    + `<div><p class="brick-col-label">Outputs</p>${outputsHtml}</div>`
    + `</div>`
    + stmtFold
    + milestoneHtml
    + depsHtml
    + usedByHtml
    + `</div>`;
}

export function bricksLibraryMarkup(index) {
  if (!index || !Array.isArray(index.bricks) || !index.bricks.length) return '';
  const stats = index.stats ?? {};
  const maxImported = index.limits?.maxImported ?? 32;
  const maxClosureBytes = index.limits?.maxClosureBytes ?? 1048576;
  const maxClosureKB = Math.round(maxClosureBytes / 1024);
  const byId = new Map(index.bricks.map(b => [b.id, b]));
  const showcase = selectShowcaseBricks(index.bricks, 12);
  if (!showcase.length) return '';

  // Default active brick: highest-impact composed brick if available, else top showcase brick.
  const featuredChains = selectFeaturedChains(index, 4);
  const defaultActive = featuredChains.find(t => t.head && Number(t.head.chainDepth || 0) > 0)?.head
    ?? featuredChains[0]?.head
    ?? showcase[0];

  const statItems = [
    [count(stats.totalBricks ?? index.bricks.length), 'verified Lean proofs'],
    [count(stats.composedBricks ?? 0), 'build on an earlier proof'],
    [count(stats.totalDownstreamReuses ?? 0), 'reuses by later proofs'],
    [count(stats.totalDependencyCreditPoints ?? '0'), 'credit points from reuse'],
  ];

  const trackButtons = [
    `<button type="button" class="target-chip" data-brick-track="" aria-pressed="true">All tracks<span>${count(index.bricks.length)}</span></button>`,
    ...TRACK_ORDER.map(track => {
      const total = index.bricks.filter(b => b.track === track).length;
      if (!total) return '';
      return `<button type="button" class="target-chip" data-brick-track="${escape(track)}" aria-pressed="false">${escape(trackMeta(track).label)}<span>${count(total)}</span></button>`;
    }).filter(Boolean),
  ].join('');

  const milestoneOptions = (index.openMilestones ?? []).map(ms =>
    `<option value="${escape(ms.id)}">${escape(truncateText(sanitizeBriefText(ms.title || ms.id), 70))}</option>`,
  ).join('');

  return `<section id="bricks" class="research-section research-bricks" aria-labelledby="bricks-heading">`
    + `<h2 id="bricks-heading">Composable proof library</h2>`
    + `<p class="section-lead">A verified Lean proof can be imported by later proofs. Each time it is, its author earns credit.</p>`
    + `<ul class="status-counts bricks-stats">${statItems.map(([n, label]) => `<li><b>${escape(n)}</b><span>${escape(label)}</span></li>`).join('')}</ul>`
    + `<p class="fine bricks-limits">A proof can import up to ${maxImported} earlier proofs, ${count(maxClosureKB)} KB in all.${Number(stats.maxChainHops) > 0 ? ` The deepest chain so far is ${Number(stats.maxChainHops)} ${Number(stats.maxChainHops) === 1 ? 'import' : 'imports'}.` : ''}</p>`
    + `<p class="bricks-links"><a class="text-link" href="/ethereum-pq/bricks.json">Machine index (JSON)</a><a class="text-link" href="/#/contributions?track=ethereum-pq">All submissions</a></p>`
    + `<div class="bricks-explorer" data-bricks-explorer data-max-imported="${maxImported}" data-max-closure-bytes="${maxClosureBytes}">`
    + `<div class="bricks-controls" hidden>`
    + `<div class="bricks-track-pills" role="group" aria-label="Filter proofs by track">${trackButtons}</div>`
    + `<div class="bricks-search-row">`
    + `<label class="bricks-field"><span class="sr-only">Filter by open target</span><select data-brick-milestone aria-label="Filter by open target"><option value="">All open targets</option>${milestoneOptions}</select></label>`
    + `<label class="bricks-field bricks-search-field"><span class="sr-only">Search proofs</span><input type="search" data-brick-search aria-label="Search proofs" placeholder="Search theorem, #PR, @author, or EthLib symbol…"></label>`
    + `<span class="bricks-match-count" data-brick-count aria-live="polite">Showing ${count(index.bricks.length)} proofs</span>`
    + `</div></div>`
    + `<div class="bricks-stage">`
    + `<div class="bricks-left">`
    + `<div class="bricks-stack-panel" data-brick-stack>${renderClosureStackHtml(defaultActive, byId, {maxImported, maxClosureBytes})}</div>`
    + `<div class="bricks-catalog">`
    + `<div class="bricks-catalog-head"><p class="brick-col-label">Proof catalog</p><span class="bricks-catalog-sub" data-brick-catalog-sub>Click any proof to see what it builds on</span></div>`
    + `<ol class="brick-grid" data-brick-grid>${showcase.map(b => renderMiniBrickCardHtml(b, defaultActive?.id)).join('')}</ol>`
    + `<div class="bricks-more-wrap" data-brick-more-wrap hidden><button type="button" class="button outline small" data-brick-more>Show more proofs</button></div>`
    + `</div></div>`
    + `<aside class="bricks-inspector" data-brick-inspector aria-label="Selected proof inspector">${renderInspectorHtml(defaultActive, byId, {maxImported, maxClosureBytes})}</aside>`
    + `</div></div>`
    + `</section>`;
}
