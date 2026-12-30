import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const targets = path.join(root, 'ratchet', 'targets');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const METRIC_BOUND = 2 ** 62;

// Mirrors ResearchV6._checked_ratchets so an enrolled target can always be configured on chain.
function contractAccepts(cfg) {
  const fields = ['id', 'metric', 'direction', 'baseline_value', 'min_step_delta', 'hard_bound', 'checker', 'reference_hash'];
  if (Object.keys(cfg).sort().join() !== [...fields].sort().join()) return false;
  if (!/^[a-z][a-z0-9_-]{0,63}$/.test(cfg.id) || !/^[a-z][a-z0-9_.-]{0,63}$/.test(cfg.metric)) return false;
  if (!/^[a-z0-9][a-z0-9_.-]{0,63}$/.test(cfg.checker) || !/^[a-f0-9]{64}$/.test(cfg.reference_hash)) return false;
  if (!['minimize', 'maximize'].includes(cfg.direction)) return false;
  for (const key of ['baseline_value', 'hard_bound']) if (!Number.isSafeInteger(cfg[key]) || Math.abs(cfg[key]) > METRIC_BOUND) return false;
  if (!Number.isSafeInteger(cfg.min_step_delta) || cfg.min_step_delta < 1) return false;
  return cfg.direction === 'minimize'
    ? cfg.hard_bound <= cfg.baseline_value && cfg.hard_bound <= cfg.baseline_value - cfg.min_step_delta
    : cfg.hard_bound >= cfg.baseline_value && cfg.hard_bound >= cfg.baseline_value + cfg.min_step_delta;
}

function checkPinnedTarget(folder, id) {
  const target = JSON.parse(fs.readFileSync(path.join(folder, 'target.json'), 'utf8'));
  assert.equal(target.id, id);
  assert.equal(target.checker, 'evm-equivalence-v1');
  assert.equal(target.metric, 'exec_gas');
  const code = Buffer.from(fs.readFileSync(path.join(folder, target.reference.file), 'utf8').trim(), 'hex');
  assert.equal(crypto.createHash('sha256').update(code).digest('hex'), target.reference.sha256);
  assert.ok(code.length >= 1 && code.length <= 24576);
  assert.ok(contractAccepts({id, metric: target.metric, direction: target.direction, baseline_value: target.baseline_value,
    min_step_delta: target.min_step_delta, hard_bound: target.hard_bound, checker: target.checker, reference_hash: 'a'.repeat(64)}));
  assert.ok(fs.existsSync(path.join(folder, 'Reference.sol')), 'Reference.sol');
}
const attackCount = folder => fs.readdirSync(path.join(folder, 'attacks')).filter(name => name.endsWith('.hex')).length;

// The pq-ratchets launch targets are exactly the enrolled EVM folders under ratchet/targets.
test('enrolled EVM launch targets pin their reference bytecode, fit the contract ratchet rules and have adversarial fixtures', () => {
  const launch = ['ethfalcon-ntt64-norm-evm', 'mldsa-ntt64-norm-evm', 'sphincs-fors-wots-evm', 'whir-pcs-fold-evm'];
  const wave41 = ['whir-johnson128-coset8-evm', 'shake256-keccak-perm-evm'];   // appended, max_codesize-capped
  const epoch2 = ['mldsa-nttfw256-packed-evm', 'mldsa-nttinv256-packed-evm', 'mldsa-unpackz256-packed-evm'];   // upstream-pinned, require_source
  const staged = ['keccak-f1600-24r-evm'];   // Epoch 2, evm-staged-keccak-v1 (checked in its own test below)
  const epoch3 = [
    'ethfalcon-nttfw512-evm', 'ethfalcon-nttinv512-evm', 'ethfalcon-normalize512-evm', 'ethfalcon-core-evm',
    'ethdilithium-nttfw256-evm', 'ethdilithium-nttinv256-evm', 'ethdilithium-bitunpack-evm',
    'leanpcs-gf128-mulfield-coset8-evm',
    'leanpcs-privacy-piop-sumcheck-evm', 'leansphincs-144bit-wotsc-leaf-evm',
    'quorum-precomputed-quotient-evm',
    'fndsa512-product-evm', 'mldsa65-unpackz-evm', 'keccak4y-round-evm', 'p521-field-mul-evm',
  ];   // active-main upstream-pinned, require_source + enforce_spdx + max_codesize
  const rattleArena = ['rfc8259-json-x86', 'rfc8259-json-x86-v2', 'rfc8259-dom-tape-x86', 'rfc8259-dom-tape-x86-v2', 'antt-kernel-false-ctf'];   // Rattle + AnTT arena targets (tested in antt-rattle-lint.test.mjs)
  const verifiedWasm = [
    'verified-wasm-bricks-180',
    'verified-wasm-def-extensions',
    'verified-wasm-lemmas',
    'wasm-core20-x86-64-universal-9w-v2',
    'verified-wasm-stage1-validator-x86',
    'verified-wasm-stage3-core-jit-x86',
  ];   // VerifiedWasm 3-layer lifecycle targets (tested in antt-rattle-lint.test.mjs & test_ratchet_rattle.py)
  assert.deepEqual(fs.readdirSync(targets).filter(name => fs.existsSync(path.join(targets, name, 'target.json'))).sort(), [...launch, ...wave41, ...epoch2, ...staged, ...epoch3, ...rattleArena, ...verifiedWasm].sort());
  for (const id of [...rattleArena, ...verifiedWasm]) {
    const t = JSON.parse(read(`ratchet/targets/${id}/target.json`));
    assert.equal(t.id, id);
    assert.ok(contractAccepts({id, metric: t.metric, direction: t.direction, baseline_value: t.baseline_value,
      min_step_delta: t.min_step_delta, hard_bound: t.hard_bound, checker: t.checker, reference_hash: 'a'.repeat(64)}), id);
  }
  const epoch3Pins = {
    'ZKNoxHQ/ETHFALCON': '5d60fa17f98fc1ca5f1791d9145c5d81a18b6152',
    'ZKNoxHQ/ETHDILITHIUM': 'f9f4fe1d84e68304b425e054c273c276fe44ba11',
    'leanEthereum/leanPCS': '38432076ad4b8154f427f4e0eb851e8f799d8dc3',
    'leanEthereum/leanVM': 'b813e6792f81be77b6b6bef8baae539a0426fe48',
    'glaux-eth/pq-stark-prover': '6c03b1df0789f31151723ff8309159eeb2ab0f08',
    'nconsigny/evm-pq-verifiers': '1329b29e7bb8516b7821fa4ab6043696b4d321e76a5bb60c354fb9800a017fff',
  };
  for (const id of epoch3) {
    const folder = path.join(targets, id), target = JSON.parse(read(`ratchet/targets/${id}/target.json`));
    checkPinnedTarget(folder, id);
    assert.deepEqual(fs.readdirSync(folder).sort(), ['Reference.sol', 'reference.hex', 'target.json'], id);
    assert.equal(target.require_source, true, id);
    assert.equal(target.upstream.enforce_spdx, true, id);
    assert.equal(target.upstream.license, 'MIT', id);
    assert.equal(target.upstream.commit, epoch3Pins[target.upstream.repository], id);
    const code = Buffer.from(read(`ratchet/targets/${id}/${target.reference.file}`).trim(), 'hex');
    assert.ok(Number.isSafeInteger(target.max_codesize) && code.length <= target.max_codesize && target.max_codesize <= 24576, id);
    const refSol = read(`ratchet/targets/${id}/Reference.sol`);
    assert.match(refSol, /^\/\/ SPDX-License-Identifier: MIT$/m, id);
    assert.match(refSol, new RegExp(`Upstream: ${target.upstream.repository}@${target.upstream.commit}`), id);
    assert.match(target.reference.compiler, /^solc 0\.8\.37\+commit\.f401782d --evm-version prague --optimize --optimize-runs (?:200|10000) --metadata-hash none --no-cbor-metadata$/);
    const fixtures = path.join(root, 'tests/fixtures/ratchet/epoch3', id);
    assert.ok(fs.existsSync(path.join(fixtures, 'artifact.json')), `${id} needs an improving source fixture`);
    assert.ok(attackCount(fixtures) >= 3, `${id} needs adversarial fixtures`);
  }
  for (const id of epoch2) {
    const folder = path.join(targets, id), target = JSON.parse(read(`ratchet/targets/${id}/target.json`));
    checkPinnedTarget(folder, id);
    assert.deepEqual(fs.readdirSync(folder).sort(), ['Reference.sol', 'reference.hex', 'target.json'], id);
    assert.equal(target.require_source, true, id);
    assert.match(target.upstream.commit, /^[0-9a-f]{40}$/);
    assert.equal(target.upstream.repository, 'ZKNoxHQ/ETHDILITHIUM');
    assert.equal(target.upstream.license, 'MIT');
    assert.match(read(`ratchet/targets/${id}/Reference.sol`), new RegExp(`Upstream: ZKNoxHQ/ETHDILITHIUM@${target.upstream.commit}`));
    assert.match(target.reference.compiler, /^solc 0\.8\.37\+commit\.f401782d .*--via-ir --optimize --optimize-runs 1000000/);
    const fixtures = path.join(root, 'tests/fixtures/ratchet/epoch2', id);
    assert.ok(fs.existsSync(path.join(fixtures, 'artifact.json')), `${id} needs an improving source fixture`);
    assert.ok(attackCount(fixtures) >= 2, `${id} needs adversarial fixtures`);
  }
  for (const id of launch) assert.equal(Object.hasOwn(JSON.parse(read(`ratchet/targets/${id}/target.json`)), 'max_codesize'), false, id);
  for (const id of wave41) assert.equal(JSON.parse(read(`ratchet/targets/${id}/target.json`)).max_codesize, 2048, id);
  for (const id of [...launch, ...wave41]) {
    checkPinnedTarget(path.join(targets, id), id);
    const fixtures = path.join(root, 'tests/fixtures/ratchet/launch', id);
    assert.ok(fs.existsSync(path.join(fixtures, 'mild.hex')), `${id} needs an improving candidate fixture`);
    assert.ok(attackCount(fixtures) >= 3, `${id} needs adversarial fixtures`);
  }
});

// Epoch 2 staged target: an upstream-pinned standalone Keccak-f[1600] helper proved by cut-point induction.
test('keccak-f1600-24r-evm pins its upstream reference bytecode, cuts and Python3 generator source', () => {
  const id = 'keccak-f1600-24r-evm', folder = path.join(targets, id), target = JSON.parse(read(`ratchet/targets/${id}/target.json`));
  assert.equal(target.id, id);
  assert.equal(target.checker, 'evm-staged-keccak-v1');
  assert.equal(target.metric, 'exec_gas');
  assert.deepEqual(fs.readdirSync(folder).sort(), ['Reference.py', 'reference.hex', 'reference_cuts.json', 'target.json']);
  const code = Buffer.from(fs.readFileSync(path.join(folder, target.reference.file), 'utf8').trim().replace(/^0x/, ''), 'hex');
  assert.equal(crypto.createHash('sha256').update(code).digest('hex'), target.reference.sha256);
  assert.ok(code.length >= 1 && code.length <= 24576);
  const cutsRaw = fs.readFileSync(path.join(folder, target.reference.cuts));
  assert.equal(crypto.createHash('sha256').update(cutsRaw).digest('hex'), target.reference.cuts_sha256);
  const cuts = JSON.parse(cutsRaw);
  assert.ok(cuts.length >= 2 && cuts.length <= 25);
  assert.equal(cuts.slice(0, -1).reduce((n, c) => n + c.rounds, 0), 24);
  assert.equal(Object.hasOwn(cuts.at(-1), 'rounds'), false);
  assert.deepEqual(target.reference.compiler, {language: 'Python3'});
  assert.equal(target.require_source, true);
  assert.deepEqual(target.upstream, {repository: 'ZKNoxHQ/ETHFALCON', commit: '012e08074e8c1a2b79b046ac8eac740122ec3a73', path: 'test/f1600_zknox.hex',
    function: target.upstream.function, license: 'MIT'});
  assert.deepEqual([target.baseline_value, target.min_step_delta, target.hard_bound], [40948, 410, 12000]);
  assert.ok(contractAccepts({id, metric: target.metric, direction: target.direction, baseline_value: target.baseline_value,
    min_step_delta: target.min_step_delta, hard_bound: target.hard_bound, checker: target.checker, reference_hash: 'a'.repeat(64)}));
});

test('demoted micro-targets stay pinned as checker test fixtures, not enrolled targets', () => {
  for (const id of ['koalabear-ext5-mul-evm', 'pq-tweakable-hash-chain-evm']) {
    const folder = path.join(root, 'tests/fixtures/ratchet', id);
    checkPinnedTarget(folder, id);
    assert.ok(!fs.existsSync(path.join(targets, id)), `${id} is no longer enrolled`);
    for (const file of ['Candidate.yul', 'candidate.hex']) assert.ok(fs.existsSync(path.join(folder, file)), file);
    assert.ok(attackCount(folder) >= 3, `${id} needs adversarial fixtures`);
  }
});

test('keccak24 pin matches the contract ratchet rules and the canonical 38,400 AND baseline', () => {
  const pin = JSON.parse(read('ratchet/targets/keccak24/keccak24.json'));
  assert.equal(pin.baseline_value, 24 * 1600);
  assert.match(pin.baseline_netlist_sha256, /^[a-f0-9]{64}$/);
  const {id, metric, direction, baseline_value, min_step_delta, hard_bound, checker, reference_hash} = pin;
  assert.ok(contractAccepts({id, metric, direction, baseline_value, min_step_delta, hard_bound, checker, reference_hash}));
});

test('ratchet image pins match the checker tool pins exactly', () => {
  const docker = read('github/RatchetV1.Dockerfile');
  assert.match(docker, /^FROM ubuntu@sha256:9c7f200c07e3d4a03e7249d2c16bf66a51120fb876aa2242cf31451412543289$/m);
  assert.match(docker, /^USER 65534:65534$/m);
  assert.match(docker, /foundry_v1\.7\.1_linux_amd64\.tar\.gz/);
  assert.match(docker, /cf7e688ed0c4c48adffca788b496076e31060b67ac5afe1e43dbb5499c20c88b {2}\/tmp\/foundry\.tar\.gz' \| sha256sum --check/);
  assert.match(docker, /--require-hashes/);
  // Epoch 2 require_source targets: exact solc static binary, hash-checked, at the path evm_miter.solc_path() uses.
  assert.match(docker, /solc-linux-amd64-v0\.8\.37\+commit\.f401782d/);
  assert.match(docker, /5de843c2c93563cc66425c99a4fb13fdbf32b4c4ae07469480faaf126e14404a {2}\/opt\/foundry\/bin\/solc' \| sha256sum --check/);
  assert.match(docker, /chmod 0755 \/opt\/foundry\/bin\/solc/);
  assert.match(docker, /\/opt\/foundry\/bin\/solc --version \| grep -q '0\.8\.37\+commit\.f401782d'/);
  assert.match(docker, /RATCHET_SOLC=\/opt\/foundry\/bin\/solc/);
  assert.match(read('ratchet/evm_miter.py'), /SOLC_PIN = '0\.8\.37\+commit\.f401782d'/);
  for (const pinned of ['z3-solver==5.5.0.0 --hash=sha256:', 'python-sat==1.9.dev25 --hash=sha256:', 'six==1.17.0 --hash=sha256:']) {
    assert.ok(docker.includes(pinned), pinned);
  }
  const keccak = read('ratchet/keccak_miter.py');
  const evm = read('ratchet/evm_miter.py');
  assert.match(keccak, /TOOL_PINS = \{'python-sat': '1\.9\.dev25', 'cadical': '1\.9\.5', 'z3-solver': '5\.5\.0\.0'\}/);
  assert.match(evm, /'z3-solver': '5\.5\.0\.0', 'foundry': 'v1\.7\.1 /);
});

test('the verifier only claims production verification from the isolated container path', () => {
  const cli = read('scripts/verify_ratchet.py');
  for (const flag of ['--network=none', '--read-only', '--cap-drop=ALL', '--security-opt=no-new-privileges', '--user=65534:65534']) {
    assert.ok(cli.includes(`'${flag}'`), flag);
  }
  assert.match(cli, /production = not args\.local_dev/);
  assert.match(cli, /'verification': 'verified' if production else 'local-dev-unverified'/);
});
