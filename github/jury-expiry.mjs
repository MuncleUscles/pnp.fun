// Require the compatible build's native round-zero
// guard on release_unmerged. The original V6 accepts challenged claims and
// cannot rule out a challenge arriving between preflight and execution.
import {isDeepStrictEqual as same} from 'node:util';
import {abi} from 'genlayer-js';
import {digest} from '../src/security.mjs';
import {normalize,verifyReceipt} from '../src/studio.mjs';
import {expireStaleUnmergedClaim} from './claim-recovery.mjs';
import {openClaimLive,staleOpenRecoveryPR} from './open-select.mjs';
import {requireOpenRecord} from './open-worker.mjs';
import {checkFastImport,fastWitnessKeys,verifyFinalizedJuryDecision,verifyJuryAppealOrigin} from './jury-authority.mjs';
import {juryCandidate} from './parallel-jury.mjs';
import {FAST_JURY_LEDGER_HASH,CONTINUOUS_JURY_LEDGER_HASH,singleJuryLedger,juryLedgerDeployment} from '../src/open-research.mjs';

const active = new Set();
const zero = n => n===0 || n==='0';
const hash = h => typeof h==='string' && /^0x[0-9a-f]{64}$/i.test(h) && !/^0x0{64}$/.test(h);
const address = a => typeof a==='string' && /^0x[0-9a-f]{40}$/.test(a) && !/^0x0{40}$/.test(a);
function check(ok,message) { if (!ok) throw Error(message); }

async function exact(client,sender,address,{hash:txHash,method,args},independent=false) {
  check(hash(txHash),'Missing jury transaction hash');
  const tx = await client.getTransaction({hash:txHash});
  check(tx?.from_address?.toLowerCase()===sender &&
    [tx.chainId,tx.chain_id].every(c => c===undefined || [61999,'61999'].includes(c)),
    'Wrong jury transaction sender or chain');
  verifyReceipt(tx,{hash:txHash,address,method,args,independent});
  const raw = tx.data.calldata.raw;
  check((raw instanceof Uint8Array || Array.isArray(raw) && raw.every(n => Number.isInteger(n) && n>=0 && n<=255)) &&
    ['','method'].some(field => Buffer.from(raw).equals(abi.calldata.encode({[field]:method,args}))),
    'Unexpected jury transaction calldata');
}

function registrationShape({registration,claim:entry,index,jury,review},ledger,pool,juries,ledgerHash){
  const {method,args}=registration;
  check((pool===null||address(pool)) && same(registration,{hash:registration.hash,method,args}) &&
    hash(registration.hash) && Array.isArray(args) && args.length===1,'Invalid jury registration or pool');
  if(pool===null){
    check(method==='register_and_assign','Expected atomic jury registration');
    const ids=fastWitnessKeys(args[0],entry,ledger,juries);
    // The refilling ledger assigns each ID to the least occupied shard.
    // Bind its route to the finalized assignment below, never to a free-slot guess.
    const assigned=ledgerHash===CONTINUOUS_JURY_LEDGER_HASH?review?.route?.jury:juries[index];
    check(Number.isSafeInteger(index)&&ids[index]===entry.id&&juries.includes(assigned)&&
      (jury===undefined||jury===assigned),'Wrong ordered jury registration');
    const {binding}=juryCandidate(entry,ledger,null);
    if(review){
      check(same(review.route,{...binding,jury:assigned,context:review.route.context,round:0}),
        'Wrong registered jury slot');
      checkFastImport(review.importCall,entry,ledger,juries);
      const imported=review.importCall.args[1];
      check(same(args[0].filter(s=>imported.includes(s)),imported),'Import outside ordered registration');
    }
    return;
  }
  const values=method==='register_jury_pair'?args?.[0]:args;
  check(['register_jury','register_jury_pair'].includes(method)&&
    Array.isArray(values)&&values.length===(method==='register_jury'?1:2)&&
    values.includes(entry.evidenceJSON)&&values.every(s=>typeof s==='string'&&Buffer.byteLength(s)<=65536&&
      typeof JSON.parse(s)?.id==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,99}$/.test(JSON.parse(s).id))&&
    new Set(values.map(s=>JSON.parse(s).id)).size===values.length,'Invalid single or paired jury registration');
}

async function fastConfiguration(view,juries,ledgerHash){
  check(singleJuryLedger(ledgerHash)&&(await view('get_upgrade_state'))?.current_code_hash===ledgerHash&&
    same(await view('jury_config'),{juries}),'Unexpected single-ledger jury code or configuration');
}

// On the atomic route a single finalized snapshot checks both configuration
// and the worker's next record. A subsequent settlement still re-reads both.
export async function verifyJuryRegistration({event,client,ledger,verifier,pool,juries,sender,policy,ledgerHash=FAST_JURY_LEDGER_HASH}){
  const saved=structuredClone(event);
  const slots=structuredClone(juries);
  registrationShape(saved,ledger,pool,slots,ledgerHash);
  check(await client.getChainId()===61999,'Invalid jury registration chain');
  await exact(client,verifier,ledger,saved.registration);
  let current;
  if(pool===null){
    check(Array.isArray(slots)&&slots.length>=2&&slots.length<=4&&
      [ledger,sender,verifier,...slots].every(address)&&new Set([ledger,sender,verifier,...slots]).size===3+slots.length,
      'Distinct single-ledger operators required');
    const view=async (functionName,...args)=>normalize(await client.readContract({
      address:ledger,functionName,args,transactionHashVariant:'latest-final',
    }));
    check(singleJuryLedger(ledgerHash)&&(await view('get_upgrade_state'))?.current_code_hash===ledgerHash,
      'Unexpected single-ledger registration code');
    const {id,claim,evidenceJSON}=saved.claim;
    const snapshot=await view('jury_settlement',id);
    const config=snapshot.get_config;
    check([6,'6'].includes(config.version)&&config.verifier?.toLowerCase()===verifier&&
      config.executor?.toLowerCase()===sender&&config.policy===policy&&
      ['problem','policy','repository','branch'].every(k=>config[k]===claim[k])&&
      same(snapshot.jury_config,{juries:slots})&&snapshot.jury_enrolled===true,
      'Wrong single-ledger registration configuration');
    const {status,round,...route}=snapshot.jury_assignment;
    check(status==='consumed'&&zero(round)&&same({...route,round:0},saved.review.route),
      'Wrong single-ledger registration assignment');
    current=requireOpenRecord(snapshot.get,evidenceJSON,{protocolVersion:6});
  }
  check(same(saved,event)&&same(slots,juries),'Changed jury registration event');
  return current;
}

/**
 * Supply the authenticated stream event and the original deployment and
 * report under the executor lock. tx is the durable V6 journaled callback.
 * The release plan binds the original proof. Only the transaction journal
 * marks a possible broadcast. No GitHub writes.
 */
export async function expireJuryIfStale({rehearsal,deployment,event,ledger,pool,juries,sender,verifier,policy,chainId,appealRound=0,
  client,github,report,save,tx}) {
  const fast=pool===null;
  const ledgerHash=deployment?.codeHash??FAST_JURY_LEDGER_HASH;
  const live=juryLedgerDeployment(deployment)&&deployment.contract.toLowerCase()===ledger&&
    singleJuryLedger(deployment.codeHash)===fast&&
    deployment.repository===github.repository&&deployment.verifier.toLowerCase()===verifier&&
    deployment.executor.toLowerCase()===sender&&report.juryCanary;
  check((rehearsal===true||live) && chainId===61999 && typeof save==='function' && typeof tx==='function' &&
    (fast||address(pool)) && Array.isArray(juries) && juries.length>=2 && juries.length<=4 &&
    [ledger,verifier,sender,...juries].every(address) &&
    new Set([ledger,verifier,sender,pool,...juries]).size===4+juries.length,
    'Compatible jury deployment or isolated rehearsal and distinct operators required');
  if(live&&!fast){
    const state=normalize(await client.readContract({address:ledger,functionName:'get_upgrade_state',args:[],
      transactionHashVariant:'latest-final'}));
    check(state.current_code_hash===deployment.codeHash,'Unexpected jury expiry contract');
  }
  const snapshot = structuredClone(event);
  const {claim:entry,review,registration} = snapshot;
  const {id,claim,evidenceJSON} = entry;
  const {github_author_id:authorId} = JSON.parse(evidenceJSON);
  const {route,judgeTx,importTx,importCall} = review;
  registrationShape(snapshot,ledger,pool,juries,ledgerHash);
  check(same(review,{route,judgeTx,importTx,importCall}) && same(importCall,{method:importCall.method,args:importCall.args}),
    'Invalid jury review or import');
  check([0,1,2].includes(appealRound),'Invalid jury release round');
  const appealTx=report.transactions['adjudicate-r'+appealRound]?.hash;
  const releaseMethod=appealRound?'release_jury_unmerged':'release_unmerged';
  const pin = structuredClone({ledger,pool,juries,sender,verifier,policy,chainId,review,registration,
    ...(appealRound?{appealRound,appealTx}:{})});
  const prior = structuredClone(report.juryExpiry);
  const planned = Object.hasOwn(report,'juryExpiry');
  const journaled = Object.hasOwn(report.transactions,'expire');
  const savedStage = structuredClone(report.transactions.expire);
  const binding = {id,chainId,repository:claim.repository,pr:claim.pr,head:claim.head,base:claim.base,evidenceJSON};
  function bound() {
    check(github.repository===claim.repository && same(event.claim,entry) && same(event.review,review) &&
      (!fast || (snapshot.index===event.index && snapshot.jury===event.jury)) &&
      same(event.registration,registration) && same(juries,pin.juries) &&
      (!report.juryRegistration || same(report.juryRegistration,registration)) &&
      typeof report.contract==='string' && report.contract.toLowerCase()===ledger &&
      Object.entries(binding).every(([k,v]) => report[k]===v) && (!report.claim || same(report.claim.claim,claim)) &&
      (!report.jurySettlement || same(report.jurySettlement.review,review)) &&
      (!report.jurySettlement?.registration || same(report.jurySettlement.registration,registration)) &&
      (!appealRound || (hash(appealTx) && same(report.juryOrigin,review) &&
        report.transactions['adjudicate-r'+appealRound]?.hash===appealTx)) &&
      !Object.keys(report.transactions).some(s => s==='register' || /^(begin-)?adjudicate-/.test(s) &&
        ![1,2].some(r=>r<=appealRound && (s==='adjudicate-r'+r||s==='begin-adjudicate-r'+r))) &&
      !report.mergeIntent && !report.mergeCommit && !report.juryConfirmation && !report.transactions.merge &&
      (!planned || same(prior?.pin,pin)) && !report.recordAcceptedOnly,
      'Changed jury expiry binding or competing merge');
  }
  bound();
  check(planned || !journaled,'Unknown release journal');
  const view = async (functionName,...args) => normalize(await client.readContract({
    address:ledger,functionName,args,transactionHashVariant:'latest-final',
  }));
  async function registrationProof() {
    check(await client.getChainId()===61999 && (await view('get_config')).verifier?.toLowerCase()===verifier,
      'Wrong jury registration verifier');
    if(fast)await fastConfiguration(view,pin.juries,ledgerHash);
    await exact(client,verifier,ledger,registration);
    if(appealRound)await exact(client,sender,ledger,{hash:appealTx,method:'adjudicate',args:[id,appealRound,evidenceJSON]},true);
  }
  let observedStatus;
  async function readRecord() {
    const record = requireOpenRecord(await view('get',id),evidenceJSON,{protocolVersion:6});
    check([record.round,record.adjudication_started_round,record.adjudication_finished_round].every(n=>
      n===appealRound||n===String(appealRound)) &&
      [record.challenges,record.challenge_reviews].every(a=>Array.isArray(a)&&a.length===appealRound) && !record.superseded &&
      ['provisional','approved','expired'].includes(record.status),'Invalid current jury round or status');
    observedStatus = record.status;
    return record;
  }
  const stale = pr => staleOpenRecoveryPR({github,candidate:entry,pr,authorId,deployment:{repository:claim.repository}});
  async function release(reason) {
    // Saving a plan precedes the journal's first signing intent. If interrupted
    // in between, repeat the full stale-PR proof before a first send. Even a
    // missing journal cannot authorize another release after native expiry.
    const recovery = journaled || observedStatus==='expired';
    let intent = prior;
    if (!recovery) {
      // Capture the same last finalized record the dual-receipt verifier reads.
      let before;
      const reader = {
        getChainId:() => client.getChainId(),getTransaction:q => client.getTransaction(q),
        readContract:async req => {
          const value = await client.readContract(req);
          if (req.functionName==='jury_settlement') before = normalize(value)?.get;
          return value;
        },
      };
      const verify=appealRound?verifyJuryAppealOrigin:verifyFinalizedJuryDecision;
      const proof=await verify({client:reader,ledger,pool,juries:pin.juries,sender,policy,chainId,ledgerHash,
        id,claim,evidenceJSON,route,judgeTx,importTx,importCall});
      check(!appealRound || proof.round===appealRound,'Changed jury appeal before release');
      check(['provisional','approved'].includes(before.status),'Only active jury records can expire');
      bound();
      intent = {pin,reason,before:digest(before)};
      if (planned) {
        check(same(prior,intent) && same(report.juryExpiry,prior),'Changed unsent release plan');
      } else {
        check(!Object.hasOwn(report,'juryExpiry'),'Unexpected release plan');
        report.juryExpiry = structuredClone(intent);
        await save();
      }
    } else {
      // Expired is intentionally outside merge authority. Reconcile only the
      // exact saved release and immutable calls, with no signing permission.
      check(prior.reason===reason && same(report.juryExpiry,prior),'Changed saved release');
      await exact(client,sender,route.jury,{hash:judgeTx,method:'judge',args:[id,evidenceJSON]},true);
      await exact(client,sender,ledger,{hash:importTx,method:importCall.method,args:importCall.args});
    }
    if (!recovery) {
      check(await stale(await github.pr(claim.pr)),'Jury PR is no longer stale');
      const config = await view('get_config');
      check(config.policy===policy && config.executor?.toLowerCase()===sender &&
        config.verifier?.toLowerCase()===verifier,'Changed jury release configuration');
    }
    const {status,round,...assignment} = await view('jury_assignment',id);
    check(status==='consumed' && zero(round) && same({...assignment,round:0},route) &&
      await view('jury_enrolled',id)===true,'Unbound jury release');
    if(fast)await fastConfiguration(view,pin.juries,ledgerHash);
    const current = await readRecord();
    bound();
    check(same(report.juryExpiry,intent) &&
      (digest(current)===intent.before || (recovery && current.status==='expired')),
      'Changed release intent or jury record');
    const call = appealRound?[id,appealRound,reason]:[id,reason];
    const saved = report.transactions.expire;
    check(Object.hasOwn(report.transactions,'expire')===journaled && same(saved,savedStage),'Changed release journal');
    const result = saved?.receipt ? saved.hash : await tx('expire',releaseMethod,[...call],recovery);
    check(hash(result) && report.transactions.expire?.hash===result,'Missing journaled release hash');
    await exact(client,sender,ledger,{hash:result,method:releaseMethod,args:call});
    const record = await readRecord();
    const {status:final,expiration_reason,...rest} = record;
    bound();
    check(same(report.juryExpiry,intent) && final==='expired' && expiration_reason===reason &&
      ['provisional','approved'].some(status => digest({...rest,status})===intent.before),
      'Native jury expiry was not confirmed');
    report.record = record;
    report.status = record.status;
    await save();
  }

  check(!active.has(ledger),'Ledger expiry already active');
  active.add(ledger);
  try {
    const pr = await github.pr(claim.pr);
    if (!planned && !await stale(pr)) return false;
    return await expireStaleUnmergedClaim({pr,claim,registered:true,expirationStarted:planned,
      isValidOpenClaimOnBranch:({pr}) => openClaimLive({github,claim,pr}),
      confirmRegistration:registrationProof,readRecord,release});
  } finally { active.delete(ledger); }
}
