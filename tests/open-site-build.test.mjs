import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {buildOpenSite,parseOpenSiteArgs,publishedFeedRows,publishesAttribution,lastPublishedAttribution} from '../scripts/build-open-site.mjs';
import {PublishedDataUnavailable} from '../scripts/published-data.mjs';
import {otherTrackContracts} from '../public/open/problem-directory.mjs';
import {initiativeIds} from '../public/open/initiative-activity.mjs';
import deployments from '../public/open/wallet-tracks.json' with {type:'json'};
import {sha256} from '../src/open-research.mjs';

const json=value=>JSON.stringify(value,null,2)+'\n';
function fixture(t,repository='Owner/problem'){
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'open-site-build-'));
 t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
 const protocol=path.join(directory,'protocol'),renderer=path.join(directory,'renderer'),problem=path.join(directory,'problem'),output=path.join(directory,'site');
 const write=(base,name,text)=>{const file=path.join(base,name);fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,text);};
 const git=(base,...args)=>execFileSync('git',args,{cwd:base,encoding:'utf8',stdio:['ignore','pipe','pipe'],env:{...process.env,GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1'}}).trim();
 const commit=base=>{git(base,'init','-q');git(base,'add','.');git(base,'-c','user.name=Test','-c','user.email=test@example.invalid','-c','commit.gpgsign=false','-c','core.hooksPath=/dev/null','commit','-qm','Isolated build fixture');return git(base,'rev-parse','HEAD');};
 const contract='# Protocol fixture; not a deployed contract.\n';
 write(protocol,'contracts/research_v5.py',contract);
 write(protocol,'scripts/capture-open-ledger.mjs',`import fs from 'node:fs';\nfs.writeFileSync(process.argv[3],JSON.stringify({fixture:true,capturedBy:'active-protocol',cwd:process.cwd(),problem:process.argv[2]}));\n`);
 const protocolCommit=commit(protocol);
 write(renderer,'LICENSE','Test license text');
 write(renderer,'public/open/index.html','<!doctype html><link rel="stylesheet" href="style.css"><script type="module" src="app.js"></script>');
 write(renderer,'public/open/terms.html','<!doctype html><title>Terms of Service</title>');
 write(renderer,'public/open/style.css','body{color:black}');
 write(renderer,'public/open/favicon.svg','<svg xmlns="http://www.w3.org/2000/svg"/>');
 write(renderer,'public/open/assets/fixture.txt','Static presentation asset');
 write(renderer,'public/open/bounties.json','{"schema":"pnp-ecosystem-bounties.v1"}\n');
 write(renderer,'public/open/blueprints/leanpcs-8288-privacy.blueprint.json','{"id":"leanpcs-8288-privacy"}\n');
 write(renderer,'public/open/initiative-page.mjs','/* Standalone page fixture */');
 write(renderer,'public/open/app.mjs','document.title="Read-only renderer";');
 write(renderer,'scripts/capture-open-ledger.mjs','throw Error("Renderer must not capture a protocol snapshot");');
 const rendererCommit=commit(renderer);
 const policy={version:5,problem:'p-vs-np',repository,branch:'research',objective:'Explore useful research toward either answer to the P versus NP problem.',
  toolchain:'lean4:4.19.0',allowed_axioms:['propext','Quot.sound'],admission:'open',notes:'Submitted statements and contributions require independent evidence and review.'};
 const policyHash=sha256(json(policy));
 const descriptor={schemaVersion:5,id:'p-vs-np',repository:policy.repository,branch:'research',configBranch:'main',protocol:{repository:'Owner/protocol',commit:protocolCommit},policy:{path:'.open-math/open-policy.json',sha256:policyHash}};
 const address=digit=>'0x'+digit.repeat(40);
 const deployment={protocolVersion:5,problem:'p-vs-np',repository:policy.repository,branch:'research',chainId:61999,contract:address('1'),codeHash:sha256(contract),
  verifier:address('2'),executor:address('3'),origin:'https://example.invalid',windowSeconds:300,minimumGitHubAccountAgeDays:30,appId:1,verifierAppId:2,legacyLedgers:[],policyHash};
 write(problem,'.open-math/open-policy.json',json(policy));write(problem,'.open-math/open.json',json(descriptor));write(problem,'.open-math/open-deployment.json',json(deployment));
 return {protocol,renderer,problem,output,protocolCommit,rendererCommit,descriptor,write,git};
}

test('site arguments support an independent pinned protocol checkout without ambiguous modes',()=>{
 assert.deepEqual(parseOpenSiteArgs(['problem','site','--snapshot','--protocol-checkout','../protocol'],{actions:true}),
  {directory:'problem',destination:'site',snapshot:true,preview:false,protocolCheckout:'../protocol'});
 assert.equal(parseOpenSiteArgs(['problem','site','--protocol-checkout','../protocol','--snapshot']).snapshot,true);
 for(const options of [[],['problem'],['problem','site','--unknown'],['problem','site','--protocol-checkout'],
  ['problem','site','--protocol-checkout','--snapshot'],['problem','site','--snapshot','--snapshot'],['problem','site','--snapshot','--preview'],
  ['problem','site','--protocol-checkout','a','--protocol-checkout','b'],['problem','site','--preview','--protocol-checkout','a']]){
  assert.throws(()=>parseOpenSiteArgs(options,{actions:false}),/Usage:/);
 }
 assert.throws(()=>parseOpenSiteArgs(['problem','site','--preview'],{actions:true}),/Usage:/);
 assert.deepEqual(parseOpenSiteArgs(['problem','site','--published','../last-deploy','--protocol-checkout','../protocol'],{actions:true}),
  {directory:'problem',destination:'site',snapshot:false,preview:false,published:'../last-deploy',protocolCheckout:'../protocol'});
 for(const options of [['--published'],['--published','--snapshot'],['--published','a','--snapshot'],['--snapshot','--published','a'],
  ['--published','a','--published','b'],['--published','a','--preview'],['--preview','--published','a']]){
  assert.throws(()=>parseOpenSiteArgs(['problem','site',...options],{actions:false}),/Usage:/);
 }
});

test('separate presentation release preserves agent and problem protocol pins and captures only with active tools',async t=>{
 const f=fixture(t);
 const result=await buildOpenSite({directory:f.problem,destination:f.output,snapshot:true,protocolCheckout:f.protocol},{rendererRoot:f.renderer});
 const data=JSON.parse(fs.readFileSync(path.join(f.output,'problem.json'))),agent=JSON.parse(fs.readFileSync(path.join(f.output,'agent.json'))),snapshot=JSON.parse(fs.readFileSync(path.join(f.output,'ledger-snapshot.json')));
 const page=fs.readFileSync(path.join(f.output,'index.html'),'utf8');
 assert.ok(page.includes(`href="style.css?v=${f.rendererCommit}"`));
 assert.ok(page.includes(`src="app.js?v=${f.rendererCommit}"`));
 assert.match(fs.readFileSync(path.join(f.output,'terms.html'),'utf8'),/Terms of Service/);
 assert.notEqual(f.rendererCommit,f.protocolCommit);
 assert.equal(fs.readFileSync(path.join(f.output,'LICENSE.txt'),'utf8'),'Test license text');
 assert.deepEqual(data.descriptor,f.descriptor);assert.deepEqual(agent.protocol,f.descriptor.protocol);
 assert.deepEqual(data.presentation,{commit:f.rendererCommit,protocolCommit:f.protocolCommit,readOnly:false,walletActions:["submit","request_retry","appealTransaction"]});
 assert.equal(data.preview,false);assert.equal(result.mode,'live-native-read');
 assert.deepEqual(snapshot,{fixture:true,capturedBy:'active-protocol',cwd:fs.realpathSync(f.protocol),problem:f.problem});
 assert.match(fs.readFileSync(path.join(f.output,'app.js'),'utf8'),/Read-only renderer/);
 assert.equal(fs.readFileSync(path.join(f.output,'assets/fixture.txt'),'utf8'),'Static presentation asset');
});

test('public agent discovery lists separate guides and Studio destinations without a global signing target',async t=>{
 const f=fixture(t,'MuncleUscles/p-vs-np');
 await buildOpenSite({directory:f.problem,destination:f.output,protocolCheckout:f.protocol},{rendererRoot:f.renderer});
 const load=name=>JSON.parse(fs.readFileSync(path.join(f.output,name)));
 const index=load('agent.json'), previous=load('agents/p-vs-np.json');
 assert.deepEqual(index.tracks.map(track=>track.id).sort(),['keccak-proving','p-vs-np','post-quantum-signatures','pq-evm-blueprints','pq-ratchets','verified-ethereum','yang-mills']);
 assert.equal(index.liveContract,undefined);
 const initiativeHtml=fs.readFileSync(path.join(f.output,'ethpq/index.html'),'utf8');
 assert.ok(fs.readFileSync(path.join(f.output,'ethereum-pq/index.html'),'utf8').includes('url=https://ethpq.org/'));
 assert.ok(initiativeHtml.includes('og:image'));
 assert.ok(initiativeHtml.includes('/ethereum-pq/bounties.json'));
 // ethpq.org serves the blueprint index itself; the address it had on pnp.fun forwards there, fragment kept.
 const researchHtml=fs.readFileSync(path.join(f.output,'ethpq/research/index.html'),'utf8');
 assert.ok(researchHtml.includes('href="../blueprints/#') && !researchHtml.includes('pnp.fun/open/blueprints/#') && !initiativeHtml.includes('pnp.fun/open/blueprints/#'));
 const blueprintsPage=fs.readFileSync(path.join(f.output,'ethpq/blueprints/index.html'),'utf8');
 assert.ok(blueprintsPage.includes('<link rel="canonical" href="https://ethpq.org/blueprints/">'));
 const blueprintsMoved=fs.readFileSync(path.join(f.output,'open/blueprints/index.html'),'utf8');
 assert.ok(blueprintsMoved.includes("location.replace('https://ethpq.org/blueprints/'+location.hash)") && !blueprintsMoved.includes('theme-ethpq'));
 // The research page names each track in a line: its problem page, repository and contributor guide.
 assert.ok(researchHtml.includes('<li id="track-pq-evm-blueprints"><a href="../app/#/problems/pq-evm-blueprints">') && researchHtml.includes('href="https://github.com/MuncleUscles/pq-evm-blueprints/blob/main/AGENTS.md"'));
 assert.equal(JSON.parse(fs.readFileSync(path.join(f.output,'ethereum-pq/bounties.json'),'utf8')).schema,'pnp-ecosystem-bounties.v1');
 assert.equal(JSON.parse(fs.readFileSync(path.join(f.output,'open/blueprints/leanpcs-8288-privacy.blueprint.json'),'utf8')).id,'leanpcs-8288-privacy');
 assert.equal(JSON.parse(fs.readFileSync(path.join(f.output,'blueprints/leanpcs-8288-privacy.blueprint.json'),'utf8')).id,'leanpcs-8288-privacy');
 const llmsRoot=fs.readFileSync(path.join(f.output,'llms.txt'),'utf8');
 const llmsOpen=fs.readFileSync(path.join(f.output,'open/llms.txt'),'utf8');
 assert.equal(llmsRoot,llmsOpen);
 // ethpq.org serves the same agent directory, llms.txt and changelog as pnp.fun.
 assert.equal(fs.readFileSync(path.join(f.output,'ethpq/llms.txt'),'utf8'),llmsRoot);
 assert.deepEqual(load('ethpq/agent.json'),index);
 assert.deepEqual(load('ethpq/changelog.json'),load('changelog.json'));
 assert.ok(llmsRoot.includes('https://pnp.fun/ethereum-pq/bounties.json'));
 assert.ok(llmsRoot.includes('https://pnp.fun/open/blueprints/leanpcs-8288-privacy.blueprint.json'));
 assert.equal(index.changelog, 'https://pnp.fun/changelog.json');
 // The newest entry names only the initiative tracks it actually changes, live or launch pending.
 { const known=[...index.initiatives[0].tracks,...index.initiatives[0].pendingTracks.map(track=>track.id)],newest=load('changelog.json').entries[0].tracks; assert.ok(newest.length>0&&newest.every(id=>known.includes(id)),newest.join()); }
 for(const id of index.initiatives[0].tracks) {
  // The home page offers each track as an assignment; the research page names it in a line, with its problem page and guide.
  assert.ok(initiativeHtml.includes('<option value="'+id+'">')&&researchHtml.includes('<li id="track-'+id+'"><a href="../app/#/problems/'+id+'">')&&researchHtml.includes('href="https://github.com/MuncleUscles/'+id+'/blob/main/AGENTS.md"'));
  assert.ok(initiativeHtml.includes('gh pr list -R MuncleUscles/'+id+' --state open --base research'));
 }
 assert.ok(initiativeHtml.includes('Selection rule for balanced coverage'));
 // pq-ratchets is deployed: listed with its ledger and intake, no track is launch pending.
 assert.deepEqual(index.initiatives[0].pendingTracks,[]);
 { const ratchets=index.tracks.find(track=>track.id==='pq-ratchets'); assert.ok(index.initiatives[0].tracks.includes('pq-ratchets'));
   assert.deepEqual([ratchets.ledger,ratchets.intake],['0xb8b9102Db3777C43113046E4470e33e5fa358A53','0x83175B17e3203FE2fe739B1045aAB9Bf0d2dC9eE']); }
 assert.ok(!llmsRoot.includes('## Opening Tracks (Launch Pending, Not Yet Deployed)')&&llmsRoot.includes('## Ratchet Workflow (pq-ratchets, No Lean)')&&llmsRoot.includes('pnp ratchet-init TARGET_ID'));
 assert.ok(researchHtml.includes('<li id="track-pq-ratchets">')&&!(initiativeHtml+researchHtml).includes('class="track-pending"'));
 assert.equal(index.network.chainId,61999);
 assert.equal(index.network.rpc,'https://studio.genlayer.com/api');
 assert.equal(new Set(index.tracks.map(track=>track.intake)).size,7);
 assert.equal(new Set(index.tracks.map(track=>track.ledger)).size,7);
 for(const track of index.tracks){
  assert.ok(track.guide.endsWith('/'+track.id+'/blob/main/AGENTS.md'));
  assert.ok(track.instructions.endsWith('/'+track.id+'/main/AGENTS.md'));
  assert.ok(track.protocolConfig.endsWith('/'+track.id+'/main/.open-math/open.json'));
 }
 assert.equal(previous.version,5);
 assert.deepEqual(previous.protocol,f.descriptor.protocol);
 assert.equal(previous.liveContract,load('problem.json').deployment.contract);
});

test('wrong or modified active tools are rejected before site output or snapshot execution',async t=>{
 const f=fixture(t);
 await assert.rejects(buildOpenSite({directory:f.problem,destination:f.output,protocolCheckout:f.renderer},{rendererRoot:f.renderer}),/pinned protocol commit/);
 assert.equal(fs.existsSync(f.output),false);
 f.write(f.protocol,'contracts/research_v5.py','# Changed source\n');
 await assert.rejects(buildOpenSite({directory:f.problem,destination:f.output,snapshot:true,protocolCheckout:f.protocol},{rendererRoot:f.renderer}));
 assert.equal(fs.existsSync(f.output),false);
});

test('a clean active protocol does not authorize uncommitted renderer code',async t=>{
 const f=fixture(t);
 f.write(f.renderer,'unreviewed.mjs','throw Error("unreviewed");');
 await assert.rejects(buildOpenSite({directory:f.problem,destination:f.output,protocolCheckout:f.protocol},{rendererRoot:f.renderer}),/Untracked files in trusted renderer/);
 assert.equal(fs.existsSync(f.output),false);
 fs.unlinkSync(path.join(f.renderer,'unreviewed.mjs'));f.write(f.renderer,'public/open/app.mjs','document.title="Uncommitted change";');
 await assert.rejects(buildOpenSite({directory:f.problem,destination:f.output,protocolCheckout:f.protocol},{rendererRoot:f.renderer}));
 assert.equal(fs.existsSync(f.output),false);
});

test('a presentation build without capture removes any obsolete published snapshot',async t=>{
 const f=fixture(t);f.write(f.output,'ledger-snapshot.json','{"stale":true}');
 await buildOpenSite({directory:f.problem,destination:f.output,protocolCheckout:f.protocol},{rendererRoot:f.renderer});
 assert.equal(fs.existsSync(path.join(f.output,'ledger-snapshot.json')),false);
});

test('dashboard retries a changing account ledger and keeps the original dated fallback only on repeated movement',async()=>{
 const {publishAccountSnapshot}=await import('../scripts/build-open-site.mjs');
 const changed=()=>{throw Error('GitHub account ledger: account or source state changed during capture');};
 let calls=0;
 const fresh=await publishAccountSnapshot(()=>++calls===1?changed():'fresh',()=>assert.fail('unnecessary fallback'));
 assert.equal(fresh,'fresh');
 assert.equal(calls,2);
 const previous={completedAt:'2026-12-03T11:00:00Z'};
 assert.equal(await publishAccountSnapshot(changed,()=>previous),previous);
 await assert.rejects(publishAccountSnapshot(()=>{throw Error('account count mismatch');},()=>assert.fail('invalid ledger must fail')),/count mismatch/);
});

const emptyFeed=id=>({ledger:deployments[id].ledger,count:'0',points:{},earned:'0',upstream:'0',checkedAt:'2026-12-04T17:00:00Z',offset:0,rows:[]});
const lastDeploy=()=>({
 files:{'ledger-snapshot.json':'{"capturedBy":"an earlier deploy"}\n','contribution-archive.json':'{"version":1,"tracks":{}}'},
 trackActivity:Object.fromEntries(Object.keys(otherTrackContracts).map(id=>[id,emptyFeed(id)])),archive:{version:1,tracks:{}},
 initiativeActivity:{version:2,checkedAt:'2026-12-04T17:00:00Z',tracks:Object.fromEntries(initiativeIds.map(id=>[id,{ledger:deployments[id].ledger,policy:deployments[id].policy,rows:[]}]))},
 trackFederations:{},profileLabels:[],progress:undefined,
});

test('a push republishes the data of the last deploy without running the capture or reading a ledger',async t=>{
 const f=fixture(t,'MuncleUscles/p-vs-np'),asked=[];
 // Any request would be a ledger or profile read; a build from the last deploy makes none.
 t.mock.method(globalThis,'fetch',async url=>assert.fail('unexpected request to '+url));
 const result=await buildOpenSite({directory:f.problem,destination:f.output,published:'../last-deploy',protocolCheckout:f.protocol},
  {rendererRoot:f.renderer,publishedData:options=>{asked.push(options);return lastDeploy();}});
 assert.equal(result.data,'last-deploy');assert.equal(result.mode,'live-native-read');
 assert.equal(asked.length,1);assert.equal(asked[0].directory,'../last-deploy');
 assert.deepEqual(asked[0].trackIds,Object.keys(otherTrackContracts));assert.equal(asked[0].problem.descriptor.id,'p-vs-np');
 const text=name=>fs.readFileSync(path.join(f.output,name),'utf8');
 assert.equal(text('ledger-snapshot.json'),'{"capturedBy":"an earlier deploy"}\n');
 assert.equal(text('contribution-archive.json'),'{"version":1,"tracks":{}}');
 // The carried-over activity is republished unchanged, plus the fresh whatsNew block for returning agents.
 const {whatsNew,...activity}=JSON.parse(text('ethereum-pq/activity.json'));
 assert.deepEqual(activity,lastDeploy().initiativeActivity);
 assert.deepEqual(whatsNew.activeEthpqTracks.map(track=>track.id).sort(),[...initiativeIds].sort());
 const data=JSON.parse(text('problem.json'));
 assert.deepEqual(data.trackActivity,lastDeploy().trackActivity);
 assert.equal(data.presentation.commit,f.rendererCommit);
 assert.ok(text('ethpq/index.html').includes('datetime="2026-12-04T17:00:00.000Z"'));
});

test('when the last deploy’s data cannot be republished the build captures again',async t=>{
 // Only pnp.fun keeps its last deploy; any other site reads its ledger.
 const f=fixture(t),log=t.mock.method(console,'log',()=>{});
 const result=await buildOpenSite({directory:f.problem,destination:f.output,published:'../last-deploy',protocolCheckout:f.protocol},
  {rendererRoot:f.renderer,publishedData:()=>assert.fail('another site has no last deploy to read')});
 assert.equal(result.data,'ledger-read');
 assert.equal(JSON.parse(fs.readFileSync(path.join(f.output,'ledger-snapshot.json'))).capturedBy,'active-protocol');
 assert.match(log.mock.calls[0].arguments[0],/Reading the ledgers, because the last deploy’s data cannot be republished: only pnp\.fun keeps its last deploy/);
});

test('a fault while reading the last deploy’s data stops the build before any output',async t=>{
 const f=fixture(t,'MuncleUscles/p-vs-np');
 await assert.rejects(buildOpenSite({directory:f.problem,destination:f.output,published:'../last-deploy',protocolCheckout:f.protocol},
  {rendererRoot:f.renderer,publishedData:()=>{throw TypeError('unexpected fault');}}),/unexpected fault/);
 assert.equal(fs.existsSync(f.output),false);
 await assert.rejects(buildOpenSite({directory:f.problem,destination:f.output,published:'../last-deploy',snapshot:true,protocolCheckout:f.protocol},{rendererRoot:f.renderer}),/Usage:/);
 assert.ok(new PublishedDataUnavailable('x') instanceof Error);
});

test('saved feed rows are offered only for the ledger they were read from',()=>{
 const id=Object.keys(otherTrackContracts)[0],rows=[{id:'a'}];
 assert.equal(publishedFeedRows({trackActivity:{[id]:{ledger:deployments[id].ledger,rows}}},id),rows);
 assert.deepEqual(publishedFeedRows({trackActivity:{[id]:{ledger:deployments['p-vs-np'].ledger,rows}}},id),[]);
 assert.deepEqual(publishedFeedRows(null,id),[]);
 assert.deepEqual(publishedFeedRows({trackActivity:{}},id),[]);
});

test('a ResearchV6 track publishes no attribution snapshot; the others do',()=>{
 assert.equal(publishesAttribution({protocolVersion:6}),false);
 assert.equal(publishesAttribution({protocolVersion:5}),true);
 assert.equal(publishesAttribution({}),true);
});

test('a refused attribution capture keeps the last published copy, byte for byte, only while it still validates',async()=>{
 const problem={federation:true},text='{"accounts":{"rows":[{"github_author_id":"7"}]}}\n',asked=[];
 const page=(body,ok=true)=>async(url,options)=>{asked.push([url,options.signal instanceof AbortSignal]);return {ok,text:async()=>body};};
 const validate=(snapshot,against)=>{assert.equal(against,problem);return snapshot;};
 const kept=await lastPublishedAttribution('keccak-proving',problem,{request:page(text),validate});
 assert.equal(kept.text,text);assert.deepEqual(kept.snapshot.accounts.rows,[{github_author_id:'7'}]);
 assert.deepEqual(asked,[['https://pnp.fun/tracks/keccak-proving/federation.json',true]]);
 assert.equal(await lastPublishedAttribution('keccak-proving',problem,{request:page(text,false),validate}),null);
 assert.equal(await lastPublishedAttribution('keccak-proving',problem,{request:page('not json'),validate}),null);
 assert.equal(await lastPublishedAttribution('keccak-proving',problem,{request:page(text),validate:()=>{throw Error('deployment or source pin mismatch');}}),null);
 assert.equal(await lastPublishedAttribution('keccak-proving',problem,{request:async()=>{throw Error('offline');},validate}),null);
 // The real validator is the default: a body that is not a snapshot of this track is not kept.
 assert.equal(await lastPublishedAttribution('keccak-proving',problem,{request:page(text)}),null);
});
