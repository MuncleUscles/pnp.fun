"""Seeded randomized stateful tests for policy rotation, the grace window and milestone prior art.

Random action sequences (rotate, end grace, advance time, register with current/previous/stale/garbage policy,
judge, merge, retire, re-enrol a retired statement under a new id, holdback sources that are or are not merged)
run against a small reference model; every step re-checks the ledger invariants.
A differential test replays untouched paths (no rotation, no prior art) on the deployed code and on the new code.
Direct VM, mocked LLM; not E2E. Failures are replayable from the seed in the test id."""
from datetime import datetime, timezone
from hashlib import sha256
from pathlib import Path
import json
import random

import pytest

from test_open_research import address, digest
from test_federation import source, provenance, conserved, claim_and_settle
from test_research_v6 import (
    V6, POLICY, V6_CODE_HASH, WAVE41, config6, fresh, store, submit6, judge6, merge6, after_deadline, upgrader, rotate, load_in_place,
    KECCAK, THROUGHPUT,
)
from test_prior_art import correct

DEPLOYED = "tests/direct/fixtures/research_v6_live_e13e82ed.py"
DEPLOYED_HASH = "e13e82ed2c6fa08b2d47f64ba0a8fc8a31a227e13943d1925727033cc68b962d"
T0 = 1798761600  # 2027-01-01T00:00:00Z
DAY = 86400
GRACE_MAX = 14 * DAY
SEEDS = list(range(30))
STEPS = 60
SCORES = [(1, 1, 2), (2, 2, 2), (1, 1, 1), (2, 1, 2)]
BONUSES = [100, 101, 103, 150, 999, 1000, 1001, 3333, 9999, 10000]
RESERVE_BPS = [0, 1, 3333, 4000, 7999, 8000]
HOLDBACKS = [0, 1, 1, 33, 2500, 3333, 8999, 9000, 9000]
REASON = "Retired by the rotation fuzzer: the statement is no longer a bounty target."


def at(vm, stamp):
    vm.warp(datetime.fromtimestamp(stamp, timezone.utc).isoformat())


def phash(tag) -> str:
    return sha256(f"policy:{tag}".encode()).hexdigest()


def spec(m):
    return {k: m[k] for k in ["id", "title", "statement_hash", "bonus_points", "reserve_bps", "prior_art"] if k in m}


def attempt(fn):
    """Run a contract call; return (ok, value_or_message). Any exception counts as a revert."""
    try:
        return True, fn()
    except Exception as e:  # direct-mode reverts surface as ContractRollback / ValueError / ...
        return False, str(e)


def snapshot(c):
    s = store(c)
    return {"config": c.get_config(), "ratchets": c.list_ratchets(), "milestones": c.get_milestones(), "grace": c.get_policy_grace(),
            "records": {s.order[i]: s.records[s.order[i]] for i in range(len(s.order))},
            "extra": {k: s.extra_state[k] for k in s.extra_state}, "revision": int(s.federation_revision), "policy": s.policy,
            "state": c.get_federation_state(), "authors": [c.get_external_author(a) for a in [s.external_author_order[i] for i in range(len(s.external_author_order))]]}


class Sim:
    """Reference model + driver. The model only knows the specification, never the contract's storage layout."""

    def __init__(self, vm, deploy, alice, bob, owner, charlie, seed, initial_milestones=2):
        self.vm, self.alice, self.bob, self.owner, self.charlie = vm, alice, bob, owner, charlie
        self.rng = random.Random(seed)
        self.seed = seed
        self.n = 0                                  # unique counters for ids
        self.steps = 0
        self.wallets = [owner, charlie]
        for i in range(4):
            self.wallets.append(sha256(f"wallet:{seed}:{i}".encode()).digest()[:20])
        self.ms = []                                # model milestones: spec + claimed_by + retired
        for _ in range(initial_milestones):
            self.ms.append(self.new_ms(prior_art=False))
        self.c = fresh(vm, deploy, V6, config6(alice, bob, milestones=[spec(m) for m in self.ms]))
        self.policy = POLICY
        self.previous, self.until = None, 0         # model grace; stays after expiry exactly like the contract
        self.ever = [POLICY]
        self.objective = self.c.get_config()["objective"]
        self.ratchet_ids = [KECCAK["id"], THROUGHPUT["id"]]
        self.records = {}                           # key -> dict(model of one claim)
        self.merged_results = {}
        self.authors_in_flight = set()
        self.credited_hashes = set()
        self.exts = {}
        self.now = T0
        at(vm, T0)
        vm.sender = alice
        open_src = source(theorem="Open.theorem", github_author_id=999, pr=19, path="Proofs/Open.lean", association="open-pr-head",
                          source_url="https://github.com/upstream/proofs/blob/" + "a" * 40 + "/Proofs/Open.lean")
        for i, src in enumerate([source(), source(theorem="Other.theorem", github_author_id=888, pr=18, path="Proofs/Other.lean",
                                                       source_url="https://github.com/upstream/proofs/blob/" + "a" * 40 + "/Proofs/Other.lean"), open_src]):
            self.exts[self.c.register_external_result(json.dumps(src))] = src
        self.ext_ids = list(self.exts)
        self.open_ext = self.ext_ids[2]                 # holdbacks need a merged source: this one may only carry holdback 0
        self.last_revision = int(store(self.c).federation_revision)
        self.counts = {"rotate": 0, "rotate_invalid": 0, "end_grace": 0, "advance": 0, "register": 0, "register_rejected": 0, "judge": 0, "merge": 0,
                       "merge_milestone": 0, "merge_prior_art": 0, "retire": 0, "grace_accepts": 0, "stale_rejections": 0,
                       "reenrol": 0, "reenrol_same_call": 0, "reenrol_merge": 0}

    # ---------------------------------------------------------------- generators
    def new_ms(self, prior_art, statement_hash=None):
        self.n += 1
        m = {"id": f"fz-{self.n}", "title": f"Fuzzed milestone number {self.n} statement", "statement_hash": statement_hash or digest(f"fz:{self.seed}:{self.n}"),
             "bonus_points": self.rng.choice(BONUSES), "reserve_bps": self.rng.choice(RESERVE_BPS)}
        if prior_art:
            ext = self.rng.choice(self.ext_ids)
            bps = self.rng.choice(HOLDBACKS + [self.rng.randint(0, 9000)])
            m["prior_art"] = {"external_result": ext, "holdback_bps": 0 if ext == self.open_ext else bps}
        return {**m, "claimed_by": None, "retired": False}

    def stamp(self, t):
        self.now = t
        at(self.vm, t)

    def sync_time(self):
        """Helpers from other test modules warp on their own; read the VM clock back."""
        self.now = int(datetime.fromisoformat(str(self.vm._datetime).replace("Z", "+00:00")).timestamp())

    def accepted(self, p):
        return p == self.policy or (self.previous is not None and p == self.previous and self.now < self.until)

    def pending_hashes(self):
        return {r["stmt"] for r in self.records.values() if r["state"] in ("registered", "judged")}

    # ---------------------------------------------------------------- actions
    def advance(self):
        self.counts["advance"] += 1
        if self.previous is not None and self.rng.random() < 0.45:      # land exactly on / next to the deadline
            target = self.until + self.rng.choice([-1, 0, 0, 1])
            if target > self.now:
                self.stamp(target)
                return
        self.stamp(self.now + self.rng.choice([1, 5, 60, 3599, 3600, 3601, DAY, 3 * DAY, 7 * DAY, 14 * DAY - 1, 14 * DAY, self.rng.randint(1, 5 * DAY)]))

    def end_grace(self):
        self.counts["end_grace"] += 1
        upgrader(self.vm)
        before = snapshot(self.c) if self.previous is None else None
        ok, res = attempt(self.c.end_policy_grace)
        if self.previous is None:
            assert not ok and "no policy grace window" in res, res
            assert snapshot(self.c) == before                      # failed call: nothing written
        else:
            assert ok and res == {"previous": self.previous, "open": False}, res
            self.previous, self.until = None, 0

    def reusable_hashes(self, retiring):
        """Statement hashes a new milestone may take: held by retired entries only (after this call's retirements), never credited."""
        live = {m["statement_hash"] for m in self.ms if not m["retired"] and m["id"] not in retiring}
        return sorted({m["statement_hash"] for m in self.ms if (m["retired"] or m["id"] in retiring)} - live - self.credited_hashes)

    def valid_changes(self):
        """Random valid change set against the model; returns (changes, effects)."""
        rng = self.rng
        ch, eff = {}, {"new_ms": [], "retire": [], "ratchets": [], "reenrol": 0, "same_call": 0}
        if rng.random() < 0.4:
            self.n += 1
            ch["objective"] = f"Fuzzed objective number {self.n}: formal results about the pinned component count."
            eff["objective"] = ch["objective"]
        open_ms = [m for m in self.ms if not m["claimed_by"] and not m["retired"]]
        if open_ms and rng.random() < 0.4:
            picked = rng.sample(open_ms, rng.randint(1, min(2, len(open_ms))))
            ch["retire"] = [{"id": m["id"], "reason": REASON} for m in picked]
            eff["retire"] = [m["id"] for m in picked]
        if rng.random() < 0.55 and len(self.ms) < 60:
            reusable = self.reusable_hashes(set(eff["retire"]))
            new, taken = [], set()
            for _ in range(rng.randint(1, 3)):
                reuse = [h for h in reusable if h not in taken]
                if reuse and rng.random() < 0.5:                      # correct a retired statement under a new id
                    h = rng.choice(reuse)
                    taken.add(h)
                    new.append(self.new_ms(prior_art=rng.random() < 0.75, statement_hash=h))
                    eff["reenrol"] += 1
                    if any(m["statement_hash"] == h and m["id"] in eff["retire"] for m in self.ms):
                        eff["same_call"] += 1
                else:
                    new.append(self.new_ms(prior_art=rng.random() < 0.75))
            eff["new_ms"] = new
            if self.ms and rng.random() < 0.4:                    # full-prefix mode: existing specs, unchanged, then the new ones
                ch["milestones"] = [spec(m) for m in self.ms] + [spec(m) for m in new]
            else:
                ch["milestones"] = [spec(m) for m in new]
        if rng.random() < 0.3 and len(self.ratchet_ids) < 30:
            self.n += 1
            ids = [f"rx{self.n}-{j}" for j in range(rng.randint(1, 2))]
            ch["ratchets"] = [{**WAVE41[0], "id": i} for i in ids]
            eff["ratchets"] = ids
        return ch, eff

    def rotate_ok(self):
        self.counts["rotate"] += 1
        rng = self.rng
        candidates = [p for p in self.ever + [phash(f"new{self.n}")] if p != self.policy]
        new_policy = rng.choice(candidates)
        grace = rng.choice([0, 0, 1, 3600, DAY, GRACE_MAX, rng.randint(0, GRACE_MAX)])
        changes, eff = self.valid_changes()
        upgrader(self.vm)
        res = self.c.rotate_policy(new_policy, json.dumps(changes), grace)
        assert res["policy"] == new_policy and res["previous_policy"] == self.policy
        assert res["grace_until"] == (self.now + grace if grace else 0)
        self.counts["reenrol"] += eff["reenrol"]
        self.counts["reenrol_same_call"] += eff["same_call"]
        for m in eff["new_ms"]:
            self.ms.append(m)
        for mid in eff["retire"]:
            next(m for m in self.ms if m["id"] == mid)["retired"] = True
        self.ratchet_ids += eff["ratchets"]
        if "objective" in eff:
            self.objective = eff["objective"]
        if grace:
            self.previous, self.until = self.policy, self.now + grace
        else:
            self.previous, self.until = None, 0
        self.policy = new_policy
        if new_policy not in self.ever:
            self.ever.append(new_policy)
        assert res["milestone_count"] == str(len(self.ms)) and res["ratchet_count"] == str(len(self.ratchet_ids))

    def rotate_invalid(self):
        """A valid-looking rotation with exactly one broken part, preceded by valid parts that must NOT be applied."""
        self.counts["rotate_invalid"] += 1
        rng = self.rng
        self.n += 1
        good_ms = self.new_ms(prior_art=False)
        ch = {"objective": f"Invalid-rotation objective number {self.n}: must never be applied.", "milestones": [spec(good_ms)],
              "ratchets": [{**WAVE41[0], "id": f"bad-rx{self.n}"}]}
        open_ms = [m for m in self.ms if not m["claimed_by"] and not m["retired"]]
        if open_ms:
            ch["retire"] = [{"id": open_ms[0]["id"], "reason": REASON}]
        policy, grace = phash(f"bad{self.n}"), rng.choice([0, 3600, GRACE_MAX])
        broken = rng.choice(["same_policy", "grace_low", "grace_high", "grace_bool", "key", "objective_short", "objective_same", "ms_dup_id", "ms_dup_hash",
                             "ms_bonus_low", "ms_bonus_one", "ms_bonus_high", "ms_reserve_high", "ms_bps_high", "ms_unknown_ext", "ms_dup_inside",
                             "ms_credited_hash", "ms_empty", "ratchet_dup", "ratchet_empty", "retire_unknown", "retire_claimed", "retire_twice",
                             "retire_short", "retire_empty", "sender", "ms_open_holdback", "ms_reuse_twice", "ms_reenrol_unretired"])
        retired = [m for m in self.ms if m["retired"]]
        claimed = [m for m in self.ms if m["claimed_by"]]
        if broken == "same_policy":
            policy = self.policy
        elif broken == "grace_low":
            grace = -1
        elif broken == "grace_high":
            grace = GRACE_MAX + 1
        elif broken == "grace_bool":
            grace = True
        elif broken == "key":
            ch["grace_seconds"] = 5
        elif broken == "objective_short":
            ch["objective"] = "too short"
        elif broken == "objective_same":
            ch["objective"] = self.objective
        elif broken in ("ms_dup_id", "ms_dup_hash") and self.ms:
            retiring = {open_ms[0]["id"]} if open_ms else set()     # this rotation retires open_ms[0], which frees its hash
            victims = self.ms if broken == "ms_dup_id" else [m for m in self.ms if not m["retired"] and m["id"] not in retiring]
            if not victims:
                victims = self.ms
                broken = "ms_dup_id"
            victim = rng.choice(victims)                            # ids are never reusable; hashes only while a live entry holds them
            other = rng.choice(self.ms)
            dup = {**spec(good_ms), "id": victim["id"]} if broken == "ms_dup_id" else {**spec(good_ms), "statement_hash": victim["statement_hash"]}
            ch["milestones"] = [dup] if rng.random() < 0.5 else [spec(m) for m in self.ms] + [dup]
            if rng.random() < 0.3:                                  # a retired/claimed spec without prior_art is still "enrolled"
                ch["milestones"] = [{**spec(other), "title": other["title"] + " renamed"}]
        elif broken == "ms_bonus_low":
            ch["milestones"][0]["bonus_points"] = 99
        elif broken == "ms_bonus_one":
            ch["milestones"][0]["bonus_points"] = 1
        elif broken == "ms_bonus_high":
            ch["milestones"][0]["bonus_points"] = 10001
        elif broken == "ms_reserve_high":
            ch["milestones"][0]["reserve_bps"] = 8001
        elif broken == "ms_bps_high":
            ch["milestones"][0]["prior_art"] = {"external_result": self.ext_ids[0], "holdback_bps": rng.choice([9001, 10000, -1])}
        elif broken == "ms_open_holdback":
            ch["milestones"][0]["prior_art"] = {"external_result": self.open_ext, "holdback_bps": rng.choice([1, 2500, 9000])}
        elif broken == "ms_reuse_twice" and self.reusable_hashes(set()):
            h = rng.choice(self.reusable_hashes(set()))             # two new live entries on one retired hash
            ch["milestones"] = [spec(self.new_ms(False, statement_hash=h)), spec(self.new_ms(False, statement_hash=h))]
        elif broken == "ms_reenrol_unretired" and open_ms[1:]:
            ch["milestones"][0]["statement_hash"] = open_ms[1]["statement_hash"]   # live and not retired by this call: still refused
        elif broken == "ms_unknown_ext":
            ch["milestones"][0]["prior_art"] = {"external_result": "external-" + "0" * 32, "holdback_bps": 100}
        elif broken == "ms_dup_inside":
            ch["milestones"] = [spec(good_ms), {**spec(good_ms), "id": "fz-twin"}]
        elif broken == "ms_credited_hash" and self.credited_hashes:
            ch["milestones"][0]["statement_hash"] = rng.choice(sorted(self.credited_hashes))
        elif broken == "ms_empty":
            ch["milestones"] = []
        elif broken == "ratchet_dup":
            ch["ratchets"] = [{**WAVE41[0], "id": rng.choice(self.ratchet_ids)}]
        elif broken == "ratchet_empty":
            ch["ratchets"] = []
        elif broken == "retire_unknown":
            ch["retire"] = [{"id": "fz-unknown", "reason": REASON}]
        elif broken == "retire_claimed" and claimed:
            ch["retire"] = [{"id": claimed[0]["id"], "reason": REASON}]
        elif broken == "retire_twice" and retired:
            ch["retire"] = [{"id": retired[0]["id"], "reason": REASON}]
        elif broken == "retire_short":
            ch["retire"] = [{"id": (open_ms[0]["id"] if open_ms else "fz-unknown"), "reason": "short"}]
        elif broken == "retire_empty":
            ch["retire"] = []
        elif broken == "sender":
            pass
        else:
            broken = "key"                                           # precondition for the chosen break is absent
            ch["grace_seconds"] = 5
        before = snapshot(self.c)
        revision = int(store(self.c).federation_revision)
        if broken == "sender":
            self.vm.sender = rng.choice([self.alice, self.bob, self.owner, self.charlie])
        else:
            upgrader(self.vm)
        ok, res = attempt(lambda: self.c.rotate_policy(policy, json.dumps(ch), grace))
        assert not ok, f"{broken}: rotation with an invalid part succeeded: {ch}"
        assert snapshot(self.c) == before, f"{broken}: failed rotate changed state"
        assert int(store(self.c).federation_revision) == revision

    def retire_standalone(self):
        open_ms = [m for m in self.ms if not m["claimed_by"] and not m["retired"]]
        if not open_ms:
            return
        self.counts["retire"] += 1
        m = self.rng.choice(open_ms)
        upgrader(self.vm)
        res = self.c.retire_milestone(m["id"], REASON)
        assert res["retired"] is True and res["statement_hash"] == m["statement_hash"]
        m["retired"] = True

    def next_author(self):
        self.n += 1
        return 1000 + self.n

    def register(self):
        self.counts["register"] += 1
        rng = self.rng
        kind = rng.choices(["current", "previous", "stale", "garbage", "expired_or_none"], [45, 25, 12, 8, 10])[0]
        stale = [p for p in self.ever if p != self.policy and p != self.previous]
        if kind == "previous":
            policy = self.previous or phash("never-current")
        elif kind == "stale":
            policy = rng.choice(stale) if stale and rng.random() < 0.7 else phash(f"never{self.n}")
        elif kind == "garbage":
            policy = rng.choice(["zz", "", "A" * 64, "a" * 63, 7, None])
        elif kind == "expired_or_none":
            policy = self.previous if self.previous else self.policy
        else:
            policy = self.policy
        self.n += 1
        key = f"claim-{self.n}"
        author, stmt, src = self.next_author(), None, None
        free_ms = [m for m in self.ms if not m["claimed_by"] and m["statement_hash"] not in self.pending_hashes()
                   and m["statement_hash"] not in self.credited_hashes]
        if free_ms and rng.random() < 0.7:
            target = rng.choice(free_ms)                              # retired milestones are targetable on purpose: they must never pay
            stmt = target["statement_hash"]
            if "prior_art" in target and rng.random() < 0.8:
                src = self.exts[target["prior_art"]["external_result"]]
                if src["github_author_id"] == 777 and rng.random() < 0.3 and 777 not in self.authors_in_flight:
                    author = 777                                      # contributor == upstream author
        extra = {}
        if stmt:
            extra["statement_hash"] = stmt
        if src:
            extra["provenance"] = provenance(src)
        from test_open_research import evidence
        wallet = rng.choice(self.wallets)
        data = evidence(self.vm, wallet, key, policy=policy, github_author_id=author, **extra)
        count = self.c.count_contributions()
        self.vm.sender = self.alice
        ok, res = attempt(lambda: self.c.register(json.dumps(data)))
        expected = isinstance(policy, str) and self.accepted(policy)
        if expected:
            assert ok, f"policy {kind} should be accepted at now={self.now} until={self.until}: {res}"
            self.records[key] = {"data": data, "policy": policy, "stmt": stmt, "state": "registered", "author": author, "wallet": wallet, "src": src}
            if author == 777:
                self.authors_in_flight.add(777)
            if policy != self.policy:
                self.counts["grace_accepts"] += 1
        else:
            self.counts["register_rejected"] += 1
            assert not ok, f"policy {policy!r} ({kind}) must be rejected: now={self.now} current={self.policy} previous={self.previous} until={self.until}"
            if isinstance(policy, str) and len(policy) == 64 and policy == policy.lower() and policy != self.policy:
                assert "objective verification" in res, res
                self.counts["stale_rejections"] += 1
            assert self.c.count_contributions() == count

    def judge(self):
        pend = [k for k, r in self.records.items() if r["state"] == "registered"]
        if not pend:
            return
        self.counts["judge"] += 1
        key = self.rng.choice(pend)
        judge6(self.c, self.vm, self.bob, self.records[key]["data"], scores=self.rng.choice(SCORES))
        self.records[key]["state"] = "judged"

    def merge(self):
        pend = [k for k, r in self.records.items() if r["state"] == "judged"]
        if not pend:
            return
        self.counts["merge"] += 1
        key = self.rng.choice(pend)
        r = self.records[key]
        deadline = self.c.get(key)["deadline"]
        if self.now <= deadline:
            self.stamp(deadline + 1)
        expected = next((m for m in self.ms if m["statement_hash"] == r["stmt"] and not m["claimed_by"] and not m["retired"]), None) if r["stmt"] else None
        merged = merge6(self.c, self.vm, self.bob, r["data"])
        assert merged["status"] == "credited", merged
        r["state"] = "merged"
        self.authors_in_flight.discard(r["author"])
        self.merged_results[key] = merged
        self.credited_hashes.add(r["data"]["statement_hash"])
        if expected is None:
            assert "milestone_id" not in merged and "prior_art_paid" not in merged and "prior_art_subject" not in merged, merged
            if r["stmt"]:
                assert any(m["statement_hash"] == r["stmt"] and m["retired"] for m in self.ms)   # retired milestone paid nothing extra
            r["hold"], r["bonus"], r["milestone"] = 0, 0, None
            return
        self.counts["merge_milestone"] += 1
        if any(m is not expected and m["retired"] and m["statement_hash"] == expected["statement_hash"] for m in self.ms):
            self.counts["reenrol_merge"] += 1                          # paid by the live re-enrolment, not the retired entry on the same hash
        expected["claimed_by"] = key
        bonus = expected["bonus_points"]
        pa = expected.get("prior_art")
        hold = bonus * pa["holdback_bps"] // 10000 if pa else 0
        assert merged["milestone_id"] == expected["id"] and merged["milestone_bonus"] == str(bonus), merged
        assert hold <= bonus * 9000 // 10000 and 0 <= hold <= bonus
        if hold:
            self.counts["merge_prior_art"] += 1
            subject = "github:" + str(self.exts[pa["external_result"]]["github_author_id"])
            assert merged["prior_art_paid"] == str(hold) and merged["prior_art_subject"] == subject, merged
        else:
            assert "prior_art_paid" not in merged and "prior_art_subject" not in merged, merged
        base = int(merged["award_budget"]) - bonus
        assert base > 0
        reserve = base // 5 + (bonus - hold) * expected["reserve_bps"] // 10000
        assert int(merged["impact_reserve"]) == reserve, (merged, reserve)
        assert int(merged["initial_paid"]) == base + bonus - reserve - hold >= 0
        r["hold"], r["bonus"], r["milestone"] = hold, bonus, expected["id"]

    # ---------------------------------------------------------------- invariants
    def check(self, exact_authors=True):
        c = self.c
        state = c.get_federation_state()
        conserved(c, self.wallets)
        assert int(state["total_initial_points"]) + int(state["total_impact_points"]) == int(state["total_points"])
        assert int(state["total_points"]) == sum(int(c.get_points(address(w))["points"]) for w in self.wallets) + int(state["unclaimed_points"])
        budgets = 0
        subject_paid = {}
        for key, r in self.records.items():
            rec = c.get(key)
            assert rec["evidence"]["policy"] == r["policy"] or rec["evidence"].get("policy", self.policy) == r["policy"], key
            if r["state"] != "merged":
                assert rec["status"] != "credited", key
                continue
            assert rec["status"] == "credited"
            paid = int(rec.get("prior_art_paid", "0"))
            assert int(rec["award_budget"]) == int(rec["initial_paid"]) + int(rec["impact_reserve"]) + paid, rec
            assert min(int(rec["initial_paid"]), int(rec["impact_reserve"]), paid) >= 0
            assert paid == r["hold"] and (paid == 0 or paid * 10000 <= r["bonus"] * 9000), rec
            budgets += int(rec["award_budget"])
            if paid:
                subject_paid[rec["prior_art_subject"]] = subject_paid.get(rec["prior_art_subject"], 0) + paid
        assert budgets == int(state["total_award_budgets"])
        if exact_authors:
            for subject, total in subject_paid.items():
                author = c.get_external_author(subject)
                assert int(author["initial_points"]) == total and int(author["unclaimed_points"]) <= total, (subject, author, total)
            assert int(state["unclaimed_points"]) == sum(int(a["unclaimed_points"]) for a in snapshot(c)["authors"])
        # policy and grace
        assert c.get_config()["policy"] == self.policy and c.get_config()["objective"] == self.objective
        grace = c.get_policy_grace()
        if self.previous is None:
            assert grace == {"previous": None, "until": 0, "open": False}
        else:
            assert grace == {"previous": self.previous, "until": self.until, "open": self.now < self.until}, (grace, self.now)
            assert self.until <= self.now + GRACE_MAX
        assert self.previous != self.policy
        # milestones: append-only specs, monotone retirement, claim state
        view = c.get_milestones()
        assert [m["id"] for m in view] == [m["id"] for m in self.ms]
        for got, want in zip(view, self.ms):
            assert spec(got) == spec(want), (got, want)
            assert got["retired"] is want["retired"] and got["claimed_by"] == want["claimed_by"] and got["claimed"] is bool(want["claimed_by"])
            assert not (got["retired"] and got["claimed"])
            if got["retired"]:
                assert got["retired_reason"]
        live_hashes = [m["statement_hash"] for m in view if not m["retired"]]
        assert len(live_hashes) == len(set(live_hashes)) and len({m["id"] for m in view}) == len(view)     # one live entry per hash, ids forever unique
        assert [r["id"] for r in c.list_ratchets()] == self.ratchet_ids
        revision = int(store(c).federation_revision)
        assert revision >= self.last_revision
        self.last_revision = revision

    def step(self):
        action = self.rng.choices(["rotate", "rotate_invalid", "end_grace", "advance", "register", "judge", "merge", "retire"],
                                  [13, 8, 5, 14, 24, 15, 17, 4])[0]
        {"rotate": self.rotate_ok, "rotate_invalid": self.rotate_invalid, "end_grace": self.end_grace, "advance": self.advance,
         "register": self.register, "judge": self.judge, "merge": self.merge, "retire": self.retire_standalone}[action]()
        self.steps += 1
        self.check()

    def drain(self):
        """Finish every claim still in flight, then run the final reconciliation."""
        for key in [k for k, r in self.records.items() if r["state"] == "registered"]:
            self.judge()
        while any(r["state"] == "registered" for r in self.records.values()):
            self.judge()
        while any(r["state"] == "judged" for r in self.records.values()):
            self.merge()
            self.check()

    def epilogue(self):
        """Attribution corrections and the upstream author's claim, where the harness allows."""
        paid = [k for k, r in self.records.items() if r.get("hold") and r["src"] and r["src"]["github_author_id"] == 777 and r["wallet"] not in (self.charlie,)]
        if not paid:
            return False
        key = paid[0]
        r = self.records[key]
        ext = next(i for i, s in self.exts.items() if s is r["src"])
        bands = self.rng.choice([(5, 5), (9, 1), (3, 7)])
        initial = [{"subject": "contributor", "band": bands[0]}, {"subject": "github:777", "band": bands[1]}]
        correct(self.c, self.vm, self.alice, self.bob, self.charlie, key, r["data"], ext, initial)
        self.sync_time()
        a = self.c.get_attribution(key)
        assert sum(int(x["points"]) for x in a["initial_allocations"]) == int(a["initial_pool"])
        self.check(exact_authors=False)
        if int(self.c.get_external_author("github:777")["unclaimed_points"]) > 0:
            claim_and_settle(self.c, self.vm, self.bob, self.charlie, ext)
            self.sync_time()
            self.check(exact_authors=False)
        return True


@pytest.mark.parametrize("seed", SEEDS)
def test_random_rotation_grace_prior_art_sequences_keep_every_invariant(direct_vm, direct_deploy, direct_alice, direct_bob, direct_owner, direct_charlie, seed):
    sim = Sim(direct_vm, direct_deploy, direct_alice, direct_bob, direct_owner, direct_charlie, seed)
    sim.check()
    for _ in range(STEPS):
        sim.step()
    # Settle every claim still in flight, then run the attribution-correction and author-claim epilogue.
    sim.drain()
    sim.check()
    sim.epilogue()
    TOTALS.append((seed, sim.steps, dict(sim.counts)))


TOTALS = []


def test_report_coverage_of_the_random_sequences():
    """Every action class and the interesting outcomes were actually reached across the seeds (guards against a vacuous fuzzer)."""
    if not TOTALS:
        pytest.skip("run together with the seeded sequences")
    agg = {}
    for _, _, counts in TOTALS:
        for k, v in counts.items():
            agg[k] = agg.get(k, 0) + v
    print("steps", sum(t[1] for t in TOTALS), "sequences", len(TOTALS), agg)
    for k in ["rotate", "rotate_invalid", "end_grace", "register_rejected", "grace_accepts", "stale_rejections", "merge_milestone", "merge_prior_art", "retire", "reenrol", "reenrol_same_call", "reenrol_merge"]:
        assert agg[k] > 0, (k, agg)


# ------------------------------------------------------------------ hand-picked rounding edges


@pytest.mark.parametrize("bonus,bps,reserve_bps", [
    (100, 0, 0), (100, 1, 8000), (100, 99, 8000), (100, 100, 1), (101, 9000, 8000), (103, 9000, 3333), (999, 9000, 7999),
    (10000, 9000, 8000), (10000, 1, 0), (1001, 8999, 4000), (100, 9000, 8000), (3333, 3333, 3333 % 8000),
])
def test_holdback_rounding_never_exceeds_ninety_percent_or_goes_negative(direct_vm, direct_deploy, direct_alice, direct_bob, direct_owner, direct_charlie, bonus, bps, reserve_bps):
    sim = Sim(direct_vm, direct_deploy, direct_alice, direct_bob, direct_owner, direct_charlie, 1000 + bonus + bps, initial_milestones=0)
    ms = {"id": "edge", "title": "Rounding edge milestone", "statement_hash": digest(f"edge:{bonus}:{bps}:{reserve_bps}"), "bonus_points": bonus,
          "reserve_bps": reserve_bps, "prior_art": {"external_result": sim.ext_ids[0], "holdback_bps": bps}}
    upgrader(direct_vm)
    sim.c.rotate_policy(phash("edge"), json.dumps({"milestones": [ms]}), 0)
    sim.policy = phash("edge")
    sim.ms.append({**ms, "claimed_by": None, "retired": False})
    sim.ever.append(sim.policy)
    sim.n += 1
    key = f"edge-claim-{sim.n}"
    from test_open_research import evidence
    data = evidence(direct_vm, direct_owner, key, policy=sim.policy, github_author_id=sim.next_author(), statement_hash=ms["statement_hash"])
    direct_vm.sender = direct_alice
    sim.c.register(json.dumps(data))
    sim.records[key] = {"data": data, "policy": sim.policy, "stmt": ms["statement_hash"], "state": "registered", "author": data["github_author_id"],
                        "wallet": direct_owner, "src": None}
    sim.judge()
    sim.merge()
    sim.check()
    merged = sim.merged_results[key]
    hold = bonus * bps // 10000
    assert hold <= bonus * 9 // 10 and int(merged.get("prior_art_paid", "0")) == hold
    assert int(merged["initial_paid"]) >= 0 and int(merged["impact_reserve"]) >= 0


# ------------------------------------------------------------------ differential: untouched paths vs the deployed code


class Plain:
    """Operations that exist on both the deployed code and the new code; no rotation, no prior art, no grace."""

    def __init__(self, vm, c, alice, bob, wallets, seed, hashes):
        self.vm, self.c, self.alice, self.bob, self.wallets = vm, c, alice, bob, wallets
        self.rng = random.Random(seed)
        self.n = 0
        self.now = T0
        self.flight = []
        self.ratchet_value = 38400
        self.hashes = hashes
        self.trace = []

    def log(self, label, value):
        self.trace.append((label, value))

    def views(self):
        c = self.c
        keys = [store(c).order[i] for i in range(len(store(c).order))]
        return {"records": {k: c.get(k) for k in keys}, "points": [c.get_points(address(w)) for w in self.wallets],
                "federation": c.get_federation_state(), "milestones": c.get_milestones(), "ratchets": c.list_ratchets(),
                "ratchet": c.get_ratchet(KECCAK["id"]), "count": c.count_contributions(), "config": c.get_config()}

    def op(self):
        from test_open_research import evidence
        rng, vm, c = self.rng, self.vm, self.c
        kind = rng.choices(["register", "judge", "merge", "advance", "bad_policy", "ratchet"], [24, 20, 22, 12, 6, 10])[0]
        self.n += 1
        if kind == "advance":
            self.now += rng.choice([1, 30, 3600, DAY, 5 * DAY])
            at(vm, self.now)
            self.log("advance", self.now)
        elif kind == "bad_policy":
            data = evidence(vm, self.wallets[0], f"bad-{self.n}", policy=rng.choice([phash("x"), "zz", "B" * 64]), github_author_id=5000 + self.n)
            vm.sender = self.alice
            self.log("bad_policy", attempt(lambda: c.register(json.dumps(data))))
        elif kind in ("register", "ratchet") and not self.flight:
            key = f"d-{self.n}"
            extra = {"github_author_id": 2000 + self.n}
            if kind == "ratchet":
                self.ratchet_value -= 100
                data = submit6_ratchet(vm, c, self.alice, rng.choice(self.wallets), key, self.ratchet_value, **extra)
            else:
                if self.hashes and rng.random() < 0.6:
                    extra["statement_hash"] = self.hashes.pop(0)
                data = evidence(vm, rng.choice(self.wallets), key, **extra)
                vm.sender = self.alice
                self.log("register", attempt(lambda: c.register(json.dumps(data))))
            self.flight.append({"data": data, "state": "registered"})
        elif kind == "judge" and any(f["state"] == "registered" for f in self.flight):
            f = next(f for f in self.flight if f["state"] == "registered")
            scores = rng.choice(SCORES)
            self.log("judge", attempt(lambda: judge6(c, vm, self.bob, f["data"], scores=scores)))
            f["state"] = "judged"
        elif kind == "merge" and any(f["state"] == "judged" for f in self.flight):
            f = next(f for f in self.flight if f["state"] == "judged")
            deadline = c.get(f["data"]["id"])["deadline"]
            if self.now <= deadline:
                self.now = deadline + 1
                at(vm, self.now)
            self.log("merge", attempt(lambda: merge6(c, vm, self.bob, f["data"])))
            self.flight.remove(f)
        self.log("views", self.views())


def submit6_ratchet(vm, c, verifier, wallet, key, value, **changes):
    return submit6(c, vm, verifier, wallet, key, value=value, ratchet=KECCAK, **changes)


def run_plain(vm, deploy, alice, bob, wallets, seed, *, source_path, upgrade_at=None):
    hashes = [digest(f"plain-ms:{seed}:{i}") for i in range(3)]
    ms = [{"id": f"plain-{i}", "title": f"Plain milestone number {i}", "statement_hash": h, "bonus_points": b, "reserve_bps": r}
          for i, (h, b, r) in enumerate(zip(hashes, [500, 101, 9999], [0, 4000, 8000]))]
    setup = config6(alice, bob, milestones=ms, initial_code_hash=DEPLOYED_HASH)
    c = fresh(vm, deploy, source_path, setup)
    at(vm, T0)
    sim = Plain(vm, c, alice, bob, wallets, seed, list(hashes))
    for i in range(36):
        if upgrade_at is not None and i == upgrade_at:
            upgrader(vm)
            c.upgrade_code(Path(V6).read_bytes(), V6_CODE_HASH)
            sim.c = load_in_place(vm, V6)
        sim.op()
    return sim.trace


@pytest.mark.parametrize("seed", range(8))
def test_untouched_paths_are_identical_on_deployed_code_and_after_in_place_upgrade(direct_vm, direct_deploy, direct_alice, direct_bob, direct_owner, direct_charlie, seed):
    assert sha256(Path(DEPLOYED).read_bytes()).hexdigest() == DEPLOYED_HASH
    wallets = [direct_owner, direct_charlie]
    old = run_plain(direct_vm, direct_deploy, direct_alice, direct_bob, wallets, seed, source_path=DEPLOYED)
    upgraded = run_plain(direct_vm, direct_deploy, direct_alice, direct_bob, wallets, seed, source_path=DEPLOYED, upgrade_at=12 + seed)
    assert len(old) == len(upgraded) and len(old) > 36
    for step, (a, b) in enumerate(zip(old, upgraded)):
        assert a == b, f"step {step} ({a[0]}) diverges after upgrading to the new code"
    assert any(label == "merge" and res[0] for label, res in old if label == "merge")


@pytest.mark.parametrize("seed", range(4))
def test_untouched_paths_are_identical_on_a_fresh_deploy_of_the_new_code(direct_vm, direct_deploy, direct_alice, direct_bob, direct_owner, direct_charlie, seed):
    """Fresh deploy of each code base (different contract addresses): compare outcomes and balances, not address-bound digests."""
    wallets = [direct_owner, direct_charlie]
    old = run_plain(direct_vm, direct_deploy, direct_alice, direct_bob, wallets, seed, source_path=DEPLOYED)
    new = run_plain(direct_vm, direct_deploy, direct_alice, direct_bob, wallets, seed, source_path=V6)

    def essence(trace):
        out = []
        for label, value in trace:
            if label == "views":
                out.append((label, value["points"], value["federation"], value["milestones"], value["ratchets"], value["ratchet"], value["count"],
                            {k: {f: v for f, v in r.items() if f in ("status", "award_budget", "initial_paid", "impact_reserve", "credited_points",
                                                                   "milestone_id", "milestone_bonus")} for k, r in value["records"].items()}))
            else:
                out.append((label, value if label == "advance" else (value[0], None if value[0] else value[1])))
        return out
    a, b = essence(old), essence(new)
    assert len(a) == len(b)
    for step, (x, y) in enumerate(zip(a, b)):
        assert x == y, f"step {step} ({x[0]}) differs between deployed and new code"
