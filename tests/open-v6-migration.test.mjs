import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {
  pythonCanonicalJson, migrationNormalize, migrationDigest, canonicalDigest, migrationSeed, migrationLink,
  buildMigrationPages, verifyMigrationBundle, capturePagedPredecessor, importPages, compareCodePoints,
} from '../src/open-v6-migration.mjs';
import {writeCapture, readCapture, migrationStart} from '../scripts/prepare-open-v6-migration.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CONTRACT = path.join(root, 'contracts/research_v6.py');
const ADDRESS = '0xAbCdEf0123456789aBcDeF0123456789ABCDEF01';

// Binds to the contract: compiles only the named FunctionDef nodes from
// research_v6.py with json/hashlib, then builds pages as the direct test does.
const PY = String.raw`
import ast, hashlib, json, sys
source = open(sys.argv[1], encoding="utf-8").read()
names = {"canonical_digest", "migration_normalize", "migration_digest", "canonical_json", "migration_seed", "migration_link"}
nodes = [n for n in ast.parse(source).body if isinstance(n, ast.FunctionDef) and n.name in names]
assert {n.name for n in nodes} == names, "contract functions missing"
scope = {"json": json, "hashlib": hashlib}
exec(compile(ast.Module(body=nodes, type_ignores=[]), sys.argv[1], "exec"), scope)
PAGE_SIZE = int([n for n in ast.parse(source).body if isinstance(n, ast.Assign) and getattr(n.targets[0], "id", "") == "PAGE_SIZE"][0].value.value)
out = []
for case in json.loads(sys.stdin.buffer.read().decode("utf-8")):
    if case["kind"] == "chain":
        records, address = case["records"], case["address"]
        pages = []
        for start in range(0, len(records), PAGE_SIZE):
            items = [{"id": r["id"], "record_hash": scope["migration_digest"](r["record"]), "impact_hash": scope["migration_digest"](r["impact"])} for r in records[start:start + PAGE_SIZE]]
            pages.append(scope["canonical_json"]({"index": start // PAGE_SIZE, "items": items}))
        heads = [scope["migration_seed"](address, len(records))]
        for page in pages:
            heads.append(scope["migration_link"](heads[-1], page))
        out.append({"pages": pages, "heads": heads})
    else:
        try:
            value = case["value"]
            out.append({"canonical": scope["canonical_json"](scope["migration_normalize"](value)), "digest": scope["migration_digest"](value), "raw_digest": scope["canonical_digest"](value)})
        except UnicodeEncodeError:
            out.append({"error": "UnicodeEncodeError"})
sys.stdout.buffer.write(json.dumps(out, ensure_ascii=True).encode("ascii"))
`;
const python = spawnSync('python3', ['-c', 'import sys; assert sys.version_info >= (3, 8)'], {encoding: 'utf8'});
const havePython = python.status === 0;
function runPython(cases) {
  // Transport: pythonCanonicalJson keeps bigints exact; JSON ints become native Python ints.
  const result = spawnSync('python3', ['-I', '-c', PY, CONTRACT], {input: Buffer.from(transport(cases), 'utf8'), maxBuffer: 1 << 26});
  assert.equal(result.status, 0, result.stderr?.toString());
  return JSON.parse(result.stdout.toString('ascii'));
}
// Like pythonCanonicalJson, but lone surrogates go over the wire as \u escapes.
const transport = value => typeof value === 'string' ? JSON.stringify(value)
  : Array.isArray(value) ? '[' + value.map(transport).join(',') + ']'
  : value && typeof value === 'object' ? '{' + Object.entries(value).map(([k, v]) => JSON.stringify(k) + ':' + transport(v)).join(',') + '}'
  : typeof value === 'bigint' ? value.toString() : JSON.stringify(value);

const TRICKY = [
  'plain', 'ünïcødé ✓ 数学', 'emoji 😀 astral 𝔸', '￿ vs \u{10000}', 'quote " backslash \\ slash /',
  'controls \n\r\t\b\f \u0000 \u0001 \u001f \u007f', 'separators    ', '<script>&amp;</script>', '',
];
function record(i, extra = {}) {
  return {
    evidence: {id: `rec-${i}`, wallet: '0x' + String(i).padStart(40, '0'), claim: TRICKY[i % TRICKY.length], nested: {list: [i, true, false, null, {deep: [i * 3, 'x']}], big: 2n ** 70n + BigInt(i)}},
    status: ['credited', 'rejected', 'expired'][i % 3], round: i % 2, deadline: 1_700_000_000 + i, credited_points: String(i * 10), reserve_settled: i % 2 === 0,
    verdict: i % 3 === 1 ? null : {accept: i % 3 === 0, scores: [1, 1, 2], reason: TRICKY[(i + 3) % TRICKY.length]},
    // Key order chosen so UTF-16 sort and code-point sort disagree.
    keys: {'￿': 1, '\u{10000}': 2, 'é': 3, 'z': 4, 'A': 5, '': 6},
    negative: -i, ...extra,
  };
}
const impact = i => ({downstream: `rec-${i}`, status: i % 4 ? 'not-requested' : 'settled', paid_points: String(i), allocations: i % 4 ? [] : [{id: 'x', band: 1, points: i}]});
const records = n => Array.from({length: n}, (_, i) => ({id: `rec-${i}`, record: record(i), impact: impact(i)}));

test('pythonCanonicalJson orders keys by code point and escapes like Python', () => {
  assert.equal(pythonCanonicalJson({'￿': 1, '\u{10000}': 2, b: [true, null, -0, 12n]}), '{"b":[true,null,0,12],"￿":1,"\u{10000}":2}');
  assert.ok(['￿', '\u{10000}'].sort()[0] === '\u{10000}', 'JS default sort is UTF-16 order');
  assert.ok(compareCodePoints('￿', '\u{10000}') < 0 && compareCodePoints('a', 'ab') < 0 && compareCodePoints('ab', 'ab') === 0);
  assert.equal(pythonCanonicalJson('a\n\u0001\u007f "\\'), '"a\\n\\u0001\u007f \\"\\\\"');
  for (const bad of [1.5, NaN, Infinity, 2 ** 53, undefined, new Map(), new Uint8Array(1), '\ud800', {k: '\udfff'}, {['\ud800']: 1}])
    assert.throws(() => pythonCanonicalJson(bad), /V6 migration/);
  assert.deepEqual(migrationNormalize({a: 1, b: [2n, true, 'x', null], c: new Map([['d', -3]])}), {a: '1', b: ['2', true, 'x', null], c: {d: '-3'}});
  assert.throws(() => migrationNormalize({a: 0.5}), /safe integers/);
});

test('hashes match the contract functions extracted from research_v6.py', {skip: !havePython && 'python3 unavailable'}, () => {
  const values = [...TRICKY, record(7), {n: 2n ** 200n, neg: -(2n ** 64n), t: true, f: false, z: 0, list: [[], {}, [[{}]]]}, {'😀': 'ok', '': 'pua'}];
  const got = runPython([...values.map(value => ({kind: 'value', value})), {kind: 'value', value: '\ud800 lone'}, {kind: 'value', value: {k: ['\udc00']}}]);
  values.forEach((value, i) => {
    assert.equal(pythonCanonicalJson(migrationNormalize(value)), got[i].canonical, 'canonical ' + i);
    assert.equal(migrationDigest(value), got[i].digest, 'migration_digest ' + i);
    assert.equal(canonicalDigest(value), got[i].raw_digest, 'canonical_digest ' + i);
  });
  // Lone surrogates: Python fails to UTF-8 encode, so JS must refuse too.
  assert.deepEqual(got.slice(values.length), [{error: 'UnicodeEncodeError'}, {error: 'UnicodeEncodeError'}]);
  assert.throws(() => migrationDigest('\ud800 lone'), /lone UTF-16 surrogate/);
  assert.throws(() => migrationDigest({k: ['\udc00']}), /lone UTF-16 surrogate/);
});

test('paged hash chain is bit-for-bit identical to Python for 0, 1, 16, 17 and 45 records', {skip: !havePython && 'python3 unavailable'}, () => {
  const sizes = [0, 1, 16, 17, 45], cases = sizes.map(n => ({kind: 'chain', address: ADDRESS, records: records(n)}));
  const got = runPython(cases);
  sizes.forEach((n, i) => {
    const built = buildMigrationPages({address: ADDRESS, records: records(n)});
    assert.deepEqual(built.pages, got[i].pages, `pages for ${n}`);
    assert.deepEqual(built.heads, got[i].heads, `heads for ${n}`);
    assert.deepEqual(built.paged_predecessor, {chain_id: 61999, address: ADDRESS, count: n, pages: Math.ceil(n / 16), root: got[i].heads.at(-1)});
    assert.equal(built.heads.length, Math.ceil(n / 16) + 1);
    if (n === 45) {
      assert.deepEqual(built.pages.map(p => JSON.parse(p).items.length), [16, 16, 13]);
      console.log(`# 45-record root js=${built.paged_predecessor.root} python=${got[i].heads.at(-1)}`);
    }
  });
  assert.equal(buildMigrationPages({address: ADDRESS, records: []}).paged_predecessor.root, migrationSeed(ADDRESS, 0));
  assert.equal(migrationSeed(ADDRESS, 3), migrationSeed(ADDRESS.toLowerCase(), 3), 'seed lowercases the address');
});

test('tampering with order or content changes the root', () => {
  const base = buildMigrationPages({address: ADDRESS, records: records(45)}).paged_predecessor.root;
  const swapped = records(45); [swapped[3], swapped[4]] = [swapped[4], swapped[3]];
  const changed = records(45); changed[40].record.credited_points = '999';
  const impactChanged = records(45); impactChanged[0].impact.paid_points = '1';
  const intVsString = records(45); intVsString[5].record.round = String(intVsString[5].record.round);
  for (const variant of [swapped, changed, impactChanged]) assert.notEqual(buildMigrationPages({address: ADDRESS, records: variant}).paged_predecessor.root, base);
  // migration_normalize is deliberately lossy: an int and its decimal string hash the same.
  assert.equal(buildMigrationPages({address: ADDRESS, records: intVsString}).paged_predecessor.root, base);
  assert.notEqual(buildMigrationPages({address: '0x' + '1'.repeat(40), records: records(45)}).paged_predecessor.root, base);
  assert.throws(() => buildMigrationPages({address: ADDRESS, records: [...records(2), records(1)[0]]}), /duplicate record ID/);
  assert.throws(() => buildMigrationPages({address: ADDRESS, records: Array.from({length: 4097}, (_, i) => ({id: 'r' + i, record: {}, impact: {}}))}), /0\.\.4096/);
});

function mockLedger(n, {mutate = () => {}} = {}) {
  const data = records(n), calls = [];
  const ledger = {data, calls, count: n, readsOfCount: 0};
  ledger.view = async (method, args) => {
    calls.push([method, ...args]);
    const value = {
      get_config: () => ({version: 5, problem: 'p'}),
      count_contributions: () => { ledger.readsOfCount++; return BigInt(ledger.count); },
      list_contributions: () => { const [o, l] = args, end = Math.min(data.length, o + l); return {items: data.slice(o, end).map(r => r.id), total: String(data.length), next_offset: end < data.length ? end : null}; },
      get: () => structuredClone(data.find(r => r.id === args[0]).record),
      get_impact: () => structuredClone(data.find(r => r.id === args[0]).impact),
    }[method]();
    return mutate(ledger, method, args, value) ?? value;
  };
  return ledger;
}

test('capturePagedPredecessor reads in v5 order twice and equals buildMigrationPages', async () => {
  for (const n of [0, 1, 16, 17, 45]) {
    const ledger = mockLedger(n), captured = await capturePagedPredecessor({view: ledger.view, address: ADDRESS});
    assert.deepEqual(captured, buildMigrationPages({address: ADDRESS, records: records(n)}));
    assert.equal(ledger.calls.filter(c => c[0] === 'list_contributions').length, 2 * Math.ceil(n / 16));
    assert.deepEqual(ledger.calls.filter(c => c[0] === 'list_contributions').slice(0, Math.ceil(n / 16)).map(c => c.slice(1)), Array.from({length: Math.ceil(n / 16)}, (_, i) => [16 * i, 16]));
  }
});

test('capturePagedPredecessor fails closed', async () => {
  const cap = (ledger) => capturePagedPredecessor({view: ledger.view, address: ADDRESS});
  // Count changes between the first and closing read of one capture.
  await assert.rejects(cap(mockLedger(20, {mutate: (l, m) => { if (m === 'count_contributions' && l.readsOfCount === 2) return 21n; }})), /count changed during capture|total changed/);
  // Content changes between the two complete captures.
  await assert.rejects(cap(mockLedger(20, {mutate: (l, m, a, v) => { if (m === 'get' && a[0] === 'rec-3' && l.calls.filter(c => c[0] === 'get').length > 20) return {...v, credited_points: '77'}; }})), /changed between complete reads/);
  await assert.rejects(cap(mockLedger(20, {mutate: (l, m, a, v) => m === 'list_contributions' ? {...v, total: '21'} : undefined})), /total changed/);
  await assert.rejects(cap(mockLedger(20, {mutate: (l, m, a, v) => m === 'list_contributions' && a[0] === 0 ? {...v, next_offset: null} : undefined})), /next_offset/);
  await assert.rejects(cap(mockLedger(20, {mutate: (l, m, a, v) => m === 'list_contributions' && a[0] === 16 ? {...v, next_offset: 32} : undefined})), /next_offset/);
  await assert.rejects(cap(mockLedger(20, {mutate: (l, m, a, v) => m === 'list_contributions' && a[0] === 16 ? {...v, items: v.items.slice(1)} : undefined})), /must contain 4 IDs/);
  await assert.rejects(cap(mockLedger(20, {mutate: (l, m, a, v) => m === 'list_contributions' && a[0] === 16 ? {...v, items: ['rec-0', ...v.items.slice(1)]} : undefined})), /duplicate source record ID rec-0/);
  await assert.rejects(cap(mockLedger(3, {mutate: (l, m, a, v) => m === 'list_contributions' ? {...v, items: ['bad id', ...v.items.slice(1)]} : undefined})), /invalid source record ID/);
  await assert.rejects(cap(mockLedger(0, {mutate: (l, m) => m === 'count_contributions' ? 4097n : undefined})), /at most 4096/);
  await assert.rejects(cap(mockLedger(2, {mutate: (l, m) => m === 'get_config' ? {version: 4} : undefined})), /version 5/);
  await assert.rejects(cap(mockLedger(2, {mutate: (l, m) => m === 'get_config' ? {version: 5, predecessor: {version: 2}} : undefined})), /policy-cutover/);
  await assert.rejects(cap(mockLedger(2, {mutate: (l, m, a, v) => m === 'get' ? {...v, status: 'adjudicating'} : undefined})), /drain active claims/);
  await assert.rejects(cap(mockLedger(2, {mutate: (l, m, a, v) => m === 'get_impact' ? {...v, downstream: 'other'} : undefined})), /impact binding/);
  await assert.rejects(cap(mockLedger(2, {mutate: (l, m, a, v) => m === 'get' ? {...v, score: 0.5} : undefined})), /safe integers/);
  await assert.rejects(capturePagedPredecessor({view: mockLedger(1).view, address: '0x' + '0'.repeat(40)}), /non-zero/);
});

test('importPages drives import_page strictly in order and checks every head', async () => {
  const built = buildMigrationPages({address: ADDRESS, records: records(45)}), {pages, heads} = built;
  const honest = sent => async (index, pageJson) => { sent.push(index); return {page: index, imported: JSON.parse(pageJson).items.length, head: migrationLink(heads[index], pageJson), complete: index === pages.length - 1}; };
  const sent = [];
  const results = await importPages({write: honest(sent), pages, heads, count: 45});
  assert.deepEqual(sent, [0, 1, 2]);
  assert.deepEqual(results.at(-1), {page: 2, imported: 13, head: built.paged_predecessor.root, complete: true});
  const resumed = [];
  assert.equal((await importPages({write: honest(resumed), pages, heads, count: 45, startIndex: 1})).length, 2);
  assert.deepEqual(resumed, [1, 2]);
  const bad = (patch) => async (index, pageJson) => ({...(await honest([])(index, pageJson)), ...patch(index)});
  const stopped = [];
  await assert.rejects(importPages({write: async (i, p) => { stopped.push(i); return {...(await honest([])(i, p)), head: i === 1 ? 'f'.repeat(64) : migrationLink(heads[i], p)}; }, pages, heads, count: 45}), /page 1 head/);
  assert.deepEqual(stopped, [0, 1], 'no page is sent after a mismatch');
  await assert.rejects(importPages({write: bad(i => ({complete: i === 1})), pages, heads, count: 45}), /complete=true, expected false/);
  await assert.rejects(importPages({write: bad(i => (i === 2 ? {complete: false} : {})), pages, heads, count: 45}), /complete=false, expected true/);
  await assert.rejects(importPages({write: bad(() => ({imported: 15})), pages, heads, count: 45}), /imported 15/);
  await assert.rejects(importPages({write: bad(i => ({page: i + 1})), pages, heads, count: 45}), /wrong page index/);
  await assert.rejects(importPages({write: honest([]), pages, heads, startIndex: 3}), /start page/);
});

test('CLI capture files round-trip and bind to on-chain migration state', () => {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'v6-migration-')), 'capture');
  const built = buildMigrationPages({address: ADDRESS, records: records(17)});
  writeCapture(dir, built);
  assert.throws(() => writeCapture(dir, built), /already exists/);
  assert.equal(fs.readFileSync(path.join(dir, 'pages/page-001.json'), 'utf8'), built.pages[1]);
  const capture = readCapture(dir);
  assert.deepEqual(capture.heads, built.heads);
  const state = {configured: true, complete: false, next_page: 1, head: built.heads[1], predecessor: {...built.paged_predecessor, address: ADDRESS.toLowerCase()}};
  assert.equal(migrationStart(state, capture), 1);
  assert.throws(() => migrationStart({...state, head: built.heads[0]}, capture), /head does not match/);
  assert.throws(() => migrationStart({...state, predecessor: {...state.predecessor, root: '0'.repeat(64)}}, capture), /commitment differs/);
  assert.throws(() => migrationStart({...state, complete: true}, capture), /already complete/);
  fs.writeFileSync(path.join(dir, 'pages/page-001.json'), built.pages[1].replace('"index":1', '"index": 1'));
  assert.throws(() => readCapture(dir), /canonical page JSON/);
  fs.writeFileSync(path.join(dir, 'pages/page-001.json'), built.pages[1]);
  fs.writeFileSync(path.join(dir, 'pages/page-002.json'), built.pages[1]);
  assert.throws(() => readCapture(dir), /unexpected files/);
  fs.rmSync(path.join(dir, 'pages/page-002.json'));
  assert.throws(() => verifyMigrationBundle({paged_predecessor: {...built.paged_predecessor, root: 'a'.repeat(64)}, pages: built.pages}), /committed root/);
  fs.rmSync(path.dirname(dir), {recursive: true, force: true});
});
