# Public Studionet coordination experiment

This test uses real validators on fresh test contracts. The serial control registers four independent fixtures on the existing V6 code. It permits the next transaction after checking majority acceptance and always joins every finality check. The pooled trial uses the rotating worker’s scheduling loop and the compatible ledger. The single-ledger trial measures a direct four-item registration and assignment, four independent jury transactions and one result import. It excludes the production worker’s additional reads, durable storage and recovery.

Both controls and both trials use the same four synthetic reflexive statements, with fixture evidence of 2,073, 3,971, 7,852 and 13,852 bytes. The data intentionally merits rejection. The synthetic verifier flag exercises contract logic without running Lean. None of these trials touches a scoring ledger, submits a GitHub change, confirms a merge, releases points or uses a production account. Each run creates fresh in-memory accounts, requests 9 test GEN in total from the public test faucet, and caps signed envelopes at 32. The script accepts no network, credential or address arguments.

Run from the repository root with the usual dependencies and the direct-suite Python environment at `.venv`. The two `--check` modes make zero network calls. The reporter consumes only a completed local event log. The recheck tool performs an independent, unsigned read of all transaction receipts and all eight final ledger records.

```sh
python3 -I scripts/build_jury_pilot.py --compatible
python3 -I scripts/build_jury_fast.py
node --test tests/jury-integration/studionet.test.mjs
node tests/jury-integration/studionet.mjs --check
node tests/jury-integration/studionet.mjs --check-fast
```

Select one of the two public test runs below. The first log line names a fresh directory under `.data`. Inspect its `events.jsonl` file with the report and recheck commands.

```sh
node tests/jury-integration/studionet.mjs --run-studionet
node tests/jury-integration/studionet.mjs --run-studionet-fast
node tests/jury-integration/studionet-report.mjs PATH_TO_EVENTS_JSONL
node tests/jury-integration/studionet-recheck.mjs PATH_TO_EVENTS_JSONL
```

## 14 December 2026 measurements

Elapsed time runs from the beginning of registration through verified finality of provisional decisions. Deployment, the intentional rollback test, post-run inspection, GitHub verification and merge, challenge windows and settlement are outside the interval. These are single observations on a shared network. The trials establish correctness of particular transitions and timings for these rejection cases. They cannot establish production capacity, equivalence of decisions on substantive contributions or the speed of credit settlement.

The [reservation-pool ledger](https://explorer-studio.genlayer.com/tx/0xae53a1fa1270b602d4acc1d8a24fa0c0dce134df6590674670217b92410a40f2) took 420.145 seconds and 13 writes, compared with 165.789 seconds and 8 writes on its [serial control](https://explorer-studio.genlayer.com/tx/0x74d6daf07490e671aac68b4a606f8e043eba47a058e285e294a9174ac9f630a8). All eight records were provisional negative decisions, with zero credits. The first vote was sent after 142.591 seconds, and at most two transactions overlapped from submission to their last vote. The next experiment’s deployment overlapped the second pair of reviews and result import. The two timed comparisons did not run at the same time.

On the [single-ledger trial](https://explorer-studio.genlayer.com/tx/0x6b8cb8ecb87ad0228a8d86cb114cb72cb3b7b5d745e8118eb855473142fff0a5), an intentional [duplicate artifact on the fourth item](https://explorer-studio.genlayer.com/tx/0x8099408b2246eb4871dee3bbc0e6bf2359765f80dc79b007b81702f9c492a017) failed with the expected prior-content error. Finalized reads showed no registrations, pending claims or assignments.


The [clean batch](https://explorer-studio.genlayer.com/tx/0xb5b92339726c838495d6f81c1356613a37441da93d954050de1e783ffa155964) then assigned all four claims successfully. The [first vote](https://explorer-studio.genlayer.com/tx/0x070f4aa5ffef941a6402563b4bbbedd10cac126ec3ac5eded4712608ecbb0875) was sent after 50.036 seconds. All four waits overlapped, with up to three transactions overlapping between creation and last vote. The [final batch import](https://explorer-studio.genlayer.com/tx/0x2e81097cdcfbf75c2e65f4ac404c3dbbebe5d92bff0e79f35a110bffa70a40ca) completed after 168.114 seconds and six writes in total. The [paired serial control](https://explorer-studio.genlayer.com/tx/0x0359cbd733308de77722a5fb280b4495af63b27ea5d84c69f30a24c294b6ea5e) took 142.620 seconds and eight writes. Again, all eight records were provisional negative decisions, with zero credits.

Both approaches took longer than their paired serial controls on these four short reviews. Next measure sustained processing with overlapping batches, longer positive and negative reviews, disputes and full settlement. A short wait for a single submission's last vote can leave little time to save through concurrency.
