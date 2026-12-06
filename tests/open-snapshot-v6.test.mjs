// The read model (federation snapshots, account sync) accepts a ResearchV6 constructor exactly as deployed.
import test from 'node:test';
import assert from 'node:assert/strict';
import {validateSnapshotConfig} from '../src/open-snapshot.mjs';
import {openNativeConfiguration} from '../src/open-research.mjs';

const address = digit => '0x' + digit.repeat(40);
const ratchet = {id:'whir-pcs-fold-evm', metric:'exec_gas', direction:'minimize', baseline_value:127842, min_step_delta:1280, hard_bound:3000,
  checker:'evm-equivalence-v1', reference_hash:'fbd19fd02097cb690a78095a7327bd212d01ee2c8994dd92a87a35903ff0dde2'};
const policy = {version:8, objective:'Lower the exact checker-measured cost of post-quantum Ethereum kernels.', ratchets:[ratchet]};
const deployment = {protocolVersion:6, problem:'pq-ratchets', repository:'MuncleUscles/pq-ratchets', branch:'research',
  verifier:address('a'), executor:address('b'), upgrader:address('c'), windowSeconds:300, minimumGitHubAccountAgeDays:30,
  legacyLedgers:[], initialCodeHash:'5'.repeat(64)};
const problem = {deployment, policy, policyHash:'7'.repeat(64)};

test('validateSnapshotConfig accepts the exact ResearchV6 constructor, with native address casing', () => {
  const config = openNativeConfiguration(problem);
  assert.equal(validateSnapshotConfig(config, problem), config);
  const upper = {...config, verifier:config.verifier.toUpperCase().replace('0X', '0x'), upgrader:config.upgrader.toUpperCase().replace('0X', '0x')};
  assert.equal(validateSnapshotConfig(upper, problem), upper);
});

test('validateSnapshotConfig rejects a v6 ledger with a different upgrader, ratchet or version', () => {
  const config = openNativeConfiguration(problem);
  for (const changed of [{...config, upgrader:address('d')}, {...config, ratchets:[{...ratchet, min_step_delta:1}]},
    {...config, version:5}, (({upgrader, ...rest}) => rest)(config), {...config, initial_code_hash:'6'.repeat(64)}])
    assert.throws(() => validateSnapshotConfig(changed, problem), /native configuration mismatch/);
});
