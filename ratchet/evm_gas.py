"""Exact frame-gas measurement on revm through a private, offline `anvil` (Foundry).

The runtime bytecode is installed with a `debug_traceCall` state override and
called with value 0 from a fixed sender. The metric is the gas consumed inside
the callee frame (opcode + memory-expansion costs), read from revm's struct log:

    frame_gas = steps[0].gas - (steps[-1].gas - steps[-1].gasCost)

It excludes intrinsic/calldata/EIP-7623 floor costs and any caller overhead, so
it equals the callee-side cost of a STATICCALL to the deployed code. anvil binds
to 127.0.0.1 only (inside the --network=none container, loopback still exists).
"""
import json
import os
import socket
import subprocess
import time
import urllib.request

from .common import RatchetError, require

HARDFORK = 'prague'
TARGET = '0x00000000000000000000000000000000000c0de0'
SENDER = '0x0000000000000000000000000000000000005e4d'
CALL_GAS = 30_000_000


def _free_port():
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(('127.0.0.1', 0))
        return s.getsockname()[1]


class Anvil:
    def __init__(self, binary='anvil'):
        self.binary = binary
        self.proc = None
        self.url = None
        self.version = None

    def __enter__(self):
        port = _free_port()
        self.version = subprocess.run([self.binary, '--version'], capture_output=True, text=True, timeout=30,
                                      check=True).stdout.strip().splitlines()[0]
        self.proc = subprocess.Popen(
            [self.binary, '--host', '127.0.0.1', '--port', str(port), '--hardfork', HARDFORK, '--silent',
             '--no-mining', '--accounts', '0', '--gas-limit', str(CALL_GAS * 2), '--chain-id', '31337',
             '--disable-default-create2-deployer'],
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
        self.url = 'http://127.0.0.1:%d' % port
        deadline = time.monotonic() + 30
        while True:
            try:
                self.rpc('eth_chainId', [])
                break
            except (OSError, RatchetError):
                require(time.monotonic() < deadline and self.proc.poll() is None, 'anvil did not start')
                time.sleep(0.1)
        return self

    def __exit__(self, *exc):
        if self.proc and self.proc.poll() is None:
            self.proc.kill()
            self.proc.wait(timeout=10)

    def rpc(self, method, params):
        body = json.dumps({'jsonrpc': '2.0', 'id': 1, 'method': method, 'params': params}).encode()
        request = urllib.request.Request(self.url, data=body, headers={'Content-Type': 'application/json'})
        with urllib.request.urlopen(request, timeout=120) as response:
            raw = response.read(64 * 1024 * 1024 + 1)
        require(len(raw) <= 64 * 1024 * 1024, 'anvil response too large')
        reply = json.loads(raw)
        if 'error' in reply:
            raise RatchetError('anvil %s error: %s' % (method, str(reply['error'])[:300]))
        return reply['result']

    def measure(self, code, calldata):
        """Return (ok, return_bytes, frame_gas) for one call with value 0."""
        trace = self.rpc('debug_traceCall', [
            {'from': SENDER, 'to': TARGET, 'data': '0x' + bytes(calldata).hex(), 'gas': hex(CALL_GAS), 'value': '0x0'},
            'latest',
            {'stateOverrides': {TARGET: {'code': '0x' + bytes(code).hex()}},
             'disableStack': True, 'disableStorage': True, 'enableMemory': False, 'enableReturnData': False}])
        logs = trace.get('structLogs') or []
        require(logs, 'revm trace has no steps')
        require(all(step.get('depth') == 1 for step in logs), 'unexpected nested frame in trace')
        first, last = logs[0], logs[-1]
        gas = int(first['gas']) - (int(last['gas']) - int(last['gasCost']))
        ret = trace.get('returnValue') or ''
        ret = ret[2:] if ret.startswith('0x') else ret
        return (not trace.get('failed', False)), bytes.fromhex(ret), gas


def available(binary='anvil'):
    try:
        subprocess.run([binary, '--version'], capture_output=True, timeout=30, check=True)
        return True
    except (OSError, subprocess.SubprocessError):
        return False


def binary_path():
    return os.environ.get('RATCHET_ANVIL', 'anvil')
