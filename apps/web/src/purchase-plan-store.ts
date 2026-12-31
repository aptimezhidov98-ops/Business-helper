import {stockPurchaseBalancesAt,stockCommandFingerprint} from './stock-engine.ts';
import {normalizeLocationEvidence,type LocationEvidence,type StockLocation} from '../../../packages/domain/src/stock-locations.ts';
import {normalizeStockCostEvidence,type StockCostEvidence,type StockCostMethod} from '../../../packages/domain/src/stock-actual-cost.ts';
import {normalizeLotEvidence,stockCivilDay,type StockLotEvidence} from '../../../packages/domain/src/stock-lots.ts';
import {minimumQuantity} from '../../../packages/domain/src/stock-minimum.ts';
import {nonNegativeInteger,positiveInteger,sumIntegers} from '../../../packages/domain/src/money.ts';
import {type StockBalancePoint,type StockLedgerV5,type StockUnit,type StockSummaryV2} from '../../../packages/domain/src/stock.ts';
import type {CatalogItem} from '../../../packages/domain/src/catalog.ts';
import type {Supplier} from '../../../packages/domain/src/suppliers.ts';
import type {StockDirectoryRow} from './stock-view.ts';

// A version is the operation receipt and the durable draft. No second mutable
// head or materialized stock balance. A later ordered/received lifecycle can
// refer to the same plan ID and effective quantities without treating a draft
// as stock or a purchase commitment.
export const PURCHASE_PLAN_STORE='purchase_plan_versions';
export function createPurchasePlanStore(db:IDBDatabase){if(!db.objectStoreNames.contains(PURCHASE_PLAN_STORE)){const store=db.createObjectStore(PURCHASE_PLAN_STORE,{keyPath:['snapshot.businessId','snapshot.id','snapshot.revision']});store.createIndex('by_operation',['snapshot.businessId','opId'],{unique:true});}}
export type PurchasePlanSource={readonly catalogId:string;readonly catalogRevision:number;readonly ledgerRevision:number;readonly name:string;readonly unit:StockUnit;readonly active:boolean;readonly shortMilli:number;readonly availableMilli:number;readonly minimumMilli:number;readonly inTransitMilli?:number;readonly day?:string};
export type PurchaseSupplierPin={readonly id:string;readonly revision:number;readonly name:string};
export type PurchasePlanRow={readonly source:PurchasePlanSource;readonly manualMilli:number|null;readonly quantityMilli:number;readonly supplier:PurchaseSupplierPin|null};
type PlanFields={readonly businessId:string;readonly id:string;readonly revision:number;readonly includeMinimum:boolean;readonly rows:readonly PurchasePlanRow[]};
export type PurchaseDraftSnapshot=PlanFields&({readonly formatVersion:1;readonly state:'draft'}|{readonly formatVersion:2;readonly sequence:number;readonly state:'draft'});
export type PurchaseMovement={readonly type:'receive';readonly catalogId:string;readonly unit:StockUnit;readonly quantityMilli:number;readonly stockRevision:number;readonly lot?:StockLotEvidence;readonly cost?:StockCostEvidence;readonly location?:LocationEvidence;readonly directoryRevision?:number}|{readonly type:'cancel';readonly catalogId:string;readonly unit:StockUnit;readonly quantityMilli:number};
export type OrderedPurchaseSnapshot=PlanFields&{readonly formatVersion:2;readonly sequence:number;readonly state:'ordered';readonly action?:PurchaseMovement};
export type PurchaseBalance={readonly catalogId:string;readonly receivedMilli:number;readonly cancelledMilli:number;readonly remainingMilli:number};
export type OrderedPurchaseView=OrderedPurchaseSnapshot&{readonly balances:readonly PurchaseBalance[]};
export type PurchasePlanSnapshot=PurchaseDraftSnapshot|OrderedPurchaseSnapshot;
export type PurchasePlanVersion={readonly opId:string;readonly snapshot:PurchasePlanSnapshot};
export type PurchaseDraftObservation={readonly businessId:string;readonly generation:number;readonly sources:readonly PurchasePlanSource[];readonly suppliers:readonly Supplier[];readonly latest:PurchaseDraftSnapshot|null;readonly planningSources:readonly PurchasePlanSource[];readonly nextSequence:number;readonly ordered:readonly OrderedPurchaseView[];readonly costMethods?:Readonly<Record<string,StockCostMethod>>;readonly locationOptions?:{readonly directoryRevision:number;readonly places:readonly StockLocation[];readonly catalogIds:readonly string[]}};
export type SavePurchaseDraft={readonly generation:number;readonly expectedRevision:number|null;readonly opId:string;readonly snapshot:PurchaseDraftSnapshot};
export type PurchaseMovementCommand={readonly businessId:string;readonly generation:number;readonly id:string;readonly expectedRevision:number;readonly opId:string;readonly action:{readonly type:'receive';readonly catalogId:string;readonly unit:StockUnit;readonly quantityMilli:number;readonly expectedStockRevision:number;readonly lot?:StockLotEvidence;readonly cost?:StockCostEvidence;readonly location?:LocationEvidence;readonly directoryRevision?:number}|Extract<PurchaseMovement,{type:'cancel'}>};
export type ConfirmPurchaseOrder={readonly businessId:string;readonly generation:number;readonly id:string;readonly expectedRevision:number;readonly opId:string};
const invalid=()=>new Error('Черновик закупки повреждён или не согласован. Данные не изменены.');
export class PurchaseDraftConflictError extends Error{constructor(message='Версия черновика или исходные данные изменились. Сравните актуальные данные.'){super(message);this.name='PurchaseDraftConflictError';}}
const exact=(v:unknown,keys:readonly string[]):v is Record<string,unknown>=>typeof v==='object'&&v!==null&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
function id(v:unknown):string{if(typeof v!=='string'||!/^[a-zA-Z0-9_-]{1,128}$/.test(v))throw invalid();return v;}
function name(v:unknown):string{if(typeof v!=='string'||!v.trim()||v!==v.trim()||v.length>200)throw invalid();return v;}
const order=(a:string,b:string)=>a<b?-1:a>b?1:0;
const equal=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b); // callers compare normalized values
function normalizeSource(raw:unknown,extended=false):PurchasePlanSource{
 const dated=typeof raw==='object'&&raw!==null&&Object.hasOwn(raw,'day');if(!exact(raw,['catalogId','catalogRevision','ledgerRevision','name','unit','active','shortMilli','availableMilli','minimumMilli',...(extended?['inTransitMilli']:[]),...(dated?['day']:[])])||typeof raw.active!=='boolean')throw invalid();
 const unit=raw.unit as StockUnit;
 return {catalogId:id(raw.catalogId),catalogRevision:nonNegativeInteger(raw.catalogRevision as number,'Версия каталога'),ledgerRevision:positiveInteger(raw.ledgerRevision as number,'Версия склада'),name:name(raw.name),unit,active:raw.active,shortMilli:minimumQuantity(raw.shortMilli as number,unit),availableMilli:minimumQuantity(raw.availableMilli as number,unit),minimumMilli:minimumQuantity(raw.minimumMilli as number,unit),...(extended?{inTransitMilli:minimumQuantity(raw.inTransitMilli as number,unit)}:{}),...(dated?{day:stockCivilDay(raw.day)}:{})};
}
function normalizeSupplier(raw:unknown):PurchaseSupplierPin|null{
 if(raw===null)return null;if(!exact(raw,['id','revision','name']))throw invalid();return {id:id(raw.id),revision:nonNegativeInteger(raw.revision as number,'Версия поставщика'),name:name(raw.name)};
}
export function suggestedPurchaseMilli(source:PurchasePlanSource,includeMinimum:boolean):number{return Math.max(0,sumIntegers([source.shortMilli,includeMinimum?Math.max(0,source.minimumMilli-source.availableMilli):0])-(source.inTransitMilli??0));}
export function purchasePlanSources(rows:readonly StockDirectoryRow[]):PurchasePlanSource[]{
 return rows.flatMap(row=>{if(!row.ledger||!row.summary||!row.ledger.events.length)return [];return [normalizeSource({catalogId:row.item.id,catalogRevision:row.item.revision,ledgerRevision:row.summary.revision,name:row.item.name,unit:row.item.unit,active:row.item.active,shortMilli:row.summary.shortMilli,availableMilli:row.summary.availableMilli,minimumMilli:row.minimumMilli??0,...(row.summary.expiry?{day:row.summary.expiry.day}:{})})];}).sort((a,b)=>order(a.catalogId,b.catalogId));
}
export function normalizePurchasePlanSnapshot(raw:unknown,maxRows:number):PurchasePlanSnapshot{
 const movement=typeof raw==='object'&&raw!==null&&Object.hasOwn(raw,'action');
 const extended=typeof raw==='object'&&raw!==null&&'formatVersion'in raw&&raw.formatVersion===2;
 if(!exact(raw,['formatVersion','businessId','id','revision','state','includeMinimum','rows',...(extended?['sequence']:[]),...(movement?['action']:[])])||(!extended&&raw.formatVersion!==1)||(raw.state!=='draft'&&(!extended||raw.state!=='ordered'))||movement&&(!extended||raw.state!=='ordered')||typeof raw.includeMinimum!=='boolean'||!Array.isArray(raw.rows)||!raw.rows.length||raw.rows.length>maxRows||Object.keys(raw.rows).length!==raw.rows.length)throw invalid();
 const rows:PurchasePlanRow[]=[];let prior='';
 for(const row of raw.rows){if(!exact(row,['source','manualMilli','quantityMilli','supplier']))throw invalid();const source=normalizeSource(row.source,extended);if(source.catalogId<=prior||!extended&&source.day)throw invalid();prior=source.catalogId;
  const manualMilli=row.manualMilli===null?null:minimumQuantity(row.manualMilli as number,source.unit),quantityMilli=minimumQuantity(row.quantityMilli as number,source.unit),supplier=normalizeSupplier(row.supplier);
  if(quantityMilli!==(manualMilli??suggestedPurchaseMilli(source,raw.includeMinimum)))throw invalid();rows.push({source,manualMilli,quantityMilli,supplier});
 }
 const fields={businessId:id(raw.businessId),id:id(raw.id),revision:nonNegativeInteger(raw.revision as number,'Версия черновика')},tail={includeMinimum:raw.includeMinimum,rows};
 return extended?{formatVersion:2,sequence:positiveInteger(raw.sequence as number,'Последовательность закупки'),...fields,state:raw.state as 'draft'|'ordered',...tail,...(movement?{action:normalizeMovement(raw.action)}:{})}:{formatVersion:1,...fields,state:'draft',...tail};
}
export function normalizeSavePurchaseDraft(raw:unknown,maxRows:number):SavePurchaseDraft{
 if(!exact(raw,['generation','expectedRevision','opId','snapshot']))throw invalid();const expectedRevision=raw.expectedRevision===null?null:nonNegativeInteger(raw.expectedRevision as number,'Версия черновика'),snapshot=normalizePurchasePlanSnapshot(raw.snapshot,maxRows);
 if(snapshot.state!=='draft'||snapshot.revision!==(expectedRevision===null?0:positiveInteger(expectedRevision+1,'Версия черновика')))throw invalid();return {generation:nonNegativeInteger(raw.generation as number,'Версия восстановления'),expectedRevision,opId:id(raw.opId),snapshot};
}
export function samePurchaseSources(snapshot:PurchasePlanSnapshot,sources:readonly PurchasePlanSource[]):boolean{return equal(snapshot.rows.map(r=>r.source),sources);}
export function activeSupplierPin(pin:PurchaseSupplierPin|null,suppliers:readonly Supplier[]):boolean{return !pin||suppliers.some(s=>s.id===pin.id&&s.revision===pin.revision&&s.name===pin.name&&!s.archived);}
function latestPlans(versions:readonly PurchasePlanVersion[]):Map<string,PurchasePlanSnapshot>{const latest=new Map<string,PurchasePlanSnapshot>();for(const {snapshot} of versions){if((latest.get(snapshot.id)?.revision??-1)<snapshot.revision)latest.set(snapshot.id,snapshot);}return latest;}
export function purchaseDraftLatest(versions:readonly PurchasePlanVersion[]):PurchaseDraftSnapshot|null{return [...latestPlans(versions).values()].find((s):s is PurchaseDraftSnapshot=>s.state==='draft')??null;}
function balancesFor(snapshot:OrderedPurchaseSnapshot):Map<string,PurchaseBalance>{return new Map(snapshot.rows.filter(r=>r.quantityMilli>0).map(r=>[r.source.catalogId,{catalogId:r.source.catalogId,receivedMilli:0,cancelledMilli:0,remainingMilli:r.quantityMilli}]));}
function changeBalance(balances:Map<string,PurchaseBalance>,action:PurchaseMovement){const old=balances.get(action.catalogId);if(!old||action.quantityMilli>old.remainingMilli)throw invalid();balances.set(action.catalogId,{catalogId:action.catalogId,receivedMilli:old.receivedMilli+(action.type==='receive'?action.quantityMilli:0),cancelledMilli:old.cancelledMilli+(action.type==='cancel'?action.quantityMilli:0),remainingMilli:old.remainingMilli-action.quantityMilli});}
export function orderedPurchases(versions:readonly PurchasePlanVersion[]):OrderedPurchaseView[]{const byId=new Map<string,{snapshot:OrderedPurchaseSnapshot;balances:Map<string,PurchaseBalance>}>();for(const {snapshot} of [...versions].sort((a,b)=>a.snapshot.revision-b.snapshot.revision)){if(snapshot.state!=='ordered')continue;const prior=byId.get(snapshot.id);if(snapshot.action){if(!prior)throw invalid();changeBalance(prior.balances,snapshot.action);prior.snapshot=snapshot;}else byId.set(snapshot.id,{snapshot,balances:balancesFor(snapshot)});}return [...byId.values()].map(({snapshot,balances})=>({...snapshot,balances:[...balances.values()]})).sort((a,b)=>a.sequence-b.sequence);}
export function nextPurchaseSequence(versions:readonly PurchasePlanVersion[]):number{return versions.reduce((n,{snapshot})=>snapshot.formatVersion===2?Math.max(n,snapshot.sequence):n,0)+1;}
function addOrdered(transit:Map<string,number>,snapshot:OrderedPurchaseSnapshot){for(const row of snapshot.rows){const key=row.source.catalogId;transit.set(key,minimumQuantity(sumIntegers([transit.get(key)??0,row.quantityMilli]),row.source.unit));}}
export function planningPurchaseSources(sources:readonly PurchasePlanSource[],ordered:readonly OrderedPurchaseView[]):PurchasePlanSource[]{const transit=new Map<string,number>();for(const plan of ordered){const units=new Map(plan.rows.map(r=>[r.source.catalogId,r.source.unit]));for(const balance of plan.balances)transit.set(balance.catalogId,minimumQuantity(sumIntegers([transit.get(balance.catalogId)??0,balance.remainingMilli]),units.get(balance.catalogId)!));}return sources.map(s=>normalizeSource({...s,inTransitMilli:transit.get(s.catalogId)??0},true));}
export function planPurchaseDraft(versions:readonly PurchasePlanVersion[],businessId:string,generation:number,sources:readonly PurchasePlanSource[],suppliers:readonly Supplier[],command:SavePurchaseDraft):{row:PurchasePlanVersion;replayed:boolean}{
 const {opId,snapshot,expectedRevision}=command;
 if(snapshot.businessId!==businessId||command.generation!==generation)throw new PurchaseDraftConflictError('Бизнес или данные восстановления изменились. Откройте черновик заново.');
 const prior=versions.find(row=>row.opId===opId);if(prior){if(!equal(prior.snapshot,snapshot))throw Error('Идентификатор операции уже занят другими данными.');return {row:prior,replayed:true};}
 const latest=purchaseDraftLatest(versions);if((latest?.revision??null)!==expectedRevision||latest&&latest.id!==snapshot.id||!latest&&versions.some(r=>r.snapshot.id===snapshot.id))throw new PurchaseDraftConflictError();
 const sequence=nextPurchaseSequence(versions);if(snapshot.formatVersion===1?sequence!==1:snapshot.sequence!==sequence)throw new PurchaseDraftConflictError();
 const current=snapshot.formatVersion===1?sources:planningPurchaseSources(sources,orderedPurchases(versions));
 if(!samePurchaseSources(snapshot,current))throw new PurchaseDraftConflictError('Склад, каталог, минимум или ожидаемые закупки изменились. Обновите исходные данные.');
 if(snapshot.rows.some(row=>!activeSupplierPin(row.supplier,suppliers)))throw new PurchaseDraftConflictError('Поставщик изменился или перенесён в архив. Выберите актуального поставщика.');
 return {row:{opId,snapshot},replayed:false};
}
export function purchaseDraftReceipt(versions:readonly PurchasePlanVersion[],businessId:string,generation:number,command:SavePurchaseDraft):'committed'|'absent'|'conflict'{
 if(command.snapshot.businessId!==businessId||command.generation!==generation)throw new PurchaseDraftConflictError('Бизнес или данные восстановления изменились.');const prior=versions.find(row=>row.opId===command.opId);return !prior?'absent':equal(prior.snapshot,command.snapshot)?'committed':'conflict';
}
export function normalizeConfirmPurchaseOrder(raw:unknown):ConfirmPurchaseOrder{if(!exact(raw,['businessId','generation','id','expectedRevision','opId']))throw invalid();return {businessId:id(raw.businessId),generation:nonNegativeInteger(raw.generation as number,'Версия восстановления'),id:id(raw.id),expectedRevision:nonNegativeInteger(raw.expectedRevision as number,'Версия черновика'),opId:id(raw.opId)};}
function sameOrderCommand(snapshot:PurchasePlanSnapshot,command:ConfirmPurchaseOrder){return snapshot.state==='ordered'&&!snapshot.action&&snapshot.id===command.id&&snapshot.revision===command.expectedRevision+1;}
export function confirmPurchaseReceipt(versions:readonly PurchasePlanVersion[],businessId:string,generation:number,command:ConfirmPurchaseOrder):'committed'|'absent'|'conflict'{if(command.businessId!==businessId||command.generation!==generation)throw new PurchaseDraftConflictError('Бизнес или данные восстановления изменились.');const prior=versions.find(row=>row.opId===command.opId);return !prior?'absent':sameOrderCommand(prior.snapshot,command)?'committed':'conflict';}
export function planConfirmPurchase(versions:readonly PurchasePlanVersion[],observed:PurchaseDraftObservation,command:ConfirmPurchaseOrder):{row:PurchasePlanVersion;replayed:boolean}{
 const receipt=confirmPurchaseReceipt(versions,observed.businessId,observed.generation,command);if(receipt==='conflict')throw Error('Идентификатор операции уже занят другими данными.');if(receipt==='committed')return {row:versions.find(r=>r.opId===command.opId)!,replayed:true};
 const draft=observed.latest;if(!draft||draft.id!==command.id||draft.revision!==command.expectedRevision||draft.formatVersion!==2||!samePurchaseSources(draft,observed.planningSources)||draft.rows.some(r=>!activeSupplierPin(r.supplier,observed.suppliers)))throw new PurchaseDraftConflictError('Сохраните актуальный черновик до подтверждения заказа.');
 if(!draft.rows.some(r=>r.quantityMilli>0))throw Error('Нет положительных количеств к закупке.');
 return {row:{opId:command.opId,snapshot:{...draft,revision:draft.revision+1,sequence:observed.nextSequence,state:'ordered'}},replayed:false};
}
function purchaseLocationFields(raw:Record<string,unknown>,unit:StockUnit):{location?:LocationEvidence;directoryRevision?:number}{
 const location=Object.hasOwn(raw,'location'),stamp=Object.hasOwn(raw,'directoryRevision');if(location!==stamp)throw invalid();if(!location)return {};const evidence=normalizeLocationEvidence(raw.location,unit);if(evidence.kind!=='add')throw invalid();return {location:evidence,directoryRevision:nonNegativeInteger(raw.directoryRevision as number,'Версия мест хранения')};
}
function normalizeMovement(raw:unknown):PurchaseMovement{
 const receive=typeof raw==='object'&&raw!==null&&'type'in raw&&raw.type==='receive';if(!exact(raw,['type','catalogId','unit','quantityMilli',...(receive?['stockRevision',...(Object.hasOwn(raw as object,'lot')?['lot']:[]),...(Object.hasOwn(raw as object,'cost')?['cost']:[]),...(Object.hasOwn(raw as object,'location')?['location']:[]),...(Object.hasOwn(raw as object,'directoryRevision')?['directoryRevision']:[])]:[])])||!receive&&raw.type!=='cancel')throw invalid();const unit=raw.unit as StockUnit,quantityMilli=minimumQuantity(positiveInteger(raw.quantityMilli as number,'Количество закупки'),unit),fields={catalogId:id(raw.catalogId),unit,quantityMilli};return receive?{type:'receive',...fields,stockRevision:positiveInteger(raw.stockRevision as number,'Версия склада'),...(Object.hasOwn(raw,'lot')?{lot:normalizeLotEvidence(raw.lot,unit)}:{}),...(Object.hasOwn(raw,'cost')?{cost:normalizeStockCostEvidence(raw.cost)}:{}),...purchaseLocationFields(raw,unit)}:{type:'cancel',...fields};
}
export function normalizePurchaseMovementCommand(raw:unknown):PurchaseMovementCommand{
 if(!exact(raw,['businessId','generation','id','expectedRevision','opId','action']))throw invalid();const a=raw.action,receive=typeof a==='object'&&a!==null&&'type'in a&&a.type==='receive';if(!exact(a,['type','catalogId','unit','quantityMilli',...(receive?['expectedStockRevision',...(Object.hasOwn(a as object,'lot')?['lot']:[]),...(Object.hasOwn(a as object,'cost')?['cost']:[]),...(Object.hasOwn(a as object,'location')?['location']:[]),...(Object.hasOwn(a as object,'directoryRevision')?['directoryRevision']:[])]:[])])||!receive&&a.type!=='cancel')throw invalid();const unit=a.unit as StockUnit,quantityMilli=minimumQuantity(positiveInteger(a.quantityMilli as number,'Количество закупки'),unit),fields={catalogId:id(a.catalogId),unit,quantityMilli};return {...normalizeConfirmPurchaseOrder({businessId:raw.businessId,generation:raw.generation,id:raw.id,expectedRevision:raw.expectedRevision,opId:raw.opId}),action:receive?{type:'receive',...fields,expectedStockRevision:positiveInteger(a.expectedStockRevision as number,'Версия склада'),...(Object.hasOwn(a,'lot')?{lot:normalizeLotEvidence(a.lot,unit)}:{}),...(Object.hasOwn(a,'cost')?{cost:normalizeStockCostEvidence(a.cost)}:{}),...purchaseLocationFields(a,unit)}:{type:'cancel',...fields}};
}
function movementFor(command:PurchaseMovementCommand):PurchaseMovement{const a=command.action;if(a.type==='cancel')return a;const {expectedStockRevision,lot,cost,location,directoryRevision,...rest}=a;return {...rest,stockRevision:positiveInteger(expectedStockRevision+1,'Версия склада'),...(lot?{lot}:{}),...(cost?{cost}:{}),...(location?{location,directoryRevision}:{})};}
export function purchaseMovementReceipt(versions:readonly PurchasePlanVersion[],businessId:string,generation:number,command:PurchaseMovementCommand):'committed'|'absent'|'conflict'{if(command.businessId!==businessId||command.generation!==generation)throw new PurchaseDraftConflictError('Бизнес или данные восстановления изменились.');const prior=versions.find(row=>row.opId===command.opId);return !prior?'absent':prior.snapshot.state==='ordered'&&prior.snapshot.id===command.id&&prior.snapshot.revision===command.expectedRevision+1&&equal(prior.snapshot.action,movementFor(command))?'committed':'conflict';}
export function planPurchaseMovement(versions:readonly PurchasePlanVersion[],observed:PurchaseDraftObservation,command:PurchaseMovementCommand):{row:PurchasePlanVersion;replayed:boolean}{
 const receipt=purchaseMovementReceipt(versions,observed.businessId,observed.generation,command);if(receipt==='conflict')throw Error('Идентификатор операции уже занят другими данными.');if(receipt==='committed')return {row:versions.find(r=>r.opId===command.opId)!,replayed:true};
 const plan=observed.ordered.find(p=>p.id===command.id),a=command.action,source=observed.sources.find(r=>r.catalogId===a.catalogId),line=plan?.rows.find(r=>r.source.catalogId===a.catalogId),balance=plan?.balances.find(r=>r.catalogId===a.catalogId);
 if(!plan||plan.revision!==command.expectedRevision||!line||!source||source.unit!==a.unit||line.source.unit!==a.unit||!balance||a.type==='receive'&&(a.expectedStockRevision!==source.ledgerRevision||a.lot?.day!==source.day||a.cost?.method!==(observed.costMethods&&Object.hasOwn(observed.costMethods,a.catalogId)?observed.costMethods[a.catalogId]:undefined)||a.cost&&a.cost.kind!=='acquire'))throw new PurchaseDraftConflictError('Закупка или склад изменились. Сверьте оставшееся количество.');
 if(a.quantityMilli>balance.remainingMilli)throw new PurchaseDraftConflictError('Количество превышает остаток закупки в пути.');const {balances:_,...previous}=plan;
 return {row:{opId:command.opId,snapshot:{...previous,revision:plan.revision+1,sequence:observed.nextSequence,action:movementFor(command)}},replayed:false};
}
/** Historic minimum is a recorded planning assumption. Catalog, supplier and
 * stock facts are independently checked against the archive histories. The
 * creation transaction additionally checks the full current source set and
 * the actual threshold; older archives do not invent threshold histories. */
export function validatePurchasePlanArchive(businessId:string|null,raw:unknown,ledgers:readonly StockLedgerV5[],catalogHistory:(id:string,revision:number)=>CatalogItem|undefined,supplierHistory:(id:string,revision:number)=>Supplier|undefined,maxRows:number,places:readonly StockLocation[]=[]):readonly PurchasePlanVersion[]{
 const purchaseEvents=new Map<string,{ledger:StockLedgerV5;event:StockLedgerV5['events'][number]}>(),receiptRevisions=new Map<string,number[]>();for(const ledger of ledgers)for(const event of ledger.events)if(event.action.type==='purchase_intake'){const k=JSON.stringify([ledger.scope.catalogId,event.opId]);purchaseEvents.set(k,{ledger,event});const list=receiptRevisions.get(ledger.scope.catalogId)??[];list.push(event.revision);receiptRevisions.set(ledger.scope.catalogId,list);}
 if(raw===undefined){if(purchaseEvents.size)throw invalid();return [];}if(!Array.isArray(raw)||raw.length>maxRows||Object.keys(raw).length!==raw.length)throw invalid();
 const versions:PurchasePlanVersion[]=[],operations=new Set<string>(),byLedger=new Map(ledgers.map(l=>[l.scope.catalogId,l])),required=new Map<string,Map<string,StockBalancePoint>>(),summaries=new Map<string,ReadonlyMap<string,Pick<StockSummaryV2,'availableMilli'|'shortMilli'>>>();
 for(const row of raw){if(!exact(row,['opId','snapshot']))throw invalid();const opId=id(row.opId),snapshot=normalizePurchasePlanSnapshot(row.snapshot,maxRows);if(operations.has(opId)||snapshot.businessId!==businessId)throw invalid();operations.add(opId);versions.push({opId,snapshot});
  for(const entry of snapshot.rows){const p=entry.source,item=catalogHistory(p.catalogId,p.catalogRevision),ledger=byLedger.get(p.catalogId);
   if(!item||item.kind!=='product'||item.businessId!==businessId||item.name!==p.name||item.unit!==p.unit||item.active!==p.active||!ledger||ledger.scope.businessId!==businessId||ledger.scope.unit!==p.unit||p.ledgerRevision>ledger.events.length)throw invalid();
   let revisions=required.get(p.catalogId);if(!revisions){revisions=new Map();required.set(p.catalogId,revisions);}revisions.set(JSON.stringify([p.ledgerRevision,p.day??null]),{revision:p.ledgerRevision,...(p.day?{day:p.day}:{})});
   if(entry.supplier){const pin=entry.supplier,supplier=supplierHistory(pin.id,pin.revision);if(!supplier||supplier.businessId!==businessId||supplier.archived||supplier.name!==pin.name)throw invalid();}
  }
 }
 for(const [catalogId,revisions] of required)summaries.set(catalogId,stockPurchaseBalancesAt(byLedger.get(catalogId)!,[...revisions.values()],places));
 for(const {snapshot} of versions)for(const {source:p} of snapshot.rows){const balance=summaries.get(p.catalogId)?.get(JSON.stringify([p.ledgerRevision,p.day??null]));if(!balance||balance.availableMilli!==p.availableMilli||balance.shortMilli!==p.shortMilli)throw invalid();}
 versions.sort((a,b)=>order(a.snapshot.id,b.snapshot.id)||a.snapshot.revision-b.snapshot.revision);
 const chron=[...versions].sort((a,b)=>a.snapshot.formatVersion===1?(b.snapshot.formatVersion===1?a.snapshot.revision-b.snapshot.revision:-1):b.snapshot.formatVersion===1?1:a.snapshot.sequence-b.snapshot.sequence);
 let sequence=1,active:PurchaseDraftSnapshot|null=null;const last=new Map<string,PurchasePlanSnapshot>(),transit=new Map<string,number>(),sourceRevisions=new Map<string,PurchasePlanSource>(),supplierRevisions=new Map<string,number>(),balances=new Map<string,Map<string,PurchaseBalance>>(),receiptIndex=new Map<string,number>();
 for(const {snapshot,opId} of chron){const prior=last.get(snapshot.id);if(snapshot.revision!==(prior?prior.revision+1:0)||prior?.state==='ordered'&&!(snapshot.state==='ordered'&&snapshot.action))throw invalid();
  if(snapshot.formatVersion===1){if(sequence!==1||active&&active.id!==snapshot.id)throw invalid();}else if(snapshot.sequence!==sequence++)throw invalid();
  if(snapshot.state==='ordered'&&snapshot.action){const a=snapshot.action,qty=balances.get(snapshot.id),row=snapshot.rows.find(r=>r.source.catalogId===a.catalogId);if(!prior||prior.state!=='ordered'||!qty||!row||row.source.unit!==a.unit||!equal(prior.rows,snapshot.rows)||prior.includeMinimum!==snapshot.includeMinimum)throw invalid();changeBalance(qty,a);transit.set(a.catalogId,(transit.get(a.catalogId)??0)-a.quantityMilli);
   if(a.type==='receive'){const k=JSON.stringify([a.catalogId,opId]),proof=purchaseEvents.get(k),index=receiptIndex.get(a.catalogId)??0;if(!proof||proof.ledger.scope.unit!==a.unit||proof.event.revision!==a.stockRevision||receiptRevisions.get(a.catalogId)?.[index]!==a.stockRevision||proof.event.fingerprint!==stockCommandFingerprint(proof.ledger.scope,{...proof.ledger.scope,opId,expectedRevision:a.stockRevision-1,action:{type:'purchase_intake',purchaseId:snapshot.id,quantityMilli:a.quantityMilli},...(a.lot?{lot:a.lot}:{}),...(a.cost?{cost:a.cost}:{}),...(a.location?{location:a.location,directoryRevision:a.directoryRevision}:{})})||a.stockRevision<=row.source.ledgerRevision)throw invalid();purchaseEvents.delete(k);receiptIndex.set(a.catalogId,index+1);}
  }else{
   for(const row of snapshot.rows){const source=row.source,revisions=receiptRevisions.get(source.catalogId)??[],index=receiptIndex.get(source.catalogId)??0;if(snapshot.formatVersion===2&&source.inTransitMilli!==(transit.get(source.catalogId)??0)||index>0&&source.ledgerRevision<revisions[index-1]||index<revisions.length&&source.ledgerRevision>=revisions[index])throw invalid();}
   if(snapshot.state==='ordered'){if(!active||active.id!==snapshot.id||active.formatVersion!==2||!equal(active.rows,snapshot.rows)||active.includeMinimum!==snapshot.includeMinimum||!snapshot.rows.some(r=>r.quantityMilli>0))throw invalid();addOrdered(transit,snapshot);balances.set(snapshot.id,balancesFor(snapshot));active=null;}
   else{if(active&&active.id!==snapshot.id)throw invalid();const seen=new Set<string>();for(const row of snapshot.rows){const source=row.source,old=sourceRevisions.get(source.catalogId);if(old&&(source.catalogRevision<old.catalogRevision||source.ledgerRevision<old.ledgerRevision))throw invalid();sourceRevisions.set(source.catalogId,source);seen.add(source.catalogId);if(row.supplier){const pin=row.supplier;if(pin.revision<(supplierRevisions.get(pin.id)??0))throw invalid();supplierRevisions.set(pin.id,pin.revision);}}if(sourceRevisions.size!==seen.size)throw invalid();active=snapshot;}
  }
  last.set(snapshot.id,snapshot);
 }
 if(purchaseEvents.size)throw invalid();

 return versions;
}
