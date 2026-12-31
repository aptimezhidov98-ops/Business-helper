import {applyStockCommand,stockCommandFingerprint,stockCostEvidence,stockLedgerCostMethod,stockSummary} from './stock-engine.ts';
import {systemLocationPin,SYSTEM_LOCATION_NAME,type LocationPin,type LocationEvidence,type LocationPortion,type StockLocation} from '../../../packages/domain/src/stock-locations.ts';
import type {StockCostMethod} from '../../../packages/domain/src/stock-actual-cost.ts';
import type {StockLot,StockLotEvidence} from '../../../packages/domain/src/stock-lots.ts';
import {minimumQuantity,type StockMinimum,type StockMinimumCommand} from '../../../packages/domain/src/stock-minimum.ts';
import type {DocumentTemplate} from '../../../packages/domain/src/document-template.ts';
import {createStockLedger,stockActionFingerprint,type StockAction,type StockCommand,type StockCommandV5,type StockEventV5,type StockLedgerV5,type StockSummaryV5,type StockUnit,type StockWriteoffReason} from '../../../packages/domain/src/stock.ts';
import type {MaterialProposal} from './material-order.ts';
import type {DraftComponentDemand} from './component-demand.ts';
import type {CostingSnapshot} from '../../../packages/domain/src/costing.ts';
import type {CatalogItem} from '../../../packages/domain/src/catalog.ts';
import {orderSummary,type Order,type Unit} from '../../../packages/domain/src/orders.ts';
import {parseQuantity,sumIntegers,formatMoney} from '../../../packages/domain/src/money.ts';
import {chooseConfirmStockLine,type OrderStockView,type StockLineBinding} from './order-stock.ts';
import type {StockReturnCommand,LocalStockCommand} from './stock-store.ts';
import {formatQuantity,UNITS} from './order-view.ts';

export type StockDirectoryRow={readonly item:CatalogItem;readonly ledger:StockLedgerV5|null;readonly summary:StockSummaryV5|null;readonly minimumMilli?:number;readonly places?:readonly StockLocation[];readonly generation?:number};
export type StockDirectorySnapshot={readonly businessId:string;readonly businessName:string;readonly workspaceRevision:number;readonly documentTemplate?:DocumentTemplate;readonly rows:readonly StockDirectoryRow[]};
export type ObservedStockDirectory=StockDirectorySnapshot&{readonly generation:number;readonly asOfDay?:string;readonly locationDirectory?:readonly StockLocation[]};
export type DraftStockLine={readonly lineId:string;readonly mode:StockLineBinding['mode']|'unavailable';readonly reservedMilli:number|null;readonly shortMilli:number|null;readonly error?:string};
export type OrderCostingSource={readonly lineId:string;readonly snapshot:CostingSnapshot};
// The order detail view obtains these read-only sources in the same validated snapshot as stock.
export type OrderStockSnapshot={readonly businessId:string;readonly orderId:string;readonly orderRevision:number;readonly bonusGeneration?:number;readonly view:OrderStockView;readonly costingSources:readonly OrderCostingSource[];readonly componentDemand:DraftComponentDemand|null;readonly materialProposal?:MaterialProposal;readonly preview:readonly DraftStockLine[];readonly ledgerRevisions:readonly {readonly catalogId:string;readonly revision:number}[];readonly actualCost?:OrderActualStockCost;readonly expiryDay?:string;readonly expiryReturns?:readonly {lineId:string;day:string;lots:readonly StockLot[];legacyMilli:number}[];readonly locationOptions?:{readonly directoryRevision:number;readonly generation:number;readonly places:readonly StockLocation[];readonly catalogIds:readonly string[]}};
export type OrderActualStockCost={readonly consumedKopecks:number|null;readonly returnedKopecks:number|null;readonly stockMarginKopecks:number|null};
// Only immutable ledger consumption/return movements count. A manufactured
// line has material_settle events, not a second implicit issue of its output.
export function orderActualStockCost(order:Order,view:OrderStockView,ledgers:readonly StockLedgerV5[]):OrderActualStockCost|undefined{
 if(view.state!=='confirmed')return undefined;let consumed=0n,returned=0n,unknownConsumed=false,unknownReturned=false,hasProof=false,hasReturn=false;
 for(const ledger of ledgers)for(const e of ledger.events){const a=e.action;if(!('orderId'in a)||a.orderId!==order.id||a.type!=='fulfill'&&a.type!=='material_settle'&&a.type!=='return'||a.type==='material_settle'&&a.actualMilli===0)continue;const amount=e.cost?.totalKopecks??null;if(e.cost)hasProof=true;if(a.type==='return'){hasReturn=true;if(amount===null)unknownReturned=true;else returned+=BigInt(amount);}else{if(amount===null)unknownConsumed=true;else consumed+=BigInt(amount);}}
 if(!hasProof)return undefined;const bounded=(n:bigint)=>n<=BigInt(Number.MAX_SAFE_INTEGER)&&n>=BigInt(Number.MIN_SAFE_INTEGER)?Number(n):null,consumedKopecks=unknownConsumed?null:bounded(consumed),returnedKopecks=unknownReturned?null:bounded(returned);
 const revenue=orderSummary(order).recognizedRevenue,completeDirect=!order.materialPlan&&!hasReturn&&order.lines.some(l=>l.fulfilledMilli>0)&&order.lines.every(l=>l.fulfilledMilli+l.cancelledMilli===l.quantityMilli&&(l.fulfilledMilli===0||view.lines.some(r=>r.binding.lineId===l.id&&r.binding.mode==='tracked'&&r.reservation?.fulfilledMilli===l.fulfilledMilli)));
 return {consumedKopecks,returnedKopecks,stockMarginKopecks:completeDirect&&consumedKopecks!==null&&revenue!==null?bounded(BigInt(revenue)-BigInt(consumedKopecks)):null};
}
const physical=(unit:Unit):unit is StockUnit=>unit==='piece'||unit==='kg'||unit==='g'||unit==='liter'||unit==='meter';
const compare=(a:string,b:string)=>a<b?-1:a>b?1:0;
export const stockQty=(n:number,unit:Unit)=>`${formatQuantity(n)} ${UNITS[unit]}`;
export const stockModeLabel:Record<DraftStockLine['mode'],string>={tracked:'Склад отслеживается',untracked:'Учёт не включён, остаток неизвестен',manual:'Ручная позиция, без связи со складом',service:'Услуга, склад не применяется',non_product:'Не складской товар',unknown:'Складская связь не подтверждена',unavailable:'Складская связь требует проверки'};
export function stockDirectoryRows(businessId:string,catalog:readonly CatalogItem[],ledgers:readonly StockLedgerV5[],minimums:readonly StockMinimum[]=[],day?:string,places:readonly StockLocation[]=[]):StockDirectoryRow[]{
 const byId=new Map(ledgers.map(l=>[l.scope.catalogId,l])),minimumById=new Map(minimums.map(m=>[m.catalogId,m.minimumMilli]));
 if(catalog.some(item=>item.businessId!==businessId)||ledgers.some(l=>l.scope.businessId!==businessId))throw new Error('Склад относится к другому бизнесу.');
 const rows=catalog.filter(item=>item.kind==='product'&&physical(item.unit)).map(item=>{
  const ledger=byId.get(item.id)??null;if(ledger&&ledger.scope.unit!==item.unit)throw new Error('Единицы склада и каталога не совпадают.');
  byId.delete(item.id);const minimumMilli=minimumById.get(item.id);return {item,ledger,summary:ledger?stockSummary(ledger,day,places):null,...(ledger&&minimumMilli!==undefined?{minimumMilli}:{}),...(places.length?{places}:{})};
 });
 if(byId.size)throw new Error('Не найдена карточка отслеживаемого товара.');
 return rows.sort((a,b)=>a.item.name.localeCompare(b.item.name,'ru')||compare(a.item.id,b.item.id));
}
// Shared within one draft snapshot: a direct sale and component demand for
// the same SKU use the same available balance without replaying its ledger twice.
export function stockAvailability(ledgers:readonly StockLedgerV5[],day?:string,places:readonly StockLocation[]=[]):(id:string)=>number|null{
 const byId=new Map(ledgers.map(ledger=>[ledger.scope.catalogId,ledger])),memo=new Map<string,number|null>();
 return id=>{if(!memo.has(id)){const ledger=byId.get(id);memo.set(id,ledger?stockSummary(ledger,day,places).availableMilli:null);}return memo.get(id)??null;};
}
export function draftStockPreview(order:Order,catalog:ReadonlyMap<string,CatalogItem>,ledgers:readonly StockLedgerV5[],availableFor=stockAvailability(ledgers)):DraftStockLine[]{
 const tracked=new Map(ledgers.map(l=>[l.scope.catalogId,l])),ids=new Set(tracked.keys()),available=new Map<string,number>();
 return [...order.lines].sort((a,b)=>compare(a.id,b.id)).map(line=>{
  try{
   const binding=chooseConfirmStockLine(line,catalog,ids);if(binding.mode!=='tracked')return {lineId:line.id,mode:binding.mode,reservedMilli:null,shortMilli:null};
   const id=binding.source.catalogId,stock=available.get(id)??availableFor(id);if(stock===null)throw new Error('Складская связь не проверена.');
   const reservedMilli=Math.min(stock,line.quantityMilli);
   available.set(id,stock-reservedMilli);return {lineId:line.id,mode:'tracked',reservedMilli,shortMilli:line.quantityMilli-reservedMilli};
  }catch(e){return {lineId:line.id,mode:'unavailable',reservedMilli:null,shortMilli:null,error:e instanceof Error?e.message:'Складская связь не проверена.'};}
 });
}
export type ManualStockMode='opening'|'intake'|'writeoff'|'adjust'|'expiry_enable'|'cost_enable'|'cost_method'|'location_enable'|'location_transfer';
export const stockMovementNames:Record<ManualStockMode,string>={opening:'Включить учёт',intake:'Приход товара',writeoff:'Списание',adjust:'Инвентаризация / пересчёт остатка',expiry_enable:'Включить учёт сроков годности',cost_enable:'Включить фактическую себестоимость',cost_method:'Изменить метод себестоимости',location_enable:'Включить учёт мест хранения',location_transfer:'Переместить товар'};
export type StockMovementIntent={readonly row:StockDirectoryRow;readonly mode:ManualStockMode;readonly opId:string};
export function captureStockMovement(row:StockDirectoryRow,mode:ManualStockMode,opId:string):StockMovementIntent{
 if((row.ledger===null)!==(mode==='opening')||mode==='expiry_enable'&&row.summary?.expiry||mode==='cost_enable'&&row.summary?.cost||mode==='cost_method'&&(!row.summary?.cost||row.summary.physicalMilli!==0)||mode==='location_enable'&&!!row.summary?.locations||mode==='location_transfer'&&!row.summary?.locations)throw new Error('Состояние учёта изменилось. Откройте актуальную карточку.');
 return {row,mode,opId};
}
export function stockMovementCurrent(intent:StockMovementIntent,row:StockDirectoryRow|null):boolean{
 const old=intent.row;return !!row&&row.item.businessId===old.item.businessId&&row.item.id===old.item.id&&row.item.revision===old.item.revision&&row.item.unit===old.item.unit&&
  row.summary?.expiry?.day===old.summary?.expiry?.day&&row.ledger?.events.length===old.ledger?.events.length&&row.ledger?.events.at(-1)?.fingerprint===old.ledger?.events.at(-1)?.fingerprint&&JSON.stringify(row.places??[])===JSON.stringify(old.places??[]);
}
function quantity(value:string,allowZero:boolean):number{
 if(allowZero&&/^0+(?:[.,]0{1,3})?$/.test(value.trim()))return 0;
 return parseQuantity(value);
}
export function currentStockPlaces(history:readonly StockLocation[]=[]){const latest=new Map(history.map(p=>[p.id,p]));return [{...systemLocationPin,name:SYSTEM_LOCATION_NAME},...[...latest.values()].filter(p=>!p.archived)];}
export const stockPlaceKey=(p:LocationPin)=>p.id+':'+p.revision;
export function stockPlacePin(row:StockDirectoryRow,key:string):LocationPin{const found=currentStockPlaces(row.places).find(p=>stockPlaceKey(p)===key);if(!found)throw Error('Выберите актуальное фактическое место хранения.');return {id:found.id,revision:found.revision};}
export type MovementPlaces={place?:string;to?:string;classify?:Readonly<Record<string,string>>};
export function prepareStockMovement(intent:StockMovementIntent,value:string,reason?:StockWriteoffReason,lot?:StockLotEvidence,actualKopecks?:number|null,method?:StockCostMethod,places?:MovementPlaces):{command:LocalStockCommand;before:StockSummaryV5|null;after:StockSummaryV5;physicalDeltaMilli:number|null}{
 const {row,mode,opId}=intent,ledger=row.ledger??createStockLedger(row.item);
 if(mode==='cost_enable'||mode==='cost_method'){if(!method)throw Error('Выберите метод фактической себестоимости.');const action=mode==='cost_enable'?{type:mode,method,totalKopecks:row.summary?.physicalMilli===0?actualKopecks??0:actualKopecks??null}:{type:mode,method},command:StockCommandV5={...ledger.scope,opId,expectedRevision:ledger.events.length,action};return {command,before:row.summary,after:stockSummary(applyStockCommand(ledger,command,row.places),row.summary?.expiry?.day,row.places),physicalDeltaMilli:0};}
 if(mode==='location_enable'||mode==='location_transfer'){
  const action=mode==='location_enable'?{type:mode}:{type:mode,from:stockPlacePin(row,places?.place??''),to:stockPlacePin(row,places?.to??''),portions:lot?lot.lots.map(l=>({lotId:l.id,quantityMilli:l.quantityMilli})):[{lotId:null,quantityMilli:quantity(value,false)}]};
  const command:StockCommandV5={...ledger.scope,opId,expectedRevision:ledger.events.length,action,directoryRevision:row.places?.length??0};const after=stockSummary(applyStockCommand(ledger,command,row.places),row.summary?.expiry?.day,row.places);return {command:{...command,expectedGeneration:row.generation},before:row.summary,after,physicalDeltaMilli:0};
 }
 let qty=quantity(value,mode==='opening'||mode==='adjust'||mode==='expiry_enable');
 let location:LocationEvidence|undefined;
 const partition=row.summary?.locations?.rows;
 if(partition&&mode==='expiry_enable'&&lot){location={kind:'classify',rows:lot.lots.filter(l=>l.quantityMilli>0).map(l=>({place:stockPlacePin(row,places?.classify?.[l.id]??''),lotId:l.id,quantityMilli:l.quantityMilli}))};}
 if(partition&&['intake','writeoff','adjust'].includes(mode)){
  const place=stockPlacePin(row,places?.place??''),others=partition.filter(r=>r.placeId!==place.id),portions:LocationPortion[]=lot?lot.lots.map(l=>({lotId:l.id,quantityMilli:l.quantityMilli})):[{lotId:null,quantityMilli:qty}];
  if(mode==='adjust'){location={kind:'count',place,portions};qty=sumIntegers([qty,...others.map(r=>r.quantityMilli)]);if(lot){const global=new Map(lot.lots.map(l=>[l.id,l]));for(const r of others){const prior=global.get(r.lotId!),old=row.summary?.expiry?.lots.find(l=>l.id===r.lotId);if(!old)throw Error('Партия другого места недоступна.');global.set(old.id,{...old,quantityMilli:sumIntegers([prior?.quantityMilli??0,r.quantityMilli])});}lot={...lot,lots:[...global.values()]};}}
  else location={kind:mode==='intake'?'add':'take',rows:portions.map(p=>({...p,place}))};
 }
 const locationProof=location?{location,directoryRevision:row.places?.length??0}:{};
 if(mode==='expiry_enable'){if(!lot||lot.kind!=='count'||!row.ledger)throw Error('Разделите фактический остаток по срокам годности.');const base={...ledger.scope,opId,expectedRevision:ledger.events.length,action:{type:'expiry_enable' as const,day:lot.day,lots:lot.lots},...locationProof},cost=stockLedgerCostMethod(ledger)?stockCostEvidence(ledger,base,undefined,row.places):undefined,command={...base,...(cost?{cost}:{})};const after=stockSummary(applyStockCommand(ledger,command,row.places),lot.day,row.places);return {command:location?{...command,expectedGeneration:row.generation}:command,before:row.summary,after,physicalDeltaMilli:0};}
 if(reason!==undefined&&(mode!=='writeoff'||reason!=='spoilage'&&reason!=='other'))throw Error('Причина указывается только для списания.');
 const action:StockAction=mode==='adjust'?{type:mode,physicalMilli:qty}:mode==='writeoff'?{type:mode,quantityMilli:qty,...(reason===undefined?{}:{reason})}:{type:mode,quantityMilli:qty};
 const base={...ledger.scope,opId,expectedRevision:ledger.events.length,action,...(lot?{lot}:{}),...locationProof},cost=mode==='opening'&&method?{method,kind:'acquire' as const,totalKopecks:qty===0?actualKopecks??0:actualKopecks??null}:stockLedgerCostMethod(ledger)||actualKopecks!==undefined?stockCostEvidence(ledger,base,actualKopecks,row.places):undefined,command={...base,...(cost?{cost}:{})};
 const after=stockSummary(applyStockCommand(ledger,command,row.places),row.summary?.expiry?.day,row.places);return {command:location?{...command,expectedGeneration:row.generation}:command,before:row.summary,after,physicalDeltaMilli:row.summary?after.physicalMilli-row.summary.physicalMilli:null};
}
export function stockReceiptStatus(ledger:StockLedgerV5|null,original:LocalStockCommand):'committed'|'absent'|'conflict'{
 const {expectedGeneration:_,...command}=original;
 if(!ledger)return 'absent';
 if(ledger.scope.businessId!==command.businessId||ledger.scope.catalogId!==command.catalogId||ledger.scope.unit!==command.unit)throw new Error('Операция относится к другому складу.');
 const receipt=ledger.events.find(event=>event.opId===command.opId);return !receipt?'absent':receipt.fingerprint===stockCommandFingerprint(ledger.scope,{...command,...(receipt.directoryRevision!==undefined&&command.directoryRevision===undefined?{directoryRevision:receipt.directoryRevision}:{}),...(command.action.type==='return'?{...(!command.cost&&receipt.cost?{cost:receipt.cost}:{}),...(!command.executionDay&&receipt.executionDay?{executionDay:receipt.executionDay}:{})}:{})})?'committed':'conflict';
}
export type PhysicalReturnIntent={readonly command:Omit<StockReturnCommand,'quantityMilli'>;readonly maxMilli:number;readonly locations?:{readonly directoryRevision:number;readonly generation:number;readonly places:readonly StockLocation[]};readonly expiry?:{day:string;lots:readonly StockLot[];legacyMilli:number}};
export function capturePhysicalReturn(order:Order,snapshot:OrderStockSnapshot,lineId:string,opId:string):PhysicalReturnIntent{
 const selected=snapshot.view.lines.find(row=>row.binding.lineId===lineId);
 if(snapshot.businessId!==order.businessId||snapshot.orderId!==order.id||snapshot.orderRevision!==order.revision||snapshot.view.state!=='confirmed'||!selected||selected.binding.mode!=='tracked'||!selected.reservation)throw new Error('Складская позиция не подтверждена. Проверьте актуальные данные.');
 const {source}=selected.binding,reservation=selected.reservation,line=order.lines.find(l=>l.id===lineId),stock=snapshot.ledgerRevisions.find(l=>l.catalogId===source.catalogId);
 if(!stock||!line||line.unit!==source.unit||source.businessId!==order.businessId||reservation.orderId!==order.id||reservation.lineId!==line.id||!physical(source.unit))throw new Error('Складская связь позиции не согласована.');
 const maxMilli=reservation.fulfilledMilli-reservation.returnedMilli;if(maxMilli<=0)throw new Error('Нет выданного и ещё не возвращённого количества.');
 return {command:{businessId:order.businessId,catalogId:source.catalogId,unit:source.unit,orderId:order.id,lineId,opId,expectedOrderRevision:order.revision,expectedRevision:stock.revision},maxMilli,...(snapshot.locationOptions?.catalogIds.includes(source.catalogId)?{locations:{directoryRevision:snapshot.locationOptions.directoryRevision,generation:snapshot.locationOptions.generation,places:snapshot.locationOptions.places}}:{}),...(snapshot.expiryReturns?.find(r=>r.lineId===lineId)?{expiry:snapshot.expiryReturns.find(r=>r.lineId===lineId)!}:{})};
}
export function stockReturnCurrent(intent:PhysicalReturnIntent,snapshot:OrderStockSnapshot|null):boolean{
 const c=intent.command;if(!snapshot||snapshot.businessId!==c.businessId||snapshot.orderId!==c.orderId||snapshot.orderRevision!==c.expectedOrderRevision||snapshot.view.state!=='confirmed')return false;
 const row=snapshot.view.lines.find(l=>l.binding.lineId===c.lineId),revision=snapshot.ledgerRevisions.find(l=>l.catalogId===c.catalogId)?.revision;
 return !!row&&row.binding.mode==='tracked'&&row.binding.source.catalogId===c.catalogId&&row.binding.source.businessId===c.businessId&&row.binding.source.unit===c.unit&&!!row.reservation&&row.reservation.fulfilledMilli-row.reservation.returnedMilli===intent.maxMilli&&revision===c.expectedRevision&&intent.expiry?.day===snapshot.expiryReturns?.find(r=>r.lineId===c.lineId)?.day&&intent.locations?.directoryRevision===(snapshot.locationOptions?.catalogIds.includes(c.catalogId)?snapshot.locationOptions.directoryRevision:undefined)&&intent.locations?.generation===(snapshot.locationOptions?.catalogIds.includes(c.catalogId)?snapshot.locationOptions.generation:undefined);
}
export function stockReturnReceiptCommand(command:StockReturnCommand):StockCommandV5{
 return {businessId:command.businessId,catalogId:command.catalogId,unit:command.unit,opId:command.opId,expectedRevision:command.expectedRevision,action:{type:'return',orderId:command.orderId,lineId:command.lineId,quantityMilli:command.quantityMilli,orderRevision:command.expectedOrderRevision},...(command.lot?{lot:command.lot}:{}),...(command.location?{location:command.location,directoryRevision:command.directoryRevision}:{})};
}
export function preparePhysicalReturn(intent:PhysicalReturnIntent,snapshot:OrderStockSnapshot|null,value:string,lot?:StockLotEvidence,placeKey?:string):StockReturnCommand{
 if(!stockReturnCurrent(intent,snapshot))throw new Error('Заказ или склад изменился. Откройте возврат заново.');
 const qty=parseQuantity(value);if(qty>intent.maxMilli)throw new Error('Количество больше выданного и ещё не возвращённого.');
 const place=intent.locations?[systemLocationPin,...intent.locations.places].find(p=>stockPlaceKey(p)===placeKey):undefined;if(intent.locations&&!place)throw Error('Выберите фактическое место возврата.');const pin=place?{id:place.id,revision:place.revision}:undefined,location:LocationEvidence|undefined=pin?{kind:'add',rows:lot?lot.lots.map(l=>({place:pin,lotId:l.id,quantityMilli:l.quantityMilli})):[{place:pin,lotId:null,quantityMilli:qty}]}:undefined;const command={...intent.command,quantityMilli:qty,...(lot?{lot}:{}),...(location?{location,directoryRevision:intent.locations!.directoryRevision,expectedGeneration:intent.locations!.generation}:{})},proof=stockReturnReceiptCommand(command);
 stockCommandFingerprint({businessId:proof.businessId,catalogId:proof.catalogId,unit:proof.unit},proof);return command;
}
export const stockCostMethodLabel=(method:StockCostMethod)=>method==='average'?'Средневзвешенная':'FIFO';
export function stockMovementLabel(event:StockEventV5,unit:Unit,places:readonly StockLocation[]=[]):string{
 const action=event.action;if(action.type==='location_enable')return 'Учёт мест хранения включён';if(action.type==='location_transfer')return 'Перемещение между местами: '+(places.find(p=>p.id===action.from.id&&p.revision===action.from.revision)?.name??(action.from.id===systemLocationPin.id?SYSTEM_LOCATION_NAME:action.from.id))+' → '+(places.find(p=>p.id===action.to.id&&p.revision===action.to.revision)?.name??(action.to.id===systemLocationPin.id?SYSTEM_LOCATION_NAME:action.to.id))+' · '+stockQty(sumIntegers(action.portions.map(p=>p.quantityMilli)),unit);const actual=event.cost&&event.cost.kind!=='none'?' · Фактическая себестоимость: '+(event.cost.totalKopecks===null?'Неизвестна':formatMoney(event.cost.totalKopecks)):'';if(action.type==='cost_enable')return 'Учёт фактической себестоимости включён: '+stockCostMethodLabel(action.method)+' · '+(action.totalKopecks===null?'Неизвестна':formatMoney(action.totalKopecks));if(action.type==='cost_method')return 'Изменён метод фактической себестоимости: '+stockCostMethodLabel(action.method);const labelsLots=(lots:readonly StockLot[])=>lots.length?' · партии: '+lots.map(l=>l.id.slice(0,8)+' '+(l.expiresOn??'срок неизвестен')+' '+stockQty(l.quantityMilli,unit)).join('; '):'',evidence=event.lot?labelsLots(event.lot.lots):'';if(action.type==='expiry_enable')return 'Учёт сроков годности включён: '+action.day+labelsLots(action.lots);if(action.type==='material_settle')return 'Фактический расход: '+stockQty(action.actualMilli,unit)+' · Закрыто нормы: '+stockQty(action.plannedMilli,unit)+evidence+actual;
 const labels={reserve_v2:'Резерв товаров и материалов',release_v2:'Освобождение резерва',opening:'Начальный остаток',intake:'Приход',purchase_intake:'Приёмка закупки',writeoff:'Списание',adjust:'Инвентаризация / пересчёт остатка',reserve:'Резерв заказа',fulfill:'Выдача по заказу',cancel:'Отмена резерва',cancel_all:'Отмена резерва заказа',return:'Физический возврат'};
 const quantity=action.type==='adjust'?action.physicalMilli:'lines'in action?sumIntegers(action.lines.map(line=>line.quantityMilli)):action.quantityMilli;
 const reason=action.type==='writeoff'&&action.reason?` (${action.reason==='spoilage'?'порча':'прочее'})`:'';return `${labels[action.type]}${reason}: ${stockQty(quantity,unit)}${evidence}${actual}`;
}

export function belowStockMinimum(row:StockDirectoryRow):boolean{return row.summary!==null&&row.minimumMilli!==undefined&&row.summary.availableMilli<row.minimumMilli;}
export function stockMinimumCommand(snapshot:ObservedStockDirectory,row:StockDirectoryRow,value:string):StockMinimumCommand{
 const unit=row.item.unit;if(!row.ledger||!row.summary||!physical(unit))throw Error('Сначала включите складской учёт.');
 const minimumMilli=minimumQuantity(value.trim()===''?0:quantity(value,true),unit);
 return {businessId:snapshot.businessId,catalogId:row.item.id,unit,expectedWorkspaceRevision:snapshot.workspaceRevision,expectedGeneration:snapshot.generation,expectedCatalogRevision:row.item.revision,expectedLedgerRevision:row.ledger.events.length,minimumMilli};
}
