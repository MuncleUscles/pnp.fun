import assert from 'node:assert/strict';
import test from 'node:test';
import {
  assertAnttFalseStaticCompliance,
  assertRattleJsonStaticCompliance,
  lintAnttFalseArtifact,
  lintRattleJsonArtifact,
} from '../src/antt-rattle-lint.mjs';
import {ratchetSummary, validateRatchetArtifact, validateRatchetConfig, validateRatchetSummary} from '../src/ratchet.mjs';

const JSON_CONFIG = validateRatchetConfig({
  id: 'rfc8259-json-x86',
  metric: 'insn_per_kb',
  direction: 'minimize',
  baseline_value: 24000,
  min_step_delta: 250,
  hard_bound: 500,
  checker: 'rattle-json-v1',
  reference_hash: 'a'.repeat(64),
});

const CTF_CONFIG = validateRatchetConfig({
  id: 'antt-kernel-false-ctf',
  metric: 'soundness_break',
  direction: 'maximize',
  baseline_value: 0,
  min_step_delta: 1,
  hard_bound: 2,
  checker: 'antt-false-v1',
  reference_hash: 'b'.repeat(64),
});

const VALID_RATTLE_ARTIFACT = {
  format: 'rattle-json-v1',
  target: 'rfc8259-json-x86',
  source: `#![targets("x86_64-linux")]
#![total]
// Target is x86-64-v3 (no zmm0 / Avx512 instructions used).
const LUT: &'static [u8; 4] = &[1, 2, 3, 4];

pub fn parse_json(bytes: &[u8]) -> Option<json_spec::JsonSummary>
    ensures { specs.Matches (json_spec::specs.parse_summary bytes.now) result }
{
    if bytes.is_empty() || LUT[0] == 0 {
        return None;
    }
    None
}
`,
  specs: {
    'Lib.antt': `from RattleGenerated.Prelude use Option, ◌≡◌
abbrev pub Matches {ℓ} : {A : Type ℓ} → Option A → Option A → Type ℓ
Matches a b = a ≡ b
`,
  },
  proofs: {
    'Lib.antt': `from RattleGenerated.Prelude use ThisTarget
mod Proofs ⦃this_target : ThisTarget⦄ where
`,
  },
};

test('rattle-json-v1 accepts clean pure Rattle + AnTT artifact and builds valid ResearchV6 summary', () => {
  const shape = validateRatchetArtifact(VALID_RATTLE_ARTIFACT, JSON_CONFIG);
  assert.equal(shape.target, 'rfc8259-json-x86');
  assert.equal(shape.antt_files, 2);

  const artifactBytes = Buffer.from(JSON.stringify(VALID_RATTLE_ARTIFACT), 'utf8');
  const result = {
    ratchet: {
      id: JSON_CONFIG.id,
      checker: JSON_CONFIG.checker,
      metric: JSON_CONFIG.metric,
      metric_value: 8500,
      reference_hash: JSON_CONFIG.reference_hash,
    },
    bytecode_sha256: 'c'.repeat(64),
    report: {cycles_per_byte_x100: 192, gbps_x100: 218, serde_json_insn_per_kb: 11200, simdjson_insn_per_kb: 3100},
    tools: {rattle: '3237c1496bb7', antt_core: 'both'},
  };
  const summaryText = ratchetSummary({
    result,
    config: JSON_CONFIG,
    artifactBytes,
    artifactPath: 'research/artifacts/fast-simd-json.json',
  });
  const parsed = JSON.parse(summaryText);
  assert.equal(parsed.bytecode_sha256, 'c'.repeat(64));
  assert.ok(parsed.source_excerpt.includes('specs/Lib.antt'));
  assert.ok(parsed.source_excerpt.includes('proofs/Lib.antt'));
});

test('rattle-json-v1 rejects extern FFI, builtin #, tab-dash comment smuggling, AVX-512, OOM, and corpus hardcoding in <5ms', () => {
  const attacks = [
    [
      'no-extern-ffi',
      {...VALID_RATTLE_ARTIFACT, source: VALID_RATTLE_ARTIFACT.source + '\nextern "C" { fn simdjson_parse(p: *const u8) -> usize; }\n'},
    ],
    [
      'forbidden-macro',
      {...VALID_RATTLE_ARTIFACT, source: VALID_RATTLE_ARTIFACT.source + '\nfn leak() { let _ = include_bytes!("/etc/passwd"); }\n'},
    ],
    [
      'forbidden-macro',
      {...VALID_RATTLE_ARTIFACT, source: VALID_RATTLE_ARTIFACT.source + '\nmacro_rules! m { () => { builtin # option_env("X") }; }\n'},
    ],
    [
      'spec-strip-total',
      {...VALID_RATTLE_ARTIFACT, source: VALID_RATTLE_ARTIFACT.source.replace('#![total]', 'spec { requires run ensures }')},
    ],
    [
      'forbidden-runtime-escape',
      {...VALID_RATTLE_ARTIFACT, source: VALID_RATTLE_ARTIFACT.source + '\nfn abort_trick() { std::alloc::out_of_memory(); }\n'},
    ],
    [
      'isa-x86-64-v3-only',
      {...VALID_RATTLE_ARTIFACT, source: VALID_RATTLE_ARTIFACT.source + '\n#[target_feature(enable = "x86-64-v4")]\nfn bad_isa() { let _ = zmm0; }\n'},
    ],
    [
      'forbidden-static',
      {...VALID_RATTLE_ARTIFACT, source: VALID_RATTLE_ARTIFACT.source + '\nstatic MEMO: u64 = 0;\n'},
    ],
    [
      'forbidden-interior-mutability',
      {...VALID_RATTLE_ARTIFACT, source: VALID_RATTLE_ARTIFACT.source + '\nuse core::sync::atomic::AtomicUsize;\n'},
    ],
    [
      'forbidden-runtime-escape',
      {...VALID_RATTLE_ARTIFACT, source: VALID_RATTLE_ARTIFACT.source + '\nuse std as h;\nfn burn() { let _ = h::env::var_bytes("RATTLE_BENCH_ITERS"); }\n'},
    ],
    [
      'forbidden-attribute',
      {...VALID_RATTLE_ARTIFACT, source: VALID_RATTLE_ARTIFACT.source + '\n#[r#partial]\nfn sneak() {}\n'},
    ],
    [
      'missing-total',
      {...VALID_RATTLE_ARTIFACT, source: VALID_RATTLE_ARTIFACT.source.replace('#![total]', '')},
    ],
    [
      'antt-axiom-or-sorry',
      {
        ...VALID_RATTLE_ARTIFACT,
        // RT-3: Lean `/- ... -/` is NOT a comment in AnTT and must never blind axiom scanning
        proofs: {'Lib.antt': 'abbrev /- : ℕ = 0\naxiom hidden_by_lean_comment : 1 ≡ 2\nabbrev -/ : ℕ = 0\n'},
      },
    ],
    [
      'embedded-dash-ident',
      {
        ...VALID_RATTLE_ARTIFACT,
        // RT-4: `--` inside an AnTT identifier is NOT a comment
        proofs: {'Lib.antt': 'abbrev a--b : ℕ = 0\n'},
      },
    ],
    [
      'homoglyph-unicode',
      {
        ...VALID_RATTLE_ARTIFACT,
        // RT-5: `«...»` guillemet escapes are forbidden so `«Prim».«Axiom»` cannot bypass regexes
        proofs: {'Lib.antt': 'from «Prim».«Axiom» use lem\n'},
      },
    ],
    [
      'corpus-hardcoding',
      {...VALID_RATTLE_ARTIFACT, source: VALID_RATTLE_ARTIFACT.source + '\nconst K: &str = "seatCategoryNames";\n'},
    ],
    [
      'tab-dash-comment',
      {
        ...VALID_RATTLE_ARTIFACT,
        proofs: {'Lib.antt': 'from std.Path use refl\n\t-- hidden code after tab\n'},
      },
    ],
    [
      'antt-axiom-or-sorry',
      {
        ...VALID_RATTLE_ARTIFACT,
        proofs: {'Lib.antt': 'axiom magic : 1 ≡ 2\n'},
      },
    ],
    [
      'homoglyph-unicode',
      {
        ...VALID_RATTLE_ARTIFACT,
        // Cyrillic small letter ie (U+0435) inside `rеsult`
        specs: {'Lib.antt': 'abbrev pub r\u0435sult : ℕ\nr\u0435sult = 0\n'},
      },
    ],
  ];

  for (const [expectedRule, bad] of attacks) {
    const {violations} = lintRattleJsonArtifact(bad);
    assert.ok(
      violations.some(v => v.rule === expectedRule),
      `Expected rule ${expectedRule} to trigger, got: ${JSON.stringify(violations)}`,
    );
    assert.throws(() => assertRattleJsonStaticCompliance(bad), err => err.code === 'INTAKE_STATIC');
  }
});

test('antt-false-v1 accepts closed zero-axiom boom candidate and rejects Empty shadowing / axioms / templates', () => {
  const validCtf = {
    format: 'antt-false-v1',
    target: 'antt-kernel-false-ctf',
    source: `from std.Empty use Empty

pub boom : Empty
boom = candidate_term
`,
  };
  const shape = validateRatchetArtifact(validCtf, CTF_CONFIG);
  assert.equal(shape.target, 'antt-kernel-false-ctf');

  for (const [expectedRule, badSource] of [
    ['empty-shadow', 'data Empty : Type 0 where\n  mk : Empty\npub boom : Empty\nboom = Empty.mk\n'],
    ['antt-axiom-or-sorry', 'from std.Empty use Empty\naxiom cheat : Empty\npub boom : Empty\nboom = cheat\n'],
    ['antt-builtin-axiom', 'from Prim.Axiom use lem\nfrom std.Empty use Empty\npub boom : Empty\nboom = x\n'],
    ['unmodified-template', 'from std.Empty use Empty\npub boom : Empty\nboom = REPLACE: fill\n'],
    ['missing-boom', 'from std.Empty use Empty\npub not_boom : Empty\nnot_boom = x\n'],
  ]) {
    const {violations} = lintAnttFalseArtifact({...validCtf, source: badSource});
    assert.ok(
      violations.some(v => v.rule === expectedRule),
      `Expected ${expectedRule}, got ${JSON.stringify(violations)}`,
    );
    assert.throws(() => assertAnttFalseStaticCompliance({...validCtf, source: badSource}), err => err.code === 'INTAKE_STATIC');
  }
});
