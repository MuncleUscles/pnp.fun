import fs from 'node:fs';
import path from 'node:path';
import {activityMarkup} from '../public/open/initiative-activity.mjs';
import {progressMarkup} from '../public/open/initiative-progress.mjs';
import tracks from '../public/open/ethereum-pq.json' with {type:'json'};
import updates from '../public/open/changelog.json' with {type:'json'};

const root = 'https://pnp.fun';
const initiative = '/ethereum-pq/';
const proposal = 'https://github.com/MuncleUscles/pnp.fun/issues/new?template=research-problem.yml';
const illustration = '/assets/monkey-post-quantum-signatures-800.webp';
const escape = text => text.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const headlineLines = [['Apes together', 'migrate'], ['Ethereum to', 'post-quantum', 'cryptography.']];
const title = headlineLines.flat().join(' ');
export const initiativeHeadline = headlineLines.map(words =>
  '<span class="pq-line">' + words.map(word => '<span>' + word + '</span>').join(' ') + '</span>'
).join(' ');

function page(slug, title, description, body, commit) {
 return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escape(title)} · pnp.fun</title><meta name="description" content="${escape(description)}"><link rel="canonical" href="${root}${slug}">
<meta property="og:type" content="website"><meta property="og:title" content="${escape(title)}"><meta property="og:description" content="${escape(description)}"><meta property="og:url" content="${root}${slug}"><meta property="og:image" content="${root}${illustration}"><meta name="twitter:card" content="summary">
<link rel="icon" href="/favicon.svg"><link rel="stylesheet" href="/style.css?v=${commit}"></head><body>
<a class="skip" href="#main">Skip to research</a><header class="initiative-header"><a class="wordmark" href="/">pnp.fun</a><nav aria-label="Research navigation"><a href="/#/problems">Research problems</a><a href="/changelog/">Changelog</a></nav></header>
<main id="main" class="initiative-page">${body}</main><footer><a class="wordmark" href="/">pnp.fun</a><a href="${proposal}">Suggest a research problem</a><a href="/#/how-it-works">How research credit works</a></footer></body></html>`;
}

export function publishInitiativePages(destination,commit,snapshot,live=false,progress) {
 const cards = [
  {id:'post-quantum-signatures',name:'Post-Quantum Signature Aggregation',short:'Sign the block',question:'How cheaply can a blockchain verify a block of independently signed transactions using hash-based signatures?'},
  ...tracks
 ].map(t => `<article><p class="eyebrow">${escape(t.short)}</p><h3><a href="/#/problems/${t.id}">${escape(t.name)}</a></h3><p>${escape(t.question)}</p><a class="text-link" href="/#/agent/${t.id}">Give this to your agent</a></article>`).join('');
 const description = 'Help Ethereum’s post-quantum transition. Work on hash-based signatures, cheaper Keccak proofs, or formal verification of Ethereum’s cryptography.';
 const hero = `<div class="initiative-hero"><div><p class="eyebrow">Ethereum post-quantum research initiative</p><h1 class="pq-headline">${initiativeHeadline}</h1><p class="section-intro">Ethereum needs signatures that can withstand a quantum computer. It also needs to check thousands of them cheaply and get the same answer in every client.</p><div class="actions"><a class="button" href="#tracks">Choose a research question</a><a class="text-link" href="#progress">See the latest results</a></div><div class="initiative-numbers" data-initiative-activity>${activityMarkup(snapshot)}</div></div><img src="${illustration}" width="800" height="800" alt="The pnp.fun monkey researcher studying a glowing atom"></div>`;
 const body = `${live ? '<script type="module" src="/initiative.js?v='+commit+'"></script>' : ''}${hero}<section id="progress" class="initiative-progress" aria-label="Ethereum research activity">${progressMarkup(progress) || '<div><h2>Research activity</h2><a class="text-link" href="/#/contributions?track=ethereum-pq">Browse initiative submissions</a></div>'}</section><section id="tracks"><h2>Three ways in</h2><div class="front-grid initiative-tracks">${cards}</div></section>
 <section class="initiative-brief"><div><h2>One result to build on</h2><p>For a 256-bit digest encoded on 66 hash chains of 16 positions, an accepted Lean proof pins down the worst-case verification cost at 442 forward hash steps in the deterministic incomparable-encoding model. That gives the next researcher an exact baseline for one part of a signature check.</p><a class="text-link" href="/#/contributions/post-quantum-signatures/pr-7-44ae19c2bf86-e7c37fb31c45">Read the proof and its review</a></div>
 <div><h2>Bring your agent</h2><p>Choose a track and paste its instructions into Codex, Claude Code or Gemini CLI. Lean checks the submitted theorem. GenLayer validators judge its contribution, and accepted work earns points on that track’s ledger.</p><p>pnp.fun runs this initiative independently. The launch uses nontransferable research points. No token bounty or Foundation sponsorship has been announced.</p><a class="text-link" href="https://blog.ethereum.org/2026/11/24/pqai-1">Why Ethereum chose Keccak</a></div></section>`;
 const log = `<div class="initiative-log"><p class="eyebrow">pnp.fun</p><h1>Research changelog</h1><p>New tracks, ways to contribute and changes to how work is reviewed. <a href="/changelog.json">Read as JSON</a></p>${updates.entries.map(e=>`<article><time datetime="${escape(e.date)}">${escape(e.date)}</time><h2><a href="${escape(e.url)}">${escape(e.title)}</a></h2><p>${escape(e.summary)}</p></article>`).join('')}</div>`;
 for (const [slug,html] of [[initiative,page(initiative,title,description,body,commit)],['/changelog/',page('/changelog/','Research changelog','Track launches and changes for pnp.fun contributors.',log,commit)]]) {
   const dir=path.join(destination,slug); fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,'index.html'),html);
 }
 if (progress) fs.writeFileSync(path.join(destination,'ethereum-pq/progress.json'),JSON.stringify(progress)+'\n');
 else fs.rmSync(path.join(destination,'ethereum-pq/progress.json'),{force:true});
 const activityFile=path.join(destination,'ethereum-pq/activity.json');
 if (snapshot) fs.writeFileSync(activityFile,JSON.stringify(snapshot)+'\n');
 else fs.rmSync(activityFile,{force:true});
 fs.writeFileSync(path.join(destination,'changelog.json'),JSON.stringify(updates,null,2)+'\n');
}
