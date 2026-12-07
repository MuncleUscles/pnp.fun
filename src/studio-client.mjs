import {abi,createClient} from 'genlayer-js';
import {studionet} from 'genlayer-js/chains';

const utf8Exact=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
const HEX_TABLE=Array.from({length:256},(_,i)=>i.toString(16).padStart(2,'0'));
const bytesToHex=bytes=>{let s='0x';for(let i=0;i<bytes.length;i++)s+=HEX_TABLE[bytes[i]];return s;};
function hexToBytes(hex){
  const clean=hex.startsWith('0x')||hex.startsWith('0X')?hex.slice(2):hex;
  if(clean.length%2!==0||!/^[0-9a-fA-F]*$/.test(clean))throw Error('Invalid hex calldata');
  const out=new Uint8Array(clean.length/2);
  for(let i=0;i<out.length;i++)out[i]=parseInt(clean.slice(i*2,i*2+2),16);
  return out;
}
function readULeb128(data,idx){
  let res=0n,shift=0n;
  for(;;){
    if(idx.i>=data.length)throw Error('Truncated calldata uleb128');
    const b=data[idx.i++];
    res+=BigInt(b&127)<<shift;
    if(b<128)return res;
    shift+=7n;
  }
}
// genlayer-js abi.calldata.decode omits {ignoreBOM:true} on TextDecoder, which
// silently strips a leading U+FEFF from UTF-8 strings and map keys whereas
// GenVM Python bytes.decode('utf-8') and TextEncoder preserve it.
export function decodeStudioCalldata(input,{jsonSafe=false}={}){
  const data=typeof input==='string'?hexToBytes(input):input instanceof Uint8Array?input:Uint8Array.from(input);
  const idx={i:0},MAX_SAFE=9007199254740991n;
  const step=()=>{
    const cur=readULeb128(data,idx);
    if(cur===0n)return null;
    if(cur===8n)return false;
    if(cur===16n)return true;
    if(cur===24n){
      if(idx.i+20>data.length)throw Error('Truncated calldata address');
      const raw=data.subarray(idx.i,idx.i+=20);
      return jsonSafe?bytesToHex(raw):abi.calldata.decode(Uint8Array.of(24,...raw));
    }
    const type=Number(cur&7n),rest=cur>>3n;
    if(type===1)return jsonSafe?(rest<=MAX_SAFE?Number(rest):rest.toString(10)):rest;
    if(type===2){const val=-1n-rest;return jsonSafe?(-val<=MAX_SAFE?Number(val):val.toString(10)):val;}
    if(type===3){
      const len=Number(rest);
      if(!Number.isSafeInteger(len)||idx.i+len>data.length)throw Error('Truncated calldata bytes');
      const raw=data.slice(idx.i,idx.i+=len);
      return jsonSafe?bytesToHex(raw):raw;
    }
    if(type===4){
      const len=Number(rest);
      if(!Number.isSafeInteger(len)||idx.i+len>data.length)throw Error('Truncated calldata string');
      return utf8Exact.decode(data.subarray(idx.i,idx.i+=len));
    }
    if(type===5){
      const len=Number(rest);
      if(!Number.isSafeInteger(len))throw Error('Invalid calldata array length');
      const out=[];
      for(let k=0;k<len;k++)out.push(step());
      return out;
    }
    if(type===6){
      const len=Number(rest);
      if(!Number.isSafeInteger(len))throw Error('Invalid calldata map length');
      const out=jsonSafe?{}:new Map();
      for(let k=0;k<len;k++){
        const kLen=Number(readULeb128(data,idx));
        if(!Number.isSafeInteger(kLen)||idx.i+kLen>data.length)throw Error('Truncated calldata key');
        const key=utf8Exact.decode(data.subarray(idx.i,idx.i+=kLen));
        const val=step();
        if(jsonSafe)Object.defineProperty(out,key,{value:val,enumerable:true,configurable:true,writable:true});
        else out.set(key,val);
      }
      return out;
    }
    throw Error(`Unsupported calldata tag ${type}`);
  };
  const res=step();
  if(idx.i!==data.length)throw Error('Trailing calldata bytes');
  return res;
}

// A reviewed Studio pilot ceiling, in native base units (18 decimals). This is
// a transaction fee deposit, unrelated to the contribution-points ledger.
export const MAX_STUDIO_FEE_DEPOSIT=250_000_000_000_000_000n;
export const STUDIO_CONSENSUS_ROTATIONS=5;
export const STUDIO_FEE_ESTIMATE=Object.freeze({
  leaderTimeunitsAllocation:100n,validatorTimeunitsAllocation:200n,
  appealRounds:0n,rotations:Object.freeze([BigInt(STUDIO_CONSENSUS_ROTATIONS)]),
});

export function studioEnvelopeFailure(error){
  // SDK 2.0 preserves this outer hash in a controlled error prefix. It is a
  // diagnostic hint, never a native receipt or permission to broadcast again.
  const match=typeof error?.message==='string'&&error.message.match(/^Transaction reverted: EVM tx (0x[a-fA-F0-9]{64})(?:\. ([\s\S]*))?$/);
  return match?{kind:'studio-envelope-reverted',hash:match[1].toLowerCase(),reason:(match[2]||'No reason supplied').slice(0,300),verified:false}:null;
}

export function requireStudioFeeQuote(quote){
  const d=quote?.distribution,keys=['leaderTimeunitsAllocation','validatorTimeunitsAllocation','appealRounds',
    'executionBudgetPerRound','executionConsumed','totalMessageFees','maxPriceGenPerTimeUnit',
    'storageFeeMaxGasPrice','receiptFeeMaxGasPrice'];
  if(typeof quote?.policy?.enabled!=='boolean'||typeof quote.feeValue!=='bigint'||quote.feeValue<0n||
    quote.feeValue>MAX_STUDIO_FEE_DEPOSIT||(quote.policy.enabled&&quote.feeValue===0n)||
    !d||keys.some(k=>typeof d[k]!=='bigint'||d[k]<0n)||d.leaderTimeunitsAllocation!==100n||
    d.validatorTimeunitsAllocation!==200n||d.appealRounds!==0n||d.executionConsumed!==0n||d.totalMessageFees!==0n||
    !Array.isArray(d.rotations)||d.rotations.length!==1||d.rotations[0]!==BigInt(STUDIO_CONSENSUS_ROTATIONS)||
    (quote.messageAllocations!==undefined&&(!Array.isArray(quote.messageAllocations)||quote.messageAllocations.length!==0)))
    throw Object.assign(Error('Studio fee quote is invalid or exceeds the 0.25 GEN pilot deposit cap; no transaction was signed'),{code:'STUDIO_FEE_QUOTE_REJECTED'});
  return {distribution:d,feeValue:quote.feeValue};
}

export function withStudioFees(client){
  if(client.chain?.id!==61999||client.chain.isStudio!==true)throw Error('The reviewed Studio fee policy requires chain 61999');
  for(const method of ['writeContract','deployContract']){
    const send=client[method].bind(client);
    client[method]=async args=>{
      if(!args||Object.hasOwn(args,'fees')||Object.hasOwn(args,'consensusMaxRotations')||(args.value!==undefined&&BigInt(args.value)!==0n))
        throw Error('Studio pilot writes use the reviewed fee quote and no transferred value');
      // This reads prices only. Never simulate a model judgment to obtain fees.
      const quote=await client.estimateTransactionFees({...STUDIO_FEE_ESTIMATE,rotations:[...STUDIO_FEE_ESTIMATE.rotations]});
      return send({...args,consensusMaxRotations:STUDIO_CONSENSUS_ROTATIONS,fees:requireStudioFeeQuote(quote)});
    };
  }
  if(typeof client.readContract==='function'&&typeof client.request==='function'){
    const rawRead=client.readContract.bind(client);
    client.readContract=async args=>{
      if(args?.rawReturn)return rawRead(args);
      const rawHex=await rawRead({...args,rawReturn:true});
      return decodeStudioCalldata(rawHex,{jsonSafe:args?.jsonSafeReturn??true});
    };
  }
  const signer=client.account;
  if(signer?.type==='local' && typeof signer.signTransaction==='function'){
    client.writeContractWithIntent=(args,beforeSign)=>client.writeContract({
      ...args,
      account:{
        ...signer,
        async signTransaction(...params){
          const rawNonce=params[0]?.nonce;
          const nonce=typeof rawNonce==='bigint'?Number(rawNonce):typeof rawNonce==='number'?rawNonce:undefined;
          await beforeSign({
            signedAt:new Date().toISOString(),
            ...(Number.isSafeInteger(nonce)&&nonce>=0?{nonce}:{}),
          });
          return signer.signTransaction(...params);
        },
      },
    });
  }
  return client;
}

export const createStudioClient=({account,endpoint}={})=>withStudioFees(createClient({chain:studionet,...(account?{account}:{}),...(endpoint?{endpoint}:{})}));
