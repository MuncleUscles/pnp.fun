#!/usr/bin/env node
// Trusted operator tool: release one claim that a wave holds for an internal contract check
// error, after the contract bug is understood. Preview by default; --send writes the claim's
// report on the evidence branch. It sends no transaction and signs nothing: the claim leaves
// its wave as a void wave leaves it, and its next worker pass sends today's single call.
import {pathToFileURL} from 'node:url';
import {GitHub} from '../src/github.mjs';
import {loadOpenProblem} from '../src/open-research.mjs';
import {clientFor,read} from '../github/runtime.mjs';
import {evidenceStore,releaseWaveInternalHold} from '../github/wave.mjs';

const ID=/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,99}$/;
const POINTER={register:'register',confirm:'merge'};

/** Release `id` from its `kind` wave ('register' or 'confirm'). Without `send` nothing is written. */
export async function releaseWaveHold({id,kind,send=false,deployment,github,client,native,log=console}){
 if(!ID.test(String(id))||!Object.hasOwn(POINTER,kind))throw Error('Claim id and wave kind register or confirm required');
 const store=evidenceStore(github,{message:`Release ${id} from an internal ${kind} wave hold`});
 const reportPath=`reports/${id}.json`,report=(await store.getFile(reportPath))?.data;
 if(!report)throw Error(`Report ${reportPath} is missing`);
 const held=structuredClone(report.wave?.[POINTER[kind]]??null);
 // The preview runs every check, Studio reads included, and keeps every write in memory.
 const result=await releaseWaveInternalHold({kind,report,id,deployment,client,native,log,
  getFile:store.getFile,putFile:send?store.putFile:async()=>{},save:send?()=>store.putFile(reportPath,report):async()=>{}});
 const left=report.wave[POINTER[kind]].single;
 log.log(JSON.stringify({action:'release-wave-hold',id,kind,wave:held.file,index:held.index,internal:held.internal,
  left,routed:result.routed,written:send,next:send?'The next worker pass for this claim sends its single call; a dispatch naming its comment runs it now.':
   'Review the contract error, then repeat with --send.'},null,2));
 return {report,left};
}

export async function run(argv=process.argv.slice(2),env=process.env){
 const [directory,id,kind,...flags]=argv;
 if(!directory||!id||!kind||flags.some(flag=>flag!=='--send')||flags.length>1)
  throw Error('Usage: release-wave-hold.mjs PROBLEM_DIR CLAIM_ID register|confirm [--send]');
 if(!env.GITHUB_TOKEN)throw Error('GITHUB_TOKEN with write access to the evidence branch required');
 const d=loadOpenProblem(directory).deployment;
 if(d.protocolVersion!==6)throw Error('Waves exist on ResearchV6 tracks only');
 const client=clientFor();
 return releaseWaveHold({id,kind,send:flags.includes('--send'),deployment:d,client,
  github:new GitHub({repository:d.repository,token:env.GITHUB_TOKEN}),native:(method,args)=>read(client,d.contract,method,args)});
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)run().catch(error=>{console.error(String(error?.stack||error));process.exitCode=1;});
