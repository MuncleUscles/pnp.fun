import assert from 'node:assert/strict';
import {digest} from '../src/security.mjs';
import {GitHub} from '../src/github.mjs';
import {gitBlobSha} from '../github/evidence-file.mjs';
import {runJuryRotation} from '../github/jury-rotation.mjs';
import {openJuryStore} from '../github/jury-store.mjs';
import {candidate,ledger,pool,juries,harness} from './jury-stream-fixture.mjs';

const repository = 'fixture/formal', policy = digest('policy'), protocolSha = 'c'.repeat(40);
const verifier = '0x'+'3'.repeat(40), executor = '0x'+'4'.repeat(40);
const config = {repository,chainId:61999,ledger,pool,juries,verifier,executor,policy,protocolSha};
function entries(ids,padding='') {
  return [...ids].map((id,i) => {
    const input = candidate(id);
    const fields = {policy,problem:'verified-ethereum',repository,branch:'research',pr:i+1,head:'a'.repeat(40),
      base:'b'.repeat(40),wallet:'0x'+'9'.repeat(40),protocol_commit:'d'.repeat(40)};
    const claim = {...input.claim,...fields,version:4};
    const evidenceJSON = JSON.stringify({...JSON.parse(input.evidenceJSON),...fields,
      worker_commit:fields.protocol_commit,claim_digest:digest(claim),proof:padding});
    return {id,claim,evidenceJSON};
  });
}

// Use the actual GitHub client, bound to an in-memory implementation of
// Contents and Git blobs. CAS failures model a stale action after a restart.
function fixture() {
  const files = new Map(), blobs = new Map(), writes = [], hooks = {locked:true,blobReads:0};
  const json = (value,status=200) => Response.json(value,{status});
  async function fetcher(url,{method,body,redirect}) {
    assert.equal(redirect,'error');
    const base = 'https://api.github.com/repos/'+repository;
    assert.ok(url.startsWith(base+'/'));
    const path = url.slice(base.length);
    if (path.startsWith('/git/blobs/')) {
      hooks.blobReads++;
      return json(blobs.get(path.slice('/git/blobs/'.length)));
    }
    const match = /^\/contents\/(reports\/jury-[0-9a-f]{40}-(?:root|[0-9a-f]{64})\.json)(\?ref=evidence)?$/.exec(path);
    assert.ok(match);
    const file = match[1], prior = files.get(file);
    if (method==='GET') {
      assert.ok(match[2]);
      if (!prior) return json({},404);
      const e = blobs.get(prior);
      return json({...e,type:'file',path:file,...(e.size>1024*1024?{encoding:'none',content:''}:{})});
    }
    assert.equal(method,'PUT');
    assert.ok(!match[2]);
    const req = JSON.parse(body);
    assert.equal(req.branch,'evidence');
    if (req.sha!==prior) return json({},409);
    const bytes = Buffer.from(req.content,'base64'), sha = gitBlobSha(bytes);
    const doc = JSON.parse(bytes);
    hooks.before?.(doc);
    blobs.set(sha,{sha,size:bytes.length,encoding:'base64',content:req.content});
    files.set(file,sha);
    writes.push({file,doc});
    hooks.after?.(doc);
    return json({content:{sha,path:file}});
  }
  const options = {github:new GitHub({repository,fetcher}),...config,assertLock:async()=>hooks.locked};
  const open = extra => openJuryStore({...options,...extra});
  const h = harness([]);
  h.hooks.enrolled = () => true;
  async function run(store,extra={}) {
    const {claims,previous} = await store.rotation();
    return runJuryRotation({...h.options,...store,compatible:true,claims,previous,...extra});
  }
  return {files,blobs,writes,hooks,open,h,run};
}

export {config,entries,fixture};
