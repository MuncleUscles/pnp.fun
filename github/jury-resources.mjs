// One instance per executor lock. The SDK's existing read retry loop remains
// the only retry owner. A busy read delays the entire job, including refill.
// Separate runners choose different retry times without a shared credential.
import {read,readAccepted,sleep} from './runtime.mjs';
import {rpcRateLimit} from '../src/rpc-errors.mjs';
import {operatorHistory} from './studio-history.mjs';
import {STUDIO_READ_BUSY} from './studio-overload.mjs';

export function studioOverloaded(error){
 if(rpcRateLimit(error))return false;
 for(let i=0;i<6&&error;i++,error=error.cause){
  if(error.code===STUDIO_READ_BUSY)return true;
  const msg=[error.message,error.details,error.shortMessage].filter(s=>typeof s==='string').join(' ');
  if(/all \d+ execution slots occupied|server busy|service temporarily unavailable|Studio history HTTP (502|503|504)\b|unexpected token ['"]<['"].*<html/i.test(msg))return true;
 }
 return false;
}

export function juryResources(clients,ledger,{now=Date.now,wait=sleep,random=Math.random}={}){
 let next=0,streak=0,blocked=0,readTail=Promise.resolve(),failure;
 // At most one executing gen_call for this track. Never hold this queue
 // across receipt polling sleeps, a GitHub save, or a full Studio transaction.
 async function observed(fn){
   while(next>now())await wait(next-now());
   try{
    const value=await fn();
    streak=0;
    return value;
   }catch(error){
    if(studioOverloaded(error)){
     const ms=Math.min(30000,2000*2**Math.min(4,streak++));
     next=Math.max(next,now()+Math.floor(ms*(0.75+0.25*random())));
     blocked++;
    }
    throw error;
   }
 }
 function limited(fn){
  const result=readTail.then(()=>observed(fn));
  readTail=result.catch(()=>{});
  return result;
 }
 const source=clients.reader;
 const reader=Object.create(source);
 for(const method of ['readContract','getTransaction','getChainId']){
  reader[method]=(...args)=>limited(()=>source[method](...args));
 }
 // Serialize only fee/nonce selection, durable intent and broadcast. Every
 // caller waits for its own final receipt outside the sender's critical section.
 function operator(client){
  let tail=Promise.resolve();
  const wrapped=Object.create(client);
  if(typeof client?.writeContractWithIntent!=='function')throw Error('Journal-aware operator required');
  // Explorer pages for (sender,destination) must see a stable total. The
  // lock spans one history lookup or one broadcast, never a receipt wait.
  const targets=new Map();
  function ordered(address,fn){
   const key=address.toLowerCase();
   const result=(targets.get(key)??Promise.resolve()).then(fn);
   const done=result.catch(()=>{}).finally(()=>{
    if(targets.get(key)===done)targets.delete(key);
   });
   targets.set(key,done);
   return result;
  }
  wrapped.readOperatorHistory=query=>ordered(query.address,()=>observed(()=>operatorHistory(client,query)));
  for(const method of ['getTransaction','getChainId','getTransactionReceipt']){
   if(typeof client[method]==='function')wrapped[method]=(...args)=>observed(()=>client[method](...args));
  }
  wrapped.writeContractWithIntent=(...args)=>{
   const send=tail.then(()=>ordered(args[0].address,async()=>{
    if(failure)throw failure;
    try{return await observed(()=>client.writeContractWithIntent(...args));}
    catch(error){failure=error;throw error;}
   }));
   tail=send.catch(()=>{});
   return send;
  };
  return wrapped;
 }
 return {...clients,reader,executor:operator(clients.executor),verifier:operator(clients.verifier),
  native:(method,args)=>read(reader,ledger,method,args),
  nativeAccepted:(method,args)=>readAccepted(reader,ledger,method,args),
  admissionOpen:()=>!failure&&now()>=next,
  pressure:()=>({busyReads:blocked,remainingMs:Math.max(0,next-now()),fenced:Boolean(failure)})};
}

// GitHub Contents changes on the same branch can conflict even for distinct
// paths. Keep unrelated reads, checks and PR requests off the critical path.
export function serializeEvidenceWrites(github){
 const request=github.request.bind(github);
 let tail=Promise.resolve();
 github.request=(path,options)=>{
  if(options?.method!=='PUT'||!path.startsWith('/contents/')||options.body?.branch!=='evidence')
   return request(path,options);
  const op=tail.then(()=>request(path,options));
  tail=op.catch(()=>{});
  return op;
 };
 return github;
}
