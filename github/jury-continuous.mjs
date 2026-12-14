// Single-ledger pilot. The caller holds the cross-process lock, supplies
// finalized views and shares one journaled writer with the import outbox.
// The queue is speculative. Only a pinned, revalidated group can be signed.
import {isDeepStrictEqual as same} from 'node:util';
import {planJuryGroups} from './jury-pipeline.mjs';
import {checkedJuryResult,readSingleJury} from './jury-stream.mjs';
import {juryCandidate} from './parallel-jury.mjs';
import {safeError} from './open-worker.mjs';

const running = new Set();
const address = a => typeof a==='string' && /^0x[0-9a-f]{40}$/.test(a) && !/^0x0+$/.test(a);
const finalized = tx => tx?.receipt && typeof tx.hash==='string' && /^0x[0-9a-f]{64}$/i.test(tx.hash) && !/^0x0+$/.test(tx.hash);
const zero = n => n===0 || n==='0';
function check(ok,message) { if (!ok) throw Error(message); }

// Keep the complete ordered prefix, including imports awaiting settlement,
// in the conflict set for this bounded job. The queue also checks held peers.
function independent(ledger,claims) {
  check(!planJuryGroups({ledger,pool:null,claims}).held.length,'Conflicting or incomplete jury claims');
  const wallets=new Set(), prs=new Set(), directions=new Set();
  for (const {claim,evidenceJSON} of claims) {
    const {research_direction:direction}=JSON.parse(evidenceJSON);
    const wallet=claim.wallet?.toLowerCase();
    check(address(wallet) && Number.isSafeInteger(claim.pr) && claim.pr>0 &&
      typeof direction==='string' && direction.trim() && !directions.has(direction) &&
      !wallets.has(wallet) && !prs.has(claim.pr),'Independent wallets, PRs and research directions required');
    wallets.add(wallet);
    prs.add(claim.pr);
    directions.add(direction);
  }
}

// A crash can leave only the final registration without all its judge plans.
// Validate the whole prefix before recovering anything, including route order.
function restore(journal,identity) {
  const {ledger,juries,maxClaims}=identity;
  const {claims,steps}=journal;
  check(same(journal.identity,identity) && Array.isArray(claims) && claims.length<=maxClaims &&
    Array.isArray(steps) && steps.length<=2*claims.length,'Changed or malformed continuous jury journal');
  independent(ledger,claims);
  const groups=[];
  let cursor=0;
  for (let i=0;i<steps.length;) {
    const step=steps[i++], ids=step?.ids;
    check(Array.isArray(ids) && ids.length>0 && ids.length<=juries.length && same(step,{op:'register',ids}) &&
      same(ids,claims.slice(cursor,cursor+ids.length).map(c=>c.id)),'Changed continuous jury registration order');
    const group=[];
    for (const id of ids) {
      const index=cursor++, claim=claims[index];
      const job={claim,index,...juryCandidate(claim,ledger,null)};
      if (i<steps.length) {
        const next=steps[i++], route=next?.route;
        check(same(next,{op:'judge',ids:[id],route}) && juries.includes(route?.jury) &&
          typeof route.context==='string' && /^[a-f0-9]{64}$/.test(route.context) &&
          same(route,{...job.binding,jury:route.jury,context:route.context,round:0}),'Changed continuous jury vote plan');
        job.route=route;
        job.pinned=true;
      }
      group.push(job);
    }
    groups.push(group);
  }
  check(cursor===claims.length,'Unpinned continuous jury claims');
  return groups;
}

/**
 * take({limit,ahead,wait:'first'}) returns up to limit freshly eligible entries, or [].
 * beforeRegistration(ids,entries) arms and verifies the exact pinned group.
 * onVote persists a deduplicated import handoff before resolving, without
 * waiting for import or settlement. waitForSlot waits for ONE such import
 * and returns false when none is running. The caller resumes and flushes
 * the outbox independently. A stop prevents admissions and drains votes.
 */
export async function runContinuousJury({ledger,pool=null,juries,write,view,load,save,beforeRegistration,take,
  maxClaims=32,onVote,waitForSlot,signal,enabled=true,whenIdle,observeRefill,refillState}) {
  check(pool===null && Array.isArray(juries) && juries.length>=2 && juries.length<=4 &&
    [ledger,...juries].every(address) && new Set([ledger,...juries]).size===1+juries.length &&
    typeof enabled==='boolean' && Number.isSafeInteger(maxClaims) && maxClaims>=1 && maxClaims<=32,
    'Expected one ledger, two to four juries and at most 32 claims');
  check([write,view,load,save,beforeRegistration,take,onVote,waitForSlot].every(fn=>typeof fn==='function'),
    'Expected prepared queue, durable journals, finalized views and import outbox');
  check(!running.has(ledger),'Continuous jury already active');
  running.add(ledger);
  try {
    const identity=structuredClone({ledger,pool,juries,maxClaims});
    return await schedule({identity,write,view,load,save,beforeRegistration,take,onVote,waitForSlot,signal,enabled,whenIdle,observeRefill,refillState});
  } finally { running.delete(ledger); }
}

async function schedule({identity,write,view,load,save,beforeRegistration,take,onVote,waitForSlot,signal,enabled,whenIdle,observeRefill,refillState}) {
  const {ledger,juries,maxClaims}=identity;
  const key=ledger+':continuous:v1';
  const journal=structuredClone(await load(key) ?? {identity,claims:[],steps:[]});
  const groups=restore(journal,identity);
  const jobs=new Map(groups.flat().map(job=>[job.id,job]));
  const persist=()=>save(key,structuredClone(journal));
  const pending=new Set(), rows=[];
  const stopped=()=>!enabled || signal?.aborted===true;
  const snapshot=job=>readSingleJury({view,ledger,juries},job);
  // At most 64 empty probes plus one observation per fresh group. No
  // claim identifiers, replay timings, or observer promises on the job path.
  let probes=0,freeSlots;
  function observe(sample,taken,writeAt,finalAt) {
    if (!sample || (!taken && probes++>=64)) return;
    const {at,limit,depth,hold,oldestReadyAt,recheckAt,takenAt}=sample;
    const event={freeSlots,limit,depth,taken,takeMs:Math.round(takenAt-at)};
    if (!taken) event.hold=hold??(limit?'empty':'capacity');
    if (recheckAt!==undefined) event.waitForPrefixMs=Math.round(recheckAt-at);
    if (writeAt!==undefined) {
      // write() includes journal, history, signing, broadcast and receipt
      // checks. Neither endpoint here is a broadcast or chain timestamp.
      event.pinAndArmMs=Math.round(writeAt-takenAt);
      event.writeCallToObservedFinalityMs=finalAt===undefined?null:Math.round(finalAt-writeAt);
      if (oldestReadyAt!==undefined) {
        event.oldestReadyToWriteCallMs=Math.round(writeAt-oldestReadyAt);
        event.readyAndFreeToWriteCallMs=Math.round(writeAt-Math.max(at,oldestReadyAt));
      }
    }
    setImmediate(async()=>{try{await observeRefill(event);}catch{/* Diagnostics only. */}});
  }
  check(same(await view(ledger,'jury_config'),{juries}),'Unexpected finalized jury configuration');

  // Never infer a slot from an accepted transaction, a completed LLM call
  // or a timeout. Only a finalized import/expiry removes an active claim.
  async function available() {
    const {depth,active,pendingLimit}=await view(ledger,'jury_capacity');
    check([2,'2'].includes(depth) && [32,'32'].includes(pendingLimit) &&
      same(Object.keys(active).sort(),[...juries].sort()),'Unexpected continuous jury capacity');
    const seen=new Set();
    for (const jury of juries) {
      check(Array.isArray(active[jury]) && active[jury].length<=2,'Overfull jury shard');
      for (const id of active[jury]) {
        const job=jobs.get(id);
        check(job && !seen.has(id) && (!job.route || job.route.jury===jury),'Unknown, moved or duplicate active jury claim');
        seen.add(id);
      }
    }
    freeSlots=2*juries.length-seen.size;
    return Math.min(juries.length,freeSlots);
  }

  function assigned({current,r},job) {
    check(current.status==='assigned' && same(current.route,job.route) && r.status==='submitted' &&
      zero(r.round) && zero(r.adjudication_started_round) && [-1,'-1'].includes(r.adjudication_finished_round),
      'Assignment or record advanced before jury vote');
  }

  async function vote(job,registration,replay,status) {
    const {id,route,claim,index,args}=job;
    const result=()=>view(route.jury,'result',id);
    const empty=same(await result(),{});
    const verifyUnsent=replay && empty && status==='assigned' ? async()=>{
      assigned(await snapshot(job),job);
      check(same(await result(),{}),'Jury result appeared before unsigned recovery');
    }:undefined;
    const tx=await write({stage:'judge:'+index+':'+id,ids:[id],address:route.jury,method:'judge',args,
      recoverOnly:replay || !empty || status!=='assigned',verifyUnsent});
    check(finalized(tx),'Missing finalized jury vote receipt');
    checkedJuryResult(job,await result());
    await onVote(structuredClone({claim,index,registration,route,judgeTx:tx.hash}));
  }

  async function admit(group,replay,sample) {
    const ids=group.map(job=>job.id), entries=group.map(job=>job.claim);
    const method='register_and_assign', args=[entries.map(c=>c.evidenceJSON)];
    const unused=async()=>Promise.all(ids.map(async id=>{
      check(same(await view(ledger,'jury_assignment',id),{}) && await view(ledger,'jury_enrolled',id)===false,
        'Previously enrolled continuous jury claim');
    }));
    async function prepare() {
      check(!stopped() && (!replay || await available()>=ids.length),'Stopped or insufficient finalized jury capacity');
      await unused();
      await beforeRegistration([...ids],structuredClone(entries));
      check(!stopped(),'Stopped before signing jury registration');
    }
    if (!replay) await prepare();
    let tx;
    const unsigned=replay && !group[0].route;
    const writeAt=sample&&performance.now();
    try {
      tx=await write({stage:'register:'+group[0].index,ids,address:ledger,method,args,recoverOnly:replay,
        verifyUnsent:unsigned && !stopped()?prepare:undefined});
      check(finalized(tx),'Missing finalized jury registration receipt');
    } catch (error) {
      observe(sample,ids.length,writeAt);
      if (!unsigned || !stopped() || error.code!=='RECOVERY_STAGE_MISSING') throw error;
      await unused();
      for (const id of ids) rows.push({id,status:'pending',reason:'Paused before registration'});
      return;
    }
    observe(sample,ids.length,writeAt,performance.now());
    const registration={hash:tx.hash,method,args};
    const states=await Promise.all(group.map(snapshot));
    for (const [i,job] of group.entries()) {
      const {current}=states[i];
      if (job.route) check(same(job.route,current.route),'Changed finalized jury assignment');
      else job.route=current.route;
      if (current.status==='assigned') assigned(states[i],job);
      else check(job.pinned && current.status==='consumed','Inactive jury assignment');
    }
    for (const [i,job] of group.entries()) {
      const {id,route}=job;
      const pinned=job.pinned===true;
      if (!pinned) {
        journal.steps.push({op:'judge',ids:[id],route});
        await persist();
      }
      const row={id,jury:route.jury,status:'pending'};
      rows.push(row);
      const task=vote(job,registration,pinned,states[i].current.status)
        .then(()=>{row.status='voted';},error=>{row.reason=safeError(error);})
        .finally(()=>pending.delete(task));
      pending.add(task);
    }
  }

  // A temporarily empty prepared queue can refill before a slow vote or
  // import completes. Poll only while a slot is actually available. Watch
  // the latest import set each time a sibling vote hands off a new result.
  async function progress(free) {
    const voting=[...pending].map(task=>task.then(()=>true));
    let timer;
    const retry=free ? [new Promise(resolve=>{timer=setTimeout(()=>resolve(true),10_000);})] : [];
    try {
      if (await Promise.race([waitForSlot(),...voting,...retry])) return true;
      // An import could have completed between the capacity read and wait.
      if (!free && await available()) return true;
      if (!voting.length || stopped()) return false;
      return await Promise.race([...voting,...retry]);
    } finally { clearTimeout(timer); }
  }

  try {
    if (groups.length) await available();
    for (const group of groups) await admit(group,true);
    while (!stopped() && jobs.size<maxClaims) {
      const free=await available(), limit=Math.min(maxClaims-jobs.size,free);
      const sample=observeRefill?{at:performance.now(),limit}:undefined;
      if (sample) {
        try {
          const depth=refillState?.();
          if (depth?.then) Promise.resolve(depth).catch(()=>{});
          else sample.depth=depth;
        } catch { /* Optional synchronous local snapshot. */ }
      }
      const entries=limit ? structuredClone(await take({limit,ahead:structuredClone(journal.claims),wait:'first',sample})) : [];
      if (sample) sample.takenAt=performance.now();
      check(Array.isArray(entries) && entries.length<=limit,'Prepared queue exceeded jury capacity');
      if (stopped()) break;
      if (entries.length) {
        independent(ledger,[...journal.claims,...entries]);
        const group=entries.map((claim,i)=>({claim,index:jobs.size+i,...juryCandidate(claim,ledger,null)}));
        journal.claims.push(...entries);
        journal.steps.push({op:'register',ids:group.map(job=>job.id)});
        // Pin before arming any report. A restart can only arm this prefix.
        await persist();
        for (const job of group) jobs.set(job.id,job);
        await admit(group,false,sample);
        continue;
      }
      observe(sample,0);
      if (!await progress(free) && !(free && !stopped() && await whenIdle?.())) break;
    }
  } finally {
    await Promise.all(pending);
  }
  return {rows,stopped:stopped()};
}
