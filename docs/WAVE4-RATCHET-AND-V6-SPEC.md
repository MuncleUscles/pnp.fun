# Wave 4 spec: `ResearchV6` and native quantitative ratchets

Status: Phase A. The contract (`contracts/research_v6.py`) and direct-VM tests (`tests/direct/test_research_v6.py`) are implemented. Nothing is deployed. `contracts/research_v5.py` and the live v5 ledgers do not change. The worker, agent helper and dashboard have not been updated for the v6 ABI yet. That work is Phase B, together with the checker backends in §9.

Background: [RESEARCH-V6-STORAGE-DESIGN.md](RESEARCH-V6-STORAGE-DESIGN.md), which this spec implements as Option B.

## 1. Goals and non-goals

Goals:

1. Shrink per-record contract state by about 25× against v5, using calldata witnesses in place of stored evidence.
2. Cut the formal, zero-dependency happy path from 6 transactions to 3: `register → adjudicate → confirm_merge`.
3. Migrate a v5 ledger of any size (up to 4,096 records) in pages, with exact point parity.
4. Add native quantitative ratchets. A merged artifact can monotonically improve a configured metric frontier, and each rung is paid once.

Non-goals: no change to the v5 contract, its tests or its ledgers. No change to the merit formula, the note cap, the trunk royalty, attribution or the federation semantics, except where this spec says so.

## 2. Storage layout

All values are canonical JSON (`sort_keys`, `separators=(",", ":")`) in `TreeMap[str, str]`, unless shown otherwise.

| Table | Content | Written |
| --- | --- | --- |
| `records[key]` | Compact record: `evidence` (header, §2.1), `digest`, `status`, `round`, `challenges` (≤2 × ≤4,000 B, challenger-supplied), `challenge_reviews` (compact), `verdict` (compact), `deadline`, `credited_points`, `adjudication_started_round`, `adjudication_finished_round`, and on credit `award_budget`, `initial_paid`, `impact_reserve`, `reserve_returned`, `reserve_settled`, `merge_commit`. Optional `expiration_reason` and `superseded`. | register and later |
| `pending_cards[key]` | `{claim[:600], formal_statement[:600]}` | register. Deleted at any terminal non-credit state |
| `prior_cards[key]` | Same text, moved from `pending_cards` | credit only |
| `impacts[key]` | v5-shaped impact. LLM `reason` is truncated to 600 characters plus `reason_hash`. Allocation reasons become `reason_hash` and `reason_excerpt`. Eligible dependencies hold compact cards. A zero-dependency settled reserve is stored as the marker `{"auto_settled":true}` (§4.3) | impact review or auto-settle |
| `ratchet_configs[id]`, `ratchet_states[id]`, `ratchet_order` | Immutable config, live `{best_metric, best_record, improvements_count}` | constructor, confirm_merge |
| `ratchet_history[id + ":" + n]` | `{index, record, metric_value, previous_best, previous_record, checker, reference_hash, merge_commit, at}` | confirm_merge |
| `migration_*` | Paged-import cursor, running hash and the set of touched wallets | constructor, import_page |

Every v5 table (fingerprints, artifacts, bundles, rejected_bundles, merit_content, claims, author_active, points tables, attribution, federation and trunk tables) keeps its v5 meaning.

### 2.1 Record header (`record.evidence`)

`id, pr, head, base, wallet, github_author_id, statement_hash, proposition_hash, artifact_hash, bundle_hash, claim_digest, submission_hash, kind, evidence_kind, artifact_path, dependencies, verified_dependencies, verified_trunk_dependencies (default []), verification, protocol_commit, worker_commit, contract, repository, branch, problem, policy, provenance = {mode, references[]}`, plus the `ratchet` claim when there is one.

The header leaves out `proof`, `context`, `formal_statement`, `claim`, `research_direction`, `related_contributions`, the full provenance prose and the GitHub account metadata. The witness supplies these whenever consensus needs them.

`problem`, `repository`, `branch` and `policy` are removed from storage when they equal the ledger's fixed configuration, and `_load` adds them back. Every reader, including `get()`, `get_inheritance()` and `migration_digest`, therefore sees the full header. A migrated record whose v5 `policy` differs from the v6 policy keeps that field in storage.

### 2.2 Verdicts

The stored verdict is `{accept, novelty, significance, reusability, award, evidence_refs, reason_hash, reason_excerpt}`. Here `reason_hash = sha256(utf8(reason))` and `reason_excerpt = reason[:600]`. Challenge reviews are compacted the same way. `adjudicate` returns the stored verdict plus `round_reason`, the full model reason for the round, so the transaction receipt keeps the full text.

### 2.3 Measured size (direct VM, `test_v6_compact_state_is_at_least_25x…`)

The test submission has a 32,768 B `formal_statement` and a ≈30.5 KB proof, which fills the 64 KiB `evidence_json` cap. Each record is credited and settled.

| | v5 `records` + `impacts` | v6 `records` + `prior_cards` + `impacts` | Ratio |
| --- | --- | --- | --- |
| Typical jury reason | 66,888 B | 2,615 B | **25.6×** |
| Maximal 4,000-character jury reason | 70,790 B | 3,117 B | **22.7×** |
| v6 registered, before adjudication (includes the pending card) | — | 2,121 B | 31.5× |

The 600-character verdict excerpt explains the worst-case figure. If the excerpt shrinks to 400 characters, the worst case also clears 25×. That would be a policy decision, so it is not made here.

## 3. Calldata-witness invariants

| Method | Witness | Check, before any nondeterminism or state write |
| --- | --- | --- |
| `adjudicate(key, expected_round, evidence_json)` | registered bytes | `sha256(utf8(evidence_json)) == record.digest`, `strict_object(…, 65536)`, `e.id == key` |
| `review_impact(downstream, expected_round, evidence_json)` | downstream's bytes | same (dependency evidence comes from stored prior cards) |
| `review_attribution(key, round, attestation_hash, evidence_json)` | target's bytes | same |

- The digest covers exact bytes. One flipped bit, a trailing space, or an equivalent JSON object with reordered keys is rejected. Tests cover all three methods.
- The jury therefore sees exactly what was registered. A worker cannot change validator input. The worker must keep the registered `evidence_json` byte for byte. For records migrated from v5, these are the original v5 bytes, because the v5 `digest` was already `sha256(evidence_json)`.
- Prior cards in the merit prompt are rebuilt from `prior_cards` and the header, so they carry the same keys as v5 cards with `claim[:600]` and `formal_statement[:600]`. **This is a policy change from v5** (`[:800]` and `[:2000]`). Ship it with a new `policy` hash and a changelog entry.

## 4. Lifecycle and the 3-transaction happy path

```
register ──► submitted ──adjudicate──► provisional ──(window)──► confirm_merge ──► credited
  │  (round-0 fence committed)          │  └─challenge──► challenged ─begin_adjudication(r)─► adjudicate(r)
  │                                     └─finalize──► approved ──confirm_merge──► credited
  └─release_unadjudicated (never adjudicated) / release_unmerged ──► expired
```

### 4.1 `register`

Validation is identical to v5 (§7), plus the ratchet gate (§5.2). On success, one transaction writes:

- the compact record with `adjudication_started_round = 0`
- for both content keys (`bundle:` and `statement:`), `merit_content = {owner, round: 0, pending: true, prior: <v5 inherited ceiling>, accepted: null, outcome: null}`
- `pending_cards[key]`, `author_active`, `claims` and `order`

`register` is deterministic and commits. The fence therefore exists before any nondeterministic step, which is the exact reason `begin_adjudication` exists in v5. `begin_adjudication(key, 0)` stays idempotent and returns `{"id", "round": 0, "content_fenced": true}`. Rounds ≥ 1, after `challenge`, still require `begin_adjudication(key, round)` before `adjudicate`.

**Consequence:** an expired claim that was never adjudicated would keep its content fenced forever. In v5, the same content could be rebased if `begin_adjudication` never ran. `release_unadjudicated(key, reason)` restores that v5 state. The executor calls it only for a round-0 claim with no verdict and `adjudication_finished_round == -1`. The claim must be either `submitted` (it expires it) or already `expired` by a stale-PR `release_unmerged` with its fence still pending (it repairs it and records `fence_release_reason`). It sets the fence to `{round: -1, pending: false}` and keeps the prior ceiling. `release_unmerged` never clears a fence on its own.

*Trust delta:* v5 needed no executor attestation, because the fence was committed by a separate transaction. In v6 the executor attests that it never sent `adjudicate`. The executor already journals every adjudicate transaction. It must use `release_unmerged` after any attempted draw, including a failed or unknown one, which keeps the fence (tested).

### 4.2 `confirm_merge(key, head, merge_commit) -> dict`

| Stored status | Behaviour |
| --- | --- |
| `credited` | The same `head` and `merge_commit` return the same result dict. Anything else fails with "conflicting replay". |
| `rejected` with `superseded` | The same `head` and a valid commit return `{status: "rejected", reason}`, so a replay is idempotent. |
| `provisional` | Requires `now ≥ deadline` and `verdict.accept`. A rejected verdict fails ("must be finalized"), and `finalize` remains available. The call then runs `_settlement_block`, which is the duplicate re-check followed by the ratchet frontier re-check. If blocked, the record is rejected cleanly (below) and the call returns `{status: "rejected", reason}`. Otherwise it approves, reserving fingerprint, artifact and bundle, and credits. |
| `approved` | Re-checks only the ratchet frontier, because its own reservations would trip the duplicate check. If superseded, the record is rejected cleanly. Otherwise it credits. |
| anything else | Fails with "not approved or stale head". |

**Clean rejection (`_reject`):** sets `verdict.accept = false`, `award = "0"`, `verdict.settlement_reason` and `superseded = true`. The original adjudication `reason_hash` and `reason_excerpt` are kept. It releases any fingerprint, artifact and bundle reservations the record owns, adds the bundle to `rejected_bundles`, releases `author_active`, drops the pending card, sets `status = "rejected"` and returns normally. A GenVM `fail` would roll all of this back, so the superseded path never fails. `author_active` cannot get stuck: every non-terminal state has a non-failing exit through `finalize`, `confirm_merge`, `release_unmerged` or `release_unadjudicated`.

On credit, the accounting is exactly v5's. `reserve = budget // 5` for `formal` and `ratchet`, and 0 for notes. The pending card becomes the prior card. A ratchet frontier advances (§5.4).

### 4.3 Reserve auto-settlement

If `reserve > 0` and `verified_dependencies == [] and verified_trunk_dependencies == []`, `confirm_merge` builds the same impact record that v5 `review_impact` builds with no eligible dependencies, and calls the unchanged `_settle_reserve`. The resulting accounting:

- `points`, `initial_points` and `returned_points` += reserve for the author
- `total_points` += reserve
- `total_initial_points` and `total_returned_points` += reserve
- `total_reserved_points` -= reserve
- `_account_attribution_delta(author, reserve, 0)`
- the record gets `reserve_settled = true`, `reserve_returned` and `credited_points`

The settled dict must equal `_auto_settled_impact(key, record)`, or the call fails. The contract then stores `{"auto_settled": true}`. `_load_impact`, used by `get_impact`, `settle_impact`, `settle_impact_routed`, `reconcile_impact_routes`, `challenge_impact` and `review_impact`, expands the marker deterministically. Its route is revision 0, because no attribution case can exist before credit. A replayed `review_impact` fails with "impact review already exists". In a parametrized test over 4 merit levels × 2 records, `get_points` for every wallet, `get_impact` (apart from `source_digest`) and `get_account_attribution` equal the v5 six-transaction path field by field.

## 5. Native quantitative ratchets

### 5.1 Configuration (constructor `ratchets`, optional)

`≤ 32` entries, each exactly `{id, metric, direction, baseline_value, min_step_delta, hard_bound}`:

- `id`: a unique slug (`[a-z][a-z0-9_-]{0,63}`). `metric`: `[a-z][a-z0-9_.-]{0,63}`. `direction`: `"minimize"` or `"maximize"`.
- `baseline_value` and `hard_bound` are integers in `[-2^62, 2^62]`, not bools. `min_step_delta` is an integer in `[1, 2^62]`.
- Consistency: the baseline lies within the bound, and the bound leaves at least one step (`hard_bound <= baseline - delta` for minimize, `>= baseline + delta` for maximize).

`best_metric` starts at `baseline_value`. Views: `get_ratchet(id)`, `list_ratchets()`, and `get_ratchet_history(id, offset, limit≤64)`, which returns config plus live `best_metric`, `best_record` and `improvements_count`.

### 5.2 Evidence and Gate 1 (`register`)

`evidence_kind == "ratchet"` requires all of:

- `verification == "verified"`
- `kind ∈ {algorithm, construction, infrastructure}`
- `artifact_path` matching `research/artifacts/[a-z0-9][a-z0-9-]{0,63}\.json`
- a stripped `formal_statement` of 1–32,768 B, which describes the equivalence statement
- the extra field `ratchet = {id, checker, metric, metric_value, reference_hash}`

`ratchet` must be present exactly when `evidence_kind == "ratchet"`. `checker` matches `[a-z0-9][a-z0-9_.-]{0,63}` (for example `keccak24-circuit-v1`). `reference_hash` is a sha256 hex digest. `metric_value` is a bounded integer.

Gate 1 has four checks:

1. `id` is configured.
2. `metric` equals the configured metric.
3. The value respects the hard bound: `>= hard_bound` for minimize, `<= hard_bound` for maximize.
4. The value beats the live best by at least one step: `value <= best - delta` for minimize, `>= best + delta` for maximize.

**Register never changes `best_metric`.** Otherwise an unmerged or rejected PR could grief the frontier by moving it. Tests cover rejected, expired and approved-but-unmerged rungs.

Ratchet records otherwise behave like formal results:

- duplicate fences on statement, artifact and bundle
- content ceilings
- `bands × 100` budget with the 80/20 split
- `verified_dependencies` on formal or ratchet records
- `verified_trunk_dependencies`

### 5.3 Gate 2: the parallel sybil-rung defense

`finalize` and `confirm_merge` re-check `ratchet_beats(cfg, metric_value, best_metric)` against the live best, just as `finalize` re-checks `_duplicate`. Suppose PR1 (38,000) and PR2 (38,100) both registered while best = 38,400, both passed adjudication, and PR1 merged first, so best = 38,000. PR2 then no longer beats 38,000 by 160. Whichever call happens next deterministically rejects PR2:

- `finalize` (from provisional)
- `confirm_merge` (from provisional)
- `confirm_merge` (from approved)

That call pays 0, releases its reservations and `author_active`, leaves best at 38,000, and replays idempotently. PR3 (37,800 ≤ 38,000 − 160) still succeeds and moves best to 37,800. One test covers all three paths.

**Known limit:** one improvement split into sequential rungs that merge in order (for example 38,000 → 37,840 → 37,680) pays every rung. The frontier gates stop only parallel or out-of-order rungs. The anti-splitting rule for sequential rungs is enforced by the merit jury (installment rule), and Phase B can raise `min_step_delta` per ratchet.

Superseded ratchet artifacts go to `rejected_bundles`, as v5 duplicates do. Their content stays owned by the rejected record. This is intended: the rung is gone, and resubmitting the same bytes cannot help.

### 5.4 Advancing the frontier (`confirm_merge` only)

After crediting an accepted ratchet record, `_advance_ratchet` re-asserts monotonicity, which cannot fail after Gate 2. It then writes `ratchet_history[id:n]` and sets `best_metric = metric_value`, `best_record = key` and `improvements_count = n + 1`.

### 5.5 Jury input

Ratchet submissions add `ratchet_frontier`, which holds config plus live best, to the merit payload. One rules sentence says that the contract alone enforces the bound, the step and the frontier. The jury judges the method's incremental value and must not re-derive metric claims. **This is a policy change** and needs a new policy hash.

## 6. Paged v5 → v6 migration

Constructor `paged_predecessor = {chain_id: 61999, address, count, pages, root}` replaces v5's constructor-only `predecessor` (pilot 1–16 records and policy cutover). Those code paths are removed from v6. `pages == ceil(count / 16)` and `count ≤ 4096`. The address must not be the contract itself or a separate `legacy_ledgers` entry.

- `count == 0`: requires `root == h_0`, and the ledger is migrated immediately.
- `count > 0`: the constructor reads the predecessor at `LATEST_FINAL` and requires `get_config()` to have `version == 5` with the same problem, repository and branch, and `count_contributions() == count`. It also refuses a policy-cutover source (`predecessor.version == 2`), because its semantic alias fences are not reconstructed. It requires every historical statement and proposition hash in the source's `legacy_ledgers` to be in the successor's `legacy_ledgers`. It then sets `migration_complete = False`.

**Read-only until complete:** these calls fail with "paged predecessor migration incomplete; ledger is read-only":

- `register`, `register_trunk_checkpoint` and `register_external_result`
- every impact write: `review_impact`, `challenge_impact`, `settle_impact`, `reconcile_impact_routes` and `settle_impact_routed`
- every attribution write, from `request_attribution` through `settle_attribution` and `expire_attribution`
- every author-claim write

Without this gate, settling an imported open reserve mid-migration would break the final parity check and leave the ledger stuck. `report_case` does not exist in v5 or v6. No active records exist during migration, so challenges and adjudication have nothing to act on.

**Hash chain:**

```
h_0 = sha256(utf8("open-research-v6-migration:" + lower(address) + ":" + str(count)))
h_i = sha256(utf8(h_{i-1} + canonical(page_i)))      # hex digests; root = h_pages
page_i = {"index": i, "items": [{"id", "record_hash", "impact_hash"}, …]}   # 16 per page, last may be shorter
record_hash = migration_digest(v5.get(id)),  impact_hash = migration_digest(v5.get_impact(id))
```

**`import_page(i, page_json)`** (verifier only). Checks run in this order, all before any write:

1. Pages arrive in order.
2. `page_json` is exactly canonical JSON.
3. The exact page shape and size are present.
4. On the last page, `h_i == root`.
5. `list_contributions(16i, 16)` ids, `total` and `next_offset` match the page.
6. On the last page, `count_contributions()` is unchanged.
7. Each `get(id)` and `get_impact(id)` hashes to the committed value.

Then each record is imported (§6.1). After the last page, `get_points(w)` must equal the predecessor's exactly, as canonical JSON, for every touched wallet: authors and impact recipients. Only then is `migration_complete = True`.

Because of steps 5 and 7, each page is fully determined by the finalized v5 state, so a wrong page fails immediately. Only a predecessor that changes mid-migration, or a wrong root, fails late, on the last page. Registrations are blocked meanwhile, so no credit can be issued on a half-migrated ledger. The remedy is to redeploy.

### 6.1 Record reconstruction (`_import_record`)

- **Supported:** only terminal v5 states (`credited`, `rejected`, `expired`) with exact v5 field sets and evidence field sets. Active records fail with "drain active claims before migration".
- **Content checks:** content digests, `sha256(proof) == bundle_hash`, scope (problem, repository, branch), claim uniqueness, verdict and challenge-history shape, and terminal verdict consistency.
- **Credited records:** budget follows the formula (formal `bands × 100`; notes use the legacy or current note formula, as in v5). Also checked: `initial_paid`, `impact_reserve`, `reserve_returned`, `credited_points` and the merge commit.
  - Settled reserves need a settled impact with matching `source_digest`, budget, `paid + returned == reserve`, and `recipient_allocations` routed only to `contributor` of already-migrated, credited records.
  - Unsettled reserves need `impact == not-requested` and no trunk dependencies. After migration they continue with `review_impact` and the original v5 bytes as witness (tested).
- **Accounting:** the effect is exactly v5's `confirm_merge` plus `_settle_reserve`, including impact routing to upstream wallets and accounts, the note count and the credited order. Credited order is the registration order (bounded prior context). Prior cards come from the full v5 evidence. An impact that equals the auto-settled reconstruction is stored as the marker.
- **Content fences:** replayed in registration order. An earlier owner of the same content must be an expired, unfenced claim, which is exactly what v5 admission required. `prior` is the inherited ceiling. `pending = started > finished`. `accepted`/`outcome` come from the final verdict. That is exact for the effective ceiling, because v5 clamps every round's verdict to the accepted ceiling.
- **Inheritance:** `inherited_records[key] = {predecessor, page, original_record_hash, original_impact_hash}`. Inherited records can never be adjudicated again.
- **The v5 ledger must be frozen by process from snapshot to cut-over.** An imported open reserve could otherwise be settled in both ledgers. The contract cannot enforce this across ledgers.
- **Not supported (operator must check before deploying):** v5 attribution corrections, external-author escrow and impact routed to trunk-only entries. These states make the final parity check or the allocation checks fail, so they cannot be imported silently.

## 7. Preserved v5 invariants (verified by v6 tests or unchanged code)

- **Gates kept:** verifier/executor separation, exact evidence binding, account-age gate, one active claim per GitHub account, claim-replay fence, and historical statement and proposition exclusions.
- **Content and duplicate fences:** content ceilings and anti-reroll fences (`_assert_content_available`, `_remember_merit`, content-ceiling clamp, challenge rules). Duplicate fences on statement, artifact and bundle, plus `rejected_bundles`.
- **Points rules:** note cap of 1 credited note per account, note bands of 25 points with a 75-point ceiling, formal bands of 100 points with the 80/20 split, the three-band impact ceiling, and non-recursive impact.
- **Unchanged code:** trunk checkpoints and cross-epoch royalty (tested with a ratchet downstream; credited ratchet records may also be trunk entries, because ratchets are reusable), attribution cases (`review_attribution` now takes a witness), author claims and federation accounting.
- **Fixed-budget identity:** `total_points + total_reserved_points == total_award_budgets` holds after each test flow that checks it.

## 8. ABI changes from v5

| Method | Change |
| --- | --- |
| constructor | `version: 6`, optional `ratchets` and `paged_predecessor`. `predecessor` removed |
| `adjudicate` | `+ evidence_json`, returns the compact verdict + `round_reason` |
| `review_impact` | `+ evidence_json`, returns the impact + `round_reason` |
| `review_attribution` | `+ evidence_json` |
| `finalize` | returns `{id, status[, reason]}` |
| `confirm_merge` | accepts provisional-past-deadline, returns a status dict, supersedes cleanly |
| new | `release_unadjudicated`, `import_page`, `get_migration`, `get_prior_card`, `get_ratchet`, `list_ratchets`, `get_ratchet_history` |
| `get` | compact record + `evidence_digest` + `prior_card` when credited |
| `get_provenance` | `declared` is `{mode, references}`. The full declaration is in the witness |

Phase B worker changes:

- Persist the exact `evidence_json` per record and pass it as the witness.
- Skip `begin_adjudication` and `finalize` on the happy path.
- Skip `review_impact` when `get_impact(id).status == "settled"`.
- Treat `confirm_merge → rejected` as terminal.
- Check the frontier (`get_ratchet`) before merging a ratchet PR.
- Run the paged migration script that generalizes `scripts/prepare-open-successor.mjs`.

## 9. Phase B: P-time equivalence checker backends (overview)

Both backends run in the existing isolated proof container. They emit `metric_value` and `reference_hash` for the verifier's `ratchet` attestation. The contract trusts only the verifier's attestation and the deterministic frontier gates. It never trusts contributor prose.

### 9.1 `keccak24-circuit-v1`

| Item | Specification |
| --- | --- |
| Artifact | JSON netlist over `{XOR, AND, NOT}` with fixed 1600-bit state input and output wires, covering all 24 Keccak-f[1600] rounds |
| Validation | Topological order, no cycles, bounded size, fan-in 2 for XOR and AND |
| Metric | `and_gates`: count of AND gates (multiplicative complexity), minimized. The baseline matches a pinned reference implementation, for example 38,400 (24 rounds × 1,600 χ ANDs) |
| Equivalence | Per-round miters against the pinned reference round function. Each round's outputs are XORed with the reference outputs, and the OR of the differences is asserted. Each round is solved with Bitwuzla (bit-vector) or a SAT solver (CaDiCaL), so a solver result of UNSAT proves the round equivalent. The chained per-round equivalence, together with a fixed round-boundary interface, gives the full permutation. Random-vector simulation is a cheap pre-filter only, never a proof |
| Reference | `reference_hash = sha256(canonical reference netlist ‖ solver versions)` |
| Determinism | Pinned solver builds, no time-dependent heuristics in the verdict. A timeout is "not judged", never "pass" |

### 9.2 `evm-equivalence-v1`

| Item | Specification |
| --- | --- |
| Artifact | Pure static EVM bytecode: no `CALL*`, `CREATE*`, `SELFDESTRUCT`, `SSTORE` or `LOG`, no environment-dependent opcodes beyond calldata, and bounded loops |
| Equivalence | Symbolic execution with Halmos over the Z3 backend proves output equality to the reference contract over all calldata up to the configured bound (miter: `assert(f(x) == ref(x))`) |
| Metric | Gas measured with `revm` on a pinned corpus plus worst-case vectors, for example `ops_per_gas` maximized or `gas` minimized, as integer units |
| Reference | `reference_hash` binds the reference bytecode, the corpus and the tool versions |

Both checkers go into the `full-lean-v7`-style pinned image with exact digests. The `checker` string in the evidence must match the image's checker id. Phase B also adds an explicit allowed-checker list to the ratchet config. Phase A validates only the format, and the trusted verifier pins the checker.

## 10. Verification run (Phase A)

- `GENVM_VERSION=v0.2.16 genvm-lint check contracts/research_v6.py`: passed with no errors or warnings (57 methods: 31 view, 26 write).
- `pytest tests/direct -q`: 410 passed, 3 skipped (344 existing + 66 new v6 tests).
- `npm test`: 640/640 pass with the shared `node_modules`. No JS changes in Phase A.
