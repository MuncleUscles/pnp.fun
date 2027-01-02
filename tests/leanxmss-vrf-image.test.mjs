import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {execFileSync} from 'node:child_process';
import {FULL_LEAN,LEANXMSS_VRF_PREFIXES,LEANXMSS_VRF_V7_LIBRARIES} from '../src/full-lean.mjs';

const dockerfile=fs.readFileSync('github/LeanXmssVrf.Dockerfile','utf8');
const workflow=fs.readFileSync('.github/workflows/publish-leanxmss-vrf-v7.yml','utf8');
const stages=dockerfile.split(/^FROM /m).slice(1).map(s=>'FROM '+s);
const [checkers,runtime]=stages;
const python=JSON.parse(execFileSync('python3',['-B','-c',
 "import sys,json;sys.path.insert(0,'lean');from full_lean.bundle import *;from full_lean import bundle as b;"+
 'print(json.dumps([b.LEANXMSS_VRF_V7_LIBRARIES,b.LEANXMSS_VRF_V7_MANIFEST_PINS,b.LEANXMSS_VRF_PREFIXES]))'],{encoding:'utf8'}));

test('JavaScript and Python agree on the leanxmss-vrf stack and its import roots',()=>{
 assert.deepEqual(python[0],LEANXMSS_VRF_V7_LIBRARIES);
 assert.deepEqual(python[2].map(p=>p+'.'),LEANXMSS_VRF_PREFIXES);
 assert.equal(FULL_LEAN.leanXmssVrfV7Libraries,LEANXMSS_VRF_V7_LIBRARIES);
});

test('the image reuses the reviewed checker stage of the pq-theory image unchanged',()=>{
 const precedent=fs.readFileSync('github/PqTheoryWave2.Dockerfile','utf8').split(/^FROM /m).slice(1).map(s=>'FROM '+s);
 assert.equal(stages.length,2);
 assert.equal(checkers,precedent[0]);
 assert.equal(runtime.split('\n')[0],precedent[1].split('\n')[0]);
 for(const stage of stages)
  assert.equal(stage.match(/curl --fail/g).length,stage.match(/sha256sum --check$|sha256sum --check \\$/gm).length);
 assert.match(runtime,/WORKDIR \/opt\/full-lean\nUSER 65534:65534\n$/);
});

test('the image checks the workspace commit, the assembly hashes and every manifest package',()=>{
 assert.ok(runtime.includes(`test "$(git rev-parse HEAD)" = ${FULL_LEAN.leanXmssVrfCommit}`));
 assert.ok(runtime.includes('cd formal/verified_asm && sha256sum --check --strict SHA256SUMS'));
 assert.equal(python[1].length,15);
 const checked=[...runtime.matchAll(/git -C \.lake\/packages\/(\w+) rev-parse HEAD\)" = ([a-f0-9]{40})/g)].map(m=>[m[1],m[2]]);
 assert.deepEqual(checked,python[1]);
});

test('build targets are explicit, exclude the sorry challenge libraries, and fail on sorry',()=>{
 const targets=[...runtime.matchAll(/lake build ([\s\S]*?)2>&1/g)].flatMap(m=>m[1].replace(/\\\n/g,' ').trim().split(/\s+/));
 assert.deepEqual(targets,['VCVio','QuantumFoundations','PolyFun','@leanxmss/leanXMSS',
  'EthXmssSpec','EthXmssModelBase','EthXmssModelX64Code','EthXmssModelArmCode','EthXmssStatements','EthXmssFastElaborators','EthXmssProofs',
  'EthVrfSpec','EthVrfAsmX64','EthVrfAsmArm','EthVrfStatements','EthVrfProofs']);
 const guard=runtime.match(/! grep -q "([^"]+)"/g);
 assert.equal(guard.length,2);
 // Lean 4.36 prints the word in backticks; older releases used straight quotes.
 for(const line of ["declaration uses `sorry`","declaration uses 'sorry'"])
  for(const g of guard)assert.match(line,new RegExp(g.match(/"(.+)"/)[1]));
 assert.ok(runtime.includes("m.startswith(('EthXmss/Challenge/', 'EthVRF/Challenge/', 'Tests/'))"));
});

test('the workflow publishes only the new image, from main, by digest',()=>{
 assert.match(workflow,/branches: \[main\]\n    paths:\n      - github\/LeanXmssVrf\.Dockerfile\n      - \.github\/workflows\/publish-leanxmss-vrf-v7\.yml\n  workflow_dispatch:/);
 assert.ok(workflow.includes('-f github/LeanXmssVrf.Dockerfile'));
 assert.deepEqual([...new Set(workflow.match(/open-math-[a-z0-9-]+/g))],['open-math-leanxmss-vrf-v7']);
 assert.ok(workflow.includes('@sha256:[a-f0-9]{64}$'));
 assert.doesNotMatch(workflow,/verified-ethereum|Wave 2|wave2/i);
});
