"""Build two single-file GenVM pilot contracts without changing the shipped V6 source.

The V6 byte pin makes each splice fail closed until the upstream changes are reviewed.
Keep one version of the rubric, validator, award curve, ceilings and challenge logic.
The generated files are exclusively for fresh isolated test deployments.
"""
import argparse
import hashlib
from pathlib import Path
from textwrap import dedent, indent

ROOT = Path(__file__).resolve().parents[1]
CONTRACTS = ROOT / "contracts"
PIN = "ec167785a2121827871821ae0aaec3e4719d9e577e797faeeceb7a5c93843205"


def cut(source, start, end):
    pos = source.index(start)
    return source[pos:source.index(end, pos + len(start))]


def insert(source, before, extra):
    if source.count(before) != 1:
        raise ValueError(f"expected a unique V6 anchor: {before}")
    return source.replace(before, extra + before)


def build(directory):
    raw = (CONTRACTS / "research_v6.py").read_bytes()
    if hashlib.sha256(raw).hexdigest() != PIN:
        raise ValueError("review the V6 changes before building the jury pilot")
    source = raw.decode()
    code = CONTRACTS / "parallel"
    review = cut(source, "    def adjudicate(", "    @gl.public.write\n    def challenge(")
    material = cut(review, '        header = r["evidence"]', "        prompt = rules")
    material = material.replace("self._prior_ids(e)", "self._jury_priors(e, end)")
    material += '        return {"rules": rules, "data": data, "duplicate": duplicate}\n'
    # Share the complete V6 verdict gate on both sides of the finalized call.
    check = cut(review, "        def check_verdict(v):", "        def assess():")
    validation = '''
def checked_vote(material: dict, v: dict) -> dict:
    data = material["data"]
    key = data["required_submission_reference"]
    allowed = data["allowed_evidence_refs"]
    duplicate = material["duplicate"]
    challenged = data["challenged"]
    previous_verdict = data["previous_verdict"]
    content_ceiling = data["content_merit_ceiling"]
    r = data
    if challenged:
        fail("jury pilot supports round zero only")
''' + indent(dedent(check), "    ") + "    return check_verdict(v)\n\n\n"
    ledger = insert(source, "class ResearchV6(gl.Contract):", validation)
    # Appeals get fresh history and retain the same out-of-window comparison.
    ledger = ledger.replace(cut(ledger, "    def _prior_ids(", "    def _witness("),
                            "    def _prior_ids(self, e: dict) -> list:\n"
                            "        return self._jury_priors(e, len(self.credited_order))\n\n")
    ledger = insert(ledger, '        predecessor = config.get("paged_predecessor")\n',
                    '        if config.get("paged_predecessor") is not None or ratchets:\n'
                    '            fail("pilot requires a fresh formal ledger")\n')
    ledger = insert(ledger, '        # Option B: only the compact header and the exact-bytes digest are stored.\n',
                    '        self._reserve_local(e)\n')
    ledger = insert(ledger, '        if self.author_active.get(author, "") == e["id"]:\n',
                    '        self._release_local(e)\n')
    ledger = insert(ledger, "        self.credited_order.append(key)\n        if key in self.pending_cards:\n",
                    '        self.extra_state["jury:credited:" + header["proposition_hash"]] = key\n')
    ledger = insert(ledger, '        # Deterministic witness check precedes every nondeterministic step.\n',
                    '        if expected_round == 0:\n'
                    '            fail("initial review requires the assigned jury")\n')
    ledger = insert(ledger, '        states = []\n        for content_key in self._content_keys(r["evidence"]):\n',
                    '        if self.jury_assignment(key):\n'
                    '            fail("jury draw already committed")\n')
    ledger += "\n" + indent((code / "ledger.inc").read_text(), "    ")
    ledger += "\n    def _jury_material(self, key: str, r: dict, e: dict, end: int) -> dict:\n"
    ledger += "        expected_round = 0\n" + material
    # The shard runs the exact same leader prompt and independent validator as V6.
    jury = source[:source.index("def ten_band_split(")] + validation
    jury += (code / "jury.inc").read_text()
    jury += indent(dedent(cut(review, "        prompt = rules", "        def check_verdict(v):")), "        ")
    jury += "        def check_verdict(v):\n            return checked_vote(material, v)\n\n"
    jury += cut(review, "        def assess():", '        round_reason = v["reason"]')
    jury += '''        result = {**assignment, "verdict": v}
        self.votes[key] = json.dumps(result, sort_keys=True)
        return result
'''
    directory.mkdir(parents=True, exist_ok=True)
    for name, value in [("ledger", ledger), ("jury", jury)]:
        compile(value, name, "exec")
        (directory / (name + ".py")).write_text(value)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, default=ROOT / ".data" / "jury-pilot")
    build(parser.parse_args().out)
