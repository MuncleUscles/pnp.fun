import test from 'node:test';
import assert from 'node:assert/strict';
import {formatOpenTrackingComment} from '../github/open-worker.mjs';

const problem={deployment:{repository:'MuncleUscles/post-quantum-signatures',branch:'research',contract:'0x'+'1'.repeat(40),chainId:61999}};
const candidate={commentId:135,claim:{pr:135,head:'a'.repeat(40),wallet:'0x'+'2'.repeat(40)}};
const NOTE_ROW='| 1. Envelope & schema preflight (research note; no Lean stage) | ~10–30 s |';
const FORMAL_ROW='| 1. Isolated Lean 4.36 + 6-checker check | ~2–5 min (18m 20s max) |';
const reviewHash='0x'+'f'.repeat(64);
const kinds={
 'research-note':{evidence_kind:'research-note'},
 formal:{evidence_kind:'formal-proof'},
};
const base=kind=>({id:'pr-135-aaaaaaaaaaaa-bbbbbbbbbbbb',transactions:{},status:'verifying',
 ...(kind==='research-note'?{evidenceKind:'research-note'}:{})});
const attestation=kind=>({evidence:kinds[kind]});
const states={
 verifying:kind=>base(kind),
 attestation:kind=>({...base(kind),attestation:attestation(kind),transactions:{'adjudicate-r0':{hash:reviewHash}}}),
 blockedConsensus:kind=>({...base(kind),attestation:attestation(kind),blockedConsensus:true,reviewLinkHash:reviewHash}),
 credited:kind=>({...base(kind),status:'credited',attestation:attestation(kind),record:{status:'credited',credited_points:'25',evidence:kinds[kind]}}),
 rejected:kind=>({...base(kind),status:'rejected',attestation:attestation(kind),record:{status:'rejected',evidence:kinds[kind],verdict:{reason:'Not novel.'}}}),
};
const body=report=>formatOpenTrackingComment({report,problem,candidate});
const noKernelWording=text=>assert.doesNotMatch(text,/kernel/i);

for(const [state,make] of Object.entries(states)){
 test(`research-note tracker in ${state} state shows no Lean stage`,()=>{
  const text=body(make('research-note'));
  assert(text.includes(NOTE_ROW),text);
  assert(!text.includes('Lean 4.36 + 6'),text);
  assert.doesNotMatch(text,/18m 20s/);
  noKernelWording(text);
 });
 test(`formal tracker in ${state} state shows the Lean 6-checker stage`,()=>{
  const text=body(make('formal'));
  assert(text.includes(FORMAL_ROW),text);
  assert(!text.includes(NOTE_ROW));
  assert.doesNotMatch(text,/research note — no Lean stage/);
  noKernelWording(text);
 });
}

test('research-note headlines and stage statuses per state',()=>{
 let text=body(states.verifying('research-note'));
 assert.match(text,/Validating research-note envelope & schema \(no Lean checker stage\)/);
 assert.match(text,/while preflight and registration run/);
 assert(text.includes(`${NOTE_ROW} Running (~10–30 s) |`));
 text=body(states.attestation('research-note'));
 assert.match(text,/\*\*Envelope & schema check passed \(research note — no Lean stage\)\.\*\* GenLayer Studio validators/);
 assert(text.includes(`${NOTE_ROW} Passed |`));
 text=body(states.blockedConsensus('research-note'));
 assert.match(text,/Envelope & schema check passed \(research note — no Lean stage\), but GenLayer Studio consensus finalized UNDETERMINED/);
 assert(text.includes(`pnp retry 135 ${reviewHash} --send`));
 assert.doesNotMatch(text,/Your proof passed Lean/);
 text=body(states.credited('research-note'));
 assert.match(text,/Merged & credited!/);
 assert.match(text,/Merged & credited \(25 pts\)/);
 text=body(states.rejected('research-note'));
 assert.match(text,/not accepted \(0 points\)/);
 assert.match(text,/Not novel\./);
});

test('formal headlines keep the Lean wording with 6 checkers',()=>{
 let text=body(states.verifying('formal'));
 assert.match(text,/Running isolated Lean 4\.36 \+ 6-checker verification/);
 assert.match(text,/while all 6 checkers run/);
 assert(text.includes(`${FORMAL_ROW} Running (~2–5 min, 18m 20s cap) |`));
 text=body(states.attestation('formal'));
 assert.match(text,/6-checker Lean verification passed!/);
 text=body(states.blockedConsensus('formal'));
 assert.match(text,/Your proof passed Lean and all 6 checkers/);
});

test('research-note detection falls back to record evidence and the note-limit error',()=>{
 const fromRecord={id:'x',transactions:{},status:'credited',record:{status:'credited',credited_points:'10',evidence:{evidence_kind:'research-note'}}};
 assert(body(fromRecord).includes(NOTE_ROW));
 const fromAttestation={id:'x',transactions:{},status:'verifying',attestation:{evidence:{evidence_kind:'research-note'}}};
 assert(body(fromAttestation).includes(NOTE_ROW));
 const limit={id:'x',transactions:{},status:'invalid',error:'at most 1 credited non-formal research note per track per GitHub account'};
 const text=body(limit);
 assert(text.includes(NOTE_ROW));
 assert.match(text,/Research-note limit reached/);
 assert.match(text,/passes all 6 checkers/);
});

test('generic pre-registration failure on a note says research-note or submission check failed',()=>{
 const note={id:'x',transactions:{},status:'invalid',evidenceKind:'research-note',error:'Submission schema rejected: missing title'};
 const text=body(note);
 assert.match(text,/research-note or submission check failed/);
 assert.doesNotMatch(text,/proof or bundle check failed/);
 assert(text.includes(`${NOTE_ROW} Failed |`));
 const formal={id:'x',transactions:{},status:'invalid',error:'Submission schema rejected: missing title'};
 assert.match(body(formal),/proof or bundle check failed/);
});

test('a fenced claim on a closed PR is told its slot is being released, not to retry',()=>{
 const report={...states.blockedConsensus('formal'),record:{status:'submitted'}};
 const withPR=pr=>formatOpenTrackingComment({report,problem,candidate,pr});
 const retry=`pnp retry 135 ${reviewHash} --send`;
 // Unknown, open or merged PRs keep the retry instruction.
 for(const pr of [undefined,{state:'open',merged:false},{state:'closed',merged:true}])assert(withPR(pr).includes(retry));
 const closed=withPR({state:'closed',merged:false});
 assert.doesNotMatch(closed,/pnp retry/);
 assert.match(closed,/this PR is now closed/);
 assert.match(closed,/Platform worker \(automatic\)/);
 assert.match(closed,/releases this claim's registered slot/);
 assert(closed.includes(FORMAL_ROW+' Passed |'));
 const note=formatOpenTrackingComment({report:states.blockedConsensus('research-note'),problem,candidate,pr:{state:'closed',merged:false}});
 assert.doesNotMatch(note,/pnp retry/);assert(note.includes(NOTE_ROW));noKernelWording(note);
 // No native record was ever read for this claim, so no slot release is promised.
 assert.match(note,/holds no registered slot/);assert.doesNotMatch(note,/releases this claim's registered slot/);
});

test('a registered claim on a closed PR is never shown as under review while its slot release is pending',()=>{
 const closed={state:'closed',merged:false};
 // A release that failed, for a temporary reason or for good, with or without a native decision.
 for(const change of [{},{temporaryFailure:true,error:'fetch failed'},{error:'execution reverted'},{record:{status:'provisional',award_budget:'10'}},{record:{status:'approved'}}]){
  const report={...states.attestation('formal'),record:{status:'submitted'},...change};
  const text=formatOpenTrackingComment({report,problem,candidate,pr:closed});
  assert.match(text,/this PR was closed without merging/,JSON.stringify(change));
  assert.match(text,/releases this claim's registered slot/);
  assert.doesNotMatch(text,/validators are reviewing|resumes automatically|Open-Mathematics-Process|keep this PR open|Approved!|pnp retry/,JSON.stringify(change));
  // The same report on an open PR keeps its ordinary text.
  assert.doesNotMatch(formatOpenTrackingComment({report,problem,candidate,pr:{state:'open',merged:false}}),/closed without merging/);
 }
 // Finished work keeps its own text whatever the PR state.
 for(const done of [states.credited('formal'),states.rejected('formal')])
  assert.equal(formatOpenTrackingComment({report:done,problem,candidate,pr:closed}),body(done));
});

test('an expired claim on a closed PR says the PR closed and asks for a fresh claim',()=>{
 const report={...states.blockedConsensus('formal'),status:'expired',blockedConsensus:undefined,record:{status:'expired'},completedAt:'2026-12-11T00:00:00Z'};
 const open=formatOpenTrackingComment({report,problem,candidate});
 assert.match(open,/rebase onto `upstream\/research`/);
 const closed=formatOpenTrackingComment({report,problem,candidate,pr:{state:'closed',merged:false}});
 assert.match(closed,/PR was closed without merging/);
 assert.match(closed,/registered slot is released/);
 assert.doesNotMatch(closed,/pnp retry|rebase onto/);
 // A claim that never registered held no slot.
 const unregistered=formatOpenTrackingComment({report:{...base('formal'),status:'expired',expiredBeforeRegistration:true},problem,candidate,pr:{state:'closed',merged:false}});
 assert.match(unregistered,/PR was closed without merging, so this claim can no longer be used\./);
});
