// Gate and queue fallback: which runs enter the executor queue, and what a run
// that reaches the lock selects when its own claim is not selectable.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {openGateDecision,selectOpenClaimOrQueue} from '../github/open-select.mjs';

const claim=commentId=>({id:'pr-1-'+commentId,commentId});
function selectors({triggered=null,queued=null}={}){
 const calls=[];
 return {calls,
  select:async args=>{calls.push({kind:'select',eventName:args.eventName,pollIntake:args.pollIntake});return triggered;},
  scan:async args=>{calls.push({kind:'scan',eventName:args.eventName,event:args.event,pollIntake:args.pollIntake});return queued;}};
}

test('a selectable triggering claim is used and the queue is not scanned',async()=>{
 const s=selectors({triggered:claim(7),queued:claim(9)});
 const result=await selectOpenClaimOrQueue({eventName:'issue_comment',event:{},select:s.select,scan:s.scan});
 assert.deepEqual(result,{selected:claim(7),fallback:false});
 assert.deepEqual(s.calls,[{kind:'select',eventName:'issue_comment',pollIntake:true}]);
});

test('a pinned trigger whose claim is gone falls back to the schedule scan without waiting on a wallet',async()=>{
 for(const [eventName,event] of [['issue_comment',{}],['workflow_run',{}],['push',{}],['workflow_dispatch',{inputs:{comment_id:'7'}}]]){
  const s=selectors({queued:claim(9)});
  const result=await selectOpenClaimOrQueue({eventName,event,pollIntake:false,select:s.select,scan:s.scan});
  assert.deepEqual(result,{selected:claim(9),fallback:true});
  assert.deepEqual(s.calls,[{kind:'select',eventName,pollIntake:false},{kind:'scan',eventName:'schedule',event:{},pollIntake:false}]);
 }
 const empty=selectors();
 assert.deepEqual(await selectOpenClaimOrQueue({eventName:'issue_comment',event:{},select:empty.select,scan:empty.scan}),{selected:null,fallback:true});
});

test('an unpinned trigger already scanned the queue and is not scanned twice',async()=>{
 for(const [eventName,event] of [['schedule',{}],['workflow_dispatch',{inputs:{}}],['workflow_dispatch',{}]]){
  const s=selectors({queued:claim(9)});
  assert.deepEqual(await selectOpenClaimOrQueue({eventName,event,select:s.select,scan:s.scan}),{selected:null,fallback:false});
  assert.equal(s.calls.length,1);
 }
});

test('the gate stops only a comment-triggered run that finds no work',async()=>{
 let selections=0;
 const found=value=>async()=>{selections++;return value;};
 for(const eventName of ['schedule','workflow_dispatch','workflow_run','push'])
  assert.equal((await openGateDecision({eventName,selectQueued:found({selected:null,fallback:true})})).work,true);
 assert.equal(selections,0,'non-comment triggers never run a selection in the gate');
 assert.deepEqual(await openGateDecision({eventName:'issue_comment',selectQueued:found({selected:claim(7),fallback:false})}),
  {work:true,reason:'triggering claim',commentId:7});
 assert.deepEqual(await openGateDecision({eventName:'issue_comment',selectQueued:found({selected:claim(9),fallback:true})}),
  {work:true,reason:'queued claim',commentId:9});
 assert.deepEqual(await openGateDecision({eventName:'issue_comment',selectQueued:found({selected:null,fallback:true})}),
  {work:false,reason:'no eligible claim'});
 // A selection error propagates, so the gate job fails and the process job still runs.
 await assert.rejects(openGateDecision({eventName:'issue_comment',selectQueued:async()=>{throw Error('GitHub 502');}}),/GitHub 502/);
});

test('the gate command lets every non-comment trigger queue without selecting, and refuses to run without an output file',()=>{
 const script=fileURLToPath(new URL('../github/open-select.mjs',import.meta.url));
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'open-gate-'));
 try{
  for(const eventName of ['schedule','workflow_dispatch','workflow_run','push']){
   const output=path.join(dir,`${eventName}.out`);
   // No problem directory, token or event file: these triggers must not need any of them.
   const run=spawnSync(process.execPath,[script,'--gate'],{encoding:'utf8',env:{PATH:process.env.PATH,GITHUB_EVENT_NAME:eventName,GITHUB_OUTPUT:output}});
   assert.equal(run.status,0,run.stderr);
   assert.equal(fs.readFileSync(output,'utf8'),'work=true\n');
   assert.match(run.stdout,/always queues for the executor/);
  }
  const missing=spawnSync(process.execPath,[script,'--gate'],{encoding:'utf8',env:{PATH:process.env.PATH,GITHUB_EVENT_NAME:'schedule'}});
  assert.notEqual(missing.status,0);
  // A comment trigger is really selected: without a problem directory the gate fails, and a failed gate lets the run through.
  const output=path.join(dir,'comment.out');
  const comment=spawnSync(process.execPath,[script,'--gate'],{encoding:'utf8',env:{PATH:process.env.PATH,GITHUB_EVENT_NAME:'issue_comment',GITHUB_OUTPUT:output}});
  assert.notEqual(comment.status,0);
  assert.equal(fs.existsSync(output)?fs.readFileSync(output,'utf8'):'','');
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
