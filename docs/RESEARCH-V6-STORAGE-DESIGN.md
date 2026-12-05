# ResearchV6 storage design

Status: design note for the next contract and Season 2. It does not change `contracts/research_v5.py`. The live v5 contracts and their ledgers stay as they are.

## 1. Problem

`ResearchV5` keeps every submission as one JSON string in `records: TreeMap[str, str]` (`_save`, `contracts/research_v5.py:520`). That string holds the whole `register` payload under `evidence` and never drops it:

| Field (register limit) | Bound | Read after merge by |
| --- | --- | --- |
| `proof` | ≤ 32,768 B, `sha256(proof) == bundle_hash` | `review_impact` (downstream evidence), `_judge_attribution` (`:1628`) |
| `formal_statement` | ≤ 32,768 B | `adjudicate` prior cards (`[:2000]`, `:761`), attribution |
| `context` | ≤ 12,000 B | attribution only |
| `claim` | ≤ 4,000 B | prior cards (`[:800]`), attribution |
| whole `evidence_json` | ≤ 65,536 B (`strict_object`) | — |
| `verdict.reason` | ≤ 4,000 B | UI, challenge review |

JSON escaping of Lean source (`\n`, `\"`) adds to this. Two more copies make it larger:

- `review_impact` writes `impacts[downstream]` with `eligible[*].evidence`, which holds each dependency's **full** evidence (`_impact_eligible`, `:1185`). One record's proof can therefore be stored more than once.
- `merit_content` and `inherited_records` keep small per-record state. That state is bounded, but it grows with the record count.

**Measured footprint (operator figures, not re-measured for this note):** about 80 KB of serialized state per submission, so about 3.3 MiB at 41 records. Today's happy path for a formal result takes six write transactions per PR: `register`, `begin_adjudication`, `adjudicate`, `finalize`, `confirm_merge` and `review_impact`. If each write snapshots the whole contract state, which is the cost model behind the operator's figure, one PR moves about 6 × 3.3 ≈ 19.7 MiB of state I/O. That cost grows linearly with the ledger. The model is an assumption about GenVM storage I/O. The per-record sizes follow from the code. The snapshot multiplier does not, so check it with a Studio receipt before relying on the I/O figures below.

**Migration is already blocked.** Both successor paths reject snapshots over 2 MiB (`_inherit_predecessor` `:291`, `_inherit_policy_predecessor` `:349`). `scripts/prepare-open-successor.mjs` also accepts only 1–16 source records. A 41-record v5 ledger of about 3.3 MiB cannot move to a successor as-is, whatever we do with v6.

## 2. Invariants every option must keep

1. **The evidence stays content-addressed.** `digest = sha256(evidence_json)` is computed over the exact registered bytes (`register`, `:696`), and `bundle_hash = sha256(proof)` is checked at registration. Any pruned byte can be supplied again later and checked against these hashes, so pruning loses no integrity.
2. Duplicate detection reads only `statement_hash`, `artifact_hash` and `bundle_hash` (`fingerprints`, `artifacts`, `bundles`, `rejected_bundles`). These must survive.
3. Points accounting must keep `award_budget`, `initial_paid`, `impact_reserve`, `reserve_returned`, `reserve_settled`, `credited_points` and `merge_commit`. The replay check in `confirm_merge` reads `evidence.head` and `merge_commit`.
4. The GenLayer jury input must not change while a review is running. Any change to what a validator sees has to be an explicit policy change.
5. A record can be pruned only when no later consensus step will read the pruned bytes.

## 3. Option A: prune after settlement and auto-settle reserves with no dependencies

Expected gain: about 25× smaller state for settled records. About 3–4 hours of contract work plus tests. The ABI of `register`, `begin_adjudication` and `adjudicate` stays the same.

### 3.1 Pruning

Add `_compact(r)`:

```python
KEEP = {"id","problem","policy","protocol_commit","worker_commit","contract","repository","branch","pr","head","base",
        "wallet","claim_digest","submission_hash","github_author_id","statement_hash","proposition_hash","artifact_hash",
        "bundle_hash","kind","evidence_kind","artifact_path","dependencies","verified_dependencies",
        "verified_trunk_dependencies","verification"}
def _compact(self, r):
    e = r["evidence"]
    r["evidence"] = {k: e[k] for k in KEEP if k in e} | {
        "claim": e["claim"][:800], "formal_statement": e["formal_statement"][:600], "proof": "", "context": "",
        "pruned": True}
```

`digest`, `bundle_hash`, `artifact_hash`, `statement_hash` and all points fields stay in the record.

**When to prune.** This is where the brief needs correcting. Pruning inside every terminal transaction breaks later readers:

| Transition | Prune? | Reason |
| --- | --- | --- |
| `finalize` → `rejected` | Yes | Terminal. `rejected_bundles` keeps the bundle hash. |
| `release_unmerged` → `expired` | Yes | Terminal. Content locks are already released. |
| `confirm_merge` with `reserve_settled` true after auto-settlement (§3.2) | Yes | Impact review will not run. |
| `confirm_merge` while a reserve is still pending (has dependencies) | **No** | `review_impact` sends the downstream `proof` to the jury after merge. Prune in `_settle_reserve` instead. |
| A credited record later targeted by `request_attribution` | See below | `request_attribution` requires `reserve_settled` (`:1455`), which is exactly when the record is pruned. `_judge_attribution` reads `proof` and `context`. |

**Attribution.** Add a witness argument to `review_attribution(key, round, attestation_hash, evidence_json)`. The contract checks `sha256(evidence_json) == r["digest"]` and gives the jury the parsed copy. This is the only ABI change in Option A, and it touches a post-credit path that the worker already drives. The alternative is to keep `proof` and `context` on credited records, which cuts the gain to roughly 2×.

**Prior-card drift.** `adjudicate` builds prior cards from `formal_statement[:2000]`. With `[:600]`, later reviews see less of each credited statement. Choose one of two:

- **(a)** Keep `[:2000]`, so the jury input is unchanged. That costs about 1.4 KB more per record and gives about 18× instead of 25×.
- **(b)** Use `[:600]` and record it as a policy change in the same release and in `public/open/changelog.json`.

We recommend (a) for any in-place upgrade of an active track and (b) for a fresh Season 2 contract.

**Impact copies.** `_impact_eligible` should store `{id, wallet, artifact_hash, statement_hash, claim[:800]}` instead of the full dependency `evidence`. The jury already gets dependency claims through this list. With copies removed, the size of `impacts` no longer grows with proof size.

### 3.2 Settle reserves inside `confirm_merge` when there are no dependencies

When a formal record has `verified_dependencies == []` and `verified_trunk_dependencies == []`, `_impact_eligible` returns `[]`. `review_impact` then performs no LLM call and only calls `_settle_reserve`, which returns the whole 20% reserve to the contributor. `confirm_merge` can run the same deterministic step directly:

```python
if reserve and not e["verified_dependencies"] and not e.get("verified_trunk_dependencies"):
    imp = {"downstream": key, "source_digest": r["digest"], "eligible": [], "budget": reserve,
           "band_points": reserve // 3, "round": 0, "challenges": [], "challenge_reviews": [],
           "status": "reviewing", "allocations": [], "deadline": 0, "paid_points": "0", "returned_points": "0",
           "routing_revision": 0, "route_history": [],
           "reason": "No verified direct dependency; the unused reserve returns to the result's contributor."}
    imp["route_commitments"] = self._impact_routes(key, [], r)   # always includes the downstream itself
    imp["route_commitments_hash"] = canonical_digest(imp["route_commitments"])
    self.impact_artifacts[e["artifact_hash"]] = key
    self._settle_reserve(key, imp, r)   # writes impacts[key], saves r with reserve_settled=True
    self._compact(r); self._save(key, r)
```

Requirements:

- `_settle_reserve` saves `r`. Pass the same dict, and compact it only after settlement so that the `source_digest` and route checks still run against the full record.
- `impacts[key]` must exist so that a replayed `review_impact` fails with "impact review already exists", and so that `capturePredecessor`'s `get_impact(id).downstream === id` check still holds.
- `_impact_routes(key, [], r)` still returns the downstream record's own route, and it fails if an attribution case is active on `key`. A credited record cannot have an active case yet, because `request_attribution` requires `reserve_settled`. Assert in direct tests that the stored route commitments match what `review_impact` would have written.
- Points: exactly as today, `total_points += reserve`, `total_returned_points += reserve` and `total_reserved_points -= reserve`. The direct test should compare `get_points` field by field against the current two-transaction path.
- The worker skips `review_impact` when `get_impact(id).status == "settled"`.

**Share of PRs affected:** the brief estimates about 80% of formal PRs have no dependencies. We have not counted this against the live ledgers. Count it with `pnp list` before quoting it. On those PRs the happy path drops from 6 to 5 transactions.

### 3.3 Expected size after pruning

A typical settled record: header and digests about 1.6 KB as JSON, `claim[:800]`, `formal_statement[:600]`, and a verdict of about 1 KB. That totals about 3.2 KB, roughly 25× below 80 KB. The verdict `reason` can be up to 4,000 B, so the worst case is about 7 KB (about 11×) unless `reason` is also truncated, for example to `[:1200]`. Its full text stays in the `adjudicate` receipt. At 41 records the ledger shrinks to about 130 KB, below the 2 MiB successor cap. **Shipping Option A on a successor also unblocks migrating the v5 ledger**, as long as the migration compacts records the same way (§5).

## 4. Option B: `ResearchV6` with calldata witnesses and no stored evidence

Expected gain: about 40–80× smaller state per record, and about 80–150× less snapshot I/O per PR. This needs a new contract, ABI and worker release.

### 4.1 Storage

Use compact typed storage. Avoid JSON blobs.

```text
Header  (~850 B)  id, pr, head/base/merge commits (bytes20), wallet (Address), github_author_id (u64),
                  status (u8), round (u8), deadline (u64), kind/evidence_kind (u8),
                  statement/proposition/artifact/bundle/claim/submission hashes (bytes32),
                  verdict bands (u8×3), accept (bool), award/initial_paid/reserve/returned (u256),
                  dependency ids (≤8) + trunk uses (≤16) as (id, artifact_hash)
evidence_digest   bytes32 = sha256(evidence_json)
prior card        ≤ 900 B, written only on credit: {claim[:400], formal_statement[:400], statement_hash, artifact_hash}
verdict_reason    stored as bytes32 hash; full text lives in the adjudicate receipt
```

Per-record state is about 0.9 KB for records that are not credited and about 1.9 KB for credited records. That is about 90× and about 42× below 80 KB. The brief's ~75× holds for a ledger where roughly one record in five is credited, which matches recent rejection rates but is not guaranteed. It also requires keeping `verdict.reason` out of storage.

### 4.2 Evidence passed as calldata

| Method | New signature | Check |
| --- | --- | --- |
| `register` | `register(evidence_json)` (same as today) | Validates as v5 does, then stores only the header and `evidence_digest`. |
| `adjudicate` | `adjudicate(key, round, evidence_json)` | `sha256(evidence_json) == evidence_digest`, then parses with `strict_object(…, 65536)`. |
| `review_impact` | `review_impact(key, round, evidence_json, dependency_cards_json)` | Downstream witness checked against its digest. Each dependency card must match the stored prior card's hash. |
| `review_attribution` | `+ evidence_json` | Same digest check. |

Validators recompute the digest deterministically before any nondeterministic step, so a worker cannot change what the jury sees. Exact bytes matter: the worker keeps the registered `evidence_json` byte for byte. It is already reproducible from the merged PR together with the worker's evidence builder. Challenge evidence (≤ 4,000 B, at most 2 per record) stays in storage because challengers, not the worker, provide it.

### 4.3 Three-transaction happy path

- **Round 0 content fence moves into `register`.** `register` is deterministic and commits, so setting `merit_content[...].pending = True, round = 0` and `adjudication_started_round = 0` there satisfies the existing reason for `begin_adjudication`: commit the fence before nondeterminism, so a failed `adjudicate` cannot roll it back. Challenge rounds (≥ 1) still use `begin_adjudication`.
- **`confirm_merge` absorbs `finalize` for accepted records.** When `status == "provisional"`, `now() >= deadline` and `verdict.accept`, `confirm_merge` runs the duplicate re-check and approval from `finalize`, then credits. `finalize` remains for rejection.
- **Reserves with no dependencies settle as in §3.2.**

Formal PR with no dependencies: `register → adjudicate → confirm_merge`, 3 transactions instead of 6. Combined with roughly 40–80× less state per write, snapshot I/O per PR drops by about 80–150×. For 41 records: 6 × 3.3 MiB ≈ 19.7 MiB today, against 3 × about 60 KB ≈ 0.2 MiB.

### 4.4 Paged successor migration

Generalize `scripts/prepare-open-successor.mjs` and the constructor beyond 16 records:

1. The operator reads `list_contributions(offset, 16)` page by page and compacts each record to the v6 header plus `evidence_digest = record.digest`. The v5 `digest` is already `sha256(evidence_json)`, so no evidence has to be re-hashed. Credited records also get a prior card.
2. Page hash: `h_i = sha256(h_{i-1} ‖ canonical(page_i))`, with `h_0 = sha256(predecessor ‖ count)`. The constructor commits only `{predecessor, count, pages, root = h_n}`.
3. `import_page(i, page_json)` (verifier only, in order) checks `h_i`, reads the matching v5 records with `gl.get_contract_at(predecessor).view().get(id)`, compares the compacted fields, and writes them. After the last page, the contract checks that `count_contributions()` on the source still equals `count` and that the point totals match `get_points`. Until then the ledger stays read-only and accepts no new registrations.
4. Each page stays far below the 2 MiB per-call cap: 16 × about 2 KB, compared with 16 × 80 KB today.

The full v5 evidence stays readable from the immutable v5 contract and from the merged GitHub artifacts. v6 keeps only the digests that bind them.

## 5. Choosing between the options

| | Option A | Option B |
| --- | --- | --- |
| State per settled record | ~3.2 KB (~25×) | ~0.9–1.9 KB (~42–90×) |
| Writes per formal PR with no dependencies | 5 | 3 |
| ABI change | `review_attribution` witness only | adjudication, impact and attribution witnesses, and paged import |
| Worker change | Skip `review_impact` when settled, pass the attribution witness | Keep the exact `evidence_json`, pass witnesses, run the paged migration |
| Change to jury input | None with `[:2000]`; policy change with `[:600]` | Prior cards shrink to 400 + 400 B (policy change) |
| Unblocks v5 migration (2 MiB cap) | Yes, if migration compacts | Yes, through paged import |

Recommendation: start Season 2 on Option B, since the ABI break is cheapest at a contract boundary. Keep Option A as the fallback if Season 2 has to reuse the v5 ABI. Ship neither as an in-place edit of `contracts/research_v5.py`.

## 6. Tests each option needs before it ships

- Direct tests, extending the existing `tests/direct` suite, that compare `get_points` field by field between the old two-transaction reserve path and auto-settlement, including replays of `review_impact` and `confirm_merge`.
- A pruned record must still reject duplicate `statement_hash`, `artifact_hash` and `bundle_hash`.
- Witness tests: one changed byte in `evidence_json` fails the check, and a reordered but equivalent JSON object also fails (the digest covers exact bytes).
- `request_attribution` and `review_attribution` on a pruned credited record, with and without a valid witness.
- A paged-migration test with 41 or more records, including tampering with page `i` and changing the source count mid-import.
- Pinned `genvm-lint`, `npm test` and `npm run build`. Then run the full E2E on Studionet with a real signed PR, and read back the initial and impact points and the size reported by the receipt.
