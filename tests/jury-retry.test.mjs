import test from 'node:test';
import assert from 'node:assert/strict';
import {abi} from 'genlayer-js';
import {digest} from '../src/security.mjs';
import {juryWriter} from '../github/jury-pipeline.mjs';
import {ledger,pool,juries,candidate} from './jury-stream-fixture.mjs';

const sender='0x'+'4'.repeat(40), jury=juries[0], id='a';
const {evidenceJSON}=candidate(id), args=[id,evidenceJSON], method='judge';
const vote={ids:[id],stage:'judge:0:a',address:jury,method,args};
const key=ledger+':cycle:judge:a';
const hash=n=>'0x'+digest('attempt '+n);
const undecided={result:2,result_name:'MAJORITY_DISAGREE',lifecycle:{state:'finalized',outcome:'undetermined'}};
const copy=structuredClone;

function fixture() {
  const calls=[],checks=[],saved=new Map(),funded=new Set(),hooks={};
  const get=()=>saved.get(key).transactions.operation;
  const executor={
    account:{address:sender},getChainId:async()=>61999,
    readOperatorHistory:async()=>calls.slice(0,hooks.visible??calls.length).map((tx,i)=>{
      const row={hash:tx.hash,from_address:sender,to_address:jury,type:2,nonce:i,
        data:{calldata:Buffer.from(tx.data.calldata.raw).toString('base64')}};
      hooks.history?.(row,i);
      return row;
    }),
    getTransaction:async({hash})=>copy(calls.find(t=>t.hash===hash)),
    async writeContractWithIntent(request,beforeSign) {
      assert.deepEqual(request,{address:jury,functionName:method,args,leaderOnly:false});
      const nonce=calls.length;
      await beforeSign({nonce});
      assert.equal(get().nonce,nonce);
      assert.equal(get().hash,undefined);
      assert.deepEqual(get().undeterminedAttempts??[],calls.map(t=>t.hash));
      calls.push({hash:hash(nonce),from_address:sender,to_address:jury,statusName:'FINALIZED',chain_id:61999,
        leader_only:false,consensus_data:{leader_receipt:[{execution_result:'SUCCESS'}],
          validators:[{mode:'validator',vote:'agree',execution_result:'SUCCESS'}]},
        data:{calldata:{raw:[...abi.calldata.encode({method,args})]}},
        ...(hooks.succeed===nonce?{result:6,result_name:'MAJORITY_AGREE'}:undecided)});
      if(hooks.lost===nonce)throw Error('response lost');
      return hash(nonce);
    },
  };
  const options={ledger,pool:null,juries,compatible:true,clients:{executor},
    load:async k=>copy(saved.get(k)),save:async(k,doc)=>{
      hooks.saving?.(doc);
      saved.set(k,copy(doc));
    },
    authorizeJuryRetry:async request=>{
      checks.push(request);
      hooks.checking?.();
      return funded.has(request.hash);
    },
  };
  const run=(recoverOnly=true,extra={},call={})=>juryWriter({...options,...extra})({...vote,recoverOnly,...call});
  return {calls,checks,get,funded,hooks,run,options};
}

test('retries only on explicitly funded recovery, preserving every finalized inconclusive hash',async()=>{
  const f=fixture();
  f.funded.add(hash(0));
  await assert.rejects(f.run(false));
  assert.deepEqual(f.checks,[]);
  await assert.rejects(f.run(false));
  assert.deepEqual(f.checks,[]);
  await assert.rejects(f.run());
  assert.deepEqual(f.checks,[{id,hash:hash(0),jury,evidenceJSON}]);
  assert.deepEqual(f.get().undeterminedAttempts,[hash(0)]);
  assert.equal(f.get().hash,hash(1));
  await assert.rejects(f.run()); // The first authorization cannot pay for the second attempt.
  assert.equal(f.calls.length,2);
  f.funded.add(hash(1));
  f.hooks.succeed=2;
  const result=await f.run();
  assert.equal(result.hash,hash(2));
  assert.deepEqual(result.undeterminedAttempts,[hash(0),hash(1)]);
  assert.equal((await f.run()).hash,hash(2));
  assert.equal(f.checks.length,3);
  assert.equal(f.calls.length,3);
});

test('missing opt-in, refused funding, provisional disagreement or stale inputs never rotate a vote',async()=>{
  const f=fixture();
  assert.throws(()=>juryWriter({...f.options,pool}),/single-ledger/);
  await assert.rejects(f.run(false));
  await assert.rejects(f.run(true,{authorizeJuryRetry:undefined}));
  await assert.rejects(f.run(true,{authorizeJuryRetry:async()=>({ok:true})}));
  await assert.rejects(f.run());
  assert.equal(f.checks.length,1);
  f.funded.add(hash(0));
  const original=copy(f.calls[0]);
  for(const patch of [
    {statusName:'UNDETERMINED'},{statusName:'VALIDATORS_TIMEOUT'},{statusName:'LEADER_TIMEOUT'},
    {result:3,result_name:'MAJORITY_TIMEOUT'},{lifecycle:{state:'finalized',outcome:'validators-timeout'}},
    {chain_id:1},{from_address:ledger},{to_address:juries[1]},{hash:hash(5)},{leader_only:true},
    {data:{calldata:{raw:original.data.calldata.raw.map(n=>n+256)}}},
    {data:{calldata:{raw:abi.calldata.encode({method,args:[id,'other']})}}},
    {data:{calldata:{raw:abi.calldata.encode({method,args,kwargs:{extra:1}})}}},
  ]){
    f.calls[0]={...original,...patch};
    await assert.rejects(f.run(),undefined,JSON.stringify(patch));
  }
  f.calls[0]=original;
  await assert.rejects(f.run(true,{}, {args:[id,evidenceJSON+' ']}),/transition differs/);
  assert.equal(f.checks.length,1);
  f.hooks.checking=()=>{f.get().hash=hash(7);};
  await assert.rejects(f.run(),/journal changed/);
  assert.equal(f.calls.length,1);
});

test('lost replacement acknowledgement survives stale history, then recovers exactly once without fresh funding',async()=>{
  const f=fixture();
  await assert.rejects(f.run(false));
  f.funded.add(hash(0));
  f.hooks.succeed=f.hooks.lost=1;
  await assert.rejects(f.run(),/response lost/);
  assert.equal(f.get().hash,undefined);
  assert.deepEqual(f.get().undeterminedAttempts,[hash(0)]);
  f.funded.clear();
  f.hooks.visible=1;
  await assert.rejects(f.run(),/Ambiguous broadcast/);
  f.hooks.visible=2;
  f.hooks.history=row=>{if(row.hash===hash(0))row.data.calldata='bad';};
  await assert.rejects(f.run(),/Changed excluded/);
  delete f.hooks.history;
  const recovered=await f.run();
  assert.equal(recovered.hash,hash(1));
  assert.deepEqual(recovered.undeterminedAttempts,[hash(0)]);
  assert.equal(f.checks.length,1);
  assert.equal(f.calls.length,2);
});

test('unconfirmed original broadcast must first recover its own hash before a retry request',async()=>{
  const f=fixture();
  f.funded.add(hash(0));
  f.hooks.lost=0;
  await assert.rejects(f.run(false),/response lost/);
  assert.equal(f.get().hash,undefined);
  await assert.rejects(f.run());
  assert.equal(f.get().hash,hash(0));
  assert.deepEqual(f.checks,[]);
  f.hooks.succeed=1;
  assert.equal((await f.run()).hash,hash(1));
  assert.equal(f.calls.length,2);
});

test('a tampered attempt list or non-undetermined excluded receipt cannot authorize another send',async()=>{
  const f=fixture();
  f.funded.add(hash(0));f.funded.add(hash(1));
  await assert.rejects(f.run(false));
  await assert.rejects(f.run());
  for(const history of [[hash(0),hash(0)],[hash(1)],['malformed'],[],null]){
    f.get().undeterminedAttempts=history;
    await assert.rejects(f.run(),/Invalid jury vote or retry history/);
  }
  f.get().undeterminedAttempts=[hash(0)];
  f.calls[0].result=6;
  await assert.rejects(f.run(),/finalized undetermined vote/);
  assert.equal(f.checks.length,1);
  assert.equal(f.calls.length,2);
});

test('interrupting the replacement intent save retains the original hash for safe recovery',async()=>{
  const f=fixture();
  await assert.rejects(f.run(false));
  f.funded.add(hash(0));
  f.hooks.saving=doc=>{if(doc.transactions.operation?.undeterminedAttempts)throw Error('save interrupted');};
  await assert.rejects(f.run(),/save interrupted/);
  assert.equal(f.get().hash,hash(0));
  assert.equal(f.calls.length,1);
  delete f.hooks.saving;
  f.hooks.succeed=1;
  assert.equal((await f.run()).hash,hash(1));
  assert.deepEqual(f.get().undeterminedAttempts,[hash(0)]);
});
