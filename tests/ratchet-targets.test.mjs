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
  assert.deepEqual(fs.readdirSync(targets).filter(name => fs.existsSync(path.join(targets, name, 'target.json'))).sort(), [...launch, ...wave41].sort());
  for (const id of launch) assert.equal(Object.hasOwn(JSON.parse(read(`ratchet/targets/${id}/target.json`)), 'max_codesize'), false, id);
  for (const id of wave41) assert.equal(JSON.parse(read(`ratchet/targets/${id}/target.json`)).max_codesize, 2048, id);
  for (const id of [...launch, ...wave41]) {
    checkPinnedTarget(path.join(targets, id), id);
    const fixtures = path.join(root, 'tests/fixtures/ratchet/launch', id);
    assert.ok(fs.existsSync(path.join(fixtures, 'mild.hex')), `${id} needs an improving candidate fixture`);
    assert.ok(attackCount(fixtures) >= 3, `${id} needs adversarial fixtures`);
  }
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
