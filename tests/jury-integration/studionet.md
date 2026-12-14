# Public Studionet coordination experiment

This test uses real validators on fresh test contracts. The serial control registers four independent fixtures on the existing V6 code. It permits the next transaction after checking majority acceptance and always joins every finality check. The pooled trial uses the rotating worker’s scheduling loop and the compatible ledger. The single-ledger trial measures a direct four-item registration and assignment, four independent jury transactions and one result import. It excludes the production worker’s additional reads, durable storage and recovery.

The first two trials use the same four synthetic reflexive statements, with fixture evidence of 2,073, 3,971, 7,852 and 13,852 bytes. The data intentionally merits rejection. A third trial uses four public Lean proofs. All three use a synthetic verifier flag to exercise contract logic without running Lean. None of these trials touches a scoring ledger, submits a GitHub change, confirms a merge, releases points or uses a production account. Each run creates fresh in-memory accounts, requests 9 test GEN in total from the public test faucet, and caps signed envelopes at 32. The script accepts no network, credential or address arguments.

Run from the repository root with the usual dependencies and the direct-suite Python environment at `.venv`. All `--check` modes make zero network calls. The reporter consumes only a completed local event log. The recheck tool performs an independent, unsigned read of all transaction receipts and all eight final ledger records.

```sh
python3 -I scripts/build_jury_pilot.py --compatible
python3 -I scripts/build_jury_fast.py
node --test tests/jury-integration/studionet.test.mjs
node tests/jury-integration/studionet.mjs --check
node tests/jury-integration/studionet.mjs --check-fast
```

Select one public test run. The first log line names a fresh directory under `.data`. Inspect its `events.jsonl` file with the report and recheck commands.

```sh
node tests/jury-integration/studionet.mjs --run-studionet
node tests/jury-integration/studionet.mjs --run-studionet-fast
node tests/jury-integration/studionet-report.mjs PATH_TO_EVENTS_JSONL
node tests/jury-integration/studionet-recheck.mjs PATH_TO_EVENTS_JSONL
```

## Replaying mathematical contributions

The optional math run uses four credited, independent proof bundles from the pinned public pq-theory reports [#614](https://github.com/MuncleUscles/pq-theory/blob/65cb3f3bc418c66934b0e186849e1ad6a4e6915e/reports/pr-614-f92de526b5c2-05cff3771628.json), [#628](https://github.com/MuncleUscles/pq-theory/blob/65cb3f3bc418c66934b0e186849e1ad6a4e6915e/reports/pr-628-e6ca41d5d1a6-b9d33e47dbb2.json), [#631](https://github.com/MuncleUscles/pq-theory/blob/65cb3f3bc418c66934b0e186849e1ad6a4e6915e/reports/pr-631-39f465545361-7eb9182efaf2.json) and [#634](https://github.com/MuncleUscles/pq-theory/blob/65cb3f3bc418c66934b0e186849e1ad6a4e6915e/reports/pr-634-5fa13168f10a-7106e7613e0b.json), in order. Supply each report as JSON on standard input to `node tests/jury-integration/studionet-math.mjs --store NUMBER`. This writes only the exact formal statement and proof bundle to an ignored file under `.data/jury-fast` after checking their digest. It rejects modified or uncredited reports. No submitted proof code is executed.

The runner constructs new claim text, scope and novelty descriptions and uses fresh test identities. Both arms run against an empty history and the same abbreviated objective. Neither arm carries any real claim envelope, author data or reward. Decisions on these fixtures measure review cost and sampling variation in a new context. They are unsuitable for rejudging the work.

```sh
node tests/jury-integration/studionet.mjs --check-math
node tests/jury-integration/studionet.mjs --run-studionet-math
```

In the report, `acceptedMs` and `finalizedMs` are elapsed times from the start of the corresponding arm until the client observed and verified the receipt. An unobserved acceptance stays null. The network supplies the separate last-vote timestamp in whole seconds. A transaction waiting for finality need not have an active validator.

## 14 December 2026 measurements

Elapsed time runs from the beginning of registration through verified finality of provisional decisions. Deployment, the intentional rollback test, post-run inspection, GitHub verification and merge, challenge windows and settlement are outside the interval. These are single observations on a shared network. They cannot establish production capacity, equivalence of decisions on substantive contributions or the speed of credit settlement.

The [reservation-pool ledger](https://explorer-studio.genlayer.com/tx/0xae53a1fa1270b602d4acc1d8a24fa0c0dce134df6590674670217b92410a40f2) took 420.145 seconds and 13 writes, compared with 165.789 seconds and 8 writes on its [serial control](https://explorer-studio.genlayer.com/tx/0x74d6daf07490e671aac68b4a606f8e043eba47a058e285e294a9174ac9f630a8). All eight records were provisional negative decisions, with zero credits. The first vote was sent after 142.591 seconds, and at most two transactions overlapped from submission to their last vote. The next experiment’s deployment overlapped the second pair of reviews and result import. The two timed comparisons did not run at the same time.

On the [single-ledger trial](https://explorer-studio.genlayer.com/tx/0x6b8cb8ecb87ad0228a8d86cb114cb72cb3b7b5d745e8118eb855473142fff0a5), an intentional [duplicate artifact on the fourth item](https://explorer-studio.genlayer.com/tx/0x8099408b2246eb4871dee3bbc0e6bf2359765f80dc79b007b81702f9c492a017) failed with the expected prior-content error. Finalized reads showed no registrations, pending claims or assignments.


The [clean batch](https://explorer-studio.genlayer.com/tx/0xb5b92339726c838495d6f81c1356613a37441da93d954050de1e783ffa155964) then assigned all four claims successfully. The [first vote](https://explorer-studio.genlayer.com/tx/0x070f4aa5ffef941a6402563b4bbbedd10cac126ec3ac5eded4712608ecbb0875) was sent after 50.036 seconds. All four waits overlapped, with up to three transactions overlapping between creation and last vote. The [final batch import](https://explorer-studio.genlayer.com/tx/0x2e81097cdcfbf75c2e65f4ac404c3dbbebe5d92bff0e79f35a110bffa70a40ca) completed after 168.114 seconds and six writes in total. The [paired serial control](https://explorer-studio.genlayer.com/tx/0x0359cbd733308de77722a5fb280b4495af63b27ea5d84c69f30a24c294b6ea5e) took 142.620 seconds and eight writes. Again, all eight records were provisional negative decisions, with zero credits.

Both approaches took longer than their paired serial controls on these four short reviews.

### Substantive formal proofs

The [third trial](https://explorer-studio.genlayer.com/tx/0x12233f73fe436af67e94d16e613b03d4c83892ab21884004a5e939d06f3cb89a) repeated the [rollback check](https://explorer-studio.genlayer.com/tx/0x373d8c350dda23c4baaa9b7b73cc45e9970484ed1aa7d887a3aa84706da1959f) and used the same six-write design as the second trial. The [serial control](https://explorer-studio.genlayer.com/tx/0x27c207d83339f9e19e6dab7440c5a5e6e028ced23474b963ad8e9908a3e74a96) took 214.300 seconds and the [parallel batch](https://explorer-studio.genlayer.com/tx/0x442e4c61d47f31b1f0170394f6c58832dbaa1d8dbb8442e5f0e5699a196639df) took 208.405 seconds, a 2.8% reduction. All four jury transactions overlapped from submission through their last votes.

| Phase in seconds from entry | Serial | Parallel |
|---|---:|---:|
| First review sent | 36.569 | 49.546 |
| Last review observed accepted | 180.835 | 133.839 |
| Last review observed finalized | 214.294 | 162.156 |
| Import observed accepted | — | 178.952 |
| [Import observed finalized](https://explorer-studio.genlayer.com/tx/0xa21543320f5254f358b09cd948e0415e9e4051d9b09e8d8030a2bd37ffe49e7c) | — | 208.397 |

The last parallel review reached observed acceptance 47.0 seconds earlier. The extra barrier consumed most of that lead. It took 28.3 seconds to observe the last review finalize, then 16.8 seconds to observe the import accepted and 29.4 seconds to observe it finalize. The client recovered from one interrupted receipt read during admission. Two low-quota signals caused pacing during import. Four more occurred outside the timed interval.

All eight verdicts were positive and provisional. Each pair differed in at least one merit band. Values below give novelty, significance and reusability in order.

| Fixture | Bytes | Serial bands | Parallel bands |
|---|---:|---|---|
| One-symbol edit | 28,200 | 1, 1, 2 | 1, 1, 1 |
| Cubic centre | 32,317 | 2, 1, 2 | 1, 1, 1 |
| Quadratic words | 23,784 | 1, 1, 1 | 2, 2, 2 |
| Hidden start | 26,927 | 2, 2, 2 | 2, 1, 2 |

The [test ledger was paused](https://explorer-studio.genlayer.com/tx/0x4cc98dbffdc758bad7f3ccdd3dbf9260a80ae1799891c6b8414287e4d96b3669) with zero credits. The timing margin is small relative to the variation between reviews. Estimate production capacity separately with sustained, overlapping batches, alternating control order, mixed verdicts, disputes and full settlement. Repeated same-path reviews would help distinguish ordinary validator variation from a systematic change in merit bands.

## Six-claim settlement comparison

These two modes use the four pinned proofs above and two trivial proofs in the same order. Each mode creates its own accounts and isolated ledger. The continuous mode also deploys two juries. Both modes exercise actual Studio transactions through final credits or rejections and a ten-second fixture challenge window. Lean and GitHub are fixtures. There are no real PR merges, production account signatures or track points. Allow up to 9 faucet test GEN, 32 signed envelopes and 1,100 requests **per arm**.

Build the continuous ledger and store the four public extracts described above. These checks are offline.

```sh
python3 -I scripts/build_jury_fast.py --continuous
node tests/jury-integration/studionet.mjs --check-control
node tests/jury-integration/studionet.mjs --check-continuous
node --test tests/jury-integration/continuous*.test.mjs tests/jury-integration/compare-continuous.test.mjs tests/jury-integration/studionet.test.mjs
```

The public hourly allowance was exhausted during settlement in the December 14 control. The incomplete sample is excluded. For a live run inject the dedicated quota credential into the benchmark process only via `ETHPQ_BENCHMARK_STUDIO_KEY`. It applies only to the fixed Studio RPC endpoint. The runner ignores the worker's `STUDIO_API_KEY`. Run one arm at a time and retain the independent event paths printed at startup.

```sh
node tests/jury-integration/studionet.mjs --run-studionet-control
node tests/jury-integration/studionet.mjs --run-studionet-continuous
node tests/jury-integration/compare-continuous.mjs CONTROL/events.jsonl CONTINUOUS/events.jsonl
```

The measured interval includes first-pass settlement. Both samples must then pass journal replay, independent receipt and points audits, and shutdown. A continuous run checks that intake is paused. The comparator rejects incomplete samples and different proof orders. It reports verdict, band and points differences. Its hourly rates extrapolate six cases only. Alternate the order across repeats and measure sustained traffic separately.

Keys are ephemeral. Replay reopens the durable journal in the same process. This experiment cannot demonstrate recovery after process loss. If a submission response is uncertain, preserve the journal for reconciliation. Never resend a signed envelope or count a partially completed arm.
