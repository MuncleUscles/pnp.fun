#!/usr/bin/env node
// Read-only, Verified Ethereum only. No account, private endpoint or signing API.
// node scripts/jury-cutover.mjs [--single|--continuous] PATH_TO_TRUSTED_TRACK_MAIN [POOL JURY1 JURY2 JURY3 JURY4]
// --single requires four juries without a pool, or no addresses for a preview.
// Exit 0 = preview only, 1 = invalid input/read, 2 = blocked or moving snapshot.
// Recheck under the executor lock before each phase. A preview never authorizes
// broadcast, adoption of an outstanding registration or activation.
import {fileURLToPath,pathToFileURL} from 'node:url';
import {execFileSync} from 'node:child_process';
import {setTimeout as wait} from 'node:timers/promises';
import {isAddress} from 'viem';
import {assertOpenConfiguration,assertOpenUpgradeState,loadOpenProblem,openNativeConfiguration,JURY_LEDGER_HASH,FAST_JURY_LEDGER_HASH,CONTINUOUS_JURY_LEDGER_HASH,reviewedLedgerBytes,
 parseProblemJSON,readProblemFile,sha256,stableJSON,validateOpenRecordOrigin} from '../src/open-research.mjs';
import {isHash} from '../src/problem.mjs';
import {walletIntake} from '../src/wallet-intake.mjs';
import {createStudioClient} from '../src/studio-client.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
const need=(ok,message)=>{if(!ok)throw Error('Jury cutover: '+message);};
const same=(a,b)=>stableJSON(a)===stableJSON(b);
const lower=x=>x.toLowerCase();
const LEDGER='0x10092e065ea4cdbc29be45fc832e987b12192899',PAGE=64,INDEX=16,MAX=2048;
const HASH=Object.freeze({
 serial:'ec167785a2121827871821ae0aaec3e4719d9e577e797faeeceb7a5c93843205',
 ledger:JURY_LEDGER_HASH,
 single:FAST_JURY_LEDGER_HASH,
 continuous:CONTINUOUS_JURY_LEDGER_HASH,
 pool:'3988f9be78192776aa7ad4456af3157d471af7d819dfdbf84b52f47148bc3333',
 jury:'1b526797df7dd95e09e11bd782ce5b65cbdcd5a17b59821c6d35de12dc672ae4',
});
const fingerprints=['statement_hash','bundle_hash','artifact_hash','proposition_hash'];
const resources=e=>[...fingerprints.map(field=>field+':'+e[field]),'slug:'+e.artifact_path.split('/').at(-1).split('.')[0]];
const terminal=['credited','rejected','expired'];
const open=['submitted','provisional','challenged','approved'];

export function loadCutover(directory){
 const problem=loadOpenProblem(directory),{deployment:d,descriptor}=problem;
 need(d.protocolVersion===6&&lower(d.contract)===LEDGER&&d.problem==='verified-ethereum'&&
  d.repository==='MuncleUscles/verified-ethereum'&&descriptor.protocol.repository==='MuncleUscles/pnp.fun'&&
  d.protocolCommit===descriptor.protocol.commit&&[HASH.serial,HASH.ledger,HASH.single,HASH.continuous].includes(d.codeHash),'unexpected deployment or protocol');
 const sources={serial:readProblemFile(root,'contracts/research_v6.py',524288),
  single:reviewedLedgerBytes({...d,codeHash:HASH.single},root),
  continuous:reviewedLedgerBytes({...d,codeHash:HASH.continuous},root),
  ledger:reviewedLedgerBytes({...d,codeHash:HASH.ledger},root),pool:readProblemFile(root,'contracts/jury_pool.py'),
  jury:execFileSync('python3',['-I','scripts/build_jury_pilot.py','--compatible','--emit','jury'],
   {cwd:root,env:{PATH:process.env.PATH},maxBuffer:524288})};
 for(const [role,bytes] of Object.entries(sources))need(sha256(bytes)===HASH[role],'unreviewed '+role+' code');
 const intake=parseProblemJSON(readProblemFile(directory,'.open-math/wallet-intake.json'));
 walletIntake(problem,{}); // Validate immutable intake config and policy lineage offline.
 const workflow=readProblemFile(directory,'.github/workflows/research.yml').toString('utf8');
 const pins=[...workflow.matchAll(/^ +repository: MuncleUscles\/pnp\.fun\n +ref: (\S+)$/gm)].map(m=>m[1]);
 need(intake.clientCommit===d.protocolCommit&&same(pins,[d.protocolCommit,d.protocolCommit]),'inconsistent worker pins');
 return {problem,intake};
}

function candidate(r,inherited,conflicts){
 const e=r.evidence;
 return !inherited&&!conflicts.length&&r.status==='submitted'&&r.round===0&&r.verdict===null&&
  r.adjudication_started_round===0&&r.adjudication_finished_round===-1&&r.deadline===0&&
  r.credited_points==='0'&&same(r.challenges,[])&&same(r.challenge_reviews,[])&&
  e.evidence_kind==='formal'&&e.verification==='verified'&&isHash(e.claim_digest)&&
  /^research\/artifacts\/[a-z0-9][a-z0-9-]{0,63}\.json$/.test(e.artifact_path);
}

// The old ledger cannot expose all internal locks, pending cards or every
// previous transaction. Candidates always need a live cursor check and journal
// reconciliation. Never infer permission to retry from the absence of a vote.
export function inventory(problem,rows){
 need(rows.length>0&&rows.length<=MAX,'bounded nonempty history required');
 const ids=new Set(),owners=new Map(),unresolved=[],badCards=[],counts={};
 let inherited=0,cards=0;
 for(const {id,record:r,inheritance} of rows){
  need(typeof id==='string'&&/^[A-Za-z0-9_.:-]{1,100}$/.test(id)&&!ids.has(id),'invalid or duplicate contribution');
  ids.add(id);
  const e=r?.evidence;
  need(typeof inheritance?.inherited==='boolean'&&isHash(r?.digest)&&r.digest===r.evidence_digest&&
   typeof e?.artifact_path==='string'&&e.artifact_path.length>0&&fingerprints.every(f=>isHash(e[f])),'incomplete history at '+id);
  if(validateOpenRecordOrigin(r,id,problem,inheritance).inherited)inherited++;
  need(terminal.includes(r.status)||open.includes(r.status),'unknown contribution status');
  counts[r.status]=(counts[r.status]??0)+1;
  if(r.status==='credited'){
   const c=r.prior_card;
   if(c?.id!==id||typeof c.claim!=='string'||typeof c.formal_statement!=='string'||
    !['statement_hash','artifact_hash','evidence_kind'].every(f=>c[f]===e[f]))badCards.push(id);
   else cards++;
  }
  for(const key of resources(e)){
   if(!owners.has(key))owners.set(key,[]);
   owners.get(key).push(id);
  }
 }
 for(const [cursor,{id,record:r,inheritance}] of rows.entries()){
  if(terminal.includes(r.status))continue;
  const e=r.evidence,conflicts=[...new Set(resources(e).flatMap(f=>owners.get(f)))].filter(x=>x!==id);
  unresolved.push({cursor,id,pr:e.pr,status:r.status,round:r.round,digest:r.digest,conflicts,
   possibleSerialHold:candidate(r,inheritance.inherited,conflicts)});
 }
 need(inherited===(problem.deployment.pagedPredecessor?.count??0),'incomplete inherited history');
 return {records:rows.length,inherited,counts,cards,badCards,unresolved,historyHash:sha256(rows)};
}

export async function readHistory(view,total){
 need(Number.isSafeInteger(total)&&total>0&&total<=MAX,'invalid history size');
 const rows=[];
 for(let offset=0;offset<total;offset+=PAGE){
  const page=await view('list_contribution_summaries',[offset,PAGE]),end=Math.min(offset+PAGE,total);
  need(page?.offset===offset&&page.limit===PAGE&&page.total===total&&page.next_offset===(end<total?end:null)&&
   Array.isArray(page.items)&&page.items.length===end-offset,'truncated or changing history at '+offset);
  rows.push(...page.items);
 }
 return rows;
}

// Only these public reads are available to the planner. Hash exact source
// bytes rather than SDK-decoded text (which can drop the leading BOM).
export function publicReader(){
 const client=createStudioClient({endpoint:'https://studio.genlayer.com/api'});
 let reads=0;
 async function paced(fn){
  for(let attempt=0;;attempt++){
   need(++reads<=100,'public read budget exhausted');
   if(reads>1)await wait(attempt?10000*attempt:1550);
   try{return await fn();}
   catch(e){
    if(attempt>=2||!/429|busy|too many|timeout|temporar|capacity|rate.limit|fetch failed|overload|slots/i.test(String(e)))throw e;
   }
  }
 }
 return {
  chain:()=>paced(()=>client.getChainId()),
  code:async address=>{
   const b64=await paced(()=>client.request({method:'gen_getContractCode',params:[address]}));
   need(typeof b64==='string'&&b64.length>0&&b64.length<700000,'invalid code response');
   const bytes=Buffer.from(b64,'base64');
   need(bytes.toString('base64')===b64,'invalid source encoding');
   return sha256(bytes);
  },
  view:(address,functionName,args=[])=>paced(()=>client.readContract({address,functionName,args,transactionHashVariant:'latest-final'})),
 };
}

// A binding view is insufficient on its own. Pin exact source bytes as well
// as membership, jury order and executor before the one-time configuration.
async function checkRoster(reader,roster,d,intake,single){
 need(roster.length===(single?4:5)&&roster.every(a=>isAddress(a)&&!/^0x0{40}$/.test(a)),'expected pool and four jury addresses for pooled mode, four for single');
 const all=[...roster,d.executor,d.upgrader,d.verifier,d.contract,intake.contract];
 need(new Set(all.map(lower)).size===all.length,'distinct roles, juries and contracts required');
 const [pool,...juries]=single?[null,...roster.map(lower)]:roster.map(lower),executor=lower(d.executor);
 if(!single)need(await reader.code(pool)===HASH.pool&&same(await reader.view(pool,'members'),[LEDGER])&&
  await reader.view(pool,'get_executor')===executor,'pool identity mismatch');
 for(const jury of juries)
  need(await reader.code(jury)===HASH.jury&&same(await reader.view(jury,'binding'),{ledger:LEDGER,executor}),'jury identity mismatch');
 return single?{juries}:{pool,juries};
}

// Bound every preview to the next phase. Only the contract knows the credit
// order, so estimate the remaining writes and plan one cursor step at a time.
function preview({history,stable,roster,cutover,holds,executor,single,continuous}){
 const {records,counts,unresolved,badCards}=history,blockers=[];
 const block=message=>{blockers.push(message);};
 const held=holds?.held??{},indexed=cutover?.indexed_records??0,credits=cutover?.indexed_credits??0;
 const outstanding=unresolved.filter(c=>!Object.hasOwn(held,c.id));
 // Assumes the current records drain without additional credits. A hold
 // advances its blocked cursor separately. Never issue calls from this count.
 const indexCallsIfDrained=Math.ceil((records-indexed+(counts.credited??0)-credits)/INDEX);
 const forecast={writesIfDrained:{deploy:roster||cutover?0:single?4:5,upgrade_code:cutover?0:1,
  configure_juries:cutover?.configured?0:1,index_jury_history:indexCallsIfDrained,
  enable:cutover?.enabled?0:1,pauseAfterBatch:1},blockers,preview:[]};
 if(!stable)block('History changed during the scan. Recheck under the executor lock.');
 if(badCards.length)block('Incomplete prior cards.');
 if(cutover?.enabled||cutover?.pending)block('Pause intake and drain enrolled claims before cutover.');
 if(continuous&&(unresolved.length||Object.keys(held).length))block('Finish existing serial work before continuous admission.');
 if(outstanding.some(c=>!c.possibleSerialHold)||unresolved.length>4)block('Reconcile active claims and appeals on their original route.');
 if(blockers.length)return forecast;
 const write=(role,method,args)=>forecast.preview.push({role,address:LEDGER,method,args});
 if(!roster){
  if(cutover){block('Supply and verify the existing roster.');return forecast;}
  forecast.preview=[...(single?[]:[{deploy:'pool',codeHash:HASH.pool,args:[executor,[LEDGER]]}]),
   ...Array.from({length:4},(_,i)=>({deploy:'jury',slot:i,codeHash:HASH.jury,args:[LEDGER,executor]}))];
 }else if(!cutover){
  const hash=continuous?HASH.continuous:single?HASH.single:HASH.ledger;
  write('upgrader','upgrade_code',[{sourceSha256:hash},hash]);
 }else if(!cutover.configured){
  write('upgrader','configure_juries',single?[roster.juries]:[roster.pool,roster.juries]);
 }else if(holds.blocked){
  block('Reconcile the blocked registration and verify its original journal before any serial hold.');
 }else if(indexCallsIfDrained){
  write('executor','index_jury_history',[INDEX]);
 }else{
  need(!outstanding.length,'unresolved work behind index cursor');
  // Deliberately separate readiness of contract state from authorization to launch.
  forecast.historyComplete=true;
 }
 return forecast;
}

async function progress(view,history,roster){
 const cutover=await view('jury_cutover'),holds=await view('jury_serial_holds'),config=await view('jury_config');
 const {records,counts,unresolved}=history,credits=counts.credited??0;
 const bounded=(n,max)=>Number.isSafeInteger(n)&&n>=0&&n<=max;
 need(typeof cutover?.enabled==='boolean'&&typeof cutover.configured==='boolean'&&
  cutover.records===records&&cutover.credits===credits&&bounded(cutover.pending,unresolved.length)&&
  bounded(cutover.indexed_records,records)&&bounded(cutover.indexed_credits,credits)&&
  (cutover.configured?roster&&same(config,roster):
   same(config,{})&&!cutover.enabled&&!cutover.pending&&!cutover.indexed_records&&!cutover.indexed_credits),
  'cutover cursor or configured roster mismatch');
 need(holds?.held&&typeof holds.held==='object'&&!Array.isArray(holds.held)&&Object.keys(holds.held).length<=4&&
  Object.entries(holds.held).every(([id,digest])=>unresolved.some(c=>c.id===id&&c.digest===digest&&c.cursor<cutover.indexed_records))&&
  (holds.blocked===''||unresolved.some(c=>c.id===holds.blocked&&c.cursor===cutover.indexed_records)),'inconsistent serial holds');
 return {cutover,holds};
}

export async function audit({problem,intake},reader,addresses=[],single=false,continuous=false){
 const d=problem.deployment,view=(method,args)=>reader.view(d.contract,method,args);
 need(typeof single==='boolean'&&typeof continuous==='boolean'&&(!continuous||single)&&
  [HASH.serial,continuous?HASH.continuous:single?HASH.single:HASH.ledger].includes(d.codeHash),'wrong ledger mode');
 need(await reader.chain()===61999,'wrong chain');
 need(await reader.code(d.contract)===d.codeHash&&await reader.code(intake.contract)===intake.codeHash,'live code mismatch');
 need(same(await reader.view(intake.contract,'get_config'),intake.config),'wallet intake binding mismatch');
 const state=assertOpenUpgradeState(await view('get_upgrade_state'),d);
 need(!state.upgrades_frozen&&state.current_code_hash===d.codeHash,'frozen or unverified ledger');
 const config=assertOpenConfiguration(await view('get_config'),openNativeConfiguration(problem));
 const migration=await view('get_migration'),p=d.pagedPredecessor;
 need(migration?.configured===true&&migration.complete===true&&migration.next_page===p?.pages&&
  migration.head===p.root&&same(migration.predecessor,p),'incomplete predecessor migration');
 const roster=addresses.length?await checkRoster(reader,addresses,d,intake,single):null;
 const before=await view('get_federation_state');
 need(typeof before?.state_revision==='string'&&/^[0-9]+$/.test(before.state_revision),'missing history revision');
 const rows=await readHistory(view,before.research_records);
 const history=inventory(problem,rows);
 const current=d.codeHash!==HASH.serial?await progress(view,history,roster):{};
 const after=await view('get_federation_state');
 need(same(state,await view('get_upgrade_state'))&&same(config,await view('get_config')),'ledger changed during inspection');
 if(current.cutover)need(same(current,await progress(view,history,roster)),'cutover changed during inspection');
 const stable=same(before,after);
 const plan=preview({history,stable,roster,...current,executor:lower(d.executor),single,continuous});
 const report={readOnly:true,track:d.problem,contract:d.contract,chainId:d.chainId,worker:d.protocolCommit,codeHashes:HASH,
  single,continuous,ledgerCode:d.codeHash,codeRevision:state.code_revision,policy:config.policy,intake:intake.contract,
  roles:{upgrader:d.upgrader,executor:d.executor,verifier:d.verifier},stable,
  revisions:[before.state_revision,after.state_revision],history,roster,...current,...plan};
 return {...report,reportHash:sha256(report)};
}

async function main(args){
 const continuous=args[0]==='--continuous',single=continuous||args[0]==='--single';
 if(single)args=args.slice(1);
 need([1,single?5:6].includes(args.length)&&args.every(x=>!x.startsWith('-')),'expected trusted track path and optional reviewed roster');
 const [track,...roster]=args;
 const result=await audit(loadCutover(track),publicReader(),roster,single,continuous);
 console.log(JSON.stringify(result,null,2));
 if(result.blockers.length)process.exitCode=2;
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url)
 main(process.argv.slice(2)).catch(e=>{console.error(String(e.message).slice(0,320));process.exitCode=1;});
