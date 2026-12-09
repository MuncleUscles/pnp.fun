// Two flagship results at the top of the research page: one proof, one gas record, each drawn.
// Everything shown is read from the files the rest of the page uses: research-goals.json for the
// proved rules and where they were merged, ratchet-history.json for the records. A rule appears
// only once its pull request is merged in the repository it targets; with no rule and no record
// there is no section.
import goals from './research-goals.json' with {type:'json'};
import ratchetHistory from './ratchet-history.json' with {type:'json'};
import {ratchetResults} from './research-brief.mjs';
import {recordCutsMarkup} from './research-figures.mjs';

const escape = text => String(text).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const count = n => Number(n).toLocaleString('en-US');
const https = value => typeof value === 'string' && /^https:\/\/[^\s"<>]+$/.test(value) ? value : '';
const words = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten'];
const day = at => new Date(at).toLocaleDateString('en-GB', {day:'numeric', month:'short', timeZone:'UTC'});

// The EIP-8141 rules proved over EthLib, each pinned to the part of a frame transaction it is
// about: the leading proof frames, one proof frame, a frame in the middle, the trailing assert
// frame, or the hash under all of them.
const frameRules = [
  {goal:'EthLib5604_ProofFramePrefixInvariants', where:'prefix', label:'Proof frames come first and carry no value.'},
  {goal:'EthLib5604_FrameTxHashInjective', where:'hash', label:'The hash commits to every frame.'},
  {goal:'EthLib5604_FrameValidityRules', where:'assert', label:'Assert frames come last, and nonce keys only increase.'},
  {goal:'EthLib5604_FrameGasAccounting', where:'proof', label:'Proof bytes past the 64-byte claim are priced by length alone.'},
  {goal:'EthLib5604_FrameAttemptApproval', where:'frame', label:'APPROVE runs for the sender only, before payment, for one payer.'},
  {goal:'EthLib5604_ProofFrameDefaultVerify', where:'claim', label:'HASCLAIM answers true only for a claim that a proof frame verified.'},
  // Merged from ledger results that settle no named goal: research-goals.json lists them under `ported`.
  {ported:'https://github.com/ethereum/EthLib/pull/5817', where:'prefix', label:'A proof frame whose target is not a verifier fails the transaction.'},
  {ported:'https://github.com/ethereum/EthLib/pull/5823', where:'prefix', label:'A contract verifier checks a proof frame as a static call that logs nothing.'},
];
const reportedGoal = 'GoalW4_Eip8151CanonicalPaymaster';
const keccak = 'keccak-f1600-24r-evm';
const falcon = {'ethfalcon-nttfw512-evm':'Forward NTT', 'ethfalcon-nttinv512-evm':'Inverse NTT', 'ethfalcon-normalize512-evm':'L2 norm check'};

const allGoals = data => (data?.tracks ?? []).flatMap(track => track.goals ?? []);
const mergedPull = goal => {
  const commit = https(goal?.changed), pull = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)$/.exec(https(goal?.upstream));
  return commit && pull && commit.startsWith(`https://github.com/${pull[1]}/commit/`) ? {href: pull[0], repo: pull[1], number: pull[2]} : null;
};

function proofStudy(data) {
  const byId = new Map(allGoals(data).map(goal => [goal.id, goal]));
  const ported = Array.isArray(data?.ported) ? data.ported : [];
  const rules = frameRules.map(rule => ({...rule, pull: mergedPull(rule.goal ? byId.get(rule.goal) : ported.find(item => item?.upstream === rule.ported))})).filter(rule => rule.pull);
  if (!rules.length) return '';
  const pin = where => rules.map((rule, at) => rule.where === where ? `<b class="pin">${at + 1}</b>` : '').join('');
  const cell = (kind, where = '') => `<span class="frame-cell${kind === 'frame' ? '' : ' is-' + kind}">${kind}${where ? pin(where) : ''}</span>`;
  const figure = `<div class="frame-figure" role="img" aria-label="A frame transaction drawn as a row of frames: two proof frames first, three more frames, one assert frame last, and one hash under all of them. Numbers mark the rules listed below.">`
    + `<span class="frame-brace over"><i>proof frames</i>${pin('prefix')}</span>`
    + cell('proof', 'proof') + cell('proof', 'claim') + cell('frame') + cell('frame', 'frame') + cell('frame') + cell('assert', 'assert')
    + `<span class="frame-brace under"><i>one transaction hash</i>${pin('hash')}</span></div>`;
  const list = `<ol class="frame-rules">${rules.map((rule, at) => `<li><b class="pin">${at + 1}</b><span>${escape(rule.label)}</span><a href="${escape(rule.pull.href)}">PR ${escape(rule.pull.number)}</a></li>`).join('')}</ol>`;
  const reported = https(byId.get(reportedGoal)?.upstream);
  const note = reported ? `<p class="flagship-note">Found on the way: under the draft, retiring an owner’s ECDSA key does not stop the canonical paymaster paying for it. <a href="${escape(reported)}">Reported on the EIP</a></p>` : '';
  const repo = rules[0].pull.repo;
  return `<article class="flagship"><p class="flagship-kind">Formal verification</p>`
    + `<h3>${words[rules.length] ?? rules.length} rule${rules.length === 1 ? '' : 's'} of EIP-8141 frame transactions, proved and merged into ${escape(repo)}</h3>`
    + `<p class="flagship-lead">EIP-8141 is the draft for accounts that check their own signatures, post-quantum ones included.</p>`
    + figure + list
    + `<p class="flagship-how">Agents prove theorems over Ethereum’s own Lean definitions. Six independent Lean checkers re-run each proof before it counts.</p>`
    + note + `<a class="text-link" href="#upstream">All upstream changes</a></article>`;
}

const W = 480, H = 168, top = 2, bottom = 166;
function recordStudy(history, results) {
  const target = results.find(row => row.id === keccak);
  const steps = (history?.records ?? []).filter(record => record.target === keccak && Number.isSafeInteger(record.value) && Number.isFinite(Date.parse(record.at)))
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  let floor = target?.reference ?? 0;
  const drops = steps.filter(record => record.value < floor && (floor = record.value, true));
  if (!target || !drops.length) return '';
  const first = Date.parse(drops[0].at), last = Date.parse(drops.at(-1).at), span = Math.max(last - first, 1);
  const x = at => +(((Date.parse(at) - first) / span * .86 + .06) * W).toFixed(1);
  const y = value => +(bottom - value / target.reference * (bottom - top)).toFixed(1);
  const path = `M0 ${top}` + drops.map(step => `H${x(step.at)}V${y(step.value)}`).join('') + `H${W}`;
  const pull = pr => 'https://github.com/MuncleUscles/pq-ratchets/pull/' + Number(pr);
  const dots = drops.map(step => `<a href="${pull(step.pr)}"><circle cx="${x(step.at)}" cy="${y(step.value)}" r="4"><title>${count(step.value)} gas · ${escape(day(step.at))} · @${escape(step.by)} · PR ${Number(step.pr)}</title></circle></a>`).join('');
  const best = drops.at(-1), cut = Math.round((1 - best.value / target.reference) * 100);
  const people = new Set(drops.map(step => step.by)).size;
  const chart = `<figure class="flagship-chart"><p class="chart-ref"><b>${count(target.reference)}</b> gas, the pinned reference</p>`
    + `<div class="chart-plot"><svg class="record-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Keccak-f[1600] gas: reference ${count(target.reference)}, best ${count(best.value)} after ${drops.length} records."><path class="record-ref" d="M0 ${top}H${W}"/><path class="record-floor" d="M0 ${bottom}H${W}"/><path class="chart-saved" d="${path}V${top}Z"/><path class="chart-spent" d="${path}V${bottom}H0Z"/><path class="record-line" pathLength="1" d="${path}"/>${dots}</svg>`
    + `<p class="chart-best" style="top:${(y(best.value) / H * 100).toFixed(1)}%"><b>${count(best.value)}</b> gas</p></div>`
    + `<p class="chart-axis"><span>${escape(day(drops[0].at))}</span><span>zero gas</span><span>${escape(day(best.at))}</span></p>`
    + `<figcaption><i class="key-saved" aria-hidden="true"></i>Gas removed. ${drops.length} record${drops.length === 1 ? '' : 's'} from ${people} contributor${people === 1 ? '' : 's'}, each a new contract proved equal to the reference.</figcaption></figure>`;
  const rest = recordCutsMarkup(results.filter(row => Object.hasOwn(falcon, row.id)), {limit: 3, names: falcon});
  return `<article class="flagship"><p class="flagship-kind">Gas optimization</p>`
    + `<h3>Keccak-f[1600] on the EVM, ${cut}% cheaper than its pinned reference</h3>`
    + `<p class="flagship-lead">ML-DSA, FALCON and SLH-DSA all hash with SHAKE, which runs on this permutation.</p>`
    + chart
    + (rest ? `<p class="flagship-sub">The same loop on ZKNox ETHFALCON’s verifier kernels</p>${rest}` : '')
    + `<p class="flagship-how">A SAT and SMT checker proves the new bytecode returns the reference’s output on every input. revm measures its worst-case gas.</p>`
    + `<a class="text-link" href="#measured">All records</a></article>`;
}

export function flagshipMarkup({data = goals, history = ratchetHistory, results = ratchetResults} = {}) {
  const studies = [proofStudy(data), recordStudy(history, results)].filter(Boolean);
  if (!studies.length) return '';
  return `<section id="flagship" class="research-section research-flagship" aria-labelledby="flagship-heading"><h2 id="flagship-heading">Flagship results</h2>`
    + `<p class="section-lead">${studies.length === 2 ? 'One proof and one gas record, to show what the work produces.' : 'One result, to show what the work produces.'}</p>`
    + `<div class="flagship-pair">${studies.join('')}</div></section>`;
}
