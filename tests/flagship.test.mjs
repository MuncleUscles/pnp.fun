import test from 'node:test';
import assert from 'node:assert/strict';
import {flagshipMarkup} from '../public/open/flagship.mjs';

const goal = (id, extra = {}) => ({id, state:'proved', pr:1, plain:'x', ...extra});
const merged = n => ({upstream:`https://github.com/ethereum/EthLib/pull/${n}`, changed:'https://github.com/ethereum/EthLib/commit/' + 'a'.repeat(40)});
const record = (pr, by, at, value) => ({target:'keccak-f1600-24r-evm', pr, by, at, value});

test('the two flagship results are drawn from the published goals and records', () => {
  const html = flagshipMarkup();
  assert.ok(html.startsWith('<section id="flagship" class="research-section research-flagship" aria-labelledby="flagship-heading"><h2 id="flagship-heading">Flagship results</h2>'));
  assert.equal(html.split('<article class="flagship">').length - 1, 2);
  // The proof: eight EIP-8141 rules, each pinned on the frame row and linked to its merged pull request.
  assert.ok(html.includes('<h3>Eight rules of EIP-8141 frame transactions, proved and merged into ethereum/EthLib</h3>'));
  for (const n of [5734, 5750, 5773, 5774, 5775, 5803, 5817, 5823]) assert.ok(html.includes(`<a href="https://github.com/ethereum/EthLib/pull/${n}">PR ${n}</a>`), String(n));
  assert.equal(html.split('<span class="frame-cell').length - 1, 6);
  for (let n = 1; n <= 8; n++) assert.equal(html.split(`<b class="pin">${n}</b>`).length - 1, 2, 'pin ' + n + ' is on the figure and in the list');
  assert.ok(html.includes('<a href="https://github.com/ethereum/EIPs/pull/12803#discussion_r4818902442">Reported on the EIP</a>'));
  // The record: the Keccak helper against its reference, every record a dot linked to its pull request.
  assert.ok(html.includes('<b>40,948</b> gas, the pinned reference') && /<b>[\d,]+<\/b> gas<\/p>/.test(html));
  assert.ok(/Keccak-f\[1600\] on the EVM, \d+% cheaper than its pinned reference/.test(html));
  assert.ok(html.includes('<a href="https://github.com/MuncleUscles/pq-ratchets/pull/92"><circle '));
  assert.equal(html.split('<ol class="record-cuts">')[1].split('</ol>')[0].split('<li>').length - 1, 3);
  assert.ok(!/used by|adopted|Ethereum Foundation|OKX|Fireblocks/.test(html));
});

test('a rule is shown only once its pull request is merged where it was sent', () => {
  const data = {tracks:[{id:'pq-evm-blueprints', goals:[
    goal('EthLib5604_FrameTxHashInjective', merged(5750)),
    goal('EthLib5604_ProofFramePrefixInvariants', {upstream:'https://github.com/ethereum/EthLib/pull/5734'}),
    goal('EthLib5604_FrameValidityRules', {upstream:'https://github.com/ethereum/EthLib/pull/5773', changed:'https://github.com/someone/else/commit/' + 'b'.repeat(40)}),
    goal('EthLib5604_FrameGasAccounting', {upstream:'https://github.com/ethereum/EthLib/pull/5774', changed:'javascript:alert(1)'}),
  ]}]};
  const html = flagshipMarkup({data, history:{records:[]}, results:[]});
  assert.ok(html.includes('<h3>One rule of EIP-8141 frame transactions, proved and merged into ethereum/EthLib</h3>'));
  assert.ok(html.includes('PR 5750') && !/PR 57(34|73|74)/.test(html) && !html.includes('javascript:'));
  assert.equal(html.split('<article class="flagship">').length - 1, 1);
  assert.ok(html.includes('One result, to show what the work produces.') && !html.includes('Reported on the EIP'));
});

test('the record chart only steps down, escapes names, and nothing is drawn without data', () => {
  const results = [{id:'keccak-f1600-24r-evm', reference:1000, best:600, unit:'gas'}];
  const history = {records:[record(1, 'a<b>', '2026-12-07T10:00:00Z', 900), record(2, 'c', '2026-12-07T11:00:00Z', 950), record(3, 'a<b>', '2026-12-07T12:00:00Z', 600)]};
  const html = flagshipMarkup({data:{tracks:[]}, history, results});
  assert.equal(html.split('<circle ').length - 1, 2);
  assert.ok(html.includes('40% cheaper') && html.includes('2 records from 1 contributor') && html.includes('@a&lt;b&gt;') && !html.includes('a<b>'));
  assert.ok(!html.includes('record-cuts'));
  assert.equal(flagshipMarkup({data:{tracks:[]}, history:{records:[]}, results:[]}), '');
});
