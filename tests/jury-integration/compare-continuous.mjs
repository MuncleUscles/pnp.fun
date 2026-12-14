// Offline comparison of two complete disposable runs. The measured interval
// ends after settlement. Replay, receipt audit and shutdown must still pass.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {pathToFileURL} from 'node:url';
import {isDeepStrictEqual} from 'node:util';
import {MERIT_BAND_CURVE} from '../../src/open-policy-v7.mjs';
import {verifyFinalizedOutcome} from '../../src/studio.mjs';

const ids=['s1','s2','s3','s4','s5','s6'];
const fields=['novelty','reusability','significance'];
const time=e=>Date.parse(e.at);
const digest=/^[a-f0-9]{64}$/;
const distinct=values=>assert.equal(new Set(values).size,values.length);

function transactions(events,start,complete,replay,verified){
  const {ledger,juries}=start,continuous=juries.length>0;
  const select=name=>events.filter(e=>e.event===name);
  const before=(a,b)=>events.indexOf(a)<events.indexOf(b);
  const sent=select('sent'),setup=select('finalized'),audit=select('audited');
  assert.equal(sent.length,events.at(-1).transactions);
  assert.equal(sent.length,setup.length+audit.length);
  assert.equal(audit.length,verified.operations);
  const hashes=sent.map(s=>s.hash.toLowerCase());
  distinct(hashes);
  for(const hash of hashes)assert.match(hash,/^0x(?!0{64}$)[a-f0-9]{64}$/);
  const deployed=select('deployed');
  assert.deepEqual(deployed.map(d=>d.name).sort(),continuous?['jury','jury','ledger']:['serial']);
  assert.equal(deployed.find(d=>d.name!=='jury').address,ledger);
  assert.deepEqual(deployed.filter(d=>d.name==='jury').map(d=>d.address).sort(),[...juries].sort());
  assert.deepEqual(sent.filter(s=>s.role==='upgrader').map(s=>s.label),continuous?
    ['deploy-ledger','deploy-jury','deploy-jury','configure_juries','set_jury_intake','set_jury_intake']:['deploy-serial']);
  if(continuous)assert.ok(sent.at(-1).role==='upgrader'&&before(verified,sent.at(-1)),'Missing post-audit shutdown');
  const pending=new Map(sent.map(s=>[s.hash.toLowerCase(),s]));
  const signers=new Map();
  for(const e of [...setup,...audit]){
    const r=e.receipt,s=pending.get(r.hash.toLowerCase());
    assert.ok(s&&before(s,e),'Unmatched or duplicate receipt');
    pending.delete(s.hash.toLowerCase());
    assert.equal(r.form,'short-v1');
    // The runner verified full calldata and validators before emitting audited.
    // Recheck the consensus and execution fields preserved by shortReceipt.
    verifyFinalizedOutcome({...r,consensus_data:{leader_receipt:{execution_result:r.execution_result}}});
    const sender=r.from_address.toLowerCase();
    assert.match(sender,/^0x(?!0{40}$)[a-f0-9]{40}$/);
    if(!signers.has(s.role))signers.set(s.role,sender);
    assert.equal(signers.get(s.role),sender);
    if(e.event==='finalized'){
      assert.equal(s.role,'upgrader');
      assert.equal(s.label,e.label);
      if(s.label.startsWith('deploy-')){
        const d=deployed.find(d=>d.hash===s.hash);
        assert.ok(d&&s.label==='deploy-'+d.name&&before(e,d)&&before(d,start));
      }else assert.equal(r.to_address.toLowerCase(),ledger);
      if(s!==sent.at(-1))assert.ok(before(e,start));
      continue;
    }
    assert.ok(before(start,s)&&before(s,complete)&&before(replay,e)&&before(e,verified));
    assert.equal(e.method,s.label);
    assert.deepEqual(e.ids,s.id.split(','));
    assert.equal(s.role,['register','register_and_assign'].includes(e.method)?'verifier':'executor');
    const target=r.to_address.toLowerCase();
    assert.ok(e.method==='judge'?juries.includes(target):target===ledger);
    assert.ok(e.ids.length===1||(e.method==='register_and_assign'&&e.ids.length===2));
  }
  assert.equal(pending.size,0);
  distinct([...signers.values()]);
  const stages=continuous?['register_and_assign','judge','accept_batch']:['register','adjudicate'];
  const coverage=stages.map(method=>audit.filter(e=>e.method===method));
  assert.deepEqual(coverage[0].flatMap(e=>e.ids),ids);
  for(const calls of coverage.slice(1))assert.deepEqual(calls.flatMap(e=>e.ids).sort(),ids);
  assert.equal(audit.length,coverage.flat().length+ids.length);
  const firstWrite=sent.find(s=>s.role!=='upgrader');
  for(const row of verified.reports){
    const terminal=audit.find(e=>e.receipt.hash.toLowerCase()===row.terminalTx.toLowerCase());
    assert.ok(terminal,'Missing terminal receipt');
    assert.deepEqual(terminal.ids,[row.id]);
    assert.equal(terminal.method,row.status==='credited'?'confirm_merge':'finalize');
    const sentForClaim=sent.filter(s=>s.id?.split(',').includes(row.id));
    assert.deepEqual(sentForClaim.map(s=>s.label),[...stages,terminal.method]);
    assert.equal(sentForClaim.at(-1).hash.toLowerCase(),row.terminalTx.toLowerCase());
    const end=Date.parse(row.completedAt);
    assert.ok(time(sentForClaim.at(-1))<=end&&end<=time(complete));
    assert.ok(end-time(firstWrite)<=complete.elapsedMs,'Timed interval excludes settlement');
  }
  return hashes;
}

function sample(events,trial){
  const continuous=trial==='continuous',first=events[0],last=events.at(-1);
  assert.equal(first.event,'isolated');
  assert.equal(last.event,'finished','Incomplete disposable trial');
  assert.equal(first.trial,trial);
  assert.equal(last.trial,trial);
  assert.ok(events.every((e,i)=>Number.isFinite(time(e))&&(!i||time(e)>=time(events[i-1]))));
  const milestones=events.filter(e=>!['faucet','sent','finalized','deployed','audited','http','rate-wait'].includes(e.event));
  assert.deepEqual(milestones.map(e=>e.event),['isolated','arm-start',trial+'-complete',trial+'-replay','verified','finished']);
  const [,start,complete,replay,verified]=milestones;
  const {ledger,juries,proofs}=start;
  assert.ok(Array.isArray(juries)&&juries.length===(continuous?2:0));
  for(const a of [ledger,...juries])assert.match(a,/^0x(?!0{40}$)[a-f0-9]{40}$/);
  distinct([ledger,...juries]);
  assert.ok(Array.isArray(proofs)&&proofs.length===6);
  distinct(proofs);
  for(const value of proofs)assert.match(value,digest);
  for(const key of ['serial','ledger','jury'])assert.match(first.hashes[key],digest);
  for(const key of ['elapsedMs','decisions','reports','bands','counts'])assert.deepEqual(verified[key],complete[key]);
  const {elapsedMs,decisions,reports,bands,credits,rejections,points,operations}=verified;
  assert.ok(Number.isSafeInteger(elapsedMs)&&elapsedMs>0&&elapsedMs<=time(complete)-time(start));
  assert.deepEqual(reports.map(r=>r.id),ids);
  for(const array of [decisions,bands])assert.ok(Array.isArray(array)&&array.length===ids.length);
  const rows=reports.map((r,i)=>{
    assert.ok(['credited','rejected'].includes(r.status));
    assert.equal(decisions[i],r.status==='credited');
    assert.deepEqual(Object.keys(bands[i]).sort(),fields);
    const band={};
    for(const key of fields){
      const value=bands[i][key];
      assert.ok([0,1,2,3,'0','1','2','3'].includes(value)&&(!decisions[i]||Number(value)>0));
      band[key]=Number(value);
    }
    // All six formal fixtures have no dependencies, milestones or holdbacks.
    const score=Object.values(band).reduce((a,b)=>a+b);
    assert.equal(r.points,decisions[i]?String(MERIT_BAND_CURVE[score]):'0');
    return {verdict:r.status,bands:band,points:r.points};
  });
  assert.equal(credits,decisions.filter(Boolean).length);
  assert.equal(rejections,6-credits);
  assert.equal(points,String(rows.reduce((sum,r)=>sum+BigInt(r.points),0n)));
  if(continuous){
    const closed={credited:credits,rejected:rejections,expired:0},zero={credited:0,rejected:0,expired:0};
    for(const [event,fresh] of [[complete,true],[replay,false]]){
      assert.deepEqual(event.counts.closed,closed);
      assert.deepEqual(event.counts.finishedThisRun,fresh?closed:zero);
      assert.deepEqual(event.counts.recoveredThisRun,zero);
      assert.equal(event.counts.newDecisions,fresh?6:0);
    }
  }else assert.equal(replay.completed,6);
  const hashes=transactions(events,start,complete,replay,verified);
  return {proofs,rows,hashes,code:first.hashes,summary:{ledger,juries,elapsedMs,settlements:6,credits,rejections,points,
    sampleDecisionsPerHour:6*3600000/elapsedMs,operations,ratePauses:events.filter(e=>e.event==='rate-wait').length}};
}

export function compareContinuous(controlEvents,continuousEvents){
  const a=sample(controlEvents,'control'),b=sample(continuousEvents,'continuous');
  assert.deepEqual(a.proofs,b.proofs,'Different ordered proof digests');
  assert.deepEqual(a.code,b.code,'Different trial builds');
  distinct([a.summary.ledger,b.summary.ledger,...b.summary.juries]);
  distinct([...a.hashes,...b.hashes]);
  const paired=ids.map((id,i)=>({id,proof:a.proofs[i],control:a.rows[i],continuous:b.rows[i]}));
  const changes=key=>paired.filter(p=>!isDeepStrictEqual(p.control[key],p.continuous[key])).map(p=>p.id);
  return {control:a.summary,continuous:b.summary,controlOverContinuousTime:a.summary.elapsedMs/b.summary.elapsedMs,
    differences:{verdicts:changes('verdict'),bands:changes('bands'),points:changes('points')},paired};
}

export function parseEvents(text){
  // The runner flushes exactly one newline-terminated JSON object per event.
  assert.ok(text.endsWith('\n'),'Truncated event log');
  return text.slice(0,-1).split('\n').map(line=>JSON.parse(line));
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  assert.equal(process.argv.length,4,'Pass control/events.jsonl and continuous/events.jsonl');
  const logs=process.argv.slice(2).map(file=>parseEvents(fs.readFileSync(file,'utf8')));
  console.log(JSON.stringify(compareContinuous(...logs),null,2));
}
