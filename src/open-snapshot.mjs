// A bounded, dated read model. This module never signs or authorizes a mutation.
import {sha256, stringToBytes} from 'viem';
import {MILESTONE_BONUS_MIN, MILESTONE_BONUS_MAX, policyMilestoneConfigs, policyMilestones, validateMilestones} from './open-policy-v7.mjs';
export const SNAPSHOT_RECORD_LIMIT = 12;
// Four page-level reads and at most three reads per inherited record.
export const SNAPSHOT_READ_LIMIT = 40;
export const SNAPSHOT_BYTE_LIMIT = 4 * 1024 * 1024;
const need = (ok, message) => { if (!ok) throw Error('Open ledger snapshot: ' + message); };
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const id = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,99}$/.test(value);
const hash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const commit = value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);
const address = value => typeof value === 'string' && /^0x[a-fA-F0-9]{40}$/.test(value);
const integer = value => typeof value === 'number' ? Number.isSafeInteger(value) && value >= 0 : typeof value === 'string' && value.length <= 78 && /^(0|[1-9][0-9]*)$/.test(value);
// Python slices compact excerpts by Unicode code points (`[:EXCERPT_CHARS]`),
// while JS `.length` counts UTF-16 code units (surrogate pairs like `𝒮` count as 2).
const text = (value, maximum) => typeof value === 'string' && (value.length <= maximum || (value.length <= maximum * 2 && [...value].length <= maximum));
const same = (left, right) => canonical(left) === canonical(right);
const canonical = value => JSON.stringify(sort(value));
const sort = value => Array.isArray(value) ? value.map(sort) : object(value) ? Object.fromEntries(Object.keys(value).sort().map(key => [key, sort(value[key])])) : typeof value === 'number' ? String(value) : value;
export const normalizeOpenRead = value => value instanceof Map ? Object.fromEntries([...value].map(([key, item]) => [key, normalizeOpenRead(item)])) : Array.isArray(value) ? value.map(normalizeOpenRead) : typeof value === 'bigint' ? String(value) : object(value) ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, normalizeOpenRead(item)])) : value;
// Matches native migration_hash: integers become decimal strings, booleans stay
// booleans, and original evidence remains untouched. The RPC may return ints as
// either numbers or decimal strings.
export const openMigrationHash = value => sha256(stringToBytes(canonical(normalizeOpenRead(value)))).slice(2);
const exact = (value, keys) => object(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const sameAddress = (left, right) => address(left) && address(right) && left.toLowerCase() === right.toLowerCase();

export function validateOpenPredecessor(predecessor, {contract, legacyLedgers = []} = {}) {
  const v2=predecessor?.version===2;
  need(exact(predecessor, v2?['version','address','snapshot_hash','source_policy','source_config_hash','source_code_hash','records','credited_order','semantic_fences']:['address','snapshot_hash']) && address(predecessor.address) && !/^0x0{40}$/i.test(predecessor.address) && hash(predecessor.snapshot_hash), 'invalid predecessor commitment');
  need(!sameAddress(predecessor.address, contract) && !legacyLedgers.some(item => sameAddress(predecessor.address, item.address)), 'predecessor cannot be the current or a separate historical ledger');
  if(v2){
    need(['source_policy','source_config_hash','source_code_hash'].every(k=>hash(predecessor[k])),'invalid predecessor source commitment');
    const rows=predecessor.records;
    need(Array.isArray(rows)&&rows.length>=1&&rows.length<=16&&rows.every(r=>exact(r,['id','record_hash','impact_hash','inheritance_hash','origin_contract','origin_policy'])&&id(r.id)&&address(r.origin_contract)&&!/^0x0{40}$/i.test(r.origin_contract)&&['record_hash','impact_hash','inheritance_hash','origin_policy'].every(k=>hash(r[k])))&&new Set(rows.map(r=>r.id)).size===rows.length,'invalid reviewed predecessor records');
    need(Array.isArray(predecessor.credited_order)&&predecessor.credited_order.length<=rows.length&&new Set(predecessor.credited_order).size===predecessor.credited_order.length&&predecessor.credited_order.every(key=>rows.some(r=>r.id===key)),'invalid reviewed credit order');
    const aliases=predecessor.semantic_fences;
    need(Array.isArray(aliases)&&aliases.length<=rows.length&&aliases.every(a=>exact(a,['id','statement_hash'])&&rows.some(r=>r.id===a.id)&&hash(a.statement_hash))&&new Set(aliases.map(a=>a.id)).size===aliases.length&&new Set(aliases.map(a=>a.statement_hash)).size===aliases.length,'invalid reviewed semantic fences');
  }
  return predecessor;
}

// Only the pinned successor's finalized view can certify historical provenance.
// ResearchV6 get(key) decorates the stored record with evidence_digest and prior_card;
// get_inheritance(key).record_hash is migration_digest of the stored record itself.
export const openStoredRecord = (record, problem) => problem?.deployment?.protocolVersion === 6 && object(record)
  ? Object.fromEntries(Object.entries(record).filter(([key]) => key !== 'evidence_digest' && key !== 'prior_card')) : record;

// ResearchV6 imports v5 records through import_page; the contract verified every page
// against the constructor's paged_predecessor root, so the client checks native consistency.
function validatePagedOrigin(record, problem, inheritance) {
  const p = problem.deployment.pagedPredecessor;
  need(object(p) && address(p.address), 'record scope mismatch: foreign contract');
  need(exact(inheritance, ['inherited', 'predecessor', 'page', 'original_record_hash', 'original_impact_hash', 'record_hash']) && inheritance.inherited === true &&
    sameAddress(inheritance.predecessor, p.address) && integer(inheritance.page) && Number(inheritance.page) < Number(p.pages) &&
    ['original_record_hash', 'original_impact_hash', 'record_hash'].every(k => hash(inheritance[k])) &&
    inheritance.record_hash === openMigrationHash(openStoredRecord(record, problem)), 'record paged inheritance commitment mismatch');
  return inheritance;
}

// A ResearchV6 ledger can move to a new policy in place (rotate_policy). Records it credited
// earlier keep their original policy hash; deployment.priorPolicyHashes names those reviewed
// policies. Only history may carry them: claims and registrations use problem.policyHash alone.
export function openLedgerPolicies(problem) {
  const prior = problem?.deployment?.protocolVersion === 6 && Array.isArray(problem.deployment.priorPolicyHashes) ? problem.deployment.priorPolicyHashes : [];
  return [problem.policyHash, ...prior.filter(hash)];
}

export function validateOpenRecordOrigin(record, contributionId, problem, inheritance) {
  const e = record?.evidence, d = problem.deployment;
  need(object(record) && object(e) && e.id === contributionId && e.problem === d.problem && e.repository === d.repository && e.branch === d.branch, 'record scope mismatch');
  if (sameAddress(e.contract, d.contract)) {
    need(openLedgerPolicies(problem).includes(e.policy), 'record policy mismatch');
    need(inheritance === undefined || exact(inheritance, ['inherited']) && inheritance.inherited === false, 'unexpected record inheritance');
    return {inherited: false};
  }
  if (d.protocolVersion === 6) return validatePagedOrigin(record, problem, inheritance);
  need(d.predecessor,'record scope mismatch: foreign contract');
  const p=validateOpenPredecessor(d.predecessor,d);
  if(p.version===2){
    const entry=p.records.find(r=>r.id===contributionId);
    need(entry&&sameAddress(e.contract,entry.origin_contract)&&e.policy===entry.origin_policy,'record scope mismatch: unreviewed historical origin');
    need(exact(inheritance,['inherited','version','predecessor','snapshot_hash','source_config_hash','source_code_hash','source_policy','original_record_hash','record_hash','origin_chain'])&&inheritance.inherited===true&&Number(inheritance.version)===2&&sameAddress(inheritance.predecessor,p.address)&&['snapshot_hash','source_config_hash','source_code_hash','source_policy'].every(k=>inheritance[k]===p[k])&&inheritance.original_record_hash===entry.record_hash&&inheritance.record_hash===openMigrationHash(record),'record policy inheritance commitment mismatch');
    const chain=inheritance.origin_chain;
    need(Array.isArray(chain)&&chain.length>=1&&chain.length<=4&&chain.every(h=>exact(h,['contract','policy','snapshot_hash','record_hash','original_record_hash'])&&address(h.contract)&&!/^0x0{40}$/i.test(h.contract)&&['policy','snapshot_hash','record_hash','original_record_hash'].every(k=>hash(h[k])))&&new Set(chain.map(h=>h.contract.toLowerCase())).size===chain.length,'invalid inherited origin chain');
    need(sameAddress(chain[0].contract,p.address)&&chain[0].policy===p.source_policy&&chain[0].snapshot_hash===p.snapshot_hash&&chain[0].record_hash===entry.record_hash&&chain[0].original_record_hash===entry.record_hash&&sameAddress(chain.at(-1).contract,e.contract)&&chain.at(-1).policy===e.policy,'inherited chain does not reach original evidence');
  }else{
    need(e.policy===problem.policyHash&&sameAddress(e.contract,p.address),'record scope mismatch: foreign contract');
    need(exact(inheritance, ['inherited', 'predecessor', 'snapshot_hash', 'record_hash', 'original_record_hash']) && inheritance.inherited === true &&
      sameAddress(inheritance.predecessor, p.address) && inheritance.snapshot_hash === p.snapshot_hash &&
      hash(inheritance.record_hash) && hash(inheritance.original_record_hash) && inheritance.record_hash === openMigrationHash(record), 'record inheritance commitment mismatch');
  }
  return inheritance;
}

export async function readOpenRecordInheritance(record, contributionId, problem, readInheritance) {
  const e = record?.evidence, d = problem.deployment;
  if (sameAddress(e?.contract, d.contract)) return validateOpenRecordOrigin(record, contributionId, problem);
  if (d.protocolVersion === 6) {
    need(d.pagedPredecessor, 'record scope mismatch: foreign contract');
    need(typeof readInheritance === 'function', 'authenticated predecessor record required');
    return validateOpenRecordOrigin(record, contributionId, problem, normalizeOpenRead(await readInheritance(contributionId)));
  }
  need(d.predecessor,'record scope mismatch: foreign contract');
  const p=validateOpenPredecessor(d.predecessor,d);
  need(p.version===2?p.records.some(r=>r.id===contributionId&&sameAddress(r.origin_contract,e?.contract)&&r.origin_policy===e?.policy):sameAddress(e?.contract,p.address),'record scope mismatch: foreign contract');
  need(typeof readInheritance === 'function', 'authenticated predecessor record required');
  return validateOpenRecordOrigin(record, contributionId, problem, normalizeOpenRead(await readInheritance(contributionId)));
}

export function openSnapshotIdentity(problem) {
  const d = problem.deployment;
  return {contract: d.contract, chainId: d.chainId, codeHash: d.codeHash, policy: problem.policyHash,
    protocolCommit: problem.descriptor.protocol.commit, problem: d.problem, repository: d.repository, branch: d.branch};
}

export function validateSnapshotConfig(config, problem) {
  const d = problem.deployment;
  const shared = {problem: d.problem, repository: d.repository, branch: d.branch,
    verifier: d.verifier, executor: d.executor, window: d.windowSeconds,
    minimum_account_age_days: d.minimumGitHubAccountAgeDays, policy: problem.policyHash,
    objective: problem.policy.objective, legacy_ledgers: d.legacyLedgers};
  // ResearchV6 constructor (mirrors openNativeConfiguration, kept here because this module also runs in the browser).
  const ratchets = problem.policy?.version === 8 && Array.isArray(problem.policy.ratchets) ? problem.policy.ratchets : [];
  const milestones = policyMilestoneConfigs(problem.policy);
  const expected = d.protocolVersion === 6
    ? {version: 6, ...shared, upgrader: d.upgrader, ...(ratchets.length ? {ratchets} : {}),
      ...(milestones.length ? {milestones} : {}),
      ...(d.pagedPredecessor === undefined ? {} : {paged_predecessor: d.pagedPredecessor}),
      ...(d.initialCodeHash === undefined ? {} : {initial_code_hash: d.initialCodeHash}),
      ...(d.freezeOnDeploy === undefined ? {} : {freeze_on_deploy: d.freezeOnDeploy})}
    : {version: 5, ...shared, ...(d.predecessor === undefined ? {} : {predecessor: validateOpenPredecessor(d.predecessor, d)})};
  // Native address casing is immaterial; live milestone claim markers (claimed_by/merge_commit) are validated then normalized to policy specs.
  // A retired milestone may share its statement hash with a later live one; ids stay unique.
  const retiredIds = new Set([
    ...(Array.isArray(config?.milestones) ? config.milestones.filter(m => object(m) && m.retired === true).map(m => m.id) : []),
    ...policyMilestones(problem.policy).filter(m => object(m) && Object.hasOwn(m, 'retired')).map(m => m.id)]);
  const milestoneOptions = {allowString: true, allowClaimState: true, retiredIds};
  if (d.protocolVersion === 6 && object(config) && Object.hasOwn(config, 'milestones')) {
    validateMilestones(config.milestones, milestoneOptions);
  }
  const addresses = value => ({...value, verifier: value?.verifier?.toLowerCase(), executor: value?.executor?.toLowerCase(),
    ...(value?.upgrader === undefined ? {} : {upgrader: value.upgrader.toLowerCase()}),
    ...(Array.isArray(value?.milestones) ? {milestones: validateMilestones(value.milestones, milestoneOptions)} : {}),
    ...(value?.paged_predecessor === undefined ? {} : {paged_predecessor: {...value.paged_predecessor, address: value.paged_predecessor.address?.toLowerCase()}}),
    legacy_ledgers: value?.legacy_ledgers?.map(item => ({...item, address: item.address?.toLowerCase()})),
    ...(value?.predecessor === undefined ? {} : {predecessor: {...value.predecessor, address: value.predecessor.address?.toLowerCase()}})});
  need(object(config) && same(addresses(config), addresses(expected)), 'native configuration mismatch');
  return config;
}

export function validatePoints(points, problem) {
  need(object(points) && points.problem === problem.deployment.problem && points.transferable === false, 'point scope mismatch');
  for (const key of ['total_awarded', 'total_initial_points', 'total_impact_points', 'total_note_points', 'total_returned_points', 'total_award_budgets', 'total_reserved_points']) need(integer(points[key]), 'invalid point totals');
  need(BigInt(points.total_awarded) + BigInt(points.total_reserved_points) === BigInt(points.total_award_budgets), 'award budget mismatch');
  need(BigInt(points.total_initial_points) + BigInt(points.total_impact_points) === BigInt(points.total_awarded), 'issued point mismatch');
  need(BigInt(points.total_note_points) <= BigInt(points.total_initial_points) && BigInt(points.total_returned_points) <= BigInt(points.total_initial_points), 'point subset mismatch');
}

// ResearchV6 stores a compact evidence header: claim, context, research_direction and
// formal_statement never go on chain. get(key) attaches prior_card (600-character excerpts)
// exactly to credited records, and verdicts keep reason_excerpt plus reason_hash.
const COMPACT_EXCERPT = 600;
const CARD_KEYS = ['id', 'claim', 'formal_statement', 'statement_hash', 'artifact_hash', 'evidence_kind'];
const RATCHET_KEYS = ['checker', 'id', 'metric', 'metric_value', 'reference_hash'];
function validateCompactDisplay(record, e, problem) {
  need(['claim', 'context', 'research_direction', 'formal_statement'].every(key => !Object.hasOwn(e, key)), 'ResearchV6 record is not a compact header');
  const ratchet = e.evidence_kind === 'ratchet';
  need(ratchet && e.verification === 'verified' || e.evidence_kind === 'formal' && e.verification === 'verified' ||
    e.evidence_kind === 'research-note' && e.verification === 'not-formal', 'formal evidence label mismatch');
  need(ratchet === Object.hasOwn(e, 'ratchet'), 'ratchet evidence mismatch');
  if (ratchet) {
    const r = e.ratchet;
    need(exact(r, RATCHET_KEYS) && id(r.id) && text(r.checker, 64) && /^[a-z][a-z0-9_]{0,31}$/.test(r.metric) && integer(r.metric_value) && hash(r.reference_hash), 'invalid ratchet claim');
    // Without a loaded policy (a bare track page) the pinned ledger address and policy hash bind the target.
    const enrolled = problem.policy?.ratchets;
    if (Array.isArray(enrolled)) need(enrolled.some(t => t.id === r.id && t.checker === r.checker && t.metric === r.metric && t.reference_hash === r.reference_hash), 'ratchet target is not enrolled');
  }
  const card = record.prior_card;
  need(card === undefined ? record.status !== 'credited' : record.status === 'credited' && exact(card, ratchet ? [...CARD_KEYS, 'ratchet'] : CARD_KEYS) &&
    card.id === e.id && card.statement_hash === e.statement_hash && card.artifact_hash === e.artifact_hash && card.evidence_kind === e.evidence_kind &&
    (!ratchet || same(card.ratchet, e.ratchet)) && text(card.claim, COMPACT_EXCERPT) && text(card.formal_statement, COMPACT_EXCERPT) &&
    (e.evidence_kind !== 'research-note' || card.formal_statement === ''), 'invalid prior card');
  need(record.verdict === null || object(record.verdict) && text(record.verdict.reason_excerpt, COMPACT_EXCERPT) && hash(record.verdict.reason_hash), 'invalid verdict');
}

export function validateSnapshotRecord(record, impact, contributionId, problem, inheritance) {
  const e = record?.evidence, d = problem.deployment;
  validateOpenRecordOrigin(record, contributionId, problem, inheritance);
  need(['submitted', 'provisional', 'challenged', 'approved', 'credited', 'rejected', 'expired'].includes(record.status) && integer(record.credited_points) && hash(record.digest), 'invalid native record');
  need(['head', 'base', 'protocol_commit', 'worker_commit'].every(key => commit(e[key])) && e.protocol_commit === e.worker_commit, 'invalid original record source pins');
  need(address(e.wallet) && integer(e.pr) && Number.isSafeInteger(Number(e.pr)) && Number(e.pr) > 0, 'invalid contributor reference');
  if (d.protocolVersion === 6) validateCompactDisplay(record, e, problem);
  else {
    need(text(e.claim, 4000) && text(e.context, 12000) && text(e.research_direction, 160) && text(e.formal_statement, 32768), 'invalid display evidence');
    need(e.evidence_kind === 'formal' && e.verification === 'verified' || e.evidence_kind === 'research-note' && e.verification === 'not-formal' && e.formal_statement === '', 'formal evidence label mismatch');
    need(record.verdict === null || object(record.verdict) && text(record.verdict.reason, 4000), 'invalid verdict');
  }
  need(Array.isArray(e.dependencies) && e.dependencies.length <= 8 && e.dependencies.every(id) && new Set(e.dependencies).size === e.dependencies.length, 'invalid dependencies');
  need(Array.isArray(e.verified_dependencies) && e.verified_dependencies.length <= 8 && e.verified_dependencies.every(use => object(use) && e.dependencies.includes(use.id) && use.proof_body_use === true && hash(use.artifact_hash)), 'invalid direct proof use');
  for (const key of ['award_budget', 'initial_paid', 'impact_reserve', 'reserve_returned', 'prior_art_paid']) if (record[key] !== undefined) need(integer(record[key]), 'invalid record points');
  need((record.prior_art_subject === undefined) === (record.prior_art_paid === undefined) && (record.prior_art_subject === undefined || typeof record.prior_art_subject === 'string' && /^github:[1-9][0-9]*$/.test(record.prior_art_subject) && record.status === 'credited' && d.protocolVersion === 6), 'prior-art holdback fields must appear together on a credited ResearchV6 record');
  const hasMilestoneId = record.milestone_id !== undefined, hasMilestoneBonus = record.milestone_bonus !== undefined;
  need(hasMilestoneId === hasMilestoneBonus, 'milestone record fields must appear together');
  if (hasMilestoneId) {
    need(d.protocolVersion === 6 && record.status === 'credited' && e.evidence_kind === 'formal' &&
      typeof record.milestone_id === 'string' && /^[a-z][a-z0-9_-]{0,63}$/.test(record.milestone_id) &&
      integer(record.milestone_bonus) && BigInt(record.milestone_bonus) >= BigInt(MILESTONE_BONUS_MIN) &&
      BigInt(record.milestone_bonus) <= BigInt(MILESTONE_BONUS_MAX), 'invalid milestone award');
  }
  need(object(impact) && impact.downstream === contributionId && ['not-requested', 'provisional', 'challenged', 'settled'].includes(impact.status), 'impact scope mismatch');
  if (impact.status !== 'not-requested') {
    const validAllocationReason = allocation => text(allocation.reason, 4000) ||
      (d.protocolVersion === 6 && text(allocation.reason_excerpt, COMPACT_EXCERPT) && hash(allocation.reason_hash));
    need(Array.isArray(impact.allocations) && impact.allocations.length <= (d.protocolVersion === 6 ? 24 : 8) &&
      impact.allocations.every(allocation => object(allocation) && id(allocation.id) && integer(allocation.points) && validAllocationReason(allocation)), 'invalid impact allocations');
    need(text(impact.reason, 4000) || (d.protocolVersion === 6 && text(impact.reason_excerpt, COMPACT_EXCERPT) && hash(impact.reason_hash)), 'invalid impact reason');
    for (const key of ['budget', 'paid_points', 'returned_points']) if (impact[key] !== undefined) need(integer(impact[key]), 'invalid impact points');
  }
  return record;
}

export function validateOpenSnapshot(snapshot, problem, {now = Date.now()} = {}) {
  need(object(snapshot) && new TextEncoder().encode(JSON.stringify(snapshot)).length <= SNAPSHOT_BYTE_LIMIT, 'snapshot exceeds size limit');
  need(snapshot.version === 1 && snapshot.readMode === 'latest-final' && snapshot.atomic === false && same(snapshot.identity, openSnapshotIdentity(problem)), 'deployment or source pin mismatch');
  const started = Date.parse(snapshot.startedAt), completed = Date.parse(snapshot.completedAt);
  need(Number.isFinite(started) && completed >= started && completed - started <= 300000 && completed <= now + 60000, 'invalid capture interval');
  validateSnapshotConfig(snapshot.config, problem);
  validatePoints(snapshot.points, problem);
  need(integer(snapshot.count) && Number.isSafeInteger(Number(snapshot.count)), 'invalid contribution count');
  const count = Number(snapshot.count), size = Math.min(SNAPSHOT_RECORD_LIMIT, count), offset = count - size;
  need(snapshot.offset === offset && Array.isArray(snapshot.records) && snapshot.records.length === size && Array.isArray(snapshot.impacts) && snapshot.impacts.length === size, 'bounded newest page required');
  const ids = snapshot.records.map(record => record?.evidence?.id);
  need(ids.every(id) && new Set(ids).size === size, 'duplicate or invalid record IDs');
  need(snapshot.inheritances === undefined || Array.isArray(snapshot.inheritances) && snapshot.inheritances.length === size, 'invalid inherited record page');
  for (let i = 0; i < size; i++) validateSnapshotRecord(snapshot.records[i], snapshot.impacts[i], ids[i], problem, snapshot.inheritances?.[i]);
  const calls = [['get_config', []], ['count_contributions', []], ['get_points', [problem.deployment.verifier]]];
  if (size) calls.push(['list_contributions', [offset, size]]);
  for (let i = 0; i < size; i++) {
    calls.push(['get', [ids[i]]], ['get_impact', [ids[i]]]);
    if (!sameAddress(snapshot.records[i].evidence.contract, problem.deployment.contract)) calls.push(['get_inheritance', [ids[i]]]);
  }
  need(Array.isArray(snapshot.reads) && snapshot.reads.length === calls.length && calls.length <= SNAPSHOT_READ_LIMIT, 'read budget mismatch');
  let previous = started;
  snapshot.reads.forEach((read, index) => {
    const at = Date.parse(read.at);
    need(same(read.call, calls[index]) && at >= previous && at <= completed, 'invalid read provenance');
    previous = at;
  });
  return snapshot;
}

export async function collectOpenSnapshot({problem, read, now = () => new Date().toISOString()}) {
  const startedAt = now(), reads = [];
  const view = async (method, args = []) => {
    need(reads.length < SNAPSHOT_READ_LIMIT, 'read budget exceeded');
    const value = normalizeOpenRead(await read(method, args));
    const at = now();
    need(Date.parse(at) - Date.parse(startedAt) <= 300000, 'capture interval exceeded');
    reads.push({call: [method, args], at});
    return value;
  };
  const config = validateSnapshotConfig(await view('get_config'), problem);
  const count = await view('count_contributions');
  need(integer(count) && Number.isSafeInteger(Number(count)), 'invalid contribution count');
  const points = await view('get_points', [problem.deployment.verifier]);
  validatePoints(points, problem);
  const size = Math.min(SNAPSHOT_RECORD_LIMIT, Number(count)), offset = Number(count) - size;
  let ids = [];
  if (size) {
    const page = await view('list_contributions', [offset, size]);
    need(object(page) && Number(page.total) === Number(count) && page.next_offset === null && Array.isArray(page.items) && page.items.length === size && page.items.every(id) && new Set(page.items).size === size, 'ledger page changed or is malformed');
    ids = page.items;
  }
  const records = [], impacts = [], inheritances = [];
  for (const contributionId of ids) {
    const record = await view('get', [contributionId]), impact = await view('get_impact', [contributionId]);
    const inheritance = await readOpenRecordInheritance(record, contributionId, problem, id => view('get_inheritance', [id]));
    validateSnapshotRecord(record, impact, contributionId, problem, inheritance);
    records.push(record); impacts.push(impact); inheritances.push(inheritance);
  }
  return validateOpenSnapshot({version: 1, identity: openSnapshotIdentity(problem), readMode: 'latest-final', atomic: false,
    startedAt, completedAt: now(), reads, config, count: String(count), points, offset, records, impacts,
    ...(inheritances.some(item => item.inherited) ? {inheritances} : {})}, problem);
}

export function openSnapshotLabel(snapshot,{refreshing=false}={}) {
  return `Published snapshot from ${snapshot.completedAt}; ${refreshing?'live refresh in progress':'live unavailable'}. Finalized views collected ${snapshot.startedAt}–${snapshot.completedAt}, not an atomic snapshot. Showing ${snapshot.records.length} newest contributions. This read-only copy cannot authorize merges or points.`;
}

export async function chooseOpenLedgerView({loadLive, loadPublished, current = null}) {
  try { return {mode: 'live', snapshot: await loadLive(), changed: true}; }
  catch (error) {
    // Do not replace a newer successful live view with an older published copy.
    if (current?.mode === 'live') return {...current, changed: false, unavailable: true, error};
    try { return {mode: 'published', snapshot: await loadPublished(), changed: true, unavailable: true, error}; }
    catch (snapshotError) { return current ? {...current, changed: false, unavailable: true, error, snapshotError} : {mode: 'unavailable', changed: false, error, snapshotError}; }
  }
}
