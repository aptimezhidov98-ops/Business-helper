/** Local branding is separate from document facts and source revisions.
 * Each saved revision is complete; immutable image data is shared by index
 * within one business, so editing text does not duplicate its logo. */
export const DOCUMENT_TEMPLATE_KINDS=['invoice','proposal','summary','act','estimate','finance','purchase'] as const;
export type DocumentTemplateKind=typeof DOCUMENT_TEMPLATE_KINDS[number];
export type DocumentLogo={readonly mime:'image/png'|'image/jpeg';readonly data:string;readonly width:number;readonly height:number};
export type DocumentTemplateText={readonly subtitle:string;readonly extra:string};
export type DocumentTemplateDraft={readonly logo:DocumentLogo|null;readonly accent:string|null;readonly requisites:string;readonly documents:Readonly<Record<DocumentTemplateKind,DocumentTemplateText>>};
export type DocumentTemplate=DocumentTemplateDraft&{readonly businessId:string;readonly revision:number};
type StoredRevision=Omit<DocumentTemplateDraft,'logo'>&{readonly revision:number;readonly logoIndex:number|null};
export type DocumentTemplateProfile={readonly businessId:string;readonly logos:readonly DocumentLogo[];readonly versions:readonly StoredRevision[]};
export const DOCUMENT_LOGO_MAX_BYTES=128*1024,DOCUMENT_LOGO_MAX_DIMENSION=1024;
// The dedicated save also checks the actual full 16 MiB archive before a write.
const ARCHIVE_BYTES=16*1024*1024;
const invalid=()=>new Error('Некорректное оформление документов.');
const badLogo=()=>new Error('Некорректный логотип PNG/JPEG. Выберите другое изображение.');
const obj=(x:unknown):x is Record<string,unknown>=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const exact=(x:unknown,keys:readonly string[]):x is Record<string,unknown>=>obj(x)&&Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const dense=(x:unknown):x is unknown[]=>Array.isArray(x)&&Object.keys(x).length===x.length;
const equal=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
function id(value:unknown):string{if(typeof value!=='string'||value==='demo'||!/^([a-zA-Z0-9_-]{1,128})$/.test(value))throw invalid();return value;}
function boundedText(value:unknown,max:number,single=false):string{
 if(typeof value!=='string'||value.length>max||/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(value)||single&&/[\r\n]/.test(value))throw invalid();
 return value.replace(/\r\n?/g,'\n').trim();
}
function accent(value:unknown):string|null{if(value===null)return null;if(typeof value!=='string'||!/^#[0-9a-f]{6}$/i.test(value))throw invalid();return value.toLowerCase();}
function documentTexts(value:unknown):Readonly<Record<DocumentTemplateKind,DocumentTemplateText>>{
 if(!exact(value,DOCUMENT_TEMPLATE_KINDS))throw invalid();
 return Object.freeze(Object.fromEntries(DOCUMENT_TEMPLATE_KINDS.map(kind=>{const row=value[kind];if(!exact(row,['subtitle','extra']))throw invalid();return [kind,Object.freeze({subtitle:boundedText(row.subtitle,160,true),extra:boundedText(row.extra,2000)})];})) as Record<DocumentTemplateKind,DocumentTemplateText>);
}
function bytes(data:unknown):Uint8Array{
 if(typeof data!=='string'||!data.length||data.length>4*Math.ceil(DOCUMENT_LOGO_MAX_BYTES/3)||!/^[A-Za-z0-9+/]+={0,2}$/.test(data)||data.length%4!==0)throw new Error('Логотип должен быть PNG/JPEG размером до 128 КиБ.');
 try{const raw=atob(data);if(raw.length>DOCUMENT_LOGO_MAX_BYTES||btoa(raw)!==data)throw badLogo();return Uint8Array.from(raw,ch=>ch.charCodeAt(0));}catch{throw badLogo();}
}
function dimensions(width:number,height:number){if(!Number.isSafeInteger(width)||!Number.isSafeInteger(height)||width<1||height<1||width>DOCUMENT_LOGO_MAX_DIMENSION||height>DOCUMENT_LOGO_MAX_DIMENSION)throw new Error('Размер логотипа должен быть не больше 1024 × 1024.');return {width,height};}
function crc32(raw:Uint8Array,start:number,end:number){let crc=0xffffffff;for(let i=start;i<end;i++){crc^=raw[i];for(let j=0;j<8;j++)crc=(crc>>>1)^(-(crc&1)&0xedb88320);}return (crc^0xffffffff)>>>0;}
function png(raw:Uint8Array){
 if(raw.length<45||![137,80,78,71,13,10,26,10].every((v,i)=>raw[i]===v))throw badLogo();
 const view=new DataView(raw.buffer,raw.byteOffset,raw.byteLength);let offset=8,dim:ReturnType<typeof dimensions>|null=null,hasData=false;
 while(offset+12<=raw.length){const size=view.getUint32(offset),end=offset+8+size;if(end+4>raw.length)throw badLogo();
  const kind=String.fromCharCode(...raw.subarray(offset+4,offset+8));if(!/^[A-Za-z]{4}$/.test(kind)||crc32(raw,offset+4,end)!==view.getUint32(end))throw badLogo();
  if(offset===8){if(kind!=='IHDR'||size!==13)throw badLogo();dim=dimensions(view.getUint32(offset+8),view.getUint32(offset+12));const depth=raw[offset+16],color=raw[offset+17];
   if(!(color===0&&[1,2,4,8,16].includes(depth)||color===3&&[1,2,4,8].includes(depth)||[2,4,6].includes(color)&&[8,16].includes(depth))||raw[offset+18]!==0||raw[offset+19]!==0||raw[offset+20]>1)throw badLogo();}
  else if(kind==='IHDR')throw badLogo();
  if(kind==='IDAT'&&size)hasData=true;
  if(kind==='IEND'){if(size!==0||end+4!==raw.length||!hasData||!dim)throw badLogo();return dim;}
  offset=end+4;
 }throw badLogo();
}
function jpeg(raw:Uint8Array){
 if(raw.length<20||raw[0]!==255||raw[1]!==216||raw.at(-2)!==255||raw.at(-1)!==217)throw badLogo();
 const view=new DataView(raw.buffer,raw.byteOffset,raw.byteLength);let offset=2,dim:ReturnType<typeof dimensions>|null=null;
 // A complete header and scan plus final EOI. Browser decoding before
 // saving/graphic output checks the actual compressed image data.
 while(offset+4<=raw.length){if(raw[offset++]!==255)throw badLogo();while(raw[offset]===255)offset++;const marker=raw[offset++];if(marker===216||marker===217||marker===0||offset+2>raw.length)throw badLogo();
  const length=view.getUint16(offset);if(length<2||offset+length>raw.length)throw badLogo();
  if([192,193,194].includes(marker)){if(dim||length<8||raw[offset+2]!==8)throw badLogo();dim=dimensions(view.getUint16(offset+5),view.getUint16(offset+3));}
  if(marker===218){if(!dim||length<6||offset+length>=raw.length-2)throw badLogo();return dim;}
  offset+=length;
 }throw badLogo();
}
export function documentLogo(mime:unknown,data:unknown):DocumentLogo{
 if(mime!=='image/png'&&mime!=='image/jpeg')throw new Error('Поддерживается только логотип PNG или JPEG.');
 const raw=bytes(data),dim=mime==='image/png'?png(raw):jpeg(raw);
 return Object.freeze({mime,data:data as string,...dim});
}
function normalizedLogo(value:unknown):DocumentLogo{
 if(!exact(value,['mime','data','width','height']))throw badLogo();const actual=documentLogo(value.mime,value.data);
 if(actual.width!==value.width||actual.height!==value.height)throw badLogo();return actual;
}
function normalizedDraft(value:unknown):DocumentTemplateDraft{
 if(!exact(value,['logo','accent','requisites','documents']))throw invalid();
 return Object.freeze({logo:value.logo===null?null:normalizedLogo(value.logo),accent:accent(value.accent),requisites:boundedText(value.requisites,2000),documents:documentTexts(value.documents)});
}
export function documentTemplateDraft(t:DocumentTemplate):DocumentTemplateDraft{return {logo:t.logo,accent:t.accent,requisites:t.requisites,documents:t.documents};}
export function defaultDocumentTemplate(businessId:string):DocumentTemplate{
 return Object.freeze({businessId:id(businessId),revision:0,logo:null,accent:null,requisites:'',documents:documentTexts(Object.fromEntries(DOCUMENT_TEMPLATE_KINDS.map(k=>[k,{subtitle:'',extra:''}])))});
}
export function normalizeDocumentTemplateProfile(input:unknown,businessId:string):DocumentTemplateProfile{
 if(!exact(input,['businessId','logos','versions'])||input.businessId!==businessId||!dense(input.logos)||!dense(input.versions)||!input.versions.length)throw new Error('История оформления относится к другому бизнесу или повреждена.');
 if(new TextEncoder().encode(JSON.stringify(input)).byteLength>ARCHIVE_BYTES)throw new Error('История оформления превышает размер резервной копии.');
 const logos=input.logos.map(normalizedLogo),unique=new Set(logos.map(l=>l.mime+':'+l.data));if(unique.size!==logos.length)throw invalid();
 let discovered=0;const versions=input.versions.map((row,index):StoredRevision=>{
  if(!exact(row,['revision','logoIndex','accent','requisites','documents'])||row.revision!==index+1)throw new Error('Нарушена история версий оформления.');
  const logoIndex=row.logoIndex;if(logoIndex!==null){if(typeof logoIndex!=='number'||!Number.isSafeInteger(logoIndex)||logoIndex<0||logoIndex>=logos.length||logoIndex>discovered)throw invalid();if(logoIndex===discovered)discovered++;}
  return Object.freeze({revision:index+1,logoIndex:logoIndex as number|null,accent:accent(row.accent),requisites:boundedText(row.requisites,2000),documents:documentTexts(row.documents)});
 });if(discovered!==logos.length)throw invalid();
 return Object.freeze({businessId:id(businessId),logos:Object.freeze(logos),versions:Object.freeze(versions)});
}
export function documentTemplate(workspace:{readonly id:string;readonly documentTemplates?:DocumentTemplateProfile},revision?:number):DocumentTemplate{
 const profile=workspace.documentTemplates,chosen=revision??profile?.versions.length??0;
 if(chosen===0)return defaultDocumentTemplate(workspace.id);
 const row=profile?.versions[chosen-1];if(!profile||profile.businessId!==workspace.id||!row||row.revision!==chosen)throw new Error('Версия оформления недоступна.');
 const {logoIndex,...values}=row;return Object.freeze({businessId:profile.businessId,...values,logo:logoIndex===null?null:profile.logos[logoIndex]});
}
export function appendDocumentTemplate(workspace:{readonly id:string;readonly documentTemplates?:DocumentTemplateProfile},expected:DocumentTemplate,draft:DocumentTemplateDraft):DocumentTemplateProfile|undefined{
 const previous=workspace.documentTemplates,current=documentTemplate(workspace);if(!equal(current,expected))throw new Error('Версия оформления изменилась. Откройте её заново.');
 const next=normalizedDraft(draft);if(equal(documentTemplateDraft(current),next))return previous;
 const logos=[...(previous?.logos??[])];let logoIndex:number|null=null;
 if(next.logo){logoIndex=logos.findIndex(value=>equal(value,next.logo));if(logoIndex<0){logoIndex=logos.length;logos.push(next.logo);}}
 const versions=[...(previous?.versions??[]),{revision:current.revision+1,logoIndex,accent:next.accent,requisites:next.requisites,documents:next.documents}];
 return normalizeDocumentTemplateProfile({businessId:workspace.id,logos,versions},workspace.id);
}
/** Ordinary state writes cannot modify this history. A confirmed restore may
 * add a compatible lineage, not silently erase or rewrite already saved data. */
export function assertDocumentTemplateHistory(previous:DocumentTemplateProfile|undefined,next:DocumentTemplateProfile|undefined,restore=false):void{
 if(equal(previous,next))return;
 if(restore&&(!previous||next&&previous.businessId===next.businessId&&previous.logos.length<=next.logos.length&&previous.versions.length<=next.versions.length&&previous.logos.every((row,i)=>equal(row,next.logos[i]))&&previous.versions.every((row,i)=>equal(row,next.versions[i]))))return;
 throw new Error('Копия или изменение не сохраняет историю оформления документов. Текущие версии оставлены без изменений.');
}
