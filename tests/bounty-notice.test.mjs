import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync, spawnSync} from 'node:child_process';
import {submissionTemplate, toolRoot} from '../scripts/open-agent.mjs';
import {sha256} from '../src/open-research.mjs';
import {FULL_LEAN, V7_LIBRARIES} from '../src/full-lean.mjs';
import {assertNotUnreportedBreak, bountyNoticeField, contributionTexts, looksLikeBountyBreak, BOUNTY_END, BOUNTY_NOTICE, BOUNTY_TRACKS, BREAK_WORDS} from '../src/bounty-notice.mjs';
import updates from '../public/open/changelog.json' with {type:'json'};

const named = text => ({texts:['leanXMSS: ' + text]});

test('the notice covers the four Lean tracks up to the end of the window and nothing after', () => {
  assert.equal(BOUNTY_END, Date.parse('2027-01-07T23:59:59Z'));
  for (const track of BOUNTY_TRACKS) {
    assert.deepEqual(bountyNoticeField(track, BOUNTY_END), {bountyNotice:BOUNTY_NOTICE});
    assert.deepEqual(bountyNoticeField(track, BOUNTY_END + 1), {});
  }
  assert.deepEqual(bountyNoticeField('pq-ratchets', BOUNTY_END), {});
  const hit = {track:'pq-theory', ...named('a forgery')};
  assert.throws(() => assertNotUnreportedBreak({...hit, now:BOUNTY_END}), /do not open a pull request[\s\S]*--not-a-break/);
  assert.doesNotThrow(() => assertNotUnreportedBreak({...hit, now:BOUNTY_END + 1}));
  assert.doesNotThrow(() => assertNotUnreportedBreak({...hit, now:BOUNTY_END, override:true}));
  assert.doesNotThrow(() => assertNotUnreportedBreak({...hit, track:'keccak-proving', now:BOUNTY_END}));
});

test('a target and a whole break word are both required', () => {
  for (const word of BREAK_WORDS) assert.ok(looksLikeBountyBreak(named(`this is ${word} here`)), word);
  for (const target of ['lean-xmss-specs', 'eth-xmss-vrf', 'sys-asm', 'leanXMSS', 'leanxmss.hex', 'leanVRF', 'EIP-8483', 'PqRegistrationAdd'])
    assert.ok(looksLikeBountyBreak({texts:[target, 'Counterexample']}), target);
  assert.ok(looksLikeBountyBreak(named('the verifier does not\nverify it')));
  for (const harmless of ['EUF-CMA unforgeability', 'unforgeable', 'soundness', 'a sound proof', 'forgery_bound', 'exploitable_x', 'counterexamples'])
    assert.equal(looksLikeBountyBreak(named(harmless)), false, harmless);
  assert.equal(looksLikeBountyBreak({texts:['a forgery against RSA']}), false);
  assert.ok(looksLikeBountyBreak({fileNames:['research/submissions/leanxmss_forgery.json']}));
});

test('contribution text includes the claim, note body and theorem statement, not limitations or source comments', () => {
  const record = {title:'Title', claim:'Claim', limitations:'leanXMSS forgery is out of scope', evidence:{kind:'formal'}};
  const bundle = {source:'-- counterexample\ntheorem result : PqRegistration.forged = 0 := by\n  rfl\n', theorem:'result'};
  assert.ok(looksLikeBountyBreak({texts:contributionTexts(record, '', {...bundle, source:'theorem result : PqRegistration → ∃ x, forged x := by\n  sorry\n'})}));
  assert.equal(looksLikeBountyBreak({texts:contributionTexts(record, '', {...bundle, source:'-- leanXMSS counterexample\ntheorem result : True := by\n  trivial\n'})}), false);
  assert.ok(looksLikeBountyBreak({texts:contributionTexts({evidence:{kind:'research-note'}}, 'sys-asm is vulnerable', null)}));
});

test('the changelog notice says the same thing as the CLI notice', () => {
  const entry = updates.entries.find(e => e.id === '2027-01-02-ef-bug-bounty-report-breaks-privately');
  assert.equal(entry.summary, BOUNTY_NOTICE.replace('https://ethereum.org/bug-bounty/ first', 'ethereum.org/bug-bounty first'));
  assert.deepEqual(entry.tracks, BOUNTY_TRACKS);
});

test('pnp check and preflight print the notice, stop on a suspected break, honour the override and go quiet afterwards', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bounty-notice-'));
  t.after(() => fs.rmSync(root, {recursive:true, force:true}));
  const protocol = path.join(root, 'protocol'), problem = path.join(root, 'problem'), work = path.join(root, 'work');
  for (const dir of [protocol, path.join(problem, '.open-math'), path.join(work, 'research/submissions'), path.join(work, 'research/notes')]) fs.mkdirSync(dir, {recursive:true});
  for (const folder of ['src', 'scripts', 'github', 'lean', 'contracts']) fs.cpSync(path.join(toolRoot, folder), path.join(protocol, folder), {recursive:true});
  fs.copyFileSync(path.join(toolRoot, 'package.json'), path.join(protocol, 'package.json'));
  fs.symlinkSync(path.join(toolRoot, 'node_modules'), path.join(protocol, 'node_modules'));
  fs.writeFileSync(path.join(protocol, '.gitignore'), 'node_modules\n__pycache__\n');
  const git = (...args) => execFileSync('git', args, {cwd:protocol, encoding:'utf8', stdio:['ignore', 'pipe', 'pipe'], env:{...process.env, GIT_CONFIG_GLOBAL:'/dev/null', GIT_CONFIG_NOSYSTEM:'1'}}).trim();
  git('init', '-q'); git('add', '.');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'Fixture');

  const address = ch => '0x' + ch.repeat(40), json = value => JSON.stringify(value, null, 2) + '\n';
  const policy = {version:7, problem:'pq-theory', repository:'MuncleUscles/pq-theory', branch:'research', objective:'Local fixture objective for the bounty notice.', toolchain:FULL_LEAN.toolchain, allowed_axioms:FULL_LEAN.axioms, admission:'open', notes:'Local fixture only; no deployed ledger is claimed.', mathlib:{repository:'leanprover-community/mathlib4', commit:FULL_LEAN.mathlibCommit}, libraries:structuredClone(V7_LIBRARIES), checker:FULL_LEAN.checker};
  const policyHash = sha256(json(policy));
  fs.writeFileSync(path.join(problem, '.open-math/open-policy.json'), json(policy));
  fs.writeFileSync(path.join(problem, '.open-math/open.json'), json({schemaVersion:5, id:policy.problem, repository:policy.repository, branch:'research', configBranch:'main', protocol:{repository:'MuncleUscles/pnp.fun', commit:git('rev-parse', 'HEAD')}, policy:{path:'.open-math/open-policy.json', sha256:policyHash}}));
  fs.writeFileSync(path.join(problem, '.open-math/open-deployment.json'), json({protocolVersion:5, problem:policy.problem, repository:policy.repository, branch:'research', chainId:61999, contract:address('1'), codeHash:sha256(fs.readFileSync(path.join(protocol, 'contracts/research_v5.py'))), verifier:address('2'), executor:address('3'), origin:'https://example.invalid', windowSeconds:300, minimumGitHubAccountAgeDays:30, appId:1, verifierAppId:2, legacyLedgers:[], policyHash}));

  const record = submissionTemplate('finding', address('a'), {kind:'research-note', problem:'pq-theory'});
  Object.assign(record, {title:'A forgery against leanXMSS', claim:'The pinned verifier accepts a second message under one signature.', novelty:'Offline fixture that exercises the bounty notice in the CLI.', research_direction:'Signature verification.', provenance:{mode:'discovery', sources:[], discovery_basis:'Offline fixture only; no literature priority claimed.'}, limitations:'Fixture only; nothing here is proved or credited.'});
  record.attribution.contributions = 'Prepared locally for an offline test of the notice.';
  fs.writeFileSync(path.join(work, 'research/submissions/finding.json'), json(record));
  fs.writeFileSync(path.join(work, record.evidence.artifact_path), '# Note\n\nSubstantive fixture note text.\n');

  // Pins the clock and answers the three GitHub calls preflight makes; anything else fails.
  const preload = path.join(root, 'preload.mjs'), posted = path.join(root, 'posted');
  fs.writeFileSync(preload, `import fs from 'node:fs';
Date.now = () => Number(process.env.FIXTURE_NOW);
globalThis.fetch = async (url, options = {}) => {
  const p = new URL(url).pathname;
  let data;
  if (p.endsWith('/pulls/7')) data = {state:'open', head:{sha:'${'b'.repeat(40)}'}, base:{sha:'${'c'.repeat(40)}', ref:'research', repo:{full_name:'MuncleUscles/pq-theory'}}, title:process.env.FIXTURE_TITLE, body:'Adds one note.'};
  else if (p.includes('/git/ref/heads/')) data = {object:{type:'commit', sha:'${'c'.repeat(40)}'}};
  else if (p.endsWith('/issues/7/comments') && options.method === 'POST') { fs.appendFileSync(${JSON.stringify(posted)}, 'x'); data = {id:1}; }
  else throw Error('Offline test: ' + p);
  return new Response(JSON.stringify(data), {status:200});
};
`);
  const invoke = (now, args, title = 'A forgery against leanXMSS') => {
    const result = spawnSync(process.execPath, ['--import', preload, path.join(protocol, 'scripts/open-agent.mjs'), '--problem', problem, ...args],
      {cwd:work, encoding:'utf8', timeout:30000, env:{PATH:process.env.PATH, HOME:process.env.HOME, GITHUB_TOKEN:'fixture-token', FIXTURE_NOW:String(now), FIXTURE_TITLE:title}});
    return {status:result.status, out:result.stdout ? JSON.parse(result.stdout) : null, errors:result.stderr};
  };
  const check = ['check', 'research/submissions/finding.json'];

  const stopped = invoke(BOUNTY_END, check);
  assert.equal(stopped.status, 1);
  assert.equal(stopped.out, null);
  assert.match(stopped.errors, /do not open a pull request/);
  const overridden = invoke(BOUNTY_END, ['--not-a-break', ...check]);
  assert.equal(overridden.out?.record, 'valid', overridden.errors);
  assert.equal(overridden.out.bountyNotice, BOUNTY_NOTICE);
  const later = invoke(BOUNTY_END + 1, check);
  assert.equal(later.out?.record, 'valid', later.errors);
  assert.equal(later.out.bountyNotice, undefined);

  assert.match(invoke(BOUNTY_END, ['preflight', '7']).errors, /--not-a-break/);
  assert.equal(fs.existsSync(posted), false, 'a stopped preflight posts no comment');
  const flagged = invoke(BOUNTY_END, ['preflight', '7', '--not-a-break']);
  assert.equal(flagged.out?.bountyNotice, BOUNTY_NOTICE, flagged.errors);
  const harmless = invoke(BOUNTY_END, ['preflight', '7'], 'Unforgeability of leanXMSS');
  assert.equal(harmless.out?.bountyNotice, BOUNTY_NOTICE, harmless.errors);
  const after = invoke(BOUNTY_END + 1, ['preflight', '7']);
  assert.equal(after.out?.status, 'preflight-requested', after.errors);
  assert.equal(after.out.bountyNotice, undefined);
  assert.equal(fs.readFileSync(posted, 'utf8'), 'xxx');
});
