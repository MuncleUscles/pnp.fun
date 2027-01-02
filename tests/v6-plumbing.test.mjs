import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {abi} from 'genlayer-js';
import {retryableReview} from '../src/wallet-intake.mjs';
import {sha256} from '../src/open-research.mjs';
import {finalizedExecutionFailure,FinalizedExecutionError} from '../github/runtime.mjs';
import {deploymentContractSource,operatorClientOptions as openOptions} from '../scripts/manage-open.mjs';
import {operatorClientOptions as intakeOptions} from '../scripts/manage-wallet-intake.mjs';

const observations=JSON.parse(fs.readFileSync(new URL('fixtures/studio-consensus-outcomes.json',import.meta.url)));
const ledger='0x'+'1'.repeat(40),executor='0x'+'2'.repeat(40);
const evidence=JSON.stringify({id:'cid-1',evidence_kind:'ratchet'});
const undetermined=args=>({...structuredClone(observations.modernUndetermined),from_address:executor,to_address:ledger,
 data:{calldata:{raw:[...abi.calldata.encode({method:'adjudicate',args})]}}});
const problem=protocolVersion=>({deployment:{executor,...(protocolVersion?{protocolVersion}:{})}});
const client=(receipt,record)=>{
 const reads=[];
 return {reads,getTransaction:async()=>receipt,readContract:async q=>{reads.push(q);return record;}};
};
const candidate={id:'cid-1'};

test('deployment picks research_v6.py only for version 6 constructors',()=>{
 assert.equal(deploymentContractSource({version:6}),'contracts/research_v6.py');
 for(const config of [{version:5},{version:'6'},{},undefined,null])assert.equal(deploymentContractSource(config),'contracts/research_v5.py');
});

test('deployment signers use the keyed Studio endpoint only when STUDIO_API_KEY is set',()=>{
 const account={address:executor};
 for(const options of [openOptions,intakeOptions]){
  assert.deepEqual(options(account,{}),{account},'unset key keeps the default anonymous endpoint');
  assert.deepEqual(options(account,{STUDIO_API_KEY:'  '}),{account});
  const keyed=options(account,{STUDIO_API_KEY:'glk_abcdefgh1234'});
  assert.equal(keyed.account,account);assert.match(keyed.endpoint,/\/glk_abcdefgh1234$/);
  assert.throws(()=>options(account,{STUDIO_API_KEY:'not-a-key'}),/not a Studio API key/);
 }
});

test('ResearchV5 canRetry keeps the two-argument adjudicate binding and never reads the ledger',async()=>{
 const r=undetermined(['cid-1',0]);
 await assert.rejects(retryableReview(client(r),problem(5),ledger,candidate,'0x'+'a'.repeat(64),0),/Invalid finalized execution receipt/);
 assert.equal(await retryableReview(client(r),problem(5),ledger,candidate,r.hash,0),true);
 assert.equal(await retryableReview(client(r),problem(),ledger,candidate,r.hash,0),true);
 const v5reads=client(r);await retryableReview(v5reads,problem(5),ledger,candidate,r.hash,0);assert.equal(v5reads.reads.length,0);
 await assert.rejects(retryableReview(client(r),problem(5),ledger,candidate,r.hash,1),/Wrong contract method/);
 const three=undetermined(['cid-1',0,evidence]);
 await assert.rejects(retryableReview(client(three),problem(5),ledger,candidate,three.hash,0),/Wrong contract method/,
  'v5 still requires the exact two-argument call');
});

test('ResearchV6 canRetry binds the 3rd calldata argument to the finalized evidence digest',async()=>{
 const r=undetermined(['cid-1',0,evidence]),record={evidence_digest:sha256(evidence)};
 const ok=client(r,record);
 assert.equal(await retryableReview(ok,problem(6),ledger,candidate,r.hash,0),true);
 assert.deepEqual(ok.reads.map(q=>[q.address,q.functionName,q.args]),[[ledger,'get',['cid-1']]]);
 assert.equal(await retryableReview(client(r,{evidence_digest:sha256(evidence+' ')}),problem(6),ledger,candidate,r.hash,0),false,'digest mismatch');
 for(const missing of [null,undefined,{}])assert.equal(await retryableReview(client(r,missing),problem(6),ledger,candidate,r.hash,0),false);
 const two=undetermined(['cid-1',0]);
 assert.equal(await retryableReview(client(two,record),problem(6),ledger,candidate,two.hash,0),false,'two-argument call is not a v6 review');
 const nonString=undetermined(['cid-1',0,7]);
 assert.equal(await retryableReview(client(nonString,record),problem(6),ledger,candidate,nonString.hash,0),false);
 const garbage={...r,data:{calldata:{raw:[1,2,3]}}};
 assert.equal(await retryableReview(client(garbage,record),problem(6),ledger,candidate,r.hash,0),false);
 await assert.rejects(retryableReview(client(r,record),problem(6),ledger,candidate,r.hash,1),/Wrong contract method/,'stale round');
 await assert.rejects(retryableReview(client(r,record),problem(6),ledger,{id:'other'},r.hash,0),/Wrong contract method/,'other contribution');
 const accepted={...structuredClone(observations.modernAccepted),from_address:executor,to_address:ledger,data:r.data};
 assert.equal(await retryableReview(client(accepted,record),problem(6),ledger,candidate,accepted.hash,0),false,'only undetermined reviews retry');
 const otherSender={...r,from_address:'0x'+'3'.repeat(40)};
 assert.equal(await retryableReview(client(otherSender,record),problem(6),ledger,candidate,r.hash,0),false);

 // Terminal CANCELED / NO_MAJORITY (max_recovery_cycles_exceeded) review is retryable when calldata binds the exact claim, round, and evidence digest.
 const canceled={...structuredClone(observations.modernCanceled),from_address:executor,to_address:ledger,
  data:{calldata:{raw:[...abi.calldata.encode({method:'adjudicate',args:['cid-1',0,evidence]})]}}};
 assert.equal(await retryableReview(client(canceled,record),problem(6),ledger,candidate,canceled.hash,0),true);
 assert.equal(await retryableReview(client(canceled,{evidence_digest:sha256(evidence+' ')}),problem(6),ledger,candidate,canceled.hash,0),false,'canceled digest mismatch');
 assert.equal(await retryableReview(client({...canceled,from_address:'0x'+'3'.repeat(40)},record),problem(6),ledger,candidate,canceled.hash,0),false,'canceled wrong sender');
 assert.equal(await retryableReview(client({...canceled,leader_only:true},record),problem(6),ledger,candidate,canceled.hash,0),false,'canceled leader_only');
 await assert.rejects(retryableReview(client(canceled,record),problem(6),ledger,candidate,canceled.hash,1),/Wrong contract method/,'canceled stale round');
});

test('ResearchV6 ratchet registration failures surface their exact contract reason',()=>{
 const source=fs.readFileSync(new URL('../contracts/research_v6.py',import.meta.url),'utf8');
 const reasons=['paged predecessor migration incomplete; ledger is read-only','ratchet evidence is required exactly for ratchet submissions',
  'verified ratchet artifact evidence required','exact ratchet evidence fields required','unknown ratchet',
  'pinned checker integer metric and reference hash required','ratchet metric mismatch','ratchet checker mismatch',
  'ratchet reference hash mismatch','ratchet metric violates the configured hard bound',
  'ratchet improvement below the minimum step from the current best',
  'one active contribution per GitHub account; finish or expire the existing claim',
  'statement or artifact already reserved credited or historical'];
 const args=[evidence],data={calldata:{raw:[...abi.calldata.encode({method:'register',args})]}};
 const failure=payload=>{
  const r={...structuredClone(observations.modernAccepted),from_address:executor,to_address:ledger,data,txExecutionResult:2,txExecutionResultName:'FINISHED_WITH_ERROR',
   consensus_data:{leader_receipt:[{execution_result:'ERROR',result:{status:'rollback',payload}}]}};
  return finalizedExecutionFailure(r,{hash:r.hash,address:ledger,sender:executor,method:'register',args});
 };
 for(const reason of reasons){
  assert(source.includes(`fail("${reason}")`),`contract still raises: ${reason}`);
  const error=failure('UserError: '+reason);
  assert(error instanceof FinalizedExecutionError);assert.equal(error.reason,reason);
 }
 assert.equal(failure('UserError: some unbounded caller text').reason,undefined,'unknown payloads stay opaque');
});
