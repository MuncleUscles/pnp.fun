import assert from 'node:assert/strict';
import {abi} from 'genlayer-js';
import {digest} from '../src/security.mjs';
import {juryWriter} from '../github/jury-pipeline.mjs';
import {runJuryStream} from '../github/jury-stream.mjs';

const [ledger,pool,verifier,executor,...juries] = [...'12345678'].map(n => '0x'+n.repeat(40));
function candidate(id, extra={}) {
  const claim = {contract:ledger,chainId:61999,submission_path:'research/submissions/'+id+'.json',
    submission_hash:digest('submission '+id)};
  const e = {id,contract:ledger,claim_digest:digest(claim),submission_hash:claim.submission_hash,
    github_author_id:id.charCodeAt(0),evidence_kind:'formal',verification:'verified',kind:'lemma',
    artifact_path:'research/artifacts/'+id+'.json',artifact_hash:digest('artifact '+id),
    statement_hash:digest('statement '+id),bundle_hash:digest('bundle '+id),proposition_hash:digest('prop '+id),
    dependencies:[],verified_dependencies:[],related_contributions:[],...extra};
  return {id,claim,evidenceJSON:JSON.stringify(e,null,1)+'\n'};
}
const claims = ids => [...ids].map(id => candidate(id));

// Real dispatcher, writer, calldata checks and receipt recovery. The in-memory
// contracts change state once per finalized hash. No network or signing keys.
function harness(input, slots=juries) {
  const calls = [], storage = new Map(), rows = new Map(), hooks = {};
  const load = key => structuredClone(storage.get(key));
  const save = (key,value) => storage.set(key,structuredClone(value));
  const active = jury => [...rows.values()].filter(r => r.assignment.jury===jury && r.assignment.status==='assigned')
    .map(r => r.assignment.key);
  function register(witness) {
    const e = JSON.parse(witness);
    assert.ok(!rows.has(e.id));
    const binding = {ledger,pool,key:e.id,digest:digest(witness)};
    rows.set(e.id,{binding,witness,assignment:{},result:{},reservation:{},
      record:{status:'submitted',round:0,evidence:{...e,verified_trunk_dependencies:[]},
        digest:binding.digest,evidence_digest:binding.digest,adjudication_started_round:0,
        adjudication_finished_round:-1,verdict:null,deadline:0}});
  }
  function reserve(id) {
    const r = rows.get(id), {statement_hash,bundle_hash,artifact_hash} = r.record.evidence;
    r.reservation = {...r.binding,statement_hash,bundle_hash,artifact_hash};
  }
  function assign(id,witness) {
    const r = rows.get(id);
    assert.equal(r.witness,witness);
    assert.equal(r.reservation.key,id);
    const jury = slots.find(j => ![...rows.values()].some(t => t.assignment.status==='assigned' && t.assignment.jury===j));
    assert.ok(jury,'no available jury');
    r.assignment = {...r.binding,jury,status:'assigned',round:0,context:digest('context '+id)};
  }
  function accept(id,witness) {
    const r = rows.get(id);
    assert.equal(r.witness,witness);
    assert.equal(r.assignment.status,'assigned');
    assert.equal(r.result.key,id);
    r.assignment.status = 'consumed';
    Object.assign(r.record,{status:'provisional',deadline:1_900_000_000,adjudication_finished_round:0,
      verdict:{...r.result.verdict,award:r.result.verdict.accept?'225':'0'}});
  }
  function apply({address,method,args}) {
    const [a,b,c,d] = args;
    assert.equal(address,method==='judge'?rows.get(a).assignment.jury:method.startsWith('reserve')?pool:ledger);
    switch (method) {
      case 'register_and_assign': return a.forEach(witness=>{
        register(witness);
        const {id}=JSON.parse(witness);
        const r=rows.get(id);
        delete r.binding.pool;
        const jury=hooks.continuous ?
          slots.find(j=>!active(j).length) ?? slots.find(j=>active(j).length===1) :
          slots.find(j=>![...rows.values()].some(t=>t.assignment.jury===j));
        assert.ok(jury,'no available jury');
        r.assignment={...r.binding,jury,status:'assigned',round:0,context:digest('context '+id)};
      });
      case 'register_jury_pair': case 'register_pair': return a.forEach(register);
      case 'register_jury': case 'register': return register(a);
      case 'reserve_pair': return b.forEach(reserve);
      case 'reserve': return reserve(b);
      case 'assign_pair': return a.forEach((id,i) => assign(id,b[i]));
      case 'assign_jury': return assign(a,b);
      case 'judge': {
        const r = rows.get(a), {status,...route} = r.assignment;
        assert.equal(status,'assigned');
        assert.equal(r.witness,b);
        assert.deepEqual(r.result,{});
        r.result = {...route,verdict:{accept:a!==hooks.reject,novelty:1,significance:1,reusability:2,
          evidence_refs:[a],reason:'Offline simulated evaluation.'}};
        return;
      }
      case 'accept_batch': case 'accept_pair': return a.forEach((id,i) => accept(id,b[i]));
      case 'accept_jury': return accept(a,b);
      case 'advance_juries':
        assert.deepEqual(args.slice(4),[[],[],[]],'settlement must not hold jury admission');
        a.forEach((id,i) => accept(id,b[i]));
        return c.forEach((id,i) => assign(id,d[i]));
      default: assert.fail('Unexpected call '+method);
    }
  }
  function client(sender) {
    return {
      account:{address:sender},getChainId:async () => 61999,
      async readOperatorHistory({address}) {
        if (hooks.lag) return [];
        return calls.filter(c => c.address===address && c.sender===sender).map(c => ({hash:c.hash,
          from_address:sender,to_address:address,type:2,data:{calldata:c.bytes.toString('base64')}}));
      },
      async writeContractWithIntent({address,functionName:method,args},beforeSign) {
        const nonce = calls.filter(c => c.sender===sender).length;
        await beforeSign({nonce});
        const tx = {hash:'0x'+digest(sender+'-'+nonce),address,method,args,sender,
          bytes:Buffer.from(abi.calldata.encode({method,args}))};
        calls.push(tx);
        if (hooks.lost?.(tx)) throw Error('acknowledgment lost');
        return tx.hash;
      },
      async getTransaction({hash}) {
        const tx = calls.find(c => c.hash===hash);
        if (!tx.final) {
          await hooks.wait?.(tx);
          apply(tx);
          tx.final = true;
          hooks.after?.(tx);
        }
        return {hash,from_address:sender,to_address:tx.address,statusName:'FINALIZED',result:6,
          result_name:'MAJORITY_AGREE',leader_only:false,data:{calldata:{raw:[...tx.bytes]}},
          consensus_data:{leader_receipt:[{execution_result:'SUCCESS'}],
            validators:[{mode:'validator',vote:'agree',execution_result:'SUCCESS'}]}};
      },
    };
  }
  async function view(address,method,...args) {
    if (method==='jury_config') return hooks.atomic?{juries:slots}:{pool,juries:slots};
    if (method==='jury_capacity' && hooks.continuous) {
      assert.equal(address,ledger);
      return {depth:2,active:Object.fromEntries(slots.map(j=>[j,active(j)])),pendingLimit:32};
    }
    if (method==='jury_enrolled') {
      assert.equal(address,ledger);
      if (hooks.continuous && !rows.has(args[0])) return false;
      assert.ok(rows.has(args[0]),'enrollment checked before finalized registration');
      return hooks.enrolled(args[0]);
    }
    const r = rows.get(args.at(-1));
    if (!r && method==='jury_assignment') return {};
    if (method==='jury_settlement') {
      assert.equal(address,ledger);
      assert.equal(hooks.atomic,true);
      return structuredClone({get:r.record,get_config:{},jury_assignment:r.assignment,
        jury_config:{juries:slots},jury_enrolled:hooks.enrolled(args[0])});
    }
    assert.equal(address,method==='reservation'?pool:method==='result'?r.assignment.jury:ledger);
    return structuredClone({reservation:r.reservation,result:r.result,jury_assignment:r.assignment,get:r.record}[method]);
  }
  const run = (options={}) => {
    const clients = {verifier:client(verifier),executor:client(executor)};
    const write = juryWriter({ledger,pool,juries:slots,clients,load,save,compatible:options.compatible});
    return runJuryStream({ledger,pool,juries:slots,claims:input,write,view,load,save,...options});
  };
  const clients = {verifier:client(verifier),executor:client(executor)};
  const options = {ledger,pool,juries:slots,claims:input,clients,view,load,save};
  return {run,rows,hooks,calls,storage,options};
}

export {ledger,pool,juries,harness,candidate,claims};
