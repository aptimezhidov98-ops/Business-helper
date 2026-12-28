import { createOrder,orderSummary,businessSummary,type Order,type OrderAction,type OrderCommand,type OrderInput,type OrderStatus,type Unit } from '../../../packages/domain/src/orders.ts';
import { parseMoney,parseQuantity,formatMoney } from '../../../packages/domain/src/money.ts';

export const ORDER_STATUSES:readonly {id:OrderStatus;label:string}[]=[
 {id:'draft',label:'Черновики'},{id:'confirmed',label:'Подтверждённые'},{id:'in_progress',label:'В работе'},
 {id:'completed',label:'Выполненные'},{id:'partially_completed',label:'Выполнены частично'},{id:'cancelled',label:'Отменённые'},
];
export const STATUS_LABEL:Record<OrderStatus,string>={
 draft:'Черновик',confirmed:'Подтверждён',in_progress:'В работе',completed:'Выполнен',partially_completed:'Выполнен частично',cancelled:'Отменён',
};
export const UNITS:Record<Unit,string>={piece:'шт.',kg:'кг',g:'г',liter:'л',meter:'м',hour:'ч',service:'услуга'};
export type LineForm={id:string;label:string;unit:Unit;quantity:string;price:string;cost:string};
export type OrderForm={
 id:string;opId:string;createdAt:string|null;title:string;dueDate:string;notes:string;clientId:string|null;lines:LineForm[];
};
export function makeLineForm(id:string=crypto.randomUUID()):LineForm{return {id,label:'',unit:'piece',quantity:'1',price:'',cost:''};}
export function makeOrderForm(id:string=crypto.randomUUID(),opId:string=crypto.randomUUID(),createdAt:string|null=new Date().toISOString()):OrderForm{
 return {id,opId,createdAt,title:'',dueDate:'',notes:'',clientId:null,lines:[makeLineForm()]};
}
export function formatQuantity(value:number):string{
 const whole=Math.floor(value/1000),part=String(value%1000).padStart(3,'0').replace(/0+$/,'');
 return String(whole)+(part?','+part:'');
}
function moneyField(value:number|null):string{
 if(value===null)return '';
 return (Math.floor(value/100))+','+String(value%100).padStart(2,'0');
}
export function formFromOrder(order:Order,opId:string=crypto.randomUUID()):OrderForm{
 return {id:order.id,opId,createdAt:order.createdAt,title:order.title,dueDate:order.dueDate??'',notes:order.notes,clientId:order.clientId,
 lines:order.lines.map(l=>({id:l.id,label:l.label,unit:l.unit,quantity:formatQuantity(l.quantityMilli),price:moneyField(l.unitPrice),cost:moneyField(l.unitCost)}))};
}
export function toOrderInput(form:OrderForm,businessId:string):OrderInput{
 const input:OrderInput={businessId,id:form.id,clientId:form.clientId,title:form.title.trim()||undefined,
  dueDate:form.dueDate||null,notes:form.notes,createdAt:form.createdAt,lines:form.lines.map(l=>({id:l.id,label:l.label,unit:l.unit,
   quantityMilli:parseQuantity(l.quantity),unitPrice:l.price.trim()?parseMoney(l.price):null,unitCost:l.cost.trim()?parseMoney(l.cost):null}))};
 createOrder(input);
 return input;
}
export function createOrderPreview(form:OrderForm,businessId:string){
 try{return orderSummary(createOrder(toOrderInput(form,businessId)));}catch{return null;}
}
export function displayAmount(value:number|null):string{return value===null?'Цена уточняется':formatMoney(value);}
export type OrderFilter='all'|OrderStatus;
export function filterOrders(orders:readonly Order[],filter:OrderFilter,search:string):Order[]{
 const term=search.trim().toLocaleLowerCase('ru-RU');
 return orders.filter(o=>(filter==='all'||o.status===filter)&&(!term||[o.title,o.notes,o.id,...o.lines.map(l=>l.label)].some(v=>v.toLocaleLowerCase('ru-RU').includes(term))))
  .sort((a,b)=>(b.createdAt??'').localeCompare(a.createdAt??'')||a.id.localeCompare(b.id));
}
export function orderBoard(orders:readonly Order[],filter:OrderFilter,search:string){
 const visible=filterOrders(orders,filter,search);
 return ORDER_STATUSES.filter(s=>filter==='all'||s.id===filter).map(s=>({...s,orders:visible.filter(o=>o.status===s.id)}));
}
export function orderDashboard(orders:readonly Order[],today:string){
 const open=orders.filter(o=>o.status==='confirmed'||o.status==='in_progress');
 return {openCount:open.length,draftCount:orders.filter(o=>o.status==='draft').length,
 todayCount:open.filter(o=>o.dueDate===today).length,
 overdueCount:open.filter(o=>o.dueDate!==null&&o.dueDate<today).length,
 next:open.filter(o=>o.dueDate!==null).sort((a,b)=>a.dueDate!.localeCompare(b.dueDate!))[0]??null,
 finance:businessSummary(orders)};
}

export type OrderIntent={readonly businessId:string;readonly orderId:string;readonly expectedRevision:number;readonly opId:string};
export function captureOrderIntent(order:Order,opId:string=crypto.randomUUID()):OrderIntent{
 return {businessId:order.businessId,orderId:order.id,expectedRevision:order.revision,opId};
}
export function commandFromIntent(intent:OrderIntent,order:Order,action:OrderAction):OrderCommand{
 if(intent.businessId!==order.businessId||intent.orderId!==order.id||intent.expectedRevision!==order.revision)throw new Error('Заказ изменился в другом окне. Проверьте текущие данные и откройте действие заново.');
 return {...intent,action};
}
export type OrderEditConflict={readonly original:OrderForm;readonly current:OrderForm;readonly proposed:OrderForm;readonly actual:Order};
export function makeEditConflict(previous:Order,actual:Order,proposed:OrderForm):OrderEditConflict{
 if(previous.id!==actual.id||previous.businessId!==actual.businessId||proposed.id!==actual.id)throw new Error('Нельзя сравнить разные заказы.');
 return {original:formFromOrder(previous,proposed.opId),current:formFromOrder(actual,proposed.opId),proposed,actual};
}
export function resolveOrderEdit(conflict:OrderEditConflict,choice:'current'|'proposed',opId:string=crypto.randomUUID()){
 const actual=conflict.actual,base=formFromOrder(actual,opId);
 if(choice==='current')return {form:base,existing:actual,detailsOnly:actual.confirmed};
 const proposed=conflict.proposed;
 return {form:{...base,title:proposed.title,dueDate:proposed.dueDate,notes:proposed.notes,clientId:proposed.clientId,
   lines:actual.confirmed?base.lines:proposed.lines.map(l=>({...l}))},existing:actual,detailsOnly:actual.confirmed};
}
