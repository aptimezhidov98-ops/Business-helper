import {formatMoney} from '../../../packages/domain/src/money.ts';
import {financeReport,financeRowAmounts,type FinanceReport,type KnownAmount} from './finance-view.ts';
import {readScopedOrderSnapshot,STATUS_LABEL} from './order-view.ts';
import type {LocalStore} from './local-store.ts';
import {printLocalDocument} from './print-document.ts';

export type FinanceObservation={readonly report:FinanceReport;readonly businessName:string;readonly workspaceRevision:number};
export type FinanceDocument=FinanceObservation&{readonly title:string;readonly text:string};
export const FINANCE_DOCUMENT_SCOPE='За всё время, только подтверждённые заказы и записанные оплаты. Черновики исключены.';
export const FINANCE_DOCUMENT_LIMITS='Даты денежных операций не сохраняются: разбивки по месяцам нет. Не включает самостоятельные расходы, списания склада и физические возвраты товара. Это не остаток счёта, не налоговый отчёт и не чистая прибыль бизнеса.';
const oneLine=(s:string)=>s.replace(/\s+/gu,' ').trim();
const money=(n:number|null)=>n===null?'Неизвестно':formatMoney(n).replace('−','-'); // local PDF font lacks U+2212; amounts keep their sign in all document formats.
const known=(value:number):KnownAmount=>({value,known:value,unknownOrders:0});
export function financeDocumentMetrics(report:FinanceReport):readonly {label:string;amount:KnownAmount}[]{
 return [
  {label:'Получено',amount:known(report.received)},{label:'Возвращено деньгами',amount:known(report.refunded)},{label:'Получено за вычетом возвратов',amount:known(report.netReceived)},
  {label:'Осталось получить',amount:report.remainingDue},{label:'Нужно вернуть',amount:report.refundDue},{label:'Стоимость выполненного',amount:report.revenue},
  {label:'Расчётная себестоимость',amount:report.cost},{label:'Расчётная маржа',amount:report.margin},
 ];
}
function knownText(value:KnownAmount,count:number){
 if(value.value!==null)return money(value.value);
 const subtotal=value.unknownOrders<count?('Известный итог по '+(count-value.unknownOrders)+' из '+count+' заказов: '+money(value.known)+'.'):'Нет заказов с известным значением.';
 return 'Неизвестно. '+subtotal+' Неизвестно: '+value.unknownOrders+'.';
}
const ROW_LABELS=['Стоимость заказа','Получено','Возвращено деньгами','Получено за вычетом возвратов','Осталось получить','Нужно вернуть','Стоимость выполненного','Расчётная себестоимость','Расчётная маржа'];
export function buildFinanceDocument(report:FinanceReport,businessName:string,workspaceRevision:number):FinanceDocument{
 if(!oneLine(businessName)||!Number.isSafeInteger(workspaceRevision)||workspaceRevision<0)throw new Error('Рабочее пространство отчёта не подтверждено.');
 const title='Финансовый отчёт по заказам',lines=[title,'Бизнес: '+oneLine(businessName),FINANCE_DOCUMENT_SCOPE,FINANCE_DOCUMENT_LIMITS,
  'Подтверждённых заказов: '+report.rows.length+'. Черновиков исключено: '+report.draftCount+'.','','Итоги:'];
 for(const row of financeDocumentMetrics(report))lines.push(row.label+': '+knownText(row.amount,report.rows.length));
 lines.push('','Расчёт выполненного по сохранённой цене и себестоимости заказов независимо от оплаты. Маржа только по заказам с обеими известными суммами.','По заказам:');
 if(!report.rows.length)lines.push('Нет подтверждённых заказов.');
 for(const row of report.rows){
  lines.push('','Заказ: '+row.id+' — '+oneLine(row.title)+' · '+STATUS_LABEL[row.status]);
  financeRowAmounts(row.summary).forEach((value,i)=>lines.push(ROW_LABELS[i]+': '+money(value)));
 }
 return {report,businessName,workspaceRevision,title,text:lines.join('\n')};
}
export async function readFinanceObservation(store:Pick<LocalStore,'listLocalOrders'|'readState'>,businessId:string,businessName:string):Promise<FinanceObservation>{
 const observed=await readScopedOrderSnapshot(store,businessId);
 if(observed.businessName!==businessName)throw new Error('Название бизнеса изменилось. Обновите отчёт.');
 return {report:financeReport(businessId,observed.rows),businessName:observed.businessName,workspaceRevision:observed.workspaceRevision};
}
export function documentFromObservation(observed:FinanceObservation):FinanceDocument{
 return buildFinanceDocument(observed.report,observed.businessName,observed.workspaceRevision);
}
export async function readFinanceDocument(store:Pick<LocalStore,'listLocalOrders'|'readState'>,businessId:string,businessName:string):Promise<FinanceDocument>{
 return documentFromObservation(await readFinanceObservation(store,businessId,businessName));
}
export function financeDocumentCurrent(previous:FinanceDocument,actual:FinanceDocument):boolean{
 // Compare the exact projected fields as well as formatted text: spreadsheet titles
 // may retain whitespace that the PDF/print layout normalizes.
 return previous.workspaceRevision===actual.workspaceRevision&&previous.businessName===actual.businessName&&previous.title===actual.title&&previous.text===actual.text
  &&JSON.stringify(previous.report)===JSON.stringify(actual.report);
}
export function printFinanceDocument(document:FinanceDocument):void{
 printLocalDocument(document.title,'Печатный финансовый отчёт','body{margin:18mm;color:#111;background:white;font:14px/1.5 system-ui,sans-serif}pre{white-space:pre-wrap;overflow-wrap:anywhere;font:inherit}',target=>{
  const pre=target.createElement('pre');pre.textContent=document.text;target.body.replaceChildren(pre);
 });
}
