# Two-jury pilot

This experiment targets the formal research queue. It runs on fresh, isolated Studio ledgers. Existing track workflows, contributor commands, signing arrangements, scoring deployments and `contracts/research_v6.py` stay unchanged. No production worker reads these assignments.

## Who decides what

The verifier registers exact evidence on the research ledger. The existing worker still owns signature, author, wallet funding, current PR and verification checks. The dispatcher takes an ordered snapshot of already admitted claims. It cannot grant points.

| Stage | Authoritative state | What changes |
| --- | --- | --- |
| Register | Research ledger | Enforce V6 evidence, active author, content and dependency constraints. Hold equal formal propositions and competing paths through settlement. |
| Reserve | Shared pool | Read the registered candidate from a member ledger at finality. Reserve the statement, bundle and artifact hashes individually across the pool in one transaction. |
| Assign | Research ledger | Check the finalized reservation. Choose the first free jury, persist its address, exact evidence digest, round and context digest. Two assignments may coexist. |
| Judge | Assigned jury | Read the finalized material from the ledger. Run the existing V6 rubric, merit checks and independent validator audit. Store one immutable decision for this assignment. |
| Import | Research ledger | Fetch the assigned jury's finalized result directly. Recheck the assignment, content, context, evidence references, merit bands and ceiling. Consume it once and start the full challenge window. |
| Challenge and credit | Research ledger | Continue with V6 challenges, finalization and canonical merge confirmation. The jury has no credit method. Replaying a confirmed merge returns the same receipt without a second award. |

The pool is shared by the explicit member list. The pilot uses one trusted reservation executor for the pool and its member ledgers. The cold configurator binds two distinct fixed jury addresses per ledger once, before any registration. It checks final membership and the juries' ledger and executor bindings. Verify the actual deployed code hashes independently before binding addresses. A binding view alone cannot establish what code was deployed.

### Ordering, duplicates and changes

The caller supplies complete earlier unresolved work in the existing priority order and holds the executor lock across processes. The coordinator preserves conflicting predecessors including held ones. It serializes signer broadcasts while letting independent jury receipts wait concurrently. The ledger admits only round-zero formal claims to these juries. It refuses to route round zero through the serial method. Official challenges remain on the ledger.

An exact reservation survives a negative decision, timeout or expiry after assignment. A retry reconciles the original transaction and assignment. It cannot draw a different jury. For a stale PR **before** assignment, finalize `release_unadjudicated` on its ledger, then `release_unassigned` on its pool. The pool verifies the exact abandoned reservation against finalized ledger state before unlocking any hashes. Expiring an assigned claim closes its slot and prevents a late result from settling.

The initial review uses the last 50 credits at assignment, supplied related work and dependencies, plus the latest earlier credit for the same proposition, even outside that window. The same proposition with different definition context must wait for comparison. Its hash alone cannot establish duplication. A live assignment rechecks its evidence, current policy, comparison set and milestone state. Unrelated new credits do not change the frozen recent-history window. An appeal includes fresh history.

The exact pool prevents identical work being submitted to two participating ledgers. Its hashes cannot identify every equivalent reformulation. There is no general semantic comparison of new credits since assignment. This is a material limitation for a live bounty. Keep ambiguous cases ordered until a comparison rule can be validated on real histories. The reservation order across ledgers is currently first successful reservation. A production pool needs an authenticated cross-track priority rule, reconciled historical claims, deployment identities and a recovery policy for a permanently unavailable jury.

## Reproduce

Use the repository's Node and Python dependencies. The builder checks the entire V6 source hash before reusing its reviewed code. It emits two single-file artifacts in `.data/jury-pilot`. The two juries deploy the same source at different addresses. Inspect generated source whenever updating the V6 pin.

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

## Before live use

1. Replay the full ordering of a busy track against the dispatcher, with reorgs, updated claims, existing challenges, failed reads, recovery, competing branches and previously credited work.
2. Run representative proof sizes and realistic models against isolated deployments. Compare completions per hour, failure rates and end-to-end wait against V6. Pool reservation, assignment and import add sequential transactions. Measure their cost before choosing the number of juries or batching these steps.
3. Design the production cutover for registered and signed work, bind every decision to the established journal and appeal views, and test a drain back to serial operation. No live upgrade or change to reward policy is part of this test.
