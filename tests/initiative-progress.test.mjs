import test from 'node:test';
import assert from 'node:assert/strict';
import {initiativeIds} from '../public/open/initiative-activity.mjs';
import {initiativeProgress,progressMarkup} from '../public/open/initiative-progress.mjs';
import {submissionsPath,submissionsScope,submissionTracks} from '../public/open/problem-directory.mjs';

const [signatures,keccak,ethereum]=initiativeIds;
const checkedAt='2026-12-03T11:00:00Z';
const feed=rows=>({count:String(rows.length),checkedAt,rows});
const result=(id,author,day,kind='formal',status='credited')=>({
  id,githubAuthorId:author,title:'Math < 2 & > 0',submittedAt:'2026-12-0'+day+'T00:00:00Z',evidenceKind:kind,status,
});
const feeds={
  [signatures]:feed([result('first','1',1),result('new','2',2,'research-note')]),
  [keccak]:feed([result('first','1',3),result('waiting','3',3,'formal','submitted')]),
  [ethereum]:feed([result('another','3',2)]),
  'yang-mills':feed([result('outside','9',4)]),
};
const profiles=[{id:'1',login:'the-ape',checkedAt:1},{id:'3',login:'<bad>',checkedAt:1}];

test('latest credited results and standings share the three-track scope and preserve ties',()=>{
  const board=initiativeProgress(feeds,profiles);
  assert.deepEqual(board.results.map(r=>r.id),['first','new','another','first']);
  assert.equal(board.results[0].track,keccak);
  assert.equal(board.pending,1);
  assert.deepEqual(board.leaders.map(r=>[r.rank,r.id,r.count]),[[1,'1',2],[2,'2',1],[2,'3',1]]);
  assert.deepEqual(board.leaders[0].tracks,[signatures,keccak]);
  const html=progressMarkup(board);
  assert.ok(html.includes('/#/contributions/'+keccak+'/first'));
  assert.ok(html.includes('https://github.com/the-ape'));
  assert.ok(html.includes('Research note'));
  assert.ok(html.includes('Math &lt; 2 &amp; &gt; 0'));
  assert.ok(!html.includes('<bad>') && !html.includes('outside'));
});

test('missing history never establishes a ranking or implies all pending work was counted',()=>{
  for (const partial of [{...feeds,[keccak]:null},{...feeds,[keccak]:{...feeds[keccak],count:'10'}}]) {
    const board=initiativeProgress(partial);
    assert.ok(board.results.length>0);
    assert.equal(board.complete,false);
    assert.deepEqual(board.leaders,[]);
    assert.ok(!progressMarkup(board).includes('status=pending'));
  }
  assert.equal(initiativeProgress({}),null);
  const empty=initiativeProgress(Object.fromEntries(initiativeIds.map(id=>[id,feed([])])));
  assert.match(progressMarkup(empty),/first accepted contribution/);
});

test('initiative submission links open only the three Ethereum tracks and preserve filters and pagination',()=>{
  const path=submissionsPath('ethereum-pq')+'&status=credited&page=2';
  assert.equal(submissionsScope(path.slice(1)),'ethereum-pq');
  assert.deepEqual(submissionTracks('ethereum-pq'),initiativeIds);
  assert.deepEqual(submissionTracks(keccak),[keccak]);
  assert.equal(submissionTracks('all').length,5);
});
