import {contributionPage, publishedArchive, withContributionHistory} from './contribution-pages.mjs';
import {displayProfile,readProfileLabels,validProfileLabel} from './profile-labels.mjs';
import {detailPath,parseDetailPath,graphFromRows,trackStandings,trackParticipation,trackFeedStatus} from './track-views.mjs';
import deployments from './wallet-tracks.json' with {type:'json'};
import {getProblemTrack,showProblemTrack,activityLabel,readTrackFeed,readTrackPage,extendTrackFeed,combineTrackFeeds,submissionsPath,submissionsScope,initiativeScope,submissionTracks,trackNames,otherTrackContracts} from './problem-directory.mjs';
import {agentTracks,agentPrompt,platformGuide} from './agent-guide.mjs';
import {setAgentAppLinks} from './agent-apps.mjs';
import {initWalletSubmission} from './wallet-submission.mjs';
initWalletSubmission();
import {showAppeal,leaveAppeal} from './appeals.mjs';
import {initForecasts} from './forecasts.mjs';
import researchTasks from './ethereum-pq.json' with {type:'json'};
import researchGoals from './research-goals.json' with {type:'json'};
import {creditedRecords,goalBoardMarkup,boundsFigureMarkup,openBoardMarkup,solvedMark,ratchetSeries,ratchetFigureMarkup,openProblems,byPriority,problemTargets} from './research-figures.mjs';
import bounties from './bounties.json' with {type:'json'};
let forecastDesk;
import {createClient} from 'genlayer-js';
import {studionet} from 'genlayer-js/chains';
import {openSnapshotIdentity,collectOpenSnapshot,validateOpenSnapshot,validateSnapshotRecord,readOpenRecordInheritance,openSnapshotLabel,chooseOpenLedgerView,SNAPSHOT_BYTE_LIMIT} from '../../src/open-snapshot.mjs';
import {initiativeIds,isSeason0Calibration} from './initiative-activity.mjs';
import {followInitiativeActivity} from './initiative-live.mjs';
import {siteFile} from './initiative-origin.mjs';
import {highlightLean} from './lean-highlight.mjs';
import resultTargets from './result-targets.json' with {type:'json'};
// The specification or codebase a result targets, where result-targets.json names one for its pull request.
// Shown under the ethpq look only, so pnp.fun's own lists stay as they are.
const targetOf = (track, pr) => { const name = document.documentElement.classList.contains('theme-ethpq') ? resultTargets.tracks[track]?.[String(pr)] : ''; return typeof name === 'string' && name ? name : ''; };
import {createDashboardReaders} from '../../src/dashboard-read.mjs';
import {buildResearchView} from '../../src/open-research-view.mjs';
import {validateGitHubAccountsDeployment,collectGitHubAccountsSnapshot,validateGitHubAccountsSnapshot,githubAccountsCoverage,githubAccountsSnapshotLabel,chooseGitHubAccountsView,GITHUB_ACCOUNTS_BYTE_LIMIT} from '../../src/github-accounts.mjs';
import {collectFederationSnapshot,validateFederationSnapshot,federationCoverage,chooseFederationView,FEDERATION_BYTE_LIMIT} from '../../src/federation-snapshot.mjs';
const $=id=>document.getElementById(id);
// Away from pnp.fun (a preview, a fork's site) the initiative page is the copy this build wrote
// beside the app, so links to it stay on the site being looked at.
// ethpq.org serves this app too, at /app/. There every page is the initiative's, and its home is one level up.
const onEthpq = document.documentElement.dataset.site === 'ethpq';
const ethpqHome = onEthpq ? new URL('../', document.baseURI).pathname : location.hostname === 'pnp.fun' ? 'https://ethpq.org/' : new URL('ethpq/', document.baseURI).pathname;
// The initiative's research pages live there, in its copy of this app, and nowhere else.
const ethpqApp = ethpqHome + 'app/';
if (ethpqHome !== 'https://ethpq.org/') for (const node of document.querySelectorAll('[href^="https://ethpq.org/"],[data-ethpq-href^="https://ethpq.org/"]'))
 for (const name of ['href', 'data-ethpq-href']) if (node.getAttribute(name)?.startsWith('https://ethpq.org/')) node.setAttribute(name, node.getAttribute(name).replace('https://ethpq.org/', ethpqHome));
const el=(tag,value,cls)=>{const node=document.createElement(tag);if(value!==undefined)node.textContent=value;if(cls)node.className=cls;return node;};
const link=(label,href,cls)=>{const node=el('a',label,cls);node.href=href;return node;};
const fmt=value=>BigInt(value).toLocaleString('en-US');
const short=value=>value.slice(0,8)+'…'+value.slice(-6);
const detailUrl=(id,track)=>detailPath(track,id);
const identities=new Map();
const githubLabels=new Map(), pendingProfiles=new Set(), profileAttempts=new Map();
let readingProfiles=false;
function queueProfile(id) {
 if (!data || data.preview || typeof id!=='string' || !/^[1-9][0-9]{0,15}$/.test(id) ||
     Date.now()-(profileAttempts.get(id)??0)<300000 || pendingProfiles.has(id)) return;
 pendingProfiles.add(id);
 if (!readingProfiles) {
  readingProfiles=true;
  queueMicrotask(async()=>{
   try {
    while(pendingProfiles.size) {
     const ids=[...pendingProfiles]; pendingProfiles.clear();
     for(const key of ids)profileAttempts.set(key,Date.now());
     const labels=await readProfileLabels(ids);
     for(const label of labels)githubLabels.set(label.id,label);
     if(labels.length)renderIdentities();
    }
   } finally { readingProfiles=false; }
  });
 }
}
function contributorName(id){
 const user=displayProfile(identities.get(id),githubLabels.get(id));
 if(user)return '@'+user.login;
 queueProfile(id);
 return id?'GitHub user #'+id:'Unidentified contributor';
}
function contributorLink(id){
 const name=contributorName(id),native=identities.get(id),user=displayProfile(native,githubLabels.get(id));
 if(!user)return el('span',name);
 const node=link(name,'https://github.com/'+user.login,'github-user');
 const checkedAt=user===native?Number(native.username_checked_at)*1000:user.checkedAt;
 node.title='GitHub account #'+id+' · '+(user===native?'Name verified on chain':'Name checked against GitHub')+' '+new Date(checkedAt).toLocaleString();
 return node;
}
function renderIdentities(){renderVisibleTrackRanks();renderFeed();renderLeaderboard();renderFederation();if(location.hash.startsWith('#/contributions/'))route();}
let data,read,accountRead,currentView=null,accountView=null,federationView=null,nextEnd=0,busy=false,accountBusy=false,federationBusy=false,records=[],impacts=[],model=null;
let trackReads;
const activity = new Map();
let contributionArchive = null, archiveSettled = false, returnToFeed = null;
const attempted = new Map();
// Tracks whose feed was read from the ledger in this visit; the rest still show the published copy.
const liveFeeds = new Set();
const secondaryAttribution=new Map(), refreshingAttribution=new Set();
for(const picker of document.querySelectorAll('[data-track-options]')){
 if(picker.id==='filter-track'||picker.id==='ranking-track')picker.add(new Option('Ethereum post-quantum initiative',initiativeScope));
 for(const [id,name] of Object.entries(trackNames))picker.add(new Option(name,id));
}
const trackRepo=track=>'https://github.com/MuncleUscles/'+track;
const snapshotFor=track=>track==='p-vs-np'?federationView?.snapshot:secondaryAttribution.get(track);
function researchFor(track){
 if(track==='p-vs-np')return currentView?.snapshot;
 const problem=data?.trackProblems?.[track], summary=activity.get(track);
 if(problem&&summary)return {identity:openSnapshotIdentity(problem),count:summary.count,points:summary.points};
}
function season1TrackSummary(track, rawValue = activity.get(track)) {
 if (!rawValue || !initiativeIds.includes(track) || !Array.isArray(rawValue.rows)) return rawValue;
 const merged = withContributionHistory(activity, contributionArchive).get(track) ?? rawValue;
 const allRows = merged.rows ?? rawValue.rows;
 const season1Rows = allRows.filter(row => !isSeason0Calibration(track, row.submittedAt));
 const season0Rows = allRows.filter(row => isSeason0Calibration(track, row.submittedAt));
 const noGap = BigInt(allRows.length) === BigInt(rawValue.count);
 const tailCrossedSeason0 = rawValue.rows.some(row => isSeason0Calibration(track, row.submittedAt));
 const season1Complete = noGap || tailCrossedSeason0;
 const archiveLoaded = Boolean(contributionArchive?.tracks?.[track]);
 // Before the archive arrives this track's totals would still count its Season 0 records. Its
 // newest rows are Season 1 either way: they show at once, and totals and standings follow.
 if (!season1Complete && !archiveLoaded && track === 'post-quantum-signatures')
  return {...rawValue, rows: season1Rows, season0Rows, season0Count: '0', season1Complete: false, totalsPending: true};
 const unloadedSeason0 = tailCrossedSeason0 && BigInt(rawValue.count) > BigInt(allRows.length)
  ? BigInt(rawValue.count) - BigInt(allRows.length)
  : 0n;
 const season0Count = BigInt(season0Rows.length) + unloadedSeason0;
 const season1Total = season1Complete ? BigInt(season1Rows.length) : BigInt(rawValue.count) - season0Count;
 let earned = 0n, upstream = 0n;
 for (const row of season1Rows) {
  if (row.status !== 'credited') continue;
  earned += BigInt(row.authorPoints ?? 0) + BigInt(row.settledImpactPoints ?? 0);
  upstream += BigInt(row.settledImpactPoints ?? 0);
 }
 return {...rawValue, count: String(season1Total < BigInt(season1Rows.length) ? BigInt(season1Rows.length) : season1Total),
  earned: String(earned), upstream: String(upstream),
  rows: season1Rows, season0Rows, season0Count: String(season0Count), season1Complete};
}
function scopeForStandings(track) {
 if (!initiativeIds.includes(track)) return {track, attribution: snapshotFor(track), research: researchFor(track)};
 const s1 = season1TrackSummary(track);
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
  const att = currentAttribution(row.id, track);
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
function graphFor(track){
 return track==='p-vs-np'&&model?model.graph:graphFromRows(activity.get(track)?.rows??[]);
}
function updateTrackViews(){
 renderVisibleTrackRanks();
 renderFeed();renderGraph();renderLeaderboard();renderFederation();
 if(location.hash.startsWith('#/contributions/'))showDetailPath(location.hash.slice(1));
}
function showDetailPath(path){
 const detail=parseDetailPath(path);
 $('detail-back').href = returnToFeed ?? submissionsPath(detail?.track);
 $('detail-back').textContent = returnToFeed ? 'Back to submissions' : detail ? trackNames[detail.track] + ' submissions' : 'All contributions';
 if(detail)renderDetail(detail.id,detail.track);
 else $('detail').replaceChildren(el('h1','Unknown contribution'),link('Browse research contributions','#/contributions'));
}
function renderActivity(id, unavailable = false) {
 const raw = activity.get(id);
 const value = raw ? season1TrackSummary(id, raw) : undefined;
 const s0Count = BigInt(value?.season0Count ?? 0);
 const label = value && !value.totalsPending
  ? activityLabel(value)
  : data?.preview ? 'Local preview' : unavailable || (value && archiveSettled) ? 'Activity unavailable' : 'Reading ledger…';
 const nodes = [...document.querySelectorAll('[data-activity]')].filter(node => node.dataset.activity === id);
 if (location.hash === '#/problems/' + id && Object.hasOwn(trackNames,id)) {
  renderTrackProgress(id,value);
  if (value) {
   const attempt = attempted.get(id);
   const date = el('time',trackFeedStatus(new Date(value.checkedAt).toLocaleString(undefined,{dateStyle:'medium',timeStyle:'short'}),
    {live:liveFeeds.has(id), pending:attempt?.pending, failed:attempt?.failed}));
   date.dateTime=value.checkedAt;
   $('track-status').replaceChildren(date);
   // The one place a track page mentions its pre-launch records: last, in small print.
   if (s0Count > 0n) $('track-status').append(link('Season 0 archive: ' + fmt(s0Count) + ' pre-launch ' + (s0Count === 1n ? 'record' : 'records'), '#/contributions?track=' + id + '&season=0', 'archive-link'));
  } else $('track-status').textContent=label;
 }
 for (const node of nodes) {
  node.textContent = label;
  if (value && !value.totalsPending) {
   const time = el('time', 'As of ' + new Date(value.checkedAt).toLocaleString(undefined, {dateStyle:'medium', timeStyle:'short'}));
   time.dateTime = value.checkedAt;
   node.append(time);
  }
 }
}
function renderVisibleTrackRanks() {
 const track = location.hash.slice('#/problems/'.length);
 if (!Object.hasOwn(trackNames,track) || !location.hash.startsWith('#/problems/')) return;
 const ranked = trackStandings([scopeForStandings(track)]);
 const list = $('track-leaders');
 list.replaceChildren();
 for (const row of ranked.rows.filter(row => row.rank <= 3)) {
  const item = el('li');
  item.value = row.rank;
  item.append(el('span',String(row.rank),'rank-number'),contributorLink(row.id),el('strong',fmt(row.points) + ' pts'));
  list.append(item);
 }
 const status = $('track-rank-state');
 status.hidden = ranked.rows.length > 0;
 status.textContent = ranked.missing.length ? 'Waiting for matching research and credit totals.' : 'The first credited contribution will open the leaderboard.';
 $('track-rank-all').href = '#/leaderboard?track=' + track;
}
function renderTrackProgress(track, value) {
 const slot = $(track === 'p-vs-np' ? 'pnp-board-slot' : 'track-board-slot');
 if (slot !== $('track-board').parentElement) slot.append($('track-board'));
 $('recent-all').href=submissionsPath(track);
 const totals=$('track-totals'), metrics=value?.totalsPending ? [] : trackParticipation(value);
 const totalsParent = track === 'p-vs-np' ? $('track-board') : $('track-hero');
 if (totals.parentElement !== totalsParent) {
  if (track === 'p-vs-np') totalsParent.prepend(totals);
  else totalsParent.append(totals);
 }
 totals.replaceChildren(); totals.hidden=!metrics.length;
 for (const metric of metrics) {
  const pair=el('div');
  pair.append(el('dt',metric.label),el('dd',fmt(metric.value)+(metric.lowerBound?'+':'')));
  totals.append(pair);
 }
 renderVisibleTrackRanks();
 const feature = $('track-feature'), recent = $('track-recent');
 const scene = $(track === 'p-vs-np' ? 'pnp-scene' : 'track-scene');
 if (feature.parentElement !== scene) scene.append(feature);
 const rows = value?.rows?.length ? combineTrackFeeds(new Map([[track, value]])).contributions : [];
 const proof = rows.find(row => row.status === 'credited' && row.evidenceKind === 'formal');
 feature.hidden = !proof;
 feature.replaceChildren();
 if (proof) {
  const heading = el('h2', proof.title);
  feature.append(el('p','Proved in Lean','eyebrow'),heading);
  feature.append(link('Read the proof and review',detailPath(track,proof.id),'text-link'));
 }
 recent.replaceChildren();
 for (const row of rows.slice(0,4)) {
  const item = el('li'), title = link(row.title,detailPath(track,row.id),'recent-title');
  const meta = el('div',undefined,'recent-meta');
  const date = new Date(row.submittedAt);
  if (Number.isFinite(date.getTime())) {
   const time = el('time',date.toLocaleDateString(undefined,{month:'short',day:'numeric',year:'numeric',timeZone:'UTC'}));
   time.dateTime=row.submittedAt;
   meta.append(time);
  }
  meta.append(el('span',row.evidenceLabel));
  if (targetOf(track,row.pr)) meta.append(el('span','Targets '+targetOf(track,row.pr)));
  item.append(meta,title,badge(row));
  recent.append(item);
 }
 if (!rows.length && value?.count === '0') recent.append(el('li','Be the first to submit a result for this track.','empty'));
}
function loadActivity(id, force = false) {
 const previous = attempted.get(id), held = activity.get(id);
 const lastRead = Math.max(previous?.at ?? 0, Date.parse(held?.checkedAt) || 0);
 if (!trackReads || data?.preview || previous?.pending || (!force && Date.now() - lastRead < 300000)) {
  renderActivity(id, previous?.failed);
  return;
 }
 const attempt = {at: Date.now(), pending: true, failed: false};
 attempted.set(id, attempt);
 renderActivity(id);
 // The page already shown is offered back: a newest page with nothing new or open costs its list
 // alone, and the rows a new page no longer covers stay, so the feed still meets the archive.
 return readTrackFeed(id, trackReads[id], {unchangedPage: held?.rows})
  .then(value => { activity.set(id, extendTrackFeed(activity.get(id), value)); liveFeeds.add(id); })
  .catch(() => { attempt.failed = true; })
  .finally(() => { attempt.pending = false; renderActivity(id, attempt.failed); updateTrackViews(); });
}

const viewMap={'/':['home','directory','solved','protocol','bounty','agent','vision'],'/submit':['submit'],'/problems':['directory'],'/problems/p-vs-np':['problem','graph'],'/contributions':['research'],'/graph':['graph'],'/federation':['federation'],'/leaderboard':['leaderboard'],'/forecasts':['forecasts'],'/how-it-works':['how'],'/agent':['agent']};
let lastAgentRoute;
function selectAgentTrack(id, task) {
 const pq = id === initiativeScope;
 const track = pq ? null : agentTracks.find(item => item.id === id);
 $('agent-track').value = pq ? initiativeScope : (track?.id ?? '');
 $('agent-instructions').value = agentPrompt(pq ? initiativeScope : track) + (task ? '\n\nStart with this question: ' + task.join('. ') : '');
 $('guide').href = track?.guide ?? platformGuide;
 setAgentAppLinks($('agent-view'), $('agent-instructions').value);
 $('copy-status').textContent = '';
}
$('agent-track').addEventListener('change', event => {
 const id = event.target.value;
 selectAgentTrack(id);
 if (location.hash.startsWith('#/agent')) location.hash = id ? '/agent/' + id : '/agent';
});
// ethpq.org's links land here. A route about one of its tracks, or about all five, wears its look:
// decided from the route alone, so a reload or a shared link looks the same. Returns the track or scope.
function initiativeRoute(path){
 const [name,query]=path.split('?'),[,section,id]=name.split('/'),track=new URLSearchParams(query).get('track');
 const ours=value=>value===initiativeScope||initiativeIds.includes(value)?value:null;
 if(section==='problems'||section==='contributions'&&id)return initiativeIds.includes(id)?id:null;
 if(section==='agent'&&id)return ours(id);
 if(section==='appeals')return ours(track);
 return ['contributions','leaderboard','submit','how-it-works'].includes(section)&&!id?ours(track):null;
}
// Under the ethpq look an in-app link stays in it. Returns where a link that would drop the look goes
// instead, or null when it already stays or names a pnp.fun track. Leaving is for links that say pnp.fun.
function initiativeStay(path,initiative){
 if(initiativeRoute(path)!==null)return null;
 const [name,query]=path.split('?'),[,section,id]=name.split('/'),params=new URLSearchParams(query);
 if(name==='/')return ethpqHome;
 if(name==='/problems')return ethpqHome+'#tracks';
 if(name==='/agent')return '#/agent/'+initiative+(query?'?'+query:'');
 if(params.has('track')||!['contributions','leaderboard','submit','how-it-works','appeals'].includes(section)||id&&section!=='appeals')return null;
 params.set('track',initiativeScope);
 return '#'+name+'?'+params;
}
// The swap happens as the link is used, so links drawn later (feed rows, back links) are covered too.
// Off ethpq.org the same moment sends a link into the initiative straight to ethpq.org's copy of the app.
for(const type of ['click','auxclick','contextmenu'])document.addEventListener(type,event=>{
 const initiative=initiativeRoute(location.hash.slice(1)||'/'),anchor=event.target.closest?.('a[href^="#/"]');
 if(!anchor||anchor.classList.contains('run-on'))return;
 const leaves=anchor.getAttribute('href');
 const stays=onEthpq?initiative&&initiativeStay(leaves.slice(1),initiative):initiativeRoute(leaves.slice(1))!==null&&ethpqApp+leaves;
 if(!stays)return;
 anchor.setAttribute('href',stays);
 setTimeout(()=>{if(anchor.getAttribute('href')===stays)anchor.setAttribute('href',leaves);});
},true);
// Links marked data-ethpq-href point back into the initiative while its look is on.
function applySiteTheme(initiative){
 document.documentElement.classList.toggle('theme-ethpq',Boolean(initiative));
 // The tab icon follows the look: the ethpq mark on ethpq pages, the pnp.fun icon elsewhere.
 const icon=document.querySelector('link[rel="icon"]');
 if(icon){icon.href=siteFile(initiative?'assets/ethpq-pq.png':'favicon.svg');icon.type=initiative?'image/png':'image/svg+xml';}
 for(const node of document.querySelectorAll('[data-ethpq-href],[data-ethpq-label]')){
  node.dataset.pnpLabel??=node.textContent;
  node.textContent=initiative?node.dataset.ethpqLabel??node.dataset.pnpLabel:node.dataset.pnpLabel;
  if(!node.dataset.ethpqHref)continue;
  node.dataset.pnpHref??=node.getAttribute('href');
  node.setAttribute('href',initiative?node.dataset.ethpqHref:node.dataset.pnpHref);
 }
 // Under the ethpq look the track pickers offer the initiative and its five tracks only.
 for(const id of ['filter-track','ranking-track'])for(const option of $(id).options){
  if(option.value===initiativeScope)option.text=initiative?'All five tracks':'Ethereum post-quantum initiative';
  else option.hidden=option.disabled=Boolean(initiative)&&!initiativeIds.includes(option.value);
 }
 for(const option of $('agent-track').options){
  if(option.value===initiativeScope)option.text=initiative?'Any of the five tracks':'Ethereum post-quantum (any of the five tracks)';
  else option.hidden=option.disabled=Boolean(initiative)&&!initiativeIds.includes(option.value);
 }
 for(const [option,plain,pq] of [[0,'Season 1 (current)','Current'],[1,'Season 0 archive (pre-launch)','Season 0 archive'],[2,'All seasons','Both']])$('filter-season').options[option].text=initiative?pq:plain;
}
// The initiative's tracks share its illustration, and their question lists drop the internal wave labels.
function initiativeTrackPage(){
 const art=$('track-monkey');
 art.removeAttribute('srcset');art.src=siteFile('assets/ethpq-hero.webp');
 art.alt='A monkey researcher in goggles and a lab coat points straight at you, a glowing Ethereum diamond beside him.';
 for(const summary of document.querySelectorAll('#track-questions summary'))summary.textContent=summary.textContent.replace(/^\[(?:Wave [^·\]]*·\s*)?([^\]]*)\]\s*/,(_,label)=>label==='Archive'?'Solved: ':label+': ');
}
function route(){
 const path=location.hash.slice(1)||'/';
 const agentRoute = path === '/agent' || path.startsWith('/agent/');
 const scope = submissionsScope(path);
 const rankingRoute = path.split('?')[0] === '/leaderboard';
 const rankTrack = rankingRoute ? new URLSearchParams(path.split('?')[1]).get('track') : null;
 if (rankingRoute && lastAgentRoute !== path) $('ranking-track').value = Object.hasOwn(trackNames,rankTrack) || rankTrack === initiativeScope ? rankTrack : 'all';
 const name = agentRoute ? '/agent' : scope !== null ? '/contributions' : rankingRoute ? '/leaderboard' : path.split('?')[0];
 const initiative = initiativeRoute(path);
 // On ethpq.org a page outside the initiative has no place: its ethpq counterpart if it has one, else pnp.fun.
 if (onEthpq && !initiative) { location.replace(initiativeStay(path, initiativeScope) ?? siteFile('./') + '#' + path); return; }
 // And an initiative page has no place off ethpq.org: an old pnp.fun link to one lands on ethpq.org's copy.
 if (!onEthpq && initiative) { location.replace(ethpqApp + '#' + path); return; }
 applySiteTheme(initiative);
 if (scope !== null && lastAgentRoute !== path) {
  const params = new URLSearchParams(path.split('?')[1]);
  $('filter-track').value = scope;
  $('search').value = (params.get('q') ?? '').slice(0,160);
  const pqScoped = scope === initiativeScope || initiativeIds.includes(scope);
  const rawSeason = params.get('season');
  $('filter-season').value = ['1','0','all'].includes(rawSeason) ? rawSeason : (pqScoped ? '1' : 'all');
  for (const [id,key] of [['filter-kind','kind'],['filter-status','status']]) {
   const value = params.get(key);
   $(id).value = [...$(id).options].some(o => o.value === value) ? value : 'all';
  }
  returnToFeed = '#' + path;
 }
 if (name === '/' && lastAgentRoute !== path) { $('filters').reset(); $('filter-season').value = 'all'; returnToFeed = null; }
 const scopedFeed = scope && scope !== 'all';
 const pqScoped = scope === initiativeScope || initiativeIds.includes(scope);
 if ($('season-filter-wrap')) $('season-filter-wrap').hidden = Boolean(scope && scope !== 'all' && !pqScoped);
 const seasonMode = pqScoped || scope === 'all' ? ($('filter-season')?.value ?? '1') : 'all';
 const scopeLabel = scopedFeed ? (scope === initiativeScope ? 'Ethereum post-quantum' : trackNames[scope]) : '';
 $('feed-heading').textContent = scopedFeed
  ? (seasonMode === '0' ? 'Season 0 calibration archive' : scopeLabel + ' submissions')
  : (seasonMode === '0' ? 'Season 0 calibration archive' : 'Work in the open.');
 const intro = $('feed-intro');
 if (seasonMode === '0') {
  intro.replaceChildren(
   el('span', 'Calibration runs from before 3 Dec 2026, 18:00 UTC. They stay on chain and earn no standing. '),
   link('Back to current submissions', '#/contributions?track=' + (pqScoped ? scope : 'ethereum-pq'), 'text-link')
  );
 } else if (scope === initiativeScope) intro.textContent = 'Every result sent to the five tracks, with its decision and credit.';
 else if (scopedFeed) intro.replaceChildren(link('Back to the research question', '#/problems/' + scope));
 else intro.textContent = 'Follow submissions, decisions and earned credit across the research tracks.';
 if (lastAgentRoute !== path && (agentRoute || name === '/')) {
  const [id, query] = agentRoute ? path.slice('/agent/'.length).split('?') : [''];
  const topic = new URLSearchParams(query).get('task');
  const task = researchTasks.find(track => track.id === id)?.tasks.find(([title]) => title === topic);
  selectAgentTrack(id, task);
 }
 if (name === '/forecasts') {
  if (document.documentElement.hasAttribute('data-static-forecasts')) {
   location.replace('./forecasts/');
   return;
  }
  forecastDesk ??= initForecasts();
 }
 const forecastLink = $('forecaster-scoreboard-link');
 if (forecastLink) forecastLink.hidden = !rankingRoute;
 lastAgentRoute = path;
 const trackId=name.startsWith('/problems/') ? name.slice('/problems/'.length) : '';
 const track=getProblemTrack(trackId);
 const directory=name==='/problems';
 const isAppeal=name==='/appeals'||name.startsWith('/appeals/');
 if(isAppeal)showAppeal(name.slice('/appeals/'.length));else leaveAppeal();
 $('header-agent').href = initiative ? '#/agent/' + initiative : agentTracks.some(item => item.id === trackId) ? '#/agent/' + trackId : '#/agent';
 const isDetail=name.startsWith('/contributions/'),views=isAppeal?['appeals']:track?['track']:isDetail?['detail']:(viewMap[name]||viewMap['/']);
 document.querySelectorAll('.view').forEach(node=>node.hidden=!views.includes(node.id.replace('-view',''))||(node.id==='federation-view'&&!data?.federation));
 document.querySelectorAll('.masthead nav a').forEach(node=>{if(node.getAttribute('href').split('?')[0]==='#'+name || (name.startsWith('/problems/') && node.getAttribute('href')==='#/problems'))node.setAttribute('aria-current','page');else node.removeAttribute('aria-current');});
 $('pnp-ledger-view').hidden = name!=='/problems/p-vs-np';
 if (track) {
  showProblemTrack(trackId, track);
  renderTrackProblems(trackId);
  if (initiative) initiativeTrackPage();
  loadActivity(trackId);
 } else if (trackId === 'p-vs-np') {
  renderActivity(trackId, currentView?.mode === 'unavailable');
 } else if (directory || isDetail || ['/', '/contributions','/graph','/federation','/leaderboard'].includes(name)) {
  for (const id of Object.keys(otherTrackContracts)) loadActivity(id);
  renderActivity('p-vs-np', data?.preview === false && currentView?.mode === 'unavailable');
 }
 if(isDetail)showDetailPath(name);
 if(views.includes('research'))renderFeed();
 if(rankingRoute && data)renderLeaderboard();
 if(views.includes('graph')&&data)renderGraph();
 // Under the ethpq look a tab is named as the header names its page.
 const ethpqNames={'/leaderboard':'Leaderboard','/contributions':'Submissions','/how-it-works':'How it works'};
 const names={'/submit':'Submit from your wallet','/':'The open research protocol','/problems':'Research','/problems/p-vs-np':'The P versus NP question','/contributions':'Research contributions','/graph':'Research connections','/federation':'Research across repositories','/leaderboard':'The researchers','/forecasts':'Forecast results','/how-it-works':'How the protocol works','/agent':'Send your agent'};
 document.title=(initiative?'ethpq — ':'pnp.fun — ')+(isAppeal?'Appeal a Studio transaction':isDetail?($('detail').querySelector('h1')?.textContent||'Contribution'):(track?.title||(scopedFeed && $('feed-heading').textContent)||(initiative&&ethpqNames[name]||names[name])||names['/']));
}
const menuToggle=document.querySelector('.menu-toggle');
const mainNavigation=document.getElementById('main-navigation');
function closeMenu(){menuToggle.setAttribute('aria-expanded','false');}
menuToggle.addEventListener('click',()=>{
 const expanded=menuToggle.getAttribute('aria-expanded')==='true';
 menuToggle.setAttribute('aria-expanded',String(!expanded));
});
mainNavigation.addEventListener('click',event=>{if(event.target.closest('a'))closeMenu();});
document.addEventListener('keydown',event=>{
 if(event.key==='Escape'&&menuToggle.getAttribute('aria-expanded')==='true'){
  closeMenu();menuToggle.focus();
 }
});
window.addEventListener('hashchange',()=>{closeMenu();route();window.scrollTo(0,0);});
function badge(c){return el('span',c.stateLabel,'badge '+c.status);}
// The open problems bounties.json files under this track's repository, in the short form of the
// research page: an ID, a short title, one line on what it changes, and the targets it names.
function renderTrackProblems(id){
 const host=$('track-problems'),rows=initiativeIds.includes(id)?openProblems(bounties).filter(challenge=>challenge.tracks.includes(id)).flatMap(challenge=>challenge.problems).sort(byPriority):[];
 host.hidden=!rows.length;host.replaceChildren();
 if(!rows.length)return;
 const list=el('ol',undefined,'track-problems');
 for(const problem of rows){
  const item=el('li'),title=el('p',undefined,'problem-title'),targets=problemTargets(problem);
  title.append(el('code',problem.id,'problem-id'),document.createTextNode(problem.shortTitle||problem.title));item.append(title);
  if(problem.shortLine)item.append(el('p',problem.shortLine,'problem-line'));
  if(targets.length)item.append(el('p','Targets '+targets.join(' · '),'problem-targets'));
  list.append(item);
 }
 host.append(el('h2','Open problems'),list,link('All open problems, ranked',(onEthpq?'../':'https://ethpq.org/')+'research/#directory','text-link'));
}
function recordRow(c){
 const prUrl = 'https://github.com/MuncleUscles/' + c.track + '/pull/' + c.pr;
 const archived = isSeason0Calibration(c.track, c.submittedAt);
 const row=el('article',undefined,'contribution-row'),state=el('div',undefined,'record-state'),body=el('div',undefined,'record-body'),points=el('div',undefined,'record-points');
 state.append(badge(c));
 if(archived)state.append(el('span','Season 0 archive','badge season0'));
 state.append(link(trackNames[c.track], '#/problems/' + c.track, 'record-type'));
 const title=el('h3');title.append(link(c.title,detailUrl(c.id,c.track)));body.append(title,el('p',c.claim.length>210?c.claim.slice(0,207)+'…':c.claim));
 const meta=el('div',undefined,'record-meta');meta.append(el('span',c.evidenceLabel),el('span',c.researchDirection),contributorLink(c.githubAuthorId));if(targetOf(c.track,c.pr))meta.append(el('span','Targets '+targetOf(c.track,c.pr)));body.append(meta);
 points.append(el('strong',fmt(c.authorPoints)),el('span',archived?'Season 0 archive points':'original author points'),link('PR #'+c.pr,prUrl));
 if(archived)points.append(el('span','Preserved on chain · excluded from current standings','attribution-note'));
 else if(snapshotFor(c.track)&&c.status==='credited'){const a=currentAttribution(c.id,c.track),localAllocation=a?.initial_allocations.find(row=>row.subject==='contributor');points.append(el('span',a?`${fmt(localAllocation?.points||'0')} currently attributed to local contributor`:'Current attribution not loaded','attribution-note'));}
 row.append(state,body,points);return row;
}

// The home page's record leads with what is open, as ethpq.org does, then what is settled.
$('open-board').innerHTML = openBoardMarkup(bounties);
{
 const settled = researchGoals.tracks.flatMap(track => track.goals).filter(goal => goal.state !== 'open').length;
 $('settled-heading').innerHTML = solvedMark + 'Solved: ' + settled + (settled === 1 ? ' problem' : ' problems');
}
// The goal board and bounds figure link to ledger records as the feeds arrive.
let figureRecords = -1;
function renderResearchFigures(rows) {
 const credited = rows.filter(row => row.status === 'credited');
 if (credited.length === figureRecords) return;
 figureRecords = credited.length;
 const lookup = creditedRecords(credited);
 $('goal-board').innerHTML = goalBoardMarkup(researchGoals, {lookup});
 $('keccak-bounds').innerHTML = boundsFigureMarkup(researchGoals.bounds['keccak-proving'], {lookup});
}

// The ratchet track's records: the published references until the ledger answers, then every
// accepted record from its history. A read that fails or does not add up leaves the references.
const ratchetTrack = researchTasks.find(track => track.evidenceKind === 'ratchet');
function renderRatchets(series, status) {
 if (!ratchetTrack || !$('ratchet-records')) return;
 $('ratchet-records').innerHTML = ratchetFigureMarkup(series, {status, now:Date.now(), opened:Date.parse(ratchetTrack.opened), track:ratchetTrack.id});
}
async function loadRatchets() {
 const published = ratchetSeries(ratchetTrack?.ratchets), readTrack = trackReads?.[ratchetTrack?.id];
 if (!published) return;
 if (data?.preview || !readTrack) return renderRatchets(published, data?.preview ? 'preview' : 'unavailable');
 try {
  const targets = await readTrack('list_ratchets'), histories = {};
  for (const target of targets) {
   const items = histories[target.id] = [];
   for (let offset = 0, pages = 0; offset !== null && Number(target.improvements_count) > 0 && pages < 32; pages++) {
    const page = await readTrack('get_ratchet_history', [target.id, offset, 64]);
    items.push(...page.items); offset = page.next_offset ?? null;
   }
  }
  const series = ratchetSeries(targets, histories);
  if (!series) throw Error('unexpected ratchet state');
  renderRatchets(series, 'live');
 } catch (error) { console.warn('Ratchet records unavailable', error); renderRatchets(published, 'unavailable'); }
}
renderRatchets(ratchetSeries(ratchetTrack?.ratchets), 'reading');

const loadingPages = new Set(), pageErrors = new Map();
function renderFeed(){
 const query=$('search').value.trim().toLowerCase(),status=$('filter-status').value,kind=$('filter-kind').value;
 const available = withContributionHistory(activity,contributionArchive);
 const {covered, contributions:all, total} = combineTrackFeeds(available);
 renderResearchFigures(all);
 const headline = $('directory-total');
 const fullCoverage = covered.length === Object.keys(trackNames).length;
 headline.hidden = covered.length === 0;
 headline.textContent = fullCoverage
  ? fmt(total) + (total === 1n ? ' contribution' : ' contributions') + ' across all tracks'
  : 'Contributions loaded for ' + covered.length + ' of ' + Object.keys(trackNames).length + ' tracks';
 const selected = $('filter-track').value, tracks = submissionTracks(selected);
 const pages = $('other-pages');
 pages.replaceChildren();
 for (const track of Object.keys(otherTrackContracts)) {
  const value = activity.get(track);
  if(!tracks.includes(track))continue;
  if (value?.offset > 0 && available.get(track).rows.length < Number(value.count)) {
   const button = el('button','Load earlier ' + trackNames[track] + ' contributions','button outline');
   button.type = 'button';
   button.disabled = loadingPages.has(track);
   button.onclick = async () => {
    loadingPages.add(track); button.disabled = true; pageErrors.delete(track);
    try {
     const page = await readTrackPage(track, trackReads[track], value, value.offset);
     if (activity.get(track) === value) {
      if (page.rows.some(row => value.rows.some(existing => existing.id === row.id))) throw Error('Overlapping ledger pages');
      activity.set(track, {...value, offset:page.offset, rows:[...page.rows, ...value.rows]});
     }
    } catch { pageErrors.set(track,'Earlier records are unavailable. Refresh and try again.'); }
    finally { loadingPages.delete(track); updateTrackViews(); }
   };
   pages.append(button);
   if (pageErrors.has(track)) pages.append(el('span',pageErrors.get(track),'fine'));
  }
 }
 const primary = available.get('p-vs-np');
 $('older').hidden=nextEnd===0||primary?.rows.length >= Number(primary?.count)||!tracks.includes('p-vs-np');
 const pqFilterActive = selected === 'all' || selected === initiativeScope || initiativeIds.includes(selected);
 if ($('season-filter-wrap')) $('season-filter-wrap').hidden = !pqFilterActive;
 const season = pqFilterActive ? ($('filter-season')?.value ?? 'all') : 'all';
 const trackRows = all.filter(c=>tracks.includes(c.track));
 const totalS0InTracks = trackRows.filter(c => isSeason0Calibration(c.track, c.submittedAt)).length;
 const rows=trackRows.filter(c=>{
  const s0 = isSeason0Calibration(c.track, c.submittedAt);
  if (season === '1' && s0) return false;
  if (season === '0' && !s0) return false;
  return (kind==='all'||kind===c.evidenceKind)&&(status==='all'||(status==='pending'?['submitted','provisional','challenged','approved'].includes(c.status):status===c.status))&&(!query||[trackNames[c.track],c.title,c.claim,c.researchDirection,c.wallet,contributorName(c.githubAuthorId)].join(' ').toLowerCase().includes(query));
 });
 const selectedValue = available.get(selected);
 const trackSummaries = tracks.map(id=>available.get(id)).filter(value=>Array.isArray(value?.rows));
 const loaded = trackSummaries.length > 0;
 const coverage = trackSummaries.length === tracks.length ? 'all selected tracks' : trackSummaries.length + ' of ' + tracks.length + ' tracks';
 const requested = Number(new URLSearchParams(location.hash.split('?')[1]).get('page') ?? 1);
 const page = contributionPage(rows,requested);
 const archiveNotice = (() => {
  if (!pqFilterActive) return [];
  // The heading and intro already say when the archive is shown. Otherwise one small link, after the list.
  if (season === '1' && totalS0InTracks > 0 && (selected === initiativeScope || initiativeIds.includes(selected))) {
   const box = el('p', undefined, 'fine archive-note');
   box.append(link('Season 0 archive: ' + totalS0InTracks + ' pre-launch ' + (totalS0InTracks === 1 ? 'record' : 'records'), '#/contributions?track=' + selected + '&season=0', 'archive-link'));
   return [box];
  }
  return [];
 })();
 const count = trackSummaries.reduce((n,value)=>n+BigInt(value.count),0n);
 const known = trackSummaries.reduce((n,value)=>n+value.rows.length,0);
 const partial = BigInt(known) < count || trackSummaries.length < tracks.length;
 $('contributions').replaceChildren(...(page.items.length ? page.items.map(recordRow) : [el('p',loaded ? (season === '0' ? (partial ? 'No Season 0 archive records in the loaded slice — load earlier records above.' : 'No pre-launch Season 0 archive records on this track.') : selectedValue?.count === '0' ? 'This track has no registered submissions yet.' : 'No matching contributions in the loaded records.') : 'Waiting for research records.','empty')]), ...archiveNotice);
 $('feed-pages').hidden = page.pages < 2;
 $('page-position').textContent = 'Page '+page.number+' of '+page.pages;
 for (const [id,number] of [['previous-page',page.number-1],['next-page',page.number+1]]) {
  const button = $(id);
  button.disabled = number < 1 || number > page.pages;
  button.onclick = () => { location.hash = feedLocation(number); };
 }
 const extent = partial ? ' · '+known+' of '+fmt(count)+' records loaded'+(tracks.length>1?' across '+coverage:'') : '';
 const range = page.items.length ? (page.start+1)+'–'+(page.start+page.items.length)+' of ' : '';
 $('results-count').textContent = loaded ? range+rows.length+' matching contribution'+(rows.length===1?'':'s')+extent : 'Reading research ledgers…';
 const stale = covered.filter(id => tracks.includes(id)).filter(id => id === 'p-vs-np' ? (currentView?.unavailable || (currentView?.mode === 'published' && !busy)) : attempted.get(id)?.failed);
 if (stale.length) $('results-count').textContent += ' · Showing saved data for ' + stale.map(id => trackNames[id]).join(', ');
}
function block(title,text){const node=el('section',undefined,'detail-block');node.append(el('h2',title));if(text)node.append(el('p',text));return node;}
function renderDetail(id,track){
 const c=withContributionHistory(activity,contributionArchive).get(track)?.rows.find(row=>row.id===id),target=$('detail'),repository=trackRepo(track);
 if(!c || (track!=='p-vs-np'&&!c.evidence)){target.replaceChildren(el('h1','Contribution not loaded.'),el('p','The ledger may still be loading, or this contribution may be outside the current page. Open the contributions view and load earlier records, then follow its link.'),link('Browse contributions',submissionsPath(track)));return;}
 const native=track==='p-vs-np' && records.find(row=>row.evidence.id===id),primary=Boolean(native),raw=native||c;
 const e=raw.evidence, hasVerdict=primary?Boolean(raw.verdict):c.hasVerdict;
 const impactReason=primary?impacts.find(row=>row.downstream===id)?.reason:c.impactReason;
 const graph=graphFor(track);
 const head=el('div',undefined,'detail-header');head.append(link(trackNames[track],'#/problems/'+track),badge(c));
 const archived = isSeason0Calibration(track, c.submittedAt);
 if(archived)head.append(el('span','Season 0 archive','badge season0'));
 head.append(contributorLink(c.githubAuthorId),el('span',c.evidenceLabel,'fine'));if(targetOf(track,c.pr))head.append(el('span','Targets '+targetOf(track,c.pr),'fine'));head.append(link('GitHub PR #'+c.pr,repository+'/pull/'+c.pr));
 const columns=el('div',undefined,'detail-grid'),left=el('div'),right=el('aside');
 const decision=block('The decision',c.reason);left.append(decision);
 if(c.status==='expired'&&!hasVerdict)decision.append(el('p','Closed without an agreed merit verdict or points. Withdrawal does not turn an undetermined consensus outcome into rejection or acceptance. A finalized undetermined review can be retried from the original wallet while the signed claim is current.'));
 if(c.formalStatement){const statement=block('The exact submitted statement');statement.classList.add('statement-block');const source=el('pre',c.formalStatement);if(c.evidenceKind==='formal'){source.className='lean';source.innerHTML=highlightLean(c.formalStatement);}statement.append(source,el('p',c.evidenceKind==='ratchet'?'The pinned equivalence checker proved this artifact equal to the reference and measured the metric shown. On chain this is a 600-character excerpt.':'Lean verification covers this statement and its definitions. Its scope is the statement shown here.'));left.append(statement);}
 for(const [key,title] of [['novelty','Claimed novelty'],['attribution','Prior work & attribution'],['limitations','Stated limitations']])if(c.context[key])left.append(block(title,c.context[key]));
 const connections=block('Research connections');
 const edges=graph.edges.filter(edge=>edge.source===id||edge.target===id);
 for(const edge of c.edges??[])if(!edges.some(item=>item.source===edge.source&&item.target===edge.target))edges.push(edge);
 if(!edges.length)connections.append(el('p','No declared dependencies or loaded downstream references.'));
 for(const edge of edges){const other=edge.source===id?edge.target:edge.source,otherNode=graph.nodes.find(n=>n.id===other),p=el('p',edge.source===id?'Builds on: ':'Used by: ');p.append(link(otherNode?.title||other,detailUrl(other,track)),el('span',` · ${edge.kind==='verified'?'verified direct proof use':'declared reference'}`));if(BigInt(edge.settledPoints)>0n)p.append(el('span',` · ${fmt(edge.settledPoints)} points to earlier work`));connections.append(p);}
 left.append(connections);
 const award=block('The point record');award.append(el('p',fmt(c.authorPoints)+(archived?' Season 0 archive points':' original author points'),'detail-score'));
 if(archived)award.append(el('p','Submitted before launch (3 Dec 2026, 18:00 UTC). Preserved permanently in the Season 0 calibration archive and excluded from current standings.'));
 award.append(el('p',c.awardBudget===null?'No settled award budget.':`${fmt(c.awardBudget)} points in the fixed result budget. ${fmt(c.returnedPoints)} unused reserved points returned to the author, already included above. ${fmt(c.settledImpactPoints)} allocated to earlier work. ${fmt(c.reservePoints)} remain reserved.`));
 if(impactReason)award.append(el('p',impactReason));right.append(award);
 if(data?.federation){award.append(el('p','This is the original award record. Later attribution corrections preserve its fixed pool and keep their own public history.'));right.append(attributionBlock(c.id,track));}
 const timeline=block('Evidence trail'),list=el('ol',undefined,'timeline');
 const steps=[['Signed submission',`Wallet bound to PR #${c.pr} at exact commit ${short(c.head)}.`],['Independent verification',c.evidenceKind==='formal'?'The submitted formal statement passed the pinned proof checker recorded in its evidence.':c.evidenceKind==='ratchet'?'The pinned equivalence checker proved the artifact equal to its reference and measured the metric.':'Research note: no formal proof verification.'],['GenLayer review',hasVerdict?c.reason:'No agreed merit verdict recorded.'],['Merge & points',c.status==='credited'?`Exact merge confirmed; ${fmt(c.authorPoints)} author points recorded.`:c.status==='expired'?'Unmerged claim withdrawn or expired. No points awarded.':c.status==='rejected'?'Research rejected. No points awarded.':'Not yet credited; no completed merge is asserted.']];
 for(const [title,description] of steps){const item=el('li');item.append(el('strong',title),el('span',description));list.append(item);}timeline.append(list);right.append(timeline);
 const provenance=block('Exact evidence'),dl=el('dl',undefined,'provenance');
 for(const [label,value,href] of [['GitHub account ID',c.githubAuthorId],['Contributor wallet',e.wallet],['Head commit',e.head,repository+'/commit/'+e.head],['Bundle hash',e.bundle_hash||e.artifact_hash],['Statement hash',e.statement_hash],['Decision evidence digest',raw.digest],['Original protocol release',e.protocol_commit],['Contribution ID',c.id]])if(value){const pair=el('div'),dd=el('dd');pair.append(el('dt',label));dd.append(href?link(value,href):el('span',value));pair.append(dd);dl.append(pair);}
 provenance.append(dl,el('p','Original evidence stays bound to its original release.'),link('Open this contribution’s review report',repository+'/blob/evidence/reports/'+encodeURIComponent(c.id)+'.json'),el('p'),link('Appeal a Studio transaction','#/appeals'));right.append(provenance);
 columns.append(left,right);target.replaceChildren(head,el('h1',c.title),el('p',c.claim,'detail-summary'),columns);
}
function svgNode(tag,attributes,text){const node=document.createElementNS('http://www.w3.org/2000/svg',tag);for(const [key,value] of Object.entries(attributes||{}))node.setAttribute(key,String(value));if(text!==undefined)node.textContent=text;return node;}
function renderGraph(){
 const graph=$('graph'),connections=$('graph-connections');
 graph.replaceChildren();connections.replaceChildren();
 const onProblem=location.hash==='#/problems/p-vs-np';
 $('graph-track').closest('label').hidden=onProblem;
 const selected=onProblem?'p-vs-np':$('graph-track').value;
 const tracks=selected==='all'?Object.keys(trackNames):[selected];
 const coverage=[];
 for(const track of tracks){
  const research=activity.get(track);
  if(!research){coverage.push(trackNames[track]+' · awaiting records');continue;}
  const source=graphFor(track);
  if(source.nodes.length)appendTrackGraph(graph,track,source);
  coverage.push(trackNames[track]+' · '+research.rows.length+' of '+research.count+' records · '+source.edges.length+' connections');
 }
 if(!graph.childElementCount)graph.append(el('p','No research records loaded for this view.','empty'));
 $('graph-coverage').textContent=coverage.join(' / ');
}
function appendTrackGraph(graph,track,source){
 // A bounded display of loaded records; node placement carries no merit or ranking.
 const nodes=source.nodes,positions=new Map(),levels=new Map();
 function level(id,trail=new Set()){if(levels.has(id))return levels.get(id);if(trail.has(id))return 0;const next=new Set(trail);next.add(id);const parents=source.edges.filter(e=>e.source===id).map(e=>e.target);const depth=Math.min(4,parents.length?1+Math.max(...parents.map(p=>level(p,next))):0);levels.set(id,depth);return depth;}
 const rows=new Map();for(const n of nodes){const depth=level(n.id),row=rows.get(depth)||0;rows.set(depth,row+1);positions.set(n.id,{x:30+depth*330,y:35+row*135});}
 const width=Math.max(640,(Math.max(...levels.values())+1)*330+30),height=Math.max(230,Math.max(...rows.values())*135+40),svg=svgNode('svg',{viewBox:`0 0 ${width} ${height}`,role:'img','aria-label':'Research dependency graph. Links below provide the same connections.'});
 svg.style.minWidth=Math.min(width,1100)+'px';
 const defs=svgNode('defs'),marker=svgNode('marker',{id:'edge-arrow-'+track,viewBox:'0 0 10 10',refX:9,refY:5,markerWidth:5,markerHeight:5,orient:'auto-start-reverse'});marker.append(svgNode('path',{d:'M 0 0 L 10 5 L 0 10 z',fill:'#bba983'}));defs.append(marker);svg.append(defs);
 for(const edge of source.edges){const from=positions.get(edge.target),to=positions.get(edge.source);if(!from||!to)continue;const x=from.x+270,y=from.y+45;svg.append(svgNode('path',{d:`M${x} ${y} C${x+40} ${y},${to.x-40} ${to.y+45},${to.x} ${to.y+45}`,fill:'none',stroke:'#bba983','stroke-width':1.5,'stroke-dasharray':edge.kind==='verified'?'none':'5 5','marker-end':'url(#edge-arrow-'+track+')'}));}
 for(const node of nodes){const p=positions.get(node.id),a=svgNode('a',{href:detailUrl(node.id,track),'aria-label':node.title+' · '+node.status});a.append(svgNode('rect',{x:p.x,y:p.y,width:270,height:90,rx:3,fill:node.status==='credited'?'#304135':'#2c2b25',stroke:'#786e58'}),svgNode('text',{x:p.x+16,y:p.y+26,fill:'#c4b89e'},node.loaded?(node.status==='credited'?'ACCEPTED & CREDITED':node.status.toUpperCase()):'DEPENDENCY NOT LOADED'));
 const words=node.title.length>49?node.title.slice(0,46)+'…':node.title;const split=words.length>27?words.lastIndexOf(' ',27):-1;const title=svgNode('text',{x:p.x+16,y:p.y+53,class:'node-title'});title.append(svgNode('tspan',{x:p.x+16,dy:0},split>0?words.slice(0,split):words),...(split>0?[svgNode('tspan',{x:p.x+16,dy:21},words.slice(split+1))]:[]));a.append(title);svg.append(a);}
 graph.append(el('h3',trackNames[track]),svg);
 for(const edge of source.edges){const from=nodes.find(n=>n.id===edge.target),to=nodes.find(n=>n.id===edge.source),p=el('p');p.append(link(to.title,detailUrl(to.id,track)),el('span',edge.kind==='verified'?' uses a verified proof from ':' references '),link(from.title,detailUrl(from.id,track)));$('graph-connections').append(p);}
}
function currentAttribution(id,track){return snapshotFor(track)?.contributions.rows.find(row=>row.record.evidence.id===id)?.attribution;}
function subjectName(subject,id){return subject==='contributor'?'Local contributor':contributorName(subject.slice(7));}
function attributionBlock(id,track){
 const section=block('Current attribution'),a=currentAttribution(id,track);
 if(!a){section.append(el('p','Current attribution is unavailable for this contribution in the bounded federation view. The original award is not substituted as its current allocation.'));return section;}
 section.append(el('p',`Revision ${a.revision} · ${fmt(a.initial_pool)} points in the fixed author pool. View dated ${snapshotFor(track).completedAt}.`));
 for(const row of a.initial_allocations)section.append(el('p',`${subjectName(row.subject,id)}: ${fmt(row.points)} points currently attributed.`));
 section.append(el('h3','Future incoming impact'));
 for(const row of a.impact_bands)section.append(el('p',`${subjectName(row.subject,id)}: ${Number(row.band)*10}% of future incoming impact.`));
 section.append(el('p','This route applies only to later incoming impact. Settled historical impact is unchanged.','fine'));
 const history=el('details',undefined,'disclosure');history.append(el('summary',`${a.corrections.length} settled attribution correction${a.corrections.length===1?'':'s'}`));
 if(!a.corrections.length)history.append(el('p','No settled corrections in this contribution’s attribution history.'));
 for(const c of a.corrections){const row=el('div',undefined,'correction-entry');row.append(el('h4',`Revision ${c.revision} · ${new Date(Number(c.at)*1000).toLocaleString()}`),el('p',c.reason),el('p','Before: '+c.before.map(x=>`${subjectName(x.subject,id)} ${fmt(x.points)}`).join('; ')),el('p','After: '+c.after.map(x=>`${subjectName(x.subject,id)} ${fmt(x.points)}`).join('; ')),el('p','Future impact: '+c.impact_bands.map(x=>`${subjectName(x.subject,id)} ${Number(x.band)*10}%`).join('; ')),link(c.case,'#/federation'));history.append(row);}
 section.append(history);return section;
}
// Editorial titles apply to these exact registered records. New sources display their own theorem names.
const registeredTitles = new Map([
 ['5878a3855747f3cdff49c82d3007ca29981a771da879b1da82ed48908dd818aa', 'A four-cube identity for 24xyz'],
 ['1b2122f52e9b588d48a8c93a4445a550bfeb3a20d7dd0abc78c272f630f5b450', 'Selected edges after excluding one vertex'],
 ['940ed77cf7b8373f315fed5eaf412ebb1cb8d8748d7c00c1b53492b5ff23407d', 'High-degree vertices in minimum vertex covers'],
 ['c1ebb2e15003f93910224ceb6b35a55c7d39856cb1e2fb1c043e684ad0479ae8', 'Evaluating a polynomial along a line at t = 1'],
 ['64c4c58d1e4f048bb187c4f5c4ef5694bfae14c0e3e0585a7afadae90a02d38a', 'Adding zero to a natural number'],
]);

function renderRegisteredSources(snapshot,track) {
 const repository=trackRepo(track);
 const list = $('federation-sources');
 const opened = new Set([...list.querySelectorAll('details[open]')].map(row => row.id));
 const focused = list.contains(document.activeElement) ? document.activeElement : null;
 const focusedId = focused?.closest('details')?.id;
 const rows = snapshot.sources.rows.map(source => {
  const e = source.evidence;
  const row = el('details', undefined, 'registered-source');
  row.id = source.id;
  row.open = opened.has(source.id);
  const summary = el('summary');
  const name = el('span', undefined, 'source-name');
  name.append(el('span', registeredTitles.get(source.source_hash) ?? e.theorem, 'source-title'),
              el('span', e.repository + ' · PR #' + e.pr, 'source-meta'));
  const mark = el('span', undefined, 'source-toggle');
  mark.setAttribute('aria-hidden', 'true');
  summary.append(name, el('span', contributorName(String(e.github_author_id)), 'source-byline'), mark);
  row.append(summary);
  const body = el('div', undefined, 'source-body');
  const code = el('div', undefined, 'source-code');
  const pre = el('pre');
  pre.append(el('code', e.statement));
  code.append(el('h4', 'Registered Lean text'), el('code', e.theorem, 'source-identifier'), pre);
  const evidence = el('div', undefined, 'source-evidence');
  const roles = {formalization: 'Formalization', discovery: 'Declared discovery', unknown: 'Source account'};
  const by = el('p', roles[e.origin] + ' · ');
  by.append(contributorLink(String(e.github_author_id)));
  evidence.append(el('h4', 'Attribution'), by, el('p', e.attribution_basis));
  const links = el('p', undefined, 'source-links');
  links.append(link('Source file', e.source_url), link('Pull request #' + e.pr, 'https://github.com/' + e.repository + '/pull/' + e.pr));
  evidence.append(links);
  const integrations = snapshot.contributions.rows.filter(({record}) =>
   record.evidence.provenance.sources.some(ref => ref.reference === e.source_url));
  evidence.append(el('h4', 'Local integrations'));
  if (!integrations.length) evidence.append(el('p', 'None in the loaded records.'));
  for (const {record} of integrations) {
   const item = el('p');
   item.append(link(record.evidence.id, detailUrl(record.evidence.id,track)),
               el('span', ' · ' + record.status + ' · ' + record.evidence.provenance.mode + ' · '),
               link('PR #' + record.evidence.pr, repository + '/pull/' + record.evidence.pr));
   evidence.append(item);
  }
  const pins = el('details', undefined, 'source-pins');
  pins.id = 'pins-' + source.id;
  pins.open = opened.has(pins.id);
  pins.append(el('summary', 'Exact provenance'));
  for (const [label, value] of [['License', e.license], ['Repository ID', e.repository_id], ['GitHub author ID', e.github_author_id],
      ['Commit', e.commit], ['File', e.path], ['Blob', e.blob_sha], ['Content SHA256', e.content_sha256],
      ['Registration', source.id], ['Source hash', source.source_hash]]) {
   pins.append(el('code', label + ' · ' + value));
  }
  evidence.append(pins);
  body.append(code, evidence);
  row.append(body);
  return row;
 });
 list.replaceChildren(...(rows.length ? rows : [el('p', 'No external sources in this view.', 'empty')]));
 if (focusedId) {
  const owner = document.getElementById(focusedId);
  const target = focused.tagName === 'A' ? [...(owner?.querySelectorAll('a') ?? [])].find(a => a.href === focused.href)
                                        : owner?.querySelector(':scope > summary');
  target?.focus({preventScroll: true});
 }
}

function renderFederation(){
 if(!data?.federation)return;
 const track=$('federation-track').value,snapshot=snapshotFor(track);
 $('federation-status').textContent=snapshot?trackNames[track]+' · finalized records as of '+new Date(snapshot.completedAt).toLocaleString():trackNames[track]+' · awaiting verified records';
 if(!snapshot){
  for(const id of ['federation-coverage','federation-sources','federation-authors','federation-cases','federation-corrections','federation-points'])$(id).replaceChildren();
  $('credited-external-authors').hidden=true;return;
 }
 const coverage=federationCoverage(snapshot,researchFor(track));
 $('federation-coverage').textContent=`${snapshot.sources.rows.length} of ${snapshot.sources.total} sources · ${snapshot.authors.rows.length} of ${snapshot.authors.total} external authors · ${snapshot.cases.rows.length} of ${snapshot.cases.total} attribution cases · ${snapshot.contributions.rows.length} of ${snapshot.contributions.total} local records. ${coverage.label}`;
 const totals = $('federation-points');
 totals.hidden = BigInt(snapshot.state.total_points) === 0n;
 totals.textContent = fmt(snapshot.state.total_points) + ' points attributed' +
  (BigInt(snapshot.state.unclaimed_points) > 0n ? ' · ' + fmt(snapshot.state.unclaimed_points) + ' unclaimed' : '');
 renderRegisteredSources(snapshot,track);
 const authors = snapshot.authors.rows.filter(author => BigInt(author.initial_points) + BigInt(author.impact_points) > 0n);
 $('credited-external-authors').hidden = authors.length === 0;
 const creditRows = authors.map(author => {
  const row = el('div', undefined, 'external-credit-row');
  const total = BigInt(author.initial_points) + BigInt(author.impact_points);
  const components = [[author.initial_points, 'initial'], [author.impact_points, 'later impact'], [author.unclaimed_points, 'unclaimed']]
   .filter(([amount]) => BigInt(amount) > 0n).map(([amount, label]) => fmt(amount) + ' ' + label);
  const amounts = el('div');
  amounts.append(el('strong', fmt(total) + ' points'), el('span', components.join(' · '), 'source-meta'));
  const person = el('div');
  person.append(contributorLink(String(author.github_author_id)));
  const account = el('details', undefined, 'source-pins');
  account.append(el('summary', 'Account details'), el('code', 'GitHub account ' + author.github_author_id),
                 el('code', author.claimed_wallet ?? 'Wallet unclaimed'), el('code', 'Registered sources · ' + author.sources.length));
  person.append(account);
  row.append(person, amounts);
  return row;
 });
 $('federation-authors').replaceChildren(...creditRows);
 const cases=snapshot.cases.rows.map(c=>{const row=el('article',undefined,'federation-card');const label=c.status==='expired'?'Review expired · no attribution change':c.status==='settled'?(c.verdict?.apply?'Correction settled':'Reviewed · no attribution change'):`Attribution ${c.status}`;row.append(el('span',label,'badge'),el('h3',c.id),link('Local contribution '+c.target,detailUrl(c.target,track)),el('p',c.request.claim),el('p',c.status==='expired'?'The review deadline elapsed. Credit and future routing retain their last settled allocation; any earlier provisional verdict was not applied.':c.verdict?.reason||'No agreed attribution verdict recorded.'),el('p',`Round ${c.round} · proposed against revision ${c.revision}`,'fine'));if(c.status!=='expired'&&c.verdict?.apply){row.append(el('p','Initial pool: '+c.verdict.initial_bands.map(x=>`${subjectName(x.subject,c.target)} ${Number(x.band)*10}%`).join('; ')),el('p','Future incoming impact: '+c.verdict.impact_bands.map(x=>`${subjectName(x.subject,c.target)} ${Number(x.band)*10}%`).join('; ')));}for(const s of c.request.sources){const found=snapshot.sources.rows.find(row=>row.id===s.id);row.append(found?link(found.evidence.theorem,found.evidence.source_url):el('p',`Source ${s.id} is outside this source page.`));}const history=el('details',undefined,'source-pins');history.append(el('summary','Case history'));for(const h of c.history)history.append(el('p',`${h.event} · ${new Date(Number(h.at)*1000).toLocaleString()}`));row.append(history);return row;});
 $('federation-cases').replaceChildren(...(cases.length?cases:[el('p','No attribution cases registered in this native view.','empty')]));
 const corrected=snapshot.contributions.rows.filter(row=>row.attribution&&Number(row.attribution.revision)>0);
 $('federation-corrections').replaceChildren(...(corrected.length?corrected.map(row=>{const box=attributionBlock(row.record.evidence.id,track);box.prepend(link(row.record.evidence.id,detailUrl(row.record.evidence.id,track)));return box;}):[el('p','No corrected contributions in the loaded local page. Earlier corrections may lie outside this page.','empty')]));
}
function renderFederationLeaderboard(){
 const selected=$('ranking-track').value,tracks=submissionTracks(selected);
 const scopes=tracks.map(scopeForStandings);
 const {rows,missing}=trackStandings(scopes),tbody=$('leaderboard');
 tbody.replaceChildren();
 for(const row of rows){
  const tr=el('tr'),person=el('td',undefined,'contributor');
  person.append(contributorLink(row.id));
  tr.append(el('td',String(row.rank)),person,...['initial_points','impact_points','points','unclaimed_points'].map(field=>el('td',fmt(row[field]),'numeric')));
  tbody.append(tr);
 }
 if(!rows.length){
  const emptyLabel = missing.length
   ? 'Waiting for complete, matching account and contribution totals for '+missing.map(id=>trackNames[id]).join(', ')+'.'
   : 'No points have been awarded on the selected ledgers.';
  const tr=el('tr'),td=el('td',emptyLabel);
  td.colSpan=6;tr.append(td);tbody.append(tr);
 }
 $('ranking-status').textContent=missing.length?(selected==='all'||selected===initiativeScope?'Combined ranks appear when all track ledgers reconcile.':'Rankings appear when this track’s totals reconcile.'):scopes.map(({track,attribution})=>trackNames[track]+' · '+new Date(attribution.completedAt).toLocaleString()).join(' / ');
 $('reserve-status').textContent=missing.length?'':fmt(scopes.reduce((sum,{attribution})=>sum+BigInt(attribution.state.total_reserved_points),0n))+' points reserved for earlier work in this selection.';
}
function renderLeaderboard(){
 if(data?.federation){renderFederationLeaderboard();return;}
 const coverage=accountView?.snapshot&&currentView?.snapshot?githubAccountsCoverage(accountView.snapshot,currentView.snapshot):null;
 const rows=(accountView?.snapshot?.accounts||[]).filter(row=>BigInt(row.points)>0n).sort((a,b)=>BigInt(a.points)===BigInt(b.points)?a.github_author_id.localeCompare(b.github_author_id):BigInt(a.points)>BigInt(b.points)?-1:1),tbody=$('leaderboard');tbody.replaceChildren();
 let rank=0,previous;
 rows.forEach((row,index)=>{if(row.points!==previous)rank=index+1;previous=row.points;const tr=el('tr'),person=el('td',undefined,'contributor');person.append(contributorLink(row.github_author_id));
  person.append(el('span',row.login?`Name verified on chain ${new Date(Number(row.username_checked_at)*1000).toLocaleString()}`:'Username verification pending','identity-date'));
  const wallets=model?.contributorLeaderboard.find(item=>item.githubAuthorId===row.github_author_id)?.wallets||[];
  const details=el('details',undefined,'wallet-details');details.append(el('summary',`${row.wallet_count} signing wallet${Number(row.wallet_count)===1?'':'s'}`),el('span',`GitHub account ID ${row.github_author_id}`));for(const wallet of wallets)details.append(el('code',wallet));if(wallets.length<Number(row.wallet_count))details.append(el('span','Some wallet addresses belong to earlier contributions outside this page.'));person.append(details);
  tr.append(el('td',coverage?.ranked?String(rank):'—'),person,el('td',fmt(row.author_points),'numeric'),el('td',fmt(row.impact_points),'numeric'),el('td',fmt(row.points),'numeric'));tbody.append(tr);});
 if(!rows.length){const tr=el('tr'),td=el('td',accountView?.snapshot?'No earned points in the account ledger.':accountView?.mode==='unavailable'||!data.githubAccounts?'GitHub account ledger unavailable.':'Reading the GitHub account ledger…');td.colSpan=5;tr.append(td);tbody.append(tr);}
 $('ranking-status').textContent=coverage?coverage.label:accountView?.snapshot?'Research records are unavailable for comparison. Account amounts are dated and no ranks are shown.':'GitHub account credit is being read from its on-chain ledger. Rankings are unavailable until it is verified.';
}
function renderAll(){
 const snapshot=currentView.snapshot;model=buildResearchView({records,impacts,count:snapshot.count,points:snapshot.points});
 activity.set('p-vs-np', {count:String(snapshot.count),earned:String(snapshot.points.total_awarded),
  upstream:String(snapshot.points.total_impact_points),checkedAt:snapshot.completedAt,
  rows:model.contributions.map((c, i) => ({...c, submittedAt:records[i].evidence.claim_comment_created_at}))});
 $('count').textContent=fmt(snapshot.count);$('total').textContent=fmt(snapshot.points.total_awarded);$('impact').textContent=fmt(snapshot.points.total_impact_points);
 if(!data.federation)$('reserve-status').textContent=`${fmt(snapshot.points.total_award_budgets)} points in accepted result budgets; ${fmt(snapshot.points.total_reserved_points)} points awaiting attribution settlement.${data.deployment.predecessor?' Carried points are counted once.':''}`;
 renderFeed();renderGraph();renderLeaderboard();renderFederation();route();
}
async function publishedFederation(track='p-vs-np'){const primary=track==='p-vs-np';const response=await fetch(siteFile(primary?'./federation-snapshot.json':'./tracks/'+track+'/federation.json'),{cache:'no-store',signal:AbortSignal.timeout(8000)});if(!response.ok||Number(response.headers.get('content-length'))>FEDERATION_BYTE_LIMIT)throw Error('Published federation snapshot unavailable');const text=await response.text();if(new TextEncoder().encode(text).length>FEDERATION_BYTE_LIMIT)throw Error('Published federation snapshot too large');return validateFederationSnapshot(JSON.parse(text),primary?data:data.trackProblems[track]);}
async function refreshFederation(){
 if(federationBusy||!data?.federation||data.preview)return;federationBusy=true;
 try{federationView=await chooseFederationView({loadLive:()=>collectFederationSnapshot({problem:data,read}),loadPublished:publishedFederation,current:federationView});
  renderIdentities();renderFederation();renderLeaderboard();
 }catch(error){console.warn('Federation view failed',error);renderFederation();}
 finally{federationBusy=false;}
}
async function refreshTrackAttribution(track, savedOnly=false){
 const problem=data?.trackProblems?.[track];
 // A track that publishes no attribution snapshot (a ResearchV6 ledger) has none to fetch or capture.
 if(!problem||problem.federation!==true||refreshingAttribution.has(track))return;
 refreshingAttribution.add(track);
 try{
  const prior=secondaryAttribution.get(track);
  if(!savedOnly&&prior&&federationCoverage(prior,researchFor(track)).sourceMatches){
   const state=await trackReads[track]('get_federation_state');
   if(String(state.state_revision)===String(prior.state.state_revision))return;
  }
  const snapshot=savedOnly?await publishedFederation(track):await collectFederationSnapshot({problem,read:trackReads[track]});
  secondaryAttribution.set(track,snapshot);updateTrackViews();
 }catch(error){console.warn('Attribution unavailable for '+track,error.message);}
 finally{refreshingAttribution.delete(track);}
}
async function publishedAccounts(){const response=await fetch(siteFile('./github-accounts-snapshot.json'),{cache:'no-store',signal:AbortSignal.timeout(8000)});if(!response.ok||Number(response.headers.get('content-length'))>GITHUB_ACCOUNTS_BYTE_LIMIT)throw Error('Published account snapshot unavailable');const text=await response.text();if(new TextEncoder().encode(text).length>GITHUB_ACCOUNTS_BYTE_LIMIT)throw Error('Published account snapshot too large');return validateGitHubAccountsSnapshot(JSON.parse(text),data.githubAccounts);}
async function refreshAccounts(){
 if(accountBusy||!data?.githubAccounts||data.preview)return;accountBusy=true;
 if(accountView?.mode==='published')$('accounts-status').textContent=githubAccountsSnapshotLabel(accountView.snapshot,{refreshing:true});
 try{
  accountView=await chooseGitHubAccountsView({loadLive:()=>collectGitHubAccountsSnapshot({deployment:data.githubAccounts,read:accountRead}),loadPublished:publishedAccounts,current:accountView});
  if(accountView.snapshot){identities.clear();for(const user of accountView.snapshot.accounts)if(user.login)identities.set(user.github_author_id,user);}renderIdentities();
  $('accounts-status').textContent=accountView.mode==='published'?githubAccountsSnapshotLabel(accountView.snapshot):accountView.mode==='live'?`${accountView.unavailable?'Live account refresh unavailable. Keeping the prior view from':'Finalized account views checked'} ${accountView.snapshot.completedAt}. Username checks have their own dates above.`:'The on-chain profile list is unavailable. Public GitHub profiles can still supply display names.';
 }catch(error){console.warn('GitHub account view failed',error);$('accounts-status').textContent='Could not verify the GitHub account ledger. Previously displayed names and points may be stale.';}
 finally{accountBusy=false;}
}
async function published(){const response=await fetch(siteFile('./ledger-snapshot.json'),{cache:'no-store',signal:AbortSignal.timeout(8000)});if(!response.ok||Number(response.headers.get('content-length'))>SNAPSHOT_BYTE_LIMIT)throw Error('Published snapshot unavailable');const bytes=await response.text();if(new TextEncoder().encode(bytes).length>SNAPSHOT_BYTE_LIMIT)throw Error('Published snapshot too large');return validateOpenSnapshot(JSON.parse(bytes),data);}
async function showPublishedViews(){
 // Static copies are validated independently. They remain explicitly dated
 // while the larger sequential native refresh runs through the shared queue.
 const [research,accounts,federation]=await Promise.allSettled([
  published().then(snapshot=>{buildResearchView({records:snapshot.records,impacts:snapshot.impacts,count:snapshot.count,points:snapshot.points});return snapshot;}),
  data.githubAccounts?publishedAccounts():null,data.federation?publishedFederation():null,
 ]);
 if(research.status==='fulfilled'){
  currentView={mode:'published',snapshot:research.value};records=[...research.value.records];impacts=[...research.value.impacts];nextEnd=0;
  $('status').textContent=openSnapshotLabel(research.value,{refreshing:true});
 }
 if(accounts.status==='fulfilled'&&accounts.value){
  accountView={mode:'published',snapshot:accounts.value};identities.clear();
  for(const user of accounts.value.accounts)if(user.login)identities.set(user.github_author_id,user);
  $('accounts-status').textContent=githubAccountsSnapshotLabel(accounts.value,{refreshing:true});
 }
 if(federation.status==='fulfilled'&&federation.value){
  federationView={mode:'published',snapshot:federation.value};
 }
 if(currentView?.snapshot)renderAll();else{renderLeaderboard();renderFederation();route();}
}
async function refresh(){
 if(busy||!data||data.preview)return;busy=true;$('refresh').disabled=true;$('older').disabled=true;$('status').textContent=currentView?.mode==='published'?openSnapshotLabel(currentView.snapshot,{refreshing:true}):'Reading finalized research records…';
 try{const view=await chooseOpenLedgerView({loadLive:()=>collectOpenSnapshot({problem:data,read}),loadPublished:published,current:currentView});
  if(view.changed){const candidateRecords=view.snapshot.records,candidateImpacts=view.snapshot.impacts;buildResearchView({records:candidateRecords,impacts:candidateImpacts,count:view.snapshot.count,points:view.snapshot.points});currentView=view;records=[...candidateRecords];impacts=[...candidateImpacts];nextEnd=view.mode==='live'?view.snapshot.offset:0;renderAll();}else currentView=view;
  if(view.mode==='unavailable')renderActivity('p-vs-np',true);
  if(view.mode==='published')$('status').textContent=openSnapshotLabel(view.snapshot);
  else if(view.mode==='live')$('status').textContent=view.unavailable?`Live refresh unavailable. Keeping the last successful view from ${view.snapshot.completedAt}; these records may be stale.`:`Live finalized views · checked ${new Date(view.snapshot.completedAt).toLocaleString()} · read interval ${view.snapshot.startedAt}–${view.snapshot.completedAt}. Not an atomic snapshot.`;
  else $('status').textContent='Live ledger and validated published snapshot unavailable. No example records have been substituted.';
 }catch(error){console.warn('Research ledger read failed',error);$('status').textContent='Could not verify the research view. Any previously displayed records may be stale.';}finally{
  try{await refreshAccounts();await refreshFederation();for(const id of Object.keys(otherTrackContracts))await refreshTrackAttribution(id);}
  finally{busy=false;$('refresh').disabled=false;$('older').disabled=false;renderFeed();}
 }
}
async function earlier(){
 if(busy||!nextEnd||currentView?.mode!=='live')return;busy=true;$('older').disabled=true;$('refresh').disabled=true;
 try{const start=Math.max(0,nextEnd-12),page=await read('list_contributions',[start,nextEnd-start]);if(!Array.isArray(page.items)||page.items.length!==nextEnd-start||new Set(page.items).size!==page.items.length||Number(page.total)!==Number(currentView.snapshot.count)||Number(await read('count_contributions'))!==Number(currentView.snapshot.count))throw Error('Registry changed. Refresh the ledger before loading more records.');
  const newRecords=[],newImpacts=[];for(const id of page.items){if(records.some(r=>r.evidence.id===id))throw Error('Duplicate page');const r=await read('get',[id]),impact=await read('get_impact',[id]),inheritance=await readOpenRecordInheritance(r,id,data,key=>read('get_inheritance',[key]));validateSnapshotRecord(r,impact,id,data,inheritance);newRecords.push(r);newImpacts.push(impact);}
  buildResearchView({records:[...newRecords,...records],impacts:[...newImpacts,...impacts],count:currentView.snapshot.count,points:currentView.snapshot.points});records.unshift(...newRecords);impacts.unshift(...newImpacts);nextEnd=start;renderAll();$('status').textContent=`Live records expanded at ${new Date().toLocaleString()}. Global totals were read at ${currentView.snapshot.completedAt}; records are not an atomic snapshot. Refresh if totals do not reconcile.`;
 }catch(error){$('status').textContent='Could not load earlier records. '+String(error.message).slice(0,180);}finally{busy=false;$('older').disabled=false;$('refresh').disabled=false;}
}
function feedLocation(page = 1) {
 const params = new URLSearchParams();
 for (const [key,id] of [['track','filter-track'],['status','filter-status'],['kind','filter-kind']]) {
  if ($(id).value !== 'all') params.set(key,$(id).value);
 }
 const tr = $('filter-track').value;
 const pqActive = tr === 'all' || tr === initiativeScope || initiativeIds.includes(tr);
 if (pqActive) {
  const s = $('filter-season').value;
  const def = tr === 'all' ? 'all' : '1';
  if (s !== def) params.set('season', s);
 }
 if ($('search').value.trim()) params.set('q',$('search').value.trim());
 if (page > 1) params.set('page',String(page));
 return '#/contributions' + (params.size ? '?'+params : '');
}
$('filters').addEventListener('submit',event=>event.preventDefault());
for(const id of ['search','filter-status','filter-kind','filter-track','filter-season'])$(id).addEventListener('input',(ev)=>{
 if (ev.target.id === 'filter-track') {
  const tr = $('filter-track').value;
  if (tr === initiativeScope || initiativeIds.includes(tr)) {
   if ($('filter-season').value === 'all') $('filter-season').value = '1';
  } else {
   $('filter-season').value = 'all';
  }
 }
 if(submissionsScope(location.hash.slice(1)) !== null) {
  const href = feedLocation();
  history.replaceState(null,'',href);
  lastAgentRoute = href.slice(1);
  returnToFeed = href;
  route();
 } else {
  renderFeed();
 }
});
$('graph-track').addEventListener('change',renderGraph);
$('ranking-track').addEventListener('change',()=>{
 const selected=$('ranking-track').value;
 if(location.hash.split('?')[0]==='#/leaderboard') location.hash='#/leaderboard'+(selected==='all'?'':'?track='+selected);
 renderLeaderboard();
});
$('federation-track').addEventListener('change',renderFederation);
const feedRefreshInterval = 5 * 60 * 1000;
let lastFeedRefresh = Date.now();

async function refreshFeed() {
 if (!data || data.preview || !trackReads || $('refresh-feed').disabled) return;
 lastFeedRefresh = Date.now();
 $('refresh-feed').disabled = true;
 try { await Promise.all([refresh(), ...Object.keys(otherTrackContracts).map(track => loadActivity(track, true))]); }
 finally { $('refresh-feed').disabled = false; renderFeed(); }
}
function refreshVisibleFeed() {
 if (!document.hidden && (['', '#/', '#/problems', '#/contributions','#/graph','#/federation','#/leaderboard'].includes(location.hash)||location.hash.startsWith('#/contributions/')||location.hash.startsWith('#/leaderboard?')||location.hash.startsWith('#/contributions?')||location.hash.startsWith('#/problems/'))
     && Date.now() - lastFeedRefresh >= feedRefreshInterval) void refreshFeed();
}
$('refresh-feed').addEventListener('click', refreshFeed);
document.addEventListener('visibilitychange', refreshVisibleFeed);
window.addEventListener('hashchange', refreshVisibleFeed);
window.setInterval(refreshVisibleFeed, feedRefreshInterval);
$('refresh').addEventListener('click',refresh);$('older').addEventListener('click',earlier);
$('copy').addEventListener('click',async()=>{try{await navigator.clipboard.writeText($('agent-instructions').value);$('copy-status').textContent='Copied. Paste the instructions into a new coding task.';}catch{$('agent-instructions').focus();$('agent-instructions').select();$('copy-status').textContent='Select and copy the instructions above, or share the full guide.';}});
route();
try{
 const response=await fetch(siteFile('./problem.json'));if(!response.ok)throw Error('Reviewed configuration unavailable');data=await response.json();
 for(const label of data.profileLabels??[])if(validProfileLabel(label))githubLabels.set(label.id,label);
 const d=data.deployment;
 $('pnp-history').hidden=false;
 for(const h of d.legacyLedgers){const p=el('p',h.description+' ');p.append(link('Historical contract',`https://studio.genlayer.com/contracts?import-contract=${h.address}`));$('history').append(p);}
 if(d.predecessor){const p=el('p','The predecessor’s records and points were carried once into this ledger. ');p.append(link('Original contract',`https://studio.genlayer.com/contracts?import-contract=${d.predecessor.address}`));$('history').append(p);}
 $('release').textContent=`Active contract ${d.contract}. Reviewed tools ${data.descriptor.protocol.commit}. Presentation ${data.presentation?.commit||"not recorded"}. Public branding does not change the signed protocol domain.`;
 if(data.federation===true){$('federation-nav').hidden=false;$('unclaimed-heading').hidden=false;$('author-points-heading').textContent='Initial credit';}
 for (const [id, value] of Object.entries(data.trackActivity ?? {})) {
  if (getProblemTrack(id) && value.ledger === deployments[id].ledger) activity.set(id, value);
 }
 if(data.githubAccounts){validateGitHubAccountsDeployment(data.githubAccounts,data);$('accounts-contract').href=`https://studio.genlayer.com/contracts?import-contract=${data.githubAccounts.contract}`;$('accounts-contract').hidden=false;}
 ({read,accountRead,trackReads}=createDashboardReaders({client:createClient({chain:studionet}),contract:d.contract,accountsContract:data.githubAccounts?.contract,trackContracts:otherTrackContracts}));
 if (!data.preview) {
  void publishedArchive(siteFile('./contribution-archive.json'), 30000).then(archive => {
   contributionArchive = archive; archiveSettled = true;
   // A track page drawn before the archive arrived is waiting on it for its totals and standings.
   for (const id of Object.keys(otherTrackContracts)) renderActivity(id, attempted.get(id)?.failed);
   updateTrackViews();
  });
  followInitiativeActivity(trackReads);
 }
 void loadRatchets();
 route(); renderFeed();
 if(data.preview){$('status').textContent='Local design preview. Live reads are disabled and no example results are presented as research.';$('refresh').disabled=true;route();}else{
  busy=true;$('refresh').disabled=true;$('older').disabled=true;await Promise.all([showPublishedViews(),...Object.keys(otherTrackContracts).map(id=>refreshTrackAttribution(id,true))]);busy=false;await refresh();
 }
}catch(error){for(const id of Object.keys(deployments))renderActivity(id,true);renderRatchets(ratchetSeries(ratchetTrack?.ratchets),'unavailable');console.warn('Configuration failed',error);$('status').textContent='Reviewed configuration unavailable. The contribution guide is still available; live records cannot be displayed.';$('refresh').disabled=true;}
