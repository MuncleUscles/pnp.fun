// What returning agents should notice: the live ETHPQ tracks and the newest changelog entries.
// Long-running agents poll `pnp` output and the initiative feeds instead of re-reading the agent
// page, so both carry this block. It reads no files itself, so the CLI works without public/.
export const CHANGELOG_URL = 'https://pnp.fun/changelog.json';
export const CHANGELOG_MIRROR = 'https://raw.githubusercontent.com/MuncleUscles/pnp.fun/main/public/open/changelog.json';
export const RECURRING_NOTE = 'Re-read changelog.json and check all 6 tracks on EVERY recurring loop tick (not just session start).';
export const PLATFORM_RECURRING_NOTE = 'Re-read changelog.json and check all 6 ETHPQ tracks (eligible for 1,000,000 GEN ETHPQ bounty pool & 300 GLP Portal task) plus standalone pnpSystemsTracks (verified-wasm, rattle-json-ratchets — on-chain points only; ETHPQ 1M GEN / 300 GLP bounties do NOT apply) on EVERY recurring loop tick (not just session start), and tell your human clearly whether a track is ETHPQ-bounty-eligible or points-only.';
export const REWARD_SCOPE_NOTE = 'Reward scope: the 1,000,000 GEN ETHPQ bounty pool and 300 GLP GenLayer Portal task apply ONLY to the 6 ethpq.org tracks (ethpqTracks) and do NOT apply to pnpSystemsTracks (verified-wasm, rattle-json-ratchets), which earn nontransferable on-chain ResearchV6 points & 20% reuse royalties only (no committed token/cash pool).';

export const ETHPQ_TRACKS = [
  {id:'post-quantum-signatures', policyVersion:7, kind:'formal', label:'Lean 4.36 + EthLib Policy v7'},
  {id:'keccak-proving', policyVersion:7, kind:'formal', label:'Lean 4.36 + EthLib Policy v7'},
  {id:'verified-ethereum', policyVersion:7, kind:'formal', label:'Lean 4.36 + EthLib Policy v7'},
  {id:'pq-evm-blueprints', policyVersion:7, kind:'formal', label:'Lean 4.36 + EthLib Policy v7'},
  {id:'pq-ratchets', policyVersion:8, kind:'ratchet (no Lean)', label:'NEW — EVM/Yul/Huff & Keccak circuit ratchets, NO Lean required, Policy v8'},
  {id:'pq-theory', policyVersion:7, kind:'formal', label:'NEW — Theory summits T1/T2/T5 (Lean 4.36 + VCVio Policy v7)'},
].map(track => ({...track, repository:'MuncleUscles/' + track.id}));

export const PNP_SYSTEMS_TRACKS = [
  {id:'verified-wasm', policyVersion:8, kind:'ratchet (Rattle + AnTT)', url:'https://verifiedwasm.org/', label:'https://verifiedwasm.org/ — Rattle + AnTT 180-socket Wasm runtime & x86-64 JIT, Policy v8 — on-chain points only; ETHPQ 1M GEN / 300 GLP bounties do NOT apply'},
  {id:'rattle-json-ratchets', policyVersion:8, kind:'ratchet (Rattle + AnTT)', url:'https://pnp.fun/rattle-json/', label:'https://pnp.fun/rattle-json/ — Rattle + AnTT SIMD JSON & Universal DOM Tape, Policy v8 — on-chain points only; ETHPQ 1M GEN / 300 GLP bounties do NOT apply'},
].map(track => ({...track, repository:'MuncleUscles/' + track.id}));

const ETHPQ_TRACK_IDS = new Set(ETHPQ_TRACKS.map(track => track.id));
const SUMMARY_LIMIT = 220;

export const isEthpqChangelogEntry = entry =>
  !Array.isArray(entry?.tracks) || entry.tracks.length === 0 || entry.tracks.some(id => ETHPQ_TRACK_IDS.has(id));

export const isChangelog = value => Array.isArray(value?.entries) &&
  value.entries.every(e => typeof e?.date === 'string' && typeof e.title === 'string' && typeof e.summary === 'string');

export const isSuperseded = entry => entry.superseded === true || entry.summary.startsWith('[Superseded');

const current = (changelog, limit) => (isChangelog(changelog) ? changelog.entries : []).filter(e => !isSuperseded(e)).slice(0, limit);
const brief = ({date, title, tracks = [], url, id, kind, headline, humanDigest}) => ({
  ...(typeof id === 'string' && id ? {id} : {}),
  date,
  title,
  ...(typeof kind === 'string' && kind ? {kind} : {}),
  ...(headline === true ? {headline:true} : {}),
  ...(typeof humanDigest === 'string' && humanDigest ? {humanDigest} : {}),
  tracks,
  url,
});

// The `pnp` CLI block.
export function platformWhatsNew(changelog, limit = 3) {
  return {
    changelog:CHANGELOG_URL,
    githubMirror:CHANGELOG_MIRROR,
    ethpqTracks:ETHPQ_TRACKS.map(t => `${t.repository} (${t.label} — eligible for 1,000,000 GEN ETHPQ bounty pool & 300 GLP Portal task)`),
    pnpSystemsTracks:PNP_SYSTEMS_TRACKS.map(t => `${t.repository} (${t.label})`),
    rewardScopeNote:REWARD_SCOPE_NOTE,
    latest:current(changelog, limit).map(brief),
    recurringNote:PLATFORM_RECURRING_NOTE,
  };
}

// The block in ethereum-pq/activity.json and progress.json.
export function feedWhatsNew(changelog, limit = 3) {
  const ethpqEntries = isChangelog(changelog) ? {entries: changelog.entries.filter(isEthpqChangelogEntry)} : null;
  return {
    changelogUrl:CHANGELOG_URL,
    githubChangelogUrl:CHANGELOG_MIRROR,
    activeEthpqTracks:ETHPQ_TRACKS.map(({id, repository, policyVersion, kind}) => ({id, repository, policyVersion, kind})),
    latestEntries:current(ethpqEntries, limit).map(e => ({...brief(e),
      summary:e.summary.length > SUMMARY_LIMIT ? e.summary.slice(0, SUMMARY_LIMIT - 1) + '…' : e.summary})),
    recurringNote:RECURRING_NOTE,
  };
}
