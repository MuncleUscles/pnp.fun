"""rotate_policy: one validated policy rotation for objective, milestones, ratchets and retirements. Direct VM; not E2E."""
import json

import pytest

from test_open_research import digest
from test_research_v6 import (
    V6, POLICY, NEW_POLICY, UPGRADER, UPGRADER2, KECCAK, THROUGHPUT, WAVE41, config6, fresh, store, submit6, credited6,
    upgrader, rotate, rotated, v5_ledger, pages_for, chain_root, predecessor_hook,
)

M1 = {"id": "rot-m1", "title": "Rotation milestone one statement", "statement_hash": digest("statement:rot-m1"), "bonus_points": 1000, "reserve_bps": 2000}
M2 = {"id": "rot-m2", "title": "Rotation milestone two statement", "statement_hash": digest("statement:rot-m2"), "bonus_points": 2000, "reserve_bps": 4000}
M3 = {"id": "rot-m3", "title": "Rotation milestone three statement", "statement_hash": digest("statement:rot-m3"), "bonus_points": 500, "reserve_bps": 0}
OBJECTIVE = "Resolve P versus NP; formal separations of restricted circuit classes are now the focus."
REASON = "Proved upstream before enrolment; retire to avoid paying a discovery-sized bonus."
THIRD = "f" * 64


def snapshot(c):
    s = store(c)
    return {"config": c.get_config(), "ratchets": c.list_ratchets(), "milestones": c.get_milestones(), "grace": c.get_policy_grace(),
            "records": {s.order[i]: s.records[s.order[i]] for i in range(len(s.order))},
            "extra": {k: s.extra_state[k] for k in s.extra_state}, "revision": int(s.federation_revision), "policy": s.policy}


@pytest.fixture
def ledger(direct_vm, direct_deploy, direct_alice, direct_bob, direct_owner):
    c = fresh(direct_vm, direct_deploy, V6, config6(direct_alice, direct_bob, milestones=[M1, M3]))
    credited6(c, direct_vm, direct_alice, direct_bob, direct_owner, "claimed-m3", statement_hash=M3["statement_hash"])
    upgrader(direct_vm)
    return c


def test_applies_objective_milestones_ratchets_and_retirements_atomically(ledger, direct_vm):
    c = ledger
    before = snapshot(c)
    res = rotate(c, NEW_POLICY, 0, objective=OBJECTIVE, milestones=[M2], ratchets=WAVE41[:1], retire=[{"id": M1["id"], "reason": REASON}])
    assert res == rotated(NEW_POLICY, milestone_count="3", ratchet_count="3")
    after = snapshot(c)
    assert after["revision"] == before["revision"] + 1 and after["policy"] == NEW_POLICY
    cfg = after["config"]
    assert cfg["policy"] == NEW_POLICY and cfg["objective"] == OBJECTIVE
    assert cfg["ratchets"] == [KECCAK, THROUGHPUT] + WAVE41[:1]
    assert c.get_ratchet(WAVE41[0]["id"]) == {**WAVE41[0], "best_metric": WAVE41[0]["baseline_value"], "best_record": None, "improvements_count": 0}
    assert [m["id"] for m in after["milestones"]] == ["rot-m1", "rot-m3", "rot-m2"]
    assert after["milestones"][0]["retired"] is True and after["milestones"][0]["retired_reason"] == REASON
    assert after["milestones"][1]["claimed_by"] == "claimed-m3" and after["milestones"][2]["claimed"] is False
    assert {k: v for k, v in cfg.items() if k not in ["policy", "objective", "ratchets", "milestones"]} == \
        {k: v for k, v in before["config"].items() if k not in ["policy", "objective", "ratchets", "milestones"]}
    assert c.get("claimed-m3")["evidence"]["policy"] == POLICY


def test_retire_only_and_objective_only_rotations(ledger):
    c = ledger
    rotate(c, NEW_POLICY, 0, retire=[{"id": M1["id"], "reason": REASON}])
    assert c.get_milestones()[0]["retired"] is True and c.get_config()["policy"] == NEW_POLICY
    rotate(c, THIRD, 0, objective=OBJECTIVE)
    assert c.get_config()["objective"] == OBJECTIVE and len(c.get_milestones()) == 2


@pytest.mark.parametrize("changes,error", [
    ({"ratchets": [{**WAVE41[0], "extra": 1}]}, "exact ratchet fields"),
    ({"ratchets": [KECCAK]}, "already enrolled"),
    ({"ratchets": []}, "at least one new ratchet"),
    ({"milestones": [{**M2, "statement_hash": M3["statement_hash"]}]}, "already enrolled"),   # live (claimed) hash; M1's hash is free because this call retires M1
    ({"milestones": [M2, {**M2, "id": "rot-m2b"}]}, "unique milestone statement hash"),
    ({"milestones": []}, "at least one new milestone"),
    ({"milestones": [{**M2, "statement_hash": "c" * 64}]}, "already reserved credited or historical"),
    ({"retire": [{"id": M3["id"], "reason": REASON}]}, "milestone already claimed"),
    ({"retire": [{"id": "rot-nope", "reason": REASON}]}, "unknown milestone"),
    ({"retire": [{"id": M1["id"], "reason": REASON}, {"id": M1["id"], "reason": REASON}]}, "milestone already retired"),
    ({"retire": [{"id": M1["id"], "reason": "short"}]}, "bounded retirement reason"),
    ({"retire": [{"id": M1["id"]}]}, "exact milestone retirement fields"),
    ({"retire": []}, "bounded milestone retirement list"),
    ({"retire": {"id": M1["id"], "reason": REASON}}, "bounded milestone retirement list"),
    ({"retire": [{"id": M2["id"], "reason": REASON}], "milestones": [M2]}, "unknown milestone"),
    ({"objective": "too short objective"}, "bounded objective"),
    ({"objective": "x" * 2001}, "bounded objective"),
    ({"objective": "Resolve P versus NP; useful work toward either outcome is welcome."}, "objective unchanged"),
    ({"grace_seconds_typo": 1}, "changes keys"),
])
def test_any_invalid_part_changes_nothing(ledger, direct_vm, changes, error):
    c = ledger
    valid = {"objective": OBJECTIVE, "milestones": [M2], "ratchets": WAVE41[:1], "retire": [{"id": M1["id"], "reason": REASON}]}
    before = snapshot(c)
    with direct_vm.expect_revert(error):
        rotate(c, NEW_POLICY, 3600, **{**valid, **changes})
    assert snapshot(c) == before


@pytest.mark.parametrize("payload,error", [
    ("[]", "JSON object required"), ('{"ratchets": [NaN]}', "invalid JSON constant"), ('{"objective": "a", "objective": "b"}', "duplicate JSON key"),
    ("{" + " " * 65536 + "}", "bounded JSON"), (7, "bounded JSON"),
])
def test_changes_json_is_a_strict_bounded_object(ledger, direct_vm, payload, error):
    before = snapshot(ledger)
    with direct_vm.expect_revert(error):
        ledger.rotate_policy(NEW_POLICY, payload, 0)
    assert snapshot(ledger) == before


def test_empty_changes_is_a_pure_rotation_same_hash_rejected_upgrader_only_and_frozen(ledger, direct_vm, direct_alice, direct_bob, direct_owner, direct_charlie):
    c = ledger
    from genlayer.py.types import Address
    before = snapshot(c)
    for policy in [POLICY, "E" * 64, "ab", 7]:
        with direct_vm.expect_revert("distinct from the current policy"):
            c.rotate_policy(policy, "{}", 0)
    for sender in [direct_alice, direct_bob, direct_owner, direct_charlie, Address(UPGRADER2)]:
        direct_vm.sender = sender
        with direct_vm.expect_revert("cold upgrader required"):
            c.rotate_policy(NEW_POLICY, "{}", 0)
    assert snapshot(c) == before
    upgrader(direct_vm)
    assert c.rotate_policy(NEW_POLICY, "{}", 0) == rotated(NEW_POLICY, milestone_count="2", ratchet_count="2")
    after = snapshot(c)
    assert after["config"] == {**before["config"], "policy": NEW_POLICY}
    assert after["milestones"] == before["milestones"] and after["ratchets"] == before["ratchets"]
    c.freeze_upgrades()
    for sender in [Address(UPGRADER), direct_alice]:
        direct_vm.sender = sender
        with direct_vm.expect_revert("permanently frozen"):
            c.rotate_policy(THIRD, "{}", 0)
    assert c.get_config()["policy"] == NEW_POLICY


def test_stamps_existing_records_once(ledger, direct_vm, direct_alice, direct_bob, direct_charlie):
    c = ledger
    s = store(c)
    assert "policy" not in json.loads(s.records["claimed-m3"])["evidence"]
    rotate(c, NEW_POLICY, 0)
    first = s.records["claimed-m3"]
    assert json.loads(first)["evidence"]["policy"] == POLICY
    submit6(c, direct_vm, direct_alice, direct_charlie, "under-new", policy=NEW_POLICY, github_author_id=2)
    assert "policy" not in json.loads(s.records["under-new"])["evidence"]
    upgrader(direct_vm)
    rotate(c, THIRD, 0)
    assert s.records["claimed-m3"] == first                                               # not re-stamped
    assert json.loads(s.records["under-new"])["evidence"]["policy"] == NEW_POLICY
    assert [c.get(k)["evidence"]["policy"] for k in ["claimed-m3", "under-new"]] == [POLICY, NEW_POLICY]


def test_rotation_blocked_until_paged_migration_completes(v5_ledger, direct_vm, direct_deploy, direct_alice, direct_bob):
    pages = pages_for(v5_ledger)
    setup = config6(direct_alice, direct_bob, paged_predecessor={"chain_id": 61999, "address": v5_ledger["address"], "count": v5_ledger["count"],
                                                                "pages": len(pages), "root": chain_root(v5_ledger, pages)})
    migrating = fresh(direct_vm, direct_deploy, V6, setup, hook=predecessor_hook(v5_ledger, {"calls": []}))
    upgrader(direct_vm)
    with direct_vm.expect_revert("read-only"):
        migrating.rotate_policy(NEW_POLICY, "{}", 0)


def test_rotation_preserves_a_large_split_config_under_the_write_hazard(direct_vm, direct_deploy, direct_alice, direct_bob):
    c = fresh(direct_vm, direct_deploy, V6, config6(direct_alice, direct_bob))
    milestones = [{"id": f"big-{i}", "title": f"Milestone {i} with a long upstream theorem title for byte budget checks",
                   "statement_hash": digest(f"big-{i}"), "bonus_points": 1000, "reserve_bps": 4000} for i in range(40)]
    upgrader(direct_vm)
    rotate(c, NEW_POLICY, 3600, milestones=milestones, ratchets=[{**WAVE41[0], "id": "w%d" % i} for i in range(30)], objective=OBJECTIVE)
    assert len(c.get_milestones()) == 40 and len(c.list_ratchets()) == 32
    assert max(len(store(c).extra_state[k]) for k in store(c).extra_state) < 2500
