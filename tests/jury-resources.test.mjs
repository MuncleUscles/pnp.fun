import test from 'node:test';
import assert from 'node:assert/strict';
import {juryResources,serializeEvidenceWrites,studioOverloaded} from '../github/jury-resources.mjs';
import {studioRead} from '../github/studio-overload.mjs';

const idle={writeContractWithIntent:async()=>{}};
const mock=(client,opts)=>juryResources({verifier:idle,executor:idle,reader:{},...client},'ledger',opts);
test('a transport error sanitized by the V6 read layer closes the pilot admission gate',async()=>{
 const c=mock({reader:{readContract:()=>studioRead(()=>{throw Object.assign(Error('unknown'),{status:503});})}});
 await assert.rejects(c.reader.readContract(),{code:'STUDIO_READ_BUSY'});
 assert.equal(c.admissionOpen(),false);
 assert.equal(c.pressure().busyReads,1);
});
test('a single gen_call lane cools all fresh admissions on a wrapped busy error without retrying a request',async()=>{
 let time=0,count=0,active=0;
 const err=Object.assign(Error('Version of JSON-RPC protocol is not supported.'),{details:'Server busy: all 8 execution slots occupied, retry later'});
 const delays=[];
 const c=mock({reader:{async readContract(){
  assert.equal(++active,1);
  await Promise.resolve();
  active--;
  if(++count<3)throw err;
  return 42;
 }}},{now:()=>time,wait:async ms=>{delays.push(ms);time+=ms;},random:()=>0});
 await assert.rejects(c.reader.readContract(),e=>e===err);
 assert.equal(c.admissionOpen(),false);
 const results=await Promise.allSettled([c.reader.readContract(),c.reader.readContract()]);
 assert.equal(results[0].reason,err);
 assert.equal(results[1].value,42);
 assert.equal(count,3);
 assert.deepEqual(delays,[1500,3000]);
 assert.equal(c.admissionOpen(),true);
 assert.equal(c.pressure().busyReads,2);
 assert.equal(studioOverloaded(Error("Unexpected token '<', \"<html>")),true);
 assert.equal(studioOverloaded(Error('validator voted against')),false);
 assert.equal(studioOverloaded(Object.assign(Error('Server busy'),{code:-32029})),false);
});
test('a queued settlement cannot reuse a nonce after uncertain judge broadcast',async()=>{
 const gate=Promise.withResolvers(),seen=[];
 const c=mock({executor:{async writeContractWithIntent(value){
  seen.push(value.name);await gate.promise;throw Error('broadcast response lost');
 }}});
 const writes=['vote','settlement'].map(name=>c.executor.writeContractWithIntent({name,address:'ledger'}));
 await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(seen,['vote']);
 gate.resolve();
 assert.deepEqual((await Promise.allSettled(writes)).map(t=>t.status),['rejected','rejected']);
 assert.deepEqual(seen,['vote']);
 assert.equal(c.admissionOpen(),false);
});
test('evidence writes serialize independently of GitHub discovery and check requests',async()=>{
 const gate=Promise.withResolvers(),arrived=[];
 const api=serializeEvidenceWrites({async request(path){
  arrived.push(path); if(path.endsWith('/a'))await gate.promise;
 }});
 const put={method:'PUT',body:{branch:'evidence'}};
 const a=api.request('/contents/a',put),b=api.request('/contents/b',put);
 await Promise.resolve();
 await api.request('/pulls/1');
 assert.deepEqual(arrived,['/contents/a','/pulls/1']);
 gate.resolve();
 await Promise.all([a,b]);
 assert.equal(arrived.at(-1),'/contents/b');
});

test('history paging excludes broadcasts to that address and busy receipts pause admission',async()=>{
 const pending=Promise.withResolvers(),order=[];
 let time=0;
 const c=mock({executor:{
  async readOperatorHistory(){order.push('scan');await pending.promise;order.push('complete');return [];},
  async writeContractWithIntent(){order.push('send');},
  async getTransaction(){throw Error('Service temporarily unavailable');},
 }},{now:()=>time,wait:async ms=>{time+=ms;},random:()=>0});
 const scan=c.executor.readOperatorHistory({address:'ledger'});
 const send=c.executor.writeContractWithIntent({address:'LEDGER'});
 await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(order,['scan']);
 pending.resolve();
 await Promise.all([scan,send]);
 assert.deepEqual(order,['scan','complete','send']);
 await assert.rejects(c.executor.getTransaction({}),/unavailable/);
 assert.equal(c.admissionOpen(),false);
});
