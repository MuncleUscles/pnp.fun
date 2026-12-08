import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {accountSyncOffsets,accountNameOrder,accountSyncHash} from '../github/sync-accounts.mjs';

test('bounded rotating scans eventually revisit old impact changes while always including recent records',()=>{
 const seen=new Set();let cursor=0;
 for(let run=0;run<10;run++){
  const batch=accountSyncOffsets(107,cursor);cursor=batch.next;
  assert(batch.offsets.length<=24);assert.equal(new Set(batch.offsets).size,batch.offsets.length);
  for(let i=95;i<107;i++)assert(batch.offsets.includes(i));
  for(const offset of batch.offsets){assert(offset>=0&&offset<107);seen.add(offset);}
 }
 assert.equal(seen.size,107);
 assert.deepEqual(accountSyncOffsets(0,7),{offsets:[],next:0});
 assert.throws(()=>accountSyncOffsets(-1),/bounds/);
});

test('four persistently failed name refreshes cannot starve later accounts',()=>{
 const ids=['1','2','3','4','5','6','7','8','9'],seen=new Set();let cursor=0;
 for(let run=0;run<3;run++){
  const order=accountNameOrder(ids,cursor),attempted=order.ids.slice(0,4);
  attempted.forEach(id=>seen.add(id));cursor=(order.start+attempted.length)%order.ids.length;
 }
 assert.equal(seen.size,9);assert.deepEqual(accountNameOrder([],7),{ids:[],start:0});
 assert.throws(()=>accountNameOrder(['../../path']),/bounds/);
});

test('each source settlement has a distinct exact-call intent but native integer transport is stable',()=>{
 const record={evidence:{github_author_id:17},credited_points:'320'},impact={status:'provisional'};
 assert.equal(accountSyncHash(record,impact),accountSyncHash({evidence:{github_author_id:'17'},credited_points:'320'},impact));
 assert.notEqual(accountSyncHash(record,impact),accountSyncHash({...record,credited_points:'400'},{status:'settled'}));
});

test('sync-accounts skips cleanly when the problem does not configure github-accounts.json',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sync-accounts-skip-'));
 try{
  fs.mkdirSync(path.join(dir,'.open-math'));
  const sha=s=>createHash('sha256').update(s).digest('hex');
  const norm=o=>JSON.stringify(o,null,2)+'\n';
  const policy=norm({version:5,problem:'post-quantum-signatures',repository:'MuncleUscles/post-quantum-signatures',branch:'research',objective:'Test objective string with at least thirty characters.',toolchain:'lean4:4.19.0',allowed_axioms:['propext','Quot.sound'],admission:'open',notes:'Test evaluation notes with at least thirty characters.'});
  fs.writeFileSync(path.join(dir,'.open-math/open-policy.json'),policy);
  fs.writeFileSync(path.join(dir,'.open-math/open.json'),norm({schemaVersion:5,id:'post-quantum-signatures',repository:'MuncleUscles/post-quantum-signatures',branch:'research',configBranch:'main',protocol:{repository:'MuncleUscles/pnp.fun',commit:'6'.repeat(40)},policy:{path:'.open-math/open-policy.json',sha256:sha(policy)}}));
  fs.writeFileSync(path.join(dir,'.open-math/open-deployment.json'),norm({protocolVersion:5,problem:'post-quantum-signatures',repository:'MuncleUscles/post-quantum-signatures',branch:'research',chainId:61999,contract:'0x'+'1'.repeat(40),codeHash:'2'.repeat(64),verifier:'0x'+'3'.repeat(40),executor:'0x'+'4'.repeat(40),origin:'https://pnp.fun',windowSeconds:300,minimumGitHubAccountAgeDays:30,appId:1,verifierAppId:2,legacyLedgers:[],policyHash:sha(policy)}));
  const out=JSON.parse(execFileSync(process.execPath,['github/sync-accounts.mjs',dir],{encoding:'utf8'}));
  assert.equal(out.skipped,true);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
