export async function boundedJSON(response, maximum, source = 'GitHub') {
  const declared=response.headers.get('content-length');
  if(declared!==null&&(!/^\d+$/.test(declared)||Number(declared)>maximum)){
    response.body?.cancel().catch(()=>{});
    throw Object.assign(Error(`${source} response exceeds the byte limit`), { code: 'RESPONSE_BYTE_LIMIT' });
  }
  if(!response.body?.getReader)throw Error(`Readable ${source} response required`);
  const reader=response.body.getReader(),chunks=[];let total=0;
  try{
    for(;;){
      const {done,value}=await reader.read();if(done)break;
      if(!(value instanceof Uint8Array))throw Error(`Invalid ${source} response bytes`);
      total+=value.byteLength;
      if(total>maximum)throw Object.assign(Error(`${source} response exceeds the byte limit`), { code: 'RESPONSE_BYTE_LIMIT' });
      chunks.push(value);
    }
    const bytes=new Uint8Array(total);let offset=0;
    for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
    return JSON.parse(new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes));
  }finally{reader.cancel().catch(()=>{});reader.releaseLock();}
}
