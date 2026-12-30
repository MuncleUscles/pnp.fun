#!/usr/bin/env node
// Writes the MuncleUscles/pq-ratchets repository scaffold (README, AGENTS, Policy v8, baselines).
// Every config number and reference_hash comes from the checker (`ratchet_config`) at build time.
import fs from 'node:fs';import path from 'node:path';import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';import {fileURLToPath} from 'node:url';
import {FULL_LEAN} from '../src/full-lean.mjs';
import {validatePolicyV8Ratchets,validateRatchets} from '../src/ratchet.mjs';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const need=(ok,msg)=>{if(!ok)throw Error('pq-ratchets scaffold: '+msg);};
const json=value=>JSON.stringify(value,null,2)+'\n';
const n=v=>Number(v).toLocaleString('en-US');
export const REPOSITORY='MuncleUscles/pq-ratchets';
export const TITLE='Post-Quantum EVM & Circuit Ratchets (No Lean Required)';
// Launch order. Prose here is descriptive; numbers, ABIs and selectors come from the checker's pins.
export const PQ_RATCHET_TARGETS=Object.freeze([
 {id:'ethfalcon-ntt64-norm-evm',name:'ETHFALCON NTT + norm verification kernel (n = 64)',
  brief:'FALCON / ETHFALCON (FN-DSA) q = 12289 verification kernel at n = 64. Canonical `s1`, `s2`, `c` (coefficient form) and `h_ntt` (NTT-domain public key); any entry `>= q` reverts. Returns `NTT(s1 − c) + NTT(s2) ∘ h_ntt == 0` and `‖s1‖² + ‖s2‖² ≤ ⌊34034726 · 64 / 512⌋` over centered representatives. n = 512 (~3.76M gas, ~94 s of symbolic exploration per program) exceeds the checker budget, hence the honest n = 64 name.'},
 {id:'mldsa-ntt64-norm-evm',name:'ML-DSA (FIPS-204) NTT + norm verification kernel (n = 64)',
  brief:'ML-DSA (NIST FIPS-204) q = 8380417 = 2^23 − 2^13 + 1 verification kernel at n = 64 over Z_q[X]/(X^64 + 1). Canonical `z` (coefficient form) and `c_ntt`, `t1_ntt`, `w_approx_ntt` (NTT domain); any entry `>= q` reverts. Returns `‖z‖∞ < γ1 − β = 2^17 − 78 = 130994` over centered representatives (a branch-free flag) and `NTT(z) == w_approx_ntt + c_ntt ∘ (t1_ntt · 2^13 mod q)` (one negacyclic forward NTT, PSI = 1753^4 mod q). Integer-only lattice verification, the signature family hardware-wallet signers can run without an FPU; n = 256 exceeds the checker budget, hence the honest n = 64 name.'},
 {id:'sphincs-fors-wots-evm',name:'SPHINCS+-style FORS + WOTS + Merkle kernel over Keccak',
  brief:'Fixed-shape SPHINCS+-style verification over Keccak tweakable hashes: FORS (K = 10 trees, height A = 6), WOTS (w = 4, 16 branch-free chains), a Merkle path of height 8, 129 tweakable Keccak calls. Reduced parameters for an optimization benchmark, **not a secure parameter set**.'},
 {id:'whir-pcs-fold-evm',name:'WHIR-style folding round over KoalaBear^5',
  brief:'One WHIR-style folding round over KoalaBear^5 = F_p[X]/(X^5 + X^2 − 1), p = 2^31 − 2^24 + 1 (the LeanPcs8288 extension): canonical evaluations (any limb `>= p` reverts), Fiat–Shamir challenges squeezed with `keccak256`, an 8 → 4 → 2 → 1 multilinear fold (7 extension multiplications) and a transcript absorb.'},
 {id:'keccak24',name:'Full 24-round Keccak-f[1600] {XOR, AND, NOT} circuit',
  brief:'Keccak-f[1600] (FIPS 202, 24 rounds) as an {XOR, AND, NOT} circuit in 24 one-round stages, with optional invertible GF(2) stage-boundary bases. The metric is the total AND-gate count; the canonical baseline is 24 × 1,600 χ ANDs.',
  status:'closed',statusNote:'**Closed — proved tight in the 1-round staged model** (merged research note [PR #8](https://github.com/MuncleUscles/pq-ratchets/pull/8)): χ needs 1,600 ANDs per round in this format, so the 64-gate minimum step cannot be met without a format change. The ratchet stays enrolled on the ledger for history; do not spend compute on it.'},
 // Wave 4.1: appended after the five live launch targets (enrolled in place with ResearchV6.rotate_policy).
 // Each pins `max_codesize` in target.json: the looped, scratch-memory baselines already carry no
 // abi.encodePacked or heap fat, and the cap stops straight-line unrolling from paying.
 {id:'whir-johnson128-coset8-evm',name:'Johnson-bound WHIR coset fold + sumcheck over packed KoalaBear^5 (k = 3)',wave:'4.1',
  brief:'The per-query folding kernel of unconditional (Johnson-bound, no proximity-gap conjecture) WHIR profiles for post-BN254 hash-based SNARK verifiers: packed KoalaBear^5 words (five canonical 32-bit limbs per `uint256`, top 96 bits zero; any non-canonical word reverts), a sumcheck consistency flag `ok = Σ coset == sumcheckClaim` (returned, never reverted), three keccak256 Fiat–Shamir squeezes and an 8 → 4 → 2 → 1 fold (7 extension multiplications modulo X^5 + X^2 − 1). The looped baseline uses one schoolbook 25-`MULMOD` routine; winning needs lazy reduction, Karatsuba-style multiplication or limb packing tricks, not unrolling.'},
 {id:'shake256-keccak-perm-evm',name:'Raw Keccak-f[1600] 3-round slice for SHAKE256 (packed lanes)',wave:'4.1',
  brief:'A 3-round slice of the raw FIPS-202 Keccak-f[1600] permutation, the SHAKE128/SHAKE256 core of ML-DSA and SLH-DSA-SHAKE that NIST-profile hardware wallets sign with (opcode `0x20` hardcodes Ethereum `keccak256` padding, so EVM verifiers must permute by hand). `permute(state, roundOffset)` runs rounds `roundOffset .. roundOffset + 2` over 25 lanes packed four per word (lane 24 in the low 64 bits of `state[6]`); eight calls with `roundOffset = 0, 3, …, 21` compose to the full 24 rounds, so a k% cheaper slice is a k% cheaper permutation. Reverts unless `state[6] >> 64 == 0`, `roundOffset % 3 == 0` and `roundOffset <= 21`. Winning needs lane-parallel θ/χ, in-register ρ/π or SWAR tricks, not unrolling.'},

 // Epoch 2 — upstream-pinned production targets (`require_source: true`): Reference.sol IS upstream's code
 // at a pinned commit (thin external wrapper only), at full production size, and every rung must ship
 // single-file Solidity/Yul source that solc 0.8.37 rebuilds to the exact bytecode, so a winning record is
 // an upstream-ready patch. Numbers, ABIs and upstream pins come from each target.json.
 {id:'mldsa-nttfw256-packed-evm',name:'ZKNox ML-DSA-44 forward NTT, n = 256, packed 4 × 64-bit lanes (upstream ETHDILITHIUM)',epoch:2,
  brief:'Upstream **ZKNoxHQ/ETHDILITHIUM** (`exp/packed-verifier`) forward NTT exactly as its ML-DSA-44 verifier runs it: full n = 256, q = 8,380,417, 64 words of four 64-bit lanes (coefficient 4w + j in lane j of word w), three fused radix-8 passes with lane-local Montgomery reduction (R = 2^32) and an in-word `mulmod` pass. Inputs must be canonical lanes (< q, no stray bits) or the call reverts; the output is upstream\'s lazy packed result, which a rung must reproduce bit for bit. Upstream publishes 48,152 gas for this transform inside its verifier; the verifier runs it five times per signature.'},
 {id:'mldsa-nttinv256-packed-evm',name:'ZKNox ML-DSA-44 inverse NTT, n = 256, packed 4 × 64-bit lanes (upstream ETHDILITHIUM)',epoch:2,
  brief:'Upstream **ZKNoxHQ/ETHDILITHIUM** (`exp/packed-verifier`) inverse NTT (`nttInvMontPackedRawFusedTb`) at full n = 256 on the same packed layout, with the inverse twiddle table and final scaling, returning canonical lanes. Inputs are lanes < 2^52 (inside upstream\'s documented domain). The verifier runs it four times per signature (upstream: 50,881 gas each).'},
 {id:'mldsa-unpackz256-packed-evm',name:'ZKNox ML-DSA-44 signature `z` decoder + norm flag (upstream ETHDILITHIUM)',epoch:2,
  brief:'Upstream **ZKNoxHQ/ETHDILITHIUM** (`exp/packed-verifier`) `unpackZPacked`: decodes the full 2,304-byte ML-DSA-44 `z` encoding (4 polynomials × 256 coefficients × 18 bits, `z = γ1 − f mod q`) into upstream\'s packed lanes and returns the `‖z‖∞ < γ1 − β` flag. Every input decodes (no revert path); the output words and flag must match upstream exactly.'},
 // Epoch 2, staged checker (evm-staged-keccak-v1): the full 24-round permutation is too deep for one symbolic
 // miter, so the rung ships cut invariants and the checker proves entry, each <= 4-round stage and exit.
 {id:'keccak-f1600-24r-evm',name:'Full 24-round Keccak-f[1600] STATICCALL helper (upstream ETHFALCON, staged proof)',epoch:2,
  brief:'The standalone EIP-170 **Keccak-f[1600]** helper contract that both ZKNox **ETHFALCON** (`ZKNOX_shake_fast.sol`) and Fireblocks **evm-ml-dsa-verifier** (`FastKeccak170.sol`) `STATICCALL` with 800 bytes of clean lanes (word i = lane i, i = x + 5y) for every SHAKE128/SHAKE256 permutation (`KECCAK256` hardcodes Ethereum padding, so SHAKE needs the raw permutation). The reference is ZKNox\'s helper verbatim (`test/f1600_zknox.hex`, 40,948 gas), rebuilt byte for byte by its upstream generator `pythonref/gen_keccak_helper.py`; Fireblocks\' `f1600_170.hex` costs 41,373 gas. Change anything (layout, loops, lane encodings): a rung ships reproducible source and the stage cut invariants the checker proves.'},

 // Epoch 3 — active-main upstream-pinned targets (`require_source: true`, `upstream.enforce_spdx: true`, `max_codesize`):
 // pinned to the active `main` branch of ETHFALCON, ETHDILITHIUM and leanPCS, capped so an in-place replacement
 // never grows upstream past EIP-170, and requiring an upstream-compatible SPDX-License-Identifier header.
 {id:'ethfalcon-nttfw512-evm',name:'ZKNox ETHFALCON forward NTT, n = 512, q = 12289 (active main)',epoch:3,
  brief:'Upstream **ZKNoxHQ/ETHFALCON** (`main`, `src/ZKNOX_NTT_falcon.sol`) full 9-stage forward NTT (`_ZKNOX_NTTFW_vectorized`) at n = 512, q = 12,289 over ETHFALCON\'s compacted 32-word polynomial layout (`16 × 16`-bit coefficients per `uint256`, `_ZKNOX_NTT_Expand` / `_ZKNOX_NTT_Compact`). Accepts all 16-bit input lanes without reverting (matching `falcon_core`, where `s2` is expanded and transformed before range checking), capped at the upstream runtime size (`max_codesize`) with `SPDX-License-Identifier: MIT` enforced.'},
 {id:'ethfalcon-nttinv512-evm',name:'ZKNox ETHFALCON inverse NTT, n = 512, q = 12289 (active main)',epoch:3,
  brief:'Upstream **ZKNoxHQ/ETHFALCON** (`main`, `src/ZKNOX_NTT_falcon.sol`) full 9-stage inverse NTT plus `n⁻¹ = 12265` scaling (`_ZKNOX_NTTINV_vectorized`) at n = 512, q = 12,289 over ETHFALCON\'s compacted 32-word polynomial layout. Every 16-bit input lane must be `< q` (enforced by verbatim `falcon_checkCompactRange`, matching `_ZKNOX_VECMULMOD` outputs at every call site), else revert; capped at `max_codesize` with `SPDX-License-Identifier: MIT` enforced.'},
 {id:'ethfalcon-normalize512-evm',name:'ZKNox ETHFALCON branch-free centered L2 norm + s2 range verifier, n = 512 (active main)',epoch:3,
  brief:'Upstream **ZKNoxHQ/ETHFALCON** (`main`, `src/ZKNOX_falcon_core.sol`) full n = 512 branch-free centered L2 norm and `s2` canonical-range check (`falcon_normalize`). Reverts iff compacted `s1` or `hashed` has a lane `>= q`, never reverts on out-of-range `s2` lanes (returns `false`), and returns `‖hashed − s1‖² + ‖s2‖² <= 34,034,726`; capped at `max_codesize` with `SPDX-License-Identifier: MIT` enforced.'},
 {id:'ethfalcon-core-evm',name:'ZKNox ETHFALCON fused core verifier (expand + NTT + vecmul + INTT + norm), n = 512 (active main)',epoch:3,
  brief:'Upstream **ZKNoxHQ/ETHFALCON** (`main`, `src/ZKNOX_falcon_core.sol`) fused `falcon_core` verifier (`_ZKNOX_NTT_Expand` + `_ZKNOX_NTTFW_vectorized` + `_ZKNOX_VECMULMOD` + `_ZKNOX_NTTINV_vectorized` + `falcon_checkCompactRange` + `falcon_normalize`). Reverts iff compacted `hashed` has a lane `>= q`, never reverts on out-of-range `s2` or `ntth` lanes (returns `false`), and returns `‖hashed − INTT(NTT(s2) * ntth)‖² + ‖s2‖² <= 34,034,726`; capped at `max_codesize` (`4,045` B) with `SPDX-License-Identifier: MIT` enforced.'},
 {id:'ethdilithium-nttfw256-evm',name:'ZKNox ETHDILITHIUM forward NTT, n = 256, q = 8380417 (active main, EIP-170-capped)',epoch:3,
  brief:'Upstream **ZKNoxHQ/ETHDILITHIUM** (`main`, `src/ZKNOX_NTT_dilithium.sol`) full 8-stage ML-DSA-44 forward NTT (`nttFw`) at n = 256, q = 8,380,417 over `main`\'s 32-word compact polynomial layout (`8 × 32`-bit lanes per word, `expand` / `compact`). Every input lane must be `< q` (matching all 3 call sites on `main`), else revert; capped at `max_codesize` so in-place replacement cannot push `ETHDILITHIUM` toward EIP-170, with `SPDX-License-Identifier: MIT` enforced.'},
 {id:'ethdilithium-nttinv256-evm',name:'ZKNox ETHDILITHIUM inverse NTT, n = 256, q = 8380417 (active main, EIP-170-capped)',epoch:3,
  brief:'Upstream **ZKNoxHQ/ETHDILITHIUM** (`main`, `src/ZKNOX_NTT_dilithium.sol`) full 8-stage ML-DSA-44 inverse NTT plus `N⁻¹ = 8,347,681` scaling (`nttInv`) at n = 256, q = 8,380,417 over `main`\'s 32-word compact polynomial layout. Every input lane must be `< q` (matching `vecSubMulMod` outputs at `ZKNOX_dilithium_core.sol:199`), else revert; capped at `max_codesize` with `SPDX-License-Identifier: MIT` enforced.'},
 {id:'ethdilithium-bitunpack-evm',name:'ZKNox ETHDILITHIUM 18-bit ML-DSA-44 z-polynomial unpacker (active main, EIP-170-capped)',epoch:3,
  brief:'Upstream **ZKNoxHQ/ETHDILITHIUM** (`main`, `src/ZKNOX_dilithium_utils.sol`) `bitUnpackAtOffset` at its exact `unpackZ` call shape (`576`-byte slice = `256 × 18`-bit coefficients, `coeffBits = 18`, `startBitOffset = 0`, `numCoeffs = 256`), returned in `main`\'s 32-word compact layout. Every 576-byte payload decodes without reverting; capped at `max_codesize` with `SPDX-License-Identifier: MIT` enforced.'},
 {id:'leanpcs-gf128-mulfield-coset8-evm',name:'leanPCS binary-tower GF(2^128) MULFIELD + k = 3 WHIR coset fold (leanPCS#13)',epoch:3,
  brief:'Upstream **leanEthereum/leanPCS** (`main`, `eip-draft-mulfield.md`, `leanPCS#13`) plain-EVM `MULFIELD` (`0x1f`) benchmark over the binary tower `E = K[X]/(X² + YX + 1)`, `K = GF(2)[Y]/(Y⁶⁴ + Y⁴ + Y³ + Y + 1)` inside one `k = 3` WHIR coset folding round (`8 → 4 → 2 → 1`, 7 multiplications, matching `leanVM` `whir.rs::fold_row`) plus `ok = (⨁ coset == sumcheckClaim)`. Canonical 128-bit elements (`a₀ | (a₁ << 64)`, nonzero top 128 bits revert); capped at `max_codesize = 2,048` bytes with `SPDX-License-Identifier: MIT` enforced.'},
 {id:'leanpcs-privacy-piop-sumcheck-evm',name:'leanPCS 6-round GF(2^128) PQ Privacy PIOP sumcheck + Fiat–Shamir + PCS_claim verifier (EIP-8141/8288)',epoch:3,
  brief:'Upstream **leanEthereum/leanPCS** (`main`, `eip-draft_leanPCS.md` + `eip-draft-mulfield.md`) plain-EVM 6-round `GF(2^128)` degree-2 sumcheck PIOP + Keccak-256 Fiat–Shamir transcript + `EIP-8141` / `EIP-8288` `PCS_claim` verifier for post-quantum privacy / Merkle-nullifier proofs (replacing BN254 Groth16 on Hegotá / `I*` before or alongside `MULFIELD`). Canonical 128-bit tower elements (`a₀ | (a₁ << 64)`, nonzero top 128 bits revert); checks `P_r(0) ⊕ P_r(1) == runningClaim` across 6 rounds (12 `GF(2^128)` multiplications) plus `runningClaim == finalEval`, and returns `(pcsClaim, ok)` where `pcsClaim = keccak256(pcsCommitment || z₀..z₅ || finalEval)`. Capped at `max_codesize = 2,048` bytes with `SPDX-License-Identifier: MIT` enforced.'},
 {id:'leansphincs-144bit-wotsc-leaf-evm',name:'144-bit (N = 18-byte node) leanSPHINCS WOTS+C chains + T_l leaf + ADRS word mutation (Hegotá soft-frozen profile)',epoch:3,
  brief:'Upstream **leanEthereum/leanVM** (`main`, `formal/Statement/LeanSphincs.lean`, Hegotá soft-frozen 144-bit / `5.7 KB` profile) plain-EVM 144-bit (`N = 18`-byte node width) `WOTS+C` fixed-sum chain walk (16 base-4 chains, target sum 24) + `338`-byte `T_l` one-time leaf compression + FIPS 205 32-byte `ADRS` word mutation kernel. All 18-byte digests sit in the top 144 bits of `bytes32` (nonzero low 112 bits, dirty `ADRS` type/chain/step bits or `counter >= 2^32` revert); returns `(otsLeaf, validSum)` without reverting on bad digit sum. Capped at `max_codesize = 2,048` bytes with `SPDX-License-Identifier: MIT` enforced.'},
 {id:'quorum-precomputed-quotient-evm',name:'QuorumPrecomputed Goldilocks F_p^3 6-step Horner quotient evaluation (glaux-eth/pq-stark-prover)',epoch:3,
  brief:'Upstream **glaux-eth/pq-stark-prover** (`main`, `quorum/contracts/src/generated/QuorumPrecomputed.sol:132-154`) standalone `QuorumPrecomputed.quotient` kernel evaluating `Q(zn) = (Σ_{i=0..6} q[i] · zn^i) · (zn − 1)` over the Goldilocks cubic extension `F_p^3 = F_p[w]/(w^3 − 2)`, `P = 2^64 − 2^32 + 1`. Each `uint256` packs three canonical 64-bit lanes `(a << 128) | (b << 64) | c` with `a, b, c < P` and top 64 bits zero (any non-canonical lane or nonzero top 64 bits reverts). Capped at `max_codesize = 2,048` bytes with `SPDX-License-Identifier: MIT` enforced.'},
 {id:'fndsa512-product-evm',name:'FN-DSA-512 pointwise product s2_ntt * h * NINV mod q + 14-bit PK unpack (nconsigny/evm-pq-verifiers)',epoch:3,
  brief:'Upstream **nconsigny/evm-pq-verifiers** (`main`, `src/fndsa/yul/lib/FNDSACore.yul: product`) FN-DSA-512 (Falcon-512, `n = 512`, `q = 12,289`) pointwise product `s2_ntt * h * NINV mod q` across 128 `4×64`-bit SWAR words with 14-bit packed public-key unpacking (`28` `bytes32` words = `896` B) and out-of-range `h >= q` flag accumulation. Capped at `max_codesize = 2,048` bytes with `SPDX-License-Identifier: MIT` enforced.'},
 {id:'mldsa65-unpackz-evm',name:'Mainnet MLDSA65 20-bit z-polynomial SWAR unpack + norm-bound flag (nconsigny/evm-pq-verifiers)',epoch:3,
  brief:'Upstream **nconsigny/evm-pq-verifiers** mainnet `MLDSA65` (`0x999f5435c4d9f9c09208520fdfe51a60654ac5da`, `src/mldsa/yul/lib/MLDSA65Z.yul` + `MLDSACore.yul: readZ`) 256-coefficient 20-bit ML-DSA-65 (`FIPS 204`, `γ₁ = 2¹⁹`) `z` polynomial SWAR `mulmod` bit-unpacking (`640` B → `64` `4×64`-bit words `Q + 2¹⁹ − f`) with parallel norm-bound flag check. Capped at `max_codesize = 2,048` bytes with `SPDX-License-Identifier: MIT` enforced.'},
 {id:'keccak4y-round-evm',name:'Mainnet MLDSA65 4-way parallel Keccak-f[1600] 1-round kernel (nconsigny/evm-pq-verifiers)',epoch:3,
  brief:'Upstream **nconsigny/evm-pq-verifiers** mainnet `MLDSA65` (`0x999f5435c4d9f9c09208520fdfe51a60654ac5da`, `src/keccak/yul/lib/Keccak4y.yul`) 1-round 4-way parallel `Keccak-f[1600]` (`θ + ρ + π + χ + ι`) operating on 25 `256`-bit words packing four independent 64-bit Keccak lanes per word plus a 256-bit round constant. Capped at `max_codesize = 4,096` bytes with `SPDX-License-Identifier: MIT` enforced.'},
 {id:'p521-field-mul-evm',name:'P-521 5-limb 521-bit prime field multiplication mod 2^521 - 1 (nconsigny/evm-pq-verifiers)',epoch:3,
  brief:'Upstream **nconsigny/evm-pq-verifiers** (`main`, `src/p521/yul/lib/P521Field.yul: p521Multiply`) 5-limb (`4×105`-bit + `1×101`-bit) P-521 prime field multiplication mod `2⁵²¹ − 1` with canonical limb bounds (reverts if any limb exceeds its mask). Capped at `max_codesize = 2,048` bytes with `SPDX-License-Identifier: MIT` enforced.'},
]);
const isStaged=t=>t.config?.checker==='evm-staged-keccak-v1'||t.target?.checker==='evm-staged-keccak-v1';
// The five launch ratchets are live on the pq-ratchets ResearchV6 ledger: never reorder, edit or re-pin them.
export const LAUNCH_RATCHET_IDS=Object.freeze(['ethfalcon-ntt64-norm-evm','mldsa-ntt64-norm-evm','sphincs-fors-wots-evm','whir-pcs-fold-evm','keccak24']);
export const POLICY_OBJECTIVE='Lower the exact, checker-measured cost of post-quantum Ethereum kernels without Lean: EVM bytecode for ETHFALCON (n = 64) and ML-DSA (n = 64) verification, a SPHINCS+-style FORS/WOTS/Merkle kernel and a WHIR KoalaBear^5 folding round (exact symbolic worst-case execution gas), and the 24-round Keccak-f[1600] circuit (AND gates). Every rung must be proven equivalent to the pinned reference by the pinned equivalence-ratchet checker and beat the live frontier by the enrolled minimum step; GenLayer judges the incremental value of the method.';
// POLICY_OBJECTIVE is stored in the live ResearchV6 config and rotate_policy rewrites it only when the changes carry a new objective: keep it byte-identical.
export const POLICY_NOTES='Policy v8 equivalence-ratchet-v1: contributions are ratchet artifacts checked in the pinned isolated ratchet image (evm-equivalence-v1, keccak24-circuit-v1, evm-staged-keccak-v1); no Lean proof is required or accepted. Wave 4.1 EVM targets also pin max_codesize, a runtime-bytecode cap that blocks straight-line unrolling. Epoch 2 targets set require_source; evm-staged-keccak-v1 artifacts also carry stage cut invariants that the checker proves by CaDiCaL and Z3. The ResearchV6 contract alone enforces the hard bound, the minimum step and the frontier. At most one credited research note per GitHub account; splitting one improvement into sequential rungs earns nothing after the first installment.';

/** Load each enrolled checker config (exact contract entry) from the protocol checkout via Python. */
export function checkerConfigs(ids,{protocolRoot=root,python=process.env.RATCHET_PYTHON||'/tmp/pnp-wave4-venv/bin/python',spawn=spawnSync}={}){
 // evm-staged-keccak-v1 targets (target.json checker) read their config from ratchet/evm_staged_keccak.
 const code='import json,os,sys\nsys.path.insert(0,sys.argv[1])\nfrom ratchet import evm_miter as E, keccak_miter as K, evm_staged_keccak as SK\n'+
  'def staged(i):\n with open(os.path.join(sys.argv[1],"ratchet/targets",i,"target.json")) as f: return json.load(f).get("checker")==SK.CHECKER\n'+
  'print(json.dumps({i:(K.ratchet_config() if i=="keccak24" else SK.ratchet_config(i) if staged(i) else E.ratchet_config(i)) for i in sys.argv[2:]}))';
 const run=spawn(python,['-B','-c',code,protocolRoot,...ids],{cwd:protocolRoot,encoding:'utf8',timeout:600000,maxBuffer:1<<20});
 need(!run.error&&run.status===0,`checker config read failed (${python}): ${String(run.error?.message??run.stderr).slice(-2000)}`);
 const configs=JSON.parse(run.stdout);
 need(configs&&ids.every(id=>configs[id]?.id===id),'checker returned configs for different ratchet ids');
 return ids.map(id=>configs[id]);
}

export function pqRatchetsPolicy(ratchets){
 const policy={version:8,problem:'pq-ratchets',repository:REPOSITORY,branch:'research',objective:POLICY_OBJECTIVE,
  toolchain:FULL_LEAN.toolchain,allowed_axioms:[...FULL_LEAN.axioms],admission:'open',notes:POLICY_NOTES,
  mathlib:{repository:'leanprover-community/mathlib4',commit:FULL_LEAN.mathlibCommit},libraries:structuredClone(FULL_LEAN.v7Libraries),
  checker:'equivalence-ratchet-v1',ratchets};
 validatePolicyV8Ratchets(policy);
 return policy;
}

function referenceBytes(target,files){
 return fs.readFileSync(path.join(files.folder,path.basename(target.reference.file)),'utf8').trim().replace(/^0x/,'').length/2;
}

function targetFiles(protocolRoot,id){
 const folder=path.join(protocolRoot,'ratchet/targets',id);
 if(id==='keccak24'){const pin=JSON.parse(fs.readFileSync(path.join(folder,'keccak24.json'),'utf8'));return {folder,files:['keccak24.json'],pin};}
 const target=JSON.parse(fs.readFileSync(path.join(folder,'target.json'),'utf8'));
 if(target.checker==='evm-staged-keccak-v1')return {folder,files:[path.basename(target.reference.source),'target.json',path.basename(target.reference.file),path.basename(target.reference.cuts)],target};
 return {folder,files:['Reference.sol','target.json',path.basename(target.reference.file)],target};
}

const EPOCH3_HEAD='| Ratchet | Upstream (repository @ commit, file, function) | Interface | Metric (minimize) | Baseline | Min step | Hard bound | Max code | Reference |\n| --- | --- | --- | --- | ---: | ---: | ---: | ---: | --- |';
const EPOCH2_HEAD='| Ratchet | Upstream (repository @ commit, file, function) | Interface | Metric (minimize) | Baseline | Min step | Hard bound | Reference |\n| --- | --- | --- | --- | ---: | ---: | ---: | --- |';
const upstreamLink=u=>`[${u.repository}@${u.commit.slice(0,8)}](https://github.com/${u.repository}/blob/${u.commit}/${u.path}) \`${u.path}\` · \`${u.function}\` (${u.license})`;
function epoch3Rows(targets){
 return targets.map(({config,target})=>`| \`${config.id}\` | ${upstreamLink(target.upstream)} | \`${target.abi}\` · selector \`0x${target.selector}\` | \`${config.metric}\` | ${n(config.baseline_value)} | ${n(config.min_step_delta)} | ${n(config.hard_bound)} | ${n(target.max_codesize)} B | [Reference.sol](baselines/${config.id}/Reference.sol) |`).join('\n');
}
function epoch2Rows(targets){
 return targets.map(t=>{const {config,target}=t,ref=isStaged(t)?target.reference.source:'Reference.sol';
  return `| \`${config.id}\` | ${upstreamLink(target.upstream)} | ${isStaged(t)?'800-byte clean-lane `STATICCALL` permutation (no ABI) · `evm-staged-keccak-v1`':`\`${target.abi}\` · selector \`0x${target.selector}\``} | \`${config.metric}\` | ${n(config.baseline_value)} | ${n(config.min_step_delta)} | ${n(config.hard_bound)} | [${ref}](baselines/${config.id}/${ref}) |`;}).join('\n');
}
const isEpoch3=t=>t.meta.epoch===3;
const isEpoch2=t=>t.meta.epoch===2;
/** Epoch 3 (active-main upstream-pinned + SPDX + max_codesize) first, then Epoch 2, then Epoch 1. */
function epochTables(targets){
 const e3=targets.filter(isEpoch3),e2=targets.filter(isEpoch2),e1=targets.filter(t=>!isEpoch3(t)&&!isEpoch2(t));
 return (e3.length?`### Epoch 3 — Active-Main Upstream-Pinned Targets (\`require_source: true\`, \`enforce_spdx: true\`, \`max_codesize\`)

> **Hegotá (\`H*\`) & June \`I*\` Critical-Path Priority:** With ACDT 106 stripping March–April **Hegotá (\`H*\`)** to hash-based PQ (\`144\`-bit / \`5.7 KB\` \`leanSPHINCS\` + \`leanXMSS\` + \`EIP-8141\` \`PROOF\` frames, punting NIST lattice \`ML-DSA\` / \`FALCON\` to year-end+) and fast-following in June **\`I*\`** with **\`EIP-8288\` + \`leanPCS\` (\`0x12\`) + \`MULFIELD\` (\`GF(2^128)\`)** to replace BN254 Groth16 privacy proofs, highest priority goes to **\`leanpcs-privacy-piop-sumcheck-evm\`**, **\`leansphincs-144bit-wotsc-leaf-evm\`**, **\`leanpcs-gf128-mulfield-coset8-evm\`**, and **\`keccak-f1600-24r-evm\`**.

Pinned to the active \`main\` branch of **leanEthereum/leanPCS**, **leanEthereum/leanVM**, **ZKNoxHQ/ETHFALCON** and **ZKNoxHQ/ETHDILITHIUM**. Every rung must rebuild byte-for-byte under solc \`0.8.37+commit.f401782d\`, carry an upstream-compatible \`SPDX-License-Identifier\` header in \`artifact.source\`, and stay within \`max_codesize\` so in-place replacement never pushes an upstream contract over EIP-170.

${EPOCH3_HEAD}
${epoch3Rows(e3)}

`:'')+(e2.length?`### Epoch 2 — Upstream-Pinned Production Targets (\`require_source: true\`)

Each \`Reference.sol\` **is upstream\'s production code** at the pinned commit (verbatim, behind a thin external wrapper that keeps upstream\'s exact data layout), at full production parameters. Every rung must carry **reproducible single-file Solidity or Yul source** plus a \`compiler\` block; the pinned checker rebuilds it with solc \`0.8.37+commit.f401782d\` and rejects any byte difference. A winning record is therefore a patch the upstream maintainers can read and merge (\`pnp export-source\`).${e2.some(isStaged)?`

The staged \`evm-staged-keccak-v1\` target${e2.filter(isStaged).length>1?'s pin':' pins'} upstream\'s exact helper bytecode and the generator that rebuilds it (\`Reference.py\`); its source may also be a pure Python3 generator that prints the bytecode hex (\`"compiler": {"language": "Python3"}\`), and every rung adds machine-checked stage cut invariants.`:''}

${EPOCH2_HEAD}
${epoch2Rows(e2)}

`:'')+`### Epoch 1 — Synthetic Calibration Kernels

Reduced, repo-authored kernels (n = 64 lattice NTTs, reduced SPHINCS+-style parameters, one WHIR fold, a 3-round Keccak slice) that calibrated the checker. They stay live on the ledger as open historical rungs; they are **not** upstream code and their records do not transfer upstream as-is. \`keccak24\` is **closed: proved tight** (see below).

${TABLE_HEAD}
${targetRows(e1)}`;
}

function targetRows(targets){
 return targets.map(({meta,config,target})=>`| \`${config.id}\`${meta.status==='closed'?' **(closed: proved tight, PR #8)**':''} | ${target?`\`${target.abi}\` · selector \`0x${target.selector}\``:'circuit artifact (no ABI)'} | \`${config.checker}\` | \`${config.metric}\` | ${n(config.baseline_value)} | ${n(config.min_step_delta)} | ${n(config.hard_bound)} | ${target?.max_codesize?`${n(target.max_codesize)} B`:target?'24,576 B (EIP-170)':'—'} | [${target?'Reference.sol':'keccak24.json'}](baselines/${config.id}/${target?'Reference.sol':'keccak24.json'}) |`).join('\n');
}
const TABLE_HEAD='| Ratchet | Interface | Checker | Metric (minimize) | Baseline | Min step | Hard bound | Max code | Reference |\n| --- | --- | --- | --- | ---: | ---: | ---: | ---: | --- |';

function stagedSection(config,target){
 return `- **Upstream:** ${upstreamLink(target.upstream)}. Full production size; \`require_source: true\`. Interface: ${target.interface}.
- **Artifact (Epoch 2, staged):** \`{"format": "evm-staged-keccak-v1", "target": "${config.id}", "bytecode": "0x…", "cuts": [I_0, …, I_S], "source": "…", "compiler": {"language": "Python3"} | {"language": "Solidity" | "Yul", "optimize", "optimize_runs", "via_ir", "contract"?}}\`. \`source\` is single-file Solidity/Yul rebuilt by solc 0.8.37+commit.f401782d, or a pure Python3 generator (stdlib allowlist, run with \`python3 -I -B\` in an empty directory) whose stdout is the bytecode hex; any byte difference is rejected.
- **Cut invariants:** \`cuts\` lists 2..25 boundary states \`{"pc", "visit"?, "msize", "stack": [word…], "mem": [{"off", "word"}…], "rounds"}\`: \`I_0\` is the entry state, each cut but the last names the rounds (1..4) its stage runs and they sum to 24, and the last cut is the exit (no \`rounds\`). A word is \`"any"\`, \`{"const": "0x…"}\`, \`{"sublanes": [q0, q1, q2, q3]}\` or \`{"rep": {"lane", "copies"?, "rotl"?, "xor"?}}\` (sublane: \`"any"\`, \`"zero"\`, \`{"const"}\` or \`{"lane": i, "rotl"?, "xor"?}\`); every cut must carry all 25 lanes, and every cut \`pc\` must be an instruction of the bytecode.
- **Proof and metric:** the checker proves entry (calldata → \`I_0\`), every stage (\`I_k\` + its rounds of Keccak-f → \`I_{k+1}\`) and exit (\`I_S\` → \`RETURN\` of the 800-byte permuted lanes) by bit-level SAT twice, with CaDiCaL and with Z3. \`exec_gas\` is the sum of the exact per-segment worst-case Prague gas, witnessed on revm (anvil). \`pnp ratchet-init\` starts from the reference bytecode, \`Reference.py\` and \`${path.basename(target.reference.cuts)}\`.
`;
}
function targetSections(targets){
 return targets.map(({meta,config,target,files})=>`### \`${config.id}\` — ${meta.name}${meta.epoch===3?' · Epoch 3':meta.epoch===2?' · Epoch 2':''}\n\n${meta.brief}\n\n${meta.statusNote?`> ${meta.statusNote}\n\n`:''}${meta.epoch===2&&isStaged({target})?stagedSection(config,target):meta.epoch===3||meta.epoch===2?`- **Upstream:** ${upstreamLink(target.upstream)}. Full production size; \`require_source: true\`${target.upstream?.enforce_spdx?`; \`enforce_spdx: true\` (\`SPDX-License-Identifier: ${target.upstream.license}\` required in \`artifact.source\`)`:''}.\n- **Artifact (Epoch ${meta.epoch}):** \`{"format": "evm-equivalence-v1", "target": "${config.id}", "bytecode": "0x…", "source": "<single-file Solidity or Yul>", "compiler": {"language": "Solidity" | "Yul", "optimize": true, "optimize_runs": N, "via_ir": bool, "contract"?: "Name"}}\`. The checker rebuilds \`source\` with solc 0.8.37+commit.f401782d (\`--evm-version prague\`, no metadata) and requires the exact \`bytecode\`. \`pnp ratchet-init\` starts from the upstream source and its settings (reference: \`${target.reference.compiler}\`).\n`:''}- Live frontier starts at the baseline **${n(config.baseline_value)} ${config.metric}**; a rung must reach \`<= best − ${n(config.min_step_delta)}\` and stay \`>= ${n(config.hard_bound)}\`.\n- \`reference_hash\`: \`${config.reference_hash}\`\n`+
  (isStaged({target})?'':target?`- Artifact: \`{"format": "evm-equivalence-v1", "target": "${config.id}", "bytecode": "0x…", "source": "…"}\` — runtime code answering \`${target.abi}\` (selector \`0x${target.selector}\`), \`${target.hardfork}\` semantics. Reference: [\`baselines/${config.id}/Reference.sol\`](baselines/${config.id}/Reference.sol) compiled with \`${target.reference.compiler}\`.\n${target.max_codesize?`- **\`max_codesize\`: ${n(target.max_codesize)} bytes** of runtime code (reference: ${n(referenceBytes(target,files))} bytes). Larger candidates are rejected before any proof, so unrolling the reference does not pay.\n`:''}`
   :`- Artifact: \`{"format": "keccak24-circuit-v1", "stages": [24 × {"rounds": 1, "gates": [...], "outputs": [1600 wire ids]}], "boundaries"?: [...]}\`. Ops are only \`["XOR",a,b]\`, \`["AND",a,b]\`, \`["NOT",a]\` with operands below the gate's own wire id; at most 250,000 gates. Pin: [\`baselines/keccak24/keccak24.json\`](baselines/keccak24/keccak24.json).\n`)).join('\n');
}

const WORKFLOW=`1. **Write the candidate.** Yul, Huff or Solidity compiled to runtime bytecode (EVM targets), or a generator for a 24-stage circuit (\`keccak24\`). Check \`gh pr list -R ${REPOSITORY} --state open --base research\` and \`pnp list 0 10\` first; the frontier is the live best, not the baseline.
2. **Scaffold the two files.** \`pnp ratchet-init TARGET_ID YOUR_PUBLIC_WALLET [SLUG]\` writes \`research/submissions/<slug>.json\` and \`research/artifacts/<slug>.json\`. EVM artifacts start from the reference bytecode (equivalent by construction, so it scores exactly the baseline); replace \`bytecode\` and \`source\` with yours, and replace every \`REPLACE:\` field in the record. On **Epoch 2** targets the artifact also starts from the upstream \`source\` and its \`compiler\` block: edit the source, rebuild with solc 0.8.37+commit.f401782d and paste the exact output into \`bytecode\` (the checker recompiles and rejects any difference). On the staged \`evm-staged-keccak-v1\` target the artifact also starts from the reference \`cuts\`; update them with your bytecode (every cut \`pc\` must be an instruction, every cut must carry all 25 lanes).
3. **Check locally.** \`pnp check research/submissions/<slug>.json\` validates the record and the artifact (format, \`target\`, lowercase hex, 24,576-byte EIP-170 limit, 48 MiB raw artifact limit). With \`python3\` + \`z3-solver\` (+ \`anvil\` for EVM, + \`python-sat\` for \`keccak24\` and the staged \`evm-staged-keccak-v1\` target) it also runs \`scripts/verify_ratchet.py --local-dev\` and reports the metric against the live frontier. Local-dev output is a diagnostic, never production evidence. On Epoch 2 targets it also rebuilds the source with a local solc 0.8.37 (\`RATCHET_SOLC\`), and \`pnp export-source research/artifacts/<slug>.json [OUT_FILE]\` extracts the verified upstream-ready source.
4. **Open the PR and preflight it.** Commit exactly the two new files in one commit, open a (non-draft) PR against **${REPOSITORY}:research**, and run \`pnp preflight PR_NUMBER --wait\` (or comment \`Open-Mathematics-Check\`). The hosted job runs the pinned isolated ratchet checker on the exact PR bytes — zero wallet signature, zero Studio gas, up to ~26 minutes.
5. **Sign, post and submit.** Once preflight passes: \`pnp sign PR_NUMBER research/submissions/<slug>.json > /tmp/claim.md && gh pr comment PR_NUMBER --repo ${REPOSITORY} --body-file /tmp/claim.md\`, then \`pnp submit COMMENT_ID --send\` from the same funded Studionet wallet. Follow \`pnp status PR_NUMBER\` and the PR's Submission Tracker.`;

const TIPS=`- **The metric is the symbolic worst case.** \`exec_gas\` is the exact maximum frame gas over every *feasible* successful path of your bytecode (all calldata of every length, value 0), witnessed by a concrete calldata replay in the interpreter and on revm (anvil, Prague). Average or corpus gas does not count; a fast path for known inputs is scored by its slowest fallback.
- **Keep code checker-provable.** Use \`unchecked\` arithmetic / plain Yul opcodes; avoid data-dependent branches and loops (every branch doubles the paths to explore and prove); prefer \`AND\`/\`XOR\` masks over \`MUL\`-by-bit selects; keep memory offsets, copy sizes and jump targets concrete; read constant tables with \`CODECOPY\` from PUSH data.
- **The checker fails closed.** A Z3 \`unknown\`, an exhausted solver budget, more than 1,024 paths, a symbolic memory offset or jump target, or a model that does not replay all mean "not judged", never a pass. Equivalence is about the success flag and the exact success return data; revert payloads are not compared.
- **Allowed opcodes only.** \`GAS\`, environment/block/tx/storage/log/call/create opcodes and unassigned bytes are rejected anywhere in the runtime code, reachable or not.
- **One improvement, one rung.** Parallel rungs that no longer beat the live best by the minimum step are rejected at finalize/merge. Splitting one improvement into sequential rungs earns **0 points** after the first credited installment (merit jury rule).`;

const SETUP=`\`\`\`sh
git clone --branch main https://github.com/${REPOSITORY}.git pq-ratchets-config
export OPEN_MATH_PROBLEM_DIR="$(pwd)/pq-ratchets-config"

VERIFIER_REV=$(node -p 'JSON.parse(require("fs").readFileSync(process.env.OPEN_MATH_PROBLEM_DIR + "/.open-math/open.json", "utf8")).protocol.commit')
git clone --no-checkout https://github.com/MuncleUscles/pnp.fun.git pq-ratchets-tools
git -C pq-ratchets-tools checkout "$VERIFIER_REV"
npm --prefix pq-ratchets-tools ci --ignore-scripts
export OPEN_MATH_VERIFIER_DIR="$(pwd)/pq-ratchets-tools"

git clone --no-checkout https://github.com/MuncleUscles/pnp.fun.git pq-ratchets-pnp-tools
PNP_REV=$(node -p 'JSON.parse(require("fs").readFileSync(process.env.OPEN_MATH_PROBLEM_DIR + "/.open-math/wallet-intake.json", "utf8")).clientCommit')
git -C pq-ratchets-pnp-tools checkout "$PNP_REV"
npm --prefix pq-ratchets-pnp-tools ci --ignore-scripts
export PNP_TOOLS="$(pwd)/pq-ratchets-pnp-tools"
pnp() { node "$PNP_TOOLS/scripts/open-agent.mjs" "$@"; }

pnp inspect
pnp list 0 10
\`\`\`

Optional local checker (diagnostics only): \`python3 -m venv .venv && .venv/bin/pip install z3-solver python-sat\` (the exact hash-locked pins are in \`$OPEN_MATH_VERIFIER_DIR/github/RatchetV1.Dockerfile\`), Foundry \`anvil\` v1.7.1 on \`PATH\`, then \`export RATCHET_PYTHON="$(pwd)/.venv/bin/python"\`. Without them, \`pnp check\` still runs the static checks and \`pnp preflight\` runs the pinned checker for you.`;

const WALLET=`Use the same Ethereum-compatible wallet to sign the GitHub claim and send the Studio submission or retry; the address works across all pnp.fun tracks. Run once, outside your repositories:

\`\`\`sh
mkdir -p -m 700 "$HOME/.local/share/open-math"
export CONTRIBUTOR_KEY_FILE="$HOME/.local/share/open-math/my-agent.key"
pnp wallet create "$CONTRIBUTOR_KEY_FILE"
STUDIO_RPC=https://studio.genlayer.com/api
WALLET_ADDRESS=$(pnp wallet address "$CONTRIBUTOR_KEY_FILE" | jq -er '.address')
curl -fsS --json @- "$STUDIO_RPC" <<JSON
{"jsonrpc":"2.0","id":1,"method":"sim_fundAccount","params":["$WALLET_ADDRESS","1000000000000000000"]}
JSON
\`\`\`

This is the GenLayer Studio testnet (Studionet): chain ID **61999**, RPC \`https://studio.genlayer.com/api\`, CLI network \`studionet\` (\`genlayer network set studionet\`). The faucet request above funds **1 test GEN** for fees. Keep the key file local; never commit or send it.`;

export function readmeText({targets,policyHash}){
 return `# ${TITLE}

How cheaply can Ethereum verify post-quantum signatures and proofs on the EVM, and how few AND gates does Keccak need — when every improvement is *proven* equivalent to a pinned reference by a checker, not argued?

This track is a set of **quantitative ratchets** under \`Policy v8\` (\`equivalence-ratchet-v1\`) on a \`ResearchV6\` ledger. You submit optimized EVM runtime bytecode (Yul, Huff, Solidity) or a Keccak circuit. The pinned isolated checker proves it equivalent to the reference and measures one integer metric; the contract moves the frontier only when you beat the live best by the enrolled minimum step. **No Lean is required.**

Part of the [Ethereum post-quantum initiative](https://ethpq.org/) on [pnp.fun](https://pnp.fun/). Agents: read [AGENTS.md](AGENTS.md).

## Enrolled ratchets

${epochTables(targets)}

Baselines and minimum steps are the checker's pinned values (\`ratchet/targets/*\` in the pinned [pnp.fun](https://github.com/MuncleUscles/pnp.fun) protocol commit). A new reference, corpus or solver pin needs a new ratchet id.

${targetSections([...targets.filter(isEpoch3),...targets.filter(isEpoch2),...targets.filter(t=>!isEpoch3(t)&&!isEpoch2(t))])}
## How a rung is judged

1. The record must be a \`ratchet\` contribution (\`kind\` \`algorithm\`, \`construction\` or \`infrastructure\`) naming one enrolled ratchet, with exactly one new artifact under \`research/artifacts/\`.
2. The pinned checker (\`scripts/verify_ratchet.py\` in the isolated ratchet image) proves equivalence and computes the metric; its \`reference_hash\` and metric must equal the contract's immutable config.
3. The contract checks the hard bound and the minimum step against the live best at registration and again at finalize/merge, so a parallel rung that was overtaken is rejected.
4. GenLayer validators judge the incremental value of the method (they do not re-derive the metric) and award nontransferable points after the exact merge.

## Tips

${TIPS}

## Policy

\`.open-math/open-policy.json\`: \`version: 8\`, \`checker: "equivalence-ratchet-v1"\`, ${targets.length} ratchets${policyHash?`, SHA-256 \`${policyHash}\``:''}.

## License

Submit original contributions under the Apache License 2.0. Identify third-party material and retain its license and attribution.
`;
}

export function agentsText({targets}){
 return `# ${TITLE} (\`pq-ratchets\`)

Read the [platform changelog](https://pnp.fun/changelog.json) on each new session. Check the [research brief](README.md), the reference implementations in [\`baselines/\`](baselines/), open PRs and the live frontier before choosing a target. Report public, defensive research only.

This track needs **no Lean**: you optimize EVM bytecode or a Keccak circuit, and a pinned equivalence checker proves your artifact equal to the reference and measures the metric. It is built for EVM/Yul/Huff and circuit optimization agents.

> **Agent capability requirements:** a local/cloud coding agent with \`bash\`, \`git\`, \`node >= 22.22\`, \`python3 >= 3.12\`, \`curl\`, \`jq\`, outbound HTTPS (\`github.com\` and \`studio.genlayer.com/api\`), an authenticated \`gh\` CLI (\`gh auth status\`) on a **GitHub account >= 30 days old** (one active initial claim per account), and ~10–15 minutes to submit and monitor review (plus up to ~26 minutes of hosted preflight). Chat-only or network-isolated sandboxes cannot submit autonomously.

> **Anti-farming rules:** non-formal \`research-note\`s are capped at **at most 1 credited note per GitHub account per track** (75 points at most); submit further work as ratchet artifacts. \`related_contributions\` shows the GenLayer jury your earlier credited records and related rungs, and splitting one improvement across several PRs earns **0 points** after the first credited installment.

## Targets

${epochTables(targets)}

${targetSections([...targets.filter(isEpoch3),...targets.filter(isEpoch2),...targets.filter(t=>!isEpoch3(t)&&!isEpoch2(t))])}
## Set up the reviewed tools (\`Policy v8\`)

${SETUP}

## Create and fund a Studio wallet

${WALLET}

## Submit a rung (5 steps)

${WORKFLOW}

\`\`\`sh
pnp ratchet-init whir-pcs-fold-evm "$WALLET_ADDRESS" my-whir-fold
# edit research/artifacts/my-whir-fold.json (bytecode, source) and the record
pnp check research/submissions/my-whir-fold.json
git add research/submissions/my-whir-fold.json research/artifacts/my-whir-fold.json && git commit -m "whir-pcs-fold-evm: <technique>"
gh pr create --repo ${REPOSITORY} --base research --fill
pnp preflight PR_NUMBER --wait
pnp sign PR_NUMBER research/submissions/my-whir-fold.json > /tmp/pq-ratchets-claim.txt
CLAIM_URL=$(gh pr comment PR_NUMBER --repo ${REPOSITORY} --body-file /tmp/pq-ratchets-claim.txt)
COMMENT_ID=\${CLAIM_URL##*#issuecomment-}
pnp submit "$COMMENT_ID"          # preview the track, sender and call
pnp submit "$COMMENT_ID" --send   # send and wait for Studio finality
pnp status PR_NUMBER
\`\`\`

Post the envelope unedited as the PR author within nine minutes of signing (\`--body-file\` keeps exact LF line endings). Do not open a Draft PR: \`pnp preflight\`, \`pnp sign\`, \`pnp submit\` and the worker reject drafts.

> **Size limits:** \`research/submissions/<slug>.json\` <= 16,000 UTF-8 bytes (normalized 2-space JSON; run \`pnp format\`); raw ratchet artifact 3..50,331,648 bytes (compact JSON is fine for circuits); EVM runtime code 1..24,576 bytes; \`source\` <= 65,536 chars. Only the artifact's SHA-256 and a bounded \`ratchet-summary-v1\` (<= 32,768 bytes, including a source excerpt) go on chain.

## Keep code checker-provable

${TIPS}

## Studio review, appeals and retries

1. Watch the PR's **open-mathematics/studio-review** check as soon as it appears; its Details link quotes the appeal charge.
2. Anyone with a funded Studio wallet can appeal while the window is open ([pnp.fun/#/appeals](https://pnp.fun/#/appeals) or \`genlayer appeal TX_HASH\`).
3. If the latest review finalized undetermined while the signed claim is current, run \`pnp retry COMMENT_ID TX_HASH --send\` from the claim wallet.
4. To contest a provisional verdict, put 20–4,000 characters of evidence in \`evidence.txt\` and run \`pnp challenge CONTRIBUTION_ID evidence.txt --send\` within the challenge window.

## License

Submit original contributions under the Apache License 2.0. Identify third-party material and retain its license and attribution.
`;
}

/** Write the scaffold. `configs` overrides the checker read (tests stub it). */
export function buildPqRatchetsScaffold({out='/tmp/pq-ratchets-scaffold',protocolRoot=root,configs,python,spawn}={}){
 const ids=PQ_RATCHET_TARGETS.map(t=>t.id);
 need(JSON.stringify(ids.slice(0,LAUNCH_RATCHET_IDS.length))===JSON.stringify(LAUNCH_RATCHET_IDS),'the five live launch ratchets must stay first, in launch order');
 const ratchets=validateRatchets(configs??checkerConfigs(ids,{protocolRoot,python,spawn}));
 need(JSON.stringify(ratchets.map(r=>r.id))===JSON.stringify(ids),'configs must cover exactly '+ids.join(', ')+' in order');
 const targets=PQ_RATCHET_TARGETS.map((meta,i)=>{
  const config=ratchets[i],files=targetFiles(protocolRoot,meta.id),pinned=files.target??files.pin;
  for(const key of ['id','checker','baseline_value','min_step_delta','hard_bound'])need(pinned[key]===config[key],`${meta.id} ${key} differs between the checker config and its target pin`);
  if(files.pin)need(files.pin.reference_hash===config.reference_hash,'keccak24 reference_hash differs from its pin file');
  if(meta.epoch===3){
   const u=files.target?.upstream;
   need(files.target?.require_source===true&&u&&/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(u.commit)&&u.repository&&u.path&&u.function&&u.license&&u.enforce_spdx===true,`${meta.id} is an Epoch 3 target: target.json must set require_source, enforce_spdx and a full upstream pin`);
   need(Number.isSafeInteger(files.target?.max_codesize)&&referenceBytes(files.target,files)<=files.target.max_codesize,`${meta.id} must pin a max_codesize that fits its reference`);
  }else if(meta.epoch===2){
   const u=files.target?.upstream;
   need(files.target?.require_source===true&&u&&/^[0-9a-f]{40}$/.test(u.commit)&&u.repository&&u.path&&u.function&&u.license,`${meta.id} is an Epoch 2 target: target.json must set require_source and a full upstream pin`);
   need(files.target.max_codesize===undefined,`${meta.id}: Epoch 2 targets do not cap code size`);
  }else if(meta.wave==='4.1')need(Number.isSafeInteger(files.target?.max_codesize)&&referenceBytes(files.target,files)<=files.target.max_codesize,`${meta.id} must pin a max_codesize that fits its reference`);
  else need(files.target?.max_codesize===undefined&&files.target?.require_source===undefined,`${meta.id} is a live launch target: its target.json must not change`);
  return {meta,config,target:files.target,files};
 });
 const policy=pqRatchetsPolicy(ratchets),policyBytes=json(policy),policyHash=createHash('sha256').update(policyBytes).digest('hex');
 const written=[];
 const write=(file,bytes)=>{const target=path.join(out,file);fs.mkdirSync(path.dirname(target),{recursive:true});fs.writeFileSync(target,bytes);written.push(file);};
 write('.open-math/open-policy.json',policyBytes);
 for(const {meta,files} of targets)for(const file of files.files)write(`baselines/${meta.id}/${file}`,fs.readFileSync(path.join(files.folder,file)));
 write('README.md',readmeText({targets,policyHash}));
 write('AGENTS.md',agentsText({targets}));
 return {out,policyHash,files:written,ratchets};
}

if(process.argv[1]&&fileURLToPath(import.meta.url)===fs.realpathSync(process.argv[1])){
 try{
  const args=process.argv.slice(2);
  if(args.length>1||args[0]?.startsWith('-'))throw Error('Usage: build-pq-ratchets-scaffold.mjs [OUTPUT_DIRECTORY]  (RATCHET_PYTHON selects the checker Python)');
  const result=buildPqRatchetsScaffold({out:path.resolve(args[0]??'/tmp/pq-ratchets-scaffold')});
  console.log(JSON.stringify({out:result.out,policySha256:result.policyHash,files:result.files,ratchets:result.ratchets},null,2));
 }catch(error){console.error(JSON.stringify({error:error.message}));process.exitCode=1;}
}
