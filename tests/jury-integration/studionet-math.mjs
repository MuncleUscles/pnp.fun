// Only the statement and the formal bundle cross into the scratch deployment.
// The full public report, claim envelope and identity are never stored here.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {digest} from '../../src/security.mjs';

const pins=[
  {pr:614,sha:'1e2ddfa5c950bc49d6250b30ef6ae53a678a9f5c7241a909662fa774b2bf196d',
    research_direction:'T5.2 Local stability of Reed-Solomon affine lists after one symbol edit.',
    claim:'Replace the origin value at a single site. Suppose the old slope classes have either all singleton fibres or all nonempty fibres of size p, p >= 3, with unique slope and intercept incidence. For D classes with p hits through the old origin, (p-1)D=n-1. Writing L for the agreement spectrum, the new list at p loses D entries and p L_new(p+1)=D-1. No line gains more than one hit.',
    context:'Puncturing removes hits. Replacement also creates them. Counting incidences on the new pencil determines the p+1 tail and gives an exact stability result under the stated incidence assumptions. This is a local conditional statement, with no bound for an arbitrary received word.'},
  {pr:628,sha:'f9e0eeb9eeccd6f1a428f1aefc17737691e57e51010b30429d6a1fcf524d2a95',
    research_direction:'T5.2 and T5.4 Exact Reed-Solomon spectra for a finite-field cubic centre.',
    claim:'For a field of size q, classify all affine lines by their number of agreements with x^3. There are at most three hits. Outside characteristic three the counts for three, two, one and zero hits are (q-1)(q-2)/6, q-1, (q^2-q+2)/2 and (q^2-1)/3. In characteristic three they are q(q-1)/6, 0, q(q+1)/2 and q(q-1)/3.',
    context:'Degree already gives the upper bound. An extremal count in the generic characteristic would leave the lower levels open. A complete distribution requires accounting for repeated roots, including the exceptional characteristic where agreement exactly two disappears. The centre is fixed throughout.'},
  {pr:631,sha:'6d3765c2b03951790150fe102d0125af3a5967f1b822ac0adc1969efda13fbf2',
    research_direction:'T5.3 Four affine agreements on quadratic words with two edited coordinates.',
    claim:'Over a finite field of size q >= 5 choose b outside {0,1}. For seed t assign t at zero, (1+a)t+b at one and x^2 elsewhere. The count N of seeds admitting at least four matches to an affine line satisfies N=q-3 exactly when 1+ab=0. Otherwise 2N <= q-2. Distinct seeds cannot share a four-coordinate agreement set even with different decoders.',
    context:'Quadratic agreement away from the edited sites forces both edits into every successful set. A persistent regular root changes how the remaining pairs of roots can overlap. The conclusion classifies the exceptional direction of this pencil and bounds the gap away from it. It does not characterize general codes.'},
  {pr:634,sha:'542af6a4d5230e3f4064885a9ff3f634d3b73653e1fdecd867647fb38f8ac520',
    research_direction:'T2.5 Exact two-output laws for finite random permutations with hidden initial state.',
    claim:'Start a uniform random permutation on a rate-capacity product from an independent hidden state drawn by a finite sampler of size M. Observe the first two output rates a,b. With rate size r, state size N and start-rate multiplicity m(a), their joint mass differs from 1/r^2 by (r m(a)-M)(r [a=b]-1)/(M r^2 (N-1)). Choosing the positive part maximizes the advantage among Boolean tests.',
    context:'A fixed or public starting state leaves open how mixing over an arbitrary hidden prior changes two observations of the same permutation. Counting the transcript distribution before optimizing the test gives an exact finite two-step characterization. It does not address long or adaptive transcripts.'},
];
const file=pr=>path.resolve(import.meta.dirname,'../../.data/jury-fast/fixture-'+pr+'.json');
function load(pin,bytes){
  assert.equal(digest(bytes),pin.sha,'Expected the pinned proof and statement only');
  const {proof,formal_statement}=JSON.parse(bytes);
  assert.equal(bytes,JSON.stringify({proof,formal_statement})+'\n');
  assert.ok([proof,formal_statement].every(x=>x.trim()&&Buffer.byteLength(x)<=32768));
  const bundle=JSON.parse(proof);
  assert.equal(bundle.version,2);
  assert.deepEqual(bundle.dependencies,[]);
  return {proof,formal_statement};
}

export function attachMath(result){
  assert.equal(result.claims.length,pins.length);
  result.config.problem='pq-theory';
  result.config.objective='Develop exact mathematical foundations for post-quantum protocols, including finite-field list decoding (T5) and tight finite permutation bounds (T2). Useful partial formal results count.';
  result.claims.forEach((item,i)=>{
    const pin=pins[i],{research_direction,claim,context}=pin;
    const {proof,formal_statement}=load(pin,fs.readFileSync(file(pin.pr),'utf8'));
    const e=JSON.parse(item.evidenceJSON);
    e.problem=item.claim.problem=result.config.problem;
    e.submission_hash=item.claim.submission_hash=digest({claim,context,research_direction,proof,formal_statement});
    Object.assign(e,{proof,formal_statement,claim,context,research_direction,
      claim_digest:digest(item.claim),statement_hash:digest('statement:'+formal_statement),
      proposition_hash:digest(formal_statement),artifact_hash:digest('closure:'+proof),bundle_hash:digest(proof)});
    item.evidenceJSON=JSON.stringify(e);
    assert.ok(Buffer.byteLength(item.evidenceJSON)<=65536);
  });
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  const pin=pins.find(x=>String(x.pr)===process.argv[3]);
  assert.ok(process.argv.length===4&&process.argv[2]==='--store'&&pin,'Use --store <pinned PR number> with a public report on stdin');
  const report=JSON.parse(fs.readFileSync(0,'utf8'));
  assert.equal(report.status,'credited');
  const {evidence_kind,verification,proof,formal_statement}=JSON.parse(report.evidenceJSON);
  assert.ok(evidence_kind==='formal'&&verification==='verified');
  const bytes=JSON.stringify({proof,formal_statement})+'\n';
  load(pin,bytes);
  fs.writeFileSync(file(pin.pr),bytes,{flag:'wx'});
}
