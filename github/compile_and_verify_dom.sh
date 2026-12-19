#!/usr/bin/env bash
# Trusted in-container Rattle + AnTT verification & whole-program O3 compilation driver
# for `rattle-json-dom-v1` (`rfc8259-dom-tape-x86`: `json_dom_spec` + `json_dom_candidate` + `json_dom_runner`).
set -euo pipefail
export RATCHET_SPEC_CRATE=json_dom_spec
export RATCHET_CAND_CRATE=json_dom_candidate
export RATCHET_HARNESS_SUBDIR=json_dom_harness
export RATCHET_RUNNER_CRATE=json_dom_runner
exec "$(dirname -- "${BASH_SOURCE[0]}")/compile_and_verify.sh" "$@"
