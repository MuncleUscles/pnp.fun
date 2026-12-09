// Deterministic statement_hash milestones (Policy v7/v8 on ResearchV6) and convex merit curve.
// Pure module (no node:* imports) so both Node tools and browser snapshot validators can share it.
const need = (ok, msg) => { if (!ok) throw Error('Open policy v7: ' + msg); };
const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const exact = (v, keys) => object(v) && Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v, k));

export const MERIT_BAND_CURVE = Object.freeze({3: 150, 4: 225, 5: 325, 6: 475, 7: 650, 8: 900, 9: 1200});
export const MILESTONE_LIMIT = 64;
export const MILESTONE_BONUS_MIN = 100;
export const MILESTONE_BONUS_MAX = 10000;
export const MILESTONE_RESERVE_BPS_MAX = 8000;
export const MILESTONE_CONFIG_FIELDS = Object.freeze(['id', 'title', 'statement_hash', 'bonus_points', 'reserve_bps']);

const SLUG = /^[a-z][a-z0-9_-]{0,63}$/;
const HASH = /^[a-f0-9]{64}$/;
const COMMIT = /^[a-f0-9]{40}$/;
const RECORD_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,99}$/;

function milestoneInt(value, {allowString = false} = {}) {
  if (typeof value === 'number' && Number.isSafeInteger(value)) return value;
  if (allowString && typeof value === 'bigint' && value >= 0n && value <= BigInt(Number.MAX_SAFE_INTEGER)) return Number(value);
  if (allowString && typeof value === 'string' && /^(0|[1-9][0-9]*)$/.test(value)) {
    const n = Number(value);
    if (Number.isSafeInteger(n)) return n;
  }
  return null;
}

const canonicalMilestone = m => JSON.stringify([m.id, m.title, m.statement_hash, m.bonus_points, m.reserve_bps]);

/** Exact mirror of ResearchV6._checked_milestones for one entry (optional live claim state normalized). */
export function validateMilestoneConfig(item, {allowString = false, allowClaimState = false} = {}) {
  need(object(item), 'milestone object required');
  if (allowClaimState) {
    const allowed = new Set([...MILESTONE_CONFIG_FIELDS, 'claimed_by', 'merge_commit', 'claimed', 'retired', 'retired_reason']);
    const keys = Object.keys(item);
    need(MILESTONE_CONFIG_FIELDS.every(k => Object.hasOwn(item, k)) && keys.every(k => allowed.has(k)), 'exact milestone fields required');
    const hasClaimedBy = item.claimed_by !== undefined && item.claimed_by !== null;
    const hasMergeCommit = item.merge_commit !== undefined && item.merge_commit !== null;
    need(hasClaimedBy === hasMergeCommit, 'milestone claimed_by and merge_commit must appear together');
    if (hasClaimedBy) {
      need(typeof item.claimed_by === 'string' && RECORD_ID.test(item.claimed_by), 'valid milestone claimed_by contribution id required');
      need(typeof item.merge_commit === 'string' && COMMIT.test(item.merge_commit) && item.merge_commit !== '0'.repeat(40), 'valid milestone merge_commit required');
    }
    if (Object.hasOwn(item, 'claimed')) need(item.claimed === hasClaimedBy, 'milestone claimed flag disagrees with claimed_by');
    if (Object.hasOwn(item, 'retired') && item.retired !== undefined && item.retired !== null) {
      need(typeof item.retired === 'boolean', 'milestone retired flag must be boolean');
    }
    const hasRetired = item.retired === true;
    const hasRetiredReason = item.retired_reason !== undefined && item.retired_reason !== null;
    need(hasRetired === hasRetiredReason, 'milestone retired and retired_reason must appear together');
    if (hasRetired) {
      need(!hasClaimedBy, 'milestone cannot be both claimed and retired');
      need(typeof item.retired_reason === 'string' && item.retired_reason.length >= 20 && item.retired_reason.length <= 2000, 'valid milestone retired_reason required');
    }
  } else {
    need(exact(item, MILESTONE_CONFIG_FIELDS), 'exact milestone fields required');
  }
  need(typeof item.id === 'string' && SLUG.test(item.id), 'milestone slug required');
  need(typeof item.title === 'string' && item.title.trim().length >= 8 && item.title.length <= 200, 'bounded milestone title required (8..200 chars)');
  need(typeof item.statement_hash === 'string' && HASH.test(item.statement_hash), 'milestone statement_hash sha256 digest required');
  const bonus = milestoneInt(item.bonus_points, {allowString});
  const reserveBps = milestoneInt(item.reserve_bps, {allowString});
  need(bonus !== null && bonus >= MILESTONE_BONUS_MIN && bonus <= MILESTONE_BONUS_MAX, 'milestone bonus_points must be an integer in 100..10000');
  need(reserveBps !== null && reserveBps >= 0 && reserveBps <= MILESTONE_RESERVE_BPS_MAX, 'milestone reserve_bps must be an integer in 0..8000');
  return {id: item.id, title: item.title, statement_hash: item.statement_hash, bonus_points: bonus, reserve_bps: reserveBps};
}

export function validateMilestones(list, options = {}) {
  need(Array.isArray(list) && list.length <= MILESTONE_LIMIT, 'bounded milestone list required');
  const seenIds = new Set(), seenHashes = new Set();
  return list.map(item => {
    const cfg = validateMilestoneConfig(item, options);
    need(!seenIds.has(cfg.id), 'unique milestone slug required');
    need(!seenHashes.has(cfg.statement_hash), 'unique milestone statement_hash required');
    seenIds.add(cfg.id);
    seenHashes.add(cfg.statement_hash);
    return cfg;
  });
}

export function policyMilestones(policy) {
  return (policy?.version === 7 || policy?.version === 8) && Array.isArray(policy.milestones) ? policy.milestones : [];
}

export function validatePolicyMilestones(policy) {
  if (!Object.hasOwn(policy, 'milestones')) return [];
  need(policy?.version === 7 || policy?.version === 8, 'milestones require Policy v7 or v8');
  return validateMilestones(policy.milestones);
}

/** The live milestones must be an exact, unchanged, same-order prefix of the problem's list (ignoring live claim state). Returns the appended tail. */
export function milestoneAdditions(live, wanted) {
  need(Array.isArray(live) && Array.isArray(wanted), 'milestone lists required');
  const checkedWanted = validateMilestones(wanted);
  need(live.length <= checkedWanted.length, `live ledger enrolls ${live.length} milestones but the problem policy lists only ${checkedWanted.length}`);
  live.forEach((item, index) => {
    const actual = validateMilestoneConfig(item, {allowString: true, allowClaimState: true});
    need(canonicalMilestone(actual) === canonicalMilestone(checkedWanted[index]),
      `live milestone ${index} (${actual.id}) differs from the problem policy entry ${index} (${checkedWanted[index]?.id}); enrolled milestones are append-only`);
  });
  return checkedWanted.slice(live.length);
}
