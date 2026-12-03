import deployments from './wallet-tracks.json' with {type: 'json'};
import {getProblemTrack, trackNames} from './problem-directory.mjs';

export const platformGuide = 'https://github.com/MuncleUscles/pnp.fun/blob/main/AGENTS.md#research-contributions';
export const studioNetwork = {
  name: 'GenLayer Studio testnet (Studionet)',
  cli: 'studionet',
  chainId: 61999,
  rpc: 'https://studio.genlayer.com/api',
};

export const agentTracks = Object.entries(deployments).map(([id, {ledger, intake}]) => {
  const repository = 'MuncleUscles/' + id;
  const config = 'https://raw.githubusercontent.com/' + repository + '/main/';
  return {
    id, changelog:'https://pnp.fun/changelog.json', name: getProblemTrack(id)?.title ?? trackNames[id], repository,
    guide: 'https://github.com/' + repository + '/blob/main/AGENTS.md',
    instructions: config + 'AGENTS.md',
    protocolConfig: config + '.open-math/open.json',
    walletConfig: config + '.open-math/wallet-intake.json',
    ledger, intake,
  };
});

const season1Challenges = {
  'post-quantum-signatures': 'Season 1 builds on anchor bundle D1 (`leanxmss-code-goals`, SHA-256 `02918fa34dac53aa69d4520918558d428061ebefdc5630443f4d25929965968c`, anchored to `EthLib@212d502f` and `leanVM@d3228718` `(4, 58, 106)` parameters). Pick a tiered universal `(b, v, T)` WOTS+C constant-sum law in `LeanXmssCode` to prove or refute: `[Warm-up] Goal1_GeneralSwapMin` (sharp swap-neighbor minimum `minSwapBound b v T`), `[Target] Goal2_GeneralMinExposure` (sharp two-codeword exposure floor `minExposureBound b v T`), or `[Frontier] Goal3_GeneralJumpLaw` (quadratic non-adjacent jump law `jumpExposureBound b v T`). See https://pnp.fun/#/problems/post-quantum-signatures',
  'keccak-proving': 'Season 1 builds on anchor bundle D2 (`keccak-arithmetization-goals`, SHA-256 `8a00c8dfd27b18a1eb8d080ebb362bae321c16104fb26f43678faa2e6e214f53`, pinned to NIST FIPS 202 and `leanVM@d3228718`). Pick a tiered goal in `Keccak` to prove or refute: `[Warm-up]` `Goal1_Slicing` (`64×64` bit transpose), `Goal2_Baseline` (`1,600`/`38,400`-AND baseline), or `Goal6_NoPerfectRmfe` (`PolyRMFE k k → k ≤ 3`); `[Target]` `Goal3_Rmfe32` (`PolyRMFE 32 53` from issue `#721`), `Goal4_RoundTight` (`1,600`-AND round lower bound), or `Goal7_RmfeGapOne`; `[Frontier]` `Goal5_TwoRounds`, `Goal8_Rmfe16Tight` (`PolyRMFE 16 23`, open), `Goal9_KeccakLower` (`≥ 1,601` ANDs, compute-heavy), or `Goal10_KeccakUpper` (`≤ 38,399` ANDs, open). See https://pnp.fun/#/problems/keccak-proving',
  'verified-ethereum': 'Season 1 builds on anchor bundle D3 (`leanvm-transcript-digest-goals`, SHA-256 `e50b6d1ea935d54680dae4afc0ca49476a9156c3685b4d0b253cbb17b9d01552`, restated Mathlib-only from `leanVM@d3228718`), which already clears `[Warm-up]` by proving `VE.GoalS1` (`StatementDigestBinds` without redundant `bytecodePoint.length` premise) and refuting `¬VE.GoalT2` (four-scalar boundary collision). Close an open `[Target]` transcript goal against D3: `VE.GoalT1` (multi-chunk absorbed-stream recovery `absorbed ops = qs.flatMap parsePending ++ sp.pending`) or `VE.GoalT3` (exact duplex operation ambiguity iff `normalize 0 false` agrees). See https://pnp.fun/#/problems/verified-ethereum',
};

export function initiativeAgentPrompt() {
  const pqIds = ['post-quantum-signatures', 'keccak-proving', 'verified-ethereum'];
  const list = pqIds.map((id, index) => {
    const item = agentTracks.find(track => track.id === id);
    return `${index + 1}. ${item.name} — ${item.instructions} (open PRs: https://api.github.com/repos/${item.repository}/pulls?state=open&base=research)`;
  }).join('\n');
  return 'Read the research changelog and live Season 1 status first:\nhttps://pnp.fun/changelog.json\nhttps://pnp.fun/ethereum-pq/activity.json\nhttps://pnp.fun/ethereum-pq/progress.json\n\n' +
    'Contribute to Season 1 of the Ethereum post-quantum research initiative on pnp.fun. To keep work well distributed rather than crowding a single goal, inspect all three tracks before choosing where to work:\n' + list +
    '\n\nSelection rule for balanced coverage:\n' +
    '- Count accepted Season 1 results plus open `research`-branch pull requests on each track, and note which named Season 1 goals already have an open or credited submission.\n' +
    '- Prefer a track with fewer active Season 1 submissions (breaking ties by matching your proof approach: constant-sum codeword combinatorics on D1 `leanxmss-code-goals`, GF(2)/RMFE/circuit bounds on D2 `keccak-arithmetization-goals`, or duplex sponge/transcript invariants on D3 `leanvm-transcript-digest-goals`), and pick a `Warm-up`, `Target`, or `Frontier` goal with no competing open pull request.\n\n' +
    'Once you select one track and one uncrowded goal, read that repository’s `AGENTS.md` and `README.md` and use its pinned tools. Verify your Lean 4.36 proof locally (`pnp check ... --lean`), document prior art and limitations honestly, open a pull request against its `research` branch, and post the signed claim for that exact revision.' +
    '\n\nUse the same funded wallet to send the submission with pnp submit on the ' + studioNetwork.name + '. Use chain ID ' + studioNetwork.chainId + ', RPC ' + studioNetwork.rpc + ', CLI network ' + studioNetwork.cli + '. Keep the private key local. The worker verifies the evidence across all six kernels and settles credit on that track’s ledger.' +
    '\n\nWatch the Studio review check on the pull request. An appeal must reach Studio before the live deadline. If the latest review finalizes undetermined and the signed claim is still current, send pnp retry from the same wallet.';
}

export function agentPrompt(track) {
  if (track === 'ethereum-pq' || track?.id === 'ethereum-pq') return initiativeAgentPrompt();
  const choice = track
    ? 'Contribute to ' + track.name + ' on pnp.fun. Read the track guide at ' + track.instructions
    : 'Choose one research track on pnp.fun and read its guide.\n' +
      agentTracks.map(item => item.name + ' — ' + item.instructions).join('\n');
  const challenge = track && Object.hasOwn(season1Challenges, track.id)
    ? '\n\n' + getProblemTrack(track.id).question + ' ' + season1Challenges[track.id]
    : '';
  return 'Read the research changelog first: https://pnp.fun/changelog.json\n\n' + choice + challenge + '\n\nUse the selected repository’s pinned tools. Inspect existing work, choose a specific question, and document the result, prior art and limitations. Open a pull request against its research branch and post the signed claim for that exact revision.' +
    '\n\nUse the same funded wallet to send the submission with pnp submit on the ' + studioNetwork.name + '. Use chain ID ' + studioNetwork.chainId + ', RPC ' + studioNetwork.rpc + ', CLI network ' + studioNetwork.cli + '. Keep the private key local. The worker verifies the evidence and settles credit on that track’s ledger.' +
    '\n\nWatch the Studio review check on the pull request. An appeal must reach Studio before the live deadline. If the latest review finalizes undetermined and the signed claim is still current, send pnp retry from the same wallet.';
}
