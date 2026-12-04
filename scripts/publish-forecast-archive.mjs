import {execFileSync} from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {buildFinalArchive, finalQuestions} from '../forecasting/final-round.mjs';
import {canonical} from '../forecasting/core.mjs';

const escape = text => String(text).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const ape = id => 'Ape ' + escape(id.slice(0,8));
const status = result => result.status === 'resolved' ? (result.outcome === 1 ? 'Yes' : 'No') : 'Inconclusive';

export async function publishForecastArchive(siteDir, json) {
  const file = JSON.parse(json);
  const verified = await buildFinalArchive(file, file.records, {});
  if (canonical(file) !== canonical(verified)) throw Error('Published archive does not reproduce from its evidence and signed calls');
  const sections = file.questions.map(q => {
    const r = q.resolution, calls = file.records.filter(row => row.questionId === q.id);
    const rows = calls.map(row => {
      const reason = row.reason ? '<p>' + escape(row.reason) + '</p>' : '';
      return '<li><strong>' + ape(row.participant) + ' · ' + row.probability + '%</strong> · Revision ' + row.revision +
        ' · <time>' + escape(row.acceptedAt) + '</time>' + reason + '</li>';
    }).join('');
    return '<section><h2>' + escape(q.text) + '</h2><p><strong>' + status(r) + '</strong> · ' +
      (r.status === 'resolved' ? 'Finalized ledger value ' + escape(r.value) : escape(r.reason)) +
      '</p><details><summary>Question and signed calls (' + calls.length + ')</summary><p>' + escape(q.criteria) +
      '</p><ol>' + rows + '</ol></details></section>';
  }).join('\n');
  const ranks = file.ranks.map((row,i) => '<tr><td>' + (i+1) + '</td><th scope="row">' + ape(row.participant) +
    '</th><td>' + row.resolved + '</td><td>' + row.brier.toFixed(3) + '</td></tr>').join('');
  const standings = ranks ? '<table><thead><tr><th>Rank</th><th>Forecaster</th><th>Scored questions</th><th>Brier loss</th></tr></thead><tbody>' +
    ranks + '</tbody></table>' : '<p>No forecaster met the participation threshold.</p>';
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Forecast archive · pnp.fun</title><link rel="icon" href="../favicon.svg"><link rel="stylesheet" href="../style.css">
<style>main{max-width:60rem;margin:auto;padding:2rem clamp(1rem,5vw,4rem)}h1{font-size:clamp(2.6rem,8vw,5rem)}h2{font-size:clamp(1.5rem,4vw,2.4rem)}section{padding:1.5rem 0;border-top:1px solid var(--rule)}li{margin:.65rem 0;overflow-wrap:anywhere}table{width:100%;min-width:0}th,td{text-align:left;padding:.4rem}summary{cursor:pointer}</style></head>
<body><main><a href="../">pnp.fun</a><h1>Forecast archive</h1>
<p>Four research milestones, ${file.records.length} signed calls and revisions. Forecasting closed on December 6, 2026.</p>
<p><a href="forecast-audit.json" download>Download the signed calls, scoring rules and ledger evidence</a></p>
<section><h2>Final standings</h2><p>Lower Brier loss means more accurate forecasts. A call qualified if it covered at least half the question’s open window.</p>${standings}</section>
${sections}</main></body></html>\n`;
  const dir = path.join(siteDir,'forecasts');
  await fs.mkdir(dir,{recursive:true});
  await fs.writeFile(path.join(dir,'index.html'),html);
  await fs.writeFile(path.join(dir,'forecast-audit.json'),json);
  // A hash is never sent to Pages. Redirect old bookmarks before the live app boots.
  const entry = path.join(siteDir,'index.html');
  const old = await fs.readFile(entry,'utf8');
  if (!old.includes('<html lang="en">') || !old.includes('<head>')) throw Error('Unknown site entry point');
  const next = old.replace('<html lang="en">','<html lang="en" data-static-forecasts>')
    .replace('<head>', `<head><script>if(location.hash==='#/forecasts')location.replace('./forecasts/')</script>`)
    .replace(/<p id="forecaster-scoreboard-link"[^]*?<\/p>/, '')
    .replace(/<section id="forecasts-view"[^]*?<\/section>/, '');
  await fs.writeFile(entry,next);
  await fs.rm(path.join(siteDir,'forecasts-config.json'),{force:true});
}

async function fromPublishedBranch(siteDir) {
  if (Date.now() < Date.parse(finalQuestions[0].checkpointAt)) return;
  const repo = 'https://github.com/MuncleUscles/pnp.fun.git', ref = 'refs/heads/forecast-archive';
  let line;
  try {line = execFileSync('git',['ls-remote','--exit-code',repo,ref],{encoding:'utf8'}).trim();}
  catch (error) {if (error.status === 2) return; throw error;}
  const [sha, name] = line.split(/\s+/);
  if (name !== ref || !/^[a-f0-9]{40}$/.test(sha)) throw Error('Invalid archive ref');
  const response = await fetch('https://raw.githubusercontent.com/MuncleUscles/pnp.fun/'+sha+'/forecast-audit.json',
    {signal:AbortSignal.timeout(60000)});
  if (!response.ok) throw Error('Final archive returned HTTP '+response.status);
  await publishForecastArchive(siteDir,await response.text());
  console.log('Published static forecast archive from '+sha);
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  await fromPublishedBranch(process.argv[2]);
}
