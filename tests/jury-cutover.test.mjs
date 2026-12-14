import {test} from 'node:test';
import assert from 'node:assert/strict';
import {audit,inventory,readHistory} from '../scripts/jury-cutover.mjs';
import {migrationSeed} from '../src/open-v6-migration.mjs';
import {JURY_LEDGER_HASH,FAST_JURY_LEDGER_HASH,CONTINUOUS_JURY_LEDGER_HASH,openNativeConfiguration,sha256} from '../src/open-research.mjs';

const addr=n=>'0x'+String(n).padStart(40,'0');
const roster=[11,12,13,14,15].map(addr);
const hashes={
 serial:'ec167785a2121827871821ae0aaec3e4719d9e577e797faeeceb7a5c93843205',
 pool:'3988f9be78192776aa7ad4456af3157d471af7d819dfdbf84b52f47148bc3333',
 jury:'1b526797df7dd95e09e11bd782ce5b65cbdcd5a17b59821c6d35de12dc672ae4',
};
function fixture({compatible=false,configured=false}={}){
 const ledger='0x10092e065ea4cdbc29be45fc832e987b12192899',policy=sha256('policy');
 const predecessor={count:0,chain_id:61999,address:addr(5),pages:0,root:migrationSeed(addr(5),0)};
 const d={contract:ledger,protocolVersion:6,problem:'verified-ethereum',repository:'MuncleUscles/verified-ethereum',
  branch:'research',chainId:61999,protocolCommit:'a'.repeat(40),codeHash:compatible?JURY_LEDGER_HASH:hashes.serial,
  verifier:addr(1),executor:addr(2),upgrader:addr(3),windowSeconds:300,minimumGitHubAccountAgeDays:30,
  pagedPredecessor:predecessor,legacyLedgers:[]};
 const problem={deployment:d,policyHash:policy,policy:{objective:'An offline fixture for the Verified Ethereum jury cutover.',version:7}};
 const intake={contract:addr(4),codeHash:sha256('wallet'),config:{ledger}};
 const record=(n,status='credited')=>{
  const id='id'+n,digest=sha256(id);
  const evidence={id,pr:n,problem:d.problem,repository:d.repository,branch:d.branch,contract:ledger,policy,
   artifact_path:'research/artifacts/test-'+n+'.json',artifact_hash:sha256(id+'a'),statement_hash:sha256(id+'s'),
   bundle_hash:sha256(id+'b'),proposition_hash:sha256(id+'p'),evidence_kind:'formal',verification:'verified',claim_digest:digest};
  const prior_card={id,artifact_hash:evidence.artifact_hash,statement_hash:evidence.statement_hash,
   evidence_kind:'formal',claim:'example',formal_statement:'statement'};
  return {id,inheritance:{inherited:false},record:{evidence,digest,evidence_digest:digest,status,
   ...(status==='credited'?{prior_card}:{}),round:0,verdict:null,adjudication_started_round:0,
   adjudication_finished_round:-1,deadline:0,credited_points:'0',challenges:[],challenge_reviews:[]}};
 };
 const rows=Array.from({length:65},(_,i)=>record(i+1));
 const views={
  get_upgrade_state:{upgrades_frozen:false,current_code_hash:d.codeHash,upgrader:d.upgrader,code_revision:'6'},
  get_config:openNativeConfiguration(problem),
  get_migration:{configured:true,complete:true,head:predecessor.root,predecessor,next_page:0},
  get_federation_state:{state_revision:'91',research_records:rows.length},
  jury_cutover:{configured,enabled:false,pending:0,records:rows.length,credits:rows.length,indexed_records:0,indexed_credits:0},
  jury_serial_holds:{blocked:'',held:{}},jury_config:configured?{pool:roster[0],juries:roster.slice(1)}:{},
  members:[ledger],get_executor:d.executor,binding:{ledger,executor:d.executor},
 };
 const codes={[ledger]:d.codeHash,[intake.contract]:intake.codeHash,[roster[0]]:hashes.pool,
  ...Object.fromEntries(roster.slice(1).map(a=>[a,hashes.jury]))};
 const reader={
  chain:async()=>61999,code:async a=>codes[a],
  view:async (a,method,args)=>{
   if(a===intake.contract&&method==='get_config')return intake.config;
   if(method==='list_contribution_summaries'){
    const [offset,limit]=args;
    return {offset,limit,total:rows.length,items:rows.slice(offset,offset+limit),
     next_offset:offset+limit<rows.length?offset+limit:null};
   }
   assert.ok(Object.hasOwn(views,method),'unexpected read '+method);
   return structuredClone(views[method]);
  },
 };
 return {rows,record,views,codes,reader,problem,run:(addresses,single,continuous)=>audit({problem,intake},reader,addresses,single,continuous)};
}

test('continuous preview requires a drained ledger and a distinct reviewed source',async()=>{
 const f=fixture(),juries=roster.slice(1);
 const preview=await f.run(juries,true,true);
 assert.equal(preview.preview[0].args[1],CONTINUOUS_JURY_LEDGER_HASH);
 await assert.rejects(f.run(roster,false,true),/mode/);
 f.rows[0]=f.record(1,'submitted');
 const active=await f.run(juries,true,true);
 assert.deepEqual(active.preview,[]);
 assert.ok(active.blockers.some(b=>b.includes('existing serial work')));
});

test('one-ledger deployment preview cannot select a pool or the pooled upgrade',async()=>{
 const f=fixture(),juries=roster.slice(1);
 assert.deepEqual((await f.run([],true)).preview.map(t=>t.deploy),Array(4).fill('jury'));
 await assert.rejects(f.run(roster,true));
 assert.equal((await f.run(juries,true)).preview[0].args[1],FAST_JURY_LEDGER_HASH);
 const d=f.problem.deployment;
 d.codeHash=f.codes[d.contract]=f.views.get_upgrade_state.current_code_hash=FAST_JURY_LEDGER_HASH;
 await assert.rejects(f.run(roster),/mode/);
 assert.deepEqual((await f.run(juries,true)).preview[0].args,[juries]);
});

test('preview is deterministic, bounded to one phase and includes no signer or activation',async()=>{
 const f=fixture(),first=await f.run();
 assert.deepEqual(first,await f.run());
 assert.equal(first.readOnly,true);
 assert.equal(first.history.records,65);
 assert.equal(first.history.cards,65);
 assert.deepEqual(first.writesIfDrained,{deploy:5,upgrade_code:1,configure_juries:1,index_jury_history:9,
  enable:1,pauseAfterBatch:1});
 assert.deepEqual(first.preview.map(x=>x.deploy),['pool','jury','jury','jury','jury']);
 assert.deepEqual((await f.run(roster)).preview.map(x=>x.method),['upgrade_code']);
 const upgraded=fixture({compatible:true});
 assert.deepEqual((await upgraded.run(roster)).preview.map(x=>x.method),['configure_juries']);
 const configured=fixture({compatible:true,configured:true});
 const result=await configured.run(roster);
 assert.deepEqual(result.preview,[{address:result.contract,role:'executor',method:'index_jury_history',args:[16]}]);
 Object.assign(configured.views.jury_cutover,{indexed_records:65,indexed_credits:65});
 const done=await configured.run(roster);
 assert.equal(done.historyComplete,true);
 assert.deepEqual(done.preview,[]);
});

test('wrong chain, frozen or mismatched code, roles, membership and jury bindings fail closed',async()=>{
 for(const bad of [
  f=>{f.reader.chain=async()=>1;},
  f=>{f.views.get_upgrade_state.upgrades_frozen=true;},
  f=>{f.views.get_config.verifier=addr(90);},
  f=>{f.views.get_migration.complete=false;},
  f=>{f.codes[f.problem.deployment.contract]=hashes.pool;},
  f=>{f.codes[roster[4]]=hashes.pool;},
  f=>{f.views.members.push(addr(87));},
  f=>{f.views.binding.executor=addr(17);},
 ]){
  const f=fixture();bad(f);
  await assert.rejects(f.run(roster));
 }
 await assert.rejects(fixture().run([...roster.slice(0,4),roster[1]]),/distinct/);
 await assert.rejects(fixture({compatible:true,configured:true}).run([roster[0],...roster.slice(1).reverse()]),/roster/);
});

test('history rejects duplicates, omissions, malformed commitments and unbounded scans',async()=>{
 const f=fixture();
 assert.throws(()=>inventory(f.problem,[f.rows[0],f.rows[0]]),/duplicate/);
 f.rows[10].record.evidence.bundle_hash='';
 await assert.rejects(f.run(),/incomplete history/);
 await assert.rejects(readHistory(async()=>({offset:0,limit:64,total:1,items:[],next_offset:null}),1),/truncated/);
 await assert.rejects(readHistory(async()=>{},2049),/history size/);
});

test('missing cards, challenged work and changes during the scan all suppress the preview',async()=>{
 const f=fixture();
 delete f.rows[0].record.prior_card;
 assert.deepEqual((await f.run()).history.badCards,['id1']);
 assert.deepEqual((await f.run()).preview,[]);
 f.rows[0]=f.record(1,'challenged');
 assert.deepEqual((await f.run()).preview,[]);
 f.rows[0]=f.record(1);
 const original=f.reader.view;
 f.reader.view=async(...args)=>{
  if(args[1]==='list_contribution_summaries')f.views.get_federation_state.state_revision='92';
  return original(...args);
 };
 const changed=await f.run();
 assert.equal(changed.stable,false);
 assert.deepEqual(changed.preview,[]);
});

test('expose possible serial holds only as candidates, never retry, adopt or bypass the blocked cursor',async()=>{
 const f=fixture({compatible:true,configured:true});
 f.rows[8]=f.record(9,'submitted');
 Object.assign(f.views.jury_cutover,{credits:64,indexed_records:8});
 f.views.jury_serial_holds.blocked='id9';
 const blocked=await f.run(roster);
 assert.equal(blocked.history.unresolved[0].possibleSerialHold,true);
 assert.deepEqual(blocked.preview,[]);
 assert.match(blocked.blockers[0],/original journal/);
 f.rows[8].record.evidence.statement_hash=f.rows[0].record.evidence.statement_hash;
 assert.equal((await f.run(roster)).history.unresolved[0].possibleSerialHold,false);
 f.views.jury_serial_holds.blocked='id12';
 await assert.rejects(f.run(roster),/serial holds/);
});
