import {CASH_REPORT_SCOPE,CASH_REPORT_LIMITS,CASH_ORDERS_SCOPE,CASH_FLOW_HEADERS,cashSummaryCells,cashDetailCells,type CashTableCell} from './finance-cash.ts';
import {historyFields,type DocumentHistory} from './document-history.ts';
import type {DocumentTemplate} from '../../../packages/domain/src/document-template.ts';
import {documentBranding,brandingFields,type DocumentBranding} from './document-branding.ts';
/** Pure XLSX conversion. No persistence, network, formula evaluation or UI decisions. */
import * as XLSX from 'xlsx';
import type {EstimateSnapshot,EstimateTotals} from '../../../packages/domain/src/estimate.ts';
import {ESTIMATE_UNITS} from './estimate-view.ts';
import {createClient} from '../../../packages/domain/src/clients.ts';
import {createCatalogItem} from '../../../packages/domain/src/catalog.ts';
import {nonNegativeInteger,parseMoney} from '../../../packages/domain/src/money.ts';
import type {DirectoryEntry} from './directory-view.ts';
import type {DirectoryKind} from './directory-store.ts';
import {verifyXlsxZip,checkGeneratedXlsxZip,XLSX_MAX_BYTES} from './xlsx-zip.ts';
import {inspectOoxml,XLSX_MAX_ROWS,type OoxmlSheet,type RawXlsxCell} from './xlsx-ooxml.ts';
import {financeRowHeaders,financeRowAmounts} from './finance-view.ts';
import {financeDocumentMetrics,FINANCE_DOCUMENT_SCOPE,FINANCE_DOCUMENT_LIMITS,type FinanceDocument} from './finance-document.ts';
import {STATUS_LABEL,UNITS} from './order-view.ts';
import {orderPositionHeaders,ORDER_DOCUMENT_MAX_POSITIONS,orderDocumentFields,orderDocumentFieldLabel,type OrderDocument} from './order-document.ts';
import {PURCHASE_SCOPE,PURCHASE_LIMITS,type PurchaseDocument,type PurchaseAmount} from './purchase-document.ts';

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

// Use the same literal string/decimal export path and generated ZIP check as
// directory files. This is a genuine spreadsheet, not CSV renamed to .xlsx.
function decimalCell(raw:string,format='0.#######'):ExportCell{
 const exact=exactDecimal(raw),value=Number(raw);
 return exact!==null&&exactDecimal(String(value))===exact?{t:'n',v:value,z:format}:stringCell(raw);
}
function quantityCell(value:number):ExportCell{
 const milli=BigInt(nonNegativeInteger(value,'Количество'));
 return decimalCell((milli/1000n).toString()+'.'+(milli%1000n).toString().padStart(3,'0'));
}
function brandingCells(branding?:DocumentBranding,history?:DocumentHistory):ExportCell[][]{return [...brandingFields(branding),...historyFields(history)].map(field=>[stringCell(field.label),typeof field.value==='number'?decimalCell(String(nonNegativeInteger(field.value)),'0'):stringCell(field.value)]);}
const estimateMoney=(value:number|null):ExportCell=>value===null?stringCell('Неизвестно'):amountCell(value);
const totalsRow=(name:string,value:EstimateTotals):ExportCell[]=>[stringCell(name),estimateMoney(value.consumption.amount),amountCell(value.consumption.knownSubtotal),estimateMoney(value.purchase.amount),amountCell(value.purchase.knownSubtotal),decimalCell(String(value.purchase.unknownCount),'0')];
/** Export a validated, saved estimate snapshot. Unknown amounts are explicit,
 * labor has no packaging, and the final total is procurement plus labor. */
export function exportEstimateXlsx(s:EstimateSnapshot,businessName:string,template?:DocumentTemplate,history?:DocumentHistory):Uint8Array{
 if(s.formatVersion!==2||s.kind!=='estimate'||!businessName.trim()||s.lines.length>=XLSX_MAX_ROWS)throw new Error('Смета недоступна для экспорта.');
 const rows:ExportCell[][]=[['Зона','Вид','Позиция','Ед.','Чистый расход','Запас, %','Расход с запасом','Размер упаковки','Упаковок','К закупке / объём работ','Ставка, ₽','Количество в ставке','По расходу, ₽','К закупке / работы, ₽'].map(stringCell)];
 for(const line of s.lines)rows.push([stringCell(line.zone),stringCell(line.kind==='material'?'Материал':'Работа'),stringCell(line.label),stringCell(ESTIMATE_UNITS[line.unit]),quantityCell(line.quantityMilli),line.kind==='material'?amountCell(line.reserveBasisPoints):null,decimalCell(line.requiredQuantity),line.kind==='material'&&line.packageQuantityMilli!==null?quantityCell(line.packageQuantityMilli):null,line.packages===null?null:decimalCell(String(line.packages),'0'),quantityCell(line.purchaseQuantityMilli),estimateMoney(line.rate.amount),quantityCell(line.rate.basisQuantityMilli),estimateMoney(line.consumptionCost),estimateMoney(line.purchaseCost)]);
 const sections=['Раздел / зона','По расходу с запасом и работам, ₽','Известный подытог расхода, ₽','К закупке и работам, ₽','Известный подытог закупки, ₽','Неизвестных ставок'].map(stringCell);
 const summary:ExportCell[][]=[['Смета материалов и работ',s.name].map(stringCell),['Исполнитель',businessName].map(stringCell),['Идентификатор сметы',s.id].map(stringCell),[stringCell('Версия'),decimalCell(String(s.revision),'0')],...brandingCells(documentBranding(s.businessId,'estimate',template),history),
  [stringCell('Ориентировочная смета, не официальная проектно-сметная документация. Закупка округляется отдельно по каждой строке; суммы и история не изменяются.')],[],sections,totalsRow('Материалы',s.result.materials),totalsRow('Работы',s.result.labor),totalsRow('Итог сметы (закупка + работы)',s.result)];
 const zoneRows=[sections,...s.result.zones.map(zone=>totalsRow(zone.zone,zone))];
 const book=XLSX.utils.book_new();
 const positions=XLSX.utils.aoa_to_sheet(rows),totals=XLSX.utils.aoa_to_sheet(summary),zones=XLSX.utils.aoa_to_sheet(zoneRows);
 positions['!cols']=[18,13,30,9,16,12,16,17,12,22,14,18,17,20].map(wch=>({wch}));
 totals['!cols']=[42,34,27,24,28,20].map(wch=>({wch}));zones['!cols']=totals['!cols'];
 XLSX.utils.book_append_sheet(book,positions,'Позиции');XLSX.utils.book_append_sheet(book,totals,'Итоги');XLSX.utils.book_append_sheet(book,zones,'Зоны');
 const bytes=new Uint8Array(XLSX.write(book,{type:'array',bookType:'xlsx',compression:true,bookSST:false}));
 checkGeneratedXlsxZip(bytes);return bytes;
}

/** Actual signed financial amounts; do not use the nonnegative order-price
 * helper for margin. Exact large decimals remain literal strings. */
function financeMoneyCell(value:number|null):ExportCell{
 if(value===null)return stringCell('Неизвестно');
 if(!Number.isSafeInteger(value))throw new Error('Сумма должна быть целым числом копеек.');
 const n=BigInt(Math.abs(value)),raw=(value<0?'-':'')+(n/100n).toString()+'.'+(n%100n).toString().padStart(2,'0');
 return decimalCell(raw,'0.00');
}
export function exportFinanceXlsx(document:FinanceDocument):Uint8Array{
 const report=document.report,cash=document.cash;
 if(report.rows.length>=XLSX_MAX_ROWS||cash&&cash.rows.length>=XLSX_MAX_ROWS)throw tooLarge();
 const cashCell=(value:CashTableCell):ExportCell=>typeof value==='string'?stringCell(value):'money'in value?financeMoneyCell(value.money):'count'in value?decimalCell(String(value.count),'0'):stringCell(value.literal);
 const summary:ExportCell[][]=[
  [stringCell(document.title)],[stringCell('Бизнес'),stringCell(document.businessName)],...brandingCells(document.branding,document.history),...(cash?[[stringCell(CASH_REPORT_SCOPE)],[stringCell(CASH_REPORT_LIMITS)],...cashSummaryCells(cash).map(row=>row.map(cashCell)),[stringCell(CASH_ORDERS_SCOPE)]]:[[stringCell(FINANCE_DOCUMENT_SCOPE)],[stringCell(FINANCE_DOCUMENT_LIMITS)]]),
  [stringCell('Подтверждённых заказов'),decimalCell(String(report.rows.length),'0')],[stringCell('Черновиков исключено'),decimalCell(String(report.draftCount),'0')],[],
  ['Показатель','Сумма, ₽','Известный итог, ₽','Неизвестных заказов'].map(stringCell),
 ];
 for(const {label,amount} of financeDocumentMetrics(report))summary.push([stringCell(label),financeMoneyCell(amount.value),amount.unknownOrders>0&&amount.unknownOrders===report.rows.length?stringCell('Нет известных значений'):financeMoneyCell(amount.known),decimalCell(String(amount.unknownOrders),'0')]);
 summary.push([stringCell('Маржа рассчитана только по заказам, в которых известны и стоимость выполненного, и расчётная себестоимость.')]);
 if(summary.length>XLSX_MAX_ROWS)throw tooLarge();
 const rows:ExportCell[][]=[financeRowHeaders(report).map(stringCell)];
 for(const row of report.rows)rows.push([stringCell(row.id),stringCell(row.title),stringCell(STATUS_LABEL[row.status]),...financeRowAmounts(row.summary,report.grossRevenue!==undefined,report.bonusUsed!==undefined).map(financeMoneyCell)]);
 const book=XLSX.utils.book_new(),totals=XLSX.utils.aoa_to_sheet(summary),orders=XLSX.utils.aoa_to_sheet(rows);
 totals['!cols']=[44,36,26,22].map(wch=>({wch}));orders['!cols']=[20,36,22,...Array((report.grossRevenue!==undefined?13:9)+(report.bonusUsed!==undefined?2:0)).fill(22)].map(wch=>({wch}));
 XLSX.utils.book_append_sheet(book,totals,'Итоги');XLSX.utils.book_append_sheet(book,orders,'Заказы');
 if(cash){const movements=XLSX.utils.aoa_to_sheet([CASH_FLOW_HEADERS.map(stringCell),...cash.rows.map(row=>cashDetailCells(row).map(cashCell))]);movements['!cols']=[18,34,24,20,24,24,24,24,18,22,22].map(wch=>({wch}));XLSX.utils.book_append_sheet(book,movements,'Движения');}
 const bytes=new Uint8Array(XLSX.write(book,{type:'array',bookType:'xlsx',compression:true,bookSST:false}));checkGeneratedXlsxZip(bytes);return bytes;
}

/** Project the same attested procurement report as the preview, not a supplier
 * order. A zero shortage is a real zero amount even if current cost is unknown. */
export function exportPurchaseXlsx(document:PurchaseDocument):Uint8Array{
 if(document.rows.length>=XLSX_MAX_ROWS)throw tooLarge();
 const money=(n:number|null)=>n===null?stringCell('Неизвестно'):amountCell(n);
 const total=(label:string,a:PurchaseAmount):ExportCell[]=>[stringCell(label),money(a.value),a.unknownRows>0&&a.unknownRows===document.rows.length?stringCell('Нет известных значений'):amountCell(a.known),decimalCell(String(a.unknownRows),'0')];
 const summary:ExportCell[][]=[[stringCell(document.title)],[stringCell('Бизнес'),stringCell(document.businessName)],...brandingCells(document.branding,document.history),[stringCell(PURCHASE_SCOPE)],[stringCell(PURCHASE_LIMITS)],
  [stringCell('Товаров со складским учётом'),decimalCell(String(document.trackedCount),'0')],[stringCell('Товаров без складского учёта'),decimalCell(String(document.untrackedCount),'0')],[stringCell('Потребность вне складского учёта неизвестна.')],
  [stringCell('Позиций с остаточной потребностью'),decimalCell(String(document.rows.length),'0')],[stringCell('Позиций с нехваткой'),decimalCell(String(document.rows.filter(r=>r.shortMilli>0).length),'0')],[],
  ['Показатель','Оценка, ₽','Известный подытог, ₽','Неизвестных позиций'].map(stringCell),total('Оценка всей оставшейся потребности',document.needTotal),total('Оценка к закупке',document.purchaseTotal)];
 const rows:ExportCell[][]=[['ID товара','Товар','Активность','Единица','Остаточная потребность','В резерве','К закупке','Себестоимость за единицу, ₽','Оценка потребности, ₽','Оценка к закупке, ₽'].map(stringCell)];
 for(const r of document.rows)rows.push([stringCell(r.catalogId),stringCell(r.name),stringCell(r.active?'Активная':'Неактивная'),stringCell(UNITS[r.unit]),quantityCell(r.outstandingMilli),quantityCell(r.reservedMilli),quantityCell(r.shortMilli),money(r.unitCost),money(r.needCost),money(r.purchaseCost)]);
 const book=XLSX.utils.book_new(),totals=XLSX.utils.aoa_to_sheet(summary),positions=XLSX.utils.aoa_to_sheet(rows);
 totals['!cols']=[44,36,26,22].map(wch=>({wch}));positions['!cols']=[20,36,16,12,22,18,18,24,24,24].map(wch=>({wch}));
 XLSX.utils.book_append_sheet(book,totals,'Итоги');XLSX.utils.book_append_sheet(book,positions,'Позиции');
 const bytes=new Uint8Array(XLSX.write(book,{type:'array',bookType:'xlsx',compression:true,bookSST:false}));checkGeneratedXlsxZip(bytes);return bytes;
}

/** Export the already verified order-document projection, retaining exact
 * numeric values where Excel supports them and literal text otherwise. */
export function exportOrderDocumentXlsx(document:OrderDocument):Uint8Array{
 if(document.positions.length>ORDER_DOCUMENT_MAX_POSITIONS||document.positions.length>=XLSX_MAX_ROWS)throw tooLarge();
 const money=(value:number|null,unknown='Цена уточняется')=>value===null?stringCell(unknown):amountCell(value);
 const summary:ExportCell[][]=orderDocumentFields(document).map(f=>[stringCell(orderDocumentFieldLabel(f)),
  f.format==='money'?money(f.value,f.unknown):f.format==='integer'?decimalCell(String(nonNegativeInteger(f.value)),'0'):stringCell(f.value),
  f.format==='money'&&f.suffix?stringCell(f.suffix.trim()):null]);
 const rows:ExportCell[][]=[orderPositionHeaders(document).map(stringCell)];
 for(const p of document.positions)rows.push([stringCell(p.label),quantityCell(p.quantityMilli),stringCell(p.unit),money(p.unitPrice),...(p.gross!==undefined?[money(p.gross),money(p.discount??null)]:[]),...(p.bonus!==undefined?[money(p.bonus)]:[]),money(p.total)]);
 const book=XLSX.utils.book_new(),totals=XLSX.utils.aoa_to_sheet(summary),positions=XLSX.utils.aoa_to_sheet(rows);
 totals['!cols']=[48,56,30].map(wch=>({wch}));positions['!cols']=[36,16,12,24,...(document.positions.some(p=>p.gross!==undefined)?[24,24]:[]),...(document.positions.some(p=>p.bonus!==undefined)?[24]:[]),24].map(wch=>({wch}));
 XLSX.utils.book_append_sheet(book,totals,'Итоги');XLSX.utils.book_append_sheet(book,positions,'Позиции');
 const bytes=new Uint8Array(XLSX.write(book,{type:'array',bookType:'xlsx',compression:true,bookSST:false}));checkGeneratedXlsxZip(bytes);return bytes;
}
