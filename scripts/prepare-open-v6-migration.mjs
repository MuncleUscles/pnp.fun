#!/usr/bin/env node
// Trusted operator tool for paged ResearchV5 -> ResearchV6 migration.
//   prepare V5_ADDRESS NEW_OUTPUT_DIRECTORY
//     Reads the finalized v5 ledger twice and writes paged_predecessor.json
//     (the v6 constructor commitment) plus pages/page-NNN.json. Read-only.
//   import V6_ADDRESS CAPTURE_DIRECTORY [--send]
//     Previews by default. With --send, OPERATOR_KEY_FILE must name the v6
//     verifier key file (outside every repository, chmod 600); pages are sent
//     strictly in order from get_migration().next_page with a durable journal.
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {clientFor,read,saveJSON} from '../github/runtime.mjs';
import {journaledTransaction} from '../github/journaled-transaction.mjs';
import {capturePagedPredecessor,verifyMigrationBundle,importPages,MIGRATION_CHAIN_ID} from '../src/open-v6-migration.mjs';

const need=(ok,message)=>{if(!ok)throw Error('V6 migration: '+message);};
const WALLET=/^0x[a-fA-F0-9]{40}$/;
export const pageFile=index=>path.join('pages','page-'+String(index).padStart(3,'0')+'.json');

export function writeCapture(destination,{paged_predecessor,pages}){
 need(!fs.existsSync(destination),'output directory already exists; preserve the previous capture');
 fs.mkdirSync(destination,{recursive:false});
 fs.mkdirSync(path.join(destination,'pages'));
 fs.writeFileSync(path.join(destination,'paged_predecessor.json'),JSON.stringify(paged_predecessor,null,2)+'\n',{flag:'wx'});
 // Page files hold the exact canonical bytes import_page receives.
 pages.forEach((page,index)=>fs.writeFileSync(path.join(destination,pageFile(index)),page,{flag:'wx'}));
}

export function readCapture(directory){
 const paged_predecessor=JSON.parse(fs.readFileSync(path.join(directory,'paged_predecessor.json'),'utf8'));
 need(Number.isSafeInteger(paged_predecessor?.pages)&&paged_predecessor.pages>=0,'paged_predecessor.json pages missing');
 const pages=Array.from({length:paged_predecessor.pages},(_,index)=>fs.readFileSync(path.join(directory,pageFile(index)),'utf8'));
 const extra=fs.existsSync(path.join(directory,'pages'))?fs.readdirSync(path.join(directory,'pages')).filter(name=>!pages.some((_,index)=>pageFile(index)===path.join('pages',name))):[];
 need(extra.length===0,'unexpected files in pages/: '+extra.join(', '));
 const heads=verifyMigrationBundle({paged_predecessor,pages});
 return {paged_predecessor,pages,heads};
}

export async function prepare({view,address}){
 return capturePagedPredecessor({view,address});
}

// Binds the deployed v6 migration state to the capture and returns the next page.
export function migrationStart(state,{paged_predecessor,heads}){
 need(state&&state.configured===true,'target ledger has no paged predecessor configured');
 const p=state.predecessor;
 need(p&&Object.keys(p).length===5&&['chain_id','count','pages','root'].every(k=>String(p[k])===String(paged_predecessor[k]))&&String(p.address).toLowerCase()===paged_predecessor.address.toLowerCase(),'target ledger commitment differs from paged_predecessor.json');
 need(state.complete!==true,'migration already complete');
 const next=Number(state.next_page);
 need(Number.isSafeInteger(next)&&next>=0&&next<paged_predecessor.pages,'target next_page out of range');
 need(state.head===heads[next],'target head does not match the capture at page '+next);
 return next;
}

async function main(argv=process.argv.slice(2)){
 const [mode,address,directory,...flags]=argv,send=flags.includes('--send');
 if(!['prepare','import'].includes(mode)||!WALLET.test(address||'')||!directory||flags.some(f=>f!=='--send')||(mode==='prepare'&&send))
  throw Error('Usage: prepare-open-v6-migration.mjs prepare V5_ADDRESS NEW_OUTPUT_DIRECTORY | import V6_ADDRESS CAPTURE_DIRECTORY [--send]');
 if(mode==='prepare'){
  need(!fs.existsSync(directory),'output directory already exists; preserve the previous capture');
  const client=clientFor();
  need(Number(await client.getChainId())===MIGRATION_CHAIN_ID,'wrong native chain');
  const result=await prepare({view:(method,args)=>read(client,address,method,args),address});
  writeCapture(directory,result);
  console.log(JSON.stringify({paged_predecessor:result.paged_predecessor,heads:result.heads,next:'Deploy ResearchV6 with this paged_predecessor; keep the v5 ledger frozen until import completes.'},null,2));
  return;
 }
 const capture=readCapture(directory),reader=clientFor();
 need(Number(await reader.getChainId())===MIGRATION_CHAIN_ID,'wrong native chain');
 const state=await read(reader,address,'get_migration',[]),start=migrationStart(state,capture);
 if(!send){
  console.log(JSON.stringify({action:'import_page',contract:address,from_page:start,to_page:capture.pages.length-1,root:capture.paged_predecessor.root,next:'Repeat with --send and OPERATOR_KEY_FILE pointing to the dedicated v6 verifier key file.'},null,2));
  return;
 }
 const {loadLocalSigner,toolRoot}=await import('./problem-agent.mjs');
 const account=loadLocalSigner(process.env.OPERATOR_KEY_FILE,[toolRoot,path.resolve(directory)]);
 const config=await read(reader,address,'get_config',[]);
 need(typeof config?.verifier==='string'&&account.address.toLowerCase()===config.verifier.toLowerCase(),'dedicated v6 verifier signer required');
 const client=clientFor(fs.readFileSync(fs.realpathSync(process.env.OPERATOR_KEY_FILE),'utf8').trim());
 const journalFile=path.join(directory,'import-journal.json'),journal=fs.existsSync(journalFile)?JSON.parse(fs.readFileSync(journalFile,'utf8')):{contract:address.toLowerCase(),root:capture.paged_predecessor.root,transactions:{}};
 need(journal.contract===address.toLowerCase()&&journal.root===capture.paged_predecessor.root,'journal belongs to another migration');
 const write=async(index,pageJson)=>{
  const tx=await journaledTransaction({client,address,sender:account.address,method:'import_page',args:[index,pageJson],transactions:journal.transactions,stage:'page-'+index,save:async()=>saveJSON(journalFile,journal)});
  // The finalized receipt binds the call; readback gives the resulting state.
  const after=await read(reader,address,'get_migration',[]);
  const result={page:Number(after.next_page)-1,imported:JSON.parse(pageJson).items.length,head:after.head,complete:after.complete===true};
  console.log(JSON.stringify({...result,hash:tx.hash}));
  return result;
 };
 await importPages({write,pages:capture.pages,heads:capture.heads,count:capture.paged_predecessor.count,startIndex:start});
 console.log(JSON.stringify({status:'migration complete',contract:address,root:capture.paged_predecessor.root},null,2));
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)await main();
export {main};
