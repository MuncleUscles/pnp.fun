# Parallel jury pilot

This experiment targets the formal research queue. It exercises two to four juries on disposable ledgers and includes a rehearsal of an upgrade over populated V6 storage. Existing track workflows, contributor commands, signing arrangements, scoring deployments and `contracts/research_v6.py` stay unchanged. The optional worker below is a template. No track starts it automatically.

## Status on 14 December 2026

**Hold production activation.** The first two [public Studionet trials](../tests/jury-integration/studionet.md) measured four independent, deliberately trivial negative cases each. A third used four previously credited public mathematics proofs with synthetic identities, rewritten descriptions and an empty ledger. All three stopped the timer at finalized provisional decisions. These experiments exclude GitHub, challenges, merging and credit.

| Variant | Serial V6 | Parallel | Parallel writes |
| --- | ---: | ---: | ---: |
| Separate reservation pool | 165.789 s | 420.145 s | 13 |
| Single ledger with atomic admission | 142.620 s | 168.114 s | 6 |
| Atomic admission, larger mathematical proofs | 214.300 s | 208.405 s | 6 |

The second version overlapped all four jury waits. Its registration, last jury result and final import each waited for separate finality. An invalid fourth witness reverted the entire registration in the public trial. Each trial used isolated test accounts, a fresh ledger and matched fixture sizes within each pair.

The larger batch saved 5.895 seconds. Both arms accepted all four contributions. Each pair differed on at least one merit dimension. Repeated serial controls are needed to distinguish ordinary review variation from any effect of the new path. No credit was awarded. A four-claim local worker fixture uses 26 finalized reads through admission and import, plus history reads, transaction polling and journal writes. Until end-to-end testing demonstrates a sustained gain with acceptable review consistency, keep V6 in service.

## Single-track worker rehearsal

Build the single-track version with `python3 -I scripts/build_jury_fast.py`. It reuses the compatible layout and judge code. Its verifier sends up to four full witnesses to `register_and_assign` in one transaction. The ledger holds content and authors locally, chooses all four slots in order and fixes the review context. The executor collects finalized decisions with `accept_batch`. A slow slot can remain assigned during another slot's import. This variant provides no reservation across different ledgers.

The read-only command `node scripts/jury-cutover.mjs --single PATH_TO_VERIFIED_ETHEREUM_MAIN` checks history, credited review cards, deployment identity and unresolved work on the pinned Verified Ethereum ledger. Recheck under the executor lock before relying on a preview. Complete both native indexes, reconcile pending work and verify the actual code and bindings of all four juries before opening intake. Never remove the old serial worker or discard its journal.

The manual template in [github/jury-canary.yml](../github/jury-canary.yml) must be pinned to the same reviewed protocol commit as the track descriptor before installation. It runs only on protected main, in the `protocol` environment and under the existing `research-executor` lock. The reviewed `.open-math/jury-canary.json` must specify version 1, ledger, four juries, policy, protocolSha and maxClaims 4. Set `pool` explicitly to JSON null for the single-ledger code or to the reviewed pool address for the pooled code. Dispatch takes no claim IDs or addresses.

1. Select the first two to four compatible verified formal claims in order. Stop at a missing result, a prior report or a conflict. Bind each claim to the author, signed wallet request, pinned evidence and current head. Recheck the latest verifier check and its evidence digest before signing.
2. Save the batch and transaction journals on the evidence branch. The handoff records the full ordered registration, individual vote and exact import. Re-running the same workflow recovers the pinned batch and reconciles each unacknowledged result. Never resend an uncertain transaction manually.
3. Keep the existing challenge and merge rules. A challenged decision requires its own independent review in the current round. Stale appealed work can expire only after the current review is verified and the contract checks the same round at execution.
4. Pause intake to stop new work. If the batch never reached a registration intent, a repeat dispatch checks every enrollment and assignment, seals the snapshot and returns unsent reports to serial intake. If a signing intent exists, reconcile it first. A pause preserves pending settlements. Confirm zero pending and an empty handoff queue before returning to ordinary service.

## Who decides what

The verifier registers exact evidence on the research ledger. The existing worker still owns signature, author, wallet funding, current PR and verification checks. The dispatcher takes an ordered snapshot of already admitted claims. It cannot grant points.

| Stage | Authoritative state | What changes |
| --- | --- | --- |
| Register | Research ledger | Enforce V6 evidence, active author, content and dependency constraints. Hold equal formal propositions and competing paths through settlement. |
| Reserve | Shared pool | Read the registered candidate from a member ledger at finality. Reserve the statement, bundle and artifact hashes individually across the pool in one transaction. |
| Assign | Research ledger | Check the finalized reservation. Choose the first free jury and persist its address, exact evidence digest, round and context digest. Up to four assignments may coexist. |
| Judge | Assigned jury | Read the finalized material from the ledger. Run the existing V6 rubric, merit checks and independent validator audit. Store one immutable decision for this assignment. |
| Import | Research ledger | Fetch the assigned jury's finalized result directly. Recheck the assignment, content, context, evidence references, merit bands and ceiling. Consume it once and start the full challenge window. |
| Challenge and credit | Research ledger | Continue with V6 challenges, finalization and canonical merge confirmation. The jury has no credit method. Replaying a confirmed merge returns the same receipt without a second award. |

The pool uses an explicit member list. The pilot uses one trusted reservation executor for the pool and its member ledgers. The cold configurator binds two to four distinct jury addresses once. The fresh-ledger build requires configuration before registration. The upgrade rehearsal permits exactly one member ledger. Both check finalized membership and the juries' ledger and executor bindings. Verify deployed code hashes independently before binding addresses. A binding view alone cannot establish what code was deployed.

### Ordering, duplicates and changes

The caller supplies complete earlier unresolved work in the existing priority order and holds the executor lock across processes. The coordinator preserves conflicting predecessors including held ones. It serializes signer broadcasts while letting independent jury receipts wait concurrently. The ledger admits only round-zero formal claims to these juries. An enrolled claim cannot route round zero through the serial method. Official challenges remain on the ledger.

An exact reservation survives a negative decision, timeout or expiry after assignment. A retry reconciles the original transaction and assignment. It cannot draw a different jury. For a stale PR **before** assignment, finalize `release_unadjudicated` on its ledger, then `release_unassigned` on its pool. The pool verifies the exact abandoned reservation against finalized ledger state before unlocking any hashes. Expiring an assigned claim closes its slot and prevents a late result from settling.

The initial review uses the last 50 credits at assignment, supplied related work and dependencies, plus the latest earlier credit for the same proposition, even outside that window. The same proposition with different definition context must wait for comparison. Its hash alone cannot establish duplication. A live assignment rechecks its evidence, current policy, comparison set and milestone state. Unrelated new credits do not change the frozen recent-history window. An appeal includes fresh history.

The exact pool prevents identical work being submitted to two participating ledgers. Its hashes cannot identify every equivalent reformulation. There is no general semantic comparison of new credits since assignment. This is a material limitation for a live bounty. Keep ambiguous cases ordered until a comparison rule can be validated on real histories. The reservation order across ledgers is currently first successful reservation. A production pool needs an authenticated cross-track priority rule, reconciled historical claims, deployment identities and a recovery policy for a permanently unavailable jury.

## Reproduce

Use the repository's Node and Python dependencies. The builder checks the entire V6 source hash before reusing its reviewed code. It emits two single-file artifacts in `.data/jury-pilot`. The juries deploy the same source at different addresses. Inspect generated source whenever updating the V6 pin.

```sh
python3 -I scripts/build_jury_pilot.py
export GENVM_VERSION=v0.2.16
for contract in contracts/jury_pool.py .data/jury-pilot/{ledger,jury}.py
do
  .venv/bin/genvm-lint check "$contract"
done
.venv/bin/pytest -q tests/direct/test_jury_pool.py tests/direct/test_parallel_juries.py
node --test tests/parallel-jury.test.mjs
PYTHON=.venv/bin/python node tests/jury-integration/run.mjs --check
```

The direct tests use real contract methods and a simulated finalized read boundary. The local integration runner uses a disposable, loopback-only Studio with chain ID 61999, fee support, test funding and five mock validators. Start it with an empty validator registry. The runner generates ephemeral identities for that run, checks the local endpoint, and only writes to its own newly deployed contracts. It does not submit contributor PRs. It uses synthetic verified evidence and simulated merge identities.

```sh
PYTHON=.venv/bin/python node tests/jury-integration/run.mjs --run --port 14108
```

The runner records transaction hashes and receipts in `.data/jury-pilot/run-*/events.jsonl`. A successful run requires a rejected wrong-jury call, both jury transactions outstanding together, two provisional decisions, no credit before settlement, and unchanged balances after replay. Outstanding transactions establish overlapping waits. Only a separate comparison against the serial path under the same real workload can establish a throughput gain.

Run the same two synthetic submissions against unchanged V6 for a local control. The first run may install its five validators. A second run accepts only the identical test configuration and uses new accounts and contracts. Use the result directories reported by each run.

```sh
PYTHON=.venv/bin/python node tests/jury-integration/run.mjs --run --serial --port 14108
node tests/jury-integration/compare.mjs "$SERIAL_DIR" "$PARALLEL_DIR"
```

### Paired transactions

The optional third run groups exactly two distinct records from the same ledger in each deterministic transaction. The verifier still signs registration. The executor reserves both sets of hashes, assigns both juries, imports both votes and confirms both merges in separate stages. Each operation calls the original single-item checks in input order. The two jury transactions remain independent. Including registration and settlement, this takes seven successful writes in six sequential waits, compared with twelve writes in eleven waits in the original pilot and six writes in six waits in the serial control.

```sh
PYTHON=.venv/bin/python node tests/jury-integration/run.mjs --run --paired --port 14108
node tests/jury-integration/compare.mjs "$SERIAL_DIR" "$PARALLEL_DIR" "$PAIRED_DIR"
```

The paired run deliberately supplies a stale second head after the first would have paid. On rollback it checks both records and balances before trying the correct pair and replaying it. A normal negative verdict is a valid result. Only eligible, merged submissions should be grouped for confirmation. A superseded record can still return a normal rejection from V6. Never treat a successful transaction as evidence that both records received credit.

The comparison reports wall-clock time from the first jury submission to the last observed jury finality, the full review including coordination, and registration through both credits. It excludes deployment, the deliberate rejection probes and the final duplicate merge. The original pilot reserves and assigns claims one by one to test recovery at the handoff. Its timings include this setup and recovery overhead. The paired run measures transaction cost directly and bypasses dispatcher recovery. A running dispatcher could overlap some preparation. None of these tests represents live model latency or measures sustained queue capacity.

The paired interface is for this local experiment only. A durable worker would need a single journal entry covering the full ordered pair, reconciliation of both records before retry, bounded payloads and a time limit on waiting for a partner. A failed batch must not delay an unrelated claim indefinitely.

### Six claims and overlapping preparation

Use a fresh stack for the six-claim runs. Their mock validator configuration differs from the two-claim fixtures. Keep Studio on loopback with no external model provider. Use the same finality interval for each run. Run the alternatives separately for a controlled comparison. Concurrent runs share resources and can only establish behavior under that shared load.

```sh
export PYTHON=.venv/bin/python
node --test tests/jury-pipeline.test.mjs
node tests/jury-integration/run.mjs --check --pipeline
node tests/jury-integration/run.mjs --run --serial --six
node tests/jury-integration/run.mjs --run --serial --six --accepted
node tests/jury-integration/run.mjs --run --pipeline
node tests/jury-integration/compare-six.mjs "$SERIAL_SIX_DIR" "$ACCEPTED_DIR" "$PIPELINE_DIR"
node tests/jury-integration/run.mjs --run --pipeline --rollback
```

Serial V6 waits for every finality. The second control releases the next send after checking an undisputed majority acceptance, the actual sender, calldata and any required independent vote. It joins every finality check before reading provisional records or checking credit. Both use the unmodified V6 contract. They isolate transaction scheduling, omitting the production worker's GitHub writes and history lookups.

The pipeline registers the next pair while the pool reserves a previously registered pair. It can also register a pair while the two juries vote. On the ledger, `advance_juries` settles eligible older merges, consumes finalized votes and assigns the next reserved claims atomically. No claim may occupy two of these roles in a transaction. The new assignments see any credits from the first step. Every imported verdict starts its own full challenge window. The verifier and executor stay separate.

| Sequential step | Ledger | Pool | Two independent juries |
| --- | --- | --- | --- |
| 1 | Register A | | |
| 2 | Register B | Reserve A | |
| 3 | Assign A | Reserve B | |
| 4 | Register C | | Judge A |
| 5 | Import A, assign B | Reserve C | |
| 6 | | | Judge B |
| 7 | Confirm A, import B, assign C | | |
| 8 | | | Judge C |
| 9 | Confirm B, import C | | |
| 10 | Confirm C | | |

This schedule needs 17 successful transactions, including six votes. The optional rollback probe changes the final witness of step 7. It compares all six records, assignments and balances before and after the reverted transaction, then proceeds with the correct witnesses. The comparator rejects probe runs and excludes setup and the final duplicate merge. It requires two outstanding jury waits in each pair and overlapping registration and voting. The six passing cases must each receive 225 points and replay must leave balances unchanged.

The writer saves a single ordered intent per operation, serializes broadcasts per signer and rechecks native finality on recovery. Disk recovery in this runner tests a saved hash. Offline tests cover a lost acknowledgment and delayed operator history. Use one immutable plan per isolated ledger, with the caller holding the executor lock. The schedule assumes all claims succeed and all older merges are ready. Singles can use the existing one-claim methods. A live dispatcher still needs independent handling for slow, rejected, expired, disputed and unmerged work.

Short mock responses emphasize the cost of waiting for finality across contracts. The pipeline uses journal polling and additional ledger checks. Serial controls poll more frequently. Later parallel groups also see earlier credits. These runs cannot establish production model capacity or equivalent jury decisions.

## Independent refill and recovery

`runJuryStream` takes up to 32 ordered, authenticated claims and admits independent work in pairs or singles. A completed vote frees a slot after the ledger imports it. If a reservation is ready, the same transaction refills the slot. A stalled jury holds its assignment while other juries keep working. An uncertain ledger or pool write stops scheduling. A stop signal prevents new registration and drains already registered work. Challenge and settlement run separately. The caller must durably enqueue each provisional event and deduplicate by ledger, claim and round because events can recur during recovery.

`runJuryRotation` links drained snapshots under a caller-held executor lock. The journal store must atomically replace one entry and preserve archived plans and receipts. Retry a crash with the same snapshot inputs. On rollover, supply the preceding snapshot hash and the same held prefix before any fresh claims. Previously admitted claims retain their ordering constraints until final settlement. A missing or changed witness requires reconciliation. One ambiguous vote can delay advancing to a new snapshot, although other slots in its current snapshot continue. The combined bound is 64 unsettled and requested claims.

Persist the claim, the full original registration in `event.registration` and the assigned route, vote and import hashes and ordered import call in `event.review`. If a record advances before delivery, the stream uses `onReconcile`. A missing or failed reconciliation handler keeps that compatible snapshot pending. Serialize settlement under the executor lock even when several handoffs arrive together.

The opt-in `settleJuryDecision` adapter checks both finalized receipts before following V6 challenge, merge, credit and impact rules. The caller must authenticate the claim and evidence check, and supply durable report and transaction callbacks. Recovery-only calls must never sign. A missing transaction after a recorded intent needs reconciliation. A changed round requires the separate appeal path. The production worker does not yet invoke this adapter.

Each authorization check ends with one fresh `jury_settlement(id)` view at finality. It returns the contract configuration, jury configuration, enrollment, assignment and contribution together. Missing fields stop the check. Only immutable vote and reservation data and receipts are reused inside a settlement pass. The worker never reuses a previous ledger snapshot to authorize a write.

For stale PRs the rehearsal-only `expireJuryIfStale` verifies the original single or paired registration, vote and import. The compatible ledger checks the round at execution. It rejects a round-zero release if a challenge has arrived. A stale claim after an appeal needs a separate `release_jury_unmerged` call specifying the later round. Original serial claims keep their V6 behavior.

## Rehearse a V6 cutover

The compatible artifact uses the existing V6 storage layout and extension map. It keeps existing registrations on their serial route. Jury intake starts disabled. A bounded call indexes up to 16 records or credits per transaction in their native orders. Activation requires reconciling earlier open work and completing both indexes. Only new explicit verifier calls to `register_jury` or `register_jury_pair` opt into parallel review. Pausing stops new enrollment and preserves the obligation to finish already enrolled claims. Reverting the code while assignments remain open could strand them.

If the index stops at an unresolved, native round-zero formal registration, the cold configurator can preserve it on the serial path with `adopt_serial_claim`. This requires the exact ID and digest at the blocked cursor, intact author and content locks, and no existing jury draw. Up to four such claims may be held. Their conflicts remain blocked through settlement. This call cannot authorize a retry or release a content fence. Open challenges and ambiguous history still require reconciliation.

The loopback cutover fixture creates an original V6 ledger, credits one contribution and leaves another submitted. It replaces the code in place, checks unchanged records and balances, checks that early activation fails, explicitly holds the old registration and activates intake. That claim finishes on V6. Six new formal claims use four juries. The runner replays the journal and verifies both the independent vote and the ledger import. Two claims go through the worker settlement adapter with simulated GitHub checks and merges. The other four exercise paired confirmations. A final pause checks that no enrolled claim remains and both earlier credits survive. The offline check exercises only setup, planning and a stopped dispatcher.

```sh
python3 -I scripts/build_jury_pilot.py --compatible
GENVM_VERSION=v0.2.16 .venv/bin/genvm-lint check .data/jury-compatible/ledger.py
GENVM_VERSION=v0.2.16 .venv/bin/pytest -q tests/direct/test_jury_cutover.py
node --test tests/jury-*.test.mjs tests/parallel-jury.test.mjs
PYTHON=.venv/bin/python node tests/jury-integration/run.mjs --check --stream --cutover
# Use a new disposable local Studio, with no validators from earlier fixtures.
PYTHON=.venv/bin/python node tests/jury-integration/run.mjs --run --stream --cutover --port 14108
```

## Before live use

1. Replay the full ordering of a busy track against the dispatcher, with reorgs, updated claims, existing challenges, failed reads, recovery, competing branches and previously credited work.
2. Run representative proof sizes and realistic models against isolated deployments. Compare completions per hour, failure rates and end-to-end wait against V6. Pool reservation, assignment and import add sequential transactions. Measure their cost before choosing the number of juries or batching these steps.
3. Rehearse the protected worker and evidence journal with realistic end-to-end settlement, including pauses, native appeals, authorized retries and recovery for a permanently unavailable jury. No live upgrade or change to reward policy is part of this test.
