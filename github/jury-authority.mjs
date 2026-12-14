// Opt-in evidence reader for the enrolled V6 pilot. No signer or publication path.
import {isDeepStrictEqual as same} from 'node:util';
import {abi} from 'genlayer-js';
import {MERIT_BAND_CURVE} from '../src/open-policy-v7.mjs';
import {FAST_JURY_LEDGER_HASH,singleJuryLedger} from '../src/open-research.mjs';
import {digest} from '../src/security.mjs';
import {normalize,verifyReceipt} from '../src/studio.mjs';
import {requireOpenRecord,V6_HEADER_FIELDS} from './open-worker.mjs';
import {juryCandidate} from './parallel-jury.mjs';

function check(ok,message){if(!ok)throw Error(message);}
const zero=n=>n===0||n==='0';
const hex=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const txHash=value=>typeof value==='string'&&/^0x[0-9a-f]{64}$/i.test(value)&&!/^0x0{64}$/i.test(value);
const key=value=>typeof value==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,99}$/.test(value);
function address(value){
 check(typeof value==='string'&&/^0x[0-9a-f]{40}$/i.test(value)&&!/^0x0{40}$/i.test(value),'Nonzero pilot address required');
 return value.toLowerCase();
}

// Fast mode has no external reservation. Bind the complete ordered call to
// independent, same-ledger witnesses, including the exact bytes for this PR.
export function fastWitnessKeys(values,{id,evidenceJSON},ledger,juries){
 check(Array.isArray(values)&&values.length>=1&&values.length<=Math.min(4,juries.length)&&
  values.includes(evidenceJSON),'Missing or oversized single-ledger batch');
 const primary=JSON.parse(evidenceJSON);
 const items=values.map(value=>{
  check(typeof value==='string'&&Buffer.byteLength(value)<=65536,'Invalid batch witness');
  const e=JSON.parse(value);
  check(V6_HEADER_FIELDS.every(k=>Object.hasOwn(e,k))&&key(e.id)&&address(e.contract)===ledger&&
   ['policy','repository','problem','branch'].every(k=>e[k]===primary[k])&&
   e.branch==='research'&&e.evidence_kind==='formal'&&e.verification==='verified'&&!e.ratchet&&
   [e.github_author_id,e.pr].every(n=>Number.isSafeInteger(n)&&n>0)&&
   [e.claim_digest,e.statement_hash,e.bundle_hash,e.artifact_hash,e.proposition_hash].every(hex)&&
   typeof e.artifact_path==='string'&&e.artifact_path,'Invalid batch witness identity');
  return {...e,wallet:address(e.wallet)};
 });
 check(primary.id===id&&['id','wallet','pr','github_author_id','claim_digest','statement_hash',
  'bundle_hash','artifact_hash','proposition_hash','artifact_path'].every(k=>
    new Set(items.map(e=>e[k])).size===items.length),'Conflicting batch witness identities');
 return items.map(e=>e.id);
}

export function checkFastImport({method,args},entry,ledger,juries){
 check(method==='accept_batch'&&Array.isArray(args)&&args.length===2&&
  same(args[0],fastWitnessKeys(args[1],entry,ledger,juries)),'Wrong ordered batch import');
}

// The whole ordered group is a trusted journal input. Membership in the fresh
// or settlement group of advance_juries provides no evidence of an import.
function checkImport({method,args},id,evidenceJSON){
 if(method==='accept_jury'){
  check(same(args,[id,evidenceJSON]),'Wrong single import');
  return;
 }
 const pair=method==='accept_pair';
 check((pair||method==='advance_juries')&&Array.isArray(args)&&args.length===(pair?2:7)&&
  args.every(group=>Array.isArray(group)&&group.length<=2&&group.every(s=>typeof s==='string'&&s.length)),
  'Invalid import method or columns');
 const [finished,witnesses,fresh=[],next=[],settled=[],heads=[],merges=[]]=args;
 const ids=[...finished,...fresh,...settled];
 check((pair?finished.length===2:fresh.length+settled.length>0)&&ids.every(key)&&new Set(ids).size===ids.length&&
  finished.length===witnesses.length&&fresh.length===next.length&&settled.length===heads.length&&heads.length===merges.length&&
  [...heads,...merges].every(c=>/^[0-9a-f]{40}$/.test(c)&&!/^0+$/.test(c)),'Invalid import groups');
 const index=finished.indexOf(id);
 check(index>=0&&witnesses[index]===evidenceJSON,'Claim absent from finished imports or wrong witness');
 for(const [keys,values] of [[finished,witnesses],[fresh,next]]){
  check(values.every((s,i)=>Buffer.byteLength(s)<=65536&&JSON.parse(s)?.id===keys[i]),'Mismatched import witnesses');
 }
}

async function transaction(client,sender,hash,destination,method,args){
 const tx=await client.getTransaction({hash});
 check(address(tx?.from_address)===sender,'Wrong jury transaction sender');
 for(const field of ['chain_id','chainId']){
  // genlayer-js creates an own chainId property with value undefined
  // when Studio omits it. The connected chain is checked independently.
  if(Object.hasOwn(tx,field)&&tx[field]!==undefined)
   check([61999,'61999'].includes(tx[field]),'Wrong receipt chain');
 }
 verifyReceipt(tx,{hash,address:destination,method,args,independent:['judge','adjudicate','review_impact'].includes(method)});
 // verifyReceipt binds the method and arguments. Also reject extra kwargs,
 // duplicate keys or ambiguous method aliases in the original wire encoding.
 const raw=tx.data.calldata.raw;
 check((raw instanceof Uint8Array||Array.isArray(raw)&&raw.every(n=>Number.isInteger(n)&&n>=0&&n<=255))&&
  ['','method'].some(field=>Buffer.from(raw).equals(abi.calldata.encode({[field]:method,args}))),
  'Unexpected jury calldata');
 return tx;
}
export {transaction as verifyJuryTransaction};

function checkVerdict(id,vote,stored){
 const fields=['novelty','significance','reusability'];
 const {accept,reason,evidence_refs}=vote;
 const chars=typeof reason==='string'?[...reason]:[];
 check(same(Object.keys(vote).sort(),[...fields,'accept','reason','evidence_refs'].sort())&&typeof accept==='boolean'&&
  chars.length>=20&&chars.length<=4000&&Array.isArray(evidence_refs)&&evidence_refs.length<=12&&
  evidence_refs.includes(id)&&evidence_refs.every(key),'Invalid round-zero jury verdict');
 const expected={accept,evidence_refs,reason_hash:digest(reason),reason_excerpt:chars.slice(0,600).join('')};
 let total=0;
 for(const field of fields){
  const n=vote[field];
  check([0,1,2,3,'0','1','2','3'].includes(n)&&(!accept||Number(n)>0),'Invalid jury merit band');
  total+=Number(n);
  expected[field]=typeof stored?.[field]==='string'?String(n):Number(n);
 }
 // Compare the compact V6 record only. This never grants or settles credit.
 expected.award=accept?String(MERIT_BAND_CURVE[total]):'0';
 check(same(stored,expected),'Ledger verdict differs from finalized jury result');
}

/**
 * Supply the reviewed deployment, an already authenticated claim, its pinned
 * round-zero route and the two journaled hashes plus the entire import call.
 * Receipts and views are fetched afresh. A finalized import starts a challenge
 * window. The returned native status is never promoted to merge authorization.
 */
export const verifyFinalizedJuryDecision=input=>verifyJuryHistory(input,false);
// This result only authenticates the assignment and the original import.
// A later round must have its own independent V6 receipt before a merge.
export const verifyJuryAppealOrigin=input=>verifyJuryHistory(input,true);
async function verifyJuryHistory({client,...input},appeal){
 const {chainId,ledger:target,pool:registry,sender:executor,juries:slots,policy,id,claim,evidenceJSON,
  route,judgeTx,importTx,importCall,ledgerHash=FAST_JURY_LEDGER_HASH}=structuredClone(input);
 const fast=registry===null,ledger=address(target),pool=fast?null:address(registry),sender=address(executor);
 check(Array.isArray(slots)&&slots.length>=2&&slots.length<=4,'Expected two to four juries');
 const juries=slots.map(address);
 check(new Set([ledger,pool,sender,...juries]).size===juries.length+3,'Distinct pilot addresses required');
 check(chainId===61999&&key(id)&&hex(policy)&&claim.policy===policy,'Wrong pilot chain, claim or policy');
 const {binding,reservation,args}=juryCandidate({id,claim,evidenceJSON},ledger,pool);
 const e=JSON.parse(evidenceJSON);
 check(V6_HEADER_FIELDS.every(k=>Object.hasOwn(e,k))&&e.branch==='research'&&
  ['policy','repository','problem','branch','pr','head','base','wallet'].every(k=>e[k]===claim[k])&&
  (claim.version!==4||e.protocol_commit===claim.protocol_commit),'Wrong signed claim header');
 const {jury,context}=route;
 check(juries.includes(jury)&&hex(context)&&same(route,{...binding,jury,context,round:0}),'Wrong pinned jury route');
 check(txHash(judgeTx)&&txHash(importTx)&&judgeTx.toLowerCase()!==importTx.toLowerCase(),'Distinct jury and import hashes required');
 if(fast)checkFastImport(importCall,{id,evidenceJSON},ledger,juries);
 else checkImport(importCall,id,evidenceJSON);
 check(await client.getChainId()===chainId,'Wrong Studio chain');
 const view=async(address,functionName,...args)=>normalize(await client.readContract({
  address,functionName,args,transactionHashVariant:'latest-final',
 }));
 if(!fast)check(same(await view(pool,'members'),[ledger])&&await view(pool,'get_executor')===sender&&
  same(await view(pool,'reservation',ledger,id),reservation),'Unexpected pool or reservation');
 check(same(await view(jury,'binding'),{ledger,executor:sender}),'Unexpected jury binding');
 await transaction(client,sender,judgeTx,jury,'judge',args);
 await transaction(client,sender,importTx,ledger,importCall.method,importCall.args);
 const {verdict,round:voteRound,...result}=await view(jury,'result',id);
 check(zero(voteRound)&&same({...result,round:0},route),'Wrong finalized jury result route');
 if(fast)check(singleJuryLedger(ledgerHash)&&(await view(ledger,'get_upgrade_state'))?.current_code_hash===ledgerHash,
  'Unexpected single-ledger jury code');
 // The final read binds every mutable input to one finalized ledger state.
 // Never cache this snapshot across checks or reconstruct it from older calls.
 const snapshot=await view(ledger,'jury_settlement',id);
 check(snapshot&&same(Object.keys(snapshot).sort(),['get','get_config','jury_assignment','jury_config','jury_enrolled']),
  'Incomplete jury settlement snapshot');
 const config=snapshot.get_config;
 check([6,'6'].includes(config.version)&&address(config.executor)===sender&&
  ['policy','repository','problem','branch'].every(k=>config[k]===e[k])&&
  same(snapshot.jury_config,fast?{juries}:{pool,juries})&&snapshot.jury_enrolled===true,
  'Unexpected ledger configuration or unenrolled claim');
 const {status,round,...assignment}=snapshot.jury_assignment;
 check(status==='consumed'&&zero(round)&&same({...assignment,round:0},route),'Unconsumed or changed jury assignment');
 const record=requireOpenRecord(snapshot.get,evidenceJSON,{protocolVersion:6});
 const provenance={mode:e.provenance.mode,references:e.provenance.sources.map(s=>s.reference)};
 check(same(record.evidence.provenance,provenance)&&
  same(Object.keys(record.evidence).sort(),[...V6_HEADER_FIELDS,'verified_trunk_dependencies','provenance'].sort()),
  'Wrong compact evidence header');
 const deadline=Number(record.deadline);
 if(appeal){
  const round=Number(record.round),pending=record.status==='challenged';
  check([1,2].includes(round)&&[round,String(round)].includes(record.round)&&
   ['challenged','provisional','approved','rejected','credited'].includes(record.status)&&
   !record.superseded&&Array.isArray(record.challenges)&&record.challenges.length===round&&
   Array.isArray(record.challenge_reviews)&&record.challenge_reviews.length===round-Number(pending)&&
   Number(record.adjudication_finished_round)===round-Number(pending)&&
   Number.isSafeInteger(deadline)&&deadline>0,'Expected a recorded V6 challenge after import');
  if(pending&&round===1)checkVerdict(id,verdict,record.verdict);
  return {id,round,judgeTx,importTx};
 }
 check(zero(record.round)&&zero(record.adjudication_started_round)&&zero(record.adjudication_finished_round)&&
  same(record.challenges,[])&&same(record.challenge_reviews,[])&&!record.superseded&&
  Number.isSafeInteger(deadline)&&deadline>0&&[deadline,String(deadline)].includes(record.deadline)&&
  (record.status==='provisional'||(verdict.accept?['approved','credited'].includes(record.status):record.status==='rejected')),
  'Missing or superseded round-zero decision');
 checkVerdict(id,verdict,record.verdict);
 return {id,route,judgeTx,importTx,status:record.status,deadlineSeconds:deadline,accept:verdict.accept};
}
