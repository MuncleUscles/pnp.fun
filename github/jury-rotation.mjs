// Opt-in isolated pilot. A rotating ledger and a single-snapshot ledger cannot
// share the stream head. Only grouped calls are scoped to a snapshot. A judge
// intent always has the original ledger-wide, claim-specific key.
import {isDeepStrictEqual as same} from 'node:util';
import {digest} from '../src/security.mjs';
import {juryWriter,planJuryGroups} from './jury-pipeline.mjs';
import {runJuryStream} from './jury-stream.mjs';
import {requireOpenRecord,claimHistoryBound} from './open-worker.mjs';

const active = new Set();
const format = 'jury-rotation-v1';
const hash = value => typeof value==='string' && /^[a-f0-9]{64}$/.test(value);
const address = a => typeof a==='string' && /^0x[0-9a-f]{40}$/.test(a) && !/^0x0{40}$/.test(a);
function check(ok,message) { if (!ok) throw Error(message); }

/**
 * Caller holds the cross-process ledger and signer lock throughout, uses
 * finalized views, and atomically replaces each journal before save resolves.
 * Start with an unused pilot namespace. Supply a freshly validated FIFO list
 * including every previously held claim first, with its exact original bytes.
 * Pass previous:null at genesis, then the last drained snapshot. After a crash
 * repeat the same inputs. A sealed replay returns the original admission
 * report. Settlement must independently re-read native state and deduplicate
 * provisional notifications by ledger, claim and round.
 */
export async function runJuryRotation({ledger,pool,juries,clients,compatible=false,claims,previous=null,
  load,save,view,signal,onProvisional,onReconcile,beforeRegistration}) {
  check(Array.isArray(juries) && juries.length>=2 && juries.length<=4 &&
    [ledger,...juries].every(address) && (address(pool) || (pool===null&&compatible&&previous===null&&claims?.length<=juries.length)) &&
    new Set([ledger,pool,...juries]).size===juries.length+2 &&
    typeof compatible==='boolean' && (previous===null || hash(previous)), 'Invalid jury rotation configuration');
  check(Array.isArray(claims) && claims.length>=1 && claims.length<=32,'Expected one to 32 ordered claims');
  check([load,save,view].every(fn => typeof fn==='function') &&
    [onProvisional,onReconcile].every(fn => fn===undefined || typeof fn==='function'),'Required durable rotation storage and finalized views');
  const signers = ['verifier','executor'].map(role => {
    const account = clients?.[role]?.account;
    const sender = (account?.address ?? account)?.toLowerCase();
    check(address(sender),'Expected pilot signing accounts');
    return sender;
  });
  const config = structuredClone({ledger,pool,juries,compatible,signers,notify:!!onProvisional});
  check(!active.has(ledger),'Ledger rotation already active');
  active.add(ledger);
  try {
    return await rotate({config,clients,claims:structuredClone(claims),previous,load,save,view,signal,onProvisional,onReconcile,beforeRegistration});
  } finally { active.delete(ledger); }
}

async function rotate({config,clients,claims,previous,load,save,view,signal,onProvisional,onReconcile,beforeRegistration}) {
  const {ledger,pool,juries,compatible} = config;
  const headKey = ledger+':stream:v1';
  const base = snapshot => ledger+':rotation:'+snapshot+':';
  const voteKey = ledger+':cycle:judge:';
  const persist = (key,value) => save(key,structuredClone(value));
  async function immutable(key,value) {
    const prior = await load(key);
    if (prior==null) await persist(key,value);
    else check(same(prior,value),'Conflicting archived jury snapshot');
  }
  const storeHead = state => persist(headKey,{format,state,checksum:digest(state)});
  function plan({claims,carry}) {
    // All unsettled imports and held predecessors take part in the same FIFO
    // conflict calculation, even though only new admissions reach the writer.
    const all = [...carry.map(t => t.claim),...claims];
    const {held} = planJuryGroups({ledger,pool,claims:all});
    const reasons = new Map(held.map(item => [item.id,item.reason]));
    return {reasons,ready:claims.filter(c => !reasons.has(c.id))};
  }
  check(same(await view(ledger,'jury_config'),pool===null?{juries}:{pool,juries}),'Unexpected finalized jury configuration');
  const head = structuredClone(await load(headKey));
  let state, descriptor;
  if (head!=null) {
    state = head.state;
    check(head.format===format && hash(state?.snapshot) && digest(state)===head.checksum,
      'Legacy or damaged jury stream head');
    descriptor = structuredClone(await load(base(state.snapshot)+'plan'));
    check(descriptor && digest(descriptor)===state.snapshot && same(descriptor.config,config),
      'Missing or changed jury rotation plan');
    if (descriptor.previous!==null) {
      const parent = await load(base(descriptor.previous)+'closed');
      check(parent?.head?.state?.snapshot===descriptor.previous && parent.head.state.complete &&
        parent.request===digest(descriptor.claims) && digest(parent)===descriptor.parentSeal,
        'Broken jury rotation link');
    }
    if (state.complete) {
      for (const [key,expected] of state.complete.receipts) {
        const saved = await load(key);
        check(saved && digest(saved)===expected,'Missing or changed completed jury operation');
      }
    }
  }

  if (state && previous===descriptor.previous) {
    check(same(descriptor.claims,claims),'Pinned jury rotation inputs changed');
    if (state.complete) return structuredClone(state.complete.report);
  } else {
    check(previous===(state?.snapshot ?? null),'Stale or unknown previous jury snapshot');
    const carry = [];
    if (state) {
      check(state.complete,'Previous jury snapshot has not drained');
      const {reasons,ready} = plan(descriptor);
      const held = descriptor.claims.filter(c => reasons.has(c.id));
      check(same(held,claims.slice(0,held.length)),'Missing or reordered earlier held claims');
      const admitted = ready.map(claim => {
        const steps = state.stream.steps;
        const vote = steps.find(s => s.op==='judge' && s.ids[0]===claim.id);
        check(vote && steps.some(s => s.op==='advance' && s.ids.includes(claim.id)),
          'Missing previous jury import');
        return {claim,route:vote.route};
      });
      for (const item of [...descriptor.carry,...admitted]) {
        const {id,evidenceJSON} = item.claim;
        const {status,round,...route} = await view(ledger,'jury_assignment',id);
        check(status==='consumed' && [0,'0'].includes(round) && same({...route,round:0},item.route),
          'Unconsumed or changed previous jury assignment');
        const record = requireOpenRecord(await view(ledger,'get',id),evidenceJSON,{protocolVersion:6});
        if (['credited','rejected','expired'].includes(record.status)) continue;
        check(['provisional','approved','challenged'].includes(record.status),'Unresolved previous jury import');
        carry.push(item);
      }
    }
    // Pin the next input before replacing the head. If that replacement
    // fails, only the same request can finish the interrupted rollover.
    const parent = head && {head,request:digest(claims)};
    descriptor = {config,previous,parentSeal:parent ? digest(parent) : null,claims,carry};
    plan(descriptor); // Validate IDs, bounds and duplicates before installing a head.
    for (const {id} of claims) {
      check((await load(voteKey+id))==null && same(await view(ledger,'jury_assignment',id),{}),
        'Previously assigned or journaled jury claim');
    }
    if (parent) await immutable(base(previous)+'closed',parent);
    state = {snapshot:digest(descriptor),stream:null};
    await immutable(base(state.snapshot)+'plan',descriptor);
    await storeHead(state); // The prior head stays authoritative until this durable replace.
  }

  const {snapshot} = state, {ready,reasons} = plan(descriptor);
  const scope = key => key.startsWith(voteKey) ? key : base(snapshot)+key.slice(ledger.length+1);
  const receipts = new Map();
  function remember(key,value) {
    if (value?.transactions?.operation?.receipt) receipts.set(key,digest(value));
    return value;
  }
  const historyBounds=new Map(ready.map(c=>[c.id,claimHistoryBound(JSON.parse(c.evidenceJSON).claim_comment_created_at)]));
  const write = juryWriter({ledger,pool,juries,compatible,clients,historyBounds,
    load:async key => remember(scope(key),await load(scope(key))),
    save:async (key,value) => {
      await persist(scope(key),value);
      remember(scope(key),value);
    },
  });
  const result = await runJuryStream({ledger,pool,juries,compatible,claims:ready,write,view,signal,beforeRegistration,
    onProvisional:onProvisional && (event => onProvisional({...event,index:claims.findIndex(c => c.id===event.claim.id)})),
    onReconcile:onReconcile && (event => onReconcile({...event,index:claims.findIndex(c => c.id===event.claim.id)})),
    load:() => state.stream,
    save:async (key,stream) => {
      check(key===headKey,'Unexpected jury stream journal');
      state = {snapshot,stream};
      await storeHead(state);
    },
  });
  const byId = new Map(result.rows.map(row => [row.id,row]));
  const rows = claims.map(({id}) => byId.get(id) ?? {id,status:'held',reason:reasons.get(id)});
  const drained = result.rows.every(r => r.status==='provisional' || r.status==='closed');
  const report = {snapshot,drained,rows,stopped:result.stopped};
  if (drained) {
    check(receipts.size===(state.stream?.steps.length ?? 0),'Missing finalized jury operation');
    await storeHead({...state,complete:{report,receipts:[...receipts]}});
  }
  return report;
}
