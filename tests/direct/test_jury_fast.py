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
    path = tmp_path_factory.mktemp("fast")
    builder = runpy.run_path("scripts/build_jury_fast.py")
    builder["build"](path / "upgrade")
    (path / "ledger.py").write_bytes(Path("contracts/research_v6.py").read_bytes())
    (path / "jury.py").write_bytes((path / "upgrade" / "jury.py").read_bytes())
    return path


@pytest.fixture
def original(fast_sources, direct_vm, direct_deploy, direct_alice, direct_bob, direct_charlie):
    return SingleLedger(fast_sources, direct_vm, direct_deploy, direct_alice, direct_bob, direct_charlie, jury_count=4)


@pytest.fixture
def live(original):
    c = original
    upgrade(c)
    c.configure()
    switch(c, True)
    return c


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
