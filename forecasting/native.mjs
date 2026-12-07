import {createClient} from 'genlayer-js';
import {studionet} from 'genlayer-js/chains';
import {need} from './core.mjs';
const normalize=v=>v instanceof Map?Object.fromEntries([...v].map(([k,x])=>[k,normalize(x)])):Array.isArray(v)?v.map(normalize):typeof v==='bigint'?String(v):v&&typeof v==='object'?Object.fromEntries(Object.entries(v).map(([k,x])=>[k,normalize(x)])):v;
export async function captureNative(source,{client=createClient({chain:studionet}),now=()=>new Date().toISOString()}={}){
 // The first two published definitions predate the problem field.
 const track=source.problem??'p-vs-np';
 const startedAt=now();need(Number(await client.getChainId())===source.chainId,'Wrong chain');
 const read=async(functionName,args=[])=>normalize(await client.readContract({address:source.contract,functionName,args,transactionHashVariant:'latest-final'}));
 const config=await read('get_config');need(config.policy===source.policyHash&&config.problem===track&&config.repository==='MuncleUscles/'+track,'Wrong research policy');
 const before=await read('get_federation_state'),total=Number(before.research_records);
 need(Number.isSafeInteger(total)&&total>=0,'Invalid registry size');
 const ids=new Set();
 let offset=0;
 do {
  const page=await read('list_contributions',[offset,100]);
  const end=Math.min(offset+100,total);
  need(Number(page.total)===total&&Array.isArray(page.items)&&page.items.length===end-offset,'Incomplete native index');
  for(const id of page.items) {
   need(typeof id==='string'&&id.length>0&&!ids.has(id),'Duplicate or invalid native index entry');
   ids.add(id);
  }
  need(end===total ? page.next_offset===null : page.next_offset!=null&&Number(page.next_offset)===end,'Incomplete native index cursor');
  offset=end;
 } while(offset<total);
 const records=[];for(const id of ids){const r=await read('get',[id]);need(r.evidence?.id===id&&r.evidence.contract?.toLowerCase()===source.contract.toLowerCase()&&r.evidence.problem===track&&r.evidence.policy===source.policyHash,'Native record scope mismatch');records.push(r);}
 const after=await read('get_federation_state');need(before.state_revision===after.state_revision,'Native state changed');
 return {source,startedAt,completedAt:now(),config,before,after,records,complete:true};
}
