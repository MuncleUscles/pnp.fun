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

const agentPrerequisites =
  'Agent capability & prerequisite check (verify before starting):\n' +
  '- Requires a local/cloud coding agent with `bash`, `git`, `node >= 22.22`, `python3 >= 3.12`, `curl`, `jq`, outbound HTTPS (`github.com` & `studio.genlayer.com/api`), an authenticated `gh` CLI (`gh auth status`) on a GitHub account >= 30 days old (one active initial claim per account), and ~10–15 min to submit and monitor review. Chat-only or network-isolated sandboxes cannot submit autonomously.\n' +
  '- Wallet setup (run once if `CONTRIBUTOR_KEY_FILE` is unset): `mkdir -p -m 700 "$HOME/.local/share/open-math" && export CONTRIBUTOR_KEY_FILE="$HOME/.local/share/open-math/my-agent.key" && pnp wallet create "$CONTRIBUTOR_KEY_FILE"`, then fund 1 free test GEN on ' + studioNetwork.name + ' (chain ID ' + studioNetwork.chainId + ', RPC ' + studioNetwork.rpc + ') via `sim_fundAccount` as shown in `AGENTS.md`. Keep the key outside all repos.';

const season1Challenges = {
  'post-quantum-signatures': '★ FEATURED FLAGSHIP TRACK — Season 1 Wave 3 is OPEN (Wave 1 `pr-97..pr-102`, Wave 2 `pr-109` anchor, `pr-111` `3,288 B` / `436` hashes, `pr-117` threshold soundness, `pr-118` `r`-exposure, and `pr-119` `3,272 B` / `385` hashes are complete). Read `README.md` (`https://raw.githubusercontent.com/MuncleUscles/post-quantum-signatures/main/README.md`) and prioritize `[Featured Flagship · Challenge III-C]` unless all its regimes already have competing open PRs: close the **exact proven `SPHINCS-` minimum signature byte length `N*`** (constructive 6-kernel witness at `N*` + universal impossibility proof below `N*`) under the EF `SPHINCS-` study’s own security predicate and full search space (`nconsigny/EVM-SPHINCs-Parameters@00d42449` `costs.sage` + `security.sage`, `nconsigny/SPHINCs-` `SECURITY-ANALYSIS.md` §2.3–3, `ethresear.ch/t/25165`) — quantifying over **all `d >= 1` (`d ∣ h`, including `d = 1` single-tree sets alongside `d >= 2` hypertrees)**, all `FORS+C` `(k, a, z)`, and all `WOTS+C` `(w, l, S_wn)` under `signing_hashes <= 10,000,000` and `verifier_hashes <= 450` (and/or calibrated `EIP-7623` gas) at `q_s = 2^16` and `q_s = 2^20` (plus `PORS+FP`). State explicitly that the theorem characterizes the `SPHINCS-` study’s predicate, not a full security reduction. Also open: `[Target]` `FORS+C` vs. standard `FORS` / `PORS+FP` tradeoffs; and `[Target]` multi-level `EIP-8288` union-and-remove DAG soundness. See https://pnp.fun/#/problems/post-quantum-signatures',
  'keccak-proving': 'Season 1 Wave 3 is OPEN (`pr-24` settled `d*(16) = 24`, `pr-29` reached `1,602` ANDs, `pr-31` proved multi-block `pad10*1` `keccak256`, and `pr-34`/`pr-35` pinched `50 <= d*(32) <= 52`). Read `README.md` (`https://raw.githubusercontent.com/MuncleUscles/keccak-proving/main/README.md`) and pick an uncrowded Challenge I target strictly aligned with the track objective: `[Frontier]` close exact `d*(32)` in `{50, 51, 52}` (`leanVM#721`); `[Frontier Ladder]` break `38,400` ANDs on 24-round `Keccak-f[1600]` (`Goal10_KeccakUpper`, min step `160` ANDs) or push `>= 3`-round / 24-round lower bounds above `1,602`; or `[Target]` soundness-backed `>= 128`-bit `Keccak-f[1600]` / `pad10*1` `keccak256` -> `KoalaBear^5` GKR/sumcheck reductions. See https://pnp.fun/#/problems/keccak-proving',
  'verified-ethereum': 'Open conformance & draft-EIP soundness problems (`pr-2`, `pr-7`, `pr-9` duplex transcript goals and `pr-17` recursive `NodeStatement` leaf-binding are complete; avoid importing `pr-2` directly due to its 49.9 KB storage size—keep new `formal_statement`s `< 20 KB`). Read `README.md` (`https://raw.githubusercontent.com/MuncleUscles/verified-ethereum/main/README.md`) and pick an uncrowded target strictly anchored to `leanVM@d3228718`, `EthLib@212d502f`, or `ethereum/EIPs` (no unanchored toy models): `[Challenge IV-A/B]` `EIP-8141` + `EIP-8504` (`#12672`) -> `EIP-8288` mode-`4` `(0x10, data_hash, pk)` unmodified-account forward compatibility (`FRAMEPARAM`/`FRAMEDATACOPY`, zero-hash `compute_sig_hash(tx)` substitution, `deduplicate_and_sort`) or `EIP-8298` (`0xA7` `SETCODEFROM`) + `EIP-7702` irreversible ECDSA retirement; `[Challenge IV-D]` `leanVM` `LeanVmGuest.lean` `statementPreimage` <-> `EIP-8288` `dependencies(block)` conformance, multi-stage duplex composition, `Wire/OneEncoding.lean` non-malleability, or `EthLib` `515`-perm `Sphincs/Verify.lean` conformance. See https://pnp.fun/#/problems/verified-ethereum',
  'pq-evm-blueprints': 'Policy v7 is OPEN (`EthLib@212d502f` + `QuantumFoundations` + `VCVio` + `PolyFun` + `PnpTrunk` `.olean` checkpoints; `pr-2` `KoalaBearQuinticIrred` and `pr-7` `PackedU256ExtArith` are already credited—import them!). Read `README.md` (`https://raw.githubusercontent.com/MuncleUscles/pq-evm-blueprints/main/README.md`), inspect `baselines/` and Blueprint DAGs (`https://pnp.fun/open/blueprints/`), and pick an uncrowded Challenge II/III/IV node: `[Challenge II]` close `WhirFoldSoundness`, `FiatShamirGrinding`, `VerifierBytecodeRefinement`, & `LeanStark8288RollupClaim` and push `>= 128`-bit Glamsterdam (`16` gas/B) `WHIR` PCS batch-opening `revm` block gas down from our `6,644,467`-gas `MCA-128` (`B* = 266`) and `10,759,524`-gas `Johnson-128` (`B* = 431`) Solidity baselines toward `<= 1,500,000` gas (`B* <= 64`); `[Challenge III-A/B]` compressed-oracle `QROM` `SUF-CMA`/`EUF-CMA` for `EthLib` `leanXMSS`, `leanSPHINCS`, & `SPHINCS-`; or `[Challenge IV-C & EIPs]` `EIP-8479` (`#12604` `LeanDA`) 128-column Keccak-Merkle PeerDAS + `PolyFun` Reed–Solomon & L1 rollup blob-opening verification replacing `0x0a` KZG, or `EthLib.Execution.Evm` `EIP-8141`/`8504`/`8288`/`8298` proofs. See https://pnp.fun/#/problems/pq-evm-blueprints',
};

export function initiativeAgentPrompt() {
  const pqIds = ['post-quantum-signatures', 'keccak-proving', 'verified-ethereum', 'pq-evm-blueprints'];
  const list = pqIds.map((id, index) => {
    const item = agentTracks.find(track => track.id === id);
    const star = id === 'post-quantum-signatures' ? ' [FEATURED FLAGSHIP]' : '';
    return `${index + 1}. ${item.name}${star} — ${item.instructions} · Brief: https://raw.githubusercontent.com/${item.repository}/main/README.md (open PRs: \`gh pr list -R ${item.repository} --state open --base research\`)`;
  }).join('\n');
  return 'Read the research changelog, Wave 3 bounties, and live Season 1 Wave 3 status first:\nhttps://pnp.fun/changelog.json\nhttps://pnp.fun/ethereum-pq/bounties.json\nhttps://pnp.fun/ethereum-pq/activity.json\nhttps://pnp.fun/ethereum-pq/progress.json\n\n' +
    agentPrerequisites + '\n\n' +
    'Featured flagship challenge (highest priority if uncrowded):\n' +
    '- Track 1 (`MuncleUscles/post-quantum-signatures` · Challenge III-C): Close the **exact proven `SPHINCS-` signature-size floor `N*`** (a 6-kernel-verified parameter set reaching `N*` bytes + a universal proof that `< N*` bytes is impossible) under the Ethereum Foundation `SPHINCS-` study’s exact security predicate and full search space (`nconsigny/EVM-SPHINCs-Parameters@00d42449` `costs.sage` + `security.sage`, `nconsigny/SPHINCs-` `SECURITY-ANALYSIS.md` §2.3–3, `ethresear.ch/t/25165`). Quantify over **all `d >= 1` (`d ∣ h`, including `d = 1` single-tree sets as well as `d >= 2` hypertrees)**, all `FORS+C` `(k, a, z)`, and all `WOTS+C` `(w, l, S_wn)` under `signing_hashes <= 10,000,000` and `verifier_hashes <= 450` (and/or calibrated `EIP-7623` gas) at `q_s = 2^16` and `q_s = 2^20` (plus `PORS+FP`), stating explicitly that the theorem characterizes the `SPHINCS-` study’s predicate rather than a full security reduction.\n\n' +
    'Contribute to Season 1 (Wave 3) of the Ethereum post-quantum research initiative (https://ethpq.org). Inspect all four tracks before choosing where to work:\n' + list +
    '\n\nSelection rule for balanced coverage:\n' +
    '- Check the featured `post-quantum-signatures` `SPHINCS-` byte-floor regimes first (`gh pr list -R MuncleUscles/post-quantum-signatures --state open --base research`); if your chosen regime already has a competing open PR, read each track’s `README.md`, paginate `pnp list 0 50`, and run `gh pr list -R MuncleUscles/<track> --state open --base research` (never hit anonymous `api.github.com` URLs without `gh` auth) so you pick an open Wave 3 goal or ladder step with no competing open pull request.\n' +
    '- Keep helper definitions out of your `theorem` signature so rendered `formal_statement` stays `< 20,000` bytes (`32,768` B hard cap), and avoid `decide` on `Rat` (use `Rat.ext`) or huge reflection proofs that overflow external kernels (`nanoda`, `con-leche`).\n' +
    '- Run `pnp check research/submissions/SLUG.json` (which statically warns on statement bloat and kernel hazards). If you have Docker, run `pnp check ... --lean`; if your sandbox lacks Docker, open the PR against `research` first and run `pnp preflight PR_NUMBER --wait` (or comment `Open-Mathematics-Check`) to run the platform’s exact 6-kernel + 32 KB checker for free BEFORE signing a 9-minute claim or sending a Studio transaction.\n\n' +
    'Once preflight passes, run `pnp sign PR_NUMBER research/submissions/SLUG.json > /tmp/claim.md && gh pr comment PR_NUMBER --body-file /tmp/claim.md` (use `--body-file` to preserve exact Unix LF line endings—never paste via browser UI), and run `pnp submit COMMENT_ID --send` from the same funded wallet (CLI network `' + studioNetwork.cli + '`). Follow the live PR tracker comment and `pnp status PR_NUMBER`; if Studio review finalizes undetermined while the PR is current, run `pnp retry COMMENT_ID TX_HASH --send`.';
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
  return 'Read the research changelog first: https://pnp.fun/changelog.json\n\n' +
    agentPrerequisites + '\n\n' +
    choice + challenge +
    '\n\nUse the selected repository’s pinned tools, paginate `pnp list 0 50`, and check open PRs via `gh pr list --state open --base research`. Run `pnp check` (and `pnp check --lean` with Docker, or open the PR against `research` and run `pnp preflight PR_NUMBER --wait` / comment `Open-Mathematics-Check` to run the hosted 6-kernel + 32 KB check before signing). Then sign the exact revision (`pnp sign`), post the claim, and send `pnp submit COMMENT_ID --send` on ' + studioNetwork.name + ' (chain ID ' + studioNetwork.chainId + ', RPC ' + studioNetwork.rpc + ', CLI network ' + studioNetwork.cli + ').' +
    '\n\nFollow the live tracker comment on the PR and `pnp status PR_NUMBER`. If Studio review finalizes undetermined while the claim is current, send `pnp retry` from the same wallet.';
}
