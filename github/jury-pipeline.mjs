// Isolated pilot only. Never read a live queue or choose credit recipients here.
import {isDeepStrictEqual} from 'node:util';
import {digest} from '../src/security.mjs';
import {pipelineConflict} from './open-batch-drain.mjs';
import {juryCandidate} from './parallel-jury.mjs';
import {journaledTransaction} from './journaled-transaction.mjs';
import {journaledJuryVote} from './jury-vote-retry.mjs';
import {shortReceipt} from './receipt-form.mjs';

// The caller provides one ordered snapshot, including earlier unsettled work.
// Keep held predecessors in the conflict set. Never skip unknown evidence.
export function planJuryGroups({ledger, pool, claims}) {
  if (!Array.isArray(claims) || claims.length > 64) throw Error('Expected at most 64 candidate claims');
  const ahead = [], ready = [], held = [], unresolved = new Set();
  for (const claim of claims) {
    const id = claim?.id;
    if (typeof id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,99}$/.test(id) || unresolved.has(id))
      throw Error('Unique submission IDs required');
    unresolved.add(id);
  }
  for (const claim of claims) {
    const {id} = claim;
    let task;
    try {
      task = juryCandidate(claim, ledger, pool);
      const e = JSON.parse(claim.evidenceJSON);
      for (const [refs, limit] of [[e.dependencies, 8], [e.related_contributions, 16]]) {
        if (!Array.isArray(refs) || refs.length > limit || refs.some(k => typeof k !== 'string' || !k || k === id)
            || new Set(refs).size !== refs.length) throw Error('Invalid comparison set');
      }
      // V6 requires prior credits, even if a prerequisite occurs later in
      // the queue. Do not schedule the dependent or let it block its parent.
      const priors = [...e.dependencies, ...e.related_contributions].filter(k => unresolved.has(k));
      if (priors.length) {
        held.push({id, reason: 'depends on ' + priors[0]});
        ahead.push({...task.keys, requires: priors});
        continue;
      }
    } catch {
      ahead.push({id, known: false});
      held.push({id, reason: 'Missing trusted evidence'});
      continue;
    }
    const predecessors = ahead.filter(k => !k.requires?.includes(id));
    const reason = pipelineConflict(task.keys, predecessors);
    const related = predecessors.find(k => k.artifact === task.keys.artifact || k.proposition === task.keys.proposition);
    ahead.push(task.keys);
    if (reason || related) held.push({id, reason: reason || 'Related to ' + related.id});
    else ready.push(structuredClone(claim));
  }
  const groups = [];
  for (let i = 0; i < ready.length; i += 2) groups.push(ready.slice(i, i + 2));
  return {groups, held};
}

// Each row may run concurrently. At most one write per contract per row.
// The pool reads only already finalized registrations. A ledger transition
// reads the previous pool result, never a reservation from its own row.
// This is a fixed plan for the all-pass fixture. In a live worker, slow,
// disputed and rejected cases need separate settlement scheduling.
export function jurySchedule(count) {
  if (!Number.isInteger(count) || count < 1 || count > 32) throw Error('Invalid jury group count');
  const stage = (op, group) => ({op, group});
  const rows = [[stage('register', 0)], [stage('reserve', 0)], [stage('assign', 0)]];
  if (count > 1) {
    rows[1].push(stage('register', 1));
    rows[2].push(stage('reserve', 1));
  }
  for (let i = 0; i < count; i++) {
    const judge = [stage('judge', i)], turn = [stage('advance', i)];
    if (i + 2 < count) {
      judge.push(stage('register', i + 2));
      turn.push(stage('reserve', i + 2));
    }
    rows.push(judge, turn);
  }
  rows.push([stage('confirm', count - 1)]);
  return rows;
}

function orderedIds(method, args) {
  switch (method) {
    case 'register': case 'register_jury': return [JSON.parse(args[0]).id];
    case 'register_pair': case 'register_jury_pair': case 'register_and_assign': return args[0].map(e => JSON.parse(e).id);
    case 'reserve': return [args[1]];
    case 'reserve_pair': return args[1];
    case 'advance_juries': return [...args[0], ...args[2], ...args[4]];
    case 'accept_pair': case 'assign_pair': case 'confirm_pair': case 'accept_batch': return args[0];
    default: return [args[0]];
  }
}

// Bind a whole transition to one intent, including its ordered claim groups.
// The caller holds the cross-process lock and pins the same plan on resume.
// Only the nonce selection + broadcast is serialized for each account.
export function juryWriter({ledger, pool, juries, clients, load, save, compatible = false, historyBounds, authorizeJuryRetry}) {
  if (typeof compatible !== 'boolean') throw Error('Explicit boolean compatible mode required');
  if (authorizeJuryRetry!==undefined && (!compatible || pool!==null || typeof authorizeJuryRetry!=='function'))
    throw Error('Funded jury retry requires the continuous single-ledger writer');
  juries = structuredClone(juries);
  const pending = new Map(), active = new Set();
  const registration = compatible ? 'register_jury' : 'register';
  const allowed = new Map(pool===null&&compatible ? [
    ['register_and_assign',['verifier',ledger,'register']],['accept_batch',['executor',ledger,'advance']],
  ] : [
    [registration+'_pair', ['verifier', ledger, 'register']], [registration, ['verifier', ledger, 'register']],
    ['reserve_pair', ['executor', pool, 'reserve']], ['reserve', ['executor', pool, 'reserve']],
    ['assign_pair', ['executor', ledger, 'assign']], ['assign_jury', ['executor', ledger, 'assign']],
    ['accept_pair', ['executor', ledger, 'advance']], ['accept_jury', ['executor', ledger, 'advance']],
    ['advance_juries', ['executor', ledger, 'advance']],
    ['confirm_pair', ['executor', ledger, 'confirm']], ['confirm_merge', ['executor', ledger, 'confirm']],
  ]);
  if (!Array.isArray(juries) || juries.length < 2 || juries.length > 4 ||
      (pool===null&&!compatible)||new Set([ledger, pool, ...juries].map(x => x===null?null:x.toLowerCase())).size !== juries.length+2)
    throw Error('Two to four distinct juries required');
  return async function write({stage, ids, address, method, args, recoverOnly = false, verifyUnsent}) {
    ids = structuredClone(ids);
    args = structuredClone(args);
    const vote = method === 'judge';
    const [role, destination, op] = vote && juries.includes(address) ? ['executor', address, 'judge'] : allowed.get(method) || [];
    if (!role || destination !== address || !Array.isArray(ids) || !ids.length || ids.length > 6 ||
        ids.some(id => typeof id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,99}$/.test(id)) ||
        new Set(ids).size !== ids.length || typeof stage !== 'string')
      throw Error('Invalid or busy jury transition');
    const group = Number(stage.split(':')[1]);
    if (!Number.isInteger(group) || group < 0 || group > 31 ||
        stage !== op + ':' + group + (vote ? ':' + ids[0] : '')) throw Error('Invalid jury stage');
    if (!Array.isArray(args) || !isDeepStrictEqual(orderedIds(method, args), ids) ||
        (destination === pool && args[0] !== ledger)) throw Error('Jury operation must bind the ordered claim IDs');
    // A changed group number must never give an uncertain vote a fresh journal.
    const key = ledger + ':cycle:' + (vote ? 'judge:' + ids[0] : stage);
    if (active.has(key)) throw Error('Invalid or busy jury transition');
    const source = clients[role], sender = (source.account.address ?? source.account).toLowerCase();
    active.add(key);
    try {
      if (await source.getChainId() !== 61999 || typeof source.writeContractWithIntent !== 'function')
        throw Error('Pilot requires Studio and a journal-aware signer');
      // Absence of the opt-in tag means isolated mode, including old journals.
      const identity = {ledger, pool, juries, stage, ids, sender, address, method, argsDigest: digest(args),
        ...(compatible ? {compatible:true} : {})};
      const prior = await load(key);
      const journal = structuredClone(prior ?? {identity, transactions: {}});
      if (!isDeepStrictEqual(journal.identity, identity) || !journal.transactions ||
          typeof journal.transactions !== 'object' || Array.isArray(journal.transactions))
        throw Error('Saved transition differs from the requested jury operation');
      const client = Object.create(source);
      client.writeContractWithIntent = (...params) => {
        const run = (pending.get(sender) ?? Promise.resolve()).then(() => source.writeContractWithIntent(...params));
        pending.set(sender, run.catch(() => {}));
        return run;
      };
      // An ordered call cannot predate its newest signed input. Leave
      // unbounded recovery unchanged for fixtures without comment times.
      const notBefore=Math.max(...ids.map(id=>historyBounds?.get(id)??0))||undefined;
      const transact = vote && authorizeJuryRetry ? options => journaledJuryVote(options,async request=>{
        if (recoverOnly!==true || prior==null || await authorizeJuryRetry(request)!==true) return false;
        if (!isDeepStrictEqual(journal,await load(key))) throw Error('Jury journal changed during retry authorization');
        return true;
      }) : journaledTransaction;
      const execute = only => transact({
        notBefore,
        client, address, sender, method, args, independent: vote, transactions: journal.transactions,
        stage: 'operation', save: () => save(key, structuredClone(journal)), receiptForm: shortReceipt,
        recoverOnly: only,
      });
      try {
        return await execute(recoverOnly || prior != null);
      } catch (error) {
        // A crash between recording the *choice* of the next step and saving
        // its first signing intent leaves no operation journal. Never widen
        // the authority of an existing intent, even if a lookup clears it.
        if (error.code!=='RECOVERY_STAGE_MISSING' || !recoverOnly || prior!=null ||
            pool!==null || !compatible || typeof verifyUnsent!=='function' ||
            Object.keys(journal.transactions).length || await load(key)!=null) throw error;
        await verifyUnsent();
        if (await load(key)!=null) throw error;
        // Includes a second exact operator history scan before signing.
        return await execute(false);
      }
    } finally {
      active.delete(key);
    }
  };
}
