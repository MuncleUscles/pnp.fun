#!/usr/bin/env bash
# Trusted in-container Rattle + AnTT verification & whole-program O3 compilation driver.
# Invoked inside `--network=none --read-only --cap-drop=ALL --user=65534:65534` by `ratchet/rattle_json.py`.
#
# Arguments: <CAND_DIR> <BUILD_DIR> <OUT_ELF>
set -euo pipefail

CAND_DIR="$1"
BUILD_DIR="$2"
OUT_ELF="$3"

RATTLE="${RATCHET_BIN:-/opt/rattle/bin/rattle}"
ANTT_CORE="${RATCHET_ANTT_CORE:-/opt/rattle/bin/antt-core}"
PREBUILT="${RATCHET_PREBUILT:-/opt/rattle/prebuilt}"
THREADS="${RATTLE_THREADS:-4}"
MEM_LIMIT="${ANTT_PROCESS_MEMORY:-10GiB}"

# Match Bazel's prover & optimizer glibc heap tuning (`rattle/bazel/malloc.bzl`).
export GLIBC_TUNABLES="glibc.malloc.top_pad=67108864:glibc.malloc.hugetlb=1:glibc.malloc.tcache_count=1000"

mkdir -p "$BUILD_DIR"

# Load pre-computed 41/42-library logic flags (`LOGIC_ARGS` and `LINUX_LOGIC_ARGS`) baked at image build time.
source "$PREBUILT/logic_flags.env"

# RT-1 Symbol Isolation: `json_candidate` ONLY sees `core`, `alloc`, and `json_spec` interfaces!
# `std` (and `os`) are never passed in `--interface` to `json_candidate`, making `std::env`, `std::fs`,
# `std::sync::Mutex`, `std::thread_local!`, etc. unresolvable at the compiler symbol table level.
CAND_DIRECT_DEPS=(core alloc json_spec)
CAND_IFACE_ARGS=()
CAND_CG_IFACE_ARGS=()
for c in "${CAND_DIRECT_DEPS[@]}"; do
  CAND_IFACE_ARGS+=(--interface "$PREBUILT/crates/$c.interface")
  CAND_CG_IFACE_ARGS+=(--codegen-interface "$PREBUILT/crates/$c.codegen-interface")
done

# `contracts_below` (`proofs.bzl:79`) & `below` (`proofs.bzl:240`) for `json_candidate` (`alloc` + `json_spec`):
# all stdlib crates at or below `alloc` (`core`, `global`, `alloc`), plus `json_spec` (`std` is excluded!).
CAND_BELOW_CONTRACTS=()
for c in core global alloc json_spec; do
  CAND_BELOW_CONTRACTS+=(--contracts "$PREBUILT/crates/$c.contracts")
done

# Full program crate graph for `json_runner` and `rattle verdict` (topological order).
ALL_PREBUILT_CRATES=(core os access heap global alloc std cli json_spec)
RUN_DIRECT_DEPS=(core std cli json_spec)
RUN_IFACES=()
RUN_CG_IFACES=()
for c in "${RUN_DIRECT_DEPS[@]}"; do
  RUN_IFACES+=(--interface "$PREBUILT/crates/$c.interface")
  RUN_CG_IFACES+=(--codegen-interface "$PREBUILT/crates/$c.codegen-interface")
done

RUN_CONTRACTS=()
ALL_BODIES_ARGS=()
ALL_THEOREM_ARGS=()
for c in "${ALL_PREBUILT_CRATES[@]}"; do
  RUN_CONTRACTS+=(--contracts "$PREBUILT/crates/$c.contracts")
  ALL_BODIES_ARGS+=(--bodies "$PREBUILT/crates/$c.bodies")
  ALL_THEOREM_ARGS+=("$PREBUILT/crates/$c.theorem")
done

# Collect candidate `specs/*.antt` (+ optional `../proofs/Impls.antt` / `../proofs/Impls/*.antt` per `proofs.bzl:477`)
CAND_CONTRACT_ANTT_ARGS=()
if [[ -d "$CAND_DIR/specs" ]]; then
  while IFS= read -r -d '' f; do
    rel="${f#"$CAND_DIR/specs/"}"
    CAND_CONTRACT_ANTT_ARGS+=(--antt "$rel=$f")
  done < <(find "$CAND_DIR/specs" -type f -name '*.antt' -print0 | sort -z)
fi
if [[ -f "$CAND_DIR/proofs/Impls.antt" ]]; then
  CAND_CONTRACT_ANTT_ARGS+=(--antt "../proofs/Impls.antt=$CAND_DIR/proofs/Impls.antt")
fi
if [[ -d "$CAND_DIR/proofs/Impls" ]]; then
  while IFS= read -r -d '' f; do
    rel="${f#"$CAND_DIR/proofs/"}"
    CAND_CONTRACT_ANTT_ARGS+=(--antt "../proofs/$rel=$f")
  done < <(find "$CAND_DIR/proofs/Impls" -type f -name '*.antt' -print0 | sort -z)
fi

CAND_PROOF_ARGS=()
while IFS= read -r -d '' f; do
  rel="${f#"$CAND_DIR/proofs/"}"
  CAND_PROOF_ARGS+=(--antt "$rel=$f")
done < <(find "$CAND_DIR/proofs" -type f -name '*.antt' -print0 | sort -z)

COMMON_CAND=(--crate-name json_candidate --threads "$THREADS")

# 1. Post-macro-expansion static check (`rattle expand`) — blocks `macro_rules!` synthesizing `static`, `extern`, `asm!`, or `UnsafeCell`
"$RATTLE" expand "${COMMON_CAND[@]}" --output "$BUILD_DIR/json_candidate.expanded" \
  "${CAND_IFACE_ARGS[@]}" "$CAND_DIR/src/lib.rt"

python3 - "$BUILD_DIR/json_candidate.expanded" <<'PY'
import re
import sys
from pathlib import Path

def strip_comments_and_strings(text):
    out, i, n = [], 0, len(text)
    while i < n:
        if text.startswith('//', i):
            nl = text.find('\n', i)
            j = n if nl < 0 else nl
            out.append(' ' * (j - i))
            i = j
            continue
        if text.startswith('/*', i):
            j, depth = i + 2, 1
            while j < n and depth > 0:
                if text.startswith('/*', j):
                    depth += 1; j += 2
                elif text.startswith('*/', j):
                    depth -= 1; j += 2
                else:
                    j += 1
            out.append(''.join('\n' if c == '\n' else ' ' for c in text[i:j]))
            i = j
            continue
        if text[i] in ('b', 'c', 'r') and i + 1 < n:
            m = re.match(r'^(?:br|cr|r)(#*)"', text[i:])
            if m:
                close = '"' + m.group(1)
                end_idx = text.find(close, i + len(m.group(0)))
                j = n if end_idx < 0 else end_idx + len(close)
                out.append(''.join('\n' if c == '\n' else ' ' for c in text[i:j]))
                i = j
                continue
        if text[i] == '"' or (text[i] in ('b', 'c') and i + 1 < n and text[i + 1] == '"'):
            j = i + (2 if text[i] in ('b', 'c') else 1)
            while j < n and text[j] != '"':
                j += 2 if text[j] == '\\' else 1
            j = min(j + 1, n)
            out.append(''.join('\n' if c == '\n' else ' ' for c in text[i:j]))
            i = j
            continue
        if text[i] == "'" or (text[i] == 'b' and i + 1 < n and text[i + 1] == "'"):
            m = re.match(r"^b?'(?:\\[^'\n]|[^\\'\n])'", text[i:])
            if m:
                out.append(' ' * len(m.group(0)))
                i += len(m.group(0))
                continue
        out.append(text[i])
        i += 1
    return ''.join(out)

expanded = Path(sys.argv[1]).read_text(encoding='utf-8')
stripped = strip_comments_and_strings(expanded)
norm = re.sub(r'(?<![A-Za-z0-9_])r#([A-Za-z_])', r'  \1', stripped)

CHECKS = (
    (r'(?<![A-Za-z0-9_])extern(?![A-Za-z0-9_])', 'macro-expanded `extern` FFI block forbidden'),
    (r"(?<!['A-Za-z0-9_])static(?![A-Za-z0-9_])", 'macro-expanded `static` variable forbidden'),
    (r'\b(?:UnsafeCell|Cell|RefCell|OnceCell|OnceLock|LazyCell|LazyLock|Mutex|RwLock|KeyedCell|KeyedMutex|KeyedOnce|TakeOnce|ThreadLocal|thread_local|AtomicBool|AtomicI8|AtomicI16|AtomicI32|AtomicI64|AtomicIsize|AtomicU8|AtomicU16|AtomicU32|AtomicU64|AtomicUsize|AtomicPtr)\b',
     'macro-expanded interior mutability / atomic forbidden'),
    (r'\b(?:out_of_memory|var_bytes|var_os|vars_os|vars|args_os|try_args)\b',
     'macro-expanded OOM / env helper forbidden'),
    (r'#\s*!\s*\[\s*(?:allow|unproved)|#\s*\[\s*(?:no_mangle|export_name|link|link_section|global_allocator|partial|unconfined)\b',
     'macro-expanded forbidden attribute'),
)
for pattern, msg in CHECKS:
    if re.search(pattern, norm) is not None:
        raise SystemExit(f'Post-expand security gate rejected json_candidate: {msg}')
PY

# 2. Candidate interface, codegen-interface, and MIR bodies
"$RATTLE" interface "${COMMON_CAND[@]}" --output "$BUILD_DIR/json_candidate.rti" \
  --codegen-output "$BUILD_DIR/json_candidate.rtc" \
  "${CAND_IFACE_ARGS[@]}" "${CAND_CG_IFACE_ARGS[@]}" "$CAND_DIR/src/lib.rt"

"$RATTLE" bodies "${COMMON_CAND[@]}" --output "$BUILD_DIR/json_candidate.bodies" \
  "${CAND_IFACE_ARGS[@]}" "${CAND_CG_IFACE_ARGS[@]}" "$CAND_DIR/src/lib.rt"

# 3. Candidate contracts -> untyped theorem (with own `.contracts` + `.records`) -> MIR typing (each with fresh `.cache`)
mkdir -p "$BUILD_DIR/json_candidate.contracts.cache"
"$RATTLE" contracts "${COMMON_CAND[@]}" --library-crates core,global,alloc \
  --checked-logic "$PREBUILT/checked_logic" "${LOGIC_ARGS[@]}" \
  --output "$BUILD_DIR/json_candidate.contracts" \
  "${CAND_IFACE_ARGS[@]}" "${CAND_CG_IFACE_ARGS[@]}" "${CAND_BELOW_CONTRACTS[@]}" \
  "${CAND_CONTRACT_ANTT_ARGS[@]}" --untracked "$CAND_DIR/src/lib.rt"

mkdir -p "$BUILD_DIR/json_candidate.untyped.theorem.cache"
"$RATTLE" theorem "${COMMON_CAND[@]}" --checked-logic "$PREBUILT/checked_logic" \
  "${LOGIC_ARGS[@]}" --processor x86-64-v3 --output "$BUILD_DIR/json_candidate.untyped.theorem" \
  "${CAND_IFACE_ARGS[@]}" "${CAND_CG_IFACE_ARGS[@]}" "${CAND_BELOW_CONTRACTS[@]}" \
  --contracts "$BUILD_DIR/json_candidate.contracts" \
  "${CAND_PROOF_ARGS[@]}" --untracked "$CAND_DIR/src/lib.rt"

mkdir -p "$BUILD_DIR/json_candidate.theorem.cache"
"$RATTLE" typing "${COMMON_CAND[@]}" \
  --checked-logic "$PREBUILT/checked_logic" "${LOGIC_ARGS[@]}" \
  --output "$BUILD_DIR/json_candidate.theorem" \
  "${CAND_BELOW_CONTRACTS[@]}" \
  "$BUILD_DIR/json_candidate.untyped.theorem"

# 4. Independent dual-kernel recheck (`judge` + Lean-proved `proved` kernel) across full dependency + candidate cache chain
"$ANTT_CORE" --kernel both -j "$THREADS" --allow-native-ext nat,char,string \
  --allow-axioms Prim.Axiom.ac,Prim.Axiom.lem \
  --process-memory "$MEM_LIMIT" \
  "$PREBUILT/checked_logic" \
  "$PREBUILT/crates/core.contracts.cache" \
  "$PREBUILT/crates/global.contracts.cache" \
  "$PREBUILT/crates/alloc.contracts.cache" \
  "$PREBUILT/crates/json_spec.contracts.cache" \
  "$BUILD_DIR/json_candidate.contracts.cache" \
  "$BUILD_DIR/json_candidate.untyped.theorem.cache" \
  "$BUILD_DIR/json_candidate.theorem.cache"

# 5. Compile & prove trusted verifier `json_runner` (`Guarantee.antt` locks `main-guarantee` by `refl`)
HARNESS_DIR="$PREBUILT/json_harness"
COMMON_RUN=(--crate-name json_runner --threads "$THREADS")
RUN_IFACES+=("--interface" "$BUILD_DIR/json_candidate.rti")
RUN_CG_IFACES+=("--codegen-interface" "$BUILD_DIR/json_candidate.rtc")
RUN_CONTRACTS+=("--contracts" "$BUILD_DIR/json_candidate.contracts")

"$RATTLE" bodies "${COMMON_RUN[@]}" --output "$BUILD_DIR/json_runner.bodies" \
  "${RUN_IFACES[@]}" "${RUN_CG_IFACES[@]}" "$HARNESS_DIR/src/main.rt"

mkdir -p "$BUILD_DIR/json_runner.theorem.cache"
"$RATTLE" theorem "${COMMON_RUN[@]}" --checked-logic "$PREBUILT/checked_logic" \
  "${LOGIC_ARGS[@]}" --processor x86-64-v3 --output "$BUILD_DIR/json_runner.theorem" \
  "${RUN_IFACES[@]}" "${RUN_CG_IFACES[@]}" "${RUN_CONTRACTS[@]}" \
  --spec "Lib.antt=$HARNESS_DIR/specs/Lib.antt" \
  --antt "Lib.antt=$HARNESS_DIR/proofs/Lib.antt" \
  --antt "Invariants.antt=$HARNESS_DIR/proofs/Invariants.antt" \
  --antt "Guarantee.antt=$HARNESS_DIR/proofs/Guarantee.antt" \
  --untracked "$HARNESS_DIR/src/main.rt"

# 6. Emit whole-program proved `-O3 --whole-program --no-fallback --processor x86-64-v3` x86-64 Linux ELF via `rattle verdict`
mkdir -p "$BUILD_DIR/json_runner.verdict.cache"
"$RATTLE" verdict "${COMMON_RUN[@]}" --checked-logic "$PREBUILT/checked_linux_logic" \
  "${LINUX_LOGIC_ARGS[@]}" -O3 --whole-program --no-fallback --processor x86-64-v3 --output "$OUT_ELF" \
  "${ALL_BODIES_ARGS[@]}" --bodies "$BUILD_DIR/json_candidate.bodies" --bodies "$BUILD_DIR/json_runner.bodies" \
  "${ALL_THEOREM_ARGS[@]}" "$BUILD_DIR/json_candidate.theorem" "$BUILD_DIR/json_runner.theorem"

# Fail closed if any conditional axioms file was emitted by `rattle verdict`
if [[ -f "$OUT_ELF.axioms" ]] && [[ -s "$OUT_ELF.axioms" ]]; then
  echo "ERROR: rattle verdict emitted non-empty conditional axioms: $(cat "$OUT_ELF.axioms")" >&2
  exit 1
fi
