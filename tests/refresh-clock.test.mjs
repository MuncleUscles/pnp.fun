import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';

const yaml=fs.readFileSync('.github/workflows/refresh-clock.yml','utf8');

// The shell of the step with this name, as GitHub would run it.
function script(name){
 const lines=yaml.split('\n'),at=lines.findIndex(line=>line.trim()==='name: '+name||line.trim()==='- name: '+name);
 assert.notEqual(at,-1,name);
 const run=lines.findIndex((line,index)=>index>at&&line.trim()==='run: |');
 const indent=lines[run].indexOf('run:')+2,body=[];
 for(const line of lines.slice(run+1)){
  if(line.trim()&&line.search(/\S/)<indent)break;
  body.push(line.slice(indent));
 }
 return body.join('\n');
}

// Run a step with `gh` and `sleep` replaced, and report what `gh` was asked to do.
function runStep(name,{env={},gh}){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'refresh-clock-'));
 try{
  const log=path.join(dir,'gh.log'),output=path.join(dir,'output');
  fs.writeFileSync(output,'');
  fs.writeFileSync(path.join(dir,'gh'),'#!/bin/bash\necho "$*" >> "$GH_LOG"\n'+gh+'\n',{mode:0o755});
  fs.writeFileSync(path.join(dir,'sleep'),'#!/bin/bash\nexit 0\n',{mode:0o755});
  const result=spawnSync('bash',['-e','-c',script(name)],{encoding:'utf8',env:{PATH:dir+':'+process.env.PATH,GH_LOG:log,
   GITHUB_OUTPUT:output,GITHUB_REPOSITORY:'example/site',GITHUB_RUN_ID:'7',...env}});
  return {status:result.status,stdout:result.stdout,calls:fs.existsSync(log)?fs.readFileSync(log,'utf8').trim().split('\n'):[],
   output:fs.readFileSync(output,'utf8')};
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
}

const TICK='Start the next wait, then refresh the site',GUARD='Start a wait only when none is running';
const held=()=>({WAIT_BEGAN:String(Math.floor(Date.now()/1000)-3300)});

test('the clock holds no permission outside its two jobs and runs no code from the repository',()=>{
 assert.match(yaml,/^permissions: \{\}$/m);
 assert.equal(yaml.match(/actions: write/g).length,1);
 assert.match(yaml,/  tick:[\s\S]*environment: refresh-clock[\s\S]*permissions:\n      actions: write/);
 assert.match(yaml,/  guard:[\s\S]*?permissions:\n      actions: read\n/);
 assert.doesNotMatch(yaml,/uses:|secrets\.|contents:|pull_request|\n  push:/);
 assert.match(yaml,/on:\n  workflow_dispatch:\n  schedule:\n    - cron: /);
 assert.match(yaml,/concurrency:\n      group: refresh-clock\n      cancel-in-progress: false/);
});

test('a run held for its wait starts the next wait before checking whether to refresh the site',()=>{
 const result=runStep(TICK,{env:held(),gh:'exit 0'});
 assert.equal(result.status,0);
 assert.equal(result.calls.length,3);
 assert.equal(result.calls[0],'workflow run refresh-clock.yml --repo example/site --ref main');
 assert.match(result.calls[1],/^api repos\/example\/site\/actions\/workflows\/pages\.yml\/runs\?branch=main&per_page=100 --jq /);
 assert.equal(result.calls[2],'workflow run pages.yml --repo example/site --ref main');
});

test('site refresh is skipped until at least 150 minutes have elapsed since the last non-push pages run',()=>{
 const now=Math.floor(Date.now()/1000);
 for(const ageSeconds of [3300,6600]){
  const skipped=runStep(TICK,{env:held(),gh:`case "$*" in api\\ *) echo ${now-ageSeconds};; esac`});
  assert.equal(skipped.status,0);
  assert.deepEqual(skipped.calls.filter(c=>c.startsWith('workflow run ')),['workflow run refresh-clock.yml --repo example/site --ref main']);
  assert.match(skipped.stdout,/::notice::Skipping site refresh;/);
 }
 const due=runStep(TICK,{env:held(),gh:`case "$*" in api\\ *) echo ${now-9900};; esac`});
 assert.equal(due.status,0);
 assert.deepEqual(due.calls.filter(c=>c.startsWith('workflow run ')),[
  'workflow run refresh-clock.yml --repo example/site --ref main',
  'workflow run pages.yml --repo example/site --ref main',
 ]);
 // If the lookup fails, still trigger pages.yml rather than stopping refreshes.
 const lookupFailed=runStep(TICK,{env:held(),gh:'case "$*" in api\\ *) exit 1;; esac'});
 assert.equal(lookupFailed.status,0);
 assert.deepEqual(lookupFailed.calls.filter(c=>c.startsWith('workflow run ')),[
  'workflow run refresh-clock.yml --repo example/site --ref main',
  'workflow run pages.yml --repo example/site --ref main',
 ]);
});

test('a run that was not held starts nothing, so a missing wait timer cannot loop',()=>{
 const result=runStep(TICK,{env:{WAIT_BEGAN:String(Math.floor(Date.now()/1000)-60)},gh:'exit 0'});
 assert.equal(result.status,1);
 assert.deepEqual(result.calls,[]);
 assert.match(result.stdout,/::error::The refresh-clock environment did not hold this run/);
});

test('a start that fails is tried three times, and the site is still refreshed',()=>{
 const result=runStep(TICK,{env:held(),gh:'case "$*" in *workflow\\ run\\ refresh-clock.yml*) exit 1;; esac'});
 assert.equal(result.status,1);
 assert.equal(result.calls.filter(call=>call.startsWith('workflow run refresh-clock.yml')).length,3);
 assert.equal(result.calls.filter(call=>call.startsWith('workflow run pages.yml')).length,1);
 const recovered=runStep(TICK,{env:held(),gh:'[ "$(wc -l < "$GH_LOG")" -gt 1 ]'});
 assert.equal(recovered.status,0);
 assert.equal(recovered.calls.filter(call=>call.startsWith('workflow run ')).length,3);
});

test('only one run waits at a time',()=>{
 const alone=runStep(GUARD,{gh:'echo 0'});
 assert.equal(alone.status,0);
 assert.match(alone.output,/^start=true\nbegan=\d+\n$/);
 assert.match(alone.calls[0],/^api repos\/example\/site\/actions\/workflows\/refresh-clock\.yml\/runs\?status=waiting&per_page=20 --jq .*select\(\.id != 7\)/);
 const second=runStep(GUARD,{gh:'echo 1'});
 assert.match(second.output,/^start=false\nbegan=\d+\n$/);
 // A lookup that fails must not stop the chain's own next run.
 assert.match(runStep(GUARD,{gh:'exit 1'}).output,/^start=true\n/);
});
