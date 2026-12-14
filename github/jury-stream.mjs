// Isolated pilot only. Wallet eligibility, exact registration inputs and the
// cross-process executor lock belong to the caller, as for juryWriter.
import {isDeepStrictEqual as same} from 'node:util';
import {digest} from '../src/security.mjs';
import {planJuryGroups} from './jury-pipeline.mjs';
import {juryCandidate} from './parallel-jury.mjs';
import {requireOpenRecord,safeError} from './open-worker.mjs';

function check(ok,message) { if (!ok) throw Error(message); }
const zero = n => n===0 || n==='0';
const hash = /^[0-9a-f]{64}$/;
const running = new Set();

function checkedAssignment(job,value,juries) {
  const {round,status,jury,context,...binding} = value;
  check(same(binding,job.binding) && zero(round) && juries.includes(jury) && typeof context==='string' && hash.test(context) &&
    ['assigned','consumed','closed'].includes(status),'Unbound jury assignment');
  return {status,route:{...binding,jury,context,round:0}};
}

// Re-read at each transition. Do not retain a snapshot across a vote, import or recovery.
export async function readSingleJury({ledger,juries,view},job) {
  const s=await view(ledger,'jury_settlement',job.id);
  check(s?.jury_enrolled===true&&same(s.jury_config,{juries})&&
    same(Object.keys(s).sort(),['get','get_config','jury_assignment','jury_config','jury_enrolled']),
    'Incomplete or changed single-ledger enrollment');
  return {current:checkedAssignment(job,s.jury_assignment,juries),
    r:requireOpenRecord(s.get,job.claim.evidenceJSON,{protocolVersion:6})};
}

export function checkedJuryResult(job,result) {
  const {verdict,round,...binding} = result;
  check(zero(round) && same({...binding,round:0},job.route) && typeof verdict?.accept==='boolean' &&
    ['novelty','significance','reusability'].every(k => [0,1,2,3,'0','1','2','3'].includes(verdict[k])) &&
    Array.isArray(verdict.evidence_refs) && verdict.evidence_refs.includes(job.id),'Unbound finalized jury result');
  return verdict;
}

/**
 * One pinned snapshot per journal namespace. write must be a single shared
 * juryWriter, view(address,method,...args) must use finalized state, and
 * save(key,value) must durably replace its snapshot. A stop signal prevents
 * further registration and drains already admitted work, including lookahead.
 * onProvisional enqueues round-zero settlement. onReconcile takes over if
 * the record has already advanced, including after a missed notification.
 * Both callbacks must persist the handoff before resolving and deduplicate
 * on restart. No challenge wait or credit transaction occurs in this loop.
 */
export async function runJuryStream({ledger,pool,juries,claims,write,view,load,save,signal,onProvisional,onReconcile,compatible=false,beforeRegistration}) {
  check(typeof compatible==='boolean','Explicit boolean compatible mode required');
  check([onProvisional,onReconcile].every(fn => fn===undefined || typeof fn==='function'),'Invalid stream callback');
  check(Array.isArray(juries) && juries.length>=2 && juries.length<=4 &&
    new Set([ledger,pool,...juries]).size===juries.length+2 &&
    (pool!==null || compatible && claims?.length<=juries.length) &&
    [ledger,...(pool===null?[]:[pool]),...juries].every(a => typeof a==='string' && /^0x[0-9a-f]{40}$/.test(a) && !/^0x0{40}$/.test(a)),
    'Expected a ledger, pool and two to four distinct lowercase jury addresses');
  check(Array.isArray(claims) && claims.length<=32,'Stream accepts at most 32 claims');
  check(!running.has(ledger),'Ledger stream already active');
  const snapshot = structuredClone({ledger,pool,juries,claims,compatible});
  running.add(ledger);
  try {
    return await stream({...snapshot,write,view,load,save,signal,onProvisional,onReconcile,beforeRegistration});
  } finally { running.delete(ledger); }
}

async function stream({ledger,pool,juries,claims,write,view,load,save,signal,onProvisional,onReconcile,compatible,beforeRegistration}) {
  const {groups,held} = planJuryGroups({ledger,pool,claims});
  const rows = claims.map(({id}) => ({id,status:'queued'}));
  const jobs = new Map(groups.flat().map(claim => {
    const index = claims.findIndex(c => c.id===claim.id);
    return [claim.id,{claim,index,row:rows[index],...juryCandidate(claim,ledger,pool)}];
  }));
  for (const item of held) Object.assign(rows.find(r => r.id===item.id),item,{status:'held'});
  const key = ledger+':stream:v1', identity = {ledger,pool,juries,snapshot:digest(claims),
    ...(compatible ? {compatible:true} : {})};
  const journal = structuredClone(await load(key) ?? {identity,steps:[]});
  check(same(journal.identity,identity) && Array.isArray(journal.steps) && journal.steps.length<=jobs.size*5,
    'Stream snapshot changed or journal malformed');
  const atomic=pool===null;
  check(!atomic||!held.length,'Atomic jury snapshot requires independent claims');
  check(same(await view(ledger,'jury_config'),atomic?{juries}:{pool,juries}),'Unexpected finalized jury configuration');

  const queue = [...jobs.keys()], reserved = [], active = new Map(), notifications = [];
  let registered = [];
  const evidence = ids => ids.map(id => jobs.get(id).claim.evidenceJSON);
  const record = async job => requireOpenRecord(await view(ledger,'get',job.id),job.claim.evidenceJSON,{protocolVersion:6});
  const count = () => juries.length-active.size;
  const prefix = (list,ids) => same(list.slice(0,ids.length),ids);
  const assignment=async job=>checkedAssignment(job,await view(ledger,'jury_assignment',job.id),juries);
  const enrolledSnapshot=job=>readSingleJury({ledger,juries,view},job);

  async function unconsumed(job) {
    const {r,current}=await enrolledSnapshot(job);
    check(current.status==='assigned' && same(current.route,job.route) && r.status==='submitted' &&
      zero(r.round),
      'Assignment or record advanced before unsigned jury recovery');
  }
  async function launch(job,op) {
    const {jury} = job.route;
    const before = await view(jury,'result',job.id);
    const verifyUnsent=atomic && op.recoverOnly && job.status==='assigned' && same(before,{}) ? async()=>{
      await unconsumed(job);
      check(same(await view(jury,'result',job.id),{}),'Jury result appeared before unsigned recovery');
    }:undefined;
    const tx = await write({...op,address:jury,method:'judge',args:job.args,...(verifyUnsent&&{verifyUnsent}),
      recoverOnly:op.recoverOnly || job.status!=='assigned' || !same(before,{})});
    job.judgeTx = tx.hash;
    job.verdict = checkedJuryResult(job,await view(jury,'result',job.id));
  }

  async function imported(job,importTx,importCall) {
    const snapshot=atomic?await enrolledSnapshot(job):null;
    const current = atomic?snapshot.current:await assignment(job);
    check(current.status==='consumed' && same(current.route,job.route),'Unconsumed jury assignment');
    const r = atomic?snapshot.r:await record(job);
    const initial = r.status==='provisional' && zero(r.round);
    if (initial) {
      check(zero(r.adjudication_finished_round) && r.verdict?.accept===job.verdict.accept &&
        ['novelty','significance','reusability'].every(k => String(r.verdict[k])===String(job.verdict[k])) &&
        Number.isSafeInteger(Number(r.deadline)) && Number(r.deadline)>0,'Unbound provisional record');
      Object.assign(job.row,{status:'provisional',deadline:Number(r.deadline)});
    } else {
      check(['credited','approved','rejected','expired','challenged'].includes(r.status) ||
        (r.status==='provisional' && [1,2,'1','2'].includes(r.round)),'Missing finalized decision');
      job.row.status = 'closed';
    }
    // Never use the original vote as authority for a later round. Hand off
    // the entire ordered registration and import for independent recovery.
    const notify = initial ? onProvisional : onReconcile;
    if (notify) {
      const review = {route:job.route,judgeTx:job.judgeTx,importTx,importCall};
      const event = structuredClone({claim:job.claim,record:r,jury:job.route.jury,index:job.index,
        registration:job.registration,review});
      notifications.push(Promise.resolve().then(() => notify(event)).catch(error => {
        Object.assign(job.row,{status:'pending',reason:safeError(error)});
      }));
    } else if (!initial && compatible) {
      Object.assign(job.row,{status:'pending',reason:'Changed jury decision requires reconciliation'});
    }
    active.delete(job.id);
  }

  // Persist the choice of refill before signing. A restart follows that order
  // even when independently polled votes now become visible in another order.
  async function step({op,ids,next=[],route},replay=false) {
    const all = [...ids,...next];
    check(ids.length>=1 && ids.length<=(atomic?juries.length:2) && next.length<=(atomic?0:2) && all.every(id => jobs.has(id)) &&
      new Set(all).size===all.length && (op==='advance' || !next.length),'Invalid stream step');
    check(!atomic||['register','judge','advance'].includes(op),'Separate assignment on single-ledger snapshot');
    const first = jobs.get(ids[0]), pair = ids.length===2;
    const action = {stage:op+':'+first.index+(op==='judge'?':'+first.id:''),ids:all,recoverOnly:replay};
    const ledgerWrite = (method,args,verifyUnsent) => write({...action,address:ledger,method,args,
      ...(atomic&&replay&&verifyUnsent&&{verifyUnsent})});
    if (op==='register') {
      check(!registered.length && prefix(queue,ids),'Registration order changed');
      if(atomic)check(ids.length===jobs.size&&same(ids,queue),'Expected one ordered atomic registration');
      const method = atomic?'register_and_assign':(compatible?'register_jury':'register')+(pair?'_pair':'');
      const args = pair||atomic?[evidence(ids)]:evidence(ids);
      const tx = await ledgerWrite(method,args,beforeRegistration && async function(){
        check(!signal?.aborted,'Stopped before unsigned jury registration');
        for(const id of ids)check(same(await view(ledger,'jury_assignment',id),{})&&
          await view(ledger,'jury_enrolled',id)===false,'Previously enrolled jury registration');
        await beforeRegistration([...ids]);
      });
      check(typeof tx?.hash==='string' && /^0x[0-9a-f]{64}$/i.test(tx.hash) && !/^0x0{64}$/i.test(tx.hash),
        'Missing finalized registration hash');
      for (const id of ids) {
        const job = jobs.get(id), snapshot=atomic?await enrolledSnapshot(job):null;
        const r = atomic?snapshot.r:await record(job);
        check(replay || (r.status==='submitted' && zero(r.round)),'Missing finalized registration');
        if (compatible&&!atomic) check(await view(ledger,'jury_enrolled',id)===true,'Missing finalized jury enrollment');
        job.registration = {hash:tx.hash,method,args};
        if(atomic){
          const {route,status}=snapshot.current;
          check(route.jury===juries[job.index]&&(status==='assigned'||replay&&status==='consumed'),
            'Unexpected single-ledger jury assignment');
          Object.assign(job,{route,status});
          job.row.jury=route.jury;
          active.set(id,job);
        }
      }
      registered = queue.splice(0,ids.length);
      if(atomic)registered=[];
      return;
    }
    if (op==='reserve') {
      check(same(registered,ids),'Reservation order changed');
      await write({...action,address:pool,method:pair?'reserve_pair':'reserve',args:[ledger,pair?ids:first.id]});
      for (const id of ids) check(same(await view(pool,'reservation',ledger,id),jobs.get(id).reservation),
        'Missing finalized reservation');
      reserved.push(...registered);
      registered = [];
      return;
    }
    if (op==='judge') {
      check(ids.length===1 && active.has(first.id) && !first.wait && same(first.route,route),'Vote route changed');
      first.wait = launch(first,action).catch(error => {
        first.failed = true; // Keep this unresolved slot occupied, including on timeout.
        Object.assign(first.row,{status:'pending',reason:safeError(error)});
      });
      return;
    }

    check(op==='advance' || op==='assign','Unknown stream stage');
    const fresh = op==='advance'?next:ids;
    check(prefix(reserved,fresh) && fresh.length<=count()+(op==='advance'?ids.length:0),'Invalid refill order or capacity');
    if (op==='advance') {
      for (const id of ids) {
        const job = active.get(id);
        check(job?.wait,'Missing independent jury receipt');
        await job.wait;
        check(job.verdict && !job.failed,'Missing independent jury receipt');
        const current = await assignment(job);
        check(same(current.route,job.route) && (current.status==='assigned' || (replay && current.status==='consumed')),
          'Changed assignment before import');
      }
      const method = atomic?'accept_batch':next.length?'advance_juries':pair?'accept_pair':'accept_jury';
      const args = next.length?[ids,evidence(ids),next,evidence(next),[],[],[]]:pair||atomic?[ids,evidence(ids)]:first.args;
      const tx = await ledgerWrite(method,args,async()=>{
        for(const id of ids){
          const job=active.get(id);
          await unconsumed(job);
          const {round,...result}=await view(job.route.jury,'result',id);
          check(zero(round)&&same({...result,round:0},{...job.route,verdict:job.verdict}),
            'Finalized vote changed before unsigned import');
        }
      });
      for (const id of ids) await imported(active.get(id),tx.hash,{method,args});
    } else {
      await ledgerWrite(pair?'assign_pair':'assign_jury',pair?[ids,evidence(ids)]:first.args);
    }
    for (const id of fresh) {
      const job = jobs.get(id), {route,status} = await assignment(job);
      check((replay || status==='assigned') && ![...active.values()].some(t => t.route.jury===route.jury),
        'Invalid or occupied jury slot');
      Object.assign(job,{route,status});
      job.row.jury = route.jury;
      active.set(id,job);
    }
    reserved.splice(0,fresh.length);
  }

  async function commit(entry) {
    check(journal.steps.length<jobs.size*5,'Stream work bound exceeded');
    // A transient admission failure precedes any durable signing plan.
    // Resume the same inputs and repeat these checks before the first send.
    if(entry.op==='register'&&beforeRegistration)await beforeRegistration([...entry.ids]);
    journal.steps.push(entry);
    await save(key,structuredClone(journal));
    await step(entry);
  }

  try {
    for (const entry of journal.steps) await step(entry,true);
    for (;;) {
      const live = [...active.values()];
      const start = live.find(job => !job.wait);
      if (start) {
        await commit({op:'judge',ids:[start.id],route:start.route});
      } else if (registered.length) {
        await commit({op:'reserve',ids:registered});
      } else if (reserved.length && count()) {
        await commit({op:'assign',ids:reserved.slice(0,Math.min(2,count()))});
      } else {
        let done = live.filter(job => job.verdict).slice(0,atomic?juries.length:2);
        const waiting = live.filter(job => !job.failed && !job.verdict);
        if(atomic&&done.length&&waiting.length){
          // Coalesce nearby votes without making a slow jury block the others.
          let timer;
          try{
            await Promise.race([Promise.all(waiting.map(t=>t.wait)),
              new Promise(resolve=>{timer=setTimeout(resolve,8000);})]);
          }finally{clearTimeout(timer);}
          done=live.filter(job=>job.verdict);
        }
        if (done.length) {
          await commit({op:'advance',ids:done.map(t => t.id),next:reserved.slice(0,done.length)});
        } else if (!signal?.aborted && queue.length && (count() || (waiting.length && !reserved.length))) {
          // Prepare at most one pair ahead while other juries are waiting.
          await commit({op:'register',ids:queue.slice(0,atomic?juries.length:2)});
        } else if (waiting.length) {
          await Promise.race(waiting.map(t => t.wait));
        } else break;
      }
    }
    return {rows,stopped:signal?.aborted===true};
  } finally {
    await Promise.allSettled([...active.values()].map(job => job.wait));
    await Promise.all(notifications);
  }
}
