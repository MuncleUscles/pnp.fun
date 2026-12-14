import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {report} from './studionet-report.mjs';

function example(fast=false){
  const events=[];
  let clock=1800000000000,transactions=0;
  const add=(event,data={})=>events.push({event,at:new Date(clock+=100).toISOString(),...data});
  function send(label,to_address,id,role='executor'){
    const hash='0x'+String(++transactions).padStart(64,'0');
    add('sent',{hash,label,id,role});
    const receipt={hash,to_address,created_at:events.at(-1).at,statusName:'FINALIZED',result_name:'MAJORITY_AGREE',
      execution_result:'SUCCESS',txExecutionResultName:'FINISHED_WITH_RETURN',leader_only:false};
    return ()=>{add('finalized',{label,receipt});return hash;};
  }
  add('disposable',{fast,sizes:[2000,3000,4000,5000]});
  const targets=['serial','ledger',...(fast?[]:['pool']),'jury','jury','jury','jury'].map((name,index)=>{
    const address='0x'+String(index+1).padStart(40,'0');
    const hash=send('deploy-'+name,address)();
    add('deployed',{name,address,hash});
    return address;
  });
  send('configure_juries',targets[1],null,'upgrader')();
  send('set_jury_intake',targets[1],null,'upgrader')();
  if(fast){
    const hash=send('register_and_assign',targets[1],null,'verifier')();
    events.at(-1).receipt.execution_result='ERROR';
    events.at(-1).receipt.txExecutionResultName='FINISHED_WITH_ERROR';
    add('verified-rollback',{hash,records:0,pending:0,assignments:0});
  }
  const result={};
  for(const name of ['serial','stream']){
    const serial=name==='serial',ledger=targets[serial?0:1];
    add('start',{name,ledger});
    const start=clock;
    if(serial)for(let i=0;i<4;i++)send('register',ledger)();
    else if(fast)send('register_and_assign',ledger)();
    else for(let i=0;i<2;i++){
      send('register_jury_pair',ledger)();
      send('reserve_pair',targets[2])();
      send('assign_pair',ledger)();
    }
    const pending=[];
    for(let i=1;i<=4;i++){
      const finish=send(serial?'adjudicate':'judge',serial?ledger:targets[targets.length-5+i],'s'+i);
      if(serial)finish();
      else pending.push(finish);
    }
    pending.forEach(f=>f());
    if(!serial){
      if(fast)send('accept_batch',ledger)();
      else for(let i=0;i<2;i++)send('accept_pair',ledger)();
    }
    result[name+'Ms']=clock-start;
    add('measured',{name,ledger,elapsedMs:clock-start,decisions:[false,false,false,false]});
  }
  send('set_jury_intake',targets[1],null,'upgrader')();
  add('comparison',{...result,transactions});
  return events;
}
test('report counts four rejected decisions and measures overlapping waits independently of execution',()=>{
  const {serial,stream}=report(example());
  assert.equal(serial.pendingPeak,1);
  assert.equal(stream.pendingPeak,4);
  assert.equal(stream.pendingThroughVotePeak,null);
  assert.equal(serial.rejections,4);
  assert.equal(stream.accepts,0);
});
test('the single-ledger experiment requires a finalized admission and one import for four distinct judges',()=>{
  const {stream}=report(example(true));
  assert.equal(stream.writes,6);
  assert.equal(stream.pendingPeak,4);
  const x=example(true);
  for(const item of x)if(item.label==='accept_batch')item.label='register_and_assign';
  assert.throws(()=>report(x));
});
test('the only failed receipt admitted is the explicit pre-measurement rollback probe',()=>{
  const events=example(true);
  events.find(x=>x.event==='verified-rollback').records=1;
  assert.throws(()=>report(events));
  const missing=example(true).filter(x=>x.event!=='verified-rollback');
  assert.throws(()=>report(missing));
  const success=example(true);
  success.find(x=>x.receipt?.execution_result==='ERROR').receipt.execution_result='SUCCESS';
  assert.throws(()=>report(success));
});
test('incomplete deployment, reused jury, invalid receipt, missing vote and partial results never become timing evidence',()=>{
  for(const mutate of [
    e=>e.pop(),
    e=>e.splice(e.findIndex(x=>x.event==='deployed'),1),
    e=>{const votes=e.filter(x=>x.event==='finalized'&&x.label==='judge');votes[0].receipt.to_address=votes[1].receipt.to_address;},
    e=>{e.find(x=>x.event==='finalized').receipt.execution_result='ERROR';},
    e=>{e.find(x=>x.event==='finalized').receipt.leader_only=true;},
    e=>{e.find(x=>x.event==='measured').decisions.pop();},
    e=>{e.find(x=>x.event==='sent'&&x.label==='judge').id='s2';},
  ]){
    const events=example();
    mutate(events);
    assert.throws(()=>report(events));
  }
});
test('entry point requires explicit opt-in and does not allow network, signer or contract parameters',()=>{
  for(const args of [[],['--run'],['--run-studionet','--address','0x1234'],['--rpc','http://example.test'],
    ['--run-studionet-math','--key','abc'],['--run-studionet-fast','--address','0x1234']]){
    const p=spawnSync(process.execPath,['studionet.mjs',...args],{cwd:import.meta.dirname,encoding:'utf8'});
    assert.notEqual(p.status,0);
    assert.match(p.stderr,/Use --check or --run-studionet/);
    assert.equal(p.stdout,'');
  }
});
test('paired comparison separates merit band changes from verdict changes',()=>{
  const events=example(true);
  events[0].math=true;
  const arms=events.filter(e=>e.event==='measured');
  for(const arm of arms){
    arm.decisions=[true,true,false,false];
    arm.bands=arm.decisions.map(accept=>({novelty:accept?2:0,significance:1,reusability:2}));
  }
  arms[1].bands[0].novelty='2';
  arms[1].bands[1].significance=2;
  arms[1].decisions[2]=true;
  assert.throws(()=>report(events));
  arms[1].bands[2].novelty=1;
  const {paired}=report(events);
  assert.deepEqual(paired.map(x=>x.decisionChanged),[false,false,true,false]);
  assert.deepEqual(paired.map(x=>x.bandsChanged),[false,true,true,false]);
});
test('acceptance timing is observed separately and must fall between send and finality',()=>{
  const events=example(true);
  const index=events.findIndex(e=>e.event==='sent'&&e.label==='judge');
  const {at,hash,label}=events[index];
  const observation={event:'accepted',at:new Date(Date.parse(at)+50).toISOString(),hash,label};
  events.splice(index+1,0,observation);
  const [a,b]=report(events).stream.phases.filter(x=>x.method==='judge');
  assert.equal(a.acceptedMs-a.sentMs,50);
  assert.equal(a.acceptedToFinalizedMs,a.finalizedMs-a.acceptedMs);
  assert.equal(b.acceptedMs,null);
  events.splice(index+2,0,observation);
  assert.throws(()=>report(events));
  events.splice(index+2,1);
  observation.label='accept_batch';
  assert.throws(()=>report(events));
});
test('math fixtures reject changed or uncredited reports before writing',()=>{
  const payload={proof:'{}',formal_statement:'trivial',verification:'verified',evidence_kind:'formal'};
  for(const [status,pr] of [['pending','614'],['credited','614'],['credited','1']]){
    const input=JSON.stringify({status,evidenceJSON:JSON.stringify(payload)});
    const p=spawnSync(process.execPath,['studionet-math.mjs','--store',pr],{cwd:import.meta.dirname,encoding:'utf8',input});
    assert.notEqual(p.status,0);
    assert.match(p.stderr,/AssertionError/);
    assert.equal(p.stdout,'');
  }
});
