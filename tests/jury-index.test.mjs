import test from 'node:test';
import assert from 'node:assert/strict';
import {digest} from '../src/security.mjs';
import {CONTINUOUS_JURY_LEDGER_HASH} from '../src/open-research.mjs';
import {confirmJuryIndex} from '../github/open-worker.mjs';
import {EvidenceChangedElsewhere,gitBlobSha,serializeEvidenceFile} from '../github/evidence-file.mjs';

function fixture(){
 const repository='MuncleUscles/verified-ethereum',contract='0x'+'1'.repeat(40);
 const d={contract,chainId:61999,protocolVersion:6,codeHash:CONTINUOUS_JURY_LEDGER_HASH,repository};
 const claim={head:'a'.repeat(40),pr:7,wallet:'0x'+'2'.repeat(40),protocol_commit:'b'.repeat(40),policy:digest('policy')};
 const id='pr-7-'+claim.head.slice(0,12)+'-'+digest(claim).slice(0,12);
 const evidenceJSON=JSON.stringify({claim_digest:digest(claim),claim_comment_id:19});
 const report={...d,id,pr:7,head:claim.head,claim:{claim},commentId:19,updatedAt:'2026-12-14T11:00:00Z',
  completedAt:'2026-12-14T11:00:00Z',status:'rejected',juryCanary:digest('pin'),transactions:{},evidenceJSON,
  record:{status:'rejected',evidence:{claim_digest:digest(claim)},digest:digest(evidenceJSON)}};
 const other={id:'other',status:'credited'};
 const db={'index.json':{entries:[other]},['reports/'+id+'.json']:structuredClone(report)};
 const path='reports/'+id+'.json';
 let writes=0;
 const github={repository,async request(url,{method,body}={}){
  const file=url.split('?')[0].slice('/contents/'.length);
  let bytes=serializeEvidenceFile(file,db[file]);
  if(method==='PUT'){
   assert.equal(file,'index.json');
   assert.equal(body.sha,gitBlobSha(bytes));assert.equal(body.branch,'evidence');
   bytes=Buffer.from(body.content,'base64');
   db[file]=JSON.parse(bytes);writes++;
   return {content:{sha:gitBlobSha(bytes),path:file}};
  }
  return {path:file,sha:gitBlobSha(bytes),size:bytes.length,type:'file',content:bytes.toString('base64'),encoding:'base64'};
 }};
 return {run:()=>confirmJuryIndex({github,problem:{deployment:d},report}),db,report,path,writes:()=>writes};
}
test('repair the terminal row after a crash without overwriting other rows or updating the claim twice',async()=>{
 const f=fixture();
 assert.equal(await f.run(),true);
 assert.equal(await f.run(),true);
 assert.equal(f.writes(),1);
 assert.deepEqual(f.db['index.json'].entries.map(r=>r.status),['rejected','credited']);
 assert.equal(f.db['index.json'].entries[0].needsResume,false);
});
test('refuse to overwrite a contradictory terminal state or replace a moved report',async()=>{
 const f=fixture();
 await f.run();
 f.db['index.json'].entries[0].status='credited';
 await assert.rejects(f.run(),EvidenceChangedElsewhere);
 assert.equal(f.writes(),1);
 const g=fixture();
 g.db[g.path].updatedAt='2026-12-14T11:04:00Z';
 await assert.rejects(g.run(),EvidenceChangedElsewhere);
 g.report.commentId=24;
 await assert.rejects(g.run(),/authenticated/);
 assert.equal(g.writes(),0);
});
