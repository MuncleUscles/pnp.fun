"""ResearchV6 batched bookkeeping: register_batch, confirm_merge_batch, finalize_batch.

Each batch must equal the single calls in array order, isolate a bad item (no writes),
be safe to resend verbatim, and interoperate with the single methods. Direct mode with
mocked jury responses; this is not E2E."""
import json
from datetime import datetime
from hashlib import sha256

import pytest

from test_open_research import address, digest
from test_research_v6 import V6, MILESTONE_A, config6, fresh, judge6, raw, ratchet_evidence, store, v6  # noqa: F401 (fixture)
from test_open_research import evidence


T_REGISTER = "2026-12-12T00:00:00+00:00"
T_JUDGE = "2026-12-12T00:10:00+00:00"
T_SETTLE = "2026-12-12T01:00:00+00:00"


def snapshot(c):
    """Every storage field, with batch failure slots left out."""
    inst = store(c)
    fields = {}
    for cls in reversed(type(inst).__mro__):
        fields.update(getattr(cls, "__annotations__", {}))
    out = {}
    for name in fields:
        value = getattr(inst, name)
        if hasattr(value, "items"):
            value = {str(k): v for k, v in value.items()}
            if name == "extra_state":
                value = {k: v for k, v in value.items() if not k.startswith("batch:failure:")}
        elif hasattr(value, "__len__") and not isinstance(value, (str, bytes)):
            value = [str(v) for v in value]
        else:
            value = str(value)
        out[name] = value
    return out


def failure_slots(c):
    return {k: json.loads(v) for k, v in store(c).extra_state.items() if k.startswith("batch:failure:") and k != "batch:failure:order"}


def merge_sha(key):
    return digest("merge:" + key)[:40]


def scenario(vm, owner, charlie):
    """Seven claims: milestone, two competing rungs, a note, a rejected verdict,
    an approved-then-merged claim and an artifact duplicate of the milestone claim."""
    f1 = evidence(vm, owner, "f1", github_author_id=1, statement_hash=MILESTONE_A["statement_hash"])
    return [
        (f1, True),
        (ratchet_evidence(vm, charlie, "r1", 38000, github_author_id=2), True),
        (ratchet_evidence(vm, owner, "r2", 38100, github_author_id=3), True),
        (evidence(vm, charlie, "n1", note=True, github_author_id=4), True),
        (evidence(vm, owner, "x1", github_author_id=5), False),
        (evidence(vm, charlie, "a1", github_author_id=6), True),
        (evidence(vm, owner, "d1", github_author_id=7, artifact_hash=f1["artifact_hash"]), True),
    ]


FINALIZE = [["x1", 0], ["a1", 0]]
CONFIRM = ["f1", "r1", "r2", "n1", "a1", "d1"]


def drive(c, vm, verifier, executor, owner, charlie, batch):
    items = scenario(vm, owner, charlie)
    by_id = {data["id"]: data for data, _ in items}
    vm.warp(T_REGISTER)
    vm.sender = verifier
    if batch:
        out = c.register_batch([raw(data) for data, _ in items])
        assert [o["outcome"] for o in out] == ["registered"] * len(items)
    else:
        for data, _ in items:
            c.register(raw(data))
    vm.warp(T_JUDGE)
    for data, accept in items:
        judge6(c, vm, executor, data, accept=accept)
    vm.warp(T_SETTLE)
    vm.sender = executor
    confirm = [[key, by_id[key]["head"], merge_sha(key)] for key in CONFIRM]
    if batch:
        fin = [o["result"] for o in c.finalize_batch(FINALIZE)]
        merged = [o["result"] for o in c.confirm_merge_batch(confirm)]
    else:
        fin = [c.finalize(*item) for item in FINALIZE]
        merged = [c.confirm_merge(*item) for item in confirm]
    return fin, merged, confirm


@pytest.fixture
def ms(direct_vm, direct_deploy, direct_alice, direct_bob):
    return lambda: fresh(direct_vm, direct_deploy, V6, config6(direct_alice, direct_bob, milestones=[MILESTONE_A]))


def test_batches_equal_single_calls_in_order(ms, direct_vm, direct_alice, direct_bob, direct_owner, direct_charlie):
    c = ms()
    single = drive(c, direct_vm, direct_alice, direct_bob, direct_owner, direct_charlie, batch=False)
    single_state = snapshot(c)
    assert len(single_state["records"]) == 7 and len(single_state["points"]) == 2 and single_state["ratchet_history"]
    c = ms()
    batched = drive(c, direct_vm, direct_alice, direct_bob, direct_owner, direct_charlie, batch=True)
    assert batched[:2] == single[:2]
    assert snapshot(c) == single_state
    assert failure_slots(c) == {}
    fin, merged, _ = batched
    assert [x["status"] for x in fin] == ["rejected", "approved"]
    assert [x["status"] for x in merged] == ["credited", "credited", "rejected", "credited", "credited", "rejected"]
    assert "Superseded ratchet rung" in merged[2]["reason"] and "already reserved" in merged[5]["reason"]
    assert merged[0]["milestone_id"] == MILESTONE_A["id"]
    assert c.get_ratchet("keccak24")["best_record"] == "r1"
    assert list(store(c).credited_order) == ["f1", "r1", "n1", "a1"]


def test_resending_every_batch_verbatim_changes_nothing(ms, direct_vm, direct_alice, direct_bob, direct_owner, direct_charlie):
    c = ms()
    _, _, confirm = drive(c, direct_vm, direct_alice, direct_bob, direct_owner, direct_charlie, batch=True)
    items = scenario(direct_vm, direct_owner, direct_charlie)
    before = snapshot(c)
    points = c.get_points(address(direct_owner))
    for _ in range(4):
        direct_vm.sender = direct_alice
        assert {o["outcome"] for o in c.register_batch([raw(d) for d, _ in items])} == {"already_registered"}
        direct_vm.sender = direct_bob
        assert {o["outcome"] for o in c.finalize_batch(FINALIZE)} == {"already_done"}
        assert {o["outcome"] for o in c.confirm_merge_batch(confirm)} == {"already_done"}
    assert snapshot(c) == before
    assert c.get_points(address(direct_owner)) == points
    assert failure_slots(c) == {}


def register_bad(vm, owner, kind):
    """One bad register item per failure reason, with the error a single call raises."""
    if kind == "json":
        return "{not json", "invalid JSON"
    if kind == "policy":
        return raw(evidence(vm, owner, "bad", github_author_id=9, policy="e" * 64)), "objective verification rejected"
    if kind == "prior":
        return raw(evidence(vm, owner, "bad", github_author_id=9, dependencies=["missing"])), "unknown contribution"
    if kind == "historical":
        return raw(evidence(vm, owner, "bad", github_author_id=9, statement_hash="c" * 64)), "already reserved credited or historical"
    if kind == "type":
        return 7, "bounded JSON required"
    raise AssertionError(kind)


@pytest.mark.parametrize("kind", ["json", "policy", "prior", "historical", "type"])
def test_register_bad_middle_item_writes_nothing(direct_vm, direct_deploy, direct_alice, direct_bob, direct_owner, direct_charlie, kind):
    c = fresh(direct_vm, direct_deploy, V6, config6(direct_alice, direct_bob))
    good1 = evidence(direct_vm, direct_owner, "good1", github_author_id=1)
    good2 = evidence(direct_vm, direct_charlie, "good2", github_author_id=2)
    bad, error = register_bad(direct_vm, direct_owner, kind)
    direct_vm.sender = direct_alice
    c.register(raw(good1))
    c.register(raw(good2))
    expected = snapshot(c)
    c = fresh(direct_vm, direct_deploy, V6, config6(direct_alice, direct_bob))
    direct_vm.sender = direct_alice
    out = c.register_batch([raw(good1), bad, raw(good2)])
    assert [o["outcome"] for o in out] == ["registered", "failed", "registered"]
    assert error in out[1]["error"]
    assert snapshot(c) == expected
    lookup = out[1]["lookup"]
    assert c.get_batch_failure("register", lookup)["error"] == out[1]["error"]
    if kind in ["policy", "prior", "historical"]:
        assert lookup == "sha256:" + sha256(bad.encode()).hexdigest() and out[1]["claim_id"] == "bad"
        assert c.get_batch_records(["bad"])[0] == {"id": "bad", "record": None, "failures": {}}
    # A single call fails with the same error.
    with direct_vm.expect_revert(error):
        c.register(bad)


def test_register_collisions_inside_one_batch_match_separate_calls(v6, direct_vm, direct_alice, direct_bob, direct_owner, direct_charlie):
    first = evidence(direct_vm, direct_owner, "first", github_author_id=1)
    same_author = evidence(direct_vm, direct_charlie, "same-author", github_author_id=1)
    same_bundle = evidence(direct_vm, direct_charlie, "same-bundle", github_author_id=2, proof=first["proof"], bundle_hash=first["bundle_hash"])
    same_statement = evidence(direct_vm, direct_charlie, "same-statement", github_author_id=3, statement_hash=first["statement_hash"])
    same_claim = evidence(direct_vm, direct_charlie, "same-claim", github_author_id=4, claim_digest=first["claim_digest"])
    direct_vm.sender = direct_alice
    out = v6.register_batch([raw(first), raw(same_author), raw(same_bundle), raw(same_statement), raw(same_claim), raw(first)])
    assert [o["outcome"] for o in out] == ["registered", "failed", "failed", "failed", "failed", "already_registered"]
    assert "one active contribution per GitHub account" in out[1]["error"]
    assert "content has unresolved adjudication" in out[2]["error"]
    assert "content has unresolved adjudication" in out[3]["error"]
    assert out[4]["error"] == "signed claim already registered"
    for data, o in zip([same_author, same_bundle, same_statement, same_claim], out[1:5]):
        with direct_vm.expect_revert(o["error"]):
            v6.register(raw(data))
    # No slot is held by any failed item.
    inst = store(v6)
    assert list(inst.order) == ["first"] and dict(inst.author_active) == {"1": "first"}
    assert set(inst.claims.values()) == {"first"} and set(inst.pending_cards) == {"first"}
    assert {json.loads(v)["owner"] for v in inst.merit_content.values()} == {"first"}


def test_note_account_limit_applies_inside_a_batch(v6, direct_vm, direct_alice, direct_bob, direct_owner, direct_charlie):
    note = evidence(direct_vm, direct_owner, "note1", note=True, github_author_id=1)
    direct_vm.sender = direct_alice
    v6.register_batch([raw(note)])
    direct_vm.warp(T_JUDGE)
    judge6(v6, direct_vm, direct_bob, note, scores=(3, 3, 3))
    direct_vm.warp(T_SETTLE)
    direct_vm.sender = direct_bob
    assert v6.confirm_merge_batch([["note1", note["head"], merge_sha("note1")]])[0]["result"]["status"] == "credited"
    second = evidence(direct_vm, direct_owner, "note2", note=True, github_author_id=1)
    other = evidence(direct_vm, direct_charlie, "note3", note=True, github_author_id=2)
    direct_vm.sender = direct_alice
    out = v6.register_batch([raw(second), raw(other)])
    assert [o["outcome"] for o in out] == ["failed", "registered"]
    assert "at most one credited research note" in out[0]["error"]


def test_confirm_skips_challenged_and_open_window_items(v6, direct_vm, direct_alice, direct_bob, direct_owner, direct_charlie):
    ready = evidence(direct_vm, direct_owner, "ready", github_author_id=1)
    challenged = evidence(direct_vm, direct_charlie, "challenged", github_author_id=2)
    late = evidence(direct_vm, direct_owner, "late", github_author_id=3)
    direct_vm.warp(T_REGISTER)
    direct_vm.sender = direct_alice
    v6.register_batch([raw(ready), raw(challenged), raw(late)])
    direct_vm.warp(T_JUDGE)
    judge6(v6, direct_vm, direct_bob, ready)
    judge6(v6, direct_vm, direct_bob, challenged)
    direct_vm.sender = direct_charlie
    v6.challenge("challenged", "This result restates an existing lemma without any new argument at all.")
    direct_vm.warp(T_SETTLE)
    judge6(v6, direct_vm, direct_bob, late)  # deadline after T_SETTLE: window still open
    direct_vm.sender = direct_bob
    items = [[d["id"], d["head"], merge_sha(d["id"])] for d in [challenged, ready, late]]
    out = v6.confirm_merge_batch(items)
    assert [o["outcome"] for o in out] == ["failed", "applied", "failed"]
    assert out[0]["error"] == "not approved or stale head" and out[2]["error"] == "dispute window open or unresolved"
    assert [v6.get(k)["status"] for k in ["challenged", "ready", "late"]] == ["challenged", "credited", "provisional"]
    fin = v6.finalize_batch([["challenged", 1], ["late", 0], ["ready", 0]])
    assert [o["outcome"] for o in fin] == ["failed", "failed", "already_done"]
    records = v6.get_batch_records(["challenged", "late", "nope"])
    assert records[0]["failures"]["confirm_merge"]["error"] == "not approved or stale head"
    assert records[0]["failures"]["finalize"]["error"] == "dispute window open or unresolved"
    assert records[2] == {"id": "nope", "record": None, "failures": {}}
    # A later success clears the held failure.
    direct_vm.warp("2026-12-13T00:00:00+00:00")
    assert v6.confirm_merge_batch([items[2]])[0]["outcome"] == "applied"
    assert v6.get_batch_failure("confirm_merge", "late") == {}


def test_single_and_batch_paths_interoperate(v6, direct_vm, direct_alice, direct_bob, direct_owner, direct_charlie):
    batched = evidence(direct_vm, direct_owner, "batched", github_author_id=1)
    single = evidence(direct_vm, direct_charlie, "single", github_author_id=2)
    direct_vm.warp(T_REGISTER)
    direct_vm.sender = direct_alice
    v6.register_batch([raw(batched)])
    v6.register(raw(single))
    direct_vm.warp(T_JUDGE)
    judge6(v6, direct_vm, direct_bob, batched)
    judge6(v6, direct_vm, direct_bob, single)
    direct_vm.warp(T_SETTLE)
    direct_vm.sender = direct_bob
    assert v6.finalize("batched", 0)["status"] == "approved"
    assert v6.finalize_batch([["single", 0]])[0]["result"]["status"] == "approved"
    assert v6.confirm_merge("batched", batched["head"], merge_sha("batched"))["status"] == "credited"
    assert v6.confirm_merge_batch([["single", single["head"], merge_sha("single")]])[0]["result"]["status"] == "credited"
    # Each path recognises the other's work as done.
    assert v6.confirm_merge_batch([["batched", batched["head"], merge_sha("batched")]])[0]["outcome"] == "already_done"
    assert v6.confirm_merge("single", single["head"], merge_sha("single"))["status"] == "credited"
    direct_vm.sender = direct_alice
    assert v6.register_batch([raw(single)])[0]["outcome"] == "already_registered"
    with direct_vm.expect_revert("duplicate or invalid contribution id"):
        v6.register(raw(batched))


def test_whole_batch_rejections_are_only_shape_size_and_caller(v6, direct_vm, direct_alice, direct_bob, direct_owner):
    assert v6.get_batch_limits() == {"max_items": 12, "max_register_bytes": 262144, "failure_slots": 64}
    direct_vm.sender = direct_alice
    for bad in [[], "x", [raw({})] * 13]:
        with direct_vm.expect_revert("batch of 1..12 items required"):
            v6.register_batch(bad)
    with direct_vm.expect_revert("batch evidence exceeds 262144 bytes"):
        v6.register_batch(["x" * 70000] * 4)
    with direct_vm.expect_revert("merge executor required"):
        v6.confirm_merge_batch([["a", "b", "c"]])
    with direct_vm.expect_revert("consensus executor required"):
        v6.finalize_batch([["a", 0]])
    direct_vm.sender = direct_bob
    with direct_vm.expect_revert("trusted verifier required"):
        v6.register_batch([raw(evidence(direct_vm, direct_owner, "x"))])
    # Malformed items fail on their own.
    out = v6.confirm_merge_batch([["a"], "b", ["unknown", "h", "m"]])
    assert [o["error"] for o in out] == ["batch item must be [key, head, merge_commit]"] * 2 + ["unknown contribution"]
    out = v6.finalize_batch([["a", "0"], ["unknown", 0]])
    assert [o["error"] for o in out] == ["batch item must be [key, expected_round]", "unknown contribution"]
    with direct_vm.expect_revert("batch of 1..12 ids required"):
        v6.get_batch_records([])


def test_failure_store_is_bounded(v6, direct_vm, direct_bob):
    direct_vm.sender = direct_bob
    for start in range(0, 72, 12):
        v6.finalize_batch([[f"missing-{i}", 0] for i in range(start, start + 12)])
    slots = failure_slots(v6)
    assert len(slots) == 64
    assert v6.get_batch_failure("finalize", "missing-7") == {} and v6.get_batch_failure("finalize", "missing-8")["error"] == "unknown contribution"
    assert len(json.loads(store(v6).extra_state["batch:failure:order"])) == 64


# ---------------------------------------------------------------- review follow-ups


def test_migration_gate_precedes_shape_checks_like_register(v6, direct_vm, direct_alice):
    store(v6).migration_complete = False
    direct_vm.sender = direct_alice
    for bad in [[], ["x" * 70000] * 4]:
        with direct_vm.expect_revert("read-only"):
            v6.register_batch(bad)


def test_finalize_already_done_rebuilds_the_finalize_result(ms, direct_vm, direct_alice, direct_bob, direct_owner, direct_charlie):
    c = ms()
    fin, _, _ = drive(c, direct_vm, direct_alice, direct_bob, direct_owner, direct_charlie, batch=True)
    again = [o["result"] for o in c.finalize_batch(FINALIZE)]
    assert again[0] == fin[0] and "reason" in again[0]
    assert again[1] == {"id": "a1", "status": "credited", "credited_by": "confirm_merge"}


def test_prior_art_milestone_with_auto_settled_reserve_matches_single(direct_vm, direct_deploy, direct_alice, direct_bob, direct_owner):
    from test_prior_art import BASE, T0, at, pa_ledger
    from test_federation import provenance, source

    def run(batch):
        at(direct_vm, T0)
        c, _ = pa_ledger(direct_vm, direct_deploy, direct_alice, direct_bob)
        from test_research_v6 import NEW_POLICY
        data = evidence(direct_vm, direct_owner, "summit-proof", policy=NEW_POLICY, statement_hash=BASE["statement_hash"], provenance=provenance(source()))
        direct_vm.sender = direct_alice
        if batch:
            assert c.register_batch([raw(data)])[0]["outcome"] == "registered"
        else:
            c.register(raw(data))
        at(direct_vm, T0 + 100)
        judge6(c, direct_vm, direct_bob, data, scores=(2, 2, 2))
        at(direct_vm, T0 + 1000)
        direct_vm.sender = direct_bob
        item = ["summit-proof", data["head"], merge_sha("summit-proof")]
        result = c.confirm_merge_batch([item])[0]["result"] if batch else c.confirm_merge(*item)
        return result, snapshot(c), c

    single, single_state, _ = run(False)
    batched, batched_state, c = run(True)
    assert batched == single and batched_state == single_state
    assert int(batched["prior_art_paid"]) > 0 and batched["milestone_id"] == BASE["id"] and batched["reserve_settled"] is True
    assert c.get_impact("summit-proof")["status"] == "settled"


def two_judged(c, vm, verifier, executor, owner, charlie, keys=("k1", "k2")):
    datas = [evidence(vm, who, key, github_author_id=i + 1) for i, (key, who) in enumerate(zip(keys, [owner, charlie]))]
    vm.warp(T_REGISTER)
    vm.sender = verifier
    c.register_batch([raw(d) for d in datas])
    vm.warp(T_JUDGE)
    for d in datas:
        judge6(c, vm, executor, d)
    vm.warp(T_SETTLE)
    vm.sender = executor
    return datas


def test_active_attribution_gate_fails_before_any_write_in_both_paths(v6, direct_vm, direct_alice, direct_bob, direct_owner, direct_charlie):
    k1, k2 = two_judged(v6, direct_vm, direct_alice, direct_bob, direct_owner, direct_charlie)
    # Unreachable through public calls (a case needs a credited target); forced to prove the gate writes nothing.
    store(v6).attribution_active["k1"] = "case-x"
    store(v6).attribution_cases["case-x"] = json.dumps({"status": "reviewing"})
    before = v6.get("k1")
    out = v6.confirm_merge_batch([["k1", k1["head"], merge_sha("k1")], ["k2", k2["head"], merge_sha("k2")]])
    assert [o["outcome"] for o in out] == ["failed", "applied"]
    assert out[0]["error"] == "active attribution case blocks impact routing" and out[0]["internal"] is False
    assert v6.get("k1") == before and list(store(v6).credited_order) == ["k2"]
    assert k1["statement_hash"] not in store(v6).fingerprints and v6.get_points(address(direct_owner))["points"] == "0"
    with direct_vm.expect_revert("active attribution case blocks impact routing"):
        v6.confirm_merge("k1", k1["head"], merge_sha("k1"))
    assert v6.get("k1") == before


def test_internal_check_error_is_isolated_and_marked(v6, direct_vm, direct_alice, direct_bob, direct_owner, direct_charlie):
    _, k2 = two_judged(v6, direct_vm, direct_alice, direct_bob, direct_owner, direct_charlie)
    store(v6).records["broken"] = json.dumps({"status": "approved"})
    before = snapshot(v6)
    out = v6.confirm_merge_batch([["broken", "a" * 40, "b" * 40], ["k2", k2["head"], merge_sha("k2")]])
    assert [o["outcome"] for o in out] == ["failed", "applied"]
    assert out[0]["internal"] is True and out[0]["error"] == "internal check error: KeyError"
    after = snapshot(v6)
    assert after["records"]["broken"] == before["records"]["broken"]
    assert list(store(v6).credited_order) == ["k2"]
    fin = v6.finalize_batch([["broken", 0], ["k1", 0]])
    assert fin[0]["internal"] is True and fin[1]["outcome"] == "applied"


def test_held_failures_stop_showing_once_the_record_moves_on(v6, direct_vm, direct_alice, direct_bob, direct_owner, direct_charlie):
    first = evidence(direct_vm, direct_owner, "first", github_author_id=1)
    blocked = evidence(direct_vm, direct_charlie, "blocked", github_author_id=1)
    direct_vm.warp(T_REGISTER)
    direct_vm.sender = direct_alice
    out = v6.register_batch([raw(first), raw(blocked)])
    lookup = out[1]["lookup"]
    assert v6.get_batch_failure("register", lookup)["error"].startswith("one active contribution")
    direct_vm.warp(T_JUDGE)
    judge6(v6, direct_vm, direct_bob, first)
    direct_vm.sender = direct_bob
    item = ["first", first["head"], merge_sha("first")]
    assert v6.confirm_merge_batch([item])[0]["error"] == "dispute window open or unresolved"
    assert v6.get_batch_records(["first"])[0]["failures"]["confirm_merge"]["record"] == {"status": "provisional", "round": 0}
    direct_vm.warp(T_SETTLE)
    assert v6.confirm_merge(*item)["status"] == "credited"                     # single path, no batch write
    assert "batch:failure:confirm_merge:first" in store(v6).extra_state
    assert v6.get_batch_failure("confirm_merge", "first") == {}
    assert v6.get_batch_records(["first"])[0]["failures"] == {}
    direct_vm.sender = direct_alice
    v6.register(raw(blocked))                                                  # the author slot is free again
    assert v6.get_batch_failure("register", lookup) == {}


def test_planted_id_leaves_nothing_beside_the_victim(v6, direct_vm, direct_alice, direct_owner, direct_charlie):
    victim = evidence(direct_vm, direct_owner, "victim", github_author_id=1)
    planted = evidence(direct_vm, direct_charlie, "victim", github_author_id=2, claim="A different claim reusing the victim's contribution id to plant a failure.")
    direct_vm.sender = direct_alice
    v6.register(raw(victim))
    out = v6.register_batch([raw(planted)])
    assert out[0]["error"] == "duplicate or invalid contribution id" and out[0]["lookup"] == "sha256:" + sha256(raw(planted).encode()).hexdigest()
    assert not any(k.endswith(":victim") for k in failure_slots(v6))
    assert v6.get_batch_records(["victim"])[0]["failures"] == {}
    assert v6.get_batch_failure("register", "victim") == {}
    assert v6.get_batch_failure("register", out[0]["lookup"])["error"] == "duplicate or invalid contribution id"


def test_ring_holds_live_entries_after_clears(v6, direct_vm, direct_alice, direct_bob, direct_owner, direct_charlie):
    k1, _ = two_judged(v6, direct_vm, direct_alice, direct_bob, direct_owner, direct_charlie)
    direct_vm.warp(T_JUDGE)
    assert v6.finalize_batch([["k1", 0]])[0]["outcome"] == "failed"
    direct_vm.warp(T_SETTLE)
    assert v6.finalize_batch([["k1", 0]])[0]["outcome"] == "applied"
    order = json.loads(store(v6).extra_state["batch:failure:order"])
    assert order == [] and failure_slots(v6) == {}
    for start in range(0, 64, 12):
        v6.finalize_batch([[f"missing-{i}", 0] for i in range(start, min(start + 12, 64))])
    assert len(failure_slots(v6)) == 64 and v6.get_batch_failure("finalize", "missing-0")["error"] == "unknown contribution"


def test_failures_carry_contract_time(v6, direct_vm, direct_bob):
    direct_vm.warp(T_SETTLE)
    direct_vm.sender = direct_bob
    out = v6.finalize_batch([["missing", 0]])
    stamp = int(datetime.fromisoformat(T_SETTLE).timestamp())
    assert out[0]["at"] == stamp and v6.get_batch_failure("finalize", "missing")["at"] == stamp


def test_views_tolerate_planted_entries_missing_fields(v6, direct_vm, direct_bob):
    extra = store(v6).extra_state
    extra["batch:failure:confirm_merge:k"] = json.dumps({"error": "x"})
    extra["batch:failure:register:sha256:abc"] = json.dumps({"error": "y"})
    extra["batch:failure:finalize:k"] = "not json"
    assert v6.get_batch_failure("confirm_merge", "k") == {"error": "x"}
    assert v6.get_batch_failure("register", "sha256:abc") == {"error": "y"}
    assert v6.get_batch_failure("finalize", "k") == {}
    assert v6.get_batch_records(["k"])[0]["failures"] == {"confirm_merge": {"error": "x"}}


def test_malformed_items_never_share_a_claim_slot(v6, direct_vm, direct_alice, direct_bob, direct_owner, direct_charlie):
    late, _ = two_judged(v6, direct_vm, direct_alice, direct_bob, direct_owner, direct_charlie, keys=("late", "other"))
    direct_vm.warp(T_JUDGE)
    item = ["late", late["head"], merge_sha("late")]
    assert v6.confirm_merge_batch([item])[0]["error"] == "dispute window open or unresolved"
    assert v6.finalize_batch([["late", 0]])[0]["error"] == "dispute window open or unresolved"
    bad = v6.confirm_merge_batch(["late", ["late"]])
    bad += v6.finalize_batch(["late", ["late", "0"]])
    assert all(o["lookup"].startswith("sha256:") for o in bad)
    held = v6.get_batch_records(["late"])[0]["failures"]
    assert held["confirm_merge"]["error"] == held["finalize"]["error"] == "dispute window open or unresolved"
