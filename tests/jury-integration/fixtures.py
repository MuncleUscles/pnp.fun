"""Use the direct suite's V6 registration bytes. Inputs are public test addresses."""
import json
import sys
import time
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "direct"))
from test_open_research import digest, evidence
from test_research_v6 import config6, raw


def build(ledger, verifier, executor, upgrader, *owners):
    if len(owners) not in (2, 6, 8) or len(set(owners)) != len(owners):
        raise ValueError("two, six or eight distinct test contributors required")
    def account(value):
        return bytes.fromhex(value[2:])

    config = config6(account(verifier), account(executor), upgrader=upgrader, ratchets=[], legacy_ledgers=[],
                     freeze_on_deploy=True)
    vm = SimpleNamespace(_contract_address=account(ledger))
    claims = []
    for index, owner in enumerate(owners, 1):
        key = f"s{index}"
        data = evidence(vm, account(owner), key, github_author_id=10 + index)
        claim = {name: data[name] for name in ("problem", "repository", "pr", "head", "base", "branch",
                                               "contract", "policy", "submission_hash", "wallet")}
        claim.update(version=2, chainId=61999, domain="jury.localhost", nonce=digest(owner + key)[:32],
                     expires=int(time.time() * 1000) + 300000, submission_path=f"research/submissions/{key}.json")
        data["claim_digest"] = digest(json.dumps(claim, sort_keys=True, separators=(",", ":")))
        claims.append({"id": key, "claim": claim, "evidenceJSON": raw(data)})
    return {"config": config, "claims": claims}


if __name__ == "__main__":
    print(json.dumps(build(*sys.argv[1:])))
