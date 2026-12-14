// Single disposable arm under studionet.mjs's endpoint and envelope limits.
// The two arms have disjoint test identities and never touch a track repository.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {getAddress} from 'viem';
import {digest} from '../../src/security.mjs';
import {verifyReceipt} from '../../src/studio.mjs';
import {juryResources} from '../../github/jury-resources.mjs';
import {requireOpenRecord} from '../../github/open-worker.mjs';
import {shortReceipt} from '../../github/receipt-form.mjs';
import {read,retryStudioRead} from '../../github/runtime.mjs';
import {continuousArm} from './continuous-arm.mjs';

export function journal(dir){
  const file=key=>path.join(dir,digest(key)+'.json');
  return {
    load(key){
      const name=file(key);
      if(!fs.existsSync(name))return null;
      const {id,value,checksum}=JSON.parse(fs.readFileSync(name,'utf8'));
      assert.equal(id,key);
      assert.equal(checksum,digest(value));
      return value;
    },
    save(key,value){
      const name=file(key),content=JSON.stringify({id:key,value,checksum:digest(value)});
      fs.writeFileSync(name+'.tmp',content,{mode:0o600,flush:true});
      fs.renameSync(name+'.tmp',name);
      const handle=fs.openSync(dir,'r');
      try{fs.fsyncSync(handle);}finally{fs.closeSync(handle);}
    },
  };
}

export function permittedWrite({ledger,juries,claims},role,request){
  const {address,functionName:method,args,leaderOnly}=request;
  assert.equal(leaderOnly,false);
  assert.deepEqual(Object.keys(request).sort(),['address','args','functionName','leaderOnly']);
  assert.equal(address===ledger||method==='judge'&&juries.includes(address),true);
  const review=method==='judge'||method==='adjudicate';
  const registration=method==='register_and_assign'||method==='register';
  assert.equal(role,registration?'verifier':'executor');
  const terminal=['confirm_merge','finalize'].includes(method);
  const allowed=juries.length?['register_and_assign','judge','accept_batch']:['register','adjudicate'];
  assert.ok(terminal||allowed.includes(method));
  const witness=value=>{
    const row=claims.find(c=>c.id===value||c.evidenceJSON===value);
    assert.ok(row,'Unknown fixture claim');
    return row;
  };
  if(method==='register_and_assign'){
    assert.ok(args[0].length>=1&&args[0].length<=juries.length);
    const start=claims.indexOf(witness(args[0][0]));
    assert.deepEqual(args,[claims.slice(start,start+args[0].length).map(row=>row.evidenceJSON)]);
    return args[0].map(v=>witness(v).id);
  }
  const {id,evidenceJSON,claim}=witness(method==='accept_batch'?args[0][0]:args[0]);
  // The SDK decodes integer round zero as a bigint before journaled signing.
  const round=args[1]===0n?0n:0;
  const values={
    register:[evidenceJSON],adjudicate:[id,round,evidenceJSON],judge:[id,evidenceJSON],
    accept_batch:[[id],[evidenceJSON]],finalize:[id,round],
    confirm_merge:[id,claim.head,digest('merge:'+id).slice(0,40)],
  };
  assert.deepEqual(args,values[method]);
  if(review)assert.equal(method==='judge'?juries.includes(address):address===ledger,true);
  return [id];
}

export async function audit({ledger,juries,claims,view,reports,decisions}){
  assert.equal(claims.length,6);
  assert.equal(reports.length,claims.length);
  assert.equal(new Set(reports.map(row=>row.terminalTx)).size,claims.length);
  let total=0n,credits=0;
  const balances=[];
  for(const [index,{id,claim,evidenceJSON}] of claims.entries()){
    const r=requireOpenRecord(await view(ledger,'get',id),evidenceJSON,{protocolVersion:6});
    const report=reports.find(t=>t.id===id);
    assert.equal(r.status,report.status);
    assert.equal(r.verdict.accept,decisions[index]);
    assert.ok(['credited','rejected'].includes(r.status));
    const points=await view(ledger,'get_points',claim.wallet);
    const credited=r.status==='credited';
    assert.equal(r.verdict.accept,credited);
    assert.equal(r.credited_points,points.points);
    assert.equal(report.points,points.points);
    if(credited){
      assert.ok(r.verdict.accept&&r.reserve_settled);
      assert.equal(r.merge_commit,digest('merge:'+id).slice(0,40));
      assert.equal(r.reserve_returned,r.impact_reserve);
      assert.equal(BigInt(r.initial_paid)+BigInt(r.reserve_returned),BigInt(r.award_budget));
      credits++;
    }else assert.equal(BigInt(r.verdict.award),0n);
    assert.equal(BigInt(points.points),credited?BigInt(r.award_budget):0n);
    assert.equal(points.total_reserved_points,'0');
    assert.equal(points.total_award_budgets,points.total_awarded);
    assert.equal(points.transferable,false);
    balances.push(points);
    total+=BigInt(points.points);
  }
  assert.ok(balances.every(p=>BigInt(p.total_awarded)===total));
  if(juries.length){
    const state=await view(ledger,'jury_cutover');
    assert.deepEqual([Number(state.pending),Number(state.records),Number(state.credits)],[0,6,credits]);
    assert.deepEqual((await view(ledger,'jury_capacity')).active,Object.fromEntries(juries.map(j=>[j,[]])));
  }
  return {credits,rejections:6-credits,points:String(total)};
}

export async function benchmark({ledger,juries,verifier,executor,clients,claims,dir,log,sent}){
  assert.ok([0,2].includes(juries.length));
  assert.equal(new Set([ledger,verifier,executor,...juries]).size,3+juries.length);
  assert.equal(claims.length,6);
  const addresses=new Set([ledger,...juries]);
  const fixture={ledger,juries,claims};
  // Match runtime.clientFor. One immutable public transport per invocation.
  // Only a successful Studionet response can satisfy later checks.
  const chain=await clients.executor.getChainId();
  assert.equal(chain,61999);
  const getChainId=async()=>chain;
  const calls=new Map(),outputs=new Set(),bindings=new Set();
  const operator=role=>{
    const source=clients[role];
    return {
      account:source.account,
      getChainId,
      getTransaction:req=>source.getTransaction(req),
      getTransactionCount:req=>source.getTransactionCount(req),
      async writeContractWithIntent(request,save){
        const ids=permittedWrite(fixture,role,request);
        const {functionName:method,address,args}=request;
        const independent=['judge','adjudicate'].includes(method);
        const step=['confirm_merge','finalize'].includes(method)?'terminal':method;
        for(const id of ids){
          const key=step+':'+id;
          assert.ok(!bindings.has(key),'Duplicate benchmark operation');
          bindings.add(key);
        }
        const hash=await source.writeContractWithIntent({...request,address:getAddress(address)},save);
        sent(role,method,hash,ids.join(','));
        calls.set(hash,{address,method,args,independent,hash,role,ids});
        if(step==='terminal')outputs.add(hash);
        return hash;
      },
    };
  };
  const raw=clients.executor;
  const reader={getChainId,getTransaction:q=>raw.getTransaction(q),
    readContract:q=>{
      assert.ok(addresses.has(q.address.toLowerCase()));
      assert.equal(q.transactionHashVariant,'latest-final');
      return raw.readContract({...q,address:getAddress(q.address)});
    }};
  const safe=juryResources({reader,verifier:operator('verifier'),executor:operator('executor')},ledger);
  // The direct receipt and settlement readers bypass runtime.read. Give them
  // its read retry policy exactly once, outside the per-track pressure gate.
  // Operator broadcasts never use this wrapper.
  const finalizedReader={
    getChainId,
    getTransaction:req=>retryStudioRead(()=>safe.reader.getTransaction(req)),
    readContract:req=>retryStudioRead(()=>safe.reader.readContract(req)),
  };
  const view=(address,functionName,...args)=>read(safe.reader,address,functionName,args);
  const store=journal(dir);
  const arm=juries.length?continuousArm:(await import('./continuous-control.mjs')).controlArm;
  log('arm-start',{ledger,juries,proofs:claims.map(row=>digest(JSON.parse(row.evidenceJSON).proof))});
  const result=await arm({...fixture,verifier,executor,clients:{...safe,reader:finalizedReader},store,view,log,wait});
  assert.equal(outputs.size,6);
  for(const row of result.reports){
    assert.ok(outputs.has(row.terminalTx));
    assert.deepEqual(calls.get(row.terminalTx).ids,[row.id]);
  }
  for(const [hash,request] of calls){
    const tx=await finalizedReader.getTransaction({hash});
    verifyReceipt(tx,request);
    assert.equal(tx.from_address.toLowerCase(),request.role==='verifier'?verifier:executor);
    log('audited',{method:request.method,ids:request.ids,receipt:shortReceipt(tx)});
  }
  const totals=await audit({...fixture,view,...result});
  log('verified',{...totals,...result,operations:calls.size,pressure:safe.pressure()});
}
