// Standings for one track or several, worked out the same way wherever it runs. The page uses this
// on what it has read; the build uses it to publish standings.json, which the page draws at once,
// before it has read the full history.
import {initiativeIds, isSeason0Calibration} from './initiative-activity.mjs';
import {trackStandings} from './track-views.mjs';

// One initiative track's Season 1 view. `raw` is the track's newest page of contributions, `merged`
// is that page joined with the saved history, and `archiveLoaded` says whether the history holds
// this track at all.
export function season1Summary(track, raw, merged, archiveLoaded) {
 if (!raw || !initiativeIds.includes(track) || !Array.isArray(raw.rows)) return raw;
 const allRows = (merged ?? raw).rows ?? raw.rows;
 const season1Rows = allRows.filter(row => !isSeason0Calibration(track, row.submittedAt));
 const season0Rows = allRows.filter(row => isSeason0Calibration(track, row.submittedAt));
 const noGap = BigInt(allRows.length) === BigInt(raw.count);
 const tailCrossedSeason0 = raw.rows.some(row => isSeason0Calibration(track, row.submittedAt));
 const season1Complete = noGap || tailCrossedSeason0;
 // Before the archive arrives this track's totals would still count its Season 0 records. Its
 // newest rows are Season 1 either way: they show at once, and totals and standings follow.
 if (!season1Complete && !archiveLoaded && track === 'post-quantum-signatures')
  return {...raw, rows: season1Rows, season0Rows, season0Count: '0', season1Complete: false, totalsPending: true};
 const unloadedSeason0 = tailCrossedSeason0 && BigInt(raw.count) > BigInt(allRows.length)
  ? BigInt(raw.count) - BigInt(allRows.length)
  : 0n;
 const season0Count = BigInt(season0Rows.length) + unloadedSeason0;
 const season1Total = season1Complete ? BigInt(season1Rows.length) : BigInt(raw.count) - season0Count;
 let earned = 0n, upstream = 0n;
 for (const row of season1Rows) {
  if (row.status !== 'credited') continue;
  earned += BigInt(row.authorPoints ?? 0) + BigInt(row.settledImpactPoints ?? 0);
  upstream += BigInt(row.settledImpactPoints ?? 0);
 }
 return {...raw, count: String(season1Total < BigInt(season1Rows.length) ? BigInt(season1Rows.length) : season1Total),
  earned: String(earned), upstream: String(upstream),
  rows: season1Rows, season0Rows, season0Count: String(season0Count), season1Complete};
}

// Summary view for a non-initiative ResearchV6 track (no Season 0 calibration split and no federation.json).
export function v6TrackSummary(raw, merged) {
 if (!raw || !Array.isArray(raw.rows)) return null;
 const rows = (merged ?? raw).rows ?? raw.rows;
 return {...raw, rows, season0Rows: [], season0Count: '0', season1Complete: BigInt(rows.length) === BigInt(raw.count)};
}

// What the standings need from one initiative track: every account's credit, added up from the
// track's complete Season 1 rows. `attributionFor(id)` gives a row's current attribution where the
// track publishes one. Nothing is returned for a track whose rows are not all there yet.
export function initiativeTrackScope(track, s1, attributionFor = () => null) {
 if (!s1 || !Array.isArray(s1.rows) || !s1.season1Complete) return {track, attribution: null, research: null};
 const byId = new Map(s1.rows.map(r => [r.id, r]));
 const accounts = new Map();
 const ensureAccount = id => {
  const key = String(id);
  if (!accounts.has(key)) accounts.set(key, {github_author_id: key, initial_points: 0n, impact_points: 0n, points: 0n, unclaimed_points: 0n});
  return accounts.get(key);
 };
 let totalInitial = 0n, totalImpact = 0n, totalReserved = 0n, totalReturned = 0n;
 for (const row of s1.rows) {
  if (row.status !== 'credited') continue;
  const att = attributionFor(row.id);
  if (att?.initial_allocations?.length) {
   for (const alloc of att.initial_allocations) {
    const amt = BigInt(alloc.points ?? 0);
    if (amt <= 0n) continue;
    const owner = alloc.subject === 'contributor' ? row.githubAuthorId : alloc.subject.startsWith('github:') ? alloc.subject.slice(7) : null;
    if (owner) { ensureAccount(owner).initial_points += amt; totalInitial += amt; }
   }
  } else if (row.githubAuthorId) {
   const amt = BigInt(row.authorPoints ?? 0);
   ensureAccount(row.githubAuthorId).initial_points += amt;
   totalInitial += amt;
  }
  totalReserved += BigInt(row.reservePoints ?? 0);
  totalReturned += BigInt(row.returnedPoints ?? 0);
  for (const edge of row.edges ?? []) {
   const settled = BigInt(edge.settledPoints ?? 0);
   const target = settled > 0n ? byId.get(edge.target) : null;
   if (target?.githubAuthorId) {
    ensureAccount(target.githubAuthorId).impact_points += settled;
    totalImpact += settled;
   }
  }
 }
 const accountRows = [...accounts.values()].map(a => {
  const pts = a.initial_points + a.impact_points;
  return {github_author_id: a.github_author_id, initial_points: String(a.initial_points), impact_points: String(a.impact_points), points: String(pts), unclaimed_points: '0'};
 });
 const totalPoints = totalInitial + totalImpact, totalBudgets = totalPoints + totalReserved;
 const identity = {track};
 const points = {total_awarded: String(totalPoints), total_initial_points: String(totalInitial), total_impact_points: String(totalImpact),
  total_award_budgets: String(totalBudgets), total_reserved_points: String(totalReserved), total_returned_points: String(totalReturned)};
 return {
  track,
  research: {identity, count: s1.rows.length, points},
  attribution: {identity, completedAt: s1.checkedAt, state: {research_records: s1.rows.length, total_points: String(totalPoints),
   total_initial_points: String(totalInitial), total_impact_points: String(totalImpact), total_award_budgets: String(totalBudgets),
   total_reserved_points: String(totalReserved), total_returned_points: String(totalReturned)},
   accounts: {rows: accountRows, offset: 0, total: accountRows.length}, accountsReconciled: true},
 };
}

const fields = ['initial_points', 'impact_points', 'points', 'unclaimed_points'];

// The standings of one selection of tracks in the form the site publishes, or null while any of
// its tracks has no complete, matching totals. Amounts are strings: they can be larger than a number holds.
export function selectionStandings(scopes) {
 const {rows, missing} = trackStandings(scopes);
 if (missing.length || !scopes.length) return null;
 const tracks = scopes.map(({track, attribution}) => ({id: track, completedAt: attribution.completedAt}));
 const times = tracks.map(track => Date.parse(track.completedAt)).filter(Number.isFinite);
 return {
  asOf: times.length ? new Date(Math.min(...times)).toISOString() : null,
  tracks,
  reserved: String(scopes.reduce((sum, {attribution}) => sum + BigInt(attribution.state.total_reserved_points), 0n)),
  rows: rows.map(row => ({id: row.id, rank: row.rank, ...Object.fromEntries(fields.map(field => [field, String(row[field])]))})),
 };
}

// A published selection the page may draw: well formed, and read from the ledgers the page reads.
// `ledgerOf(id)` is the ledger the page uses for a track. Returns rows with amounts as BigInt, or null.
export function usablePublishedStandings(published, selection, ledgerOf) {
 const entry = published?.version === 1 ? published.selections?.[selection] : null;
 if (!entry || !Array.isArray(entry.rows) || !Array.isArray(entry.tracks) || !entry.tracks.length || !Number.isFinite(Date.parse(entry.asOf))) return null;
 if (!entry.tracks.every(track => typeof track?.id === 'string' && ledgerOf(track.id) && published.ledgers?.[track.id] === ledgerOf(track.id))) return null;
 try {
  return {asOf: entry.asOf, tracks: entry.tracks, reserved: BigInt(entry.reserved),
   rows: entry.rows.map(row => {
    if (!/^\d+$/.test(String(row.id)) || !Number.isSafeInteger(row.rank) || row.rank < 1) throw Error('row');
    return {id: String(row.id), rank: row.rank, ...Object.fromEntries(fields.map(field => [field, BigInt(row[field])]))};
   })};
 } catch { return null; }
}
