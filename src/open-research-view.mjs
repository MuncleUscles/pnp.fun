// Presentation only: callers must first authenticate records, impacts and their
// deployment with open-snapshot.mjs. Nothing here authorizes a merge or award.
const need = (condition, message) => { if (!condition) throw Error('Research view: ' + message); };
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const validId = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,99}$/.test(value);
const amount = (value, name) => {
  need(typeof value === 'bigint' && value >= 0n || typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ||
    typeof value === 'string' && /^(0|[1-9][0-9]*)$/.test(value) && value.length <= 78, 'invalid integer: ' + name);
  return BigInt(value);
};
const wallet = value => {
  need(typeof value === 'string' && /^0x[a-fA-F0-9]{40}$/.test(value) && !/^0x0{40}$/i.test(value), 'invalid recipient wallet');
  return value.toLowerCase();
};
// The native attestation supplies the stable account ID. A login lookup is
// display metadata only and must never determine attribution or grouping.
const githubAuthorId = value => {
  if (typeof value === 'number') return Number.isSafeInteger(value) && value > 0 ? String(value) : null;
  if (typeof value === 'bigint') return value > 0n && String(value).length <= 78 ? String(value) : null;
  return typeof value === 'string' && value.length <= 78 && /^[1-9][0-9]*$/.test(value) ? value : null;
};
// Strings remain plain text, including any angle brackets; consumers must use
// textContent, never innerHTML. Only selected context fields enter this model.
const plain = (value, maximum = 4000) => typeof value === 'string' ? value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim().slice(0, maximum) : '';
// ResearchV6 records carry no claim text; a credited one has its prior_card excerpts.
const displayText = (record, key) => typeof record.evidence[key] === 'string' ? record.evidence[key] : record.prior_card?.[key];
const ratchetTitle = ({id, metric, metric_value: value}) => `${id}: ${metric} ${/^[0-9]+$/.test(String(value)) ? BigInt(value).toLocaleString('en-US') : ''}`.trim();
const contextOf = record => {
  let context = {};
  try { const parsed = JSON.parse(record.evidence.context); if (object(parsed)) context = parsed; } catch {}
  const ratchet = object(record.evidence.ratchet) ? plain(ratchetTitle(record.evidence.ratchet), 160) : '';
  return {title: plain(context.title, 160) || ratchet || plain(displayText(record, 'claim'), 160) || record.evidence.id,
    novelty: plain(context.novelty), attribution: plain(context.attribution), limitations: plain(context.limitations)};
};
// Mirrors the contract's REUSABLE_KINDS: formal and ratchet results carry an attribution reserve.
const reusable = e => (e.evidence_kind === 'formal' || e.evidence_kind === 'ratchet') && e.verification === 'verified';
const evidenceLabels = {formal: 'Lean-checked statement', ratchet: 'Checker-verified ratchet rung', 'research-note': 'Research note · not formally verified'};
const states = {
  submitted: 'Awaiting an agreed verdict', provisional: 'Decision in challenge window', challenged: 'Under challenge',
  approved: 'Approved · merge pending', credited: 'Accepted · credited', rejected: 'Rejected', expired: 'Closed without credit',
};
const totalFields = {
  authorPoints: 'total_initial_points', impactPoints: 'total_impact_points', earnedPoints: 'total_awarded',
  returnedPoints: 'total_returned_points', notePoints: 'total_note_points', awardBudgets: 'total_award_budgets', reservedPoints: 'total_reserved_points',
};
const zeroTotals = () => Object.fromEntries(Object.keys(totalFields).map(key => [key, 0n]));
const strings = value => Object.fromEntries(Object.entries(value).map(([key, item]) => [key, typeof item === 'bigint' ? String(item) : item]));

/**
 * Build a read-only, JSON-safe view from already validated native reads.
 * records/impacts cover the same unique IDs; count is the whole registry size;
 * points is get_points(...), whose total_* fields are global, not that wallet's.
 * Decimal amount strings use BigInt arithmetic internally. graph edges point
 * from a contribution to its prerequisite; kind is verified or reference.
 * leaderboard[].rank is null unless coverage.ranked is true (full registry,
 * complete dependencies, reconciled totals). Partial totals never imply rank.
 * contributorLeaderboard groups original attested GitHub author IDs, retaining
 * wallets as payment references. Missing IDs get separate contribution:<id>
 * fallback rows and suppress contributor ranks via coverage.contributorRanked.
 */
export function buildResearchView({records, impacts, count, points}) {
  need(Array.isArray(records) && Array.isArray(impacts) && records.length === impacts.length, 'matching record and impact pages required');
  const total = amount(count, 'registered count'), complete = BigInt(records.length) === total;
  need(BigInt(records.length) <= total, 'more records than registered contributions');
  need(object(points), 'global point totals required');
  const global = Object.fromEntries(Object.entries(totalFields).map(([key, field]) => [key, amount(points[field], field)]));
  need(global.authorPoints + global.impactPoints === global.earnedPoints && global.earnedPoints + global.reservedPoints === global.awardBudgets &&
    global.returnedPoints <= global.authorPoints && global.notePoints <= global.authorPoints, 'inconsistent global point totals');
  const byId = new Map(), impactById = new Map(), accounts = new Map(), contributors = new Map(), authors = new Map(), missingAuthorIds = [],
    unresolved = new Set(), nodes = new Map(), edges = [], contributions = [], computed = {...zeroTotals(), heldPoints: 0n};
  const account = address => {
    const key = wallet(address);
    if (!accounts.has(key)) accounts.set(key, {wallet: key, authorPoints: 0n, impactPoints: 0n, earnedPoints: 0n, returnedPoints: 0n,
      notePoints: 0n, acceptedContributions: 0, formalContributions: 0, contributionIds: [], rank: null});
    return accounts.get(key);
  };
  const contributor = record => {
    const id = authors.get(record.evidence.id), key = id === null ? 'contribution:' + record.evidence.id : 'github:' + id;
    if (!contributors.has(key)) contributors.set(key, {contributorKey: key, githubAuthorId: id, wallets: new Set(),
      authorPoints: 0n, impactPoints: 0n, earnedPoints: 0n, returnedPoints: 0n, notePoints: 0n,
      acceptedContributions: 0, formalContributions: 0, contributionIds: [], rank: null});
    const row = contributors.get(key); row.wallets.add(wallet(record.evidence.wallet)); return row;
  };
  for (const record of records) {
    const e = record?.evidence;
    need(object(record) && object(e) && validId(e.id) && Object.hasOwn(states, record.status), 'invalid contribution');
    need(!byId.has(e.id), 'duplicate contribution ID');
    wallet(e.wallet); byId.set(e.id, record);
    const author = githubAuthorId(e.github_author_id); authors.set(e.id, author);
    if (author === null) missingAuthorIds.push(e.id);
    nodes.set(e.id, {id: e.id, title: contextOf(record).title, status: record.status, wallet: wallet(e.wallet), loaded: true,
      eligibleDependency: record.status === 'credited' && reusable(e)});
  }
  for (const impact of impacts) {
    need(object(impact) && byId.has(impact.downstream) && !impactById.has(impact.downstream) &&
      ['not-requested', 'provisional', 'challenged', 'settled'].includes(impact.status), 'duplicate or mismatched impact record');
    impactById.set(impact.downstream, impact);
  }
  for (const record of records) {
    const e = record.evidence, impact = impactById.get(e.id), owner = account(e.wallet), author = contributor(record), context = contextOf(record);
    const credited = record.status === 'credited', formal = e.evidence_kind === 'formal', reuse = reusable(e), note = e.evidence_kind === 'research-note';
    need(reuse || note && e.verification === 'not-formal', 'invalid evidence label');
    need(Array.isArray(e.dependencies) && e.dependencies.every(validId) && new Set(e.dependencies).size === e.dependencies.length &&
      !e.dependencies.includes(e.id) && Array.isArray(e.verified_dependencies), 'invalid dependency references');
    const verified = new Map();
    for (const use of e.verified_dependencies) {
      need(object(use) && e.dependencies.includes(use.id) && !verified.has(use.id) && use.proof_body_use === true && reuse, 'invalid verified dependency');
      verified.set(use.id, use);
    }
    const dependencyEdges = new Map();
    for (const id of e.dependencies) {
      const prior = byId.get(id), use = verified.get(id);
      if (prior) {
        need(prior.status === 'credited', 'dependency is not credited');
        if (use) need(reusable(prior.evidence) &&
          use.artifact_hash === prior.evidence.artifact_hash, 'verified dependency artifact mismatch');
      } else {
        unresolved.add(id);
        if (!nodes.has(id)) nodes.set(id, {id, title: id, status: 'unloaded', wallet: null, loaded: false, eligibleDependency: false});
      }
      const edge = {source: e.id, target: id, kind: use ? 'verified' : 'reference', loaded: Boolean(prior),
        recipientWallet: prior ? wallet(prior.evidence.wallet) : null, settledPoints: '0', proposedPoints: '0'};
      dependencyEdges.set(id, edge); edges.push(edge);
    }
    if (Array.isArray(e.verified_trunk_dependencies)) {
      for (const use of e.verified_trunk_dependencies) {
        need(object(use) && validId(use.id) && use.id !== e.id && !verified.has(use.id) && use.proof_body_use === true && reuse, 'invalid verified trunk dependency');
        verified.set(use.id, use);
        if (!dependencyEdges.has(use.id)) {
          const prior = byId.get(use.id);
          if (!prior) {
            unresolved.add(use.id);
            if (!nodes.has(use.id)) nodes.set(use.id, {id: use.id, title: use.id, status: 'unloaded', wallet: null, loaded: false, eligibleDependency: false});
          }
          const edge = {source: e.id, target: use.id, kind: 'verified', loaded: Boolean(prior),
            recipientWallet: prior ? wallet(prior.evidence.wallet) : null, settledPoints: '0', proposedPoints: '0'};
          dependencyEdges.set(use.id, edge); edges.push(edge);
        }
      }
    }
    const authorPoints = amount(record.credited_points, 'author points');
    need(credited || authorPoints === 0n, 'uncredited contribution has points');
    let budget = 0n, reserve = 0n, returned = 0n, outstanding = 0n, settledImpact = 0n, held = 0n, heldSubject = null;
    if (credited) {
      budget = amount(record.award_budget, 'award budget'); reserve = amount(record.impact_reserve, 'impact reserve');
      returned = amount(record.reserve_returned, 'returned reserve');
      const initial = amount(record.initial_paid, 'initial payment');
      held = record.prior_art_paid === undefined ? 0n : amount(record.prior_art_paid, 'prior-art holdback');
      // A holdback is initial issuance to the upstream author's GitHub subject, never to this contributor.
      const subject = record.prior_art_subject === undefined ? null : githubAuthorId(String(record.prior_art_subject).replace(/^github:/, ''));
      need(held === 0n || typeof record.prior_art_subject === 'string' && /^github:[1-9][0-9]*$/.test(record.prior_art_subject) && subject !== null && record.milestone_id !== undefined,
        'prior-art holdback without a valid upstream subject');
      need(record.prior_art_subject === undefined || subject !== null, 'invalid prior-art subject');
      heldSubject = held > 0n ? subject : null;
      need(typeof record.reserve_settled === 'boolean' && initial + reserve + held === budget && initial + returned === authorPoints && returned <= reserve,
        'contribution budget mismatch');
      need(reuse || reserve === 0n, 'research note cannot have an attribution reserve');
      need(record.reserve_settled || returned === 0n, 'unsettled reserve was returned');
      outstanding = record.reserve_settled ? 0n : reserve;
      for (const row of [owner, author]) {
        row.acceptedContributions++; if (formal) row.formalContributions++;
        row.authorPoints += authorPoints; row.returnedPoints += returned;
        if (note) row.notePoints += authorPoints;
      }
      computed.authorPoints += authorPoints + held; computed.returnedPoints += returned;
      if (held > 0n) {
        // Counted once in the global initial issuance; credited to the upstream GitHub account's row, whose wallet (if bound) is not in these reads.
        computed.heldPoints += held;
        const key = 'github:' + heldSubject;
        if (!contributors.has(key)) contributors.set(key, {contributorKey: key, githubAuthorId: heldSubject, wallets: new Set(),
          authorPoints: 0n, impactPoints: 0n, earnedPoints: 0n, returnedPoints: 0n, notePoints: 0n,
          acceptedContributions: 0, formalContributions: 0, contributionIds: [], rank: null, heldPoints: 0n});
        const upstream = contributors.get(key); upstream.authorPoints += held; upstream.heldPoints = (upstream.heldPoints ?? 0n) + held;
      }
      computed.notePoints += note ? authorPoints : 0n; computed.awardBudgets += budget; computed.reservedPoints += outstanding;
    }
    owner.contributionIds.push(e.id); author.contributionIds.push(e.id);
    if (impact.status !== 'not-requested') {
      need(credited && impact.source_digest === record.digest && amount(impact.budget, 'impact budget') === reserve &&
        Array.isArray(impact.allocations), 'impact source or budget mismatch');
      const seen = new Set(); let allocated = 0n;
      for (const allocation of impact.allocations) {
        need(object(allocation) && verified.has(allocation.id) && !seen.has(allocation.id), 'duplicate or ineligible impact recipient');
        seen.add(allocation.id);
        const allocationPoints = amount(allocation.points, 'allocation points'), edge = dependencyEdges.get(allocation.id);
        allocated += allocationPoints;
        if (impact.status === 'settled') {
          edge.settledPoints = String(allocationPoints);
          if (edge.recipientWallet) {
            account(edge.recipientWallet).impactPoints += allocationPoints;
            // A wallet can serve several GitHub accounts. Attribute reuse to
            // the original upstream submission, never a wallet→account lookup.
            contributor(byId.get(allocation.id)).impactPoints += allocationPoints;
          }
        } else edge.proposedPoints = String(allocationPoints);
      }
      need(allocated <= reserve, 'impact allocations exceed reserve');
      const paid = amount(impact.paid_points, 'paid impact'), impactReturned = amount(impact.returned_points, 'impact returned reserve');
      if (impact.status === 'settled') {
        need(record.reserve_settled && paid === allocated && impactReturned === returned && paid + returned === reserve, 'settled impact accounting mismatch');
        settledImpact = paid; computed.impactPoints += paid;
      } else need(!record.reserve_settled && paid === 0n && impactReturned === 0n, 'unsettled impact has paid points');
    } else {
      need(!impact.allocations?.length, 'unrequested impact has allocations');
      need(!credited || reserve === 0n || !record.reserve_settled, 'settled reserve is missing its impact record');
    }
    contributions.push({id: e.id, title: context.title, context, status: record.status, stateLabel: states[record.status],
      evidenceKind: e.evidence_kind, evidenceLabel: evidenceLabels[e.evidence_kind],
      wallet: wallet(e.wallet), githubAuthorId: authors.get(e.id), pr: String(e.pr), head: e.head, claim: plain(displayText(record, 'claim')),
      formalStatement: plain(displayText(record, 'formal_statement')), researchDirection: plain(e.research_direction, 160),
      ...(object(e.ratchet) ? {ratchet: {id: e.ratchet.id, metric: e.ratchet.metric, metricValue: String(e.ratchet.metric_value), checker: e.ratchet.checker}} : {}),
      ...(typeof record.milestone_id === 'string' && record.milestone_bonus !== undefined
        ? {milestoneId: record.milestone_id, milestoneBonus: String(amount(record.milestone_bonus, 'milestone bonus'))} : {}),
      reason: plain(record.status === 'expired' ? record.expiration_reason :
        record.verdict?.reason ?? record.verdict?.settlement_reason ?? record.verdict?.reason_excerpt) ||
        (record.status === 'expired' ? 'Closed without a merit verdict or points.' : 'No agreed merit verdict is recorded yet.'),
      authorPoints: String(authorPoints), awardBudget: credited ? String(budget) : null, ...(held > 0n ? {priorArtHeldPoints: String(held), priorArtSubject: record.prior_art_subject} : {}), returnedPoints: String(returned),
      reservePoints: String(outstanding), settledImpactPoints: String(settledImpact), dependencyIds: [...e.dependencies]});
  }
  need(!complete || unresolved.size === 0, 'complete registry is missing a dependency wallet');
  computed.earnedPoints = computed.authorPoints + computed.impactPoints;
  const mismatches = Object.keys(totalFields).filter(key => computed[key] !== global[key]);
  const reconciled = complete && unresolved.size === 0 && mismatches.length === 0, ranked = reconciled;
  const leaderboard = [...accounts.values()];
  for (const row of leaderboard) row.earnedPoints = row.authorPoints + row.impactPoints;
  leaderboard.sort((left, right) => ranked && left.earnedPoints !== right.earnedPoints ? (left.earnedPoints > right.earnedPoints ? -1 : 1) : left.wallet.localeCompare(right.wallet));
  let previous, rank = 0;
  leaderboard.forEach((row, index) => {
    if (ranked && row.earnedPoints > 0n) { if (row.earnedPoints !== previous) rank = index + 1; row.rank = rank; previous = row.earnedPoints; }
  });
  const contributorRanked = ranked && missingAuthorIds.length === 0, contributorLeaderboard = [...contributors.values()];
  for (const row of contributorLeaderboard) row.earnedPoints = row.authorPoints + row.impactPoints;
  contributorLeaderboard.sort((left, right) => contributorRanked && left.earnedPoints !== right.earnedPoints ?
    (left.earnedPoints > right.earnedPoints ? -1 : 1) : left.contributorKey.localeCompare(right.contributorKey));
  previous = undefined; rank = 0;
  contributorLeaderboard.forEach((row, index) => {
    if (contributorRanked && row.earnedPoints > 0n) { if (row.earnedPoints !== previous) rank = index + 1; row.rank = rank; previous = row.earnedPoints; }
  });
  return {contributions, graph: {nodes: [...nodes.values()], edges}, leaderboard: leaderboard.map(strings),
    contributorLeaderboard: contributorLeaderboard.map(row => strings({...row, wallets: [...row.wallets].sort()})),
    coverage: {loaded: records.length, total: String(total), complete, reconciled, ranked,
      status: ranked ? 'ranked' : complete ? 'unreconciled' : 'partial', missingDependencies: [...unresolved], mismatches,
      contributorRanked, missingAuthorIds,
      contributorStatus: !complete ? 'partial' : !reconciled ? 'unreconciled' : missingAuthorIds.length ? 'unidentified' : 'ranked',
      contributorLabel: !complete ? `Partial ledger: ${records.length} of ${total} contributions loaded. Contributor totals are incomplete; no rankings.` :
        !reconciled ? 'Point totals do not reconcile; contributor rankings are unavailable.' : missingAuthorIds.length ?
          'Some contributions lack a valid attested GitHub account ID; contributor rankings are unavailable.' :
          'Complete ledger; earned points grouped by attested GitHub account and reconciled.',
      computed: strings(computed), global: strings(global),
      label: ranked ? 'Complete ledger; earned points reconciled.' : complete ? 'Point totals do not reconcile; rankings are unavailable.' :
        `Partial ledger: ${records.length} of ${total} contributions loaded. Earned totals are incomplete; no rankings.`}};
}
