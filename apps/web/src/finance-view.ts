import {businessSummary,orderSummary,type Order,type OrderStatus,type OrderSummary} from '../../../packages/domain/src/orders.ts';
import {formatMoney,sumIntegers} from '../../../packages/domain/src/money.ts';
import {safeCell} from './directory-csv.ts';
import {STATUS_LABEL,readScopedOrders} from './order-view.ts';
import type {LocalStore} from './local-store.ts';

export type KnownAmount={readonly value:number|null;readonly known:number;readonly unknownOrders:number};
export type FinanceRow={readonly id:string;readonly title:string;readonly status:OrderStatus;readonly summary:OrderSummary};
export type FinanceReport={readonly businessId:string;readonly draftCount:number;readonly rows:readonly FinanceRow[];readonly received:number;readonly refunded:number;readonly netReceived:number;readonly remainingDue:KnownAmount;readonly refundDue:KnownAmount;readonly grossRevenue?:KnownAmount;readonly discounts?:KnownAmount;readonly bonusUsed?:KnownAmount;readonly revenue:KnownAmount;readonly cost:KnownAmount;readonly margin:KnownAmount};
function amount(known:number,unknownOrders:number):KnownAmount{return {value:unknownOrders?null:known,known,unknownOrders};}
function subtotal(values:readonly (number|null)[]):KnownAmount{return amount(sumIntegers(values.filter((v):v is number=>v!==null)),values.filter(v=>v===null).length);}
export function financeReport(businessId:string,orders:readonly Order[]):FinanceReport{
 if(!businessId||orders.some(order=>order.businessId!==businessId))throw new Error('Отчёт относится к другому бизнесу.');
 // The same scope/duplicate validation applies before any live projection.
 businessSummary(orders);
 const rows=orders.filter(order=>order.confirmed).map(order=>({id:order.id,title:order.title,status:order.status,summary:orderSummary(order)})).sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);
 return financeReportRows(businessId,rows,orders.length-rows.length);
}
/** The frozen rows contain exactly the visible amounts. Reuse this same
 * aggregation for historical reports without pretending to replay history. */
export function financeReportRows(businessId:string,rows:readonly FinanceRow[],draftCount:number):FinanceReport{
 const received=sumIntegers(rows.map(({summary:s})=>s.received)),refunded=sumIntegers(rows.map(({summary:s})=>s.refunded));
 const comparable=rows.filter(({summary:s})=>s.recognizedRevenue!==null&&s.recognizedCost!==null);
 const margin=sumIntegers(comparable.map(({summary:s})=>s.recognizedRevenue!))-sumIntegers(comparable.map(({summary:s})=>s.recognizedCost!));
 return {businessId,draftCount,rows,received,refunded,netReceived:received-refunded,
  remainingDue:subtotal(rows.map(({summary:s})=>s.remainingDue)),refundDue:subtotal(rows.map(({summary:s})=>s.refundDue)),
  ...(rows.some(r=>r.summary.grossRecognized!==undefined)?{grossRevenue:subtotal(rows.map(({summary:s})=>s.grossRecognized===undefined?s.recognizedRevenue:s.grossRecognized)),discounts:subtotal(rows.map(({summary:s})=>s.recognizedDiscount===undefined?0:s.recognizedDiscount))}:{}),...(rows.some(r=>r.summary.recognizedBonusDiscount!==undefined)?{bonusUsed:subtotal(rows.map(({summary:s})=>s.recognizedBonusDiscount===undefined?0:s.recognizedBonusDiscount))}:{}),revenue:subtotal(rows.map(({summary:s})=>s.recognizedRevenue)),cost:subtotal(rows.map(({summary:s})=>s.recognizedCost)),margin:amount(margin,rows.length-comparable.length)};
}
export async function readFinanceReport(store:Pick<LocalStore,'listLocalOrders'|'readState'>,businessId:string):Promise<FinanceReport>{
 return financeReport(businessId,await readScopedOrders(store,businessId));
}
export function financeCsvDecimal(value:number|null):string{return value===null?'':formatMoney(value).replace(/[ ₽]/g,'').replace('−','-');}
export const FINANCE_ROW_HEADERS=['ID заказа','Название заказа','Статус','Стоимость, ₽','Получено, ₽','Возвращено деньгами, ₽','Получено за вычетом возвратов, ₽','Осталось получить, ₽','Нужно вернуть, ₽','Стоимость выполненного, ₽','Расчётная себестоимость выполненного, ₽','Расчётная маржа по выполненному, ₽'] as const;
export const FINANCE_DISCOUNT_HEADERS=['Стоимость заказа до скидки, ₽','Скидка заказа, ₽','Выполнено до скидки, ₽','Скидка выполненного, ₽'] as const;
export function financeRowHeaders(report:FinanceReport){return [...FINANCE_ROW_HEADERS,...(report.grossRevenue!==undefined?FINANCE_DISCOUNT_HEADERS:[]),...(report.bonusUsed!==undefined?['Бонусами по заказу, ₽','Бонусами выполненного, ₽']:[])];}
export function financeRowAmounts(s:OrderSummary,discounts=false,bonus=false){return [s.total,s.received,s.refunded,s.netReceived,s.remainingDue,s.refundDue,s.recognizedRevenue,s.recognizedCost,s.recognizedProfit,...(discounts?[s.grossTotal===undefined?s.total:s.grossTotal,s.totalDiscount===undefined?0:s.totalDiscount,s.grossRecognized===undefined?s.recognizedRevenue:s.grossRecognized,s.recognizedDiscount===undefined?0:s.recognizedDiscount]:[]),...(bonus?[s.bonusDiscount===undefined?0:s.bonusDiscount,s.recognizedBonusDiscount===undefined?0:s.recognizedBonusDiscount]:[])];}
export function exportFinanceCsv(report:FinanceReport):string{
 const lines=[financeRowHeaders(report).map(value=>safeCell(value)).join(';')];
 for(const row of report.rows){const s=row.summary;
  // Free-form titles and IDs use the existing formula-safe text escaping. Numbers are trusted exact decimal fields, signed or blank as appropriate.
  lines.push([safeCell(row.id,true),safeCell(row.title),safeCell(STATUS_LABEL[row.status]),...financeRowAmounts(s,report.grossRevenue!==undefined,report.bonusUsed!==undefined).map(financeCsvDecimal)].join(';'));
 }
 return '\ufeff'+lines.join('\r\n')+'\r\n';
}
