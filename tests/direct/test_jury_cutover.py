"""Opt-in jury build running over populated, unchanged V6 storage in the direct VM."""
from hashlib import sha256
import json
from pathlib import Path
import runpy
from unittest.mock import patch

import pytest

from test_open_research import evidence
from test_parallel_juries import Chain
from test_research_v6 import (UPGRADER, after_deadline, chain_root, config6, fresh, judge6,
                              load_in_place, merge6, pages_for, predecessor_hook, raw,
                              root_code, submit6, v5_ledger)


STALE = "The original signed PR head can no longer be merged."


@pytest.fixture(scope="module")
def upgrade_sources(tmp_path_factory):
    directory = tmp_path_factory.mktemp("cutover")
    runpy.run_path("scripts/build_jury_pilot.py")["build"](directory / "upgrade", compatible=True)
    (directory / "ledger.py").write_bytes(Path("contracts/research_v6.py").read_bytes())
    (directory / "jury.py").write_bytes((directory / "upgrade" / "jury.py").read_bytes())
    return directory


@pytest.fixture
def old(upgrade_sources, direct_vm, direct_deploy, direct_alice, direct_bob, direct_charlie):
    return Chain(upgrade_sources, direct_vm, direct_deploy, direct_alice, direct_bob, direct_charlie,
                 config=config6(direct_alice, direct_bob))


def cold(c):
    from genlayer.py.types import Address
    return c.vm.prank(Address(UPGRADER))


def upgrade(c):
    path = c.path / "upgrade" / "ledger.py"
    code = path.read_bytes()
    with cold(c):
        state = c.main.upgrade_code(code, sha256(code).hexdigest())
    assert state["code_revision"] == "2" and root_code() == code
    c.accounts[c.ledger] = c.vm._storage, load_in_place(c.vm, path)
    assert c.main.get_upgrade_state()["current_code_hash"] == state["current_code_hash"]
    assert c.main.jury_config() == {}


def switch(c, enabled):
    with cold(c):
        return c.main.set_jury_intake(enabled)


def enroll(c, key, author, **changes):
    ledger = c.main
    e = evidence(c.vm, c.contributor, key, github_author_id=author, **changes)
    with c.vm.prank(c.verifier):
        ledger.register_jury(raw(e))
    return e


def settle_serial(c, e):
    judge6(c.main, c.vm, c.executor, e)
    after_deadline(c.main, c.vm, e["id"])
    return merge6(c.main, c.vm, c.executor, e)


def test_jury_settlement_matches_current_views_without_writes(old):
    c = old
    upgrade(c)
    c.configure()
    switch(c, True)

    def snapshot(key):
        ledger = c.main
        expected = {"get_config": ledger.get_config(), "jury_config": ledger.jury_config(),
                    "jury_enrolled": ledger.jury_enrolled(key), "jury_assignment": ledger.jury_assignment(key),
                    "get": ledger.get(key)}
        with patch.object(c.vm._storage, "do_write", side_effect=AssertionError("unexpected settlement write")):
            result = ledger.jury_settlement(key)
        assert result == expected
        return result

    with c.vm.expect_revert("unknown contribution"):
        c.main.jury_settlement("unknown")
    c.register("serial", 1)
    assert snapshot("serial")["jury_enrolled"] is False
    e = enroll(c, "review", 2)
    assert snapshot("review")["jury_enrolled"] is True
    assignment = c.assign(e)
    assert snapshot("review")["jury_assignment"] == assignment
    c.vote(e)
    c.accept(e)
    assert snapshot("review")["get"]["status"] == "provisional"
    c.main.challenge("review", "A related contribution appears to claim the same result.")
    changed = snapshot("review")
    assert changed["get"]["status"] == "challenged" and changed["get"]["round"] == 1
    c.main.begin_adjudication("review", 1)
    judge6(c.main, c.vm, c.executor, e, upheld=False)
    after_deadline(c.main, c.vm, "review")
    merge6(c.main, c.vm, c.executor, e)
    assert snapshot("review")["get"]["status"] == "credited"


def test_upgrade_preserves_points_ratchets_open_challenges_and_submitted_claims(old):
    c = old
    rung = submit6(c.main, c.vm, c.verifier, c.contributor, "rung", value=38000)
    receipt = settle_serial(c, rung)
    pending = c.register("pending", 2)
    disputed = c.register("appeal", 3)
    judge6(c.main, c.vm, c.executor, disputed)
    c.main.challenge("appeal", "The earlier solution was omitted from the original proof.")
    c.main.begin_adjudication("appeal", 1)

    def snapshot():
        return (c.main.list_contribution_summaries(0, 64), c.main.get_points(rung["wallet"]),
                c.main.get_impact("rung"), c.main.list_ratchets(), c.main.get_config(), c.main.get_migration())

    original = snapshot()
    upgrade(c)
    assert snapshot() == original
    c.configure()
    assert snapshot() == original
    with c.vm.expect_revert("open intake"):
        enroll(c, "too-early", 4)
    assert c.main.index_jury_history(16)["indexed_records"] == 1
    with c.vm.expect_revert("drain and index"):
        switch(c, True)
    for key in ("pending", "appeal", "rung"):
        assert not c.main.jury_enrolled(key)
        assert c.main.jury_candidate(key) == {}
    with c.vm.expect_revert("complete jury candidate"):
        c.use(c.pool).reserve(c.ledger, "pending")
    with c.vm.expect_revert("duplicate or invalid contribution id"):
        with c.vm.prank(c.verifier):
            c.main.register_jury(raw(pending))
    assert judge6(c.main, c.vm, c.executor, disputed, accept=False, upheld=True)["accept"] is False
    after_deadline(c.main, c.vm, "appeal")
    assert c.main.finalize("appeal", 1)["status"] == "rejected"
    assert settle_serial(c, pending)["status"] == "credited"
    assert merge6(c.main, c.vm, c.executor, rung) == receipt
    assert c.main.index_jury_history(2)["indexed_credits"] == 0
    with c.vm.expect_revert("drain and index"):
        switch(c, True)
    assert c.main.index_jury_history(2)["indexed_credits"] == 2
    # A serial registration between the last page and activation invalidates readiness.
    c.register("late", 4)
    with c.vm.expect_revert("drain and index"):
        switch(c, True)
    c.main.release_unadjudicated("late", STALE)
    c.main.index_jury_history(1)
    assert switch(c, True)["enabled"]
    assert c.main.get_points(rung["wallet"])["total_awarded"] == "450"


def test_only_cold_single_ledger_cutover_allows_bounded_authenticated_indexing(old):
    c = old
    upgrade(c)
    c.override[c.pool, "members"] = [c.ledger, "0x" + "e" * 40]
    with c.vm.expect_revert("pool membership"):
        c.configure()
    c.override.clear()
    c.configure()
    with c.vm.expect_revert("already fixed"):
        c.configure()
    with c.vm.expect_revert("cold upgrader"):
        c.main.set_jury_intake(True)
    with c.vm.prank(c.verifier), c.vm.expect_revert("executor or cold"):
        c.main.index_jury_history(1)
    for limit in (-1, 0, 17):
        with c.vm.expect_revert("page limit"):
            c.main.index_jury_history(limit)
    switch(c, True)
    with c.vm.expect_revert("pause jury intake"):
        c.main.index_jury_history(16)
    with c.vm.expect_revert("open intake"):
        enroll(c, "not-formal", 1, note=True, kind="counterexample")
    serial = c.register("serial-note", 1, note=True, kind="counterexample")
    assert not c.main.jury_enrolled(serial["id"])
    with c.vm.expect_revert("earlier related claim"):
        enroll(c, "other", 2, artifact_path="research/artifacts/serial-note.json")


@pytest.mark.parametrize("when", ["before", "after"])
def test_expired_serial_draw_blocks_each_exact_fingerprint_on_jury_route(old, when):
    c = old
    if when == "after":
        upgrade(c)
        c.configure()
        switch(c, True)
    original = c.register("serial", 1)
    judge6(c.main, c.vm, c.executor, original)
    c.main.release_unmerged("serial", STALE)
    if when == "before":
        upgrade(c)
        c.configure()
        c.main.index_jury_history(1)
        switch(c, True)
    for fields in (("statement_hash",), ("bundle_hash", "proof"), ("artifact_hash",)):
        with c.vm.expect_revert("prior review of exact content"):
            enroll(c, "second", 2, **{k: original[k] for k in fields})
    # Original V6 can still accept an expired serial claim subject to its merit ceiling.
    assert c.register("serial-again", 1, statement_hash=original["statement_hash"])


def test_shared_locks_survive_pause_and_no_route_can_redraw_expired_jury(old):
    c = old
    upgrade(c)
    c.configure()
    switch(c, True)
    serial = c.register("serial", 1)
    for field in ("artifact_hash", "proposition_hash", "artifact_path"):
        with c.vm.expect_revert("earlier related claim"):
            enroll(c, "blocked", 3, **{field: serial[field]})
    enrolled = enroll(c, "enrolled", 2)
    assert switch(c, False)["pending"] == 1
    with c.vm.expect_revert("open intake"):
        enroll(c, "closed", 3)
    with c.vm.expect_revert("initial review requires"):
        c.main.adjudicate("enrolled", 0, raw(enrolled))
    for field in ("artifact_hash", "proposition_hash", "artifact_path"):
        with c.vm.expect_revert("earlier related claim"):
            c.register("blocked", 3, **{field: enrolled[field]})
    for method, args in (("rotate_policy", ("f" * 64, "{}", 0)), ("freeze_upgrades", ()),
                         ("retire_milestone", ("unused", STALE))):
        with cold(c), c.vm.expect_revert("drain enrolled"):
            getattr(c.main, method)(*args)
    c.assign(enrolled)
    c.vote(enrolled)
    c.accept(enrolled)
    c.main.release_unmerged("enrolled", STALE)
    assert c.main.jury_cutover()["pending"] == 0
    for fields in (("statement_hash",), ("bundle_hash", "proof"), ("artifact_hash",)):
        with c.vm.expect_revert("prior review of exact content"):
            c.register("serial-bypass", 3, **{k: enrolled[k] for k in fields})
    assert c.main.index_jury_history(16)["indexed_records"] == 0
    c.main.release_unadjudicated("serial", STALE)
    c.main.index_jury_history(16)
    switch(c, True)
    with c.vm.expect_revert("prior review of exact content"):
        enroll(c, "jury-bypass", 3, artifact_hash=enrolled["artifact_hash"])


def test_stale_jury_release_cannot_cross_a_challenge_or_completed_appeal(old):
    c = old
    upgrade(c)
    c.configure()
    switch(c, True)
    e = enroll(c, "pending", 1)
    c.assign(e)
    c.vote(e)
    c.accept(e)
    c.main.challenge("pending", "An earlier proof already solved this exact proposition.")
    challenged = c.main.get("pending")
    with c.vm.expect_revert("stale jury release"):
        c.main.release_unmerged("pending", STALE)
    with c.vm.expect_revert("unresolved challenge"):
        c.main.release_jury_unmerged("pending", 1, STALE)
    assert c.main.get("pending") == challenged
    c.main.begin_adjudication("pending", 1)
    judge6(c.main, c.vm, c.executor, e, upheld=False)
    with c.vm.expect_revert("stale jury release"):
        c.main.release_unmerged("pending", STALE)
    after_deadline(c.main, c.vm, "pending")
    assert c.main.finalize("pending", 1)["status"] == "approved"
    with c.vm.expect_revert("stale jury release"):
        c.main.release_unmerged("pending", STALE)
    with c.vm.expect_revert("stale jury release"):
        c.main.release_jury_unmerged("pending", 2, STALE)
    with c.vm.prank(c.verifier), c.vm.expect_revert("merge executor"):
        c.main.release_jury_unmerged("pending", 1, STALE)
    assert c.main.jury_cutover()["pending"] == 1
    c.main.release_jury_unmerged("pending", 1, STALE)
    assert c.main.get("pending")["status"] == "expired"
    assert c.main.jury_cutover()["pending"] == 0


def test_original_serial_release_still_handles_challenged_work(old):
    c = old
    upgrade(c)
    c.configure()
    switch(c, True)
    e = c.register("serial", 1)
    judge6(c.main, c.vm, c.executor, e)
    c.main.challenge("serial", "An earlier proof already solved this exact proposition.")
    with c.vm.expect_revert("enrolled jury appeal round required"):
        c.main.release_jury_unmerged("serial", 1, STALE)
    c.main.release_unmerged("serial", STALE)
    assert c.main.get("serial")["status"] == "expired"


def test_marked_pair_drains_through_serial_appeal_and_replay_safe_merge(old):
    c = old
    upgrade(c)
    c.configure()
    switch(c, True)
    a, b = [evidence(c.vm, c.contributor, key, github_author_id=i) for i, key in enumerate(("alpha", "beta"), 1)]
    data = [raw(a), raw(b)]
    with c.vm.expect_revert("trusted verifier"):
        c.main.register_jury_pair(data)
    with c.vm.prank(c.verifier):
        with c.vm.expect_revert("pair"):
            c.main.register_jury_pair(data + [data[0]])
        c.main.register_jury_pair(data)
    assert all(c.main.jury_enrolled(e["id"]) for e in [a, b])
    assert switch(c, False)["pending"] == 2
    keys = ["alpha", "beta"]
    c.use(c.pool).reserve_pair(c.ledger, keys)
    c.main.assign_pair(keys, data)
    c.vote(b)
    c.vote(a)
    c.main.accept_pair(keys, data)
    assert c.main.jury_cutover()["pending"] == 2
    c.main.challenge("beta", "An earlier proof already solved this exact proposition.")
    c.main.begin_adjudication("beta", 1)
    judge6(c.main, c.vm, c.executor, b, accept=False, upheld=True)
    after_deadline(c.main, c.vm, *keys)
    assert c.main.finalize("beta", 1)["status"] == "rejected"
    assert c.main.jury_cutover()["pending"] == 1
    result = merge6(c.main, c.vm, c.executor, a)
    assert merge6(c.main, c.vm, c.executor, a) == result
    assert c.main.jury_cutover()["pending"] == 0
    assert c.main.get_points(a["wallet"])["total_awarded"] == "225"
    with c.vm.expect_revert("drain and index"):
        switch(c, True)
    c.main.index_jury_history(3)
    assert switch(c, True)["enabled"]


def test_history_pages_use_credit_order_for_out_of_window_predecessor(old):
    c = old
    latest = c.register("first-registered", 1)
    earlier = c.register("second-registered", 2, proposition_hash=latest["proposition_hash"])
    settle_serial(c, earlier)
    settle_serial(c, latest)
    for i in range(50):
        settle_serial(c, c.register(f"later-{i}", i + 3))
    upgrade(c)
    c.configure()
    before = c.main.jury_cutover()
    for _ in range(7):
        state = c.main.index_jury_history(16)
        assert 0 < (state["indexed_records"] + state["indexed_credits"]
                    - before["indexed_records"] - before["indexed_credits"]) <= 16
        before = state
    assert state["indexed_records"] == state["indexed_credits"] == 52
    switch(c, True)
    fresh = enroll(c, "compare", 53, proposition_hash=latest["proposition_hash"])
    c.assign(fresh)
    review = c.main.jury_review("compare", raw(fresh))
    assert [row["id"] for row in review["material"]["data"]["prior"]] == [
        *[f"later-{i}" for i in range(50)], "first-registered"]


def test_explicit_unused_release_can_rebase_but_assignment_can_never_be_released(old):
    c = old
    unused = c.register("unused", 1)
    c.main.release_unadjudicated("unused", STALE)
    upgrade(c)
    c.configure()
    c.main.index_jury_history(1)
    switch(c, True)
    same = {k: unused[k] for k in ("artifact_hash", "proof", "bundle_hash", "statement_hash")}
    enroll(c, "reserved", 1, **same)
    c.use(c.pool).reserve(c.ledger, "reserved")
    c.main.release_unadjudicated("reserved", STALE)
    c.use(c.pool).release_unassigned(c.ledger, "reserved")
    switch(c, False)
    c.main.index_jury_history(1)
    switch(c, True)
    fresh = enroll(c, "rebased", 1, **same)
    c.assign(fresh)
    with c.vm.expect_revert("jury draw already committed"):
        c.main.release_unadjudicated("rebased", STALE)
    c.main.release_unmerged("rebased", STALE)
    assert c.main.jury_assignment("rebased")["status"] == "closed"
    with c.vm.expect_revert("prior review of exact content"):
        c.register("fallback", 2, artifact_hash=unused["artifact_hash"])


def test_real_v5_inheritance_including_notes_pending_fences_and_unpaid_impact(v5_ledger, old):
    c = old
    pages = pages_for(v5_ledger)
    config = config6(c.verifier, c.executor, paged_predecessor={
        "chain_id": 61999, "address": v5_ledger["address"], "count": v5_ledger["count"],
        "pages": len(pages), "root": chain_root(v5_ledger, pages)})
    # Use the same source path so the pool and juries stay bound to the ledger.
    native = fresh(c.vm, c.deploy, c.path / "pilot_ledger.py", config, hook=predecessor_hook(v5_ledger, {"calls": []}))
    c.accounts[c.ledger] = c.vm._storage, native
    c.vm.sender = c.verifier
    for i, page in enumerate(pages):
        native.import_page(i, page)
    c.vm._gl_call_hook = c.read
    c.vm.sender = c.executor
    before = c.main.list_contribution_summaries(0, 64)
    impact = c.main.get_impact("unsettled")
    upgrade(c)
    c.configure()
    for _ in range(5):
        state = c.main.index_jury_history(16)
    assert state["indexed_records"] == 45 and state["indexed_credits"] == 24
    switch(c, True)
    assert c.main.list_contribution_summaries(0, 64) == before
    assert c.main.get_impact("unsettled") == impact
    for wallet, points in v5_ledger["points"].items():
        assert c.main.get_points(wallet) == points
    assert c.main.get_inheritance("note-a")["inherited"]
    with c.vm.expect_revert("prior review of exact content"):
        enroll(c, "other", 999, artifact_hash=c.main.get("pending-fence")["evidence"]["artifact_hash"])


@pytest.mark.parametrize("field", ["proposition_hash", "artifact_hash", "artifact_path"])
def test_incomplete_legacy_history_never_enables_jury_intake(old, field):
    c = old
    settle_serial(c, c.register("legacy", 1))
    # Simulate an unknown older header shape. Every supported V6 import
    # includes all of these fields, but missing history must never be skipped.
    stored = json.loads(c.main.records["legacy"])
    del stored["evidence"][field]
    c.main.records["legacy"] = raw(stored)
    upgrade(c)
    c.configure()
    with c.vm.expect_revert("incomplete historical conflict data"):
        c.main.index_jury_history(16)
    with c.vm.expect_revert("drain and index"):
        switch(c, True)
    assert c.register("serial-service", 2)


def test_missing_prior_card_blocks_intake_without_changing_serial_credit(old):
    c = old
    settle_serial(c, c.register("earlier", 1))
    del c.main.prior_cards["earlier"]
    upgrade(c)
    c.configure()
    assert c.main.index_jury_history(1)["indexed_records"] == 1
    with c.vm.expect_revert("invalid native credit history"):
        c.main.index_jury_history(16)
    assert c.main.jury_cutover()["indexed_credits"] == 0
    with c.vm.expect_revert("drain and index"):
        switch(c, True)
    assert c.main.get("earlier")["status"] == "credited"
    assert c.register("new-serial", 2)


def adopt(c, e):
    with cold(c):
        return c.main.adopt_serial_claim(e["id"], sha256(raw(e).encode()).hexdigest())


def test_adoption_is_cold_cursor_bound_and_only_for_existing_serial_registrations(old):
    c = old
    settle_serial(c, c.register("terminal", 1))
    e = c.register("pending", 2)
    later = c.register("later", 3)
    before = c.main.get("pending")
    upgrade(c)
    c.configure()
    late = c.register("post-config", 4)
    assert c.main.index_jury_history(1)["indexed_records"] == 1
    with c.vm.expect_revert("stopped historical serial cursor"):
        adopt(c, e)  # The previous page stopped at its limit, not the live registration.
    c.main.index_jury_history(16)
    assert c.main.jury_serial_holds() == {"blocked": "pending", "held": {}}
    with c.vm.expect_revert("cold upgrader"):
        c.main.adopt_serial_claim("pending", before["digest"])
    with c.vm.expect_revert("stopped historical serial cursor"):
        adopt(c, later)
    with cold(c), c.vm.expect_revert("exact pending serial"):
        c.main.adopt_serial_claim("pending", "a" * 64)
    assert adopt(c, e) == {"blocked": "", "held": {"pending": before["digest"]}}
    assert c.main.get("pending") == before
    assert c.main.jury_cutover()["indexed_records"] == 2
    with c.vm.expect_revert("stopped historical serial cursor"):
        adopt(c, e)
    c.main.index_jury_history(16)
    assert set(adopt(c, later)["held"]) == {"pending", "later"}
    c.main.index_jury_history(16)
    with c.vm.expect_revert("stopped historical serial cursor"):
        adopt(c, late)
    with c.vm.expect_revert("drain and index"):
        switch(c, True)


@pytest.mark.parametrize("phase", ["pre-enable", "enabled", "paused"])
def test_held_serial_keeps_locks_and_recovers_on_original_journal_route(old, phase):
    c = old
    e = c.register("pending", 1)
    upgrade(c)
    c.configure()
    c.main.index_jury_history(16)
    adopt(c, e)
    assert not c.main.jury_enrolled("pending")
    assert c.main.jury_candidate("pending") == {}
    with c.vm.expect_revert("complete jury candidate"):
        c.use(c.pool).reserve(c.ledger, "pending")
    if phase != "pre-enable":
        switch(c, True)
    if phase == "paused":
        switch(c, False)
    for route in ([Chain.register, enroll] if phase == "enabled" else [Chain.register]):
        for field in ("artifact_hash", "proposition_hash", "artifact_path"):
            with c.vm.expect_revert("earlier related claim"):
                route(c, "other", 2, **{field: e[field]})
        with c.vm.expect_revert("unresolved adjudication"):
            route(c, "other", 2, statement_hash=e["statement_hash"])
        with c.vm.expect_revert("one active contribution"):
            route(c, "other", 1)
    if phase == "enabled":
        fresh = enroll(c, "independent", 2)
        c.assign(fresh)
        c.vote(fresh)
        c.accept(fresh)
    with c.vm.prank(c.verifier), c.vm.expect_revert("consensus executor"):
        c.main.adjudicate("pending", 0, raw(e))
    judge6(c.main, c.vm, c.executor, e)
    assert "pending" in c.main.jury_serial_holds()["held"]
    with c.vm.expect_revert("earlier related claim"):
        c.register("other", 3, artifact_hash=e["artifact_hash"])
    after_deadline(c.main, c.vm, "pending")
    credit = merge6(c.main, c.vm, c.executor, e)
    assert merge6(c.main, c.vm, c.executor, e) == credit
    assert c.main.get_points(e["wallet"])["total_awarded"] == "225"
    assert c.main.jury_serial_holds() == {"blocked": "", "held": {}}
    if phase != "enabled":
        with c.vm.expect_revert("drain and index"):
            switch(c, True)
        c.main.index_jury_history(1)
        switch(c, True)
    assert enroll(c, "other", 3, proposition_hash=e["proposition_hash"])


def test_adoption_refuses_overlapping_existing_pending_claims_and_later_draw(old):
    c = old
    e = c.register("first", 1)
    b = c.register("second", 2, proposition_hash=e["proposition_hash"])
    upgrade(c)
    c.configure()
    c.main.index_jury_history(16)
    adopt(c, e)
    c.main.index_jury_history(16)
    with c.vm.expect_revert("earlier related claim"):
        adopt(c, b)
    with c.vm.expect_revert("earlier related claim"):
        judge6(c.main, c.vm, c.executor, b)
    with c.vm.expect_revert("drain and index"):
        switch(c, True)
    settle_serial(c, e)
    assert adopt(c, b)["held"] == {"second": c.main.get("second")["digest"]}
    c.main.index_jury_history(16)
    assert switch(c, True)["enabled"]


def test_adopted_serial_review_fence_outlives_expiry_without_changing_other_releases(old):
    c = old
    e = c.register("pending", 1)
    ordinary = c.register("untouched", 2)
    upgrade(c)
    c.configure()
    c.main.index_jury_history(16)
    adopt(c, e)
    with c.vm.expect_revert("adopted serial review"):
        c.main.release_unadjudicated("pending", STALE)
    assert c.main.get("pending")["status"] == "submitted"
    c.main.release_unmerged("pending", STALE)
    assert c.main.jury_serial_holds()["held"] == {}
    with c.vm.expect_revert("adopted serial review"):
        c.main.release_unadjudicated("pending", STALE)
    assert c.main.get("pending")["adjudication_started_round"] == 0
    with c.vm.expect_revert("unresolved adjudication"):
        c.register("unsafe-rebase", 1, statement_hash=e["statement_hash"])
    c.main.release_unmerged("untouched", STALE)
    c.main.release_unadjudicated("untouched", STALE)
    assert c.main.get("untouched")["adjudication_started_round"] == -1
    c.main.index_jury_history(16)
    switch(c, True)
    with c.vm.expect_revert("prior review of exact content"):
        enroll(c, "other", 2, artifact_hash=e["artifact_hash"])
    assert enroll(c, "safe-rebase", 2, statement_hash=ordinary["statement_hash"])


@pytest.mark.parametrize("fault", ["digest", "lock"])
def test_activation_rechecks_held_digest_and_ownership(old, fault):
    c = old
    e = c.register("pending", 1)
    upgrade(c)
    c.configure()
    c.main.index_jury_history(16)
    adopt(c, e)
    if fault == "digest":
        stored = json.loads(c.main.records["pending"])
        stored["digest"] = "f" * 64
        c.main.records["pending"] = raw(stored)
    else:
        c.main.extra_state["jury:artifact:" + e["artifact_hash"]] = "other"
    with c.vm.expect_revert("exact pending serial" if fault == "digest" else "lost serial conflict lock"):
        switch(c, True)
    assert c.main.jury_cutover()["enabled"] is False


def test_activation_rechecks_adopted_status_and_indexes_a_paused_terminal_even_without_a_credit(old):
    c = old
    e = c.register("pending", 1)
    upgrade(c)
    c.configure()
    c.main.index_jury_history(16)
    adopt(c, e)
    judge6(c.main, c.vm, c.executor, e)
    with c.vm.expect_revert("exact pending serial"):
        switch(c, True)
    c.main.challenge("pending", "A prior exact result was missing in the claimed dependency list.")
    with c.vm.expect_revert("exact pending serial"):
        switch(c, True)
    c.main.begin_adjudication("pending", 1)
    judge6(c.main, c.vm, c.executor, e, accept=False, upheld=True)
    after_deadline(c.main, c.vm, "pending")
    assert c.main.finalize("pending", 1)["status"] == "rejected"
    assert c.main.jury_serial_holds()["held"] == {}
    switch(c, True)
    with c.vm.expect_revert("prior review of exact content"):
        enroll(c, "retry", 2, artifact_hash=e["artifact_hash"])


@pytest.mark.parametrize("fault,error", [
    ("provisional", "exact pending serial"), ("challenged", "exact pending serial"),
    ("note", "exact pending serial"), ("vote", "serial claim already reviewed"),
    ("reserved", "serial claim already reserved"), ("lost fence", "intact serial content fence"),
    ("wrong owner", "exact pending serial"), ("assignment", "exact pending serial"),
])
def test_adoption_rejects_nonserial_or_ambiguous_state(old, fault, error):
    c = old
    e = c.register("legacy", 1, **({"note": True, "kind": "counterexample"} if fault == "note" else {}))
    if fault in ("provisional", "challenged"):
        judge6(c.main, c.vm, c.executor, e)
        if fault == "challenged":
            c.main.challenge("legacy", "Missing attribution to a source that already proved this.")
    upgrade(c)
    c.configure()
    c.main.index_jury_history(16)
    if fault == "vote":
        c.override[c.juries[-1], "result"] = {"key": "legacy"}
    if fault == "reserved":
        c.override[c.pool, "reservation"] = {"key": "legacy"}
    if fault == "lost fence":
        del c.main.merit_content["bundle:" + e["bundle_hash"]]
    if fault == "wrong owner":
        c.main.author_active["1"] = "other"
    if fault == "assignment":
        c.main.extra_state["jury:assignment:legacy"] = raw({"status": "assigned"})
    with c.vm.expect_revert(error):
        adopt(c, e)
    assert c.main.jury_cutover()["indexed_records"] == 0
    assert c.main.jury_serial_holds() == {"blocked": "legacy", "held": {}}
