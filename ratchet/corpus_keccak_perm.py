"""Wave 4.1 corpus generator and independent Python model (filled in per target).

Inputs only: the checker compares reference and candidate on these vectors and
cross-checks revm; the model never decides equivalence.
"""
from .evm_corpora import encode, ints, malformed, stream, word  # noqa: F401

GENERATORS = {}
