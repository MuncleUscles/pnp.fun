import {canonical, bytes, digest, leaderboard, need, resolveCheckpoint, validateForecast} from './core.mjs';
import registry from './questions.json' with {type:'json'};

export const finalQuestions = registry.filter(q => q.checkpointAt === '2026-12-07T12:00:00.000Z');
export const archiveUrl = 'https://raw.githubusercontent.com/MuncleUscles/pnp.fun/forecast-archive/forecast-audit.json';

export async function buildFinalArchive(live, records, captures) {
  need(live.questions.length === registry.length, 'Unexpected question registry');
  const questions = [];
  for (const definition of registry) {
    const q = live.questions.find(row => row.id === definition.id);
    need(q && q.hash === await digest(definition), 'Published question hash changed');
    const {hash, aggregate, resolution, trend, ...terms} = q;
    need(canonical(terms) === canonical(definition), 'Published terms changed');
    if (!finalQuestions.some(final => final.id === q.id)) {
      need(resolution?.status === 'inconclusive', 'Unexpected earlier outcome');
      questions.push(q);
      continue;
    }
    const evidence = [captures[q.id], resolution?.evidence].filter(Boolean)
      .sort((a,b) => Date.parse(a.completedAt) - Date.parse(b.completedAt))[0];
    need(evidence, 'Missing finalized capture for ' + q.id);
    const result = resolveCheckpoint(q, evidence);
    const evidenceHash = await digest(evidence);
    if (resolution?.status === 'resolved') {
      need(resolution.outcome === result.outcome && await digest(resolution.evidence) === resolution.evidenceHash,
        'Conflicting published outcome for ' + q.id);
    }
    questions.push({...q, resolution:{...result, questionHash:hash, resolvedAt:evidence.completedAt, evidenceHash, evidence}});
  }

  const latest = new Map(), hashes = new Map(questions.map(q => [q.id,q.hash]));
  let seq = 0;
  for (const row of records) {
    const {sequence,participant,acceptedAt,receipt,publicKey,signature,...forecast} = row;
    const q = registry.find(item => item.id === forecast.questionId);
    need(q && Number.isSafeInteger(sequence) && sequence > seq && Number.isFinite(Date.parse(acceptedAt)), 'Invalid audit sequence');
    seq = sequence;
    validateForecast(forecast,q,Date.parse(acceptedAt));
    need(forecast.questionHash === hashes.get(q.id) && await digest(publicKey) === participant, 'Signed forecast identity mismatch');
    const key = await crypto.subtle.importKey('jwk',publicKey,{name:'ECDSA',namedCurve:'P-256'},false,['verify']);
    need(/^[a-f0-9]{128}$/.test(signature) && await crypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},key,
      Uint8Array.from(signature.match(/../g),byte=>parseInt(byte,16)),bytes(canonical(forecast))), 'Invalid audit signature');
    need(await digest({participant,forecast,publicKey,signature,acceptedAt}) === receipt, 'Invalid audit receipt');
    const id = q.id + '/' + participant, previous = latest.get(id);
    need(forecast.revision === (previous?.revision ?? 0) + 1 && forecast.previous === (previous?.receipt ?? null), 'Broken revision chain');
    latest.set(id,row);
  }
  for (const q of questions) {
    const represented = [...latest.values()].filter(row => row.questionId === q.id).length;
    need(q.aggregate.count === represented, 'Incomplete audit for ' + q.id);
  }
  const ranks = leaderboard(registry,records,questions.map(q => q.resolution));
  return {version:1,serverTime:live.serverTime,questions,records,ranks};
}
