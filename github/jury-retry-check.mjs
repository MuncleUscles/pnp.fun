// Contributor and worker share a read-only check. Neither the public journal
// nor a funded request substitutes for the exact finalized native assignment.
import {isDeepStrictEqual as same} from 'node:util';
import {abi} from 'genlayer-js';
import {digest} from '../src/security.mjs';
import {CONTINUOUS_JURY_LEDGER_HASH,juryLedgerDeployment,parseProblemJSON,readProblemFile} from '../src/open-research.mjs';
import {read} from './runtime.mjs';
import {confirmedUndetermined} from './review-transaction.mjs';
import {juryCandidate} from './parallel-jury.mjs';
import {requireOpenRecord,V6_HEADER_FIELDS} from './open-worker.mjs';
import {readEvidenceFile} from './evidence-file.mjs';

const zero=n=>n===0||n==='0';
const address=a=>typeof a==='string'&&/^0x[0-9a-f]{40}$/.test(a)&&!/^0x0+$/.test(a);

export async function canRetryShard({client,problem,candidate,hash,jury,evidenceJSON}){
 const d=problem?.deployment;
 if(!juryLedgerDeployment(d)||d.codeHash!==CONTINUOUS_JURY_LEDGER_HASH||
    !address(jury)||typeof hash!=='string'||!/^0x[0-9a-f]{64}$/.test(hash)||/^0x0+$/.test(hash))return false;
 const ledger=d.contract?.toLowerCase(),executor=d.executor?.toLowerCase();
 const {claim,id,commentId,createdAt}=candidate??{};
 if(!address(ledger)||!address(executor)||new Set([ledger,executor,jury]).size!==3||
    !Number.isSafeInteger(commentId)||commentId<=0||!claim||claim.policy!==problem.policyHash||
    !['repository','problem','branch'].every(k=>claim[k]===d[k]))return false;
 let binding,args;
 try{
  ({binding,args}=juryCandidate({id,claim,evidenceJSON},ledger,null));
  const e=JSON.parse(evidenceJSON);
  if(!V6_HEADER_FIELDS.every(k=>Object.hasOwn(e,k))||e.claim_comment_id!==commentId||
     (createdAt!==undefined&&e.claim_comment_created_at!==createdAt)||
     !['policy','repository','problem','branch','pr','head','base','wallet','protocol_commit'].every(k=>e[k]===claim[k]))return false;
 }catch{return false;}
 if(await client.getChainId()!==61999)return false;
 const receipt=await client.getTransaction({hash});
 try{
  if(!confirmedUndetermined(receipt,{hash,address:jury,sender:executor,method:'judge',args}))return false;
  const raw=receipt.data.calldata.raw;
  if(![receipt.chainId,receipt.chain_id].every(c=>c===undefined||c===61999||c==='61999')||
     !(raw instanceof Uint8Array||Array.isArray(raw)&&raw.every(n=>Number.isInteger(n)&&n>=0&&n<=255))||
     !['','method'].some(field=>Buffer.from(raw).equals(abi.calldata.encode({[field]:'judge',args}))))return false;
 }catch{return false;}
 // Only validation errors mean ineligible. Transport failures must reach recovery.
 if((await read(client,ledger,'get_upgrade_state',[]))?.current_code_hash!==CONTINUOUS_JURY_LEDGER_HASH||
    !same(await read(client,jury,'binding',[]),{ledger,executor})||
    !same(await read(client,jury,'result',[id]),{}))return false;
 const snapshot=await read(client,ledger,'jury_settlement',[id]);
 try{
  const {jury_enrolled,jury_config,get_config,jury_assignment,get}=snapshot;
  const {juries}=jury_config;
  if(jury_enrolled!==true||!same(jury_config,{juries})||!Array.isArray(juries)||juries.length!==4||
     !juries.every(address)||!juries.includes(jury)||new Set([ledger,executor,...juries]).size!==6||
     ![6,'6'].includes(get_config.version)||get_config.executor?.toLowerCase()!==executor||
     !['policy','repository','problem','branch'].every(k=>get_config[k]===claim[k]))return false;
  const {round,context}=jury_assignment;
  if(!zero(round)||typeof context!=='string'||!/^[0-9a-f]{64}$/.test(context)||
     !same(jury_assignment,{...binding,jury,context,round,status:'assigned'}))return false;
  const record=requireOpenRecord(get,evidenceJSON,{protocolVersion:6});
  return record.status==='submitted'&&!record.superseded&&zero(record.round)&&
   zero(record.adjudication_started_round)&&[-1,'-1'].includes(record.adjudication_finished_round);
 }catch{return false;}
}

// A shard can have several finalized disagreements for the same witness.
// Only the current operation from the continuous writer is eligible for funding.
export async function currentShardRetry({github,client,problem,candidate,report,hash}){
 const {canaryDeployment}=await import('./jury-canary.mjs');
 const config=canaryDeployment(problem,parseProblemJSON(readProblemFile(problem.root,'.open-math/jury-canary.json')));
 const {ledger,executor,juries}=config,{id,claim}=candidate,{evidenceJSON}=report;
 const entry={id,claim,evidenceJSON};
 if(!config.continuous||report.completedAt||!report.evidenceCheck?.id||!same(report.transactions,{})||
    report.juryCanary!==digest({config,entry}))return false;
 const key=ledger+':cycle:judge:'+id;
 const file='reports/jury-'+ledger.slice(2)+'-'+digest(key)+'.json';
 const {checksum,...doc}=(await readEvidenceFile(github,file))?.data??{};
 const {identity,transactions}=doc.value??{},op=transactions?.operation;
 const {address:jury,stage}=identity??{},args=[id,evidenceJSON];
 const previous=op?.undeterminedAttempts;
 if(previous!==undefined&&(!Array.isArray(previous)||!previous.length||previous.includes(hash)||
    new Set(previous).size!==previous.length||previous.some(h=>typeof h!=='string'||!/^0x[0-9a-f]{64}$/.test(h)||/^0x0+$/.test(h))))return false;
 if(doc.format!=='jury-store-v1'||doc.key!==key||!same(doc.pin,config)||checksum!==digest(doc)||
    !Number.isSafeInteger(doc.revision)||doc.revision<1||!juries.includes(jury)||
    !Array.from({length:config.maxClaims},(_,i)=>'judge:'+i+':'+id).includes(stage)||
    !same(identity,{ledger,pool:null,juries,stage,ids:[id],sender:executor,address:jury,method:'judge',
      argsDigest:digest(args),compatible:true})||op?.hash!==hash||op.receipt||op.failedReceipt||
    op.ambiguousHistory||op.transportFailure||
    !same(op.intent,{address:jury,sender:executor,method:'judge',argsSha256:digest(abi.calldata.encode(args)),independent:true}))return false;
 return canRetryShard({client,problem,candidate,hash,jury,evidenceJSON});
}
