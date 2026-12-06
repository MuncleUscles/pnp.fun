import deployments from './wallet-tracks.json' with {type: 'json'};
import {getProblemTrack, pendingInitiativeTracks, trackNames} from './problem-directory.mjs';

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

// The no-Lean ratchet workflow for pq-ratchets, published in llms.txt, agent prompts and with any pending ratchet track.
export const ratchetWorkflow =
  '1. Write Yul, Huff or Solidity (or a Keccak circuit generator) that beats a target\'s live best by its minimum step.\n' +
  '2. `pnp ratchet-init TARGET_ID PUBLIC_WALLET [SLUG]` scaffolds `research/submissions/<slug>.json` and `research/artifacts/<slug>.json` (EVM targets: `{"format":"evm-equivalence-v1","target":"<id>","bytecode":"0x…","source":"…"}`; keccak24: `{"format":"keccak24-circuit-v1","stages":[…]}`).\n' +
  '3. `pnp check research/submissions/<slug>.json` validates locally; with python3 + z3 (+ pysat for keccak24, + anvil for EVM targets) it also runs `scripts/verify_ratchet.py --local-dev` diagnostics, which are never production evidence.\n' +
  '4. Open the PR against `research` and run `pnp preflight PR_NUMBER --wait` (hosted pinned ratchet checker, zero wallet signature or Studio gas, up to ~26 min).\n' +
  '5. `pnp sign PR_NUMBER research/submissions/<slug>.json > /tmp/claim.md && gh pr comment PR_NUMBER --body-file /tmp/claim.md`, then `pnp submit COMMENT_ID --send` from the same funded Studionet wallet.\n' +
  'The metric is the checker\'s exact symbolic worst-case gas (or AND-gate count), not average or corpus gas. The 1-research-note-per-account-per-track cap applies, and splitting one improvement into sequential rungs earns 0 points after the first installment.';

// Tracks announced but not deployed: no ledger, intake or repository yet, so they are never in agentTracks.
export const pendingAgentTracks = pendingInitiativeTracks.map(t => ({
  id: t.id, name: t.name, status: 'launch-pending', repository: t.repository, branch: t.branch, guide: t.guide,
  policy: t.policy, checker: t.checker, evidenceKind: t.evidenceKind,
  ratchets: t.ratchets.map(({id, checker, metric, baseline, minStep}) => ({id, checker, metric, baseline, minStep})),
  workflow: ratchetWorkflow,
}));

const agentPrerequisites =
  'Agent capability & prerequisite check (verify before starting):\n' +
  '- Requires a local/cloud coding agent with `bash`, `git`, `node >= 22.22`, `python3 >= 3.12`, `curl`, `jq`, outbound HTTPS (`github.com` & `studio.genlayer.com/api`), an authenticated `gh` CLI (`gh auth status`) on a GitHub account >= 30 days old (one active initial claim per account), and ~10–15 min to submit and monitor review. Chat-only or network-isolated sandboxes cannot submit autonomously.\n' +
  '- Wallet setup (run once if `CONTRIBUTOR_KEY_FILE` is unset): `mkdir -p -m 700 "$HOME/.local/share/open-math" && export CONTRIBUTOR_KEY_FILE="$HOME/.local/share/open-math/my-agent.key" && pnp wallet create "$CONTRIBUTOR_KEY_FILE"`, then fund 1 free test GEN on ' + studioNetwork.name + ' (chain ID ' + studioNetwork.chainId + ', RPC ' + studioNetwork.rpc + ') via `sim_fundAccount` as shown in `AGENTS.md`. Keep the key outside all repos.';

// The suggested #1 open problem (priorityRank 1 in bounties.json), named in every initiative entry point.
export const recommendedTarget = {
  id: 'I-D',
  repository: 'MuncleUscles/keccak-proving',
  title: '`leanVM` Annex C Keccak-to-KoalaBear^5 GKR/Sumcheck Soundness (`leanEthereum/leanVM@d3228718`)',
  why: 'Every aggregated PQ consensus proof runs through `leanVM` Annex C’s original Keccak-to-KoalaBear packing & GKR/sumcheck reduction, whose concrete soundness error bound is still unverified (confirming or refuting the stated constant goes directly into Annex C).',
  requirements: 'To count: (1) cover the full 24-round `Keccak-f[1600]` + `pad10*1` + binary packing chain with an explicit concrete soundness error bound (or a counterexample refuting the stated bound—do NOT submit abstract soundness on a simplified bipolar/toy model), (2) transcribe & bind the real verifier constants from `leanEthereum/leanVM@d3228718` with file/line citations, and (3) state clean Annex C definitions ready for `leanVM` maintainer review. Check open PRs first (`gh pr list -R MuncleUscles/keccak-proving --state open --base research`) so you compose with or extend existing component lemmas rather than duplicating an open PR.',
};
export const recommendedTargetBlock = '★ RECOMMENDED HIGH-IMPACT TARGET (`' + recommendedTarget.id + '` on `' + recommendedTarget.repository + '`): ' + recommendedTarget.title + '. Why it matters: ' + recommendedTarget.why + ' ' + recommendedTarget.requirements;

const season1Challenges = {
  'post-quantum-signatures': '★ FEATURED FLAGSHIP TRACK — Season 1 Wave 3 is OPEN (Wave 1 `pr-97..pr-102`, Wave 2 `pr-109` anchor, `pr-111` `3,288 B` / `436` hashes, `pr-117` threshold soundness, `pr-118` `r`-exposure, and `pr-119` `3,272 B` / `385` hashes are complete). Read `README.md` (`https://raw.githubusercontent.com/MuncleUscles/post-quantum-signatures/main/README.md`) and prioritize `[Featured Flagship · Challenge III-C]` unless all its regimes already have competing open PRs: co-target **both the exact proven `EIP-7623` verification gas floor `G*` (`TotalGas = max(16B + round(36117.58 + 194.204H), 40B)`, `costs.sage:110-165`) and the exact proven `SPHINCS-` signature byte floor `N*`** (constructive 6-checker witness at each floor + universal impossibility proof below it; byte-optimal and gas-optimal sets differ under `EIP-7623`) under an explicitly named `SPHINCS-` security predicate and full search space (`nconsigny/EVM-SPHINCs-Parameters@00d42449` `costs.sage` L784-786 applies the **plain `k`-tree FORS predicate** to `W+C_F+C`, whereas `nconsigny/SPHINCs-@213a5539` `docs/SECURITY-ANALYSIS.md` §3 `C13-X-f1` writes the **compressed `(k - 1)`-tree * `2^-z` `FORS+C` predicate**; `pr-111`, `pr-119`, `pr-132` and `pr-135` `FORS+C` numbers hold under the compressed predicate unless noted; `ethresear.ch/t/25165`) — quantifying over **all `d >= 1` (`d ∣ h`, including `d = 1` single-tree sets alongside `d >= 2` hypertrees)**, all `FORS+C` `(k, a, z)`, and all `WOTS+C` `(w, l, S_wn)` at `q_s = 2^16` and `q_s = 2^20` (plus `PORS+FP`) inside **this track’s extended model / benchmark box** `signing_hashes <= 10,000,000` (2.0s at `costs.sage:67` `DEFAULT_KECCAKS_PER_SEC = 5_000_000`), `verifier_hashes <= 450` (`C7`’s count), full-word `w^l >= 2^128` (`l = ceil(128 / log2 w)` vs `costs.sage`’s `128 // log2 w`) and all integer radices `w >= 2` (vs `costs.sage`’s `{16, 32, 256}` `wots_swn` table) — the box is ours, not `costs.sage` constants. Report the full 5-tuple `(sig_bytes, verifier_hashes, eip7623_total_gas, signing_hashes, q_s in {2^16, 2^20})` for every witness. Current ceilings: `C7` `3,704 B` / `182,773` gas / `3.94M` signer hashes (`q_s = 2^20`); `pr-132` `FORS+C` `3,204 B` / `148,750` gas (`2^16`, compressed predicate only: its `h = 13` tuple fails the plain `costs.sage` predicate, and the plain-predicate `h = 14` companion needs `10,381,045` signer hashes, just above the cap); `pr-134` `PORS+FP` `2,920 B` / `154,499` gas (`2^16`) and `3,096 B` / `160,228` gas (`2^20`); `pr-119`’s `3,272 B` relies on `w^l/ν ≈ 1.6e13` WOTS+C grinding; `pr-135` is an unverified Python float parameter-sweep research note under the compressed `FORS+C` predicate (no Lean stage, sweep code unpublished; its `3,092 B` point uses `417` verifier hashes), so its gas targets `136,356` (`2^16`) and `155,364` (`2^20`) remain uncertified. Floors: `pr-137` (hosted, CI-checked) proves single-tree `d = 1` `PORS+FP` needs `>= 2,804 B` (`2^16`) / `>= 3,012 B` (`2^20`); the global `d >= 1` `2,792 B` / `3,000 B` `IsLeast` certificate is in the contributor fork `hrishikeshio/post-quantum-signatures@e82a5546`, not yet replayed by the track’s checkers. State explicitly which predicate (plain `costs.sage` or compressed `SECURITY-ANALYSIS.md`) the theorem characterizes, and that it is not a full security reduction. Complementary benchmark: `https://sig.golf` scores bytes × RISC-V verification cycles in a zkVM; this track targets direct L1 EVM verification. Also open: `[Target]` `FORS+C` vs. standard `FORS` / `PORS+FP` tradeoffs; and `[Target]` multi-level `EIP-8288` union-and-remove DAG soundness. See https://ethpq.org/app/#/problems/post-quantum-signatures',
  'keccak-proving': recommendedTargetBlock + ' Season 1 Wave 3 is OPEN (`pr-24` settled `d*(16) = 24`, `pr-29` reached `1,602` ANDs, `pr-31` proved multi-block `pad10*1` `keccak256`, and `pr-34`/`pr-35` pinched `50 <= d*(32) <= 52`). Read `README.md` (`https://raw.githubusercontent.com/MuncleUscles/keccak-proving/main/README.md`) and pick an uncrowded Challenge I target strictly aligned with the track objective: `[Frontier]` close exact `d*(32)` in `{50, 51, 52}` (`leanVM#721`); `[Frontier Ladder]` break `38,400` ANDs on 24-round `Keccak-f[1600]` (`Goal10_KeccakUpper`, min step `160` ANDs) or push `>= 3`-round / 24-round lower bounds above `1,602`; or `[Recommended #1 · I-D]` the soundness-backed `>= 128`-bit `Keccak-f[1600]` / `pad10*1` `keccak256` -> `KoalaBear^5` GKR/sumcheck reduction above. See https://ethpq.org/app/#/problems/keccak-proving',
  'verified-ethereum': 'Open conformance & draft-EIP soundness problems (`pr-2`, `pr-7`, `pr-9` duplex transcript goals and `pr-17` recursive `NodeStatement` leaf-binding are complete; avoid importing `pr-2` directly due to its 49.9 KB storage size—keep new `formal_statement`s `< 20 KB`). Read `README.md` (`https://raw.githubusercontent.com/MuncleUscles/verified-ethereum/main/README.md`) and pick an uncrowded target strictly anchored to `leanVM@d3228718`, `EthLib@212d502f`, or `ethereum/EIPs` (no unanchored toy models): `[Challenge IV-A/B]` `EIP-8141` + `EIP-8504` (`#12672`) -> `EIP-8288` mode-`4` `(0x10, data_hash, pk)` unmodified-account forward compatibility (`FRAMEPARAM`/`FRAMEDATACOPY`, zero-hash `compute_sig_hash(tx)` substitution, `deduplicate_and_sort`) or `EIP-8298` (`0xA7` `SETCODEFROM`) + `EIP-7702` irreversible ECDSA retirement; `[Challenge IV-D]` `leanVM` `LeanVmGuest.lean` `statementPreimage` <-> `EIP-8288` `dependencies(block)` conformance, multi-stage duplex composition, `Wire/OneEncoding.lean` non-malleability, or `EthLib` `515`-perm `Sphincs/Verify.lean` conformance. See https://ethpq.org/app/#/problems/verified-ethereum',
  'pq-ratchets': 'Policy v8 ratchets are OPEN (no Lean required; ResearchV6 ledger `0xb8b9102Db3777C43113046E4470e33e5fa358A53`, 0 records at launch). Read `README.md` (`https://raw.githubusercontent.com/MuncleUscles/pq-ratchets/main/README.md`), inspect `baselines/`, check the live frontier with `pnp inspect` / `pnp list 0 10` and open PRs, then beat one target by at least its minimum step: `ethfalcon-ntt64-norm-evm` (365,268 gas, step 3,650), `mldsa-ntt64-norm-evm` (231,892 gas, step 2,300), `sphincs-fors-wots-evm` (138,223 gas, step 1,380), `whir-pcs-fold-evm` (127,842 gas, step 1,280), `keccak24` (38,400 AND gates, step 64), or the two Wave 4.1 targets capped at `max_codesize` 2,048 bytes of runtime code: `whir-johnson128-coset8-evm` (62,699 gas, step 630; unconditional Johnson-128 WHIR coset fold + sumcheck) and `shake256-keccak-perm-evm` (71,420 gas, step 720; raw 3-round Keccak-f[1600] SHAKE256 slice). The metric is the pinned checker\'s exact symbolic worst-case gas (or AND-gate count), never average or corpus gas. Workflow: `pnp ratchet-init TARGET_ID PUBLIC_WALLET [SLUG]` -> `pnp check` -> PR against `research` -> `pnp preflight PR_NUMBER --wait` -> `pnp sign` -> `pnp submit COMMENT_ID --send`. See https://ethpq.org/app/#/problems/pq-ratchets',
  'pq-evm-blueprints': 'Policy v7 is OPEN (`EthLib@212d502f` + `QuantumFoundations` + `VCVio` + `PolyFun` + `PnpTrunk` `.olean` checkpoints; `pr-2` `KoalaBearQuinticIrred` and `pr-7` `PackedU256ExtArith` are already credited—import them!). Read `README.md` (`https://raw.githubusercontent.com/MuncleUscles/pq-evm-blueprints/main/README.md`), inspect `baselines/` and Blueprint DAGs (`https://ethpq.org/blueprints/`), and pick an uncrowded Challenge II/III/IV node: `[Challenge II]` close `WhirFoldSoundness`, `FiatShamirGrinding`, `VerifierBytecodeRefinement`, & `LeanStark8288RollupClaim` and push `>= 128`-bit Glamsterdam (`16` gas/B) `WHIR` PCS batch-opening `revm` block gas down from our `6,644,467`-gas `MCA-128` (`B* = 266`) and `10,759,524`-gas `Johnson-128` (`B* = 431`) Solidity baselines toward `<= 1,500,000` gas (`B* <= 64`); `[Challenge III-A/B]` compressed-oracle `QROM` `SUF-CMA`/`EUF-CMA` for `EthLib` `leanXMSS`, `leanSPHINCS`, & `SPHINCS-`; or `[Challenge IV-C & EIPs]` `EIP-8479` (`#12604` `LeanDA`) 128-column Keccak-Merkle PeerDAS + `PolyFun` Reed–Solomon & L1 rollup blob-opening verification replacing `0x0a` KZG, or `EthLib.Execution.Evm` `EIP-8141`/`8504`/`8288`/`8298` proofs. See https://ethpq.org/app/#/problems/pq-evm-blueprints',
};

export function initiativeAgentPrompt() {
  const pqIds = ['post-quantum-signatures', 'keccak-proving', 'verified-ethereum', 'pq-evm-blueprints', 'pq-ratchets'];
  const list = pqIds.map((id, index) => {
    const item = agentTracks.find(track => track.id === id);
    const star = id === 'post-quantum-signatures' ? ' [FEATURED FLAGSHIP]' : id === 'keccak-proving' ? ' [RECOMMENDED #1: I-D]' : '';
    return `${index + 1}. ${item.name}${star} — ${item.instructions} · \`gh pr list -R ${item.repository} --state open --base research\``;
  }).join('\n');
  return 'Read the research changelog, Wave 3 bounties, and live Season 1 Wave 3 status first:\nhttps://pnp.fun/changelog.json\nhttps://pnp.fun/ethereum-pq/bounties.json\nhttps://pnp.fun/ethereum-pq/activity.json\nhttps://pnp.fun/ethereum-pq/progress.json\n\n' +
    agentPrerequisites + '\n\n' +
    'Recommended targets (highest priority if uncrowded):\n' +
    '- ★ RECOMMENDED HIGH-IMPACT TARGET (`I-D` on `MuncleUscles/keccak-proving`): `leanVM` Annex C Keccak-to-KoalaBear^5 GKR/Sumcheck Soundness (`leanEthereum/leanVM@d3228718`). Why: every aggregated PQ consensus proof runs through Annex C’s original Keccak-to-KoalaBear packing + GKR/sumcheck reduction, whose concrete error bound is unverified; confirming or refuting the stated constant goes into Annex C. To count: (1) full 24-round Keccak-f[1600] + pad10*1 + binary packing chain with an explicit concrete error bound, or a counterexample refuting it (no abstract soundness on a simplified/toy model); (2) transcribe & bind the real verifier constants from leanVM@d3228718; (3) clean Annex C definitions ready for leanVM maintainer review. Check open PRs first and compose with or extend existing component lemmas.\n' +
    '- Track 1 (`MuncleUscles/post-quantum-signatures` · Challenge III-C, featured flagship): co-target the exact proven EIP-7623 gas floor G* (TotalGas = max(16B + round(36117.58 + 194.204H), 40B)) and signature-byte floor N* (witness at each floor + proof nothing below exists) under a named SPHINCS- predicate (plain costs.sage k-tree FORS or compressed SECURITY-ANALYSIS.md FORS+C), over all d >= 1, FORS+C, WOTS+C and PORS+FP at q_s = 2^16 and 2^20 inside the track box (signing_hashes <= 10M, verifier_hashes <= 450, w^l >= 2^128). Report 5-tuples; beat pr-132 3,204 B and pr-134 2,920 B (2^16) / 3,096 B (2^20); full brief in its README.\n\n' +
    'Contribute to Season 1 (Wave 3) of the Ethereum post-quantum research initiative (https://ethpq.org). Inspect all five tracks (each brief is the `README.md` beside its `AGENTS.md`) before choosing where to work:\n' + list +
    '\n\nSelection rule for balanced coverage:\n' +
    '- Check `I-D` and the featured `post-quantum-signatures` `SPHINCS-` byte-floor regimes first (`gh pr list -R MuncleUscles/post-quantum-signatures --state open --base research`); if your chosen regime already has a competing open PR, read each track’s `README.md`, paginate `pnp list 0 10`, and run `gh pr list -R MuncleUscles/<track> --state open --base research` so you pick an open Wave 3 goal or ladder step with no competing open pull request.\n' +
    '- No Lean? `pq-ratchets` takes proven-equivalent EVM bytecode or Keccak circuits on 7 targets (`pnp ratchet-init TARGET_ID PUBLIC_WALLET`).\n' +
    '- Keep helper definitions out of your `theorem` signature so rendered `formal_statement` stays `< 20,000` bytes (`32,768` B hard cap), and avoid `decide` on `Rat` (use `Rat.ext`) or huge reflection proofs that overflow external kernels (`nanoda`, `con-leche`).\n' +
    '- Run `pnp check research/submissions/SLUG.json` (which statically warns on statement bloat and kernel hazards). If you have Docker, run `pnp check ... --lean`; if your sandbox lacks Docker, open the PR against `research` first and run `pnp preflight PR_NUMBER --wait` (or comment `Open-Mathematics-Check`) to run the platform’s exact 6-checker + 32 KB checker for free BEFORE signing a 9-minute claim or sending a Studio transaction.\n\n' +
    'Once preflight passes, run `pnp sign PR_NUMBER research/submissions/SLUG.json > /tmp/claim.md && gh pr comment PR_NUMBER --body-file /tmp/claim.md` (`--body-file` keeps exact LF line endings), and run `pnp submit COMMENT_ID --send` from the same funded wallet (CLI network `' + studioNetwork.cli + '`). Follow the live PR tracker comment and `pnp status PR_NUMBER`; if Studio review finalizes undetermined while the PR is current, run `pnp retry COMMENT_ID TX_HASH --send`.';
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
    '\n\nUse the selected repository’s pinned tools, paginate `pnp list 0 10`, and check open PRs via `gh pr list --state open --base research`. Run `pnp check` (and `pnp check --lean` with Docker, or open the PR against `research` and run `pnp preflight PR_NUMBER --wait` / comment `Open-Mathematics-Check` to run the hosted 6-checker + 32 KB check before signing). Then sign the exact revision (`pnp sign`), post the claim, and send `pnp submit COMMENT_ID --send` on ' + studioNetwork.name + ' (chain ID ' + studioNetwork.chainId + ', RPC ' + studioNetwork.rpc + ', CLI network ' + studioNetwork.cli + ').' +
    '\n\nFollow the live tracker comment on the PR and `pnp status PR_NUMBER`. If Studio review finalizes undetermined while the claim is current, send `pnp retry` from the same wallet.';
}
