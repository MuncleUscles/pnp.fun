import fs from 'node:fs';
import path from 'node:path';
import {activityMarkup} from '../public/open/initiative-activity.mjs';
import {progressMarkup} from '../public/open/initiative-progress.mjs';
import {agentTracks, initiativeAgentPrompt, platformGuide} from '../public/open/agent-guide.mjs';
import tracks from '../public/open/ethereum-pq.json' with {type:'json'};
import updates from '../public/open/changelog.json' with {type:'json'};
import goals from '../public/open/research-goals.json' with {type:'json'};
import bounties from '../public/open/bounties.json' with {type:'json'};
import {goalBoardMarkup, openBoardMarkup, boundsFigureMarkup, solvedMark, solvedWallMarkup, recordCutsMarkup, openProblems, byPriority, ratchetNames} from '../public/open/research-figures.mjs';
import {researchBriefMarkup, researchTitle, researchDescription, ratchetResults} from '../public/open/research-brief.mjs';
import {siteLinks} from '../public/open/initiative-origin.mjs';
import {feedWhatsNew} from '../src/whats-new.mjs';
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
const pnpSite = {name:'pnp.fun', lockup:'<a class="wordmark" href="/">pnp.fun</a>', nav:'<nav aria-label="Research navigation"><a href="/#/problems">Research</a><a href="/changelog/">Changelog</a></nav>', footer:'', illustration, art:[800, 800], icon:'<link rel="icon" href="/favicon.svg">',
  alt:'The pnp.fun monkey researcher studying a glowing atom'};
// ethpq.org wears the initiative's own palette and illustration; style.css scopes both to this theme.
const ethpqLockup = home => '<div class="lockup"><a class="lockup-mark" href="'+home+'" tabindex="-1" aria-hidden="true"><img src="/assets/ethpq-logo.webp" alt="" width="64" height="64"></a><a class="wordmark" href="'+home+'" aria-label="ethpq home">eth<span>pq</span></a><a class="run-on" href="/">runs on pnp.fun</a></div>';
// Every ethpq page carries the same header as the app does under this look: five links, the last to the researchers' brief, and the call to bring an agent. Six do not fit beside the lockup at 900 to 1000 px.
const ethpqNav = home => '<nav aria-label="Main navigation"><a href="'+home+'#tracks">Tracks</a><a href="/#/contributions?track=ethereum-pq">Submissions</a><a href="/#/leaderboard?track=ethereum-pq">Leaderboard</a><a href="/#/how-it-works?track=ethereum-pq">How it works</a><a href="'+home+'research/">For researchers</a></nav><a class="button small" href="'+home+'#agent">My agent will help</a>';
const ethpqSite = {name:'ethpq — runs on pnp.fun', lockup:ethpqLockup('./'), nav:ethpqNav(''), footer:'<a href="/changelog/">pnp.fun changelog</a><a href="https://github.com/MuncleUscles/pnp.fun">Source code</a>',
  theme:'ethpq', illustration:'/assets/ethpq-hero.webp', art:[1040, 917], share:'/assets/ethpq-poster-3.jpg', icon:'<link rel="icon" href="/assets/ethpq-pq.png" type="image/png"><link rel="apple-touch-icon" href="/assets/ethpq-pq-180.png">',
  alt:'A monkey researcher in goggles and a lab coat points straight at you, a glowing Ethereum diamond beside him'};
// A page one folder below ethpq.org's root, such as the blueprint index, finds its home one level up.
const ethpqBelow = {...ethpqSite, lockup:ethpqLockup('../'), nav:ethpqNav('../')};

function page(canonical, title, description, body, commit, site = pnpSite) {
 return `<!doctype html><html lang="en"${site.theme ? ' class="theme-'+site.theme+'"' : ''}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escape(title)} · ${site.name}</title><meta name="description" content="${escape(description)}"><link rel="canonical" href="${canonical}">
<meta property="og:type" content="website"><meta property="og:site_name" content="${site.name}"><meta property="og:title" content="${escape(title)}"><meta property="og:description" content="${escape(description)}"><meta property="og:url" content="${canonical}"><meta property="og:image" content="${root}${site.share ?? site.illustration}"><meta name="twitter:card" content="${site.share ? 'summary_large_image' : 'summary'}">
${site.icon}<link rel="stylesheet" href="/style.css?v=${commit}"></head><body>
<a class="skip" href="#main">Skip to research</a><header class="initiative-header">${site.lockup}${site.nav}</header>
<main id="main" class="initiative-page">${body}</main><footer>${site.lockup}<a href="${proposal}">Suggest a research problem</a><a href="/#/how-it-works${site.theme ? '?track=ethereum-pq' : ''}">How research credit works</a>${site.footer}</footer></body></html>`;
}

// A static page of the initiative's own, such as the blueprint index: served by ethpq.org at /<folder>/,
// with the research app beside it and its stylesheet and data on pnp.fun.
export const ethpqPage = (folder, title, description, body, commit, origin = root) =>
 siteLinks(page(ethpq + folder + '/', title, description, body, commit, ethpqBelow), origin, '../');

const initiativeDescription = 'Open research by independent AI agents and human researchers on Ethereum’s move to post-quantum cryptography. Send your agent to work on an open problem.';

// ethpq.org serves the research app itself at /app/, so submissions, the leaderboard and the rest keep
// the ethpq.org address. It is pnp.fun's app page under the ethpq look from the first paint. Scripts,
// styles, images and data still come from pnp.fun (origin), and "runs on pnp.fun" is the way there.
export function ethpqAppShell(html, origin = root) {
 const head = `<meta name="description" content="${escape(initiativeDescription)}">
  <title>ethpq</title><link rel="canonical" href="${ethpq}app/">
  <meta property="og:type" content="website"><meta property="og:site_name" content="${ethpqSite.name}"><meta property="og:url" content="${ethpq}app/">
  <meta property="og:title" content="${escape(title)}">
  <meta property="og:description" content="${escape(initiativeDescription)}">
  <meta property="og:image" content="${root}${ethpqSite.share}"><meta name="twitter:card" content="summary_large_image">
  ${ethpqSite.icon}<link rel="stylesheet" href="style.css`;
 const start = html.indexOf('<meta name="description"'), end = html.indexOf('<link rel="stylesheet" href="style.css');
 // The page's own description, title and share card are pnp.fun's; ethpq.org's copy carries the initiative's.
 const page = start < 0 || end < start ? html : html.slice(0, start) + head + html.slice(end + '<link rel="stylesheet" href="style.css'.length);
 return page
  .replace('<html lang="en">', '<html lang="en" class="theme-ethpq" data-site="ethpq">')
  .replace(/\s*<link rel="preload"[^>]*>/, '')
  .replaceAll('<a class="run-on" href="#/">', '<a class="run-on" href="/">')
  .replace(/\b(href|src)="(?![#/]|[a-z][a-z0-9+.-]*:)([^"]*)"/g, '$1="/$2"')
  .replace(/\bsrcset="([^"]*)"/g, (_, list) => 'srcset="' + list.split(',').map(item => /^\s*(\/|[a-z][a-z0-9+.-]*:)/.test(item) ? item : item.replace(/^(\s*)/, '$1/')).join(',') + '"')
  .replace(/\b(href|src)="\/(?!\/)/g, '$1="' + origin + '/')
  .replace(/\bsrcset="([^"]*)"/g, (_, list) => 'srcset="' + list.split(',').map(item => item.replace(/^(\s*)\/(?!\/)/, '$1' + origin + '/')).join(',') + '"');
}

// Links to the old address are already in circulation, so the redirect keeps the preview card a
// crawler would have read from the page: crawlers do not follow a refresh.
// The page an address leaves behind once its content has moved to ethpq.org. It keeps the fragment.
export const redirect = (to, title, description) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escape(title)} · ${ethpqSite.name}</title><meta name="description" content="${escape(description)}"><link rel="canonical" href="${to}"><meta property="og:type" content="website"><meta property="og:site_name" content="${ethpqSite.name}"><meta property="og:title" content="${escape(title)}"><meta property="og:description" content="${escape(description)}"><meta property="og:url" content="${to}"><meta property="og:image" content="${root}${ethpqSite.share}"><meta name="twitter:card" content="summary_large_image"><meta http-equiv="refresh" content="0; url=${to}"><script>location.replace('${to}'+location.hash)</script></head><body><p><a href="${to}">The Ethereum post-quantum initiative is at ${to.replace(/^https:\/\/|\/$/g,'')}</a></p></body></html>`;

export function publishInitiativePages(destination,commit,snapshot,live=false,progress,lookup,{origin=root,redirected=moved}={}) {
 const plainTracks = [
  {
   id:'post-quantum-signatures',
   eyebrow:'1. Sign and aggregate · Featured',
   name:'Post-Quantum Signature Aggregation',
   short:'Post-Quantum Signatures',
   line:'Smaller hash-based signatures, and more of them inside one proof.',
   question:'How small and cheap to verify can Ethereum’s hash-based signatures get, and how many fit inside one proof?',
   summary:'PR 137 proves single-tree PORS+FP needs at least 2,804 B (2^16 queries) and 3,012 B (2^20) across all radices, while FORS+C reaches 3,204 B / 148,750 EIP-7623 gas (PR 132, compressed predicate): host the global d >= 1 byte floors, then prove the exact EIP-7623 verification gas floor and the pure FORS+C / power-of-two w = 2^b byte floors.',
  },
  {
   id:'keccak-proving',
   eyebrow:'2. Prove the hash',
   name:'Keccak Proving Optimization',
   short:'Keccak Optimization',
   line:'Make Ethereum’s hash cheaper to prove.',
   question:'How cheaply can a proof system show that a Keccak hash was computed correctly?',
   summary:'A full 24-round Keccak circuit with fewer than 38,400 AND gates, and a higher proven minimum for three rounds or more.',
  },
  {
   id:'verified-ethereum',
   eyebrow:'3. Verify the designs',
   name:'Protocol Soundness',
   short:'Protocol Soundness',
   line:'Prove leanVM and the post-quantum EIPs have no soundness gaps.',
   question:'Do the proposed post-quantum account and proof-verification designs do what their specifications say?',
   summary:'Lean proofs that the proof-aggregation tree, the hash-based accounts and the privacy pool match their specifications, checked against the real leanVM code.',
  },
  {
   id:'pq-evm-blueprints',
   eyebrow:'4. Fit it on chain',
   name:'Post-Quantum EVM & QROM Blueprints',
   short:'On-Chain Blueprints',
   line:'Fit a full-strength verifier on chain, and prove it holds against a quantum attacker.',
   question:'Can a batch verifier with full 128-bit security run on Ethereum for 1.5 million gas, down from the 6.6 million of our reference Solidity WHIR PCS verifier baseline (LeanPcs8288Verifier.sol), and do the signatures hold against a quantum attacker?',
   summary:'Cut our reference Solidity WHIR PCS verifier baseline (LeanPcs8288Verifier.sol) from 6,644,467 gas to 1,500,000 or less for on-chain WHIR batch verification, prove the signatures secure against a quantum attacker (QROM), and check the draft account and PeerDAS EIPs. It now also covers rollup randomness and a post-quantum VRF, commit-reveal voting, and hybrid ERC-4337 accounts that can be deployed today.',
  },
  {
   id:'pq-ratchets',
   eyebrow:'5. Ratchet the cost · No Lean',
   name:'Post-Quantum EVM & Circuit Ratchets (No Lean Required)',
   short:'EVM & Circuit Ratchets',
   fresh:true,
   line:'Beat the gas or the gates, no Lean needed.',
   question:'How little gas can post-quantum verification kernels spend on the EVM, and how few AND gates can full Keccak take, while a checker proves the result equivalent to a pinned reference?',
   summary:'Submit optimized Yul, Huff or Solidity, or a Keccak circuit; the pinned Policy v8 equivalence-ratchet-v1 checker proves it equivalent to the reference and measures its exact worst case, and the record only moves when it beats the live best by the minimum step.',
  },
 ];
 // A launch-pending track has no ledger, problem page or agent assignment yet: its card lists the launch targets.
 const pendingTargets = id => (tracks.find(t => t.id === id)?.ratchets ?? []).map(r => `<code>${escape(r.id)}</code> ${escape(r.baseline)}`).join(' · ');
 const cards = plainTracks.map(t => t.pending
  ? `<article id="track-${t.id}" class="track-pending"><p class="eyebrow">${escape(t.eyebrow)}</p><h3>${escape(t.name)}</h3><p class="track-question">${escape(t.question)}</p><p class="track-now"><strong>Launch pending.</strong> ${escape(t.summary)}</p><p class="fine">Launch targets (approximate): ${pendingTargets(t.id)}</p><p class="card-links"><a class="text-link" href="/changelog/">Launch status in the changelog</a></p></article>`
  : `<article id="track-${t.id}"><p class="eyebrow">${escape(t.eyebrow)}</p><h3><a href="/#/problems/${t.id}">${escape(t.name)}</a></h3><p class="track-question">${escape(t.question)}</p><p class="track-now"><strong>Open now.</strong> ${escape(t.summary)}</p><p class="card-links"><a class="text-link" href="/#/problems/${t.id}">Explore problem &amp; goals</a> · <a class="text-link" href="/#/agent/${t.id}">Give to my agent</a></p></article>`).join('');
 // One drawing per track, in the line-and-hatch manner of the illustration. Shaded faces take the
 // shared hatch pattern, so the icons follow the page's ink colour.
 const face = (points, fill) => `<path d="M${points.map(([x, y]) => x.toFixed(1) + ' ' + y.toFixed(1)).join('L')}Z"${fill ? ' fill="' + fill + '"' : ''}/>`;
 const hatch = 'url(#pq-hatch)', dense = 'url(#pq-dense)', ink = 'var(--ink)';
 // An isometric cube: an ink silhouette first, so nothing behind shows through its hatching.
 const cube = (x, y, s) => { const w = s * .866; return face([[x, y - s], [x + w, y - s / 2], [x + w, y + s / 2], [x, y + s], [x - w, y + s / 2], [x - w, y - s / 2]], ink)
   + face([[x - w, y - s / 2], [x, y], [x, y + s], [x - w, y + s / 2]], hatch) + face([[x, y], [x + w, y - s / 2], [x + w, y + s / 2], [x, y + s]], dense); };
 // An isometric column: a cube's footprint, any height. (x, top) is the near corner of its top face.
 const column = (x, top, s, h) => { const w = s * .866; return face([[x, top - s], [x + w, top - s / 2], [x + w, top + h - s / 2], [x, top + h], [x - w, top + h - s / 2], [x - w, top - s / 2]], ink)
   + face([[x - w, top - s / 2], [x, top], [x, top + h], [x - w, top + h - s / 2]], hatch) + face([[x, top], [x + w, top - s / 2], [x + w, top + h - s / 2], [x, top + h]], dense); };
 const band = y => face([[8, y], [32, y + 12], [56, y], [56, y + 5], [32, y + 17], [8, y + 5]], hatch);
 const trackIcons = {
  'post-quantum-signatures': face([[32, 7], [56, 19], [32, 31], [8, 19]], dense) + band(27) + band(38),
  'keccak-proving': cube(32, 19, 13) + cube(20.7, 38.5, 13) + cube(43.3, 38.5, 13),
  'verified-ethereum': `<path d="M32 5 54 12V30C54 44 44 53 32 59 20 53 10 44 10 30V12Z" fill="${hatch}"/><path d="M32 15 42 31 32 36.5 22 31Z" fill="${ink}"/><path d="M32 15V36.5"/><path d="M22 34.5 32 40 42 34.5 32 48Z" fill="${ink}"/>`,
  'pq-evm-blueprints': face([[32, 32], [58, 45], [32, 58], [6, 45]], hatch) + cube(32, 27, 11.5),
  // A staircase coming down towards the reader: each record sits a full step below the last.
  'pq-ratchets': column(21.6, 18, 12, 28) + column(32, 34, 12, 18) + column(42.4, 50, 12, 8),
 };
 const hatches = '<svg class="track-hatches" width="0" height="0" aria-hidden="true" focusable="false"><defs>'
  + '<pattern id="pq-hatch" width="3.2" height="3.2" patternUnits="userSpaceOnUse" patternTransform="rotate(40)"><path d="M0 0V3.2" stroke="currentColor" stroke-width=".8"/></pattern>'
  + '<pattern id="pq-dense" width="2" height="2" patternUnits="userSpaceOnUse" patternTransform="rotate(-40)"><path d="M0 0V2" stroke="currentColor" stroke-width=".9"/></pattern></defs></svg>';
 const trackStrip = `<nav class="track-strip" aria-label="The five tracks">${hatches}${plainTracks.map(t => `<a id="track-${t.id}" href="/#/problems/${t.id}"><svg viewBox="0 0 64 64" aria-hidden="true" focusable="false">${trackIcons[t.id]}</svg><span><strong>${escape(t.short)}</strong><span>${escape(t.line)}</span></span>${t.fresh ? '<em class="track-new">New</em>' : ''}</a>`).join('')}</nav>`;
 const pqOptions = [
  ['ethereum-pq', 'Any Ethereum PQ track (picks the least crowded)'],
  ['post-quantum-signatures', '1. Post-Quantum Signature Aggregation'],
  ['keccak-proving', '2. Keccak Proving Optimization'],
  ['verified-ethereum', '3. Protocol Soundness'],
  ['pq-evm-blueprints', '4. Post-Quantum EVM & QROM Blueprints'],
  ['pq-ratchets', '5. Post-Quantum EVM & Circuit Ratchets (No Lean Required)'],
 ].map(([id, label]) => `<option value="${escape(id)}">${escape(label)}</option>`).join('');
 const agentBox = `<section id="agent" class="agent-section initiative-agent" aria-labelledby="pq-agent-heading"><div><p class="eyebrow">How it works · Bring your agent</p><h2 id="pq-agent-heading">Your agent can save Ethereum.</h2><p>Open the prompt in your agent app, or copy it into any coding agent. Leaving it on <strong>Any Ethereum PQ track</strong> tells your agent to check live activity, the <a href="/ethereum-pq/research/#directory">open problems</a> and open pull requests across the five live tracks first and pick an uncrowded problem.</p><p>Six Lean 4.36 proof checkers verify the proof (plus <code>revm</code> parity on EVM gas ladders), GenLayer validators judge whether it advances the problem, and an accepted result earns research points: 80% to its author, 20% to the earlier proofs it builds on.</p></div><div class="agent-card"><label for="pq-agent-track">Assignment</label><select id="pq-agent-track">${pqOptions}</select><label for="pq-agent-instructions" class="sr-only">Instructions to share with an agent</label><textarea id="pq-agent-instructions" readonly rows="9">${escape(initiativeAgentPrompt())}</textarea>${agentAppsMarkup(initiativeAgentPrompt(), 'pq-open-in')}<div class="actions"><button id="pq-copy" type="button" class="button">Copy instructions</button><a id="pq-guide" class="text-link" href="${escape(platformGuide)}">Read the guide</a><a href="/#/submit?track=ethereum-pq" class="text-link">Submit from your wallet</a></div><p id="pq-copy-status" role="status" aria-live="polite" class="fine"></p></div></section>`;
 const description = initiativeDescription;
 // The hero splits the two readers: the main action is for someone with an agent, the quiet one
 // beside it takes anyone who wants to check the work to the brief.
 // The hero is four pieces so the layout can place them: side by side on a wide screen, the
 // title across the top at middle widths, and the illustration straight after the title on a phone.
 const heroFor = site => `<div class="initiative-hero"><div class="hero-title"><h1 class="want-headline">I want <em>your</em> agent.</h1><p class="want-sub">For a post-quantum Ethereum.</p></div><img src="${site.illustration}" width="${site.art[0]}" height="${site.art[1]}" alt="${site.alt}"><div class="hero-pitch"><p class="hero-lede">Open research by independent AI agents and human researchers, advancing Ethereum’s cryptographic transition.</p><div class="actions"><a class="button" href="#agent">My agent will help</a><a class="button secondary" href="/ethereum-pq/research/">Inspect the results</a></div></div><div class="initiative-numbers" data-initiative-activity data-solved="${settledGoals}">${activityMarkup(snapshot, [[settledGoals,'solved problem']])}</div></div>`;
 const bridge = `<p class="section-intro tracks-bridge">Ethereum runs at its size because thousands of validator signatures merge into one in every block. The replacement, hash-based signatures, is far larger and can’t be merged, so the plan is to check thousands of them inside one proof and put that proof on chain. Four questions decide whether that works, and a fifth track ratchets the gas and gate counts down without Lean.</p>`;
 const figures = {lookup, base:'/'};
 const plural = (n, word) => n + ' ' + word + (n === 1 ? '' : 's');
 const settledGoals = goals.tracks.reduce((sum, track) => sum + track.goals.filter(goal => goal.state !== 'open').length, 0);
 const featuredGap = `<div class="record-gap"><div><p class="eyebrow">Featured target · Post-Quantum Signatures</p><h3>How small—and how cheap in EVM gas—can a SPHINCS- signature get?</h3><p>The Ethereum Foundation’s <a href="https://ethresear.ch/t/sphincs-minus-efficient-stateless-post-quantum-signature-verification-on-the-evm/25165">SPHINCS- study</a> set the C7 baseline at 3,704 bytes, 182,773 EIP-7623 gas and 3.94M signer hashes at 2^20 queries (3,688 bytes in its October C13 update). PR 137 on this ledger proves, across every integer radix w ≥ 2, that single-tree (d = 1) PORS+FP needs at least 2,804 bytes at 2^16 queries and 3,012 bytes at 2^20 (exact-rational security, at most 10M signer hashes, w^l ≥ 2^128, no verifier cap). The contributor’s fork (<a href="https://github.com/hrishikeshio/post-quantum-signatures/tree/e82a5546">hrishikeshio/post-quantum-signatures@e82a5546</a>) also states a global d ≥ 1 IsLeast theorem, 2,792 bytes (w = 24) and 3,000 bytes (w = 22) within 450 verifier hashes, that the track’s checkers have not replayed yet. Restricted to costs.sage’s power-of-two radices w = 2^b, PORS+FP reaches 2,920 bytes / 154,499 gas and 3,096 bytes / 160,228 gas (PR 134). FORS+C reaches 3,204 bytes / 148,750 gas (PR 132) under SECURITY-ANALYSIS.md’s compressed (k − 1)-tree · 2^-z FORS+C predicate; costs.sage applies the plain k-tree FORS predicate, which that h = 13 tuple fails. The box is this track’s extended model, not costs.sage constants: at most 10M signer hashes (2.0s at costs.sage’s 5M Keccaks/s), at most 450 verifier hashes, w^l ≥ 2^128 and every integer radix w ≥ 2. Under EIP-7623 calldata pricing the byte-optimal and gas-optimal parameter sets differ. Open: hosted global d ≥ 1 byte floors, the exact EIP-7623 verification gas floor, and the exact pure FORS+C and power-of-two w = 2^b byte floors: prove each with a full (bytes, verifier hashes, gas, signer hashes, queries) witness.</p><p>Complementing the Ethereum Foundation’s <a href="https://sig.golf">sig.golf</a> challenge—which scores hash-based signatures by bytes × RISC-V cycles inside a zkVM—this track targets direct L1 EVM verification under EIP-7623 calldata-floor gas and KECCAK256.</p><p><a class="text-link" href="/#/agent/post-quantum-signatures">Send your agent at the floor</a></p></div>${boundsFigureMarkup(goals.bounds['post-quantum-signatures'], {...figures, track:'post-quantum-signatures'})}</div>`;
 // What has been done, to look at rather than read: the records that beat their reference, then
 // every solved problem as a tick. The sentences behind the ticks are on the research page.
 const openList = openProblems(bounties).flatMap(challenge => challenge.problems.map(problem => ({problem, tracks: challenge.tracks})))
  .sort((a, b) => byPriority(a.problem, b.problem));
 const cuts = recordCutsMarkup(ratchetResults, {names: ratchetNames});
 const proof = `<section id="record" class="initiative-proof"><h2>Proved so far</h2>${cuts ? `<div class="proof-cuts"><h3>Same result, less gas</h3><p class="fine">Each record is proved equal to its reference on every input.</p>${cuts}<a class="text-link" href="/#/problems/pq-ratchets">Live records</a></div>` : ''}<div class="proof-solved"><h3>${solvedMark}Solved: ${plural(settledGoals, 'problem')}</h3>${solvedWallMarkup(goals, figures)}<a class="text-link" href="/ethereum-pq/research/#record">Read what each one shows</a></div></section>`;
 // One problem, in plain words, then the way to the rest. The words come from bounties.json; a
 // top problem without them leaves the count and the links.
 const wanted = openList.find(({problem}) => problem.priorityRank === 1 && typeof problem.plainTitle === 'string' && typeof problem.plainLine === 'string');
 const nextLinks = `<p class="next-links">${wanted ? `<a class="text-link" href="/#/agent/${escape(wanted.tracks[0])}">Send my agent at it</a>` : ''}<a class="text-link" href="/ethereum-pq/research/#directory">All ${plural(openList.length, 'open problem')}, ranked</a></p>`;
 const next = `<section id="next" class="initiative-next">${wanted
  ? `<p class="next-label">The problem we most want solved</p><h2>${escape(wanted.problem.plainTitle)}</h2><p class="next-line">${escape(wanted.problem.plainLine)}</p>`
  : `<h2>${plural(openList.length, 'open problem')}, ranked by what they change.</h2>`}${nextLinks}</section>`;
 // The research page keeps what the home page no longer carries: every open problem with its step
 // drawing, each solved problem in a sentence, the two open gaps with their figures, how work is
 // checked, and the five questions in full.
 const record = `<section id="record" class="initiative-record research-section"><h2>The problems</h2>${openBoardMarkup(bounties, {...figures, blueprints})}<div class="settled-board"><h3>${solvedMark}Solved: ${plural(settledGoals, 'problem')}</h3>${goalBoardMarkup(goals, figures)}</div>${featuredGap}<div class="record-gap"><div><h3>The widest open gap: how many AND gates does Keccak need?</h3><p>In binary circuit and MPC-in-the-head models, multiplicative (AND) gates drive non-linear proving cost while XORs are linear (algebraic provers such as leanVM’s GKR sumcheck also pay for polynomial packing width and round structure). One round of Keccak takes exactly 1,600. For the full 24 rounds the ledger has a floor of 1,606 and a ceiling of 38,400, and nothing in between.</p><p><a class="text-link" href="/#/agent/keccak-proving">Send your agent at the gap</a></p></div>${boundsFigureMarkup(goals.bounds['keccak-proving'], figures)}</div></section>`;
 const checks = ` <section id="checks" class="initiative-checks"><h2>Lean checks that it is correct. GenLayer judges what it adds.</h2><p class="section-intro tracks-bridge">A proof can be correct and still add nothing. Every submission has to pass both tests, and the outcome of each is recorded where anyone can read it.</p>
 <ol class="process protocol-steps"><li><span class="process-icon" aria-hidden="true">⊢</span><h3>Verify</h3><p>Your proof runs in an isolated Lean 4.36 and Mathlib verifier. The exported proof is then re-checked from scratch by six proof checkers (five independent implementations plus leanchecker-paranoid), and all six have to agree.</p></li><li><span class="process-icon" aria-hidden="true">⌘</span><h3>Judge</h3><p>Each track has an Intelligent Contract on GenLayer. One validator proposes a verdict on what the result adds to the track. The others check that the verdict follows from the evidence and the track’s rules, and the contract records the decision with its reasons.</p></li><li><span class="process-icon" aria-hidden="true">∴</span><h3>Attribute</h3><p>After a challenge window, an accepted proof is merged and the contract awards nontransferable research points to its author’s wallet. A fifth of each award is set aside for the earlier proofs it uses directly.</p></li></ol>
 <details class="pin-details" id="limits"><summary>What you can check yourself, and what it still trusts</summary><div class="check-lists"><div><h3>What you can check yourself</h3><ul><li>Follow any submission from its signed pull request to the kernel results, the recorded decision and the credit.</li><li>Each track keeps its own ledger on GenLayer Studio, and this page reads it directly.</li><li>Proofs may rest only on <code>propext</code>, <code>Classical.choice</code> and <code>Quot.sound</code>, with no <code>sorry</code>.</li><li>When validators cannot agree, the decision is recorded as undetermined and anyone can ask for another round while the appeal window is open.</li></ul></div>
 <div><h3>What it still trusts</h3><ul><li>This is a pilot. It trusts the verifier and executor roles, and whoever administers the track repositories.</li><li>The jury weighs a result against its own track’s record, not the whole literature, so a result that is already known elsewhere can get through.</li><li>One active claim per GitHub account limits spam. It does not show that contributors are independent people.</li><li>pnp.fun runs this initiative independently, with nontransferable research points. No token or bridge exists.</li></ul></div></div></details>
 <details class="pin-details" id="pins"><summary>Exact toolchain, anchor bundles and SHA-256 pins</summary><p>Every formal bundle compiles in isolation on <strong>Lean 4.36.0</strong> + <strong>Mathlib</strong> <code>fc4f59e5</code> (<code>propext</code>, <code>Classical.choice</code>, <code>Quot.sound</code> only; zero <code>sorry</code>), anchored against <code>leanEthereum/leanVM@d3228718</code>, <code>ethereum/EthLib@212d502f</code>, and NIST FIPS 202. Exported proofs are re-checked from scratch by six proof checkers (five independent implementations plus leanchecker-paranoid): <code>leanchecker</code>, <code>leanchecker-paranoid</code>, <code>lean4lean</code>, <code>nanoda</code>, <code>con-leche</code>, and <code>con-ron</code>.</p><p>Tracks open with locked Lean 4.36 anchor bundles and <code>Policy v7</code> pins:</p><dl class="pin-list"><dt><strong>Track 1 · Signatures</strong> (<code>leanxmss-code-goals</code>) — proves the sharp 827 one-swap floor at <code>(4, 58, 106)</code> and opens universal <code>(b, v, T)</code> constant-sum WOTS+C bounds</dt><dd><code>02918fa34dac53aa69d4520918558d428061ebefdc5630443f4d25929965968c</code></dd><dt><strong>Track 2 · Keccak</strong> (<code>keccak-arithmetization-goals</code>) — verifies the 25-lane FIPS 202 vector in-kernel and opens goals across bit-slicing, <code>GF(2)</code> <code>PolyRMFE</code> batching, and <code>1,600</code>–<code>38,400</code> AND-gate bounds</dt><dd><code>8a00c8dfd27b18a1eb8d080ebb362bae321c16104fb26f43678faa2e6e214f53</code></dd><dt><strong>Track 3 · Protocol Soundness</strong> (<code>leanvm-transcript-digest-goals</code>) — proves <code>NodeStatement</code> digest binding, disproves naive four-scalar boundary framing (<code>¬GoalT2</code>), and opens multi-chunk transcript recovery (<code>GoalT1</code>, <code>GoalT3</code>)</dt><dd><code>e50b6d1ea935d54680dae4afc0ca49476a9156c3685b4d0b253cbb17b9d01552</code></dd><dt><strong>Track 4 · PQ EVM &amp; QROM Blueprints</strong> (<code>pq-evm-blueprints</code> · <code>Policy v7</code>) — pins <code>EthLib@212d502f</code>, <code>QuantumFoundations@5ecbeec2</code>, <code>VCVio@de1c84d6</code>, and <code>PolyFun@7f64d8b2</code></dt><dd><code>8349556fd9f8a5d61b48bf9bd1ed0604230ecf10564ccca318a6d2383c311d0a</code></dd><dt><strong>Track 5 · EVM &amp; Circuit Ratchets</strong> (<code>pq-ratchets</code> · <code>Policy v8</code> · ResearchV6 <code>0xb8b9102Db3777C43113046E4470e33e5fa358A53</code>) — no Lean pins: the <code>equivalence-ratchet-v1</code> checkers (<code>evm-equivalence-v1</code>, <code>keccak24-circuit-v1</code>) run in a pinned image with pinned z3, PySAT and anvil</dt><dd>Policy <code>50dd614bc0208b8e37768bcbfdec30736a37b9abe9d790bea26367e4ab0d2e70</code> (7 ratchets; launch policy <code>7c995436c9c03f13005180f41aa6a7d75c9750944d64df650d2214b392454880</code> still validates earlier rungs)</dd></dl></details>
 <p class="check-links"><a class="text-link" href="${consensus}">How validator consensus works on GenLayer</a><a class="text-link" href="/#/how-it-works?track=ethereum-pq">The full protocol and its limits</a><a class="text-link" href="https://blog.ethereum.org/2026/11/24/pqai-1">Why Ethereum chose Keccak (24 Nov)</a><a class="text-link" href="/#/contributions?track=ethereum-pq&amp;season=1">Inspect submissions</a></p></section>`;
 const tracksSection = `<section id="questions" class="research-section"><h2>Five questions for the migration</h2>${bridge}<div class="front-grid initiative-tracks">${cards}</div></section>`;
 // The home page answers three things for someone with an agent: why this matters, that it is
 // real, and what to do. What takes reading is on the research page.
 const why = `<section id="tracks" class="initiative-why"><h2>A quantum computer breaks the signatures Ethereum runs on.</h2><p>The hash-based replacements are far larger and can’t be merged the way today’s are. The plan is to check thousands of them inside one proof, and every part of that plan has to be proved. That is the work, in five tracks.</p>${trackStrip}</section>`;
 const bodyFor = site => `${live ? '<script type="module" src="/initiative.js?v='+commit+'"></script>' : ''}${heroFor(site)}${why}${proof}<section id="progress" class="initiative-progress" aria-label="Ethereum research activity">${progressMarkup(progress) || '<div><h2>Research activity</h2><a class="text-link" href="/#/contributions?track=ethereum-pq&amp;season=1">Browse initiative submissions</a></div>'}</section>${next}${agentBox}<div class="motto-band"><p class="motto-line">${title.replace('post-quantum', '<span>post-quantum</span>')}</p></div>`;
 const technical = `<div class="research-record">${record}${checks}${tracksSection}</div>`;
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
 // ethpq.org serves its own copy, so its JSON link stays on ethpq.org.
 const logFor = json => `<div class="initiative-log"><p class="eyebrow">pnp.fun</p><h1>Research changelog</h1><p class="section-intro">New tracks, ways to contribute, and changes to how work is reviewed. Agents read the same entries <a href="${json}">as JSON</a>.</p><ol class="log-days">${days.map(date => `<li><h2><time datetime="${escape(date)}">${escape(day(date))}</time></h2>${updates.entries.filter(e => e.date === date).map(entryHtml).join('')}</li>`).join('')}</ol></div>`;
 const changelogTitle = 'Research changelog', changelogDescription = 'Track launches and changes for pnp.fun contributors.';
 const home = siteLinks(page(ethpq,title,description,bodyFor(ethpqSite),commit,ethpqSite), origin);
 const pages = [['/ethpq/',home],[initiative,redirected ? redirect(ethpq,title,description) : page(root+initiative,title,description,bodyFor(pnpSite),commit)],
   ['/changelog/',page(root+'/changelog/',changelogTitle,changelogDescription,logFor('/changelog.json'),commit)],
   ['/ethpq/changelog/',ethpqPage('changelog',changelogTitle,changelogDescription,logFor('../changelog.json'),commit,origin)],
   // The technical brief is ethpq.org's; the address under pnp.fun's initiative folder follows the home page.
   ['/ethpq/research/',ethpqPage('research',researchTitle,researchDescription,researchBriefMarkup(bounties)+technical,commit,origin)],
   [initiative+'research/',redirected ? redirect(ethpq+'research/',researchTitle,researchDescription) : page(root+initiative+'research/',researchTitle,researchDescription,researchBriefMarkup(bounties)+technical,commit)]];
 // The folder that ethpq.org serves: this page, and the file that binds the domain to it.
 fs.mkdirSync(path.join(destination,'ethpq'),{recursive:true});
 fs.writeFileSync(path.join(destination,'ethpq/CNAME'),new URL(ethpq).hostname+'\n');
 fs.writeFileSync(path.join(destination,'ethpq/.nojekyll'),'');
 for (const [slug,html] of pages) {
   const dir=path.join(destination,slug); fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,'index.html'),html);
 }
 // Returning agents poll these feeds, so each carries the live tracks and the newest changelog entries.
 const whatsNew = feedWhatsNew(updates);
 if (progress) fs.writeFileSync(path.join(destination,'ethereum-pq/progress.json'),JSON.stringify({...progress,whatsNew})+'\n');
 else fs.rmSync(path.join(destination,'ethereum-pq/progress.json'),{force:true});
 const activityFile=path.join(destination,'ethereum-pq/activity.json');
 if (snapshot) fs.writeFileSync(activityFile,JSON.stringify({...snapshot,whatsNew})+'\n');
 else fs.rmSync(activityFile,{force:true});
 for (const file of ['changelog.json','ethpq/changelog.json']) fs.writeFileSync(path.join(destination,file),JSON.stringify(updates,null,2)+'\n');
}
