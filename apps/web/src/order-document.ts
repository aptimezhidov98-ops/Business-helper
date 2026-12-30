import {orderSummary,type Order} from '../../../packages/domain/src/orders.ts';
import {formatMoney,lineAmount} from '../../../packages/domain/src/money.ts';
import {formatQuantity,STATUS_LABEL,UNITS} from './order-view.ts';
import type {OrderDocumentSnapshot} from './order-store.ts';

export type OrderDocumentKind='invoice'|'proposal'|'summary';
export type OrderDocumentContext={readonly businessId:string;readonly businessName:string;readonly demo:boolean};
export type OrderDocument={
 readonly kind:OrderDocumentKind;readonly businessId:string;readonly businessName:string;readonly orderId:string;readonly revision:number;
 readonly title:string;readonly text:string;readonly payable:number|null;
};
export const DOCUMENT_LABEL:Record<OrderDocumentKind,string>={invoice:'Счёт',proposal:'Предложение',summary:'Сводка'};
const singleLine=(text:string)=>text.replace(/\s+/gu,' ').trim();
const amount=(value:number|null)=>value===null?'Цена уточняется':formatMoney(value);

export function buildOrderDocument(order:Order,context:OrderDocumentContext,kind:OrderDocumentKind):OrderDocument{
 if(context.demo)throw new Error('В демо документы для клиента не создаются.');
 if(order.businessId!==context.businessId)throw new Error('Заказ относится к другому бизнесу.');
 if(!Object.hasOwn(DOCUMENT_LABEL,kind))throw new Error('Неизвестный вид документа.');
 const seller=singleLine(context.businessName);
 if(!seller)throw new Error('Название бизнеса не указано.');
 const client=order.clientSnapshot;
 if(client&&(client.businessId!==order.businessId||client.clientId!==order.clientId))throw new Error('Снимок получателя относится к другому бизнесу или заказу.');
 const recipient=client?singleLine(client.name):order.clientId?'Имя не сохранено':'Не указан';
 const totals=orderSummary(order);
 const payable=order.confirmed&&order.status!=='cancelled'&&totals.total!==null&&totals.refundDue===0?totals.remainingDue:null;
 const heading=kind==='invoice'?(order.confirmed&&totals.total!==null?'Счёт по заказу':'Проект счёта'):kind==='proposal'?'Предложение по заказу':'Сводка заказа';
 const lines=[
  heading, 'Номер заказа: '+order.id, 'Исполнитель: '+seller, 'Получатель: '+recipient,
  'Заказ: '+singleLine(order.title), 'Статус: '+STATUS_LABEL[order.status], 'Срок: '+(order.dueDate??'Не установлен'),
  '', 'Позиции:',
 ];
 for(const item of order.lines){
  const qty=item.quantityMilli-item.cancelledMilli;
  if(qty===0)continue;
  const lineTotal=item.unitPrice===null?null:lineAmount(item.unitPrice,qty);
  lines.push(singleLine(item.label)+' — '+formatQuantity(qty)+' '+UNITS[item.unit]+' × '+amount(item.unitPrice)+' = '+amount(lineTotal));
 }
 if(order.lines.every(item=>item.quantityMilli===item.cancelledMilli))lines.push('Нет действующих позиций.');
 if(order.lines.some(item=>item.cancelledMilli>0))lines.push('Отменённое количество не входит в стоимость.');
 lines.push('',(order.confirmed?'Стоимость заказа: ':'Предварительная стоимость: ')+amount(totals.total));
 if(order.prepayment)lines.push('Согласованная предоплата: '+(order.prepayment.amount===null?'Сумма уточняется':formatMoney(order.prepayment.amount))+(order.prepayment.dueDate?' · Срок: '+order.prepayment.dueDate:''));
 lines.push((order.prepayment?'Фактически записано получено: ':'Предоплата / оплата, записано получено: ')+formatMoney(totals.received)+(order.payments.length?'':' (записей нет)'));
 if(totals.refunded>0)lines.push('Возвращено по записям: '+formatMoney(totals.refunded));
 if(totals.refundDue!==null&&totals.refundDue>0)lines.push('К возврату по локальным записям: '+formatMoney(totals.refundDue));
 if(order.status==='cancelled')lines.push('Заказ отменён — не к оплате.');
 else if(!order.confirmed)lines.push('Заказ не подтверждён; сумма к оплате не определена.');
 else if(totals.total===null)lines.push('Остаток к получению не определён до согласования цены.');
 else if(payable===null)lines.push('Не к оплате: по локальным записям есть сумма к возврату.');
 else lines.push('Осталось получить по локальным записям: '+formatMoney(payable));
 lines.push('','Расчётный документ по локальным данным. Не кассовый чек и не подтверждение оплаты. Не инициирует банковский платёж.');
 return {kind,businessId:order.businessId,businessName:seller,orderId:order.id,revision:order.revision,title:heading,text:lines.join('\n'),payable};
}

export function orderDocumentCurrent(document:OrderDocument,order:Order,context:OrderDocumentContext):boolean{
 return !context.demo&&document.businessId===context.businessId&&order.businessId===context.businessId&&document.businessName===singleLine(context.businessName)
  &&document.orderId===order.id&&document.revision===order.revision;
}

/** A fresh readonly transaction proves both the seller and the order, plus the active UI context. */
export function orderDocumentObservationCurrent(document:OrderDocument,observed:OrderDocumentSnapshot,context:OrderDocumentContext):boolean{
 return observed.order!==null&&orderDocumentCurrent(document,observed.order,{businessId:observed.businessId,businessName:observed.businessName,demo:false})
  &&orderDocumentCurrent(document,observed.order,context);
}

/** Print only the selected plain-text document, never the surrounding private order view. */
export function printOrderDocument(document:OrderDocument):void{
 const frame=window.document.createElement('iframe');
 frame.title='Печатный документ заказа';frame.setAttribute('aria-hidden','true');frame.style.cssText='position:fixed;left:-10000px;top:0;width:1px;height:1px;border:0;';
 window.document.body.append(frame);
 const cleanup=()=>frame.remove();
 try{
  const target=frame.contentDocument,printer=frame.contentWindow;
  if(!target||!printer)throw new Error('Печать недоступна в этом браузере.');
  target.title=document.title;
  const style=target.createElement('style');style.textContent='body{margin:18mm;color:#111;background:white;font:14px/1.5 system-ui,sans-serif}pre{white-space:pre-wrap;overflow-wrap:anywhere;font:inherit}';
  target.head.append(style);
  const text=target.createElement('pre');text.textContent=document.text;target.body.replaceChildren(text);
  printer.addEventListener('afterprint',cleanup,{once:true});
  // Some browser print providers do not raise afterprint; the frame is left intact during preview.
  window.setTimeout(cleanup,120000);
  printer.focus();printer.print();
 }catch(e){cleanup();throw e;}
}
