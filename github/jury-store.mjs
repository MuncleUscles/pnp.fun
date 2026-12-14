// The Actions executor lock spans the rotation and settlement passes, across
// processes. Contents PUT also compares the exact last observed blob, so an
// unexpected writer cannot silently replace an intent. Only public evidence,
// never clients, credentials, or the workflow environment, goes to this store.
import {isDeepStrictEqual as same} from 'node:util';
import {abi} from 'genlayer-js';
import {digest} from '../src/security.mjs';
import {EvidenceChangedElsewhere,gitBlobSha,readEvidenceFile,serializeEvidenceFile} from './evidence-file.mjs';
import {juryCandidate} from './parallel-jury.mjs';
import {requireOpenRecord,V6_HEADER_FIELDS} from './open-worker.mjs';

const format = 'jury-store-v1';
const hash = h => typeof h==='string' && /^[a-f0-9]{64}$/.test(h);
const commit = h => typeof h==='string' && /^[a-f0-9]{40}$/.test(h) && !/^0+$/.test(h);
const tx = h => typeof h==='string' && /^0x[a-f0-9]{64}$/i.test(h) && !/^0x0+$/.test(h);
const id = s => typeof s==='string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,99}$/.test(s);
const claimFields = new Set(['version','domain','chainId','problem','repository','pr','head','base','branch',
  'contract','policy','submission_path','submission_hash','wallet','nonce','expires','protocol_commit']);
const exact = (obj,...keys) => obj && typeof obj==='object' && !Array.isArray(obj) &&
  Object.keys(obj).length===keys.length && keys.every(k => Object.hasOwn(obj,k));
function check(ok,message) { if (!ok) throw Error(message); }

// A signed tail has a distinct retirement marker. Keep its journal immutable,
// including the original intent and sanitized failure. The coordinator must
// separately verify the full receipt and finalized ledger state on each use.
export function failedAdmissionMarker({ledger,juries,verifier},plan,journal) {
  const last=plan?.steps?.at(-1),ids=last?.ids;
  check(last?.op==='register' && Array.isArray(ids) && ids.length>0 && ids.length<=juries.length &&
    new Set(ids).size===ids.length && same(ids,plan.claims.slice(-ids.length).map(c=>c.id)),
    'No exact trailing atomic admission');
  const stage='register:'+(plan.claims.length-ids.length),method='register_and_assign';
  const args=[plan.claims.slice(-ids.length).map(c=>c.evidenceJSON)];
  const op=journal?.transactions?.operation,receipt=op?.failedReceipt;
  const argsSha256=digest(abi.calldata.encode(args));
  check(same(journal?.identity,{ledger,pool:null,juries,stage,ids,sender:verifier,address:ledger,method,
    argsDigest:digest(args),compatible:true}) && exact(journal.transactions,'operation') &&
    same(op?.intent,{address:ledger,sender:verifier,method,argsSha256,independent:false}) &&
    tx(op.hash) && !Object.hasOwn(op,'receipt') && !op.ambiguousHistory && !op.transportFailure &&
    receipt?.hash===op.hash && receipt.method===method && receipt.argsSha256===argsSha256 &&
    receipt.statusName==='FINALIZED' && receipt.leader_only===false &&
    receipt.consensus_data?.leader_receipt?.[0]?.execution_result==='ERROR',
    'No exact failed atomic admission journal');
  return {ids,snapshot:digest(plan),failedRegistration:{hash:op.hash,receipt,journal:digest(journal)}};
}

// Fail before any write, including the first plan. A JSON roundtrip must
// preserve the caller's exact inputs, since the rotation hashes these values.
function checkedBytes(file,doc) {
  const bytes = serializeEvidenceFile(file,doc);
  const text = bytes.toString();
  check(same(JSON.parse(text),doc),'Lossy jury journal encoding');
  check(!/(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_|-----BEGIN [A-Z ]*PRIVATE KEY|Bearer\s+\S+|"(?:authorization|password|token|secret|private[_-]?key|api[_-]?key|mnemonic)"\s*:)/i.test(text.replaceAll('\\','')),
    'Unexpected credential in public jury journal');
  return bytes;
}

/**
 * Open under the track's existing exclusive executor lock. The caller checks
 * the reviewed deployment and signs only after authenticating the claims.
 * Call prepare before starting a new rotation. On restart use rotation() to
 * recover the exact previous/claims pair, including a cut between the parent
 * seal and installation of the next head. Pass the four callbacks directly
 * to runJuryRotation. Call ack(key) only once the settlement journal is durable.
 */
export async function openJuryStore({github,repository,chainId,ledger,pool,juries,verifier,executor,
  policy,protocolSha,assertLock,continuous=false,maxClaims}) {
  check(typeof repository==='string' && /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/.test(repository) &&
    !['.','..'].includes(repository.split('/')[1]) && github?.repository===repository &&
    typeof github.request==='function' && typeof assertLock==='function','Expected locked GitHub repository');
  check(chainId===61999 && hash(policy) && !/^0+$/.test(policy) && commit(protocolSha) &&
    Array.isArray(juries) && juries.length>=2 && juries.length<=4,'Expected pinned jury deployment');
  juries = [...juries];
  const addresses = [ledger,...(pool===null?[]:[pool]),verifier,executor,...juries];
  check(addresses.every(a => typeof a==='string' && /^0x[0-9a-f]{40}$/.test(a) && !/^0x0+$/.test(a)) &&
    new Set(addresses).size===addresses.length,'Expected distinct lowercase jury addresses');
  check(typeof continuous==='boolean'&&(!continuous||pool===null&&Number.isSafeInteger(maxClaims)&&
    maxClaims>=1&&maxClaims<=32),'Invalid continuous jury store limits');
  const pin = {repository,chainId,ledger,pool,juries,verifier,executor,policy,protocolSha,
    ...(continuous?{continuous,maxClaims}:{})};
  const config = {ledger,pool,juries,compatible:true,signers:[verifier,executor],notify:true};
  const headKey = ledger+':stream:v1';
  const base = snapshot => ledger+':rotation:'+snapshot+':';
  const prefix = 'reports/jury-'+ledger.slice(2)+'-';
  const fileFor = key => prefix+(key==='root' ? 'root' : digest(key))+'.json';
  const cache = new Map();
  async function locked() {
    check(await assertLock()===true && github.repository===repository,'Lost jury executor lock or repository');
  }

  // GitHub serializes Contents updates to a branch. Keep this critical
  // section separate from jury receipt waits and Studio broadcasts.
  let tail = Promise.resolve(), failed;
  function exclusive(fn) {
    const next = tail.then(async () => {
      if (failed) throw failed;
      await locked();
      return fn();
    });
    tail = next.catch(error => { failed = error; });
    return next;
  }
  async function read(key) {
    if (!cache.has(key)) {
      const file = fileFor(key);
      const found = await readEvidenceFile(github,file);
      if (found) {
        const {checksum,...doc} = found.data;
        check(exact(doc,'format','pin','key','revision','value') && doc.value && typeof doc.value==='object' &&
          doc.format===format && same(doc.pin,pin) && doc.key===key &&
          Number.isSafeInteger(doc.revision) && doc.revision>0 && checksum===digest(doc) &&
          gitBlobSha(checkedBytes(file,found.data))===found.sha,'Damaged jury journal or deployment changed');
      }
      cache.set(key,found);
    }
    return cache.get(key)?.data.value ?? null;
  }
  async function put(key,value,immutable=false) {
    const held = await read(key);
    if (same(held,value)) return;
    check(!immutable || held===null,'Changed immutable jury journal');
    const before = cache.get(key), file = fileFor(key);
    const doc = {format,pin,key,revision:(before?.data.revision??0)+1,value};
    const data = {...doc,checksum:digest(doc)};
    const bytes = checkedBytes(file,data), sha = gitBlobSha(bytes);
    await locked();
    try {
      const result = await github.request('/contents/'+file,{method:'PUT',maxResponseBytes:65536,body:{
        branch:'evidence',message:'Record research jury journal',content:bytes.toString('base64'),
        ...(before ? {sha:before.sha} : {}),
      }});
      check(result?.content?.sha===sha && result.content.path===file,'Unconfirmed jury journal write');
    } catch (error) {
      // A lost response can be accepted only by reading exactly our bytes.
      // An explicit CAS refusal fences the owner even for identical intents.
      if (['GitHub 409','GitHub 422'].includes(error.message)) throw new EvidenceChangedElsewhere();
      const remote = await readEvidenceFile(github,file,{shaOnly:true});
      if (remote?.sha!==sha) {
        if (remote?.sha!==before?.sha) throw new EvidenceChangedElsewhere();
        throw error;
      }
    }
    cache.set(key,{sha,data});
  }

  function validateEntry(entry) {
    check(exact(entry,'id','claim','evidenceJSON') && id(entry.id),'Unexpected jury claim fields');
    juryCandidate(entry,ledger,pool);
    const {claim,evidenceJSON} = entry;
    const e = JSON.parse(evidenceJSON);
    check(Object.keys(claim).every(k=>claimFields.has(k)) && claim.repository===repository &&
      claim.policy===policy && claim.branch==='research' &&
      commit(claim.head) && commit(claim.base) && commit(claim.protocol_commit) && claim.version===4 &&
      Number.isSafeInteger(claim.pr) && claim.pr>0 && V6_HEADER_FIELDS.every(k => Object.hasOwn(e,k)) &&
      ['policy','repository','problem','branch','pr','head','base','wallet','protocol_commit'].every(k => e[k]===claim[k]) &&
      e.worker_commit===claim.protocol_commit,'Claim differs from pinned formal deployment');
  }
  function validateRequest({previous,claims}) {
    check((previous===null || hash(previous)) && Array.isArray(claims) && claims.length>=1 && claims.length<=32 &&
      new Set(claims.map(c => c.id)).size===claims.length,'Expected ordered jury rotation inputs');
    claims.forEach(validateEntry);
  }

  // The head and outbox index share one compare-and-swap file. Payloads are
  // immutable, written first, and addressed by their digest. An interrupted
  // enqueue can leave an unreferenced blob, never a partial delivery.
  await locked();
  let root = await read('root');
  if(continuous){
    // Both workers fence the same root. The continuous namespace has no
    // automatic reset: an invocation may only extend its original prefix.
    const streamKey=ledger+':continuous:v1',outboxKey=ledger+':outbox:v1',retiredKey=ledger+':retired:v1';
    const storageKey=key=>{
      check(typeof key==='string'&&key.startsWith(ledger+':')&&
        (key===streamKey||key===outboxKey||key===retiredKey||
         /^cycle:(?:judge:[A-Za-z0-9][A-Za-z0-9_.:-]{0,99}|(?:register|advance):(?:[0-9]|[12][0-9]|3[01]))$/.test(key.slice(ledger.length+1))),
        'Wrong continuous journal key');
      return key===streamKey?'root':key;
    };
    async function unpack(doc){
      if(!doc)return null;
      check(Array.isArray(doc.claims)&&doc.claims.length<=maxClaims&&doc.claims.every(hash)&&
        new Set(doc.claims).size===doc.claims.length,'Invalid continuous claim pointers');
      const claims=[];
      for(const token of doc.claims){
        const entry=await read('claim:'+token);
        check(entry&&digest(entry)===token,'Missing pinned jury witness');
        validateEntry(entry);
        claims.push(entry);
      }
      return {...doc,claims};
    }
    let current=await unpack(root);
    const load=key=>exclusive(async()=>structuredClone(key===streamKey?current:await read(storageKey(key))));
    async function save(key,input){
      const doc=structuredClone(input);
      return exclusive(async()=>{
        const slot=storageKey(key);
        check(cache.has(slot),'Missing continuous journal write base');
        check(!await read(retiredKey),'Retired continuous jury journal');
        if(key===retiredKey){
          const last=current?.steps?.at(-1);
          check(last?.op==='register','No trailing jury group');
          const first=current.claims.length-last.ids.length;
          const registration=await read(ledger+':cycle:register:'+first);
          const expected=registration?failedAdmissionMarker({ledger,juries,verifier},current,registration):
           {ids:last.ids,snapshot:digest(current)};
          check(same(doc,expected),'Cannot retire a started or changed jury group');
          if(registration)for(const [i,id] of last.ids.entries()){
            check(!await read(ledger+':cycle:judge:'+id)&&!await read(ledger+':cycle:advance:'+(first+i)),
              'Failed jury admission has subsequent work');
          }
          await put(slot,doc,true);
          return;
        }
        if(key===streamKey){
          const claims=doc.claims;
          check(Array.isArray(claims)&&claims.length<=maxClaims&&new Set(claims.map(e=>e.id)).size===claims.length&&
            Array.isArray(doc.steps)&&(!current||same(doc.steps.slice(0,current.steps.length),current.steps))&&
            doc.identity?.ledger===ledger&&doc.identity.pool===null&&same(doc.identity.juries,juries)&&
            doc.identity.maxClaims===maxClaims&&(!current||same(doc.identity,current.identity)&&
             same(claims.slice(0,current.claims.length),current.claims)),'Changed continuous jury prefix');
          const pointers=[];
          for(const [i,entry] of claims.entries()){
            if(current&&i<current.claims.length){pointers.push(root.claims[i]);continue;}
            validateEntry(entry);
            const token=digest(entry);
            await put('claim:'+token,entry,true);
            pointers.push(token);
          }
          const next={...doc,claims:pointers};
          await put(slot,next);
          current=doc;root=next;
          return;
        }
        check(current,'Missing continuous admission journal');
        if(key!==outboxKey){
          const op=doc.identity,prior=await read(slot);
          const register=op?.method==='register_and_assign',judge=op?.method==='judge';
          if(register&&prior?.transactions?.operation?.failedReceipt)
            check(same(prior,doc),'Changed finalized atomic failure');
          const first=current.claims.findIndex(c=>c.id===op?.ids?.[0]);
          const stage=(judge?'judge':register?'register':'advance')+':'+first+(judge?':'+op.ids[0]:'');
          check(exact(doc,'identity','transactions')&&op?.ledger===ledger&&op.pool===null&&
            same(op.juries,juries)&&op.compatible===true&&hash(op.argsDigest)&&
            op.sender===(register?verifier:executor)&&first>=0&&op.stage===stage&&
            Array.isArray(op.ids)&&op.ids.length>0&&op.ids.length<=juries.length&&
            op.ids.every(k=>current.claims.some(c=>c.id===k))&&
            (judge?op.ids.length===1&&juries.includes(op.address)&&key===ledger+':cycle:judge:'+op.ids[0]:
             (register||op.method==='accept_batch')&&op.address===ledger&&key===ledger+':cycle:'+stage)&&
            (!prior||same(prior.identity,op)),'Transition outside continuous admission');
        }
        await put(slot,doc);
      });
    }
    return {load,save};
  }
  if (root===null) root = {prepared:null,head:null,outbox:[]};
  check((exact(root,'prepared','head','outbox') ||
    (exact(root,'prepared','head','outbox','retired') && root.retired===true)) &&
    (root.prepared===null || hash(root.prepared)) &&
    Array.isArray(root.outbox) && new Set(root.outbox.map(t => t.id)).size===root.outbox.length &&
    root.outbox.every(t => id(t.id) && hash(t.key) && hash(t.snapshot) && hash(t.binding) &&
      typeof t.done==='boolean' && ['provisional','reconcile'].includes(t.kind)),'Damaged jury outbox');
  async function replace(changes) {
    const next = {...root,...changes};
    await put('root',next);
    root = next;
  }
  async function planFor(head) {
    const state = head?.state;
    check(head?.format==='jury-rotation-v1' && hash(state?.snapshot) &&
      head.checksum===digest(state),'Damaged jury rotation head');
    const plan = await read(base(state.snapshot)+'plan');
    check(plan && digest(plan)===state.snapshot && same(plan.config,config),'Missing or changed jury rotation plan');
    validateRequest(plan);
    if (state.complete) {
      const {report} = state.complete;
      check(report?.drained===true && report.snapshot===state.snapshot &&
        report.rows?.length===plan.claims.length && report.rows.every((row,i) =>
          row.id===plan.claims[i].id && (row.status==='held' ||
          (['provisional','closed'].includes(row.status) &&
            root.outbox.some(t=>t.snapshot===state.snapshot && t.id===row.id)))),
        'Completed jury rotation lacks durable settlement handoff');
    }
    return plan;
  }
  async function request() {
    const input = await read('request:'+root.prepared);
    check(input && digest(input)===root.prepared && input.previous===(root.head?.state.snapshot??null),
      'Missing or changed prepared jury rotation');
    validateRequest(input);
    return input;
  }
  async function prepare({previous=null,claims}) {
    const input = structuredClone({previous,claims});
    return exclusive(async () => {
      validateRequest(input);
      check(!root.retired && (!root.head || root.head.state.complete) && previous===(root.head?.state.snapshot??null) &&
        (!root.prepared || root.prepared===digest(input)),'Stale or changed jury rotation request');
      if (root.head) await planFor(root.head);
      await put('request:'+digest(input),input,true);
      await replace({prepared:digest(input)});
    });
  }
  async function rotation() {
    return exclusive(async () => {
      const retirement = root.retired ? {retired:true} : {};
      if (root.prepared) return structuredClone({...await request(),snapshot:null,complete:false,report:null,...retirement});
      if (!root.head) return null;
      const {previous,claims} = await planFor(root.head);
      const {snapshot,complete} = root.head.state;
      return structuredClone({snapshot,previous,claims,complete:!!complete,report:complete?.report??null,...retirement});
    });
  }

  // Cold pause can return an *unsent* first batch to serial intake. Seal the
  // root before touching any report. A lost response or partial cleanup must
  // never allow the same snapshot to start signing again.
  async function retireUnsent(claims) {
    return exclusive(async () => {
      const plan = root.prepared ? await request() : await planFor(root.head);
      const state = root.head?.state;
      check(plan.previous===null && same(plan.claims,claims) && !root.outbox.length &&
        !state?.complete && !(root.prepared && root.head),'Cannot retire an active rotation');
      if (state) {
        const steps=state.stream?.steps;
        check((state.stream===null || (Array.isArray(steps) && (steps.length===0 ||
          steps.length===1 && steps[0].op==='register' && steps[0].ids[0]===claims[0].id))) &&
          await read(base(state.snapshot)+'cycle:register:0')===null,'Cannot retire a jury registration intent');
      }
      if (!root.retired) await replace({retired:true});
    });
  }

  function checkKey(key) {
    check(typeof key==='string' && key.startsWith(ledger+':') &&
      /^(?:cycle:judge:[A-Za-z0-9][A-Za-z0-9_.:-]{0,99}|rotation:[a-f0-9]{64}:(?:plan|closed|cycle:(?:register|reserve|assign|advance):(?:[0-9]|[12][0-9]|3[01])))$/.test(key.slice(ledger.length+1)),
      'Wrong ledger or jury journal key');
  }
  async function load(key) {
    return exclusive(async () => {
      if (key===headKey) return structuredClone(root.head);
      checkKey(key);
      return structuredClone(await read(key));
    });
  }
  async function save(key,input) {
    const value = structuredClone(input);
    return exclusive(async () => {
      check(!root.retired,'Retired jury rotation');
      if (key===headKey) {
        const plan = await planFor(value);
        if (root.prepared) {
          check(same(await request(),{previous:plan.previous,claims:plan.claims}) &&
            value.state.stream===null && !value.state.complete,'Wrong prepared rotation head');
        } else {
          check(root.head?.state.snapshot===value.state.snapshot && !root.head.state.complete,
            'Unprepared or sealed jury rotation');
        }
        await replace({head:value,prepared:null,outbox:root.outbox.filter(t => !t.done || t.snapshot===value.state.snapshot)});
        return;
      }
      checkKey(key);
      check(cache.has(key),'Missing jury journal write base');
      if (key.endsWith(':plan') && key.startsWith(ledger+':rotation:')) {
        check(root.prepared && key===base(digest(value))+'plan' && same(value.config,config) &&
          same(await request(),{previous:value.previous,claims:value.claims}),'Unprepared jury plan');
        return put(key,value,true);
      }
      if (key.endsWith(':closed') && key.startsWith(ledger+':rotation:')) {
        check(root.prepared && root.head?.state.complete && key===base(root.head.state.snapshot)+'closed' &&
          same(value,{head:root.head,request:digest((await request()).claims)}),'Wrong jury rotation archive');
        return put(key,value,true);
      }
      const op = value?.identity;
      check(root.head && !root.prepared && !root.head.state.complete && exact(value,'identity','transactions') &&
        op?.ledger===ledger && op.pool===pool && same(op.juries,juries) && op.compatible===true &&
        op.sender===(op.stage.startsWith('register:')?verifier:executor) && hash(op.argsDigest) &&
        (op.method==='judge' ? key===ledger+':cycle:judge:'+op.ids[0] && juries.includes(op.address) :
          key===base(root.head.state.snapshot)+'cycle:'+op.stage && op.address===(op.stage.startsWith('reserve:')?pool:ledger)),
        'Jury transaction outside pinned rotation');
      const prior = await read(key);
      check(!prior || same(prior.identity,op),'Jury operation identity changed');
      return put(key,value);
    });
  }

  function bindingOf(kind,event) {
    const {claim,registration,review,jury,index,record} = event;
    validateEntry(claim);
    const {binding} = juryCandidate(claim,ledger,pool);
    const {context} = review.route;
    requireOpenRecord(record,claim.evidenceJSON,{protocolVersion:6});
    check(exact(event,'claim','registration','review','jury','index','record') &&
      exact(registration,'method','hash','args') && exact(review,'route','judgeTx','importTx','importCall') &&
      exact(review.importCall,'method','args') &&
      Number.isSafeInteger(index) && index>=0 && index<32 && juries.includes(jury) && hash(context) &&
      same(review.route,{...binding,jury,context,round:0}) && tx(review.judgeTx) && tx(review.importTx) &&
      tx(registration.hash) && review.judgeTx!==review.importTx &&
      (pool===null ? registration.method==='register_and_assign' && review.importCall.method==='accept_batch' :
       ['register_jury','register_jury_pair'].includes(registration.method) &&
       ['accept_jury','accept_pair','advance_juries'].includes(review.importCall.method)) &&
      (kind==='provisional' ? record.status==='provisional' && [0,'0'].includes(record.round) :
        ['approved','credited','rejected','expired','challenged'].includes(record.status) ||
        (record.status==='provisional' && [1,2,'1','2'].includes(record.round))),
      'Invalid jury settlement handoff');
    return digest({claim,registration,review,jury,index});
  }
  async function enqueue(kind,input) {
    const event = structuredClone(input);
    return exclusive(async () => {
      const binding = bindingOf(kind,event);
      const plan = await planFor(root.head);
      const {snapshot} = root.head.state;
      const id = event.claim.id;
      check(same(plan.claims[event.index],event.claim),'Changed rotation claim in jury handoff');
      const prior = root.outbox.find(t => t.id===id);
      if (prior) {
        check(prior.snapshot===snapshot && prior.binding===binding,'Conflicting jury handoff receipts');
        if (prior.done || prior.kind===kind || kind==='provisional') return;
      }
      // The rotation has loaded and verified all three journals before the
      // callback. Bind the full ordered group, including any refill witnesses.
      const {registration,review} = event;
      function recorded(hash,method,args) {
        return [...cache].some(([key,saved]) => {
          if (key!==ledger+':cycle:judge:'+id && !key.startsWith(base(snapshot)+'cycle:')) return false;
          const {identity,transactions} = saved?.data.value??{};
          return identity?.method===method && transactions?.operation?.hash===hash &&
            transactions.operation.receipt && identity.ids.includes(id) && identity.argsDigest===digest(args);
        });
      }
      check(recorded(registration.hash,registration.method,registration.args) &&
        recorded(review.judgeTx,'judge',[id,event.claim.evidenceJSON]) &&
        recorded(review.importTx,review.importCall.method,review.importCall.args),'Jury handoff lacks journaled receipts');
      const key = digest({pin,snapshot,kind,event});
      const item = {id,key,snapshot,kind,binding,done:false};
      await put('event:'+key,event,true);
      await replace({outbox:prior ? root.outbox.map(t => t===prior?item:t) : [...root.outbox,item]});
    });
  }
  async function pending() {
    return exclusive(async () => {
      const result = [];
      for (const {key,snapshot,id,kind,binding,done} of root.outbox) {
        if (done) continue;
        const event = await read('event:'+key);
        check(event?.claim?.id===id && key===digest({pin,snapshot,kind,event}) &&
          binding===bindingOf(kind,event),'Missing or changed jury settlement event');
        result.push({key,kind,event:structuredClone(event)});
      }
      return result;
    });
  }
  async function ack(key) {
    return exclusive(async () => {
      const prior = root.outbox.find(t => t.key===key);
      check(prior,'Unknown or superseded jury handoff');
      if (prior.done) return;
      const outbox = root.outbox.map(t => t===prior?{...t,done:true}:t)
        .filter(t => !t.done || t.snapshot===root.head.state.snapshot);
      await replace({outbox});
    });
  }
  return {prepare,rotation,retireUnsent,load,save,onProvisional:event=>enqueue('provisional',event),
    onReconcile:event=>enqueue('reconcile',event),pending,ack};
}
