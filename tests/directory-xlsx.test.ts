import {test} from 'node:test';
import assert from 'node:assert/strict';
import {inflateRawSync,crc32} from 'node:zlib';
import * as XLSX from 'xlsx';
import {createClient} from '../packages/domain/src/clients.ts';
import {createCatalogItem} from '../packages/domain/src/catalog.ts';
import {parseMoney} from '../packages/domain/src/money.ts';
import {openDirectoryXlsx,exportDirectoryXlsx} from '../apps/web/src/directory-xlsx.ts';

// Independent ZIP inspection and small stored OOXML test archive writer.
// These do not import the product's preflight or reuse its ZIP parser.
function unpack(raw:Uint8Array):Map<string,Buffer>{
 const bytes=Buffer.from(raw),end=bytes.length-22;
 assert.equal(bytes.readUInt32LE(end),0x06054b50);
 let at=bytes.readUInt32LE(end+16);const out=new Map<string,Buffer>();
 for(let i=0;i<bytes.readUInt16LE(end+10);i++){
  assert.equal(bytes.readUInt32LE(at),0x02014b50);
  const n=bytes.readUInt16LE(at+28),x=bytes.readUInt16LE(at+30),c=bytes.readUInt16LE(at+32),name=bytes.toString('utf8',at+46,at+46+n);
  const local=bytes.readUInt32LE(at+42),start=local+30+bytes.readUInt16LE(local+26)+bytes.readUInt16LE(local+28);
  const data=bytes.subarray(start,start+bytes.readUInt32LE(at+20)),method=bytes.readUInt16LE(at+10);
  const value=method===8?inflateRawSync(data):Buffer.from(data);
  assert.equal(value.length,bytes.readUInt32LE(at+24));assert.equal(crc32(value),bytes.readUInt32LE(at+16));
  out.set(name,value);at+=46+n+x+c;
 }
 return out;
}
function storedZip(parts:ReadonlyMap<string,Buffer>):Uint8Array{
 const entries:Buffer[]=[],central:Buffer[]=[];let offset=0;
 for(const [name,value] of parts){
  const filename=Buffer.from(name),crc=crc32(value),local=Buffer.alloc(30),record=Buffer.alloc(46);
  local.writeUInt32LE(0x04034b50);local.writeUInt16LE(20,4);local.writeUInt32LE(crc,14);local.writeUInt32LE(value.length,18);local.writeUInt32LE(value.length,22);local.writeUInt16LE(filename.length,26);
  record.writeUInt32LE(0x02014b50);record.writeUInt16LE(20,4);record.writeUInt16LE(20,6);record.writeUInt32LE(crc,16);record.writeUInt32LE(value.length,20);record.writeUInt32LE(value.length,24);record.writeUInt16LE(filename.length,28);record.writeUInt32LE(offset,42);
  entries.push(local,filename,value);central.push(record,filename);offset+=local.length+filename.length+value.length;
 }
 const directory=Buffer.concat(central),end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50);end.writeUInt16LE(parts.size,8);end.writeUInt16LE(parts.size,10);end.writeUInt32LE(directory.length,12);end.writeUInt32LE(offset,16);
 return Buffer.concat([...entries,directory,end]);
}
const write=(wb:XLSX.WorkBook,compression=true):Uint8Array=>new Uint8Array(XLSX.write(wb,{type:'array',bookType:'xlsx',compression}));
function workbook(rows:unknown[][]):XLSX.WorkBook{const w=XLSX.utils.book_new();XLSX.utils.book_append_sheet(w,XLSX.utils.aoa_to_sheet(rows),'Данные');return w;}
function editXml(raw:Uint8Array,path:string,change:(xml:string)=>string):Uint8Array{
 const parts=unpack(raw),xml=parts.get(path);assert.ok(xml);parts.set(path,Buffer.from(change(xml.toString('utf8'))));return storedZip(parts);
}
const cell=(sheet:XLSX.WorkSheet,address:string,value:XLSX.CellObject)=>{sheet[address]=value;};
test('genuine multitab XLSX requires explicit visible selection and preserves absolute coordinates, text, zero and issues',async()=>{
 const wb=XLSX.utils.book_new();
 const sh:XLSX.WorkSheet={'!ref':'B3:H4'};
 cell(sh,'B3',{t:'s',v:'=текст'});cell(sh,'C3',{t:'s',v:'+7 912 345-67-89'});cell(sh,'D3',{t:'s',v:'001'});
 cell(sh,'E3',{t:'n',v:0,z:'0.00'});cell(sh,'F3',{t:'n',v:123,z:'00000'});cell(sh,'G3',{t:'b',v:true});
 cell(sh,'B4',{t:'n',v:42,f:'1+41'});cell(sh,'C4',{t:'e',v:7});cell(sh,'D4',{t:'n',v:45000,z:'m/d/yy'});
 cell(sh,'E4',{t:'n',v:1234567890123456});cell(sh,'F4',{t:'n',v:1234.56,z:'#,##0.00'});cell(sh,'G4',{t:'n',v:0.25,z:'0%'});cell(sh,'H4',{t:'s',v:'строка\nвторая'});
 XLSX.utils.book_append_sheet(wb,sh,'Клиенты');XLSX.utils.book_append_sheet(wb,XLSX.utils.aoa_to_sheet([['Другие']]),'Каталог');
 XLSX.utils.book_append_sheet(wb,XLSX.utils.aoa_to_sheet([['Скрыто']]),'Скрытый');XLSX.utils.book_set_sheet_visibility(wb,'Скрытый',1);
 const book=await openDirectoryXlsx(write(wb));
 assert.deepEqual(book.visibleSheets,['Клиенты','Каталог']);assert.throws(()=>book.readSheet(),/лист/i);assert.throws(()=>book.readSheet('Скрытый'),/лист/i);
 const table=book.readSheet('Клиенты');assert.equal(table.rows.length,4);assert.equal(table.rows[0].length,8);
 assert.deepEqual(table.rows[2],['','=текст','+7 912 345-67-89','001','0','00123','true','']);
 assert.equal(table.kinds[2][4],'number');assert.equal(table.kinds[2][5],'zero-padded');assert.equal(table.kinds[2][6],'boolean');
 assert.equal(table.rows[3][5],'1234.56');assert.equal(parseMoney(table.rows[3][5]),123456);
 assert.equal(table.rows[3][7],'строка\nвторая');
 assert.deepEqual(table.issues.map(x=>[x.address,x.row,x.column,x.reason]),[['B4',4,2,'formula'],['C4',4,3,'error'],['D4',4,4,'number_format'],['E4',4,5,'ambiguous_number'],['G4',4,7,'number_format']]);
 assert.equal(table.rows[3][1],'');assert.deepEqual(book.readSheet('Каталог').rows,[['Другие']]);
});
test('raw OOXML numeric precision, exponent, malformed value and false boolean are not guessed; array cached values excluded',async()=>{
 const w=workbook([['A','B','C','D','E','F','G'],[1,2,3,4,0,false,2],[5,6]]);
 const s=w.Sheets['Данные'];cell(s,'A3',{t:'n',v:5,f:'1+4',F:'A3:B3'});cell(s,'B3',{t:'n',v:6,F:'A3:B3'});
 const raw=editXml(write(w),'xl/worksheets/sheet1.xml',xml=>xml
  .replace(/(<c r="A2"[^>]*><v>).*?(<\/v>)/,(_m,a,b)=>a+'1.0000000000000001'+b)
  .replace(/(<c r="B2"[^>]*><v>).*?(<\/v>)/,(_m,a,b)=>a+'1234567890123456'+b)
  .replace(/(<c r="C2"[^>]*><v>).*?(<\/v>)/,(_m,a,b)=>a+'1e3'+b)
  .replace(/(<c r="D2"[^>]*><v>).*?(<\/v>)/,(_m,a,b)=>a+'0junk'+b));
 const table=(await openDirectoryXlsx(raw)).readSheet();
 assert.deepEqual(table.rows[1],['','','','','0','false','2']);
 assert.deepEqual(table.issues.map(x=>[x.address,x.reason]),[['A2','ambiguous_number'],['B2','ambiguous_number'],['C2','ambiguous_number'],['D2','ambiguous_number'],['A3','formula'],['B3','formula']]);
});
test('reject non-OOXML, size excess, encrypted archive, malformed ZIP and macro/external relationship',async()=>{
 const raw=write(workbook([['Имя','Телефон'],['QA','001']]));
 await assert.rejects(openDirectoryXlsx(new TextEncoder().encode('Имя;Телефон')));
 await assert.rejects(openDirectoryXlsx(new Uint8Array(2*1024*1024+1)),/размер|предел/i);
 await assert.rejects(openDirectoryXlsx(storedZip(new Map([['file.txt',Buffer.from('x')]]))));
 const encrypted=Buffer.from(raw);encrypted.writeUInt16LE(encrypted.readUInt16LE(6)|1,6);await assert.rejects(openDirectoryXlsx(encrypted));
 await assert.rejects(openDirectoryXlsx(raw.subarray(0,raw.length-1)));
 const crc=Buffer.from(raw),dir=crc.readUInt32LE(crc.length-22+16);crc.writeUInt32LE((crc.readUInt32LE(dir+16)^1)>>>0,dir+16);await assert.rejects(openDirectoryXlsx(crc));
 await assert.rejects(openDirectoryXlsx(editXml(raw,'[Content_Types].xml',xml=>xml.replace('spreadsheetml.sheet.main+xml','ms-excel.sheet.macroEnabled.main+xml'))));
 await assert.rejects(openDirectoryXlsx(editXml(raw,'xl/_rels/workbook.xml.rels',xml=>xml.replace('</Relationships>','<Relationship Id="bad" Type="urn:bad" Target="https://example.invalid" TargetMode="External"/></Relationships>'))));
});
test('reject declared and actual expanded size mismatch, duplicates, too many sheets and rows or columns',async()=>{
 const raw=write(workbook([['Имя'],['QA']]));
 const oversized=Buffer.from(raw),dir=oversized.readUInt32LE(oversized.length-22+16);oversized.writeUInt32LE(20*1024*1024,dir+24);
 await assert.rejects(openDirectoryXlsx(oversized),/предел|размер|архив/i);
 const undersized=Buffer.from(raw),index=undersized.readUInt32LE(undersized.length-22+16),local=undersized.readUInt32LE(index+42);
 undersized.writeUInt32LE(1,index+24);undersized.writeUInt32LE(1,local+22);await assert.rejects(openDirectoryXlsx(undersized));
 const duplicates=unpack(raw);duplicates.set('XL/WORKBOOK.XML',duplicates.get('xl/workbook.xml')!);await assert.rejects(openDirectoryXlsx(storedZip(duplicates)));
 const many=XLSX.utils.book_new();for(let i=0;i<13;i++)XLSX.utils.book_append_sheet(many,XLSX.utils.aoa_to_sheet([['QA']]),'Лист'+i);
 await assert.rejects(openDirectoryXlsx(write(many)),/лист|предел/i);
 const huge=workbook([['QA']]);huge.Sheets['Данные'].CD1={t:'s',v:'extra column'};huge.Sheets['Данные']['!ref']='A1:CD1';
 await assert.rejects(openDirectoryXlsx(write(huge)),/предел|строк|столб/i);
 const rows=workbook([['QA']]);rows.Sheets['Данные'].A1002={t:'n',v:0};rows.Sheets['Данные']['!ref']='A1:A1002';
 await assert.rejects(openDirectoryXlsx(write(rows)),/предел|строк|столб/i);
});
test('genuine client export uses string cell types, no formulas, literal text and leading zeros roundtrip',async()=>{
 const client=createClient({businessId:'biz',id:'id',name:'=1+1',phone:'+7 00123',contact:'001',note:'\n"текст" ='});
 const raw=exportDirectoryXlsx('client',[client]),xml=unpack(raw).get('xl/worksheets/sheet1.xml')!.toString('utf8');
 assert.match(xml,/<c r="A2"[^>]*t="str"/);assert.match(xml,/<c r="B2"[^>]*t="str"/);assert.doesNotMatch(xml,/<f(?:\s|>)/);
 const parsed=XLSX.read(raw,{type:'array',cellFormula:true}),sheet=parsed.Sheets[parsed.SheetNames[0]];
 for(const addr of ['A2','B2','C2','D2']){assert.equal(sheet[addr].t,'s');assert.equal(sheet[addr].f,undefined);}
 const table=(await openDirectoryXlsx(raw)).readSheet();
 assert.deepEqual(table.rows[1],['=1+1','+7 00123','001','\n"текст" =']);assert.equal(table.issues.length,0);
});
test('catalog export writes boolean, true zero, blank and exact excessive-precision amount as text',async()=>{
 const small=createCatalogItem({businessId:'biz',id:'small',name:'QA',kind:'service',unit:'service',active:false,unitCost:null,priceRule:{kind:'manual',unitPrice:0}});
 const big=createCatalogItem({businessId:'biz',id:'big',name:'Большой',kind:'product',unit:'piece',unitCost:9007199254740991,priceRule:{kind:'manual',unitPrice:null}});
 const raw=exportDirectoryXlsx('catalog',[small,big]),xml=unpack(raw).get('xl/worksheets/sheet1.xml')!.toString('utf8');
 assert.match(xml,/<c r="D2"[^>]*t="b"[^>]*><v>0<\/v>/);assert.match(xml,/<c r="G2"[^>]*><v>0<\/v>/);assert.doesNotMatch(xml,/<c r="E2"/);assert.match(xml,/<c r="E3"[^>]*t="str"/);
 const out=(await openDirectoryXlsx(raw)).readSheet();
 assert.equal(out.rows[1][3],'false');assert.equal(out.rows[1][4],'');assert.equal(out.rows[1][6],'0');
 assert.equal(parseMoney(out.rows[2][4]),big.unitCost);assert.equal(out.rows[2][6],'');assert.equal(out.kinds[2][4],'text');assert.equal(out.issues.length,0);
});
test('literal entity-looking and OOXML-escape-looking strings remain exact; shared strings are not coerced',async()=>{
 const literal='&lt; &amp; &#65; _x0041_ _x005F_x0041_';
 const client=createClient({businessId:'biz',id:'id',name:'QA',phone:literal,contact:'001',note:'a\r\nb'});
 const exported=(await openDirectoryXlsx(exportDirectoryXlsx('client',[client]))).readSheet();
 assert.deepEqual(exported.rows[1],['QA',literal,'001','a\r\nb']);
 const w=workbook([['A','B'],['&lt;','001']]),raw=new Uint8Array(XLSX.write(w,{type:'array',bookType:'xlsx',compression:true,bookSST:true}));
 assert.deepEqual((await openDirectoryXlsx(raw)).readSheet().rows[1],['&lt;','001']);
 const malformed=editXml(raw,'xl/worksheets/sheet1.xml',xml=>xml.replace(/(<c r="A2"[^>]*><v>).*?(<\/v>)/,(_m,a,b)=>a+'2junk'+b));
 const result=(await openDirectoryXlsx(malformed)).readSheet();
 assert.equal(result.rows[1][0],'');assert.equal(result.issues[0]?.reason,'unsupported_cell');
});

function styledPhoneWorkbook():Uint8Array{
 const w=workbook([['Name','Phone','Zero'],['QA',123,0]]),s=w.Sheets['Данные'];
 s.B2.z='00000';s.C2.z='0.00';return write(w);
}
test('declared numeric style index must exist; an invalid index cannot lose explicit phone zeros',async()=>{
 const raw=styledPhoneWorkbook(),valid=(await openDirectoryXlsx(raw)).readSheet();
 assert.deepEqual(valid.rows[1],['QA','00123','0']);
 assert.equal(valid.kinds[1][1],'zero-padded');assert.equal(valid.kinds[1][2],'number');
 for(const index of ['999','01','-1','1junk']){
  const broken=editXml(raw,'xl/worksheets/sheet1.xml',xml=>xml.replace(/(<c r="B2" s=")1(")/,(_m,a,b)=>a+index+b));
  // Either an explicit unsupported-format issue, or refusal of the whole workbook.
  try{
   const table=(await openDirectoryXlsx(broken)).readSheet();
   assert.equal(table.rows[1][1],'');assert.equal(table.kinds[1][1],'issue');
   assert.equal(table.issues.find(i=>i.address==='B2')?.reason,'number_format');
  }catch(e){if(e instanceof assert.AssertionError)throw e;assert.match(String(e),/XLSX/);}
 }
});
test('declared custom numFmt must resolve; removing its definition cannot lose explicit phone zeros',async()=>{
 const raw=styledPhoneWorkbook();
 const broken=editXml(raw,'xl/styles.xml',xml=>{
  const definition=/<numFmt numFmtId="60" formatCode="00000"\/>/;
  assert.match(xml,definition);return xml.replace(definition,'').replace('<numFmts count="2">','<numFmts count="1">');
 });
 try{
  const table=(await openDirectoryXlsx(broken)).readSheet();
  assert.equal(table.rows[1][1],'');assert.equal(table.kinds[1][1],'issue');
  assert.equal(table.issues.find(i=>i.address==='B2')?.reason,'number_format');
 }catch(e){if(e instanceof assert.AssertionError)throw e;assert.match(String(e),/XLSX/);}
});
