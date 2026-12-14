// Disposable, non-scoring V6 workloads. Only the pinned statements and proof
// bytes come from public reports. All submission and GitHub identities are synthetic.
import assert from 'node:assert/strict';
import {digest} from '../../src/security.mjs';
import {validateOpenClaim} from '../../src/open-research.mjs';
import {attachMath} from './studionet-math.mjs';

const protocol='1'.repeat(40);
const lastComment=Math.floor(Date.now()/1000)*1000; // same input times for every arm in this process
const mathematical=[0,1,3,5];

function reflexivity(id){
  const n=Number.parseInt(digest(id).slice(0,8),16);
  const formal_statement='∀ n : Nat, n + '+n+' = n + '+n;
  const proof=JSON.stringify({version:1,definitions:'',statement:formal_statement,
    proof:'by intro n; rfl',dependencies:[]},null,2)+'\n';
  const content={claim:'Adding '+n+' to a natural number gives the same value on both sides of this equality.',
    context:'The proof uses reflexivity. It gives no bound on a code or permutation.',
    research_direction:'Natural number addition with the fixed offset '+n+'.',proof,formal_statement};
  return {...content,submission_hash:digest(content),statement_hash:digest('statement:'+formal_statement),
    proposition_hash:digest(formal_statement),artifact_hash:digest('closure:'+proof),bundle_hash:digest(proof)};
}

export function mixedFixtures({ledger,verifier,executor,upgrader,owners}){
  assert.ok(Array.isArray(owners)&&owners.length===6,'Expected six test contributors');
  const addresses=[ledger,verifier,executor,upgrader,...owners];
  assert.ok(addresses.every(a=>typeof a==='string'&&/^0x[0-9a-f]{40}$/.test(a)&&!/^0x0+$/.test(a))&&
    new Set(addresses).size===addresses.length,'Expected distinct lowercase test addresses');

  const config={version:6,repository:'fixture/open-research',branch:'research',verifier,executor,upgrader,
    window:10,policy:'a'.repeat(64),minimum_account_age_days:30,legacy_ledgers:[],ratchets:[],freeze_on_deploy:false};
  const claims=owners.map((wallet,i)=>{
    const id='s'+(i+1),created=lastComment-(5-i)*1000;
    const shared={repository:config.repository,branch:config.branch,policy:config.policy,protocol_commit:protocol,
      pr:101+i,head:digest('head:'+id).slice(0,40),base:'3'.repeat(40),contract:ledger,wallet};
    const claim={...shared,version:4,domain:'jury.localhost',chainId:61999,submission_path:'research/submissions/'+id+'.json',
      nonce:digest(wallet+id).slice(0,32),expires:created+300_000};
    const evidence={...shared,id,worker_commit:protocol,github_author_id:11+i,github_account_type:'User',
      github_account_created_at:1_577_836_800,claim_comment_id:1001+i,claim_comment_created_at:new Date(created).toISOString(),
      kind:'lemma',evidence_kind:'formal',verification:'verified',artifact_path:'research/artifacts/'+id+'.json',
      provenance:{mode:'extension',sources:[],discovery_basis:'A known component is being formalized. No discovery priority is asserted.'},
      dependencies:[],verified_dependencies:[],related_contributions:[]};
    return {id,claim,evidenceJSON:JSON.stringify(evidence)};
  });
  // This loader verifies all four local pins and sets the abbreviated
  // pq-theory objective once, including for the two reflexivity controls.
  attachMath({config,claims:mathematical.map(i=>claims[i])});
  const problem={policyHash:config.policy,descriptor:{protocol:{commit:protocol}},
    deployment:{...config,origin:'jury.localhost',chainId:61999,contract:ledger}};
  for(const [i,entry] of claims.entries()){
    const {id,claim}=entry,e=JSON.parse(entry.evidenceJSON);
    if(!mathematical.includes(i)){
      Object.assign(e,reflexivity(id),{problem:config.problem});
      Object.assign(claim,{submission_hash:e.submission_hash,problem:e.problem});
      e.claim_digest=digest(claim);
      entry.evidenceJSON=JSON.stringify(e);
    }
    validateOpenClaim(claim,problem,{now:Date.parse(e.claim_comment_created_at)});
    assert.equal(e.claim_digest,digest(claim));
    assert.ok(Buffer.byteLength(entry.evidenceJSON)<=65536);
  }
  return {config,claims};
}
