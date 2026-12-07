import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';

const protocolCommit='6'.repeat(40);
const allFiles=['research.yml','federation.yml','preverify.yml','verify-readiness.yml'];
const ratchetOnly={version:8,checker:'equivalence-ratchet-v1'};
const DISK='sudo rm -rf /usr/share/dotnet /usr/local/lib/android /opt/ghc /opt/hostedtoolcache/CodeQL\n          df -h /';

function renderPolicy(policy,t){
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'open-workflow-v7-'));
 t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
 fs.mkdirSync(path.join(directory,'.open-math'));
 fs.writeFileSync(path.join(directory,'.open-math/open.json'),JSON.stringify({schemaVersion:5,id:'demo-track',
  policy:{path:'.open-math/open-policy.json'},protocol:{repository:'MuncleUscles/pnp.fun',commit:protocolCommit}}));
 fs.writeFileSync(path.join(directory,'.open-math/open-policy.json'),JSON.stringify(policy));
 const out=JSON.parse(execFileSync(process.execPath,['scripts/render-open-workflows.mjs',directory,protocolCommit],{encoding:'utf8',stdio:'pipe'}));
 return {out,read:name=>fs.readFileSync(path.join(directory,'.github/workflows',name),'utf8')};
}
const timeouts=text=>[...text.matchAll(/timeout-minutes: (\d+)/g)].map(m=>Number(m[1]));
const diskSteps=text=>(text.match(/- name: Free runner disk space/g)||[]).length;
const cleanupBeforeBuild=/- name: Free runner disk space\n(?:        if: [^\n]+\n)?        run: \|\n          sudo rm -rf [^\n]+\n          df -h \/\n      - name: [^\n]+\n(?:        working-directory: protocol\n)?(?:        if: [^\n]+\n)?        run: bash github\/build-full-lean-v7\.sh/;

test('renders preverify and verify-readiness for Policy v6 and v7',t=>{
 for(const version of [6,7]){
  const {out,read}=renderPolicy({version},t);
  // Lean v7 tracks also render the hosted Open-Mathematics-Check preflight.
  assert.deepEqual(out.files,version===7?['research.yml','federation.yml','preflight.yml','preverify.yml','verify-readiness.yml']:allFiles);
  const preverify=read('preverify.yml'),readiness=read('verify-readiness.yml');
  assert.match(preverify,/run: node github\/open-preverify\.mjs --prepare/);
  assert.match(preverify,/run: node github\/open-preverify\.mjs --verify/);
  assert.match(preverify,new RegExp('ref: '+protocolCommit));
  assert.match(preverify,/uses: actions\/upload-artifact@/);
  assert.match(readiness,/check-verifier\.py \.\.\/problem/);
  assert.match(readiness,new RegExp('ref: '+protocolCommit));
  assert.match(readiness,/^name: demo-track Lean v/);
  const script=version===7?'build-full-lean-v7[.]sh':'build-full-lean[.]sh';
  for(const text of [preverify,readiness])assert.match(text,new RegExp('run: bash github/'+script+'\\n'));
 }
});

test('STUDIO_API_KEY reaches select, worker, batch-drain and preverify steps on every policy',t=>{
 for(const policy of [{version:6},{version:7},{version:8},ratchetOnly]){
  const {read}=renderPolicy(policy,t);
  for(const script of ['open-select','open-worker','open-batch-drain']){
   const step=read('research.yml').match(new RegExp('run: node github/'+script+'[.]mjs\\n        env:\\n((?:          [^\\n]+\\n)+)'));
   assert.ok(step,script+' step');
   assert.match(step[1],/STUDIO_API_KEY: \$\{\{ secrets\.STUDIO_API_KEY \}\}/);
  }
  assert.equal((read('preverify.yml').match(/STUDIO_API_KEY: \$\{\{ secrets\.STUDIO_API_KEY \}\}/g)||[]).length,2);
 }
});

test('Policy v7 timeouts are widened; Policy v6 timeouts are unchanged',t=>{
 const v6=renderPolicy({version:6},t).read,v7=renderPolicy({version:7},t).read,v8=renderPolicy({version:8},t).read;
 assert.deepEqual(timeouts(v6('research.yml')),[50,20]);
 assert.deepEqual(timeouts(v6('preverify.yml')),[40]);
 assert.deepEqual(timeouts(v6('verify-readiness.yml')),[45]);
 assert.deepEqual(timeouts(v6('federation.yml')),[30]);
 assert.deepEqual(timeouts(v7('research.yml')),[65,20]);
 assert.deepEqual(timeouts(v7('preverify.yml')),[55]);
 assert.deepEqual(timeouts(v7('verify-readiness.yml')),[60]);
 assert.deepEqual(timeouts(v8('preflight.yml')),[55]);
 assert.deepEqual(timeouts(v7('federation.yml')),[30]);
});

test('free-disk step precedes every Lean v7 build and is absent on v6 and ratchet-only tracks',t=>{
 for(const version of [7,8]){
  const {read}=renderPolicy({version},t);
  for(const file of ['research.yml','preverify.yml','verify-readiness.yml',...(version===8?['preflight.yml']:[])]){
   const text=read(file);
   assert.equal(diskSteps(text),1,file);
   assert.equal((text.match(/run: bash github\/build-full-lean-v7\.sh/g)||[]).length,1,file);
   assert.match(text,cleanupBeforeBuild,file+' cleanup must immediately precede the build step');
   assert.ok(text.includes(DISK),file+' exact cleanup commands');
   assert.doesNotMatch(text,/docker system prune/);
  }
 }
 for(const policy of [{version:6},ratchetOnly]){
  const {read,out}=renderPolicy(policy,t);
  for(const file of out.files)assert.equal(diskSteps(read(file)),0,JSON.stringify(policy)+' '+file);
 }
 const {out,read}=renderPolicy(ratchetOnly,t);
 assert.ok(!out.files.includes('verify-readiness.yml'));
 assert.doesNotMatch(read('preverify.yml'),/build-full-lean/);
 assert.match(read('preverify.yml'),/build-ratchet-v1\.sh/);
});
