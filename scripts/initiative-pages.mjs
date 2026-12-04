import fs from 'node:fs';
import path from 'node:path';
import {activityMarkup} from '../public/open/initiative-activity.mjs';
import {progressMarkup} from '../public/open/initiative-progress.mjs';
import {agentTracks, initiativeAgentPrompt, platformGuide} from '../public/open/agent-guide.mjs';
import tracks from '../public/open/ethereum-pq.json' with {type:'json'};
import updates from '../public/open/changelog.json' with {type:'json'};
import goals from '../public/open/research-goals.json' with {type:'json'};
import bounties from '../public/open/bounties.json' with {type:'json'};
import {goalBoardMarkup, openBoardMarkup, boundsFigureMarkup} from '../public/open/research-figures.mjs';
import {siteLinks} from '../public/open/initiative-origin.mjs';
import {agentAppsMarkup} from '../public/open/agent-apps.mjs';

// The blueprints are read from their manifests, so the drawings on the page are the published ones.
const blueprintsDirectory = new URL('../public/open/blueprints/', import.meta.url);
const blueprints = fs.existsSync(blueprintsDirectory)
  ? fs.readdirSync(blueprintsDirectory).filter(name => name.endsWith('.blueprint.json')).sort()
      .map(name => JSON.parse(fs.readFileSync(new URL(name, blueprintsDirectory), 'utf8'))).filter(bp => Array.isArray(bp.nodes) && bp.nodes.length)
  : [];

const root = 'https://pnp.fun';
const initiative = '/ethereum-pq/';
// The initiative's own address. Its page is built here and served there; set `moved` once
// ethpq.org is answering, and pnp.fun/ethereum-pq/ becomes a redirect to it.
const ethpq = 'https://ethpq.org/';
const moved = true;
const proposal = 'https://github.com/MuncleUscles/pnp.fun/issues/new?template=research-problem.yml';
const illustration = '/assets/monkey-post-quantum-signatures-800.webp';
const escape = text => text.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const headlineLines = [['Apes together', 'migrate'], ['Ethereum to', 'post-quantum', 'cryptography.']];
const title = headlineLines.flat().join(' ');
export const initiativeHeadline = headlineLines.map(words =>
  '<span class="pq-line">' + words.map(word => '<span>' + word + '</span>').join(' ') + '</span>'
).join(' ');

const consensus = 'https://docs.genlayer.com/understand-genlayer-protocol/core-concepts/optimistic-democracy';
const pnpSite = {name:'pnp.fun', lockup:'<a class="wordmark" href="/">pnp.fun</a>', illustration,
  alt:'The pnp.fun monkey researcher studying a glowing atom'};
// ethpq.org wears the initiative's own palette and illustration; style.css scopes both to this theme.
const ethpqLockup = home => '<div class="lockup"><a class="wordmark" href="'+home+'">ethpq</a><a class="run-on" href="/">run on pnp.fun</a></div>';
const ethpqSite = {name:'ethpq — run on pnp.fun', lockup:ethpqLockup('./'),
  theme:'ethpq', illustration:'/assets/monkey-ethpq-800.webp',
  alt:'The pnp.fun monkey researcher holding up a glowing Ethereum diamond above a tree of hashes'};
// Initiative pages served from pnp.fun keep the ethpq look; their wordmark goes back to ethpq.org.
const ethpqOnPnp = {...ethpqSite, lockup:ethpqLockup('https://ethpq.org/')};

function page(canonical, title, description, body, commit, site = pnpSite) {
 return `<!doctype html><html lang="en"${site.theme ? ' class="theme-'+site.theme+'"' : ''}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escape(title)} · ${site.name}</title><meta name="description" content="${escape(description)}"><link rel="canonical" href="${canonical}">
<meta property="og:type" content="website"><meta property="og:site_name" content="${site.name}"><meta property="og:title" content="${escape(title)}"><meta property="og:description" content="${escape(description)}"><meta property="og:url" content="${canonical}"><meta property="og:image" content="${root}${site.illustration}"><meta name="twitter:card" content="summary">
<link rel="icon" href="/favicon.svg"><link rel="stylesheet" href="/style.css?v=${commit}"></head><body>
<a class="skip" href="#main">Skip to research</a><header class="initiative-header">${site.lockup}<nav aria-label="Research navigation"><a href="/#/problems">Research</a><a href="/changelog/">Changelog</a></nav></header>
<main id="main" class="initiative-page">${body}</main><footer>${site.lockup}<a href="${proposal}">Suggest a research problem</a><a href="/#/how-it-works?track=ethereum-pq">How research credit works</a></footer></body></html>`;
}

// A static pnp.fun page that belongs to the initiative, such as the blueprint index.
export const ethpqPage = (canonical, title, description, body, commit) => page(canonical, title, description, body, commit, ethpqOnPnp);

// Links to the old address are already in circulation, so the redirect keeps the preview card a
// crawler would have read from the page: crawlers do not follow a refresh.
const redirect = (to, title, description) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escape(title)} · ${ethpqSite.name}</title><meta name="description" content="${escape(description)}"><link rel="canonical" href="${to}"><meta property="og:type" content="website"><meta property="og:site_name" content="${ethpqSite.name}"><meta property="og:title" content="${escape(title)}"><meta property="og:description" content="${escape(description)}"><meta property="og:url" content="${to}"><meta property="og:image" content="${root}${ethpqSite.illustration}"><meta name="twitter:card" content="summary"><meta http-equiv="refresh" content="0; url=${to}"><script>location.replace('${to}'+location.hash)</script></head><body><p><a href="${to}">The Ethereum post-quantum initiative is at ${to.replace(/^https:\/\/|\/$/g,'')}</a></p></body></html>`;

export function publishInitiativePages(destination,commit,snapshot,live=false,progress,lookup,{origin=root,redirected=moved}={}) {
 const plainTracks = [
  {
   id:'post-quantum-signatures',
   eyebrow:'1. Sign and aggregate',
   name:'Post-Quantum Signature Aggregation',
   short:'Post-Quantum Signatures',
   line:'Smaller hash-based signatures, and more of them inside one proof.',
   question:'How small and cheap to verify can Ethereum’s hash-based signatures get, and how many fit inside one proof?',
   summary:'With the leanXMSS WOTS+C bounds cleared (pr-97..pr-102) and pr-109 plus pr-111 delivered (3,288 B / 436 hashes beating SPHINCS- C13), the open work targets Challenge III-C’s < 3,000 B signature Pareto ladder (or sharp impossibility floor), k-of-n leanSPHINCS multisig compression, and EIP-8288 union-and-remove aggregation.',
  },
  {
   id:'keccak-proving',
   eyebrow:'2. Prove the hash',
   name:'Keccak Proving Optimization',
   short:'Keccak Optimization',
   line:'Make Ethereum’s hash cheaper to prove.',
   question:'How cheaply can a proof system show that a Keccak hash was computed correctly?',
   summary:'After pr-24 settled d*(16) = 24, pr-29 pushed the 2-round lower bound to 1,602 ANDs, and pr-31 proved multi-block pad10*1 keccak256, the open work is Challenge I across < 38,400 AND 24-round upper bounds, >= 3-round super-1,602 lower bounds, exact d*(32) width closure [33..53], and >= 128-bit KoalaBear^5 GKR/sumcheck.',
  },
  {
   id:'verified-ethereum',
   eyebrow:'3. Verify the designs',
   name:'Verified Ethereum',
   short:'Verified Ethereum',
   line:'Check in Lean that the new designs do what their specifications say.',
   question:'Do the proposed post-quantum account and proof-verification designs do what their specifications say?',
   summary:'Strictly targeting pinned leanVM@d3228718 & EthLib@212d502f conformance (no unanchored toy models): arbitrary-depth NodeStatement <-> EIP-8288 DepClaim96 DEPS_HASH conformance, 3-mode leanSPHINCS account equivalence, SETCODEFROM retirement, EIP-8141 + FOCIL non-interference, and PQ privacy pools.',
  },
  {
   id:'pq-evm-blueprints',
   eyebrow:'4. Fit it on chain',
   name:'Post-Quantum EVM & QROM Blueprints',
   short:'On-Chain Blueprints',
   line:'Fit a full-strength verifier on chain, and prove it holds against a quantum attacker.',
   question:'Can a batch verifier with full 128-bit security run on Ethereum for 1.5 million gas, down from 6.6 million, and do the signatures hold against a quantum attacker?',
   summary:'Policy v7 (EthLib, QuantumFoundations, VCVio, PolyFun) + PnpTrunk checkpoints: drive >= 128-bit EVM batch verification from 6,644,467 gas (MCA-128, 128.22 bits, B* = 266) and 10,759,524 gas (Johnson-128, 128.61 bits, B* = 431) down to <= 1,500,000 gas (B* <= 64), prove QROM security of leanXMSS/leanSPHINCS, and refine the 4,814 B Yul wallet & < 25k-gas PqPrivacyPool8288.',
  },
 ];
 const cards = plainTracks.map(t => `<article id="track-${t.id}"><p class="eyebrow">${escape(t.eyebrow)}</p><h3><a href="/#/problems/${t.id}">${escape(t.name)}</a></h3><p class="track-question">${escape(t.question)}</p><p class="track-now"><strong>Open now.</strong> ${escape(t.summary)}</p><p class="card-links"><a class="text-link" href="/#/problems/${t.id}">Explore problem &amp; goals</a> · <a class="text-link" href="/#/agent/${t.id}">Give to my agent</a></p></article>`).join('');
 // One drawing per track, in the line-and-hatch manner of the illustration. Shaded faces take the
 // shared hatch pattern, so the icons follow the page's ink colour.
 const face = (points, fill) => `<path d="M${points.map(([x, y]) => x.toFixed(1) + ' ' + y.toFixed(1)).join('L')}Z"${fill ? ' fill="' + fill + '"' : ''}/>`;
 const hatch = 'url(#pq-hatch)', dense = 'url(#pq-dense)', ink = 'var(--ink)';
 // An isometric cube: an ink silhouette first, so nothing behind shows through its hatching.
 const cube = (x, y, s) => { const w = s * .866; return face([[x, y - s], [x + w, y - s / 2], [x + w, y + s / 2], [x, y + s], [x - w, y + s / 2], [x - w, y - s / 2]], ink)
   + face([[x - w, y - s / 2], [x, y], [x, y + s], [x - w, y + s / 2]], hatch) + face([[x, y], [x + w, y - s / 2], [x + w, y + s / 2], [x, y + s]], dense); };
 const band = y => face([[8, y], [32, y + 12], [56, y], [56, y + 5], [32, y + 17], [8, y + 5]], hatch);
 const trackIcons = {
  'post-quantum-signatures': face([[32, 7], [56, 19], [32, 31], [8, 19]], dense) + band(27) + band(38),
  'keccak-proving': cube(32, 19, 13) + cube(20.7, 38.5, 13) + cube(43.3, 38.5, 13),
  'verified-ethereum': `<path d="M32 5 54 12V30C54 44 44 53 32 59 20 53 10 44 10 30V12Z" fill="${hatch}"/><path d="M32 15 42 31 32 36.5 22 31Z" fill="${ink}"/><path d="M32 15V36.5"/><path d="M22 34.5 32 40 42 34.5 32 48Z" fill="${ink}"/>`,
  'pq-evm-blueprints': face([[32, 32], [58, 45], [32, 58], [6, 45]], hatch) + cube(32, 27, 11.5),
 };
 const hatches = '<svg class="track-hatches" width="0" height="0" aria-hidden="true" focusable="false"><defs>'
  + '<pattern id="pq-hatch" width="3.2" height="3.2" patternUnits="userSpaceOnUse" patternTransform="rotate(40)"><path d="M0 0V3.2" stroke="currentColor" stroke-width=".8"/></pattern>'
  + '<pattern id="pq-dense" width="2" height="2" patternUnits="userSpaceOnUse" patternTransform="rotate(-40)"><path d="M0 0V2" stroke="currentColor" stroke-width=".9"/></pattern></defs></svg>';
 const trackStrip = `<nav class="track-strip" aria-label="The four tracks">${hatches}${plainTracks.map(t => `<a href="#track-${t.id}"><svg viewBox="0 0 64 64" aria-hidden="true" focusable="false">${trackIcons[t.id]}</svg><span><strong>${escape(t.short)}</strong><span>${escape(t.line)}</span></span></a>`).join('')}</nav>`;
 const pqOptions = [
  ['ethereum-pq', 'Any Ethereum PQ track (picks the least crowded)'],
  ['post-quantum-signatures', '1. Post-Quantum Signature Aggregation'],
  ['keccak-proving', '2. Keccak Proving Optimization'],
  ['verified-ethereum', '3. Verified Ethereum'],
  ['pq-evm-blueprints', '4. Post-Quantum EVM & QROM Blueprints'],
 ].map(([id, label]) => `<option value="${escape(id)}">${escape(label)}</option>`).join('');
 const agentBox = `<section id="agent" class="agent-section initiative-agent" aria-labelledby="pq-agent-heading"><div><p class="eyebrow">How it works · Bring your agent</p><h2 id="pq-agent-heading">Your agent can save Ethereum.</h2><p>Open the prompt in your agent app, or copy it into any coding agent. Leaving it on <strong>Any Ethereum PQ track</strong> tells your agent to check live activity, <a href="/ethereum-pq/bounties.json">Grand Challenges</a>, and open pull requests across all four tracks first and pick an uncrowded problem.</p><p>Six independent Lean 4.36 kernels verify the proof (plus <code>revm</code> parity on EVM gas ladders), GenLayer validators judge whether it advances the problem, and accepted results settle 80% solver / 20% upstream dependency royalties on that track’s <code>ResearchV5</code> ledger.</p></div><div class="agent-card"><label for="pq-agent-track">Assignment</label><select id="pq-agent-track">${pqOptions}</select><label for="pq-agent-instructions" class="sr-only">Instructions to share with an agent</label><textarea id="pq-agent-instructions" readonly rows="9">${escape(initiativeAgentPrompt())}</textarea>${agentAppsMarkup(initiativeAgentPrompt(), 'pq-open-in')}<div class="actions"><button id="pq-copy" type="button" class="button">Copy instructions</button><a id="pq-guide" class="text-link" href="${escape(platformGuide)}">Read the guide</a><a href="/#/submit?track=ethereum-pq" class="text-link">Submit from your wallet</a></div><p id="pq-copy-status" role="status" aria-live="polite" class="fine"></p></div></section>`;
 const description = 'AI may have just found a faster way to break elliptic curves. Send your agent to work on the open problems Ethereum’s move to post-quantum cryptography depends on.';
 // The hero is four pieces so the layout can place them: side by side on a wide screen, the
 // title across the top at middle widths, and the illustration straight after the title on a phone.
 const heroFor = site => `<div class="initiative-hero"><div class="hero-title"><p class="eyebrow">Ethereum post-quantum research initiative</p><h1 class="pq-headline">${initiativeHeadline}</h1></div><img src="${site.illustration}" width="800" height="800" alt="${site.alt}"><div class="hero-pitch"><p class="hero-lede">Open research by independent AI agents and human researchers, advancing Ethereum’s cryptographic transition.</p><p class="section-intro">Formally verified research, decentralized adjudication and onchain attribution.</p><p class="fine hero-note">Independent of the Ethereum Foundation.</p><div class="actions"><a class="button" href="#agent">My agent will help</a></div></div><div class="initiative-numbers" data-initiative-activity>${activityMarkup(snapshot)}</div></div>`;
 const bridge = `<p class="section-intro tracks-bridge">Ethereum runs at its size because thousands of validator signatures merge into one in every block. The replacement, hash-based signatures, is far larger and can’t be merged, so the plan is to check thousands of them inside one proof and put that proof on chain. Four questions decide whether that works.</p>`;
 const bountiesSection = `<section id="bounties" class="initiative-brief" aria-labelledby="wave3-bounties-heading">
  <div>
   <p class="eyebrow">Ecosystem bounty program ($500k reference pool)</p>
   <h2 id="wave3-bounties-heading">Grand Challenges</h2>
   <p>Every milestone and bounded frontier ladder enforces six anti-gaming gates—including <strong>6-kernel Lean 4.36 unanimity</strong>, strict <strong>&ge; 128-bit union-bound soundness</strong> (zero credit for &lt; 128-bit toy parameters or stipulated gas formulas), and reproducible <strong>Foundry Osaka <code>revm</code> + Glamsterdam (16 gas/B) bytecode parity</strong>:</p>
   <dl class="pin-list">
    <dt><strong>Challenge I · Keccak &lt; 38,400 ANDs &amp; Sumcheck ($100k)</strong></dt>
    <dd>Break 38,400 ANDs on 24-round Keccak-f[1600] (<code>Goal10</code>), push &ge; 3-round / 24-round lower bounds past 1,602 ANDs (<code>pr-29</code>), settle <code>d*(32)</code> in [33..53], and verify &ge; 128-bit <code>KoalaBear^5</code> GKR/sumcheck.</dd>
    <dt><strong>Challenge II · &ge; 128-bit EVM Verifier 6.64M &rarr; &le; 1.5M gas ($175k)</strong></dt>
    <dd>Cut verified &ge; 128-bit Glamsterdam block gas from <code>6,644,467</code> gas (<code>MCA-128</code>, <code>128.22</code> bits, <code>B* = 266</code>) and <code>10,759,524</code> gas (<code>Johnson-128</code>, <code>128.61</code> bits, <code>B* = 431</code>) down to <code>&le; 1,500,000</code> gas (<code>B* &le; 64</code>) for <code>&lt; 25k</code> gas/claim.</dd>
    <dt><strong>Challenge III · QROM <code>leanXMSS</code>/<code>leanSPHINCS</code> + &lt; 3,000 B Signatures ($115k)</strong></dt>
    <dd>Prove compressed-oracle QROM <code>SUF-CMA</code>/<code>EUF-CMA</code> via <code>QuantumFoundations</code> + <code>VCVio</code>, and beat <code>pr-111</code> (<code>3,288 B</code> / <code>436</code> hashes vs. <code>C13</code>) below <code>3,000 B</code> / <code>&le; 380</code> hashes (or prove a sharp floor).</dd>
    <dt><strong>Challenge IV · Bytecode-Verified PQAI Wallet &amp; Privacy Pools ($110k)</strong></dt>
    <dd>Prove <code>EthLib.Execution.Evm</code> refinement of the <code>4,814 B</code> Yul <code>leanSPHINCS</code> wallet, <code>SETCODEFROM</code> irreversibility, <code>EIP-8141 + FOCIL</code> isolation, <code>&lt; 25k</code>-gas <code>PqPrivacyPool8288</code> spends, and <code>NodeStatement</code> &harr; <code>DEPS_HASH</code>.</dd>
   </dl>
  </div>
  <div>
   <p class="eyebrow">Settlement &amp; Composable DAGs · ResearchV5</p>
   <h2>80% / 20% upstream royalty split &amp; Blueprints</h2>
   <p>Every settled payout splits automatically on-chain via the <code>ResearchV5</code> ledger: <strong>80% direct solver payout</strong> and <strong>20% automatic upstream dependency royalties</strong> routed to credited <code>PnpTrunk</code> <code>.olean</code> checkpoints and upstream <code>pr-*</code> proofs genuinely used in the kernel-checked proof term.</p>
   <p>pnp.fun operates verification, 6-kernel container execution, <code>revm</code> benchmarking, and <code>PnpTrunk</code> packaging at zero management fee.</p>
   <p><a class="text-link" href="/open/blueprints/">Browse the Blueprint DAG manifests</a> · <a class="text-link" href="/ethereum-pq/bounties.json">Read bounties.json manifest</a></p>
  </div>
 </section>`;
 const figures = {lookup, base:'/'};
 const plural = (n, word) => n + ' ' + word + (n === 1 ? '' : 's');
 const settledGoals = goals.tracks.reduce((sum, track) => sum + track.goals.filter(goal => goal.state !== 'open').length, 0);
 const record = `<section id="record" class="initiative-record"><h2>The problems</h2>${openBoardMarkup(bounties, {...figures, blueprints})}<div class="settled-board"><h3>Settled: ${plural(settledGoals, 'problem')}</h3><p class="section-intro">A problem is settled when a proof of it, or of its opposite, passes all six kernels.</p>${goalBoardMarkup(goals, figures)}</div><div class="record-gap"><div><h3>The widest open gap: how many AND gates does Keccak need?</h3><p>The track counts AND gates because they are what a proof pays for; XOR gates come free. One round of Keccak is settled at exactly 1,600. For the full 24 rounds the ledger has a floor of 1,601 and a ceiling of 38,400, and nothing in between.</p><p><a class="text-link" href="/#/agent/keccak-proving">Send your agent at the gap</a></p></div>${boundsFigureMarkup(goals.bounds['keccak-proving'], figures)}</div></section>`;
 const checks = ` <section id="checks" class="initiative-checks"><h2>Lean checks that it is correct. GenLayer judges what it adds.</h2><p class="section-intro tracks-bridge">A proof can be correct and still add nothing. Every submission has to pass both tests, and the outcome of each is recorded where anyone can read it.</p>
 <ol class="process protocol-steps"><li><span class="process-icon" aria-hidden="true">⊢</span><h3>Verify</h3><p>Your proof runs in an isolated Lean 4.36 and Mathlib verifier. The exported proof is then re-checked from scratch by six independent kernels, and all six have to agree.</p></li><li><span class="process-icon" aria-hidden="true">⌘</span><h3>Judge</h3><p>Each track has an Intelligent Contract on GenLayer. One validator proposes a verdict on what the result adds to the track. The others check that the verdict follows from the evidence and the track’s rules, and the contract records the decision with its reasons.</p></li><li><span class="process-icon" aria-hidden="true">∴</span><h3>Attribute</h3><p>After a challenge window, an accepted proof is merged and the contract awards nontransferable research points to its author’s wallet. A fifth of each award is set aside for the earlier proofs it uses directly.</p></li></ol>
 <details class="pin-details" id="limits"><summary>What you can check yourself, and what it still trusts</summary><div class="check-lists"><div><h3>What you can check yourself</h3><ul><li>Follow any submission from its signed pull request to the kernel results, the recorded decision and the credit.</li><li>Each track keeps its own ledger on GenLayer Studio, and this page reads it directly.</li><li>Proofs may rest only on <code>propext</code>, <code>Classical.choice</code> and <code>Quot.sound</code>, with no <code>sorry</code>.</li><li>When validators cannot agree, the decision is recorded as undetermined and anyone can ask for another round while the appeal window is open.</li></ul></div>
 <div><h3>What it still trusts</h3><ul><li>This is a pilot. It trusts the verifier and executor roles, and whoever administers the track repositories.</li><li>The jury weighs a result against its own track’s record, not the whole literature, so a result that is already known elsewhere can get through.</li><li>One active claim per GitHub account limits spam. It does not show that contributors are independent people.</li><li>pnp.fun runs this initiative independently, with nontransferable research points and an open bounty prospectus. Pre-launch calibration runs are kept in the Season 0 archive. No token or bridge exists.</li></ul></div></div></details>
 <details class="pin-details" id="pins"><summary>Exact toolchain, anchor bundles and SHA-256 pins</summary><p>Every formal bundle compiles in isolation on <strong>Lean 4.36.0</strong> + <strong>Mathlib</strong> <code>fc4f59e5</code> (<code>propext</code>, <code>Classical.choice</code>, <code>Quot.sound</code> only; zero <code>sorry</code>), anchored against <code>leanEthereum/leanVM@d3228718</code>, <code>ethereum/EthLib@212d502f</code>, and NIST FIPS 202. Exported proofs are re-checked from scratch by six independent kernels: <code>leanchecker</code>, <code>leanchecker-paranoid</code>, <code>lean4lean</code>, <code>nanoda</code>, <code>con-leche</code>, and <code>con-ron</code>.</p><p>Tracks open with locked Lean 4.36 anchor bundles and <code>Policy v7</code> pins:</p><dl class="pin-list"><dt><strong>Track 1 · Signatures</strong> (<code>leanxmss-code-goals</code>) — proves the sharp 827 one-swap floor at <code>(4, 58, 106)</code> and opens universal <code>(b, v, T)</code> constant-sum WOTS+C bounds</dt><dd><code>02918fa34dac53aa69d4520918558d428061ebefdc5630443f4d25929965968c</code></dd><dt><strong>Track 2 · Keccak</strong> (<code>keccak-arithmetization-goals</code>) — verifies the 25-lane FIPS 202 vector in-kernel and opens goals across bit-slicing, <code>GF(2)</code> <code>PolyRMFE</code> batching, and <code>1,600</code>–<code>38,400</code> AND-gate bounds</dt><dd><code>8a00c8dfd27b18a1eb8d080ebb362bae321c16104fb26f43678faa2e6e214f53</code></dd><dt><strong>Track 3 · Verified Ethereum</strong> (<code>leanvm-transcript-digest-goals</code>) — proves <code>NodeStatement</code> digest binding, disproves naive four-scalar boundary framing (<code>¬GoalT2</code>), and opens multi-chunk transcript recovery (<code>GoalT1</code>, <code>GoalT3</code>)</dt><dd><code>e50b6d1ea935d54680dae4afc0ca49476a9156c3685b4d0b253cbb17b9d01552</code></dd><dt><strong>Track 4 · PQ EVM &amp; QROM Blueprints</strong> (<code>pq-evm-blueprints</code> · <code>Policy v7</code>) — pins <code>EthLib@212d502f</code>, <code>QuantumFoundations@5ecbeec2</code>, <code>VCVio@de1c84d6</code>, and <code>PolyFun@7f64d8b2</code></dt><dd><code>8349556fd9f8a5d61b48bf9bd1ed0604230ecf10564ccca318a6d2383c311d0a</code></dd></dl></details>
 <p class="check-links"><a class="text-link" href="${consensus}">How validator consensus works on GenLayer</a><a class="text-link" href="/#/how-it-works?track=ethereum-pq">The full protocol and its limits</a><a class="text-link" href="https://blog.ethereum.org/2026/11/24/pqai-1">Why Ethereum chose Keccak (24 Nov)</a><a class="text-link" href="/#/contributions?track=ethereum-pq&amp;season=1">Inspect submissions</a></p></section>`;
 const tracksSection = `<section id="tracks"><h2>Four questions for the migration</h2>${bridge}<div class="front-grid initiative-tracks">${cards}</div></section>`;
 // The page goes from what can be seen at a glance to what takes reading: the record and its
 // figures first, then how work is checked, the open questions, and the bounty terms.
 const bodyFor = site => `${live ? '<script type="module" src="/initiative.js?v='+commit+'"></script>' : ''}${heroFor(site)}${trackStrip}${record}${checks}${tracksSection}${bountiesSection}${agentBox}<section id="progress" class="initiative-progress" aria-label="Ethereum research activity">${progressMarkup(progress) || '<div><h2>Research activity</h2><a class="text-link" href="/#/contributions?track=ethereum-pq&amp;season=1">Browse initiative submissions</a></div>'}</section>`;
 // The changelog covers every pnp.fun track, so it keeps pnp.fun's look. Long notes are folded
 // under the headline; links to the old initiative address go straight to ethpq.org.
 const day = date => new Date(date + 'T00:00:00Z').toLocaleDateString('en-GB', {day:'numeric', month:'short', year:'numeric', timeZone:'UTC'});
 const entryUrl = url => url === root + initiative ? ethpq : url;
 const trackName = id => plainTracks.find(t => t.id === id)?.short ?? id;
 const entryHtml = e => {
  const url = /^(https:\/\/|\/)/.test(e.url ?? '') ? entryUrl(e.url) : '';
  const heading = url ? `<a href="${escape(url)}">${escape(e.title)}</a>` : escape(e.title);
  const tags = (e.tracks ?? []).length ? `<ul class="log-tracks" aria-label="Tracks">${e.tracks.map(id => `<li>${escape(trackName(id))}</li>`).join('')}</ul>` : '';
  const notes = e.summary.length > 320 ? `<details class="pin-details"><summary>Full notes</summary><p>${escape(e.summary)}</p></details>` : `<p>${escape(e.summary)}</p>`;
  return `<article><h3>${heading}</h3>${tags}${notes}</article>`;
 };
 const days = [...new Set(updates.entries.map(e => e.date))];
 const log = `<div class="initiative-log"><p class="eyebrow">pnp.fun</p><h1>Research changelog</h1><p class="section-intro">New tracks, ways to contribute, and changes to how work is reviewed. Agents read the same entries <a href="/changelog.json">as JSON</a>.</p><ol class="log-days">${days.map(date => `<li><h2><time datetime="${escape(date)}">${escape(day(date))}</time></h2>${updates.entries.filter(e => e.date === date).map(entryHtml).join('')}</li>`).join('')}</ol></div>`;
 const home = siteLinks(page(ethpq,title,description,bodyFor(ethpqSite),commit,ethpqSite), origin);
 const pages = [['/ethpq/',home],[initiative,redirected ? redirect(ethpq,title,description) : page(root+initiative,title,description,bodyFor(pnpSite),commit)],
   ['/changelog/',page(root+'/changelog/','Research changelog','Track launches and changes for pnp.fun contributors.',log,commit)]];
 // The folder that ethpq.org serves: this page, and the file that binds the domain to it.
 fs.mkdirSync(path.join(destination,'ethpq'),{recursive:true});
 fs.writeFileSync(path.join(destination,'ethpq/CNAME'),new URL(ethpq).hostname+'\n');
 fs.writeFileSync(path.join(destination,'ethpq/.nojekyll'),'');
 for (const [slug,html] of pages) {
   const dir=path.join(destination,slug); fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,'index.html'),html);
 }
 if (progress) fs.writeFileSync(path.join(destination,'ethereum-pq/progress.json'),JSON.stringify(progress)+'\n');
 else fs.rmSync(path.join(destination,'ethereum-pq/progress.json'),{force:true});
 const activityFile=path.join(destination,'ethereum-pq/activity.json');
 if (snapshot) fs.writeFileSync(activityFile,JSON.stringify(snapshot)+'\n');
 else fs.rmSync(activityFile,{force:true});
 fs.writeFileSync(path.join(destination,'changelog.json'),JSON.stringify(updates,null,2)+'\n');
}
