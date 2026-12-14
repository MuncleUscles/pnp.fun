"""Build two single-file GenVM pilot contracts without changing the shipped V6 source.

The V6 byte pin makes each splice fail closed until the upstream changes are reviewed.
Keep one version of the rubric, validator, award curve, ceilings and challenge logic.
The default build requires a fresh formal ledger. --compatible builds a separate
test artifact for exercising an opt-in upgrade over populated V6 storage.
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


def replace_once(source, old, new):
    if source.count(old) != 1:
        raise ValueError(f"expected a unique anchor: {old}")
    return source.replace(old, new)


def insert(source, before, extra):
    return replace_once(source, before, extra + before)


def compatible_ledger(ledger, shared, code):
    # Keep untouched serial behavior for unmarked records, including appeals
    # and ambiguous transactions that predate the code replacement.
    ledger = insert(ledger, '        # Recent credited history stays bounded independently of pending spam.\n',
                    '        if self.jury_enrolled(e["id"]):\n'
                    '            return self._jury_priors(e, len(self.credited_order))\n')
    register = '    def register(self, evidence_json: str) -> str:\n'
    ledger = replace_once(ledger, register, register +
                          '        return self._register_with_route(evidence_json, False)\n\n'
                          '    def _register_with_route(self, evidence_json: str, jury: bool) -> str:\n')
    ledger = insert(ledger, '        # Option B: only the compact header and the exact-bytes digest are stored.\n',
                    '        self._admit_route(e, jury)\n')
    ledger = insert(ledger, '        # Fields equal to this ledger\'s fixed configuration are implied on load.\n',
                    '        if "jury:config" in self.extra_state and record["status"] in ["credited", "rejected", "expired"]:\n'
                    '            self._terminal_jury_history(key, record)\n')
    ledger = insert(ledger, '        # Deterministic witness check precedes every nondeterministic step.\n',
                    '        if expected_round == 0 and self.jury_enrolled(key):\n'
                    '            fail("initial review requires the assigned jury")\n'
                    '        if expected_round == 0:\n'
                    '            self._check_held_conflicts(r["evidence"])\n')
    # Changes to policy or milestone context can permanently strand a live
    # assignment. Freezing while enabled would disable the cold stop switch.
    for method in ("rotate_policy", "retire_milestone", "freeze_upgrades"):
        start = ledger.index("    def " + method + "(")
        position = ledger.index("        self._require_upgrader()\n", start) + len("        self._require_upgrader()\n")
        ledger = ledger[:position] + "        self._require_jury_drain()\n" + ledger[position:]
    ledger = insert(ledger, '        if r["status"] != "rejected" or r.get("superseded"):\n',
                    '        if self.jury_enrolled(key):\n'
                    '            fail("jury draw already committed")\n')
    # Keep the existing jury release calldata bound to round zero. A stale
    # PR after an appeal needs a new intent naming the reviewed round.
    release = '    def release_unmerged(self, key: str, reason: str):\n'
    ledger = replace_once(ledger, release, release +
                          '        self._release_unmerged(key, 0, reason)\n\n'
                          '    @gl.public.write\n'
                          '    def release_jury_unmerged(self, key: str, expected_round: int, reason: str):\n'
                          '        if not self.jury_enrolled(key) or type(expected_round) is not int or expected_round not in (1, 2):\n'
                          '            fail("enrolled jury appeal round required")\n'
                          '        self._release_unmerged(key, expected_round, reason)\n\n'
                          '    def _release_unmerged(self, key: str, expected_round: int, reason: str):\n')
    ledger = insert(ledger, '        if r["status"] not in ["submitted", "provisional", "challenged", "approved"]:\n',
                    '        if self.jury_enrolled(key):\n'
                    '            allowed = ["provisional", "approved"] if expected_round else ["submitted", "provisional", "approved"]\n'
                    '            if r["round"] != expected_round or r["status"] not in allowed:\n'
                    '                fail("stale jury release round or unresolved challenge")\n')
    ledger = insert(ledger, '        states = []\n        for content_key in self._content_keys(r["evidence"]):\n',
                    '        if "jury:adopted:" + key in self.extra_state:\n'
                    '            fail("adopted serial review cannot release its pending fence")\n')
    shared = replace_once(shared, '    if len(self.order) or "jury:config" in self.extra_state:\n',
                          '    self._require_upgrader()\n    self._require_migrated()\n'
                          '    if "jury:config" in self.extra_state:\n')
    # No claim of historical deduplication against another ledger. Its full
    # history is unavailable to this single-ledger index.
    shared = replace_once(shared, "ledger not in registry.members()", "registry.members() != [ledger]")
    shared = insert(shared, '    self.extra_state["jury:config"] = canonical_json({"pool": pool, "juries": juries})\n',
                    '    self.extra_state["jury:base"] = str(len(self.order))\n')
    # A note and a proof can name the same submission slug even though
    # their matching artifact paths have different directories and suffixes.
    shared = replace_once(shared, '    return ["jury:prop:" + e["proposition_hash"], "jury:path:" + e["artifact_path"]]',
                          '    slug = e["artifact_path"].split("/")[-1].split(".")[0]\n'
                          '    return ["jury:prop:" + e["proposition_hash"], "jury:slug:" + slug,\n'
                          '            "jury:artifact:" + e["artifact_hash"]]')
    shared = replace_once(shared, cut(shared, '    if not self.jury_config() or e["evidence_kind"]', '    for resource'), '')
    shared = replace_once(shared, 'def _release_local(self, e: dict):\n',
                          'def _release_local(self, e: dict):\n'
                          '    if "jury:locked:" + e["id"] not in self.extra_state:\n'
                          '        return\n'
                          '    del self.extra_state["jury:locked:" + e["id"]]\n')
    shared = insert(shared, '    if self.jury_assignment(e["id"]).get("status") == "assigned":\n',
                    '    if self.jury_enrolled(e["id"]):\n'
                    '        self.extra_state["jury:pending"] = str(self._jury_pending() - 1)\n')
    for method in ("jury_candidate", "jury_abandoned"):
        signature = "def " + method + "(self, key: str) -> dict:\n"
        shared = replace_once(shared, signature, signature + '    if not self.jury_enrolled(key):\n        return {}\n')
    return ledger, shared + "\n\n" + (code / "cutover.inc").read_text()


def build(directory, *, compatible=False, emit=None):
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
    shared = (code / "ledger.inc").read_text()
    if compatible:
        ledger, shared = compatible_ledger(ledger, shared, code)
    else:
        # Appeals get fresh history and retain the same out-of-window comparison.
        ledger = replace_once(ledger, cut(ledger, "    def _prior_ids(", "    def _witness("),
                              "    def _prior_ids(self, e: dict) -> list:\n"
                              "        return self._jury_priors(e, len(self.credited_order))\n\n")
        ledger = insert(ledger, '        predecessor = config.get("paged_predecessor")\n',
                        '        if config.get("paged_predecessor") is not None or ratchets:\n'
                        '            fail("pilot requires a fresh formal ledger")\n')
        ledger = insert(ledger, '        # Option B: only the compact header and the exact-bytes digest are stored.\n',
                        '        self._reserve_local(e)\n')
        ledger = insert(ledger, '        # Deterministic witness check precedes every nondeterministic step.\n',
                        '        if expected_round == 0:\n'
                        '            fail("initial review requires the assigned jury")\n')
    ledger = insert(ledger, '        if self.author_active.get(author, "") == e["id"]:\n',
                    '        self._release_local(e)\n')
    ledger = insert(ledger, "        self.credited_order.append(key)\n        if key in self.pending_cards:\n",
                    '        self.extra_state["jury:credited:" + header["proposition_hash"]] = key\n')
    ledger = insert(ledger, '        states = []\n        for content_key in self._content_keys(r["evidence"]):\n',
                    '        if self.jury_assignment(key):\n'
                    '            fail("jury draw already committed")\n')
    ledger += "\n" + indent(shared, "    ")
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
    if emit:
        import sys
        sys.stdout.buffer.write({"ledger": ledger, "jury": jury}[emit].encode())
        return
    directory.mkdir(parents=True, exist_ok=True)
    for name, value in [("ledger", ledger), ("jury", jury)]:
        compile(value, name, "exec")
        (directory / (name + ".py")).write_text(value)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--compatible", action="store_true", help="build the opt-in V6 in-place experiment")
    parser.add_argument("--out", type=Path)
    parser.add_argument("--emit", choices=["ledger", "jury"], help="write only the requested source to stdout")
    args = parser.parse_args()
    if args.emit and args.out:
        parser.error("--emit cannot write to a directory")
    destination = args.out or ROOT / ".data" / ("jury-compatible" if args.compatible else "jury-pilot")
    build(destination, compatible=args.compatible, emit=args.emit)
