import test from 'node:test';
import assert from 'node:assert/strict';
import {displayProfile,readProfileLabels,validProfileLabel} from '../public/open/profile-labels.mjs';

test('public handles match the requested permanent ID and never duplicate lookups',async()=>{
 const seen=[];
 const labels=await readProfileLabels(['41','41',null,'40','42','43','44','45'],async(url,options)=>{
  const id=url.split('/').pop();
  seen.push(id);
  assert.equal(options.credentials,'omit');
  if(id==='44')return {ok:false,status:404};
  if(id==='45')return {ok:false,status:403};
  return {ok:true,status:200,json:async()=>({id:id==='40'?41:Number(id),login:id==='42'?'bad/name':'valid-user',type:id==='43'?'Organization':'User'})};
 });
 assert.deepEqual(seen,['41','40','42','43','44','45']);
 assert.deepEqual(labels.map(({id,login})=>[id,login]),[['41','valid-user']]);
 assert.ok(validProfileLabel(labels[0]));
 assert.ok(!validProfileLabel({...labels[0],id:'__proto__'}));
 assert.ok(!validProfileLabel({...labels[0],login:'a/../b'}));
});

test('unavailable GitHub profiles leave previously matched names usable',async()=>{
 let count=0;
 const labels=await readProfileLabels(['10','11','12'],async()=>{
  if(++count===2)throw Error('timeout');
  return {ok:true,status:200,json:async()=>({id:10,login:'alice',type:'User'})};
 });
 assert.equal(count,2);
 assert.deepEqual(labels.map(row=>row.id),['10']);
});

test('a newer rename keeps the same account and matching names retain native provenance',()=>{
 const native={login:'old-login',username_checked_at:'50'};
 const github={id:'1',login:'new-login',checkedAt:51000};
 assert.equal(displayProfile(native,github),github);
 assert.equal(displayProfile({...native,username_checked_at:'52'},github).login,'old-login');
 assert.equal(displayProfile(native,{...github,login:native.login}),native);
 assert.equal(displayProfile(undefined,github),github);
});

test('the release resolves names by numeric ID and preserves checked labels on API interruption',async()=>{
 const {releaseProfileLabels,releaseProfileRequest}=await import('../scripts/release-profiles.mjs');
 let sent;
 const request=releaseProfileRequest('fixture',async(url,options)=>{
  sent={url,options};return {ok:true,status:200,json:async()=>({id:41,login:'new-name',type:'User'})};
 });
 assert.throws(()=>request('https://other.invalid/user/41',{headers:{}}),/Unexpected/);
 const ids=new Set(['41','42','43']);
 const prior=[{id:'43',login:'known-handle',checkedAt:1}];
 const native=[{github_author_id:'42',login:'ledger-name',username_checked_at:10}];
 const labels=await releaseProfileLabels(ids,native,request,prior);
 assert.equal(sent.options.headers.Authorization,'Bearer fixture');
 assert.equal(sent.options.redirect,'error');
 assert.deepEqual(labels.map(r=>r.login).sort(),['known-handle','ledger-name','new-name']);
 const fallback=await releaseProfileLabels(ids,native,async()=>({ok:false,status:403}),labels);
 assert.deepEqual(fallback,labels);
 assert.ok(!JSON.stringify(labels).includes('fixture'));
});
