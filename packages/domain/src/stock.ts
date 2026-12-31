import {LocationAuthority,StockLocationProjection,normalizeLocationAction,normalizeLocationEvidence,attestLocationPins,type StockLocation,type LocationEnable,type LocationTransfer,type LocationEvidence,type LocationSummary,type LocationAllocation} from './stock-locations.ts';
import {StockCostProjection,costTotal,normalizeStockCostAction,normalizeStockCostEvidence,type StockCostEnable,type StockCostChange,type StockCostEvidence,type StockCostSummary,type StockCostSlice,type CostLotPortion} from './stock-actual-cost.ts';
import {applyLotEvidence,eligibleStockLots,eligibleStockLotsAtDays,lotSummary,normalizeExpiryEnable,normalizeLotEvidence,selectFefo,startLots,stockCivilDay,type StockLot,type StockLotEvidence,type StockExpiryEnable,type StockExpirySummary,type LotProjection} from './stock-lots.ts';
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
export type StockActionV3=StockActionV2|StockExpiryEnable;
export type StockCommandV3=Omit<StockCommandV2,'action'>&{readonly action:StockActionV3;readonly lot?:StockLotEvidence};
export type StockEventV3=Omit<StockEventV2,'action'>&{readonly action:StockActionV3;readonly lot?:StockLotEvidence};
export type StockLedgerV3={readonly scope:StockScope;readonly events:readonly StockEventV3[]};
export type StockActionV4=StockActionV3|StockCostEnable|StockCostChange;
export type StockCommandV4=Omit<StockCommandV3,'action'>&{readonly action:StockActionV4;readonly cost?:StockCostEvidence;readonly executionDay?:string};
export type StockEventV4=Omit<StockEventV3,'action'>&{readonly action:StockActionV4;readonly cost?:StockCostEvidence;readonly executionDay?:string};
export type StockLedgerV4={readonly scope:StockScope;readonly events:readonly StockEventV4[]};
export type StockActionV5=StockActionV4|LocationEnable|LocationTransfer;
export type StockCommandV5=Omit<StockCommandV4,'action'>&{readonly action:StockActionV5;readonly location?:LocationEvidence;readonly directoryRevision?:number};
export type StockEventV5=Omit<StockEventV4,'action'>&{readonly action:StockActionV5;readonly location?:LocationEvidence;readonly directoryRevision?:number};
export type StockLedgerV5={readonly scope:StockScope;readonly events:readonly StockEventV5[]};
export function stockReturnExecutionDay(event:StockEventV5):string|null{return event.action.type==='return'?event.executionDay??event.lot?.day??null:null;}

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
export type StockSummaryV3=StockSummaryV2&{readonly expiry?:StockExpirySummary};
export type StockSummaryV4=StockSummaryV3&{readonly cost?:StockCostSummary};
export type StockSummaryV5=StockSummaryV4&{readonly locations?:LocationSummary};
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
type Projection={opened:boolean;physical:number;eligible?:number;outstanding:number;lines:Map<string,Demand>;orders:Set<string>;operations:Map<string,string>};
const lineKey=(orderId:string,lineId:string)=>orderId+':'+lineId;
const need=(line:Demand)=>material(line)?line.plannedMilli-line.closedMilli-line.cancelledMilli:line.orderedMilli-line.fulfilledMilli-line.cancelledMilli;
function allocated(state:Projection,target:Demand):number{
 let available=state.eligible??state.physical;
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
 if(actual>(state.eligible??state.physical))throw new Error('Расход больше физического остатка.');
 const consumed=sumIntegers([line.consumedMilli,actual]),physical=state.physical-actual;
 let beforeLeft=state.eligible??state.physical,afterLeft=beforeLeft-actual;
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
 return summarize(replay(ledger,allowV2),ledger.events.length);
}
function summarize(state:Projection,revision:number):StockSummaryV2{if(!state.opened)throw new Error('Начальный остаток ещё не задан.');
 let available=state.eligible??state.physical;
 const reservations=[...state.lines.values()].map(line=>{
  const outstandingMilli=need(line),reservedMilli=Math.min(available,outstandingMilli);
  available-=reservedMilli;
  return {...line,outstandingMilli,reservedMilli,shortMilli:outstandingMilli-reservedMilli};
 });
 const reserved=(state.eligible??state.physical)-available;
 return {revision,physicalMilli:state.physical,reservedMilli:reserved,availableMilli:available,
  shortMilli:state.outstanding-reserved,outstandingMilli:state.outstanding,reservations};
}

export function stockSummary(ledger:StockLedger):StockSummary{return summary(ledger,false);}
export function stockSummaryV2(ledger:StockLedgerV5):StockSummaryV2{return summary(ledger as StockLedgerV2,true);}
/** Historical aggregate balances from one validated replay, without storing
 * repeated arrays of reservations or reparsing every event prefix. */
export function stockPurchaseBalancesAt(ledger:StockLedgerV2,revisions:ReadonlySet<number>):ReadonlyMap<number,Pick<StockSummaryV2,'availableMilli'|'shortMilli'>>{
 const result=new Map<number,Pick<StockSummaryV2,'availableMilli'|'shortMilli'>>();
 for(const revision of revisions)if(!Number.isSafeInteger(revision)||revision<1||revision>ledger.events.length)throw Error('Некорректная версия склада.');
 replay(ledger,true,(revision,state)=>{if(revisions.has(revision)){if(!state.opened)throw Error('Начальный остаток ещё не задан.');result.set(revision,{availableMilli:Math.max(0,state.physical-state.outstanding),shortMilli:Math.max(0,state.outstanding-state.physical)});}});
 if(result.size!==revisions.size)throw Error('Версия склада не подтверждена.');return result;
}


type IssuedLot={lot:StockLot;returnableMilli:number};
type ProjectionV3={aggregate:Projection;lots:LotProjection|null;issued:Map<string,Map<string,IssuedLot>>;legacyReturnable:Map<string,number>};
function normalizeV3(scope:StockScope,value:unknown):StockActionV3{return typeof value==='object'&&value!==null&&'type'in value&&value.type==='expiry_enable'?normalizeExpiryEnable(value,scope.unit):normalize(scope,value,true);}
function fingerprintV3(scope:StockScope,opId:string,action:StockActionV3,lot?:StockLotEvidence):string{return JSON.stringify([scope.businessId,scope.catalogId,scope.unit,opId,action,...(lot?[lot]:[])]);}
export function stockCommandFingerprintV3(scope:StockScope,command:StockCommandV3):string{const checked=scopeOf(scope);sameScope(checked,command);return fingerprintV3(checked,id(command.opId),normalizeV3(checked,command.action),Object.hasOwn(command,'lot')?normalizeLotEvidence(command.lot,checked.unit):undefined);}
export function stockLedgerExpiryDay(ledger:StockLedgerV3):string|undefined{const event=ledger.events.at(-1);return event?.action.type==='expiry_enable'?event.action.day:event?.lot?.day;}
function initializeV3():ProjectionV3{return {aggregate:{opened:false,physical:0,outstanding:0,lines:new Map(),orders:new Set(),operations:new Map()},lots:null,issued:new Map(),legacyReturnable:new Map()};}
function recordIssue(state:ProjectionV3,action:{orderId:string;lineId:string},e:StockLotEvidence){const key=lineKey(action.orderId,action.lineId),issued=state.issued.get(key)??new Map<string,IssuedLot>();for(const lot of e.lots){const old=issued.get(lot.id);issued.set(lot.id,{lot:{...lot,quantityMilli:0},returnableMilli:sumIntegers([old?.returnableMilli??0,lot.quantityMilli])});}state.issued.set(key,issued);}
function proveReturn(state:ProjectionV3,action:{orderId:string;lineId:string},e:StockLotEvidence,opId:string){const key=lineKey(action.orderId,action.lineId),issued=state.issued.get(key),legacy=state.legacyReturnable.get(key)??0;let unknown=0;for(const row of e.lots){const old=issued?.get(row.id);if(old){if(old.lot.expiresOn!==row.expiresOn||row.quantityMilli>old.returnableMilli)throw Error('Возврат больше выданного количества партии.');old.returnableMilli-=row.quantityMilli;}else{if(row.expiresOn!==null||row.id!==opId||state.lots?.lots.has(row.id))throw Error('Для старой выдачи без партии допустим только неизвестный срок новой партии операции.');unknown=sumIntegers([unknown,row.quantityMilli]);}}if(unknown>legacy)throw Error('Возврат без партии превышает старую выдачу.');state.legacyReturnable.set(key,legacy-unknown);}
function reduceV3(state:ProjectionV3,scope:StockScope,action:StockActionV3,sequence:number,opId:string,e?:StockLotEvidence){
 const {aggregate}=state;if(action.type==='expiry_enable'){if(!aggregate.opened||state.lots||e)throw Error('Учёт сроков можно включить только один раз для открытого склада.');state.lots=startLots(action,aggregate.physical);for(const [key,line] of aggregate.lines)if(!material(line))state.legacyReturnable.set(key,line.fulfilledMilli-line.returnedMilli);aggregate.eligible=eligibleStockLots(state.lots,action.day);return;}
 if(!state.lots){if(e)throw Error('Сначала включите учёт сроков.');reduce(aggregate,action,sequence);return;}
 if(!e||action.type==='opening')throw Error('Не указаны партии и дата складского действия.');
 aggregate.eligible=eligibleStockLots(state.lots,e.day);
 let kind:StockLotEvidence['kind']='none',qty=0;if(action.type==='intake'||action.type==='purchase_intake'||action.type==='return'){kind='add';qty=action.quantityMilli;}else if(action.type==='adjust'){kind='count';qty=action.physicalMilli;}else if(action.type==='writeoff'||action.type==='fulfill'){kind='take';qty=action.quantityMilli;}else if(action.type==='material_settle'){kind='take';qty=action.actualMilli;}
 if(action.type==='fulfill'||action.type==='material_settle'){const wanted=normalizeLotEvidence({day:e.day,kind:'take',lots:selectFefo(state.lots,e.day,qty)},scope.unit);if(JSON.stringify(wanted)!==JSON.stringify(e))throw Error('Для выдачи или расхода требуется порядок ближайшего срока годности.');}
 if(action.type==='return')proveReturn(state,action,e,opId);
 reduce(aggregate,action,sequence);applyLotEvidence(state.lots,e,kind,qty);if(state.lots.physicalMilli!==aggregate.physical)throw Error('Физический остаток и партии не согласованы.');aggregate.eligible=state.lots.eligibleMilli;if(action.type==='fulfill')recordIssue(state,action,e);
}
function replayV3(ledger:StockLedgerV3,observe?:(revision:number,state:ProjectionV3)=>void):ProjectionV3{
 if(!exact(ledger,['scope','events'])||!Array.isArray(ledger.events)||Object.keys(ledger.events).length!==ledger.events.length)throw Error('Некорректная история склада.');const scope=scopeOf(ledger.scope),state=initializeV3();
 for(const [index,event] of ledger.events.entries()){const hasLot=Object.hasOwn(event,'lot');if(!exact(event,hasLot?['opId','revision','fingerprint','action','lot']:['opId','revision','fingerprint','action'])||event.revision!==index+1)throw Error('Нарушена последовательность операций склада.');const opId=id(event.opId),action=normalizeV3(scope,event.action),lot=hasLot?normalizeLotEvidence(event.lot,scope.unit):undefined,key=fingerprintV3(scope,opId,action,lot);if(state.aggregate.operations.has(opId)||event.fingerprint!==key)throw Error('История операций склада не согласована.');reduceV3(state,scope,action,event.revision,opId,lot);state.aggregate.operations.set(opId,key);observe?.(event.revision,state);}
 return state;
}
export function applyStockCommandV3(ledger:StockLedgerV3,command:StockCommandV3):StockLedgerV3{
 const hasLot=Object.hasOwn(command,'lot');if(!exact(command,hasLot?['businessId','catalogId','unit','opId','expectedRevision','action','lot']:['businessId','catalogId','unit','opId','expectedRevision','action']))throw Error('Некорректная команда склада.');
 const state=replayV3(ledger),scope=scopeOf(ledger.scope);sameScope(scope,command);const opId=id(command.opId),expected=nonNegativeInteger(command.expectedRevision,'Версия склада'),action=normalizeV3(scope,command.action),lot=hasLot?normalizeLotEvidence(command.lot,scope.unit):undefined,key=fingerprintV3(scope,opId,action,lot),previous=state.aggregate.operations.get(opId);
 if(previous!==undefined){if(previous!==key)throw Error('Идентификатор операции склада уже занят другими данными.');return ledger;}
 if(expected!==ledger.events.length)throw Error('Версия склада изменилась. Проверьте текущие данные.');const revision=positiveInteger(ledger.events.length+1,'Версия склада');reduceV3(state,scope,action,revision,opId,lot);return {scope,events:[...ledger.events,{opId,revision,fingerprint:key,action,...(lot?{lot}:{})}]};
}
export function stockSummaryV3(ledger:StockLedgerV5,asOfDay?:string):StockSummaryV3{if(asOfDay!==undefined)stockCivilDay(asOfDay);const state=replayV3(ledger as StockLedgerV3);if(!state.lots)return summarize(state.aggregate,ledger.events.length);const expiry=lotSummary(state.lots,stockCivilDay(asOfDay));state.aggregate.eligible=expiry.eligibleMilli;return {...summarize(state.aggregate,ledger.events.length),expiry};}
export function planStockFefo(ledger:StockLedgerV3,day:string,quantityMilli:number):StockLot[]{const state=replayV3(ledger);if(!state.lots)throw Error('Учёт сроков не включён.');return selectFefo(state.lots,day,quantityMilli);}
export function stockReturnLots(ledger:StockLedgerV3,orderId:string,lineId:string):{lots:StockLot[];legacyMilli:number}|undefined{
 const state=replayV3(ledger);if(!state.lots)return undefined;const key=lineKey(orderId,lineId);return {lots:[...(state.issued.get(key)?.values()??[])].filter(r=>r.returnableMilli>0).map(r=>({...r.lot,quantityMilli:r.returnableMilli})),legacyMilli:state.legacyReturnable.get(key)??0};
}
export type StockBalancePoint={readonly revision:number;readonly day?:string};
export type StockPlanningFacts=Pick<StockSummaryV3,'availableMilli'|'shortMilli'|'reservedMilli'|'outstandingMilli'>;
function planningFacts(eventCount:number,points:readonly StockBalancePoint[],replay:(observe:(revision:number,state:ProjectionV3)=>void)=>void):ReadonlyMap<string,StockPlanningFacts>{
 const grouped=new Map<number,StockBalancePoint[]>(),result=new Map<string,StockPlanningFacts>();for(const p of points){if(!Number.isSafeInteger(p.revision)||p.revision<1||p.revision>eventCount)throw Error('Некорректная версия склада.');const list=grouped.get(p.revision)??[];list.push(p);grouped.set(p.revision,list);}
 replay((revision,state)=>{const list=grouped.get(revision);if(!list)return;const {aggregate,lots}=state;if(!aggregate.opened)throw Error('Начальный остаток ещё не задан.');const quantities=lots?eligibleStockLotsAtDays(lots,list.map(p=>stockCivilDay(p.day))):null;for(const p of list){if(!lots&&p.day!==undefined)throw Error('Дата указана для склада без сроков.');const eligible=quantities?quantities.get(p.day!)!:aggregate.physical,reservedMilli=Math.min(eligible,aggregate.outstanding);result.set(JSON.stringify([p.revision,p.day??null]),{availableMilli:eligible-reservedMilli,shortMilli:aggregate.outstanding-reservedMilli,reservedMilli,outstandingMilli:aggregate.outstanding});}});
 return result;
}
export function stockPlanningFactsAtV3(ledger:StockLedgerV3,points:readonly StockBalancePoint[]):ReadonlyMap<string,StockPlanningFacts>{return planningFacts(ledger.events.length,points,observe=>{replayV3(ledger,observe);});}
export function stockPurchaseBalancesAtV3(ledger:StockLedgerV3,points:readonly StockBalancePoint[]):ReadonlyMap<string,Pick<StockPlanningFacts,'availableMilli'|'shortMilli'>>{return new Map([...stockPlanningFactsAtV3(ledger,points)].map(([key,{availableMilli,shortMilli}])=>[key,{availableMilli,shortMilli}]));}

type ProjectionV4={stock:ProjectionV3;cost:StockCostProjection|null};
function normalizeV4(scope:StockScope,value:unknown):StockActionV4{return typeof value==='object'&&value!==null&&'type'in value&&(value.type==='cost_enable'||value.type==='cost_method')?normalizeStockCostAction(value):normalizeV3(scope,value);}
function costFingerprint(scope:StockScope,opId:string,action:StockActionV4,lot?:StockLotEvidence,cost?:StockCostEvidence,executionDay?:string):string{return JSON.stringify([scope.businessId,scope.catalogId,scope.unit,opId,action,...(lot?[lot]:[]),...(cost?[{cost}]:[]),...(executionDay?[{executionDay}]:[])]);}
function returnExecutionDay(raw:{executionDay?:string},action:StockActionV4,lot?:StockLotEvidence):string|undefined{if(!Object.hasOwn(raw,'executionDay'))return undefined;if(action.type!=='return'||lot)throw Error('Дата физического возврата не согласована.');return stockCivilDay(raw.executionDay);}
export function stockCommandFingerprintV4(scope:StockScope,command:StockCommandV4):string{
 const checked=scopeOf(scope);sameScope(checked,command);const action=normalizeV4(checked,command.action),lot=Object.hasOwn(command,'lot')?normalizeLotEvidence(command.lot,checked.unit):undefined;return costFingerprint(checked,id(command.opId),action,lot,Object.hasOwn(command,'cost')?normalizeStockCostEvidence(command.cost):undefined,returnExecutionDay(command,action,lot));
}
function commandV4(scope:StockScope,command:StockCommandV4){
 const hasLot=Object.hasOwn(command,'lot'),hasCost=Object.hasOwn(command,'cost');if(!exact(command,['businessId','catalogId','unit','opId','expectedRevision','action',...(hasLot?['lot']:[]),...(hasCost?['cost']:[]),...(Object.hasOwn(command,'executionDay')?['executionDay']:[])]))throw Error('Некорректная команда склада.');
 sameScope(scope,command);const opId=id(command.opId),expected=nonNegativeInteger(command.expectedRevision,'Версия склада'),action=normalizeV4(scope,command.action),lot=hasLot?normalizeLotEvidence(command.lot,scope.unit):undefined,cost=hasCost?normalizeStockCostEvidence(command.cost):undefined;const executionDay=returnExecutionDay(command,action,lot);return {opId,expected,action,lot,cost,executionDay,key:costFingerprint(scope,opId,action,lot,cost,executionDay)};
}
function initializeCost(state:ProjectionV3,action:StockCostEnable):StockCostProjection{
 if(!state.aggregate.opened)throw Error('Сначала задайте начальный физический остаток.');
 const result=new StockCostProjection(action.method,state.aggregate.physical,action.totalKopecks);
 for(const [key,line] of state.aggregate.lines){if(material(line))continue;
  if(state.lots){for(const [id,issued] of state.issued.get(key)??[])result.registerUnknown(line.orderId,line.lineId,id,issued.returnableMilli);result.registerUnknown(line.orderId,line.lineId,null,state.legacyReturnable.get(key)??0);}
  else result.registerUnknown(line.orderId,line.lineId,null,line.fulfilledMilli-line.returnedMilli);
 }
 return result;
}
function physicalPortions(action:{quantityMilli:number},lot?:StockLotEvidence):CostLotPortion[]{
 if(!lot)return [{id:null,quantityMilli:action.quantityMilli}];
 return lot.lots.map(l=>({id:l.id,quantityMilli:l.quantityMilli}));
}
function issuePortions(action:{quantityMilli:number},lot?:StockLotEvidence):CostLotPortion[]{
 if(!lot)return physicalPortions(action);return [...lot.lots].sort((a,b)=>stableId(a.expiresOn??'',b.expiresOn??'')||stableId(a.id,b.id)).map(l=>({id:l.id,quantityMilli:l.quantityMilli}));
}
/** Apply costing to the same already validated physical event. All counters
 * in cost projection are transient and checked against the stock aggregate. */
function projectCost(cost:StockCostProjection,action:StockActionV3,lot:StockLotEvidence|undefined,before:number,after:number,acquired:number|null):StockCostEvidence{
 const delta=after-before;let kind:StockCostEvidence['kind']='none',slices:StockCostSlice[]=[];
 if(action.type==='return'){kind='return';slices=cost.returnSlices(action.orderId,action.lineId,physicalPortions(action,lot));cost.acquire(slices);}
 else if(delta>0){kind='acquire';slices=[{quantityMilli:delta,totalKopecks:acquired}];cost.acquire(slices);}
 else if(delta<0){kind='consume';slices=cost.consume(-delta);if(action.type==='fulfill')cost.recordIssue(action.orderId,action.lineId,slices,issuePortions(action,lot));}
 if(cost.quantity!==after)throw Error('Фактическая себестоимость и физический остаток не согласованы.');
 return {method:cost.method,kind,totalKopecks:costTotal(slices)};
}
function reduceV4(state:ProjectionV4,scope:StockScope,action:StockActionV4,revision:number,opId:string,lot?:StockLotEvidence,evidence?:StockCostEvidence){
 if(action.type==='cost_enable'){if(state.cost||lot||evidence)throw Error('Учёт фактической себестоимости уже включён или команда не согласована.');state.cost=initializeCost(state.stock,action);return;}
 if(action.type==='cost_method'){if(!state.cost||lot||evidence)throw Error('Сначала включите фактическую себестоимость.');state.cost.change(action.method);return;}
 const before=state.stock.aggregate.physical;reduceV3(state.stock,scope,action,revision,opId,lot);const after=state.stock.aggregate.physical;
 if(!state.cost){if(evidence){if(action.type!=='opening'||evidence.kind!=='acquire')throw Error('Сначала включите фактическую себестоимость.');state.cost=initializeCost(state.stock,{type:'cost_enable',method:evidence.method,totalKopecks:evidence.totalKopecks});}return;}
 if(!evidence)throw Error('Не указаны данные фактической себестоимости операции.');
 const computed=projectCost(state.cost,action,lot,before,after,evidence.kind==='acquire'?evidence.totalKopecks:null);if(JSON.stringify(computed)!==JSON.stringify(evidence))throw Error('Фактическая себестоимость операции не согласована.');
}
function replayV4(ledger:StockLedgerV4,observe?:(revision:number,state:ProjectionV4)=>void):ProjectionV4{
 if(!exact(ledger,['scope','events'])||!Array.isArray(ledger.events)||Object.keys(ledger.events).length!==ledger.events.length)throw Error('Некорректная история склада.');const scope=scopeOf(ledger.scope),state:ProjectionV4={stock:initializeV3(),cost:null};
 for(const [index,event] of ledger.events.entries()){
  const hasLot=Object.hasOwn(event,'lot'),hasCost=Object.hasOwn(event,'cost');if(!exact(event,['opId','revision','fingerprint','action',...(hasLot?['lot']:[]),...(hasCost?['cost']:[]),...(Object.hasOwn(event,'executionDay')?['executionDay']:[])])||event.revision!==index+1)throw Error('Нарушена последовательность операций склада.');const opId=id(event.opId),action=normalizeV4(scope,event.action),lot=hasLot?normalizeLotEvidence(event.lot,scope.unit):undefined,cost=hasCost?normalizeStockCostEvidence(event.cost):undefined,key=costFingerprint(scope,opId,action,lot,cost,returnExecutionDay(event,action,lot));if(state.stock.aggregate.operations.has(opId)||event.fingerprint!==key)throw Error('История операций склада не согласована.');reduceV4(state,scope,action,event.revision,opId,lot,cost);state.stock.aggregate.operations.set(opId,key);observe?.(event.revision,state);
 }
 return state;
}
export function applyStockCommandV4(ledger:StockLedgerV4,command:StockCommandV4):StockLedgerV4{
 const state=replayV4(ledger),scope=scopeOf(ledger.scope),{opId,expected,action,lot,cost,executionDay,key}=commandV4(scope,command),previous=state.stock.aggregate.operations.get(opId);
 if(previous!==undefined){if(previous!==key)throw Error('Идентификатор операции склада уже занят другими данными.');return ledger;}
 if(expected!==ledger.events.length)throw Error('Версия склада изменилась. Проверьте текущие данные.');const revision=positiveInteger(ledger.events.length+1,'Версия склада');reduceV4(state,scope,action,revision,opId,lot,cost);return {scope,events:[...ledger.events,{opId,revision,fingerprint:key,action,...(lot?{lot}:{}),...(cost?{cost}:{}),...(executionDay?{executionDay}:{})}]};
}
/** Plan evidence before a new operation. Explicit actual cost is only allowed
 * on an acquisition, never on a consumption, return, or administrative event.
 * The committed event retains this exact evidence for idempotent retry. */
export function stockCostEvidenceFor(ledger:StockLedgerV5,command:StockCommandV3,actual?:number|null):StockCostEvidence|undefined{
 const state=replayV4(ledger as StockLedgerV4),scope=scopeOf(ledger.scope),normalized=commandV4(scope,command);if(normalized.expected!==ledger.events.length||state.stock.aggregate.operations.has(normalized.opId)||normalized.action.type==='cost_enable'||normalized.action.type==='cost_method'||normalized.cost)throw Error('Версия склада изменилась. Проверьте текущие данные.');
 const before=state.stock.aggregate.physical;reduceV3(state.stock,scope,normalized.action,normalized.expected+1,normalized.opId,normalized.lot);const after=state.stock.aggregate.physical;
 if(!state.cost){if(actual!==undefined)throw Error('Сначала включите фактическую себестоимость.');return undefined;}
 if(actual!==undefined&&(after<=before||normalized.action.type==='return'))throw Error('Фактическая сумма вводится только для прихода или увеличения остатка.');
 const amount=actual===undefined||actual===null?null:nonNegativeInteger(actual,'Фактическая сумма');return projectCost(state.cost,normalized.action,normalized.lot,before,after,amount);
}
export function stockSummaryV4(ledger:StockLedgerV5,asOfDay?:string):StockSummaryV4{
 if(asOfDay!==undefined)stockCivilDay(asOfDay);const state=replayV4(ledger as StockLedgerV4),stock=state.stock,expiry=stock.lots?lotSummary(stock.lots,stockCivilDay(asOfDay)):undefined;if(expiry)stock.aggregate.eligible=expiry.eligibleMilli;
 return {...summarize(stock.aggregate,ledger.events.length),...(expiry?{expiry}:{}),...(state.cost?{cost:state.cost.summary()}:{})};
}
export function stockLedgerExpiryDayV4(ledger:StockLedgerV4):string|undefined{
 for(let i=ledger.events.length-1;i>=0;i--){const event=ledger.events[i];if(event.action.type==='cost_enable'||event.action.type==='cost_method')continue;return event.action.type==='expiry_enable'?event.action.day:event.lot?.day;}return undefined;
}

export function stockLedgerCostMethod(ledger:StockLedgerV4):import('./stock-actual-cost.ts').StockCostMethod|undefined{
 for(let i=ledger.events.length-1;i>=0;i--){const event=ledger.events[i];if(event.action.type==='cost_enable'||event.action.type==='cost_method')return event.action.method;if(event.cost)return event.cost.method;}return undefined;
}
export function planStockFefoV4(ledger:StockLedgerV4,day:string,quantityMilli:number):StockLot[]{const state=replayV4(ledger).stock;if(!state.lots)throw Error('Учёт сроков не включён.');return selectFefo(state.lots,day,quantityMilli);}
export function stockReturnLotsV4(ledger:StockLedgerV4,orderId:string,lineId:string):{lots:StockLot[];legacyMilli:number}|undefined{
 const state=replayV4(ledger).stock;if(!state.lots)return undefined;const key=lineKey(orderId,lineId);return {lots:[...(state.issued.get(key)?.values()??[])].filter(r=>r.returnableMilli>0).map(r=>({...r.lot,quantityMilli:r.returnableMilli})),legacyMilli:state.legacyReturnable.get(key)??0};
}
export function stockPlanningFactsAtV4(ledger:StockLedgerV4,points:readonly StockBalancePoint[]):ReadonlyMap<string,StockPlanningFacts>{return planningFacts(ledger.events.length,points,observe=>{replayV4(ledger,(revision,state)=>observe(revision,state.stock));});}
export function stockPurchaseBalancesAtV4(ledger:StockLedgerV4,points:readonly StockBalancePoint[]):ReadonlyMap<string,Pick<StockPlanningFacts,'availableMilli'|'shortMilli'>>{return new Map([...stockPlanningFactsAtV4(ledger,points)].map(([key,{availableMilli,shortMilli}])=>[key,{availableMilli,shortMilli}]));}
export function stockActualCostAtV4(ledger:StockLedgerV5,revisions:ReadonlySet<number>):ReadonlyMap<number,StockCostSummary|null>{
 const result=new Map<number,StockCostSummary|null>();for(const rev of revisions)if(!Number.isSafeInteger(rev)||rev<1||rev>ledger.events.length)throw Error('Некорректная версия склада.');replayV4(ledger as StockLedgerV4,(revision,state)=>{if(revisions.has(revision))result.set(revision,state.cost?.summary()??null);});return result;
}
// V5 keeps the complete V4 reducer and fingerprints unchanged for old events.
// A transfer changes only the ephemeral place partition, never stock/cost counters.
type ProjectionV5=ProjectionV4&{locations:StockLocationProjection|null};
function isLocationAction(a:StockActionV5):a is LocationEnable|LocationTransfer{return a.type==='location_enable'||a.type==='location_transfer';}
function commandV5(scope:StockScope,command:StockCommandV5){
 const hasLocation=Object.hasOwn(command,'location'),location=hasLocation?normalizeLocationEvidence(command.location,scope.unit):undefined,hasDirectoryRevision=Object.hasOwn(command,'directoryRevision'),directoryRevision=hasDirectoryRevision?nonNegativeInteger(command.directoryRevision as number,'Версия мест хранения'):undefined;if(hasDirectoryRevision&&!hasLocation&&!isLocationAction(command.action))throw Error('Версия мест без движения мест хранения.');
 if(!exact(command,['businessId','catalogId','unit','opId','expectedRevision','action',...(Object.hasOwn(command,'lot')?['lot']:[]),...(Object.hasOwn(command,'cost')?['cost']:[]),...(Object.hasOwn(command,'executionDay')?['executionDay']:[]),...(hasLocation?['location']:[]),...(hasDirectoryRevision?['directoryRevision']:[])]))throw Error('Некорректная команда склада.');
 if(isLocationAction(command.action)){
  if(hasLocation||Object.hasOwn(command,'lot')||Object.hasOwn(command,'cost')||Object.hasOwn(command,'executionDay'))throw Error('Перемещение места не является приходом, расходом или возвратом.');sameScope(scope,command);
  const opId=id(command.opId),expected=nonNegativeInteger(command.expectedRevision,'Версия склада'),action=normalizeLocationAction(command.action,scope.unit),key=JSON.stringify([scope.businessId,scope.catalogId,scope.unit,opId,action,{locationVersion:1,...(directoryRevision!==undefined?{directoryRevision}:{})}]);return {opId,expected,action,directoryRevision,location:undefined,lot:undefined,cost:undefined,executionDay:undefined,key};
 }
 const {location:_,directoryRevision:__,...base}=command;const normalized=commandV4(scope,base as StockCommandV4),key=location?JSON.stringify([...JSON.parse(normalized.key),{location,...(directoryRevision!==undefined?{directoryRevision}:{})}]):normalized.key;return {...normalized,location,directoryRevision,key};
}
export function stockCommandFingerprintV5(scope:StockScope,command:StockCommandV5):string{return commandV5(scopeOf(scope),command).key;}
function applyLocationEvidence(state:ProjectionV5,action:StockActionV4,location:LocationEvidence|undefined,lot:StockLotEvidence|undefined){
 const {locations,stock}=state;if(!locations){if(location)throw Error('Сначала включите учёт мест хранения.');return;}
 const physical=stock.aggregate.physical,lots=stock.lots?.lots.values()??null;
 if(action.type==='expiry_enable'){if(!location)throw Error('Укажите партии для каждого места хранения.');locations.classify(location);locations.assertAgainst(physical,lots);return;}
 if(action.type==='adjust'){if(!location)throw Error('Укажите место фактического пересчёта.');locations.countPlace(location,stock.lots!==null);locations.assertAgainst(physical,lots);return;}
 const adding=action.type==='intake'||action.type==='purchase_intake'||action.type==='return',taking=action.type==='writeoff'||action.type==='fulfill'||action.type==='material_settle'&&action.actualMilli>0;
 if(adding||taking){if(!location)throw Error('Укажите фактическое место движения товара.');locations.movement(location,adding?'add':'take',action.type==='material_settle'?action.actualMilli:action.quantityMilli,lot?.lots??null);}
 else if(location)throw Error('Места хранения не меняются данной операцией.');locations.assertTotal(physical);
}
function reduceV5(state:ProjectionV5,scope:StockScope,action:StockActionV5,revision:number,opId:string,lot?:StockLotEvidence,cost?:StockCostEvidence,location?:LocationEvidence){
 if(action.type==='location_enable'){if(state.locations||!state.stock.aggregate.opened)throw Error('Учёт мест можно включить только один раз для открытого склада.');state.locations=new StockLocationProjection(state.stock.aggregate.physical,state.stock.lots?.lots.values()??null);return;}
 if(action.type==='location_transfer'){if(!state.locations)throw Error('Сначала включите учёт мест хранения.');state.locations.transfer(action);state.locations.assertTotal(state.stock.aggregate.physical);return;}
 reduceV4(state,scope,action,revision,opId,lot,cost);applyLocationEvidence(state,action,location,lot);
}
function replayV5(ledger:StockLedgerV5,authority:LocationAuthority,observe?:(revision:number,state:ProjectionV5)=>void):ProjectionV5{
 if(!exact(ledger,['scope','events'])||!Array.isArray(ledger.events)||Object.keys(ledger.events).length!==ledger.events.length)throw Error('Некорректная история склада.');const scope=scopeOf(ledger.scope),state:ProjectionV5={stock:initializeV3(),cost:null,locations:null};let directoryRevision=0,archiveIndex=0;
 for(const [index,event] of ledger.events.entries()){
  const {revision,fingerprint,...body}=event;if(!exact(event,['opId','revision','fingerprint','action',...(Object.hasOwn(event,'lot')?['lot']:[]),...(Object.hasOwn(event,'cost')?['cost']:[]),...(Object.hasOwn(event,'executionDay')?['executionDay']:[]),...(Object.hasOwn(event,'location')?['location']:[]),...(Object.hasOwn(event,'directoryRevision')?['directoryRevision']:[])])||revision!==index+1)throw Error('Нарушена последовательность операций склада.');
  const n=commandV5(scope,{...scope,...body,expectedRevision:index});if(state.stock.aggregate.operations.has(n.opId)||fingerprint!==n.key||n.location&&JSON.stringify(n.location)!==JSON.stringify(event.location)||isLocationAction(n.action)&&JSON.stringify(n.action)!==JSON.stringify(event.action))throw Error('История операций склада не согласована.');
  const bearing=!!n.location||isLocationAction(n.action);if(bearing!==(n.directoryRevision!==undefined))throw Error('Отсутствует версия истории мест хранения.');if(n.directoryRevision!==undefined){if(n.directoryRevision<directoryRevision)throw Error('Версия мест хранения не может уменьшаться.');directoryRevision=n.directoryRevision;archiveIndex=authority.advanceArchives(archiveIndex,directoryRevision,id=>state.locations?.occupied(id)??false);}attestLocationPins(isLocationAction(n.action)?n.action:undefined,n.location,authority,false,n.directoryRevision);reduceV5(state,scope,n.action,revision,n.opId,n.lot,n.cost,n.location);state.stock.aggregate.operations.set(n.opId,n.key);observe?.(revision,state);
 }
 authority.advanceArchives(archiveIndex,authority.length,id=>state.locations?.occupied(id)??false);state.locations?.assertAgainst(state.stock.aggregate.physical,state.stock.lots?.lots.values()??null);state.locations?.assertCurrent(authority);return state;
}
export function applyStockCommandV5(ledger:StockLedgerV5,command:StockCommandV5,places:readonly StockLocation[]=[]):StockLedgerV5{
 const scope=scopeOf(ledger.scope),authority=new LocationAuthority(scope.businessId,places),state=replayV5(ledger,authority),bearing=!!command.location||isLocationAction(command.action),priorEvent=ledger.events.find(e=>e.opId===command.opId),stamp=bearing?(priorEvent?priorEvent.directoryRevision:authority.length):undefined;if(Object.hasOwn(command,'directoryRevision')&&command.directoryRevision!==stamp)throw Error('Версия мест хранения изменилась.');const n=commandV5(scope,{...command,...(stamp!==undefined?{directoryRevision:stamp}:{})}),previous=state.stock.aggregate.operations.get(n.opId);
 if(previous!==undefined){if(previous!==n.key||(n.location||isLocationAction(n.action))&&ledger.events.find(e=>e.opId===n.opId)?.revision!==n.expected+1)throw Error('Идентификатор операции склада уже занят другими данными.');return ledger;}
 if(n.expected!==ledger.events.length)throw Error('Версия склада изменилась. Проверьте текущие данные.');const revision=positiveInteger(ledger.events.length+1,'Версия склада');attestLocationPins(isLocationAction(n.action)?n.action:undefined,n.location,authority,true,n.directoryRevision);reduceV5(state,scope,n.action,revision,n.opId,n.lot,n.cost,n.location);state.locations?.assertAgainst(state.stock.aggregate.physical,state.stock.lots?.lots.values()??null);state.locations?.assertCurrent(authority);
 return {scope,events:[...ledger.events,{opId:n.opId,revision,fingerprint:n.key,action:n.action,...(n.lot?{lot:n.lot}:{}),...(n.cost?{cost:n.cost}:{}),...(n.executionDay?{executionDay:n.executionDay}:{}),...(n.location?{location:n.location}:{}),...(n.directoryRevision!==undefined?{directoryRevision:n.directoryRevision}:{})}]};
}
export function stockCostEvidenceForV5(ledger:StockLedgerV5,command:StockCommandV5,places:readonly StockLocation[]=[],actual?:number|null):StockCostEvidence|undefined{
 const scope=scopeOf(ledger.scope),authority=new LocationAuthority(scope.businessId,places),state=replayV5(ledger,authority),n=commandV5(scope,command);if(n.expected!==ledger.events.length||state.stock.aggregate.operations.has(n.opId)||isLocationAction(n.action)||n.action.type==='cost_enable'||n.action.type==='cost_method'||n.cost)throw Error('Версия склада изменилась. Проверьте текущие данные.');attestLocationPins(undefined,n.location,authority,true);
 const before=state.stock.aggregate.physical;reduceV3(state.stock,scope,n.action,n.expected+1,n.opId,n.lot);const after=state.stock.aggregate.physical;applyLocationEvidence(state,n.action,n.location,n.lot);state.locations?.assertAgainst(after,state.stock.lots?.lots.values()??null);state.locations?.assertCurrent(authority);
 if(!state.cost){if(actual!==undefined)throw Error('Сначала включите фактическую себестоимость.');return undefined;}if(actual!==undefined&&(after<=before||n.action.type==='return'))throw Error('Фактическая сумма вводится только для прихода или увеличения остатка.');return projectCost(state.cost,n.action,n.lot,before,after,actual===undefined||actual===null?null:nonNegativeInteger(actual,'Фактическая сумма'));
}
export function stockSummaryV5(ledger:StockLedgerV5,places:readonly StockLocation[]=[],asOfDay?:string):StockSummaryV5{
 if(asOfDay!==undefined)stockCivilDay(asOfDay);const state=replayV5(ledger,new LocationAuthority(ledger.scope.businessId,places)),stock=state.stock,expiry=stock.lots?lotSummary(stock.lots,stockCivilDay(asOfDay)):undefined;if(expiry)stock.aggregate.eligible=expiry.eligibleMilli;return {...summarize(stock.aggregate,ledger.events.length),...(expiry?{expiry}:{}),...(state.cost?{cost:state.cost.summary()}:{}),...(state.locations?{locations:state.locations.summary()}:{})};
}
export function planStockLotsV5(ledger:StockLedgerV5,places:readonly StockLocation[],day:string,quantityMilli:number):StockLot[]{const state=replayV5(ledger,new LocationAuthority(ledger.scope.businessId,places)).stock;if(!state.lots)throw Error('Учёт сроков не включён.');return selectFefo(state.lots,day,quantityMilli);}
export function planStockFefoV5(ledger:StockLedgerV5,places:readonly StockLocation[],day:string,quantityMilli:number):LocationAllocation[]{const authority=new LocationAuthority(ledger.scope.businessId,places),state=replayV5(ledger,authority);if(!state.locations)throw Error('Учёт мест хранения не включён.');stockCivilDay(day);quantity(quantityMilli,scopeOf(ledger.scope),true);return state.stock.lots?state.locations.plan(selectFefo(state.stock.lots,day,quantityMilli),authority):state.locations.planUntracked(quantityMilli,authority);}
export function stockLedgerExpiryDayV5(ledger:StockLedgerV5):string|undefined{for(let i=ledger.events.length-1;i>=0;i--){const event=ledger.events[i];if(isLocationAction(event.action)||event.action.type==='cost_enable'||event.action.type==='cost_method')continue;return event.action.type==='expiry_enable'?event.action.day:event.lot?.day;}return undefined;}
export function stockLedgerCostMethodV5(ledger:StockLedgerV5):import('./stock-actual-cost.ts').StockCostMethod|undefined{for(let i=ledger.events.length-1;i>=0;i--){const event=ledger.events[i];if(event.action.type==='cost_enable'||event.action.type==='cost_method')return event.action.method;if(event.cost)return event.cost.method;}return undefined;}
export function stockReturnLotsV5(ledger:StockLedgerV5,places:readonly StockLocation[],orderId:string,lineId:string):{lots:StockLot[];legacyMilli:number}|undefined{const state=replayV5(ledger,new LocationAuthority(ledger.scope.businessId,places)).stock;if(!state.lots)return undefined;const key=lineKey(orderId,lineId);return {lots:[...(state.issued.get(key)?.values()??[])].filter(r=>r.returnableMilli>0).map(r=>({...r.lot,quantityMilli:r.returnableMilli})),legacyMilli:state.legacyReturnable.get(key)??0};}
export function stockActualCostAtV5(ledger:StockLedgerV5,places:readonly StockLocation[],revisions:ReadonlySet<number>):ReadonlyMap<number,StockCostSummary|null>{const result=new Map<number,StockCostSummary|null>();for(const rev of revisions)if(!Number.isSafeInteger(rev)||rev<1||rev>ledger.events.length)throw Error('Некорректная версия склада.');replayV5(ledger,new LocationAuthority(ledger.scope.businessId,places),(revision,state)=>{if(revisions.has(revision))result.set(revision,state.cost?.summary()??null);});return result;}
export function stockPlanningFactsAtV5(ledger:StockLedgerV5,places:readonly StockLocation[],points:readonly StockBalancePoint[]):ReadonlyMap<string,StockPlanningFacts>{return planningFacts(ledger.events.length,points,observe=>{replayV5(ledger,new LocationAuthority(ledger.scope.businessId,places),(revision,state)=>observe(revision,state.stock));});}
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
