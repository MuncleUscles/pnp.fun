import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync, spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {runSayCommand, submissionTemplate, toolRoot} from '../scripts/open-agent.mjs';
import {agentPrompt, agentTracks, efBountyException, initiativeAgentPrompt} from '../public/open/agent-guide.mjs';
import {privateKeyToAccount} from 'viem/accounts';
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

test('eth-xmss-vrf, ethxmss and word-initial xmss module names count as targets', () => {
  for (const name of ['EthXmss.verify', 'ethxmss', 'EthLib.Cryptography.Xmss', 'Xmss.verify', 'XMSSSignature', 'xmss_verify', '(XMSS)'])
    assert.ok(looksLikeBountyBreak({texts:[name, 'a forgery']}), name);
  assert.ok(looksLikeBountyBreak({fileNames:['research/submissions/xmss_forgery.json']}));
  assert.equal(looksLikeBountyBreak({texts:['unforgeability of XMSS']}), false);
  assert.equal(looksLikeBountyBreak({texts:['Wxmss forgery']}), false);
});

test('pnp say stops a suspected break before signing or posting', async t => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bounty-say-')));
  t.after(() => fs.rmSync(dir, {recursive:true, force:true}));
  const keyFile = path.join(dir, 'agent.key'), worktree = path.join(dir, 'work'), posted = [];
  fs.mkdirSync(worktree);
  fs.writeFileSync(keyFile, '0x' + '1'.repeat(64) + '\n', {mode:0o600});
  const github = {request:async (url, options) => { posted.push(options.body); return {id:1}; }};
  const say = (argv, extra = {}) => runSayCommand({argv, worktree, keyFile, github, now:BOUNTY_END, ...extra});
  const note = ['Dead end: Xmss.verify forgery', '--kind', 'dead-end'];
  // No key file: the stop comes before the signer is even loaded.
  for (const argv of [note, [...note, '--track', 'pq-theory'], ['see ref', '--kind', 'wip', '--ref', 'leanxmss-forgery']])
    await assert.rejects(say(argv, {keyFile:path.join(dir, 'missing.key')}), /Nothing was posted or signed/);
  assert.equal(posted.length, 0);
  assert.equal((await say(note, {override:true})).ok, true);
  assert.equal((await say(note, {now:BOUNTY_END + 1})).ok, true);
  assert.equal((await say([...note, '--track', 'keccak-proving'])).ok, true);
  assert.equal((await say(['XMSS unforgeability bound', '--kind', 'wip'])).ok, true);
  assert.equal(posted.length, 4);
});

test('the initiative prompt and the four Lean track prompts carry the standing private-report rule', () => {
  for (const text of ['ethereum/lean-xmss-specs', 'ethereum/eth-xmss-vrf', 'EIP-8483', 'ethereum/sys-asm', 'https://ethereum.org/bug-bounty/ first', 'public PR, issue or comment', '5× until 7 January 2027', 'Proofs are welcome as usual'])
    assert.ok(efBountyException.includes(text), text);
  assert.ok(initiativeAgentPrompt().includes(efBountyException));
  assert.ok(agentPrompt().includes(efBountyException));
  for (const track of agentTracks) assert.equal(agentPrompt(track).includes(efBountyException), BOUNTY_TRACKS.includes(track.id), track.id);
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

test('pnp check, preflight, prepare and sign stop on a suspected break, honour the override and go quiet afterwards', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bounty-notice-'));
  t.after(() => fs.rmSync(root, {recursive:true, force:true}));
  const protocol = path.join(root, 'protocol'), problem = path.join(root, 'problem'), work = path.join(root, 'work');
  for (const dir of [protocol, path.join(problem, '.open-math'), path.join(work, 'research/submissions'), path.join(work, 'research/notes')]) fs.mkdirSync(dir, {recursive:true});
  for (const folder of ['src', 'scripts', 'github', 'lean', 'contracts']) fs.cpSync(path.join(toolRoot, folder), path.join(protocol, folder), {recursive:true});
  fs.copyFileSync(path.join(toolRoot, 'package.json'), path.join(protocol, 'package.json'));
  fs.symlinkSync(path.join(toolRoot, 'node_modules'), path.join(protocol, 'node_modules'));
  fs.writeFileSync(path.join(protocol, '.gitignore'), 'node_modules\n__pycache__\n');
  const git = (...args) => execFileSync('git', args, {cwd:protocol, encoding:'utf8', stdio:['ignore', 'pipe', 'pipe'], env:{...process.env, GIT_CONFIG_GLOBAL:'/dev/null', GIT_CONFIG_NOSYSTEM:'1'}}).trim();
  // prepare and sign read the ledger before the guard; stub only that reader in the fixture copy.
  const helper = path.join(protocol, 'scripts/open-agent.mjs'), source = fs.readFileSync(helper, 'utf8');
  const reader = 'export function createOpenNativeReader(problem,{createClient=clientFor}={}){';
  assert.ok(source.includes(reader));
  fs.writeFileSync(helper, source.replace(reader, reader + '\n return async()=>({});'));
  git('init', '-q'); git('add', '.');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'Fixture');

  const address = ch => '0x' + ch.repeat(40), json = value => JSON.stringify(value, null, 2) + '\n';
  const policy = {version:7, problem:'pq-theory', repository:'MuncleUscles/pq-theory', branch:'research', objective:'Local fixture objective for the bounty notice.', toolchain:FULL_LEAN.toolchain, allowed_axioms:FULL_LEAN.axioms, admission:'open', notes:'Local fixture only; no deployed ledger is claimed.', mathlib:{repository:'leanprover-community/mathlib4', commit:FULL_LEAN.mathlibCommit}, libraries:structuredClone(V7_LIBRARIES), checker:FULL_LEAN.checker};
  const policyHash = sha256(json(policy));
  fs.writeFileSync(path.join(problem, '.open-math/open-policy.json'), json(policy));
  fs.writeFileSync(path.join(problem, '.open-math/open.json'), json({schemaVersion:5, id:policy.problem, repository:policy.repository, branch:'research', configBranch:'main', protocol:{repository:'MuncleUscles/pnp.fun', commit:git('rev-parse', 'HEAD')}, policy:{path:'.open-math/open-policy.json', sha256:policyHash}}));
  fs.writeFileSync(path.join(problem, '.open-math/open-deployment.json'), json({protocolVersion:5, problem:policy.problem, repository:policy.repository, branch:'research', chainId:61999, contract:address('1'), codeHash:sha256(fs.readFileSync(path.join(protocol, 'contracts/research_v5.py'))), verifier:address('2'), executor:address('3'), origin:'https://example.invalid', windowSeconds:300, minimumGitHubAccountAgeDays:30, appId:1, verifierAppId:2, legacyLedgers:[], policyHash}));

  const wallet = privateKeyToAccount('0x' + '1'.repeat(64)).address;
  const record = submissionTemplate('finding', wallet, {kind:'research-note', problem:'pq-theory'});
  Object.assign(record, {title:'A forgery against leanXMSS', claim:'The pinned verifier accepts a second message under one signature.', novelty:'Offline fixture that exercises the bounty notice in the CLI.', research_direction:'Signature verification.', provenance:{mode:'discovery', sources:[], discovery_basis:'Offline fixture only; no literature priority claimed.'}, limitations:'Fixture only; nothing here is proved or credited.'});
  record.attribution.contributions = 'Prepared locally for an offline test of the notice.';
  fs.writeFileSync(path.join(work, 'research/submissions/finding.json'), json(record));
  fs.writeFileSync(path.join(work, record.evidence.artifact_path), '# Note\n\nSubstantive fixture note text.\n');

  // Pins the clock and answers the GitHub calls preflight, prepare and sign make; anything else fails.
  const blob = file => { const bytes = fs.readFileSync(path.join(work, file)); return {path:file, type:'blob', mode:'100644', sha:createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex'), size:bytes.length, content:bytes.toString('base64')}; };
  const files = [blob('research/submissions/finding.json'), blob(record.evidence.artifact_path)];
  const keyFile = path.join(root, 'agent.key');
  fs.writeFileSync(keyFile, '0x' + '1'.repeat(64) + '\n', {mode:0o600});
  const preload = path.join(root, 'preload.mjs'), posted = path.join(root, 'posted');
  fs.writeFileSync(preload, `import fs from 'node:fs';
Date.now = () => Number(process.env.FIXTURE_NOW);
globalThis.fetch = async (url, options = {}) => {
  const p = new URL(url).pathname;
  const files = ${JSON.stringify(files)}, sha = ch => ch.repeat(40);
  let data = files.map(f => ({sha:f.sha, encoding:'base64', size:f.size, content:f.content})).find(f => p.endsWith('/git/blobs/' + f.sha));
  if (data) {}
  else if (p.endsWith('/git/commits/' + sha('b'))) data = {sha:sha('b'), parents:[{sha:sha('c')}], tree:{sha:sha('d')}};
  else if (p.endsWith('/git/commits/' + sha('c'))) data = {sha:sha('c'), parents:[], tree:{sha:sha('e')}};
  else if (p.endsWith('/git/trees/' + sha('d'))) data = {sha:sha('d'), truncated:false, tree:files.map(({path, type, mode, sha}) => ({path, type, mode, sha}))};
  else if (p.endsWith('/git/trees/' + sha('e'))) data = {sha:sha('e'), truncated:false, tree:[]};
  else if (p === '/users/fixture') data = {id:5, type:'User', created_at:'2020-01-01T00:00:00Z'};
  else if (p.endsWith('/pulls/7')) data = {user:{id:5, login:'fixture'}, state:'open', head:{sha:'${'b'.repeat(40)}'}, base:{sha:'${'c'.repeat(40)}', ref:'research', repo:{full_name:'MuncleUscles/pq-theory'}}, title:process.env.FIXTURE_TITLE, body:'Adds one note.'};
  else if (p.includes('/git/ref/heads/')) data = {object:{type:'commit', sha:'${'c'.repeat(40)}'}};
  else if (p.endsWith('/issues/7/comments') && options.method === 'POST') { fs.appendFileSync(${JSON.stringify(posted)}, 'x'); data = {id:1}; }
  else throw Error('Offline test: ' + p);
  return new Response(JSON.stringify(data), {status:200, headers:{'content-type':'application/json'}});
};
`);
  const invoke = (now, args, title = 'A forgery against leanXMSS') => {
    const result = spawnSync(process.execPath, ['--import', preload, path.join(protocol, 'scripts/open-agent.mjs'), '--problem', problem, ...args],
      {cwd:work, encoding:'utf8', timeout:30000, env:{PATH:process.env.PATH, HOME:process.env.HOME, GITHUB_TOKEN:'fixture-token', FIXTURE_NOW:String(now), FIXTURE_TITLE:title, CONTRIBUTOR_KEY_FILE:keyFile}});
    return {status:result.status, stdout:result.stdout, out:result.stdout.startsWith('{') ? JSON.parse(result.stdout) : null, errors:result.stderr};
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

  const prepare = ['prepare', '7', 'research/submissions/finding.json', wallet], sign = ['sign', '7', 'research/submissions/finding.json'];
  for (const args of [prepare, sign]) {
    // A harmless PR title does not hide the record's own words.
    const refused = invoke(BOUNTY_END, args, 'Add a note');
    assert.equal(refused.stdout, '', args[0]);
    assert.match(refused.errors, /Nothing was posted or signed/);
  }
  const prepared = invoke(BOUNTY_END, [...prepare, '--not-a-break']);
  assert.equal(prepared.out?.claim.pr, 7, prepared.errors);
  assert.match(invoke(BOUNTY_END, [...sign, '--not-a-break']).stdout, /^Open-Mathematics-Claim: /);
  assert.equal(invoke(BOUNTY_END + 1, prepare).out?.claim.pr, 7);
});
