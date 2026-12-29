/** A small preflight for ordinary, bounded OOXML ZIPs before SheetJS sees bytes. */
export const XLSX_MAX_BYTES=2*1024*1024;
const MAX_EXPANDED=16*1024*1024,MAX_MEMBER=8*1024*1024,MAX_ENTRIES=128;
const LOCAL=0x04034b50,CENTRAL=0x02014b50,EOCD=0x06054b50,DESCRIPTOR=0x08074b50;
const UTF8=0x800,DATA_DESCRIPTOR=8;
const invalid=()=>new Error('Повреждённый или неподдерживаемый архив XLSX.');
const tooLarge=()=>new Error('XLSX превышает предел размера или числа частей.');
type ZipEntry={name:string;offset:number;flags:number;method:number;compressed:number;expanded:number;crc:number};
const decoder=new TextDecoder('utf-8',{fatal:true});
function bounds(view:DataView,at:number,size:number){
 if(!Number.isSafeInteger(at)||!Number.isSafeInteger(size)||at<0||size<0||at+size>view.byteLength)throw invalid();
}
function u16(view:DataView,at:number):number{bounds(view,at,2);return view.getUint16(at,true);}
function u32(view:DataView,at:number):number{bounds(view,at,4);return view.getUint32(at,true);}
function bytesAt(view:DataView,at:number,size:number):Uint8Array<ArrayBuffer>{
 bounds(view,at,size);return new Uint8Array(new Uint8Array(view.buffer,view.byteOffset+at,size));
}
function safeName(view:DataView,at:number,length:number,flags:number):string{
 if(!length||length>255)throw invalid();
 const bytes=bytesAt(view,at,length);
 if(!(flags&UTF8)&&bytes.some(value=>value>127))throw invalid();
 let name:string;try{name=decoder.decode(bytes);}catch{throw invalid();}
 // OOXML parts in this supported profile have ordinary relative ASCII paths.
 if(!/^[A-Za-z0-9._\[\]\/\-]+$/.test(name)||name.split('/').some(part=>!part||part==='.'||part==='..'))throw invalid();
 return name;
}
function extras(view:DataView,at:number,length:number){
 const end=at+length;bounds(view,at,length);
 while(at<end){
  if(at+4>end)throw invalid();
  const kind=u16(view,at),size=u16(view,at+2);at+=4;
  // ZIP64, Unicode path override and AES are outside the supported profile.
  if(at+size>end||[1,0x7075,0x9901].includes(kind))throw invalid();
  at+=size;
 }
}
function endRecord(view:DataView):number{
 for(let p=view.byteLength-22;p>=Math.max(0,view.byteLength-22-65535);p--){
  if(u32(view,p)===EOCD&&p+22+u16(view,p+20)===view.byteLength)return p;
 }
 throw invalid();
}
function directory(view:DataView):{entries:ZipEntry[];offset:number}{
 const end=endRecord(view),count=u16(view,end+10),size=u32(view,end+12),offset=u32(view,end+16);
 if(u16(view,end+4)||u16(view,end+6)||count!==u16(view,end+8)||!count||offset+size!==end)throw invalid();
 if(count>MAX_ENTRIES)throw tooLarge();
 const entries:ZipEntry[]=[],names=new Set<string>();let p=offset,total=0;
 for(let i=0;i<count;i++){
  if(p+46>end||u32(view,p)!==CENTRAL)throw invalid();
  const flags=u16(view,p+8),method=u16(view,p+10),crc=u32(view,p+16),compressed=u32(view,p+20),expanded=u32(view,p+24);
  const nameLength=u16(view,p+28),extraLength=u16(view,p+30),commentLength=u16(view,p+32),localOffset=u32(view,p+42);
  if(flags&~0x080e||![0,8].includes(method)||(method===0&&(flags&6||compressed!==expanded))||u16(view,p+34)||localOffset>=offset)throw invalid();
  if(p+46+nameLength+extraLength+commentLength>end)throw invalid();
  if(expanded>MAX_MEMBER||(total+=expanded)>MAX_EXPANDED||compressed>XLSX_MAX_BYTES)throw tooLarge();
  const name=safeName(view,p+46,nameLength,flags),folded=name.toLowerCase();
  if(names.has(folded))throw invalid();names.add(folded);
  if((u16(view,p+4)>>8)===3&&((u32(view,p+38)>>>16)&0xf000)===0xa000)throw invalid();
  extras(view,p+46+nameLength,extraLength);
  entries.push({name,offset:localOffset,flags,method,compressed,expanded,crc});p+=46+nameLength+extraLength+commentLength;
 }
 if(p!==end)throw invalid();
 return {entries:entries.sort((a,b)=>a.offset-b.offset),offset};
}
function localPayload(view:DataView,e:ZipEntry,next:number):Uint8Array<ArrayBuffer>{
 const p=e.offset;
 if(p+30>next||u32(view,p)!==LOCAL||u16(view,p+6)!==e.flags||u16(view,p+8)!==e.method)throw invalid();
 const crc=u32(view,p+14),compressed=u32(view,p+18),expanded=u32(view,p+22),n=u16(view,p+26),x=u16(view,p+28),start=p+30+n+x,end=start+e.compressed;
 if(start>next||end>next||safeName(view,p+30,n,e.flags)!==e.name)throw invalid();
 extras(view,p+30+n,x);
 if(e.flags&DATA_DESCRIPTOR){
  if((crc!==0&&crc!==e.crc)||(compressed!==0&&compressed!==e.compressed)||(expanded!==0&&expanded!==e.expanded))throw invalid();
  const signed=next-end===16;
  if((!signed&&next-end!==12)||(signed&&u32(view,end)!==DESCRIPTOR))throw invalid();
  const d=end+(signed?4:0);
  if(u32(view,d)!==e.crc||u32(view,d+4)!==e.compressed||u32(view,d+8)!==e.expanded)throw invalid();
 }else if(end!==next||crc!==e.crc||compressed!==e.compressed||expanded!==e.expanded)throw invalid();
 return bytesAt(view,start,e.compressed);
}
const CRC_TABLE=new Uint32Array(256);
for(let i=0;i<256;i++){let c=i;for(let j=0;j<8;j++)c=c&1?0xedb88320^(c>>>1):c>>>1;CRC_TABLE[i]=c;}
function crc32(data:Uint8Array):number{let c=0xffffffff;for(const byte of data)c=CRC_TABLE[(c^byte)&255]^(c>>>8);return (c^0xffffffff)>>>0;}
async function inflate(data:Uint8Array<ArrayBuffer>,expected:number):Promise<Uint8Array<ArrayBuffer>>{
 // Stream and count actual expansion, not merely the untrusted ZIP size fields.
 let reader:ReadableStreamDefaultReader<Uint8Array>|undefined;
 try{
  reader=new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
  const result=new Uint8Array(expected);let pos=0;
  for(;;){
   const {done,value}=await reader.read();if(done)break;
   if(pos+value.byteLength>expected)throw invalid();
   result.set(value,pos);pos+=value.byteLength;
  }
  if(pos!==expected)throw invalid();
  return result;
 }catch{
  try{await reader?.cancel();}catch{/* Already failed. */}
  throw invalid();
 }finally{reader?.releaseLock();}
}
/** A locally generated archive must obey the same declared-size limits. */
export function checkGeneratedXlsxZip(input:Uint8Array):void{
 if(input.byteLength>XLSX_MAX_BYTES)throw tooLarge();
 directory(new DataView(input.buffer,input.byteOffset,input.byteLength));
}
export type VerifiedXlsxZip={readonly bytes:Uint8Array<ArrayBuffer>;readonly xml:ReadonlyMap<string,string>};
export async function verifyXlsxZip(input:Uint8Array):Promise<VerifiedXlsxZip>{
 if(!(input instanceof Uint8Array)||input.byteLength<22)throw invalid();
 if(input.byteLength>XLSX_MAX_BYTES)throw tooLarge();
 // Pin the exact bytes for preflight and subsequent parse across awaits.
 const bytes=new Uint8Array(input),view=new DataView(bytes.buffer);
 const {entries,offset}=directory(view);
 if(entries[0].offset!==0)throw invalid(); // No executable prefix or embedded ZIP.
 const xml=new Map<string,string>();
 for(let i=0;i<entries.length;i++){
  const entry=entries[i],compressed=localPayload(view,entry,entries[i+1]?.offset??offset);
  const data=entry.method===8?await inflate(compressed,entry.expanded):compressed;
  if(data.length!==entry.expanded||crc32(data)!==entry.crc)throw invalid();
  if(/\.(?:xml|rels)$/i.test(entry.name)){
   let value:string;try{value=decoder.decode(data);}catch{throw invalid();}
   if(/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(value))throw invalid();
   xml.set(entry.name,value);
  }else throw invalid(); // Ordinary tabular workbooks only; no binary payloads.
  if(/(?:^|\/)(?:vba[^/]*|macrosheets|externalLinks|activeX|embeddings|customUI|connections\.xml|queryTables)(?:\/|$)/i.test(entry.name))throw invalid();
 }
 return {bytes,xml};
}
