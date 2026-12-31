import {orderNetRevenueFor} from '../../../packages/domain/src/loyalty-bonus.ts';
import type {DocumentTemplate} from '../../../packages/domain/src/document-template.ts';
import {documentBranding,brandingFields,attachPrintBranding,type DocumentBranding} from './document-branding.ts';
import {printLocalDocument} from './print-document.ts';
import {orderRevenueFor} from '../../../packages/domain/src/loyalty-discount.ts';
import {orderSummary,type Order} from '../../../packages/domain/src/orders.ts';
import {formatMoney,lineAmount,nonNegativeInteger,sumIntegers} from '../../../packages/domain/src/money.ts';
import {formatQuantity,STATUS_LABEL,UNITS} from './order-view.ts';
import type {OrderDocumentSnapshot} from './order-store.ts';
import {CSV_MAX_BYTES,safeCell} from './directory-csv.ts';

export type OrderDocumentKind='invoice'|'proposal'|'summary'|'act';
export type OrderActMode='partial'|'full';
export type OrderActSelection={readonly mode:OrderActMode;readonly lineIds:readonly string[]};
export type OrderDocumentContext={readonly businessId:string;readonly businessName:string;readonly demo:boolean;readonly template?:DocumentTemplate};
/** Only values already exposed by the selected customer document. Monetary
 * values remain integer kopecks and quantities remain integer thousandths. */
export type OrderDocumentField=
 | {readonly label:string;readonly format:'text'|'id';readonly value:string}
 | {readonly label:string;readonly format:'integer';readonly value:number}
 | {readonly label:string;readonly format:'money';readonly value:number|null;readonly unknown?:string;readonly suffix?:string};
export type OrderDocumentPosition={readonly label:string;readonly quantityMilli:number;readonly unit:string;readonly unitPrice:number|null;readonly total:number|null;readonly gross?:number|null;readonly discount?:number|null;readonly bonus?:number|null};
export type OrderDocument={
 readonly kind:OrderDocumentKind;readonly businessId:string;readonly businessName:string;readonly orderId:string;readonly revision:number;
 readonly title:string;readonly text:string;readonly payable:number|null;readonly act?:OrderActSelection;readonly branding?:DocumentBranding;
 readonly header:readonly OrderDocumentField[];readonly positions:readonly OrderDocumentPosition[];
 readonly notices:readonly string[];readonly totals:readonly OrderDocumentField[];
};
export const DOCUMENT_LABEL:Record<OrderDocumentKind,string>={invoice:'Счёт',proposal:'Предложение',summary:'Сводка',act:'Акт'};
const singleLine=(text:string)=>text.replace(/\s+/gu,' ').trim();
const amount=(value:number|null,unknown='Цена уточняется')=>value===null?unknown:formatMoney(value);
const field=(label:string,value:string,format:'text'|'id'='text'):OrderDocumentField=>({label,format,value});
const money=(label:string,value:number|null,extra:{unknown?:string;suffix?:string}={}):OrderDocumentField=>({label,format:'money',value,...extra});
function documentPositions(order:Order){const ordinary=orderRevenueFor(order),revenue=orderNetRevenueFor(order);return (item:Order['lines'][number],qty:number):OrderDocumentPosition=>{const gross=item.unitPrice===null?null:lineAmount(item.unitPrice,qty),total=revenue(item,qty),discounted=ordinary(item,qty);return {label:singleLine(item.label),quantityMilli:qty,unit:UNITS[item.unit],unitPrice:item.unitPrice,total,...(order.discount||order.bonus?{gross,discount:gross===null||discounted===null?null:gross-discounted}:{}),...(order.bonus?{bonus:discounted===null||total===null?null:discounted-total}:{})};};}
function discountFields(order:Order,positions:readonly OrderDocumentPosition[]):OrderDocumentField[]{if(!order.discount&&!order.bonus)return [];return [money('Стоимость до скидки',positions.some(p=>p.gross===null)?null:sumIntegers(positions.map(p=>p.gross!))),money('Скидка',sumIntegers(positions.map(p=>p.discount??0))),...(order.bonus?[money('Бонусами',positions.some(p=>p.bonus===null)?null:sumIntegers(positions.map(p=>p.bonus??0)))]:[])];}
export function orderDocumentBrandingFields(branding?:DocumentBranding):OrderDocumentField[]{return brandingFields(branding).map(f=>typeof f.value==='number'?{label:f.label,format:'integer' as const,value:f.value}:field(f.label,f.value));}
function documentHeader(order:Order,seller:string,recipient:string,branding?:DocumentBranding):OrderDocumentField[]{
 return [field('Номер заказа',order.id,'id'),field('Исполнитель',seller),field('Получатель',recipient),field('Заказ',singleLine(order.title)),{label:'Версия заказа',format:'integer',value:order.revision},...orderDocumentBrandingFields(branding)];
}
function fieldText(f:OrderDocumentField):string{
 return (f.label?f.label+': ':'')+(f.format==='money'?amount(f.value,f.unknown)+(f.suffix??''):String(f.value));
}
export function finishDocument(document:Omit<OrderDocument,'text'>):OrderDocument{
 const {title,header,positions,notices,totals,kind,act}=document;
 const lines=[title,...header.map(fieldText),'',kind==='act'?'Включённые работы:':'Позиции:',
  ...positions.map(item=>item.label+' — '+formatQuantity(item.quantityMilli)+' '+item.unit+' × '+amount(item.unitPrice)+(item.gross!==undefined?' = '+amount(item.gross)+'; скидка: '+amount(item.discount??null)+(item.bonus!==undefined?'; бонусами: '+amount(item.bonus):'')+'; итого: ':' = ')+amount(item.total)),
  ...notices,'',...totals.map(fieldText)];
 for(const row of [...header,...positions,...totals])Object.freeze(row);
 if(act){Object.freeze(act.lineIds);Object.freeze(act);}
 Object.freeze(header);Object.freeze(positions);Object.freeze(notices);Object.freeze(totals);
 return Object.freeze({...document,text:lines.join('\n')});
}

/** A full position means the original requested quantity was completed,
 * not simply that the remaining quantity was cancelled. No new fulfillment
 * or payment is recorded by generating a document. */
export function orderActLines(order:Order,mode:OrderActMode){
 if(!order.confirmed||order.status==='cancelled')return [];
 return order.lines.filter(item=>item.fulfilledMilli>0&&(mode==='partial'||item.fulfilledMilli===item.quantityMilli&&item.cancelledMilli===0));
}
function buildAct(order:Order,seller:string,recipient:string,selection:OrderActSelection|undefined,branding?:DocumentBranding):OrderDocument{
 if(!selection||!['partial','full'].includes(selection.mode)||!Array.isArray(selection.lineIds)||!selection.lineIds.length)throw new Error('Выберите режим и выполненные позиции для акта.');
 const requested=new Set(selection.lineIds);
 if(requested.size!==selection.lineIds.length)throw new Error('Позиции акта не должны повторяться.');
 const items=orderActLines(order,selection.mode).filter(item=>requested.has(item.id));
 if(items.length!==requested.size)throw new Error('Выбранная позиция не подтверждена как выполненная в этом режиме.');
 const position=documentPositions(order),positions=items.map(item=>position(item,item.fulfilledMilli));
 const total=positions.some(item=>item.total===null)?null:sumIntegers(positions.map(item=>item.total!));
 const totals=[...discountFields(order,positions),money('Итого за включённые работы',total),
  field('','Подтверждённое выполнение по локальным записям на момент указанной версии заказа. Неисполненные и отменённые количества не включены. Повторный акт может содержать те же работы.'),
  field('','Внутренний расчётный документ. Это не официально утверждённая форма, не подтверждение оплаты и не требование платежа.')];
 return finishDocument({kind:'act',businessId:order.businessId,businessName:seller,orderId:order.id,revision:order.revision,title:'Акт выполненных работ',payable:null,
  ...(branding?{branding}:{}),header:[...documentHeader(order,seller,recipient,branding),field('Режим',selection.mode==='full'?'Только полностью выполненные позиции':'Фактически выполненные количества')],positions,notices:[],totals,
  act:{mode:selection.mode,lineIds:items.map(item=>item.id)}});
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
 const branding=documentBranding(order.businessId,kind,context.template);
 if(kind==='act')return buildAct(order,seller,recipient,act,branding);
 if(act!==undefined)throw new Error('Выбор работ относится только к акту.');
 const totals=orderSummary(order);
 const payable=order.confirmed&&order.status!=='cancelled'&&totals.total!==null&&totals.refundDue===0?totals.remainingDue:null;
 const heading=kind==='invoice'?(order.confirmed&&totals.total!==null?'Счёт по заказу':'Проект счёта'):kind==='proposal'?'Предложение по заказу':'Сводка заказа';
 const position=documentPositions(order),positions=order.lines.flatMap(item=>{
  const qty=item.quantityMilli-item.cancelledMilli;return qty===0?[]:[position(item,qty)];
 });
 const notices:string[]=[];
 if(!positions.length)notices.push('Нет действующих позиций.');
 if(order.lines.some(item=>item.cancelledMilli>0))notices.push('Отменённое количество не входит в стоимость.');
 const fields=[...discountFields(order,positions),money(order.confirmed?'Стоимость заказа':'Предварительная стоимость',totals.total)];
 if(order.prepayment)fields.push(money('Согласованная предоплата',order.prepayment.amount,{unknown:'Сумма уточняется',suffix:order.prepayment.dueDate?' · Срок: '+order.prepayment.dueDate:''}));
 fields.push(money(order.prepayment?'Фактически записано получено':'Предоплата / оплата, записано получено',totals.received,{suffix:order.payments.length?'':' (записей нет)'}));
 if(totals.refunded>0)fields.push(money('Возвращено по записям',totals.refunded));
 if(totals.refundDue!==null&&totals.refundDue>0)fields.push(money('К возврату по локальным записям',totals.refundDue));
 if(order.status==='cancelled')fields.push(field('','Заказ отменён — не к оплате.'));
 else if(!order.confirmed)fields.push(field('','Заказ не подтверждён; сумма к оплате не определена.'));
 else if(totals.total===null)fields.push(field('','Остаток к получению не определён до согласования цены.'));
 else if(payable===null)fields.push(field('','Не к оплате: по локальным записям есть сумма к возврату.'));
 else fields.push(money('Осталось получить по локальным записям',payable));
 fields.push(field('','Расчётный документ по локальным данным. Не кассовый чек и не подтверждение оплаты. Не инициирует банковский платёж.'));
 return finishDocument({kind,businessId:order.businessId,businessName:seller,orderId:order.id,revision:order.revision,title:heading,payable,
  ...(branding?{branding}:{}),header:[...documentHeader(order,seller,recipient,branding),field('Статус',STATUS_LABEL[order.status]),field('Срок',order.dueDate??'Не установлен')],positions,notices,totals:fields});
}

export function orderDocumentCurrent(document:OrderDocument,order:Order,context:OrderDocumentContext):boolean{
 if(context.demo||document.businessId!==context.businessId||order.businessId!==context.businessId||document.businessName!==singleLine(context.businessName)
  ||document.orderId!==order.id||document.revision!==order.revision)return false;
 // Restore may replace valid history with the same ID and numeric revision.
 // Prove the exact customer-facing document, not only its version label.
 try{const actual=buildOrderDocument(order,context,document.kind,document.act);return JSON.stringify(actual)===JSON.stringify(document);}
 catch{return false;}
}

/** A fresh readonly transaction proves both the seller and the order, plus the active UI context. */
export function orderDocumentObservationCurrent(document:OrderDocument,observed:OrderDocumentSnapshot,context:OrderDocumentContext):boolean{
 return observed.order!==null&&orderDocumentCurrent(document,observed.order,{businessId:observed.businessId,businessName:observed.businessName,demo:false,template:observed.documentTemplate})
  &&orderDocumentCurrent(document,observed.order,context);
}

/** Both tabular formats consume the same customer-facing fields, not source
 * orders or parsed text. Non-value notes keep their explanatory wording. */
export const ORDER_POSITION_HEADERS=['Позиция','Количество','Единица','Цена за единицу, ₽','Сумма, ₽'] as const;
export function orderPositionHeaders(doc:OrderDocument):readonly string[]{return doc.positions.some(p=>p.gross!==undefined)?[...ORDER_POSITION_HEADERS.slice(0,4),'До скидки, ₽','Скидка, ₽',...(doc.positions.some(p=>p.bonus!==undefined)?['Бонусами, ₽']:[]),ORDER_POSITION_HEADERS[4]]:ORDER_POSITION_HEADERS;}
export const ORDER_DOCUMENT_MAX_POSITIONS=1000;
export function orderDocumentFields(doc:OrderDocument):readonly OrderDocumentField[]{
 return [field('Документ',doc.title),...doc.header,...doc.notices.map(note=>field('',note)),...doc.totals];
}
export function orderDocumentFieldLabel(f:OrderDocumentField):string{return f.label+(f.format==='money'?', ₽':'');}
const decimal=(n:number)=>formatMoney(nonNegativeInteger(n)).replace(/[ ₽]/g,'');
const csvMoney=(n:number|null,unknown='Цена уточняется')=>n===null?safeCell(unknown):decimal(n);
/** A report-style CSV with summary and a positions section, not a directory
 * import template. No silent clipping: at most 1000 positions and 2 MiB. */
export function exportOrderDocumentCsv(doc:OrderDocument):string{
 if(doc.positions.length>ORDER_DOCUMENT_MAX_POSITIONS)throw new Error('CSV превышает предел числа строк позиций.');
 const rows=orderDocumentFields(doc).map(f=>[
  safeCell(orderDocumentFieldLabel(f)),f.format==='money'?csvMoney(f.value,f.unknown):f.format==='integer'?String(nonNegativeInteger(f.value)):safeCell(f.value,f.format==='id'),
  safeCell(f.format==='money'?(f.suffix??'').trim():'')].join(';'));
 rows.push('',orderPositionHeaders(doc).map(value=>safeCell(value)).join(';'));
 for(const item of doc.positions)rows.push([safeCell(item.label),formatQuantity(nonNegativeInteger(item.quantityMilli)),safeCell(item.unit),csvMoney(item.unitPrice),...(item.gross!==undefined?[csvMoney(item.gross),csvMoney(item.discount??null)]:[]),...(item.bonus!==undefined?[csvMoney(item.bonus)]:[]),csvMoney(item.total)].join(';'));
 const result='\ufeff'+rows.join('\r\n')+'\r\n';
 if(new TextEncoder().encode(result).byteLength>CSV_MAX_BYTES)throw new Error('CSV превышает допустимый размер 2 МиБ.');
 return result;
}

/** Print only the selected plain-text document, never the surrounding private order view. */
export function printOrderDocument(document:OrderDocument,logo:HTMLImageElement|null=null):void{
 printLocalDocument(document.title,'Печатный документ заказа','body{margin:18mm;color:#111;background:white;font:14px/1.5 system-ui,sans-serif}pre{white-space:pre-wrap;overflow-wrap:anywhere;font:inherit}'+(document.branding?.accent?'h1{color:'+document.branding.accent+'}':''),target=>{
  const text=target.createElement('pre');text.textContent=document.text;target.body.replaceChildren(text);attachPrintBranding(target,document.branding,logo);
 });
}
