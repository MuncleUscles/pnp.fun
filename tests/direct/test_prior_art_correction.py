"""Correcting milestone prior art: a retired milestone's statement can be enrolled again under a new id,
and holdbacks need a merged upstream source. Direct VM, mocked LLM; not E2E."""
import json

import pytest

from test_open_research import digest, initial_review
from test_federation import source, provenance
from test_research_v6 import (
    V6, POLICY, WAVE41, config6, fresh, store, submit6, judge6, merge6, after_deadline, upgrader, rotate,
)
from test_prior_art import BASE, T0, at, with_art, judged
from test_rotate_policy import snapshot

REASON = "The upstream source was wrong; withdrawn so the milestone can be enrolled with corrected prior art."
OTHER_SRC = dict(theorem="Other.theorem", github_author_id=888, pr=18, path="Proofs/Other.lean",
                 source_url="https://github.com/upstream/proofs/blob/" + "a" * 40 + "/Proofs/Other.lean")
HASH = BASE["statement_hash"]


def pol(n):
    return digest(f"correction-policy:{n}")


def new_id(**changes):
    """The corrected entry: same statement, new id."""
    return {**{k: v for k, v in BASE.items()}, "id": "summit-v2", "title": "Signature aggregation summit theorem, corrected", **changes}


def ledger(vm, deploy, alice, bob, holdback=2500, src=None, other=None):
    """One live milestone `summit` carrying (bad) prior art; a second merged source and optionally an open-PR source are registered."""
    c = fresh(vm, deploy, V6, config6(alice, bob))
    at(vm, T0)
    vm.sender = alice
    ext = c.register_external_result(json.dumps(src or source()))
    ext2 = c.register_external_result(json.dumps(source(**OTHER_SRC)))
    upgrader(vm)
    rotate(c, pol(1), 0, milestones=[with_art(ext, holdback)])
    return c, ext, ext2


def claim(c, vm, alice, owner, key, src=None, author=5, policy=None):
    return submit6(c, vm, alice, owner, key, policy=policy or c.get_config()["policy"], statement_hash=HASH,
                   provenance=provenance(src or source()), github_author_id=author)


def finish(c, vm, bob, data, scores=(2, 2, 2)):
    judge6(c, vm, bob, data, scores=scores)
    after_deadline(c, vm, data["id"])
    return merge6(c, vm, bob, data)


def states(c):
    return [(m["id"], m["retired"], m["claimed"]) for m in c.get_milestones()]


# ------------------------------------------------------------------ FIX 1: re-enrolment of a retired statement


def test_retire_and_reenrol_in_one_rotation_pays_the_corrected_terms(direct_vm, direct_deploy, direct_alice, direct_bob, direct_owner):
    c, ext, ext2 = ledger(direct_vm, direct_deploy, direct_alice, direct_bob)
    upgrader(direct_vm)
    corrected = new_id(prior_art={"external_result": ext2, "holdback_bps": 1000})
    assert rotate(c, pol(2), 0, retire=[{"id": "summit", "reason": REASON}], milestones=[corrected])["milestone_count"] == "2"
    assert states(c) == [("summit", True, False), ("summit-v2", False, False)]
    assert c.get_milestones()[0]["prior_art"]["holdback_bps"] == 2500 and c.get_milestones()[0]["retired_reason"] == REASON   # retired entry untouched
    data = claim(c, direct_vm, direct_alice, direct_owner, "fix-claim", src=source(**OTHER_SRC))
    merged = finish(c, direct_vm, direct_bob, data)
    # bonus 1000, hold 10% = 100 to the NEW source's author, never the retired 25% to github:777.
    assert merged["milestone_id"] == "summit-v2" and merged["prior_art_subject"] == "github:888" and merged["prior_art_paid"] == "100"
    assert c.get_external_author("github:777")["initial_points"] == "0"
    assert c.get_milestones()[0]["claimed"] is False and c.get_milestones()[1]["claimed_by"] == "fix-claim"


def test_reenrol_without_prior_art_pays_the_full_bonus(direct_vm, direct_deploy, direct_alice, direct_bob, direct_owner):
    c, ext, _ = ledger(direct_vm, direct_deploy, direct_alice, direct_bob)
    upgrader(direct_vm)
    rotate(c, pol(2), 0, retire=[{"id": "summit", "reason": REASON}], milestones=[new_id()])
    merged = finish(c, direct_vm, direct_bob, claim(c, direct_vm, direct_alice, direct_owner, "plain-fix"))
    assert merged["milestone_id"] == "summit-v2" and merged["milestone_bonus"] == "1000"
    assert "prior_art_subject" not in merged and c.get_external_author("github:777")["initial_points"] == "0"


def test_reenrol_without_a_retirement_is_rejected_and_changes_nothing(direct_vm, direct_deploy, direct_alice, direct_bob):
    c, ext, ext2 = ledger(direct_vm, direct_deploy, direct_alice, direct_bob)
    upgrader(direct_vm)
    before = snapshot(c)
    corrected = new_id()
    with direct_vm.expect_revert("already enrolled"):                                    # tail mode
        rotate(c, pol(2), 0, milestones=[corrected])
    with direct_vm.expect_revert("unique milestone statement hash"):                     # full-prefix mode
        rotate(c, pol(2), 0, milestones=[with_art(ext, 2500), corrected])
    with direct_vm.expect_revert("already enrolled"):                                    # an empty-looking rotation of the same hash is no different
        rotate(c, pol(2), 0, milestones=[new_id(prior_art={"external_result": ext2, "holdback_bps": 0})])
    assert snapshot(c) == before


def test_retiring_a_different_milestone_does_not_free_the_hash(direct_vm, direct_deploy, direct_alice, direct_bob):
    c, ext, _ = ledger(direct_vm, direct_deploy, direct_alice, direct_bob)
    upgrader(direct_vm)
    other = {**BASE, "id": "valley", "statement_hash": digest("statement:valley2"), "title": "A different milestone statement"}
    rotate(c, pol(2), 0, milestones=[other])
    before = snapshot(c)
    with direct_vm.expect_revert("already enrolled"):
        rotate(c, pol(3), 0, retire=[{"id": "valley", "reason": REASON}], milestones=[new_id()])
    assert snapshot(c) == before


def test_reenrol_in_a_later_call_after_a_plain_retirement(direct_vm, direct_deploy, direct_alice, direct_bob, direct_owner):
    c, ext, ext2 = ledger(direct_vm, direct_deploy, direct_alice, direct_bob)
    upgrader(direct_vm)
    assert c.retire_milestone("summit", REASON)["statement_hash"] == HASH
    rotate(c, pol(2), 0, milestones=[new_id()])                                          # tail mode
    assert states(c) == [("summit", True, False), ("summit-v2", False, False)]
    # Full-prefix mode: the retired entry stays an exact unchanged prefix member, the live one follows.
    c2, _, _ = ledger(direct_vm, direct_deploy, direct_alice, direct_bob)
    upgrader(direct_vm)
    c2.retire_milestone("summit", REASON)
    retired_spec = {k: v for k, v in c2.get_milestones()[0].items() if k in BASE or k == "prior_art"}
    rotate(c2, pol(2), 0, milestones=[retired_spec, new_id()])
    assert states(c2) == [("summit", True, False), ("summit-v2", False, False)]
    assert c2.get_config()["milestones"][0]["retired"] is True
    merged = finish(c2, direct_vm, direct_bob, claim(c2, direct_vm, direct_alice, direct_owner, "later-fix"))
    assert merged["milestone_id"] == "summit-v2" and "prior_art_paid" not in merged


def test_ids_are_never_reused_even_for_a_retired_milestone(direct_vm, direct_deploy, direct_alice, direct_bob):
    c, ext, _ = ledger(direct_vm, direct_deploy, direct_alice, direct_bob)
    upgrader(direct_vm)
    c.retire_milestone("summit", REASON)
    before = snapshot(c)
    with direct_vm.expect_revert("already enrolled"):
        rotate(c, pol(2), 0, milestones=[{**BASE, "title": "Same id again after retirement"}])
    with direct_vm.expect_revert("already enrolled"):
        rotate(c, pol(2), 0, milestones=[{**BASE, "statement_hash": digest("fresh-statement")}])
    with direct_vm.expect_revert("already enrolled"):                                    # same call: retire then reuse the id
        c2, _, _ = ledger(direct_vm, direct_deploy, direct_alice, direct_bob)
        upgrader(direct_vm)
        rotate(c2, pol(2), 0, retire=[{"id": "summit", "reason": REASON}], milestones=[{**BASE, "title": "Same id again in one call"}])
    assert snapshot(c) == before


def test_two_live_entries_never_share_a_hash(direct_vm, direct_deploy, direct_alice, direct_bob):
    c, ext, _ = ledger(direct_vm, direct_deploy, direct_alice, direct_bob)
    upgrader(direct_vm)
    before = snapshot(c)
    twin = new_id(id="summit-v3")
    with direct_vm.expect_revert("unique milestone statement hash"):                     # both new, same hash, even though the old one is retired
        rotate(c, pol(2), 0, retire=[{"id": "summit", "reason": REASON}], milestones=[new_id(), twin])
    assert snapshot(c) == before
    rotate(c, pol(2), 0, retire=[{"id": "summit", "reason": REASON}], milestones=[new_id()])
    with direct_vm.expect_revert("already enrolled"):                                    # the live replacement now owns the hash
        rotate(c, pol(3), 0, milestones=[twin])
    with direct_vm.expect_revert("unique milestone statement hash"):
        rotate(c, pol(3), 0, milestones=[with_art(ext, 2500), new_id(), twin])
    live = [m["statement_hash"] for m in c.get_milestones() if not m["retired"]]
    assert len(live) == len(set(live)) == 1


def test_a_credited_or_claimed_statement_is_still_refused(direct_vm, direct_deploy, direct_alice, direct_bob, direct_owner):
    c, ext, ext2 = ledger(direct_vm, direct_deploy, direct_alice, direct_bob)
    finish(c, direct_vm, direct_bob, claim(c, direct_vm, direct_alice, direct_owner, "first"))     # claimed milestone
    upgrader(direct_vm)
    with direct_vm.expect_revert("milestone already claimed"):
        rotate(c, pol(2), 0, retire=[{"id": "summit", "reason": REASON}], milestones=[new_id()])
    # A retired milestone whose statement is later credited without a bonus cannot be enrolled again.
    c2, _, _ = ledger(direct_vm, direct_deploy, direct_alice, direct_bob)
    upgrader(direct_vm)
    c2.retire_milestone("summit", REASON)
    merged = finish(c2, direct_vm, direct_bob, claim(c2, direct_vm, direct_alice, direct_owner, "no-bonus"))
    assert "milestone_id" not in merged
    before = snapshot(c2)
    upgrader(direct_vm)
    with direct_vm.expect_revert("already reserved credited or historical"):
        rotate(c2, pol(2), 0, milestones=[new_id()])
    assert snapshot(c2) == before


def test_a_historical_statement_is_still_refused(direct_vm, direct_deploy, direct_alice, direct_bob):
    c, ext, _ = ledger(direct_vm, direct_deploy, direct_alice, direct_bob)
    upgrader(direct_vm)
    with direct_vm.expect_revert("already reserved credited or historical"):
        rotate(c, pol(2), 0, retire=[{"id": "summit", "reason": REASON}], milestones=[new_id(statement_hash="c" * 64)])


def test_retired_entries_stay_immutable_and_never_pay(direct_vm, direct_deploy, direct_alice, direct_bob, direct_owner):
    c, ext, ext2 = ledger(direct_vm, direct_deploy, direct_alice, direct_bob)
    upgrader(direct_vm)
    rotate(c, pol(2), 0, retire=[{"id": "summit", "reason": REASON}], milestones=[new_id()])
    old = c.get_milestones()[0]
    with direct_vm.expect_revert("milestone already retired"):
        c.retire_milestone("summit", REASON)
    with direct_vm.expect_revert("already enrolled"):                                    # a changed copy of the retired spec is a new enrolment
        rotate(c, pol(3), 0, milestones=[{**with_art(ext, 100)}])
    finish(c, direct_vm, direct_bob, claim(c, direct_vm, direct_alice, direct_owner, "pay-live"))
    assert c.get_milestones()[0] == old and old["claimed"] is False and old["retired"] is True
    # The stored ledger config stays valid for a re-split with a retired and a live entry on the same hash.
    cfg = c.get_config()
    assert [m["id"] for m in cfg["milestones"]] == ["summit", "summit-v2"] and cfg["milestones"][0]["statement_hash"] == cfg["milestones"][1]["statement_hash"]
    upgrader(direct_vm)
    assert c.split_config(json.dumps(cfg))["milestone_count"] == "2"
    live_twin = json.loads(json.dumps(cfg))
    live_twin["milestones"][0].pop("retired")
    live_twin["milestones"][0].pop("retired_reason")
    with direct_vm.expect_revert():                                                      # un-retiring would make two live entries share a hash
        c.split_config(json.dumps(live_twin))


def test_failing_combined_rotation_is_atomic(direct_vm, direct_deploy, direct_alice, direct_bob):
    c, ext, ext2 = ledger(direct_vm, direct_deploy, direct_alice, direct_bob)
    upgrader(direct_vm)
    before = snapshot(c)
    for broken, error in [
        ({"ratchets": [WAVE41[0], WAVE41[0]]}, "ratchet"),                                              # invalid ratchet part after valid retire + enrol
        ({"objective": "too short"}, "bounded objective"),
        ({"milestones": [new_id(), new_id(id="summit-v3")]}, "unique milestone statement hash"),
        ({"milestones": [new_id(), {**new_id(id="summit-v3"), "bonus_points": 5}]}, "milestone"),
        ({"retire": [{"id": "summit", "reason": REASON}, {"id": "unknown", "reason": REASON}]}, "unknown milestone"),
    ]:
        changes = {"objective": "Atomicity objective that is long enough to be accepted by the contract.", "ratchets": WAVE41[:1],
                   "retire": [{"id": "summit", "reason": REASON}], "milestones": [new_id()], **broken}
        with direct_vm.expect_revert(error):
            rotate(c, pol(2), 3600, **changes)
        assert snapshot(c) == before
    # And the same rotation without the broken part succeeds.
    rotate(c, pol(2), 3600, objective="Atomicity objective that is long enough to be accepted by the contract.", ratchets=WAVE41[:1],
           retire=[{"id": "summit", "reason": REASON}], milestones=[new_id()])
    assert states(c) == [("summit", True, False), ("summit-v2", False, False)]


# ------------------------------------------------------------------ in-flight claims


def test_unjudged_claim_registered_before_the_rotation_is_judged_and_paid_by_the_live_milestone(direct_vm, direct_deploy, direct_alice, direct_bob, direct_owner, monkeypatch):
    """Records bind to a milestone by statement hash at merge time, never by id; a claim registered before the rotation
    follows the live entry, so it is judged and paid against the corrected terms."""
    c, ext, ext2 = ledger(direct_vm, direct_deploy, direct_alice, direct_bob)
    data = claim(c, direct_vm, direct_alice, direct_owner, "in-flight")                  # registered while `summit` (25% holdback to 777) is live
    upgrader(direct_vm)
    rotate(c, pol(2), 3600, retire=[{"id": "summit", "reason": REASON}], milestones=[new_id(prior_art={"external_result": ext2, "holdback_bps": 1000})])
    assert c.get("in-flight")["status"] != "credited"
    prompt, payload = judged(c, direct_vm, direct_bob, "in-flight", data, monkeypatch)
    assert payload["enrolled_milestone"]["id"] == "summit-v2" and payload["enrolled_milestone"]["prior_art"]["external_result"] == ext2
    after_deadline(c, direct_vm, "in-flight")
    merged = merge6(c, direct_vm, direct_bob, data)
    assert merged["milestone_id"] == "summit-v2" and merged["prior_art_subject"] == "github:888" and merged["prior_art_paid"] == "100"
    assert c.get_external_author("github:777")["initial_points"] == "0"                 # the retired 25% never applies


def test_judged_claim_before_the_rotation_follows_the_live_milestone(direct_vm, direct_deploy, direct_alice, direct_bob, direct_owner):
    """A judged claim only reserves its statement at merge, so it does not block re-enrolment; it then merges against the new terms."""
    c, ext, ext2 = ledger(direct_vm, direct_deploy, direct_alice, direct_bob)
    data = claim(c, direct_vm, direct_alice, direct_owner, "judged-first")
    judge6(c, direct_vm, direct_bob, data, scores=(2, 2, 2))
    upgrader(direct_vm)
    rotate(c, pol(2), 0, retire=[{"id": "summit", "reason": REASON}], milestones=[new_id()])
    after_deadline(c, direct_vm, "judged-first")
    merged = merge6(c, direct_vm, direct_bob, data)
    assert merged["milestone_id"] == "summit-v2" and merged["milestone_bonus"] == "1000"
    assert "prior_art_subject" not in merged and c.get_external_author("github:777")["initial_points"] == "0"


def test_judged_claim_after_a_plain_retirement_earns_no_bonus_and_no_holdback(direct_vm, direct_deploy, direct_alice, direct_bob, direct_owner):
    c, ext, ext2 = ledger(direct_vm, direct_deploy, direct_alice, direct_bob)
    data = claim(c, direct_vm, direct_alice, direct_owner, "judged-retired")
    judge6(c, direct_vm, direct_bob, data, scores=(2, 2, 2))
    upgrader(direct_vm)
    rotate(c, pol(2), 0, retire=[{"id": "summit", "reason": REASON}])
    after_deadline(c, direct_vm, "judged-retired")
    merged = merge6(c, direct_vm, direct_bob, data)
    assert "milestone_id" not in merged and "prior_art_subject" not in merged and merged["award_budget"] == "475"
    assert c.get_external_author("github:777")["initial_points"] == "0"


def test_rejected_claim_releases_the_statement_for_reenrolment(direct_vm, direct_deploy, direct_alice, direct_bob, direct_owner):
    c, ext, ext2 = ledger(direct_vm, direct_deploy, direct_alice, direct_bob)
    data = claim(c, direct_vm, direct_alice, direct_owner, "rejected-one")
    judge6(c, direct_vm, direct_bob, data, accept=False)
    upgrader(direct_vm)
    rotate(c, pol(2), 0, retire=[{"id": "summit", "reason": REASON}], milestones=[new_id()])
    assert states(c)[-1] == ("summit-v2", False, False)


def test_jury_data_and_views_resolve_to_the_live_entry(direct_vm, direct_deploy, direct_alice, direct_bob, direct_owner, monkeypatch):
    c, ext, ext2 = ledger(direct_vm, direct_deploy, direct_alice, direct_bob)
    upgrader(direct_vm)
    rotate(c, pol(2), 0, retire=[{"id": "summit", "reason": REASON}], milestones=[new_id()])
    data = claim(c, direct_vm, direct_alice, direct_owner, "jury")
    prompt, payload = judged(c, direct_vm, direct_bob, "jury", data, monkeypatch)
    assert payload["enrolled_milestone"] == {"id": "summit-v2", "title": new_id()["title"], "statement_hash": HASH, "bonus_points": 1000, "reserve_bps": 4000}
    assert [m["id"] for m in c.get_milestones() if not m["retired"]] == ["summit-v2"]


# ------------------------------------------------------------------ FIX 2: holdbacks need a merged source


def open_source(**changes):
    return source(association="open-pr-head", pr=44, commit="d" * 40, theorem="Open.theorem", path="Proofs/Open.lean",
                  source_url="https://github.com/upstream/proofs/blob/" + "d" * 40 + "/Proofs/Open.lean", **changes)


def test_holdback_needs_a_merged_source(direct_vm, direct_deploy, direct_alice, direct_bob):
    c = fresh(direct_vm, direct_deploy, V6, config6(direct_alice, direct_bob))
    direct_vm.sender = direct_alice
    merged_ext = c.register_external_result(json.dumps(source()))
    unmarked = source(theorem="Unmarked.theorem", path="Proofs/Unmarked.lean", source_url="https://github.com/upstream/proofs/blob/" + "a" * 40 + "/Proofs/Unmarked.lean")
    explicit = {**source(theorem="Explicit.theorem", path="Proofs/Explicit.lean", source_url="https://github.com/upstream/proofs/blob/" + "a" * 40 + "/Proofs/Explicit.lean"), "association": "merged"}
    unmarked_ext = c.register_external_result(json.dumps(unmarked))
    explicit_ext = c.register_external_result(json.dumps(explicit))
    open_ext = c.register_external_result(json.dumps(open_source()))
    assert "association" not in c.get_external_result(unmarked_ext)["evidence"] and c.get_external_result(open_ext)["evidence"]["association"] == "open-pr-head"
    upgrader(direct_vm)
    before = snapshot(c)
    for bps in [1, 2500, 9000]:
        with direct_vm.expect_revert("holdback needs a merged upstream source"):
            rotate(c, pol(2), 0, milestones=[with_art(open_ext, bps)])
        with direct_vm.expect_revert("holdback needs a merged upstream source"):
            rotate(c, pol(2), 0, milestones=[{**BASE, "id": "ok-one", "statement_hash": digest("ok-one")}, with_art(open_ext, bps)])
    assert snapshot(c) == before
    # Zero holdback on an open-PR source is accepted: the jury still sees the source.
    rotate(c, pol(2), 0, milestones=[with_art(open_ext, 0)])
    assert c.get_milestones()[0]["prior_art"] == {"external_result": open_ext, "holdback_bps": 0}
    # Merged, unmarked (counts as merged) and explicitly merged sources take a holdback.
    for n, (ext, bps) in enumerate([(merged_ext, 2500), (unmarked_ext, 9000), (explicit_ext, 1)]):
        rotate(c, pol(3 + n), 0, milestones=[{**BASE, "id": f"live-{n}", "statement_hash": digest(f"live:{n}"), "prior_art": {"external_result": ext, "holdback_bps": bps}}])
    assert [m["prior_art"]["holdback_bps"] for m in c.get_milestones()] == [0, 2500, 9000, 1]


def test_open_pr_source_milestone_pays_no_holdback_and_the_jury_sees_it(direct_vm, direct_deploy, direct_alice, direct_bob, direct_owner, monkeypatch):
    c = fresh(direct_vm, direct_deploy, V6, config6(direct_alice, direct_bob))
    at(direct_vm, T0)
    direct_vm.sender = direct_alice
    ext = c.register_external_result(json.dumps(open_source()))
    upgrader(direct_vm)
    rotate(c, pol(1), 0, milestones=[with_art(ext, 0)])
    data = claim(c, direct_vm, direct_alice, direct_owner, "open-src", src=open_source())
    prompt, payload = judged(c, direct_vm, direct_bob, "open-src", data, monkeypatch)
    assert payload["enrolled_milestone"]["prior_art"]["association"] == "open-pr-head" and payload["enrolled_milestone"]["prior_art"]["holdback_bps"] == 0
    after_deadline(c, direct_vm, "open-src")
    merged = merge6(c, direct_vm, direct_bob, data)
    assert merged["milestone_bonus"] == "1000" and "prior_art_paid" not in merged and merged["award_budget"] == "1475"


def test_merge_ignores_a_holdback_whose_source_is_not_merged(direct_vm, direct_deploy, direct_alice, direct_bob, direct_owner):
    """Defence in depth: enrolment cannot create this state, so poke the stored source to open-pr-head after enrolment."""
    c, ext, _ = ledger(direct_vm, direct_deploy, direct_alice, direct_bob)
    stored = json.loads(store(c).external_results[ext])
    stored["evidence"]["association"] = "open-pr-head"
    store(c).external_results[ext] = json.dumps(stored)
    data = claim(c, direct_vm, direct_alice, direct_owner, "defence")
    merged = finish(c, direct_vm, direct_bob, data)
    assert merged["milestone_id"] == "summit" and merged["milestone_bonus"] == "1000"
    assert "prior_art_paid" not in merged and "prior_art_subject" not in merged
    # normal terms: base 475, reserve 95 + 1000 * 40%, no holdback
    assert merged["award_budget"] == "1475" and merged["impact_reserve"] == "495" and merged["initial_paid"] == "980"
    assert c.get_external_author("github:777")["initial_points"] == "0"


def test_open_pr_source_then_merged_correction_end_to_end(direct_vm, direct_deploy, direct_alice, direct_bob, direct_owner):
    """Runbook: open-PR source enrols with holdback 0; once it merges, register the merged result, retire and enrol again."""
    c = fresh(direct_vm, direct_deploy, V6, config6(direct_alice, direct_bob))
    at(direct_vm, T0)
    direct_vm.sender = direct_alice
    open_ext = c.register_external_result(json.dumps(open_source()))
    upgrader(direct_vm)
    rotate(c, pol(1), 0, milestones=[with_art(open_ext, 0)])
    direct_vm.sender = direct_alice
    merged_src = source(commit="e" * 40, theorem="Open.theorem", path="Proofs/Open.lean", source_url="https://github.com/upstream/proofs/blob/" + "e" * 40 + "/Proofs/Open.lean")
    merged_ext = c.register_external_result(json.dumps(merged_src))
    assert merged_ext != open_ext
    upgrader(direct_vm)
    rotate(c, pol(2), 0, retire=[{"id": "summit", "reason": "The upstream pull request merged; enrol again with a holdback."}],
           milestones=[new_id(prior_art={"external_result": merged_ext, "holdback_bps": 2500})])
    merged = finish(c, direct_vm, direct_bob, claim(c, direct_vm, direct_alice, direct_owner, "after-merge", src=merged_src))
    assert merged["milestone_id"] == "summit-v2" and merged["prior_art_subject"] == "github:777" and merged["prior_art_paid"] == "250"
