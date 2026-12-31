import {assertBonusBasis,normalizeBonusAcceptance,orderNetRevenueFor,type BonusAcceptance} from './loyalty-bonus.ts';
import {normalizeDiscountAcceptance,assertDiscountBasis,orderRevenueFor,type DiscountAcceptance} from './loyalty-discount.ts';
import {normalizePaymentMetadata,type PaymentMetadata} from './payment-reference.ts';
import {normalizeOrderStage,type OrderStage} from './workspace.ts';
import { lineAmount, nonNegativeInteger, positiveInteger, sumIntegers } from './money.ts';
import type { ClientSnapshot } from './clients.ts';
import type { CatalogLineSnapshot } from './catalog.ts';
import {normalizePrepaymentRule,samePrepaymentRule,normalizePrepaymentConfirmation,quotePrepayment,prepaymentQuoteKey,type PrepaymentConfirmation,type PrepaymentAgreement} from './prepayment.ts';
import {normalizeMaterialPlan,normalizeMaterialMovement,isProductionLine,unmade,neededProduction,materialGroupClosure,type MaterialPlan,type MaterialMovement} from './order-material.ts';

/** Local records only. Receive/refund record money already moved by the owner; they never initiate a payment. */
export type Unit = 'piece'|'kg'|'g'|'liter'|'meter'|'hour'|'service';
const UNITS:readonly Unit[]=['piece','kg','g','liter','meter','hour','service'];
export type OrderLineInput = {
  readonly id:string;
  readonly label:string;
  readonly unit:Unit;
  readonly quantityMilli:number;
  readonly unitPrice:number|null;
  readonly unitCost:number|null;
  readonly catalogSnapshot?:CatalogLineSnapshot|null;
};
export type OrderLine = Omit<OrderLineInput,'catalogSnapshot'> & {readonly catalogSnapshot?:CatalogLineSnapshot;readonly fulfilledMilli:number;readonly cancelledMilli:number;readonly manufacturedMilli?:number;readonly unmadeCancelledMilli?:number};
export type OrderPriority='low'|'normal'|'high';
export type OrderStatus='draft'|'confirmed'|'in_progress'|'completed'|'cancelled'|'partially_completed';
export type PaymentEntry={readonly operationId:string;readonly kind:'received'|'refunded';readonly amount:number;readonly payment?:PaymentMetadata};
export type OrderDetails={readonly title:string;readonly dueDate:string|null;readonly notes:string;readonly clientId:string|null;readonly clientSnapshot?:ClientSnapshot|null};
type StoredDetails=Omit<OrderDetails,'clientSnapshot'>&{readonly clientSnapshot?:ClientSnapshot};
export type ArchiveObligations={readonly remainingDue:number|null;readonly refundDue:number|null};
export type OrderAction=
 | {readonly type:'confirm';readonly materialPlan?:MaterialPlan;readonly prepayment?:PrepaymentConfirmation;readonly discount?:DiscountAcceptance;readonly bonus?:BonusAcceptance}
 | {readonly type:'receive'|'refund';readonly amount:number;readonly payment?:PaymentMetadata}
 | {readonly type:'fulfill_line'|'cancel_line'|'manufacture_line';readonly lineId:string;readonly quantityMilli:number;readonly material?:MaterialMovement}
 | {readonly type:'cancel_all';readonly material?:MaterialMovement}
 | {readonly type:'set_price';readonly lineId:string;readonly unitPrice:number|null}
 | {readonly type:'set_archived';readonly archived:boolean;readonly acknowledgedObligations?:ArchiveObligations}
 | {readonly type:'set_work_stage';readonly stage:OrderStage|null}
 | {readonly type:'set_priority';readonly priority:OrderPriority}
 | ({readonly type:'set_details'} & OrderDetails)
 | ({readonly type:'replace_draft';readonly lines:readonly OrderLineInput[]} & OrderDetails);
export type OrderCommand={readonly businessId:string;readonly orderId:string;readonly opId:string;readonly expectedRevision:number;readonly action:OrderAction};
export type OperationEntry={readonly id:string;readonly fingerprint:string;readonly revision:number};
export type Order = {
 readonly businessId:string;readonly id:string;readonly clientId:string|null;readonly clientSnapshot?:ClientSnapshot;readonly title:string;readonly dueDate:string|null;readonly notes:string;readonly createdAt:string|null;readonly lines:readonly OrderLine[];
 readonly priority?:Exclude<OrderPriority,'normal'>;readonly workStage?:OrderStage;readonly prepayment?:PrepaymentAgreement;readonly discount?:DiscountAcceptance;readonly bonus?:BonusAcceptance;readonly archived?:true;readonly materialPlan?:MaterialPlan;readonly materialClosed?:readonly {readonly catalogId:string;readonly quantityMilli:number}[];readonly status:OrderStatus;readonly confirmed:boolean;readonly revision:number;readonly payments:readonly PaymentEntry[];readonly operations:readonly OperationEntry[];
};
export type OrderSummary={
 readonly total:number|null;readonly received:number;readonly refunded:number;readonly netReceived:number;
 readonly remainingDue:number|null;readonly refundDue:number|null;
 readonly bonusDiscount?:number|null;readonly recognizedBonusDiscount?:number|null;
 readonly grossTotal?:number|null;readonly totalDiscount?:number|null;readonly grossRecognized?:number|null;readonly recognizedDiscount?:number|null;
 readonly recognizedRevenue:number|null;readonly recognizedCost:number|null;readonly recognizedProfit:number|null;
};
function checkedId(value:string,label:string):string {
 if(typeof value!=='string'||!/^([a-zA-Z0-9_-]{1,128})$/.test(value))throw new Error('Некорректный идентификатор: '+label);
 return value;
}
function checkedLabel(value:string):string {
 if(typeof value!=='string'||!value.trim()||value.trim().length>200)throw new Error('Укажите название позиции.');
 return value.trim();
}
function optionalMoney(value:number|null,label:string):number|null {
 return value===null?null:nonNegativeInteger(value,label);
}
function exactObject(value:unknown,keys:readonly string[]):value is Record<string,unknown>{
 return typeof value==='object'&&value!==null&&!Array.isArray(value)&&Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key));
}
function checkedClientSnapshot(value:unknown,clientId:string|null,businessId?:string):ClientSnapshot|null|undefined{
 if(value===undefined)return undefined;
 if(value===null){if(clientId!==null)throw new Error('Для отвязки клиента очистите идентификатор.');return null;}
 if(!exactObject(value,['businessId','clientId','clientRevision','name',...(typeof value==='object'&&value!==null&&Object.hasOwn(value,'prepaymentRule')?['prepaymentRule']:[])])||typeof value.businessId!=='string'||typeof value.clientId!=='string'||typeof value.clientRevision!=='number'||typeof value.name!=='string'||!value.name.trim()||value.name.trim()!==value.name)throw new Error('Некорректный снимок клиента.');
 const sourceBusiness=checkedId(value.businessId,'бизнес'),id=checkedId(value.clientId,'клиент');
 if(businessId!==undefined&&sourceBusiness!==businessId)throw new Error('Снимок клиента относится к другому бизнесу.');
 if(id!==clientId)throw new Error('Снимок относится к другому клиенту.');
 return {businessId:sourceBusiness,clientId:id,clientRevision:nonNegativeInteger(value.clientRevision,'Версия клиента'),name:value.name,...(Object.hasOwn(value,'prepaymentRule')?{prepaymentRule:normalizePrepaymentRule(value.prepaymentRule)}:{})};
}
function checkedCatalogSnapshot(value:unknown,unit:Unit,businessId?:string):CatalogLineSnapshot|undefined{
 if(value===undefined||value===null)return undefined;
 if(!exactObject(value,['businessId','catalogId','catalogVersion','name','unit','unitPrice','unitCost',...(typeof value==='object'&&value!==null&&Object.hasOwn(value,'prepaymentRule')?['prepaymentRule']:[])])||typeof value.businessId!=='string'||typeof value.catalogId!=='string'||typeof value.catalogVersion!=='number'||typeof value.name!=='string'||value.unit!==unit)throw new Error('Некорректный снимок позиции каталога или единица измерения.');
 const sourceBusiness=checkedId(value.businessId,'бизнес'),catalogId=checkedId(value.catalogId,'каталог'),name=checkedLabel(value.name);
 if(businessId!==undefined&&sourceBusiness!==businessId)throw new Error('Позиция каталога относится к другому бизнесу.');
 if(name!==value.name)throw new Error('Некорректное название снимка каталога.');
 return {businessId:sourceBusiness,catalogId,catalogVersion:nonNegativeInteger(value.catalogVersion,'Версия позиции'),name,unit,unitPrice:optionalMoney(value.unitPrice as number|null,'Цена каталога'),unitCost:optionalMoney(value.unitCost as number|null,'Себестоимость каталога'),...(Object.hasOwn(value,'prepaymentRule')?{prepaymentRule:normalizePrepaymentRule(value.prepaymentRule)}:{})};
}
function quantity(value:number,unit:Unit,allowZero=false):number {
 (allowZero?nonNegativeInteger:positiveInteger)(value,'Количество');
 if((unit==='piece'||unit==='service')&&value%1000!==0)throw new Error('Для штучной позиции нужно целое количество.');
 return value;
}
function makeLine(input:OrderLineInput,businessId?:string):OrderLine {
 if(!UNITS.includes(input.unit))throw new Error('Неизвестная единица измерения.');
 const unitPrice=optionalMoney(input.unitPrice,'Цена'),unitCost=optionalMoney(input.unitCost,'Себестоимость');
 const qty=quantity(input.quantityMilli,input.unit);
 if(unitPrice!==null)lineAmount(unitPrice,qty);
 if(unitCost!==null)lineAmount(unitCost,qty);
 const snapshot=checkedCatalogSnapshot(input.catalogSnapshot,input.unit,businessId);
 return {id:checkedId(input.id,'позиция'),label:checkedLabel(input.label),unit:input.unit,quantityMilli:qty,unitPrice,unitCost,fulfilledMilli:0,cancelledMilli:0,...(snapshot?{catalogSnapshot:snapshot}:{})};
}
function makeLines(inputs:readonly OrderLineInput[],businessId?:string):OrderLine[]{
 if(!Array.isArray(inputs)||inputs.length<1||inputs.length>1000)throw new Error('Добавьте от одной до 1000 позиций.');
 const lines=inputs.map(input=>makeLine(input,businessId));
 if(new Set(lines.map(l=>l.id)).size!==lines.length)throw new Error('Повторяющийся идентификатор позиции.');
 return lines;
}
export function normalizedLineInput(l:OrderLine):OrderLineInput {
 return {id:l.id,label:l.label,unit:l.unit,quantityMilli:l.quantityMilli,unitPrice:l.unitPrice,unitCost:l.unitCost,...(l.catalogSnapshot?{catalogSnapshot:{...l.catalogSnapshot}}:{})};
}
function normalizedDraftLines(inputs:readonly OrderLineInput[]):OrderLineInput[]{
 return makeLines(inputs).map((line,i)=>({...normalizedLineInput(line),...(inputs[i].catalogSnapshot===null?{catalogSnapshot:null}:{})}));
}
function dateOnly(value:string|null):string|null{
 if(value===null)return null;
 if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))throw new Error('Некорректная дата срока.');
 const parsed=new Date(value+'T00:00:00.000Z');
 if(!Number.isFinite(parsed.getTime())||parsed.toISOString().slice(0,10)!==value)throw new Error('Некорректная дата срока.');
 return value;
}
function timestamp(value:string|null):string|null{
 if(value===null)return null;
 if(typeof value!=='string')throw new Error('Некорректная дата создания.');
 const parsed=new Date(value);
 if(!Number.isFinite(parsed.getTime())||parsed.toISOString()!==value)throw new Error('Некорректная дата создания.');
 return value;
}
function details(d:OrderDetails,businessId?:string):OrderDetails{
 if(typeof d.notes!=='string'||d.notes.length>2000)throw new Error('Комментарий не должен быть длиннее 2000 символов.');
 const clientId=d.clientId===null?null:checkedId(d.clientId,'клиент');
 const snapshot=checkedClientSnapshot(d.clientSnapshot,clientId,businessId);
 return {title:checkedLabel(d.title),dueDate:dateOnly(d.dueDate),notes:d.notes,clientId,...(snapshot!==undefined?{clientSnapshot:snapshot}:{})};
}
function resolveDetails(order:Order,action:OrderDetails):StoredDetails{
 const {clientSnapshot:chosen,...base}=details(action,order.businessId),previous=order.clientSnapshot;
 if(chosen===undefined){
  if(previous&&base.clientId!==previous.clientId)throw new Error('Явно выберите нового клиента или отвяжите прежнего.');
  return {...base,...(previous?{clientSnapshot:{...previous}}:{})};
 }
 if(chosen===null)return base;
 if(previous&&previous.clientId===chosen.clientId&&previous.clientRevision===chosen.clientRevision&&(previous.name!==chosen.name||!samePrepaymentRule(previous.prepaymentRule,chosen.prepaymentRule)))throw new Error('Снимок той же версии клиента не совпадает.');
 return {...base,clientSnapshot:chosen};
}
export type OrderInput={readonly businessId:string;readonly id:string;readonly clientId?:string|null;readonly clientSnapshot?:ClientSnapshot|null;readonly title?:string;readonly dueDate?:string|null;readonly notes?:string;readonly createdAt?:string|null;readonly workStage?:OrderStage|null;readonly lines:readonly OrderLineInput[]};
export function createOrder(input:OrderInput):Order {
 const businessId=checkedId(input.businessId,'бизнес'),id=checkedId(input.id,'заказ');
 const lines=makeLines(input.lines,businessId);
 const {clientSnapshot,...d}=details({title:input.title??lines[0].label,dueDate:input.dueDate??null,notes:input.notes??'',clientId:input.clientId??null,...(input.clientSnapshot!==undefined?{clientSnapshot:input.clientSnapshot}:{})},businessId);
 const result:Order={businessId,id,...d,...(clientSnapshot?{clientSnapshot}:{}),...(input.workStage==null?{}:{workStage:normalizeOrderStage(input.workStage)}),createdAt:timestamp(input.createdAt??null),lines,status:'draft',confirmed:false,revision:0,payments:[],operations:[]};
 orderSummary(result); // Reject overflowing totals before recording any state.
 return result;
}
const activeQuantity=(l:OrderLine)=>l.quantityMilli-l.cancelledMilli;
const outstanding=(l:OrderLine)=>activeQuantity(l)-l.fulfilledMilli;
function totalFor(lines:readonly OrderLine[],quantityFor:(l:OrderLine)=>number,amountFor:(l:OrderLine,qty:number)=>number|null):number|null{
 const amounts:number[]=[];
 let incomplete=false;
 for(const line of lines){
  const qty=quantityFor(line);
  if(qty===0)continue;
  const amount=amountFor(line,qty);
  if(amount===null){incomplete=true;continue;}
  amounts.push(amount);
 }
 const known=sumIntegers(amounts);
 return incomplete?null:known;
}
export function orderSummary(order:Order):OrderSummary{
 const ordinaryRevenue=orderRevenueFor(order),revenue=orderNetRevenueFor(order),total=totalFor(order.lines,activeQuantity,revenue);
 const received=sumIntegers(order.payments.filter(p=>p.kind==='received').map(p=>p.amount));
 const refunded=sumIntegers(order.payments.filter(p=>p.kind==='refunded').map(p=>p.amount));
 const netReceived=received-refunded;
 if(netReceived<0)throw new Error('Возвращено больше, чем получено.');
 const recognizedRevenue=totalFor(order.lines,l=>l.fulfilledMilli,revenue);
 const recognizedCost=totalFor(order.lines,l=>l.fulfilledMilli,(l,qty)=>l.unitCost===null?null:lineAmount(l.unitCost,qty));
 const gross=(l:OrderLine,q:number)=>l.unitPrice===null?null:lineAmount(l.unitPrice,q),ordinaryTotal=order.bonus?totalFor(order.lines,activeQuantity,ordinaryRevenue):total,ordinaryRecognized=order.bonus?totalFor(order.lines,l=>l.fulfilledMilli,ordinaryRevenue):recognizedRevenue;const grossTotal=order.discount||order.bonus?totalFor(order.lines,activeQuantity,gross):null,grossRecognized=order.discount||order.bonus?totalFor(order.lines,l=>l.fulfilledMilli,gross):null;
 return {total,...(order.discount||order.bonus?{grossTotal,totalDiscount:grossTotal===null||ordinaryTotal===null?null:grossTotal-ordinaryTotal,grossRecognized,recognizedDiscount:grossRecognized===null||ordinaryRecognized===null?null:grossRecognized-ordinaryRecognized}:{}),...(order.bonus?{bonusDiscount:ordinaryTotal===null||total===null?null:ordinaryTotal-total,recognizedBonusDiscount:ordinaryRecognized===null||recognizedRevenue===null?null:ordinaryRecognized-recognizedRevenue}:{}),received,refunded,netReceived,remainingDue:total===null?null:Math.max(total-netReceived,0),refundDue:total===null?null:Math.max(netReceived-total,0),recognizedRevenue,recognizedCost,recognizedProfit:recognizedRevenue===null||recognizedCost===null?null:recognizedRevenue-recognizedCost};
}
function statusFor(lines:readonly OrderLine[],confirmed:boolean):OrderStatus{
 if(!confirmed)return 'draft';
 const finished=lines.every(l=>outstanding(l)===0);
 const delivered=lines.some(l=>l.fulfilledMilli>0),cancelled=lines.some(l=>l.cancelledMilli>0);
 if(finished)return !delivered?'cancelled':cancelled?'partially_completed':'completed';
 return delivered||cancelled?'in_progress':'confirmed';
}
/** Archiving is only a reversible visibility choice for closed orders. */
export function canArchiveOrder(order:Order):boolean{
 return !order.archived&&['completed','cancelled','partially_completed'].includes(order.status);
}
export function archiveObligations(order:Order):ArchiveObligations|null{
 const {remainingDue,refundDue}=orderSummary(order);
 return remainingDue===0&&refundDue===0?null:{remainingDue,refundDue};
}
export function normalizeOrderAction(action:OrderAction):OrderAction{
 if(action.type!=='receive'&&action.type!=='refund'&&Object.hasOwn(action,'payment'))throw new Error('Реквизиты допустимы только для фактической оплаты или возврата.');
 if(action.type!=='confirm'&&(Object.hasOwn(action,'discount')||Object.hasOwn(action,'bonus')))throw Error('Скидка фиксируется только при подтверждении заказа.');
 switch(action.type){
  case 'confirm':return {type:action.type,...(action.materialPlan!==undefined?{materialPlan:normalizeMaterialPlan(action.materialPlan)}:{}),...(action.prepayment!==undefined?{prepayment:normalizePrepaymentConfirmation(action.prepayment)}:{}),...(Object.hasOwn(action,'discount')?{discount:normalizeDiscountAcceptance(action.discount)}:{}),...(Object.hasOwn(action,'bonus')?{bonus:normalizeBonusAcceptance(action.bonus)}:{})};
  case 'cancel_all':return {type:action.type,...(action.material!==undefined?{material:normalizeMaterialMovement(action.material)}:{})};
  case 'receive':case 'refund':return {type:action.type,amount:positiveInteger(action.amount,'Сумма'),...(Object.hasOwn(action,'payment')?{payment:normalizePaymentMetadata(action.payment)}:{})};
  case 'fulfill_line':case 'cancel_line':case 'manufacture_line':return {type:action.type,lineId:checkedId(action.lineId,'позиция'),quantityMilli:positiveInteger(action.quantityMilli,'Количество'),...(action.material!==undefined?{material:normalizeMaterialMovement(action.material)}:{})};
  case 'set_price':return {type:action.type,lineId:checkedId(action.lineId,'позиция'),unitPrice:optionalMoney(action.unitPrice,'Цена')};
  case 'set_archived':{
   if(typeof action.archived!=='boolean')throw new Error('Некорректная отметка архива.');
   const ack=action.acknowledgedObligations;
   if(ack!==undefined&&(!action.archived||!exactObject(ack,['remainingDue','refundDue'])))throw new Error('Некорректное подтверждение задолженности и возврата.');
   return {type:action.type,archived:action.archived,...(ack===undefined?{}:{acknowledgedObligations:{remainingDue:optionalMoney(ack.remainingDue,'Задолженность'),refundDue:optionalMoney(ack.refundDue,'Возврат')}})};
  }
  case 'set_work_stage':return {type:action.type,stage:action.stage===null?null:normalizeOrderStage(action.stage)};
  case 'set_priority':if(!['low','normal','high'].includes(action.priority))throw Error('Некорректный приоритет заказа.');return {type:action.type,priority:action.priority};
  case 'set_details':return {type:action.type,...details(action)};
  case 'replace_draft':return {type:action.type,...details(action),lines:normalizedDraftLines(action.lines)};
  default:throw new Error('Неизвестная операция.');
 }
}
export function orderActionFingerprint(action:OrderAction):string{return fingerprintNormalized(normalizeOrderAction(action));}
function fingerprintNormalized(normalized:OrderAction):string{
 switch(normalized.type){
  case 'confirm':return JSON.stringify([normalized.type,...(normalized.materialPlan===undefined?[]:[normalized.materialPlan]),...(normalized.prepayment===undefined?[]:[['prepayment_v1',normalized.prepayment]]),...(normalized.discount===undefined?[]:[['discount_v1',normalized.discount]]),...(normalized.bonus===undefined?[]:[['bonus_v1',normalized.bonus]])]);
  case 'cancel_all':return JSON.stringify(normalized.material===undefined?[normalized.type]:[normalized.type,normalized.material]);
  case 'receive':case 'refund':return JSON.stringify([normalized.type,normalized.amount,...(normalized.payment?[['payment_v1',normalized.payment]]:[])]);
  case 'fulfill_line':case 'cancel_line':case 'manufacture_line':return JSON.stringify(normalized.material===undefined?[normalized.type,normalized.lineId,normalized.quantityMilli]:[normalized.type,normalized.lineId,normalized.quantityMilli,normalized.material]);
  case 'set_price':return JSON.stringify([normalized.type,normalized.lineId,normalized.unitPrice]);
  case 'set_archived':return JSON.stringify(normalized.acknowledgedObligations===undefined?[normalized.type,normalized.archived]:[normalized.type,normalized.archived,normalized.acknowledgedObligations]);
  case 'set_work_stage':return JSON.stringify([normalized.type,normalized.stage]);
  case 'set_priority':return JSON.stringify([normalized.type,normalized.priority]);
  case 'set_details':{
   const legacy=[normalized.type,normalized.title,normalized.dueDate,normalized.notes,normalized.clientId];
   return JSON.stringify(normalized.clientSnapshot===undefined?legacy:[...legacy,normalized.clientSnapshot]);
  }
  case 'replace_draft':{
   const legacy=[normalized.type,normalized.title,normalized.dueDate,normalized.notes,normalized.clientId,normalized.lines];
   return JSON.stringify(normalized.clientSnapshot===undefined?legacy:[...legacy,normalized.clientSnapshot]);
  }
 }
}
function changeLine(lines:readonly OrderLine[],lineId:string,change:(line:OrderLine)=>OrderLine):readonly OrderLine[]{
 const i=lines.findIndex(l=>l.id===lineId);
 if(i===-1)throw new Error('Позиция не найдена.');
 return lines.map((l,index)=>index===i?change(l):l);
}
function replaceDraftLines(order:Order,inputs:readonly OrderLineInput[]):OrderLine[]{
 const previous=new Map(order.lines.map(line=>[line.id,line.catalogSnapshot]));
 return makeLines(inputs.map(input=>{
  const old=previous.get(input.id),chosen=input.catalogSnapshot;
  if(old&&chosen===undefined)return {...input,catalogSnapshot:old};
  if(old&&chosen&&old.catalogId===chosen.catalogId&&old.catalogVersion===chosen.catalogVersion&&
     (old.businessId!==chosen.businessId||old.name!==chosen.name||old.unit!==chosen.unit||old.unitPrice!==chosen.unitPrice||old.unitCost!==chosen.unitCost||!samePrepaymentRule(old.prepaymentRule,chosen.prepaymentRule)))throw new Error('Снимок той же версии позиции каталога не совпадает.');
  return input;
 }),order.businessId);
}
export function applyOrderCommand(order:Order,command:OrderCommand):Order{
 if(command.businessId!==order.businessId||command.orderId!==order.id)throw new Error('Операция относится к другому бизнесу или заказу.');
 const opId=checkedId(command.opId,'операция');
 const action=normalizeOrderAction(command.action),key=fingerprintNormalized(action);
 const previous=order.operations.find(o=>o.id===opId);
 if(previous){
  if(previous.fingerprint!==key||((action.type==='set_priority'||(action.type==='receive'||action.type==='refund')&&action.payment)&&previous.revision!==command.expectedRevision+1))throw new Error('Идентификатор операции уже занят другими данными.');
  return order;
 }
 if(command.expectedRevision!==order.revision)throw new Error('Версия заказа изменилась. Проверьте текущие данные.');
 const revision=positiveInteger(order.revision+1,'Версия');
 let materialPlan=order.materialPlan,prepayment=order.prepayment,discount=order.discount,bonus=order.bonus;
 let confirmed=order.confirmed,lines=order.lines,payments=order.payments,archived=order.archived===true,workStage=order.workStage,priority=order.priority;
 let currentDetails:StoredDetails={title:order.title,dueDate:order.dueDate,notes:order.notes,clientId:order.clientId,...(order.clientSnapshot?{clientSnapshot:order.clientSnapshot}:{})};
 switch(action.type){
  case 'confirm':
   if(confirmed)throw new Error('Заказ уже подтверждён.');
   {
    if(action.discount){assertDiscountBasis(action.discount.quote,order);discount=action.discount;}const priced=discount?{...order,discount}:order;if(action.bonus){assertBonusBasis(action.bonus.quote,priced,action.bonus.quote.rule,action.bonus.quote.asOfDay);bonus=action.bonus;}const quote=quotePrepayment(bonus?{...priced,bonus}:priced),terms=action.prepayment;
    if(terms?.kind==='quick_sale'){
     if(!quote||quote.total===null||order.revision!==0||order.clientId!==null||order.workStage||action.materialPlan)throw new Error('Некорректная отметка быстрой продажи.');
    }else if(quote){
     if(!terms||terms.amount!==quote.amount||terms.quoteKey!==prepaymentQuoteKey(quote))throw new Error('Подтвердите актуальное условие предоплаты.');
     prepayment={...quote,dueDate:terms.dueDate};
    }else if(terms)throw new Error('Условие предоплаты не задано.');
   }
   if(action.materialPlan!==undefined){
    materialPlan=action.materialPlan;
    if(materialPlan.lineIds.some(id=>!lines.some(l=>l.id===id)))throw new Error('Позиция изготовления не найдена.');
    lines=lines.map(l=>materialPlan!.lineIds.includes(l.id)?{...l,manufacturedMilli:0,unmadeCancelledMilli:0}:l);
   }
   confirmed=true;break;
  case 'receive':case 'refund':{
   if(!confirmed)throw new Error('Сначала подтвердите заказ.');
   const s=orderSummary(order);
   if(s.total===null)throw new Error('Цена заказа ещё не согласована.');
   const amount=positiveInteger(action.amount,'Сумма');
   const limit=action.type==='receive'?s.remainingDue!:s.refundDue!;
   if(amount>limit)throw new Error('Сумма превышает задолженность или обязательство возврата.');
   payments=[...payments,{operationId:opId,kind:action.type==='receive'?'received':'refunded',amount,...(action.payment?{payment:action.payment}:{})}];
   break;
  }
  case 'fulfill_line':case 'cancel_line':case 'manufacture_line':
   if(!confirmed)throw new Error('Сначала подтвердите заказ.');
   if((materialPlan!==undefined)!==(action.material!==undefined))throw new Error('Подтвердите операцию с материалами.');
   lines=changeLine(lines,action.lineId,l=>{
    const amount=quantity(action.quantityMilli,l.unit);
    if(action.type==='manufacture_line'){
     if(!isProductionLine(l)||amount>unmade(l))throw new Error('Количество превышает неизготовленную часть заказа.');
     return {...l,manufacturedMilli:l.manufacturedMilli!+amount};
    }
    if(amount>outstanding(l))throw new Error('Количество превышает оставшуюся часть заказа.');
    if(action.type==='fulfill_line')return {...l,fulfilledMilli:l.fulfilledMilli+amount,...(isProductionLine(l)?{manufacturedMilli:l.manufacturedMilli!+neededProduction(l,amount)}:{})};
    return {...l,cancelledMilli:l.cancelledMilli+amount,...(isProductionLine(l)?{unmadeCancelledMilli:l.unmadeCancelledMilli!+Math.min(unmade(l),amount)}:{})};
   });
   break;
  case 'cancel_all':
   if(!confirmed)throw new Error('Сначала подтвердите заказ.');
   if(lines.every(l=>outstanding(l)===0))throw new Error('В заказе нет невыполненных позиций.');
   if((materialPlan!==undefined)!==(action.material!==undefined))throw new Error('Подтвердите отмену материалов.');
   lines=lines.map(l=>({...l,cancelledMilli:l.cancelledMilli+outstanding(l),...(isProductionLine(l)?{unmadeCancelledMilli:l.unmadeCancelledMilli!+unmade(l)}:{})}));
   break;
  case 'set_archived':
   if(archived===action.archived)throw new Error(archived?'Заказ уже в архиве.':'Заказ уже в обычном списке.');
   if(action.archived){
    if(!canArchiveOrder(order))throw new Error('В архив можно переместить только закрытый заказ.');
    const current=archiveObligations(order),ack=action.acknowledgedObligations;
    if(current===null?ack!==undefined:!ack||ack.remainingDue!==current.remainingDue||ack.refundDue!==current.refundDue)throw new Error('Подтвердите актуальную задолженность или ожидаемый возврат перед архивированием.');
   }
   archived=action.archived;break;
  case 'set_work_stage':
   if(!['draft','confirmed','in_progress'].includes(order.status)||order.archived)throw new Error('Этап закрытого заказа не меняется.');
   if(action.stage===null?!workStage:workStage?.id===action.stage.id&&workStage.name===action.stage.name)throw new Error('Этап заказа уже выбран.');
   workStage=action.stage??undefined;break;
  case 'set_priority':
   if(!['draft','confirmed','in_progress'].includes(order.status)||order.archived)throw Error('Приоритет закрытого заказа не меняется.');
   if(action.priority===(priority??'normal'))throw Error('Приоритет уже выбран.');
   priority=action.priority==='normal'?undefined:action.priority;break;
  case 'set_details':currentDetails=resolveDetails(order,action);if(bonus&&currentDetails.clientId!==bonus.quote.basis.clientId||discount?.quote.applied.some(r=>r.rule.kind==='personal')&&currentDetails.clientId!==discount.quote.basis.clientId)throw Error('Персональная скидка подтверждена для другого клиента. Нужна отдельная корректировка.');break;
  case 'replace_draft':
   if(confirmed)throw new Error('Подтверждённый заказ нельзя заменить как черновик.');
   currentDetails=resolveDetails(order,action);
   lines=replaceDraftLines(order,action.lines);
   break;
  case 'set_price':
   lines=changeLine(lines,action.lineId,l=>{
    if((discount||bonus)&&l.unitPrice!==null)throw Error('Подтверждённая цена со скидкой сохраняется. Нужна отдельная корректировка.');
    if(l.fulfilledMilli>0&&l.unitPrice!==null)throw new Error('Выполненная позиция сохраняет историческую цену. Нужна отдельная корректировка.');
    if(activeQuantity(l)===0)throw new Error('Позиция отменена.');
    const unitPrice=optionalMoney(action.unitPrice,'Цена');
    if(unitPrice===null&&orderSummary(order).netReceived>0)throw new Error('Нельзя снять согласованную цену после оплаты.');
    return {...l,unitPrice};
   });
   break;
 }
 const status=statusFor(lines,confirmed);
 const {clientSnapshot:_oldClientSnapshot,archived:_oldArchived,workStage:_oldStage,priority:_oldPriority,...withoutClientSnapshot}=order;
 let next:Order={...withoutClientSnapshot,...currentDetails,confirmed,lines,payments,status,revision,...(workStage?{workStage}:{}),...(priority?{priority}:{}),...(archived?{archived:true as const}:{}),...(materialPlan!==undefined?{materialPlan}:{}),...(prepayment!==undefined?{prepayment}:{}),...(discount!==undefined?{discount}:{}),...(bonus!==undefined?{bonus}:{}),operations:[...order.operations,{id:opId,fingerprint:key,revision}]};
 if(materialPlan&&action.type==='confirm')next={...next,materialClosed:materialPlan.groups.map(g=>({catalogId:g.catalogId,quantityMilli:0}))};
 else if(materialPlan&&'material'in action&&action.material){
  const actual=new Map(action.material.actual.map(row=>[row.catalogId,row.quantityMilli]));
  next={...next,materialClosed:materialPlan.groups.map(g=>({catalogId:g.catalogId,quantityMilli:(order.materialClosed?.find(p=>p.catalogId===g.catalogId)?.quantityMilli??0)+materialGroupClosure(g,order,next,actual.get(g.catalogId)??0)}))};
 }
 orderSummary(next);
 return next;
}
export function businessSummary(orders:readonly Order[]):{received:number;refunded:number;remainingDue:number|null;refundDue:number|null;knownRemainingDue:number;knownRefundDue:number;unknownPriceOrders:number}{
 if(new Set(orders.map(o=>o.businessId)).size>1)throw new Error('Нельзя объединять разные бизнесы.');
 if(new Set(orders.map(o=>o.id)).size!==orders.length)throw new Error('Заказ повторяется.');
 const summaries=orders.filter(o=>o.confirmed).map(orderSummary);
 const unknownPriceOrders=summaries.filter(s=>s.total===null).length;
 const knownRemainingDue=sumIntegers(summaries.map(s=>s.remainingDue??0)),knownRefundDue=sumIntegers(summaries.map(s=>s.refundDue??0));
 return {
  received:sumIntegers(summaries.map(s=>s.received)),refunded:sumIntegers(summaries.map(s=>s.refunded)),
  remainingDue:unknownPriceOrders?null:knownRemainingDue,refundDue:unknownPriceOrders?null:knownRefundDue,knownRemainingDue,knownRefundDue,unknownPriceOrders,
 };
}
