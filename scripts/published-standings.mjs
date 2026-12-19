// standings.json: the leaderboard of every selection the page offers, worked out by the build from
// the files it has just published. The page reads those same files and does the same sums, but
// only after it has fetched the full contribution history; this file lets it draw the table first.
// A selection whose tracks do not all have complete, matching totals cannot be worked out, exactly
// as the page would show no ranks for it. It then keeps the standings the last deploy published,
// under their own, older time, when those are for the same tracks on the same ledgers; otherwise
// it is left out.
import fs from 'node:fs';
import path from 'node:path';
import deployments from '../public/open/wallet-tracks.json' with {type:'json'};
import {getProblemTrack, submissionTracks, initiativeScope, trackNames} from '../public/open/problem-directory.mjs';
import {withContributionHistory} from '../public/open/contribution-pages.mjs';
import {initiativeIds} from '../public/open/initiative-activity.mjs';
import {season1Summary, v6TrackSummary, initiativeTrackScope, selectionStandings, usablePublishedStandings} from '../public/open/standings.mjs';
import {openSnapshotIdentity, validateOpenSnapshot} from '../src/open-snapshot.mjs';
import {validateFederationSnapshot} from '../src/federation-snapshot.mjs';

const readJson = file => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
// A published copy the page would refuse is not used here either.
const checked = (validate, value, problem) => { try { return value && problem ? validate(value, problem) : null; } catch { return null; } };

export function publishedStandings(directory, {now = () => new Date().toISOString(), previous = null} = {}) {
 const data = readJson(path.join(directory, 'problem.json'));
 if (!data) return null;
 const activity = new Map();
 for (const [id, value] of Object.entries(data.trackActivity ?? {}))
  if (getProblemTrack(id) && value.ledger === deployments[id]?.ledger) activity.set(id, value);
 const saved = readJson(path.join(directory, 'contribution-archive.json'));
 const archive = saved?.version === 1 && saved.tracks ? saved : null;
 const merged = withContributionHistory(activity, archive);
 const research = checked(validateOpenSnapshot, readJson(path.join(directory, 'ledger-snapshot.json')), data);
 const attribution = new Map();
 if (data.federation === true) attribution.set('p-vs-np', checked(validateFederationSnapshot, readJson(path.join(directory, 'federation-snapshot.json')), data));
 for (const [id, problem] of Object.entries(data.trackProblems ?? {}))
  if (problem?.federation === true) attribution.set(id, checked(validateFederationSnapshot, readJson(path.join(directory, 'tracks', id, 'federation.json')), problem));
 const researchFor = track => {
  if (track === 'p-vs-np') return research;
  const problem = data.trackProblems?.[track], summary = activity.get(track);
  return problem && summary ? {identity: openSnapshotIdentity(problem), count: summary.count, points: summary.points} : undefined;
 };
 const scopeFor = track => {
  if (!initiativeIds.includes(track)) {
   if (track !== 'p-vs-np' && (data.trackProblems?.[track]?.federation === false || activity.get(track)?.protocolVersion === 6))
    return initiativeTrackScope(track, v6TrackSummary(activity.get(track), merged.get(track)));
   return {track, attribution: attribution.get(track) ?? undefined, research: researchFor(track)};
  }
  const s1 = season1Summary(track, activity.get(track), merged.get(track), Boolean(archive?.tracks?.[track]));
  return initiativeTrackScope(track, s1, id => attribution.get(track)?.contributions.rows.find(row => row.record.evidence.id === id)?.attribution);
 };
 const scopes = new Map(Object.keys(trackNames).map(track => [track, scopeFor(track)]));
 const ledgers = Object.fromEntries(Object.keys(trackNames).map(track => [track, track === 'p-vs-np' ? data.deployment?.contract : deployments[track]?.ledger]).filter(([, ledger]) => ledger));
 // The last deploy's standings for a selection, if they cover the tracks it covers now, on today's ledgers.
 const carried = selection => {
  const tracks = submissionTracks(selection);
  const entry = usablePublishedStandings(previous, selection, track => ledgers[track]) ? previous.selections[selection] : null;
  return entry && entry.tracks.length === tracks.length && entry.tracks.every((track, index) => track.id === tracks[index]) ? entry : null;
 };
 const selections = {};
 for (const selection of ['all', initiativeScope, ...Object.keys(trackNames)]) {
  const standings = selectionStandings(submissionTracks(selection).map(track => scopes.get(track) ?? scopeFor(track))) ?? carried(selection);
  if (standings) selections[selection] = standings;
 }
 return {version: 1, generatedAt: now(), ledgers, selections};
}

// Writes the file, or removes an older copy when there is nothing to publish. Never stops a build.
export function writePublishedStandings(directory, {previous = null} = {}) {
 const file = path.join(directory, 'standings.json');
 try {
  const standings = publishedStandings(directory, {previous});
  if (standings && Object.keys(standings.selections).length) { fs.writeFileSync(file, JSON.stringify(standings) + '\n'); return standings; }
 } catch (error) { console.warn('Could not publish standings:', error.message); }
 fs.rmSync(file, {force: true});
 return null;
}
