"""Minimal EVM assembler for tests and fixtures (not used by the checker).

Tokens: mnemonics (ADD, PUSH1..PUSH32 followed by a value, PUSH0), `name:` defines
a label at a JUMPDEST position (the JUMPDEST must be written explicitly), `@name`
pushes the label address with PUSH2, `0x..` raw value pushes with the minimal PUSHn,
`raw:hex` emits raw bytes.
"""
from .evm_disasm import NAMES

OPCODES = {name: op for op, name in NAMES.items() if not name.startswith('UNASSIGNED')}


def _push(value):
    if value == 0:
        return bytes([0x5f])
    size = max(1, (value.bit_length() + 7) // 8)
    return bytes([0x5f + size]) + value.to_bytes(size, 'big')


def assemble(source):
    tokens = source.replace(',', ' ').split()
    out, labels_now, fixups = bytearray(), {}, []
    i = 0
    if True:
        while i < len(tokens):
            tok = tokens[i]
            if tok.endswith(':'):
                labels_now[tok[:-1]] = len(out)
            elif tok.startswith('@'):
                out += b'\x61' + b'\x00\x00'
                fixups.append((len(out) - 2, tok[1:]))
            elif tok.startswith('raw:'):
                out += bytes.fromhex(tok[4:])
            elif tok.startswith('0x') or tok.isdigit():
                out += _push(int(tok, 0))
            elif tok.startswith('PUSH') and tok != 'PUSH0':
                size = int(tok[4:])
                value = int(tokens[i + 1], 0)
                out += bytes([0x5f + size]) + value.to_bytes(size, 'big')
                i += 1
            else:
                out.append(OPCODES[tok])
            i += 1
    for pos, name in fixups:
        out[pos:pos + 2] = labels_now[name].to_bytes(2, 'big')
    return bytes(out)
