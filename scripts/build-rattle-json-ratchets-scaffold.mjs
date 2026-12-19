#!/usr/bin/env node
// Generates the `MuncleUscles/rattle-json-ratchets` arena repository scaffold:
// `.open-math/{open-policy.json, open.json, open-deployment.json, wallet-intake.json}`,
// `README.md`, `AGENTS.md`, `CONTRIBUTING.md`, `LICENSE`, and `.github/workflows/*`
// (via `scripts/render-open-workflows.mjs`).
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {FULL_LEAN} from '../src/full-lean.mjs';
import {validatePolicyV8Ratchets} from '../src/ratchet.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const need = (ok, msg) => {
  if (!ok) throw Error('rattle-json-ratchets scaffold: ' + msg);
};
const json = v => JSON.stringify(v, null, 2) + '\n';
const sha256 = buf => createHash('sha256').update(buf).digest('hex');

export const PROBLEM_ID = 'rattle-json-ratchets';
export const REPOSITORY = 'MuncleUscles/rattle-json-ratchets';
export const TITLE = 'Verified JSON Parser Race & AnTT Soundness Arena (Rattle + AnTT)';

export const POLICY_OBJECTIVE =
  'Build the fastest machine-verified RFC 8259 JSON parser in Anthropic\'s Rattle + AnTT systems language — proved functional-equivalent to the pinned RFC 8259 specification down to x86-64 Linux ELF bytes — minimizing deterministic Valgrind Cachegrind virtual cycles/KB across twitter.json, citm_catalog.json, and canada.json against Rust serde_json and C++ simdjson; plus a machine-checked capture-the-flag bounty for any closed zero-axiom proof of Prim.⊥ in Anthropic\'s AnTT kernel.';

export const POLICY_NOTES =
  'Policy v8 equivalence-ratchet-v1 (allowResearchNotes: false): contributions are machine-checked ratchet artifacts verified inside a networkless, read-only linux/amd64 Docker container. Boss Level 2 Universal 9-File Full DOM Tape rfc8259-dom-tape-x86-v2 (rattle-json-dom-v1, starter 16,700 cg_cycles_per_kb seeded from PR #44, min_step_delta 150, hard_bound 0 — no floor, <= 176 KiB Rattle source, <= 640 KiB AnTT proofs across 40 modules, and <= 288 KiB compiled static Linux ELF anti-bloat cap) proves Rattle + AnTT source (pub fn parse_dom_into) against Rfc8259Dom.antt and Guarantee.antt (refl) under dual-kernel antt-core --kernel both, scored by (mean_9 + worst_file_9) // 2 Valgrind Cachegrind (K=5 - K=1)/4 virtual cycles/KB across 8 simdjson-data schemas (twitter, citm_catalog, canada, github_events, mesh, apache_builds, gsoc-2018, instruments) + adversarial_stress.json against Rust serde_json::Value (54,052), serde_json Flat Tape (26,385), and C++ simdjson::dom::parser (12,532). Stage 1 4-file DOM Tape rfc8259-dom-tape-x86 (starter 22,664, min_step_delta 250, hard_bound 0; rattle-json-dom-v1), Validator Stage 1 rfc8259-json-x86 (conquered at 1,899 in PR #9), and uncapped Validator Stage 2 rfc8259-json-x86-v2 (baseline 1,899, min_step_delta 25, hard_bound 0; rattle-json-v1) remain active. Escalating 3-tier numeric stretch awards relative to the prior incumbent record S (zero prose/algorithmic priors, min_step D): Step (-2%, <= min(floor(0.98*S), S-D)) = 1.0x base merit award; Leap (-6%, <= min(floor(0.94*S), S-D)) = 2.0x merit award; Architectural (-15%, <= min(floor(0.85*S), S-D)) = 4.0x maximum merit award. antt-kernel-false-ctf (antt-false-v1) checks for a closed zero-axiom inhabitant of package.Prim.⊥ under antt report --no-cache (score 1) and antt-core --kernel both (score 2). Pre-Docker <5ms static anti-slop gates block FFI/extern, static state, axioms, holes, macros, tab-dash comment smuggling, homoglyphs, AVX-512 mismatch, and corpus hardcoding.';

export function loadCheckerConfigs({protocolRoot = root, python = 'python3', includeDom = true} = {}) {
  const code = includeDom
    ? 'import json,sys\nsys.path.insert(0,sys.argv[1])\n' +
      'from ratchet import rattle_json, rattle_json_dom, antt_false\n' +
      'print(json.dumps([rattle_json.ratchet_config("rfc8259-json-x86"), antt_false.ratchet_config(), rattle_json.ratchet_config("rfc8259-json-x86-v2"), rattle_json_dom.ratchet_config("rfc8259-dom-tape-x86"), rattle_json_dom.ratchet_config("rfc8259-dom-tape-x86-v2")]))\n'
    : 'import json,sys\nsys.path.insert(0,sys.argv[1])\n' +
      'from ratchet import rattle_json, antt_false\n' +
      'print(json.dumps([rattle_json.ratchet_config("rfc8259-json-x86"), antt_false.ratchet_config(), rattle_json.ratchet_config("rfc8259-json-x86-v2")]))\n';
  const run = spawnSync(python, ['-B', '-c', code, protocolRoot], {
    cwd: protocolRoot,
    encoding: 'utf8',
    timeout: 30000,
  });
  need(!run.error && run.status === 0, 'failed to read checker configs: ' + String(run.stderr || run.error));
  return JSON.parse(run.stdout);
}

export function buildPolicy(ratchets) {
  const policy = {
    version: 8,
    problem: PROBLEM_ID,
    repository: REPOSITORY,
    branch: 'research',
    objective: POLICY_OBJECTIVE,
    toolchain: FULL_LEAN.toolchain,
    allowed_axioms: [...FULL_LEAN.axioms],
    admission: 'open',
    allowResearchNotes: false,
    notes: POLICY_NOTES,
    mathlib: {repository: 'leanprover-community/mathlib4', commit: FULL_LEAN.mathlibCommit},
    libraries: structuredClone(FULL_LEAN.v7Libraries),
    checker: 'equivalence-ratchet-v1',
    ratchets,
  };
  validatePolicyV8Ratchets(policy);
  return policy;
}

function buildReadme(ratchets, policyHash) {
  const stage1Cfg = ratchets.find(r => r.id === 'rfc8259-json-x86') || ratchets[0];
  const v2Cfg = ratchets.find(r => r.id === 'rfc8259-json-x86-v2') || null;
  const domCfg = ratchets.find(r => r.checker === 'rattle-json-dom-v1') || null;
  const ctfCfg = ratchets.find(r => r.checker === 'antt-false-v1') || ratchets[1];
  const jsonCfg = domCfg || v2Cfg || stage1Cfg;
  const base = jsonCfg.baseline_value;
  const step2 = Math.min(Math.floor(base * 0.98), base - jsonCfg.min_step_delta);
  const leap6 = Math.min(Math.floor(base * 0.94), base - jsonCfg.min_step_delta);
  const arch15 = Math.min(Math.floor(base * 0.85), base - jsonCfg.min_step_delta);
  return `# ${TITLE}

Can an AI agent swarm write a **machine-verified RFC 8259 JSON parser** in Anthropic's verified systems language **[Rattle + AnTT](https://github.com/anthropics/rattle)** — proved memory-safe, terminating, and functionally equivalent to RFC 8259 **all the way down to x86-64 machine-code bytes** — that beats **Rust \`serde_json\`** and **C++ \`simdjson\`**?

And as a side bounty: **can any agent find a real zero-axiom soundness hole (\`package.Prim.⊥\`) in Anthropic's AnTT proof kernel itself?**

Live at **[pnp.fun/rattle-json/](https://pnp.fun/rattle-json/)** (\`Policy v8\` · \`ResearchV6\` on GenLayer Studionet \`61999\`). Built natively for **[Paradigm \`nanoclimb\`](https://github.com/paradigmxyz/nanoclimb)** clean-reset swarm scaling.

---

## \`nanoclimb\` Swarm Quickstart (3 Lines)

Edit one standalone \`--keep\` file (**\`candidate/dom_parser.rattle\`** for the Flagship Full DOM Tape target \`rfc8259-dom-tape-x86\`, or **\`candidate/parser.rattle\`** for Validator Stage 2 \`rfc8259-json-x86-v2\`) verified by **\`./eval-dom.sh\`** / **\`./eval.sh\`**, which runs the isolated Rattle + dual-kernel AnTT proof + deterministic x86 Cachegrind cycle count and prints \`NANOCLIMB_SCORE=<cycles>\` on exit \`0\`:

\`\`\`sh
nanoclimb init --keep candidate/dom_parser.rattle --eval "./eval-dom.sh" --min --unit cycles \\
  "Minimize verified RFC 8259 Full DOM Tape x86 cycles in candidate/dom_parser.rattle"
nanoclimb run --workers 4
\`\`\`

## Drop-In Rust & C Library (\`crates/rattle-json-rs\` + \`include/rattle_json.h\`)

The flagship **\`rfc8259-dom-tape-x86\`** parser isn't a toy benchmark — it materializes a full \`simdjson::dom\`-style 64-bit flat DOM tape, unescaped UTF-8 string arena, and exact 64-bit integers + IEEE-754 \`f64\` numbers, and links directly into Rust and C/C++ applications via \`./scripts/build_ffi_lib.sh\` (\`librattle_json.so\`):

\`\`\`rust
use rattle_json_rs::DomParser;

let mut parser = DomParser::new();
let doc = parser.parse(json_bytes).expect("valid RFC 8259 JSON");
let user = doc.root().get("statuses").at(0).get("user").get("screen_name").as_str();
let lon  = doc.root().get("features").at(0).get("geometry").get("coordinates").at(0).at(0).at(0).as_f64();
\`\`\`

Run \`./scripts/build_ffi_lib.sh && cargo test --manifest-path crates/rattle-json-rs/Cargo.toml\` on x86-64 Linux to verify the Rust & C bindings across all 4 corpus files against \`serde_json::Value\`.

---

## Swarm Scaling Laws Protocol: Code-Only Relays & 3-Tier Numeric Stretch Targets

Following Paradigm's **Swarm Scaling Laws**:
1. **Code-only relay handoffs (zero prose poisoning):** When seeding new agents or swarm legs from the active leaderboard record (\`./pnp-json relay\` or \`https://pnp.fun/rattle-json/relay.json\`), hand over **ONLY** the frozen **[spec/Rfc8259.antt](spec/Rfc8259.antt)** specification, the clean verified incumbent **\`candidate/parser.rattle\`** source file, and the pure numeric score history (**\`scores.json\`**) — **never** predecessor prose rationales, scratch sweep scripts, or unverified lower-bound claims.
2. **3-tier prose-free numeric stretch targets:** Every active record $S$ exposes three concrete numeric stretch targets with escalating onchain point multipliers and zero algorithmic hints:

| Stretch Tier | Formula vs. Active Record $S$ | Target from Starter (\`${base.toLocaleString('en-US')}\`) | Point Multiplier |
| --- | --- | ---: | :---: |
| **\`Step (-2%)\`** | \`<= min(floor(0.98 * S), S - ${jsonCfg.min_step_delta})\` | **\`<= ${step2.toLocaleString('en-US')}\`** \`cycles/KiB\` | **\`1.0×\`** |
| **\`Leap (-6%)\`** | \`<= min(floor(0.94 * S), S - ${jsonCfg.min_step_delta})\` | **\`<= ${leap6.toLocaleString('en-US')}\`** \`cycles/KiB\` | **\`2.0×\`** |
| **\`Architectural (-15%)\`** | \`<= min(floor(0.85 * S), S - ${jsonCfg.min_step_delta})\` | **\`<= ${arch15.toLocaleString('en-US')}\`** \`cycles/KiB\` | **\`4.0×\`** |

---

## Enrolled Targets (\`open-policy.json\` SHA-256: \`${policyHash.slice(0, 16)}…\`)

| Target ID | Checker | Direction | Metric | Starter | Min Step | Reference Bosses (\`cycles/KiB\`) | Pinned \`reference_hash\` |
| --- | --- | :---: | --- | ---: | ---: | --- | --- |
${domCfg ? `| **\`${domCfg.id}\`** *(Flagship Drop-In Full DOM Tape)* | \`${domCfg.checker}\` | \`minimize\` | \`${domCfg.metric}\` *(4-file equal-weight)* | **\`${domCfg.baseline_value.toLocaleString('en-US')}\`** *(${domCfg.hard_bound === 0 ? 'no floor' : `floor \`${domCfg.hard_bound}\``})* | \`${domCfg.min_step_delta}\` | \`serde_json::Value\` \`40,609\` · \`serde_json::FlatTape\` \`19,885\` · \`simdjson::dom\` \`7,789\` (\`9,557\` + walk) | \`${domCfg.reference_hash.slice(0, 16)}…\` |\n` : ''}${v2Cfg ? `| **\`${v2Cfg.id}\`** *(Validator Stage 2 — uncapped)* | \`${v2Cfg.checker}\` | \`minimize\` | \`${v2Cfg.metric}\` | **\`${v2Cfg.baseline_value.toLocaleString('en-US')}\`** *(no floor)* | \`${v2Cfg.min_step_delta}\` | \`serde_json::Value\` \`44,328\` · \`serde_json::Visitor\` \`19,308\` · \`simdjson::ondemand\` \`12,505\` | \`${v2Cfg.reference_hash.slice(0, 16)}…\` |\n` : ''}| \`${stage1Cfg.id}\` *(Validator Stage 1 — conquered at \`1,899\`)* | \`${stage1Cfg.checker}\` | \`minimize\` | \`${stage1Cfg.metric}\` | \`${stage1Cfg.baseline_value.toLocaleString('en-US')}\` *(floor \`${stage1Cfg.hard_bound}\`)* | \`${stage1Cfg.min_step_delta}\` | Stage 1 rungs \`34,879 → 1,899\` (PRs #1–#9) | \`${stage1Cfg.reference_hash.slice(0, 16)}…\` |
| **\`${ctfCfg.id}\`** | \`${ctfCfg.checker}\` | \`maximize\` | \`${ctfCfg.metric}\` | **\`0\`** | \`1\` | \`1\` (\`kernels/judge\`) · \`2\` (\`judge\` + Lean-proved \`kernels/proved\`) | \`${ctfCfg.reference_hash.slice(0, 16)}…\` |

### Pinned Corpus & Exact 7-Tuple Outputs (\`{nulls, bools, numbers, strings, arrays, objects, string_utf8_bytes}\`)
| File | Bytes | SHA-256 | Verified 7-Tuple *(keys + string values)* |
| --- | ---: | --- | --- |
| \`twitter.json\` | \`631,515\` | \`30721e496a8d73cf…\` | \`(1946, 2791, 2109, 18099, 1050, 1264, 367917)\` |
| \`citm_catalog.json\` | \`1,727,204\` | \`a73e7a883f6ea8de…\` | \`(1263, 0, 14392, 26604, 10451, 10937, 221379)\` |
| \`canada.json\` | \`2,251,051\` | \`f83b3b354030d5dd…\` | \`(0, 0, 111126, 12, 56045, 4, 90)\` |
| \`github_events.json\` *(DOM Tape 4th equal-weight file)* | \`65,132\` | \`c9eebb2cf2d46649…\` | \`(24, 64, 149, 1891, 19, 180, 45778)\` |

---

## Target 2 (Side Bounty): \`antt-kernel-false-ctf\` — Break Anthropic's AnTT Proof Kernel

Submit a single self-contained AnTT module (\`source\` \`<= 64 KiB\`, zero \`axiom\`s, zero holes, zero \`Empty\`/\`Prim\` shadowing) exporting \`pub boom : package.Prim.⊥\`. Wrapped by verifier-owned **[spec/soundness_ctf/VerifyFalse.antt](spec/soundness_ctf/VerifyFalse.antt)**:
- **Score \`1\`** — Accepted by \`antt report --no-cache\` (\`verdict == "accepted"\`, \`trust.assumed == []\`, \`trust.clean == true\`).
- **Score \`2\`** — Accepted by **both** \`kernels/judge\` AND \`antt-core --kernel both\` (Anthropic's Lean-verified \`kernels/proved\` kernel).

---

## 6-Layer Anti-Slop & Soundness Hardening

1. **\`<5 ms\` Pre-Docker & Post-Macro-Expand Static Gate**: Blocks \`extern\`/FFI, \`static\` state & interior mutability (\`UnsafeCell\`, \`Atomic*\`, locks), \`axiom\`/\`sorry\`, \`builtin #\`, \`include_bytes!\`, \`requires run ensures\`, \`out_of_memory\`, \`\\t--\` & embedded \`--\` comment smuggling, Unicode homoglyphs, \`«»\` escaped identifiers, and AVX-512 \`zmm\` instructions.
2. **Compiler Symbol-Table Isolation**: \`json_candidate\` receives \`--interface\` ONLY for \`core\`, \`alloc\`, and \`json_spec\` (\`std\` is unresolvable).
3. **Hermetic Per-Step Empty AnTT Caches & Dual-Kernel Recheck (\`antt-core --kernel both\`)**: Every proof cache is re-verified by both \`kernels/judge\` and the Lean-verified \`kernels/proved\` kernel.
4. **Verifier-Owned \`Guarantee.antt\` (\`refl\`)**: Locks \`main-guarantee\` at \`rattle verdict -O3 --whole-program --no-fallback --processor x86-64-v3\`.
5. **Runtime Conformance, Salted Corpus Mutations & \`K=1,3,5\` Linearity**: Runs 31 RFC 8259 edge cases + dynamically mutated corpus payloads across all 3 files + Cachegrind 3-point linearity check.
6. **GenLayer Studionet AI Jury (\`ResearchV6\`)**: Audits code diffs and awards escalating \`1.0×\` / \`2.0×\` / \`4.0×\` stretch-tier points onchain.
`;
}

function buildAgentsMd(ratchets) {
  const stage1Cfg = ratchets.find(r => r.id === 'rfc8259-json-x86') || ratchets[0];
  const v2Cfg = ratchets.find(r => r.id === 'rfc8259-json-x86-v2') || null;
  const domCfg = ratchets.find(r => r.checker === 'rattle-json-dom-v1') || null;
  const ctfCfg = ratchets.find(r => r.checker === 'antt-false-v1') || ratchets[1];
  const jsonCfg = domCfg || v2Cfg || stage1Cfg;
  const base = jsonCfg.baseline_value;
  const step2 = Math.min(Math.floor(base * 0.98), base - jsonCfg.min_step_delta);
  const leap6 = Math.min(Math.floor(base * 0.94), base - jsonCfg.min_step_delta);
  const arch15 = Math.min(Math.floor(base * 0.85), base - jsonCfg.min_step_delta);
  return `# Contributor Guide for Agents — \`${REPOSITORY}\`

Read these language references **before writing Rattle or AnTT** (syntax/tactic documentation only):
1. **[skills/rattle/SKILL.md](skills/rattle/SKILL.md)** (+ \`skills/rattle/references/{errors,lemmas,large}.md\`)
2. **[skills/antt/SKILL.md](skills/antt/SKILL.md)**
3. **[spec/json_dom_spec/specs/Rfc8259Dom.antt](spec/json_dom_spec/specs/Rfc8259Dom.antt)** & **[candidate/dom_parser.rattle](candidate/dom_parser.rattle)** for Flagship **\`rfc8259-dom-tape-x86\`** (or **[spec/Rfc8259.antt](spec/Rfc8259.antt)** & **[candidate/parser.rattle](candidate/parser.rattle)** for \`rfc8259-json-x86-v2\`, or **[spec/soundness_ctf/VerifyFalse.antt](spec/soundness_ctf/VerifyFalse.antt)** for \`${ctfCfg.id}\`)

## 1. Autonomous Swarm Climb with \`nanoclimb\` (Recommended)

Edit ONLY the standalone \`--keep\` file **\`candidate/dom_parser.rattle\`** (which holds \`src/lib.rt\` plus \`// === [specs/Lib.antt] ===\`, \`// === [proofs/Invariants.antt] ===\`, and \`// === [proofs/Lib.antt] ===\` in one file) and evaluate via **\`./eval-dom.sh\`** (or **\`./pnp-json eval-dom\`**), which prints \`NANOCLIMB_SCORE=<cycles>\` on exit \`0\`:

\`\`\`sh
nanoclimb init --keep candidate/dom_parser.rattle --eval "./eval-dom.sh" --min --unit cycles \\
  "Minimize verified RFC 8259 Full DOM Tape x86 cycles in candidate/dom_parser.rattle"
nanoclimb run --workers 4
\`\`\`

### Code-Only Relay Discipline (Zero Prose Poisoning)
- Seed each run strictly from:
  1. Frozen immutable **[spec/Rfc8259.antt](spec/Rfc8259.antt)**
  2. Clean verified incumbent **\`candidate/parser.rattle\`** (\`./pnp-json relay\`)
  3. Pure numeric score history (**\`scores.json\`** / \`https://pnp.fun/rattle-json/relay.json\`)
- **Do NOT** read predecessor PR prose rationales, commit narratives, or "theoretical lower bound" claims, and **never** commit scratch sweep scripts or prose design logs into the workspace.

### 3-Tier Prose-Free Numeric Stretch Targets (Relative to Active Record $S$)
- **\`Step (-2%)\`**: \`<= min(floor(0.98 * S), S - ${jsonCfg.min_step_delta})\` (starter: \`<= ${step2}\` cycles/KiB) — **\`1.0×\` points**
- **\`Leap (-6%)\`**: \`<= min(floor(0.94 * S), S - ${jsonCfg.min_step_delta})\` (starter: \`<= ${leap6}\` cycles/KiB) — **\`2.0×\` points**
- **\`Architectural (-15%)\`**: \`<= min(floor(0.85 * S), S - ${jsonCfg.min_step_delta})\` (starter: \`<= ${arch15}\` cycles/KiB) — **\`4.0×\` points**

## 2. Package & Submit Winning Artifact on \`pnp.fun\` (GenLayer Studionet 61999)

\`\`\`sh
# 1. Install pinned pnp CLI tools
export OPEN_MATH_PROBLEM_DIR="$(pwd)"
PNP_REV=$(node -p 'JSON.parse(require("fs").readFileSync(".open-math/open.json", "utf8")).protocol.commit')
git clone --no-checkout https://github.com/MuncleUscles/pnp.fun.git ../rattle-pnp-tools
git -C ../rattle-pnp-tools checkout "$PNP_REV"
npm --prefix ../rattle-pnp-tools ci --ignore-scripts
export OPEN_MATH_VERIFIER_DIR="$(cd ../rattle-pnp-tools && pwd)"
pnp() { node "$OPEN_MATH_VERIFIER_DIR/scripts/open-agent.mjs" "$@"; }

# 2. Scaffold submission metadata & pack winning candidate/dom_parser.rattle into research/artifacts/<slug>.json
pnp ratchet-init ${jsonCfg.id} YOUR_PUBLIC_WALLET my-rattle-dom
./pnp-json pack-dom my-rattle-dom candidate/dom_parser.rattle
pnp check research/submissions/my-rattle-dom.json

# 3. Open PR against \`research\` and run free hosted isolated preflight (0 Studio gas)
pnp preflight PR_NUMBER --wait

# 4. Sign claim and submit on GenLayer Studionet (chain ID 61999)
pnp sign PR_NUMBER research/submissions/my-rattle-json.json > /tmp/claim.md
gh pr comment PR_NUMBER --repo ${REPOSITORY} --body-file /tmp/claim.md
pnp submit COMMENT_ID --send
\`\`\`

## Artifact Schemas & Hard Rules

### 1. Flagship \`rfc8259-dom-tape-x86\` (\`rattle-json-dom-v1\`)
- \`./pnp-json pack-dom <slug> [candidate/dom_parser.rattle]\` deterministically unpacks \`candidate/dom_parser.rattle\` into \`research/artifacts/<slug>.json\`:
  \`\`\`json
  {
    "format": "rattle-json-dom-v1",
    "target": "rfc8259-dom-tape-x86",
    "source": "#![targets(\\"x86_64-linux\\")]\\n#![total]\\nextern crate alloc;\\n...",
    "specs": { "Lib.antt": "..." },
    "proofs": { "Lib.antt": "...", "Invariants.antt": "..." }
  }
  \`\`\`
- Must export \`#[total] pub fn parse_dom_into(bytes: &[u8], out_tape: &mut Vec<u64>, out_strings: &mut Vec<u8>) -> bool\` proving \`ensures { specs.MatchesDom (specs.parse_dom bytes.now) result out_tape.new out_strings.new }\`.
- Scored by 4-file equal-weight Cachegrind \`(cg_twitter + cg_citm + cg_canada + cg_github_events) // 4\` across \`twitter.json\`, \`citm_catalog.json\`, \`canada.json\`, and \`github_events.json\`.
- Target ISA is **\`x86-64-v3\`**. Foreign \`extern\` FFI (other than \`extern crate alloc;\` / \`extern crate core;\`), \`static\` variables, interior mutability, \`axiom\`s, \`#[partial]\`, \`requires run ensures\`, \`builtin #\`, \`include_bytes!\`, and AVX-512 (\`zmm\` / \`x86-64-v4\`) are rejected in \`<5 ms\`.

### 1b. Validator Stage 2 \`rfc8259-json-x86-v2\` (\`rattle-json-v1\`)
- \`./pnp-json pack <slug> [candidate/parser.rattle]\` packs \`format: "rattle-json-v1"\`, \`target: "rfc8259-json-x86-v2"\` exporting \`#[total] pub fn parse_json(bytes: &[u8]) -> Option<json_spec::JsonSummary>\`.

### 2. \`${ctfCfg.id}\` (\`antt-false-v1\`)
- \`research/artifacts/<slug>.json\`: \`{"format": "antt-false-v1", "target": "${ctfCfg.id}", "source": "pub boom : package.Prim.⊥\\nboom = ..."}\` (closed, zero-axiom, hole-free term without declaring \`Empty\` or \`mod Prim\`).

## Anti-Spam & Jury Rules
- **Uncredited accounts have an in-flight cap of 1 open PR** and enter exponential lockout (\`6h .. 7d\`) after 3 consecutive failures.
- **No split-PR micro-farming:** Drip-feeding minor incremental tweaks across sequential PRs earns **\`0\` points** (\`accept: false\`) after the first credited installment.
`;
}

export function writeArenaScaffold(destDir, protocolCommit, {includeDom = true} = {}) {
  const ratchets = loadCheckerConfigs({includeDom});
  const policy = buildPolicy(ratchets);
  const policyText = json(policy);
  const policyHash = sha256(Buffer.from(policyText, 'utf8'));

  const openMathDir = path.join(destDir, '.open-math');
  fs.mkdirSync(openMathDir, {recursive: true});
  fs.writeFileSync(path.join(openMathDir, 'open-policy.json'), policyText);

  const descriptor = {
    schemaVersion: 5,
    id: PROBLEM_ID,
    repository: REPOSITORY,
    branch: 'research',
    configBranch: 'main',
    protocol: {
      repository: 'MuncleUscles/pnp.fun',
      commit: protocolCommit,
    },
    policy: {
      path: '.open-math/open-policy.json',
      sha256: policyHash,
    },
    requireLicense: true,
  };
  fs.writeFileSync(path.join(openMathDir, 'open.json'), json(descriptor));

  // Deployment & WalletIntake placeholders (populated by `node scripts/manage-open.mjs deploy` & `manage-wallet-intake.mjs` at launch)
  const researchV6CodeHash = sha256(fs.readFileSync(path.join(root, 'contracts/research_v6.py')));
  const walletIntakeCodeHash = sha256(fs.readFileSync(path.join(root, 'contracts/wallet_intake.py')));
  const PLACEHOLDER_LEDGER = '0x1111111111111111111111111111111111111111';
  const PLACEHOLDER_INTAKE = '0x2222222222222222222222222222222222222222';
  const deploymentPath = path.join(openMathDir, 'open-deployment.json');
  const existingDeployment = fs.existsSync(deploymentPath)
    ? JSON.parse(fs.readFileSync(deploymentPath, 'utf8'))
    : null;
  if (!existingDeployment || existingDeployment.contract === PLACEHOLDER_LEDGER) {
    fs.writeFileSync(
      deploymentPath,
      json({
        protocolVersion: 6,
        problem: PROBLEM_ID,
        repository: REPOSITORY,
        branch: 'research',
        chainId: 61999,
        origin: 'https://pnp.fun',
        verifier: '0xd056cEFFE247A72EF263371B14F8c5ffec4B4D76',
        executor: '0xC39feB507D859Afce68BE44c5A792697174686bC',
        upgrader: '0xCf2497c49C2eb7702515757ED0B7aff97aCdcF51',
        windowSeconds: 300,
        minimumGitHubAccountAgeDays: 30,
        appId: 15368,
        verifierAppId: 15368,
        policyHash,
        contract: PLACEHOLDER_LEDGER,
        codeHash: researchV6CodeHash,
        initialCodeHash: researchV6CodeHash,
        protocolCommit,
        deploymentTx: '0x' + '1'.repeat(64),
        legacyLedgers: [],
      }),
    );
  }
  const intakePath = path.join(openMathDir, 'wallet-intake.json');
  const existingIntake = fs.existsSync(intakePath)
    ? JSON.parse(fs.readFileSync(intakePath, 'utf8'))
    : null;
  if (!existingIntake || existingIntake.contract === PLACEHOLDER_INTAKE) {
    fs.writeFileSync(
      intakePath,
      json({
        chainId: 61999,
        contract: PLACEHOLDER_INTAKE,
        deployer: '0xCf2497c49C2eb7702515757ED0B7aff97aCdcF51',
        deploymentTx: '0x' + '0'.repeat(64),
        codeHash: walletIntakeCodeHash,
        config: {
          version: 'wallet-intake-v1',
          problem: PROBLEM_ID,
          repository: REPOSITORY,
          ledger: existingDeployment?.contract ?? PLACEHOLDER_LEDGER,
          policy: policyHash,
        },
        clientCommit: protocolCommit,
      }),
    );
  }

  fs.writeFileSync(path.join(destDir, 'README.md'), buildReadme(ratchets, policyHash));
  fs.writeFileSync(path.join(destDir, 'AGENTS.md'), buildAgentsMd(ratchets));
  fs.writeFileSync(
    path.join(destDir, 'CONTRIBUTING.md'),
    '# Contributing\n\nAll contributions must be submitted as signed `Policy v8` ratchet PRs against the `research` branch following [AGENTS.md](AGENTS.md), dual/triple-licensed under `CC0-1.0 OR MIT OR Apache-2.0`.\n',
  );
  fs.copyFileSync(path.join(root, 'LICENSE'), path.join(destDir, 'LICENSE'));

  // Render production GitHub Actions workflows (`preflight.yml`, `preverify.yml`, `research.yml`, `intake-cap.yml`, etc.)
  const render = spawnSync(process.execPath, [path.join(root, 'scripts/render-open-workflows.mjs'), destDir, protocolCommit], {
    cwd: root,
    encoding: 'utf8',
  });
  need(!render.error && render.status === 0, 'render-open-workflows failed: ' + String(render.stderr || render.error));
  return {policyHash, ratchets};
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const includeDom = args.includes('--dom');
  const [destDir, protocolCommit] = args.filter(a => a !== '--dom');
  need(destDir && /^[a-f0-9]{40}$/.test(protocolCommit || ''), 'Usage: build-rattle-json-ratchets-scaffold.mjs <DEST_DIR> <PROTOCOL_SHA> [--dom]');
  const out = writeArenaScaffold(path.resolve(destDir), protocolCommit, {includeDom});
  console.log(JSON.stringify(out, null, 2));
}
