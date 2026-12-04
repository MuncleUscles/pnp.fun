import fs from 'node:fs/promises';
import {setTimeout as wait} from 'node:timers/promises';
import {captureNative} from '../forecasting/native.mjs';
import {buildFinalArchive,finalQuestions} from '../forecasting/final-round.mjs';
import {resolveCheckpoint} from '../forecasting/core.mjs';
import {clientFor} from '../github/runtime.mjs';
import {withStudioBatchPacing} from '../github/batch-studio-client.mjs';

const api = 'https://pnp-forecast-desk.freshalbum5.chatgpt.site';
async function request(path, method = 'GET') {
  const response = await fetch(api + path,{method,signal:AbortSignal.timeout(120000)});
  if (!response.ok) throw Error(path + ' returned HTTP ' + response.status);
  return response.json();
}
const [mode,track,dir='.'] = process.argv.slice(2);
const start = Date.parse(finalQuestions[0].checkpointAt), end = Date.parse(finalQuestions[0].resolutionDeadline);
if (mode === 'capture' || mode === 'rehearse') {
  const q = finalQuestions.find(question => question.source.problem === track);
  if (!q) throw Error('Unknown final-round track');
  const client = withStudioBatchPacing(clientFor());
  if (mode === 'rehearse') {
    const evidence = await captureNative(q.source,{client});
    console.log(track, evidence.records.length, 'records at revision', evidence.after.state_revision);
  } else {
    if (start - Date.now() > 2 * 3600000) throw Error('Too early to capture the final round');
    await wait(Math.max(0,start-Date.now()));
    for (;;) {
      let evidence;
      try {
        if (Date.now() < end) evidence = await captureNative(q.source,{client});
      } catch (error) { console.error(track, error.message); }
      if (!evidence || Date.parse(evidence.completedAt) > end) {
        try {
          const registry = await request('/api/questions');
          evidence = registry.questions.find(item => item.id === q.id)?.resolution?.evidence;
        } catch (error) { console.error(error.message); }
      }
      if (evidence) {
        resolveCheckpoint(q,evidence);
        await fs.mkdir(dir,{recursive:true});
        await fs.writeFile(dir + '/' + q.id + '.json',JSON.stringify(evidence));
        break;
      }
      if (Date.now() >= end) throw Error('No valid in-window capture for ' + track);
      await wait(30000);
    }
  }
} else if (mode === 'checkpoint') {
  if (start-Date.now()>2*3600000) throw Error('Too early for checkpoint');
  await wait(Math.max(0,start-Date.now()));
  while (Date.now()<end) {
    try {
      const result = await request('/api/checkpoint','POST');
      if (finalQuestions.every(q => result.resolutions.some(r => r.questionId === q.id && r.status === 'resolved'))) break;
    } catch (error) { console.error(error.message); }
    await wait(180000);
  }
} else if (mode === 'archive') {
  if (Date.now()<start) throw Error('Scoring window has not opened');
  const live = await request('/api/questions'), records = [], captures = {};
  let cursor = 0;
  do {
    const page = await request('/api/audit?after=' + cursor);
    if (page.nextCursor !== null && !(Number.isSafeInteger(page.nextCursor) && page.nextCursor > cursor)) throw Error('Invalid audit cursor');
    records.push(...page.records);
    cursor = page.nextCursor;
  } while (cursor !== null);
  for (const q of finalQuestions) {
    captures[q.id] = JSON.parse(await fs.readFile(dir + '/' + q.id + '.json','utf8'));
  }
  const archive = await buildFinalArchive(live,records,captures);
  await fs.writeFile(dir + '/forecast-audit.json',JSON.stringify(archive)+'\n');
  console.log(archive.records.length,'signed forecasts,',archive.ranks.length,'ranked identities');
} else throw Error('Expected rehearse, capture, checkpoint or archive');
