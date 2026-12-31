import {nonNegativeInteger,positiveInteger,sumIntegers} from './money.ts';
import type {CatalogItem,CatalogLineSnapshot} from './catalog.ts';
import type {Unit} from './orders.ts';

/** Explicitly tracked physical product, one stock ledger per business/SKU.
 * Balances are projections of events, never independently saved counters. */
export type StockUnit=Exclude<Unit,'hour'|'service'>;
export type StockScope={readonly businessId:string;readonly catalogId:string;readonly unit:StockUnit};
export type StockSource=Pick<CatalogLineSnapshot,'businessId'|'catalogId'|'catalogVersion'|'unit'>;
export type StockReservationInput={readonly lineId:string;readonly quantityMilli:number;readonly source:StockSource};
export type StockWriteoffReason='spoilage'|'other';
export type StockAction=
 | {readonly type:'opening'|'intake';readonly quantityMilli:number}
 | {readonly type:'writeoff';readonly quantityMilli:number;readonly reason?:StockWriteoffReason}
 | {readonly type:'adjust';readonly physicalMilli:number}
 | {readonly type:'reserve';readonly orderId:string;readonly lines:readonly StockReservationInput[]}
 | {readonly type:'cancel_all';readonly orderId:string;readonly lines:readonly {readonly lineId:string;readonly quantityMilli:number}[]}
 | {readonly type:'fulfill'|'cancel';readonly orderId:string;readonly lineId:string;readonly quantityMilli:number}
 // Pure simulations may omit the pin; a durable return must supply it.
 | {readonly type:'return';readonly orderId:string;readonly lineId:string;readonly quantityMilli:number;readonly orderRevision?:number};
export type StockCommand=StockScope&{readonly opId:string;readonly expectedRevision:number;readonly action:StockAction};
export type StockEvent={readonly opId:string;readonly revision:number;readonly fingerprint:string;readonly action:StockAction};
export type StockLedger={readonly scope:StockScope;readonly events:readonly StockEvent[]};
/** V2 is a pure, opt-in domain dialect pending order/DB/archive integration.
 * The V1 command and reader below deliberately refuse these new records. */
export type StockReservationInputV2=StockReservationInput & {readonly kind:'direct'|'material'};
type StockReleaseInputV2={readonly kind:'direct'|'material';readonly lineId:string;readonly quantityMilli:number};
export type StockActionV2=StockAction
 | {readonly type:'purchase_intake';readonly purchaseId:string;readonly quantityMilli:number}
 | {readonly type:'reserve_v2';readonly orderId:string;readonly lines:readonly StockReservationInputV2[]}
 | {readonly type:'material_settle';readonly orderId:string;readonly lineId:string;readonly plannedMilli:number;readonly actualMilli:number}
 | {readonly type:'release_v2';readonly orderId:string;readonly all:boolean;readonly lines:readonly StockReleaseInputV2[]};
export type StockCommandV2=StockScope & {readonly opId:string;readonly expectedRevision:number;readonly action:StockActionV2};
export type StockEventV2=Omit<StockEvent,'action'> & {readonly action:StockActionV2};
export type StockLedgerV2={readonly scope:StockScope;readonly events:readonly StockEventV2[]};

export type StockReservation={
 readonly orderId:string;readonly lineId:string;readonly catalogVersion:number;readonly confirmSequence:number;
 readonly orderedMilli:number;readonly fulfilledMilli:number;readonly cancelledMilli:number;readonly returnedMilli:number;
 readonly outstandingMilli:number;readonly reservedMilli:number;readonly shortMilli:number;
};
export type StockSummary={
 readonly revision:number;readonly physicalMilli:number;readonly reservedMilli:number;readonly availableMilli:number;
 readonly shortMilli:number;readonly outstandingMilli:number;readonly reservations:readonly StockReservation[];
};
export type MaterialReservation={
 readonly kind:'material';readonly orderId:string;readonly lineId:string;readonly catalogVersion:number;readonly confirmSequence:number;
 readonly plannedMilli:number;readonly closedMilli:number;readonly consumedMilli:number;readonly cancelledMilli:number;
 readonly outstandingMilli:number;readonly reservedMilli:number;readonly shortMilli:number;
};
export type StockSummaryV2=Omit<StockSummary,'reservations'> & {readonly reservations:readonly (StockReservation|MaterialReservation)[]};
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
function normalize(scope:StockScope,value:unknown,allowV2=false):StockActionV2{
 if(typeof value!=='object'||value===null||!('type'in value))throw new Error('Неизвестная операция склада.');
 const row=value as Record<string,unknown>,type=row.type;
 switch(type){
  case 'opening':case 'intake':
   if(!exact(row,['type','quantityMilli']))throw new Error('Некорректная операция склада.');
   return {type,quantityMilli:quantity(row.quantityMilli,scope,type==='opening')};
  case 'writeoff':{
   const tagged=Object.hasOwn(row,'reason');if(!exact(row,tagged?['type','quantityMilli','reason']:['type','quantityMilli'])||tagged&&row.reason!=='spoilage'&&row.reason!=='other')throw new Error('Некорректная причина списания.');
   const quantityMilli=quantity(row.quantityMilli,scope);return {type,quantityMilli,...(tagged?{reason:row.reason as StockWriteoffReason}:{})};
  }
  case 'purchase_intake':
   if(!allowV2||!exact(row,['type','purchaseId','quantityMilli']))throw new Error('Некорректная приёмка закупки.');
   return {type,purchaseId:id(row.purchaseId),quantityMilli:quantity(row.quantityMilli,scope)};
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
  case 'reserve_v2':{
   if(!allowV2)throw new Error('Неизвестная операция склада.');
   if(!exact(row,['type','orderId','lines'])||!Array.isArray(row.lines)||row.lines.length<1||row.lines.length>1000||Object.keys(row.lines).length!==row.lines.length)throw new Error('Некорректные позиции подтверждённого заказа.');
   const grouped=new Map<string,StockReservationInputV2>();let observedVersion:number|null=null;
   for(const raw of row.lines){
    if(!exact(raw,['kind','lineId','quantityMilli','source'])||(raw.kind!=='direct'&&raw.kind!=='material'))throw new Error('Некорректная позиция подтверждённого заказа.');
    const lineId=id(raw.lineId),source=checkedSource(raw.source,scope),qty=quantity(raw.quantityMilli,scope,raw.kind==='material'),previous=grouped.get(lineId);
    // One SKU has one observed current catalog revision in this confirmation;
    // historical component revisions belong to the order's own bindings.
    if(observedVersion!==null&&observedVersion!==source.catalogVersion)throw new Error('Версия складского источника не совпадает.');observedVersion=source.catalogVersion;
    if(previous&&(previous.kind!=='material'||raw.kind!=='material'))throw new Error('Повторяющийся или несовместимый источник позиции.');
    grouped.set(lineId,{kind:raw.kind,lineId,quantityMilli:previous?sumIntegers([previous.quantityMilli,qty]):qty,source});
   }
   const lines=[...grouped.values()].sort((a,b)=>stableId(a.lineId,b.lineId));
   return {type,orderId:id(row.orderId),lines};
  }
  case 'material_settle':
   if(!allowV2)throw new Error('Неизвестная операция склада.');
   if(!exact(row,['type','orderId','lineId','plannedMilli','actualMilli']))throw new Error('Некорректное подтверждение расхода материала.');
   return {type,orderId:id(row.orderId),lineId:id(row.lineId),plannedMilli:quantity(row.plannedMilli,scope,true),actualMilli:quantity(row.actualMilli,scope,true)};
  case 'release_v2':{
   if(!allowV2)throw new Error('Неизвестная операция склада.');
   if(!exact(row,['type','orderId','all','lines'])||typeof row.all!=='boolean'||!Array.isArray(row.lines)||row.lines.length<1||row.lines.length>1000||Object.keys(row.lines).length!==row.lines.length)throw new Error('Некорректная отмена складской потребности.');
   const seen=new Set<string>(),lines:StockReleaseInputV2[]=[];
   for(const raw of row.lines){
    if(!exact(raw,['kind','lineId','quantityMilli'])||(raw.kind!=='direct'&&raw.kind!=='material'))throw new Error('Некорректная позиция отмены.');
    const lineId=id(raw.lineId);if(seen.has(lineId))throw new Error('Повторяющийся идентификатор позиции.');
    seen.add(lineId);lines.push({kind:raw.kind,lineId,quantityMilli:quantity(raw.quantityMilli,scope)});
   }
   lines.sort((a,b)=>stableId(a.lineId,b.lineId));return {type,orderId:id(row.orderId),all:row.all,lines};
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
const fingerprint=(scope:StockScope,opId:string,action:StockActionV2)=>JSON.stringify([scope.businessId,scope.catalogId,scope.unit,opId,action]);
export function stockActionFingerprint(scope:StockScope,opId:string,action:StockAction):string{const checked=scopeOf(scope);return fingerprint(checked,id(opId),normalize(checked,action));}
export function stockActionFingerprintV2(scope:StockScope,opId:string,action:StockActionV2):string{const checked=scopeOf(scope);return fingerprint(checked,id(opId),normalize(checked,action,true));}
type DemandIdentity={orderId:string;lineId:string;catalogVersion:number;confirmSequence:number};
type DirectDemand=DemandIdentity & {orderedMilli:number;fulfilledMilli:number;cancelledMilli:number;returnedMilli:number};
type MaterialDemand=DemandIdentity & {kind:'material';plannedMilli:number;closedMilli:number;consumedMilli:number;cancelledMilli:number};
type Demand=DirectDemand|MaterialDemand;
const material=(line:Demand):line is MaterialDemand=>'kind'in line;
type Projection={opened:boolean;physical:number;outstanding:number;lines:Map<string,Demand>;orders:Set<string>;operations:Map<string,string>};
const lineKey=(orderId:string,lineId:string)=>orderId+':'+lineId;
const need=(line:Demand)=>material(line)?line.plannedMilli-line.closedMilli-line.cancelledMilli:line.orderedMilli-line.fulfilledMilli-line.cancelledMilli;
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
// Confirmed production closes a selected portion of the plan and spends the
// separately confirmed actual quantity. Simulate both allocations first,
// since a FIFO line may reclaim its still-open demand after an excess use.
// No other reservation may lose even part of its pre-operation allocation.
function settleMaterial(state:Projection,line:MaterialDemand,planned:number,actual:number):void{
 if(planned>need(line))throw new Error('Закрываемая норма больше остатка материала.');
 if(actual>state.physical)throw new Error('Расход больше физического остатка.');
 const consumed=sumIntegers([line.consumedMilli,actual]),physical=state.physical-actual;
 let beforeLeft=state.physical,afterLeft=physical;
 for(const other of state.lines.values()){
  const previous=Math.min(beforeLeft,need(other)),next=Math.min(afterLeft,need(other)-(other===line?planned:0));
  if(other!==line&&next<previous)throw new Error('Расход затронет существующий резерв другой позиции.');
  beforeLeft-=previous;afterLeft-=next;
 }
 state.physical=physical;line.closedMilli+=planned;line.consumedMilli=consumed;state.outstanding-=planned;
}
function reduce(state:Projection,action:StockActionV2,sequence:number):void{
 if(action.type==='opening'){
  if(state.opened)throw new Error('Начальный остаток уже задан.');
  state.opened=true;state.physical=action.quantityMilli;return;
 }
 if(!state.opened)throw new Error('Сначала явно задайте начальный остаток.');
 switch(action.type){
  case 'intake':case 'purchase_intake':state.physical=sumIntegers([state.physical,action.quantityMilli]);return;
  case 'writeoff':
   if(action.quantityMilli>state.physical)throw new Error('Списание больше физического остатка.');
   state.physical-=action.quantityMilli;return;
  // Actual counted quantity; existing order demand is never erased.
  case 'adjust':state.physical=action.physicalMilli;return;
  case 'reserve':case 'reserve_v2':{
   if(state.orders.has(action.orderId))throw new Error('Резерв подтверждённого заказа уже зарегистрирован.');
   state.outstanding=sumIntegers([state.outstanding,...action.lines.map(line=>line.quantityMilli)]);
   state.orders.add(action.orderId);
   for(const line of action.lines){
    const identity={orderId:action.orderId,lineId:line.lineId,catalogVersion:line.source.catalogVersion,confirmSequence:sequence};
    state.lines.set(lineKey(action.orderId,line.lineId),'kind'in line&&line.kind==='material'?
     {...identity,kind:'material',plannedMilli:line.quantityMilli,closedMilli:0,consumedMilli:0,cancelledMilli:0}:
     {...identity,orderedMilli:line.quantityMilli,fulfilledMilli:0,cancelledMilli:0,returnedMilli:0});
   }
   return;
  }
  case 'material_settle':{
   const line=state.lines.get(lineKey(action.orderId,action.lineId));
   if(!line||!material(line))throw new Error('Материальная позиция заказа не подтверждена.');
   settleMaterial(state,line,action.plannedMilli,action.actualMilli);return;
  }
  case 'release_v2':{
   const allOpen=action.all?[...state.lines.values()].filter(line=>line.orderId===action.orderId&&need(line)>0):null;
   if(allOpen&&allOpen.length!==action.lines.length)throw new Error('Групповая отмена должна включать все оставшиеся позиции товара.');
   const selected=action.lines.map(row=>{
    const line=state.lines.get(lineKey(action.orderId,row.lineId));
    if(!line||(row.kind==='material')!==material(line)||row.quantityMilli>need(line)||(action.all&&need(line)!==row.quantityMilli))throw new Error('Отмена не совпадает с оставшейся потребностью позиции.');
    return {line,qty:row.quantityMilli};
   });
   for(const {line,qty} of selected){line.cancelledMilli+=qty;state.outstanding-=qty;}
   return;
  }
  case 'cancel_all':{
   if([...state.lines.values()].some(line=>line.orderId===action.orderId&&material(line)))throw new Error('Для материалов нужна проверяемая отмена нормы.');
   const open=[...state.lines.values()].filter(line=>line.orderId===action.orderId&&need(line)>0);
   if(open.length!==action.lines.length)throw new Error('Групповая отмена должна включать все оставшиеся позиции товара.');
   for(const row of action.lines){const line=state.lines.get(lineKey(action.orderId,row.lineId));if(!line||need(line)!==row.quantityMilli)throw new Error('Количество групповой отмены не совпадает с остатком позиции.');}
   for(const line of open){const qty=need(line);line.cancelledMilli+=qty;state.outstanding-=qty;}
   return;
  }
  case 'fulfill':case 'cancel':case 'return':{
   const line=state.lines.get(lineKey(action.orderId,action.lineId)),qty=action.quantityMilli;
   if(!line)throw new Error('Позиция заказа не подтверждена для этого товара.');
   if(material(line))throw new Error('Нельзя выдать, вернуть или отменить материал как прямую товарную позицию.');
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
function replay(ledger:StockLedgerV2,allowV2=false,observe?:(revision:number,state:Projection)=>void):Projection{
 if(!exact(ledger,['scope','events'])||!Array.isArray(ledger.events)||Object.keys(ledger.events).length!==ledger.events.length)throw new Error('Некорректная история склада.');
 const scope=scopeOf(ledger.scope);
 const state:Projection={opened:false,physical:0,outstanding:0,lines:new Map(),orders:new Set(),operations:new Map()};
 for(const [index,event] of ledger.events.entries()){
  if(!exact(event,['opId','revision','fingerprint','action'])||event.revision!==index+1)throw new Error('Нарушена последовательность операций склада.');
  const opId=id(event.opId),action=normalize(scope,event.action,allowV2),key=fingerprint(scope,opId,action);
  if(state.operations.has(opId)||event.fingerprint!==key)throw new Error('История операций склада не согласована.');
  reduce(state,action,event.revision);state.operations.set(opId,key);observe?.(event.revision,state);
 }
 return state;
}
function applyCommand(ledger:StockLedger,command:StockCommand,allowV2:false):StockLedger;
function applyCommand(ledger:StockLedgerV2,command:StockCommandV2,allowV2:true):StockLedgerV2;
function applyCommand(ledger:StockLedgerV2,command:StockCommandV2,allowV2:boolean):StockLedgerV2{
 if(!exact(command,['businessId','catalogId','unit','opId','expectedRevision','action']))throw new Error('Некорректная команда склада.');
 const state=replay(ledger,allowV2),scope=scopeOf(ledger.scope);
 sameScope(scope,command);
 const opId=id(command.opId),expected=nonNegativeInteger(command.expectedRevision,'Версия склада');
 const action=normalize(scope,command.action,allowV2),key=fingerprint(scope,opId,action),previous=state.operations.get(opId);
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
export function applyStockCommand(ledger:StockLedger,command:StockCommand):StockLedger{return applyCommand(ledger,command,false);}
export function applyStockCommandV2(ledger:StockLedgerV2,command:StockCommandV2):StockLedgerV2{return applyCommand(ledger,command,true);}
function summary(ledger:StockLedger,allowV2:false):StockSummary;
function summary(ledger:StockLedgerV2,allowV2:true):StockSummaryV2;
function summary(ledger:StockLedgerV2,allowV2:boolean):StockSummaryV2{
 const state=replay(ledger,allowV2);if(!state.opened)throw new Error('Начальный остаток ещё не задан.');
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

export function stockSummary(ledger:StockLedger):StockSummary{return summary(ledger,false);}
export function stockSummaryV2(ledger:StockLedgerV2):StockSummaryV2{return summary(ledger,true);}
/** Historical aggregate balances from one validated replay, without storing
 * repeated arrays of reservations or reparsing every event prefix. */
export function stockPurchaseBalancesAt(ledger:StockLedgerV2,revisions:ReadonlySet<number>):ReadonlyMap<number,Pick<StockSummaryV2,'availableMilli'|'shortMilli'>>{
 const result=new Map<number,Pick<StockSummaryV2,'availableMilli'|'shortMilli'>>();
 for(const revision of revisions)if(!Number.isSafeInteger(revision)||revision<1||revision>ledger.events.length)throw Error('Некорректная версия склада.');
 replay(ledger,true,(revision,state)=>{if(revisions.has(revision)){if(!state.opened)throw Error('Начальный остаток ещё не задан.');result.set(revision,{availableMilli:Math.max(0,state.physical-state.outstanding),shortMilli:Math.max(0,state.outstanding-state.physical)});}});
 if(result.size!==revisions.size)throw Error('Версия склада не подтверждена.');return result;
}


/** The total is the explicitly agreed, already representable material plan.
 * The caller supplies cumulative output closed by production/unmade
 * cancellation, not shipment of already manufactured output. The delta of
 * cumulative floors conserves that exact total, including the final quantum.
 * No total is rounded here: proposing/correcting/confirming it is a separate step. */
export function plannedMaterialClosure(totalPlanMilli:number,unit:StockUnit,totalOutputMilli:number,closedBeforeMilli:number,closedAfterMilli:number):number{
 if(!PHYSICAL_UNITS.includes(unit))throw new Error('Некорректная единица материала.');
 const quantum=unit==='piece'?1000:1,plan=nonNegativeInteger(totalPlanMilli,'Согласованная норма'),total=positiveInteger(totalOutputMilli,'Выход заказа'),before=nonNegativeInteger(closedBeforeMilli,'Предыдущий объём'),after=nonNegativeInteger(closedAfterMilli,'Закрываемый объём');
 if(plan%quantum!==0||before>after||after>total)throw new Error('Некорректная согласованная норма или закрываемый объём.');
 const plannedUnits=BigInt(plan/quantum),denominator=BigInt(total);
 return Number((plannedUnits*BigInt(after)/denominator-plannedUnits*BigInt(before)/denominator)*BigInt(quantum));
}
