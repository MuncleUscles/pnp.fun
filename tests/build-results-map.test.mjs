import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import bundledMap from '../public/open/results-map.json' with {type:'json'};
import bundledTargets from '../public/open/result-targets.json' with {type:'json'};
import bundledGoals from '../public/open/research-goals.json' with {type:'json'};
import {changedNodes, resultsMapMarkup} from '../public/open/results-map.mjs';
import {buildResultsMap, inferTargetIndex, loadBundledResultsMap, validateResultsMap} from '../scripts/build-results-map.mjs';
import {publishInitiativePages} from '../scripts/initiative-pages.mjs';

function assertMapInvariants(map, resultTargets) {
  validateResultsMap(map, resultTargets);
  const {counts, nodes, edges, targets, layouts} = map;
  assert.equal(nodes.length, counts.results);
  assert.equal(counts.lean + counts.note + counts.bytecode, counts.results);
  for (const form of ['lean', 'note', 'bytecode']) {
    assert.equal(nodes.filter(n => n.form === form).length, counts[form], form);
  }
  assert.equal(edges.length, counts.links);
  assert.ok(edges.every(([a, b]) => Number.isInteger(a) && Number.isInteger(b) && a !== b && a >= 0 && b >= 0 && a < nodes.length && b < nodes.length));
  assert.equal(nodes.filter(n => n.target === -1).length, counts.untargeted);
  assert.equal(targets.reduce((sum, t) => sum + t.results, 0) + counts.untargeted, counts.results);
  targets.forEach((t, idx) => {
    const matching = nodes.filter(n => n.target === idx);
    assert.equal(matching.length, t.results, t.name);
    assert.equal(matching.filter(n => n.form === 'lean').length, t.lean, t.name);
    assert.equal(new Set(matching.map(n => n.by)).size, t.contributors, t.name);
  });
  assert.equal(new Set(nodes.map(n => n.by)).size, counts.contributors);
  for (const layout of [layouts.wide, layouts.tall]) {
    assert.equal(layout.xy.length, nodes.length);
    assert.ok(layout.xy.every(([x, y]) => x >= 0 && y >= 0 && x <= layout.w && y <= layout.h));
    assert.deepEqual(layout.labels.map(l => l.name).sort(), [...targets.map(t => t.name), 'No named target'].sort());
  }
  const names = new Set(targets.map(t => t.name));
  for (const [track, prs] of Object.entries(resultTargets.tracks)) {
    for (const [pr, name] of Object.entries(prs)) {
      assert.ok(names.has(name) && /^\d+$/.test(pr), `${track}#${pr}`);
    }
  }
}

test('empty feeds and no missing ported PRs return the baseline intact', () => {
  const {resultsMap, resultTargets} = buildResultsMap({
    feeds: {},
    goals: null,
    baseline: bundledMap,
    resultTargetsBaseline: bundledTargets,
  });
  assert.strictEqual(resultsMap, bundledMap);
  assert.strictEqual(resultTargets, bundledTargets);
  assert.equal(resultsMap.nodes.length, bundledMap.nodes.length);
  assert.equal(resultsMap.generated, bundledMap.generated);
  assert.equal(resultsMap.last, bundledMap.last);
  assert.deepEqual(resultsMap.counts, bundledMap.counts);
  assertMapInvariants(resultsMap, resultTargets);
});

test('hydrates missing Wave 2 ported PRs from research-goals.json so changedNodes never drifts', () => {
  const wave2Goals = {
    ...bundledGoals,
    ported: [
      ...(bundledGoals.ported ?? []),
      {
        track: 'pq-evm-blueprints',
        pr: 3918,
        by: 'JspIIV',
        short: 'RLP framing rejects overlong length prefix in EthLib decoder.',
        upstream: 'https://github.com/ethereum/EthLib/pull/6812',
        changed: 'https://github.com/ethereum/EthLib/commit/1111111111111111111111111111111111111111',
      },
      {
        track: 'pq-evm-blueprints',
        pr: 3993,
        by: 'luclu',
        short: 'SyncCommittee error envelope characterization in EthLib.',
        upstream: 'https://github.com/ethereum/EthLib/pull/6819',
        changed: 'https://github.com/ethereum/EthLib/commit/2222222222222222222222222222222222222222',
      },
    ],
  };

  const {resultsMap, resultTargets} = buildResultsMap({
    feeds: {},
    goals: wave2Goals,
    generatedAt: '2026-12-19T12:00:00Z',
  });

  assertMapInvariants(resultsMap, resultTargets);

  // Baseline nodes and their exact coordinates remain untouched at 0..baseline.nodes.length-1.
  for (let i = 0; i < bundledMap.nodes.length; i++) {
    assert.equal(resultsMap.nodes[i].track, bundledMap.nodes[i].track);
    assert.equal(resultsMap.nodes[i].pr, bundledMap.nodes[i].pr);
    assert.deepEqual(resultsMap.layouts.wide.xy[i], bundledMap.layouts.wide.xy[i]);
    assert.deepEqual(resultsMap.layouts.tall.xy[i], bundledMap.layouts.tall.xy[i]);
  }

  // All required Wave 2 PRs are present and tagged as EthLib.
  for (const pr of [3720, 3838, 3908, 3910, 3918, 3993]) {
    const node = resultsMap.nodes.find(n => n.track === 'pq-evm-blueprints' && n.pr === pr);
    assert.ok(node, `expected pq-evm-blueprints#${pr} to be hydrated`);
    assert.equal(resultsMap.targets[node.target]?.name, 'EthLib', `expected EthLib target for #${pr}`);
    assert.equal(resultTargets.tracks['pq-evm-blueprints'][String(pr)], 'EthLib');
  }

  // changedNodes matches 100% of changedUpstreamResults (deduped by track#pr).
  const isSettled = g => g.state === 'proved' || g.state === 'refuted';
  const changedUpstreamResults = wave2Goals.tracks
    .flatMap(t => t.goals.filter(g => isSettled(g) && g.changed).map(g => ({track: t.id, pr: g.pr, href: g.changed})))
    .concat(wave2Goals.ported.map(item => ({track: item.track, pr: item.pr, href: item.changed})));
  const uniqueChangedKeys = new Set(changedUpstreamResults.map(e => `${e.track}#${e.pr}`));
  assert.equal(changedNodes(resultsMap, changedUpstreamResults).length, uniqueChangedKeys.size);
  assert.equal(resultsMap.generated, '2026-12-19');
  assert.equal(resultsMap.last, '2026-12-19T12:00Z');
});

test('ingests new credited feed rows, deduplicates baseline PRs, adds dependency edges, and is deterministic', () => {
  const existingPr = bundledMap.nodes[0]; // post-quantum-signatures#61
  const depBaselineNode = bundledMap.nodes.find(n => n.track === 'keccak-proving' && n.pr === 34);
  assert.ok(depBaselineNode);
  const depBaselineIdx = bundledMap.nodes.indexOf(depBaselineNode);

  const inputs = {
    feeds: {
      'post-quantum-signatures': {
        rows: [
          // Duplicate of existing baseline node: must not be duplicated.
          {status: 'credited', pr: existingPr.pr, title: 'Duplicate', at: '2026-12-15T01:00:00Z', githubAuthorId: '100'},
          // Uncredited row: must be ignored.
          {status: 'rejected', pr: 99991, title: 'Rejected SPHINCS', at: '2026-12-15T02:00:00Z', githubAuthorId: '100'},
          // New credited research note.
          {status: 'credited', id: 'pr-9001-abc', pr: 9001, title: 'Diagnostic FORS+C bound note', evidenceKind: 'research-note', at: '2026-12-15T03:00:00Z', githubAuthorId: '101'},
        ],
      },
      'keccak-proving': {
        rows: [
          {
            status: 'credited',
            id: 'pr-9002-def',
            pr: 9002,
            title: 'Keccak-256 24-round chi layer bound',
            evidenceKind: 'formal',
            at: '2026-12-16T04:15:00Z',
            githubAuthorId: '102',
            dependencyIds: ['pr-34-baseline-dep'],
          },
        ],
      },
      'pq-ratchets': {
        rows: [
          {
            status: 'credited',
            id: 'pr-9003-ghi',
            pr: 9003,
            title: 'ETHFALCON nttfw512 gas record',
            evidenceKind: 'ratchet',
            at: '2026-12-16T05:30:00Z',
            githubAuthorId: '103',
          },
        ],
      },
    },
    profileLabels: [
      {id: '101', login: 'alice-pq'},
      {id: '102', login: 'bob-keccak'},
      {id: '103', login: 'carol-ratchet'},
    ],
    goals: null,
  };

  const first = buildResultsMap(inputs);
  const second = buildResultsMap(inputs);
  assert.deepEqual(first, second);
  assertMapInvariants(first.resultsMap, first.resultTargets);

  assert.equal(first.resultsMap.nodes.length, bundledMap.nodes.length + 3);
  assert.equal(first.resultsMap.counts.note, bundledMap.counts.note + 1);
  assert.equal(first.resultsMap.counts.lean, bundledMap.counts.lean + 1);
  assert.equal(first.resultsMap.counts.bytecode, bundledMap.counts.bytecode + 1);
  assert.equal(first.resultsMap.generated, '2026-12-16');
  assert.equal(first.resultsMap.last, '2026-12-16T05:30Z');

  // Verify dependency edge [newNodeIdx, depBaselineIdx] and incremented `used` count on baseline dep.
  const keccakNewIdx = first.resultsMap.nodes.findIndex(n => n.track === 'keccak-proving' && n.pr === 9002);
  assert.ok(keccakNewIdx >= bundledMap.nodes.length);
  assert.ok(first.resultsMap.edges.some(([a, b]) => a === keccakNewIdx && b === depBaselineIdx));
  assert.equal(first.resultsMap.nodes[depBaselineIdx].used, depBaselineNode.used + 1);

  // Verify target inference for each new node.
  const sphincsNode = first.resultsMap.nodes.find(n => n.track === 'post-quantum-signatures' && n.pr === 9001);
  const falconNode = first.resultsMap.nodes.find(n => n.track === 'pq-ratchets' && n.pr === 9003);
  assert.equal(first.resultsMap.targets[sphincsNode.target].name, 'SPHINCS- study');
  assert.equal(first.resultsMap.targets[falconNode.target].name, 'ML-DSA · Falcon');
  assert.equal(first.resultsMap.targets[first.resultsMap.nodes[keccakNewIdx].target].name, 'Keccak-256');
});

test('reads credited entries from track origin/evidence:index.json and skips missing checkouts', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pnp-results-ev-'));
  try {
    const repoDir = path.join(tmp, 'verified-ethereum');
    fs.mkdirSync(repoDir, {recursive: true});
    execFileSync('git', ['init', '-b', 'evidence'], {cwd: repoDir, stdio: 'pipe'});
    execFileSync('git', ['config', 'user.email', 'test@example.com'], {cwd: repoDir, stdio: 'pipe'});
    execFileSync('git', ['config', 'user.name', 'Test'], {cwd: repoDir, stdio: 'pipe'});
    fs.writeFileSync(path.join(repoDir, 'index.json'), JSON.stringify({
      entries: [
        {
          id: 'pr-7777-ev',
          pr: 7777,
          status: 'credited',
          evidenceKind: 'formal',
          title: 'leanVM 160-bit one-prover recursion soundness',
          githubAuthorId: '4242',
          updatedAt: '2026-12-17T08:00:00Z',
          dependencies: [],
        },
      ],
    }));
    execFileSync('git', ['add', 'index.json'], {cwd: repoDir, stdio: 'pipe'});
    execFileSync('git', ['commit', '-m', 'evidence index'], {cwd: repoDir, stdio: 'pipe'});

    const {resultsMap, resultTargets} = buildResultsMap({
      feeds: {},
      trackConfigs: tmp,
      profileLabels: [{id: '4242', login: 'leanvm-prover'}],
      goals: null,
    });
    assertMapInvariants(resultsMap, resultTargets);
    const node = resultsMap.nodes.find(n => n.track === 'verified-ethereum' && n.pr === 7777);
    assert.ok(node);
    assert.equal(node.by, 'leanvm-prover');
    assert.equal(resultsMap.targets[node.target].name, 'leanVM');
    assert.equal(resultsMap.generated, '2026-12-17');
  } finally {
    fs.rmSync(tmp, {recursive: true, force: true});
  }
});

test('publishInitiativePages renders live resultsMap and tips without mutating bundled JSON', () => {
  const beforeDisk = fs.readFileSync(new URL('../public/open/results-map.json', import.meta.url), 'utf8');
  const {resultsMap, resultTargets} = buildResultsMap({
    feeds: {},
    goals: bundledGoals,
    generatedAt: '2026-12-19T10:00:00Z',
  });
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'pnp-live-map-'));
  try {
    publishInitiativePages(out, 'deadbeef', undefined, true, undefined, undefined, {
      redirected: false,
      resultsMap,
      resultTargets,
      goals: bundledGoals,
    });
    const home = fs.readFileSync(path.join(out, 'ethpq/index.html'), 'utf8');
    assert.ok(home.includes(`${resultsMap.counts.results.toLocaleString('en-US')} merged results as of 19 Dec 2026`));
    const tips = JSON.parse(fs.readFileSync(path.join(out, 'ethereum-pq/results-map.json'), 'utf8'));
    assert.equal(tips.nodes.length, resultsMap.counts.results);
    assert.equal(tips.generated, '2026-12-19');
    const isSettled = g => g.state === 'proved' || g.state === 'refuted';
    const changed = bundledGoals.tracks
      .flatMap(t => t.goals.filter(g => isSettled(g) && g.changed).map(g => ({track: t.id, pr: g.pr, href: g.changed})))
      .concat((bundledGoals.ported ?? []).map(item => ({track: item.track, pr: item.pr, href: item.changed})));
    const uniqueChanged = new Set(changed.map(e => `${e.track}#${e.pr}`));
    assert.equal(tips.changed.length, uniqueChanged.size);
    assert.ok(resultsMapMarkup(resultsMap, {changed}).includes(`Changed upstream</b> ${uniqueChanged.size}`));
  } finally {
    fs.rmSync(out, {recursive: true, force: true});
  }
  const afterDisk = fs.readFileSync(new URL('../public/open/results-map.json', import.meta.url), 'utf8');
  assert.equal(afterDisk, beforeDisk);
});

test('inferTargetIndex maps all 10 targets deterministically', () => {
  const {targets} = bundledMap;
  const tag = opts => {
    const idx = inferTargetIndex(targets, opts);
    return idx >= 0 ? targets[idx].name : null;
  };
  assert.equal(tag({title: 'x', changed: 'https://github.com/ethereum/EthLib/commit/abc'}), 'EthLib');
  assert.equal(tag({title: 'x', changed: 'https://github.com/leanEthereum/leanVM/commit/abc'}), 'leanVM');
  assert.equal(tag({title: 'EIP-8288 mempool aggregation'}), 'EIP-8288');
  assert.equal(tag({title: 'EIP-8479 PeerDAS blob matrix'}), 'EIP-8479');
  assert.equal(tag({title: 'EIP-8504 proof frame'}), 'EIP-8504');
  assert.equal(tag({title: 'EIP-8141 frame tx validation'}), 'EIP-8141 · 8298');
  assert.equal(tag({title: 'PORS+FP floor for SPHINCS-'}), 'SPHINCS- study');
  assert.equal(tag({title: 'Keccak-f[1600] 24-round bound'}), 'Keccak-256');
  assert.equal(tag({title: 'ETHDILITHIUM bitunpack gas cut'}), 'ML-DSA · Falcon');
  assert.equal(tag({title: 'leanXMSS top-bottom signer'}), 'XMSS · leanSig');
  assert.equal(tag({title: 'EVM consensus gossip rule', track: 'pq-evm-blueprints'}), 'EthLib');
  assert.equal(tag({title: 'Abstract algebra lemma', track: 'pq-theory'}), null);
});
