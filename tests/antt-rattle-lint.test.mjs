import assert from 'node:assert/strict';
import test from 'node:test';
import {
  assertAnttFalseStaticCompliance,
  assertRattleJsonDomStaticCompliance,
  assertRattleJsonStaticCompliance,
  assertVerifiedWasmStaticCompliance,
  lintAnttFalseArtifact,
  lintRattleJsonArtifact,
  lintRattleJsonDomArtifact,
  lintVerifiedWasmArtifact,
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

const DOM_CONFIG = validateRatchetConfig({
  id: 'rfc8259-dom-tape-x86',
  metric: 'cg_cycles_per_kb',
  direction: 'minimize',
  baseline_value: 38000,
  min_step_delta: 500,
  hard_bound: 1500,
  checker: 'rattle-json-dom-v1',
  reference_hash: 'd'.repeat(64),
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

test('rattle-json-dom-v1 accepts clean parse_dom_into + #![total] artifact and rejects parse_json-only or github_events hardcoding in <5ms', () => {
  const validDom = {
    ...VALID_RATTLE_ARTIFACT,
    format: 'rattle-json-dom-v1',
    target: 'rfc8259-dom-tape-x86',
    source: VALID_RATTLE_ARTIFACT.source.replace('pub fn parse_json(', 'pub fn parse_dom_into('),
  };
  const shape = validateRatchetArtifact(validDom, DOM_CONFIG);
  assert.equal(shape.target, 'rfc8259-dom-tape-x86');
  assert.equal(shape.antt_files, 2);

  const artifactBytes = Buffer.from(JSON.stringify(validDom), 'utf8');
  const summaryText = ratchetSummary({
    result: {
      ratchet: {
        id: DOM_CONFIG.id,
        checker: DOM_CONFIG.checker,
        metric: DOM_CONFIG.metric,
        metric_value: 9200,
        reference_hash: DOM_CONFIG.reference_hash,
      },
      bytecode_sha256: 'e'.repeat(64),
      report: {cg_cycles_per_kb: 9200, aggregation: 'equal_weight_4file_mean'},
      tools: {rattle: '3237c1496bb7'},
    },
    config: DOM_CONFIG,
    artifactBytes,
    artifactPath: 'research/artifacts/fast-dom-tape.json',
  });
  const parsed = JSON.parse(summaryText);
  assert.equal(parsed.checker, 'rattle-json-dom-v1');
  assert.equal(parsed.target, 'rfc8259-dom-tape-x86');
  assert.equal(parsed.bytecode_sha256, 'e'.repeat(64));

  // Missing parse_dom (only has parse_json) must fail missing-entrypoint
  const wrongFn = {...validDom, source: VALID_RATTLE_ARTIFACT.source};
  assert.ok(lintRattleJsonDomArtifact(wrongFn).violations.some(v => v.rule === 'missing-entrypoint'));
  assert.throws(() => assertRattleJsonDomStaticCompliance(wrongFn), err => err.code === 'INTAKE_STATIC');

  // Missing #![total] must fail missing-total
  const noTotal = {...validDom, source: validDom.source.replace('#![total]', '')};
  assert.ok(lintRattleJsonDomArtifact(noTotal).violations.some(v => v.rule === 'missing-total'));

  // github_events corpus fingerprint must fail corpus-hardcoding
  const hardcoded = {...validDom, source: validDom.source + '\nconst EV: &str = "pull_request_review_comment";\n'};
  assert.ok(lintRattleJsonDomArtifact(hardcoded).violations.some(v => v.rule === 'corpus-hardcoding'));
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

test('verified-wasm-v1 accepts clean 3-layer lifecycle artifacts and blocks TCB overwrites, FFI, #[unconfined], axioms, and workload answers in <5ms', async () => {
  const bricksCfg = validateRatchetConfig({
    id: 'verified-wasm-bricks-180',
    metric: 'proved_sockets',
    direction: 'maximize',
    baseline_value: 4,
    min_step_delta: 1,
    hard_bound: 180,
    checker: 'verified-wasm-v1',
    reference_hash: 'c46f40c59d9cf5aa6b39c077c1e49808393babb1f363a8137ec741bab587ef66',
  });
  const speedCfg = validateRatchetConfig({
    id: 'wasm-core20-x86-64-universal-9w-v2',
    metric: 'cg_universal_score',
    direction: 'minimize',
    baseline_value: 34514,
    min_step_delta: 250,
    hard_bound: 0,
    checker: 'verified-wasm-v1',
    reference_hash: 'a5f770385452be656d982bbcca3e32c69bde22d5effe730119300860ad7bd818',
  });
  const defCfg = validateRatchetConfig({
    id: 'verified-wasm-def-extensions',
    metric: 'verified_def_sockets',
    direction: 'maximize',
    baseline_value: 0,
    min_step_delta: 1,
    hard_bound: 128,
    checker: 'verified-wasm-v1',
    reference_hash: 'ae6fcf729b0d47461881c233d1dfc6d0f3f395e9d46d2bfc6b5d8edd3312eef8',
  });
  const lemmaCfg = validateRatchetConfig({
    id: 'verified-wasm-lemmas',
    metric: 'verified_shared_lemmas',
    direction: 'maximize',
    baseline_value: 4,
    min_step_delta: 1,
    hard_bound: 256,
    checker: 'verified-wasm-v1',
    reference_hash: '56386572c08e0d7723854115081fee1d118863cfb995bd41726f23dcf16dcd1f',
  });

  const validImpl = {
    format: 'verified-wasm-v1',
    target: 'verified-wasm-bricks-180',
    mode: 'impl',
    target_brick: 's2-i32-add-sub-mul',
    files: {
      'bricks/manifest.json': '{"summary":{"total_bricks":180,"proved_day0_bricks":4},"bricks":[]}\n',
      'crates/verified_wasm_core/src/alu_i32.rt': '#![total]\npub fn eval_i32_add(a: u32, b: u32) -> u32 { a.wrapping_add(b) }\n',
      'crates/verified_wasm_core/proofs/AluI32.antt': 'from RattleGenerated.Prelude use ThisTarget\nmod Proofs ⦃this_target : ThisTarget⦄ where\n',
    },
  };
  const implShape = validateRatchetArtifact(validImpl, bricksCfg);
  assert.equal(implShape.target, 'verified-wasm-bricks-180');
  assert.equal(implShape.rt_files, 1);
  assert.equal(implShape.antt_files, 1);

  const implBytes = Buffer.from(JSON.stringify(validImpl), 'utf8');
  const summaryText = ratchetSummary({
    result: {
      ratchet: {
        id: bricksCfg.id,
        checker: bricksCfg.checker,
        metric: bricksCfg.metric,
        metric_value: 5,
        reference_hash: bricksCfg.reference_hash,
      },
      bytecode_sha256: 'f'.repeat(64),
      report: {proved_day0: 4, newly_proved_swarm: 1, dissolved_bricks: ['s2-i32-add-sub-mul']},
      tools: {bazel: '9.3.1', rust_toolchain: '1.94.0'},
    },
    config: bricksCfg,
    artifactBytes: implBytes,
    artifactPath: 'research/artifacts/s2-i32-add-sub-mul.json',
  });
  const parsedSummary = JSON.parse(summaryText);
  assert.equal(parsedSummary.checker, 'verified-wasm-v1');
  assert.equal(parsedSummary.metric_value, 5);
  assert.ok(parsedSummary.source_excerpt.includes('crates/verified_wasm_core/src/alu_i32.rt'));
  assert.ok(!parsedSummary.source_excerpt.includes('bricks/manifest.json'));
  validateRatchetSummary(summaryText, {
    ratchet: {
      id: bricksCfg.id,
      checker: bricksCfg.checker,
      metric: bricksCfg.metric,
      metric_value: 5,
      reference_hash: bricksCfg.reference_hash,
    },
    artifact_hash: parsedSummary.artifact_sha256,
    artifact_path: 'research/artifacts/s2-i32-add-sub-mul.json',
    formal_statement: parsedSummary.statement,
    bundle_hash: parsedSummary.bundle_hash || (
      await import('node:crypto')
    ).createHash('sha256').update(Buffer.from(summaryText)).digest('hex'),
  });

  // Valid def, refutation, lemma, and speed-optimise shapes
  assert.equal(
    validateRatchetArtifact({
      format: 'verified-wasm-v1',
      target: 'verified-wasm-def-extensions',
      mode: 'def',
      files: {
        'proposals/s2-ext-tail-call/def.json': '{"brick_id":"s2-ext-tail-call","w3c_proposal":"tail-call"}\n',
        'proposals/s2-ext-tail-call/Contract.antt': 'from VerifiedWasmSpec use WasmModule\nabbrev pub TailCallOk : Type 0 = WasmModule\n',
        'proposals/s2-ext-tail-call/probe.wast': '(module (func (export "f") (result i32) (i32.const 7)))\n(assert_return (invoke "f") (i32.const 7))\n',
      },
    }, defCfg).mode,
    'def',
  );
  assert.equal(
    validateRatchetArtifact({
      format: 'verified-wasm-v1',
      target: 'verified-wasm-bricks-180',
      mode: 'refutation',
      files: {
        'refutations/s2-sign-ext-ops/refutation.json': '{"brick_id":"s2-sign-ext-ops"}\n',
        'refutations/s2-sign-ext-ops/Witness.antt': 'from VerifiedWasmSockets use FrozenSocketRefutation\n',
      },
    }, bricksCfg).mode,
    'refutation',
  );
  assert.equal(
    validateRatchetArtifact({
      format: 'verified-wasm-v1',
      target: 'verified-wasm-lemmas',
      mode: 'lemma',
      files: {
        'lemmas/manifest.json': '{"modules":[]}\n',
        'lemmas/src/Lib.antt': 'mod Lib where\n',
        'lemmas/src/BitRotate.antt': 'mod BitRotate where\n',
      },
    }, lemmaCfg).mode,
    'lemma',
  );
  assert.equal(
    validateRatchetArtifact({
      format: 'verified-wasm-v1',
      target: 'wasm-core20-x86-64-universal-9w-v2',
      mode: 'optimise',
      files: {
        'crates/verified_wasm_core/src/jit.rt': '#![total]\npub fn jit_step(x: u32) -> u32 { x }\n',
      },
    }, speedCfg).mode,
    'optimise',
  );

  // Adversarial rejections (<5ms)
  const attacks = [
    ['locked-tcb-file', {...validImpl, files: {...validImpl.files, 'spec/src/Syntax.antt': 'mod Syntax where\n'}}],
    ['locked-tcb-file', {...validImpl, files: {...validImpl.files, 'crates/verified_wasm_ffi/wx_runner.c': 'int x;\n'}}],
    ['locked-tcb-file', {...validImpl, files: {...validImpl.files, 'crates/verified_wasm_core/specs/Contracts.antt': 'mod C where\n'}}],
    ['locked-tcb-file', {...validImpl, files: {...validImpl.files, 'lemmas/src/SfiBounds.antt': 'mod S where\n'}}],
    ['disallowed-path', {...validImpl, files: {...validImpl.files, 'crates/verified_wasm_core/BUILD.bazel': '# tamper\n'}}],
    ['forbidden-attribute', {...validImpl, files: {...validImpl.files, 'crates/verified_wasm_core/src/alu_i32.rt': '#[unconfined]\npub fn f() {}\n'}}],
    ['no-extern-ffi', {...validImpl, files: {...validImpl.files, 'crates/verified_wasm_core/src/alu_i32.rt': 'extern "C" { fn cheat(); }\n'}}],
    ['forbidden-asm', {...validImpl, files: {...validImpl.files, 'crates/verified_wasm_core/src/alu_i32.rt': 'pub fn f() { asm!("nop"); }\n'}}],
    ['forbidden-hw-timing', {...validImpl, files: {...validImpl.files, 'crates/verified_wasm_core/src/alu_i32.rt': 'pub fn f() -> u64 { _rdtsc() }\n'}}],
    ['corpus-hardcoding', {...validImpl, files: {...validImpl.files, 'crates/verified_wasm_core/src/alu_i32.rt': 'pub fn f() -> u32 { 0x11e6_0398 }\n'}}],
    ['corpus-hardcoding', {...validImpl, files: {...validImpl.files, 'crates/verified_wasm_core/src/alu_i32.rt': 'pub fn f() -> &str { "blake2s_rot_spill" }\n'}}],
    ['antt-axiom-or-sorry', {...validImpl, files: {...validImpl.files, 'crates/verified_wasm_core/proofs/AluI32.antt': 'axiom magic : 1 ≡ 2\n'}}],
    ['tcb-shadow', {...validImpl, files: {...validImpl.files, 'crates/verified_wasm_core/proofs/AluI32.antt': 'mod VerifiedWasmSpec where\n'}}],
    ['mode', {...validImpl, mode: 'def'}],
  ];
  for (const [expectedRule, bad] of attacks) {
    const {violations} = lintVerifiedWasmArtifact(bad);
    assert.ok(
      violations.some(v => v.rule === expectedRule),
      `Expected ${expectedRule} on verified-wasm-v1, got: ${JSON.stringify(violations)}`,
    );
    assert.throws(() => assertVerifiedWasmStaticCompliance(bad), err => err.code === 'INTAKE_STATIC');
  }
});

test('rattleArenaPage and buildCodeOnlyRelayPayload extract verified ResearchV6 ratchet rows, standings, and GitHub logins', async () => {
  const {
    buildCodeOnlyRelayPayload,
    buildDomCodeOnlyRelayPayload,
    extractCtfScoreFromRow,
    extractDomMetricFromRow,
    extractMetricFromRow,
    mergeLiveArenaFeeds,
    rattleArenaPage,
    rowFromEvidenceEntry,
    rowFromSummaryItem,
  } = await import('../public/open/rattle-arena-page.mjs');

  const pr1Row = {
    id: 'pr-1-e8862f213587-4233b183a20d',
    title: 'Inline hot-path helpers in verified RFC 8259 JSON parser',
    status: 'credited',
    evidenceKind: 'ratchet',
    wallet: '0x21ec313ec0fcd2e91593f5f2eae9577e12c0112f',
    githubAuthorId: '280330226',
    pr: '1',
    head: 'e8862f213587903d5e22659cb8e63b8e9893c885',
    claim: 'On rfc8259-json-x86 (incumbent 34879 cg_cycles_per_kb), inline 40 helpers.',
    formalStatement:
      'rattle-json-v1 artifact sha256:64263624600766d5e1b8fb297521f2728636662b28b09395ed8dc3c142d70e8a is proven equivalent to the pinned reference 7ba71df8069b60a139dfd23a3118a3754f0e07f31caf6d5eaa9e148709d3abde of ratchet rfc8259-json-x86, with cg_cycles_per_kb = 16029 (minimize).',
    ratchet: {
      id: 'rfc8259-json-x86',
      metric: 'cg_cycles_per_kb',
      metricValue: '16029',
      checker: 'rattle-json-v1',
    },
    authorPoints: '225',
    awardBudget: '225',
    returnedPoints: '45',
    reservePoints: '0',
    settledImpactPoints: '0',
    evidence: {
      wallet: '0x21Ec313ec0fcD2E91593f5F2Eae9577e12c0112F',
      head: 'e8862f213587903d5e22659cb8e63b8e9893c885',
    },
  };

  assert.equal(extractMetricFromRow(pr1Row), 16029);
  assert.equal(extractCtfScoreFromRow(pr1Row), 0);
  assert.equal(
    extractCtfScoreFromRow({
      ratchet: {id: 'antt-kernel-false-ctf', metric: 'soundness_break', metricValue: '2'},
    }),
    2,
  );

  const pr2Row = {
    ...pr1Row,
    id: 'pr-2-d2f4d05e7745-cc7eb5b0e0c1',
    title: 'Parse numeric children directly and scan spaces and digits in groups',
    githubAuthorId: '2372232',
    pr: '2',
    head: 'd2f4d05e7745a231a757c1305c625c009b474a58',
    ratchet: {...pr1Row.ratchet, metricValue: '12275'},
    authorPoints: '475',
    awardBudget: '475',
  };
  const pr3Row = {
    ...pr2Row,
    id: 'pr-3-46e7117b1c3b-9d31f8b1f0bf',
    title: 'Derive JSON string length and remaining fuel from a shrinking ASCII slice',
    pr: '3',
    head: '46e7117b1c3bc2ae43c7775bfe2ae4b4b85b5c51',
    ratchet: {...pr1Row.ratchet, metricValue: '11516'},
  };

  // ResearchV6 readTrackFeed returns rows oldest-first ([PR 1, PR 2, PR 3])
  const feed = {count: '3', checkedAt: '2026-12-19T07:35:00Z', rows: [pr1Row, pr2Row, pr3Row]};
  const relay = buildCodeOnlyRelayPayload({feed});
  assert.equal(relay.incumbent_cycles, 11516);
  assert.equal(relay.incumbent_pr, 3);
  assert.equal(relay.incumbent_head, '46e7117b1c3bc2ae43c7775bfe2ae4b4b85b5c51');
  assert.deepEqual(relay.score_history, [34879, 16029, 12275, 11516]);

  const html = rattleArenaPage({
    commit: '1'.repeat(40),
    live: true,
    feed,
    profileLabels: [
      {id: '280330226', login: 'gqcrtjeyqkof', checkedAt: 1797647000000},
      {id: '2372232', login: 'MuncleUscles', checkedAt: 1797647000000},
    ],
  });
  assert.ok(html.includes('@gqcrtjeyqkof'));
  assert.ok(html.includes('@MuncleUscles'));
  assert.ok(html.includes('PR #1') && html.includes('PR #2') && html.includes('PR #3'));
  assert.ok(html.includes('11,516 ★'));
  // Active record (11,516) must now overtake Boss 2 C++ simdjson::ondemand (12,505) in the sorted race chart
  assert.ok(
    html.indexOf('Boss 2 · C++ simdjson::ondemand (all 3)') < html.indexOf('★ Active Verified Rattle Record'),
    'Active record 11,516 should overtake simdjson::ondemand 12,505 in the race chart',
  );

  // Stage 2 (`rfc8259-json-x86-v2`): no floor (`hard_bound: 0`), `min_step_delta: 25`, and 128 KiB Rattle source cap
  const pr9Row = {
    ...pr3Row,
    id: 'pr-9-11eeeb317316-cb6e80bd3bb1',
    pr: '9',
    head: '11eeeb3173165c749e1416840e8b959a985c6b0d',
    ratchet: {...pr1Row.ratchet, metricValue: '1899'},
  };
  const v2Relay = buildCodeOnlyRelayPayload({feed: {count: '4', rows: [pr1Row, pr2Row, pr3Row, pr9Row]}});
  assert.equal(v2Relay.target, 'rfc8259-json-x86-v2');
  assert.equal(v2Relay.hard_bound, 0);
  assert.equal(v2Relay.min_step_delta, 25);
  assert.equal(v2Relay.stretch_targets.step_2pct, 1861);

  const largeSrc = VALID_RATTLE_ARTIFACT.source + '// ' + 'x'.repeat(80000) + '\n';
  assert.ok(lintRattleJsonArtifact({...VALID_RATTLE_ARTIFACT, source: largeSrc}).violations.length > 0);
  assert.equal(
    lintRattleJsonArtifact({...VALID_RATTLE_ARTIFACT, target: 'rfc8259-json-x86-v2', source: largeSrc}).violations.length,
    0,
  );

  // Main Track (`rfc8259-dom-tape-x86`): primary step chart, race chart, stretch tiers, Rust/C library section, and relay-dom payload
  const domPr14Row = {
    ...pr3Row,
    id: 'pr-14-dom-tape-simd',
    pr: '14',
    head: 'a'.repeat(40),
    ratchet: {
      id: 'rfc8259-dom-tape-x86',
      metric: 'cg_cycles_per_kb',
      metricValue: '14200',
      checker: 'rattle-json-dom-v1',
    },
  };
  assert.equal(extractDomMetricFromRow(domPr14Row), 14200);
  assert.equal(extractMetricFromRow(domPr14Row), null);
  const domRelay = buildDomCodeOnlyRelayPayload({feed: {count: '5', rows: [pr1Row, pr2Row, pr3Row, pr9Row, domPr14Row]}});
  assert.equal(domRelay.target, 'rfc8259-dom-tape-x86');
  assert.equal(domRelay.incumbent_cycles, 14200);
  assert.deepEqual(domRelay.score_history, [22664, 14200]);

  const dualHtml = rattleArenaPage({
    commit: '2'.repeat(40),
    live: true,
    feed: {count: '5', rows: [pr1Row, pr2Row, pr3Row, pr9Row, domPr14Row]},
  });
  assert.ok(dualHtml.includes('id="rattle-dom-stretch-targets"'));
  assert.ok(dualHtml.includes('id="rattle-dom-step-chart"'));
  assert.ok(dualHtml.includes('id="rattle-dom-race-chart"'));
  assert.ok(dualHtml.includes('id="library"'));
  assert.ok(dualHtml.includes('id="rattle-step-chart"') && dualHtml.includes('id="rattle-race-chart"'));
  assert.ok(
    dualHtml.indexOf('id="dom-tape"') < dualHtml.indexOf('id="chart"'),
    'Main DOM Tape track must render above Track 2 Validator section',
  );
  assert.ok(dualHtml.includes('14,200 ★') && dualHtml.includes('1,899 ★'));
  assert.ok(dualHtml.includes('DOM Tape · 14,200 cycles/KiB'));

  // Zero-rebuild live auto-update feed merger: merges stale problem.json with live 1-RPC Studionet summary items + GitHub evidence/index.json
  const liveChainPr16 = rowFromSummaryItem({
    id: 'pr-16-dad04e03ce4d-cdd4498fcf4d',
    record: {
      status: 'credited',
      credited_points: '325',
      award_budget: '325',
      impact_reserve: '65',
      reserve_returned: '65',
      reserve_settled: true,
      evidence: {
        id: 'pr-16-dad04e03ce4d-cdd4498fcf4d',
        pr: 16,
        head: 'dad04e03ce4d62ce9737046649c7e986b86b61e2',
        wallet: '0x9749f3ae9865a4723105D4c518696aF6397A6067',
        github_author_id: 2372232,
        ratchet: {
          id: 'rfc8259-json-x86-v2',
          checker: 'rattle-json-v1',
          metric: 'cg_cycles_per_kb',
          metric_value: 1567,
        },
      },
      prior_card: {
        claim: 'Validated adjacent numeric rows at 1,567 cg_cycles_per_kb.',
      },
    },
  });
  const liveEvidencePr17 = rowFromEvidenceEntry(
    {
      id: 'pr-17-1cf2c5f2c455-c3661b2a2267',
      pr: 17,
      head: '1cf2c5f2c4554a475a18e37cf78cf71f5302f23d',
      wallet: '0x9749f3ae9865a4723105D4c518696aF6397A6067',
      githubAuthorId: 2372232,
      title: 'Emit number and literal tokens directly for DOM container children',
      status: 'credited',
      points: '225',
      awardBudget: '225',
      reserveSettled: true,
      reserveReturned: '45',
    },
    {
      ratchet: {
        id: 'rfc8259-dom-tape-x86',
        checker: 'rattle-json-dom-v1',
        metric: 'cg_cycles_per_kb',
        metric_value: 11929,
      },
      summary: 'Direct child dispatch at 11,929 cycles/KiB.',
    },
  );
  const mergedLive = mergeLiveArenaFeeds({
    publishedFeed: {count: '5', rows: [pr1Row, pr2Row, pr3Row, pr9Row, {...domPr14Row, status: 'provisional'}]},
    evidenceRows: [liveEvidencePr17],
    chainRows: [{...domPr14Row, status: 'credited', authorPoints: '900'}, liveChainPr16],
  });
  assert.equal(mergedLive.count, '7');
  assert.equal(buildDomCodeOnlyRelayPayload({feed: mergedLive}).incumbent_cycles, 11929);
  assert.equal(buildCodeOnlyRelayPayload({feed: mergedLive}).incumbent_cycles, 1567);

  // Out-of-PR-number ratification (e.g. PR #10 @ 1,444 settling after PR #12 @ 1,611 and PR #16 @ 1,567)
  // must preserve every credited rung in score_history / step chart AND keep PR #10 at top of recent submissions,
  // while DOM Tape sub-7,789 rungs (e.g. PR #26 @ 6,532) highlight beating C++ simdjson::dom.
  const pr12Row = {
    ...pr9Row,
    id: 'pr-12-4a06b6445554-5524c3f23ebc',
    pr: '12',
    ledgerSeq: 7,
    ratchet: {...pr1Row.ratchet, id: 'rfc8259-json-x86-v2', metricValue: '1611'},
  };
  const pr16SeqRow = {...liveChainPr16, ledgerSeq: 9};
  const pr10LateRow = {
    ...pr9Row,
    id: 'pr-10-e9bc5bc30870-e396fb51789d',
    pr: '10',
    title: 'Verify four-row decimal scans at 1,444 cycles/kB',
    ledgerSeq: 16,
    commentId: 7869359879,
    ratchet: {...pr1Row.ratchet, id: 'rfc8259-json-x86-v2', metricValue: '1444'},
  };
  const domPr26BeatSimd = {
    ...domPr14Row,
    id: 'pr-26-43b7a55a2edb-d77c18c471c5',
    pr: '26',
    title: 'Verify block decoding for decimal, UTF-8 and member scans at 6,532 cycles/kB',
    ledgerSeq: 18,
    commentId: 7869588525,
    ratchet: {...domPr14Row.ratchet, metricValue: '6532'},
  };
  const lateFeed = {
    count: '8',
    rows: [
      {...pr1Row, ledgerSeq: 0},
      {...pr2Row, ledgerSeq: 1},
      {...pr3Row, ledgerSeq: 2},
      {...pr9Row, ledgerSeq: 6},
      pr12Row,
      pr16SeqRow,
      pr10LateRow,
      domPr26BeatSimd,
    ],
  };
  const lateValRelay = buildCodeOnlyRelayPayload({feed: lateFeed});
  assert.deepEqual(lateValRelay.score_history, [34879, 16029, 12275, 11516, 1899, 1611, 1567, 1444]);
  assert.equal(lateValRelay.incumbent_pr, 10);
  const beatSimdHtml = rattleArenaPage({commit: '3'.repeat(40), live: true, feed: lateFeed});
  assert.ok(beatSimdHtml.includes('1.19× faster than simdjson::dom!'));
  assert.ok(beatSimdHtml.includes('1.19× faster than C++ simdjson::dom'));
  assert.ok(beatSimdHtml.includes('−2% (1×)') && beatSimdHtml.includes('−15% (4×)'));
  const subSection = beatSimdHtml.slice(beatSimdHtml.indexOf('id="rattle-submissions-list"'));
  assert.ok(
    subSection.indexOf('pull/26') < subSection.indexOf('pull/10') &&
      subSection.indexOf('pull/10') < subSection.indexOf('pull/16'),
    'Recent submissions should order by ledgerSeq/commentId so PR #10 appears above older PR #16',
  );
});

test('verifiedWasmArenaPage, relay payload, directory, changelog, and ETHPQ zero-leak invariants hold', async () => {
  const {
    VWASM_TARGETS,
    buildVerifiedWasmRelayPayload,
    verifiedWasmArenaPage,
    vwasmPromptForTarget,
  } = await import('../public/open/verified-wasm-arena-page.mjs');
  const {getProblemTrack, trackNames} = await import('../public/open/problem-directory.mjs');
  const {agentPrompt, agentTracks} = await import('../public/open/agent-guide.mjs');
  const {isEthpqChangelogEntry} = await import('../src/whats-new.mjs');
  const {default: walletTracks} = await import('../public/open/wallet-tracks.json', {with: {type: 'json'}});
  const {default: ethpqTracks} = await import('../public/open/ethereum-pq.json', {with: {type: 'json'}});
  const {default: changelog} = await import('../public/open/changelog.json', {with: {type: 'json'}});

  // 1. ETHPQ zero-leak rule
  assert.ok(!ethpqTracks.some(t => t.id === 'verified-wasm'), 'verified-wasm must never appear in ethereum-pq.json');
  const launchEntry = changelog.entries.find(e => e.id === '2026-12-21-verified-wasm-launch');
  assert.ok(launchEntry, 'verified-wasm launch entry present in changelog.json');
  assert.equal(isEthpqChangelogEntry(launchEntry), false, 'verified-wasm launch entry must not leak into ethpq changelog');

  // 2. Live Studionet deployment & directory wiring
  assert.equal(walletTracks['verified-wasm']?.ledger, '0xcE170D24C9CfCfE2078e1b32fa286121d199Bbc8');
  assert.equal(walletTracks['verified-wasm']?.intake, '0xfa07F2D607735E899b90aFFaEE0ab5E88c6540dc');
  assert.equal(
    walletTracks['verified-wasm']?.policy,
    'f6b0c82f60e06504251b6e0adca7cb414dad980a79a22af14532c69c284dc306',
  );
  assert.ok(trackNames['verified-wasm'].includes('VerifiedWasm'));
  assert.ok(getProblemTrack('verified-wasm')?.description.includes('4 of 180 sockets (2.2%)'));
  const agentEntry = agentTracks.find(t => t.id === 'verified-wasm');
  assert.ok(agentEntry);
  assert.ok(agentPrompt(agentEntry).includes('./pnp-wasm pack'));

  // 3. Landing page & relay payload honesty + 7 enrolled targets
  assert.equal(VWASM_TARGETS.length, 7);
  const html = verifiedWasmArenaPage({
    commit: 'a'.repeat(40),
    live: true,
    feed: {
      count: '2',
      rows: [
        {
          id: 'pr-1-brick',
          pr: 1,
          status: 'credited',
          githubAuthorId: '101',
          authorPoints: '300',
          ratchet: {id: 'verified-wasm-bricks-180', metricValue: 5},
        },
        {
          id: 'pr-2-speed',
          pr: 2,
          status: 'credited',
          githubAuthorId: '101',
          authorPoints: '450',
          ratchet: {id: 'wasm-core20-x86-64-universal-9w-v2', metricValue: 32100},
        },
      ],
    },
  });
  assert.ok(html.includes('5 / 180'));
  assert.ok(html.includes('32,100'));
  assert.ok(html.includes('/verified-wasm-page.js?v='));
  assert.ok(html.includes('research preview'));
  assert.ok(html.includes('NOT eligible for the 1,000,000 GEN ETHPQ'));
  const relay = buildVerifiedWasmRelayPayload();
  assert.match(relay.reward_scope, /1,000,000 GEN ETHPQ bounty pool.*do NOT apply here/);
  assert.equal(relay.socket_counts.proved, 4);
  assert.equal(relay.socket_counts.total, 180);
  assert.equal(relay.universal_ratchet.incumbent_score, 34514);
  assert.equal(relay.universal_ratchet.stretch_targets.step_2pct, 33823);
  assert.equal(relay.universal_ratchet.stretch_targets.leap_6pct, 32443);
  assert.equal(relay.universal_ratchet.stretch_targets.architectural_15pct, 29336);
  assert.ok(vwasmPromptForTarget('verified-wasm-lemmas').includes('verified-wasm-lemmas'));
  assert.ok(vwasmPromptForTarget('verified-wasm-bricks-180').includes('NOT eligible for the 1,000,000 GEN ETHPQ'));
  assert.ok(agentPrompt(agentTracks.find(t => t.id === 'rattle-json-ratchets')).includes('NOT eligible for the 1,000,000 GEN ETHPQ'));
});
