// Paged ResearchV5 -> ResearchV6 migration helpers. Every hash here must be
// bit-for-bit identical to contracts/research_v6.py (migration_seed,
// migration_link, migration_normalize, canonical_digest, import_page); the
// parity test extracts those Python functions from the contract source.
import {createHash} from 'node:crypto';

export const MIGRATION_CHAIN_ID = 61999;
export const PAGE_SIZE = 16;
export const MIGRATION_RECORD_LIMIT = 4096;
export const PAGE_JSON_LIMIT = 65536; // strict_object(page_json, 65536)
const ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,99}$/;
const WALLET = /^0x[a-fA-F0-9]{40}$/;
const DIGEST = /^[a-f0-9]{64}$/;
const TERMINAL = ['credited', 'rejected', 'expired'];

const need = (ok, message) => { if (!ok) throw Error('V6 migration: ' + message); };
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value) &&
  (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);

// Node's utf8 encoder silently replaces lone surrogates with U+FFFD, whereas
// Python's str.encode('utf-8') raises (the contract would fail). Refuse them.
function wellFormed(text) {
  need(typeof text === 'string', 'string required');
  need(text.isWellFormed(), 'lone UTF-16 surrogate cannot be UTF-8 encoded by the contract');
  return text;
}

export const sha256Utf8 = text => createHash('sha256').update(wellFormed(text), 'utf8').digest('hex');

// Python sort_keys orders str keys by code point; JS default sort uses UTF-16
// code units, which differ for astral characters versus U+E000..U+FFFF.
export function compareCodePoints(a, b) {
  let i = 0, j = 0;
  while (i < a.length && j < b.length) {
    const x = a.codePointAt(i), y = b.codePointAt(j);
    if (x !== y) return x < y ? -1 : 1;
    i += x > 0xffff ? 2 : 1;
    j += y > 0xffff ? 2 : 1;
  }
  const restA = a.length - i, restB = b.length - j;
  return restA === restB ? 0 : restA < restB ? -1 : 1;
}

const SHORT = {'"': '\\"', '\\': '\\\\', '\b': '\\b', '\f': '\\f', '\n': '\\n', '\r': '\\r', '\t': '\\t'};
function pythonString(text) {
  wellFormed(text);
  // Python json (ensure_ascii=False) escapes only '"', '\\' and U+0000..U+001F;
  // everything else, including U+007F, U+2028 and U+2029, is emitted raw.
  return '"' + text.replace(/["\\\u0000-\u001f]/g, c => SHORT[c] ?? '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')) + '"';
}

// Python json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
// restricted to the JSON values a GenVM calldata read can carry. Integers are
// accepted as bigint or safe-integer numbers and emitted as Python str(int).
// Floats, NaN/Infinity, unsafe integers, undefined, Maps, bytes and other
// objects are rejected: calldata has no floats, and an unsafe JS number has
// already lost the exact Python integer.
export function pythonCanonicalJson(value) {
  if (value === null) return 'null';
  if (value === true) return 'true';
  if (value === false) return 'false';
  if (typeof value === 'string') return pythonString(value);
  if (typeof value === 'bigint') return value.toString(10);
  if (typeof value === 'number') {
    need(Number.isSafeInteger(value), 'only safe integers are canonical (no floats or unsafe numbers)');
    return Object.is(value, -0) ? '0' : String(value);
  }
  if (Array.isArray(value)) return '[' + value.map(pythonCanonicalJson).join(',') + ']';
  need(plain(value), 'unsupported value type ' + Object.prototype.toString.call(value));
  return '{' + Object.keys(value).sort(compareCodePoints).map(key => pythonString(key) + ':' + pythonCanonicalJson(value[key])).join(',') + '}';
}

// contract: migration_normalize. Native ints (Python `type(v) is int`, never
// bool) become decimal strings, recursively. SDK reads deliver ints as bigint
// or number; github/runtime.mjs read() has usually already stringified them.
export function migrationNormalize(value) {
  if (typeof value === 'bigint') return value.toString(10);
  if (typeof value === 'number') {
    need(Number.isSafeInteger(value), 'only safe integers can be normalized (no floats or unsafe numbers)');
    return Object.is(value, -0) ? '0' : String(value);
  }
  if (value instanceof Map) {
    need([...value.keys()].every(key => typeof key === 'string'), 'map keys must be strings');
    return Object.fromEntries([...value].map(([key, item]) => [key, migrationNormalize(item)]));
  }
  if (Array.isArray(value)) return value.map(migrationNormalize);
  if (plain(value)) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, migrationNormalize(item)]));
  return value;
}

export const canonicalDigest = value => sha256Utf8(pythonCanonicalJson(value));
export const migrationDigest = value => canonicalDigest(migrationNormalize(value));

function checkAddress(address) {
  need(typeof address === 'string' && WALLET.test(address) && address.toLowerCase() !== '0x' + '0'.repeat(40), 'non-zero 0x wallet address required');
  return address;
}
function checkCount(count) {
  need(Number.isSafeInteger(count) && count >= 0 && count <= MIGRATION_RECORD_LIMIT, 'record count must be 0..' + MIGRATION_RECORD_LIMIT);
  return count;
}
export const migrationPageCount = count => Math.ceil(checkCount(count) / PAGE_SIZE);

// contract: migration_seed
export const migrationSeed = (address, count) => sha256Utf8('open-research-v6-migration:' + checkAddress(address).toLowerCase() + ':' + String(checkCount(count)));
// contract: migration_link
export function migrationLink(previous, pageJson) {
  need(typeof previous === 'string' && DIGEST.test(previous), 'previous head must be a sha256 hex digest');
  return sha256Utf8(previous + pageJson);
}

export function migrationPageJson(index, items) {
  return pythonCanonicalJson({index, items: items.map(({id, record_hash, impact_hash}) => ({id, record_hash, impact_hash}))});
}

// Parse and check one page exactly as import_page will, before sending it.
export function checkMigrationPage(pageJson, index, count) {
  need(typeof pageJson === 'string' && Buffer.byteLength(wellFormed(pageJson), 'utf8') <= PAGE_JSON_LIMIT, 'bounded page JSON required');
  const page = JSON.parse(pageJson);
  need(plain(page) && pythonCanonicalJson(page) === pageJson, 'canonical page JSON required');
  const size = Math.min(PAGE_SIZE, count - index * PAGE_SIZE);
  need(Object.keys(page).length === 2 && page.index === index && Array.isArray(page.items) && page.items.length === size && size > 0, 'exact page ' + index + ' required');
  for (const item of page.items) need(plain(item) && Object.keys(item).sort().join() === 'id,impact_hash,record_hash' && typeof item.id === 'string' && ID.test(item.id) && DIGEST.test(item.record_hash) && DIGEST.test(item.impact_hash), 'exact page item required');
  return page;
}

// heads[0] = h_0, heads[i+1] = h_{i+1} after page i; root = heads.at(-1).
export function migrationHeads(address, count, pages) {
  need(Array.isArray(pages) && pages.length === migrationPageCount(count), 'page count must be ceil(count / 16)');
  const heads = [migrationSeed(address, count)];
  for (const pageJson of pages) heads.push(migrationLink(heads.at(-1), pageJson));
  return heads;
}

export function buildMigrationPages({address, records}) {
  checkAddress(address);
  need(Array.isArray(records), 'records array required');
  const count = checkCount(records.length), seen = new Set(), pages = [];
  for (const {id} of records) {
    need(typeof id === 'string' && ID.test(id), 'invalid record ID ' + JSON.stringify(id));
    need(!seen.has(id), 'duplicate record ID ' + id);
    seen.add(id);
  }
  for (let start = 0; start < count; start += PAGE_SIZE) {
    const items = records.slice(start, start + PAGE_SIZE).map(({id, record, impact}) => ({id, record_hash: migrationDigest(record), impact_hash: migrationDigest(impact)}));
    pages.push(migrationPageJson(start / PAGE_SIZE, items));
  }
  pages.forEach((pageJson, index) => checkMigrationPage(pageJson, index, count));
  const heads = migrationHeads(address, count, pages);
  return {paged_predecessor: {chain_id: MIGRATION_CHAIN_ID, address, count, pages: pages.length, root: heads.at(-1)}, pages, heads};
}

// Check stored files against their commitment before any import transaction.
export function verifyMigrationBundle({paged_predecessor: p, pages}) {
  need(plain(p) && Object.keys(p).sort().join() === 'address,chain_id,count,pages,root' && p.chain_id === MIGRATION_CHAIN_ID && DIGEST.test(p.root), 'exact paged predecessor commitment required');
  checkAddress(p.address);
  need(p.pages === migrationPageCount(p.count), 'pages must equal ceil(count / 16)');
  pages.forEach((pageJson, index) => checkMigrationPage(pageJson, index, p.count));
  const heads = migrationHeads(p.address, p.count, pages);
  need(heads.at(-1) === p.root, 'pages do not reach the committed root');
  return heads;
}

const toCount = (value, label) => {
  const n = typeof value === 'bigint' ? Number(value) : typeof value === 'string' && /^(0|[1-9][0-9]*)$/.test(value) ? Number(value) : value;
  need(Number.isSafeInteger(n) && n >= 0, label + ' must be a non-negative integer');
  return n;
};

async function captureOnce({view, address}) {
  const config = await view('get_config', []);
  need(plain(config) && toCount(config.version, 'source version') === 5, 'source must be a version 5 ledger');
  need(!(plain(config.predecessor) && String(config.predecessor.version) === '2'), 'policy-cutover sources are not supported by paged migration');
  const count = toCount(await view('count_contributions', []), 'count_contributions');
  need(count <= MIGRATION_RECORD_LIMIT, `source has ${count} records; at most ${MIGRATION_RECORD_LIMIT} can be migrated`);
  const pages = Math.ceil(count / PAGE_SIZE), ids = [], seen = new Set();
  for (let index = 0; index < pages; index++) {
    const start = index * PAGE_SIZE, listing = await view('list_contributions', [start, PAGE_SIZE]);
    const last = index === pages - 1, size = Math.min(PAGE_SIZE, count - start);
    need(plain(listing) && Array.isArray(listing.items) && listing.items.length === size, `listing page ${index} must contain ${size} IDs`);
    need(toCount(listing.total, 'listing total') === count, `listing page ${index} total changed from ${count}`);
    need(last ? listing.next_offset === null : toCount(listing.next_offset, 'next_offset') === start + PAGE_SIZE, `listing page ${index} has an unexpected next_offset`);
    for (const id of listing.items) {
      need(typeof id === 'string' && ID.test(id), 'invalid source record ID ' + JSON.stringify(id));
      need(!seen.has(id), 'duplicate source record ID ' + id);
      seen.add(id);
      ids.push(id);
    }
  }
  const records = [];
  for (const id of ids) {
    const record = await view('get', [id]), impact = await view('get_impact', [id]);
    need(plain(record) && plain(record.evidence) && record.evidence.id === id, 'source record binding mismatch for ' + id);
    need(TERMINAL.includes(record.status), `source record ${id} is ${record.status}; drain active claims before migration`);
    need(plain(impact) && impact.downstream === id, 'source impact binding mismatch for ' + id);
    records.push({id, record, impact});
  }
  need(toCount(await view('count_contributions', []), 'count_contributions') === count, 'source count changed during capture');
  return buildMigrationPages({address, records});
}

// Two complete reads must agree exactly; the v5 ledger must also stay frozen
// by process until the last import_page finalizes (the contract checks again).
export async function capturePagedPredecessor({view, address}) {
  checkAddress(address);
  need(typeof view === 'function', 'view(method, args) required');
  const first = await captureOnce({view, address}), second = await captureOnce({view, address});
  need(first.paged_predecessor.root === second.paged_predecessor.root && first.pages.join('\n') === second.pages.join('\n'), 'source changed between complete reads; no commitment produced');
  return first;
}

// write(index, pageJson) must resolve to import_page's finalized return value
// {page, imported, head, complete}. Pages are sent strictly in order and each
// result is checked before the next page is sent.
export async function importPages({write, pages, heads, count, startIndex = 0}) {
  need(typeof write === 'function', 'write(index, pageJson) required');
  need(Array.isArray(pages) && Array.isArray(heads) && heads.length === pages.length + 1, 'pages and heads h_0..h_n required');
  need(Number.isSafeInteger(startIndex) && startIndex >= 0 && startIndex < pages.length, 'start page must be within 0..' + (pages.length - 1));
  const results = [];
  for (let index = startIndex; index < pages.length; index++) {
    const last = index === pages.length - 1, imported = count === undefined ? JSON.parse(pages[index]).items.length : Math.min(PAGE_SIZE, count - index * PAGE_SIZE);
    const result = await write(index, pages[index]);
    need(plain(result) && toCount(result.page, 'result page') === index, `page ${index} result has the wrong page index`);
    need(toCount(result.imported, 'result imported') === imported, `page ${index} imported ${result.imported}, expected ${imported}`);
    need(result.head === heads[index + 1], `page ${index} head ${result.head} does not match expected ${heads[index + 1]}`);
    need(result.complete === last, `page ${index} complete=${result.complete}, expected ${last}`);
    results.push(result);
  }
  return results;
}
