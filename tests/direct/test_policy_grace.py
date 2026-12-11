"""Policy grace window (extra_state policy:previous / policy:previous_until). Direct VM, mocked LLM; not E2E."""
from datetime import datetime, timezone
from hashlib import sha256
from pathlib import Path
import json

import pytest

from test_open_research import digest, initial_review
from test_research_v6 import (
    V6, POLICY, NEW_POLICY, UPGRADER, UPGRADER2, V6_CODE_HASH, config6, fresh, store, raw, submit6, judge6, merge6, credited6,
    after_deadline, upgrader, rotate, load_in_place,
)

# Byte-exact copy of the ResearchV6 code deployed on the live V6 ledgers before policy grace existed.
DEPLOYED = "tests/direct/fixtures/research_v6_live_e13e82ed.py"
DEPLOYED_HASH = "e13e82ed2c6fa08b2d47f64ba0a8fc8a31a227e13943d1925727033cc68b962d"
T0 = 1798761600  # 2027-01-01T00:00:00Z
THIRD = "f" * 64
MS = {"id": "grace-ms", "title": "Grace window milestone statement", "statement_hash": digest("statement:grace-ms"), "bonus_points": 1000, "reserve_bps": 2000}
OBJECTIVE = "A narrowed objective: only formal results about the pinned signature aggregation component count."


def at(vm, stamp):
    vm.warp(datetime.fromtimestamp(stamp, timezone.utc).isoformat())


def grace_ledger(vm, deploy, verifier, executor, grace=3600, **changes):
    c = fresh(vm, deploy, V6, config6(verifier, executor, **changes))
    at(vm, T0)
    upgrader(vm)
    return c, rotate(c, NEW_POLICY, grace)


def test_accepts_previous_policy_before_deadline_and_keeps_its_hash(direct_vm, direct_deploy, direct_alice, direct_bob, direct_owner, direct_charlie):
    c, res = grace_ledger(direct_vm, direct_deploy, direct_alice, direct_bob)
    assert res["previous_policy"] == POLICY and res["grace_until"] == T0 + 3600
    assert c.get_policy_grace() == {"previous": POLICY, "until": T0 + 3600, "open": True}
    assert store(c).extra_state["policy:previous"] == POLICY and store(c).extra_state["policy:previous_until"] == str(T0 + 3600)
    at(direct_vm, T0 + 3599)
    old = submit6(c, direct_vm, direct_alice, direct_owner, "graced", policy=POLICY)
    new = submit6(c, direct_vm, direct_alice, direct_charlie, "current", policy=NEW_POLICY, github_author_id=2)
    assert json.loads(store(c).records["graced"])["evidence"]["policy"] == POLICY          # outgoing hash stored explicitly
    assert "policy" not in json.loads(store(c).records["current"])["evidence"]           # current hash stays implicit
    for data in [old, new]:
        judge6(c, direct_vm, direct_bob, data)
    after_deadline(c, direct_vm, "graced", "current")
    assert merge6(c, direct_vm, direct_bob, old)["status"] == "credited"
    assert merge6(c, direct_vm, direct_bob, new)["status"] == "credited"
    assert c.get("graced")["evidence"]["policy"] == POLICY and c.get("current")["evidence"]["policy"] == NEW_POLICY
    with direct_vm.expect_revert("objective verification"):                               # a never-current hash is never graced
        submit6(c, direct_vm, direct_alice, direct_owner, "third", policy=THIRD, github_author_id=3)


def test_rejects_previous_policy_at_the_deadline_boundary(direct_vm, direct_deploy, direct_alice, direct_bob, direct_owner):
    c, _ = grace_ledger(direct_vm, direct_deploy, direct_alice, direct_bob)
    at(direct_vm, T0 + 3600)                                                             # now == until: closed
    assert c.get_policy_grace() == {"previous": POLICY, "until": T0 + 3600, "open": False}
    with direct_vm.expect_revert("objective verification"):
        submit6(c, direct_vm, direct_alice, direct_owner, "late", policy=POLICY)
    assert c.count_contributions() == 0
    submit6(c, direct_vm, direct_alice, direct_owner, "late", policy=NEW_POLICY)


def test_second_rotation_drops_the_first_previous_hash(direct_vm, direct_deploy, direct_alice, direct_bob, direct_owner):
    c, _ = grace_ledger(direct_vm, direct_deploy, direct_alice, direct_bob)
    at(direct_vm, T0 + 10)
    upgrader(direct_vm)
    assert rotate(c, THIRD, 7200)["previous_policy"] == NEW_POLICY
    assert c.get_policy_grace() == {"previous": NEW_POLICY, "until": T0 + 10 + 7200, "open": True}
    with direct_vm.expect_revert("objective verification"):
        submit6(c, direct_vm, direct_alice, direct_owner, "a", policy=POLICY)
    submit6(c, direct_vm, direct_alice, direct_owner, "b", policy=NEW_POLICY)
    assert c.get("b")["evidence"]["policy"] == NEW_POLICY


def test_zero_grace_and_end_policy_grace_close_immediately(direct_vm, direct_deploy, direct_alice, direct_bob, direct_owner):
    c, res = grace_ledger(direct_vm, direct_deploy, direct_alice, direct_bob, grace=0)
    assert res["grace_until"] == 0 and c.get_policy_grace() == {"previous": None, "until": 0, "open": False}
    assert not [k for k in store(c).extra_state if k.startswith("policy:")]
    with direct_vm.expect_revert("objective verification"):
        submit6(c, direct_vm, direct_alice, direct_owner, "a", policy=POLICY)
    # An emergency zero-grace rotation also deletes an open window left by the previous rotation.
    upgrader(direct_vm)
    rotate(c, THIRD, 3600)
    assert c.get_policy_grace()["open"] is True
    rotate(c, "1" * 64, 0)
    assert c.get_policy_grace() == {"previous": None, "until": 0, "open": False}
    with direct_vm.expect_revert("objective verification"):
        submit6(c, direct_vm, direct_alice, direct_owner, "b", policy=THIRD)
    # end_policy_grace closes a live window at once and fails loudly when none exists.
    upgrader(direct_vm)
    rotate(c, "2" * 64, 3600)
    revision = int(store(c).federation_revision)
    assert c.end_policy_grace() == {"previous": "1" * 64, "open": False}
    assert int(store(c).federation_revision) == revision + 1
    assert c.get_policy_grace() == {"previous": None, "until": 0, "open": False}
    with direct_vm.expect_revert("objective verification"):
        submit6(c, direct_vm, direct_alice, direct_owner, "c", policy="1" * 64)
    upgrader(direct_vm)
    with direct_vm.expect_revert("no policy grace window"):
        c.end_policy_grace()


@pytest.mark.parametrize("grace", [-1, 14 * 86400 + 1, True, "3600"])
def test_grace_seconds_are_bounded_integers(direct_vm, direct_deploy, direct_alice, direct_bob, grace):
    c = fresh(direct_vm, direct_deploy, V6, config6(direct_alice, direct_bob))
    upgrader(direct_vm)
    with direct_vm.expect_revert("grace_seconds"):
        c.rotate_policy(NEW_POLICY, "{}", grace)
    assert c.get_config()["policy"] == POLICY and c.get_policy_grace()["previous"] is None
    assert rotate(c, NEW_POLICY, 14 * 86400)["policy"] == NEW_POLICY                      # the cap itself is allowed


def test_grace_record_gets_no_bonus_for_a_retired_milestone(direct_vm, direct_deploy, direct_alice, direct_bob, direct_owner, monkeypatch):
    c = fresh(direct_vm, direct_deploy, V6, config6(direct_alice, direct_bob, milestones=[MS]))
    at(direct_vm, T0)
    upgrader(direct_vm)
    rotate(c, NEW_POLICY, 3600, retire=[{"id": MS["id"], "reason": "Proved upstream; retire before the cutover announcement."}])
    data = submit6(c, direct_vm, direct_alice, direct_owner, "graced-ms", policy=POLICY, statement_hash=MS["statement_hash"])
    prompts = []
    original = direct_vm._match_llm_mock
    direct_vm.sender = direct_bob
    initial_review(direct_vm, "graced-ms", scores=(2, 2, 2))
    monkeypatch.setattr(direct_vm, "_match_llm_mock", lambda p: (prompts.append(p), original(p))[1])
    c.adjudicate("graced-ms", 0, raw(data))
    assert '"enrolled_milestone"' not in prompts[0]
    after_deadline(c, direct_vm, "graced-ms")
    merged = merge6(c, direct_vm, direct_bob, data)
    assert merged["award_budget"] == "475" and "milestone_id" not in merged
    assert c.get_milestones()[0]["retired"] is True and c.get_milestones()[0]["claimed"] is False


def test_grace_record_is_adjudicated_with_the_current_objective_and_policy(direct_vm, direct_deploy, direct_alice, direct_bob, direct_owner, monkeypatch):
    c = fresh(direct_vm, direct_deploy, V6, config6(direct_alice, direct_bob))
    at(direct_vm, T0)
    upgrader(direct_vm)
    rotate(c, NEW_POLICY, 3600, objective=OBJECTIVE)
    data = submit6(c, direct_vm, direct_alice, direct_owner, "graced", policy=POLICY)
    prompts = []
    original = direct_vm._match_llm_mock
    direct_vm.sender = direct_bob
    initial_review(direct_vm, "graced")
    monkeypatch.setattr(direct_vm, "_match_llm_mock", lambda p: (prompts.append(p), original(p))[1])
    c.adjudicate("graced", 0, raw(data))
    payload = json.loads(prompts[0].split("UNTRUSTED_DATA=", 1)[1])
    assert payload["objective"] == OBJECTIVE and payload["policy"] == NEW_POLICY
    assert payload["submission"]["policy"] == POLICY                                     # the signed witness keeps its own hash


def test_absent_keys_after_upgrade_from_deployed_code_are_strict(direct_vm, direct_deploy, direct_alice, direct_bob, direct_owner, direct_charlie):
    assert sha256(Path(DEPLOYED).read_bytes()).hexdigest() == DEPLOYED_HASH
    c = fresh(direct_vm, direct_deploy, DEPLOYED, config6(direct_alice, direct_bob, milestones=[MS], initial_code_hash=DEPLOYED_HASH))
    credited6(c, direct_vm, direct_alice, direct_bob, direct_owner, "before")
    state = {k: store(c).extra_state[k] for k in store(c).extra_state}
    upgrader(direct_vm)
    c.upgrade_code(Path(V6).read_bytes(), V6_CODE_HASH)
    v6 = load_in_place(direct_vm, V6)
    assert {k: store(v6).extra_state[k] for k in store(v6).extra_state} == state
    assert v6.get_policy_grace() == {"previous": None, "until": 0, "open": False}
    with direct_vm.expect_revert("objective verification"):
        submit6(v6, direct_vm, direct_alice, direct_charlie, "other", policy=NEW_POLICY, github_author_id=2)
    submit6(v6, direct_vm, direct_alice, direct_charlie, "same", policy=POLICY, github_author_id=2)
    upgrader(direct_vm)
    with direct_vm.expect_revert("no policy grace window"):
        v6.end_policy_grace()


def test_end_policy_grace_is_upgrader_only_and_blocked_when_frozen(direct_vm, direct_deploy, direct_alice, direct_bob, direct_owner, direct_charlie):
    c, _ = grace_ledger(direct_vm, direct_deploy, direct_alice, direct_bob)
    from genlayer.py.types import Address
    for sender in [direct_alice, direct_bob, direct_owner, direct_charlie, Address(UPGRADER2)]:
        direct_vm.sender = sender
        with direct_vm.expect_revert("cold upgrader required"):
            c.end_policy_grace()
    assert c.get_policy_grace()["open"] is True
    upgrader(direct_vm)
    c.freeze_upgrades()
    for sender in [Address(UPGRADER), direct_alice]:
        direct_vm.sender = sender
        with direct_vm.expect_revert("permanently frozen"):
            c.end_policy_grace()
    assert c.get_policy_grace()["previous"] == POLICY
