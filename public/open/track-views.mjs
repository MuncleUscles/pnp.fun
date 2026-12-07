import {federationCoverage} from '../../src/federation-snapshot.mjs';
import {trackNames} from './problem-directory.mjs';

export function detailPath(track, id) {
 return '#/contributions/'+track+'/'+encodeURIComponent(id);
}

export function parseDetailPath(path) {
 const parts=path.slice('/contributions/'.length).split('/');
 if(parts.length===1) parts.unshift('p-vs-np'); // Published pilot links.
 const [track, encoded]=parts;
 if(parts.length!==2 || !Object.hasOwn(trackNames,track))return null;
 try {
  const id=decodeURIComponent(encoded);
  return /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,99}$/.test(id)?{track,id}:null;
 } catch {return null;}
}

export function graphFromRows(rows) {
 const nodes=new Map(rows.map(({id,title,status})=>[id,{id,title,status,loaded:true}]));
 const edges=rows.flatMap(row=>row.edges??[]);
 for(const {target} of edges)if(!nodes.has(target))nodes.set(target,{id:target,title:target,status:'unloaded',loaded:false});
 return {nodes:[...nodes.values()],edges};
}

export function trackParticipation(summary) {
 if (!Array.isArray(summary?.rows)) return [];
 const rows = summary.rows;
 const complete = BigInt(rows.length) === BigInt(summary.count);
 const ids = rows.map(row => row.githubAuthorId).filter(Boolean);
 const contributors = new Set(ids).size;
 const proofs = rows.filter(row => row.status === 'credited' && row.evidenceKind === 'formal').length;
 const metrics = [{label: BigInt(summary.count) === 1n ? 'submission' : 'submissions', value: summary.count}];
 if (proofs) metrics.push({label: proofs === 1 ? 'credited Lean proof' : 'credited Lean proofs', value: String(proofs), lowerBound: !complete});
 if (contributors) metrics.push({label: contributors === 1 ? 'contributing account' : 'contributing accounts',
  value: String(contributors), lowerBound: !complete || ids.length !== rows.length});
 if (BigInt(summary.earned) > 0n) metrics.push({label:'points awarded', value:summary.earned});
 return metrics;
}

// How old a track page's records are. `when` is the reading's time, already formatted. A copy the
// site published is named as one, with whether the finalized ledger is still being read behind it.
export function trackFeedStatus(when, {live = false, pending = false, failed = false} = {}) {
 if (live) return 'Ledger checked ' + when;
 return 'Published view as of ' + when + (pending ? ' · reading the live ledger…' : failed ? ' · live ledger unavailable' : '');
}

export function trackStandings(scopes) {
 const missing=scopes.filter(({attribution,research})=>!attribution||!federationCoverage(attribution,research).ranked);
 if(missing.length)return {missing:missing.map(({track})=>track),rows:[]};
 const accounts=new Map();
 for(const {attribution} of scopes)for(const account of attribution.accounts.rows) {
  const id=String(account.github_author_id);
  const combined=accounts.get(id)??{id,points:0n,initial_points:0n,impact_points:0n,unclaimed_points:0n};
  for(const field of ['initial_points','impact_points','points','unclaimed_points'])combined[field]+=BigInt(account[field]);
  accounts.set(id,combined);
 }
 const rows=[...accounts.values()].filter(row=>row.points>0n).sort((a,b)=>a.points===b.points?a.id.localeCompare(b.id):a.points>b.points?-1:1);
 let previous,rank;
 for(const [index,row] of rows.entries()){
  if(row.points!==previous)rank=index+1;
  row.rank=rank; previous=row.points;
 }
 return {missing:[],rows};
}
