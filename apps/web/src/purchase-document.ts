import {historyLines,type DocumentHistory} from './document-history.ts';
import type {DocumentTemplate} from '../../../packages/domain/src/document-template.ts';
import {documentBranding,brandingLines,attachPrintBranding,type DocumentBranding} from './document-branding.ts';
import {formatMoney,lineAmount,nonNegativeInteger,sumIntegers} from '../../../packages/domain/src/money.ts';
import type {Unit} from '../../../packages/domain/src/orders.ts';
import {stockQty,type StockDirectorySnapshot} from './stock-view.ts';
import type {LocalStore} from './local-store.ts';
import {printLocalDocument} from './print-document.ts';

export type PurchaseRow={readonly catalogId:string;readonly name:string;readonly active:boolean;readonly unit:Unit;readonly catalogRevision:number;readonly ledgerRevision:number;readonly outstandingMilli:number;readonly reservedMilli:number;readonly shortMilli:number;readonly unitCost:number|null;readonly needCost:number|null;readonly purchaseCost:number|null;readonly expiryDay?:string};
export type PurchaseAmount={readonly value:number|null;readonly known:number;readonly unknownRows:number};
export type PurchaseDocument={readonly businessId:string;readonly businessName:string;readonly workspaceRevision:number;readonly rows:readonly PurchaseRow[];readonly trackedCount:number;readonly untrackedCount:number;readonly needTotal:PurchaseAmount;readonly purchaseTotal:PurchaseAmount;readonly title:string;readonly text:string;readonly branding?:DocumentBranding;readonly history?:DocumentHistory;readonly asOfDay?:string};
export const PURCHASE_SCOPE='Только оставшаяся подтверждённая потребность по отслеживаемым товарам и материалам. В резерве — уже обеспеченная часть, к закупке — текущая нехватка. Черновики, ручные и неотслеживаемые позиции не включены.';
export const PURCHASE_LIMITS='Оценка по текущей расчётной себестоимости каталога, не по цене продажи. Согласованные количества не округляются заново; упаковки, цены поставщика и доставка не рассчитаны. Это список для планирования, не заказ поставщику и не складское движение.';
const oneLine=(s:string)=>s.replace(/\s+/gu,' ').trim();
const money=(n:number|null)=>n===null?'Неизвестно':formatMoney(n);
function subtotal(values:readonly (number|null)[]):PurchaseAmount{
 const known=sumIntegers(values.filter((v):v is number=>v!==null)),unknownRows=values.filter(v=>v===null).length;
 return {value:unknownRows?null:known,known,unknownRows};
}
export function purchaseCost(rate:number|null,qty:number):number|null{return qty===0?0:rate===null?null:lineAmount(rate,qty);}
function amountText(a:PurchaseAmount,count:number){
 if(a.value!==null)return money(a.value);
 return 'Неизвестно. '+(a.unknownRows===count?'Нет позиций с известной суммой.':'Известный подытог: '+money(a.known)+'.')+' Неизвестных позиций: '+a.unknownRows+'.';
}
export function buildPurchaseDocument(snapshot:StockDirectorySnapshot):PurchaseDocument{
 if(!snapshot.businessId||!oneLine(snapshot.businessName)||!Number.isSafeInteger(snapshot.workspaceRevision)||snapshot.workspaceRevision<0)throw new Error('Бизнес списка к закупке не подтверждён.');
 const rows:PurchaseRow[]=[],seen=new Set<string>();let trackedCount=0,untrackedCount=0;
 for(const {item,summary} of snapshot.rows){
  if(item.businessId!==snapshot.businessId||seen.has(item.id))throw new Error('Неверная или повторяющаяся складская позиция.');seen.add(item.id);
  if(!summary){untrackedCount++;continue;}
  trackedCount++;
  const {outstandingMilli,reservedMilli,shortMilli}=summary;
  nonNegativeInteger(outstandingMilli);nonNegativeInteger(reservedMilli);nonNegativeInteger(shortMilli);
  if(outstandingMilli!==sumIntegers([reservedMilli,shortMilli]))throw new Error('Потребность, резерв и нехватка не согласованы.');
  if(!outstandingMilli)continue;
  rows.push({catalogId:item.id,name:item.name,active:item.active,unit:item.unit,catalogRevision:item.revision,ledgerRevision:summary.revision,
   outstandingMilli,reservedMilli,shortMilli,unitCost:item.unitCost,needCost:purchaseCost(item.unitCost,outstandingMilli),purchaseCost:purchaseCost(item.unitCost,shortMilli),...(summary.expiry?{expiryDay:summary.expiry.day}:{})});
 }
 return purchaseDocumentRows(snapshot.businessId,snapshot.businessName,snapshot.workspaceRevision,rows,trackedCount,untrackedCount,snapshot.documentTemplate);
}
/** Render current or explicitly frozen verified rows consistently. */
export function purchaseDocumentRows(businessId:string,businessName:string,workspaceRevision:number,rows:readonly PurchaseRow[],trackedCount:number,untrackedCount:number,template?:DocumentTemplate,history?:DocumentHistory):PurchaseDocument{
 const days=new Set(rows.flatMap(r=>r.expiryDay?[r.expiryDay]:[]));if(days.size>1)throw Error('Разные даты складского снимка.');const asOfDay=[...days][0];const needTotal=subtotal(rows.map(r=>r.needCost)),purchaseTotal=subtotal(rows.map(r=>r.purchaseCost));
 const branding=documentBranding(businessId,'purchase',template),title='Список к закупке',lines=[title,'Бизнес: '+oneLine(businessName),...brandingLines(branding),...historyLines(history),PURCHASE_SCOPE,PURCHASE_LIMITS,...(asOfDay?['Сроки годности проверены на: '+asOfDay]:[]),
  'Товаров со складским учётом: '+trackedCount+'. Товаров без складского учёта: '+untrackedCount+'. Потребность вне складского учёта неизвестна.',
  'Позиций с оставшейся потребностью: '+rows.length+'. Из них с нехваткой: '+rows.filter(r=>r.shortMilli>0).length+'.',
  '', 'Итоги только по отслеживаемым позициям:','Оценка всей оставшейся потребности: '+amountText(needTotal,rows.length),'Оценка к закупке: '+amountText(purchaseTotal,rows.length),'','Позиции:'];
 if(!rows.length)lines.push('Нет подтверждённой остаточной потребности по отслеживаемым товарам.');
 else if(rows.every(r=>r.shortMilli===0))lines.push('По отражённой потребности отслеживаемых товаров нехватки нет.');
 for(const r of rows)lines.push('','Позиция: '+oneLine(r.name)+' · ID: '+r.catalogId+(r.active?'':' · Неактивная'),
  'Остаточная потребность: '+stockQty(r.outstandingMilli,r.unit)+' · В резерве: '+stockQty(r.reservedMilli,r.unit)+' · К закупке: '+stockQty(r.shortMilli,r.unit),
  'Расчётная себестоимость за единицу: '+money(r.unitCost),'Оценка потребности: '+money(r.needCost)+' · Оценка к закупке: '+money(r.purchaseCost));
 return {businessId,businessName,workspaceRevision,rows,trackedCount,untrackedCount,needTotal,purchaseTotal,title,text:lines.join('\n'),...(branding?{branding}:{}),...(history?{history}:{}),...(asOfDay?{asOfDay}:{})};
}
export function scopedPurchaseDocument(snapshot:StockDirectorySnapshot,businessId:string,businessName:string):PurchaseDocument{
 if(snapshot.businessId!==businessId||snapshot.businessName!==businessName)throw new Error('Бизнес списка к закупке изменился. Обновите склад.');
 return buildPurchaseDocument(snapshot);
}
export async function readPurchaseDocument(store:Pick<LocalStore,'readLocalStockDirectory'>,businessId:string,businessName:string):Promise<PurchaseDocument>{
 return scopedPurchaseDocument(await store.readLocalStockDirectory(),businessId,businessName);
}
export function purchaseDocumentCurrent(previous:PurchaseDocument,actual:PurchaseDocument):boolean{return JSON.stringify(previous)===JSON.stringify(actual);}
export function printPurchaseDocument(document:PurchaseDocument,logo:HTMLImageElement|null=null):void{
 printLocalDocument(document.title,'Печатный список к закупке','body{margin:18mm;color:#111;background:white;font:14px/1.5 system-ui,sans-serif}pre{white-space:pre-wrap;overflow-wrap:anywhere;font:inherit}',target=>{
  const pre=target.createElement('pre');pre.textContent=document.text;target.body.replaceChildren(pre);attachPrintBranding(target,document.branding,logo);
 });
}
