import {businessSummary,orderSummary,type Order,type OrderStatus,type OrderSummary} from '../../../packages/domain/src/orders.ts';
import {formatMoney,sumIntegers} from '../../../packages/domain/src/money.ts';
import {safeCell} from './directory-csv.ts';
import {STATUS_LABEL} from './order-view.ts';
import type {LocalStore} from './local-store.ts';

export type KnownAmount={readonly value:number|null;readonly known:number;readonly unknownOrders:number};
export type FinanceRow={readonly id:string;readonly title:string;readonly status:OrderStatus;readonly summary:OrderSummary};
export type FinanceReport={readonly businessId:string;readonly draftCount:number;readonly rows:readonly FinanceRow[];readonly received:number;readonly refunded:number;readonly netReceived:number;readonly remainingDue:KnownAmount;readonly refundDue:KnownAmount;readonly revenue:KnownAmount;readonly cost:KnownAmount;readonly margin:KnownAmount};
function amount(known:number,unknownOrders:number):KnownAmount{return {value:unknownOrders?null:known,known,unknownOrders};}
function subtotal(values:readonly (number|null)[]):KnownAmount{return amount(sumIntegers(values.filter((v):v is number=>v!==null)),values.filter(v=>v===null).length);}
export function financeReport(businessId:string,orders:readonly Order[]):FinanceReport{
 if(!businessId||orders.some(order=>order.businessId!==businessId))throw new Error('Отчёт относится к другому бизнесу.');
 const cash=businessSummary(orders); // validates duplicate IDs and checked cash/debt sums; drafts excluded
 const rows=orders.filter(order=>order.confirmed).map(order=>({id:order.id,title:order.title,status:order.status,summary:orderSummary(order)})).sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);
 const comparable=rows.filter(({summary:s})=>s.recognizedRevenue!==null&&s.recognizedCost!==null);
 // Compare only orders with both amounts known. Sum nonnegative amounts before subtracting, not signed profits.
 const margin=sumIntegers(comparable.map(({summary:s})=>s.recognizedRevenue!))-sumIntegers(comparable.map(({summary:s})=>s.recognizedCost!));
 return {businessId,draftCount:orders.length-rows.length,rows,received:cash.received,refunded:cash.refunded,netReceived:cash.received-cash.refunded,
  remainingDue:amount(cash.knownRemainingDue,cash.unknownPriceOrders),refundDue:amount(cash.knownRefundDue,cash.unknownPriceOrders),
  revenue:subtotal(rows.map(({summary:s})=>s.recognizedRevenue)),cost:subtotal(rows.map(({summary:s})=>s.recognizedCost)),margin:amount(margin,rows.length-comparable.length)};
}
export async function readFinanceReport(store:Pick<LocalStore,'listLocalOrders'|'readState'>,businessId:string):Promise<FinanceReport>{
 // The guarded order query validates receipts and scopes to the current workspace.
 // Check identity even for an empty list, and reject a workspace revision change during observation.
 const before=await store.readState();if(before.state.workspace?.id!==businessId)throw new Error('Отчёт относится к другому бизнесу.');
 const rows=await store.listLocalOrders(),after=await store.readState();
 if(after.state.workspace?.id!==businessId||before.revision!==after.revision)throw new Error('Рабочее пространство изменилось. Обновите отчёт.');
 return financeReport(businessId,rows);
}
function decimal(value:number|null):string{return value===null?'':formatMoney(value).replace(/[ ₽]/g,'').replace('−','-');}
export function exportFinanceCsv(report:FinanceReport):string{
 const headers=['ID заказа','Название заказа','Статус','Стоимость, ₽','Получено, ₽','Возвращено деньгами, ₽','Получено за вычетом возвратов, ₽','Осталось получить, ₽','Нужно вернуть, ₽','Стоимость выполненного, ₽','Расчётная себестоимость выполненного, ₽','Расчётная маржа по выполненному, ₽'];
 const lines=[headers.map(value=>safeCell(value)).join(';')];
 for(const row of report.rows){const s=row.summary;
  // Free-form titles and IDs use the existing formula-safe text escaping. Numbers are trusted exact decimal fields, signed or blank as appropriate.
  lines.push([safeCell(row.id,true),safeCell(row.title),safeCell(STATUS_LABEL[row.status]),...[s.total,s.received,s.refunded,s.netReceived,s.remainingDue,s.refundDue,s.recognizedRevenue,s.recognizedCost,s.recognizedProfit].map(decimal)].join(';'));
 }
 return '\ufeff'+lines.join('\r\n')+'\r\n';
}
