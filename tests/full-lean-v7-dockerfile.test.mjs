import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const dockerfile = fs.readFileSync('github/FullLeanV7.Dockerfile', 'utf8');
const UBUNTU = 'ubuntu@sha256:9c7f200c07e3d4a03e7249d2c16bf66a51120fb876aa2242cf31451412543289';
const CON_LECHE = 'e93680820f518c341ef632aa456bd66fe421c8fc';
const CON_RON = 'a2c1972733ddc4cd44365a83c7c2b2995e9c4a69';
const stages = dockerfile.split(/^FROM /m).slice(1).map(s => 'FROM ' + s);
const [checkers, runtime] = stages;

test('v7 image is a two-stage build on the pinned Ubuntu digest', () => {
  assert.equal(stages.length, 2);
  assert.match(checkers, new RegExp(`^FROM ${UBUNTU} AS checkers\\n`));
  assert.match(runtime, new RegExp(`^FROM ${UBUNTU}\\n`));
});

test('every downloaded tarball is sha256-checked', () => {
  const lean = "echo '2b7ab1ed8b92d2e6abfaf41344823b510064dbc9c0260cac73eb496ab2dea6eb  /tmp/lean.tar.zst' | sha256sum --check";
  const rust = "echo '6b448b3669e0c74f7f4b87da7da4868a552fcbba1f955032d8925ad2fffb3798  /tmp/rust.tar.xz' | sha256sum --check";
  assert.ok(checkers.includes(lean) && runtime.includes(lean));
  assert.ok(checkers.includes('https://static.rust-lang.org/dist/rust-1.86.0-x86_64-unknown-linux-gnu.tar.xz'));
  assert.ok(checkers.includes(rust));
  for (const stage of stages)
    assert.equal(stage.match(/curl --fail/g).length, stage.match(/sha256sum --check/g).length);
});

test('con-leche and con-ron are built from verified upstream commits', () => {
  for (const [repo, sha] of [['con-leche', CON_LECHE], ['con-ron', CON_RON]]) {
    assert.ok(checkers.includes(`https://github.com/leanprover/${repo}.git`), repo);
    assert.ok(checkers.includes(`git fetch --depth=1 origin ${sha}`), repo);
    assert.ok(checkers.includes(`test "$(git rev-parse HEAD)" = ${sha}`), repo);
  }
  assert.ok(checkers.includes('lake build con-leche'));
  assert.ok(checkers.includes('cargo build --locked --release -p con-ron --bin con-ron'));
});

test('runtime stage copies only the two kernels and carries no Rust toolchain', () => {
  const copies = runtime.match(/^COPY .*$/gm);
  assert.deepEqual(copies, ['COPY --from=checkers --chmod=0755 /out/con-leche /out/con-ron /opt/lean/bin/']);
  assert.doesNotMatch(runtime, /rustc|cargo|rust-lang|gcc/);
  assert.ok(runtime.includes('test -x /opt/lean/bin/con-leche && /opt/lean/bin/con-leche --help >/dev/null'));
  assert.ok(runtime.includes('test -x /opt/lean/bin/con-ron && /opt/lean/bin/con-ron --help >/dev/null'));
  assert.match(runtime, /USER 65534:65534\n$/);
});

test('runtime stage builds the EthLib Proofs library and fails closed on missing proof oleans', () => {
  // pnp.fun#134: building only lean_lib EthLib left EthLib.Execution.Proofs.* without .olean files.
  const build = runtime.match(/lake build \\\n((?:\s+[\w.]+ \\\n)+)/);
  assert.ok(build, 'lake build target list');
  const targets = build[1].split('\\').map(s => s.trim()).filter(Boolean);
  for (const target of ['EthLib', 'Proofs', 'VCVio', 'QuantumFoundations', 'PolyFun'])
    assert.ok(targets.includes(target), target);
  for (const module of ['Execution/Proofs/Evm/Call/Parent', 'Cryptography/Proofs/Sphincs/Correctness',
                        'Cryptography/Proofs/Xmss/Encoding', 'Cryptography/Proofs/Xmss/CodeSize'])
    assert.ok(runtime.includes(module), module);
  assert.ok(runtime.includes('test -f ".lake/build/lib/lean/EthLib/$m.olean" || { echo "missing EthLib/$m.olean" >&2; exit 1; }'));
  assert.ok(runtime.indexOf('test -f ".lake/build/lib/lean/EthLib/$m.olean"') > runtime.indexOf('lake build'));
  assert.ok(runtime.indexOf('test -f ".lake/build/lib/lean/EthLib/$m.olean"') < runtime.indexOf('chmod -R a+rX /opt/full-lean'));
});
