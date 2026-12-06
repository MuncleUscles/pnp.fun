// Signed pre-verification cache. A parallel, credential-scoped job runs the
// pinned verifier ahead of the serialized research executor and uploads one
// small `open-preverify-<id>` artifact. The artifact is a hint only: the worker
// accepts it solely when the enrolled verifier key signed the exact outcome for
// this exact claim, comment and author. Any miss or doubt fails open to the
// normal verifierRun path; this module never throws to its callers.
import zlib from 'node:zlib';
import {recoverMessageAddress} from 'viem';
import {privateKeyToAccount} from 'viem/accounts';
import {canonical,digest} from '../src/security.mjs';
import {acceptedOpenProtocolCommits} from '../src/open-research.mjs';
import {verifyOpenAttestation} from './open-verify.mjs';

export const PREVERIFY_REJECTION_DOMAIN='Open Mathematics open research preverify rejection v1\n';
export const PREVERIFY_FILE='preverify.json';
export const MAX_PREVERIFY_BYTES=524288;
export const preverifyArtifactName=id=>`open-preverify-${id}`;

const REJECTION_FIELDS=['version','id','claim_digest','worker_commit','repository','contract','pr','head',
 'comment_id','comment_created_at','github_author_id','code','error'];
const sameAddress=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.toLowerCase()===b.toLowerCase();
const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);

/**
 * Extract one bounded file from a ZIP archive using the central directory, so
 * streaming writers (actions/upload-artifact v4) that set general-purpose bit 3
 * and zero the local-header sizes are read correctly. Methods 0 and 8 only.
 */
export function extractSingleJsonFromZip(buffer,name=PREVERIFY_FILE,{maxBytes=MAX_PREVERIFY_BYTES}={}){
 const buf=Buffer.isBuffer(buffer)?buffer:Buffer.from(buffer);
 if(buf.length<22)throw Error('ZIP archive too short');
 let eocd=-1;
 for(let i=buf.length-22;i>=Math.max(0,buf.length-22-65535);i--){
  if(buf.readUInt32LE(i)===0x06054b50){eocd=i;break;}
 }
 if(eocd<0)throw Error('ZIP end of central directory not found');
 const entries=buf.readUInt16LE(eocd+10),cdSize=buf.readUInt32LE(eocd+12),cdOffset=buf.readUInt32LE(eocd+16);
 if(cdOffset===0xffffffff||entries===0xffff)throw Error('ZIP64 archives are not supported');
 if(cdOffset+cdSize>eocd)throw Error('ZIP central directory out of bounds');
 let p=cdOffset;
 for(let n=0;n<entries;n++){
  if(p+46>eocd||buf.readUInt32LE(p)!==0x02014b50)throw Error('Malformed ZIP central directory');
  const flags=buf.readUInt16LE(p+8),method=buf.readUInt16LE(p+10),crc=buf.readUInt32LE(p+16);
  const compressed=buf.readUInt32LE(p+20),size=buf.readUInt32LE(p+24);
  const nameLength=buf.readUInt16LE(p+28),extraLength=buf.readUInt16LE(p+30),commentLength=buf.readUInt16LE(p+32);
  const local=buf.readUInt32LE(p+42);
  const entryName=buf.subarray(p+46,p+46+nameLength).toString('utf8');
  p+=46+nameLength+extraLength+commentLength;
  if(entryName!==name)continue;
  if(flags&1)throw Error('Encrypted ZIP entries are not supported');
  if(size>maxBytes||compressed>maxBytes)throw Error('ZIP entry exceeds the size limit');
  if(local+30>buf.length||buf.readUInt32LE(local)!==0x04034b50)throw Error('Malformed ZIP local header');
  const start=local+30+buf.readUInt16LE(local+26)+buf.readUInt16LE(local+28);
  if(start+compressed>buf.length)throw Error('ZIP entry data out of bounds');
  const raw=buf.subarray(start,start+compressed);
  let data;
  if(method===0)data=Buffer.from(raw);
  else if(method===8)data=zlib.inflateRawSync(raw,{maxOutputLength:maxBytes});
  else throw Error('Unsupported ZIP compression method '+method);
  if(data.length!==size)throw Error('ZIP entry size mismatch');
  if(typeof zlib.crc32==='function'&&(zlib.crc32(data)>>>0)!==crc)throw Error('ZIP entry CRC mismatch');
  return JSON.parse(data.toString('utf8'));
 }
 throw Error(`ZIP entry ${name} not found`);
}

function rejectionPayload({problem,candidate,authorId,code,error}){
 const d=problem.deployment,claim=candidate.claim;
 return {version:1,id:candidate.id,claim_digest:digest(claim),worker_commit:claim.protocol_commit,
  repository:d.repository,contract:d.contract,pr:claim.pr,head:claim.head,comment_id:candidate.commentId,
  comment_created_at:candidate.createdAt,github_author_id:authorId,code:code||null,error:String(error).slice(0,3000)};
}

/** Sign a deterministic verifier rejection with the enrolled verifier key. */
export async function signPreverifyRejection({verifierKey,problem,candidate,authorId,code,error}){
 const account=privateKeyToAccount(verifierKey);
 if(!sameAddress(account.address,problem.deployment.verifier))throw Error('Wrong enrolled verifier');
 const rejection=rejectionPayload({problem,candidate,authorId,code,error});
 return {rejection,verifier:account.address,
  signature:await account.signMessage({message:PREVERIFY_REJECTION_DOMAIN+canonical(rejection)})};
}

/**
 * Returns {ok:true,attestation}, {ok:false,code,error} or null. A null result
 * (or a throw from the attestation check) means "not usable": run the verifier.
 */
export async function verifyPreverifyEnvelope(envelope,{problem,candidate,authorId}){
 if(!object(envelope)||envelope.version!==1||envelope.id!==candidate.id)return null;
 if(envelope.ok===true){
  await verifyOpenAttestation(envelope.attestation,{problem,claim:candidate.claim,authorId,
   commentId:candidate.commentId,createdAt:candidate.createdAt});
  return {ok:true,attestation:envelope.attestation};
 }
 if(envelope.ok!==false)return null;
 const r=envelope.rejection;
 if(!object(r)||Object.keys(r).length!==REJECTION_FIELDS.length||!REJECTION_FIELDS.every(k=>Object.hasOwn(r,k)))return null;
 if(typeof envelope.signature!=='string'||!/^0x[0-9a-fA-F]{130}$/.test(envelope.signature))return null;
 const signer=await recoverMessageAddress({message:PREVERIFY_REJECTION_DOMAIN+canonical(r),signature:envelope.signature});
 if(!sameAddress(signer,problem.deployment.verifier))return null;
 const expected=rejectionPayload({problem,candidate,authorId,code:r.code,error:r.error});
 if(canonical(r)!==canonical(expected))return null;
 if(!acceptedOpenProtocolCommits(problem).includes(r.worker_commit)||r.worker_commit!==candidate.claim.protocol_commit)return null;
 if(!(r.code===null||typeof r.code==='string')||typeof r.error!=='string'||!r.error)return null;
 return {ok:false,code:r.code||undefined,error:r.error};
}

const REDIRECTS=new Set([301,302,303,307,308]);

async function downloadArtifactZip({repository,artifactId,token,fetchImpl}){
 const url=`https://api.github.com/repos/${repository}/actions/artifacts/${artifactId}/zip`;
 let response=await fetchImpl(url,{redirect:'manual',headers:{Accept:'application/vnd.github+json',
  'X-GitHub-Api-Version':'2022-11-28',...(token?{Authorization:`Bearer ${token}`}:{})},signal:AbortSignal.timeout(30000)});
 if(REDIRECTS.has(response.status)){
  const location=response.headers?.get?.('location');
  if(!location)return null;
  // Signed blob-storage URLs reject (and must never receive) the GitHub token.
  response=await fetchImpl(location,{redirect:'follow',signal:AbortSignal.timeout(30000)});
 }
 if(response.status!==200)return null;
 const declared=Number(response.headers?.get?.('content-length'));
 if(Number.isFinite(declared)&&declared>MAX_PREVERIFY_BYTES)return null;
 const bytes=Buffer.from(await response.arrayBuffer());
 return bytes.length>MAX_PREVERIFY_BYTES?null:bytes;
}

/** List live preverify artifacts for one contribution, newest first. Never throws. */
export async function listPreverifyArtifacts({github,id}){
 try{
  const listed=await github.request(`/actions/artifacts?name=${encodeURIComponent(preverifyArtifactName(id))}&per_page=5`);
  if(!Array.isArray(listed?.artifacts))return [];
  return listed.artifacts.filter(a=>a&&a.name===preverifyArtifactName(id)&&a.expired!==true&&
   Number.isSafeInteger(a.id)&&a.id>0&&Number.isSafeInteger(a.size_in_bytes)&&a.size_in_bytes>0&&a.size_in_bytes<=MAX_PREVERIFY_BYTES)
   .sort((a,b)=>Date.parse(b.created_at||0)-Date.parse(a.created_at||0)||b.id-a.id);
 }catch{return [];}
}

export async function fetchVerifiedPreverifyArtifact({github,problem,candidate,authorId,token=process.env.GITHUB_TOKEN,fetchImpl=globalThis.fetch}){
 try{
  if(!candidate?.id||!candidate.claim||typeof fetchImpl!=='function')return null;
  for(const art of await listPreverifyArtifacts({github,id:candidate.id})){
   try{
    const zip=await downloadArtifactZip({repository:problem.deployment.repository,artifactId:art.id,token,fetchImpl});
    if(!zip)continue;
    const result=await verifyPreverifyEnvelope(extractSingleJsonFromZip(zip,PREVERIFY_FILE),{problem,candidate,authorId});
    if(result)return result;
   }catch{/* try the next artifact, then fail open */}
  }
 }catch{}
 return null;
}
