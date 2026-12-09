#!/usr/bin/env bash
set -euo pipefail
# Reads the paths a pull request changes, one per line, and prints "false" only when none of them
# can reach the full-Lean jobs. Those jobs build the pinned images from github/FullLean*.Dockerfile
# and run tests/test_full_lean.py, which loads lean/, scripts/verify_full_lean.py and
# tests/fixtures/. The list below names what is known not to reach them; any other path, an empty
# list, or a path git had to quote prints "true", so an unrecognized change always runs the jobs.
needed=false
seen=false
while IFS= read -r changed || [[ -n "$changed" ]]; do
  [[ -z "$changed" ]] && continue
  seen=true
  case "$changed" in
    .github/workflows/*lean*) needed=true ;;
    public/* | ratchet/* | tests/fuzz_bv2int.py | tests/test_bv2int*.py | tests/test_ratchet*.py | \
      *.mjs | *.css | *.html | *.md | .github/workflows/*.yml) ;;
    *) needed=true ;;
  esac
done
[[ "$seen" == true ]] || needed=true
echo "$needed"
