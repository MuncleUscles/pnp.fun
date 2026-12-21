"""In-container entry point: `python3 -I -B /trusted/ratchet/run.py CHECKER /input/artifact.json`.

Runs one checker on one artifact and prints exactly one bounded JSON object on
stdout. Exit status 0 only for a full pass; any failure prints {"result": "fail"}
and exits 1. The host never trusts anything but this JSON from a fresh container.
"""
import json
import sys

sys.dont_write_bytecode = True
if '/trusted' not in sys.path:
    sys.path.insert(0, '/trusted')

MAX_ARTIFACT = 48 * 1024 * 1024


def tool_report(checker, pinned):
    from importlib.metadata import version
    actual = {}
    if 'z3-solver' in pinned:
        actual['z3-solver'] = version('z3-solver')
    if 'python-sat' in pinned:
        actual['python-sat'] = version('python-sat')
    return actual


def check(checker, raw, require_pins):
    from ratchet.common import RatchetError
    if checker == 'keccak24-circuit-v1':
        from ratchet import keccak_miter as M
        actual = tool_report(checker, M.TOOL_PINS)
        if require_pins and any(M.TOOL_PINS[k] != v for k, v in actual.items()):
            raise RatchetError('Solver versions differ from the pinned reference: %s' % actual)
        result = M.verify_bytes(raw, workers=2)
        return {**result, 'tools': actual}
    if checker == 'evm-equivalence-v1':
        from ratchet import evm_gas, evm_miter as E
        actual = tool_report(checker, E.TOOL_PINS)
        if require_pins and actual.get('z3-solver') != E.TOOL_PINS['z3-solver']:
            raise RatchetError('Solver versions differ from the pinned reference: %s' % actual)
        with evm_gas.Anvil(evm_gas.binary_path()) as anvil:
            if require_pins and E.TOOL_PINS['foundry'].split()[0].lstrip('v') not in anvil.version:
                raise RatchetError('anvil version differs from the pinned reference: ' + anvil.version)
            result = E.verify_bytes(raw, anvil)
        return {**result, 'tools': actual}
    if checker == 'evm-staged-keccak-v1':
        from ratchet import evm_gas, evm_staged_keccak as SK
        actual = tool_report(checker, SK.TOOL_PINS)
        if require_pins:
            if any(SK.TOOL_PINS[k] != v for k, v in actual.items()):
                raise RatchetError('Solver versions differ from the pinned reference: %s' % actual)
            if '%d.%d' % sys.version_info[:2] != SK.TOOL_PINS['python3']:
                raise RatchetError('python3 differs from the pinned %s' % SK.TOOL_PINS['python3'])
        with evm_gas.Anvil(evm_gas.binary_path()) as anvil:
            if require_pins and SK.TOOL_PINS['foundry'].split()[0].lstrip('v') not in anvil.version:
                raise RatchetError('anvil version differs from the pinned reference: ' + anvil.version)
            result = SK.verify_bytes(raw, anvil, workers=2)
        return {**result, 'tools': actual}
    if checker == 'evm-staged-sphincs-v1':
        from ratchet import evm_gas, evm_staged_sphincs as SS
        actual = tool_report(checker, SS.TOOL_PINS)
        if require_pins:
            if any(SS.TOOL_PINS[k] != v for k, v in actual.items()):
                raise RatchetError('Solver versions differ from the pinned reference: %s' % actual)
            if '%d.%d' % sys.version_info[:2] != SS.TOOL_PINS['python3']:
                raise RatchetError('python3 differs from the pinned %s' % SS.TOOL_PINS['python3'])
        with evm_gas.Anvil(evm_gas.binary_path()) as anvil:
            if require_pins and SS.TOOL_PINS['foundry'].split()[0].lstrip('v') not in anvil.version:
                raise RatchetError('anvil version differs from the pinned reference: ' + anvil.version)
            result = SS.verify_bytes(raw, anvil, workers=4)
        return {**result, 'tools': actual}
    if checker == 'rattle-json-v1':
        from ratchet import rattle_json as RJ
        result = RJ.verify_bytes(raw)
        return {**result, 'tools': dict(RJ.TOOL_PINS)}
    if checker == 'rattle-json-dom-v1':
        from ratchet import rattle_json_dom as RJD
        result = RJD.verify_bytes(raw)
        return {**result, 'tools': dict(RJD.TOOL_PINS)}
    if checker == 'verified-wasm-v1':
        from ratchet import verified_wasm as VW
        result = VW.verify_bytes(raw)
        return {**result, 'tools': dict(VW.TOOL_PINS)}
    if checker == 'antt-false-v1':
        from ratchet import antt_false as AF
        result = AF.verify_bytes(raw)
        return {**result, 'tools': dict(AF.TOOL_PINS)}
    raise RatchetError('Unknown checker')


def main(argv):
    try:
        if len(argv) != 3:
            raise ValueError('usage: run.py CHECKER ARTIFACT')
        with open(argv[2], 'rb') as stream:
            raw = stream.read(MAX_ARTIFACT + 1)
        if len(raw) > MAX_ARTIFACT:
            raise ValueError('Artifact exceeds bound')
        result = check(argv[1], raw, require_pins=True)
        result['report'] = {k: v for k, v in result.get('report', {}).items() if k != 'stages'}
        print(json.dumps({'result': 'pass', **result}, sort_keys=True))
        return 0
    except Exception as error:  # noqa: BLE001 - every failure is a fail-closed verdict
        print(json.dumps({'result': 'fail', 'error': (type(error).__name__ + ': ' + str(error))[:2800]}, sort_keys=True))
        return 1


if __name__ == '__main__':
    raise SystemExit(main(sys.argv))
