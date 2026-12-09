import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {
  LEAN_BRICK_TRACKS,
  V7_BRICK_LIMITS,
  parseLeanSockets,
  extractUpstreamSymbols,
  isSpecificUpstreamSymbol,
  buildBricksIndex,
  queryBricks,
  computeSnappedClosure,
} from '../src/bricks-index.mjs';
import {runBricksCommand, runSnapCommand} from '../scripts/open-agent.mjs';
import {bricksLibraryMarkup, bricksTeaserMarkup} from '../public/open/bricks-library.mjs';
import {publishInitiativePages} from '../scripts/initiative-pages.mjs';
import {siteLinks} from '../public/open/initiative-origin.mjs';
import {sha256} from '../src/open-research.mjs';

const json = value => JSON.stringify(value, null, 2) + '\n';

test('parseLeanSockets handles surface Lean theorems and kernel S-expressions', () => {
  const surface = 'theorem verify_ok (pk : EthLib.Cryptography.Xmss.PublicKey) (h : EthLib.Execution.FrameTx.Valid tx) : EthLib.Execution.Evm.Succeeds st ∧ OptimalOTS.Bound pk := by';
  const s1 = parseLeanSockets({
    surfaceStatement: surface,
    imports: ['EthLib.Cryptography.Xmss.Types', 'Mathlib.Tactic.NormNum'],
  });
  assert.deepEqual(s1.inputs, ['EthLib.Cryptography.Xmss.PublicKey', 'EthLib.Execution.FrameTx.Valid tx']);
  assert.deepEqual(s1.outputs, ['EthLib.Execution.Evm.Succeeds st', 'OptimalOTS.Bound pk']);
  assert.ok(s1.upstreamSymbols.includes('EthLib.Cryptography.Xmss.PublicKey'));
  assert.ok(s1.upstreamSymbols.includes('OptimalOTS.Bound'));

  const kernel = [
    'def SELF.Goal : (Sort 0) := (forall EthLib.Consensus.State (app (app And (app (app (app Eq.{0} Nat) Nat.zero) Nat.zero)) (app OptimalOTS.Ok #0)))',
    'theorem : SELF.Goal',
  ].join('\n');
  const s2 = parseLeanSockets({formalStatement: kernel});
  assert.ok(s2.inputs.some(x => x.includes('EthLib.Consensus.State')));
  assert.equal(s2.outputs.length, 2);
  assert.ok(s2.outputs[0].includes('='));
  assert.ok(s2.outputs[1].includes('OptimalOTS.Ok'));

  assert.equal(isSpecificUpstreamSymbol('Mathlib.Tactic.NormNum'), false);
  assert.equal(isSpecificUpstreamSymbol('EthLib.Base'), false);
  assert.equal(isSpecificUpstreamSymbol('EthLib.Execution.Evm'), true);
});

test('buildBricksIndex computes downstream credit, DAG closures, GitHub handles, and clean milestone matches', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bricks-build-'));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));

  const checkout = path.join(dir, 'pq-evm-blueprints');
  fs.mkdirSync(path.join(checkout, '.open-math'), {recursive: true});
  fs.mkdirSync(path.join(checkout, 'research/artifacts'), {recursive: true});

  const msHash = 'f'.repeat(64);
  const policy = {
    version: 7,
    milestones: [
      {
        id: 'ethlib-el-a1-protocol-verifier-secp256k1',
        title: 'Prove EL-A1 proveWithProtocolVerifier secp256k1 over EthLib.Execution.SystemContracts',
        statement_hash: msHash,
        bonus_points: 2000,
        reserve_bps: 4000,
      },
    ],
  };
  fs.writeFileSync(path.join(checkout, '.open-math/open-policy.json'), json(policy));
  fs.writeFileSync(
    path.join(checkout, 'README.md'),
    '### ethlib-el-a1-protocol-verifier-secp256k1\nRequires `EthLib.Execution.SystemContracts.proveWithProtocolVerifier` and `EthLib.Execution.Evm`.\n',
  );

  const b1Obj = {
    version: 2,
    imports: ['EthLib.Execution.SystemContracts', 'Mathlib.Tactic.NormNum'],
    source: 'namespace C\ntheorem baseStep (tx : EthLib.Execution.FrameTx) : EthLib.Execution.SystemContracts.proveWithProtocolVerifier tx = true := by decide\nend C\n',
    theorem: 'C.baseStep',
    dependencies: [],
  };
  const b1Bytes = Buffer.from(json(b1Obj));
  const b1Hash = sha256(b1Bytes);
  fs.writeFileSync(path.join(checkout, 'research/artifacts/b1.json'), b1Bytes);

  const b2Obj = {
    version: 2,
    imports: ['Mathlib.Tactic.NormNum'],
    source: 'namespace C\ntheorem arithHelper (x : Nat) : x + 0 = x := by simp\nend C\n',
    theorem: 'C.arithHelper',
    dependencies: [{id: 'pr-10-aaaaaaaaaaaa-bbbbbbbbbbbb', bundle_hash: b1Hash}],
  };
  const b2Bytes = Buffer.from(json(b2Obj));
  const b2Hash = sha256(b2Bytes);
  fs.writeFileSync(path.join(checkout, 'research/artifacts/b2.json'), b2Bytes);

  const b1Id = 'pr-10-aaaaaaaaaaaa-bbbbbbbbbbbb';
  const b2Id = 'pr-11-cccccccccccc-dddddddddddd';

  const index = buildBricksIndex({
    feeds: {
      'pq-evm-blueprints': {
        checkedAt: '2026-12-08T12:00:00.000Z',
        rows: [
          {
            id: b1Id,
            pr: '10',
            status: 'credited',
            evidenceKind: 'formal',
            title: 'Base protocol verifier step',
            githubAuthorId: '42',
            settledImpactPoints: '999', // paid OUT, must NOT be attributed as earned!
            dependencyIds: [],
            edges: [],
            evidence: {bundle_hash: b1Hash, statement_hash: '1'.repeat(64), evidence_kind: 'formal'},
          },
          {
            id: b2Id,
            pr: '11',
            status: 'credited',
            evidenceKind: 'formal',
            title: 'Arithmetic helper only using Mathlib.Tactic',
            githubAuthorId: '99',
            settledImpactPoints: '40',
            dependencyIds: [b1Id],
            edges: [{source: b2Id, target: b1Id, settledPoints: '40'}],
            evidence: {bundle_hash: b2Hash, statement_hash: '2'.repeat(64), evidence_kind: 'formal'},
          },
        ],
      },
    },
    trackCheckouts: {'pq-evm-blueprints': checkout},
    profileLabels: [
      {id: '42', login: 'alice-dev'},
      {githubAuthorId: '99', login: 'bob-dev'},
    ],
    baseline: {
      generatedAt: '2026-12-07T00:00:00.000Z',
      bricks: [
        {
          id: 'pr-1-eeeeeeeeeeee-ffffffffffff',
          track: 'keccak-proving',
          pr: 1,
          title: 'Keccak baseline brick preserved on RPC drop',
          author: 'carol',
          bundleHash: 'a'.repeat(64),
          statementHash: 'b'.repeat(64),
          theorem: 'C.keccakBase',
          imports: ['Mathlib.Tactic.NormNum'],
          sourceBytes: 1200,
          dependencies: [],
          impactPointsEarned: '25',
          sockets: {inputs: [], outputs: ['Prop'], upstreamSymbols: []},
        },
      ],
    },
  });

  const brick1 = index.bricks.find(b => b.id === b1Id);
  const brick2 = index.bricks.find(b => b.id === b2Id);
  const keccakPreserved = index.bricks.find(b => b.track === 'keccak-proving');

  assert.equal(brick1.author, 'alice-dev');
  assert.equal(brick2.author, 'bob-dev');
  assert.equal(brick1.impactPointsEarned, '40');
  assert.equal(brick2.impactPointsEarned, '0');
  assert.equal(brick1.usedByCount, 1);
  assert.equal(brick2.chainDepth, 1);
  assert.equal(brick2.closureCount, 2);
  assert.equal(brick2.closureBytes, b1Bytes.length > 0 ? brick1.sourceBytes + brick2.sourceBytes : brick2.sourceBytes);

  // Domain brick plugs into SystemContracts milestone; Mathlib.Tactic brick must NOT false-positive!
  assert.deepEqual(brick1.plugsIntoOpenMilestones.map(m => m.id), ['ethlib-el-a1-protocol-verifier-secp256k1']);
  assert.deepEqual(brick2.plugsIntoOpenMilestones, []);

  // Baseline preservation when feed is absent:
  assert.ok(keccakPreserved);
  assert.equal(keccakPreserved.author, 'carol');
  assert.equal(index.stats.totalDependencyCreditPoints, '65');
});

test('queryBricks, computeSnappedClosure, and pnp bricks / pnp snap CLI enforce Policy v7 limits', async t => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'bricks-cli-'));
  t.after(() => fs.rmSync(work, {recursive: true, force: true}));

  const fakeRoot = path.join(work, 'repo');
  fs.mkdirSync(path.join(fakeRoot, 'public/open'), {recursive: true});

  const depA = {
    id: 'pr-50-111111111111-222222222222',
    track: 'pq-evm-blueprints',
    pr: 50,
    url: 'https://github.com/MuncleUscles/pq-evm-blueprints/pull/50',
    author: 'alice',
    title: 'Protocol verifier precondition lemma',
    bundleHash: '1'.repeat(64),
    statementHash: '3'.repeat(64),
    theorem: 'Contribution.precond',
    call: `B_${'1'.repeat(64)}.Contribution.precond`,
    rootCall: `_root_.B_${'1'.repeat(64)}.Contribution.precond`,
    imports: ['EthLib.Execution.SystemContracts'],
    sourceBytes: 2048,
    closureCount: 1,
    closureBytes: 2048,
    chainDepth: 0,
    dependencies: [],
    usedByCount: 3,
    transitiveUsedByCount: 3,
    usedBy: [],
    impactPointsEarned: '120',
    surfaceStatement: 'theorem precond (tx : EthLib.Execution.FrameTx) : EthLib.Execution.SystemContracts.Valid tx := by',
    formalStatement: '',
    sockets: {inputs: ['EthLib.Execution.FrameTx'], outputs: ['EthLib.Execution.SystemContracts.Valid tx'], upstreamSymbols: ['EthLib.Execution.SystemContracts.Valid', 'EthLib.Execution.FrameTx']},
    plugsIntoOpenMilestones: [{id: 'ethlib-el-a1-protocol-verifier-secp256k1', title: 'EL-A1', bonusPoints: 2000, sharedSymbols: ['EthLib.Execution.SystemContracts.Valid']}],
  };
  const fakeIndex = {
    version: 1,
    generatedAt: '2026-12-08T12:00:00.000Z',
    limits: V7_BRICK_LIMITS,
    stats: {totalBricks: 1},
    openMilestones: [{id: 'ethlib-el-a1-protocol-verifier-secp256k1', track: 'pq-evm-blueprints', title: 'EL-A1', upstreamSymbols: ['EthLib.Execution.SystemContracts.Valid']}],
    bricks: [depA],
  };
  fs.writeFileSync(path.join(fakeRoot, 'public/open/bricks.json'), JSON.stringify(fakeIndex));

  const queryRes = await runBricksCommand({
    argv: ['--track', 'pq-evm-blueprints', '--milestone', 'ethlib-el-a1-protocol-verifier-secp256k1'],
    worktree: work,
    root: fakeRoot,
  });
  assert.equal(queryRes.source, 'bundled');
  assert.equal(queryRes.matches.length, 1);
  assert.equal(queryRes.matches[0].id, depA.id);
  assert.equal(queryRes.matches[0].budget.maxClosureKB, 1024);

  const subPath = 'research/submissions/my-proof.json';
  const artPath = 'research/artifacts/my-proof.json';
  fs.mkdirSync(path.join(work, 'research/submissions'), {recursive: true});
  fs.mkdirSync(path.join(work, 'research/artifacts'), {recursive: true});
  fs.writeFileSync(path.join(work, subPath), json({
    schema_version: 3,
    problem: 'pq-evm-blueprints',
    kind: 'lemma',
    evidence: {kind: 'formal', artifact_path: artPath, reproduce: 'pnp check research/submissions/my-proof.json --lean'},
    dependencies: [],
  }));
  fs.writeFileSync(path.join(work, artPath), json({
    version: 2,
    imports: ['EthLib.Execution.SystemContracts'],
    source: 'theorem result : True := trivial\n',
    theorem: 'result',
    dependencies: [],
  }));

  const snapRes = await runSnapCommand({
    argv: [depA.id, subPath, '--use', 'Applies Contribution.precond from pr-50 to validate the proof frame.', '--importance', 'Reusing pr-50 avoids duplicating the entire precondition proof.'],
    worktree: work,
    root: fakeRoot,
  });
  assert.equal(snapRes.snapped, depA.id);
  assert.equal(snapRes.artifactSynced, artPath);
  assert.equal(snapRes.transitiveClosure.directCount, 1);
  assert.equal(snapRes.transitiveClosure.importedBundles, 1);
  assert.ok(snapRes.leanHeader.includes(`_root_.B_${'1'.repeat(64)}.Contribution.precond`));

  const updatedSub = JSON.parse(fs.readFileSync(path.join(work, subPath), 'utf8'));
  const updatedArt = JSON.parse(fs.readFileSync(path.join(work, artPath), 'utf8'));
  assert.equal(updatedSub.dependencies[0].id, depA.id);
  assert.deepEqual(updatedArt.dependencies, [{id: depA.id, bundle_hash: '1'.repeat(64)}]);

  // Over-budget enforcement (`computeSnappedClosure`): > 8 direct, > 32 transitive, > 2 MiB.
  const chainMap = new Map();
  for (let i = 0; i < 34; i++) {
    chainMap.set(`b-${i}`, {
      id: `b-${i}`,
      sourceBytes: 1000,
      dependencies: i > 0 ? [`b-${i - 1}`] : [],
    });
  }
  assert.throws(() => computeSnappedClosure(chainMap, Array.from({length: 9}, (_, i) => `b-${i}`)), /cap of 8/);
  assert.throws(() => computeSnappedClosure(chainMap, ['b-33']), /max_imported cap of 32/);
  chainMap.set('huge', {id: 'huge', sourceBytes: 2097100, dependencies: []});
  assert.throws(() => computeSnappedClosure(chainMap, ['huge'], 200), /2 MiB/);

  // Real subprocess check of bin/pnp.mjs using bundled bricks.json.
  const cliOut = JSON.parse(execFileSync(process.execPath, ['bin/pnp.mjs', 'bricks', '--track', 'pq-evm-blueprints', '--limit', '2'], {
    encoding: 'utf8',
    env: {...process.env, NODE_TEST_CONTEXT: '1'},
  }));
  assert.equal(cliOut.track, 'pq-evm-blueprints');
  assert.equal(cliOut.matches.length, 2);
});

test('bricksTeaserMarkup, bricksLibraryMarkup, ethpq pages, siteLinks, pages.yml, and bundled bricks.json satisfy all invariants', () => {
  const bundled = JSON.parse(fs.readFileSync('public/open/bricks.json', 'utf8'));
  assert.equal(bundled.version, 1);
  for (const track of LEAN_BRICK_TRACKS) {
    assert.ok(bundled.bricks.some(b => b.track === track), `Missing ${track} in bundled bricks.json`);
  }
  assert.ok(bundled.stats.totalBricks >= 400);
  assert.ok(bundled.stats.totalDownstreamReuses > 0);
  assert.ok(BigInt(bundled.stats.totalDependencyCreditPoints) > 0n);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bricks-site-'));
  try {
    publishInitiativePages(dir, 'abc123');
    const home = fs.readFileSync(path.join(dir, 'ethpq/index.html'), 'utf8');
    assert.ok(home.includes('id="bricks-teaser"'));
    assert.ok(home.includes('<h2 id="bricks-teaser-heading">Composable proofs</h2>') && !/LEGO/.test(home));
    assert.ok(home.includes('class="lego-towers-svg"'));
    assert.ok(home.includes('class="lego-stud"'));
    assert.ok(home.includes('href="research/#bricks"'));
    assert.ok(home.includes('href="bricks.json"'));
    for (const label of ['Blueprints &amp; EthLib', 'Signatures', 'Keccak', 'Protocol Soundness']) {
      assert.ok(home.includes(label), `Missing homepage LEGO tower track: ${label}`);
    }
    assert.equal(/(href|src)="\/(?!\/)/.test(home), false);

    const research = fs.readFileSync(path.join(dir, 'ethpq/research/index.html'), 'utf8');
    assert.ok(research.includes('id="bricks"'));
    assert.ok(research.includes('<a href="#bricks">Composable proof library</a>'));
    // The library sits below the problems it serves, in the page and in the row of links under the title.
    assert.ok(research.includes('<a href="#directory">Problems</a><a href="#bricks">Composable proof library</a>'));
    assert.ok(research.indexOf('id="directory"') > 0 && research.indexOf('id="directory"') < research.indexOf('id="bricks-heading"') && research.indexOf('id="bricks-heading"') < research.indexOf('id="trust"'));
    assert.ok(research.includes('Composable proof library'));
    assert.ok(research.includes('data-bricks-explorer'));
    assert.ok(research.includes('class="lego-studs"'));
    assert.ok(research.includes('class="bricks-inspector"'));
    assert.ok(research.includes('pnp snap '));
    assert.ok(research.includes('href="../bricks.json"'));
    assert.equal(/(href|src)="\/(?!\/)/.test(research), false);
    assert.equal(research.split('class="eyebrow"').length - 1, 0);
    for (const [, heading] of research.matchAll(/<h2[^>]*>([^<]+)<\/h2>/g)) assert.ok(!heading.includes(','), heading);
    assert.doesNotMatch(research, /Wave|Season/);
    assert.doesNotMatch(research, /royalt|payout|management fee|co-sponsor|used by|adopted|partner/i);
  } finally {
    fs.rmSync(dir, {recursive: true, force: true});
  }

  // Live build attaches the client explorer bundle pointing at pnp.fun origin on ethpq.org/research/.
  const liveDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bricks-live-'));
  try {
    publishInitiativePages(liveDir, 'abc123', undefined, true);
    const liveResearch = fs.readFileSync(path.join(liveDir, 'ethpq/research/index.html'), 'utf8');
    assert.ok(liveResearch.includes('src="https://pnp.fun/bricks-explorer.js?v=abc123"'));
  } finally {
    fs.rmSync(liveDir, {recursive: true, force: true});
  }

  // Hostile XSS and disallowed wording in brick metadata are escaped and sanitized in both views.
  const hostileIndex = {
    version: 1,
    limits: {maxImported: 32, maxClosureBytes: 2097152},
    stats: {totalBricks: 2, composedBricks: 1, maxChainHops: 1, totalDownstreamReuses: 1, totalDependencyCreditPoints: '40'},
    bricks: [
      {
        id: 'pr-1-base',
        track: 'pq-evm-blueprints',
        pr: 1,
        url: 'https://github.com/MuncleUscles/pq-evm-blueprints/pull/1',
        author: '<img src=x>',
        title: 'Base lemma Wave 3 <script>alert(1)</script>',
        theorem: 'Base.thm',
        call: 'B_1.Base.thm',
        rootCall: '_root_.B_1.Base.thm',
        sourceBytes: 1000,
        closureCount: 1,
        closureBytes: 1000,
        chainDepth: 0,
        dependencies: [],
        usedByCount: 1,
        transitiveUsedByCount: 1,
        usedBy: ['pr-2-top'],
        impactPointsEarned: '40',
        surfaceStatement: 'theorem Base.thm : True := by -- Wave 3 royalty\n  trivial',
      },
      {
        id: 'pr-2-top',
        track: 'pq-evm-blueprints',
        pr: 2,
        url: 'https://github.com/MuncleUscles/pq-evm-blueprints/pull/2',
        author: 'alice',
        title: 'Top theorem used by royalty partner Season 1 <script>evil()</script>',
        theorem: 'Top.thm',
        call: 'B_2.Top.thm',
        rootCall: '_root_.B_2.Top.thm',
        sourceBytes: 1200,
        closureCount: 2,
        closureBytes: 2200,
        chainDepth: 1,
        dependencies: ['pr-1-base'],
        usedByCount: 0,
        transitiveUsedByCount: 0,
        usedBy: [],
        impactPointsEarned: '0',
        surfaceStatement: 'theorem Top.thm : True := trivial',
      },
    ],
  };
  for (const markup of [bricksTeaserMarkup(hostileIndex), bricksLibraryMarkup(hostileIndex)]) {
    assert.ok(!markup.includes('<script>'));
    assert.ok(!markup.includes('<img '));
    assert.doesNotMatch(markup, /Wave|Season|royalt|used by|partner/i);
  }

  // siteLinks rewrites /ethereum-pq/bricks.json cleanly at root and research depth without touching progress.json.
  assert.equal(
    siteLinks('<a href="/ethereum-pq/bricks.json">b</a><a href="/ethereum-pq/progress.json">p</a>', 'https://pnp.fun', '../'),
    '<a href="../bricks.json">b</a><a href="https://pnp.fun/ethereum-pq/progress.json">p</a>',
  );

  // pages.yml fetches track research/evidence branches and copies bricks.json to ethpq.org root.
  const pagesYml = fs.readFileSync('.github/workflows/pages.yml', 'utf8');
  assert.ok(pagesYml.includes('origin research:refs/remotes/origin/research'));
  assert.ok(pagesYml.includes('../site/ethpq/bricks.json'));

  // Empty index renders nothing gracefully.
  assert.equal(bricksTeaserMarkup(null), '');
  assert.equal(bricksTeaserMarkup({bricks: []}), '');
  assert.equal(bricksLibraryMarkup(null), '');
  assert.equal(bricksLibraryMarkup({bricks: []}), '');
});
