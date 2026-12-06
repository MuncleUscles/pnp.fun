"""Quantitative ratchet checkers (keccak24-circuit-v1, evm-equivalence-v1).

Every checker fails closed: any malformed input, solver `sat`/`unknown`,
resource exhaustion or internal inconsistency raises `RatchetError`.
"""
