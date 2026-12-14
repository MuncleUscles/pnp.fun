"""Generate an isolated V6 trial. No deployed source or normal pilot output changes."""
import argparse
from hashlib import sha256
from pathlib import Path
import subprocess
import sys
from textwrap import indent

ROOT = Path(__file__).resolve().parents[1]
PINS = {
    "ledger": "596a5626695ce0b6dba3905325a8d1a1548419de5bdbd9c65facc2f8741c5d95",
    "jury": "1b526797df7dd95e09e11bd782ce5b65cbdcd5a17b59821c6d35de12dc672ae4",
}


def compatible(name):
    code = subprocess.check_output([sys.executable, "-I", str(ROOT / "scripts/build_jury_pilot.py"),
                                    "--compatible", "--emit", name])
    if sha256(code).hexdigest() != PINS[name]:
        raise ValueError(f"review changed compatible {name} before the single-track trial")
    return code.decode()


def fast_ledger(source):
    # Fail on a changed anchor even if a future base hash is repinned.
    def splice(start, end, replacement=""):
        nonlocal source
        if source.count(start) != 1 or source.count(end) != 1:
            raise ValueError("ambiguous compatible build anchor")
        pos = source.index(start)
        source = source[:pos] + replacement + source[source.index(end, pos + len(start)):]

    methods = (ROOT / "contracts/parallel/fast.inc").read_text()
    splice("    @gl.public.write\n    def configure_juries(", "    @gl.public.view\n    def jury_config(",
           indent(methods, "    ") + "\n\n")
    splice("    @gl.public.view\n    def jury_candidate(", "    @gl.public.view\n    def jury_assignment(")
    splice("        if not self.jury_candidate(key)", '            fail("no pending initial review")',
           '''        if (not self.jury_enrolled(key) or r["status"] != "submitted" or r["round"] != 0
                or r["evidence"]["policy"] != self.policy or r["evidence"]["evidence_kind"] != "formal"
                or r["adjudication_started_round"] != 0 or r["adjudication_finished_round"] != -1):
''')
    splice("    @gl.public.write\n    def assign_jury(", "    @gl.public.view\n    def jury_review(")
    splice("    # Exactly two independent claims", "    # In-place experiment only.")
    splice('        registry = gl.get_contract_at(Address(config["pool"]))', '        for address in config["juries"]:')
    splice("    @gl.public.write\n    def register_jury(", "    def _jury_material(")
    if any(part in source for part in ('["pool"]', 'def register_jury', 'def assign_jury', '.reservation(')):
        raise ValueError("unexpected pooled or separate assignment route")
    return source


def build(directory=None, *, emit=None):
    outputs = {"ledger": fast_ledger(compatible("ledger")), "jury": compatible("jury")}
    for name, code in outputs.items():
        compile(code, name, "exec")
    if emit:
        sys.stdout.buffer.write(outputs[emit].encode())
        return
    directory.mkdir(parents=True, exist_ok=True)
    for name, code in outputs.items():
        (directory / (name + ".py")).write_bytes(code.encode())


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--emit", choices=list(PINS))
    args = parser.parse_args()
    build(ROOT / ".data/jury-fast", emit=args.emit)
