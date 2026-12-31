import {historyFields,type DocumentHistory} from './document-history.ts';
import type {DocumentTemplate} from '../../../packages/domain/src/document-template.ts';
import {documentBranding,brandingFields,type DocumentBranding} from './document-branding.ts';
import {formatMoney,nonNegativeInteger} from '../../../packages/domain/src/money.ts';
import type {EstimateSnapshot,EstimateTotals} from '../../../packages/domain/src/estimate.ts';
import {formatQuantity,UNITS} from './order-view.ts';
import {ESTIMATE_UNITS} from './estimate-view.ts';
import {CSV_MAX_BYTES,safeCell} from './directory-csv.ts';
import {PURCHASE_SCOPE,PURCHASE_LIMITS,type PurchaseDocument,type PurchaseAmount} from './purchase-document.ts';

// Like the order-document CSV, this is a report with separate sections,
// not an import template. Preserve each exact snapshot value and never
// round the already approved quantities again.
const MAX_ROWS=1000; // same position/zone count as existing XLSX sheets
const text=(...values:string[])=>values.map(value=>safeCell(value));
const integer=(n:number)=>String(nonNegativeInteger(n));
const brandingRows=(branding?:DocumentBranding,history?:DocumentHistory)=>[...brandingFields(branding),...historyFields(history)].map(field=>[safeCell(field.label),typeof field.value==='number'?integer(field.value):safeCell(field.value)]);
const qty=(n:number)=>formatQuantity(nonNegativeInteger(n));
const amount=(n:number|null)=>n===null?safeCell('Неизвестно'):formatMoney(nonNegativeInteger(n)).replace(/[ ₽]/g,'');
function exactQuantity(value:string){
 // The saved reserve calculation has up to seven decimals. Do not convert
 // through floating point or accept an arbitrary string as a numeric cell.
 if(typeof value!=='string'||value.trim()!==value||!/^\d+(?:\.\d{1,7})?$/.test(value))throw new Error('Точное количество сметы не подтверждено.');
 return value.replace('.',',');
}
function report(rows:readonly string[][]):string{
 const result='\ufeff'+rows.map(row=>row.join(';')).join('\r\n')+'\r\n';
 if(new TextEncoder().encode(result).byteLength>CSV_MAX_BYTES)throw new Error('CSV превышает допустимый размер 2 МиБ.');return result;
}
const totalsRow=(name:string,value:EstimateTotals)=>[safeCell(name),amount(value.consumption.amount),amount(value.consumption.knownSubtotal),amount(value.purchase.amount),amount(value.purchase.knownSubtotal),integer(value.purchase.unknownCount)];
export function exportEstimateCsv(s:EstimateSnapshot,businessName:string,template?:DocumentTemplate,history?:DocumentHistory):string{
 if(s.formatVersion!==2||s.kind!=='estimate'||!businessName.trim()||!s.lines.length)throw new Error('Смета недоступна для экспорта.');
 if(s.lines.length>MAX_ROWS||s.result.zones.length>MAX_ROWS)throw new Error('CSV превышает предел числа строк сметы.');
 const sections=text('Раздел / зона','По расходу с запасом и работам, ₽','Известный подытог расхода, ₽','К закупке и работам, ₽','Известный подытог закупки, ₽','Неизвестных ставок');
 const rows=[text('Смета материалов и работ',s.name),text('Исполнитель',businessName),[safeCell('Идентификатор сметы'),safeCell(s.id,true)],[safeCell('Версия'),integer(s.revision)],...brandingRows(documentBranding(s.businessId,'estimate',template),history),
  text('Ориентировочная смета, не официальная проектно-сметная документация. Закупка округляется отдельно по каждой строке; суммы и история не изменяются.'),[],sections,
  totalsRow('Материалы',s.result.materials),totalsRow('Работы',s.result.labor),totalsRow('Итог сметы (закупка + работы)',s.result),[],text('Итоги по зонам'),sections,...s.result.zones.map(zone=>totalsRow(zone.zone,zone)),[],
  text('Зона','Вид','Позиция','Ед.','Чистый расход','Запас, %','Расход с запасом','Размер упаковки','Упаковок','К закупке / объём работ','Ставка, ₽','Количество в ставке','По расходу, ₽','К закупке / работы, ₽')];
 for(const line of s.lines)rows.push([...text(line.zone,line.kind==='material'?'Материал':'Работа',line.label,ESTIMATE_UNITS[line.unit]),qty(line.quantityMilli),line.kind==='material'?amount(line.reserveBasisPoints):'',exactQuantity(line.requiredQuantity),line.kind==='material'&&line.packageQuantityMilli!==null?qty(line.packageQuantityMilli):'',line.packages===null?'':integer(line.packages),qty(line.purchaseQuantityMilli),amount(line.rate.amount),qty(line.rate.basisQuantityMilli),amount(line.consumptionCost),amount(line.purchaseCost)]);
 return report(rows);
}
export function exportPurchaseCsv(doc:PurchaseDocument):string{
 if(doc.rows.length>MAX_ROWS)throw new Error('CSV превышает предел числа строк закупки.');
 const total=(label:string,a:PurchaseAmount)=>[safeCell(label),amount(a.value),a.unknownRows>0&&a.unknownRows===doc.rows.length?safeCell('Нет известных значений'):amount(a.known),integer(a.unknownRows)];
 const rows=[text(doc.title),text('Бизнес',doc.businessName),...brandingRows(doc.branding,doc.history),text(PURCHASE_SCOPE),text(PURCHASE_LIMITS),
  [safeCell('Товаров со складским учётом'),integer(doc.trackedCount)],[safeCell('Товаров без складского учёта'),integer(doc.untrackedCount)],text('Потребность вне складского учёта неизвестна.'),
  [safeCell('Позиций с остаточной потребностью'),integer(doc.rows.length)],[safeCell('Позиций с нехваткой'),integer(doc.rows.filter(r=>r.shortMilli>0).length)],[],
  text('Показатель','Оценка, ₽','Известный подытог, ₽','Неизвестных позиций'),total('Оценка всей оставшейся потребности',doc.needTotal),total('Оценка к закупке',doc.purchaseTotal)];
 if(!doc.rows.length)rows.push(text('Нет подтверждённой остаточной потребности по отслеживаемым товарам.'));
 else if(doc.rows.every(r=>r.shortMilli===0))rows.push(text('По отражённой потребности отслеживаемых товаров нехватки нет.'));
 rows.push([],text('ID товара','Товар','Активность','Единица','Остаточная потребность','В резерве','К закупке','Себестоимость за единицу, ₽','Оценка потребности, ₽','Оценка к закупке, ₽'));
 for(const r of doc.rows)rows.push([safeCell(r.catalogId,true),...text(r.name,r.active?'Активная':'Неактивная',UNITS[r.unit]),qty(r.outstandingMilli),qty(r.reservedMilli),qty(r.shortMilli),amount(r.unitCost),amount(r.needCost),amount(r.purchaseCost)]);
 return report(rows);
}
