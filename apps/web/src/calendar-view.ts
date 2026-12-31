import type {Order} from '../../../packages/domain/src/orders.ts';
import type {LocalStore} from './local-store.ts';
import {localOrderDate,orderDeadlines,readScopedOrders,STATUS_LABEL} from './order-view.ts';

// Date-only deadlines retain their stored civil date. UTC is used only for calendar arithmetic, never to choose the user's local today.
function checkedDate(day:string):Date{
 if(typeof day!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(day))throw new Error('Некорректная дата срока.');const date=new Date(day+'T00:00:00.000Z');if(!Number.isFinite(date.getTime())||date.toISOString().slice(0,10)!==day)throw new Error('Некорректная дата срока.');return date;
}
function key(date:Date):string|null{return Number.isFinite(date.getTime())&&date.getUTCFullYear()>=0&&date.getUTCFullYear()<=9999?date.toISOString().slice(0,10):null;}
export function shiftCalendarDay(day:string,offset:number):string|null{const date=checkedDate(day);date.setUTCDate(date.getUTCDate()+offset);return key(date);}
export function shiftCalendarMonth(day:string,offset:number):string|null{
 const date=checkedDate(day),wanted=date.getUTCDate();date.setUTCDate(1);date.setUTCMonth(date.getUTCMonth()+offset);if(!key(date))return null;
 const end=new Date(date);end.setUTCMonth(end.getUTCMonth()+1,0);date.setUTCDate(Math.min(wanted,end.getUTCDate()));return key(date);
}
export function monthCells(day:string):(string|null)[]{
 const date=checkedDate(day);date.setUTCDate(1);const leading=(date.getUTCDay()+6)%7,first=key(date)!;const end=new Date(date);end.setUTCMonth(end.getUTCMonth()+1,0);
 const cells:(string|null)[]=[...Array<null>(leading).fill(null),...Array.from({length:end.getUTCDate()},(_,i)=>shiftCalendarDay(first,i))];while(cells.length%7)cells.push(null);return cells;
}
export function weekCells(day:string):(string|null)[]{const date=checkedDate(day),back=(date.getUTCDay()+6)%7;return Array.from({length:7},(_,i)=>shiftCalendarDay(day,i-back));}
export function dayCaption(day:string):string{return day.slice(8,10)+'.'+day.slice(5,7)+'.'+day.slice(0,4);}
export function monthCaption(day:string):string{return ['Январь','Февраль','Март','Апрель','Май','Июнь','Июль','Август','Сентябрь','Октябрь','Ноябрь','Декабрь'][Number(day.slice(5,7))-1]+' '+day.slice(0,4);}
export type CalendarRow=Pick<Order,'id'|'title'|'dueDate'|'status'>;
export type CalendarReport={readonly businessId:string;readonly today:string;readonly rows:readonly CalendarRow[];readonly dueToday:readonly CalendarRow[];readonly overdue:readonly CalendarRow[];readonly upcoming:readonly CalendarRow[];readonly undated:readonly CalendarRow[];readonly next:CalendarRow|null};
function row(o:Order):CalendarRow{return {id:o.id,title:o.title,dueDate:o.dueDate,status:o.status};}
export function calendarReport(businessId:string,orders:readonly Order[],today:string):CalendarReport{
 checkedDate(today);if(!businessId||orders.some(o=>o.businessId!==businessId))throw new Error('Заказы относятся к другому бизнесу.');if(new Set(orders.map(o=>o.id)).size!==orders.length)throw new Error('Заказ повторяется.');
 for(const o of orders){if(!Object.hasOwn(STATUS_LABEL,o.status))throw new Error('Неизвестный статус заказа.');if(o.dueDate!==null)checkedDate(o.dueDate);}
 const deadlines=orderDeadlines(orders,today),rows=orders.map(row).sort((a,b)=>{const first=a.dueDate??'~',second=b.dueDate??'~';return first<second?-1:first>second?1:a.id.localeCompare(b.id);});
 return {businessId,today,rows,dueToday:deadlines.dueToday.map(row),overdue:deadlines.overdue.map(row),upcoming:deadlines.upcoming.map(row),undated:rows.filter(r=>r.dueDate===null),next:deadlines.next?row(deadlines.next):null};
}
export async function readCalendarReport(store:Pick<LocalStore,'listLocalOrders'|'readState'>,businessId:string,today?:string):Promise<CalendarReport>{const orders=await readScopedOrders(store,businessId);return calendarReport(businessId,orders,today??localOrderDate());}
