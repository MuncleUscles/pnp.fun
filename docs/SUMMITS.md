# Summit ladders and budget parity

A **summit** is a statement an upstream project would announce (such as end-to-end EIP-8141 frame-transaction safety or quantum unforgeability of `leanXMSS` in the QROM), accompanied by an ordered ladder of intermediate **rungs**. The machine-readable registry lives in [`public/open/summits.json`](../public/open/summits.json).

## Rules

Every summit uses existing `ResearchV6` mechanisms with zero contract changes:

- **Cap (`<= 12,000` points per summit):** A summit itself is one enrolled `statement_hash` milestone with the largest `bonus_points` on its ladder (target about `6,000` points), and each rung under it is an ordinary enrolled milestone (target about `6,000` points across rungs). Total `bonus_points` over non-retired milestones on a summit ladder are **at most `12,000`** (`<= 12,000`, never `== 12,000`, because retiring a rung lowers the total). Per-milestone `ResearchV6` limits still apply: `100 <= bonus_points <= 10,000`, `0 <= reserve_bps <= 8,000`, and at most `64` milestones per track (`MILESTONE_LIMIT`).
- **One-ledger rule:** Dependency credit (`impact_reserve` via `route_commitments`) routes only within a single `ResearchV6` contract, so every formal milestone belonging to one summit must live on one track ledger (`pq-evm-blueprints` for engineering summits `S1`–`S4`; planned `pq-theory` for theory summits `T1`, `T2`, and `T5`). Bound-step goals (`T3` AND-gate count and `T4` signature-size / OptimalOTS bounds) remain ratchet targets or track milestones on `pq-ratchets`, `keccak-proving`, and `post-quantum-signatures`.
- **Retire rule:** When a rung is refuted, bypassed, or superseded, the cold upgrader withdraws it via `retire_milestone` (`retired: true`). Retired milestones are excluded from the summit total and cannot be reclaimed, and parity tests enforce `<= 12,000` over non-retired milestones only.
- **No off-ladder rollover:** Today's `ResearchV6` ledger does not enforce per-summit supply caps or roll unclaimed rung bonuses onto the summit milestone. Parity is maintained by discipline at enrolment and verified in CI (`tests/summit-parity.test.mjs`).

## Adding rungs

Before enrolling any candidate rung on a live track ledger:

1. **Compile against the real pins on `pop` first:** Build the candidate `0`-self-`def` statement from scratch against the track's pinned libraries (`lean --trust=0` and all six checkers) so broken upstream pins are caught before enrolment.
2. **Have a cheap agent try it first:** If a candidate falls in a few minutes, it is too small to enrol as a rung.
3. **Re-check upstream the same day, including open PRs:** Check both `main` and open pull requests (`gh pr list --state open`) on the upstream repository the same day so we do not enrol work upstream already merged or has in review.

## Honest framing for open problems

Nobody can prove a real hash or signature secure with zero assumptions (that would settle P vs NP). Machine-checked theory summits establish security in an idealised model (such as the QROM), lower bounds in a restricted model, or explicit counterexamples and breaks. Open-problem summits such as `T5` (Reed-Solomon proximity gaps) may have no proof and remain unclaimed indefinitely, so actual awarded points may stay far below the headline total.
