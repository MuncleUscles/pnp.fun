import fs from 'node:fs';
import {isAddress} from 'viem';
import {abi} from 'genlayer-js';
import {openLedgerPolicies,parseProblemJSON,readProblemFile,sha256,stableJSON} from './open-research.mjs';
import {validateNativeDeploymentReceipt} from './deployment-receipt.mjs';
import {digest} from './security.mjs';
import {confirmedUndetermined} from '../github/review-transaction.mjs';
import {clientFor,read,STUDIO_CLIENT_ENDPOINT} from '../github/runtime.mjs';

export function intakeConfig(problem){
 const d=problem.deployment;
 return {version:"wallet-intake-v1",problem:d.problem,repository:d.repository,ledger:d.contract,policy:problem.policyHash};
}

export function walletRequest(candidate,previous=''){
 return {method:previous?'request_retry':'submit',args:[digest(candidate.claim),candidate.claim.pr,candidate.commentId,...(previous?[previous]:[])]};
}

const verifiedByClient=new WeakMap();
const verifyingByClient=new WeakMap();
const verifiedByEndpoint=new WeakMap();
const verifyingByEndpoint=new WeakMap();
const FALLBACK_FETCH={};

function ensureNestedMap(store,owner){
 let map=store.get(owner);
 if(!map){map=new Map();store.set(owner,map);}
 return map;
}

function verifyStores(client,intakeKey){
 const endpoint=client?.[STUDIO_CLIENT_ENDPOINT];
 if(typeof endpoint==='string'&&endpoint){
  const fetchKey=typeof globalThis.fetch==='function'?globalThis.fetch:FALLBACK_FETCH;
  return {
   verified:ensureNestedMap(verifiedByEndpoint,fetchKey),
   verifying:ensureNestedMap(verifyingByEndpoint,fetchKey),
   key:`${endpoint}|${intakeKey}`,
  };
 }
 if(!client||typeof client!=='object'){
  return {verified:new Map(),verifying:new Map(),key:intakeKey};
 }
 return {
  verified:ensureNestedMap(verifiedByClient,client),
  verifying:ensureNestedMap(verifyingByClient,client),
  key:intakeKey,
 };
}

export function walletIntake(problem,client=clientFor()){
 const d=parseProblemJSON(readProblemFile(problem.root,'.open-math/wallet-intake.json'));
 // The intake stores the policy hash of the day it was deployed and cannot change it. It holds only
 // (wallet, claim digest, PR, comment) requests, so any policy of this ledger's own lineage (current or a
 // reviewed prior policy) is accepted; a rotation must not orphan requests already sent to it.
 const deployedPolicy=d.config?.policy;
 if(!openLedgerPolicies(problem).includes(deployedPolicy))throw Error('Wallet intake deployment does not match the reviewed track');
 const config={...intakeConfig(problem),policy:deployedPolicy};
 const codeHash=sha256(fs.readFileSync(new URL('../contracts/wallet_intake.py',import.meta.url)));
 const configKey=stableJSON(config);
 if(d.chainId!==61999||!isAddress(d.contract)||!isAddress(d.deployer)||!/^0x[a-f0-9]{64}$/.test(d.deploymentTx)||
    d.codeHash!==codeHash||stableJSON(d.config)!==configKey)throw Error('Wallet intake deployment does not match the reviewed track');
 const intakeKey=`${d.contract.toLowerCase()}|${d.deploymentTx.toLowerCase()}|${d.codeHash}|${configKey}`;
 async function verify(){
  if(Number(await client.getChainId())!==61999)throw Error('GenLayer Studio testnet (Studionet) chain ID 61999 required');
  const receipt=await client.getTransaction({hash:d.deploymentTx});
  validateNativeDeploymentReceipt(receipt,{hash:d.deploymentTx,sender:d.deployer,codeHash,config});
  const address=receipt.data?.contract_address||receipt.to_address;
  if(!address||address.toLowerCase()!==d.contract.toLowerCase()||stableJSON(await read(client,d.contract,'get_config',[]))!==configKey)
   throw Error('Native wallet intake address or configuration mismatch');
 }
 async function ensureVerified(){
  const {verified,verifying,key}=verifyStores(client,intakeKey);
  if(verified.get(key)===true)return;
  let pending=verifying.get(key);
  if(!pending){
   pending=verify().then(()=>{
    verified.set(key,true);
   }).finally(()=>{
    if(verifying.get(key)===pending)verifying.delete(key);
   });
   verifying.set(key,pending);
  }
  return pending;
 }
 return {contract:d.contract,verify:ensureVerified,async has(candidate,prior=''){
  await ensureVerified();
  const args=[candidate.claim.wallet,digest(candidate.claim),candidate.claim.pr,candidate.commentId,prior];
  const exists=await read(client,d.contract,'has_request',args);
  if(typeof exists!=='boolean')throw Error('Invalid finalized intake response');
  return exists;
 },async canRetry(candidate,hash,round){
  await ensureVerified();
  return retryableReview(client,problem,config.ledger,candidate,hash,round);
 }};
}

// A shard retry has a separate authority and cannot be requested by the
// serial worker's canRetry path. Keep pilot imports off ordinary wallet flows.
export async function canRetryShard(input){
 const {canRetryShard:check}=await import('../github/jury-retry-check.mjs');
 return check(input);
}

const calldataArgs=receipt=>{
 const decoded=abi.calldata.decode(Uint8Array.from(receipt?.data?.calldata?.raw||[]));
 return decoded instanceof Map?decoded.get('args'):decoded?.args;
};

// ResearchV5 adjudicate(cid, round) has two arguments. ResearchV6 adjudicate(cid, round, evidence_json)
// carries the full evidence witness as a third argument, so the retry check must recover it from the
// receipt calldata and bind it to the ledger's finalized evidence digest before confirming the call.
export async function retryableReview(client,problem,ledger,candidate,hash,round){
 const receipt=await client.getTransaction({hash});
 const expected={hash,address:ledger,sender:problem.deployment.executor};
 if(problem.deployment?.protocolVersion!==6)return confirmedUndetermined(receipt,{...expected,args:[candidate.id,round]});
 let evidenceJson;
 try{evidenceJson=calldataArgs(receipt)?.[2];}catch{return false;}
 if(typeof evidenceJson!=='string')return false;
 const record=await read(client,ledger,'get',[candidate.id]);
 if(!record||typeof record!=='object'||sha256(evidenceJson)!==record.evidence_digest)return false;
 return confirmedUndetermined(receipt,{...expected,args:[candidate.id,round,evidenceJson]});
}
