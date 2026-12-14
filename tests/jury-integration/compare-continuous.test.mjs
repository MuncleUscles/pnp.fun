import assert from 'node:assert/strict';
import test from 'node:test';
import {compareContinuous,parseEvents} from './compare-continuous.mjs';

const address=n=>'0x'+String(n).padStart(40,'0');
const digest=n=>String(n).padStart(64,'0');
const get=(log,name)=>log.find(e=>e.event===name);
function example(trial,{changed=false,ledger=address(trial==='continuous'?2:1)}={}){
  const continuous=trial==='continuous',juries=continuous?[address(3),address(4)]:[];
  const events=[],audits=[],ids=['s1','s2','s3','s4','s5','s6'];
  let now=1800000000000,transactions=0;
  const iso=()=>new Date(now).toISOString();
  function add(event,data){
    now+=100;
    events.push({event,at:iso(),...structuredClone(data)});
  }
  function send(role,label,to_address,ids){
    const hash='0x'+digest(++transactions+(continuous?100:0));
    add('sent',{role,label,hash,id:ids?.join(',')});
    const receipt={form:'short-v1',hash,to_address,from_address:address({upgrader:5,verifier:6,executor:7}[role]),
      status:7,statusName:'FINALIZED',result:1,result_name:'MAJORITY_AGREE',leader_only:false,
      txExecutionResult:1,txExecutionResultName:'FINISHED_WITH_RETURN',execution_result:'SUCCESS'};
    if(ids)audits.push({method:label,ids,receipt});
    else add('finalized',{label,receipt});
    return hash;
  }
  add('isolated',{trial,hashes:{serial:digest(7),ledger:digest(8),jury:digest(9)}});
  for(const [i,address] of [ledger,...juries].entries()){
    const name=i?'jury':continuous?'ledger':'serial';
    const hash=send('upgrader','deploy-'+name,address);
    add('deployed',{name,address,hash});
  }
  if(continuous){
    send('upgrader','configure_juries',ledger);
    send('upgrader','set_jury_intake',ledger);
  }
  add('arm-start',{ledger,juries,proofs:ids.map((_,i)=>digest(i+1))});
  const start=now;
  const decisions=[true,true,changed,true,false,true];
  const bands=ids.map((id,i)=>({novelty:changed&&i===0?2:1,significance:changed&&i===1?2:1,
    reusability:changed&&i===0?1:continuous?'2':2}));
  const reports=ids.map((id,i)=>{
    if(!continuous)send('verifier','register',ledger,[id]);
    else if(i%2===0)send('verifier','register_and_assign',ledger,ids.slice(i,i+2));
    send('executor',continuous?'judge':'adjudicate',continuous?juries[i%2]:ledger,[id]);
    if(continuous)send('executor','accept_batch',ledger,[id]);
    const terminalTx=send('executor',decisions[i]?'confirm_merge':'finalize',ledger,[id]);
    const points=decisions[i]?(changed&&i===1?'325':'225'):'0';
    return {id,status:decisions[i]?'credited':'rejected',points,terminalTx,completedAt:iso()};
  });
  const credits=changed?5:4,rejections=6-credits;
  const closed={credited:credits,rejected:rejections,expired:0},zero={credited:0,rejected:0,expired:0};
  const counts={closed,newDecisions:6,finishedThisRun:closed,recoveredThisRun:zero};
  const elapsedMs=continuous?60000:120000;
  now=start+elapsedMs;
  const result={reports,bands,decisions,elapsedMs,...continuous&&{counts}};
  add(trial+'-complete',result);
  now+=75000;
  add(trial+'-replay',continuous?{counts:{...counts,newDecisions:0,finishedThisRun:zero}}:{completed:6});
  for(const a of audits)add('audited',a);
  add('verified',{...result,credits,rejections,points:changed?'1225':'900',operations:audits.length});
  if(continuous)send('upgrader','set_jury_intake',ledger);
  add('finished',{trial,transactions});
  return events;
}

test('only the six-settlement pass contributes to elapsed time, excluding completed replay and audit',()=>{
  const a=example('control'),b=example('continuous');
  const result=compareContinuous(a,b);
  assert.equal(result.controlOverContinuousTime,2);
  assert.equal(result.control.elapsedMs,120000);
  assert.equal(result.control.sampleDecisionsPerHour,180);
  assert.equal(result.continuous.sampleDecisionsPerHour,360);
  assert.equal(result.continuous.settlements,6);
  assert.deepEqual(result.differences,{verdicts:[],bands:[],points:[]});
});

test('requires a complete flushed JSONL stream and rejects a shutdown before the audit',()=>{
  const control=example('control'),b=example('continuous');
  const text=b.map(row=>JSON.stringify(row)+'\n').join('');
  assert.equal(compareContinuous(control,parseEvents(text)).continuous.credits,4);
  assert.throws(()=>parseEvents(text.slice(0,-1)),/Truncated/);
  assert.throws(()=>parseEvents(text.slice(0,-5)+'\n'),SyntaxError);
  const shutdown=b.splice(-3,2);
  const index=b.indexOf(get(b,'arm-start'));
  for(const e of shutdown)e.at=b[index].at;
  b.splice(index,0,...shutdown);
  assert.throws(()=>compareContinuous(control,b),/shutdown/);
});

test('normalizes numeric bands and distinguishes equal-score changes, new credit and different awards',()=>{
  const result=compareContinuous(example('control'),example('continuous',{changed:true}));
  assert.deepEqual(result.differences,{verdicts:['s3'],bands:['s1','s2'],points:['s2','s3']});
  assert.equal(result.paired[2].control.verdict,'rejected');
  assert.equal(result.paired[2].continuous.points,'225');
  assert.equal(result.continuous.points,'1225');
});

test('requires separate ledgers and matched builds, arm identities and ordered proof bytes',()=>{
  const control=example('control');
  assert.throws(()=>compareContinuous(control,control));
  assert.throws(()=>compareContinuous(control,example('continuous',{ledger:address(1)})));
  for(const change of [
    b=>get(b,'arm-start').proofs.reverse(),
    b=>get(b,'arm-start').proofs.pop(),
    b=>get(b,'arm-start').proofs.fill(digest(3)),
    b=>get(b,'isolated').hashes.jury=digest(99),
    b=>get(b,'deployed').address=address(7),
    b=>get(b,'arm-start').juries.reverse().pop(),
  ]){
    const b=example('continuous');
    change(b);
    assert.throws(()=>compareContinuous(control,b));
  }
});

test('interrupted, failed, unverified, replayed and incomplete shutdown logs fail closed',()=>{
  for(const trial of ['control','continuous']){
    const log=example(trial);
    const check=events=>trial==='control'?compareContinuous(events,example('continuous')):compareContinuous(example('control'),events);
    for(const name of ['finished','verified',trial+'-complete',trial+'-replay','audited','sent','finalized','deployed']){
      const missing=name==='finalized'||name==='sent'?log.findLast(e=>e.event===name):get(log,name);
      assert.throws(()=>check(log.filter(e=>e!==missing)),name);
    }
    const at=log.at(-1).at;
    for(const event of ['failure','verified','faucet-error'])assert.throws(()=>check([...log.slice(0,-1),{event,at},log.at(-1)]));
    if(trial==='continuous')get(log,'continuous-replay').counts.newDecisions=1;
    else get(log,'control-replay').completed=5;
    assert.throws(()=>check(log));
  }
});

test('audits bind one finalized receipt per sent transaction to the method, role, destination and claim',()=>{
  for(const change of [
    e=>e.receipt.statusName='ACCEPTED',
    e=>e.receipt.result_name='UNDETERMINED',
    e=>e.receipt.execution_result='ERROR',
    e=>e.receipt.leader_only=true,
    e=>e.receipt.from_address=address(8),
    e=>e.receipt.to_address=address(8),
    e=>e.ids=['s6'],
    e=>e.method='finalize',
    (e,b)=>e.receipt.hash=get(b,'audited').receipt.hash,
  ]){
    const b=example('continuous');
    change(b.find(e=>e.method==='confirm_merge'),b);
    assert.throws(()=>compareContinuous(example('control'),b));
  }
});

test('rejects inconsistent statuses, point totals, bands, timing, terminal bindings and summary changes',()=>{
  for(const change of [
    e=>e.reports[0].status='provisional',
    e=>e.reports[0].terminalTx=e.reports[1].terminalTx,
    e=>e.reports[0].completedAt='2020-01-01T10:00:00Z',
    e=>e.reports[0].points='0',
    e=>e.reports[2].points='225',
    e=>e.reports.reverse(),
    e=>e.decisions[0]=false,
    e=>e.bands[0].novelty='2',
    e=>e.elapsedMs=0,
    e=>e.elapsedMs=1,
    e=>e.elapsedMs+=1000,
  ]){
    const b=example('continuous');
    for(const name of ['continuous-complete','verified'])change(get(b,name));
    assert.throws(()=>compareContinuous(example('control'),b));
  }
  for(const change of [e=>e.points='0',e=>e.rejections=0,e=>e.operations--,e=>e.elapsedMs--]){
    const b=example('continuous');
    change(get(b,'verified'));
    assert.throws(()=>compareContinuous(example('control'),b));
  }
});
