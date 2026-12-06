"""Shared strict-input helpers for ratchet checkers."""
import hashlib
import json
import re

CHECKER_ID = re.compile(r'[a-z0-9][a-z0-9_.-]{0,63}')
HEX64 = re.compile(r'[a-f0-9]{64}')


class RatchetError(ValueError):
    """Verification failed closed. Never a pass."""


class Counterexample(RatchetError):
    """A solver model that was replayed concretely and shows a real discrepancy."""

    def __init__(self, message, **details):
        super().__init__(message)
        self.details = details


def require(ok, message):
    if not ok:
        raise RatchetError(message)


def _unique(items):
    result = {}
    for key, value in items:
        require(key not in result, 'Duplicate JSON key: ' + str(key)[:64])
        result[key] = value
    return result


def _no_constant(name):
    raise RatchetError('Non-finite JSON constant rejected: ' + name)


def strict_json(raw, maximum):
    """Parse bounded UTF-8 JSON rejecting duplicate keys, NaN/Infinity and floats."""
    require(isinstance(raw, (bytes, bytearray)), 'JSON bytes required')
    require(len(raw) <= maximum, 'JSON input exceeds bound')
    try:
        text = bytes(raw).decode('utf-8', 'strict')
    except UnicodeDecodeError as error:
        raise RatchetError('JSON input must be UTF-8') from error
    try:
        return json.loads(text, object_pairs_hook=_unique, parse_constant=_no_constant,
                          parse_float=lambda s: _no_constant('float ' + s[:32]))
    except RecursionError as error:
        raise RatchetError('JSON nesting too deep') from error
    except json.JSONDecodeError as error:
        raise RatchetError('Malformed JSON: ' + str(error)[:200]) from error
    except ValueError as error:
        # e.g. an integer literal beyond Python's int-string conversion limit.
        raise RatchetError('Malformed JSON value: ' + str(error)[:200]) from error


def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(',', ':'), ensure_ascii=False).encode()


def sha256_hex(data):
    return hashlib.sha256(data).hexdigest()


def is_int(value):
    return type(value) is int


def exact_keys(value, required, optional=()):
    require(isinstance(value, dict), 'JSON object required')
    keys = set(value)
    require(set(required) <= keys <= set(required) | set(optional),
            'Exact fields required: ' + ','.join(sorted(required)))
