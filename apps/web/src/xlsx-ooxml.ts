/** Inspect the ordinary OOXML package parts and original cell coordinates/values. */
export const XLSX_MAX_ROWS=1001,XLSX_MAX_COLS=80,XLSX_MAX_SHEETS=12;
const MAX_FORMULA_RANGES=128;
const bad=()=>new Error('Повреждённая или неподдерживаемая структура XLSX.');
const tooLarge=()=>new Error('XLSX превышает предел листов, строк или столбцов.');
const REL_NS='http://schemas.openxmlformats.org/officeDocument/2006/relationships/';
const MAIN_TYPE='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml';
type Attributes=Record<string,string>;
type Tag={name:string;local:string;parent:string|null;attrs:Attributes;close:boolean;self:boolean;start:number;end:number};
const localName=(name:string)=>name.slice(name.lastIndexOf(':')+1);
function columnName(column:number):string{let name='';while(column){column--;name=String.fromCharCode(65+column%26)+name;column=Math.floor(column/26);}return name;}
const namePattern=/^[A-Za-z_][A-Za-z0-9_.:-]*/;
function unescapeXml(text:string):string{
 return text.replace(/&(?:(amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)?/g,(_match,entity:string|undefined)=>{
  switch(entity){case 'amp':return '&';case 'lt':return '<';case 'gt':return '>';case 'quot':return '"';case 'apos':return "'";}
  if(!entity?.startsWith('#'))throw bad();
  const cp=entity.startsWith('#x')?Number.parseInt(entity.slice(2),16):Number(entity.slice(1));
  if(!Number.isInteger(cp)||cp<=0||cp>0x10ffff||(cp>=0xd800&&cp<=0xdfff))throw bad();
  return String.fromCodePoint(cp);
 });
}
// OOXML Xstring escapes are decoded exactly once, after XML entity
// decoding. This avoids library double-decoding of e.g. literal '&lt;'.
function xstring(value:string):string{return value.replace(/_x([0-9a-f]{4})_/gi,(_m,code:string)=>String.fromCharCode(Number.parseInt(code,16)));}
function textNode(xml:string,start:number,end:number):string{
 const raw=xml.slice(start,end);if(raw.includes('<'))throw bad();
 return unescapeXml(raw.replace(/\r\n?/g,'\n'));
}
function sharedStrings(xml:string):string[]{
 const strings:string[]=[];let current:string|null=null,start:number|null=null;
 for(const tag of scan(xml)){
  if(!tag.close&&tag.parent===null&&tag.local!=='sst')throw bad();
  if(tag.local==='si'&&tag.parent==='sst'){
   if(tag.close){if(current===null||start!==null)throw bad();strings.push(current);current=null;}
   else{if(current!==null)throw bad();if(tag.self)strings.push('');else current='';}
  }
  if(current!==null&&tag.local==='t'&&['si','r'].includes(tag.parent??'')){
   if(tag.close){if(start===null)throw bad();current+=xstring(textNode(xml,start,tag.start));start=null;}
   else if(!tag.self){if(start!==null)throw bad();start=tag.end;}
  }
  if(strings.length>80*1001*12)throw tooLarge();
 }
 return strings;
}
function attributes(content:string):Attributes{
 const attrs:Attributes=Object.create(null),pattern=/\s+([A-Za-z_][A-Za-z0-9_.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/y;
 let pos=0,count=0;
 while(content.slice(pos).trim()){
  if(++count>128)throw bad();
  pattern.lastIndex=pos;const match=pattern.exec(content);if(!match||Object.hasOwn(attrs,match[1]))throw bad();
  const raw=match[2]??match[3];if(raw.includes('<'))throw bad();attrs[match[1]]=unescapeXml(raw);pos=pattern.lastIndex;
 }
 return attrs;
}
/** Only UTF-8 OOXML tag boundaries; never evaluate DTDs or resolve entities. */
function* scan(xml:string):Generator<Tag>{
 const stack:string[]=[];let pos=0,roots=0;
 while(pos<xml.length){
  const start=xml.indexOf('<',pos);
  if(start<0){if(!stack.length&&xml.slice(pos).trim())throw bad();break;}
  if(!stack.length&&xml.slice(pos,start).trim())throw bad();
  if(xml.startsWith('<!--',start)){
   const end=xml.indexOf('-->',start+4);if(end<0||xml.slice(start+4,end).includes('--'))throw bad();pos=end+3;continue;
  }
  if(xml.startsWith('<?',start)){
   const end=xml.indexOf('?>',start+2);if(end<0||stack.length||roots||!/^<\?xml\s/i.test(xml.slice(start,end)))throw bad();pos=end+2;continue;
  }
  if(xml.startsWith('<!',start))throw bad();
  let end=start+1,quote='';
  for(;end<xml.length;end++){
   const char=xml[end];if(quote){if(char===quote)quote='';}
   else if(char==='"'||char==="'")quote=char;
   else if(char==='>')break;
   else if(char==='<')throw bad();
  }
  if(end===xml.length||quote)throw bad();
  const body=xml.slice(start+1,end),close=body.startsWith('/'),self=!close&&body.endsWith('/');
  const content=body.slice(close?1:0,self?-1:undefined),name=content.match(namePattern)?.[0];
  if(!name)throw bad();
  const rest=content.slice(name.length),attrs=close?{}:attributes(rest);pos=end+1;
  if(close){
   if(rest.trim()||stack.pop()!==name)throw bad();
   yield {name,local:localName(name),parent:stack.length?localName(stack[stack.length-1]):null,attrs,close,self,start,end:pos};
  }else{
   if(!stack.length&&++roots!==1)throw bad();if(stack.length>=64)throw bad();
   yield {name,local:localName(name),parent:stack.length?localName(stack[stack.length-1]):null,attrs,close,self,start,end:pos};
   if(!self)stack.push(name);
  }
 }
 if(stack.length||roots!==1)throw bad();
}
function required(xml:ReadonlyMap<string,string>,path:string):string{const value=xml.get(path);if(!value)throw bad();return value;}
type Relationship={type:string;target:string};
function relationships(value:string):Map<string,Relationship>{
 const result=new Map<string,Relationship>();
 for(const tag of scan(value)){
  if(tag.close)continue;
  if(tag.parent===null){if(tag.local!=='Relationships')throw bad();continue;}
  if(tag.local!=='Relationship'||tag.parent!=='Relationships')throw bad();
  const {Id,Type,Target,TargetMode}=tag.attrs;
  if(!Id||!Type||!Target||result.has(Id)||(TargetMode!==undefined&&TargetMode!=='Internal')||/^\/\//.test(Target)||/[:\\\u0000-\u001f]/u.test(Target))throw bad();
  result.set(Id,{type:Type,target:Target});
 }
 return result;
}
function validateTypes(value:string){
 let workbook=0;const overrides=new Set<string>(),defaults=new Set<string>();
 for(const tag of scan(value)){
  if(tag.close)continue;
  if(tag.parent===null){if(tag.local!=='Types')throw bad();continue;}
  const {PartName,ContentType}=tag.attrs;
  if(tag.parent!=='Types'||!['Default','Override'].includes(tag.local)||!ContentType)throw bad();
  const unsafe=/macroEnabled|vbaProject|macrosheet|activeX|oleObject|externalLink|sheet\.binary/i.test(ContentType);
  // SheetJS emits an unused Default for .bin even in normal XLSX. The ZIP
  // profile permits only XML and relationship parts, not binary payloads.
  if(tag.local==='Default'){
   const extension=tag.attrs.Extension?.toLowerCase();if(!extension||defaults.has(extension)||(unsafe&&['xml','rels'].includes(extension)))throw bad();defaults.add(extension);
  }else if(unsafe)throw bad();
  if(tag.local==='Override'){
   if(!PartName||overrides.has(PartName.toLowerCase()))throw bad();overrides.add(PartName.toLowerCase());
   if(PartName==='/xl/workbook.xml'){if(ContentType!==MAIN_TYPE)throw bad();workbook++;}
  }
 }
 if(workbook!==1)throw bad();
}
// Only these built-ins are supported as ordinary decimal/text formats.
// Do not use the library's mutable SSF table to recover missing definitions.
const builtinFormats=new Map<number,string>([[0,'General'],[1,'0'],[2,'0.00'],[3,'#,##0'],[4,'#,##0.00'],[49,'@']]);
function unsigned(value:string|undefined):number|null{
 if(value===undefined||!(/^(?:0|[1-9]\d{0,9})$/.test(value)))return null;
 const n=Number(value);return n<=0xffffffff?n:null;
}
type NumericFormats=readonly (string|null)[]|null;
function numericFormats(xml:string):NumericFormats{
 const custom=new Map<number,string>(),xfs:{id:number|null;apply:string|undefined}[]=[];
 const counts=new Map<string,number|null>();
 for(const tag of scan(xml)){
  if(tag.close)continue;
  if(tag.parent===null){if(tag.local!=='styleSheet')throw bad();continue;}
  if(['numFmts','cellXfs'].includes(tag.local)){
   const count=tag.attrs.count===undefined?null:unsigned(tag.attrs.count);
   if(tag.parent!=='styleSheet'||counts.has(tag.local)||(tag.attrs.count!==undefined&&count===null))throw bad();
   counts.set(tag.local,count);
  }else if(tag.local==='numFmt'&&tag.parent==='numFmts'){
   const id=unsigned(tag.attrs.numFmtId),code=tag.attrs.formatCode;
   if(id===null||!code||custom.has(id))throw bad();
   custom.set(id,code);
  }else if(tag.local==='xf'&&tag.parent==='cellXfs'){
   xfs.push({id:unsigned(tag.attrs.numFmtId),apply:tag.attrs.applyNumberFormat});
  }
 }
 for(const [table,size] of [['numFmts',custom.size],['cellXfs',xfs.length]] as const){
  const count=counts.get(table);if(count!==undefined&&count!==null&&count!==size)throw bad();
 }
 return xfs.map(({id,apply})=>{
  if(id===null||(apply!==undefined&&!['0','1','true','false'].includes(apply))||((apply==='0'||apply==='false')&&id!==0))return null;
  const builtin=builtinFormats.get(id),declared=custom.get(id);
  // Fixed built-ins may not be redefined. The pinned writer also uses
  // explicit custom IDs below 164 (e.g. 60), so require their actual code.
  if(builtin!==undefined)return declared===undefined||declared===builtin?builtin:null;
  return id>=50?declared??null:null;
 });
}
function cellFormat(styles:NumericFormats,style:string|undefined):string|null{
 if(styles===null)return style===undefined?'General':null;
 const index=style===undefined?0:unsigned(style);
 return index===null?null:styles[index]??null;
}
type Coord={row:number;column:number};
function coordinate(address:string):Coord{
 const hit=/^([A-Z]{1,3})([1-9][0-9]{0,6})$/.exec(address);if(!hit)throw bad();
 let column=0;for(const char of hit[1])column=column*26+char.charCodeAt(0)-64;
 const row=Number(hit[2]);if(row>XLSX_MAX_ROWS||column>XLSX_MAX_COLS)throw tooLarge();return {row,column};
}
type Range={start:Coord;end:Coord};
function range(value:string):Range{
 const parts=value.split(':');if(parts.length>2)throw bad();const start=coordinate(parts[0]),end=coordinate(parts[1]??parts[0]);
 if(start.row>end.row||start.column>end.column)throw bad();return {start,end};
}
export type RawXlsxCell=Coord&{address:string;type:string;value?:string;text?:string;numberFormat?:string|null;formula:boolean};
export type OoxmlSheet={name:string;hidden:boolean;cells:ReadonlyMap<string,RawXlsxCell>;maxRow:number;maxColumn:number};
function worksheet(xml:string,shared:readonly string[],styles:NumericFormats):Pick<OoxmlSheet,'cells'|'maxRow'|'maxColumn'>{
 const cells=new Map<string,RawXlsxCell>(),formulaRanges:Range[]=[];
 let row: number|null=null,current:RawXlsxCell|null=null,valueStart:number|null=null,textStart:number|null=null,maxRow=0,maxColumn=0;
 function include(coord:Coord){maxRow=Math.max(maxRow,coord.row);maxColumn=Math.max(maxColumn,coord.column);}
 for(const tag of scan(xml)){
  if(!tag.close&&tag.parent===null&&tag.local!=='worksheet')throw bad();
  if(tag.local==='dimension'&&!tag.close&&tag.parent==='worksheet'){include(range(tag.attrs.ref??'').end);continue;}
  if(tag.local==='row'&&tag.parent==='sheetData'){
   if(tag.close){row=null;continue;}
   if(row!==null||!/^([1-9][0-9]{0,6})$/.test(tag.attrs.r??''))throw bad();
   row=Number(tag.attrs.r);if(row>XLSX_MAX_ROWS)throw tooLarge();maxRow=Math.max(maxRow,row);if(tag.self)row=null;continue;
  }
  if(tag.local==='c'&&tag.parent==='row'){
   if(tag.close){if(!current||valueStart!==null||textStart!==null)throw bad();
    if(current.type==='str'&&current.value!==undefined)current.text=xstring(current.value);
    if(current.type==='s'&&/^\d{1,7}$/.test(current.value??''))current.text=shared[Number(current.value)];
    current=null;continue;}
   if(row===null||current||!tag.attrs.r)throw bad();
   const address=tag.attrs.r,coord=coordinate(address);
   if(coord.row!==row||cells.has(address))throw bad();
   current={address,...coord,type:tag.attrs.t??'n',formula:false};
   if(current.type==='n')current.numberFormat=cellFormat(styles,tag.attrs.s);
   cells.set(address,current);include(coord);
   if(tag.self)current=null;continue;
  }
  if(current?.type==='inlineStr'){
   if(tag.local==='is'&&tag.parent==='c'&&!tag.close){if(current.text!==undefined)throw bad();current.text='';}
   if(tag.local==='t'&&['is','r'].includes(tag.parent??'')){
    if(current.text===undefined)throw bad();
    if(tag.close){if(textStart===null)throw bad();current.text+=xstring(textNode(xml,textStart,tag.start));textStart=null;}
    else if(!tag.self){if(textStart!==null)throw bad();textStart=tag.end;}
   }
  }
  if(!current||tag.parent!=='c')continue;
  if(tag.local==='f'&&!tag.close){
   current.formula=true;
   if(tag.attrs.ref){
    if(formulaRanges.length>=MAX_FORMULA_RANGES)throw tooLarge();
    formulaRanges.push(range(tag.attrs.ref));
   }
  }else if(tag.local==='v'){
   if(!tag.close){
    if(valueStart!==null||current.value!==undefined)throw bad();
    if(tag.self)current.value='';else valueStart=tag.end;
   }else{
    if(valueStart===null)throw bad();
    const value=textNode(xml,valueStart,tag.start);
    current.value=current.type==='str'?value:value.trim();valueStart=null;
   }
  }
 }
 for(const r of formulaRanges){
  include(r.end);
  for(let row=r.start.row;row<=r.end.row;row++)for(let column=r.start.column;column<=r.end.column;column++){
   const address=columnName(column)+row,cell=cells.get(address);
   if(cell)cell.formula=true;else cells.set(address,{address,row,column,type:'n',formula:true});
  }
 }
 return {cells,maxRow,maxColumn};
}
export function inspectOoxml(xml:ReadonlyMap<string,string>):OoxmlSheet[]{
 validateTypes(required(xml,'[Content_Types].xml'));
 const rels=new Map<string,Map<string,Relationship>>();
 for(const [path,value] of xml)if(path.endsWith('.rels'))rels.set(path,relationships(value));
 const document=[...(rels.get('_rels/.rels')?.values()??[])].filter(r=>r.type===REL_NS+'officeDocument');
 if(document.length!==1||!['xl/workbook.xml','/xl/workbook.xml'].includes(document[0].target))throw bad();
 const workbookRels=rels.get('xl/_rels/workbook.xml.rels');if(!workbookRels)throw bad();
 const sharedRel=[...workbookRels.values()].filter(r=>r.type===REL_NS+'sharedStrings');
 if(sharedRel.length>1||(sharedRel.length===1&&!['sharedStrings.xml','/xl/sharedStrings.xml'].includes(sharedRel[0].target)))throw bad();
 const shared=sharedRel.length?sharedStrings(required(xml,'xl/sharedStrings.xml')):[];
 const styleRel=[...workbookRels.values()].filter(r=>r.type===REL_NS+'styles');
 if(styleRel.length>1||(styleRel.length===1&&!['styles.xml','/xl/styles.xml'].includes(styleRel[0].target)))throw bad();
 const styles=styleRel.length?numericFormats(required(xml,'xl/styles.xml')):null;
 const sheets:OoxmlSheet[]=[],names=new Set<string>(),targets=new Set<string>();
 for(const tag of scan(required(xml,'xl/workbook.xml'))){
  if(tag.close)continue;
  if(tag.parent===null&&tag.local!=='workbook')throw bad();
  if(tag.local==='externalReference'||tag.local==='externalReferences')throw bad();
  if(tag.local!=='sheet'||tag.parent!=='sheets')continue;
  const {name,state}=tag.attrs,id=tag.attrs['r:id'],rel=workbookRels.get(id);
  if(!name||name.length>31||names.has(name.toLowerCase())||!rel||rel.type!==REL_NS+'worksheet'||(state!==undefined&&!['visible','hidden','veryHidden'].includes(state)))throw bad();
  if(sheets.length>=XLSX_MAX_SHEETS)throw tooLarge();
  const path=rel.target.startsWith('/')?rel.target.slice(1):'xl/'+rel.target;
  if(!/^xl\/worksheets\/[A-Za-z0-9_.-]+\.xml$/.test(path)||targets.has(path))throw bad();
  names.add(name.toLowerCase());targets.add(path);sheets.push({name,hidden:state==='hidden'||state==='veryHidden',...worksheet(required(xml,path),shared,styles)});
 }
 if(!sheets.length||!sheets.some(sheet=>!sheet.hidden))throw bad();
 return sheets;
}
