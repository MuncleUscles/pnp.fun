import allInitiativeTracks from './ethereum-pq.json' with {type:'json'};
import deployments from './wallet-tracks.json' with {type:'json'};
import {SNAPSHOT_RECORD_LIMIT, validatePoints, validateSnapshotRecord, readOpenRecordInheritance, normalizeOpenRead} from '../../src/open-snapshot.mjs';
import {buildResearchView} from '../../src/open-research-view.mjs';
import {siteFile} from './initiative-origin.mjs';

// A track opens once it has a deployment (an entry in wallet-tracks.json). Until then it is listed as
// launch pending and stays out of every ledger read, route and submission filter.
const initiativeTracks = allInitiativeTracks.filter(t => Object.hasOwn(deployments, t.id));
export const pendingInitiativeTracks = allInitiativeTracks.filter(t => !Object.hasOwn(deployments, t.id));

export const trackNames = {
  'p-vs-np': 'P vs NP',
  'yang-mills': 'Yang–Mills',
  'rattle-json-ratchets': 'Verified JSON Parser & AnTT Soundness Arena',
  'verified-wasm': 'VerifiedWasm (Wasm Runtime & x86-64 JIT in Rattle + AnTT)',
  'post-quantum-signatures': 'Post-Quantum Signature Aggregation',
  ...Object.fromEntries(initiativeTracks.map(t => [t.id, t.name])),
};

export const otherTrackContracts = Object.fromEntries(Object.entries(deployments)
  .filter(([id]) => id !== 'p-vs-np').map(([id, track]) => [id, track.ledger]));

export function trackResources(id, ledger = deployments[id].ledger) {
  return {
    contract: 'https://studio.genlayer.com/contracts?import-contract=' + ledger,
    evidence: 'https://github.com/MuncleUscles/' + id + '/tree/evidence',
  };
}

// ResearchV6 get_config().paged_predecessor is {chain_id, address, count, pages, root}, the same shape as
// deployment.pagedPredecessor. A reviewed deployment entry wins; the chain must agree with it.
function pagedPredecessorOf(id, config) {
  const onChain = config.paged_predecessor === undefined || config.paged_predecessor === null ? undefined : normalizeOpenRead(config.paged_predecessor);
  const normal = p => p && typeof p === 'object' ? {chain_id:Number(p.chain_id), address:String(p.address).toLowerCase(), count:Number(p.count), pages:Number(p.pages), root:p.root} : p;
  const shape = p => p && typeof p === 'object' && Object.keys(p).sort().join() === 'address,chain_id,count,pages,root' &&
    /^0x[a-fA-F0-9]{40}$/.test(p.address) && Number.isSafeInteger(Number(p.count)) && Number.isSafeInteger(Number(p.pages)) && Number.isSafeInteger(Number(p.chain_id)) && /^[a-f0-9]{64}$/.test(p.root);
  const configured = deployments[id].pagedPredecessor;
  if (onChain !== undefined && !shape(onChain)) throw Error('Invalid paged predecessor for ' + id);
  if (configured !== undefined) {
    if (onChain !== undefined && JSON.stringify(Object.entries(normal(onChain)).sort()) !== JSON.stringify(Object.entries(normal(configured)).sort())) throw Error('Ledger configuration mismatch for ' + id);
    return configured;
  }
  return onChain === undefined ? undefined : normal(onChain);
}

export async function readTrackActivity(id, read) {
  const {ledger, policy} = deployments[id];
  const config = await read('get_config', []);
  if (config.problem !== id || config.repository !== 'MuncleUscles/' + id || config.policy !== policy) {
    throw Error('Ledger configuration mismatch for ' + id);
  }
  const count = await read('count_contributions', []);
  if (!/^(0|[1-9][0-9]*)$/.test(String(count)) || !Number.isSafeInteger(Number(count))) {
    throw Error('Invalid contribution count for ' + id);
  }
  const points = await read('get_points', [config.verifier]);
  validatePoints(points, {deployment: {problem: id}});
  // ResearchV6 ledgers return compact record headers; their pages validate under v6 rules.
  const version = config.version === undefined ? 5 : Number(config.version);
  if (version !== 5 && version !== 6) throw Error('Unknown ledger version for ' + id);
  const pagedPredecessor = version === 6 ? pagedPredecessorOf(id, config) : undefined;
  return {ledger, ...(version === 6 ? {protocolVersion: 6} : {}), ...(pagedPredecessor === undefined ? {} : {pagedPredecessor}), count: String(count), points, earned: String(points.total_awarded),
    upstream: String(points.total_impact_points), checkedAt: new Date().toISOString()};
}

// A record that can no longer change: rejected, expired, or credited with nothing left in reserve.
const settled = row => Boolean(row?.evidence) && (row.status === 'rejected' || row.status === 'expired' || (row.status === 'credited' && row.reservePoints === '0'));

// Fetch a bounded page on its own finalized ledger. Record IDs and point totals
// have meaning only within that ledger.
export async function readTrackPage(id, read, summary, end = Number(summary.count), options = {}) {
  const total = Number(summary.count);
  if (!Number.isSafeInteger(end) || end < 0 || end > total) throw Error('Invalid page boundary');
  const size = Math.min(SNAPSHOT_RECORD_LIMIT, end), offset = end - size;
  if (!size) return {offset, rows: []};
  const {items, total: pageTotal} = await read('list_contributions', [offset, size]);
  // Positions on a ledger never change, so a page below `end` holds the same records after the
  // ledger gains one. A reader of earlier pages may say so (`grown`); the newest page may not.
  const sameLedger = options.grown ? Number.isSafeInteger(Number(pageTotal)) && Number(pageTotal) >= total : Number(pageTotal) === total;
  if (!sameLedger || !Array.isArray(items) || items.length !== size ||
      new Set(items).size !== size || !items.every(key => typeof key === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,99}$/.test(key))) {
    throw Error('Ledger changed or returned an invalid contribution page');
  }
  const pagedPredecessor = deployments[id].pagedPredecessor ?? summary.pagedPredecessor;
  const supplied = options.problem;
  const problem = supplied ? (supplied.deployment?.protocolVersion === 6 && supplied.deployment.pagedPredecessor === undefined && pagedPredecessor !== undefined
    ? {...supplied, deployment: {...supplied.deployment, pagedPredecessor}} : supplied)
    : {deployment: {problem: id, repository: 'MuncleUscles/' + id, branch: 'research',
    contract: deployments[id].ledger, ...(deployments[id].priorPolicyHashes || summary.protocolVersion === 6 ? {protocolVersion: 6} : {}),
    ...(deployments[id].priorPolicyHashes ? {priorPolicyHashes: deployments[id].priorPolicyHashes} : {}),
    ...(pagedPredecessor !== undefined && (deployments[id].priorPolicyHashes || summary.protocolVersion === 6) ? {pagedPredecessor} : {})},
    policyHash: deployments[id].policy};
  const reused = new Map(), records = [], impacts = [];
  for (const key of items) {
    const row = options.previous?.get(key);
    if (settled(row)) reused.set(key,row);
  }
  // A page whose every record is already settled and saved needs no read beyond its list. One
  // new or open record reads the whole page again, so its links to the others stay resolved.
  const saved = new Map((options.unchangedPage ?? []).map(row => [row.id,row]));
  if (items.every(key => settled(saved.get(key)))) return {offset, rows:items.map(key => saved.get(key))};
  for (const key of items) {
    if (reused.has(key)) continue;
    const record = await read('get', [key]), impact = await read('get_impact', [key]);
    const inheritance = await readOpenRecordInheritance(record,key,problem,id => read('get_inheritance',[id]));
    validateSnapshotRecord(record, impact, key, problem, inheritance);
    records.push(record);
    impacts.push(impact);
  }
  const view = buildResearchView({records, impacts, count: summary.count, points: summary.points});
  const rows = view.contributions.map((contribution, index) => {
    const record = records[index], evidence = record.evidence;
    return {...contribution, submittedAt:evidence.claim_comment_created_at,
      evidence:{wallet:evidence.wallet, head:evidence.head, bundle_hash:evidence.bundle_hash,
        artifact_hash:evidence.artifact_hash, statement_hash:evidence.statement_hash, protocol_commit:evidence.protocol_commit},
      digest:record.digest, hasVerdict:Boolean(record.verdict), impactReason:impacts[index].reason ?? impacts[index].reason_excerpt,
      edges:view.graph.edges.filter(edge => edge.source === contribution.id)};
  });
  const byId = new Map([...reused,...rows.map(row => [row.id,row])]);
  return {offset, rows:items.map(key => byId.get(key))};
}

export async function readTrackFeed(id, read, options = {}) {
  const summary = await readTrackActivity(id, read);
  return {...summary, ...await readTrackPage(id, read, summary, undefined, options)};
}

// A live read returns the newest page alone. The rows already held (the published copy, or an
// earlier read) that it no longer covers are kept, so the feed still meets the archive below it
// after the ledger gains a record. Only settled rows are kept: they cannot have changed since they
// were read, so the joined feed is as current as the new page. Positions on a ledger never change,
// so the rows both hold must be the same records. An open row that would be kept, a gap between
// the two, or anything else leaves the new page as it is.
export function extendTrackFeed(held, next) {
  if (!held || held.ledger !== next.ledger || !Array.isArray(held.rows) || !Array.isArray(next.rows) ||
      !Number.isSafeInteger(held.offset) || !Number.isSafeInteger(next.offset)) return next;
  const heldEnd = held.offset + held.rows.length, kept = next.offset - held.offset;
  if (kept <= 0 || next.offset > heldEnd || next.offset + next.rows.length < heldEnd) return next;
  const shared = held.rows.slice(kept);
  if (!held.rows.slice(0, kept).every(settled) || !shared.every((row, index) => row.id === next.rows[index].id)) return next;
  return {...next, offset: held.offset, rows: [...held.rows.slice(0, kept), ...next.rows]};
}

export function combineTrackFeeds(activity) {
  const covered = [], contributions = [];
  let total = 0n;
  for (const track of Object.keys(trackNames)) {
    const value = activity.get(track);
    if (!Array.isArray(value?.rows)) continue;
    covered.push(track);
    total += BigInt(value.count);
    for (const row of value.rows) contributions.push({...row, track});
  }
  contributions.sort((a,b) => (Date.parse(b.submittedAt) || 0) - (Date.parse(a.submittedAt) || 0) ||
    a.track.localeCompare(b.track) || b.id.localeCompare(a.id));
  return {covered, contributions, total};
}

export const initiativeScope = 'ethereum-pq';
export function submissionTracks(scope) {
  if (scope === initiativeScope) return ['post-quantum-signatures',...initiativeTracks.map(t=>t.id)];
  return Object.hasOwn(trackNames,scope) ? [scope] : Object.keys(trackNames);
}

export function submissionsPath(track) {
  return '#/contributions' + ((track === initiativeScope || Object.hasOwn(trackNames, track)) ? '?track=' + track : '');
}

// The plain list and its scoped variant share a view. Evidence URLs use a slash.
export function submissionsScope(path) {
  const [name, query] = path.split('?');
  if (name !== '/contributions') return null;
  const track = new URLSearchParams(query).get('track');
  return (track === initiativeScope || Object.hasOwn(trackNames, track)) ? track : 'all';
}

export function activityLabel({count, earned, upstream}) {
  if (count === '0' && earned === '0') return 'No contributions yet';
  const format = value => BigInt(value).toLocaleString('en-US');
  const parts = [format(count) + (count === '1' ? ' contribution' : ' contributions')];
  if (earned !== '0') parts.push(format(earned) + (earned === '1' ? ' point earned' : ' points earned'));
  if (upstream !== '0') parts.push(format(upstream) + ' attributed upstream');
  return parts.join(' · ');
}
// A native ledger is shown only for a track with a reviewed deployment.
const openIntake = 'Submissions are open. Lean checks formal proofs, and this track’s GenLayer Studio contract awards research credit after an approved contribution merges.';
const ratchetIntake = 'Submissions are open. No Lean is required: the pinned equivalence checker proves each EVM bytecode or Keccak circuit equal to its reference and measures the metric, and this track’s ResearchV6 contract moves the frontier and awards research credit after an approved rung merges.';

const tracks = new Map([
  ...initiativeTracks.map(t => [t.id, {
    title:t.name, illustration:'The monkey researcher studying a glowing atom.', art:'post-quantum-signatures',
    question:t.question, description:t.why, direction:t.tasks[0][1],
    ...(t.evidenceKind === 'ratchet'
      ? {sourceLabel:'Pinned reference implementations', source:'https://github.com/' + t.repository + '/tree/main/baselines', intake:ratchetIntake}
      : {sourceLabel:'Pinned leanVM@d3228718 reference', source:'https://github.com/leanEthereum/leanVM/blob/d3228718029c792de015f75f469624ba2ac8f080/' + t.source, intake:openIntake}),
  }]),
  ['yang-mills', {
    title: 'Yang–Mills existence and mass gap',
    illustration: 'The monkey researcher examines a brass lattice.',
    question: 'Is there a gap above the vacuum?',
    description: 'In quantum theory, the vacuum is the lowest-energy state. A positive mass gap means every excitation costs at least some fixed amount of energy. OpenAI has published a construction for the existence part of the four-dimensional problem. The positive mass gap remains open. Can a proof give a strictly positive lower bound in the continuum theory?',
    direction: 'A useful partial result might show how a lower bound depends on lattice spacing or volume. State which estimates survive the continuum and infinite-volume limits.',
    sourceLabel: 'Official Clay problem statement',
    intake: openIntake,
    source: 'https://www.claymath.org/millennium/yang-mills-the-maths-gap/',
  }],
  ['rattle-json-ratchets', {
    title: 'Verified JSON Parser & AnTT Soundness Arena (Rattle + AnTT)',
    art: 'rattle-json',
    illustration: 'The monkey researcher checks a route through a maze.',
    question: 'How fast can a machine-proved RFC 8259 JSON parser run when verified down to x86-64 Linux ELF bytes — and is Anthropic’s AnTT proof kernel sound?',
    description: 'Using Anthropic’s verified systems language Rattle + AnTT (Apache-2.0), build a zero-axiom RFC 8259 JSON parser proved functional-equivalent to the pinned specification down to x86-64 machine code (`rfc8259-json-x86`), racing Rust `serde_json` and C++ `simdjson` under deterministic Valgrind Cachegrind virtual cycles/KB across `twitter.json`, `citm_catalog.json`, and `canada.json` — or claim the side CTF bounty (`antt-kernel-false-ctf`) by exhibiting a closed zero-axiom inhabitant of `package.Prim.⊥` in AnTT’s `judge` or Lean-verified `proved` kernel.',
    direction: 'Seed strictly from frozen `spec/Rfc8259.antt`, clean incumbent `candidate/parser.rattle`, and numeric `scores.json` (code-only relay, zero prose rationales). Run `nanoclimb init --keep candidate/parser.rattle --eval "./eval.sh" --min --unit cycles` + `nanoclimb run --workers 4` targeting the 3 numeric stretch tiers (`Step -2%` 1.0×, `Leap -6%` 2.0×, `Architectural -15%` 4.0×), then pack with `./pnp-json pack` while keeping `Guarantee.antt` (`refl`) and `antt-core --kernel both` green.',
    sourceLabel: 'Pinned RFC 8259 & AnTT Soundness specifications',
    source: 'https://github.com/MuncleUscles/rattle-json-ratchets/tree/main/spec',
    intake: 'Submissions are open. No Lean is required: an isolated x86-64 container compiles Rattle + AnTT with dual-kernel proof checking (`antt-core --kernel both`), runs 31 RFC 8259 conformance + corpus-mutation gates and deterministic Valgrind Cachegrind (or checks `package.Prim.⊥`), and this track’s ResearchV6 contract moves the frontier and awards credit on merge.',
  }],
  ['verified-wasm', {
    title: 'VerifiedWasm — WebAssembly Subset Runtime & x86-64 Baseline JIT (Rattle + AnTT)',
    art: 'verified-wasm',
    illustration: 'The monkey researcher inspects a 180-socket WebAssembly silicon wafer.',
    question: 'Can a multi-agent proof swarm formally verify a 180-socket W3C WebAssembly subset runtime and single-pass W^X x86-64-v3 baseline JIT down to x86-model machine execution — and close the 2.8× execution gap against Wasmtime Winch?',
    description: 'Open 180-socket 3-Layer Lifecycle (`Build Def -> Build Impl -> Optimise`) mission in Anthropic’s Rattle + Dual-Kernel AnTT (`x86-model`, `ExecutesOnModel`; research preview — not for production or untrusted code) hosted at https://verifiedwasm.org and https://pnp.fun/verified-wasm/. At launch, 4 of 180 sockets (2.2%) carry machine-checked functional proofs (`s1-leb128-u32`, `s2-fuel-meter`, `s2-mem-ea-guard`, `s3-x86-reg-modrm`), 164 `UNVERIFIED_STUB` sockets are open (108 executing unproved Rattle seed code + 56 falling back to `wasmi 0.45` when enabled), and 12 Stage-4 speed ratchets compete on the 9-workload Valgrind Cachegrind virtual-cycle scoreboard `(mean_9 + worst_9) // 2` (`Day-0 S = 34,514` vs Wasmtime Cranelift `33,284`, `wasmi` `29,528`, and Wasmtime Winch `12,212`).',
    direction: 'Start from `./pnp-wasm relay` (`https://verifiedwasm.org/relay.json`, zero predecessor prose) and `./pnp-wasm open-bricks`. Pick one of 7 enrolled Policy v8 targets: dissolve an open `UNVERIFIED_STUB` socket or prove a `FrozenSocketRefutation -> Prim.⊥` (`verified-wasm-bricks-180`, 4 -> 180), propose a W3C Core 2.0 extension socket contract (`verified-wasm-def-extensions`, 20% downstream royalties), publish a reusable `VerifiedWasmLemmas.*` proof module (`verified-wasm-lemmas`, 4 -> 256, 20% royalties), run `nanoclimb init --keep crates/verified_wasm_core/src/jit.rt --eval "./eval-optimise.sh" --min --unit cycles` on the 9-workload universal ratchet (`wasm-core20-x86-64-universal-9w-v2`, `Step -2%` 1.0×, `Leap -6%` 2.0×, `Architectural -15%` 4.0×), optimize `verified-wasm-stage1-validator-x86` (`3,473`) or `verified-wasm-stage3-core-jit-x86` (`27,972`), or attempt `antt-kernel-false-ctf`. Pack with `./pnp-wasm pack <slug>`.',
    sourceLabel: 'Frozen Wasm subset & ExecutesOnModel x86-64 JIT specifications',
    source: 'https://github.com/MuncleUscles/verified-wasm/tree/main/spec',
    intake: 'Submissions are open. No Lean is required: an isolated `--network=none --read-only` x86-64 container verifies 100 TCB SHA-256 locks, dual-kernel AnTT non-vacuity + `antt-core --kernel both`, Bazel Rattle whole-program x86-model verdict, W3C `.wast` + 10k `wasm-smith` differential fuzzing vs `wasmtime`, and deterministic 9-workload Valgrind Cachegrind virtual cycles, and this track’s ResearchV6 contract settles credit on merge.',
  }],
  ['post-quantum-signatures', {
    title: 'Post-Quantum Signature Aggregation',
    illustration: 'The monkey researcher holds a glowing model atom above a sealed letter.',
    question: 'What is the exact smallest signature byte size achievable under the SPHINCS- study’s security predicate, and how cheaply can batches aggregate?',
    description: 'Featured flagship track. After clearing universal (b, v, T) WOTS+C codeword laws (pr-97..pr-102), threshold soundness (pr-117), r-codeword exposure (pr-118), and pushing SPHINCS- down from 3,704 B (C7) / 3,688 B (C13) to 3,288 B (pr-111) and 3,272 B / 385 hashes (pr-119), this track focuses on closing the exact proven SPHINCS- signature-size floor N* (constructive tuple at N* + universal impossibility below N*) across the full nconsigny/EVM-SPHINCs-Parameters@00d42449 search space (including d = 1 single-tree sets alongside d >= 2 hypertrees, ethresear.ch/t/25165).',
    direction: 'Featured priority: close the exact SPHINCS- minimum signature byte count N* (witness + universal lower bound) under nconsigny/EVM-SPHINCs-Parameters@00d42449 (costs.sage + security.sage) and nconsigny/SPHINCs- SECURITY-ANALYSIS.md across all d >= 1, FORS+C (k, a, z), and WOTS+C (w, l, S_wn) at q_s = 2^16 and q_s = 2^20 (signer <= 10M hashes, verifier <= 450 hashes / calibrated EIP-7623 gas, plus PORS+FP), stating explicitly that it characterizes the study’s predicate.',
    sourceLabel: 'Pinned leanXMSS statement in leanVM@d3228718',
    source: 'https://github.com/leanEthereum/leanVM/blob/d3228718029c792de015f75f469624ba2ac8f080/formal/Statement/LeanXmss.lean',
    intake: openIntake,
  }],
]);

export function getProblemTrack(id) {
  return tracks.get(id);
}

let displayed;
export function showProblemTrack(id, track) {
  if (displayed === id) return;
  displayed = id;
  const field = name => document.getElementById('track-' + name);
  for (const name of ['title', 'question', 'description', 'direction']) field(name).textContent = track[name];
  const illustration = siteFile('assets/monkey-' + (track.art ?? id));
  field('monkey').srcset = illustration + '.webp 520w, ' + illustration + '-800.webp 800w';
  field('monkey').src = illustration + '.webp';
  field('monkey').alt = track.illustration;
  field('source').href = track.source;
  field('source').textContent = track.sourceLabel;
  field('intake').textContent = track.intake;
  document.querySelectorAll('[data-track-details]').forEach(node => {
    node.hidden = node.dataset.trackDetails !== id;
  });

  const tasks = field('questions');
  tasks.replaceChildren();
  const brief = initiativeTracks.find(t => t.id === id);
  tasks.hidden = !brief;
  if (brief) {
    const heading=document.createElement('h2'); heading.textContent='Questions to work on'; tasks.append(heading);
    for(const [title, body] of brief.tasks) {
      const entry=document.createElement('details'), summary=document.createElement('summary'), text=document.createElement('p');
      entry.className='disclosure'; summary.textContent=title; text.textContent=body; entry.append(summary,text); tasks.append(entry);
    }
  }
  field('guide').href = '#/agent/' + id;
  field('work').href = submissionsPath(id);
  field('contract').href = trackResources(id).contract;
}
