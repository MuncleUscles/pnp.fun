"""Milestone prior art: holdback of the bonus to a registered upstream author. Direct VM, mocked LLM/web; not E2E."""
from datetime import datetime, timezone
from hashlib import sha256
from pathlib import Path
import json

import pytest

from test_open_research import address, digest, initial_review
from test_federation import source, provenance, hashed, conserved, claim_and_settle
from test_research_v6 import (
    V6, POLICY, NEW_POLICY, V6_CODE_HASH, WAVE41, config6, fresh, store, raw, submit6, judge6, merge6, after_deadline,
    upgrader, rotate, load_in_place,
)

DEPLOYED = "tests/direct/fixtures/research_v6_live_e13e82ed.py"
DEPLOYED_HASH = "e13e82ed2c6fa08b2d47f64ba0a8fc8a31a227e13943d1925727033cc68b962d"
T0 = 1798761600  # 2027-01-01T00:00:00Z
BASE = {"id": "summit", "title": "Signature aggregation summit theorem", "statement_hash": digest("statement:summit"), "bonus_points": 1000, "reserve_bps": 4000}
OTHER = {"id": "valley", "title": "Second milestone without prior art", "statement_hash": digest("statement:valley"), "bonus_points": 500, "reserve_bps": 0}
RULE = "When enrolled_milestone includes prior_art, the statement was already established by the cited upstream source"


def at(vm, stamp):
    vm.warp(datetime.fromtimestamp(stamp, timezone.utc).isoformat())


def with_art(ext, holdback, **changes):
    return {**BASE, **changes, "prior_art": {"external_result": ext, "holdback_bps": holdback}}


def pa_ledger(vm, deploy, verifier, executor, holdback=2500, src=None, **changes):
    c = fresh(vm, deploy, V6, config6(verifier, executor))
    vm.sender = verifier
    ext = c.register_external_result(json.dumps(src or source()))
    upgrader(vm)
    rotate(c, NEW_POLICY, 0, milestones=[with_art(ext, holdback, **changes)])
    return c, ext


def win(c, vm, verifier, executor, contributor, key="summit-proof", scores=(2, 2, 2), src=None, policy=NEW_POLICY, **changes):
    data = submit6(c, vm, verifier, contributor, key, policy=policy, statement_hash=BASE["statement_hash"],
                   provenance=provenance(src or source()), **changes)
    judge6(c, vm, executor, data, scores=scores)
    after_deadline(c, vm, key)
    return data, merge6(c, vm, executor, data)


def ledger_invariants(c, wallets, keys):
    conserved(c, wallets)
    state = c.get_federation_state()
    assert int(state["total_initial_points"]) + int(state["total_impact_points"]) == int(state["total_points"])
    for key in keys:
        r = c.get(key)
        assert int(r["award_budget"]) == int(r["initial_paid"]) + int(r["impact_reserve"]) + int(r.get("prior_art_paid", "0"))


@pytest.mark.parametrize("prior_art,error", [
    ({"external_result": "external-" + "0" * 32, "holdback_bps": 100}, "registered external result"),
    ({"external_result": 7, "holdback_bps": 100}, "registered external result"),
    ({"external_result": None, "holdback_bps": 100, "extra": 1}, "exact milestone prior_art fields"),
    ({"holdback_bps": 100}, "exact milestone prior_art fields"),
    ("external", "exact milestone prior_art fields"),
    ({"external_result": "EXT", "holdback_bps": 9001}, "0..9000"),
    ({"external_result": "EXT", "holdback_bps": -1}, "0..9000"),
    ({"external_result": "EXT", "holdback_bps": True}, "0..9000"),
    ({"external_result": "EXT", "holdback_bps": "100"}, "0..9000"),
])
def test_requires_a_registered_external_result_and_bounded_bps(direct_vm, direct_deploy, direct_alice, direct_bob, prior_art, error):
    c = fresh(direct_vm, direct_deploy, V6, config6(direct_alice, direct_bob))
    direct_vm.sender = direct_alice
    ext = c.register_external_result(json.dumps(source()))
    value = {k: (ext if v == "EXT" else v) for k, v in prior_art.items()} if isinstance(prior_art, dict) else prior_art
    upgrader(direct_vm)
    with direct_vm.expect_revert(error):
        rotate(c, NEW_POLICY, 0, milestones=[{**BASE, "prior_art": value}])
    assert c.get_milestones() == [] and c.get_config()["policy"] == POLICY
    with direct_vm.expect_revert(error if "fields" in error else "registered external result"):     # nothing is registered at construction
        fresh(direct_vm, direct_deploy, V6, config6(direct_alice, direct_bob, milestones=[{**BASE, "prior_art": value}]))
    for bps in [0, 9000]:                                                                 # inclusive bounds
        c = fresh(direct_vm, direct_deploy, V6, config6(direct_alice, direct_bob))
        direct_vm.sender = direct_alice
        ext = c.register_external_result(json.dumps(source()))
        upgrader(direct_vm)
        rotate(c, NEW_POLICY, 0, milestones=[with_art(ext, bps)])
        assert c.get_milestones()[0]["prior_art"] == {"external_result": ext, "holdback_bps": bps}


def test_prior_art_survives_split_config_and_later_rotations(direct_vm, direct_deploy, direct_alice, direct_bob, direct_owner):
    c, ext = pa_ledger(direct_vm, direct_deploy, direct_alice, direct_bob)
    expected = with_art(ext, 2500)
    assert c.get_config()["milestones"] == [expected]
    upgrader(direct_vm)
    assert c.split_config(json.dumps(c.get_config()))["milestone_count"] == "1"
    rotate(c, "f" * 64, 0, ratchets=WAVE41[:1])
    rotate(c, "1" * 64, 0, milestones=[expected, OTHER])                                  # full-prefix mode keeps prior_art
    assert c.get_config()["milestones"] == [expected, OTHER]
    with direct_vm.expect_revert("already enrolled"):                                    # a prefix without prior_art is not the same milestone
        rotate(c, "2" * 64, 0, milestones=[BASE, OTHER, {**OTHER, "id": "new-one", "statement_hash": digest("new-one")}])
    _, merged = win(c, direct_vm, direct_alice, direct_bob, direct_owner, policy="1" * 64)
    assert merged["prior_art_paid"] == "250"


def test_merge_pays_holdback_to_unclaimed_escrow_and_conserves(direct_vm, direct_deploy, direct_alice, direct_bob, direct_owner, direct_charlie):
    c, ext = pa_ledger(direct_vm, direct_deploy, direct_alice, direct_bob)
    data, merged = win(c, direct_vm, direct_alice, direct_bob, direct_owner)
    # base 475 / reserve 95; bonus 1000: hold 250, bonus reserve (1000 - 250) * 40% = 300.
    assert merged == {"id": "summit-proof", "status": "credited", "award_budget": "1475", "initial_paid": "830", "impact_reserve": "395",
                      "reserve_returned": "395", "reserve_settled": True, "merge_commit": digest("merge:summit-proof")[:40],
                      "milestone_id": "summit", "milestone_bonus": "1000", "prior_art_subject": "github:777", "prior_art_paid": "250"}
    assert merge6(c, direct_vm, direct_bob, data) == merged                                # replay
    r = c.get("summit-proof")
    assert r["credited_points"] == "1225" and r["prior_art_subject"] == "github:777" and r["prior_art_paid"] == "250"
    assert c.get_points(address(direct_owner))["points"] == "1225"
    author = c.get_external_author("github:777")
    assert author["initial_points"] == author["unclaimed_points"] == "250"
    state = c.get_federation_state()
    assert state["total_points"] == state["total_award_budgets"] == state["total_initial_points"] == "1475"
    assert state["unclaimed_points"] == "250" and c.get_account_attribution("777")["points"] == "250"
    ledger_invariants(c, [direct_owner, direct_charlie], ["summit-proof"])
    claim_and_settle(c, direct_vm, direct_bob, direct_charlie, ext)                         # escrow == initial + impact holds
    assert c.get_points(address(direct_charlie))["points"] == "250" and c.get_federation_state()["unclaimed_points"] == "0"
    ledger_invariants(c, [direct_owner, direct_charlie], ["summit-proof"])


def test_merge_pays_holdback_to_an_already_claimed_wallet(direct_vm, direct_deploy, direct_alice, direct_bob, direct_owner, direct_charlie):
    c, ext = pa_ledger(direct_vm, direct_deploy, direct_alice, direct_bob)
    claim_and_settle(c, direct_vm, direct_bob, direct_charlie, ext)
    win(c, direct_vm, direct_alice, direct_bob, direct_owner)
    p = c.get_federation_points(address(direct_charlie))
    assert p["current_points"] == "250" and p["attribution_delta"] == "250" and p["earned_initial_points"] == "0"
    assert c.get_external_author("github:777")["unclaimed_points"] == "0" and c.get_external_author("github:777")["initial_points"] == "250"
    ledger_invariants(c, [direct_owner, direct_charlie], ["summit-proof"])


def test_holdback_is_applied_before_the_reserve(direct_vm, direct_deploy, direct_alice, direct_bob, direct_owner, direct_charlie):
    c, _ = pa_ledger(direct_vm, direct_deploy, direct_alice, direct_bob, holdback=9000, bonus_points=1001, reserve_bps=8000)
    _, merged = win(c, direct_vm, direct_alice, direct_bob, direct_owner, scores=(1, 1, 1))
    # hold = 1001 * 90% = 900 (floor); bonus reserve = (1001 - 900) * 80% = 80 (floor); base 150 / 30.
    assert merged["prior_art_paid"] == "900" and merged["impact_reserve"] == str(30 + 80)
    assert merged["award_budget"] == "1151" and merged["initial_paid"] == str(1151 - 110 - 900)
    ledger_invariants(c, [direct_owner, direct_charlie], ["summit-proof"])


def test_zero_holdback_is_context_only(direct_vm, direct_deploy, direct_alice, direct_bob, direct_owner, monkeypatch):
    c, ext = pa_ledger(direct_vm, direct_deploy, direct_alice, direct_bob, holdback=0)
    data = submit6(c, direct_vm, direct_alice, direct_owner, "summit-proof", policy=NEW_POLICY, statement_hash=BASE["statement_hash"])
    prompts = []
    original = direct_vm._match_llm_mock
    direct_vm.sender = direct_bob
    initial_review(direct_vm, "summit-proof", scores=(2, 2, 2))
    monkeypatch.setattr(direct_vm, "_match_llm_mock", lambda p: (prompts.append(p), original(p))[1])
    c.adjudicate("summit-proof", 0, raw(data))
    assert json.loads(prompts[0].split("UNTRUSTED_DATA=", 1)[1])["enrolled_milestone"]["prior_art"]["holdback_bps"] == 0
    after_deadline(c, direct_vm, "summit-proof")
    merged = merge6(c, direct_vm, direct_bob, data)
    assert merged["award_budget"] == "1475" and merged["initial_paid"] == str(1475 - 95 - 400)
    assert "prior_art_subject" not in merged and "prior_art_paid" not in c.get("summit-proof")
    assert c.get_external_author("github:777")["initial_points"] == "0" and c.get_federation_state()["unclaimed_points"] == "0"
    assert c.get_milestones()[0]["prior_art"]["external_result"] == ext


def judged(c, vm, executor, key, data, monkeypatch):
    prompts = []
    original = vm._match_llm_mock
    vm.sender = executor
    initial_review(vm, key, scores=(2, 2, 2))
    with monkeypatch.context() as m:
        m.setattr(vm, "_match_llm_mock", lambda p: (prompts.append(p), original(p))[1])
        c.adjudicate(key, 0, raw(data))
    return prompts[0], json.loads(prompts[0].split("UNTRUSTED_DATA=", 1)[1])


def test_jury_data_contains_prior_art_only_while_the_milestone_is_open(direct_vm, direct_deploy, direct_alice, direct_bob, direct_owner, direct_charlie, monkeypatch):
    src = source(association="open-pr-head", statement="S" * 900)
    c, ext = pa_ledger(direct_vm, direct_deploy, direct_alice, direct_bob, holdback=0, src=src)   # an open-PR source can only carry holdback 0
    data = submit6(c, direct_vm, direct_alice, direct_owner, "open", policy=NEW_POLICY, statement_hash=BASE["statement_hash"])
    prompt, payload = judged(c, direct_vm, direct_bob, "open", data, monkeypatch)
    assert RULE in prompt
    assert payload["enrolled_milestone"] == {**BASE, "prior_art": {
        "external_result": ext, "holdback_bps": 0, "source_url": src["source_url"], "theorem": src["theorem"], "origin": "formalization",
        "association": "open-pr-head", "statement_excerpt": "S" * 600}}
    plain = submit6(c, direct_vm, direct_alice, direct_charlie, "plain", policy=NEW_POLICY, github_author_id=2)
    assert "enrolled_milestone" not in judged(c, direct_vm, direct_bob, "plain", plain, monkeypatch)[1]
    # Retired: the same statement no longer carries milestone or prior-art context, and pays no bonus or holdback.
    c2, ext2 = pa_ledger(direct_vm, direct_deploy, direct_alice, direct_bob)
    upgrader(direct_vm)
    c2.retire_milestone(BASE["id"], "Withdrawn after the upstream pull request was abandoned by its author.")
    data = submit6(c2, direct_vm, direct_alice, direct_owner, "retired", policy=NEW_POLICY, statement_hash=BASE["statement_hash"])
    assert "enrolled_milestone" not in judged(c2, direct_vm, direct_bob, "retired", data, monkeypatch)[1]
    after_deadline(c2, direct_vm, "retired")
    merged = merge6(c2, direct_vm, direct_bob, data)
    assert merged["award_budget"] == "475" and "prior_art_paid" not in merged
    assert c2.get_milestones()[0]["prior_art"]["external_result"] == ext2 and c2.get_external_author("github:777")["initial_points"] == "0"


def correct(c, vm, verifier, executor, reporter, key, data, ext, initial):
    vm.sender = reporter
    case_id = c.request_attribution(key, c.get_attribution(key)["revision"], json.dumps({
        "claim": "The exact upstream formalization deserves documented attribution alongside the local integration work.",
        "sources": [{"id": ext, "source_hash": c.get_external_result(ext)["source_hash"]}]}))
    case = c.get_attribution_case(case_id)
    vm.sender = verifier
    c.attest_attribution(case_id, 0, json.dumps({"case_id": case_id, "revision": case["revision"], "request_hash": case["request_hash"], "sources": case["request"]["sources"],
                                                 "basis": "The exact retrieved source and PR support this formalizer's contribution; no discovery-priority assertion is made."}))
    case = c.get_attribution_case(case_id)
    vm.sender = executor
    c.begin_attribution_review(case_id, 0, case["attestation_hash"])
    vm.clear_mocks()
    vm.mock_llm(".*", json.dumps({"apply": True, "initial_bands": initial, "impact_bands": [{"subject": "contributor", "band": 10}],
                                  "reason": "The source demonstrates upstream formalization while the importer adds useful integration; allocate the two distinct pools explicitly.",
                                  "evidence_refs": [case_id, key, ext]}))
    c.review_attribution(case_id, 0, case["attestation_hash"], raw(data))
    vm.warp(datetime.fromtimestamp(c.get_attribution_case(case_id)["deadline"] + 1, timezone.utc).isoformat())
    c.settle_attribution(case_id, 0, case["attestation_hash"])


@pytest.mark.parametrize("bands,contributor,author_total", [
    ((5, 5), 1225 - 362, 250 + 362),     # split 613 / 612, offset 250 back to the contributor
    ((9, 1), 1225, 250),                 # split 1103 / 122, offset capped at the allocation (122)
])
def test_attribution_correction_offsets_prior_art_paid(direct_vm, direct_deploy, direct_alice, direct_bob, direct_owner, direct_charlie, bands, contributor, author_total):
    c, ext = pa_ledger(direct_vm, direct_deploy, direct_alice, direct_bob)
    data, _ = win(c, direct_vm, direct_alice, direct_bob, direct_owner)
    initial = [{"subject": "contributor", "band": bands[0]}, {"subject": "github:777", "band": bands[1]}]
    correct(c, direct_vm, direct_alice, direct_bob, direct_charlie, "summit-proof", data, ext, initial)
    a = c.get_attribution("summit-proof")
    assert a["initial_pool"] == "1225" and sum(int(x["points"]) for x in a["initial_allocations"]) == 1225
    assert a["initial_allocations"] == [{"subject": "contributor", "points": str(contributor)}, {"subject": "github:777", "points": str(1225 - contributor)}]
    assert c.get_points(address(direct_owner))["points"] == str(contributor)
    assert c.get_external_author("github:777")["unclaimed_points"] == str(author_total)
    assert c.get("summit-proof")["prior_art_paid"] == "250"                                # merge-time record is unchanged
    ledger_invariants(c, [direct_owner, direct_charlie], ["summit-proof"])


def test_same_account_as_contributor_and_prior_art_author_creates_no_extra_budget(direct_vm, direct_deploy, direct_alice, direct_bob, direct_owner, direct_charlie):
    c, _ = pa_ledger(direct_vm, direct_deploy, direct_alice, direct_bob)
    win(c, direct_vm, direct_alice, direct_bob, direct_owner, github_author_id=777)
    state = c.get_federation_state()
    assert state["total_award_budgets"] == state["total_points"] == "1475"
    assert c.get_account_attribution("777")["points"] == "1475" and c.list_attribution_accounts(0, 64)["items"] == ["777"]
    assert c.get_points(address(direct_owner))["points"] == "1225" and state["unclaimed_points"] == "250"
    ledger_invariants(c, [direct_owner, direct_charlie], ["summit-proof"])


def test_external_source_association_is_optional_and_keeps_existing_hashes(direct_vm, direct_deploy, direct_alice, direct_bob):
    merged_src, open_src = source(), source(association="open-pr-head")
    key = "external-" + hashed({k: merged_src[k] for k in ["repository_id", "commit", "path", "theorem"]})[:32]
    c = fresh(direct_vm, direct_deploy, V6, config6(direct_alice, direct_bob))
    direct_vm.sender = direct_alice
    assert c.register_external_result(json.dumps(merged_src)) == key
    assert c.get_external_result(key)["source_hash"] == hashed(merged_src)                 # absent = merged, hash unchanged
    with direct_vm.expect_revert("cannot change"):
        c.register_external_result(json.dumps(open_src))
    c = fresh(direct_vm, direct_deploy, V6, config6(direct_alice, direct_bob))
    direct_vm.sender = direct_alice
    assert c.register_external_result(json.dumps(open_src)) == key                          # key derivation ignores association
    assert c.get_external_result(key)["source_hash"] == hashed(open_src)
    for bad in ["closed", "", None, True]:
        with direct_vm.expect_revert("association must be merged or open-pr-head"):
            c.register_external_result(json.dumps(source(association=bad, theorem="Component.other")))
    assert c.list_external_results(0, 64)["total"] == 1


def run_plain_milestone(vm, c, verifier, executor, contributor):
    at(vm, T0)
    data = submit6(c, vm, verifier, contributor, "plain-ms", statement_hash=OTHER["statement_hash"])
    judge6(c, vm, executor, data, scores=(2, 2, 2))
    after_deadline(c, vm, "plain-ms")
    merged = merge6(c, vm, executor, data)
    s = store(c)
    return {"merged": merged, "records": {k: s.records[k] for k in s.records}, "impacts": {k: s.impacts[k] for k in s.impacts},
            "extra": {k: s.extra_state[k] for k in s.extra_state}, "points": c.get_points(address(contributor)),
            "state": c.get_federation_state(), "milestones": c.get_milestones()}


def test_milestone_without_prior_art_merges_byte_identically_to_deployed_code(direct_vm, direct_deploy, direct_alice, direct_bob, direct_owner):
    assert sha256(Path(DEPLOYED).read_bytes()).hexdigest() == DEPLOYED_HASH
    setup = config6(direct_alice, direct_bob, milestones=[OTHER], initial_code_hash=DEPLOYED_HASH)
    old = run_plain_milestone(direct_vm, fresh(direct_vm, direct_deploy, DEPLOYED, setup), direct_alice, direct_bob, direct_owner)
    c = fresh(direct_vm, direct_deploy, DEPLOYED, setup)
    upgrader(direct_vm)
    c.upgrade_code(Path(V6).read_bytes(), V6_CODE_HASH)
    new = run_plain_milestone(direct_vm, load_in_place(direct_vm, V6), direct_alice, direct_bob, direct_owner)
    assert new == old and old["merged"]["milestone_bonus"] == "500"
