import {minimumQuantity,type StockMinimum,type StockMinimumCommand} from '../../../packages/domain/src/stock-minimum.ts';
import type {DocumentTemplate} from '../../../packages/domain/src/document-template.ts';
import {applyStockCommandV2,createStockLedger,stockActionFingerprint,stockSummaryV2,type StockAction,type StockCommand,type StockEventV2,type StockLedgerV2,type StockSummaryV2,type StockUnit,type StockWriteoffReason} from '../../../packages/domain/src/stock.ts';
import type {MaterialProposal} from './material-order.ts';
import type {DraftComponentDemand} from './component-demand.ts';
import type {CostingSnapshot} from '../../../packages/domain/src/costing.ts';
import type {CatalogItem} from '../../../packages/domain/src/catalog.ts';
import type {Order,Unit} from '../../../packages/domain/src/orders.ts';
import {parseQuantity,sumIntegers} from '../../../packages/domain/src/money.ts';
import {chooseConfirmStockLine,type OrderStockView,type StockLineBinding} from './order-stock.ts';
import type {StockReturnCommand} from './stock-store.ts';
import {formatQuantity,UNITS} from './order-view.ts';

export type StockDirectoryRow={readonly item:CatalogItem;readonly ledger:StockLedgerV2|null;readonly summary:StockSummaryV2|null;readonly minimumMilli?:number};
export type StockDirectorySnapshot={readonly businessId:string;readonly businessName:string;readonly workspaceRevision:number;readonly documentTemplate?:DocumentTemplate;readonly rows:readonly StockDirectoryRow[]};
export type ObservedStockDirectory=StockDirectorySnapshot&{readonly generation:number};
export type DraftStockLine={readonly lineId:string;readonly mode:StockLineBinding['mode']|'unavailable';readonly reservedMilli:number|null;readonly shortMilli:number|null;readonly error?:string};
export type OrderCostingSource={readonly lineId:string;readonly snapshot:CostingSnapshot};
// The order detail view obtains these read-only sources in the same validated snapshot as stock.
export type OrderStockSnapshot={readonly businessId:string;readonly orderId:string;readonly orderRevision:number;readonly view:OrderStockView;readonly costingSources:readonly OrderCostingSource[];readonly componentDemand:DraftComponentDemand|null;readonly materialProposal?:MaterialProposal;readonly preview:readonly DraftStockLine[];readonly ledgerRevisions:readonly {readonly catalogId:string;readonly revision:number}[]};
const physical=(unit:Unit):unit is StockUnit=>unit==='piece'||unit==='kg'||unit==='g'||unit==='liter'||unit==='meter';
const compare=(a:string,b:string)=>a<b?-1:a>b?1:0;
export const stockQty=(n:number,unit:Unit)=>`${formatQuantity(n)} ${UNITS[unit]}`;
export const stockModeLabel:Record<DraftStockLine['mode'],string>={tracked:'Склад отслеживается',untracked:'Учёт не включён, остаток неизвестен',manual:'Ручная позиция, без связи со складом',service:'Услуга, склад не применяется',non_product:'Не складской товар',unknown:'Складская связь не подтверждена',unavailable:'Складская связь требует проверки'};
export function stockDirectoryRows(businessId:string,catalog:readonly CatalogItem[],ledgers:readonly StockLedgerV2[],minimums:readonly StockMinimum[]=[]):StockDirectoryRow[]{
 const byId=new Map(ledgers.map(l=>[l.scope.catalogId,l])),minimumById=new Map(minimums.map(m=>[m.catalogId,m.minimumMilli]));
 if(catalog.some(item=>item.businessId!==businessId)||ledgers.some(l=>l.scope.businessId!==businessId))throw new Error('Склад относится к другому бизнесу.');
 const rows=catalog.filter(item=>item.kind==='product'&&physical(item.unit)).map(item=>{
  const ledger=byId.get(item.id)??null;if(ledger&&ledger.scope.unit!==item.unit)throw new Error('Единицы склада и каталога не совпадают.');
  byId.delete(item.id);const minimumMilli=minimumById.get(item.id);return {item,ledger,summary:ledger?stockSummaryV2(ledger):null,...(ledger&&minimumMilli!==undefined?{minimumMilli}:{})};
 });
 if(byId.size)throw new Error('Не найдена карточка отслеживаемого товара.');
 return rows.sort((a,b)=>a.item.name.localeCompare(b.item.name,'ru')||compare(a.item.id,b.item.id));
}
// Shared within one draft snapshot: a direct sale and component demand for
// the same SKU use the same available balance without replaying its ledger twice.
export function stockAvailability(ledgers:readonly StockLedgerV2[]):(id:string)=>number|null{
 const byId=new Map(ledgers.map(ledger=>[ledger.scope.catalogId,ledger])),memo=new Map<string,number|null>();
 return id=>{if(!memo.has(id)){const ledger=byId.get(id);memo.set(id,ledger?stockSummaryV2(ledger).availableMilli:null);}return memo.get(id)??null;};
}
export function draftStockPreview(order:Order,catalog:ReadonlyMap<string,CatalogItem>,ledgers:readonly StockLedgerV2[],availableFor=stockAvailability(ledgers)):DraftStockLine[]{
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
export type ManualStockMode='opening'|'intake'|'writeoff'|'adjust';
export const stockMovementNames:Record<ManualStockMode,string>={opening:'Включить учёт',intake:'Приход товара',writeoff:'Списание',adjust:'Инвентаризация / пересчёт остатка'};
export type StockMovementIntent={readonly row:StockDirectoryRow;readonly mode:ManualStockMode;readonly opId:string};
export function captureStockMovement(row:StockDirectoryRow,mode:ManualStockMode,opId:string):StockMovementIntent{
 if((row.ledger===null)!==(mode==='opening'))throw new Error('Состояние учёта изменилось. Откройте актуальную карточку.');
 return {row,mode,opId};
}
export function stockMovementCurrent(intent:StockMovementIntent,row:StockDirectoryRow|null):boolean{
 const old=intent.row;return !!row&&row.item.businessId===old.item.businessId&&row.item.id===old.item.id&&row.item.revision===old.item.revision&&row.item.unit===old.item.unit&&
  row.ledger?.events.length===old.ledger?.events.length&&row.ledger?.events.at(-1)?.fingerprint===old.ledger?.events.at(-1)?.fingerprint;
}
function quantity(value:string,allowZero:boolean):number{
 if(allowZero&&/^0+(?:[.,]0{1,3})?$/.test(value.trim()))return 0;
 return parseQuantity(value);
}
export function prepareStockMovement(intent:StockMovementIntent,value:string,reason?:StockWriteoffReason):{command:StockCommand;before:StockSummaryV2|null;after:StockSummaryV2;physicalDeltaMilli:number|null}{
 const {row,mode,opId}=intent,ledger=row.ledger??createStockLedger(row.item),qty=quantity(value,mode==='opening'||mode==='adjust');
 if(reason!==undefined&&(mode!=='writeoff'||reason!=='spoilage'&&reason!=='other'))throw Error('Причина указывается только для списания.');
 const action:StockAction=mode==='adjust'?{type:mode,physicalMilli:qty}:mode==='writeoff'?{type:mode,quantityMilli:qty,...(reason===undefined?{}:{reason})}:{type:mode,quantityMilli:qty};
 const command={...ledger.scope,opId,expectedRevision:ledger.events.length,action};
 const after=stockSummaryV2(applyStockCommandV2(ledger,command));return {command,before:row.summary,after,physicalDeltaMilli:row.summary?after.physicalMilli-row.summary.physicalMilli:null};
}
export function stockReceiptStatus(ledger:StockLedgerV2|null,command:StockCommand):'committed'|'absent'|'conflict'{
 if(!ledger)return 'absent';
 if(ledger.scope.businessId!==command.businessId||ledger.scope.catalogId!==command.catalogId||ledger.scope.unit!==command.unit)throw new Error('Операция относится к другому складу.');
 const receipt=ledger.events.find(event=>event.opId===command.opId);return !receipt?'absent':receipt.fingerprint===stockActionFingerprint(ledger.scope,command.opId,command.action)?'committed':'conflict';
}
export type PhysicalReturnIntent={readonly command:Omit<StockReturnCommand,'quantityMilli'>;readonly maxMilli:number};
export function capturePhysicalReturn(order:Order,snapshot:OrderStockSnapshot,lineId:string,opId:string):PhysicalReturnIntent{
 const selected=snapshot.view.lines.find(row=>row.binding.lineId===lineId);
 if(snapshot.businessId!==order.businessId||snapshot.orderId!==order.id||snapshot.orderRevision!==order.revision||snapshot.view.state!=='confirmed'||!selected||selected.binding.mode!=='tracked'||!selected.reservation)throw new Error('Складская позиция не подтверждена. Проверьте актуальные данные.');
 const {source}=selected.binding,reservation=selected.reservation,line=order.lines.find(l=>l.id===lineId),stock=snapshot.ledgerRevisions.find(l=>l.catalogId===source.catalogId);
 if(!stock||!line||line.unit!==source.unit||source.businessId!==order.businessId||reservation.orderId!==order.id||reservation.lineId!==line.id||!physical(source.unit))throw new Error('Складская связь позиции не согласована.');
 const maxMilli=reservation.fulfilledMilli-reservation.returnedMilli;if(maxMilli<=0)throw new Error('Нет выданного и ещё не возвращённого количества.');
 return {command:{businessId:order.businessId,catalogId:source.catalogId,unit:source.unit,orderId:order.id,lineId,opId,expectedOrderRevision:order.revision,expectedRevision:stock.revision},maxMilli};
}
export function stockReturnCurrent(intent:PhysicalReturnIntent,snapshot:OrderStockSnapshot|null):boolean{
 const c=intent.command;if(!snapshot||snapshot.businessId!==c.businessId||snapshot.orderId!==c.orderId||snapshot.orderRevision!==c.expectedOrderRevision||snapshot.view.state!=='confirmed')return false;
 const row=snapshot.view.lines.find(l=>l.binding.lineId===c.lineId),revision=snapshot.ledgerRevisions.find(l=>l.catalogId===c.catalogId)?.revision;
 return !!row&&row.binding.mode==='tracked'&&row.binding.source.catalogId===c.catalogId&&row.binding.source.businessId===c.businessId&&row.binding.source.unit===c.unit&&!!row.reservation&&row.reservation.fulfilledMilli-row.reservation.returnedMilli===intent.maxMilli&&revision===c.expectedRevision;
}
export function stockReturnReceiptCommand(command:StockReturnCommand):StockCommand{
 return {businessId:command.businessId,catalogId:command.catalogId,unit:command.unit,opId:command.opId,expectedRevision:command.expectedRevision,action:{type:'return',orderId:command.orderId,lineId:command.lineId,quantityMilli:command.quantityMilli,orderRevision:command.expectedOrderRevision}};
}
export function preparePhysicalReturn(intent:PhysicalReturnIntent,snapshot:OrderStockSnapshot|null,value:string):StockReturnCommand{
 if(!stockReturnCurrent(intent,snapshot))throw new Error('Заказ или склад изменился. Откройте возврат заново.');
 const qty=parseQuantity(value);if(qty>intent.maxMilli)throw new Error('Количество больше выданного и ещё не возвращённого.');
 const command={...intent.command,quantityMilli:qty},proof=stockReturnReceiptCommand(command);
 stockActionFingerprint({businessId:proof.businessId,catalogId:proof.catalogId,unit:proof.unit},proof.opId,proof.action);return command;
}
export function stockMovementLabel(event:StockEventV2,unit:Unit):string{
 const action=event.action;if(action.type==='material_settle')return 'Фактический расход: '+stockQty(action.actualMilli,unit)+' · Закрыто нормы: '+stockQty(action.plannedMilli,unit);
 const labels={reserve_v2:'Резерв товаров и материалов',release_v2:'Освобождение резерва',opening:'Начальный остаток',intake:'Приход',purchase_intake:'Приёмка закупки',writeoff:'Списание',adjust:'Инвентаризация / пересчёт остатка',reserve:'Резерв заказа',fulfill:'Выдача по заказу',cancel:'Отмена резерва',cancel_all:'Отмена резерва заказа',return:'Физический возврат'};
 const quantity=action.type==='adjust'?action.physicalMilli:'lines'in action?sumIntegers(action.lines.map(line=>line.quantityMilli)):action.quantityMilli;
 const reason=action.type==='writeoff'&&action.reason?` (${action.reason==='spoilage'?'порча':'прочее'})`:'';return `${labels[action.type]}${reason}: ${stockQty(quantity,unit)}`;
}

export function belowStockMinimum(row:StockDirectoryRow):boolean{return row.summary!==null&&row.minimumMilli!==undefined&&row.summary.availableMilli<row.minimumMilli;}
export function stockMinimumCommand(snapshot:ObservedStockDirectory,row:StockDirectoryRow,value:string):StockMinimumCommand{
 const unit=row.item.unit;if(!row.ledger||!row.summary||!physical(unit))throw Error('Сначала включите складской учёт.');
 const minimumMilli=minimumQuantity(value.trim()===''?0:quantity(value,true),unit);
 return {businessId:snapshot.businessId,catalogId:row.item.id,unit,expectedWorkspaceRevision:snapshot.workspaceRevision,expectedGeneration:snapshot.generation,expectedCatalogRevision:row.item.revision,expectedLedgerRevision:row.ledger.events.length,minimumMilli};
}
