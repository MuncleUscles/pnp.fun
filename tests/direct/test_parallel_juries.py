"""Real pilot contract methods under the direct VM. Finality, consensus and the LLM are simulated."""
import hashlib
import json
from pathlib import Path
import runpy
import sys

import pytest

from test_open_research import address, digest, evidence, initial_review
from test_research_v6 import UPGRADER, after_deadline, config6, merge6, raw


@pytest.fixture(scope="module")
def sources(tmp_path_factory):
    path = tmp_path_factory.mktemp("jury")
    runpy.run_path("scripts/build_jury_pilot.py")["build"](path)
    return path


class Chain:
    """Direct mode has one current contract. Dispatch only finalized read calls to another instance."""
    def __init__(self, path, vm, deploy, verifier, executor, contributor, paired=False):
        self.vm, self.path, self.deploy = vm, path, deploy
        self.verifier, self.executor, self.contributor = verifier, executor, contributor
        self.accounts = {}
        self.reads = []
        self.override = {}
        self.vm._gl_call_hook = self.read
        self.ledger = self.add("ledger", path / "ledger.py", raw(config6(verifier, executor, ratchets=[])))
        members = [self.ledger]
        if paired:
            self.peer = self.add("peer", path / "ledger.py", raw(config6(verifier, executor, ratchets=[])))
            members.append(self.peer)
            self.peer_juries = [self.add(name, path / "jury.py", self.peer, address(executor))
                                for name in ("third", "fourth")]
        self.pool = self.add("pool", Path("contracts/jury_pool.py"), address(executor), members)
        self.juries = [self.add(name, path / "jury.py", self.ledger, address(executor))
                       for name in ("left", "right")]
        self.use(self.ledger)
        self.vm.sender = executor

    def add(self, name, source, *args):
        from gltest.direct.vm import InmemManager
        file = self.path / ("pilot_" + name + ".py")
        file.write_bytes(source.read_bytes())
        key = address(hashlib.sha256(str(file.resolve()).encode()).digest()[:20])
        self.accounts[key] = (InmemManager(), None)
        self.use(key)
        if contracts := sys.modules.get("genlayer.gl.genvm_contracts"):
            contracts.__known_contract__ = None
        instance = self.deploy(file, *args, sdk_version="v0.2.16")
        self.accounts[key] = (self.vm._storage, instance)
        return key

    def use(self, key):
        store, contract = self.accounts[key]
        self.vm._storage = store
        self.vm._contract_address = bytes.fromhex(key[2:])
        gl = sys.modules.get("genlayer.gl")
        if gl is not None and getattr(gl, "message", None) is not None:
            from genlayer.py.types import Address
            target = Address(key)
            gl.message = gl.message._replace(contract_address=target)
            if isinstance(getattr(gl, "message_raw", None), dict):
                gl.message_raw["contract_address"] = target
        return contract

    def read(self, vm, request):
        from genlayer.py import calldata
        call = request["CallContract"]
        assert call["state"] == 1, "unfinalized contract input"
        target = str(call["address"]).lower()
        method = call["calldata"]["method"]
        assert method in {"members", "get_executor", "binding", "jury_candidate", "jury_abandoned", "jury_review", "reservation", "result"}
        previous = address(vm._contract_address)
        self.reads.append((previous, target, method))
        try:
            if (target, method) in self.override:
                value = self.override[target, method]
            else:
                value = getattr(self.use(target), method)(*call["calldata"].get("args", []))
            return b"\x00" + calldata.encode(value)
        finally:
            self.use(previous)

    @property
    def main(self):
        return self.use(self.ledger)

    def configure(self):
        from genlayer.py.types import Address
        with self.vm.prank(Address(UPGRADER)):
            self.main.configure_juries(self.pool, self.juries)

    def register(self, key, author, **changes):
        contract = self.main
        e = evidence(self.vm, self.contributor, key, github_author_id=author, **changes)
        with self.vm.prank(self.verifier):
            contract.register(raw(e))
        return e

    def assign(self, e):
        self.use(self.pool).reserve(self.ledger, e["id"])
        return self.main.assign_jury(e["id"], raw(e))

    def vote(self, e, accept=True):
        jury = self.main.jury_assignment(e["id"])["jury"]
        initial_review(self.vm, e["id"], accept=accept)
        return self.use(jury).judge(e["id"], raw(e))

    def accept(self, e):
        return self.main.accept_jury(e["id"], raw(e))


@pytest.fixture
def chain(sources, direct_vm, direct_deploy, direct_alice, direct_bob, direct_charlie):
    network = Chain(sources, direct_vm, direct_deploy, direct_alice, direct_bob, direct_charlie)
    network.configure()
    return network


@pytest.fixture
def pair(chain):
    # Deliberately reverse lexical order. The first free jury follows input order.
    return [evidence(chain.vm, chain.contributor, "zeta", github_author_id=1),
            evidence(chain.vm, chain.contributor, "alpha", github_author_id=2, wallet="0x" + "7" * 40)]


def test_pair_preserves_each_guard_and_credits_exactly_once(chain, pair):
    c = chain
    keys, witnesses = [e["id"] for e in pair], [raw(e) for e in pair]
    with c.vm.expect_revert("trusted verifier"):
        c.main.register_pair(witnesses)
    with c.vm.prank(c.verifier):
        assert c.main.register_pair(witnesses) == [digest(w) for w in witnesses]
        with c.vm.expect_revert("duplicate or invalid contribution id"):
            c.main.register_pair(witnesses)

    with c.vm.expect_revert("exact finalized pool reservation"):
        c.main.assign_pair(keys, witnesses)
    candidates = [c.main.jury_candidate(k) for k in keys]
    assert c.use(c.pool).reserve_pair(c.ledger, keys) == candidates
    with c.vm.prank(c.verifier), c.vm.expect_revert("consensus executor"):
        c.main.assign_pair(keys, witnesses)
    tasks = c.main.assign_pair(keys, witnesses)
    assert [t["jury"] for t in tasks] == c.juries
    assert [t["key"] for t in tasks] == keys
    assert [c.main.jury_assignment(k) for k in keys] == tasks
    with c.vm.expect_revert("already assigned"):
        c.main.assign_pair(keys, witnesses)

    c.vote(pair[1])
    with c.vm.expect_revert("finalized jury result"):
        c.main.accept_pair(keys, witnesses)
    c.vote(pair[0])
    with c.vm.prank(c.verifier), c.vm.expect_revert("consensus executor"):
        c.main.accept_pair(keys, witnesses)
    decisions = c.main.accept_pair(keys, witnesses)
    assert [v["evidence_refs"] for v in decisions] == [[k] for k in keys]
    assert all(v["award"] == "225" for v in decisions)
    for key in keys:
        assert c.main.jury_assignment(key)["status"] == "consumed"
        assert c.main.get(key)["status"] == "provisional"
    with c.vm.expect_revert("active assignment"):
        c.main.accept_pair(keys, witnesses)

    heads = [e["head"] for e in pair]
    merges = [digest("merge:" + k)[:40] for k in keys]
    with c.vm.expect_revert("dispute window"):
        c.main.confirm_pair(keys, heads, merges)
    assert c.main.get_points(pair[0]["wallet"])["total_awarded"] == "0"
    after_deadline(c.main, c.vm, *keys)
    with c.vm.prank(c.verifier), c.vm.expect_revert("merge executor"):
        c.main.confirm_pair(keys, heads, merges)
    credits = c.main.confirm_pair(keys, heads, merges)
    assert [(r["id"], r["merge_commit"]) for r in credits] == list(zip(keys, merges))
    assert c.main.confirm_pair(keys, heads, merges) == credits
    with c.vm.expect_revert("conflicting replay"):
        c.main.confirm_pair(keys, heads, merges[::-1])
    for e, credit in zip(pair, credits):
        assert credit["status"] == "credited"
        assert (credit["initial_paid"], credit["reserve_returned"]) == ("180", "45")
        assert merge6(c.main, c.vm, c.executor, e) == credit
        balance = c.main.get_points(e["wallet"])
        assert (balance["points"], balance["total_awarded"], balance["total_reserved_points"]) == ("225", "450", "0")


def test_pair_rejects_nonpairs_in_every_column_before_processing(chain, pair):
    c = chain
    keys, witnesses = [e["id"] for e in pair], [raw(e) for e in pair]
    heads, merges = [e["head"] for e in pair], [digest("merge:" + k)[:40] for k in keys]

    def check(method, *columns):
        for i, column in enumerate(columns):
            for bad in ([], column[:1], column + [column[0]]):
                args = list(columns)
                args[i] = bad
                with c.vm.expect_revert("pair"):
                    method(*args)
        with c.vm.expect_revert("pair"):
            method([columns[0][0]] * 2, *columns[1:])

    with c.vm.prank(c.verifier):
        check(c.main.register_pair, witnesses)
        with c.vm.expect_revert("pair"):
            c.main.register_pair([witnesses[0], witnesses[0] + " "])
    check(c.main.assign_pair, keys, witnesses)
    check(c.main.accept_pair, keys, witnesses)
    check(c.main.confirm_pair, keys, heads, merges)


@pytest.mark.parametrize("stage", ["register", "assign", "accept", "confirm"])
def test_pair_enforces_single_claim_rules_on_the_second_item(chain, pair, stage):
    # Each failure ends its own test. Direct mode can detect the second failure
    # but cannot prove native transaction rollback of the first item.
    c = chain
    keys, witnesses = [e["id"] for e in pair], [raw(e) for e in pair]
    with c.vm.prank(c.verifier):
        if stage == "register":
            other = {**pair[1], "github_author_id": pair[0]["github_author_id"]}
            with c.vm.expect_revert("one active contribution"):
                c.main.register_pair([witnesses[0], raw(other)])
            return
        c.main.register_pair(witnesses)
    c.use(c.pool).reserve_pair(c.ledger, keys)
    if stage == "assign":
        with c.vm.expect_revert("evidence witness"):
            c.main.assign_pair(keys, [witnesses[0], witnesses[1] + " "])
        return
    c.main.assign_pair(keys, witnesses)
    c.vote(pair[0])
    if stage == "accept":
        with c.vm.expect_revert("finalized jury result"):
            c.main.accept_pair(keys, witnesses)
        return
    c.vote(pair[1], accept=False)
    accepted, rejected = c.main.accept_pair(keys, witnesses)
    assert (accepted["award"], rejected["award"]) == ("225", "0")
    after_deadline(c.main, c.vm, *keys)
    with c.vm.expect_revert("rejected verdict must be finalized"):
        c.main.confirm_pair(keys, [e["head"] for e in pair], [digest("merge:" + k)[:40] for k in keys])


def test_independent_juries_finish_out_of_order_one_credit_each(chain):
    c = chain
    a, b = c.register("alpha", 1), c.register("beta", 2)
    first, second = c.assign(a), c.assign(b)
    assert [first["jury"], second["jury"]] == c.juries
    assert first["context"] != second["context"]
    assert c.main.get("alpha")["status"] == c.main.get("beta")["status"] == "submitted"
    for e in (b, a):
        vote = c.vote(e)
        assert vote["verdict"]["accept"] is True
        assert c.main.get(e["id"])["verdict"] is None
        assert c.accept(e)["award"] == "225"
        assert c.main.jury_assignment(e["id"])["status"] == "consumed"
        assert c.main.get(e["id"])["status"] == "provisional"
        with c.vm.expect_revert("active assignment"):
            c.accept(e)
    after_deadline(c.main, c.vm, "alpha", "beta")
    for e in (a, b):
        merged = merge6(c.main, c.vm, c.executor, e)
        assert merged["status"] == "credited"
        assert merge6(c.main, c.vm, c.executor, e) == merged
        with c.vm.expect_revert("conflicting replay"):
            c.main.confirm_merge(e["id"], e["head"], "d" * 40)
    assert c.main.get_points(a["wallet"])["total_awarded"] == "450"


def test_two_ledgers_one_pool_no_second_draw(sources, direct_vm, direct_deploy, direct_alice, direct_bob, direct_charlie):
    c = Chain(sources, direct_vm, direct_deploy, direct_alice, direct_bob, direct_charlie, paired=True)
    c.configure()
    a = c.register("alpha", 1)
    c.assign(a)
    c.vote(a, accept=False)
    c.accept(a)
    after_deadline(c.main, c.vm, "alpha")
    assert c.main.finalize("alpha", 0)["status"] == "rejected"
    # Distinct tracks, claims, authors and paths. Even a single exact fingerprint suffices.
    c.ledger, c.juries = c.peer, c.peer_juries
    c.configure()
    b = c.register("beta", 2, artifact_hash=a["artifact_hash"])
    with c.vm.expect_revert("exact content already reserved"):
        c.assign(b)
    with c.vm.expect_revert("exact finalized pool reservation"):
        c.main.assign_jury("beta", raw(b))
    with c.vm.expect_revert("initial review requires"):
        c.main.adjudicate("beta", 0, raw(b))
    assert c.main.jury_assignment("beta") == {}
    assert c.main.get_points(a["wallet"])["total_awarded"] == "0"


def test_no_jury_shopping_no_unbound_verdict(chain):
    c = chain
    a = c.register("alpha", 1)
    with c.vm.expect_revert("exact finalized pool reservation"):
        c.main.assign_jury("alpha", raw(a))
    with c.vm.expect_revert("initial review requires"):
        c.main.adjudicate("alpha", 0, raw(a))
    c.assign(a)
    with c.vm.expect_revert("already assigned"):
        c.main.assign_jury("alpha", raw(a))
    with c.vm.expect_revert("wrong jury"):
        c.use(c.juries[1]).judge("alpha", raw(a))
    with c.vm.expect_revert("finalized jury result"):
        c.accept(a)
    with c.vm.expect_revert("evidence witness"):
        c.main.jury_review("alpha", raw(a) + " ")
    with c.vm.prank(c.contributor), c.vm.expect_revert("executor"):
        c.vote(a)
    c.vote(a)
    with c.vm.expect_revert("already recorded"):
        c.vote(a)
    with c.vm.prank(c.verifier), c.vm.expect_revert("executor"):
        c.accept(a)
    assert c.accept(a)["accept"]
    with c.vm.expect_revert("dispute window"):
        merge6(c.main, c.vm, c.executor, a)
    assert c.main.get_points(a["wallet"])["total_awarded"] == "0"


@pytest.mark.parametrize("changes, error", [
    ({"context": "e" * 64}, "does not match"),
    ({"digest": "f" * 64}, "does not match"),
    ({"key": "other"}, "does not match"),
    ({"round": False}, "finalized jury result"),
    ({"jury": "0x" + "e" * 40}, "does not match"),
    ({"ledger": "0x" + "e" * 40}, "does not match"),
    ({"pool": "0x" + "f" * 40}, "does not match"),
    ({"verdict": {"accept": True}}, "malformed adjudication"),
])
def test_mismatched_import_does_not_consume_ticket(chain, changes, error):
    c = chain
    a = c.register("alpha", 1)
    task = c.assign(a)
    vote = c.vote(a)
    c.override[task["jury"], "result"] = {**vote, **changes}
    with c.vm.expect_revert(error):
        c.accept(a)
    assert c.main.jury_assignment("alpha") == task
    assert c.main.get("alpha")["status"] == "submitted"
    c.override.clear()
    assert c.accept(a)["award"] == "225"


def test_stale_vote_cannot_settle_or_take_over_reused_slot(chain):
    c = chain
    a, b, d = [c.register(name, i) for i, name in enumerate(("alpha", "beta", "delta"), 1)]
    task = c.assign(a)
    c.assign(b)
    with c.vm.expect_revert("occupied"):
        c.assign(d)
    c.vote(a)
    reason = "The contribution no longer matches the original head."
    with c.vm.expect_revert("draw already committed"):
        c.main.release_unadjudicated("alpha", reason)
    c.main.release_unmerged("alpha", reason)
    assert c.main.jury_assignment("alpha")["status"] == "closed"
    with c.vm.expect_revert("finalized unassigned expiry"):
        c.use(c.pool).release_unassigned(c.ledger, "alpha")
    assert c.assign(d)["jury"] == task["jury"]
    with c.vm.expect_revert("active assignment"):
        c.accept(a)
    with c.vm.expect_revert("finalized jury result"):
        c.accept(d)
    c.vote(d)
    assert c.accept(d)["accept"]
    assert c.main.get("alpha")["status"] == "expired"


def test_rebase_only_before_an_assignment(chain):
    c = chain
    first = c.register("alpha", 1)
    pool = c.use(c.pool)
    pool.reserve(c.ledger, "alpha")
    with c.vm.expect_revert("finalized unassigned expiry"):
        pool.release_unassigned(c.ledger, "alpha")
    c.main.release_unadjudicated("alpha", "Signed revision changed before any assignment.")
    with c.vm.prank(c.contributor), c.vm.expect_revert("executor"):
        c.use(c.pool).release_unassigned(c.ledger, "alpha")
    c.use(c.pool).release_unassigned(c.ledger, "alpha")
    assert pool.reservation(c.ledger, "alpha") == {}
    second = c.register("beta", 1, **{k: first[k] for k in (
        "statement_hash", "proposition_hash", "formal_statement", "artifact_hash", "bundle_hash", "proof"
    )})
    assert c.assign(second)["key"] == "beta"
    with c.vm.expect_revert("missing reservation"):
        c.use(c.pool).release_unassigned(c.ledger, "alpha")
    assert c.use(c.pool).reservation(c.ledger, "beta")["key"] == "beta"


def test_proposition_is_ordered_through_settlement_then_compared(chain):
    c = chain
    a = c.register("alpha", 1)
    c.assign(a)
    c.vote(a)
    c.accept(a)
    with c.vm.expect_revert("earlier related"):
        c.register("beta", 2, proposition_hash=a["proposition_hash"])
    with c.vm.expect_revert("earlier related"):
        c.register("gamma", 3, artifact_path=a["artifact_path"])
    after_deadline(c.main, c.vm, "alpha")
    merge6(c.main, c.vm, c.executor, a)
    b = c.register("beta", 2, proposition_hash=a["proposition_hash"])
    c.assign(b)
    info = c.main.jury_review("beta", raw(b))
    assert [row["id"] for row in info["material"]["data"]["prior"]] == ["alpha"]


def test_unrelated_credit_does_not_change_frozen_inputs(chain):
    c = chain
    a, b = c.register("alpha", 1), c.register("beta", 2)
    c.assign(a)
    c.assign(b)
    snapshot = c.main.jury_review("beta", raw(b))
    c.vote(b)
    c.vote(a)
    c.accept(a)
    after_deadline(c.main, c.vm, "alpha")
    merge6(c.main, c.vm, c.executor, a)
    assert c.main.jury_review("beta", raw(b)) == snapshot
    assert c.accept(b)["award"] == "225"


def test_challenge_stays_on_ledger_with_full_window(chain):
    c = chain
    a = c.register("alpha", 1)
    c.assign(a)
    c.vote(a)
    c.accept(a)
    c.main.challenge("alpha", "Evidence shows an existing credited proof of the same result.")
    with c.vm.expect_revert("active assignment"):
        c.accept(a)
    initial_review(c.vm, "alpha", accept=False, upheld=True)
    c.main.begin_adjudication("alpha", 1)
    c.main.adjudicate("alpha", 1, raw(a))
    after_deadline(c.main, c.vm, "alpha")
    assert c.main.finalize("alpha", 1)["status"] == "rejected"
    assert c.main.get_points(a["wallet"])["total_awarded"] == "0"
    assert c.main.jury_assignment("alpha")["status"] == "consumed"


def test_ordered_comparison_survives_history_rollover_and_appeal(chain):
    c = chain
    a = c.register("alpha", 1)
    c.assign(a)
    c.vote(a)
    c.accept(a)
    after_deadline(c.main, c.vm, "alpha")
    merge6(c.main, c.vm, c.executor, a)
    # Fill the index window with a different credited ID. Only the index
    # position matters for this test, so no additional mock credits are issued.
    b = c.register("beta", 2)
    c.assign(b)
    c.vote(b)
    c.accept(b)
    after_deadline(c.main, c.vm, "beta")
    merge6(c.main, c.vm, c.executor, b)
    for _ in range(50):
        c.main.credited_order.append("beta")
    d = c.register("delta", 3, proposition_hash=a["proposition_hash"])
    c.assign(d)
    review = c.main.jury_review("delta", raw(d))
    assert [row["id"] for row in review["material"]["data"]["prior"]] == ["beta", "alpha"]
    c.vote(d)
    c.accept(d)
    c.main.challenge("delta", "The earlier contribution alpha is the same proposition.")
    c.main.begin_adjudication("delta", 1)
    initial_review(c.vm, "delta", refs=["delta", "challenge:0", "alpha"], accept=False, upheld=True)
    assert c.main.adjudicate("delta", 1, raw(d))["accept"] is False


def test_configuration_is_fixed_and_notes_refused(chain):
    c = chain
    with c.vm.expect_revert("cold pilot configurator"):
        c.main.configure_juries(c.pool, c.juries)
    with c.vm.expect_revert("already fixed"):
        c.configure()
    assert c.main.jury_config() == {"pool": c.pool, "juries": c.juries}
    with c.vm.expect_revert("configured formal"):
        c.register("note", 1, note=True)


def test_changed_policy_does_not_authorize_another_draw(chain):
    from genlayer.py.types import Address

    c = chain
    a = c.register("alpha", 1)
    c.assign(a)
    c.vote(a)
    with c.vm.prank(Address(UPGRADER)):
        c.main.rotate_policy("f" * 64, "{}", 0)
    with c.vm.expect_revert("no pending initial review"):
        c.accept(a)
    assert c.main.jury_assignment("alpha")["status"] == "assigned"
    with c.vm.expect_revert("already assigned"):
        c.main.assign_jury("alpha", raw(a))
