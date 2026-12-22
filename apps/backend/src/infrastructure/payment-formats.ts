import type {RepaymentFormatPort} from '../application/ports.js';

export const maxPaymentQrBytes=196608;
export const maxPaymentQrSide=1024;

/** A bounded, single-frame PNG. Compressed metadata and interlacing are not
 * supported for payment instructions; only the image stream is decompressed. */
export function paymentQr(value:unknown):{bytes:Uint8Array;data:Uint8Array;rowBytes:number;height:number;width:number;depth:number;palette:number}|null{
  if(typeof value!=='string'||value.length>22+4*Math.ceil(maxPaymentQrBytes/3)||!value.startsWith('data:image/png;base64,'))return null;
  const encoded=value.slice(22);
  if(!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded))return null;
  let bytes:Uint8Array;try{const decoded=atob(encoded);if(btoa(decoded)!==encoded)return null;bytes=Uint8Array.from(decoded,char=>char.charCodeAt(0));}catch{return null;}
  if(bytes.length<57||bytes.length>maxPaymentQrBytes||[137,80,78,71,13,10,26,10].some((byte,index)=>bytes[index]!==byte))return null;
  const view=new DataView(bytes.buffer),chunks:Uint8Array[]=[];
  let width=0,height=0,depth=0,color=-1,palette=0,rowBytes=0,ended=false,dataEnded=false,transparency=false;
  for(let offset=8;offset<bytes.length;){
    if(offset+12>bytes.length)return null;
    const length=view.getUint32(offset),end=offset+12+length;
    if(end>bytes.length)return null;
    const type=String.fromCharCode(...bytes.subarray(offset+4,offset+8));
    if(!/^[A-Za-z]{4}$/.test(type)||type[2]!==type[2]!.toUpperCase())return null;
    let crc=0xffffffff;
    for(let index=offset+4;index<end-4;index++){crc^=bytes[index]!;for(let bit=0;bit<8;bit++)crc=crc&1?0xedb88320^(crc>>>1):crc>>>1;}
    if(((crc^0xffffffff)>>>0)!==view.getUint32(end-4))return null;
    const start=offset+8;
    if(type==='IHDR'){
      if(offset!==8||length!==13)return null;
      width=view.getUint32(start);height=view.getUint32(start+4);depth=bytes[start+8]!;color=bytes[start+9]!;
      if(width<1||width>maxPaymentQrSide||height!==width||!([0,3].includes(color)?[1,2,4,8].includes(depth):[2,4,6].includes(color)&&depth===8)||bytes[start+10]!==0||bytes[start+11]!==0||bytes[start+12]!==0)return null;
      const channels=color===2?3:color===4?2:color===6?4:1;rowBytes=Math.ceil(width*depth*channels/8)+1;
    }else{
      if(!width)return null;
      if(type==='IDAT'){
        if(dataEnded||color===3&&!palette)return null;
        chunks.push(bytes.subarray(start,start+length));
      }else{
        if(chunks.length)dataEnded=true;
        if(type==='PLTE'){
          if(palette||chunks.length||color===0||color===4||!length||length%3||length>768||color===3&&length/3>2**depth)return null;
          palette=length/3;
        }else if(type==='IEND'){
          if(length||!chunks.length||end!==bytes.length)return null;ended=true;
        }else if(type==='tRNS'){
          if(transparency||chunks.length||!(color===0?length===2:color===2?length===6:color===3&&palette>0&&length>0&&length<=palette))return null;transparency=true;
        }else if(type==='pHYs'){
          if(chunks.length||length!==9||bytes[start+8]!>1)return null;
        }else if(type==='gAMA'){
          if(chunks.length||length!==4||!view.getUint32(start))return null;
        }else if(type==='sRGB'){
          if(chunks.length||length!==1||bytes[start]!>3)return null;
        }else if(type==='cHRM'){
          if(chunks.length||length!==32)return null;
        }else return null;
      }
    }
    offset=end;
  }
  if(!ended)return null;
  const size=chunks.reduce((total,chunk)=>total+chunk.length,0),data=new Uint8Array(size);let offset=0;
  for(const chunk of chunks){data.set(chunk,offset);offset+=chunk.length;}
  return {bytes,data,rowBytes,height,width,depth,palette:color===3?palette:0};
}

export async function validPaymentQr(value:unknown):Promise<boolean>{
  const png=paymentQr(value);if(!png)return false;
  const expected=png.rowBytes*png.height,decoded=new Uint8Array(expected);let input=0,total=0;
  const decoder=new DecompressionStream('deflate');
  type CompressedChunk=typeof decoder.writable extends WritableStream<infer T>?T:never;
  // Small input chunks bound expansion before the reader can cancel a bomb.
  const source=new ReadableStream<CompressedChunk>({pull(controller){if(input===png.data.length){controller.close();return;}controller.enqueue(png.data.slice(input,input+256));input=Math.min(input+256,png.data.length);}});
  const reader=source.pipeThrough(decoder).getReader();
  try{
    while(true){const chunk=await reader.read();if(chunk.done)break;if(chunk.value.length>expected-total)return false;decoded.set(chunk.value,total);total+=chunk.value.length;}
    if(total!==expected)return false;
    let previous=new Uint8Array(png.rowBytes-1);
    for(let row=0;row<png.height;row++){
      const filter=decoded[row*png.rowBytes]!;if(filter>4)return false;
      if(!png.palette)continue;
      const current=decoded.slice(row*png.rowBytes+1,(row+1)*png.rowBytes);
      for(let index=0;index<current.length;index++){
        const left=current[index-1]??0,up=previous[index]!,corner=previous[index-1]??0,p=left+up-corner;
        const paeth=Math.abs(p-left)<=Math.abs(p-up)&&Math.abs(p-left)<=Math.abs(p-corner)?left:Math.abs(p-up)<=Math.abs(p-corner)?up:corner;
        current[index]=(current[index]!+(filter===1?left:filter===2?up:filter===3?Math.floor((left+up)/2):filter===4?paeth:0))&255;
      }
      for(let x=0;x<png.width;x++){const bit=x*png.depth,index=(current[Math.floor(bit/8)]!>>>(8-png.depth-bit%8))&((1<<png.depth)-1);if(index>=png.palette)return false;}
      previous=current;
    }
    return true;
  }catch{return false;}finally{try{await reader.cancel();}catch{/* Decoder errors are validation failures. */}reader.releaseLock();}
}

export function validActionUrl(value:string):boolean{
  try{const url=new URL(value);return url.protocol==='https:'&&!url.username&&!url.password;}
  catch{return false;}
}
export const repaymentFormats:RepaymentFormatPort={validActionUrl,validQrContainer:value=>paymentQr(value)!==null,validQr:validPaymentQr};
