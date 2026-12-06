"""Strict PUSH-aware disassembler and pure-static opcode gate for `evm-equivalence-v1`.

The scan is linear over the whole runtime code: every byte is either an opcode
or an immediate of the PUSH that precedes it. Any byte outside the allowlist in
opcode position rejects the program, even in unreachable code; a PUSH whose
immediate would run past the end of code is rejected so implicit zero padding
can never change PUSH semantics. Constant tables belong in PUSH immediates and
are read with CODECOPY.

CALLVALUE (0x34) is admitted and modelled as the constant 0: the checker's
theorem is about STATICCALL-style invocation, where value is always 0, and the
gas harness calls with value 0. GAS, environment, block, storage, log, call and
create opcodes are forbidden.
"""
from .common import require

MAX_CODE = 24576  # EIP-170

ALLOWED = {0x00} | set(range(0x01, 0x0c)) | set(range(0x10, 0x1e)) | {
    0x20,              # KECCAK256
    0x34,              # CALLVALUE (constant 0 under STATICCALL)
    0x35, 0x36, 0x37,  # CALLDATALOAD CALLDATASIZE CALLDATACOPY
    0x38, 0x39,        # CODESIZE CODECOPY (own immutable code)
    0x50, 0x51, 0x52, 0x53,  # POP MLOAD MSTORE MSTORE8
    0x56, 0x57, 0x58, 0x59, 0x5b, 0x5e,  # JUMP JUMPI PC MSIZE JUMPDEST MCOPY
} | set(range(0x5f, 0x80)) | set(range(0x80, 0x90)) | set(range(0x90, 0xa0)) | {0xf3, 0xfd, 0xfe}

NAMES = {
    0x00: 'STOP', 0x01: 'ADD', 0x02: 'MUL', 0x03: 'SUB', 0x04: 'DIV', 0x05: 'SDIV', 0x06: 'MOD', 0x07: 'SMOD',
    0x08: 'ADDMOD', 0x09: 'MULMOD', 0x0a: 'EXP', 0x0b: 'SIGNEXTEND', 0x10: 'LT', 0x11: 'GT', 0x12: 'SLT',
    0x13: 'SGT', 0x14: 'EQ', 0x15: 'ISZERO', 0x16: 'AND', 0x17: 'OR', 0x18: 'XOR', 0x19: 'NOT', 0x1a: 'BYTE',
    0x1b: 'SHL', 0x1c: 'SHR', 0x1d: 'SAR', 0x20: 'KECCAK256', 0x34: 'CALLVALUE', 0x35: 'CALLDATALOAD',
    0x36: 'CALLDATASIZE', 0x37: 'CALLDATACOPY', 0x38: 'CODESIZE', 0x39: 'CODECOPY', 0x50: 'POP', 0x51: 'MLOAD',
    0x52: 'MSTORE', 0x53: 'MSTORE8', 0x56: 'JUMP', 0x57: 'JUMPI', 0x58: 'PC', 0x59: 'MSIZE', 0x5b: 'JUMPDEST',
    0x5e: 'MCOPY', 0x5f: 'PUSH0', 0xf3: 'RETURN', 0xfd: 'REVERT', 0xfe: 'INVALID',
    # Forbidden names, for diagnostics only.
    0x30: 'ADDRESS', 0x31: 'BALANCE', 0x32: 'ORIGIN', 0x33: 'CALLER', 0x3a: 'GASPRICE', 0x3b: 'EXTCODESIZE',
    0x3c: 'EXTCODECOPY', 0x3d: 'RETURNDATASIZE', 0x3e: 'RETURNDATACOPY', 0x3f: 'EXTCODEHASH', 0x40: 'BLOCKHASH',
    0x41: 'COINBASE', 0x42: 'TIMESTAMP', 0x43: 'NUMBER', 0x44: 'PREVRANDAO', 0x45: 'GASLIMIT', 0x46: 'CHAINID',
    0x47: 'SELFBALANCE', 0x48: 'BASEFEE', 0x49: 'BLOBHASH', 0x4a: 'BLOBBASEFEE', 0x54: 'SLOAD', 0x55: 'SSTORE',
    0x5a: 'GAS', 0x5c: 'TLOAD', 0x5d: 'TSTORE', 0xa0: 'LOG0', 0xa1: 'LOG1', 0xa2: 'LOG2', 0xa3: 'LOG3', 0xa4: 'LOG4',
    0xf0: 'CREATE', 0xf1: 'CALL', 0xf2: 'CALLCODE', 0xf4: 'DELEGATECALL', 0xf5: 'CREATE2', 0xfa: 'STATICCALL',
    0xff: 'SELFDESTRUCT', 0x1e: 'CLZ',
}
for _n in range(1, 33):
    NAMES[0x5f + _n] = 'PUSH%d' % _n
for _n in range(1, 17):
    NAMES[0x7f + _n] = 'DUP%d' % _n
    NAMES[0x8f + _n] = 'SWAP%d' % _n


def name(op):
    return NAMES.get(op, 'UNASSIGNED_0x%02x' % op)


def parse_hex(text):
    require(isinstance(text, str), 'Bytecode must be a hex string')
    body = text[2:] if text.startswith('0x') else text
    require(len(body) % 2 == 0 and all(c in '0123456789abcdef' for c in body), 'Bytecode must be lowercase even-length hex')
    return bytes.fromhex(body)


def disassemble(code):
    """Return (instructions, jumpdests); instructions = [(pc, opcode, immediate_int_or_None)]."""
    require(isinstance(code, (bytes, bytearray)), 'Bytecode bytes required')
    code = bytes(code)
    require(1 <= len(code) <= MAX_CODE, 'Runtime bytecode must be 1..24576 bytes (EIP-170)')
    out, jumpdests, pc = [], set(), 0
    while pc < len(code):
        op = code[pc]
        require(op in ALLOWED, 'Forbidden opcode %s (0x%02x) at pc %d' % (name(op), op, pc))
        if 0x60 <= op <= 0x7f:
            size = op - 0x5f
            require(pc + 1 + size <= len(code), 'Truncated %s immediate at pc %d runs past end of code' % (name(op), pc))
            out.append((pc, op, int.from_bytes(code[pc + 1: pc + 1 + size], 'big')))
            pc += 1 + size
        else:
            if op == 0x5b:
                jumpdests.add(pc)
            out.append((pc, op, 0 if op == 0x5f else None))
            pc += 1
    return out, frozenset(jumpdests)
