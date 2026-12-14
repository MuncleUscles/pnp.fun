// One disposable, non-scoring experiment. No input accounts, target addresses,
// network overrides or repository writes. Explicit --run-studionet* only.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {createAccount, generatePrivateKey} from 'genlayer-js';
import {studionet} from 'genlayer-js/chains';
import {getAddress} from 'viem';
import {createStudioClient} from '../../src/studio-client.mjs';
import {digest,validateClaim} from '../../src/security.mjs';
import {acceptedOutcome,verifyFinalizedOutcome,verifyReceipt,verifyReceiptCall} from '../../src/studio.mjs';
import {shortReceipt} from '../../github/receipt-form.mjs';
import {retry,studioEndpoint,studioTransactionStatus} from '../../github/runtime.mjs';
import {juryWriter,planJuryGroups} from '../../github/jury-pipeline.mjs';
import {runJuryStream} from '../../github/jury-stream.mjs';
import {requireOpenRecord} from '../../github/open-worker.mjs';
import {attachMath} from './studionet-math.mjs';

const root=path.resolve(import.meta.dirname,'../..');
const endpoint='https://studio.genlayer.com/api';
const option=process.argv[2];
const trial=/^--(?:check|run-studionet)-(continuous|control)$/.exec(option)?.[1];
const math=option==='--check-math'||option==='--run-studionet-math';
const active=option==='--run-studionet'||option==='--run-studionet-fast'||option==='--run-studionet-math'||
  option==='--run-studionet-continuous'||option==='--run-studionet-control';
const fast=!!trial||math||option==='--check-fast'||option==='--run-studionet-fast';
assert.ok(process.argv.length===3 && (active||trial||option==='--check'||option==='--check-fast'||option==='--check-math'),
  'Use --check or --run-studionet (optional suffix -fast, -math, -control or -continuous)');
assert.equal(studionet.id,61999);
assert.equal(studionet.rpcUrls.default.http[0],endpoint);
const hashes={
  serial:'ec167785a2121827871821ae0aaec3e4719d9e577e797faeeceb7a5c93843205',
  ledger:'596a5626695ce0b6dba3905325a8d1a1548419de5bdbd9c65facc2f8741c5d95',
  pool:'3988f9be78192776aa7ad4456af3157d471af7d819dfdbf84b52f47148bc3333',
  jury:'1b526797df7dd95e09e11bd782ce5b65cbdcd5a17b59821c6d35de12dc672ae4',
};
if(fast){
  hashes.ledger='9e3336cb7dc5bbee4bbb3a025fed9c1f8c3a572a7ccd9c7210512385b38c85ce';
  delete hashes.pool;
}
if(trial)hashes.ledger='ba28ffcef55dc9ad17c459ff7f66496fd7e40d7b1e01b71c3208d95213bf223d';
const artifacts=trial?'.data/jury-continuous':fast?'.data/jury-fast':'.data/jury-compatible';
const code={};
for(const [name,file] of Object.entries({serial:'contracts/research_v6.py',ledger:artifacts+'/ledger.py',
  ...(!fast&&{pool:'contracts/jury_pool.py'}),jury:artifacts+'/jury.py'})){
  code[name]=fs.readFileSync(path.join(root,file),'utf8');
  assert.equal(digest(code[name]),hashes[name],'Run the matching reviewed build and check hashes');
}

const actors=['upgrader','verifier','executor'];
const accounts=Array.from({length:9},()=>createAccount(generatePrivateKey()));
const addresses=accounts.map(a=>a.address.toLowerCase());
const [upgrader,verifier,executor]=addresses;
assert.equal(new Set(addresses).size,9);
const clients=Object.fromEntries(actors.map((name,i)=>[name,createStudioClient({account:accounts[i],endpoint})]));
const reader=clients.executor;
const deployed=new Map();
const mixed=trial?(await import('./continuous-fixtures.mjs')).mixedFixtures:null;
function target(address){
  assert.ok(deployed.has(address),'Address outside the disposable deployment');
  return getAddress(address);
}
function fixtures(ledger){
  if(trial)return mixed({ledger,verifier,executor,upgrader,owners:addresses.slice(3)});
  const result=JSON.parse(execFileSync(process.env.PYTHON || path.join(root,'.venv/bin/python'),
    ['-B',path.join(import.meta.dirname,'fixtures.py'),ledger,verifier,executor,upgrader,...addresses.slice(3)],
    {cwd:root,env:{PATH:process.env.PATH},encoding:'utf8'}));
  result.config.freeze_on_deploy=false;
  result.claims=result.claims.slice(0,4);
  if(math)attachMath(result);
  // Exercise different payload sizes. These synthetic reflexivity statements
  // are deliberately trivial, suited to testing consensus on negative decisions.
  for(const [i,item] of result.claims.entries()){
    const {id,claim}=item;
    assert.equal(id,'s'+(i+1));
    assert.equal(claim.repository,'fixture/open-research');
    validateClaim(claim,{problem:result.config.problem,domain:'jury.localhost',chainId:61999,contract:ledger,policy:result.config.policy,branch:'research'});
    const e=JSON.parse(item.evidenceJSON);
    if(!math){
      const bundle=JSON.parse(e.proof);
      bundle.definitions=Array.from({length:[0,40,120,240][i]},(_,j)=>
        'def sample'+i+'offset'+j+' (n : Nat) : Nat := n + '+(j+1)).join('\n');
      e.proof=JSON.stringify(bundle,null,2)+'\n';
      e.artifact_hash=digest('closure:'+e.proof);
      e.bundle_hash=digest(e.proof);
    }
    assert.equal(e.claim_digest,digest(claim));
    assert.equal(e.wallet,claim.wallet);
    assert.equal(e.pr,claim.pr);
    item.evidenceJSON=JSON.stringify(e);
  }
  const payloads=result.claims.map(item=>JSON.parse(item.evidenceJSON));
  for(const field of ['github_author_id','wallet','pr','artifact_hash','bundle_hash','proposition_hash','statement_hash'])
    assert.equal(new Set(payloads.map(e=>e[field])).size,4);
  return result;
}
const stub='0x'+'1'.repeat(40);
const sample=fixtures(stub);
// The six-settlement arms can exceed the public hourly allowance. Do not
// silently consume a worker credential or start an underfunded experiment.
// Only the approved Studio RPC transport below receives the quota credential.
const trialEndpoint=active&&trial?studioEndpoint({STUDIO_API_KEY:process.env.ETHPQ_BENCHMARK_STUDIO_KEY}):null;
delete process.env.ETHPQ_BENCHMARK_STUDIO_KEY;
if(active&&trial)assert.ok(trialEndpoint,'Mixed trial requires a dedicated Studio allowance');
const sizes=sample.claims.map(x=>Buffer.byteLength(x.evidenceJSON));
assert.deepEqual(planJuryGroups({ledger:stub,pool:'0x'+'2'.repeat(40),claims:sample.claims}).held,[]);
assert.throws(()=>target(stub));
const dir=active ? fs.mkdtempSync(path.join(root,artifacts,'studionet-')) : null;
function log(event,details={}){
  const line=JSON.stringify({event,at:new Date().toISOString(),...details});
  if(dir)fs.appendFileSync(path.join(dir,'events.jsonl'),line+'\n',{flush:true});
  console.log(line);
}
const transport=globalThis.fetch;
const envelopes=new Set();
let requests=0,next=0,cleanup=false;
globalThis.fetch=async (input,init)=>{
  const url=input instanceof Request?input.url:String(input);
  const history=trial&&url.startsWith('https://explorer-studio.genlayer.com/api/transactions?');
  assert.ok(active && (url===endpoint||history),'Only public Studionet is allowed');
  // Keep the last requests for pausing the disposable ledger on early exit.
  assert.ok(requests<(trial==='continuous'&&!cleanup?1050:1100),'Request budget exceeded');
  requests++;
  if(history){
    const params=new URL(url).searchParams;
    assert.ok(!init.body&&(init.method??'GET')==='GET'&&deployed.has(params.get('address')?.toLowerCase())&&
      [verifier,executor].includes(params.get('search')?.toLowerCase()));
  }
  const body=history?{method:'history'}:JSON.parse(init.body);
  assert.ok(!Array.isArray(body));
  if(body.method==='eth_sendRawTransaction'){
    const id=digest(body.params[0]);
    assert.ok(!envelopes.has(id)&&envelopes.size<32,'No rebroadcast or budget overrun');
    envelopes.add(id);
  }
  const start=Math.max(Date.now(),next);
  next=start+(body.method==='gen_call'?1500:450);
  if(start>Date.now())await sleep(start-Date.now());
  const r=await transport(trialEndpoint&&!history?trialEndpoint:input,
    {...init,redirect:'error',signal:AbortSignal.timeout(60000)});
  if(!r.ok)log('http',{method:body.method,status:r.status});
  const remaining=r.headers.get('x-ratelimit-remaining'),reset=r.headers.get('x-ratelimit-reset');
  if(remaining&&reset&&Number(remaining)<=5&&Number(reset)>0&&Number(reset)<=(trial?3600:60)){
    next=Math.max(next,Date.now()+(Number(reset)+1)*1000);
    log('rate-wait',{method:body.method,bucket:r.headers.get('x-ratelimit-bucket'),remaining,reset});
  }
  return r;
};
// The live Studio fee policy can require refundable TEST deposits. The only
// faucet recipients are new benchmark participants generated in memory here.
async function fund(role,amount){
  const address=clients[role].account.address;
  const before=await reader.getBalance({address});
  assert.equal(before,0n);
  const response=await fetch(endpoint,{method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({jsonrpc:'2.0',id:1,method:'sim_fundAccount',params:[address,String(amount*10n**18n)]})});
  const body=await response.json();
  if(body.error)log('faucet-error',{role,code:body.error.code,reason:String(body.error.message).slice(0,160)});
  assert.ok(response.ok&&!body.error&&body.id===1);
  for(let n=0;n<12;n++){
    const balance=await reader.getBalance({address});
    if(balance>=amount*10n**18n){log('faucet',{role,testGEN:String(amount)});return;}
    await sleep(2500);
  }
  throw Error('Test faucet did not settle');
}

const recorded=new Set();
function sent(role,label,hash,id){
  assert.match(hash,/^0x[0-9a-f]{64}$/i);
  assert.ok(!recorded.has(hash));
  recorded.add(hash);
  log('sent',{role,label,hash,id});
}
async function receipt(hash,role,expected,release){
  const label=expected.method;
  // Observe acceptance during the parallel arm too. Preserve finality barriers.
  if(!expected.rollback&&['register_and_assign','judge','accept_batch'].includes(label))release??=()=>{};
  const deadline=Date.now()+600000;
  do{
    const tx=await retry(()=>reader.getTransaction({hash}));
    const status=studioTransactionStatus(tx);
    if(release&&status==='ACCEPTED'&&acceptedOutcome(tx,expected)){
      verifyReceiptCall(tx,expected);
      assert.equal(tx.from_address.toLowerCase(),clients[role].account.address.toLowerCase());
      log('accepted',{label,hash});
      release();
      release=undefined;
    }
    if(status==='FINALIZED'){
      assert.equal(tx.hash.toLowerCase(),hash.toLowerCase());
      assert.equal(tx.from_address.toLowerCase(),clients[role].account.address.toLowerCase());
      log('finalized',{label,receipt:shortReceipt(tx)});
      if(label.startsWith('deploy-'))verifyFinalizedOutcome(tx);
      else if(expected.rollback){
        assert.ok(fast&&label==='register_and_assign');
        verifyFinalizedOutcome(tx,{execution:'ERROR'});
        verifyReceiptCall(tx,expected);
        const result=[tx.consensus_data.leader_receipt].flat()[0].result;
        assert.ok(['rollback','contract_error'].includes(result.status));
        assert.equal(result.payload.replace(/^UserError: /,''),'prior review of exact content');
      }else verifyReceipt(tx,expected);
      return tx;
    }
    assert.ok(!['CANCELED','UNDETERMINED','LEADER_TIMEOUT','VALIDATORS_TIMEOUT'].includes(status),status);
    await sleep(4500);
  }while(Date.now()<deadline);
  throw Error('Timed out waiting for finality');
}
const queues=new Map();
function broadcast(role,send){
  const next=(queues.get(role)??Promise.resolve()).then(send);
  queues.set(role,next);
  return next;
}
async function deploy(name,args){
  const hash=await broadcast('upgrader',()=>clients.upgrader.deployContract({code:code[name],args,leaderOnly:false}));
  const method='deploy-'+name;
  sent('upgrader',method,hash);
  const tx=await receipt(hash,'upgrader',{method});
  const address=getAddress(tx.data?.contract_address||tx.to_address).toLowerCase();
  assert.ok(!addresses.includes(address)&&address!=='0x'+'0'.repeat(40)&&!deployed.has(address));
  const bytes=await retry(()=>reader.request({method:'gen_getContractCode',params:[getAddress(address)]}));
  assert.ok(typeof bytes==='string' && bytes.length<700000 && Buffer.from(bytes,'base64').toString('base64')===bytes);
  assert.equal(digest(Buffer.from(bytes,'base64')),hashes[name],'Different deployed contract');
  deployed.set(address,name);
  log('deployed',{name,address,hash});
  return address;
}
const view=(address,functionName,...args)=>retry(()=>reader.readContract({
  address:target(address),functionName,args,transactionHashVariant:'latest-final'}));
async function call(role,address,method,args,release,rollback=false){
  const permitted={configure_juries:['upgrader','ledger'],set_jury_intake:['upgrader','ledger'],
    register:['verifier','serial'],adjudicate:['executor','serial'],...(fast&&{
      register_and_assign:['verifier','ledger'],judge:['executor','jury'],accept_batch:['executor','ledger']})};
  assert.deepEqual(permitted[method],[role,deployed.get(address)]);
  const hash=await broadcast(role,()=>clients[role].writeContract({address:target(address),functionName:method,args,leaderOnly:false}));
  const independent=method==='adjudicate'||method==='judge';
  sent(role,method,hash,independent?args[0]:undefined);
  await receipt(hash,role,{method,address,args,hash,independent,rollback},release);
  return hash;
}

async function serial(ledger,claims){
  const pending=[];
  let failed;
  try{
    for(const [role,method,args] of [
      ...claims.map(c=>['verifier','register',[c.evidenceJSON]]),
      ...claims.map(c=>['executor','adjudicate',[c.id,0,c.evidenceJSON]]),
    ]){
      if(failed)break;
      const ready=Promise.withResolvers();
      pending.push(call(role,ledger,method,args,ready.resolve).catch(error=>{failed??=error;}).finally(ready.resolve));
      await ready.promise;
    }
  }finally{await Promise.all(pending);}
  if(failed)throw failed;
}
async function stream(ledger,claims,pool,juries){
  const local={};
  for(const role of ['executor','verifier']){
    const client=clients[role];
    local[role]={account:client.account,getChainId:()=>client.getChainId(),readOperatorHistory:async()=>[],
      getTransaction:req=>client.getTransaction(req),
      async writeContractWithIntent(request,save){
        assert.ok([ledger,pool,...juries].includes(request.address)&&
          ['register_jury_pair','reserve_pair','assign_pair','judge','accept_jury','accept_pair','advance_juries'].includes(request.functionName));
        const hash=await broadcast(role,()=>client.writeContractWithIntent({...request,address:target(request.address)},save));
        sent(role,request.functionName,hash,request.functionName==='judge'?request.args[0]:undefined);
        return hash;
      }};
  }
  const file=key=>path.join(dir,digest(key)+'.json');
  const io={load:key=>fs.existsSync(file(key))?JSON.parse(fs.readFileSync(file(key),'utf8')):null,
    save(key,item){const p=file(key);fs.writeFileSync(p+'.tmp',JSON.stringify(item),{flush:true});fs.renameSync(p+'.tmp',p);}};
  const writer=juryWriter({ledger,pool,juries,clients:local,compatible:true,...io});
  const write=async op=>{
    const tx=await writer(op);
    assert.ok(recorded.has(tx.hash));
    log('finalized',{label:op.method,receipt:shortReceipt(tx.receipt)});
    return tx;
  };
  const {rows}=await runJuryStream({ledger,pool,juries,claims,write,view,compatible:true,...io});
  log('stream-results',{rows});
  assert.deepEqual(rows.map(row=>row.status),claims.map(()=>'provisional'));
  assert.equal(new Set(rows.map(row=>row.jury)).size,4);
}

// An invalid last item must revert the complete operation, including every
// first-item content fence. The timed run then registers all four cleanly.
async function rollbackProbe(ledger){
  const {claims}=fixtures(ledger);
  const witness=claims.map(c=>JSON.parse(c.evidenceJSON));
  witness[3].artifact_hash=witness[0].artifact_hash;
  const before=await view(ledger,'jury_cutover');
  assert.equal(Number(before.records),0);
  assert.equal(Number(before.pending),0);
  const hash=await call('verifier',ledger,'register_and_assign',[witness.map(e=>JSON.stringify(e))],undefined,true);
  assert.deepEqual(await view(ledger,'jury_cutover'),before);
  for(const {id} of claims)assert.deepEqual(await view(ledger,'jury_assignment',id),{});
  log('verified-rollback',{hash,records:0,pending:0,assignments:0});
}

// One-shot latency experiment only. No repair, appeals, retries or settlement.
// Each separate jury still requires a genuine finalized independent verdict.
async function atomicBatch(ledger,claims,juries){
  const witnesses=claims.map(c=>c.evidenceJSON),keys=claims.map(c=>c.id);
  assert.equal(claims.length,4);
  await call('verifier',ledger,'register_and_assign',[witnesses]);
  const assignments=await Promise.all(claims.map(({id})=>view(ledger,'jury_assignment',id)));
  for(const [i,a] of assignments.entries()){
    const {round,context,...rest}=a;
    assert.deepEqual(rest,{ledger,key:keys[i],jury:juries[i],digest:digest(witnesses[i]),status:'assigned'});
    assert.ok(round===0||round==='0');
    assert.match(context,/^[0-9a-f]{64}$/);
  }
  const votes=await Promise.allSettled(juries.map((jury,i)=>call('executor',jury,'judge',[keys[i],witnesses[i]])));
  for(const vote of votes)if(vote.status==='rejected')throw vote.reason;
  await call('executor',ledger,'accept_batch',[keys,witnesses]);
}

async function measure(name,ledger,run){
  const {claims}=fixtures(ledger);
  const start=Date.now();
  log('start',{name,ledger,claims:claims.map(c=>c.claim)});
  await run(ledger,claims);
  const elapsedMs=Date.now()-start;
  const decisions=[],bands=[];
  for(const {id,evidenceJSON} of claims){
    const r=requireOpenRecord(await view(ledger,'get',id),evidenceJSON,{protocolVersion:6});
    assert.equal(r.status,'provisional');
    assert.equal(r.credited_points,'0');
    assert.equal(typeof r.verdict.accept,'boolean');
    assert.ok(Number(r.deadline)>0);
    decisions.push(r.verdict.accept);
    const {novelty,significance,reusability}=r.verdict;
    bands.push({novelty,significance,reusability});
  }
  assert.equal((await view(ledger,'get_points',addresses[3])).total_awarded,'0');
  log('measured',{name,ledger,elapsedMs,decisions,bands});
  return elapsedMs;
}
async function run(){
  log('disposable',{hashes,sizes,dir,fast,math});
  assert.equal(await reader.getChainId(),61999);
  await fund('upgrader',3n);
  await fund('executor',4n);
  await fund('verifier',2n);
  const create=(name)=>deploy(name,[JSON.stringify({...sample.config,initial_code_hash:hashes[name]})]);
  const [ledger,control]=await Promise.all([create('ledger'),create('serial')]);
  const [pool,...juries]=await Promise.all([fast?null:deploy('pool',[executor,[ledger]]),
    ...Array.from({length:4},()=>deploy('jury',[ledger,executor]))]);
  await call('upgrader',ledger,'configure_juries',fast?[juries]:[pool,juries]);
  assert.deepEqual(await view(ledger,'jury_config'),fast?{juries}:{pool,juries});
  await call('upgrader',ledger,'set_jury_intake',[true]);
  let a,b;
  try{
    if(fast)await rollbackProbe(ledger);
    a=await measure('serial',control,serial);
    b=await measure('stream',ledger,(l,claims)=>fast?atomicBatch(l,claims,juries):stream(l,claims,pool,juries));
  }finally{
    await call('upgrader',ledger,'set_jury_intake',[false]);
  }
  log('comparison',{serialMs:a,streamMs:b,requests,transactions:recorded.size});
}

if(!active)log('offline',{sizes,hashes,requests,fast,math,trial});
else try{
  if(trial){
    const {benchmark}=await import('./continuous-benchmark.mjs');
    log('isolated',{trial,hashes,sizes,dir});
    assert.equal(await reader.getChainId(),61999);
    await fund('upgrader',3n);
    await fund('executor',4n);
    await fund('verifier',2n);
    const name=trial==='control'?'serial':'ledger';
    const ledger=await deploy(name,[JSON.stringify({...sample.config,initial_code_hash:hashes[name]})]);
    const juries=trial==='control'?[]:await Promise.all([deploy('jury',[ledger,executor]),deploy('jury',[ledger,executor])]);
    if(juries.length)await call('upgrader',ledger,'configure_juries',[juries]);
    try{
      if(juries.length)await call('upgrader',ledger,'set_jury_intake',[true]);
      await benchmark({ledger,juries,verifier,executor,clients,claims:fixtures(ledger).claims,dir,log,sent});
    }finally{
      cleanup=true;
      if(juries.length)await call('upgrader',ledger,'set_jury_intake',[false]);
    }
    if(juries.length)assert.equal((await view(ledger,'jury_cutover')).enabled,false);
    log('finished',{trial,requests,transactions:recorded.size});
  }else await run();
}
catch(error){
  // Never emit full SDK errors (signed calldata and raw transports may be included).
  const firstLine=String(error.shortMessage??error.message).split('\n')[0];
  log('failure',{name:error.name,reason:firstLine.replace(/glk_[A-Za-z0-9._~-]+/g,'[redacted]').slice(0,160),
    code:typeof error.code==='number'?error.code:undefined,requests,transactions:recorded.size});
  process.exitCode=1;
}
