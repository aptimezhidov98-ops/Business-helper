import {CASH_REPORT_FLAVOR,CASH_REPORT_SCOPE,CASH_REPORT_LIMITS,CASH_ORDERS_SCOPE,CASH_FLOW_HEADERS,cashSummaryCells,cashDetailCells,cashCellText,normalizeCashPeriod,type CashTableCell,type CashPeriod,type FinanceCashReport} from './finance-cash.ts';
import {historyLines,historyFields,type DocumentHistory} from './document-history.ts';
import {documentTemplate as currentTemplate,type DocumentTemplate} from '../../../packages/domain/src/document-template.ts';
import {documentBranding,brandingLines,brandingFields,attachPrintBranding,sameDocumentTemplate,type DocumentBranding} from './document-branding.ts';
import {CSV_MAX_BYTES,safeCell} from './directory-csv.ts';
import {formatMoney} from '../../../packages/domain/src/money.ts';
import {financeReport,financeRowAmounts,financeRowHeaders,financeCsvDecimal,type FinanceReport,type KnownAmount} from './finance-view.ts';
import {STATUS_LABEL} from './order-view.ts';
import type {LocalStore} from './local-store.ts';
import {printLocalDocument} from './print-document.ts';

type FinanceBasis={readonly report:FinanceReport;readonly businessName:string;readonly workspaceRevision:number};
type CashFlavor={readonly reportFlavor:typeof CASH_REPORT_FLAVOR;readonly cash:FinanceCashReport};
type OrderFlavor={readonly reportFlavor?:never;readonly cash?:never};
export type FinanceObservation=FinanceBasis&{readonly documentTemplate?:DocumentTemplate}&(OrderFlavor|CashFlavor);
export type FinanceCashObservation=FinanceBasis&{readonly documentTemplate?:DocumentTemplate}&CashFlavor;
export type FinanceDocument=FinanceBasis&{readonly title:string;readonly text:string;readonly branding?:DocumentBranding;readonly history?:DocumentHistory}&(OrderFlavor|CashFlavor);
export const FINANCE_DOCUMENT_SCOPE='За всё время, только подтверждённые заказы и записанные оплаты. Черновики исключены.';
export const FINANCE_DOCUMENT_LIMITS='Даты денежных операций в этом отчёте не представлены: разбивки по месяцам нет. Не включает самостоятельные расходы, списания склада и физические возвраты товара. Это не остаток счёта, не налоговый отчёт и не чистая прибыль бизнеса.';
const oneLine=(s:string)=>s.replace(/\s+/gu,' ').trim();
const money=(n:number|null)=>n===null?'Неизвестно':formatMoney(n).replace('−','-'); // local PDF font lacks U+2212; amounts keep their sign in all document formats.
const known=(value:number):KnownAmount=>({value,known:value,unknownOrders:0});
export function financeDocumentMetrics(report:FinanceReport):readonly {label:string;amount:KnownAmount}[]{
 return [
  {label:'Получено',amount:known(report.received)},{label:'Возвращено деньгами',amount:known(report.refunded)},{label:'Получено за вычетом возвратов',amount:known(report.netReceived)},
  {label:'Осталось получить',amount:report.remainingDue},{label:'Нужно вернуть',amount:report.refundDue},...(report.grossRevenue&&report.discounts?[{label:'Выполнено до скидки',amount:report.grossRevenue},{label:'Скидки выполненного',amount:report.discounts}]:[]),...(report.bonusUsed?[{label:'Бонусами выполненного',amount:report.bonusUsed}]:[]),{label:'Стоимость выполненного',amount:report.revenue},
  {label:'Расчётная себестоимость',amount:report.cost},{label:'Расчётная маржа',amount:report.margin},
 ];
}
function knownText(value:KnownAmount,count:number){
 if(value.value!==null)return money(value.value);
 const subtotal=value.unknownOrders<count?('Известный итог по '+(count-value.unknownOrders)+' из '+count+' заказов: '+money(value.known)+'.'):'Нет заказов с известным значением.';
 return 'Неизвестно. '+subtotal+' Неизвестно: '+value.unknownOrders+'.';
}
const ROW_LABELS=['Стоимость заказа','Получено','Возвращено деньгами','Получено за вычетом возвратов','Осталось получить','Нужно вернуть','Стоимость выполненного','Расчётная себестоимость','Расчётная маржа'];
export function buildFinanceDocument(report:FinanceReport,businessName:string,workspaceRevision:number,template?:DocumentTemplate,history?:DocumentHistory,cash?:FinanceCashReport):FinanceDocument{
 if(!oneLine(businessName)||!Number.isSafeInteger(workspaceRevision)||workspaceRevision<0)throw new Error('Рабочее пространство отчёта не подтверждено.');
 if(cash&&cash.rows.length>1000)throw new Error('Подробный денежный документ превышает предел 1000 записей. Сузьте период; записи без даты остаются отдельно.');
 const branding=documentBranding(report.businessId,'finance',template),title=cash?'Отчёт по денежным движениям':'Финансовый отчёт по заказам',lines=[title,'Бизнес: '+oneLine(businessName),...brandingLines(branding),...historyLines(history),...(cash?[CASH_REPORT_SCOPE,CASH_REPORT_LIMITS,...cashSummaryCells(cash).map(row=>row.map(cashCellText).join(' · ')),'Записи денежных движений:',CASH_FLOW_HEADERS.join(' · '),...cash.rows.map(row=>cashDetailCells(row).map(cashCellText).join(' · ')), '', CASH_ORDERS_SCOPE]:[FINANCE_DOCUMENT_SCOPE,FINANCE_DOCUMENT_LIMITS]),
  'Подтверждённых заказов: '+report.rows.length+'. Черновиков исключено: '+report.draftCount+'.','','Итоги по заказам за всё время:'];
 // The established v1 text is unchanged.
 if(!cash)lines[lines.length-1]='Итоги:';
 for(const row of financeDocumentMetrics(report))lines.push(row.label+': '+knownText(row.amount,report.rows.length));
 lines.push('','Расчёт выполненного по сохранённой цене и себестоимости заказов независимо от оплаты. Маржа только по заказам с обеими известными суммами.','По заказам:');
 if(!report.rows.length)lines.push('Нет подтверждённых заказов.');
 for(const row of report.rows){
  lines.push('','Заказ: '+row.id+' — '+oneLine(row.title)+' · '+STATUS_LABEL[row.status]);
  financeRowAmounts(row.summary,report.grossRevenue!==undefined,report.bonusUsed!==undefined).forEach((value,i)=>lines.push([...ROW_LABELS,'Стоимость заказа до скидки','Скидка заказа','Выполнено до скидки','Скидка выполненного','Бонусами по заказу','Бонусами выполненного'][i]+': '+money(value)));
 }
 const base={report,businessName,workspaceRevision,title,text:lines.join('\n'),...(branding?{branding}:{}),...(history?{history}:{})};return cash?{...base,reportFlavor:CASH_REPORT_FLAVOR,cash}:base;
}
export async function readFinanceObservation(store:Pick<LocalStore,'readLocalOrderListSnapshot'|'readState'>,businessId:string,businessName:string):Promise<FinanceObservation>{
 const observed=await store.readLocalOrderListSnapshot(),after=await store.readState(),workspace=after.state.workspace;
 if(observed.businessId!==businessId||observed.businessName!==businessName||workspace?.id!==businessId||workspace.name!==businessName||after.revision!==observed.workspaceRevision||!sameDocumentTemplate(workspace.documentTemplates?currentTemplate(workspace):undefined,observed.documentTemplate))throw new Error('Рабочее пространство, название или оформление бизнеса изменились. Обновите отчёт.');
 return {report:financeReport(businessId,observed.rows),businessName:observed.businessName,workspaceRevision:observed.workspaceRevision,...(observed.documentTemplate?{documentTemplate:observed.documentTemplate}:{})};
}
export async function readFinanceCashObservation(store:Pick<LocalStore,'readLocalFinanceCashObservation'|'readState'>,businessId:string,businessName:string,period:CashPeriod):Promise<FinanceCashObservation>{
 const chosen=normalizeCashPeriod(period),observed=await store.readLocalFinanceCashObservation(chosen),after=await store.readState(),w=after.state.workspace;
 if(observed.reportFlavor!==CASH_REPORT_FLAVOR||observed.cash.period.from!==chosen.from||observed.cash.period.to!==chosen.to)throw new Error('Период денежного отчёта изменился. Обновите отчёт.');
 if(observed.report.businessId!==businessId||observed.businessName!==businessName||w?.id!==businessId||w.name!==businessName||after.revision!==observed.workspaceRevision||!sameDocumentTemplate(w.documentTemplates?currentTemplate(w):undefined,observed.documentTemplate))throw new Error('Рабочее пространство, название или оформление бизнеса изменились. Обновите отчёт.');
 return observed;
}
export function documentFromObservation(observed:FinanceObservation):FinanceDocument{
 return buildFinanceDocument(observed.report,observed.businessName,observed.workspaceRevision,observed.documentTemplate,undefined,observed.cash);
}
export async function readFinanceDocument(store:Pick<LocalStore,'readLocalOrderListSnapshot'|'readState'>,businessId:string,businessName:string):Promise<FinanceDocument>{
 return documentFromObservation(await readFinanceObservation(store,businessId,businessName));
}
export function financeDocumentCurrent(previous:FinanceDocument,actual:FinanceDocument):boolean{
 // Compare the exact projected fields as well as formatted text: spreadsheet titles
 // may retain whitespace that the PDF/print layout normalizes.
 return previous.workspaceRevision===actual.workspaceRevision&&previous.businessName===actual.businessName&&previous.title===actual.title&&previous.text===actual.text
  &&JSON.stringify(previous.report)===JSON.stringify(actual.report)&&JSON.stringify(previous.branding??null)===JSON.stringify(actual.branding??null)&&previous.reportFlavor===actual.reportFlavor&&JSON.stringify(previous.cash??null)===JSON.stringify(actual.cash??null);
}
export function printFinanceDocument(document:FinanceDocument,logo:HTMLImageElement|null=null):void{
 printLocalDocument(document.title,'Печатный финансовый отчёт','body{margin:18mm;color:#111;background:white;font:14px/1.5 system-ui,sans-serif}pre{white-space:pre-wrap;overflow-wrap:anywhere;font:inherit}',target=>{
  const pre=target.createElement('pre');pre.textContent=document.text;target.body.replaceChildren(pre);attachPrintBranding(target,document.branding,logo);
 });
}

/** The report CSV is separate from the existing flat order-data export. */
export function exportFinanceDocumentCsv(document:FinanceDocument):string{
 const report=document.report;if(report.rows.length>1000||document.cash&&document.cash.rows.length>1000)throw new Error('CSV превышает предел числа строк отчёта.');
 const text=(...values:string[])=>values.map(value=>safeCell(value));
 const amount=(value:number|null)=>value===null?safeCell('Неизвестно'):financeCsvDecimal(value);
 const cell=(value:CashTableCell)=>typeof value==='string'?safeCell(value):'money'in value?financeCsvDecimal(value.money):'count'in value?String(value.count):safeCell(value.literal,true);
 const cash=document.cash;
 const rows=[text(document.title),text('Бизнес',document.businessName),...[...brandingFields(document.branding),...historyFields(document.history)].map(field=>[safeCell(field.label),typeof field.value==='number'?String(field.value):safeCell(field.value)]),...(cash?[text(CASH_REPORT_SCOPE),text(CASH_REPORT_LIMITS),...cashSummaryCells(cash).map(row=>row.map(cell)),text(...CASH_FLOW_HEADERS),...cash.rows.map(row=>cashDetailCells(row).map(cell)),[],text(CASH_ORDERS_SCOPE)]:[text(FINANCE_DOCUMENT_SCOPE),text(FINANCE_DOCUMENT_LIMITS)]),
  [safeCell('Подтверждённых заказов'),String(report.rows.length)],[safeCell('Черновиков исключено'),String(report.draftCount)],[],text('Показатель','Сумма, ₽','Известный итог, ₽','Неизвестных заказов')];
 for(const row of financeDocumentMetrics(report))rows.push([safeCell(row.label),amount(row.amount.value),row.amount.unknownOrders>0&&row.amount.unknownOrders===report.rows.length?safeCell('Нет известных значений'):amount(row.amount.known),String(row.amount.unknownOrders)]);
 rows.push([],text(...financeRowHeaders(report)));
 for(const row of report.rows)rows.push([safeCell(row.id,true),safeCell(row.title),safeCell(STATUS_LABEL[row.status]),...financeRowAmounts(row.summary,report.grossRevenue!==undefined,report.bonusUsed!==undefined).map(amount)]);
 const result='\ufeff'+rows.map(row=>row.join(';')).join('\r\n')+'\r\n';if(new TextEncoder().encode(result).byteLength>CSV_MAX_BYTES)throw new Error('CSV превышает допустимый размер 2 МиБ.');return result;
}
