import test from 'node:test';
import assert from 'node:assert/strict';
import {initiativeIds, isSeason0Calibration, SEASON_1_CUTOFF} from '../public/open/initiative-activity.mjs';
import {initiativeProgress,progressMarkup} from '../public/open/initiative-progress.mjs';
import {submissionsPath,submissionsScope,submissionTracks} from '../public/open/problem-directory.mjs';

const [signatures,keccak,ethereum,blueprints,ratchets,theory]=initiativeIds;
const checkedAt='2026-12-03T19:00:00Z';
const feed=rows=>({count:String(rows.length),checkedAt,rows});
const result=(id,author,hour,kind='formal',status='credited')=>({
  id,githubAuthorId:author,title:'Math < 2 & > 0',submittedAt:'2026-12-03T18:0'+hour+':00Z',evidenceKind:kind,status,
});
const feeds={
  [signatures]:feed([result('first','1',1),result('new','2',2,'research-note')]),
  [keccak]:feed([result('first','1',3),result('waiting','3',3,'formal','submitted')]),
  [ethereum]:feed([result('another','3',2)]),
  [blueprints]:feed([]),
  [ratchets]:feed([]),
  [theory]:feed([]),
  'yang-mills':feed([result('outside','9',4)]),
};
const profiles=[{id:'1',login:'the-ape',checkedAt:1},{id:'3',login:'<bad>',checkedAt:1}];

test('latest credited Season 1 results and standings share the five-track scope and preserve ties',()=>{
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
  const bpBoard=initiativeProgress({...feeds,[blueprints]:feed([result('bp-1','1',4)])},profiles);
  assert.ok(progressMarkup(bpBoard).includes('/#/contributions/'+blueprints+'/bp-1'));
});

test('pre-launch Season 0 calibration runs stay archived outside Season 1 standings while non-PQ tracks stay untouched',()=>{
  assert.equal(SEASON_1_CUTOFF,'2026-12-03T18:00:00Z');
  assert.equal(isSeason0Calibration(signatures,'2026-12-03T17:59:59Z'),true);
  assert.equal(isSeason0Calibration(signatures,'2026-12-03T18:00:00Z'),false);
  assert.equal(isSeason0Calibration('p-vs-np','2026-12-01T00:00:00Z'),false);
  assert.equal(isSeason0Calibration('yang-mills','2026-12-01T00:00:00Z'),false);
  const season0Row={id:'pr-7',githubAuthorId:'99',title:'Season 0 calibration',submittedAt:'2026-12-02T12:00:00Z',evidenceKind:'formal',status:'credited'};
  const withSeason0={
    [signatures]:{count:'92',checkedAt,rows:[result('d1-anchor','1',5),season0Row]},
    [keccak]:feed([]),
    [ethereum]:feed([]),
    [blueprints]:feed([]),
    [ratchets]:feed([]),
    [theory]:feed([]),
  };
  const board=initiativeProgress(withSeason0,profiles);
  assert.equal(board.complete,true);
  assert.deepEqual(board.results.map(r=>r.id),['d1-anchor']);
  assert.deepEqual(board.leaders.map(r=>[r.rank,r.id,r.count]),[[1,'1',1]]);
  assert.deepEqual(board.season0,{submissions:91,proofs:1});
  assert.match(progressMarkup(board),/Season 0 archive \(91 pre-launch records\)/);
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
  assert.equal(progressMarkup({...initiativeProgress(feeds,profiles),version:1}),'');
  const season0Row={id:'pr-7',githubAuthorId:'99',title:'Season 0 calibration',submittedAt:'2026-12-02T12:00:00Z',evidenceKind:'formal',status:'credited'};
  const gapped={
    [signatures]:{offset:80,count:'82',checkedAt,rows:[season0Row,result('tail-1','1',4),result('tail-2','2',5)]},
    [keccak]:feed([]),
    [ethereum]:feed([]),
    [blueprints]:feed([]),
  };
  const gappedBoard=initiativeProgress(gapped,profiles);
  assert.equal(gappedBoard.complete,false);
  assert.deepEqual(gappedBoard.leaders,[]);
  const empty=initiativeProgress(Object.fromEntries(initiativeIds.map(id=>[id,feed([])])));
  assert.match(progressMarkup(empty),/first accepted contribution/);
});

test('initiative submission links open only the five Ethereum tracks and preserve filters and pagination',()=>{
  const path=submissionsPath('ethereum-pq')+'&status=credited&page=2';
  assert.equal(submissionsScope(path.slice(1)),'ethereum-pq');
  assert.deepEqual(submissionTracks('ethereum-pq'),initiativeIds);
  assert.deepEqual(submissionTracks(keccak),[keccak]);
  assert.equal(submissionTracks('all').length,10);
});
