import {CATALOG_PIN_LIMIT} from '../../../packages/domain/src/workspace.ts';
import {samePrepaymentRule} from '../../../packages/domain/src/prepayment.ts';
import type {OrderWorkflow,OrderStage} from '../../../packages/domain/src/workspace.ts';
import { createOrder,orderSummary,businessSummary,type Order,type OrderAction,type OrderCommand,type OrderInput,type OrderStatus,type Unit } from '../../../packages/domain/src/orders.ts';
import { parseMoney,parseQuantity,formatMoney } from '../../../packages/domain/src/money.ts';
import type {LocalStore} from './local-store.ts';

import { snapshotClient,type Client,type ClientSnapshot } from '../../../packages/domain/src/clients.ts';
import { snapshotCatalogItem,type CatalogItem,type CatalogLineSnapshot } from '../../../packages/domain/src/catalog.ts';

export const ORDER_STATUSES:readonly {id:OrderStatus;label:string}[]=[
 {id:'draft',label:'Черновики'},{id:'confirmed',label:'Подтверждённые'},{id:'in_progress',label:'В работе'},
 {id:'completed',label:'Выполненные'},{id:'partially_completed',label:'Выполнены частично'},{id:'cancelled',label:'Отменённые'},
];
export const STATUS_LABEL:Record<OrderStatus,string>={
 draft:'Черновик',confirmed:'Подтверждён',in_progress:'В работе',completed:'Выполнен',partially_completed:'Выполнен частично',cancelled:'Отменён',
};
export const ORDER_CHANNEL='bh-orders-v3';
export const UNITS:Record<Unit,string>={piece:'шт.',kg:'кг',g:'г',liter:'л',meter:'м',hour:'ч',service:'услуга'};
export type LineForm={id:string;label:string;unit:Unit;quantity:string;price:string;cost:string;catalogSnapshot?:CatalogLineSnapshot|null};
export type OrderForm={
 id:string;opId:string;createdAt:string|null;title:string;dueDate:string;notes:string;clientId:string|null;clientSnapshot?:ClientSnapshot|null;workStage?:OrderStage|null;lines:LineForm[];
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
export function selectOrderClient(form:OrderForm,client:Client,businessId:string):OrderForm{
 const snapshot=snapshotClient(client,businessId);
 return {...form,clientId:snapshot.clientId,clientSnapshot:snapshot};
}
export function clearOrderClient(form:OrderForm):OrderForm{return {...form,clientId:null,clientSnapshot:null};}
export function selectCatalogLine(line:LineForm,item:CatalogItem,businessId:string):LineForm{
 const snapshot=snapshotCatalogItem(item,businessId);
 return {...line,label:snapshot.name,unit:snapshot.unit,price:moneyField(snapshot.unitPrice),cost:moneyField(snapshot.unitCost),catalogSnapshot:snapshot};
}
export function detachCatalogLine(line:LineForm):LineForm{return {...line,catalogSnapshot:null};}
export function formFromOrder(order:Order,opId:string=crypto.randomUUID()):OrderForm{
 return {id:order.id,opId,createdAt:order.createdAt,title:order.title,dueDate:order.dueDate??'',notes:order.notes,clientId:order.clientId,...(order.clientSnapshot?{clientSnapshot:{...order.clientSnapshot}}:{}),
 lines:order.lines.map(l=>({id:l.id,label:l.label,unit:l.unit,quantity:formatQuantity(l.quantityMilli),price:moneyField(l.unitPrice),cost:moneyField(l.unitCost),...(l.catalogSnapshot?{catalogSnapshot:{...l.catalogSnapshot}}:{})}))};
}
export type RepeatLineIssue='manual'|'missing'|'inactive'|'unit_changed';
export type RepeatClientIssue='missing'|'unverified';
/** A repeat is a new intent, not another event in the old order. Only
 * current verified directory selections can supply a price or cost.
 * Unknown/changed rows are detached and must be explicitly reviewed. */
export function repeatOrderForm(order:Order,businessId:string,clients:readonly Client[],catalog:readonly CatalogItem[]){
 if(order.businessId!==businessId||clients.some(row=>row.businessId!==businessId)||catalog.some(row=>row.businessId!==businessId))throw new Error('Данные относятся к другому бизнесу.');
 const byCatalog=new Map(catalog.map(item=>[item.id,item])),lineIssues:Record<string,RepeatLineIssue>={};
 let form:OrderForm={...makeOrderForm(),title:order.title,lines:order.lines.map(old=>{
  const line:LineForm={...makeLineForm(),label:old.label,unit:old.unit,quantity:formatQuantity(old.quantityMilli),catalogSnapshot:null};
  const source=old.catalogSnapshot,item=source?byCatalog.get(source.catalogId):undefined;
  const issue:RepeatLineIssue|null=!source?'manual':!item?'missing':!item.active?'inactive':item.unit!==source.unit?'unit_changed':null;
  if(issue){lineIssues[line.id]=issue;return line;}
  if(!item||!source||item.revision<source.catalogVersion)throw new Error('Версия карточки каталога не подтверждена.');
  const current=selectCatalogLine(line,item,businessId);
  // A deliberately customised line label belongs to the order, not to the
  // catalogue. Normal labels follow the current card name.
  return old.label===source.name?current:{...current,label:old.label};
 })};
 let clientIssue:RepeatClientIssue|null=null;
 if(order.clientId!==null){
  const current=clients.find(row=>row.id===order.clientId);
  if(!order.clientSnapshot)clientIssue='unverified';
  else if(!current)clientIssue='missing';
  else{
   if(current.revision<order.clientSnapshot.clientRevision)throw new Error('Версия клиента не подтверждена.');
   form=selectOrderClient(form,current,businessId);
  }
 }
 return {form,lineIssues,clientIssue};
}
export function toOrderInput(form:OrderForm,businessId:string):OrderInput{
 const input:OrderInput={businessId,id:form.id,clientId:form.clientId,title:form.title.trim()||undefined,
  dueDate:form.dueDate||null,notes:form.notes,createdAt:form.createdAt,lines:form.lines.map(l=>({id:l.id,label:l.label,unit:l.unit,
   quantityMilli:parseQuantity(l.quantity),unitPrice:l.price.trim()?parseMoney(l.price):null,unitCost:l.cost.trim()?parseMoney(l.cost):null,...(l.catalogSnapshot!==undefined?{catalogSnapshot:l.catalogSnapshot?{...l.catalogSnapshot}:null}:{})})),
  ...(form.clientSnapshot!==undefined?{clientSnapshot:form.clientSnapshot?{...form.clientSnapshot}:null}:{}),...(form.workStage!==undefined?{workStage:form.workStage?{...form.workStage}:null}:{})};
 createOrder(input);
 return input;
}
export function orderEditAction(form:OrderForm,businessId:string,detailsOnly:boolean):OrderAction{
 const input=toOrderInput(form,businessId),preview=createOrder(input);
 const details={title:preview.title,dueDate:preview.dueDate,notes:preview.notes,clientId:preview.clientId,...(input.clientSnapshot!==undefined?{clientSnapshot:input.clientSnapshot}:{})};
 return detailsOnly?{type:'set_details',...details}:{type:'replace_draft',...details,lines:input.lines};
}
export type OrderCreationAttempt={readonly input:OrderInput;readonly opId:string};
export function captureOrderCreation(form:OrderForm,businessId:string):OrderCreationAttempt{return {input:toOrderInput(form,businessId),opId:form.opId};}
export function createOrderPreview(form:OrderForm,businessId:string){
 try{return orderSummary(createOrder(toOrderInput(form,businessId)));}catch{return null;}
}
export function displayAmount(value:number|null):string{return value===null?'Цена уточняется':formatMoney(value);}
export type OrderFilter='all'|'archive'|OrderStatus;
export function filterOrders(orders:readonly Order[],filter:OrderFilter,search:string):Order[]{
 const term=search.trim().toLocaleLowerCase('ru-RU');
 return orders.filter(o=>(filter==='archive'?o.archived===true:!o.archived&&(filter==='all'||o.status===filter))&&(!term||[o.title,o.notes,o.id,...o.lines.map(l=>l.label)].some(v=>v.toLocaleLowerCase('ru-RU').includes(term))))
  .sort((a,b)=>(b.createdAt??'').localeCompare(a.createdAt??'')||a.id.localeCompare(b.id));
}
/** Suggestions, not a second catalog: only exact links in dated saved orders
 * contribute. Use the current active card, never copy historical amounts.
 * There is no last-use timestamp; ordering is by creation of the saved order. */
export function recentCatalogItems(orders:readonly Order[],catalog:readonly CatalogItem[],businessId:string,pinnedIds:readonly string[]=[]):CatalogItem[]{
 const current=new Map(catalog.filter(item=>item.businessId===businessId&&item.active).map(item=>[item.id,item]));
 const dated=orders.filter(order=>order.businessId===businessId&&order.createdAt!==null)
  .map(order=>({order,time:Date.parse(order.createdAt!)}))
  .sort((a,b)=>b.time-a.time||(a.order.id<b.order.id?-1:a.order.id>b.order.id?1:0));
 const seen=new Set<string>(),result:CatalogItem[]=[];
 for(const id of pinnedIds){const item=current.get(id);if(!item||seen.has(id)||item.kind!=='product'&&item.kind!=='service')continue;seen.add(id);result.push(item);if(result.length===CATALOG_PIN_LIMIT)return result;}
 for(const {order} of dated)for(const line of order.lines){
  const source=line.catalogSnapshot;if(!source||source.businessId!==businessId||seen.has(source.catalogId))continue;
  const item=current.get(source.catalogId);if(!item||item.revision<source.catalogVersion)continue;
  seen.add(item.id);result.push(item);if(result.length===CATALOG_PIN_LIMIT)return result;
 }
 return result;
}
export function orderBoard(orders:readonly Order[],filter:OrderFilter,search:string){
 const visible=filterOrders(orders,filter,search);
 return ORDER_STATUSES.filter(s=>filter==='archive'?['completed','partially_completed','cancelled'].includes(s.id):filter==='all'||s.id===filter).map(s=>({...s,orders:visible.filter(o=>o.status===s.id)}));
}
export function workStageCaption(order:Pick<Order,'workStage'>,workflow:OrderWorkflow):string{
 const stage=order.workStage;if(!stage)return 'Не назначен';
 return workflow.stages.find(row=>row.id===stage.id)?.name??stage.name+' (прежний этап)';
}
export function workflowBoard(orders:readonly Order[],filter:OrderFilter,search:string,workflow:OrderWorkflow){
 const visible=filterOrders(orders,filter,search),closed=['completed','partially_completed','cancelled'];
 const open=visible.filter(o=>!closed.includes(o.status)),known=new Set(workflow.stages.map(s=>s.id));
 const columns:{id:string;label:string;orders:Order[]}[]=[];
 if(filter==='all'||!['archive',...closed].includes(filter)){
  const unassigned=open.filter(o=>!o.workStage||!known.has(o.workStage.id));
  if(unassigned.length)columns.push({id:'unassigned',label:'Без текущего этапа',orders:unassigned});
  for(const stage of workflow.stages)columns.push({id:'stage:'+stage.id,label:stage.name,orders:open.filter(o=>o.workStage?.id===stage.id)});
 }
 for(const status of ORDER_STATUSES.filter(s=>closed.includes(s.id)&&(filter==='all'||filter==='archive'||filter===s.id)))columns.push({id:'status:'+status.id,label:status.label,orders:visible.filter(o=>o.status===status.id)});
 return columns;
}
export const isOpenOrder=(o:Pick<Order,'status'>)=>o.status==='confirmed'||o.status==='in_progress';
export function localOrderDate(now=new Date()):string{return [String(now.getFullYear()).padStart(4,'0'),String(now.getMonth()+1).padStart(2,'0'),String(now.getDate()).padStart(2,'0')].join('-');}
export function orderDeadlines(orders:readonly Order[],today:string){
 const open=orders.filter(isOpenOrder),dated=open.filter(o=>o.dueDate!==null).sort((a,b)=>a.dueDate!.localeCompare(b.dueDate!));
 return {open,dueToday:dated.filter(o=>o.dueDate===today),overdue:dated.filter(o=>o.dueDate!<today),upcoming:dated.filter(o=>o.dueDate!>today),next:dated[0]??null};
}
export function orderDashboard(orders:readonly Order[],today:string){
 const deadlines=orderDeadlines(orders,today);
 return {openCount:deadlines.open.length,draftCount:orders.filter(o=>o.status==='draft').length,todayCount:deadlines.dueToday.length,overdueCount:deadlines.overdue.length,next:deadlines.next,finance:businessSummary(orders)};
}
export async function readScopedOrderSnapshot(store:Pick<LocalStore,'listLocalOrders'|'readState'>,businessId:string){
 // The guarded query validates receipts and scopes to the current workspace.
 // Check identity even for an empty list, and bind the display name to the same observation.
 const before=await store.readState();if(before.state.workspace?.id!==businessId)throw new Error('Отчёт относится к другому бизнесу.');
 const rows=await store.listLocalOrders(),after=await store.readState();
 if(after.state.workspace?.id!==businessId||before.revision!==after.revision||before.state.workspace.name!==after.state.workspace.name)throw new Error('Рабочее пространство изменилось. Обновите отчёт.');
 return {rows,businessName:after.state.workspace.name,workspaceRevision:after.revision};
}
export async function readScopedOrders(store:Pick<LocalStore,'listLocalOrders'|'readState'>,businessId:string):Promise<Order[]>{
 return (await readScopedOrderSnapshot(store,businessId)).rows;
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
 const proposed=conflict.proposed,{clientSnapshot:_actualClient,...withoutClient}=base;
 // Choosing a proposed freeform value must not inherit a newly linked source from the current revision.
 // A legacy ID-only client cannot inherit that source either: explicit selection or clear is then required.
 const clientSource=proposed.clientSnapshot!==undefined?{clientSnapshot:proposed.clientSnapshot?{...proposed.clientSnapshot}:null}:actual.clientSnapshot?{clientSnapshot:null}:{};
 const currentLines=new Map(base.lines.map(line=>[line.id,line]));
 const lines=actual.confirmed?base.lines:proposed.lines.map(line=>({...line,...(line.catalogSnapshot!==undefined?{catalogSnapshot:line.catalogSnapshot?{...line.catalogSnapshot}:null}:currentLines.get(line.id)?.catalogSnapshot?{catalogSnapshot:null}:{})}));
 return {form:{...withoutClient,title:proposed.title,dueDate:proposed.dueDate,notes:proposed.notes,clientId:proposed.clientId,...clientSource,lines},existing:actual,detailsOnly:actual.confirmed};
}

/** For recovery UI only: a copied historical source on the same line is not a new selection. */
export function affectedCatalogLineIds(form:OrderForm,original:Order|null,sourceId:string):string[]{
 const previous=new Map(original?.lines.map(line=>[line.id,line.catalogSnapshot])??[]);
 return form.lines.filter(line=>{
  const source=line.catalogSnapshot;
  if(!source||source.catalogId!==sourceId)return false;
  const old=previous.get(line.id);
  return !old||old.businessId!==source.businessId||old.catalogId!==source.catalogId||old.catalogVersion!==source.catalogVersion||old.name!==source.name||old.unit!==source.unit||old.unitPrice!==source.unitPrice||old.unitCost!==source.unitCost||!samePrepaymentRule(old.prepaymentRule,source.prepaymentRule);
 }).map(line=>line.id);
}
