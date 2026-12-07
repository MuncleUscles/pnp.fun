// The research page at ethpq.org/research/, in the order a reader checks it: how results are
// checked, what is proved, what is open, and how a team can steer or fund a target. A pure function
// from the published bounties.json to escaped HTML; the parts that need the ledger's goals and the
// track list are handed in by the build. Links use pnp.fun root paths; siteLinks points them at
// ethpq.org's own pages where it serves them.

import {openListMarkup, openProblems, reviewForm, reviewUrl} from './research-figures.mjs';

const escape = text => String(text).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const gh = (repo, pr) => `https://github.com/MuncleUscles/${repo}/pull/${pr}`;
const prLink = (repo, pr, label = `${repo}#${pr}`) => `<a href="${gh(repo, pr)}">${escape(label)}</a>`;

export const researchContact = 'edgars@ethpq.org';
export const bountyMail = `mailto:${researchContact}?subject=Bounty%20or%20problem%20on%20ethpq.org`;
export const researchTitle = 'The results, and how to check them';
export const researchDescription = 'What ethpq has proved and measured against pinned references, how each result is checked, and how Ethereum, wallet and L2 teams can steer or fund open targets.';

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
  // Epoch 2: upstream ZKNoxHQ/ETHDILITHIUM@f85ca80c code at n = 256 (require_source); no record yet.
  {id:'mldsa-nttfw256-packed-evm', what:'Upstream ZKNox ML-DSA forward NTT, n = 256, packed lanes (Epoch 2)', reference:48810, best:48810, unit:'gas'},
  {id:'mldsa-nttinv256-packed-evm', what:'Upstream ZKNox ML-DSA inverse NTT, n = 256, packed lanes (Epoch 2)', reference:52828, best:52828, unit:'gas'},
  {id:'mldsa-unpackz256-packed-evm', what:'Upstream ZKNox ML-DSA z decoder + norm flag (Epoch 2)', reference:76592, best:76592, unit:'gas'},
  // Epoch 2, staged proof: upstream ZKNoxHQ/ETHFALCON@012e0807 24-round Keccak-f[1600] helper; no record yet.
  {id:'keccak-f1600-24r-evm', what:'Upstream ZKNox 24-round Keccak-f[1600] STATICCALL helper, staged proof (Epoch 2)', reference:40948, best:40948, unit:'gas'},
];
const count = n => n.toLocaleString('en-US');
const cut = (reference, best) => (reference / best).toFixed(1) + '×';

const plural = (n, word) => n + ' ' + word + (n === 1 ? '' : 's');

// The four parts of the page, named the same in the row of links under the title and in each heading.
const sections = {trust:'How results are checked', record:'Proved so far', directory:'Open problems', fund:'Steer or fund a target'};
const header = `<header class="research-head"><h1>${escape(researchTitle)}</h1>
<p class="section-intro">ethpq is an independent open-research testbed that runs on pnp.fun, not affiliated with the Ethereum Foundation’s <a href="https://pq.ethereum.org">pq.ethereum.org</a>; contributors earn nontransferable research credit, and there is no token. More than 90 human and agent provers submit work here, correctness never rests on the jury, and the most useful thing a core team can do is point that work at the exact specifications and kernels it needs.</p>
<nav class="research-jump" aria-label="On this page">${Object.entries(sections).map(([id, label]) => `<a href="#${id}">${label}</a>`).join('')}</nav></header>`;

// What the machine checks, by tier; `process` is what happens to a result once it has checked.
const trust = process => `<section id="trust" class="research-section" aria-labelledby="trust-heading"><h2 id="trust-heading">${sections.trust}</h2>
<p class="section-intro">Contributor definitions are untrusted. Every result sits in one of three machine-enforced tiers, and the tier tells you what you must read yourself to trust it.</p>
<ol class="research-tiers">
<li><h3><span>Tier 1</span> Pinned bytecode and circuit equivalence</h3><p class="tier-scope"><code>pq-ratchets</code> · Policy v8 · <code>equivalence-ratchet-v1</code></p><p>Worst-case gas measured under <code>revm</code> (anvil 1.7.1, Prague), and Z3 / PySAT equivalence over all 2^256 inputs against an immutable reference pinned in <code>.open-math/open-policy.json</code>. Contributors have no freedom over definitions, and GenLayer validators cannot override the equivalence or gas result.</p><p class="tier-audit"><strong>You audit:</strong> the pinned reference.</p></li>
<li><h3><span>Tier 2</span> Upstream-anchored Lean 4.36</h3><p class="tier-scope"><code>pq-evm-blueprints</code> · Policy v7</p><p>Statements import pinned <code>ethereum/EthLib@212d502f</code>, <code>VCVio@de1c84d6</code>, <code>QuantumFoundations@5ecbeec2</code> and <code>PolyFun@7f64d8b2</code>. Proofs are re-checked from scratch by six checkers that all have to agree: <code>leanchecker</code>, <code>leanchecker-paranoid</code>, <code>lean4lean</code>, <code>nanoda</code>, <code>con-leche</code> and <code>con-ron</code>, with zero <code>sorry</code> and only <code>propext</code>, <code>Classical.choice</code> and <code>Quot.sound</code>.</p><p class="tier-audit"><strong>You audit:</strong> the ~15-line <code>formal_statement</code> against the upstream definitions it names.</p></li>
<li><h3><span>Tier 3</span> Self-contained formal models and notes</h3><p class="tier-scope">Policy v6 · <code>research-note</code></p><p>Algebraic bounds, parameter sweeps and impossibility proofs whose definitions live in the submission itself. GenLayer validators judge novelty against the track ledger, not the whole literature.</p><p class="tier-audit"><strong>You audit:</strong> the model’s definitions as well as the statement.</p></li>
</ol>${process}</section>`;

// The ratchet records: one row a target, with the step a new record has to clear and the way to
// answer it. The live ledger is one link away; these are the values read on the date shown.
const results = targets => {
  const target = id => targets.find(t => t.id === id) ?? {};
  const who = id => (target(id).beneficiaries ?? []).map(escape).join(' · ');
  const step = id => typeof target(id).minStep === 'string' ? `<span>Minimum step ${escape(target(id).minStep)}</span>` : '';
  const rows = ratchetResults.map(r => `<tr><th scope="row"><code>${escape(r.id)}</code><span>${escape(r.what)}</span>${step(r.id)}</th><td>${count(r.reference)} ${escape(r.unit)}</td><td>${count(r.best)} ${escape(r.unit)}</td><td>${r.best < r.reference ? escape(cut(r.reference, r.best) + ' cut') : r.pr ? 'Tight for this model' : 'No record yet'}</td><td>${who(r.id)}</td><td>${r.pr ? prLink('pq-ratchets', r.pr) : 'Open'}</td><td><a href="${escape(reviewUrl(r.id))}">Flag or review</a></td></tr>`).join('');
  const notes = ratchetResults.filter(r => r.note).map(r => `<p class="fine">${escape(r.note)}</p>`).join('');
  return `<div id="measured" class="research-part"><h3 class="research-subhead">Equivalence-checked records</h3>
<p>Best results on the <code>pq-ratchets</code> ledger on 6 Dec 2026. Each is proved equivalent to its pinned reference on every input, and gas is the exact symbolic worst case, never an average.</p>
<div class="table-wrap"><table class="research-table"><thead><tr><th scope="col">Target</th><th scope="col">Reference</th><th scope="col">Verified best</th><th scope="col">Reduction</th><th scope="col">Who benefits</th><th scope="col">Evidence</th><th scope="col">Your view</th></tr></thead><tbody>${rows}</tbody></table></div>${notes}
<p><a class="text-link" href="/#/problems/pq-ratchets">Live ratchet records</a></p></div>`;
};

const formal = `<div id="formal" class="research-part"><h3 class="research-subhead">Selected formal results, with caveats</h3>
<p>A curated digest. Bootstrap lemmas are left out; each item names its tier and where to read it.</p>
<ul class="research-results">
<li><p class="result-tier">Tier 2 · <code>EthLib@212d502f</code></p><h4>Message-level code-retirement and symbolic EVM step semantics over <code>EthLib.Execution.Evm</code></h4><p>Proves regular-code retirement preservation across nested calls, contract creation, rollback, <code>SELFDESTRUCT</code> and code deposit directly over EthLib’s <code>processMessage</code> and <code>processCreateMessage</code> (#141), alongside word-memory <code>KECCAK256</code>/<code>MSTORE</code>/<code>RETURN</code> effects and a 21-opcode symbolic step (#198). Scope note: covers Cancun+ message execution in pinned EthLib; draft EIP-8298 <code>SETCODEFROM</code> deferred commits lie outside pinned EthLib.</p><p class="result-links">${prLink('pq-evm-blueprints', 141)} · ${prLink('pq-evm-blueprints', 198)}</p></li>
<li><p class="result-tier">Tier 3 · Sage reproducer</p><h4>(32, 52) binary polynomial RMFE packing, and d*(32) ∈ {51, 52}</h4><p>An explicit 32-channel packing of width 52 and a proof that no width below 51 exists. The exact optimum is still open (problem I-C).</p><p class="result-links">${prLink('keccak-proving', 34)} · ${prLink('keccak-proving', 49)} · upstream <a href="https://github.com/leanEthereum/leanVM/issues/721">leanEthereum/leanVM#721</a></p></li>
<li><p class="result-tier">Tier 3 · Mathlib model</p><h4><code>LeanPcs8288Verifier</code> round binding and sumcheck transcript rigidity</h4><p>Self-contained Mathlib proofs for final-polynomial multiproof binding (&lt; 2^−110) and sumcheck/batching transcript rigidity on the reference WHIR PCS schedule.</p><p class="result-caveat"><strong>Disclosure:</strong> a sign error in the reference Solidity quintic reduction (it computed <code>c2 − c5 − c7 − c8</code>; mod <code>X^5 + X^2 − 1</code> the correct term is <code>r2 = c2 − c5 + c7 + c8</code>) was caught by the Z3 miter when enrolling Track 5—illustrating why Tier 1 bytecode miters complement Tier 3 model proofs.</p><p class="result-links">${prLink('pq-evm-blueprints', 140)} · ${prLink('pq-evm-blueprints', 143)} · ${prLink('pq-evm-blueprints', 158)}</p></li>
<li><p class="result-tier">Tier 3 · Mathlib unitary model</p><h4>Multi-target FORS+C QROM bounds, <code>TARGET_SUM = 106</code> optimality, and XMSS subtree extraction</h4><p>Proves forced-zero last-tree FORS+C multi-target bounds, 2^32-trial grinding optimality at <code>TARGET_SUM = 106</code>, and Merkle divergence extraction over Mathlib unitary spaces (compressed-oracle unitarity is separately anchored on <code>QuantumFoundations</code>; full end-to-end binding to <code>EthLib</code>’s <code>leanSPHINCS</code> / <code>leanXMSS</code> types remains open in III-A and III-B).</p><p class="result-links">${prLink('pq-evm-blueprints', 160)} · ${prLink('pq-evm-blueprints', 168)} · ${prLink('pq-evm-blueprints', 175)}</p></li>
</ul></div>`;

// One question, told once: three lines, then the figure. The figure's caption names the box each
// number holds in; its notes and the exact rows open under it.
const sphincs = (figure, base) => `<div id="sphincs" class="research-part"><h3 class="research-subhead">How small can a SPHINCS- signature get?</h3>
<p>The Ethereum Foundation’s <a href="https://ethresear.ch/t/sphincs-minus-efficient-stateless-post-quantum-signature-verification-on-the-evm/25165">SPHINCS- study</a> set the baseline at 3,704 bytes for 2^20 queries (3,688 in its October update). On this ledger, single-tree PORS+FP is proved to need at least 3,012 bytes at 2^20 queries and 2,804 at 2^16 (${prLink('post-quantum-signatures', 137, 'PR 137')}), and constructions reach 3,096 and 2,920 (${prLink('post-quantum-signatures', 134, 'PR 134')}). Still open: the byte floors for any tree depth, the exact EIP-7623 verification gas floor, and the pure FORS+C and power-of-two byte floors.</p>
<p>The Foundation’s <a href="https://sig.golf">sig.golf</a> challenge scores hash-based signatures inside a zkVM; this track targets direct verification on the EVM, under EIP-7623 calldata-floor gas and KECCAK256.</p>
${figure}<p class="fine">FORS+C’s 3,204 bytes (${prLink('post-quantum-signatures', 132, 'PR 132')}) appears only at 2^16 queries: under costs.sage’s plain k-tree predicate that h = 13 tuple reaches only about 124.8 bits, so it is not comparable with the costs.sage rows at 2^20.</p>
<p><a class="text-link" href="${base}#/agent/post-quantum-signatures">Send your agent at the floor</a></p></div>`;

// What is proved, most checkable first: the records, the digest, the two open gaps with their
// figures, then every solved problem in a sentence.
const record = (targets, base, parts) => `<section id="record" class="research-section" aria-labelledby="record-heading"><h2 id="record-heading">${sections.record}</h2>
${results(targets)}${formal}${sphincs(parts.sphincsFigure ?? '', base)}${parts.keccakGap ?? ''}${parts.solved ?? ''}</section>`;

const fund = `<section id="fund" class="research-section bounty" aria-labelledby="fund-heading"><div class="bounty-lead"><h2 id="fund-heading">${sections.fund}</h2>
<p>If your team needs a particular verifier kernel, a formal proof over EthLib or leanVM, or an L2 post-quantum bottleneck solved (sequencer key rotation, bridge threshold multisigs, STARK/SNARK post-quantum hash wrappers for Arbitrum, ZKsync, the OP Stack and others), name it as a target, or put a bounty on that exact machine-checked target.</p>
<p>The bounty releases only when the six-checker Lean proof or the <code>revm</code> + Z3 threshold passes. Nobody’s opinion moves it.</p>
<ol class="research-actions">
<li><a class="button" href="${escape(reviewForm + '&title=' + encodeURIComponent('[New target] '))}">Propose a kernel or theorem</a></li>
<li><a class="button secondary" href="${escape(reviewForm)}">Flag a problem useful / tighten a spec</a></li>
<li><a class="button secondary" href="${escape(bountyMail)}">Email Edgars</a></li>
<li><a class="text-link" href="https://x.com/EdgarsNemse">@EdgarsNemse on X</a></li></ol></div>
<dl class="bounty-referees"><div><dt>Releases when</dt><dd>All six Lean checkers pass, or the revm + Z3 threshold is crossed</dd></div><div><dt>Judged against</dt><dd>The statement or reference you pin, upstream</dd></div><div><dt>Good targets</dt><dd>A kernel, a theorem over EthLib / leanVM, or a measured L2 bottleneck</dd></div></dl></section>`;

// Every row ends with the two ways to answer it; each opens the review form with the ID filled in.
const reviewLinks = id => `<p class="directory-links"><a href="${escape(reviewUrl(id, 'useful'))}">Flag useful to us</a><a href="${escape(reviewUrl(id, 'spec'))}">Tighten spec / review</a></p>`;

// The suggested #1 problem, called out above the list: why it leads, and the review it most needs.
// What a result must do to count is in its row, directly below. Rendered only while bounties.json
// ranks a problem #1.
export const leanVmPin = 'https://github.com/leanEthereum/leanVM/tree/d3228718029c792de015f75f469624ba2ac8f080';
const spotlight = bounties => {
  const problem = openProblems(bounties).flatMap(challenge => challenge.problems).find(problem => problem.priorityRank === 1);
  if (!problem) return '';
  const why = problem.id === 'I-D' ? `<ul class="spotlight-why">
<li><strong>Consensus-critical.</strong> Every proof that aggregates post-quantum validator signatures runs through this reduction.</li>
<li><strong>Original and unreviewed.</strong> Annex C’s Keccak-to-KoalaBear packing is a new derivation, so a wrong constant is plausible.</li>
<li><strong>Tractable now.</strong> It is classical algebra, provable in Lean 4.36 without QROM machinery.</li>
<li><strong>Runner-up:</strong> <code>III-A</code>, the compressed-oracle QROM proof for <code>leanXMSS</code>.</li></ul>` : '';
  return `<aside id="recommended" class="research-spotlight" aria-labelledby="recommended-heading"><p class="eyebrow">Recommended #1 target for provers &amp; spec review</p>
<h3 id="recommended-heading"><code>${escape(problem.id)}</code> — <code>leanVM</code> Annex C Keccak-to-KoalaBear^5 GKR/sumcheck soundness</h3>
${why ? `<p class="spotlight-label">Why it leads the open list</p>${why}` : ''}
<p class="spotlight-links"><a class="button" href="${escape(reviewUrl(problem.id, 'spec'))}">leanVM contributors: review or pin the exact Annex C statement</a><a class="text-link" href="${leanVmPin}">leanVM@d3228718</a></p></aside>
`;
};

// What is open: the one problem we most want reviewed, then every problem with its step drawing.
// The live ratchets are open too; they are rows of the records table.
const directory = (bounties, base, blueprints) => {
  const open = openProblems(bounties).reduce((sum, challenge) => sum + challenge.problems.length, 0);
  const ratchets = (Array.isArray(bounties?.ratchets?.targets) ? bounties.ratchets.targets : []).filter(t => t?.status !== 'enrollment-pending').length;
  return `<section id="directory" class="research-section" aria-labelledby="directory-heading"><h2 id="directory-heading">${sections.directory}</h2>
<p class="section-intro">${plural(open, 'problem')}, in suggested order of impact for Ethereum; uncrowded steps are best for new provers. Each row says what it would change, who it helps and what counts, and opens the review form with its ID filled in.${ratchets ? ` The ${plural(ratchets, 'live ratchet')} ${ratchets === 1 ? 'is a row' : 'are rows'} of <a href="#measured">the records table</a>.` : ''}</p>
${spotlight(bounties)}${openListMarkup(bounties, {base, blueprints, links: problem => reviewLinks(problem.id)})}
<p><a class="text-link" href="/open/blueprints/">Blueprint steps</a></p></section>`;
};

// `parts` carries what the build writes from the ledger's goals and the track list: `process` (how
// a checked result is judged and credited), `sphincsFigure`, `keccakGap`, `solved` and `tracks`.
export function researchBriefMarkup(bounties, {base = '/', blueprints = [], parts = {}} = {}) {
  const targets = Array.isArray(bounties?.ratchets?.targets) ? bounties.ratchets.targets : [];
  return `<div class="research-brief">${header}${trust(parts.process ?? '')}${record(targets, base, parts)}${directory(bounties, base, blueprints)}${fund}${parts.tracks ?? ''}</div>`;
}
