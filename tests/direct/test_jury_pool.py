"""JuryPool in the direct VM with finalized candidate replies at the SDK boundary."""
from hashlib import sha256
from pathlib import Path

import pytest

from test_open_research import address, digest


SOURCE = "contracts/jury_pool.py"
POOL = address(sha256(str(Path(SOURCE).resolve()).encode()).digest()[:20])
FIRST = "0x" + "a" * 40
SECOND = "0x" + "b" * 40
OUTSIDE = "0x" + "c" * 40
ZERO = "0x" + "0" * 40
CONTENT = ("statement_hash", "bundle_hash", "artifact_hash")


def candidate(ledger, key):
    return {"ledger": ledger, "pool": POOL, "key": key,
            **{field: digest(ledger + key + field) for field in ("digest", *CONTENT)}}


@pytest.fixture
def pool(direct_vm, direct_deploy, direct_bob):
    contract = direct_deploy(SOURCE, address(direct_bob), ["0x" + "A" * 40, SECOND], sdk_version="v0.2.16")
    direct_vm.sender = direct_bob
    finalized = {}

    def hook(_vm, request):
        from genlayer.py import calldata
        call = request["CallContract"]
        assert call["state"] == 1, "only LATEST_FINAL can back a reservation"
        assert call["calldata"]["method"] == "jury_candidate"
        key, = call["calldata"]["args"]
        ledger = str(call["address"]).lower()
        assert ledger in (FIRST, SECOND)
        return b"\x00" + calldata.encode(finalized[ledger, key])

    direct_vm._gl_call_hook = hook
    return contract, finalized


@pytest.mark.parametrize("executor,ledgers,error", [
    (ZERO, [FIRST], "nonzero address"),
    (POOL, [FIRST], "independent executor"),
    (FIRST, [FIRST], "distinct ledger"),
    (OUTSIDE, [], "one to 32"),
    (OUTSIDE, [FIRST] * 33, "one to 32"),
    (OUTSIDE, [ZERO], "nonzero address"),
    (OUTSIDE, ["0x1234"], "nonzero address"),
    (OUTSIDE, [POOL], "distinct ledger"),
    (OUTSIDE, [FIRST, "0x" + "A" * 40], "distinct ledger"),
])
def test_fixed_membership(direct_vm, direct_deploy, executor, ledgers, error):
    with direct_vm.expect_revert(error):
        direct_deploy(SOURCE, executor, ledgers, sdk_version="v0.2.16")


def test_only_executor_can_request_a_member_claim(pool, direct_vm, direct_alice, direct_bob):
    contract, finalized = pool
    assert contract.members() == [FIRST, SECOND]
    assert contract.get_executor() == address(direct_bob)
    with direct_vm.prank(direct_alice), direct_vm.expect_revert("consensus executor"):
        contract.reserve(FIRST, "result")
    with direct_vm.expect_revert("unknown jury ledger"):
        contract.reserve(OUTSIDE, "result")
    with direct_vm.expect_revert("invalid contribution id"):
        contract.reserve(FIRST, " ")
    assert contract.reservation(FIRST, "result") == {}
    finalized[FIRST, "result"] = candidate(FIRST, "result")
    assert contract.reserve("0x" + "A" * 40, "result") == finalized[FIRST, "result"]
    assert contract.reserve(FIRST, "result") == contract.reservation(FIRST, "result")


def test_reserve_pair_requires_two_distinct_claims_and_preserves_input_order(pool, direct_vm, direct_alice):
    contract, finalized = pool
    keys = ["two", "one"]
    for key in keys:
        finalized[FIRST, key] = candidate(FIRST, key)
    with direct_vm.prank(direct_alice), direct_vm.expect_revert("consensus executor"):
        contract.reserve_pair(FIRST, keys)
    for bad in ([], keys[:1], keys + ["three"], ["one", "one"]):
        with direct_vm.expect_revert("pair"):
            contract.reserve_pair(FIRST, bad)
    with direct_vm.expect_revert("unknown jury ledger"):
        contract.reserve_pair(OUTSIDE, keys)
    assert [contract.reservation(FIRST, key) for key in keys] == [{}, {}]
    reserved = contract.reserve_pair(FIRST, keys)
    assert reserved == [finalized[FIRST, key] for key in keys]
    assert contract.reserve_pair(FIRST, keys[::-1]) == reserved[::-1]
    assert [contract.reservation(FIRST, key) for key in keys] == reserved


def test_reserve_pair_checks_the_second_claim_against_other_ledgers(pool, direct_vm):
    contract, finalized = pool
    winner = finalized[SECOND, "prior"] = candidate(SECOND, "prior")
    contract.reserve(SECOND, "prior")
    finalized[FIRST, "one"] = candidate(FIRST, "one")
    finalized[FIRST, "two"] = {**candidate(FIRST, "two"), "artifact_hash": winner["artifact_hash"]}
    # Native batch rollback is outside the direct VM's guarantees.
    with direct_vm.expect_revert("exact content already reserved"):
        contract.reserve_pair(FIRST, ["one", "two"])


@pytest.mark.parametrize("ledger", [FIRST, SECOND])
@pytest.mark.parametrize("field", CONTENT)
def test_single_collision_blocks_claim_without_partially_locking_other_hashes(pool, direct_vm, ledger, field):
    contract, finalized = pool
    winner = finalized[FIRST, "one"] = candidate(FIRST, "one")
    contract.reserve(FIRST, "one")
    other = candidate(ledger, "two")
    finalized[ledger, "two"] = {**other, field: winner[field]}
    with direct_vm.expect_revert("exact content already reserved"):
        contract.reserve(ledger, "two")
    assert contract.reservation(ledger, "two") == {}
    assert contract.reservation(FIRST, "one") == winner
    finalized[ledger, "two"] = other
    assert contract.reserve(ledger, "two") == other


def test_distinct_work_can_use_same_local_id_across_ledgers(pool):
    contract, finalized = pool
    for ledger in (FIRST, SECOND):
        finalized[ledger, "same"] = candidate(ledger, "same")
        contract.reserve(ledger, "same")
    for ledger in (FIRST, SECOND):
        assert contract.reservation(ledger, "same") == finalized[ledger, "same"]


@pytest.mark.parametrize("field", ["digest", *CONTENT])
def test_retry_must_match_entire_finalized_claim(pool, direct_vm, field):
    contract, finalized = pool
    original = finalized[FIRST, "one"] = candidate(FIRST, "one")
    contract.reserve(FIRST, "one")
    finalized[FIRST, "one"] = {**original, field: digest("different")}
    with direct_vm.expect_revert("candidate changed"):
        contract.reserve(FIRST, "one")
    finalized[FIRST, "one"] = {}
    with direct_vm.expect_revert("complete jury candidate"):
        contract.reserve(FIRST, "one")
    assert contract.reservation(FIRST, "one") == original


@pytest.mark.parametrize("change,error", [
    (None, "complete jury candidate"),
    ({"unexpected": 1}, "complete jury candidate"),
    ({"key": "other"}, "identity mismatch"),
    ({"ledger": SECOND}, "identity mismatch"),
    ({"pool": OUTSIDE}, "identity mismatch"),
    ({"digest": False}, "invalid jury candidate hash"),
    ({"statement_hash": "A" * 64}, "invalid jury candidate hash"),
    ({"bundle_hash": "a" * 63}, "invalid jury candidate hash"),
    ({"artifact_hash": "g" * 64}, "invalid jury candidate hash"),
])
def test_missing_or_malformed_candidate_fails_closed(pool, direct_vm, change, error):
    contract, finalized = pool
    finalized[FIRST, "one"] = {} if change is None else {**candidate(FIRST, "one"), **change}
    with direct_vm.expect_revert(error):
        contract.reserve(FIRST, "one")
    assert contract.reservation(FIRST, "one") == {}
