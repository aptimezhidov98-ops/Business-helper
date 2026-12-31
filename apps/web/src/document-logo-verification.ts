import {type DocumentLogo,type DocumentTemplateProfile} from '../../../packages/domain/src/document-template.ts';
import {prepareDocumentLogo} from './document-logo-browser.ts';

// The profile validator has already proved canonical base64, PNG layout/CRC,
// JPEG header and dimensions. Pixel proof is required only before admitting
// new immutable image bytes, not on ordinary archive or document reads.
const logoKey=(logo:DocumentLogo)=>`${logo.mime}:${logo.width}:${logo.height}:${logo.data}`;
function introduced(previous:DocumentTemplateProfile|undefined,next:DocumentTemplateProfile|undefined):DocumentLogo[]{
 const known=new Set(previous?.logos.map(logoKey));return (next?.logos??[]).filter(logo=>!known.has(logoKey(logo)));
}
export async function verifyNewDocumentLogos(previous:DocumentTemplateProfile|undefined,next:DocumentTemplateProfile|undefined):Promise<readonly DocumentLogo[]>{
 const logos=introduced(previous,next);
 for(const logo of logos)await verifyDocumentLogoPixels(logo);
 return Object.freeze(logos);
}
export function assertVerifiedDocumentLogos(previous:DocumentTemplateProfile|undefined,next:DocumentTemplateProfile|undefined,proof:readonly DocumentLogo[]):void{
 const verified=new Set(proof.map(logoKey));if(introduced(previous,next).some(logo=>!verified.has(logoKey(logo))))throw new Error('Логотип изменился после проверки. Проверьте оформление заново.');
}
/** Shared admission proof, used before presenting a new draft and again
 * before admitting new immutable bytes to saved/archived history. */
export async function verifyDocumentLogoPixels(logo:DocumentLogo):Promise<void>{
 try{
  const raw=Uint8Array.from(atob(logo.data),ch=>ch.charCodeAt(0));
  if(logo.mime==='image/jpeg'){verifyJpegHeaderHuffman(raw);await prepareDocumentLogo(logo);return;}
  await verifyPngInflation(raw,logo);
  // Reuse the actual PNG decoder already used by the local PDF renderer.
  const {decode,convertIndexedToRgb}=await import('fast-png'),image=decode(raw,{checkCrc:true});
  if(image.width!==logo.width||image.height!==logo.height||!image.data.length||image.channels!==pngChannels(raw[25]))throw Error('PNG dimensions or channels');
  if(raw[25]===3){
   if(!image.palette?.length||image.palette.some(entry=>entry.length!==3&&entry.length!==4))throw Error('PNG palette channels');
   convertIndexedToRgb(image); // require actual palette values, not just decoded indices
  }
 }catch(error){throw new Error('Не удалось декодировать логотип '+(logo.mime==='image/png'?'PNG':'JPEG')+'. Выберите другое изображение.',{cause:error});}
}
// Validate the declared table lengths in the first JPEG header. The
// native decoder still validates compressed image data; this preflight
// merely prevents an impossible DHT declaration from being admitted by a
// permissive decoder. Progressive JPEG scans are not independently decoded.
function verifyJpegHeaderHuffman(raw:Uint8Array):void{
 const view=new DataView(raw.buffer,raw.byteOffset,raw.byteLength);
 for(let offset=2;offset+4<=raw.length;){
  if(raw[offset++]!==255)throw Error('JPEG marker');
  while(raw[offset]===255)offset++;
  const marker=raw[offset++];if(marker===218)return;
  if(offset+2>raw.length)throw Error('JPEG header');
  const end=offset+view.getUint16(offset);
  if(end<offset+2||end>raw.length)throw Error('JPEG segment');
  if(marker===196){
   for(let cursor=offset+2;cursor<end;){
    if(cursor+17>end)throw Error('JPEG Huffman table length');
    let symbols=0;for(let i=1;i<=16;i++)symbols+=raw[cursor+i];
    cursor+=17;
    if(symbols>256||cursor+symbols>end)throw Error('JPEG Huffman table length');
    cursor+=symbols;
   }
  }
  offset=end;
 }
}
const pngChannels=(colour:number)=>[1,0,3,1,2,0,4][colour];
// All admitted IDAT bytes must inflate to exactly the dimensions and PNG
// scanline layout. Preflight the existing decoder's synchronous allocations;
// it must not inflate an arbitrary-size compressed blob into memory.
async function verifyPngInflation(raw:Uint8Array,logo:DocumentLogo):Promise<void>{
 const colour=raw[25],channels=pngChannels(colour),depth=raw[24];
 const passes=raw[28]?[[0,0,8,8],[4,0,8,8],[0,4,4,8],[2,0,4,4],[0,2,2,4],[1,0,2,2],[0,1,1,2]]:[[0,0,1,1]];
 let expected=0;
 for(const [x,y,dx,dy] of passes){const width=Math.ceil((logo.width-x)/dx),height=Math.ceil((logo.height-y)/dy);if(width>0&&height>0)expected+=(1+Math.ceil(width*channels*depth/8))*height;}
 const view=new DataView(raw.buffer,raw.byteOffset,raw.byteLength),compressed=new Uint8Array(raw.length);let length=0,icc=false,palette=0,transparency=false,seenData=false,dataEnded=false;
 for(let offset=8;offset+12<=raw.length;){
  const size=view.getUint32(offset),end=offset+8+size,kind=String.fromCharCode(...raw.subarray(offset+4,offset+8)),chunk=raw.subarray(offset+8,end);
  if(kind==='IDAT'){
   if(dataEnded||colour===3&&!palette)throw Error('PNG image data order');
   seenData=true;compressed.set(chunk,length);length+=chunk.length;
  }else{
   if(seenData)dataEnded=true;
   if(kind==='PLTE'){
    // Palette size and order are part of the pixel allocation envelope.
    if(palette||transparency||seenData||colour===0||colour===4||size<3||size%3!==0||size/3>(colour===3?2**depth:256))throw Error('PNG palette');
    palette=size/3;
   }else if(kind==='tRNS'){
    // fast-png appends indexed alpha channels per chunk. Accept at most
    // one before decoding so each palette entry remains RGB(A), not N-channel.
    if(transparency||seenData||!validTransparency(colour,depth,palette,chunk))throw Error('PNG transparency');
    transparency=true;
   }else if(kind==='iCCP'){
    const separator=chunk.indexOf(0);if(icc||palette||seenData||separator<1||separator>79||chunk[separator+1]!==0)throw Error('PNG ICC profile');icc=true;
    // An embedded colour profile must also have a bounded expansion before
    // the renderer's decoder can examine it (1 MiB is ample for a logo).
    await inflateBounded(chunk.subarray(separator+2),1024*1024);
   }else if(['acTL','fcTL','fdAT'].includes(kind))throw Error('Animated logo');
  }
  offset=end+4;
 }
 if(await inflateBounded(compressed.subarray(0,length),expected)!==expected)throw Error('PNG scanline length');
}
function validTransparency(colour:number,depth:number,palette:number,chunk:Uint8Array):boolean{
 if(colour===3)return chunk.length>0&&chunk.length<=palette;
 if((colour!==0&&colour!==2)||chunk.length!==(colour===0?2:6))return false;
 const limit=2**depth;for(let i=0;i<chunk.length;i+=2){if((chunk[i]*256+chunk[i+1])>=limit)return false;}return true;
}
async function inflateBounded(bytes:Uint8Array,max:number):Promise<number>{
 let offset=0;const source=new ReadableStream<BufferSource>({pull(controller){
  if(offset>=bytes.length){controller.close();return;}
  controller.enqueue(Uint8Array.from(bytes.subarray(offset,offset+1024)));offset+=1024;
 }});
 const reader=source.pipeThrough(new DecompressionStream('deflate')).getReader();let total=0;
 try{while(true){const {done,value}=await reader.read();if(done)return total;total+=value.byteLength;if(total>max)throw Error('PNG inflated size');}}
 finally{await reader.cancel();reader.releaseLock();}
}
