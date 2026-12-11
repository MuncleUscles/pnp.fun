"""Boundary tests for policy rotation, grace and prior-art; each pins a mutation-testing survivor
(see vault/agents/2026-12-10-pnp-rotation-mutation-testing.md). Direct VM; not E2E."""
import json

import pytest

from test_open_research import digest
from test_federation import source
from test_prior_art import BASE, OTHER, judged, pa_ledger, with_art
from test_research_v6 import POLICY, NEW_POLICY, V6, WAVE41, config6, fresh, submit6, upgrader, rotate

OBJECTIVE = "Resolve P versus NP; formal separations of restricted circuit classes are now the focus."
REASON20 = "r" * 20


def ms(i, **kw):
    return {"id": f"mk-{i:03d}", "title": f"Milestone {i} statement for boundary", "statement_hash": digest(f"mk-{i}"), "bonus_points": 100, "reserve_bps": 0, **kw}


@pytest.fixture
def led(direct_vm, direct_deploy, direct_alice, direct_bob):
    c = fresh(direct_vm, direct_deploy, V6, config6(direct_alice, direct_bob, milestones=[ms(0)]))
    upgrader(direct_vm)
    return c


# P20 / P21: limit is existing + new <= 64, exactly.
def test_milestone_limit_is_exactly_64(led, direct_vm):
    rotate(led, NEW_POLICY, 0, milestones=[ms(i) for i in range(1, 64)])          # 1 + 63 = 64 accepted
    assert len(led.get_milestones()) == 64
    with direct_vm.expect_revert("bounded milestone list"):
        rotate(led, "f" * 64, 0, milestones=[ms(99)])                                # 65th rejected


def test_milestone_limit_65_rejected_in_one_step(led, direct_vm):
    with direct_vm.expect_revert("bounded milestone list"):
        rotate(led, NEW_POLICY, 0, milestones=[ms(i) for i in range(1, 65)])        # 1 + 64 = 65


# P30 / P32: retirement reason is 20..2000 chars inclusive.
@pytest.mark.parametrize("reason,ok", [("r" * 19, False), ("r" * 20, True), ("r" * 2000, True), ("r" * 2001, False)])
def test_retire_reason_bounds(led, direct_vm, reason, ok):
    if ok:
        rotate(led, NEW_POLICY, 0, retire=[{"id": "mk-000", "reason": reason}])
        assert led.get_milestones()[0]["retired"] is True
    else:
        with direct_vm.expect_revert("bounded retirement reason"):
            rotate(led, NEW_POLICY, 0, retire=[{"id": "mk-000", "reason": reason}])


# P53 / P54: rotation JSON cap is 65536 bytes inclusive.
@pytest.mark.parametrize("size,ok", [(65536, True), (65537, False)])
def test_changes_json_cap_is_65536_bytes(led, direct_vm, size, ok):
    body = json.dumps({"objective": OBJECTIVE})
    payload = body[:-1] + " " * (size - len(body)) + "}"
    assert len(payload.encode()) == size
    if ok:
        led.rotate_policy(NEW_POLICY, payload, 0)
    else:
        with direct_vm.expect_revert("bounded JSON"):
            led.rotate_policy(NEW_POLICY, payload, 0)


# P56 / P57 / P58 / P60: objective is >= 30 stripped chars; type checked.
@pytest.mark.parametrize("objective,ok", [("o" * 29, False), ("o" * 30, True), ("   " + "o" * 27, False), ("o" * 30 + "   ", True)])
def test_objective_min_length_is_30_stripped(led, direct_vm, objective, ok):
    if ok:
        rotate(led, NEW_POLICY, 0, objective=objective)
    else:
        with direct_vm.expect_revert("bounded objective"):
            rotate(led, NEW_POLICY, 0, objective=objective)


def test_objective_must_be_a_string(led, direct_vm):
    with direct_vm.expect_revert("bounded objective string required"):
        rotate(led, NEW_POLICY, 0, objective=12345678901234567890123456789012345)


# P65: retirement items carry exactly id and reason.
def test_retire_item_rejects_extra_fields(led, direct_vm):
    with direct_vm.expect_revert("exact milestone retirement fields"):
        rotate(led, NEW_POLICY, 0, retire=[{"id": "mk-000", "reason": REASON20, "extra": 1}])


# P90: association defaults to "merged" in the jury's prior_art card when the registered source has none.
def test_jury_card_defaults_association_to_merged(direct_vm, direct_deploy, direct_alice, direct_bob, direct_owner, monkeypatch):
    c, ext = pa_ledger(direct_vm, direct_deploy, direct_alice, direct_bob)       # source() carries no association
    data = submit6(c, direct_vm, direct_alice, direct_owner, "open", policy=NEW_POLICY, statement_hash=BASE["statement_hash"])
    _, payload = judged(c, direct_vm, direct_bob, "open", data, monkeypatch)
    assert payload["enrolled_milestone"]["prior_art"]["association"] == "merged"


# P118 / P119 / P121: external evidence has exactly the 14 fields plus optional association.
def test_external_result_field_set_is_exact(direct_vm, direct_deploy, direct_alice, direct_bob):
    c = fresh(direct_vm, direct_deploy, V6, config6(direct_alice, direct_bob))
    direct_vm.sender = direct_alice
    with direct_vm.expect_revert("no wallet field"):
        c.register_external_result(json.dumps(source(wallet="0x" + "1" * 40)))
    missing = source()
    del missing["origin"]
    with direct_vm.expect_revert("no wallet field"):
        c.register_external_result(json.dumps(missing))
    for bad in ["x", "", None, 1, ["merged"]]:
        with direct_vm.expect_revert("association must be merged or open-pr-head"):
            c.register_external_result(json.dumps(source(association=bad, theorem="Component.other")))


# P39: with no grace window an empty policy string is a clean rejection, not a storage KeyError.
def test_empty_policy_is_rejected_with_the_policy_message(direct_vm, direct_deploy, direct_alice, direct_bob, direct_owner):
    c = fresh(direct_vm, direct_deploy, V6, config6(direct_alice, direct_bob))
    with direct_vm.expect_revert("objective verification rejected"):
        submit6(c, direct_vm, direct_alice, direct_owner, "empty", policy="")


# P12: a stored config carrying an out-of-range prior_art is rejected by split_config.
def test_split_config_revalidates_prior_art(direct_vm, direct_deploy, direct_alice, direct_bob):
    c, ext = pa_ledger(direct_vm, direct_deploy, direct_alice, direct_bob)
    upgrader(direct_vm)
    cfg = c.get_config()
    cfg["milestones"][0]["prior_art"]["holdback_bps"] = 9500
    with direct_vm.expect_revert("0..9000"):
        c.split_config(json.dumps(cfg))
