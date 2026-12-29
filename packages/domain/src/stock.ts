import {nonNegativeInteger,positiveInteger,sumIntegers} from './money.ts';
import type {CatalogItem,CatalogLineSnapshot} from './catalog.ts';
import type {Unit} from './orders.ts';

/** Explicitly tracked physical product, one stock ledger per business/SKU.
 * Balances are projections of events, never independently saved counters. */
export type StockUnit=Exclude<Unit,'hour'|'service'>;
export type StockScope={readonly businessId:string;readonly catalogId:string;readonly unit:StockUnit};
export type StockSource=Pick<CatalogLineSnapshot,'businessId'|'catalogId'|'catalogVersion'|'unit'>;
export type StockReservationInput={readonly lineId:string;readonly quantityMilli:number;readonly source:StockSource};
export type StockAction=
 | {readonly type:'opening'|'intake'|'writeoff';readonly quantityMilli:number}
 | {readonly type:'adjust';readonly physicalMilli:number}
 | {readonly type:'reserve';readonly orderId:string;readonly lines:readonly StockReservationInput[]}
 | {readonly type:'cancel_all';readonly orderId:string;readonly lines:readonly {readonly lineId:string;readonly quantityMilli:number}[]}
 | {readonly type:'fulfill'|'cancel';readonly orderId:string;readonly lineId:string;readonly quantityMilli:number}
 // Pure simulations may omit the pin; a durable return must supply it.
 | {readonly type:'return';readonly orderId:string;readonly lineId:string;readonly quantityMilli:number;readonly orderRevision?:number};
export type StockCommand=StockScope&{readonly opId:string;readonly expectedRevision:number;readonly action:StockAction};
export type StockEvent={readonly opId:string;readonly revision:number;readonly fingerprint:string;readonly action:StockAction};
export type StockLedger={readonly scope:StockScope;readonly events:readonly StockEvent[]};
export type StockReservation={
 readonly orderId:string;readonly lineId:string;readonly catalogVersion:number;readonly confirmSequence:number;
 readonly orderedMilli:number;readonly fulfilledMilli:number;readonly cancelledMilli:number;readonly returnedMilli:number;
 readonly outstandingMilli:number;readonly reservedMilli:number;readonly shortMilli:number;
};
export type StockSummary={
 readonly revision:number;readonly physicalMilli:number;readonly reservedMilli:number;readonly availableMilli:number;
 readonly shortMilli:number;readonly outstandingMilli:number;readonly reservations:readonly StockReservation[];
};
const PHYSICAL_UNITS:readonly StockUnit[]=['piece','kg','g','liter','meter'];
function id(value:unknown):string{
 if(typeof value!=='string'||!/^[a-zA-Z0-9_-]{1,128}$/.test(value))throw new Error('Некорректный идентификатор склада.');
 return value;
}
function exact(value:unknown,keys:readonly string[]):value is Record<string,unknown>{
 return typeof value==='object'&&value!==null&&!Array.isArray(value)&&Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key));
}
function scopeOf(value:unknown):StockScope{
 if(!exact(value,['businessId','catalogId','unit'])||!PHYSICAL_UNITS.includes(value.unit as StockUnit))throw new Error('Склад доступен только для физических единиц измерения.');
 return {businessId:id(value.businessId),catalogId:id(value.catalogId),unit:value.unit as StockUnit};
}
function sameScope(scope:StockScope,source:Pick<StockSource,'businessId'|'catalogId'|'unit'>){
 if(scope.businessId!==source.businessId||scope.catalogId!==source.catalogId||scope.unit!==source.unit)throw new Error('Операция относится к другому бизнесу, товару или единице измерения.');
}
function quantity(value:unknown,scope:StockScope,allowZero=false):number{
 const qty=(allowZero?nonNegativeInteger:positiveInteger)(value as number,'Количество');
 if(scope.unit==='piece'&&qty%1000!==0)throw new Error('Для штучной позиции нужно целое количество.');
 return qty;
}
const stableId=(a:string,b:string)=>a<b?-1:a>b?1:0;
/** The caller explicitly enables a product. Neither missing nor known prices
 * imply stock tracking. Orders, services, recipes and kits cannot open ledgers. */
export function createStockLedger(item:Pick<CatalogItem,'businessId'|'id'|'kind'|'unit'>):StockLedger{
 if(!item||item.kind!=='product')throw new Error('Склад доступен только для явно выбранного товара.');
 return {scope:scopeOf({businessId:item.businessId,catalogId:item.id,unit:item.unit}),events:[]};
}
function checkedSource(value:unknown,scope:StockScope):StockSource{
 if(!exact(value,['businessId','catalogId','catalogVersion','unit']))throw new Error('Не указан проверяемый источник складской позиции.');
 const source={businessId:id(value.businessId),catalogId:id(value.catalogId),unit:value.unit as Unit,catalogVersion:nonNegativeInteger(value.catalogVersion as number,'Версия товара')};
 sameScope(scope,source);return source;
}
function normalize(scope:StockScope,value:unknown):StockAction{
 if(typeof value!=='object'||value===null||!('type'in value))throw new Error('Неизвестная операция склада.');
 const row=value as Record<string,unknown>,type=row.type;
 switch(type){
  case 'opening':case 'intake':case 'writeoff':
   if(!exact(row,['type','quantityMilli']))throw new Error('Некорректная операция склада.');
   return {type,quantityMilli:quantity(row.quantityMilli,scope,type==='opening')};
  case 'adjust':
   if(!exact(row,['type','physicalMilli']))throw new Error('Некорректная корректировка склада.');
   return {type:'adjust',physicalMilli:quantity(row.physicalMilli,scope,true)};
  case 'reserve':{
   if(!exact(row,['type','orderId','lines'])||!Array.isArray(row.lines)||row.lines.length<1||row.lines.length>1000||Object.keys(row.lines).length!==row.lines.length)throw new Error('Некорректные позиции подтверждённого заказа.');
   const seen=new Set<string>(),lines:StockReservationInput[]=[];
   for(const raw of row.lines){
    if(!exact(raw,['lineId','quantityMilli','source']))throw new Error('Некорректная позиция подтверждённого заказа.');
    const lineId=id(raw.lineId);if(seen.has(lineId))throw new Error('Повторяющийся идентификатор позиции.');
    seen.add(lineId);lines.push({lineId,quantityMilli:quantity(raw.quantityMilli,scope),source:checkedSource(raw.source,scope)});
   }
   // One confirm event gives all its lines the same enduring sequence.
   // Their order cannot depend on the caller's row iteration.
   lines.sort((a,b)=>stableId(a.lineId,b.lineId));
   return {type:'reserve',orderId:id(row.orderId),lines};
  }
  case 'cancel_all':{
   if(!exact(row,['type','orderId','lines'])||!Array.isArray(row.lines)||row.lines.length<1||row.lines.length>1000||Object.keys(row.lines).length!==row.lines.length)throw new Error('Некорректная групповая отмена склада.');
   const seen=new Set<string>(),lines:{lineId:string;quantityMilli:number}[]=[];
   for(const raw of row.lines){
    if(!exact(raw,['lineId','quantityMilli']))throw new Error('Некорректная позиция отмены.');
    const lineId=id(raw.lineId);if(seen.has(lineId))throw new Error('Повторяющийся идентификатор позиции.');
    seen.add(lineId);lines.push({lineId,quantityMilli:quantity(raw.quantityMilli,scope)});
   }
   lines.sort((a,b)=>stableId(a.lineId,b.lineId));return {type:'cancel_all',orderId:id(row.orderId),lines};
  }
  case 'return':{
   const pinned=Object.hasOwn(row,'orderRevision');
   if(!exact(row,pinned?['type','orderId','lineId','quantityMilli','orderRevision']:['type','orderId','lineId','quantityMilli']))throw new Error('Некорректный физический возврат позиции заказа.');
   return {type,orderId:id(row.orderId),lineId:id(row.lineId),quantityMilli:quantity(row.quantityMilli,scope),...(pinned?{orderRevision:positiveInteger(row.orderRevision as number,'Версия заказа')}:{})};
  }
  case 'fulfill':case 'cancel':
   if(!exact(row,['type','orderId','lineId','quantityMilli']))throw new Error('Некорректная операция позиции заказа.');
   return {type,orderId:id(row.orderId),lineId:id(row.lineId),quantityMilli:quantity(row.quantityMilli,scope)};
  default:throw new Error('Неизвестная операция склада.');
 }
}
const fingerprint=(scope:StockScope,opId:string,action:StockAction)=>JSON.stringify([scope.businessId,scope.catalogId,scope.unit,opId,action]);
export function stockActionFingerprint(scope:StockScope,opId:string,action:StockAction):string{const checked=scopeOf(scope);return fingerprint(checked,id(opId),normalize(checked,action));}
type Demand={orderId:string;lineId:string;catalogVersion:number;confirmSequence:number;orderedMilli:number;fulfilledMilli:number;cancelledMilli:number;returnedMilli:number};
type Projection={opened:boolean;physical:number;outstanding:number;lines:Map<string,Demand>;orders:Set<string>;operations:Map<string,string>};
const lineKey=(orderId:string,lineId:string)=>orderId+':'+lineId;
const need=(line:Demand)=>line.orderedMilli-line.fulfilledMilli-line.cancelledMilli;
function allocated(state:Projection,target:Demand):number{
 let available=state.physical;
 // Insertion order is immutable confirm sequence, then stable line ID.
 for(const line of state.lines.values()){
  const reserved=Math.min(available,need(line));
  if(line===target)return reserved;
  available-=reserved;
  if(!available)return 0;
 }
 throw new Error('Позиция заказа не подтверждена.');
}
function reduce(state:Projection,action:StockAction,sequence:number):void{
 if(action.type==='opening'){
  if(state.opened)throw new Error('Начальный остаток уже задан.');
  state.opened=true;state.physical=action.quantityMilli;return;
 }
 if(!state.opened)throw new Error('Сначала явно задайте начальный остаток.');
 switch(action.type){
  case 'intake':state.physical=sumIntegers([state.physical,action.quantityMilli]);return;
  case 'writeoff':
   if(action.quantityMilli>state.physical)throw new Error('Списание больше физического остатка.');
   state.physical-=action.quantityMilli;return;
  // Actual counted quantity; existing order demand is never erased.
  case 'adjust':state.physical=action.physicalMilli;return;
  case 'reserve':{
   if(state.orders.has(action.orderId))throw new Error('Резерв подтверждённого заказа уже зарегистрирован.');
   state.outstanding=sumIntegers([state.outstanding,...action.lines.map(line=>line.quantityMilli)]);
   state.orders.add(action.orderId);
   for(const line of action.lines)state.lines.set(lineKey(action.orderId,line.lineId),{
    orderId:action.orderId,lineId:line.lineId,catalogVersion:line.source.catalogVersion,confirmSequence:sequence,
    orderedMilli:line.quantityMilli,fulfilledMilli:0,cancelledMilli:0,returnedMilli:0,
   });
   return;
  }
  case 'cancel_all':{
   const open=[...state.lines.values()].filter(line=>line.orderId===action.orderId&&need(line)>0);
   if(open.length!==action.lines.length)throw new Error('Групповая отмена должна включать все оставшиеся позиции товара.');
   for(const row of action.lines){const line=state.lines.get(lineKey(action.orderId,row.lineId));if(!line||need(line)!==row.quantityMilli)throw new Error('Количество групповой отмены не совпадает с остатком позиции.');}
   for(const line of open){const qty=need(line);line.cancelledMilli+=qty;state.outstanding-=qty;}
   return;
  }
  case 'fulfill':case 'cancel':case 'return':{
   const line=state.lines.get(lineKey(action.orderId,action.lineId)),qty=action.quantityMilli;
   if(!line)throw new Error('Позиция заказа не подтверждена для этого товара.');
   if(action.type==='return'){
    if(qty>line.fulfilledMilli-line.returnedMilli)throw new Error('Возврат больше выданного и ещё не возвращённого количества.');
    state.physical=sumIntegers([state.physical,qty]);line.returnedMilli+=qty;return;
   }
   if(qty>need(line))throw new Error('Количество больше оставшейся позиции заказа.');
   if(action.type==='fulfill'){
    if(qty>allocated(state,line))throw new Error('Недостаточно физического резерва для выдачи этой позиции.');
    state.physical-=qty;line.fulfilledMilli+=qty;
   }else line.cancelledMilli+=qty;
   state.outstanding-=qty;return;
  }
 }
}
function replay(ledger:StockLedger):Projection{
 if(!exact(ledger,['scope','events'])||!Array.isArray(ledger.events)||Object.keys(ledger.events).length!==ledger.events.length)throw new Error('Некорректная история склада.');
 const scope=scopeOf(ledger.scope);
 const state:Projection={opened:false,physical:0,outstanding:0,lines:new Map(),orders:new Set(),operations:new Map()};
 for(const [index,event] of ledger.events.entries()){
  if(!exact(event,['opId','revision','fingerprint','action'])||event.revision!==index+1)throw new Error('Нарушена последовательность операций склада.');
  const opId=id(event.opId),action=normalize(scope,event.action),key=fingerprint(scope,opId,action);
  if(state.operations.has(opId)||event.fingerprint!==key)throw new Error('История операций склада не согласована.');
  reduce(state,action,event.revision);state.operations.set(opId,key);
 }
 return state;
}
export function applyStockCommand(ledger:StockLedger,command:StockCommand):StockLedger{
 if(!exact(command,['businessId','catalogId','unit','opId','expectedRevision','action']))throw new Error('Некорректная команда склада.');
 const state=replay(ledger),scope=scopeOf(ledger.scope);
 sameScope(scope,command);
 const opId=id(command.opId),expected=nonNegativeInteger(command.expectedRevision,'Версия склада');
 const action=normalize(scope,command.action),key=fingerprint(scope,opId,action),previous=state.operations.get(opId);
 // Match the existing order command contract: replay the same operation
 // and normalized action even after the aggregate revision advances.
 if(previous!==undefined){
  if(previous!==key)throw new Error('Идентификатор операции склада уже занят другими данными.');
  return ledger;
 }
 if(expected!==ledger.events.length)throw new Error('Версия склада изменилась. Проверьте текущие данные.');
 const revision=positiveInteger(ledger.events.length+1,'Версия склада');
 reduce(state,action,revision);
 return {scope,events:[...ledger.events,{opId,revision,fingerprint:key,action}]};
}
export function stockSummary(ledger:StockLedger):StockSummary{
 const state=replay(ledger);if(!state.opened)throw new Error('Начальный остаток ещё не задан.');
 let available=state.physical;
 const reservations=[...state.lines.values()].map(line=>{
  const outstandingMilli=need(line),reservedMilli=Math.min(available,outstandingMilli);
  available-=reservedMilli;
  return {...line,outstandingMilli,reservedMilli,shortMilli:outstandingMilli-reservedMilli};
 });
 const reserved=state.physical-available;
 return {revision:ledger.events.length,physicalMilli:state.physical,reservedMilli:reserved,availableMilli:available,
  shortMilli:state.outstanding-reserved,outstandingMilli:state.outstanding,reservations};
}
