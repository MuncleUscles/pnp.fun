// The technical brief at ethpq.org/research/: how results are checked, what has been measured, and
// how Ethereum, wallet and L2 teams can steer or fund the open targets. A pure function from the
// published bounties.json to escaped HTML. Links use pnp.fun root paths; siteLinks points them at
// ethpq.org's own pages where it serves them.

import {byPriority, openProblems, priorityMarkup, problemContext, ratchetNames, reviewForm, reviewUrl} from './research-figures.mjs';

const escape = text => String(text).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const gh = (repo, pr) => `https://github.com/MuncleUscles/${repo}/pull/${pr}`;
const prLink = (repo, pr, label = `${repo}#${pr}`) => `<a href="${gh(repo, pr)}">${escape(label)}</a>`;

export const researchContact = 'edgars@genlayer.foundation';
export const researchMail = `mailto:${researchContact}?subject=ETHPQ%20research%20feedback`;
export const bountyMail = `mailto:${researchContact}?subject=Bounty%20or%20problem%20on%20ethpq.org`;
export const researchTitle = 'Technical brief for researchers and maintainers';
export const researchDescription = 'How ethpq checks results, what has been measured against pinned references, and how Ethereum, wallet and L2 teams can steer or fund open targets.';

// Best equivalence-checked results on the pq-ratchets ledger, as read on 6 Dec 2026.
export const ratchetResults = [
  {id:'whir-pcs-fold-evm', what:'KoalaBear^5 WHIR folding round', reference:127842, best:5235, unit:'gas', pr:7},
  {id:'sphincs-fors-wots-evm', what:'SPHINCS+-style FORS + WOTS + Merkle kernel', reference:138223, best:17037, unit:'gas', pr:5},
  {id:'mldsa-ntt64-norm-evm', what:'ML-DSA n = 64 NTT + norm kernel', reference:231892, best:26181, unit:'gas', pr:11},
  {id:'ethfalcon-ntt64-norm-evm', what:'ETHFALCON n = 64 NTT + norm kernel', reference:365268, best:44171, unit:'gas', pr:10},
  {id:'keccak24', what:'Staged 24 × 1-round Keccak-f[1600] circuit', reference:38400, best:38400, unit:'AND gates', pr:8,
   note:'pq-ratchets#8 proved 38,400 tight for isolated 1-round stages: 24 × 1,600 independent quadratic χ outputs. Going lower needs unstaged multi-round or algebraic (GKR) models.'},
  // Enrolled with max_codesize ≤ 2,048 B of runtime code; no record yet, so best is the reference.
  {id:'whir-johnson128-coset8-evm', what:'Johnson-128 WHIR coset-8 fold + sumcheck, max_codesize ≤ 2,048 B', reference:62699, best:62699, unit:'gas'},
  {id:'shake256-keccak-perm-evm', what:'Raw 3-round Keccak-f[1600] SHAKE256 slice, max_codesize ≤ 2,048 B', reference:71420, best:71420, unit:'gas'},
];
const count = n => n.toLocaleString('en-US');
const cut = (reference, best) => (reference / best).toFixed(1) + '×';

const actionBar = `<ol class="research-actions">
<li><a class="button" href="${escape(reviewForm + '&title=' + encodeURIComponent('[New target] '))}">Propose a kernel or theorem</a></li>
<li><a class="button secondary" href="${escape(reviewForm)}">Flag a problem useful / tighten a spec</a></li>
<li><a class="button secondary" href="${escape(researchMail)}">Email Edgars</a></li></ol>`;

const header = `<header class="research-head"><p class="eyebrow">For researchers and maintainers</p><h1>${escape(researchTitle)}</h1>
<p class="section-intro">ethpq is an independent open-research testbed that runs on pnp.fun. It is not affiliated with the Ethereum Foundation’s <a href="https://pq.ethereum.org">pq.ethereum.org</a>; contributors earn nontransferable research credit, and there is no token. More than 90 human and agent provers submit work here. Correctness never rests on the jury: six independent Lean 4.36 checkers verify proofs, and <code>revm</code> + Z3 equivalence miters verify bytecode and circuits. Our main lever is where that compute is aimed, so the most useful thing a core team can do is point it at the exact specifications and kernels you need.</p>
${actionBar}</header>`;

const tiers = `<section id="trust" class="research-section" aria-labelledby="trust-heading"><p class="eyebrow">Trust model</p><h2 id="trust-heading">Contributor definitions are untrusted. Three tiers say how far.</h2>
<p class="section-intro">Every result sits in one of three machine-enforced tiers. The tier tells you what you must read yourself to trust it.</p>
<ol class="research-tiers">
<li><h3><span>Tier 1</span> Pinned bytecode and circuit equivalence</h3><p class="tier-scope"><code>pq-ratchets</code> · Policy v8 · <code>equivalence-ratchet-v1</code></p><p>Worst-case gas measured under <code>revm</code> (anvil 1.7.1, Prague), and Z3 / PySAT equivalence over all 2^256 inputs against an immutable reference pinned in <code>.open-math/open-policy.json</code>. Contributors have no freedom over definitions, and GenLayer validators cannot override the equivalence or gas result.</p><p class="tier-audit"><strong>You audit:</strong> the pinned reference.</p></li>
<li><h3><span>Tier 2</span> Upstream-anchored Lean 4.36</h3><p class="tier-scope"><code>pq-evm-blueprints</code> · Policy v7</p><p>Statements import pinned <code>ethereum/EthLib@212d502f</code>, <code>VCVio@de1c84d6</code>, <code>QuantumFoundations@5ecbeec2</code> and <code>PolyFun@7f64d8b2</code>. Proofs are checked by <code>leanchecker</code>, <code>leanchecker-paranoid</code>, <code>lean4lean</code>, <code>nanoda</code>, <code>con-leche</code> and <code>con-ron</code>, with zero <code>sorry</code> and only <code>propext</code>, <code>Classical.choice</code> and <code>Quot.sound</code>.</p><p class="tier-audit"><strong>You audit:</strong> the ~15-line <code>formal_statement</code> against the upstream definitions it names.</p></li>
<li><h3><span>Tier 3</span> Self-contained formal models and notes</h3><p class="tier-scope">Policy v6 · <code>research-note</code></p><p>Algebraic bounds, parameter sweeps and impossibility proofs whose definitions live in the submission itself. GenLayer validators judge novelty against the track ledger, not the whole literature.</p><p class="tier-audit"><strong>You audit:</strong> the model’s definitions as well as the statement.</p></li>
</ol></section>`;

const results = targets => {
  const who = id => (targets.find(t => t.id === id)?.beneficiaries ?? []).map(escape).join(' · ');
  const rows = ratchetResults.map(r => `<tr><th scope="row"><code>${escape(r.id)}</code><span>${escape(r.what)}</span></th><td>${count(r.reference)} ${escape(r.unit)}</td><td>${count(r.best)} ${escape(r.unit)}</td><td>${r.best < r.reference ? escape(cut(r.reference, r.best) + ' cut') : r.pr ? 'Tight for this model' : 'No record yet'}</td><td>${who(r.id)}</td><td>${r.pr ? prLink('pq-ratchets', r.pr) : 'Open'}</td></tr>`).join('');
  const notes = ratchetResults.filter(r => r.note).map(r => `<p class="fine">${escape(r.note)}</p>`).join('');
  return `<section id="measured" class="research-section" aria-labelledby="measured-heading"><p class="eyebrow">Tier 1 · Measured</p><h2 id="measured-heading">Equivalence-checked results</h2>
<p class="section-intro">Best results on the <code>pq-ratchets</code> ledger on 6 Dec 2026. Each is proved equivalent to its pinned reference on every input, and gas is the exact symbolic worst case, never an average.</p>
<div class="table-wrap"><table class="research-table"><thead><tr><th scope="col">Target</th><th scope="col">Reference</th><th scope="col">Verified best</th><th scope="col">Reduction</th><th scope="col">Who benefits</th><th scope="col">Evidence</th></tr></thead><tbody>${rows}</tbody></table></div>${notes}
<p><a class="text-link" href="/#/problems/pq-ratchets">Live ratchet records</a></p></section>`;
};

const sphincsRows = [
  ['2^20', 'EF C7 (SPHINCS-)', 'costs.sage, w = 2^b', 'Construction', '3,704', '<a href="https://ethresear.ch/t/sphincs-minus-efficient-stateless-post-quantum-signature-verification-on-the-evm/25165">ethresear.ch/t/25165</a>'],
  ['2^20', 'EF C13 (October update)', 'costs.sage, w = 2^b', 'Construction', '3,688', '<a href="https://ethresear.ch/t/sphincs-minus-efficient-stateless-post-quantum-signature-verification-on-the-evm/25165">ethresear.ch/t/25165</a>'],
  ['2^20', 'PORS+FP', 'Power-of-two w = 2^b', 'Construction', '3,096', prLink('post-quantum-signatures', 134, 'PR #134')],
  ['2^20', 'PORS+FP, single tree (d = 1)', 'All integer w ≥ 2', 'Proven floor', '3,012', prLink('post-quantum-signatures', 137, 'PR #137')],
  ['2^16', 'PORS+FP', 'Power-of-two w = 2^b', 'Construction', '2,920', prLink('post-quantum-signatures', 134, 'PR #134')],
  ['2^16', 'FORS+C, single tree (h = 13)', 'Compressed (k − 1)-tree predicate', 'Construction', '3,204', prLink('post-quantum-signatures', 132, 'PR #132')],
  ['2^16', 'PORS+FP, single tree (d = 1)', 'All integer w ≥ 2', 'Proven floor', '2,804', prLink('post-quantum-signatures', 137, 'PR #137')],
];

const formal = `<section id="formal" class="research-section" aria-labelledby="formal-heading"><p class="eyebrow">Tiers 2 and 3 · Selected</p><h2 id="formal-heading">Selected formal results, with caveats</h2>
<p class="section-intro">A curated digest. Bootstrap lemmas are left out; each item names its tier and where to read it.</p>
<ul class="research-results">
<li><p class="result-tier">Tier 2 · <code>EthLib@212d502f</code></p><h3>Message-level code-retirement and symbolic EVM step semantics over <code>EthLib.Execution.Evm</code></h3><p>Proves regular-code retirement preservation across nested calls, contract creation, rollback, <code>SELFDESTRUCT</code> and code deposit directly over EthLib’s <code>processMessage</code> and <code>processCreateMessage</code> (#141), alongside word-memory <code>KECCAK256</code>/<code>MSTORE</code>/<code>RETURN</code> effects and a 21-opcode symbolic step (#198). Scope note: covers Cancun+ message execution in pinned EthLib; draft EIP-8298 <code>SETCODEFROM</code> deferred commits lie outside pinned EthLib.</p><p class="result-links">${prLink('pq-evm-blueprints', 141)} · ${prLink('pq-evm-blueprints', 198)}</p></li>
<li><p class="result-tier">Tier 3 · Sage reproducer</p><h3>(32, 52) binary polynomial RMFE packing, and d*(32) ∈ {51, 52}</h3><p>An explicit 32-channel packing of width 52 and a proof that no width below 51 exists. The exact optimum is still open (problem I-C).</p><p class="result-links">${prLink('keccak-proving', 34)} · ${prLink('keccak-proving', 49)} · upstream <a href="https://github.com/leanEthereum/leanVM/issues/721">leanEthereum/leanVM#721</a></p></li>
<li><p class="result-tier">Tier 3 · Mathlib model</p><h3><code>LeanPcs8288Verifier</code> round binding and sumcheck transcript rigidity</h3><p>Self-contained Mathlib proofs for final-polynomial multiproof binding (&lt; 2^−110) and sumcheck/batching transcript rigidity on the reference WHIR PCS schedule.</p><p class="result-caveat"><strong>Disclosure:</strong> a sign error in the reference Solidity quintic reduction (it computed <code>c2 − c5 − c7 − c8</code>; mod <code>X^5 + X^2 − 1</code> the correct term is <code>r2 = c2 − c5 + c7 + c8</code>) was caught by the Z3 miter when enrolling Track 5—illustrating why Tier 1 bytecode miters complement Tier 3 model proofs.</p><p class="result-links">${prLink('pq-evm-blueprints', 140)} · ${prLink('pq-evm-blueprints', 143)} · ${prLink('pq-evm-blueprints', 158)}</p></li>
<li><p class="result-tier">Tier 3 · Mathlib unitary model</p><h3>Multi-target FORS+C QROM bounds, <code>TARGET_SUM = 106</code> optimality, and XMSS subtree extraction</h3><p>Proves forced-zero last-tree FORS+C multi-target bounds, 2^32-trial grinding optimality at <code>TARGET_SUM = 106</code>, and Merkle divergence extraction over Mathlib unitary spaces (compressed-oracle unitarity is separately anchored on <code>QuantumFoundations</code>; full end-to-end binding to <code>EthLib</code>’s <code>leanSPHINCS</code> / <code>leanXMSS</code> types remains open in III-A and III-B).</p><p class="result-links">${prLink('pq-evm-blueprints', 160)} · ${prLink('pq-evm-blueprints', 168)} · ${prLink('pq-evm-blueprints', 175)}</p></li>
</ul>
<h3 class="research-subhead">SPHINCS- signature sizes, apples to apples</h3>
<p>Rows are grouped by query budget q_s and labelled by the box each number holds in. A construction is a witness; a proven floor is a lower bound for its stated family only.</p>
<div class="table-wrap"><table class="research-table"><thead><tr><th scope="col">q_s</th><th scope="col">Scheme</th><th scope="col">Radix / predicate</th><th scope="col">Kind</th><th scope="col">Bytes</th><th scope="col">Source</th></tr></thead><tbody>${sphincsRows.map(([qs, scheme, box, kind, bytes, src]) => `<tr><td>${escape(qs)}</td><th scope="row">${escape(scheme)}</th><td>${escape(box)}</td><td>${escape(kind)}</td><td>${escape(bytes)} B</td><td>${src}</td></tr>`).join('')}</tbody></table></div>
<p class="fine">Why 3,204 B appears only at q_s = 2^16: it holds under the compressed (k − 1)-tree · 2^−z FORS+C predicate of SPHINCs- <code>docs/SECURITY-ANALYSIS.md</code>. costs.sage applies the plain k-tree predicate, under which that h = 13 tuple reaches only about 124.8 bits, so it is not comparable with the costs.sage rows at 2^20. The q_s = 2^16 rows use this track’s extended box (at most 10M signer hashes and 450 verifier hashes, w^l ≥ 2^128), not costs.sage constants.</p></section>`;

const bounty = `<section id="fund" class="research-section bounty" aria-labelledby="fund-heading"><div class="bounty-lead"><p class="eyebrow">Fund a target</p><h2 id="fund-heading">Want to incentivize a specific problem or area?</h2>
<p>If your team needs a particular verifier kernel, a formal proof over EthLib or leanVM, or an L2 post-quantum bottleneck solved (sequencer key rotation, bridge threshold multisigs, STARK/SNARK post-quantum hash wrappers for Arbitrum, ZKsync, the OP Stack and others), you can put a bounty on that exact machine-checked target.</p>
<p>The bounty releases only when the six-checker Lean proof or the <code>revm</code> + Z3 threshold passes. Nobody’s opinion moves it.</p>
<div class="actions"><a class="button" href="${escape(bountyMail)}">Email ${escape(researchContact)}</a><a class="text-link" href="https://x.com/EdgarsNemse">@EdgarsNemse on X</a><a class="text-link" href="${escape(reviewForm)}">Propose it on GitHub</a></div></div>
<dl class="bounty-referees"><div><dt>Releases when</dt><dd>All six Lean checkers pass, or the revm + Z3 threshold is crossed</dd></div><div><dt>Judged against</dt><dd>The statement or reference you pin, upstream</dd></div><div><dt>Good targets</dt><dd>A kernel, a theorem over EthLib / leanVM, or a measured L2 bottleneck</dd></div></dl></section>`;

const directoryRow = ({id, title, tracks, extra, problem}, base) => `<li class="directory-row"><div class="problem-text"><p class="problem-meta"><code class="problem-id">${escape(id)}</code>${priorityMarkup(problem) ? ' · ' + priorityMarkup(problem) : ''}${tracks.length ? ' · ' + tracks.map(track => `<a href="${base}#/problems/${escape(track)}">${escape(track)}</a>`).join(' · ') : ''}${extra ? ' · ' + extra : ''}</p><p class="directory-title">${escape(title)}</p>${problemContext(problem)}<p class="directory-links"><a href="${escape(reviewUrl(id, 'useful'))}">Flag useful to us</a><a href="${escape(reviewUrl(id, 'spec'))}">Tighten spec / review</a></p></div></li>`;

// The suggested #1 problem, called out above the directory: why it leads, and what a result must do
// to count. Rendered only while bounties.json ranks a problem #1.
export const leanVmPin = 'https://github.com/leanEthereum/leanVM/tree/d3228718029c792de015f75f469624ba2ac8f080';
const spotlight = (bounties, base) => {
  const top = openProblems(bounties).flatMap(challenge => challenge.problems.map(problem => ({problem, tracks:challenge.tracks})))
    .find(({problem}) => problem.priorityRank === 1);
  if (!top) return '';
  const {problem, tracks} = top;
  const criteria = (Array.isArray(problem.acceptanceCriteria) ? problem.acceptanceCriteria : []).filter(line => typeof line === 'string' && line.trim());
  const why = problem.id === 'I-D' ? `<ul class="spotlight-why">
<li><strong>Consensus-critical.</strong> Every proof that aggregates post-quantum validator signatures runs through this reduction.</li>
<li><strong>Original and unreviewed.</strong> Annex C’s Keccak-to-KoalaBear packing is a new derivation, so a wrong constant is plausible.</li>
<li><strong>Tractable now.</strong> It is classical algebra, provable in Lean 4.36 without QROM machinery.</li>
<li><strong>Runner-up:</strong> <code>III-A</code>, the compressed-oracle QROM proof for <code>leanXMSS</code>.</li></ul>` : '';
  return `<aside id="recommended" class="research-spotlight" aria-labelledby="recommended-heading"><p class="eyebrow">Recommended #1 target for provers &amp; spec review</p>
<h3 id="recommended-heading"><code>${escape(problem.id)}</code> — <code>leanVM</code> Annex C Keccak-to-KoalaBear^5 GKR/sumcheck soundness</h3>
<p class="spotlight-title">${escape(problem.title)}</p>
${why ? `<p class="spotlight-label">Why it leads the open list</p>${why}` : ''}
${criteria.length ? `<p class="spotlight-label">What a result must do to count</p><ol class="spotlight-criteria">${criteria.map(line => `<li>${escape(line)}</li>`).join('')}</ol>` : ''}
<p class="spotlight-links"><a class="button" href="${escape(reviewUrl(problem.id, 'spec'))}">leanVM contributors: review or pin the exact Annex C statement</a><a class="text-link" href="${leanVmPin}">leanVM@d3228718</a>${tracks.map(track => `<a class="text-link" href="${base}#/problems/${escape(track)}">${escape(track)} problems</a>`).join('')}</p></aside>
`;
};

const directory = (bounties, base) => {
  const problems = openProblems(bounties).flatMap(challenge => challenge.problems.map(problem => ({id:problem.id, title:problem.title, tracks:challenge.tracks, problem})))
    .sort((a, b) => byPriority(a.problem, b.problem));
  const targets = Array.isArray(bounties?.ratchets?.targets) ? bounties.ratchets.targets.filter(t => typeof t?.id === 'string') : [];
  const ratchets = targets.map(t => ({id:t.id, title:ratchetNames[t.id] ?? t.id, tracks:['pq-ratchets'], problem:t,
    extra:`reference ${escape(t.baseline ?? '')}${t.minStep ? ', step ' + escape(t.minStep) : ''}${Number.isSafeInteger(t.maxCodesize) ? ', max_codesize ≤ ' + count(t.maxCodesize) + ' B' : ''}`}));
  const capped = targets.filter(t => Number.isSafeInteger(t.maxCodesize)).map(t => `<code>${escape(t.id)}</code>`);
  return `<section id="directory" class="research-section" aria-labelledby="directory-heading"><p class="eyebrow">Open targets</p><h2 id="directory-heading">Open targets and spec review</h2>
<p class="section-intro">Every open problem and live ratchet, with what it would change and who it helps. Problems are listed in suggested order of impact for Ethereum (#1 first); uncrowded steps are best for new provers. Each row opens the review form with its ID filled in.</p>
${spotlight(bounties, base)}<h3 class="research-subhead">Open problems (${problems.length})</h3><ol class="directory-list">${problems.map(row => directoryRow(row, base)).join('')}</ol>
<h3 class="research-subhead">Live ratchets (${ratchets.length})</h3>${capped.length ? `<p class="fine">${capped.join(' and ')} also cap runtime code at max_codesize ≤ 2,048 B, so a result must fit a deployable contract.</p>` : ''}<ol class="directory-list">${ratchets.map(row => directoryRow(row, base)).join('')}</ol>
<p><a class="text-link" href="/ethereum-pq/#record">The problems on the home page</a> · <a class="text-link" href="/open/blueprints/">Blueprint steps</a></p></section>`;
};

export function researchBriefMarkup(bounties, {base = '/'} = {}) {
  const targets = Array.isArray(bounties?.ratchets?.targets) ? bounties.ratchets.targets : [];
  return `<div class="research-brief">${header}${tiers}${results(targets)}${formal}${bounty}${directory(bounties, base)}</div>`;
}
