// Dependency-free helpers shared by the protected worker, hosted preflight and
// the browser wallet page: the per-account research-note cap and the bounded
// related-record selection that the GenLayer jury receives as `prior`.
// The contract remains the final authority; these checks only stop doomed work
// before a wallet signature, Studio gas or a jury review is spent.

export const NOTE_ACCOUNT_LIMIT=1;
export const NOTE_POINT_CAP=30;
export const NOTE_ALLOWED_KINDS=['counterexample','failed-approach','research-note'];
export const RELATED_CONTRIBUTION_LIMIT=16; // research_v5.py register() ceiling
export const SAME_AUTHOR_RELATED_LIMIT=10;
export const CREDITED_INDEX_SCAN_LIMIT=12; // research_v5.py already loads credited_order[-50:] on chain
export const RECENT_ONCHAIN_SKIP=45; // ResearchV6 already loads credited_order[-50:] on chain
export const HISTORICAL_CANDIDATE_LIMIT=24; // bounded on-chain reads for pre-ranked older history
const RELATED_RECORD_CACHE_LIMIT=2*CREDITED_INDEX_SCAN_LIMIT;
export const CREDITED_READ_CONCURRENCY=6; // credited records read at the same time
export const NOTE_LIMIT_WARNING='Research notes are diagnostic only (kind counterexample, failed-approach, or research-note proving an enrolled target or pinned upstream spec impossible, tight, or unsound), capped at 1 credited note per GitHub account per track (30-point cap on ResearchV6). Submit positive lemmas, algorithms, and optimizations as 6-checker Lean proofs or equivalence-checked ratchet artifacts.';
export const noteAccountLimitMessage=priorNoteId=>
 `Each GitHub account is limited to at most 1 credited non-formal research note per track (already credited in ${priorNoteId}); submit a 6-checker-verified formal Lean 4.36 proof instead.`;

const CONTRIBUTION_ID=/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,99}$/;
// Words that appear in nearly every submission and would make overlap meaningless.
const STOPWORDS=new Set(['that','this','with','from','into','which','their','there','these','those','where','when','over','under','than','then','such','each','only','also','some','more','most','have','been','were','does','will','using','used','proof','proofs','prove','proves','proved','theorem','theorems','lemma','lemmas','formal','formally','statement','research','note','notes','result','results','show','shows','every','given','between']);
const field=(data,key)=>data instanceof Map?data.get(key):data?.[key];
const positive=value=>{const n=Number(value);return Number.isSafeInteger(n)&&n>0?n:null;};

export const validContributionId=id=>typeof id==='string'&&CONTRIBUTION_ID.test(id)&&id!=='historical-ledger'&&!id.startsWith('challenge:');

const FORMAL_IGNORED_PREFIXES=new Set([
 'SELF','Std','Init','Lean','Mathlib','Batteries','Aesop','Qq','ProofWidgets','Plausible','Cli','ImportGraph','LeanSearchClient','Cslib','PnpTrunk',
 'app','forall','lam','let','proj','Sort','succ','max','imax','theorem','def','lemma','structure','inductive','abbrev','opaque','class',
 'Nat','Int','Bool','Prop','Type','List','Array','Option','Except','Result','String','Char','UInt8','UInt16','UInt32','UInt64','USize','Fin','BitVec',
 'ByteArray','Subarray','Prod','Sum','Sigma','PSigma','Subtype','Unit','PUnit','Empty','PEmpty','True','False','And','Or','Not','Iff','Eq','HEq','Ne',
 'Exists','Decidable','DecidableEq','BEq','Ord','LT','LE','Add','Sub','Mul','Div','Mod','HAdd','HSub','HMul','HDiv','HMod','HPow','HAppend','HAnd','HOr',
 'HXor','HShiftLeft','HShiftRight','Neg','Complement','OfNat','Zero','One','Inhabited','Nonempty','Functor','Applicative','Monad','Pure','Bind','Seq',
 'GetElem','Membership','HasSubset','Singleton','Insert','EmptyCollection','Quot','Quotient','Setoid','WellFounded','Acc','LawfulBEq','Hashable','ToString',
 'Repr','AutoParam','OptParam','OutParam','SemiOutParam','Id','StateT','ReaderT','ExceptT','OptionT','IO','EIO','BaseIO','ST','Ref','Task','Thunk',
 'instOfNatNat','eagerReduce','rfl','propext','Classical','Rat','ZMod','Real','Complex','Finset','Fintype','Set','Multiset','Vector','Matrix',
]);
const BUNDLE_PREFIX_RE=/^B_[0-9a-f]{64}$/;
const UNIVERSE_PARAM_RE=/^u\d+$/;
const COMPILER_SUFFIX_RE=/\.(?:mk|rec|recOn|casesOn|noConfusion|noConfusionType|brecOn|below|ibelow|binductionOn|sizeOf_spec|injEq|eq_def|eq_\d+|match_\d+|_unary|_cstage\d+)$/;
export const MAX_INDEX_TARGETS_CHARS=240;

export function extractFormalTargets(formalStatement,maxChars=MAX_INDEX_TARGETS_CHARS){
 if(typeof formalStatement!=='string'||!formalStatement.trim())return '';
 const qualified=[],bare=[],seen=new Set();
 const matches=formalStatement.match(/[A-Za-z_][A-Za-z0-9_']*(?:\.[A-Za-z_][A-Za-z0-9_']*)*/g)||[];
 for(let raw of matches){
  let prev='';
  while(prev!==raw){prev=raw;raw=raw.replace(COMPILER_SUFFIX_RE,'');}
  if(!raw||seen.has(raw))continue;
  const parts=raw.split('.');
  const head=parts[0];
  if(FORMAL_IGNORED_PREFIXES.has(head)||BUNDLE_PREFIX_RE.test(head))continue;
  seen.add(raw);
  if(parts.length>=2){
   qualified.push(raw);
  }else{
   if(raw.length<3||raw.startsWith('_')||raw.startsWith('inst')||UNIVERSE_PARAM_RE.test(raw))continue;
   bare.push(raw);
  }
 }
 const ordered=[...qualified,...bare];
 let out='';
 for(const tok of ordered){
  const next=out?`${out} ${tok}`:tok;
  if(next.length>maxChars)break;
  out=next;
 }
 return out;
}

export function contentTokens(text){
 const tokens=new Set();
 const raw=String(text||'');
 // Extract full alphanumeric segments (splits dots, underscores, spaces, punctuation).
 for(const seg of raw.match(/[A-Za-z0-9]{4,}/g)||[]){
  const lower=seg.toLowerCase();
  if(!STOPWORDS.has(lower))tokens.add(lower);
  // Also extract camelCase / PascalCase identifier stems (e.g. acceptHandshake -> accept, handshake).
  const split=seg.replace(/([a-z0-9])([A-Z])/g,'$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g,'$1 $2');
  if(split!==seg){
   for(const part of split.toLowerCase().match(/[a-z0-9]{4,}/g)||[]){
    if(!STOPWORDS.has(part))tokens.add(part);
   }
  }
 }
 return tokens;
}

function contextTitle(context){
 try{const title=JSON.parse(context)?.title;return typeof title==='string'?title:'';}catch{return '';}
}

// Normalize one native `get` result (plain object or Map) into the minimal
// related-record shape. Anything that is not a settled credited record is dropped.
export function relatedRecordFromNative(id,record){
 const e=field(record,'evidence');
 if(field(record,'status')!=='credited'||field(e,'id')!==id)return null;
 const card=field(record,'prior_card');
 const claim=String(field(e,'claim')||field(card,'claim')||'');
 const formalStatement=String(field(e,'formal_statement')||field(card,'formal_statement')||'');
 return {id,status:'credited',github_author_id:positive(field(e,'github_author_id')),
  evidence_kind:field(e,'evidence_kind'),title:contextTitle(field(e,'context')),
  claim,research_direction:String(field(e,'research_direction')||''),
  ...(formalStatement?{formal_statement:formalStatement}:{})};
}

// Index entries are newest-first. When the track has more credited entries than
// the on-chain recent window (`RECENT_ONCHAIN_SKIP`, since ResearchV6 already
// loads `credited_order[-50:]`), pre-rank ALL older historical entries in memory
// by same-author + token overlap of `title + targets` against the current
// submission, returning at most `historicalLimit` (24) candidates for on-chain
// confirmation. Research-note submissions (or unspecified kind) always include
// every credited research note so the per-account note cap cannot be bypassed.
export function creditedIndexIds(entries,{inScope=()=>true,limit=CREDITED_INDEX_SCAN_LIMIT,evidenceKind,
 currentId,dependencies=[],authorId,title='',claim='',researchDirection='',formalStatement='',
 skipRecent=RECENT_ONCHAIN_SKIP,historicalLimit=HISTORICAL_CANDIDATE_LIMIT}={}){
 const credited=(Array.isArray(entries)?entries:[]).filter(entry=>entry&&entry.status==='credited'&&validContributionId(entry.id)&&inScope(entry));
 const includeAllNotes=evidenceKind===undefined||evidenceKind==='research-note';
 const hasQuery=Boolean(positive(authorId)||title||claim||researchDirection||formalStatement);
 const ids=[];
 if(hasQuery&&credited.length>skipRecent){
  const excluded=new Set([currentId,...(Array.isArray(dependencies)?dependencies:[])]);
  const author=positive(authorId);
  const wanted=contentTokens(`${title} ${claim} ${researchDirection} ${formalStatement}`);
  const older=credited.slice(skipRecent).map((entry,position)=>({
   id:entry.id,
   sameAuthor:Boolean(author&&positive(entry.githubAuthorId)===author),
   overlap:wanted.size?[...contentTokens(`${entry.title||''} ${entry.targets||''}`)].reduce((n,t)=>n+(wanted.has(t)?1:0),0):0,
   position,
  })).filter(item=>!excluded.has(item.id)&&(item.sameAuthor||item.overlap>0));
  const sameAuthorPicked=older.filter(item=>item.sameAuthor)
   .sort((a,b)=>b.overlap-a.overlap||a.position-b.position)
   .slice(0,Math.min(SAME_AUTHOR_RELATED_LIMIT,historicalLimit));
  const pickedSet=new Set(sameAuthorPicked.map(item=>item.id));
  const overlapPicked=older.filter(item=>!pickedSet.has(item.id)&&item.overlap>0)
   .sort((a,b)=>b.overlap-a.overlap||a.position-b.position);
  for(const item of [...sameAuthorPicked,...overlapPicked]){
   if(ids.length>=historicalLimit)break;
   if(!ids.includes(item.id))ids.push(item.id);
  }
  if(includeAllNotes){
   for(const entry of credited)if(entry.evidenceKind==='research-note'&&!ids.includes(entry.id))ids.push(entry.id);
  }
  return ids;
 }
 for(const entry of [...credited.slice(0,limit),...(includeAllNotes?credited.filter(entry=>entry.evidenceKind==='research-note'):[])])
  if(!ids.includes(entry.id))ids.push(entry.id);
 return ids;
}

// Confirm each candidate on chain. `skipError` decides which read failures are
// safe to ignore (for example an unknown id); everything else propagates.
// Only related selection with a finalized reader may supply `relatedCache`.
export async function loadCreditedRecords({ids,readRecord,skipError=()=>false,relatedCache}){
 // Stop assigning ids on the first fatal error. Let earlier reads finish so
 // that the caller still gets the earliest failing id in input order.
 const records=new Array(ids.length);
 let next=0,failure;
 await Promise.all(Array.from({length:Math.min(CREDITED_READ_CONCURRENCY,ids.length)},async()=>{
  while(!failure&&next<ids.length){
   const index=next++;
   const id=ids[index],cached=relatedCache?.get(id);
   if(cached){records[index]=cached;continue;}
   let value;
   try{value=await readRecord(id);}
   catch(error){
    if(!skipError(error)&&(!failure||index<failure.index))failure={index,error};
    continue;
   }
   const record=relatedRecordFromNative(id,value);
   records[index]=record;
   if(relatedCache&&record?.github_author_id&&['formal','ratchet','research-note'].includes(record.evidence_kind)){
    if(relatedCache.size>=RELATED_RECORD_CACHE_LIMIT)relatedCache.delete(relatedCache.keys().next().value);
    relatedCache.set(id,Object.freeze(record));
   }
  }
 }));
 if(failure)throw failure.error;
 return records.filter(Boolean);
}

export function findCreditedNote(records,authorId){
 const author=positive(authorId);
 if(!author)return null;
 return (Array.isArray(records)?records:[]).find(r=>r?.status==='credited'&&r.evidence_kind==='research-note'&&positive(r.github_author_id)===author)||null;
}

export function assertNoteAllowance({evidenceKind,authorId,records}){
 if(evidenceKind!=='research-note')return;
 const prior=findCreditedNote(records,authorId);
 if(prior)throw Object.assign(Error(noteAccountLimitMessage(prior.id)),{code:'NOTE_ACCOUNT_LIMIT',priorNoteId:prior.id});
}

// Deterministic `related_contributions` selection. `records` must be newest-first.
// 1. Up to 10 credited records by the same GitHub account, so split installments
//    are always visible to the jury even without declared dependencies.
// 2. Remaining slots: credited records ranked by content-token overlap with the
//    submission (ties broken by recency). Zero-overlap records are not added; the
//    contract already supplies the 50 most recent credited records itself.
export function selectRelatedContributions({currentId,dependencies=[],authorId,title='',claim='',researchDirection='',formalStatement='',records=[],limit=RELATED_CONTRIBUTION_LIMIT}){
 const max=Math.max(0,Math.min(Number.isSafeInteger(limit)?limit:RELATED_CONTRIBUTION_LIMIT,RELATED_CONTRIBUTION_LIMIT));
 const excluded=new Set([currentId,...(Array.isArray(dependencies)?dependencies:[])]);
 const candidates=[],seen=new Set();
 (Array.isArray(records)?records:[]).forEach((record,position)=>{
  if(record?.status!=='credited'||!validContributionId(record.id)||excluded.has(record.id)||seen.has(record.id))return;
  seen.add(record.id);candidates.push({record,position});
 });
 const author=positive(authorId);
 const selected=author?candidates.filter(({record})=>positive(record.github_author_id)===author)
  .slice(0,Math.min(SAME_AUTHOR_RELATED_LIMIT,max)).map(({record})=>record.id):[];
 const wanted=contentTokens(`${title} ${claim} ${researchDirection} ${formalStatement}`);
 const ranked=candidates.filter(({record})=>!selected.includes(record.id)).map(({record,position})=>{
  let overlap=0;
  for(const token of contentTokens(`${record.title||''} ${record.claim||''} ${record.research_direction||''} ${record.formal_statement||''}`))if(wanted.has(token))overlap++;
  return {id:record.id,overlap,position};
 }).filter(item=>item.overlap>0).sort((a,b)=>b.overlap-a.overlap||a.position-b.position);
 for(const {id} of ranked){if(selected.length>=max)break;selected.push(id);}
 return selected;
}
