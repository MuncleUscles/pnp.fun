# Summit ladders and budget parity

A **summit** is a statement an upstream project would announce (such as end-to-end EIP-8141 frame-transaction safety or quantum unforgeability of `leanXMSS` in the QROM), accompanied by an ordered ladder of intermediate **rungs**. The machine-readable registry lives in [`public/open/summits.json`](../public/open/summits.json).

## Rules

Every summit uses `ResearchV6` milestones; enrolling, retiring and changing rules all go through `rotate_policy` or `retire_milestone` (see [Changing a track's rules](#changing-a-tracks-rules)):

- **Cap (`<= 12,000` points per summit):** A summit itself is one enrolled `statement_hash` milestone with the largest `bonus_points` on its ladder (target about `6,000` points), and each rung under it is an ordinary enrolled milestone (target about `6,000` points across rungs). Total `bonus_points` over non-retired milestones on a summit ladder are **at most `12,000`** (`<= 12,000`, never `== 12,000`, because retiring a rung lowers the total). Per-milestone `ResearchV6` limits still apply: `100 <= bonus_points <= 10,000`, `0 <= reserve_bps <= 8,000`, and at most `64` milestones per track (`MILESTONE_LIMIT`).
- **One-ledger rule:** Dependency credit (`impact_reserve` via `route_commitments`) routes only within a single `ResearchV6` contract, so every formal milestone belonging to one summit must live on one track ledger (`pq-evm-blueprints` for engineering summits `S1`–`S4`; `pq-theory` for theory summits `T1`, `T2`, and `T5`). Bound-step goals (`T3` AND-gate count and `T4` signature-size / OptimalOTS bounds) remain ratchet targets or track milestones on `pq-ratchets`, `keccak-proving`, and `post-quantum-signatures`.
- **Retire rule:** When a rung is refuted, bypassed, or superseded, the cold upgrader withdraws it via `retire_milestone` (`retired: true`), or by marking its entry `"retired": {"reason": "..."}` in the policy file so that the next `rotate` retires it together with the other changes (the reason is 20 to 2,000 characters; a claimed milestone cannot be retired). Retired milestones are excluded from the summit total and cannot be reclaimed, and parity tests enforce `<= 12,000` over non-retired milestones only. A retired milestone's id is never reused, but its statement hash can be enrolled again under a new id (see below), as long as the statement has not been credited.
- **No off-ladder rollover:** Today's `ResearchV6` ledger does not enforce per-summit supply caps or roll unclaimed rung bonuses onto the summit milestone. Parity is maintained by discipline at enrolment and verified in CI (`tests/summit-parity.test.mjs`).

## Adding rungs

Before enrolling any candidate rung on a live track ledger:

1. **Compile against the real pins on `pop` first:** Build the candidate `0`-self-`def` statement from scratch against the track's pinned libraries (`lean --trust=0` and all six checkers) so broken upstream pins are caught before enrolment.
2. **Have a cheap agent try it first:** If a candidate falls in a few minutes, it is too small to enrol as a rung.
3. **Re-check upstream the same day, including open PRs:** Check both `main` and open pull requests (`gh pr list --state open`) on the upstream repository the same day so we do not enrol work upstream already merged or has in review.

## Changing a track's rules

A rule change (objective, milestones, ratchets, retirements) moves the ledger to a new policy hash. Claims signed under the old hash but not yet registered would die at the cutover, so the change is one `rotate_policy` with a grace window for the outgoing hash.

1. **Announce.** Say in the track's contributor guide and changelog what changes and when, so contributors with pending work know a cutover is coming.
2. **Drain check.** Read `get_policy_grace` on the ledger: if `open` is `true` an earlier rotation's window is still running and a new rotation would overwrite its single previous-policy slot. Wait, or end it with `end_policy_grace`. List pending signed claims and wallet submissions for the track and let them register or expire.
3. **Prepare the policy file.** Commit the new policy bytes with the objective, appended milestones (an optional `prior_art: {"external_result": KEY, "holdback_bps": 0..9000}` marks a milestone whose proof already exists upstream), appended ratchets and any `"retired": {"reason": ...}` markers. Existing entries stay in place and unchanged (append-only). Add the outgoing policy hash to `deployment.priorPolicyHashes`.
4. **Rotate once.** Preview with `node scripts/manage-open.mjs rotate PROBLEM_DIR JOURNAL --grace-seconds N`, review the single `rotate-policy-<hash>` stage, then repeat with `--send` and the cold upgrader key. `--grace-seconds` is required (`0` closes the old policy immediately; at most 14 days). The tool refuses when a grace window is already open unless `--force` is given.
5. **Prior art holdbacks need a merged source.** A `holdback_bps` above `0` is accepted only when the cited external result was registered as merged (a result with no `association` counts as merged). An `open-pr-head` source can still be named as `prior_art`, so the jury sees it, but only with `"holdback_bps": 0`; the contract refuses anything else, and `rotate` checks it against the ledger before sending.
6. **After the cutover.** A claim signed under the previous policy registers until the window ends, but it is judged under the new objective, milestones and ratchets, like a claim registered one block before a rotation. Only claims registered before the rotation were judged under the old rules. Say so in the announcement.

### Correcting prior art

A milestone cannot be edited. To fix wrong prior art (wrong source, wrong holdback, or an open-PR source that has now merged), retire the milestone and enrol the same statement again under a new id:

1. If the upstream source was an open PR, enrol it with `holdback_bps: 0` until it merges. When it merges, register the merged result (a new external result, since the commit differs).
2. In the policy file keep the old entry in place with `"retired": {"reason": "..."}` and append the corrected entry with the same `statement_hash`, a new `id` and the new `prior_art`. Only one non-retired entry may hold a statement hash, so the old entry must carry the marker (or already be retired on the ledger).
3. `rotate` sends the retirement and the new entry in one `rotate_policy`. Everything is checked before the first write, so a failure changes nothing.
4. Limits: a claimed milestone cannot be retired, and a statement that has already been credited cannot be enrolled again. A claim registered but not yet merged is paid by the live milestone at merge time, never by the retired one: it gets the corrected terms, or no bonus at all if the milestone was only retired.

## Honest framing for open problems

Nobody can prove a real hash or signature secure with zero assumptions (that would settle P vs NP). Machine-checked theory summits establish security in an idealised model (such as the QROM), lower bounds in a restricted model, or explicit counterexamples and breaks. Open-problem summits such as `T5` (Reed-Solomon proximity gaps) may have no proof and remain unclaimed indefinitely, so actual awarded points may stay far below the headline total.
