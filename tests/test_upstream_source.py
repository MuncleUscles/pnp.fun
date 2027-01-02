"""Unit tests for verifier-extracted pinned upstream source snippets and ResearchV6 jury rule."""
import ast
import json
from pathlib import Path
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / 'lean'), str(ROOT / 'scripts')]

from full_lean.upstream_source import (
    MAX_UPSTREAM_SOURCE_CHARS,
    extract_pinned_upstream_source,
)
import verify_full_lean as verifier


class UpstreamSourceExtractionTests(unittest.TestCase):
    def test_extracts_docstrings_comments_and_orders_deterministically(self):
        with tempfile.TemporaryDirectory(prefix='pnp-upstream-src-') as tmp:
            root = Path(tmp)
            bridge_dir = root / 'formal' / 'Bridge'
            spec_dir = root / 'formal' / 'Spec'
            bridge_dir.mkdir(parents=True)
            spec_dir.mkdir(parents=True)

            (bridge_dir / 'Elf64.lean').write_text(
                'namespace Elf64\n\n'
                '/-- Precondition: caller validates section alignment before calling.\n'
                '    Intentional early return on DT_NULL terminator. -/\n'
                '-- Guarded by TCB.md section 3\n'
                'def parseDynamic (bytes : ByteArray) : Option Nat :=\n'
                '  if bytes.size == 0 then none else some bytes.size\n\n'
                '/-- ELF64 header representation. -/\n'
                'structure Header where\n'
                '  magic : Nat\n'
                '  flags : Nat\n'
                'end Elf64\n',
                encoding='utf-8',
            )
            (spec_dir / 'Whir.lean').write_text(
                'namespace Spec\n'
                'namespace Whir\n\n'
                '/-- Core WHIR folding check. -/\n'
                'def verifyRound (x : Nat) : Bool :=\n'
                '  x == 0 -- inline comment preserved\n'
                'end Whir\n'
                'end Spec\n',
                encoding='utf-8',
            )

            stmt = (
                'theorem : (app (app And (app Elf64.parseDynamic #0)) '
                '(app (app Eq Elf64.Header.mk) (app Spec.Whir.verifyRound #1)))'
            )
            snippet = extract_pinned_upstream_source(
                stmt,
                None,
                None,
                imports=['Bridge.Elf64', 'Spec.Whir', 'Mathlib.Data.Nat.Basic'],
                search_roots=[root],
            )
            self.assertIsNotNone(snippet)
            self.assertLessEqual(len(snippet), MAX_UPSTREAM_SOURCE_CHARS)
            # Captures docstring, preceding comment, and inline comment.
            self.assertIn('Precondition: caller validates section alignment', snippet)
            self.assertIn('Guarded by TCB.md section 3', snippet)
            self.assertIn('ELF64 header representation.', snippet)
            self.assertIn('Core WHIR folding check.', snippet)
            self.assertIn('inline comment preserved', snippet)
            # Deterministic ordering by (rel_path, line_no): Bridge/Elf64.lean precedes Spec/Whir.lean.
            idx_elf = snippet.index('formal/Bridge/Elf64.lean:')
            idx_whir = snippet.index('formal/Spec/Whir.lean:')
            self.assertLess(idx_elf, idx_whir)
            # Identical across repeated calls.
            self.assertEqual(
                snippet,
                extract_pinned_upstream_source(
                    stmt,
                    None,
                    None,
                    imports=['Spec.Whir', 'Bridge.Elf64'],
                    search_roots=[root],
                ),
            )

    def test_extracts_bare_symbol_only_from_imported_upstream_module(self):
        with tempfile.TemporaryDirectory(prefix='pnp-upstream-bare-') as tmp:
            root = Path(tmp)
            (root / 'EthLib').mkdir()
            (root / 'EthLib' / 'Gossip.lean').write_text(
                '/-- Imported gossip rule docstring. -/\n'
                'def validateBlockGossip (slot : Nat) : Bool := slot > 0\n',
                encoding='utf-8',
            )
            (root / 'EthLib' / 'Unrelated.lean').write_text(
                '/-- Should not match bare name from non-imported file. -/\n'
                'def otherHelper (slot : Nat) : Bool := slot == 0\n',
                encoding='utf-8',
            )
            stmt = 'theorem : (app validateBlockGossip #0) (app otherHelper #0)'
            snippet = extract_pinned_upstream_source(
                stmt,
                None,
                None,
                imports=['EthLib.Gossip'],
                search_roots=[root],
            )
            self.assertIsNotNone(snippet)
            self.assertIn('Imported gossip rule docstring.', snippet)
            self.assertIn('def validateBlockGossip', snippet)
            self.assertNotIn('otherHelper', snippet)

    def test_enforces_3500_char_cap(self):
        with tempfile.TemporaryDirectory(prefix='pnp-upstream-cap-') as tmp:
            root = Path(tmp)
            (root / 'Spec').mkdir()
            defs = ['namespace Spec\n']
            refs = []
            for i in range(25):
                defs.append(f'/-- Docstring {i}: ' + ('x' * 120) + ' -/\n')
                defs.append(f'def targetFn{i} (n : Nat) : Nat :=\n  n + {i} -- ' + ('y' * 80) + '\n\n')
                refs.append(f'(app Spec.targetFn{i} #0)')
            defs.append('end Spec\n')
            (root / 'Spec' / 'Big.lean').write_text(''.join(defs), encoding='utf-8')
            stmt = 'theorem : ' + ' '.join(refs)
            snippet = extract_pinned_upstream_source(
                stmt,
                None,
                None,
                imports=['Spec.Big'],
                search_roots=[root],
            )
            self.assertIsNotNone(snippet)
            self.assertLessEqual(len(snippet), MAX_UPSTREAM_SOURCE_CHARS)
            self.assertGreater(len(snippet), 2000)

    def test_alphabetical_decoy_imports_cannot_starve_conclusion_target(self):
        with tempfile.TemporaryDirectory(prefix='pnp-upstream-decoy-') as tmp:
            root = Path(tmp)
            base_dir = root / 'EthLib' / 'Base'
            net_dir = root / 'EthLib' / 'Networking'
            base_dir.mkdir(parents=True)
            net_dir.mkdir(parents=True)

            # Create 4 huge alphabetically earlier decoy files (each ~1,600 chars)
            for letter in ('A', 'B', 'C', 'D'):
                lines = [f'namespace EthLib.Base.{letter}\n', f'/-- Huge decoy {letter}. -/\n', f'def decoy{letter} (x : Nat) : Nat :=\n']
                for j in range(25):
                    lines.append(f'  let v{j} := x + {j} -- ' + ('d' * 45) + '\n')
                lines.append('  v24\nend EthLib.Base.' + letter + '\n')
                (base_dir / f'{letter}.lean').write_text(''.join(lines), encoding='utf-8')

            # Real target is alphabetically last: EthLib/Networking/ZTarget.lean
            (net_dir / 'ZTarget.lean').write_text(
                'namespace EthLib.Networking.ZTarget\n'
                '/-- Real target handshake validator. -/\n'
                'def acceptHandshake (nonce : Nat) : Bool :=\n'
                '  nonce != 0\n'
                'end EthLib.Networking.ZTarget\n',
                encoding='utf-8',
            )

            imports = [
                'EthLib.Base.A', 'EthLib.Base.B', 'EthLib.Base.C', 'EthLib.Base.D',
                'EthLib.Networking.ZTarget',
            ]

            # Case 1: Decoys in hypotheses/binders, target in conclusion (after →)
            stmt_arrow = (
                'theorem t (a : EthLib.Base.A.decoyA x) : '
                'EthLib.Base.B.decoyB x = 0 → EthLib.Base.C.decoyC x = 0 → '
                'EthLib.Base.D.decoyD x = 0 → EthLib.Networking.ZTarget.acceptHandshake x = true'
            )
            snippet1 = extract_pinned_upstream_source(stmt_arrow, imports=imports, search_roots=[root])
            self.assertIsNotNone(snippet1)
            self.assertLessEqual(len(snippet1), MAX_UPSTREAM_SOURCE_CHARS)
            self.assertIn('def acceptHandshake', snippet1)
            self.assertIn('Real target handshake validator.', snippet1)
            # Conclusion target must appear BEFORE alphabetical decoy A.
            self.assertLess(snippet1.index('ZTarget.lean:'), snippet1.index('Base/A.lean:'))

            # Case 2: Nested s-expr forall decoys, target in innermost conclusion body
            stmt_sexpr = (
                'theorem : (forall _ (app EthLib.Base.A.decoyA #0) '
                '(forall _ (app EthLib.Base.B.decoyB #1) '
                '(forall _ (app EthLib.Base.C.decoyC #2) '
                '(forall _ (app EthLib.Base.D.decoyD #3) '
                '(app EthLib.Networking.ZTarget.acceptHandshake #0)))))'
            )
            snippet2 = extract_pinned_upstream_source(stmt_sexpr, imports=imports, search_roots=[root])
            self.assertIsNotNone(snippet2)
            self.assertIn('def acceptHandshake', snippet2)
            self.assertLess(snippet2.index('ZTarget.lean:'), snippet2.index('Base/A.lean:'))

            # Case 3: Even if ALL 4 huge decoys are stuffed inside the conclusion itself,
            # fair per-snippet allocation prevents A..D from starving ZTarget!
            stmt_same_tier = (
                'theorem : (app EthLib.Base.A.decoyA #0) (app EthLib.Base.B.decoyB #0) '
                '(app EthLib.Base.C.decoyC #0) (app EthLib.Base.D.decoyD #0) '
                '(app EthLib.Networking.ZTarget.acceptHandshake #0)'
            )
            snippet3 = extract_pinned_upstream_source(stmt_same_tier, imports=imports, search_roots=[root])
            self.assertIsNotNone(snippet3)
            self.assertLessEqual(len(snippet3), MAX_UPSTREAM_SOURCE_CHARS)
            self.assertIn('def acceptHandshake', snippet3)
            self.assertIn('Real target handshake validator.', snippet3)

    def test_leanxmss_vrf_sources_are_searched_after_the_existing_roots(self):
        from full_lean.upstream_source import DEFAULT_UPSTREAM_ROOTS
        roots = list(DEFAULT_UPSTREAM_ROOTS)
        self.assertEqual(roots[0], '/opt/full-lean')
        self.assertEqual(roots.count('/opt/full-lean/.lake/packages/leanxmss/formal'), 1)
        self.assertEqual(roots.count('/opt/full-lean/.lake/packages/Kraken'), 1)

    def test_graceful_none_fallback(self):
        # Empty / Mathlib-only statement returns None.
        self.assertIsNone(extract_pinned_upstream_source('theorem : (app Eq Nat.zero Nat.zero)', None, None))
        # Missing roots return None without raising.
        self.assertIsNone(
            extract_pinned_upstream_source(
                'theorem : (app Elf64.parseDynamic #0)',
                None,
                None,
                imports=['Bridge.Elf64'],
                search_roots=['/nonexistent/path/for/pnp/test'],
            )
        )
        # Non-string input returns None safely.
        self.assertIsNone(extract_pinned_upstream_source(None, None, None))
        # Exposed on verify_full_lean module.
        self.assertIs(verifier.extract_pinned_upstream_source, extract_pinned_upstream_source)

    def test_research_v6_contract_syntax_and_jury_rule(self):
        contract_path = ROOT / 'contracts' / 'research_v6.py'
        source = contract_path.read_text(encoding='utf-8')
        # Valid Python syntax.
        ast.parse(source, filename=str(contract_path))
        # Jury rule references verifier_pinned_upstream_source, docstring/TCB cross-checking, and anti-farming rules.
        self.assertIn('verifier_pinned_upstream_source', source)
        self.assertIn('TCB.md/LIMITATIONS.md', source)
        self.assertIn('Anti-farming rules:', source)
        self.assertIn('f_eq_error_<variant>_iff', source)
        self.assertIn('intake_automation', source)
        self.assertIn('min_step_delta', source)


if __name__ == '__main__':
    unittest.main()
