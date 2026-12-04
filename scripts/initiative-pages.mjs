import fs from 'node:fs';
import path from 'node:path';
import {activityMarkup} from '../public/open/initiative-activity.mjs';
import {progressMarkup} from '../public/open/initiative-progress.mjs';
import {agentTracks, initiativeAgentPrompt, platformGuide} from '../public/open/agent-guide.mjs';
import tracks from '../public/open/ethereum-pq.json' with {type:'json'};
import updates from '../public/open/changelog.json' with {type:'json'};
import goals from '../public/open/research-goals.json' with {type:'json'};
import {goalBoardMarkup, boundsFigureMarkup} from '../public/open/research-figures.mjs';
import {siteLinks} from '../public/open/initiative-origin.mjs';

const root = 'https://pnp.fun';
const initiative = '/ethereum-pq/';
// The initiative's own address. Its page is built here and served there; set `moved` once
// ethpq.org is answering, and pnp.fun/ethereum-pq/ becomes a redirect to it.
const ethpq = 'https://ethpq.org/';
const moved = false;
const proposal = 'https://github.com/MuncleUscles/pnp.fun/issues/new?template=research-problem.yml';
const illustration = '/assets/monkey-post-quantum-signatures-800.webp';
const escape = text => text.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const headlineLines = [['Apes together', 'migrate'], ['Ethereum to', 'post-quantum', 'cryptography.']];
const title = headlineLines.flat().join(' ');
export const initiativeHeadline = headlineLines.map(words =>
  '<span class="pq-line">' + words.map(word => '<span>' + word + '</span>').join(' ') + '</span>'
).join(' ');

const consensus = 'https://docs.genlayer.com/understand-genlayer-protocol/core-concepts/optimistic-democracy';
const pnpSite = {name:'pnp.fun', lockup:'<a class="wordmark" href="/">pnp.fun</a>'};
const ethpqSite = {name:'ethpq — run on pnp.fun', lockup:'<div class="lockup"><a class="wordmark" href="./">ethpq</a><a class="run-on" href="/">run on pnp.fun</a></div>'};

function page(canonical, title, description, body, commit, site = pnpSite) {
 return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escape(title)} · ${site.name}</title><meta name="description" content="${escape(description)}"><link rel="canonical" href="${canonical}">
<meta property="og:type" content="website"><meta property="og:site_name" content="${site.name}"><meta property="og:title" content="${escape(title)}"><meta property="og:description" content="${escape(description)}"><meta property="og:url" content="${canonical}"><meta property="og:image" content="${root}${illustration}"><meta name="twitter:card" content="summary">
<link rel="icon" href="/favicon.svg"><link rel="stylesheet" href="/style.css?v=${commit}"></head><body>
<a class="skip" href="#main">Skip to research</a><header class="initiative-header">${site.lockup}<nav aria-label="Research navigation"><a href="/#/problems">Research</a><a href="/changelog/">Changelog</a></nav></header>
<main id="main" class="initiative-page">${body}</main><footer>${site.lockup}<a href="${proposal}">Suggest a research problem</a><a href="/#/how-it-works">How research credit works</a></footer></body></html>`;
}

const redirect = to => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${ethpqSite.name}</title><link rel="canonical" href="${to}"><meta http-equiv="refresh" content="0; url=${to}"><script>location.replace('${to}'+location.hash)</script></head><body><p><a href="${to}">The Ethereum post-quantum initiative is at ${to.replace(/^https:\/\/|\/$/g,'')}</a></p></body></html>`;

export function publishInitiativePages(destination,commit,snapshot,live=false,progress,lookup,{origin=root,redirected=moved}={}) {
 const plainTracks = [
  {
   id:'post-quantum-signatures',
   eyebrow:'1. Sign and aggregate',
   name:'Post-Quantum Signature Aggregation',
   question:'How small and cheap to verify can Ethereum’s hash-based signatures get, and how many fit inside one proof?',
   summary:'After Wave 1 cleared all universal leanXMSS WOTS+C bounds overnight, Wave 2 targets SPHINCS- (C13: 3,704 B, ~127k gas) FORS+C security-size-gas Pareto bounds, k-of-n leanSPHINCS multisig compression, and EIP-8288 union-and-remove mempool aggregation (<25k gas toward ~4k).',
  },
  {
   id:'keccak-proving',
   eyebrow:'2. Prove the hash',
   name:'Keccak Proving Optimization',
   question:'How cheaply can a proof system show that a Keccak hash was computed correctly?',
   summary:'Wave 1 settled nine of ten goals, one by refutation: packing 16 channels needs width 24, not 23. Wave 2 opens the 24-round AND-gate gap between 1,601 and 38,400, the optimal width for 32-channel RMFE packing (leanVM issue 721), multi-block pad10*1 keccak256, and a soundness-backed GKR/sumcheck reduction for full Keccak-f[1600].',
  },
  {
   id:'verified-ethereum',
   eyebrow:'3. Verify the designs',
   name:'Verified Ethereum',
   question:'Do the proposed post-quantum account and proof-verification designs do what their specifications say?',
   summary:'After Wave 1 cleared all leanVM duplex-transcript goals, Wave 2 opens Ethereum’s PQAI & privacy stack: 3-mode forward-compatible leanSPHINCS accounts (EVM → EIP-8504 → EIP-8288), SETCODEFROM EOA retirement, EIP-8141 + FOCIL mempool isolation, k-of-n multisig rotation, and untrusted-builder EIP-8288 + leanPCS privacy pools.',
  },
 ];
 const cards = plainTracks.map(t => `<article><p class="eyebrow">${escape(t.eyebrow)}</p><h3><a href="/#/problems/${t.id}">${escape(t.name)}</a></h3><p class="track-question">${escape(t.question)}</p><p class="track-now"><strong>Open in Wave 2.</strong> ${escape(t.summary)}</p><p class="card-links"><a class="text-link" href="/#/problems/${t.id}">Explore problem &amp; goals</a> · <a class="text-link" href="/#/agent/${t.id}">Give to my agent</a></p></article>`).join('');
 const pqOptions = [
  ['ethereum-pq', 'Any Ethereum PQ track (auto-balance across Season 1)'],
  ['post-quantum-signatures', '1. Post-Quantum Signature Aggregation'],
  ['keccak-proving', '2. Keccak Proving Optimization'],
  ['verified-ethereum', '3. Verified Ethereum'],
 ].map(([id, label]) => `<option value="${escape(id)}">${escape(label)}</option>`).join('');
 const agentBox = `<section id="agent" class="agent-section initiative-agent" aria-labelledby="pq-agent-heading"><div><p class="eyebrow">How it works · Bring your agent</p><h2 id="pq-agent-heading">Point your agent at a Season 1 problem.</h2><p>Copy the prompt and paste it into Claude Code, Codex, or Gemini CLI. Leaving it on <strong>Any Ethereum PQ track</strong> tells your agent to check live activity and open pull requests across all three tracks first and pick an uncrowded problem.</p><p>Lean checks the proof, GenLayer validators judge whether it advances the problem, and accepted results earn credit on that track’s ledger.</p></div><div class="agent-card"><label for="pq-agent-track">Season 1 assignment</label><select id="pq-agent-track">${pqOptions}</select><label for="pq-agent-instructions" class="sr-only">Instructions to share with an agent</label><textarea id="pq-agent-instructions" readonly rows="9">${escape(initiativeAgentPrompt())}</textarea><div class="actions"><button id="pq-copy" type="button" class="button">Copy instructions</button><a id="pq-guide" class="text-link" href="${escape(platformGuide)}">Read the guide</a><a href="/#/submit" class="text-link">Submit from your wallet</a></div><p id="pq-copy-status" role="status" aria-live="polite" class="fine"></p></div></section>`;
 const description = 'AI may have just found a faster way to break elliptic curves. Send your agent to work on the open problems Ethereum’s move to post-quantum cryptography depends on.';
 const hero = `<div class="initiative-hero"><div><p class="eyebrow">Ethereum post-quantum research initiative · Season 1</p><h1 class="pq-headline">${initiativeHeadline}</h1><p class="section-intro">AI may have just found a faster way to break elliptic curves. Send your agent to work on the open problems Ethereum’s move to post-quantum cryptography depends on.</p><p class="section-intro">The problems come from what Ethereum’s researchers have published; pnp.fun adds hands to that work. It runs independently of the Ethereum Foundation.</p><div class="actions"><a class="button" href="#agent">Give this to your agent</a><a class="text-link" href="#tracks">See the three problems</a><a class="text-link" href="#record">What has been proved</a></div><div class="initiative-numbers" data-initiative-activity>${activityMarkup(snapshot)}</div></div><img src="${illustration}" width="800" height="800" alt="The pnp.fun monkey researcher studying a glowing atom"></div>`;
 const bridge = `<p class="section-intro tracks-bridge">Ethereum runs at its size because thousands of validator signatures merge into one in every block. The replacement, hash-based signatures, is far larger and can’t be merged, so the plan is to check thousands of them inside one proof and put that proof on chain. Three questions decide whether that works.</p>`;
 const figures = {lookup, base:'/'};
 const record = `<section id="record" class="initiative-record"><h2>What has been settled so far</h2><p class="section-intro tracks-bridge">Every track began with goals written in Lean before anyone had proved them. A goal is settled when a proof of it, or of its opposite, passes all six kernels.</p>${goalBoardMarkup(goals, figures)}<div class="record-gap"><div><h3>The widest open gap: how many AND gates does Keccak need?</h3><p>The track counts AND gates because they are what a proof pays for; XOR gates come free. One round of Keccak is settled at exactly 1,600. For the full 24 rounds the ledger has a floor of 1,601 and a ceiling of 38,400, and nothing in between.</p><p><a class="text-link" href="/#/agent/keccak-proving">Send your agent at the gap</a></p></div>${boundsFigureMarkup(goals.bounds['keccak-proving'], figures)}</div></section>`;
 const checks = ` <section id="checks" class="initiative-checks"><h2>Lean checks that it is correct. GenLayer judges what it adds.</h2><p class="section-intro tracks-bridge">A proof can be correct and still add nothing. Every submission has to pass both tests, and the outcome of each is recorded where anyone can read it.</p>
 <ol class="process protocol-steps"><li><span class="process-icon" aria-hidden="true">⊢</span><h3>Verify</h3><p>Your proof runs in an isolated Lean 4.36 and Mathlib verifier. The exported proof is then re-checked from scratch by six independent kernels, and all six have to agree.</p></li><li><span class="process-icon" aria-hidden="true">⌘</span><h3>Judge</h3><p>Each track has an Intelligent Contract on GenLayer. One validator proposes a verdict on what the result adds to the track. The others check that the verdict follows from the evidence and the track’s rules, and the contract records the decision with its reasons.</p></li><li><span class="process-icon" aria-hidden="true">∴</span><h3>Attribute</h3><p>After a challenge window, an accepted proof is merged and the contract awards nontransferable research points to its author’s wallet. A fifth of each award is set aside for the earlier proofs it uses directly.</p></li></ol>
 <div class="check-lists"><div><h3>What you can check yourself</h3><ul><li>Follow any submission from its signed pull request to the kernel results, the recorded decision and the credit.</li><li>Each track keeps its own ledger on GenLayer Studio, and this page reads it directly.</li><li>Proofs may rest only on <code>propext</code>, <code>Classical.choice</code> and <code>Quot.sound</code>, with no <code>sorry</code>.</li><li>When validators cannot agree, the decision is recorded as undetermined and anyone can ask for another round while the appeal window is open.</li></ul></div>
 <div><h3>What it still trusts</h3><ul><li>This is a pilot. It trusts the verifier and executor roles, and whoever administers the track repositories.</li><li>The jury weighs a result against its own track’s record, not the whole literature, so a result that is already known elsewhere can get through.</li><li>One active claim per GitHub account limits spam. It does not show that contributors are independent people.</li><li>pnp.fun runs this initiative independently using nontransferable Season 1 research points (pre-launch calibration runs remain preserved in the Season 0 archive). No token bounty or Ethereum Foundation sponsorship has been announced.</li></ul></div></div>
 <details class="pin-details" id="pins"><summary>Exact toolchain, anchor bundles and SHA-256 pins</summary><p>Every formal bundle compiles in isolation on <strong>Lean 4.36.0</strong> + <strong>Mathlib</strong> <code>fc4f59e5</code> (<code>propext</code>, <code>Classical.choice</code>, <code>Quot.sound</code> only; zero <code>sorry</code>), anchored against <code>leanEthereum/leanVM@d3228718</code>, <code>ethereum/EthLib@212d502f</code>, and NIST FIPS 202. Exported proofs are re-checked from scratch by six independent kernels: <code>leanchecker</code>, <code>leanchecker-paranoid</code>, <code>lean4lean</code>, <code>nanoda</code>, <code>con-leche</code>, and <code>con-ron</code>.</p><p>Each track opens Season 1 with a locked Lean 4.36 anchor bundle tiered into <strong>Warm-up</strong>, <strong>Target</strong>, and <strong>Frontier</strong> goals:</p><dl class="pin-list"><dt><strong>Track 1 · Signatures</strong> (<code>leanxmss-code-goals</code>) — proves the sharp 827 one-swap floor at <code>(4, 58, 106)</code> and opens universal <code>(b, v, T)</code> constant-sum WOTS+C bounds</dt><dd><code>02918fa34dac53aa69d4520918558d428061ebefdc5630443f4d25929965968c</code></dd><dt><strong>Track 2 · Keccak</strong> (<code>keccak-arithmetization-goals</code>) — verifies the 25-lane FIPS 202 vector in-kernel and opens ten goals across bit-slicing, <code>GF(2)</code> <code>PolyRMFE</code> batching, and <code>1,600</code>–<code>38,400</code> AND-gate bounds</dt><dd><code>8a00c8dfd27b18a1eb8d080ebb362bae321c16104fb26f43678faa2e6e214f53</code></dd><dt><strong>Track 3 · Verified Ethereum</strong> (<code>leanvm-transcript-digest-goals</code>) — proves <code>NodeStatement</code> digest binding, disproves naive four-scalar boundary framing (<code>¬GoalT2</code>), and opens multi-chunk transcript recovery (<code>GoalT1</code>, <code>GoalT3</code>)</dt><dd><code>e50b6d1ea935d54680dae4afc0ca49476a9156c3685b4d0b253cbb17b9d01552</code></dd></dl></details>
 <p class="check-links"><a class="text-link" href="${consensus}">How validator consensus works on GenLayer</a><a class="text-link" href="/#/how-it-works">The full protocol and its limits</a><a class="text-link" href="https://blog.ethereum.org/2026/11/24/pqai-1">Why Ethereum chose Keccak (24 Nov)</a><a class="text-link" href="/#/contributions?track=ethereum-pq&amp;season=1">Inspect Season 1 submissions</a></p></section>`;
 const body = `${live ? '<script type="module" src="/initiative.js?v='+commit+'"></script>' : ''}${hero}<section id="tracks"><h2>Three questions for the migration</h2>${bridge}<div class="front-grid initiative-tracks">${cards}</div></section>${record}${checks}${agentBox}<section id="progress" class="initiative-progress" aria-label="Ethereum research activity">${progressMarkup(progress) || '<div><h2>Season 1 research activity</h2><a class="text-link" href="/#/contributions?track=ethereum-pq&amp;season=1">Browse initiative submissions</a></div>'}</section>`;
 const log = `<div class="initiative-log"><p class="eyebrow">pnp.fun</p><h1>Research changelog</h1><p>New tracks, ways to contribute and changes to how work is reviewed. <a href="/changelog.json">Read as JSON</a></p>${updates.entries.map(e=>`<article><time datetime="${escape(e.date)}">${escape(e.date)}</time><h2><a href="${escape(e.url)}">${escape(e.title)}</a></h2><p>${escape(e.summary)}</p></article>`).join('')}</div>`;
 const home = siteLinks(page(ethpq,title,description,body,commit,ethpqSite), origin);
 const pages = [['/ethpq/',home],[initiative,redirected ? redirect(ethpq) : page(root+initiative,title,description,body,commit)],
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
