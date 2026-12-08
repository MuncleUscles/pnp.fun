"""Regression tests for the optional unpackZ proof tactic."""
import unittest
from unittest.mock import patch

import z3

from ratchet import evm_miter, partition_unpackz, symbolic_evm
from ratchet.common import Counterexample


def output(terms, flag):
    raw = tuple((w, i) for w in [*terms, flag] for i in range(32))
    return symbolic_evm.Outcome((), True, raw, 1, 'return', 0)


class UnpackZPartitionTests(unittest.TestCase):
    def setUp(self):
        self.f = [z3.BitVec(f'cd_{4 + 18*i}', 8) for i in range(128)]
        self.terms = [term for f in self.f for term in
                      (z3.ZeroExt(248, f), z3.ZeroExt(248, f + 1))]
        groups = [z3.Not(z3.Or(f == 0, f == 255)) for f in self.f]
        self.flag = z3.If(z3.And(*groups), z3.BitVecVal(1, 256),
                          z3.BitVecVal(0, 256))
        self.ref = output(self.terms, self.flag)

    def test_partition_accepts_equivalent_rearranged_flag(self):
        flag = z3.If(z3.And(*reversed(self.flag.arg(0).children())),
                     self.flag.arg(1), self.flag.arg(2))
        self.assertTrue(partition_unpackz.prove_partitioned_outputs(
            self.ref, output(self.terms, flag)))

    def test_partition_refuses_equivalent_but_cross_region_term(self):
        other = self.terms.copy()
        other[0] = z3.If(self.f[1] == 0, other[0], other[0])
        # The tactic is deliberately conservative even when the extraneous
        # dependency is removable by another solver strategy.
        self.assertFalse(partition_unpackz.prove_partitioned_outputs(
            self.ref, output(other, self.flag)))

    def test_partition_refuses_wrong_word_and_missing_norm_atom(self):
        changed = self.terms.copy()
        changed[0] = changed[0] ^ 1
        self.assertFalse(partition_unpackz.prove_partitioned_outputs(
            self.ref, output(changed, self.flag)))
        conditions = self.flag.arg(0).children()
        conditions[0] = z3.Not(self.f[0] == 0)
        changed_flag = z3.If(z3.And(*conditions), self.flag.arg(1), self.flag.arg(2))
        self.assertFalse(partition_unpackz.prove_partitioned_outputs(
            self.ref, output(self.terms, changed_flag)))

    def test_unsupported_shape_falls_back_and_replays_wrong_output(self):
        # Two tiny runtimes with a single mismatching return word. The unpackZ
        # tactic cannot handle their shape. The ordinary miter must still run.
        ref = bytes.fromhex('600160005260206000f3')
        candidate = bytes.fromhex('600260005260206000f3')
        with patch.object(partition_unpackz, 'prove_partitioned_outputs',
                          wraps=partition_unpackz.prove_partitioned_outputs) as tactic:
            with self.assertRaisesRegex(Counterexample, 'replayed concretely'):
                evm_miter.prove_equivalent(ref, candidate,
                                           target_id='mldsa-unpackz256-packed-evm')
            tactic.assert_called_once()
