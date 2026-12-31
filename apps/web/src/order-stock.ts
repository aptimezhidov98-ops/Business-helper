import {stockCivilDay} from '../../../packages/domain/src/stock-lots.ts';
import {orderActionFingerprint,type Order,type OrderAction,type OrderCommand,type OrderLine,type Unit} from '../../../packages/domain/src/orders.ts';
import {snapshotCatalogItem,type CatalogItem} from '../../../packages/domain/src/catalog.ts';
import {materialEffects,materialEffectPins,type MaterialEvidence} from './material-order.ts';
import {type StockScope,type StockSource,type StockUnit,type StockLedgerV4,type StockReservation,type StockActionV2,type MaterialReservation} from '../../../packages/domain/src/stock.ts';

// The order's real confirm event owns the immutable scope. Each effect is
// referenced by the existing order operation ID and its actual ledger revision.
export type StockLineBinding={readonly lineId:string;readonly mode:'manual'}|{
 readonly lineId:string;readonly mode:'tracked'|'untracked'|'service'|'non_product'|'unknown';readonly source:StockSource;readonly observedCatalogRevision:number|null;
};
export type StockEffectRef={readonly catalogId:string;readonly revision:number;readonly day?:string};
export type OrderStockMetadata={readonly version:1|2;readonly scope?:readonly StockLineBinding[];readonly effects:readonly StockEffectRef[]};
export const executionAction=(action:OrderAction)=>['fulfill_line','manufacture_line','cancel_line','cancel_all'].includes(action.type);
export type StoredOrderEvent=OrderCommand&{readonly stock?:OrderStockMetadata;readonly executionDay?:string};
export function orderExecutionDay(event:StoredOrderEvent):string|null{return executionAction(event.action)?event.executionDay??event.stock?.effects.find(r=>r.day!==undefined)?.day??null:null;}
export type PlannedStockEffect={readonly scope:StockScope;readonly action:StockActionV2};
export type ExpectedStockEffect=PlannedStockEffect&{readonly opId:string;readonly revision:number;readonly orderRevision:number;readonly day?:string};
export type OrderStockView={readonly state:'draft'|'legacy'|'confirmed';readonly confirmOpId?:string;readonly confirmRevision?:number;
 readonly lines:readonly {readonly binding:StockLineBinding;readonly reservation:StockReservation|null}[];readonly materials?:readonly {readonly catalogId:string;readonly unit:StockUnit;readonly name:string;readonly reservation:MaterialReservation}[]};
export type CatalogEvidence=(catalogId:string,revision:number)=>CatalogItem|null;
const invalid=()=>new Error('История склада и подтверждения заказа не согласованы. Данные не изменены.');
const compare=(a:string,b:string)=>a<b?-1:a>b?1:0;
function exact(value:unknown,keys:readonly string[]):value is Record<string,unknown>{return typeof value==='object'&&value!==null&&!Array.isArray(value)&&Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key));}
function physical(unit:Unit):unit is StockUnit{return unit==='piece'||unit==='kg'||unit==='g'||unit==='liter'||unit==='meter';}
function lineSource(line:OrderLine):StockSource|null{
 const s=line.catalogSnapshot;return s?{businessId:s.businessId,catalogId:s.catalogId,catalogVersion:s.catalogVersion,unit:s.unit}:null;
}
function sameSource(raw:unknown,wanted:StockSource):boolean{
 return exact(raw,['businessId','catalogId','catalogVersion','unit'])&&raw.businessId===wanted.businessId&&raw.catalogId===wanted.catalogId&&raw.catalogVersion===wanted.catalogVersion&&raw.unit===wanted.unit;
}
function linkedMode(line:OrderLine,item:CatalogItem,tracked:boolean):Exclude<StockLineBinding['mode'],'manual'>{
 const source=line.catalogSnapshot!;
 const current=item.active&&item.revision===source.catalogVersion&&item.unit===source.unit&&item.businessId===source.businessId&&item.id===source.catalogId&&
  JSON.stringify(snapshotCatalogItem(item,item.businessId))===JSON.stringify(source);
 if(tracked){
  if(!current||item.kind!=='product'||!physical(item.unit))throw new Error('Выбранный товар склада изменился. Проверьте и явно выберите актуальную позицию.');
  return 'tracked';
 }
 if(!current)return 'unknown';
 if(item.kind==='service')return 'service';
 if(item.kind!=='product')return 'non_product';
 return physical(item.unit)?'untracked':'unknown';
}
export function chooseConfirmStockLine(line:OrderLine,catalog:ReadonlyMap<string,CatalogItem>,tracked:ReadonlySet<string>):StockLineBinding{
 const source=lineSource(line);if(!source)return {lineId:line.id,mode:'manual'};
 const item=catalog.get(source.catalogId);if(!item)throw invalid();
 return {lineId:line.id,mode:linkedMode(line,item,tracked.has(source.catalogId)),source,observedCatalogRevision:item.revision};
}
export function chooseConfirmStockScope(order:Order,catalog:ReadonlyMap<string,CatalogItem>,ledgers:readonly StockLedgerV4[]):StockLineBinding[]{
 const tracked=new Set(ledgers.map(l=>l.scope.catalogId));
 return [...order.lines].sort((a,b)=>compare(a.id,b.id)).map(line=>chooseConfirmStockLine(line,catalog,tracked));
}
/** When the old unchanged source cannot be re-attested, only the separately
 * proven absence of stock permits this unknown decision, never untracked. */
export function unknownConfirmStockScope(order:Order):StockLineBinding[]{
 return [...order.lines].sort((a,b)=>compare(a.id,b.id)).map(line=>{
  const source=lineSource(line);return source?{lineId:line.id,mode:'unknown',source,observedCatalogRevision:null}:{lineId:line.id,mode:'manual'};
 });
}
function checkedScope(order:Order,raw:unknown,lookup?:CatalogEvidence):StockLineBinding[]{
 if(!Array.isArray(raw)||raw.length!==order.lines.length||Object.keys(raw).length!==raw.length)throw invalid();
 const lines=[...order.lines].sort((a,b)=>compare(a.id,b.id));
 const decisions=lines.map<StockLineBinding>((line,i)=>{
  const binding:unknown=raw[i],source=lineSource(line);
  if(!source){if(!exact(binding,['lineId','mode'])||binding.lineId!==line.id||binding.mode!=='manual')throw invalid();return {lineId:line.id,mode:'manual'};}
  if(!exact(binding,['lineId','mode','source','observedCatalogRevision'])||binding.lineId!==line.id||!sameSource(binding.source,source)||
     (binding.mode!=='tracked'&&binding.mode!=='untracked'&&binding.mode!=='service'&&binding.mode!=='non_product'&&binding.mode!=='unknown'))throw invalid();
  if(binding.observedCatalogRevision===null){
   if(binding.mode!=='unknown')throw invalid();return {lineId:line.id,mode:'unknown',source,observedCatalogRevision:null};
  }
  if(typeof binding.observedCatalogRevision!=='number'||!Number.isSafeInteger(binding.observedCatalogRevision)||binding.observedCatalogRevision<source.catalogVersion)throw invalid();
  if(binding.mode!=='unknown'&&binding.observedCatalogRevision!==source.catalogVersion)throw invalid();
  if((binding.mode==='tracked'||binding.mode==='untracked')&&!physical(source.unit))throw invalid();
  if(lookup){const item=lookup(source.catalogId,binding.observedCatalogRevision);if(!item||linkedMode(line,item,binding.mode==='tracked')!==binding.mode)throw invalid();}
  return {lineId:line.id,mode:binding.mode,source,observedCatalogRevision:binding.observedCatalogRevision};
 });
 // One actual confirmation observes a SKU only once. Its explicit ledger
 // either applies to every linked current line of that SKU or to none.
 // A null observation is the distinct whole-confirmation fallback, not an
 // alternative decision for individual lines next to attested ones.
 const observed=new Map<string,{revision:number|null;tracked:boolean}>();let known=false,unattested=false;
 for(const binding of decisions){
  if(binding.mode==='manual')continue;
  const revision=binding.observedCatalogRevision,tracked=binding.mode==='tracked',previous=observed.get(binding.source.catalogId);
  if(previous&&(previous.revision!==revision||previous.tracked!==tracked))throw invalid();
  observed.set(binding.source.catalogId,{revision,tracked});
  if(revision===null)unattested=true;else known=true;
 }
 if(known&&unattested)throw invalid();
 return decisions;
}
/** Derive effects solely from the actual order command and captured scope.
 * No subsequent catalogue edit or later opening can change these decisions. */
export function stockActionsFor(order:Order,action:OrderAction,scope:readonly StockLineBinding[]|undefined):PlannedStockEffect[]{
 if(!scope||!['confirm','fulfill_line','cancel_line','cancel_all'].includes(action.type))return [];
 const tracked=scope.filter((binding):binding is Extract<StockLineBinding,{source:StockSource}>=>binding.mode==='tracked');
 const lines=new Map(order.lines.map(l=>[l.id,l]));
 const groups=new Map<string,{scope:StockScope;lines:{lineId:string;quantityMilli:number;source:StockSource}[]}>();
 for(const binding of tracked){
  const line=lines.get(binding.lineId);if(!line||!physical(binding.source.unit))throw invalid();
  const qty=action.type==='confirm'?line.quantityMilli:action.type==='cancel_all'?line.quantityMilli-line.cancelledMilli-line.fulfilledMilli:
   (action.type==='fulfill_line'||action.type==='cancel_line')&&action.lineId===line.id?action.quantityMilli:0;
  if(!qty)continue;
  const stockScope={businessId:binding.source.businessId,catalogId:binding.source.catalogId,unit:binding.source.unit},group=groups.get(stockScope.catalogId)??{scope:stockScope,lines:[]};
  group.lines.push({lineId:line.id,quantityMilli:qty,source:binding.source});groups.set(stockScope.catalogId,group);
 }
 return [...groups.values()].sort((a,b)=>compare(a.scope.catalogId,b.scope.catalogId)).map(group=>{
  const {scope,lines}=group;lines.sort((a,b)=>compare(a.lineId,b.lineId));
  if(action.type==='confirm')return {scope,action:{type:'reserve',orderId:order.id,lines}};
  if(action.type==='cancel_all')return {scope,action:{type:'cancel_all',orderId:order.id,lines:lines.map(({lineId,quantityMilli})=>({lineId,quantityMilli}))}};
  return {scope,action:{type:action.type==='fulfill_line'?'fulfill':'cancel',orderId:order.id,lineId:lines[0].lineId,quantityMilli:lines[0].quantityMilli}};
 });
}
export function inspectStockEvent(order:Order,event:StoredOrderEvent,previousScope:readonly StockLineBinding[]|undefined,lookup?:CatalogEvidence,materialEvidence?:MaterialEvidence,projected?:Order):{scope:readonly StockLineBinding[]|undefined;metadata?:OrderStockMetadata;effects:ExpectedStockEffect[]}{
 const has=Object.hasOwn(event,'stock'),date=Object.hasOwn(event,'executionDay')?stockCivilDay(event.executionDay):undefined;if(date&&!executionAction(event.action))throw invalid();let scope=previousScope;
 const confirming=event.action.type==='confirm',v2=confirming?event.action.materialPlan!==undefined:order.materialPlan!==undefined&&['manufacture_line','fulfill_line','cancel_line','cancel_all'].includes(event.action.type);
 if(confirming&&has){
  if(!exact(event.stock,['version','scope','effects'])||event.stock.version!==(v2?2:1))throw invalid();scope=checkedScope(order,event.stock.scope,lookup);
 }
 if(v2&&!scope)throw invalid();
 if(v2&&confirming&&event.action.materialPlan&&materialEvidence)materialEvidence(order,event.action.materialPlan,scope!);
 const planned=v2?materialEffects(order,event,scope!,projected):stockActionsFor(order,event.action,scope);
 if(!has){if(planned.length||v2)throw invalid();return {scope,effects:[]};}
 if(!confirming&&((!planned.length&&!v2)||!exact(event.stock,['version','effects'])||event.stock.version!==(v2?2:1)))throw invalid();
 const pins=v2?materialEffectPins(event):null;
 const raw=event.stock?.effects;
 if(!Array.isArray(raw)||raw.length!==planned.length||Object.keys(raw).length!==raw.length)throw invalid();
 const refs:StockEffectRef[]=[],effects:ExpectedStockEffect[]=[];
 for(const [i,plan] of planned.entries()){
  const ref:unknown=raw[i];
  const dated=typeof ref==='object'&&ref!==null&&Object.hasOwn(ref,'day');if(!exact(ref,dated?['catalogId','revision','day']:['catalogId','revision'])||ref.catalogId!==plan.scope.catalogId||typeof ref.revision!=='number'||!Number.isSafeInteger(ref.revision)||ref.revision<2||pins&&pins.get(plan.scope.catalogId)!==ref.revision-1)throw invalid();
  const date=dated?{day:stockCivilDay(ref.day)}:{};refs.push({catalogId:plan.scope.catalogId,revision:ref.revision,...date});effects.push({...plan,opId:event.opId,revision:ref.revision,orderRevision:order.revision+1,...date});
 }
 if(new Set([...refs.flatMap(r=>r.day?[r.day]:[]),...(date?[date]:[])]).size>1)throw invalid();return {scope,metadata:{version:v2?2:1,...(event.action.type==='confirm'?{scope}:{}),effects:refs},effects};
}
export function storedOrderFingerprint(event:StoredOrderEvent,metadata=event.stock):string{
 const action=orderActionFingerprint(event.action);
 const base=metadata===undefined?action:JSON.stringify([metadata.version===2?'stock-v2':'stock-v1',action,metadata]);return event.executionDay===undefined?base:JSON.stringify(['execution-v1',base,stockCivilDay(event.executionDay)]);
}
