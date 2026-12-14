// Explicit opt-in for a continuous judge recovery. The caller authenticates a
// fresh funding request for the previous hash and the still-unused assignment.
// journaledTransaction retains all signing, nonce and receipt checks.
import {abi} from 'genlayer-js';
import {confirmedUndetermined} from './review-transaction.mjs';
import {journaledTransaction} from './journaled-transaction.mjs';
import {operatorHistory} from './studio-history.mjs';

const validHash = h => typeof h==='string' && /^0x[a-f0-9]{64}$/.test(h) && !/^0x0+$/.test(h);

export async function journaledJuryVote(options,authorize) {
  const {client,address,sender,method,args,independent,transactions,stage,save,recoverOnly} = options;
  const entry=transactions[stage], hash=entry?.hash;
  const previous=entry?.undeterminedAttempts ?? [];
  if (method!=='judge' || independent!==true || args.length!==2 || typeof args[1]!=='string' ||
      !Array.isArray(previous) || !previous.every(validHash) || new Set(previous).size!==previous.length ||
      previous.includes(hash) || (entry && Object.hasOwn(entry,'undeterminedAttempts') && !previous.length))
    throw Error('Invalid jury vote or retry history');

  const excluded=new Map();
  function verify(receipt,tx) {
    if (!confirmedUndetermined(receipt,{hash:tx,address,sender,method,args}) ||
        ![receipt.chain_id,receipt.chainId].every(value=>value===undefined || [61999,'61999'].includes(value)))
      throw Error('Expected a finalized undetermined vote on this exact jury assignment');
    const bytes=receipt.data.calldata.raw;
    if (!(bytes instanceof Uint8Array || Array.isArray(bytes) && bytes.every(n=>Number.isInteger(n) && n>=0 && n<=255)))
      throw Error('Malformed jury retry calldata');
    const raw=Buffer.from(bytes);
    if (!['method',''].some(field=>raw.equals(abi.calldata.encode({[field]:method,args}))))
      throw Error('Unexpected jury retry calldata');
    excluded.set(tx,raw.toString('base64'));
  }
  for (const tx of previous) verify(await client.getTransaction({hash:tx}),tx);

  const reader=Object.create(client);
  reader.readOperatorHistory=async query=>{
    const rows=await operatorHistory(client,query);
    return rows.filter(row=>{
      const tx=row?.hash?.toLowerCase();
      if (!excluded.has(tx)) return true;
      if (row.from_address?.toLowerCase()!==sender || row.to_address?.toLowerCase()!==address ||
          row.type!==2 || row.data?.calldata!==excluded.get(tx))
        throw Error('Changed excluded jury transaction in operator history');
      return false;
    });
  };

  // Let the ordinary journal verify the existing intent and wait for the
  // exact hash first. An initial submission, unknown intent or lost response
  // can never rotate in this pass. A timeout alone cannot authorize anything.
  let observed;
  if (recoverOnly && validHash(hash) && entry.intent && !entry.receipt && !entry.failedReceipt &&
      !entry.ambiguousHistory && !entry.transportFailure) {
    reader.getTransaction=async query=>{
      const receipt=await client.getTransaction(query);
      if (query.hash===hash) observed=receipt;
      return receipt;
    };
  }
  try {
    return await journaledTransaction({...options,client:reader,save:async()=>{
      // A consumed nonce cannot erase the list of prior votes. Keep the
      // durable replacement intent fenced if its exact hash is still unknown.
      if (previous.length && !transactions[stage]) throw Error('Unresolved jury retry intent');
      await save();
    }});
  } catch (error) {
    if (!observed || !confirmedUndetermined(observed,{hash,address,sender,method,args})) throw error;
    verify(observed,hash);
    if (await authorize({id:args[0],hash,jury:address,evidenceJSON:args[1]})!==true) throw error;
  }

  // Keep the original hash until a replacement has an intent or a recovered
  // call. A failed pre-sign save restores the prior operation on rollback.
  const active={};
  return journaledTransaction({...options,client:reader,transactions:active,recoverOnly:false,save:async()=>{
    if (active[stage]) {
      active[stage].undeterminedAttempts=[...previous,hash];
      transactions[stage]=active[stage];
    } else transactions[stage]=entry;
    await save();
  }});
}
