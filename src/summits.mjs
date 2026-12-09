import {
  MILESTONE_BONUS_MAX,
  MILESTONE_BONUS_MIN,
  MILESTONE_LIMIT,
  MILESTONE_RESERVE_BPS_MAX,
} from './open-policy-v7.mjs';

export const SUMMIT_MAX_TOTAL_BONUS = 12000;
export const SUMMIT_TARGET_RUNG_TOTAL = 6000;
export const SUMMIT_TARGET_HEADLINE_BONUS = 6000;
export const REQUIRED_SUMMIT_IDS = Object.freeze(['S1', 'S2', 'S3', 'S4', 'T1', 'T2', 'T5']);
export const DISALLOWED_SUMMIT_IDS = Object.freeze(['T3', 'T4']);
export const RUNG_STATES = new Set(['done', 'enrolled', 'planned']);
export const SUMMIT_TEXT_HYGIENE_RE = /royalt|payout|management fee|Wave|Season|co-sponsor|used by|adopted|partner|\b(?:token|price|GEN|prize|bounty|USD)\b|\$\d/i;

const SLUG = /^[a-z][a-z0-9_-]{0,63}$/;
const need = (ok, msg) => {
  if (!ok) throw Error('Summit parity: ' + msg);
};
const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);

function validateMilestoneEntry(entry, summitTrack, label, {deployed, policyById}) {
  need(isObj(entry), `${label}: object required`);
  need(typeof entry.id === 'string' && entry.id.trim().length > 0, `${label}: non-empty id required`);
  need(typeof entry.title === 'string' && entry.title.trim().length > 0, `${label}: non-empty title required`);
  need(entry.track === summitTrack, `${label}: track ${entry.track} must equal summit single track ${summitTrack}`);
  need(RUNG_STATES.has(entry.state), `${label}: invalid state ${entry.state}`);
  need(typeof entry.retired === 'boolean', `${label}: retired boolean required`);

  if (!deployed) {
    need(entry.state === 'planned', `${label}: unplanned track ${summitTrack} cannot mark entries ${entry.state}`);
    need(entry.milestoneId === null, `${label}: non-deployed track ${summitTrack} cannot have enrolled milestoneId`);
  }

  const isRatchet = entry.kind === 'ratchet';
  if (entry.milestoneId !== null) {
    need(typeof entry.milestoneId === 'string' && SLUG.test(entry.milestoneId), `${label}: valid milestoneId slug required`);
    need(!isRatchet, `${label}: ratchet entry cannot carry a Lean milestoneId`);
    if (policyById) {
      const policyEntry = policyById.get(entry.milestoneId);
      need(Boolean(policyEntry), `${label}: milestoneId "${entry.milestoneId}" not found on track ${summitTrack}`);
      need(
        policyEntry.bonus_points === entry.bonus_points,
        `${label}: bonus_points ${entry.bonus_points} differs from policy value ${policyEntry.bonus_points}`,
      );
      if (entry.reserve_bps !== undefined && entry.reserve_bps !== null) {
        need(
          policyEntry.reserve_bps === entry.reserve_bps,
          `${label}: reserve_bps ${entry.reserve_bps} differs from policy value ${policyEntry.reserve_bps}`,
        );
      }
    }
  } else if (entry.state === 'enrolled' && !isRatchet) {
    need(false, `${label}: non-ratchet enrolled entry requires a non-null milestoneId`);
  }

  const expectsBonus = entry.milestoneId !== null || (entry.state === 'planned' && !isRatchet);
  if (expectsBonus || (entry.bonus_points !== null && entry.bonus_points !== undefined)) {
    need(
      Number.isSafeInteger(entry.bonus_points) &&
      entry.bonus_points >= MILESTONE_BONUS_MIN &&
      entry.bonus_points <= MILESTONE_BONUS_MAX,
      `${label}: bonus_points must be integer in ${MILESTONE_BONUS_MIN}..${MILESTONE_BONUS_MAX}`,
    );
  }
  if (entry.reserve_bps !== undefined && entry.reserve_bps !== null) {
    need(
      Number.isSafeInteger(entry.reserve_bps) &&
      entry.reserve_bps >= 0 &&
      entry.reserve_bps <= MILESTONE_RESERVE_BPS_MAX,
      `${label}: reserve_bps must be integer in 0..${MILESTONE_RESERVE_BPS_MAX}`,
    );
  }
}

/**
 * Validate the machine-readable summit registry under Option 1 ResearchV6 parity rules.
 * Throws on hard-rule violations; emits soft recommendation warnings without failing.
 */
export function validateSummitRegistry(registry, {
  policyMilestonesByTrack = null,
  ratchetsByTrack = null,
  checkTextHygiene = true,
} = {}) {
  need(isObj(registry) && registry.version === 1, 'version 1 registry object required');
  need(isObj(registry.tracks), 'tracks map required');
  need(Array.isArray(registry.summits), 'summits array required');

  if (checkTextHygiene) {
    const match = SUMMIT_TEXT_HYGIENE_RE.exec(JSON.stringify(registry));
    need(!match, `banned or token/price wording detected: "${match?.[0]}"`);
  }

  if (policyMilestonesByTrack) {
    for (const [trackId, list] of Object.entries(policyMilestonesByTrack)) {
      need(Array.isArray(list) && list.length <= MILESTONE_LIMIT, `track ${trackId} exceeds MILESTONE_LIMIT (${MILESTONE_LIMIT})`);
    }
  }

  const policyMaps = policyMilestonesByTrack
    ? Object.fromEntries(
        Object.entries(policyMilestonesByTrack).map(([trackId, list]) => [
          trackId,
          new Map(list.map(m => [m.id, m])),
        ]),
      )
    : null;

  const seenSummits = new Set();
  const warnings = [];
  const summaries = [];

  for (const summit of registry.summits) {
    need(isObj(summit), 'summit entry object required');
    need(typeof summit.id === 'string' && summit.id.length > 0, 'summit id required');
    need(!DISALLOWED_SUMMIT_IDS.includes(summit.id), `${summit.id} belongs in boundsAndRecords, not summits`);
    need(!seenSummits.has(summit.id), `duplicate summit id ${summit.id}`);
    seenSummits.add(summit.id);

    const trackInfo = registry.tracks[summit.track];
    need(isObj(trackInfo), `${summit.id}: unknown track ${summit.track}`);
    const deployed = trackInfo.deployed === true;
    if (summit.kind === 'theory') {
      need(summit.track === 'pq-theory', `${summit.id}: theory summit must live on pq-theory`);
    }
    if (!deployed) {
      need(summit.status === 'planned', `${summit.id}: non-deployed track ${summit.track} must have status "planned"`);
    }

    need(typeof summit.note === 'string' && summit.note.trim().length >= 20, `${summit.id}: non-empty note field required`);
    need(Array.isArray(summit.rungs) && summit.rungs.length > 0, `${summit.id}: non-empty rungs array required`);
    need(isObj(summit.summitMilestone), `${summit.id}: summitMilestone object required`);

    const policyById = policyMaps ? (policyMaps[summit.track] ?? new Map()) : null;
    const seenRungIds = new Set();
    let nonRetiredRungTotal = 0;
    let enrolledNonRetiredRungTotal = 0;
    let maxNonRetiredRungBonus = 0;
    let hasEnrolledRungs = false;

    for (const rung of summit.rungs) {
      validateMilestoneEntry(rung, summit.track, `${summit.id}/${rung?.id ?? '?'}`, {deployed, policyById});
      need(!seenRungIds.has(rung.id), `${summit.id}: duplicate rung id ${rung.id}`);
      seenRungIds.add(rung.id);

      if (rung.kind === 'ratchet' && ratchetsByTrack && rung.state !== 'planned') {
        const set = ratchetsByTrack[rung.ratchetTrack ?? 'pq-ratchets'] ?? new Set();
        const ids = Array.isArray(rung.ratchetIds) ? rung.ratchetIds : (rung.ratchetId ? [rung.ratchetId] : []);
        need(ids.length > 0, `${summit.id}/${rung.id}: ratchet ids required`);
        for (const rid of ids) need(set.has(rid), `${summit.id}/${rung.id}: unknown ratchet ${rid}`);
      }

      if (!rung.retired && rung.bonus_points !== null && rung.bonus_points !== undefined) {
        nonRetiredRungTotal += rung.bonus_points;
        if (rung.bonus_points > maxNonRetiredRungBonus) maxNonRetiredRungBonus = rung.bonus_points;
        if (rung.milestoneId !== null) {
          hasEnrolledRungs = true;
          enrolledNonRetiredRungTotal += rung.bonus_points;
        }
      }
    }

    const sm = summit.summitMilestone;
    validateMilestoneEntry(sm, summit.track, `${summit.id}/summitMilestone`, {deployed, policyById});
    need(!sm.retired, `${summit.id}: summitMilestone cannot be retired`);
    need(Number.isSafeInteger(sm.bonus_points), `${summit.id}: summitMilestone must carry integer bonus_points`);

    const totalBonus = nonRetiredRungTotal + sm.bonus_points;
    need(
      totalBonus <= SUMMIT_MAX_TOTAL_BONUS,
      `${summit.id}: non-retired bonus sum ${totalBonus} exceeds ${SUMMIT_MAX_TOTAL_BONUS}`,
    );
    need(
      sm.bonus_points > maxNonRetiredRungBonus,
      `${summit.id}: summitMilestone bonus ${sm.bonus_points} must be strictly largest in ladder (max non-retired rung is ${maxNonRetiredRungBonus})`,
    );

    if (hasEnrolledRungs && (enrolledNonRetiredRungTotal > SUMMIT_TARGET_RUNG_TOTAL || nonRetiredRungTotal > SUMMIT_TARGET_RUNG_TOTAL)) {
      warnings.push({
        code: 'rung-total-exceeds-target',
        summitId: summit.id,
        enrolledRungTotal: enrolledNonRetiredRungTotal,
        rungTotal: nonRetiredRungTotal,
        target: SUMMIT_TARGET_RUNG_TOTAL,
        message: `${summit.id} (${summit.track}): non-retired rung bonus sum is ${nonRetiredRungTotal} (enrolled ${enrolledNonRetiredRungTotal}), above the soft ${SUMMIT_TARGET_RUNG_TOTAL} recommendation; total with summit (${sm.bonus_points}) remains ${totalBonus} <= ${SUMMIT_MAX_TOTAL_BONUS}.`,
      });
    }

    summaries.push({
      id: summit.id,
      track: summit.track,
      status: summit.status,
      nonRetiredRungTotal,
      enrolledNonRetiredRungTotal,
      summitBonus: sm.bonus_points,
      totalBonus,
    });
  }

  for (const id of REQUIRED_SUMMIT_IDS) {
    need(seenSummits.has(id), `missing required summit ${id}`);
  }

  need(isObj(registry.boundsAndRecords) && Array.isArray(registry.boundsAndRecords.items), 'boundsAndRecords.items required');
  const boundsIds = new Set(registry.boundsAndRecords.items.map(item => item.id));
  for (const id of DISALLOWED_SUMMIT_IDS) {
    need(boundsIds.has(id), `boundsAndRecords must include ${id}`);
  }
  for (const item of registry.boundsAndRecords.items) {
    need(Array.isArray(item.tracks) && !item.tracks.includes('pq-theory'), `${item.id}: bound/record items belong outside pq-theory`);
    if (policyMaps) {
      for (const ref of item.milestoneIds ?? []) {
        const map = policyMaps[ref.track];
        need(Boolean(map && map.has(ref.milestoneId)), `boundsAndRecords/${item.id}: unknown milestone ${ref.track}:${ref.milestoneId}`);
      }
    }
    if (ratchetsByTrack) {
      for (const ref of item.ratchetTargets ?? []) {
        const set = ratchetsByTrack[ref.track];
        need(Boolean(set && set.has(ref.ratchetId)), `boundsAndRecords/${item.id}: unknown ratchet ${ref.track}:${ref.ratchetId}`);
      }
    }
  }

  if (policyMaps && isObj(registry.unmappedExistingMilestones) && Array.isArray(registry.unmappedExistingMilestones.items)) {
    for (const item of registry.unmappedExistingMilestones.items) {
      const map = policyMaps[item.track];
      need(Boolean(map && map.has(item.milestoneId)), `unmappedExistingMilestones: unknown milestone ${item.track}:${item.milestoneId}`);
    }
  }

  return {valid: true, summaries, warnings};
}
