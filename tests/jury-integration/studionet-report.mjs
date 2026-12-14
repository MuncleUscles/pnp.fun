// Summarize the public scratch run. Only count decisions after all receipt
// checks and both post-run readbacks succeeded. Intervals describe transaction
// waits, never simultaneous validator execution or a sustainable credits/hour.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {pathToFileURL} from 'node:url';

const distinct=(items,n)=>assert.equal(new Set(items).size,n);
const time=e=>Date.parse(e.at);
export function report(events){
  const first=events[0],last=events.at(-1);
  assert.equal(first.event,'disposable');
  assert.equal(last.event,'comparison','Incomplete Studionet run');
  assert.ok(events.every((e,i)=>e.event!=='failure'&&Number.isFinite(time(e))&&(!i||time(e)>=time(events[i-1]))));
  const select=type=>events.filter(e=>e.event===type);
  const deployed=select('deployed');
  const expected=['jury','jury','jury','jury','ledger',...(first.fast?[]:['pool']),'serial'];
  assert.deepEqual(deployed.map(e=>e.name).sort(),expected);
  distinct(deployed.map(e=>e.address),expected.length);
  const all=select('sent');
  const accepted=select('accepted');
  const results=select('finalized');
  assert.equal(results.length,all.length);
  assert.equal(all.length,last.transactions);
  distinct(all.map(e=>e.hash),all.length);
  distinct(results.map(e=>e.receipt.hash),all.length);
  distinct(accepted.map(e=>e.hash),accepted.length);
  assert.ok(accepted.every(e=>all.some(a=>a.hash===e.hash&&a.label===e.label)));
  const probes=select('verified-rollback');
  assert.equal(probes.length,first.fast?1:0);
  const probe=probes[0];
  if(probe){
    assert.ok(probe.records===0 && probe.pending===0 && probe.assignments===0);
    assert.ok(time(probe)<time(select('start')[0]));
    assert.ok(all.some(e=>e.hash===probe.hash && e.label==='register_and_assign' && e.role==='verifier'));
  }
  const calls=all.map(e=>{
    const f=results.find(v=>v.receipt.hash===e.hash);
    assert.ok(f&&f.label===e.label&&time(f)>=time(e));
    const r=f.receipt;
    assert.equal(r.statusName??r.status_name,'FINALIZED');
    assert.equal(r.result_name??r.resultName,'MAJORITY_AGREE');
    const rollback=probe?.hash===r.hash;
    if(rollback)assert.ok(time(f)<=time(probe));
    assert.equal(r.txExecutionResultName,rollback?'FINISHED_WITH_ERROR':'FINISHED_WITH_RETURN');
    assert.equal(r.execution_result,rollback?'ERROR':'SUCCESS');
    assert.equal(r.leader_only,false);
    const observed=accepted.find(a=>a.hash===e.hash);
    if(observed)assert.ok(!rollback&&time(observed)>=time(e)&&time(observed)<=time(f));
    return {...e,sent:time(e),end:time(f),to:r.to_address.toLowerCase(),created:Date.parse(r.created_at),
      accepted:observed?time(observed):null,voted:Number(r.last_vote_timestamp)*1000};
  });
  assert.equal(calls.filter(c=>c.label.startsWith('deploy-')).length,expected.length);
  assert.deepEqual(calls.filter(c=>!c.label.startsWith('deploy-')&&c.role==='upgrader').map(c=>c.label),
    ['configure_juries','set_jury_intake','set_jury_intake']);
  for(const d of deployed) assert.ok(calls.some(c=>c.label==='deploy-'+d.name&&c.to===d.address&&c.hash===d.hash));
  assert.equal(select('measured').length,2);
  assert.equal(select('start').length,2);
  const stats={variant:first.fast?'single-ledger':'reservation-pool',math:first.math===true,sizes:first.sizes,hashes:first.hashes,
    rollback:probe?.hash,ratePauses:select('rate-wait').length};
  for(const name of ['serial','stream']){
    const serial=name==='serial',label=serial?'adjudicate':'judge';
    const start=select('start').find(e=>e.name===name),stop=select('measured').find(e=>e.name===name);
    assert.equal(start.ledger,deployed.find(e=>e.name===(serial?'serial':'ledger')).address);
    assert.equal(stop.ledger,start.ledger);
    assert.equal(stop.elapsedMs,last[name+'Ms']);
    assert.ok(stop.elapsedMs>0&&time(stop)>=time(start)+stop.elapsedMs-100);
    assert.equal(stop.decisions.length,4);
    assert.ok(stop.decisions.every(value=>typeof value==='boolean'));
    if(stop.bands||first.math){
      assert.equal(stop.bands.length,4);
      for(const [i,b] of stop.bands.entries()){
        assert.deepEqual(Object.keys(b).sort(),['novelty','reusability','significance']);
        for(const n of Object.values(b))assert.ok([0,1,2,3,'0','1','2','3'].includes(n)&&(!stop.decisions[i]||Number(n)>0));
      }
    }
    const interval=c=>c.sent>=time(start)&&c.end<=time(stop);
    const ops=calls.filter(interval);
    const votes=ops.filter(c=>c.label===label);
    if(serial)assert.deepEqual(ops.map(c=>c.label),[...Array(4).fill('register'),...Array(4).fill('adjudicate')]);
    else if(first.fast)assert.deepEqual(ops.map(c=>c.label),['register_and_assign',...Array(4).fill('judge'),'accept_batch']);
    else {
      for(const op of ['register_jury_pair','reserve_pair','assign_pair'])assert.equal(ops.filter(c=>c.label===op).length,2);
      const n=ops.filter(c=>c.label==='accept_pair').length*2+ops.filter(c=>c.label==='accept_jury').length;
      assert.equal(n,4);
      assert.equal(ops.length,10+ops.filter(c=>['accept_pair','accept_jury'].includes(c.label)).length);
    }
    const targets=deployed.filter(d=>d.name===(serial?'serial':'jury')).map(d=>d.address);
    assert.deepEqual(votes.map(c=>c.id).sort(),['s1','s2','s3','s4']);
    assert.ok(votes.every(v=>targets.includes(v.to)));
    distinct(votes.map(c=>c.to),targets.length);
    const pendingPeak=Math.max(...votes.map(v=>votes.filter(c=>c.sent<=v.sent&&v.sent<c.end).length));
    let pendingThroughVotePeak=null;
    // Ignore sub-second differences when timestamps have been rounded down.
    if(votes.every(v=>Number.isFinite(v.created)&&v.voted>v.created))
      pendingThroughVotePeak=Math.max(...votes.map(v=>votes.filter(c=>c.created<=v.created&&v.created<c.voted).length));
    const lastVote=Math.max(...votes.map(v=>v.voted)),lastReview=Math.max(...votes.map(v=>v.end));
    stats[name]={writes:ops.length,accepts:stop.decisions.filter(Boolean).length,rejections:stop.decisions.filter(v=>!v).length,
      entryToProvisionalMs:stop.elapsedMs,entryToLastReceiptMs:Math.max(...ops.map(c=>c.end))-time(start),
      firstVoteSentMs:votes[0].sent-time(start),
      reviewSpanMs:lastReview-votes[0].sent,
      lastReviewToProvisionalMs:time(start)+stop.elapsedMs-lastReview,
      lastVoteToProvisionalMs:pendingThroughVotePeak===null?null:time(start)+stop.elapsedMs-lastVote,
      pendingPeak,pendingThroughVotePeak,reviewHashes:votes.map(c=>c.hash),
      // These timestamps are observations at the client. A missed ACCEPTED
      // poll stays null even when the network returns a last-vote timestamp.
      phases:ops.map(c=>({method:c.label,id:c.id,sentMs:c.sent-time(start),
        acceptedMs:c.accepted===null?null:c.accepted-time(start),finalizedMs:c.end-time(start),
        acceptedToFinalizedMs:c.accepted===null?null:c.end-c.accepted}))};
  }
  const [serial,stream]=['serial','stream'].map(n=>select('measured').find(e=>e.name===n));
  stats.paired=serial.decisions.map((value,i)=>{
    const a=serial.bands?.[i],b=stream.bands?.[i];
    return {id:'s'+(i+1),serial:value,stream:stream.decisions[i],decisionChanged:value!==stream.decisions[i],
      serialBands:a,streamBands:b,bandsChanged:a&&b?Object.keys(a).some(k=>Number(a[k])!==Number(b[k])):null};
  });
  return stats;
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  assert.equal(process.argv.length,3,'Pass one events.jsonl path');
  const events=fs.readFileSync(process.argv[2],'utf8').trim().split('\n').map(line=>JSON.parse(line));
  console.log(JSON.stringify(report(events),null,2));
}
