import {printLocalDocument} from './print-document.ts';
import {orderSummary,type Order} from '../../../packages/domain/src/orders.ts';
import {formatMoney,lineAmount,sumIntegers} from '../../../packages/domain/src/money.ts';
import {formatQuantity,STATUS_LABEL,UNITS} from './order-view.ts';
import type {OrderDocumentSnapshot} from './order-store.ts';

export type OrderDocumentKind='invoice'|'proposal'|'summary'|'act';
export type OrderActMode='partial'|'full';
export type OrderActSelection={readonly mode:OrderActMode;readonly lineIds:readonly string[]};
export type OrderDocumentContext={readonly businessId:string;readonly businessName:string;readonly demo:boolean};
export type OrderDocument={
 readonly kind:OrderDocumentKind;readonly businessId:string;readonly businessName:string;readonly orderId:string;readonly revision:number;
 readonly title:string;readonly text:string;readonly payable:number|null;readonly act?:OrderActSelection;
};
export const DOCUMENT_LABEL:Record<OrderDocumentKind,string>={invoice:'Счёт',proposal:'Предложение',summary:'Сводка',act:'Акт'};
const singleLine=(text:string)=>text.replace(/\s+/gu,' ').trim();
const amount=(value:number|null)=>value===null?'Цена уточняется':formatMoney(value);

/** A full position means the original requested quantity was completed,
 * not simply that the remaining quantity was cancelled. No new fulfillment
 * or payment is recorded by generating a document. */
export function orderActLines(order:Order,mode:OrderActMode){
 if(!order.confirmed||order.status==='cancelled')return [];
 return order.lines.filter(item=>item.fulfilledMilli>0&&(mode==='partial'||item.fulfilledMilli===item.quantityMilli&&item.cancelledMilli===0));
}
function buildAct(order:Order,seller:string,recipient:string,selection:OrderActSelection|undefined):OrderDocument{
 if(!selection||!['partial','full'].includes(selection.mode)||!Array.isArray(selection.lineIds)||!selection.lineIds.length)throw new Error('Выберите режим и выполненные позиции для акта.');
 const requested=new Set(selection.lineIds);
 if(requested.size!==selection.lineIds.length)throw new Error('Позиции акта не должны повторяться.');
 const items=orderActLines(order,selection.mode).filter(item=>requested.has(item.id));
 if(items.length!==requested.size)throw new Error('Выбранная позиция не подтверждена как выполненная в этом режиме.');
 const heading='Акт выполненных работ';
 const lines=[
  heading,'Номер заказа: '+order.id,'Исполнитель: '+seller,'Получатель: '+recipient,'Заказ: '+singleLine(order.title),
  'Версия заказа: '+order.revision,'Режим: '+(selection.mode==='full'?'Только полностью выполненные позиции':'Фактически выполненные количества'),
  '', 'Включённые работы:',
 ];
 const amounts:number[]=[];
 let incomplete=false;
 for(const item of items){
  const total=item.unitPrice===null?null:lineAmount(item.unitPrice,item.fulfilledMilli);
  lines.push(singleLine(item.label)+' — '+formatQuantity(item.fulfilledMilli)+' '+UNITS[item.unit]+' × '+amount(item.unitPrice)+' = '+amount(total));
  if(total===null)incomplete=true;else amounts.push(total);
 }
 lines.push('','Итого за включённые работы: '+amount(incomplete?null:sumIntegers(amounts)),
  'Подтверждённое выполнение по локальным записям на момент указанной версии заказа. Неисполненные и отменённые количества не включены. Повторный акт может содержать те же работы.',
  'Внутренний расчётный документ. Это не официально утверждённая форма, не подтверждение оплаты и не требование платежа.');
 return {kind:'act',businessId:order.businessId,businessName:seller,orderId:order.id,revision:order.revision,title:heading,text:lines.join('\n'),payable:null,
  act:{mode:selection.mode,lineIds:items.map(item=>item.id)}};
}

export function buildOrderDocument(order:Order,context:OrderDocumentContext,kind:OrderDocumentKind,act?:OrderActSelection):OrderDocument{
 if(context.demo)throw new Error('В демо документы для клиента не создаются.');
 if(order.businessId!==context.businessId)throw new Error('Заказ относится к другому бизнесу.');
 if(!Object.hasOwn(DOCUMENT_LABEL,kind))throw new Error('Неизвестный вид документа.');
 const seller=singleLine(context.businessName);
 if(!seller)throw new Error('Название бизнеса не указано.');
 const client=order.clientSnapshot;
 if(client&&(client.businessId!==order.businessId||client.clientId!==order.clientId))throw new Error('Снимок получателя относится к другому бизнесу или заказу.');
 const recipient=client?singleLine(client.name):order.clientId?'Имя не сохранено':'Не указан';
 if(kind==='act')return buildAct(order,seller,recipient,act);
 if(act!==undefined)throw new Error('Выбор работ относится только к акту.');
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
 if(context.demo||document.businessId!==context.businessId||order.businessId!==context.businessId||document.businessName!==singleLine(context.businessName)
  ||document.orderId!==order.id||document.revision!==order.revision)return false;
 // Restore may replace valid history with the same ID and numeric revision.
 // Prove the exact customer-facing document, not only its version label.
 try{const actual=buildOrderDocument(order,context,document.kind,document.act);return actual.title===document.title&&actual.text===document.text&&actual.payable===document.payable;}
 catch{return false;}
}

/** A fresh readonly transaction proves both the seller and the order, plus the active UI context. */
export function orderDocumentObservationCurrent(document:OrderDocument,observed:OrderDocumentSnapshot,context:OrderDocumentContext):boolean{
 return observed.order!==null&&orderDocumentCurrent(document,observed.order,{businessId:observed.businessId,businessName:observed.businessName,demo:false})
  &&orderDocumentCurrent(document,observed.order,context);
}

/** Print only the selected plain-text document, never the surrounding private order view. */
export function printOrderDocument(document:OrderDocument):void{
 printLocalDocument(document.title,'Печатный документ заказа','body{margin:18mm;color:#111;background:white;font:14px/1.5 system-ui,sans-serif}pre{white-space:pre-wrap;overflow-wrap:anywhere;font:inherit}',target=>{
  const text=target.createElement('pre');text.textContent=document.text;target.body.replaceChildren(text);
 });
}
