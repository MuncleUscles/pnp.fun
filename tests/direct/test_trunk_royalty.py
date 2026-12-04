"""Direct contract tests for Policy v8 trunk checkpointing and cross-epoch 20% impact royalties."""
import json
from datetime import datetime, timezone

import pytest

from test_open_research import (
    open_protocol, address, credited, submit, settle_initial,
    impact_review, settle_impact, evidence, digest,
)


def make_trunk_manifest(epoch=1, entries=None):
    if entries is None:
        entries = [{
            "id": "pr-1",
            "artifact_hash": digest("closure:pr-1"),
            "bundle_hash": digest("bundle:pr-1"),
            "statement_hash": digest("statement:pr-1"),
            "wallet": "0x" + "1" * 40,
            "github_author_id": 777,
            "claim": "Compacted Epoch-1 foundation theorem over EthLib.",
        }]
    return {
        "epoch": epoch,
        "merkle_root": digest(f"merkle:{epoch}:" + ",".join(e["id"] for e in entries)),
        "manifest_hash": digest(f"manifest:{epoch}:" + ",".join(e["id"] for e in entries)),
        "entries": entries,
    }


def test_loaded_prior_cache_accepts_repeated_dependency_ids(open_protocol, direct_vm, direct_alice, direct_bob, direct_owner, direct_charlie):
    """Submitting a PR referencing the same prior ID in dependencies, related_contributions, and verified_dependencies works cleanly."""
    c = open_protocol
    up = credited(c, direct_vm, direct_alice, direct_bob, direct_owner, "pr-up", github_author_id=10)
    down = credited(
        c, direct_vm, direct_alice, direct_bob, direct_charlie, "pr-down",
        github_author_id=20,
        dependencies=["pr-up"],
        related_contributions=["pr-up"],
        verified_dependencies=[{"id": "pr-up", "artifact_hash": up["artifact_hash"], "proof_body_use": True}],
    )
    assert c.get("pr-down")["status"] == "credited"
    assert down["dependencies"] == ["pr-up"]


def test_register_trunk_checkpoint_authorization_validation_and_conflict_guards(open_protocol, direct_vm, direct_alice, direct_bob, direct_owner):
    c = open_protocol
    # Non-verifier cannot register trunk checkpoint
    direct_vm.sender = direct_bob
    with direct_vm.expect_revert("trusted verifier"):
        c.register_trunk_checkpoint(json.dumps(make_trunk_manifest()))

    # Oversized (>44,000 bytes) payload rejected
    direct_vm.sender = direct_alice
    huge = json.dumps(make_trunk_manifest(entries=[{
        "id": f"pr-{i}",
        "artifact_hash": digest(f"a:{i}"),
        "bundle_hash": digest(f"b:{i}"),
        "statement_hash": digest(f"s:{i}"),
        "wallet": "0x" + "1" * 40,
        "github_author_id": 100 + i,
        "claim": "x" * 380,
    } for i in range(100)]))
    assert len(huge.encode("utf-8")) > 44000
    with direct_vm.expect_revert("bounded JSON"):
        c.register_trunk_checkpoint(huge)

    # Settled on-chain record cannot be registered with mismatched author or artifact
    live = credited(c, direct_vm, direct_alice, direct_bob, direct_owner, "pr-live", github_author_id=55)
    direct_vm.sender = direct_alice
    with direct_vm.expect_revert("conflicts with settled record"):
        c.register_trunk_checkpoint(json.dumps(make_trunk_manifest(epoch=1, entries=[{
            "id": "pr-live",
            "artifact_hash": "0" * 64,
            "bundle_hash": live["bundle_hash"],
            "statement_hash": live["statement_hash"],
            "wallet": live["wallet"],
            "github_author_id": 55,
        }])))

    # Valid checkpoint succeeds
    valid_manifest = make_trunk_manifest(epoch=1, entries=[{
        "id": "pr-live",
        "artifact_hash": live["artifact_hash"],
        "bundle_hash": live["bundle_hash"],
        "statement_hash": live["statement_hash"],
        "wallet": live["wallet"],
        "github_author_id": 55,
        "claim": "Live settled PR compacted into Epoch 1.",
    }])
    root = c.register_trunk_checkpoint(json.dumps(valid_manifest))
    assert root == valid_manifest["merkle_root"]
    assert c.list_trunk_checkpoints() == {"epochs": [1], "total": 1}
    assert c.get_trunk_checkpoint(1)["merkle_root"] == valid_manifest["merkle_root"]
    assert c.get_trunk_entry("pr-live")["epoch"] == 1

    # Duplicate epoch rejected
    with direct_vm.expect_revert("already registered"):
        c.register_trunk_checkpoint(json.dumps(valid_manifest))


def test_downstream_pr300_routes_20pct_impact_reserve_to_compacted_epoch1_author(open_protocol, direct_vm, direct_alice, direct_bob, direct_owner, direct_charlie):
    """PR #300 importing a compacted Epoch-1 theorem (absent from self.records) still routes 20% reserve royalties."""
    c = open_protocol
    epoch1_wallet = address(direct_owner)
    epoch1_gh_id = 777
    epoch1_artifact = digest("closure:epoch1-pr-1")
    manifest = make_trunk_manifest(epoch=1, entries=[{
        "id": "pr-1",
        "artifact_hash": epoch1_artifact,
        "bundle_hash": digest("bundle:epoch1-pr-1"),
        "statement_hash": digest("statement:epoch1-pr-1"),
        "wallet": epoch1_wallet,
        "github_author_id": epoch1_gh_id,
        "claim": "Compacted Epoch-1 leanSPHINCS spec theorem.",
    }])
    direct_vm.sender = direct_alice
    c.register_trunk_checkpoint(json.dumps(manifest))

    # Mismatched epoch or artifact hash in verified_trunk_dependencies is rejected
    bad_ev = evidence(
        direct_vm, direct_charlie, "pr-300-bad",
        github_author_id=888,
        verified_trunk_dependencies=[{
            "id": "pr-1", "epoch": 2, "artifact_hash": epoch1_artifact, "proof_body_use": True,
        }],
    )
    with direct_vm.expect_revert("trunk artifact mismatch"):
        c.register(json.dumps(bad_ev))

    # Register PR #300 referencing compacted pr-1 via verified_trunk_dependencies
    pr300 = submit(
        c, direct_vm, direct_alice, direct_charlie, "pr-300",
        github_author_id=888,
        verified_trunk_dependencies=[{
            "id": "pr-1", "epoch": 1, "artifact_hash": epoch1_artifact, "proof_body_use": True,
        }],
    )
    assert pr300["dependencies"] == []

    # Adjudicate PR #300 with scores (2, 2, 1) -> budget = 500, initial_paid = 400, impact_reserve = 100 (20%)
    direct_vm.sender = direct_bob
    direct_vm.clear_mocks()
    direct_vm.mock_llm(".*", json.dumps({
        "accept": True, "novelty": 2, "significance": 2, "reusability": 1,
        "reason": "PR #300 extends the compacted Epoch-1 theorem pr-1 into a complete mainnet refinement.",
        "evidence_refs": ["pr-300", "pr-1"],
    }))
    c.begin_adjudication("pr-300", 0)
    c.adjudicate("pr-300", 0)
    state = c.get("pr-300")
    direct_vm.warp(datetime.fromtimestamp(state["deadline"] + 1, timezone.utc).isoformat())
    c.finalize("pr-300", 0)
    c.confirm_merge("pr-300", state["evidence"]["head"], digest("merge:pr-300")[:40])

    credited_300 = c.get("pr-300")
    assert credited_300["award_budget"] == "500"
    assert credited_300["initial_paid"] == "400"
    assert credited_300["impact_reserve"] == "100"

    # Settle impact: allocate band=3 (3 * (100 // 3) = 99 points) to compacted pr-1, returning 1 to PR #300 author
    impact = settle_impact(c, direct_vm, direct_bob, "pr-300", [("pr-1", 3)])
    assert impact["status"] == "settled"
    assert impact["paid_points"] == "99"
    assert impact["returned_points"] == "1"

    # Verify original Epoch-1 author wallet and GitHub account received the 99 impact points!
    epoch1_pts = c.get_points(epoch1_wallet)
    assert epoch1_pts["impact_points"] == "99"
    assert epoch1_pts["points"] == "99"
    assert c.get_account_attribution(str(epoch1_gh_id))["impact_points"] == "99"

    # PR #300 author received 400 initial + 1 unused reserve = 401
    pr300_pts = c.get_points(address(direct_charlie))
    assert pr300_pts["points"] == "401"
    assert pr300_pts["returned_points"] == "1"
    assert pr300_pts["total_awarded"] == "500"
