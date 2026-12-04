// Before a push is built, read the data files of the site as it was last deployed, so the build
// can republish them and make no ledger read. The CDN in front of the site may serve a copy from
// before the last deploy for up to ten minutes, and it caches each file on its own. The files
// are therefore kept only when every one of them carries the same Last-Modified time, and that
// time is not earlier than the publish step of the most recent deploy. In any other case nothing
// is written, and the build reads the ledgers as it does on a schedule.
//
// This reads public pages and the run list. It never downloads an artifact of another run.
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {GitHub} from '../src/github.mjs';
import {otherTrackContracts} from '../public/open/problem-directory.mjs';

const SITE='https://pnp.fun';
const WORKFLOW='pages.yml';
const PUBLISH_STEP='Publish pnp.fun';
const FILE_LIMIT=8*1024*1024;

export const publishedNames=(trackIds=Object.keys(otherTrackContracts))=>[
 'problem.json','ledger-snapshot.json','github-accounts-snapshot.json','federation-snapshot.json',
 'contribution-archive.json','ethereum-pq/activity.json','ethereum-pq/progress.json',
 ...trackIds.map(id=>'tracks/'+id+'/federation.json'),
];

// When the newest deploy began publishing. Deploys run one at a time, so a file modified at or
// after this moment was put there by that deploy.
export async function lastPublishStarted({github,runId}){
 const page=await github.request(`/actions/workflows/${WORKFLOW}/runs?branch=main&status=completed&per_page=10`,{maxResponseBytes:4*1024*1024});
 let latest=null;
 for(const run of Array.isArray(page?.workflow_runs)?page.workflow_runs:[]){
  if(!Number.isSafeInteger(run?.id)||String(run.id)===String(runId)||run.head_branch!=='main')continue;
  const jobs=await github.request(`/actions/runs/${run.id}/jobs?per_page=30`,{maxResponseBytes:4*1024*1024});
  for(const job of Array.isArray(jobs?.jobs)?jobs.jobs:[])for(const step of Array.isArray(job.steps)?job.steps:[]){
   const started=Date.parse(step.started_at);
   if(step.name===PUBLISH_STEP&&step.conclusion==='success'&&Number.isFinite(started)&&(latest===null||started>latest))latest=started;
  }
 }
 return latest;
}

export async function fetchLastDeploy({destination,github,runId,request=fetch,names=publishedNames()}){
 const published=await lastPublishStarted({github,runId});
 if(published===null)return {kept:false,reason:'no earlier deploy is on record'};
 const files=[];let modified;
 for(const name of names){
  const response=await request(SITE+'/'+name,{redirect:'error',signal:AbortSignal.timeout(20000)});
  if(response.status===404)continue; // The build decides whether it can do without this file.
  if(!response.ok)return {kept:false,reason:name+' returned HTTP '+response.status};
  const stamp=Date.parse(response.headers.get('last-modified')??'');
  if(!Number.isFinite(stamp))return {kept:false,reason:name+' carries no modification time'};
  if(modified!==undefined&&stamp!==modified)return {kept:false,reason:'the CDN served files from two different deploys'};
  modified=stamp;
  const body=Buffer.from(await response.arrayBuffer());
  if(body.length>FILE_LIMIT)return {kept:false,reason:name+' is larger than expected'};
  files.push([name,body]);
 }
 if(modified===undefined)return {kept:false,reason:'the site publishes no data files'};
 if(modified<published)return {kept:false,reason:'the CDN still serves the deploy before the last one'};
 for(const [name,body] of files){
  const file=path.join(destination,name);
  fs.mkdirSync(path.dirname(file),{recursive:true});
  fs.writeFileSync(file,body);
 }
 return {kept:true,files:files.length,deployedAt:new Date(modified).toISOString()};
}

export async function run(environment=process.env,[destination]=process.argv.slice(2)){
 if(!destination)throw Error('Usage: fetch-last-deploy.mjs DIRECTORY');
 if(fs.existsSync(destination))throw Error('The directory for the last deploy must not exist yet');
 let result;
 try{
  const github=new GitHub({repository:environment.GITHUB_REPOSITORY,token:environment.GITHUB_TOKEN});
  result=await fetchLastDeploy({destination,github,runId:environment.GITHUB_RUN_ID});
 }catch(error){
  // A failed lookup is never a failed deploy: the build falls back to reading the ledgers.
  const token=environment.GITHUB_TOKEN,message=String(error.message);
  result={kept:false,reason:token?message.split(token).join('[redacted]'):message};
 }
 if(!result.kept)console.log((environment.GITHUB_ACTIONS?'::notice::':'')+'The last deploy’s data was not fetched: '+result.reason+'.');
 console.log(JSON.stringify(result));
 return result;
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)await run();
