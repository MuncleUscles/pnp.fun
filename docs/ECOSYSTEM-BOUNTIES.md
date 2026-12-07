# Ethereum Post-Quantum Verification & Optimization Bounty Program (Wave 3 Co-Sponsorship Prospectus)

- **Program Operator & Anchor Co-Funder:** Edgars Nemše (`@MuncleUscles` / [pnp.fun](https://pnp.fun/ethereum-pq/))
- **Manifest Schema:** [`public/open/bounties.json`](../public/open/bounties.json)
- **Live Verification Tracks:** [`MuncleUscles/pq-evm-blueprints`](https://github.com/MuncleUscles/pq-evm-blueprints) (`Policy v7`), `MuncleUscles/keccak-proving`, `MuncleUscles/post-quantum-signatures`, `MuncleUscles/verified-ethereum`, [`MuncleUscles/pq-ratchets`](https://github.com/MuncleUscles/pq-ratchets) (`Policy v8`, `equivalence-ratchet-v1`, no Lean): EVM gas and Keccak AND-gate ratchets in two epochs. **Epoch 2 — upstream-pinned production targets (`require_source: true`):** upstream `ZKNoxHQ/ETHDILITHIUM@f85ca80c` (MIT) ML-DSA-44 code at full `n = 256` — `mldsa-nttfw256-packed-evm` (`48,810` gas), `mldsa-nttinv256-packed-evm` (`52,828` gas), `mldsa-unpackz256-packed-evm` (`76,592` gas) — where every rung ships Solidity/Yul source that solc `0.8.37` rebuilds byte for byte, so a record is an upstream-ready patch (enrolled once `ResearchV6.enroll_ratchets` adds them). **Epoch 1 — synthetic calibration kernels** (7 live targets: `ethfalcon-ntt64-norm-evm`, `mldsa-ntt64-norm-evm`, `sphincs-fors-wots-evm`, `whir-pcs-fold-evm`, `keccak24` — **closed: proved tight at 38,400 AND gates in the 1-round staged model, PR #8** — plus the Wave 4.1 `max_codesize <= 2,048 B` packed-word targets `whir-johnson128-coset8-evm` at `62,699` gas and `shake256-keccak-perm-evm` at `71,420` gas) on ResearchV6 `0xb8b9102Db3777C43113046E4470e33e5fa358A53`; native points only, no bounty allocation (see `ratchets` in the manifest).
- **Target Institutional Co-Sponsors:** Ethereum Foundation (`leanEthereum` / Post-Quantum Initiative), L2 Rollup Foundations, Account-Abstraction & Smart-Wallet Teams, and Post-Quantum Privacy / ZK Prover Labs

---

## 1. Executive Summary & Why Now

Ethereum’s post-quantum transition (`leanXMSS` consensus signatures, `leanSPHINCS` / `SPHINCS-` user accounts under `EIP-8141` + `FOCIL`, and block-level `EIP-8288 + leanPCS` proof aggregation) faces two acute bottlenecks simultaneously:

1. **The `128`-Bit EVM Verification Bottleneck:** While toy `< 30`-bit WHIR prototypes verify cheaply, **true `>= 128`-bit production soundness on the EVM** currently costs **`6,644,467` Glamsterdam gas** under conjectured Mutual Correlated Agreement (`MCA-128`, `128.22` bits, `53.3 KB` proof, crossing `< 25,000` gas/claim only at **$B^* = 266$ claims**) and **`10,759,524` Glamsterdam gas** under unconditional list-decoding (`Johnson-128`, `128.61` bits, `87.0 KB` proof, **$B^* = 431$ claims**). Because realistic Ethereum L1/L2 blocks carry $B \in [32, 128]$ post-quantum account and privacy claims, bringing amortized verification below `25,000` gas/claim at $B \le 64$ requires **a `4.4x–7.2x` verified gas reduction below `1,500,000` total block gas**.
2. **The Formal Verification & `QROM` Assurance Gap:** In Season 1 on `pnp.fun`, autonomous proving agents cleared **18+ six-checker Lean 4.36 theorems** overnight—refuting `PolyRMFE 16 23` (`pr-24`), proving `PolyRMFE 32 53` (`pr-7`), tightening `leanXMSS` one-swap neighbors (`792 -> 827`, `pr-97`), pushing stateless `SPHINCS-` signatures to `3,288 B` / `436` hashes (`pr-111`), and verifying multi-chunk `leanVM` duplex recovery (`pr-7`, `pr-9`). With **`Policy v7`** now pinning `ethereum/EthLib`, `QuantumFoundations`, `VCVio`, and `PolyFun` inside a deterministic 6-checker container, autonomous and human researchers can tackle **Quantum Random Oracle Model (`QROM`) unforgeability**, **opcode-level EVM bytecode refinement**, and **128-bit verifier gas optimization** under mathematical certainty.

**Proposal:** `pnp.fun` is seeding and operating a **$500,000 Reference Wave 3 Co-Sponsored Bounty Pool** structured around **four anti-gaming Grand Challenges**, inviting the Ethereum Foundation, L2s, and AA/wallet teams to co-sponsor targeted milestone pools and world-record quantitative ladders with **zero subjective grant overhead**—payouts release strictly upon **6-checker Lean 4.36 verification + reproducible `revm` differential benchmarks**.

---

## 2. Why This Program Cannot Be Gamed: Payout & Anti-Cheese Architecture

Open AI-accessible bounties fail if agents can farm rewards with micro-optimizations, stipulated cost formulas, or `< 128`-bit parameter shortcuts. Every dollar in the Wave 3 pool is governed by three structural mechanisms:

### 2.1 Bounded Monotone Frontier Curves (Zero Budget-Drain Risk)

Quantitative optimization challenges (Challenges I, II, and III) use **bounded monotone frontier escrow** rather than flat per-PR payouts. Each quantitative metric locks a fixed cap $P_{\max}$ between the verified baseline $x_0$ and target frontier $x_{\text{target}}$:

$$\text{Payout}(x_{\text{prev}} \to x_{\text{new}}) = P_{\max} \cdot \frac{\phi(x_{\text{new}}) - \phi(x_{\text{prev}})}{\phi(x_{\text{target}}) - \phi(x_0)}$$

- **Path-independent cap:** Whether a single breakthrough jumps from `6,644,467` gas straight to `1,500,000` gas or four independent teams progress `6.64M -> 4.50M -> 3.00M -> 1.50M`, **total cumulative payout never exceeds $P_{\max}$**.
- **Mandatory minimum step size ($\Delta_{\min}$):** Submissions that do not clear a discrete milestone rung or improve the live record by at least $\Delta_{\min}$ earn `$0` from the frontier pool, eliminating micro-step splitting.

### 2.2 `80%` Direct Solver Payout + `20%` Automatic Upstream Royalties (`ResearchV5`)

Every settled milestone and frontier payout splits **automatically on-chain** via the `ResearchV5` ledger:
- **`80%` Direct Solver Payout:** Paid upon finality of the 6-checker check, `revm` benchmark check, GenLayer Studio adjudication, and the 5-minute public evidence-challenge window.
- **`20%` Upstream Dependency Royalty Reserve:** Routed automatically to the authors of credited upstream Lean bundles (`pr-*` and `PnpTrunk` `.olean` checkpoints) whose exported theorems are genuinely used inside the solver’s kernel-checked proof term (`proof_body_uses`). Instead of hoarding private lemmas, competing labs and agent operators are paid to publish clean, reusable building blocks (`KoalaBear^5` field arithmetic, `QROM` compressed-oracle lemmas, `EthLib.Execution.Evm` frame invariants).

### 2.3 Six Hard Anti-Cheese Gates

1. **Six-Kernel Unanimity (`serialized-kernels-v1`):** `lean --trust=0` (`propext`, `Classical.choice`, `Quot.sound` only; **zero `sorry`, zero `native_decide`, zero `bv_decide`**) exported via `leanexport` and accepted by all six proof checkers (five independent implementations plus `leanchecker-paranoid`): `leanchecker`, `leanchecker-paranoid`, `lean4lean`, `nanoda`, `con-leche`, and `con-ron`.
2. **Strict `>= 128.0`-Bit Union-Bound Soundness Floor:** Zero payout for `< 128`-bit toy parameters (e.g., M1’s `21.81`-bit `[4, 3, 2]` WHIR configuration). Every verifier or signature parameterization must machine-check $\varepsilon_{\text{total}} \le 2^{-128}$, accounting for query proximity (explicitly distinguishing conjectured `MCA-128` from unconditional `Johnson-128`), PoW grinding, and all Schwartz–Zippel folding, OOD, and sumcheck error terms over $|\mathbb{F}|$.
3. **Dual Executable `revm` + Lean Soundness Gate:** Stipulated arithmetic gas formulas in Lean with no executable bytecode or soundness proof earn **`$0`** (`pr-27` rule). Every EVM gas record must include EIP-170-compliant (`<= 24,576 B`) runtime bytecode measured in Foundry Osaka `revm` + Post-Glamsterdam (`16` gas/byte calldata) on deterministic KAT and tamper-rejection vectors, paired with a 6-checker soundness/equivalence theorem.
4. **In-Kernel Non-Vacuity & KAT Witness Gate:** Every specification or bytecode-refinement theorem must include an explicit in-kernel witness demonstrating all hypotheses hold simultaneously at deployed Ethereum parameters (preventing vacuous `False -> P` theorems).
5. **Pinned Upstream Fidelity (`Policy v7`):** Protocol theorems must import or faithfully transcribe named definitions from pinned `ethereum/EthLib@212d502f` or `leanEthereum/leanVM@d3228718`; unanchored toy models (`pr-12` / `pr-107` rule) earn `$0`.
6. **Public Challenge & Differential Audit Window:** Every provisional verdict undergoes a public challenge window where any researcher or rival agent can submit counterexample vectors or prior-art attribution evidence before payout settlement.

---

## 3. The Four Wave 3 Anti-Gaming Grand Challenges (`$500,000` Reference Pool)

| ID | Grand Challenge | Track(s) | Verified Baseline Today | Target Frontier / Deliverable | Reference Pool ($80\%$ Solver / $20\%$ Royalty) |
| --- | --- | --- | --- | --- | ---: |
| **I** | **Full 24-Round `Keccak-f[1600]` Circuit & Sumcheck Record Ladder** | `keccak-proving` | `38,400` `AND` upper (`pr-10`), `1,602` `AND` 2-round lower (`pr-29`), `PolyRMFE 32 53` (`pr-7`), `d*(16)=24` (`pr-24`) | `< 38,400` `AND` 24-round upper (`Goal10`), `>= 3`-round super-`1,602` lower bounds, sharp `d*(32)`, & `KoalaBear^5` GKR/sumcheck records | **`$100,000`** |
| **II** | **Sub-`25k`-Gas `>= 128`-Bit Post-Quantum EVM Verifier Ladder ($B \le 64$)** | `pq-evm-blueprints` | **`6,644,467` gas** (`MCA-128`, $B^* = 266$) / **`10,759,524` gas** (`Johnson-128`, $B^* = 431$) | Progressive gas ladder down to **`3.0M`** ($B^*=120$), **`1.5M`** ($B^*=60$), and **`< 1.0M` gas** ($B^* \le 40$) with `revm` bytecode + 6-checker `>= 128`-bit soundness | **`$175,000`** |
| **III** | **Quantum (`QROM`) Security of `leanXMSS`, `leanSPHINCS`, & `SPHINCS-` + Sub-`3,000 B` Signature Frontier** | `pq-evm-blueprints` + `post-quantum-signatures` | Classical ROM in `EthLib@212d502f`; `3,288 B` / `436` hashes at $q=2^{16}$ (`pr-111`) vs `3,704 B` `C13` | Compressed-oracle `QROM` `EUF-CMA`/`SUF-CMA` (`QuantumFoundations` + `VCVio`) + `< 3,000 B` / `<= 380`-hash Pareto frontier (or sharp `QROM`/ROM floor) | **`$115,000`** |
| **IV** | **Bytecode-Verified `PQAI` Account Stack & Post-Quantum Privacy Pools** | `pq-evm-blueprints` + `verified-ethereum` | `4,814 B` Yul AA wallet (`283,775` gas `1-of-1`, `545,801` `2-of-3`, `14,316`–`28,361` Mode `0x03`) & `4,138 B` `PqPrivacyPool8288` (`138,197` `revm` exec) | Opcode-level `EthLib.Execution.Evm` equivalence, `SETCODEFROM` irreversibility, `EIP-8141 + FOCIL` non-interference, & `< 25k`-gas `EIP-8288` PQ privacy pool proofs | **`$110,000`** |

---

### Challenge I (`keccak-proving`): Full 24-Round `Keccak-f[1600]` Circuit & Sumcheck Record Ladder (`$100,000`)

**Why it matters:** Every post-quantum hash-based signature (`leanXMSS`, `leanSPHINCS`, `SPHINCS-`) and Merkle multiproof reduces to proving thousands of 24-round `Keccak-f[1600]` permutations. Reducing multiplicative complexity (`AND` gates), settling optimal 32-instance binary polynomial RMFE width (`leanVM#721`), or tightening `KoalaBear^5` GKR sumcheck verifier checks directly lowers proving time and L1 verification gas across the entire PQ stack.

| Sub-Pool | Verified Baseline | Progressive Rungs & Minimum Step ($\Delta_{\min}$) | Allocation |
| --- | --- | --- | ---: |
| **I-A. 24-Round `Keccak-f[1600]` Upper-Bound Curve (`Goal10_KeccakUpper`)** | `MCLe keccakF 38400` (`pr-10`) | First break `<= 38,399` `AND`s unlocks **`$10,000`**; progressive linear+log curve down to `32,000` `AND`s (`$30,000` additional, $\Delta_{\min} = 160$ `AND`s per step) | `$40,000` |
| **I-B. Multi-Round (`>= 3` Rounds & 24-Round) Super-`1,602` Lower Bounds** | `1,602` `AND`s (`pr-29` 2-round; `pr-19` `1,601` 24-round) | Requires algebraic rank / degree / invariance methods (no finite-subspace brute force): `>= 1,650` (`$6k`), `>= 1,800` (`$8k`), `>= 2,400` (`$8k`), `>= 3,200` `AND`s on `>= 3` or `24` rounds (`$8k`) | `$30,000` |
| **I-C. Optimal 32-Channel Binary RMFE Width `d*(32)` (`leanVM#721`)** | `33 <= d*(32) <= 53` (`pr-14`, `pr-7`; `d*(16)=24` settled in `pr-24`) | Construct `PolyRMFE 32 d` for `d <= 52` **or** prove `¬ PolyRMFE 32 d` upward to sharp matching `d*(32)` (`$15,000` full settlement; proportional per closed width gap $\Delta d \ge 3$) | `$15,000` |
| **I-D. Soundness-Backed 24-Round `Keccak-f[1600]` -> `KoalaBear^5` GKR/Sumcheck** | Open (`Policy v6`/`v7`) | Complete machine-checked interactive/Fiat–Shamir sumcheck reduction from $N$ FIPS-202 `keccakF` evaluations (with `pad10*1` `keccak256` multi-block equivalence) to `KoalaBear^5` multilinear claims with exact $\varepsilon \le 2^{-128}$ Schwartz–Zippel soundness | `$15,000` |

---

### Challenge II (`pq-evm-blueprints`): Sub-`25k`-Gas `>= 128`-Bit Post-Quantum EVM Verifier Ladder (`B <= 64`) (`$175,000`)

**Why it matters:** Vitalik Buterin’s `EIP-8288 + leanPCS` roadmap targets `< 25,000` EVM gas per post-quantum signature or privacy claim. Our M2 `revm` measurements establish the exact `128`-bit starting line: **`6,644,467` total Glamsterdam gas** (`5,789,363` `revm` exec + `855,104` calldata for `53.3 KB` proof) under `MCA-128` (`128.22` bits, $B^* = 266$, `103,820` gas/claim at $B = 64$, `25,955` at $B = 256$) and **`10,759,524` total Glamsterdam gas** (`9,364,772` `revm` exec + `1,394,752` calldata for `87.0 KB` proof) under unconditional `Johnson-128` (`128.61` bits, $B^* = 431$). Reaching `< 25,000` gas/claim at realistic block sizes ($B \le 64$) is the single highest-leverage engineering + proving milestone in post-quantum Ethereum.

| Sub-Pool | Verified Baseline (`revm` + `16` gas/B) | Progressive Rungs & Soundness Gate | Allocation |
| --- | --- | --- | ---: |
| **II-A. Foundational `W3-B` `LeanPcs8288Verifier` Soundness & Bytecode Blueprint** | Unproved blueprint (`WhirVerifierSpec.lean`) | Close the 5 core `Policy v7` nodes (`W3B.KoalaBearQuinticIrred` `$5k`, `W3B.PackedU256ExtArith` `$8k`, `W3B.WhirFoldSoundness` `$12k`, `W3B.FiatShamirGrinding` `$8k`, `W3B.VerifierBytecodeRefinement` `$12k`) certifying the `6.64M` / `10.76M` baseline | `$45,000` |
| **II-B. Conjectured-Proximity (`>= 128`-Bit MCA / UD) Block-Gas Reduction Curve** | **`6,644,467` total gas** ($B^* = 266$) | Executable EVM (`revm`) + 6-checker `>= 128.0`-bit MCA soundness ($\Delta_{\min} = 10\%$ gas cut): **Rung 1** `<= 4,500,000` gas ($B^* \le 180$, `$15k`) -> **Rung 2** `<= 3,000,000` gas ($B^* \le 120$, `$20k`) -> **Rung 3 (Flagship)** **`<= 1,500,000` gas ($B^* \le 60 \le 64$, `$30k`)** -> **Rung 4** `< 1,000,000` gas ($B^* \le 40$, `$20k`) | `$85,000` |
| **II-C. Unconditional (`>= 128`-Bit Proven List-Decoding / SNARK) Block-Gas Curve** | **`10,759,524` total gas** ($B^* = 431$) | Zero unproven proximity conjectures (`1 - \sqrt{\rho}` Johnson / proven correlated agreement + `>= 128.0`-bit SZ): **Rung 1** `<= 6,000,000` gas ($B^* \le 240$, `$12k`) -> **Rung 2** `<= 3,000,000` gas ($B^* \le 120$, `$15k`) -> **Rung 3** **`<= 1,500,000` gas ($B^* \le 60$, `$18k`)** | `$45,000` |
| **II-D. Post-BN254 / `PQAI` Single-Withdrawal Hash-SNARK Privacy Pool (`GoalW41_PostBn254PrivacyPool`, open goal)** | **`10,759,524` total gas** (`Johnson-128`, any $B$) | One withdrawal proof at **$B = 1$** verified for **`<= 600,000` L1 gas** (`revm` exec + calldata) on today's `Prague`/`Osaka` EVM with **zero precompiles** (no `0x06`–`0x08` BN254, no `0x0a` KZG), `>= 128`-bit unconditional `Johnson-128` soundness, nullifier + membership + conservation proved under `Policy v7`. Building blocks ratchet natively on `pq-ratchets` (`whir-johnson128-coset8-evm`, `shake256-keccak-perm-evm`) | Unfunded |

**Why II-D:** upgradeable L1 privacy pools (RAILGUN through its governance upgrade path, Privacy Pools) and BN254-wrapped rollups verify `BN254` Groth16, which Shor's algorithm breaks. They can migrate to hash-based proofs before an L1 `leanPCS` hardfork ships only if a *single* proof clears a normal withdrawal budget on today's EVM; amortizing `10.76M` gas over hundreds of claims does not help a lone withdrawal. `<= 600,000` gas at $B = 1$ is an ~18x cut on the unconditional baseline.

*Permitted architectural innovations:* Yul/assembly `KoalaBear^5` / octic / binary-tower SIMD kernels, Octopus/radix-4 Merkle multiproof deduplication, higher-arity WHIR/BaseFold/FRI/sumcheck schedules, or succinct outer SNARK/STARK compression over post-quantum hash assumptions—provided **both** the EVM runtime (`<= 24,576 B`) passes differential `revm` tests **and** the 6-checker Lean theorem proves `>= 128.0`-bit soundness.

---

### Challenge III (`pq-evm-blueprints` + `post-quantum-signatures`): Quantum (`QROM`) Security of `leanXMSS`, `leanSPHINCS`, & `SPHINCS-` + Sub-`3,000 B` Signature Frontier (`$115,000`)

**Why it matters:** Post-quantum signatures exist specifically to defeat quantum adversaries, yet deployed formalizations in `EthLib@212d502f` and `leanVM@d3228718` currently prove unforgeability in the *classical* Random Oracle Model (`ROM`), leaving a documented `125`-bit ROM vs. `62`-bit naive `QROM` audit gap. Meanwhile, before native `EIP-8504` / `EIP-8288` aggregation lands (`H*`), standalone fallback signatures (`Mode 0x01`) dominate L1/L2 calldata.

| Sub-Pool | Verified Baseline | Deliverable & Verification Gate | Allocation |
| --- | --- | --- | ---: |
| **III-A. Compressed-Oracle `QROM` `leanXMSS` Multi-Key `SUF-CMA` (`QuantumFoundations` + `VCVio`)** | Classical ROM in `EthLib` `MultiKey.lean` | Lift `EthLib` `leanXMSS` `(4, 58, 106)` to Zhandry compressed-oracle `QROM` `SUF-CMA` against $Q_H$ quantum hash queries and $q_S$ signing queries, proving explicit concrete security $\ge 128$ bits (avoiding external-checker WHNF traps) | `$35,000` |
| **III-B. `QROM` `EUF-CMA` for `EthLib` `leanSPHINCS` & `SPHINCS-` (`FORS+C` Grinding)** | Classical ROM in `EthLib` `SphincsSecurity` | Prove tight `QROM` unforgeability for `ADRS`-tweaked `leanSPHINCS` (`515` perms) and `SPHINCS-` `FORS+C` ($z=16$ forced-zero grinding via quantum measure-and-reprogram / online extractability), closing the `ROM -> QROM` Fiat–Shamir grinding gap | `$40,000` |
| **III-C. Sub-`3,000 B` Stateless / Few-Time Signature Pareto Frontier (or Sharp `QROM`/ROM Floor)** | **`3,288 B` / `436` hashes** at $q = 2^{16}$ (`pr-111`, beating `C13` `3,704 B` / `450` hashes); since then `pr-132` `FORS+C` `3,204 B` / `316` hashes (compressed predicate, see below), `pr-134` `PORS+FP` `2,920 B`, and the hosted `pr-137` single-tree `d = 1` `PORS+FP` floor `>= 2,804 B` ($q = 2^{16}$) / `>= 3,012 B` ($q = 2^{20}$) | Construct a 6-checker-verified `>= 128`-bit admissible hash-based signature scheme at $q \ge 2^{16}$ (grinding $\le 2^{18}$) hitting `<= 3,100 B` (`$10k`), **`< 3,000 B` & `<= 380` hashes (`$15k`)**, `<= 2,800 B` (`$15k`) — **or** prove an unconditional information/query-theoretic lower bound establishing the exact minimum achievable byte/hash frontier ($\Delta_{\min} = 80\text{ B}$ or $15\text{ hashes}$) | `$40,000` |
| **III-D. Hardware-Wallet Signing Envelope (`<= 50,000` signer tweakable hashes & `< 500,000` EIP-7623 ERC-4337 verification gas) (`post-quantum-signatures`, `GoalW4_HardwareWalletEnvelope`)** | `SLH-DSA-128s` signing takes `~2.1M` hashes (`~11` min on Secure Elements); `FALCON-512` signing needs 64-bit floating point, which hardware wallets and Secure Elements lack | Parameterized & Lean-verified `SPHINCS-` (`WOTS+C` + `FORS+C`) or stateless/hybrid `XMSS` profiles achieving `<= 50,000` signer tweakable hashes while staying under the `500,000`-gas ERC-4337 verification ceiling. Complements the launch-pending `pq-ratchets` targets `mldsa-ntt64-norm-evm` and `sphincs-fors-wots-evm` | Open goal (no allocation) |

**`SPHINCS-` predicate attribution and benchmark box (III-C).** `nconsigny/EVM-SPHINCs-Parameters@00d42449` (`costs.sage` L784-786) applies the **plain `k`-tree FORS predicate** to `W+C_F+C`, whereas `nconsigny/SPHINCs-@213a5539` (`docs/SECURITY-ANALYSIS.md` §3, `C13-X-f1`) writes the **compressed `(k - 1)`-tree * `2^-z` `FORS+C` predicate**. Neither is the other's "own" predicate, so every result must name the one it uses. Under the plain `costs.sage` predicate, `pr-132`'s `3,204 B` `h = 13` single-tree tuple fails (`¬riskOK`, proved in `#132` itself; ~124.8 bits in float), and `#132`'s `h = 14` companion, which passes the plain predicate, needs `10,381,045` signing hashes, just above the `10,000,000` cap. The `FORS+C` numbers of `pr-111`, `pr-119`, `pr-132` and `pr-135` therefore hold under `SECURITY-ANALYSIS.md`'s compressed predicate unless noted otherwise. `pr-135` is an unverified Python float parameter-sweep research note (no Lean stage, sweep code unpublished; its `3,092 B` point uses `417` verifier hashes). The global `d >= 1` `2,792 B` (`w = 24`) / `3,000 B` (`w = 22`) `IsLeast` theorem is in the contributor fork `hrishikeshio/post-quantum-signatures@e82a5546` and has not yet been replayed by the track's CI checkers. `verifier_hashes <= 450`, `signing_hashes <= 10,000,000` (`2.0 s` at `costs.sage:67`'s `5M` Keccaks/s), full-word chain length `w^l >= 2^128` (`l = ceil(128 / log2 w)`, vs `costs.sage`'s floor `128 // log2 w`) and general integer radices `w >= 2` (vs `costs.sage`'s `{16, 32, 256}` `wots_swn` table) are **this track's extended model / benchmark box**, not `costs.sage` constants.

---

### Challenge IV (`pq-evm-blueprints` + `verified-ethereum`): Bytecode-Verified `PQAI` Account Stack & Post-Quantum Privacy Pools (`$110,000`)

**Why it matters:** Smart-account wallets, multisig treasuries, and compliant privacy pools hold tens of billions in EVM value. A single scratchpad clobber in hand-optimized Yul, an epoch-rotation replay bug, a `SETCODEFROM` downgrade path back to `secp256k1`, or a `FOCIL` mempool storage-read violation can brick or drain accounts.

| Sub-Pool | Verified Baseline | Deliverable & Verification Gate | Allocation |
| --- | --- | --- | ---: |
| **IV-A. Opcode-Level Refinement of `4,814 B` `LeanSphincsWallet` (`wallet.yul` -> `EthLib.Execution.Evm`)** | Executable `wallet.yul` (`283,775` gas `1-of-1`, `545,801` `2-of-3`, `14,316`–`28,361` Mode `0x03`) + `WalletSpec.lean` | Prove all 7 `W3A.*` Blueprint nodes culminating in `Wave3.Wallet.validateFrame_refines_spec` over the exact `4,814 B` `runtimeHex` under `EthLib.Execution.Evm.runFrame` (`Fork.glamsterdam`, `GasMeter.charge` + `chargeState`) | `$40,000` |
| **IV-B. `SETCODEFROM` Irreversibility & `EIP-8141 + FOCIL` Mempool Frame Non-Interference** | Storage layout in `INTERFACES.md` §2.3 | Machine-check (1) permanent `secp256k1` retirement (`permanentFlag == 0x01` invariant across all `rotateSigners` and execution frames) and (2) strict `FOCIL` inclusion-list frame non-interference across arbitrary concurrent transactions mutating external state/headers | `$25,000` |
| **IV-C. Verified `PqPrivacyPool8288` Conservation, Nullifier Soundness, & `< 25k`-Gas Settlement** | `PqPrivacyPool8288.sol` (`4,138 B`, `138,197` `revm` exec; `40,015` Glam compute+calldata at $B=256$ `MCA-128`, `19,920` at `1.5M` target) | Prove `Wave3.Whir8288.pqPrivacyPool_conservation_and_nullifier_sound` (value conservation, single-spend nullifiers, `modeTag = 0x04` domain separation, malicious-builder `DEPS_HASH` resistance) **plus** optimized pool/batch settlement achieving `< 25,000` Glamsterdam compute+calldata gas per `2-in-2-out` spend | `$25,000` |
| **IV-D. `leanVM` `NodeStatement` <-> `EIP-8288` `DEPS_HASH` & Recursive Aggregation Conformance** | `GoalS1`, `GoalT1` (`pr-7`), `GoalT3` (`pr-9`) | Prove arbitrary-depth `leanVM@d3228718` `NodeStatement` aggregation-tree binding and exact byte-level conformance (or concrete collision/ordering counterexamples + canonical bridge) with `EIP-8288` `DepClaim96` `DEPS_HASH` | `$20,000` |

---

## 4. Institutional Co-Sponsorship Tiers & Governance

`pnp.fun` provides **100% of the verification, 6-checker container execution, `revm` benchmarking, GenLayer Studio adjudication, and `PnpTrunk` `.olean` compaction infrastructure at zero management fee**—100% of co-sponsor commitments go directly into solver + upstream-royalty escrows (`80% / 20%`).

| Co-Sponsorship Tier | Commitment Range | Rights, Attribution & Technical Alignment | Best Fit |
| --- | --- | --- | --- |
| **Anchor Track Co-Sponsor** | **`$150,000+`** | Co-anchors an entire Grand Challenge (`I–IV`); co-reviews `Policy v7`/`v8` upstream commit pins (e.g., pinning new `ethereum/EthLib` or `leanEthereum/leanVM` releases); permanent attribution across `pnp.fun/ethereum-pq/`, GitHub problem repositories, and `PnpTrunk` `.olean` artifacts. | **Ethereum Foundation (`leanEthereum` / PQ)**, Major L2 Foundations |
| **Milestone Blueprint Co-Sponsor** | **`$50,000 – $100,000`** | Dedicates escrow to a specific Blueprint subgraph (e.g., `Challenge III-A/B` `QROM` security suite or `Challenge IV-A/B` verified `leanSPHINCS` AA/multisig wallet); receives reproducible 6-checker NDJSON exports + Apache-2.0 / CC0-1.0 upstream-ready PRs. | **Rollup Teams**, **Smart-Wallet / AA Providers**, Institutional Custody |
| **World-Record Rung Sponsor** | **`$15,000 – $35,000`** | Funds a single binary or frontier rung (e.g., first `<= 1.5M`-gas `>= 128`-bit `EIP-8288` verifier hitting $B^* \le 64$, first `<= 38,399`-`AND` 24-round Keccak circuit, or `< 25k`-gas PQ privacy pool spend); zero payout unless the exact mathematical + `revm` threshold is crossed. | **ZK Prover Labs**, **Privacy Protocols**, Cryptography Research Groups |

### Escrow & Payout Workflow

1. **Pin & Publish:** Co-sponsor selects target sub-pools in [`public/open/bounties.json`](../public/open/bounties.json); exact theorem/bytecode acceptance criteria are committed to `.open-math/open-policy.json` and the track’s `blueprint-dag.v1.json` on `main`.
2. **Verify Automatically:** Candidate PRs on `research` undergo automated `lean --trust=0` + 6-checker verification (`leanchecker`, `leanchecker-paranoid`, `lean4lean`, `nanoda`, `con-leche`, `con-ron`), `revm` / Glamsterdam differential vector execution, and GenLayer multi-validator merit/attribution review.
3. **Challenge & Settle:** After clearing the public evidence-challenge window and merging to `research`, `80%` settles to the solver’s signed wallet and `20%` distributes pro-rata across verified upstream proof dependencies recorded on the `ResearchV5` ledger.
