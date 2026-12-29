/** Pure XLSX conversion. No persistence, network, formula evaluation or UI decisions. */
import * as XLSX from 'xlsx';
import {createClient} from '../../../packages/domain/src/clients.ts';
import {createCatalogItem} from '../../../packages/domain/src/catalog.ts';
import {nonNegativeInteger,parseMoney} from '../../../packages/domain/src/money.ts';
import type {DirectoryEntry} from './directory-view.ts';
import type {DirectoryKind} from './directory-store.ts';
import {verifyXlsxZip,checkGeneratedXlsxZip,XLSX_MAX_BYTES} from './xlsx-zip.ts';
import {inspectOoxml,XLSX_MAX_ROWS,type OoxmlSheet,type RawXlsxCell} from './xlsx-ooxml.ts';

export type XlsxCellKind='blank'|'text'|'number'|'zero-padded'|'boolean'|'issue';
export type XlsxIssueReason='formula'|'error'|'number_format'|'ambiguous_number'|'unsupported_cell';
export type XlsxCellIssue=Pick<RawXlsxCell,'address'|'row'|'column'>&{readonly reason:XlsxIssueReason};
export type XlsxSheetTable={readonly sheetName:string;readonly rows:string[][];readonly kinds:XlsxCellKind[][];readonly issues:XlsxCellIssue[]};
export type DirectoryXlsx={readonly visibleSheets:readonly string[];readSheet(name?:string):XlsxSheetTable};
type Converted={value:string;kind:Exclude<XlsxCellKind,'issue'>}|{reason:XlsxIssueReason};
const blank=():Converted=>({value:'',kind:'blank'});
const unsupported=()=>new Error('Повреждённая или неподдерживаемая структура XLSX.');
const badSheet=()=>new Error('Выберите один из видимых листов XLSX.');
const tooLarge=()=>new Error('XLSX превышает предел размера или числа строк.');

function exactDecimal(raw:string):string|null{
 // Excel's decimal input precision is 15 digits. Do not recover missing
 // leading zeroes, round long values or interpret scientific notation.
 if(raw.length>64||!/^[-+]?\d+(?:\.\d+)?$/.test(raw))return null;
 const [integer,fraction='']=raw.replace(/^[-+]/,'').split('.');
 const whole=integer.replace(/^0+(?=\d)/,''),frac=fraction.replace(/0+$/,'');
 if(whole.length>15||(whole+frac).replace(/^0+/,'').replace(/0+$/,'').length>15)return null;
 return (raw.startsWith('-')&&(whole!=='0'||frac)?'-':'')+whole+(frac?'.'+frac:'');
}
function numberValue(raw:RawXlsxCell,cell:XLSX.CellObject):Converted{
 const exact=exactDecimal(raw.value??'');
 if(exact===null||cell.t!=='n'||typeof cell.v!=='number'||!Number.isFinite(cell.v)||Number(exact)!==cell.v)return {reason:'ambiguous_number'};
 const z=raw.numberFormat;
 // A missing style/format must never be treated as General by fallback.
 if(typeof z!=='string'||(cell.z??'General')!==z)return {reason:'number_format'};
 if(/^0{2,32}$/.test(z)){
  if(exact.includes('.'))return {reason:'number_format'};
  return {value:(exact.startsWith('-')?'-':'')+exact.replace(/^-/,'').padStart(z.length,'0'),kind:'zero-padded'};
 }
 // This adapter deliberately does not infer a business meaning from dates,
 // percentages, fractions, scientific notation, masks or other formats.
 if(XLSX.SSF.is_date(z)||!(/^(?:General|@)$/i.test(z)||/^(?:[$€₽]\s*)?(?:0|#|#,##0)(?:\.[0#]{1,15})?(?:\s*[$€₽])?$/.test(z)))return {reason:'number_format'};
 if(typeof cell.w==='string'&&/^[+-]?\d+(?:[.,]\d+)?e[+-]?\d+$/i.test(cell.w.trim()))return {reason:'number_format'};
 return {value:exact,kind:'number'};
}
function convert(raw:RawXlsxCell,cell:XLSX.CellObject|undefined):Converted{
 if(raw.formula||(cell&&['f','F','D'].some(key=>Object.hasOwn(cell,key))))return {reason:'formula'};
 if(raw.type==='e'||cell?.t==='e')return {reason:'error'};
 if(raw.type==='d'||cell?.t==='d')return {reason:'number_format'};
 if(raw.type==='n'){
  if(typeof raw.numberFormat!=='string')return {reason:'number_format'};
  if(raw.value===undefined||raw.value==='')return cell===undefined||cell.t==='z'?blank():{reason:'unsupported_cell'};
  return cell?numberValue(raw,cell):{reason:'unsupported_cell'};
 }
 if(raw.type==='b'){
  if(cell?.t!=='b'||typeof cell.v!=='boolean'||!['1','0','true','false'].includes(raw.value??'')||cell.v!==['1','true'].includes(raw.value!))return {reason:'unsupported_cell'};
  return {value:String(cell.v),kind:'boolean'};
 }
 if(['s','str','inlineStr'].includes(raw.type)){
  if(cell?.t==='s'&&typeof raw.text==='string')return {value:raw.text,kind:'text'};
  if(raw.type==='str'&&raw.value===undefined&&(cell===undefined||cell.t==='z'))return blank();
 }
 return {reason:'unsupported_cell'};
}
function table(raw:OoxmlSheet,sheet:XLSX.WorkSheet):XlsxSheetTable{
 const rows=Array.from({length:raw.maxRow},()=>Array<string>(raw.maxColumn).fill(''));
 const kinds=Array.from({length:raw.maxRow},()=>Array<XlsxCellKind>(raw.maxColumn).fill('blank'));
 const issues:XlsxCellIssue[]=[];let textLength=0;
 // A cell the library found outside the independently inspected source is
 // not a value we can silently trust.
 for(const address of Object.keys(sheet))if(!address.startsWith('!')&&!raw.cells.has(address))throw unsupported();
 for(const source of raw.cells.values()){
  const {address,row,column}=source,converted=convert(source,sheet[address] as XLSX.CellObject|undefined);
  if('reason'in converted){
   kinds[row-1][column-1]='issue';issues.push({address,row,column,reason:converted.reason});
  }else{
   if(converted.value.length>32767||(textLength+=converted.value.length)>16*1024*1024)throw tooLarge();
   rows[row-1][column-1]=converted.value;kinds[row-1][column-1]=converted.kind;
  }
 }
 issues.sort((a,b)=>a.row-b.row||a.column-b.column);
 return {sheetName:raw.name,rows,kinds,issues};
}
export async function openDirectoryXlsx(input:Uint8Array):Promise<DirectoryXlsx>{
 const zip=await verifyXlsxZip(input),raw=inspectOoxml(zip.xml);
 let book:XLSX.WorkBook;
 try{
  book=XLSX.read(zip.bytes,{type:'array',dense:false,sheetStubs:true,cellNF:true,cellText:true,cellFormula:true,cellHTML:false,cellDates:false,bookDeps:false,bookVBA:false,WTF:true});
 }catch{throw unsupported();}
 if(book.SheetNames.length!==raw.length||raw.some((sheet,i)=>book.SheetNames[i]!==sheet.name||!Object.hasOwn(book.Sheets,sheet.name)||
  Boolean(book.Workbook?.Sheets?.[i]?.Hidden)!==sheet.hidden))throw unsupported();
 const visible=raw.filter(sheet=>!sheet.hidden);
 return {
  visibleSheets:Object.freeze(visible.map(sheet=>sheet.name)),
  readSheet(name){
   const selected=visible.find(sheet=>sheet.name===(name??(visible.length===1?visible[0].name:undefined)));
   if(!selected)throw badSheet();
   return table(selected,book.Sheets[selected.name]);
  },
 };
}

type ExportCell=XLSX.CellObject|null;
function stringCell(value:string|null):ExportCell{
 if(value===null)return null;
 if(typeof value!=='string'||value.length>32767||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ud800-\udfff\ufffe\uffff]/u.test(value))throw new Error('Текст не поддерживается XLSX.');
 // Escape the underscore of a literal OOXML escape token, including
 // overlapping tokens. SheetJS handles the XML entities and CR itself.
 return {t:'s',v:value.replace(/_(?=x[0-9a-f]{4}_)/gi,'_x005F_')};
}
function amountCell(value:number|null):ExportCell{
 if(value===null)return null;
 const whole=BigInt(nonNegativeInteger(value)),decimal=(whole/100n).toString()+'.'+(whole%100n).toString().padStart(2,'0');
 const exact=exactDecimal(decimal),n=Number(decimal);
 // Large but valid integer kopeck amounts must survive exactly; use text
 // where Excel's precision or number representation cannot guarantee that.
 if(exact!==null){
  try{if(parseMoney(String(n))===value)return {t:'n',v:n,z:'0.00'};}catch{/* use exact text */}
 }
 return stringCell(decimal);
}
function exportRow(kind:DirectoryKind,entry:DirectoryEntry):ExportCell[]{
 if(kind==='client'&&'phone'in entry){
  const c=createClient(entry);
  return [c.name,c.phone,c.contact,c.note].map(stringCell);
 }
 if(kind==='catalog'&&!('phone'in entry)){
  const c=createCatalogItem(entry),rule=c.priceRule;
  return [stringCell(c.name),stringCell(c.kind),stringCell(c.unit),{t:'b',v:c.active},
   amountCell(c.unitCost),stringCell(rule.kind),amountCell(rule.kind==='manual'?rule.unitPrice:rule.kind==='markup'?rule.basisPoints:rule.profit)];
 }
 throw new Error('Запись относится к другому справочнику.');
}
export function exportDirectoryXlsx(kind:DirectoryKind,entries:readonly DirectoryEntry[]):Uint8Array{
 if(entries.length>=XLSX_MAX_ROWS)throw tooLarge();
 const headers=kind==='client'?['Имя','Телефон','Другой контакт','Заметка']:kind==='catalog'?['Название','Вид позиции','Единица','Активность','Себестоимость за единицу, ₽','Способ расчёта цены','Цена / наценка % / прибыль']:null;
 if(!headers)throw new Error('Неизвестный справочник.');
 const rows:ExportCell[][]=[headers.map(stringCell)];let bytes=0;
 for(const entry of entries){
  const row=exportRow(kind,entry);
  for(const cell of row)if(cell?.t==='s'&&(bytes+=new TextEncoder().encode(String(cell.v)).byteLength)>XLSX_MAX_BYTES)throw tooLarge();
  rows.push(row);
 }
 const book=XLSX.utils.book_new();
 XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet(rows),kind==='client'?'Клиенты':'Товары и услуги');
 const result=new Uint8Array(XLSX.write(book,{type:'array',bookType:'xlsx',compression:true,bookSST:false}));
 checkGeneratedXlsxZip(result);
 return result;
}
