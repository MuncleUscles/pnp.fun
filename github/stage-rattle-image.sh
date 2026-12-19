#!/usr/bin/env bash
# Stage `rattle`, `antt`, `antt-core`, `antt/{lib,port}`, `call-table`, `logic_sources`,
# and pre-checked Rattle stdlib (`core..std`) + `cli` + `json_spec` + `json_harness`
# from `~/Dev/rattle` and `rattle-json-ratchets` on an x86_64 Linux build host (`pop`)
# into `github/.rattle-stage/` for `docker build -f github/RattleRatchetV1.Dockerfile`.
#
# Usage:
#   bash github/stage-rattle-image.sh ~/Dev/rattle /path/to/rattle-json-ratchets [--antt-only]
set -euo pipefail

export PATH="$HOME/.local/bin:$PATH"

RATTLE_REPO="${1:?Usage: stage-rattle-image.sh <RATTLE_REPO> <ARENA_REPO> [--antt-only]}"
ARENA_REPO="${2:?Usage: stage-rattle-image.sh <RATTLE_REPO> <ARENA_REPO> [--antt-only]}"
ANTT_ONLY="${3:-}"

HERE="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
STAGE="$HERE/.rattle-stage"
rm -rf "$STAGE"
mkdir -p "$STAGE/bin" "$STAGE/antt" "$STAGE/prebuilt/crates"

require_file() {
  local src="$1"
  test -f "$src" || { echo "ERROR: required prebuilt artifact missing: $src" >&2; exit 1; }
}

require_dir() {
  local src="$1"
  test -d "$src" || { echo "ERROR: required prebuilt directory missing: $src" >&2; exit 1; }
}

# 1. Copy AnTT release binaries (`overflow-checks = true`, fat LTO) and dereferenced stdlib + port (`cp -rL`)
require_file "$RATTLE_REPO/antt/target/release/antt"
require_file "$RATTLE_REPO/antt/target/release/antt-core"
cp -f "$RATTLE_REPO/antt/target/release/antt" "$STAGE/bin/antt"
cp -f "$RATTLE_REPO/antt/target/release/antt-core" "$STAGE/bin/antt-core"
gcc -O2 -Wall -Wextra -o "$STAGE/bin/vg_rattle_loader" "$HERE/vg_rattle_loader.c"
chmod 0755 "$STAGE/bin/vg_rattle_loader"
cp -rL "$RATTLE_REPO/antt/lib" "$STAGE/antt/lib"
cp -rL "$RATTLE_REPO/antt/port" "$STAGE/antt/port"

if [[ "$ANTT_ONLY" == "--antt-only" ]]; then
  touch "$STAGE/prebuilt/logic_flags.env"
  echo "Staged AnTT-only bundle in $STAGE (ready for antt-false-v1 Docker verification)."
  exit 0
fi

# 2. Require bootstrapped `rattle/build/rattle` (or `$RATTLE_BIN_OVERRIDE` for Stage 3/4 early testing)
RATTLE_BIN_SRC="${RATTLE_BIN_OVERRIDE:-$RATTLE_REPO/rattle/build/rattle}"
test -x "$RATTLE_BIN_SRC" || {
  echo "ERROR: $RATTLE_BIN_SRC not found yet (wait for rattle-bootstrap tmux session to finish)." >&2
  exit 1
}
cp -f "$RATTLE_BIN_SRC" "$STAGE/bin/rattle"

require_dir "$RATTLE_REPO/rattle/build/call-table/src"
cp -rL "$RATTLE_REPO/rattle/build/call-table" "$STAGE/prebuilt/call-table"
cp -rL "$RATTLE_REPO/rattle/logic" "$STAGE/prebuilt/logic_sources"

# 3. Pre-build Rattle checked logic, standard library (`core..std`), `cli`, and trusted `json_spec` via Bazel
BAZEL_FLAGS=(--override_module=rattle="$RATTLE_REPO/rattle")
if [[ -n "${RATTLE_BAZEL_LABEL_FLAG:-}" ]]; then
  BAZEL_FLAGS+=(--@rattle//bazel:rattle="$RATTLE_BAZEL_LABEL_FLAG")
fi

(
  cd "$ARENA_REPO"
  bazel build "${BAZEL_FLAGS[@]}" --output_groups=+default,+hashes \
    @rattle//bazel:logic \
    @rattle//bazel:linux_logic \
    @rattle//bazel:checked_logic \
    @rattle//bazel:checked_linux_logic \
    @rattle//library/{core,os,access,heap,global,alloc,std} \
    //spec/rattle_cli:cli \
    //spec/rattle_spec_crate:json_spec
)

BAZEL_BIN="$(cd "$ARENA_REPO" && bazel info "${BAZEL_FLAGS[@]}" bazel-bin)"

# Resolve external rattle bazel-bin directory (`rattle+` or `rattle~`)
RATTLE_EXT_BIN=""
for cand in "$BAZEL_BIN"/external/rattle* "$BAZEL_BIN"/external/_main~*~rattle*; do
  if [[ -d "$cand/bazel/checked_logic" ]]; then
    RATTLE_EXT_BIN="$cand"
    break
  fi
done
test -n "$RATTLE_EXT_BIN" || { echo "ERROR: could not locate external rattle bazel-bin under $BAZEL_BIN/external" >&2; exit 1; }

require_dir "$RATTLE_EXT_BIN/bazel/checked_logic"
require_dir "$RATTLE_EXT_BIN/bazel/checked_linux_logic"
require_file "$RATTLE_EXT_BIN/bazel/logic.hashes"
require_file "$RATTLE_EXT_BIN/bazel/linux_logic.hashes"

cp -rL "$RATTLE_EXT_BIN/bazel/checked_logic" "$STAGE/prebuilt/checked_logic"
cp -rL "$RATTLE_EXT_BIN/bazel/checked_linux_logic" "$STAGE/prebuilt/checked_linux_logic"
cp -f "$RATTLE_EXT_BIN/bazel/logic.hashes" "$STAGE/prebuilt/checked_logic.hashes"
cp -f "$RATTLE_EXT_BIN/bazel/linux_logic.hashes" "$STAGE/prebuilt/checked_linux_logic.hashes"

copy_crate_bundle() {
  local base="$1"
  local name="$2"
  local theorem_ext="$3"

  require_file "$base.rti"
  require_file "$base.rtc"
  require_file "$base.rtb"
  require_file "$base.contracts"
  require_file "$base.contracts.below"
  require_file "$base.contracts.layouts"
  require_file "$base.contracts.records"
  require_file "$base.$theorem_ext"
  require_dir "$base.contracts.cache"

  cp -f "$base.rti" "$STAGE/prebuilt/crates/$name.interface"
  cp -f "$base.rtc" "$STAGE/prebuilt/crates/$name.codegen-interface"
  cp -f "$base.rtb" "$STAGE/prebuilt/crates/$name.bodies"
  cp -f "$base.contracts" "$STAGE/prebuilt/crates/$name.contracts"
  cp -f "$base.contracts.below" "$STAGE/prebuilt/crates/$name.contracts.below"
  cp -f "$base.contracts.layouts" "$STAGE/prebuilt/crates/$name.contracts.layouts"
  cp -f "$base.contracts.records" "$STAGE/prebuilt/crates/$name.contracts.records"
  cp -f "$base.$theorem_ext" "$STAGE/prebuilt/crates/$name.theorem"
  cp -rL "$base.contracts.cache" "$STAGE/prebuilt/crates/$name.contracts.cache"
}

# `core..std` use `sliced = True` (linked theorem is `$c.theorem`)
for c in core os access heap global alloc std; do
  copy_crate_bundle "$RATTLE_EXT_BIN/library/$c/$c" "$c" "theorem"
done

# `cli` and `json_spec` use `sliced = False` (typed theorem is `$c.typing`)
copy_crate_bundle "$BAZEL_BIN/spec/rattle_cli/cli" "cli" "typing"
copy_crate_bundle "$BAZEL_BIN/spec/rattle_spec_crate/json_spec" "json_spec" "typing"

cp -rL "$ARENA_REPO/spec/rattle_harness" "$STAGE/prebuilt/json_harness"

# Optional DOM Tape prebuilt spec + harness (`json_dom_spec` + `json_dom_harness`)
if [[ -n "${RATTLE_DOM_PREBUILT_DIR:-}" ]]; then
  copy_crate_bundle "$RATTLE_DOM_PREBUILT_DIR/crates/json_dom_spec" "json_dom_spec" "theorem"
  cp -rL "$RATTLE_DOM_PREBUILT_DIR/json_dom_harness" "$STAGE/prebuilt/json_dom_harness"
elif [[ -f "$BAZEL_BIN/spec/json_dom_spec/json_dom_spec.rti" ]]; then
  copy_crate_bundle "$BAZEL_BIN/spec/json_dom_spec/json_dom_spec" "json_dom_spec" "typing"
  cp -rL "$ARENA_REPO/spec/json_dom_harness" "$STAGE/prebuilt/json_dom_harness"
fi

# 4. Generate exact `--logic NAME=/opt/rattle/.../src` flags in exact `.hashes` line order
python3 - "$STAGE" <<'PY'
import sys
from pathlib import Path

stage = Path(sys.argv[1])
MAPPING = {
    'std': '/opt/rattle/antt/lib/src',
    'native': '/opt/rattle/antt/lib/native/src',
    'collections': '/opt/rattle/antt/port/collections/src',
    'seplogic': '/opt/rattle/antt/port/seplogic/src',
    'reals': '/opt/rattle/antt/lib/reals/src',
    'text': '/opt/rattle/antt/lib/native-text/src',
    'RattleCallTable': '/opt/rattle/prebuilt/call-table/src',
    'RattleIntegers': '/opt/rattle/prebuilt/logic_sources/semantics/integers/src',
    'RattleTrees': '/opt/rattle/prebuilt/logic_sources/semantics/trees/src',
    'RattleIeee': '/opt/rattle/prebuilt/logic_sources/semantics/ieee/src',
    'RattleLanguage': '/opt/rattle/prebuilt/logic_sources/semantics/language/src',
    'RattleTypeCheck': '/opt/rattle/prebuilt/logic_sources/guarantees/typecheck/src',
    'RattleMemory': '/opt/rattle/prebuilt/logic_sources/semantics/memory/src',
    'RattleDenotation': '/opt/rattle/prebuilt/logic_sources/semantics/denotation/src',
    'RattleMachine': '/opt/rattle/prebuilt/logic_sources/semantics/machine/src',
    'RattleGuarantees': '/opt/rattle/prebuilt/logic_sources/guarantees/src',
    'RattleLinuxInputs': '/opt/rattle/prebuilt/logic_sources/linux/inputs/src',
    'RattleAssembly': '/opt/rattle/prebuilt/logic_sources/assembly/src',
    'RattleRoutines': '/opt/rattle/prebuilt/logic_sources/routines/src',
    'RattleLinux': '/opt/rattle/prebuilt/logic_sources/linux/calls/src',
    'RattleAssertions': '/opt/rattle/prebuilt/logic_sources/assertions/src',
    'RattleTriples': '/opt/rattle/prebuilt/logic_sources/triples/src',
    'RattleOwnership': '/opt/rattle/prebuilt/logic_sources/ownership/src',
    'RattleSpecs': '/opt/rattle/prebuilt/logic_sources/specs/src',
    'RattleLinuxSignatures': '/opt/rattle/prebuilt/logic_sources/linux/signatures/src',
    'RattleDescriptions': '/opt/rattle/prebuilt/logic_sources/descriptions/src',
    'RattleGenerated': '/opt/rattle/prebuilt/logic_sources/generated/src',
    'RattleSep': '/opt/rattle/prebuilt/logic_sources/sep/src',
    'RattleTypes': '/opt/rattle/prebuilt/logic_sources/types/src',
    'RattleContracts': '/opt/rattle/prebuilt/logic_sources/contracts/src',
    'RattleStatements': '/opt/rattle/prebuilt/logic_sources/statements/src',
    'RattleCoroutines': '/opt/rattle/prebuilt/logic_sources/coroutines/src',
    'RattleTyping': '/opt/rattle/prebuilt/logic_sources/typing/src',
    'RattleFutures': '/opt/rattle/prebuilt/logic_sources/futures/src',
    'RattleGlue': '/opt/rattle/prebuilt/logic_sources/glue/src',
    'RattleFloats': '/opt/rattle/prebuilt/logic_sources/floats/src',
    'RattleForeign': '/opt/rattle/prebuilt/logic_sources/foreign/src',
    'RattleSwapping': '/opt/rattle/prebuilt/logic_sources/swapping/src',
    'RattleChecker': '/opt/rattle/prebuilt/logic_sources/checker/src',
    'RattleLinuxDescriptors': '/opt/rattle/prebuilt/logic_sources/linux/descriptors/src',
    'RattleReordering': '/opt/rattle/prebuilt/logic_sources/reordering/src',
    'RattleLinuxHost': '/opt/rattle/prebuilt/logic_sources/linux/host/src',
}

def args_for(hashes_file, container_hashes_path):
    args = []
    for raw_line in hashes_file.read_text(encoding='utf-8').splitlines():
        line = raw_line.strip()
        if not line:
            continue
        lib_name = line.split()[0]
        if lib_name not in MAPPING:
            raise SystemExit(f'ERROR: unmapped Rattle logic library {lib_name!r} in {hashes_file}')
        container_dir = MAPPING[lib_name]
        staged_dir = stage / container_dir.removeprefix('/opt/rattle/')
        if not staged_dir.is_dir():
            raise SystemExit(f'ERROR: staged logic src directory missing for {lib_name}: {staged_dir}')
        # KnownLogic::check_all_listed forbids antt-project.json inside src/
        proj = staged_dir / 'antt-project.json'
        if proj.exists():
            proj.unlink()
        args.extend(['--logic', f'{lib_name}={container_dir}'])
    args.extend(['--logic-hashes', container_hashes_path])
    return ' '.join(args)

logic_str = args_for(stage / 'prebuilt/checked_logic.hashes', '/opt/rattle/prebuilt/checked_logic.hashes')
linux_str = args_for(stage / 'prebuilt/checked_linux_logic.hashes', '/opt/rattle/prebuilt/checked_linux_logic.hashes')

(stage / 'prebuilt/logic_flags.env').write_text(
    f'LOGIC_ARGS=({logic_str})\nLINUX_LOGIC_ARGS=({linux_str})\n',
    encoding='utf-8',
)
PY

# 5. Dual-kernel (`judge` + Lean-verified `proved`) verification of all staged logic & crate caches!
"$STAGE/bin/antt-core" --kernel both -j "$(nproc)" --allow-native-ext nat,char,string \
  --allow-axioms Prim.Axiom.ac,Prim.Axiom.lem \
  "$STAGE/prebuilt/checked_linux_logic" \
  "$STAGE/prebuilt/crates/core.contracts.cache" \
  "$STAGE/prebuilt/crates/os.contracts.cache" \
  "$STAGE/prebuilt/crates/access.contracts.cache" \
  "$STAGE/prebuilt/crates/heap.contracts.cache" \
  "$STAGE/prebuilt/crates/global.contracts.cache" \
  "$STAGE/prebuilt/crates/alloc.contracts.cache" \
  "$STAGE/prebuilt/crates/std.contracts.cache" \
  "$STAGE/prebuilt/crates/cli.contracts.cache" \
  "$STAGE/prebuilt/crates/json_spec.contracts.cache"

echo "Staged and dual-kernel verified complete Rattle + AnTT verification bundle in $STAGE."
