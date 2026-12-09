import {initiativeIds, isSeason0Calibration} from './initiative-activity.mjs';
import {validProfileLabel,validGitHubLogin} from './profile-labels.mjs';

// The short track names the initiative page uses everywhere.
const names = {'post-quantum-signatures':'Post-Quantum Signatures','keccak-proving':'Keccak Optimization','verified-ethereum':'Protocol Soundness','pq-evm-blueprints':'On-Chain Blueprints','pq-ratchets':'EVM & Circuit Ratchets','pq-theory':'Cryptographic Theory'};
// Editorial summaries are tied to the exact reviewed submission revision.
const signatures = {
  'pr-90-48c81a2c974e-6346fceb4626': ['Hash-chain encodings for up to 1,000 uses', 'A Lean-checked construction covers every 256-bit digest. Its 1,000-use example takes 324,252,013 chains in the track’s reuse model.'],
  'pr-91-6f7fea29be94-f7cff0fb4c39': ['The cheapest average check in the 66-chain model', 'An earlier encoding averaged about 441.874 hash steps. This computer-assisted research note finds that the encoding reaches the minimum for 66 chains of 16 positions.'],
  'pr-92-23202c7279fa-f252a0ee3b76': ['The cost of fitting one more codeword into a hash-chain encoding', 'Once the largest set of mutually incomparable codewords is full, adding another creates comparable pairs. This research note gives the exact trade-off in the two-position model.'],
};
const escape = text => String(text).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const validId = id => typeof id === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,99}$/.test(id);
const validAuthor = id => typeof id === 'string' && /^[1-9][0-9]{0,15}$/.test(id);
const positive = value => Number.isSafeInteger(value) && value > 0;
const nonNegative = value => Number.isSafeInteger(value) && value >= 0;
const shortDate = value => new Date(value).toLocaleDateString('en-GB',{day:'numeric',month:'short',timeZone:'UTC'});

export function initiativeProgress(feeds, profiles = []) {
  const handles = new Map(profiles.filter(validProfileLabel).map(p=>[p.id,p.login]));
  const results = [], authors = new Map(), times = [];
  let complete = true, pending = 0, season0Submissions = 0, season0Proofs = 0;
  for (const track of initiativeIds) {
    const feed = feeds[track];
    if (!Array.isArray(feed?.rows) || !Number.isFinite(Date.parse(feed.checkedAt))) { complete = false; continue; }
    times.push(Date.parse(feed.checkedAt));
    const unique = new Map(feed.rows.map(r => [r.id,r]));
    const tailCount = Number.isSafeInteger(feed.offset) && feed.offset > 0
      ? Math.max(0, Number(feed.count) - feed.offset)
      : feed.rows.length;
    const tailRows = tailCount < feed.rows.length ? feed.rows.slice(-tailCount) : feed.rows;
    const crossedIntoSeason0 = tailRows.some(r => isSeason0Calibration(track, r.submittedAt));
    if ((unique.size !== Number(feed.count) && !crossedIntoSeason0) || unique.size !== feed.rows.length) complete = false;
    const unloadedSeason0 = crossedIntoSeason0 && Number(feed.count) > unique.size ? Number(feed.count) - unique.size : 0;
    season0Submissions += unloadedSeason0;
    for (const row of unique.values()) {
      if (isSeason0Calibration(track, row.submittedAt)) {
        season0Submissions++;
        if (row.status === 'credited' && row.evidenceKind === 'formal') season0Proofs++;
        continue;
      }
      if (['submitted','provisional','challenged','approved'].includes(row.status)) pending++;
      if (row.status !== 'credited') continue;
      const author = row.githubAuthorId;
      if (validAuthor(author)) {
        const account = authors.get(author) ?? {id:author,login:handles.get(author),count:0,tracks:[]};
        account.count++;
        if (!account.tracks.includes(track)) account.tracks.push(track);
        authors.set(author,account);
      } else complete = false;
      if (validId(row.id) && row.title && Number.isFinite(Date.parse(row.submittedAt))) {
        results.push({track,id:row.id,title:row.title,submittedAt:row.submittedAt,formal:row.evidenceKind==='formal',login:handles.get(author)});
      }
    }
  }
  if (!times.length) return null;
  results.sort((a,b)=>Date.parse(b.submittedAt)-Date.parse(a.submittedAt) || a.track.localeCompare(b.track) || a.id.localeCompare(b.id));
  const leaders = complete ? [...authors.values()].sort((a,b)=>b.count-a.count || a.id.localeCompare(b.id)) : [];
  for (const [i,row] of leaders.entries()) row.rank = i && leaders[i-1].count===row.count ? leaders[i-1].rank : i+1;
  return {
    version:2,
    checkedAt:new Date(Math.min(...times)).toISOString(),
    complete,
    pending,
    results:results.slice(0,5),
    leaders:leaders.filter(r=>r.rank<=5),
    ...(season0Submissions ? {season0:{submissions:season0Submissions,proofs:season0Proofs}} : {}),
  };
}

export function progressMarkup(board) {
  const browse = '/#/contributions?track=ethereum-pq&amp;season=1';
  const archiveHref = '/#/contributions?track=post-quantum-signatures&amp;season=0';
  if (!board || board.version!==2 || !Number.isFinite(Date.parse(board.checkedAt)) || !Array.isArray(board.results) || !Array.isArray(board.leaders)) return '';
  const resultRows = board.results.filter(r=>Object.hasOwn(names,r.track) && validId(r.id) && Number.isFinite(Date.parse(r.submittedAt))).map(r=>{
    const summary = r.track==='post-quantum-signatures' && Object.hasOwn(signatures,r.id) ? signatures[r.id] : null;
    // One title, then one quiet line: track, kind, author, date. Only the title is a link.
    return '<li><h3><a href="/#/contributions/'+r.track+'/'+encodeURIComponent(r.id)+'">'+escape(summary?.[0] ?? r.title)+'</a></h3>'+(summary ? '<p class="result-summary">'+escape(summary[1])+'</p>' : '')+
    '<div class="result-meta">'+escape(names[r.track])+' · '+(r.formal?'Lean proof':'Research note')+(validGitHubLogin(r.login)?' · @'+escape(r.login):'')+' · <time datetime="'+new Date(r.submittedAt).toISOString()+'">'+shortDate(r.submittedAt)+'</time></div></li>';
  });
  const validLeaders = board.leaders.filter(r=>validAuthor(r.id) && positive(r.rank) && positive(r.count) && Array.isArray(r.tracks));
  const showLeaders = validLeaders.some(r => validGitHubLogin(r.login));
  const rankedRows = showLeaders ? validLeaders.map(r=>{
    const contributor = validGitHubLogin(r.login) ? '<a href="https://github.com/'+r.login+'">@'+escape(r.login)+'</a>' : '<a href="https://api.github.com/user/'+r.id+'">GitHub account '+r.id+'</a>';
    const tracks = r.tracks.filter(t=>Object.hasOwn(names,t)).map(t=>escape(names[t])).join(' · ');
    return '<li value="'+r.rank+'"><span class="initiative-rank" aria-hidden="true">'+r.rank+'</span><div>'+contributor+'<small>'+tracks+'</small></div><strong>'+r.count+'</strong></li>';
  }) : [];
  const pending = board.complete && positive(board.pending) ? ' · <a href="'+browse+'&amp;status=pending">'+board.pending+' in review</a>' : '';
  const s0 = board.season0;
  const archive = s0 && positive(s0.submissions) && nonNegative(s0.proofs)
    ? ' · <a href="'+archiveHref+'">Season 0 archive ('+s0.submissions+' pre-launch '+(s0.submissions===1?'record':'records')+')</a>'
    : '';
  return '<div class="initiative-results"><h2>Latest results</h2>'+
    (resultRows.length ? '<ol>'+resultRows.join('')+'</ol>' : '<p>Accepted results will appear here as reviews finish.</p>')+
    '<p class="progress-links"><a class="text-link" href="'+browse+'">Browse submissions</a>'+pending+archive+'</p></div>'+
    '<aside class="initiative-leaders"><h2>Leaderboard</h2>'+
    (rankedRows.length?'<p>Ranked by accepted contributions across the six tracks.</p><ol>'+rankedRows.join('')+'</ol>':
      '<p>'+(validLeaders.length?'Standings appear once contributor GitHub profiles are verified.':board.complete?'The first accepted contribution opens the leaderboard.':'Standings will appear once all track histories are available.')+'</p>')+
    '<p class="progress-links"><a class="text-link" href="/#/leaderboard?track=ethereum-pq">Full leaderboard</a></p>'+
    '<p class="result-byline">Ledger data as of <time datetime="'+new Date(board.checkedAt).toISOString()+'">'+shortDate(board.checkedAt)+' '+new Date(board.checkedAt).toISOString().slice(11,16)+' UTC</time></p></aside>';
}
