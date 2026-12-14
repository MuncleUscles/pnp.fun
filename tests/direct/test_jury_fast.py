"""Isolated single-ledger shortcut. Direct mode mocks consensus, not transaction rollback."""
from pathlib import Path
import runpy

import pytest

from test_jury_cutover import STALE, adopt, cold, settle_serial, switch, upgrade
from test_open_research import digest, evidence
from test_parallel_juries import Chain
from test_research_v6 import after_deadline, judge6, merge6, raw


class SingleLedger(Chain):
    def add(self, name, source, *args):
        if name == "pool":
            return None  # The shared direct fixture normally deploys one.
        return super().add(name, source, *args)

    def configure(self):
        with cold(self):
            self.main.configure_juries(self.juries)

    def item(self, n, **changes):
        self.use(self.ledger)
        data = evidence(self.vm, self.contributor, "claim-" + str(n), github_author_id=n,
                        wallet="0x" + digest("wallet-" + str(n))[:40])
        return {**data, **changes}

    def admit(self, *items):
        with self.vm.prank(self.verifier):
            return self.main.register_and_assign([raw(e) for e in items])


@pytest.fixture(scope="module")
def fast_sources(tmp_path_factory):
    return build_sources(tmp_path_factory.mktemp("fast"))


def build_sources(path, continuous=False):
    builder = runpy.run_path("scripts/build_jury_fast.py")
    builder["build"](path / "upgrade", continuous=continuous)
    (path / "ledger.py").write_bytes(Path("contracts/research_v6.py").read_bytes())
    (path / "jury.py").write_bytes((path / "upgrade" / "jury.py").read_bytes())
    return path


@pytest.fixture
def original(fast_sources, direct_vm, direct_deploy, direct_alice, direct_bob, direct_charlie):
    return SingleLedger(fast_sources, direct_vm, direct_deploy, direct_alice, direct_bob, direct_charlie, jury_count=4)


@pytest.fixture
def live(original):
    return start(original)


def start(c):
    upgrade(c)
    c.configure()
    switch(c, True)
    return c


@pytest.fixture(scope="module")
def continuous_sources(tmp_path_factory):
    return build_sources(tmp_path_factory.mktemp("continuous"), continuous=True)


@pytest.fixture
def continuous(continuous_sources, direct_vm, direct_deploy, direct_alice, direct_bob, direct_charlie):
    return start(SingleLedger(continuous_sources, direct_vm, direct_deploy, direct_alice, direct_bob,
                              direct_charlie, jury_count=4))


def test_available_does_not_reserve_and_rechecks_prior_content_and_active_peers(continuous):
    c = continuous
    one, two = c.item(1), c.item(2)
    assert c.main.jury_available(raw(one))
    assert c.main.jury_available(raw(one))
    assert c.main.jury_cutover()["pending"] == 0
    c.admit(one)
    assert not c.main.jury_available(raw(one))
    for field in ("statement_hash", "wallet", "pr", "github_author_id", "artifact_hash"):
        assert not c.main.jury_available(raw({**two, field: one[field]})), field
    assert c.main.jury_available(raw(two))
    assert not c.main.jury_available(raw({**two, "policy": digest("different policy")}))
    assert c.main.jury_cutover()["pending"] == 1


def test_continuous_two_shards_limit_each_call_but_allow_four_active(
        continuous_sources, direct_vm, direct_deploy, direct_alice, direct_bob, direct_charlie):
    c = start(SingleLedger(continuous_sources, direct_vm, direct_deploy, direct_alice, direct_bob,
                           direct_charlie, jury_count=2))
    work = [c.item(i) for i in range(1, 5)]
    with c.vm.expect_revert("insufficient free juries"):
        c.admit(*work)
    c.admit(*work[:2])
    c.admit(*work[2:])
    assert all(len(ids) == 2 for ids in c.main.jury_capacity()["active"].values())
    with c.vm.expect_revert("distinct keys"):
        c.main.accept_batch([e["id"] for e in work], [raw(e) for e in work])


def test_continuous_two_per_shard_refill_out_of_order_then_appeal_and_drain(continuous):
    c = continuous
    items = [c.item(i) for i in range(1, 10)]
    first, second = c.admit(*items[:4]), c.admit(*items[4:8])
    assert [a["jury"] for a in first] == [a["jury"] for a in second] == c.juries
    expected = {jury: [first[i]["key"], second[i]["key"]] for i, jury in enumerate(c.juries)}
    assert c.main.jury_capacity() == {"depth": 2, "active": expected, "pendingLimit": 32}
    with c.vm.expect_revert("insufficient free juries"):
        c.admit(items[8])
    later, earlier, fresh = items[5], items[1], items[8]
    with c.vm.expect_revert("finalized jury result"):
        c.accept(later)
    c.vote(later)
    with c.vm.expect_revert("already recorded"):
        c.vote(later)
    with c.vm.expect_revert("finalized jury result"):
        c.accept(earlier)
    assert c.accept(later)["award"] == "225"
    assert c.main.jury_assignment(earlier["id"]) == first[1]
    assert c.admit(fresh)[0]["jury"] == c.juries[1]
    # Expiring the other slot never releases the newly admitted assignment.
    c.main.release_unmerged(earlier["id"], STALE)
    assert c.main.jury_capacity()["active"][c.juries[1]] == [fresh["id"]]
    assert switch(c, False)["pending"] == 8
    with c.vm.expect_revert("single-ledger jury intake"):
        c.admit(c.item(10))
    for e in reversed(items):
        if e not in (later, earlier):
            c.vote(e)
            c.accept(e)
    assert all(not ids for ids in c.main.jury_capacity()["active"].values())
    c.main.challenge(later["id"], "A conflicting claim already addresses this proposition.")
    c.main.begin_adjudication(later["id"], 1)
    judge6(c.main, c.vm, c.executor, later, accept=False, upheld=True)
    after_deadline(c.main, c.vm, *(e["id"] for e in items if e != earlier))
    assert c.main.finalize(later["id"], 1)["status"] == "rejected"
    assert c.main.get_points(later["wallet"])["total_awarded"] == "0"
    for e in items:
        if e not in (later, earlier):
            credit = merge6(c.main, c.vm, c.executor, e)
            assert credit["status"] == "credited" and credit == merge6(c.main, c.vm, c.executor, e)
            assert c.main.get_points(e["wallet"])["points"] == "225"
    totals = c.main.get_points(later["wallet"])
    assert totals["points"] == totals["total_reserved_points"] == "0"
    assert totals["total_awarded"] == totals["total_award_budgets"] == str(7 * 225)
    assert c.main.jury_cutover()["pending"] == 0
    assert c.main.index_jury_history(16)["indexed_credits"] == 7


@pytest.mark.parametrize("field,error", [
    ("wallet", "earlier related claim"), ("pr", "earlier related claim"),
    ("proposition_hash", "earlier related claim"), ("artifact_path", "earlier related claim"),
    ("artifact_hash", "prior review of exact content"),
])
def test_continuous_refill_retains_conflicts_after_import(continuous, field, error):
    c = continuous
    prior = c.item(1)
    c.admit(prior)
    c.vote(prior)
    c.accept(prior)
    with c.vm.expect_revert(error):
        c.admit(c.item(2, **{field: prior[field]}))


def test_continuous_settlement_backpressure_is_distinct_from_shard_capacity(continuous):
    c = continuous
    work = [c.item(i) for i in range(1, 33)]
    for i in range(0, 32, 4):
        batch = work[i:i + 4]
        c.admit(*batch)
        for item in batch:
            c.vote(item)
        c.main.accept_batch([e["id"] for e in batch], [raw(e) for e in batch])
    assert not any(c.main.jury_capacity()["active"].values())
    assert c.main.jury_cutover()["pending"] == 32
    with c.vm.expect_revert("settle pending jury claims first"):
        c.admit(c.item(33))
    # Expiry releases the active wallet/PR locks and exactly one pending
    # position. The original content and ID can never be drawn again.
    c.main.release_unmerged(work[0]["id"], STALE)
    next_item = c.item(33, wallet=work[0]["wallet"], pr=work[0]["pr"])
    assert c.admit(next_item)[0]["key"] == next_item["id"]
    assert c.main.jury_cutover()["pending"] == 32


@pytest.mark.parametrize("field", ["wallet", "pr"])
def test_continuous_adopted_serial_predecessor_holds_peer(
        continuous_sources, direct_vm, direct_deploy, direct_alice, direct_bob, direct_charlie, field):
    c = SingleLedger(continuous_sources, direct_vm, direct_deploy, direct_alice, direct_bob,
                     direct_charlie, jury_count=4)
    held = c.register("held", 1)
    upgrade(c)
    c.configure()
    c.main.index_jury_history(16)
    adopt(c, held)
    switch(c, True)
    later = c.item(2, **{field: held[field]})
    with c.vm.expect_revert("earlier related claim"):
        c.admit(later)
    settle_serial(c, held)
    assert c.admit(later)[0]["key"] == later["id"]


@pytest.mark.parametrize("field", ["wallet", "pr"])
def test_continuous_pause_holds_peer_against_serial_admission(continuous, field):
    c = continuous
    active = c.item(1)
    c.admit(active)
    switch(c, False)
    with c.vm.expect_revert("earlier related claim"):
        c.register("serial", 2, **{field: active[field]})


def test_fast_no_pool_reads_four_slots_out_of_order_then_drain(live):
    c = live
    work = [c.item(i) for i in range(1, 5)]
    keys = [e["id"] for e in work]
    assert c.main.jury_config() == {"juries": c.juries}
    assert [read[-1] for read in c.reads] == ["binding"] * 4
    c.reads.clear()
    assignments = c.admit(*work)
    assert c.reads == []
    for assignment, key, jury, item in zip(assignments, keys, c.juries, work, strict=True):
        assert assignment == c.main.jury_assignment(key)
        assert assignment["digest"] == digest(raw(item))
        assert assignment["jury"] == jury and assignment["status"] == "assigned"
        assert "pool" not in assignment and c.main.jury_enrolled(key)
    with c.vm.expect_revert("insufficient free juries"):
        c.admit(c.item(5))
    assert switch(c, False)["pending"] == 4
    with c.vm.expect_revert("single-ledger jury intake"):
        c.admit(c.item(5))
    for e in reversed(work):
        c.vote(e, accept=e is not work[2])
    decisions = c.main.accept_batch(keys, [raw(e) for e in work])
    assert [d["accept"] for d in decisions] == [True, True, False, True]
    assert [read[-1] for read in c.reads] == ["jury_review"] * 4 + ["result"] * 4
    assert all(c.main.jury_assignment(k)["status"] == "consumed" for k in keys)
    assert c.main.jury_cutover()["pending"] == 4
    with c.vm.expect_revert("dispute window"):
        c.main.finalize(keys[2], 0)
    with c.vm.expect_revert("dispute window"):
        merge6(c.main, c.vm, c.executor, work[0])
    c.main.challenge(keys[3], "A conflicting claim already addresses this proposition.")
    c.main.begin_adjudication(keys[3], 1)
    judge6(c.main, c.vm, c.executor, work[3], accept=False, upheld=True)
    after_deadline(c.main, c.vm, *keys)
    for i in [2, 3]:
        assert c.main.finalize(keys[i], i - 2)["status"] == "rejected"
    for e in work[:2]:
        credit = merge6(c.main, c.vm, c.executor, e)
        assert credit["status"] == "credited" and credit == merge6(c.main, c.vm, c.executor, e)
    assert c.main.get_points(work[0]["wallet"])["total_awarded"] == "450"
    assert c.main.jury_cutover()["pending"] == 0
    assert c.main.index_jury_history(16)["indexed_credits"] == 2
    assert switch(c, True)["enabled"]


def test_fast_roles_and_replay(live):
    c = live
    e = c.item(1)
    key, witness = e["id"], raw(e)
    with c.vm.expect_revert("trusted verifier"):
        c.main.register_and_assign([witness])
    for name in ("register_jury", "register_jury_pair", "assign_jury", "assign_pair", "advance_juries"):
        assert not hasattr(c.main, name)
    task, = c.admit(e)
    with c.vm.expect_revert("initial review requires"):
        c.main.adjudicate(key, 0, witness)
    with c.vm.expect_revert("jury draw already committed"):
        c.main.release_unadjudicated(key, STALE)
    with c.vm.prank(c.verifier), c.vm.expect_revert("consensus executor"):
        c.use(task["jury"]).judge(key, witness)
    with c.vm.expect_revert("wrong jury"):
        c.use(c.juries[1]).judge(key, witness)
    with c.vm.expect_revert("finalized jury result"):
        c.accept(e)
    c.vote(e)
    with c.vm.expect_revert("already recorded"):
        c.vote(e)
    with c.vm.prank(c.verifier), c.vm.expect_revert("consensus executor"):
        c.main.accept_batch([key], [witness])
    with c.vm.prank(c.verifier), c.vm.expect_revert("consensus executor"):
        c.accept(e)
    assert c.accept(e)["award"] == "225"
    with c.vm.expect_revert("active assignment"):
        c.accept(e)
    assert c.admit(c.item(2))[0]["jury"] == task["jury"]


@pytest.mark.parametrize("fields,error", [
    (("wallet",), "independent wallets"), (("pr",), "independent wallets"),
    (("github_author_id",), "one active contribution"), (("claim_digest",), "signed claim"),
    (("statement_hash",), "unresolved adjudication"), (("proof", "bundle_hash"), "unresolved adjudication"),
    (("artifact_hash",), "prior review of exact content"), (("proposition_hash",), "earlier related claim"),
    (("artifact_path",), "earlier related claim"),
])
def test_fast_rejects_later_duplicate_in_same_call(live, fields, error):
    # Direct VM does not emulate rollback. Run each failing batch in a fresh VM.
    first, second = live.item(1), live.item(2)
    second.update({k: first[k] for k in fields})
    with live.vm.expect_revert(error):
        live.admit(first, second)


def test_fast_expiry_keeps_lifetime_fences_on_both_routes(live):
    c = live
    first = c.item(1)
    c.admit(first)
    c.vote(first)
    c.accept(first)
    c.main.release_unmerged(first["id"], STALE)
    assert c.main.jury_cutover()["pending"] == 0
    for fields in (("statement_hash",), ("proof", "bundle_hash"), ("artifact_hash",)):
        same = {k: first[k] for k in fields}
        with c.vm.expect_revert("prior review of exact content"):
            c.admit(c.item(2, **same))
        with c.vm.expect_revert("prior review of exact content"):
            c.register("serial-bypass", 2, **same)


def test_fast_populated_upgrade_preserves_credited_history_and_serial_hold(original):
    c = original
    previous = c.register("prior", 1)
    settle_serial(c, previous)
    pending = c.register("pending", 2)
    upgrade(c)
    with c.vm.expect_revert("cold upgrader"):
        c.main.configure_juries(c.juries)
    c.configure()
    with c.vm.expect_revert("drain and index"):
        switch(c, True)
    assert c.main.index_jury_history(16)["indexed_records"] == 1
    adopt(c, pending)
    assert c.main.index_jury_history(16)["indexed_credits"] == 1
    switch(c, True)
    assert not c.main.jury_enrolled("pending")
    with c.vm.expect_revert("earlier related claim"):
        c.admit(c.item(3, proposition_hash=pending["proposition_hash"]))
    settle_serial(c, pending)
    fresh = c.item(3)
    c.admit(fresh)
    cards = c.main.jury_review(fresh["id"], raw(fresh))["material"]["data"]["prior"]
    assert [card["id"] for card in cards] == ["prior", "pending"]
    assert not any(method in {"members", "reservation", "get_executor"} for _, _, method in c.reads)


def test_fast_batch_shape_and_bound(live):
    c = live
    with c.vm.expect_revert("one to four witnesses"):
        c.admit()
    with c.vm.expect_revert("one to four witnesses"):
        c.admit(*(c.item(i) for i in range(1, 6)))
    with c.vm.expect_revert("distinct keys"):
        c.main.accept_batch(["a", "a"], ["b", "c"])
    with c.vm.expect_revert("distinct keys"):
        c.main.accept_batch(["a"], [])
    assert c.main.count_contributions() == 0


def test_fast_expiry_before_vote_closes_slot_without_allowing_redraw(live):
    c = live
    first = c.item(1)
    task, = c.admit(first)
    c.main.release_unmerged(first["id"], STALE)
    with c.vm.expect_revert("active assignment"):
        c.vote(first)
    assert c.main.jury_assignment(first["id"])["status"] == "closed"
    assert c.main.jury_cutover()["pending"] == 0
    with c.vm.expect_revert("prior review of exact content"):
        c.admit(c.item(2, artifact_hash=first["artifact_hash"]))
    assert c.admit(c.item(3))[0]["jury"] == task["jury"]


def test_fast_only_verified_formal_and_exact_bytes(live):
    c = live
    with c.vm.expect_revert("current verified formal claim"):
        c.admit(evidence(c.vm, c.contributor, "note", note=True))
    e = c.item(1)
    task, = c.admit(e)
    with c.vm.expect_revert("registered digest"):
        c.use(task["jury"]).judge(e["id"], raw(e) + " ")
    c.vote(e)
    with c.vm.expect_revert("registered digest"):
        c.main.accept_batch([e["id"]], [raw(e) + " "])
    assert c.main.jury_assignment(e["id"]) == task
    assert c.accept(e)["accept"] is True
