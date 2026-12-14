# Continuous jury pilot

This is a manual, bounded experiment for Verified Ethereum on Studionet. Neither the workflow template nor the preview installs a workflow, changes a production ledger or starts an executor.

## What the V6 worker spent time on

The gap begins at the preceding report's `timings["adjudicate-r0"].at + totalMs` and ends at the next round-zero start. It includes other useful work. Elapsed time in a gap does not measure idle chain time. Times are UTC on 14 December 2026.

| Worker and source | Six PRs in order | Five intervening gaps in seconds | Median gap | Median wait for acceptance |
| --- | --- | --- | ---: | ---: |
| [Verified Ethereum](https://github.com/MuncleUscles/verified-ethereum/actions/runs/49253400665/job/151529066261) | 1304, 1305, 1306, 1307, 1308, 1311 | 141, 247, 268, 295, 617 | 268 s | 37 s |
| [Blueprints](https://github.com/MuncleUscles/pq-evm-blueprints/actions/runs/49253382700/job/151528986217) | 1439, 1177, 1324, 1445, 1447, 1176 | 393, 378, 227, 216, 1517 | 378 s | 39 s |

* Verified Ethereum #1306 to #1307, 10:38:43–10:43:11. About 11 seconds to defer the challenge, 93 seconds processing the #1305 merge, 13 seconds transitioning, 103 seconds selecting #1307 and 48 seconds preparing it. Seven listing pages took 26.6 seconds of selection. The worker passed over #1237 and #1300 while verification was pending.
* Blueprints #1177 to #1324, 10:11:47–10:18:05. About 10 seconds deferring the challenge, 41 seconds crediting #1439, 177 seconds finding and handling three signed verification failures, 108 seconds merging #1177 and rescanning, and 42 seconds preparing #1324. The three failure steps themselves took about 42 seconds. Repeated scans, transitions and outstanding verification consumed the rest of that interval. The longest gap included a worker configuration handoff, three invalid jobs and about 316 seconds of cold proof preparation.
* A later incident also showed busy Studio execution slots, HTTP 503 responses and invalid RPC response bodies. Those errors cannot explain the earlier routine gaps. The pilot serializes contract reads per executor and applies jittered cooldown to new work. Independent tracks have no global admission controller.

## Production baseline

The [Verified Ethereum](https://github.com/MuncleUscles/verified-ethereum/tree/evidence/reports) and [Blueprints](https://github.com/MuncleUscles/pq-evm-blueprints/tree/evidence/reports) evidence indexes supplied the candidate IDs. Each of the 35 terminal reports was checked by its completion time. Count one decision per unique claim with a final rejection or a credit with a settled reserve. Exclude invalid proof checks, outstanding challenges, expired claims, unmerged approvals and unfinished work. The three adjacent wall-clock windows include service interruptions.

| Time, UTC | Verified Ethereum decisions (credits) | Blueprints decisions (credits) |
| --- | ---: | ---: |
| 08:54–09:54 | 5 (3) | 6 (2) |
| 09:54–10:54 | 9 (2) | 7 (4) |
| 10:54–11:54 | 4 (2) | 4 (1) |
| Per hour across all three hours | 6.00 | 5.67 |

These are observed control windows. They do not measure the new worker's performance. Earlier paired Studio timings measured a different, four-claim implementation without end-to-end settlement.

## Worker invariants

1. A volatile queue prepares up to eight independent entries within a 24-candidate lookahead. Discovery shares one listing and retains only finalized prior context. Admission checks the signed comment, PR, wallet, proof result, prior context and finalized ledger eligibility again. A missing proof, unknown conflict or serial recovery can stop the prefix. Only an authenticated isolated proof rejection can go to the separate, signer-free rejection handler.
2. The ledger assigns by claim ID with at most two active assignments per jury and four juries in the manifest. Each vote, import and settlement is tied to the exact evidence and native assignment. A finalized import frees that claim's slot independently of the rest of its group. A slow merge or challenge window need not block new votes. The conservative conflict set retains the entire admitted prefix until the pilot ends.
3. The executor serializes nonce selection and broadcast per signer. It orders history pagination with broadcasts to the same destination. It journals signing intent and all receipt hashes. Independent imports use singleton calls. Settlement has a single writer. Acknowledgment requires final receipts, the canonical report, reconciled index and balanced accounting, including independent impact review and settlement for verified dependencies.
4. The journal spans restarts. An invocation may extend the same prefix to its reviewed limit of 2–32 claims. There is no automatic rollover or reset. The worker stops admitting near the end of the job and leaves durable work for recovery. Pausing an unsigned tail can retire it only with no intent, assignment, enrollment or pending native work. A lost broadcast response never creates a fresh voting opportunity.

## Measuring refill delays

The manual canary emits `Continuous jury refill` records for at most 64 empty probes and one per fresh group that reaches the registration writer. Replays are excluded. These local observations use a monotonic clock. Logs contain counts and elapsed milliseconds, with no claim identifiers. They add no remote reads or journal fields.

* `freeSlots` comes from finalized capacity. `limit` also applies the per-group and remaining pilot limits. `depth` is the latest local buffer snapshot before taking work. A ready claim still has to pass fresh checks.
* `taken` counts candidates returned by the queue. An empty attempt has a `hold` reason. `waitForPrefixMs` measures time to the first recheck and is included in `takeMs`. `pinAndArmMs` measures the time from selection through saving intent to calling the registration writer.
* `oldestReadyToWriteCallMs` starts with the oldest observed ready candidate in the chosen group. `readyAndFreeToWriteCallMs` starts at the later of that observation and the current capacity check. These figures cannot measure the time before the worker learned a slot had opened.
* `writeCallToObservedFinalityMs` includes the writer's queue, history, signing, broadcast, and receipt checks. A null value means the write call failed to return a confirmed result. Reconcile from the journal before interpreting it. The call time cannot establish the exact broadcast time.

Use the live selector for queue measurements. The paired Studionet settlement fixture supplies a prepared array and cannot establish how long discovery or revalidation will take under load.

## Reproduction and rollout criteria

```sh
python3 -I scripts/build_jury_fast.py --continuous
GENVM_VERSION=v0.2.16 genvm-lint check .data/jury-continuous/ledger.py
pytest tests/direct/test_jury_fast.py -q
node --test tests/jury-*.test.mjs tests/jury-integration/studionet.test.mjs tests/jury-integration/continuous*.test.mjs tests/jury-integration/compare-continuous.test.mjs
```

The generated ledger SHA-256 is `ba28ffcef55dc9ad17c459ff7f66496fd7e40d7b1e01b71c3208d95213bf223d`. The juries use the same source as the earlier compatible build. A read-only preview is available with `node scripts/jury-cutover.mjs --continuous PATH_TO_TRUSTED_TRACK_MAIN`. Run only against a trusted track checkout. A preview is time-sensitive.

The mixed-workload test uses the observed credit/rejection sequence on each track, twice with delays and twice without. Its 140 simulated terminal decisions test ordering and accounting. Fixtures replace network, proof and settlement services, so local test duration says nothing about production capacity.

Before changing scoring, exercise the full worker with representative proofs and fault cases on an isolated deployment. Repeat paired windows with the same mix and include cold startup, timeouts, appeal processing, worker restarts and the final drain. Compare the change in unique durable credited and rejected IDs over total elapsed time across all invocations. Use the outbox completion times and evidence reports to reconcile retries. A successful invocation's new-decision count alone misses siblings completed before an error. Check credit conservation, divergence in verdicts and merit bands, unresolved backlog, time to settlement and Studio errors alongside throughput.

## Recovery boundaries

The [six-claim settlement comparison](../tests/jury-integration/studionet.md#six-claim-settlement-comparison) requires matched proof digests, independently audited terminal receipts, balanced points, replay without new votes and successful shutdown. The December 14 control stopped on an hourly quota error before all six claims settled. It provides no throughput comparison.

* A failed atomic registration stays pinned until intake is paused and all earlier work is settled. Retirement checks the full finalized failure, calldata, agreeing validator, empty assignments and prior accounting. The durable marker precedes disarming any report. No claim is automatically rejected or resubmitted.
* A round-zero shard disagreement stays pinned. The original signer can use the existing retry request for the exact latest failed hash. The CLI and worker check the shard binding, unchanged evidence, original wallet and comment, empty result and finalized undetermined receipt. Only a fresh funded request permits one replacement on that shard. The journal retains the previous hashes. A timeout, a previous retry request or an ambiguous broadcast cannot authorize a new judgment. A challenge continues through the ledger appeal mechanism.
* Neither recovery has been rehearsed on a live continuous deployment. Keep scoring on the serial workflow until the recovery and sustained-load experiments have been validated.
