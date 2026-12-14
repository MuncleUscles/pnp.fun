import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {digest} from '../../src/security.mjs';
import {validateOpenClaim} from '../../src/open-research.mjs';
import {claimHistoryBound} from '../../github/open-worker.mjs';
import {planJuryGroups} from '../../github/jury-pipeline.mjs';
import {gitBlobSha} from '../../github/evidence-file.mjs';
import {openJuryStore} from '../../github/jury-store.mjs';
import {runContinuousCanary} from '../../github/jury-coordinator.mjs';
import {juryResources} from '../../github/jury-resources.mjs';
import {fixture as outboxFixture} from '../jury-outbox-fixture.mjs';
import {config as testRoles} from '../jury-store-fixture.mjs';
import {mixedFixtures} from './continuous-fixtures.mjs';

const {ledger,verifier,executor,juries}=testRoles;
const [upgrader,...owners]=[...'29abcde'].map(c=>'0x'+c.repeat(40));
const addresses={ledger,verifier,executor,upgrader,owners};
const pins=[614,628,null,631,null,634];
const file=pr=>new URL('../../.data/jury-fast/fixture-'+pr+'.json',import.meta.url);
// The four extracts are ignored local artifacts. A partial set or a changed
// pin is an error. A clean checkout still runs the address checks below.
const offline={skip:pins.some(pr=>pr&&fs.existsSync(file(pr)))?false:'Requires the four public extracts in studionet.md'};

test('mixed fixtures require six distinct contributors outside the disposable roles',()=>{
  for(const changes of [{owners:owners.slice(1)},{owners:[verifier,...owners.slice(1)]},
    {owners:[owners[1],...owners.slice(1)]},{ledger:'0x'+'0'.repeat(40)},{upgrader:'0x'+'F'.repeat(40)}])
    assert.throws(()=>mixedFixtures({...addresses,...changes}),/six test contributors|distinct lowercase/);
});

test('both arms carry the same six independent witnesses except for ledger bindings',offline,()=>{
  const {config,claims}=mixedFixtures(addresses);
  const control=mixedFixtures({...addresses,ledger:'0x'+'f'.repeat(40)});
  assert.deepEqual(control.config,config);
  assert.deepEqual([config.version,config.problem,config.repository,config.freeze_on_deploy],[6,'pq-theory','fixture/open-research',false]);
  assert.match(config.objective,/finite-field list decoding/);
  assert.deepEqual([config.ratchets,config.legacy_ledgers],[[],[]]);
  assert.deepEqual(claims.map(c=>c.id),['s1','s2','s3','s4','s5','s6']);
  const witnesses=claims.map(c=>JSON.parse(c.evidenceJSON));
  for(const key of ['pr','wallet','claim_comment_id','github_author_id','research_direction','artifact_path',
      'statement_hash','bundle_hash','artifact_hash','proposition_hash','claim_digest','submission_hash'])
    assert.equal(new Set(witnesses.map(e=>e[key])).size,6,key);
  const planned=planJuryGroups({ledger,pool:null,claims});
  assert.deepEqual(planned.held,[]);
  assert.deepEqual(planned.groups.flat(),claims);
  for(const [i,{id,claim,evidenceJSON}] of claims.entries()){
    const e=witnesses[i],created=Date.parse(e.claim_comment_created_at),other=control.claims[i];
    assert.deepEqual({...other.claim,contract:ledger},claim);
    assert.deepEqual({...JSON.parse(other.evidenceJSON),contract:ledger,claim_digest:e.claim_digest},e);
    validateOpenClaim(claim,{deployment:{...config,origin:'jury.localhost',chainId:61999,contract:ledger},
      policyHash:config.policy,descriptor:{protocol:{commit:e.worker_commit}}},{now:created});
    assert.ok(claimHistoryBound(e.claim_comment_created_at)<created&&created<=Date.now());
    if(i)assert.ok(created>Date.parse(witnesses[i-1].claim_comment_created_at));
    assert.ok(created/1000-e.github_account_created_at>=config.minimum_account_age_days*86400);
    assert.deepEqual([e.id,e.wallet,e.claim_digest,e.submission_hash,e.worker_commit],[id,owners[i],digest(claim),claim.submission_hash,claim.protocol_commit]);
    assert.deepEqual([e.dependencies,e.verified_dependencies,e.related_contributions],[[],[],[]]);
    const {proof,formal_statement,claim:statement,context,research_direction}=e;
    assert.equal(e.submission_hash,digest({claim:statement,context,research_direction,proof,formal_statement}));
    assert.equal(e.statement_hash,digest('statement:'+formal_statement));
    assert.equal(e.proposition_hash,digest(formal_statement));
    assert.equal(e.artifact_hash,digest('closure:'+proof));
    assert.equal(e.bundle_hash,digest(proof));
    assert.ok(Buffer.byteLength(proof)<=32768&&Buffer.byteLength(evidenceJSON)<=65536);
    if(pins[i])assert.equal(JSON.stringify({proof,formal_statement})+'\n',fs.readFileSync(file(pins[i]),'utf8'));
    else assert.equal(JSON.parse(proof).proof,'by intro n; rfl');
  }
});

// In-memory evidence branch, including the real store's compare-and-swap
// and digest checks on restart. The clients below only model finalized calls.
function evidenceBranch(repository){
  const files=new Map();
  return {repository,async request(url,{method,body}={}){
    const [,path]=url.match(/^\/contents\/(reports\/jury-[a-z0-9-]+\.json)(?:\?ref=evidence)?$/);
    const previous=files.get(path);
    if(method==='PUT'){
      assert.equal(body.branch,'evidence');
      assert.equal(body.sha,previous?.sha);
      const bytes=Buffer.from(body.content,'base64'),sha=gitBlobSha(bytes);
      files.set(path,{type:'file',path,sha,size:bytes.length,encoding:'base64',content:body.content});
      return {content:{sha,path}};
    }
    if(!previous)throw Error('GitHub 404');
    return structuredClone(previous);
  }};
}

test('the real continuous store, coordinator and outbox settle the mixed prefix and replay without new votes',offline,async()=>{
  const {config,claims}=mixedFixtures(addresses);
  const cfg={ledger,pool:null,juries,verifier,executor,repository:config.repository,policy:config.policy,
    protocolSha:claims[0].claim.protocol_commit,chainId:61999,continuous:true,maxClaims:claims.length};
  const github=evidenceBranch(config.repository);
  const {rows,hooks,options,calls,reports,finishes}=outboxFixture('');
  hooks.after=tx=>{
    if(tx.method==='judge'&&['s3','s5'].includes(tx.args[0]))
      Object.assign(rows.get(tx.args[0]).result.verdict,{accept:false,novelty:0});
  };
  function cutover(){
    const records=Array.from(rows.values(),r=>r.record);
    return {enabled:true,records:records.length,indexed_records:0,indexed_credits:0,
      credits:records.filter(r=>r.status==='credited').length,
      pending:records.filter(r=>!['credited','rejected'].includes(r.status)).length};
  }
  async function run(){
    const store=await openJuryStore({...cfg,github,assertLock:async()=>true});
    return runContinuousCanary({config:cfg,store,clients:juryResources(options.clients,ledger),
      current:async()=>{},view:(a,m,...args)=>m==='jury_cutover'?cutover():options.view(a,m,...args),
      queue:{take:async({ahead,limit})=>structuredClone(claims.slice(ahead.length,ahead.length+limit)),stop(){}},
      arm:async({id,evidenceJSON},pin)=>reports.set(id,{id,juryCanary:pin,evidenceJSON,transactions:{}}),
      checkEntry:async(entry,report,pin)=>{
        assert.equal(report.juryCanary,pin);
        assert.equal(report.evidenceJSON,entry.evidenceJSON);
      },readReport:options.readReport,finish:options.finish,verifyIndex:options.verifyIndex});
  }
  const first=await run();
  assert.deepEqual([first.count,first.unresolved,first.pending,first.counts.newDecisions],[6,0,0,6]);
  assert.deepEqual(first.counts.closed,{credited:4,rejected:2,expired:0});
  assert.deepEqual([...rows.keys()],claims.map(c=>c.id));
  assert.equal(calls.filter(t=>t.method==='judge').length,6);
  const before=calls.length;
  const replay=await run();
  assert.deepEqual(replay.counts.closed,first.counts.closed);
  assert.equal(replay.counts.newDecisions,0);
  assert.equal(calls.length,before);
  assert.equal(finishes.length,6);
});
