import {BonusRuleAuthority,type BonusRuleVersion} from '../../../packages/domain/src/loyalty-bonus.ts';
import {BONUS_STORE,bonusRelevant,type BonusRecord} from './bonus-store.ts';
import {DiscountRuleAuthority,type DiscountRuleVersion} from '../../../packages/domain/src/loyalty-discount.ts';
import {nonNegativeInteger} from '../../../packages/domain/src/money.ts';
import type {DocumentTemplate} from '../../../packages/domain/src/document-template.ts';
import {initialOrderStage,sameOrderStage,type OrderWorkflow,type OrderStage} from '../../../packages/domain/src/workspace.ts';
import type {TransactionGuard} from './local-backup.ts';
import { applyOrderCommand,createOrder,normalizeOrderAction,orderActionFingerprint,normalizedLineInput,type Order,type OrderAction,type OrderCommand,type OrderInput } from '../../../packages/domain/src/orders.ts';
import {samePrepaymentRule} from '../../../packages/domain/src/prepayment.ts';
import { snapshotClient,type ClientSnapshot } from '../../../packages/domain/src/clients.ts';
import { snapshotCatalogItem,type CatalogLineSnapshot } from '../../../packages/domain/src/catalog.ts';
import { DIRECTORY_STORES,readValidatedDirectoryEntry } from './directory-store.ts';
import {STOCK_STORE} from './stock-store.ts';
import {executionAction,inspectStockEvent,storedOrderFingerprint,normalizeOrderLocationSources,matchesOrderLocations,type LocationOrderCommand,type StoredOrderEvent,type StockLineBinding,type ExpectedStockEffect,type CatalogEvidence} from './order-stock.ts';
import type {MaterialEvidence} from './material-order.ts';
import type {StockLedgerV5} from '../../../packages/domain/src/stock.ts';

export const ORDER_STORE='orders';
export const OPERATION_STORE='order_operations';
const BUSINESS_INDEX='business';
const ORDER_INDEX='order';
const OP_KEYS_INDEX='operation_keys';
const WORKSPACE_STORE='workspace_state';
export type RecordEnvelope={businessId:string;orderId:string;creationOpId:string;operationKeys:readonly string[];initial:OrderInput;events:readonly StoredOrderEvent[]};
export type Receipt={businessId:string;opId:string;orderId:string;kind:'create'|'command';fingerprint:string;revision:number};
function id(value:string):string{
 if(typeof value!=='string'||!/^[a-zA-Z0-9_-]{1,128}$/.test(value))throw new Error('Некорректный идентификатор.');
 return value;
}
const opKey=(businessId:string,opId:string)=>businessId+':'+opId;
function normalizedInitial(order:Order):OrderInput{
 return {businessId:order.businessId,id:order.id,clientId:order.clientId,title:order.title,dueDate:order.dueDate,notes:order.notes,createdAt:order.createdAt,lines:order.lines.map(normalizedLineInput),...(order.clientSnapshot?{clientSnapshot:{...order.clientSnapshot}}:{}),...(order.workStage?{workStage:{...order.workStage}}:{})};
}
function creationFingerprint(initial:OrderInput):string{
 const root=[initial.businessId,initial.id,initial.clientId??null,initial.lines.map(l=>[l.id,l.label,l.unit,l.quantityMilli,l.unitPrice,l.unitCost])];
 const metadata=[initial.title??initial.lines[0].label,initial.dueDate??null,initial.notes??'',initial.createdAt??null];
 // Preserve established fingerprints for old orders, including default-metadata orders.
 const legacy=metadata[0]===initial.lines[0].label&&metadata[1]===null&&metadata[2]===''&&metadata[3]===null?root:[...root,...metadata];
 const base=!initial.clientSnapshot&&!initial.lines.some(line=>line.catalogSnapshot)?legacy:[...legacy,{clientSnapshot:initial.clientSnapshot??null,lineCatalogSnapshots:initial.lines.map(line=>line.catalogSnapshot??null)}];
 return JSON.stringify(initial.workStage?[...base,{workStage:initial.workStage}]:base);
}
/** Canonical creation envelope shared by drafts and atomic completed sales. */
export function prepareOrderCreation(input:OrderInput,opId:string){
 const order=createOrder(input),initial=normalizedInitial(order),businessId=order.businessId;
 const receipt:Receipt={businessId,opId:id(opId),orderId:order.id,kind:'create',fingerprint:creationFingerprint(initial),revision:0};
 const record:RecordEnvelope={businessId,orderId:order.id,creationOpId:receipt.opId,operationKeys:[opKey(businessId,receipt.opId)],initial,events:[]};
 return {order,record,receipt};
}
function integrityError():Error{return new Error('История заказа и журнал подтверждений не совпадают. Данные не изменены.');}
function verifyReceipt(actual:unknown,expected:Receipt,checkRevision:boolean):boolean{
 if(actual===undefined)return false;
 const r=actual as Receipt;
 if(!r||r.businessId!==expected.businessId||r.opId!==expected.opId||r.orderId!==expected.orderId||r.kind!==expected.kind||r.fingerprint!==expected.fingerprint||(checkRevision&&r.revision!==expected.revision))throw integrityError();
 return true;
}
function matches(receipt:unknown,wanted:Receipt):boolean{
 try{return verifyReceipt(receipt,wanted,false);}
 catch{throw new Error('Идентификатор операции уже занят другими данными.');}
}
function envelope(value:unknown,businessId:string,orderId:string,receipts:readonly unknown[],observe?:(order:Order,event?:StoredOrderEvent)=>void,lookup?:CatalogEvidence,materialEvidence?:MaterialEvidence):{record:RecordEnvelope;order:Order;scope:readonly StockLineBinding[]|undefined;effects:ExpectedStockEffect[]}{
 if(typeof value!=='object'||value===null||!('initial' in value)||!('events' in value)||!('businessId'in value)||!('orderId'in value)||!('creationOpId'in value)||!('operationKeys'in value)||value.businessId!==businessId||value.orderId!==orderId||!Array.isArray(value.events)||!Array.isArray(value.operationKeys))throw integrityError();
 const record=value as RecordEnvelope;
 let order=createOrder(record.initial);
 if(order.businessId!==businessId||order.id!==orderId)throw new Error('Заказ относится к другому бизнесу.');
 if(receipts.length!==record.events.length+1)throw integrityError();
 const receiptById=new Map<string,unknown>();
 for(const raw of receipts){
  const r=raw as Receipt;
  if(!r||typeof r.opId!=='string'||receiptById.has(r.opId))throw integrityError();
  receiptById.set(r.opId,r);
 }
 const creationId=id(record.creationOpId);
 if(!verifyReceipt(receiptById.get(creationId),{businessId,orderId,opId:creationId,kind:'create',fingerprint:creationFingerprint(normalizedInitial(order)),revision:0},true))throw integrityError();
 observe?.(order);
 const keys=[opKey(businessId,creationId)],effects:ExpectedStockEffect[]=[],lastStockRevision=new Map<string,number>();
 let scope:readonly StockLineBinding[]|undefined;
 for(const event of record.events){
  if(event.action.type==='confirm'&&event.action.prepayment?.kind==='quick_sale'){
   // The exemption only represents the already-completed atomic sale prefix;
   // an ordinary draft confirmation cannot claim it.
   if(event!==record.events[0]||event.opId!==creationId+'-qs-confirm'||event.expectedRevision!==0||
      order.lines.some((line,i)=>{const entry=record.events[i+1];return !entry||entry.opId!==creationId+'-qs-line-'+i||entry.expectedRevision!==i+1||entry.action.type!=='fulfill_line'||entry.action.lineId!==line.id||entry.action.quantityMilli!==line.quantityMilli||entry.action.material!==undefined;}))throw integrityError();
  }
  const next=applyOrderCommand(order,event);
  if(!!next.bonus&&bonusRelevant(event.action)!==Object.hasOwn(event,'bonusGeneration')||!next.bonus&&Object.hasOwn(event,'bonusGeneration'))throw integrityError();
  if(next===order)throw integrityError();
  const checked=inspectStockEvent(order,event,scope,lookup,materialEvidence,next);scope=checked.scope;
  if(event.action.type==='confirm'&&event.action.prepayment?.kind==='quick_sale'&&(!checked.metadata||!scope||
     scope.some(binding=>binding.mode!=='manual'&&(binding.mode==='non_product'||binding.observedCatalogRevision!==binding.source.catalogVersion))))throw integrityError();
  for(const effect of checked.effects){const previous=lastStockRevision.get(effect.scope.catalogId)??0;if(effect.revision<=previous)throw integrityError();lastStockRevision.set(effect.scope.catalogId,effect.revision);effects.push(effect);}
  if(!verifyReceipt(receiptById.get(event.opId),{businessId,orderId,opId:event.opId,kind:'command',fingerprint:storedOrderFingerprint(event,checked.metadata),revision:next.revision},true))throw integrityError();
  keys.push(opKey(businessId,event.opId));
  order=next;
  observe?.(order,event);
 }
 if(record.operationKeys.length!==keys.length||keys.some((key,i)=>record.operationKeys[i]!==key)||new Set(keys).size!==keys.length)throw integrityError();
 return {record,order,scope,effects};
}
function archiveObject(value:unknown,required:readonly string[],optional:readonly string[]=[]):value is Record<string,unknown>{
 return typeof value==='object'&&value!==null&&!Array.isArray(value)&&required.every(key=>Object.hasOwn(value,key))&&Object.keys(value).every(key=>required.includes(key)||optional.includes(key));
}
function archiveLine(value:unknown):boolean{return archiveObject(value,['id','label','unit','quantityMilli','unitPrice','unitCost'],['catalogSnapshot']);}
function archiveInitial(value:unknown):boolean{
 return archiveObject(value,['businessId','id','lines'],['clientId','title','dueDate','notes','createdAt','clientSnapshot','workStage'])&&Array.isArray(value.lines)&&value.lines.every(archiveLine);
}
function sameArchiveValue(value:unknown,wanted:unknown):boolean{
 if(Array.isArray(wanted))return Array.isArray(value)&&value.length===wanted.length&&wanted.every((item,i)=>sameArchiveValue(value[i],item));
 if(typeof wanted==='object'&&wanted!==null)return archiveObject(value,Object.keys(wanted))&&Object.entries(wanted).every(([key,item])=>sameArchiveValue(value[key],item));
 return value===wanted;
}
function archiveEvent(value:unknown):boolean{
 if(!archiveObject(value,['businessId','orderId','opId','expectedRevision','action'],['stock','executionDay','bonusGeneration'])||!archiveObject(value.action,['type'],['amount','lineId','quantityMilli','unitPrice','title','dueDate','notes','clientId','clientSnapshot','lines','materialPlan','material','archived','acknowledgedObligations','stage','prepayment','payment','priority','discount','bonus']))return false;
 const normalized=normalizeOrderAction(value.action as OrderAction);
 return sameArchiveValue(value.action,normalized);
}
/** Check every envelope and receipt before copying raw, version-preserving history. */
export function validateOrderArchive(businessId:string|null,records:readonly unknown[],receipts:readonly unknown[],observe:(order:Order,event?:StoredOrderEvent)=>void,lookup?:CatalogEvidence,materialEvidence?:MaterialEvidence):{effects:ExpectedStockEffect[];hasScope:boolean;orderRevisions:ReadonlyMap<string,number>}{
 const effects:ExpectedStockEffect[]=[];let hasScope=false;
 const groups=new Map<string,unknown[]>(),opIds=new Set<string>(),orders=new Map<string,number>();
 for(const row of receipts){
  if(!archiveObject(row,['businessId','opId','orderId','kind','fingerprint','revision'])||businessId===null||row.businessId!==businessId)throw integrityError();
  const orderId=id(row.orderId as string),opId=id(row.opId as string);
  if(opIds.has(opId))throw integrityError();opIds.add(opId);
  const group=groups.get(orderId)??[];group.push(row);groups.set(orderId,group);
 }
 for(const row of records){
  if(!archiveObject(row,['businessId','orderId','creationOpId','operationKeys','initial','events'])||businessId===null||row.businessId!==businessId||!archiveInitial(row.initial)||!Array.isArray(row.events)||!row.events.every(archiveEvent))throw integrityError();
  const orderId=id(row.orderId as string);if(orders.has(orderId))throw integrityError();
  // Old envelopes may omit metadata keys; every key actually present must
  // still describe the canonical original input rather than ignored data.
  const original=normalizedInitial(createOrder(row.initial as OrderInput));
  if(!archiveObject(row.initial,['businessId','id','lines'],['clientId','title','dueDate','notes','createdAt','clientSnapshot','workStage'])||!Object.entries(row.initial).every(([key,item])=>sameArchiveValue(item,(original as Record<string,unknown>)[key])))throw integrityError();
  const own=groups.get(orderId)??[];groups.delete(orderId);
  const validated=envelope(row,businessId,orderId,own,observe,lookup,materialEvidence);orders.set(orderId,validated.order.revision);if(validated.order.materialPlan&&!materialEvidence)throw integrityError();
  if(validated.scope!==undefined)hasScope=true;for(const effect of validated.effects)effects.push(effect);
 }
 if(groups.size)throw integrityError();
 return {effects,hasScope,orderRevisions:orders};
}

export type OrderStockCommit={readonly record:RecordEnvelope;readonly receipt:Receipt;readonly ledgers:readonly StockLedgerV5[];readonly bonusRecord?:BonusRecord};
export type OrderStockCoordination={readonly record:RecordEnvelope;readonly order:Order;readonly next:Order;readonly scope:readonly StockLineBinding[]|undefined;readonly command:LocationOrderCommand;readonly receipt:Receipt;readonly repeated:boolean};
export type OrderStockAccess={readonly stores:readonly string[];coordinate(tx:IDBTransaction,read:TxContext['read'],request:OrderStockCoordination,done:(commit:OrderStockCommit|null)=>void):void};
export function appendOrderEvent(record:RecordEnvelope,event:StoredOrderEvent,receipt:Receipt):OrderStockCommit{
 return {record:{...record,events:[...record.events,event],operationKeys:[...record.operationKeys,opKey(receipt.businessId,receipt.opId)]},receipt:{...receipt,fingerprint:storedOrderFingerprint(event)},ledgers:[]};
}

type TxContext={
 businessId:string;
 businessName?:string;
 workspaceRevision?:number;
 documentTemplate?:DocumentTemplate;
 workflow?:OrderWorkflow;
 discountAuthority?:DiscountRuleAuthority;
 bonusAuthority?:BonusRuleAuthority;
 transaction:IDBTransaction;
 orders:IDBObjectStore;
 operations:IDBObjectStore;
 read:<T>(request:IDBRequest<T>,onSuccess:(value:T)=>void)=>void;
};
export class OrderSourceConflictError extends Error{
 readonly sourceKind:'client'|'catalog';readonly sourceId:string;readonly reason:'missing'|'inactive'|'changed'|'unavailable';
 readonly affectedLineIds?:readonly string[];
 constructor(sourceKind:'client'|'catalog',sourceId:string,reason:'missing'|'inactive'|'changed'|'unavailable',affectedLineIds?:readonly string[]){
  const messages={missing:'Выбранная запись справочника больше недоступна.',inactive:'Выбранная позиция каталога неактивна.',changed:'Выбранная запись справочника изменилась. Проверьте и явно выберите актуальный вариант.',unavailable:'Справочник недоступен для проверки новой связи.'};
  super(messages[reason]);this.name='OrderSourceConflictError';this.sourceKind=sourceKind;this.sourceId=sourceId;this.reason=reason;
  if(affectedLineIds!==undefined)this.affectedLineIds=[...affectedLineIds];
 }
}
function sameClientSource(a:ClientSnapshot|undefined,b:ClientSnapshot):boolean{
 return !!a&&a.businessId===b.businessId&&a.clientId===b.clientId&&a.clientRevision===b.clientRevision&&a.name===b.name&&samePrepaymentRule(a.prepaymentRule,b.prepaymentRule);
}
function sameCatalogSource(a:CatalogLineSnapshot|undefined,b:CatalogLineSnapshot):boolean{
 return !!a&&a.businessId===b.businessId&&a.catalogId===b.catalogId&&a.catalogVersion===b.catalogVersion&&a.name===b.name&&a.unit===b.unit&&a.unitPrice===b.unitPrice&&a.unitCost===b.unitCost&&samePrepaymentRule(a.prepaymentRule,b.prepaymentRule);
}
export class OrderStageConflictError extends Error{
 constructor(){super('Этап изменился или недоступен. Выберите актуальный этап заказа.');this.name='OrderStageConflictError';}
}
function attestOrderStage(ctx:TxContext,stage:OrderStage|undefined|null){
 if(!stage)return;
 const current=ctx.workflow?.stages.find(row=>row.id===stage.id);
 if(!current||current.name!==stage.name)throw new OrderStageConflictError();
}
/** Only new/changed selections require current directory evidence; historical source data remains detached. */
function attestNewSources(ctx:TxContext,previous:Order|null,next:Order,done:()=>void){
 if(!previous)attestOrderStage(ctx,next.workStage);
 const client=next.clientSnapshot&&!sameClientSource(previous?.clientSnapshot,next.clientSnapshot)?next.clientSnapshot:undefined;
 const previousCatalog=new Map<string,CatalogLineSnapshot|undefined>(previous?.lines.map(line=>[line.id,line.catalogSnapshot])??[]);
 const byCatalog=new Map<string,{lineId:string;source:CatalogLineSnapshot}[]>();
 for(const line of next.lines){
  const source=line.catalogSnapshot;
  if(!source||sameCatalogSource(previousCatalog.get(line.id),source))continue;
  const group=byCatalog.get(source.catalogId)??[];group.push({lineId:line.id,source});byCatalog.set(source.catalogId,group);
 }
 const catalogs=[...byCatalog.entries()];
 if(!client&&!catalogs.length){done();return;}
 if(!DIRECTORY_STORES.every(name=>ctx.transaction.objectStoreNames.contains(name))){
  if(client)throw new OrderSourceConflictError('client',client.clientId,'unavailable');
  const [catalogId,expected]=catalogs[0];throw new OrderSourceConflictError('catalog',catalogId,'unavailable',expected.map(row=>row.lineId));
 }
 function checkCatalog(index:number){
  const selected=catalogs[index];if(!selected){done();return;}
  const [catalogId,expected]=selected,lineIds=expected.map(row=>row.lineId);
  readValidatedDirectoryEntry(ctx.transaction,ctx.businessId,'catalog',catalogId,ctx.read,current=>{
   if(!current)throw new OrderSourceConflictError('catalog',catalogId,'missing',lineIds);
   if(!current.active)throw new OrderSourceConflictError('catalog',catalogId,'inactive',lineIds);
   const actual=snapshotCatalogItem(current,ctx.businessId);
   const mismatches=expected.filter(row=>!sameCatalogSource(actual,row.source)).map(row=>row.lineId);
   if(mismatches.length)throw new OrderSourceConflictError('catalog',catalogId,'changed',mismatches);
   checkCatalog(index+1);
  },()=>{throw new OrderSourceConflictError('catalog',catalogId,'unavailable',lineIds);});
 }
 if(client){
  readValidatedDirectoryEntry(ctx.transaction,ctx.businessId,'client',client.clientId,ctx.read,current=>{
   if(!current)throw new OrderSourceConflictError('client',client.clientId,'missing');
   if(!sameClientSource(snapshotClient(current,ctx.businessId),client))throw new OrderSourceConflictError('client',client.clientId,'changed');
   checkCatalog(0);
  },()=>{throw new OrderSourceConflictError('client',client.clientId,'unavailable');});
 }else checkCatalog(0);
}
export type OrderDocumentSnapshot={readonly businessId:string;readonly businessName:string;readonly documentTemplate?:DocumentTemplate;readonly order:Order|null};
export type OrderListSnapshot={readonly businessId:string;readonly businessName:string;readonly workspaceRevision:number;readonly documentTemplate?:DocumentTemplate;readonly rows:readonly Order[]};
export interface LocalOrderStore{
 createLocalOrder(input:OrderInput,opId:string,expectedAutomaticStage?:OrderStage|null):Promise<Order>;
 applyLocalOrder(command:LocationOrderCommand):Promise<Order>;
 readLocalOrder(orderId:string):Promise<Order|null>;
 readLocalOrderDocumentSnapshot(orderId:string):Promise<OrderDocumentSnapshot>;
 listLocalOrders():Promise<Order[]>;
 readLocalOrderListSnapshot():Promise<OrderListSnapshot>;
}
export function createOrderStores(db:IDBDatabase){
 if(!db.objectStoreNames.contains(ORDER_STORE)){
  const s=db.createObjectStore(ORDER_STORE,{keyPath:['businessId','orderId']});s.createIndex(BUSINESS_INDEX,'businessId');s.createIndex(OP_KEYS_INDEX,'operationKeys',{multiEntry:true,unique:true});
 }
 if(!db.objectStoreNames.contains(OPERATION_STORE)){
  const s=db.createObjectStore(OPERATION_STORE,{keyPath:['businessId','opId']});s.createIndex(ORDER_INDEX,['businessId','orderId']);s.createIndex(BUSINESS_INDEX,'businessId');
 }
}
export function makeOrderStore(db:IDBDatabase,readWorkspaceIdentity:(raw:unknown)=>string|{businessId:string;businessName:string;workspaceRevision?:number;workflow?:OrderWorkflow;documentTemplate?:DocumentTemplate;discountRules?:readonly DiscountRuleVersion[];bonusRules?:readonly BonusRuleVersion[]},isClosed:()=>boolean,guard?:TransactionGuard,stockAccess?:OrderStockAccess):LocalOrderStore{
 function run<T>(write:boolean,work:(ctx:TxContext,finish:(value:T)=>void)=>void,withStock=false):Promise<T>{
  return new Promise((resolve,reject)=>{
   if(isClosed()){reject(new Error('Локальная база закрыта или обновлена.'));return;}
   // A v4 write holds both directory stores for an atomic source check; old v3 callers still support unlinked orders.
   const scope=withStock&&stockAccess?[...stockAccess.stores]:[WORKSPACE_STORE,ORDER_STORE,OPERATION_STORE,...(write&&DIRECTORY_STORES.every(name=>db.objectStoreNames.contains(name))?DIRECTORY_STORES:[])];
   const tx=db.transaction(scope,write?'readwrite':'readonly');
   const orders=tx.objectStore(ORDER_STORE),operations=tx.objectStore(OPERATION_STORE);
   let result:T,completed=false,failure:unknown;
   function fail(error:unknown){
    failure=error instanceof DOMException&&error.name==='TransactionInactiveError'?new Error('Сохранение прервано.',{cause:error}):error;
    try{tx.abort();}catch{}
   }
   function read<R>(request:IDBRequest<R>,success:(value:R)=>void){
    request.onsuccess=()=>{try{success(request.result);}catch(error){fail(error);}};
   }
   tx.oncomplete=()=>completed?resolve(result):reject(failure??new Error('Операция не подтверждена.'));
   tx.onabort=()=>reject(failure??tx.error??new Error('Сохранение прервано.'));
   const start=()=>read(tx.objectStore(WORKSPACE_STORE).get('current'),raw=>{
    const identity=readWorkspaceIdentity(raw),businessId=typeof identity==='string'?identity:identity.businessId;
    const businessName=typeof identity==='string'?undefined:identity.businessName;
    work({businessId,businessName,workspaceRevision:typeof identity==='string'?undefined:identity.workspaceRevision,documentTemplate:typeof identity==='string'?undefined:identity.documentTemplate,workflow:typeof identity==='string'?undefined:identity.workflow,discountAuthority:typeof identity==='string'||!identity.discountRules?undefined:new DiscountRuleAuthority(businessId,identity.discountRules),bonusAuthority:typeof identity==='string'||!identity.bonusRules?undefined:new BonusRuleAuthority(businessId,identity.bonusRules),transaction:tx,orders,operations,read},value=>{result=value;completed=true;});
   });
   if(guard)guard(tx,read,start);else start();
  });
 }
 // Multi-entry unique index reserves operation identities even if a separate receipt is lost.
 function checkAllocation(ctx:TxContext,opId:string,repeated:boolean,then:()=>void){
  if(repeated){then();return;}
  ctx.read(ctx.orders.index(OP_KEYS_INDEX).get(opKey(ctx.businessId,opId)),existing=>{
   if(existing!==undefined)throw integrityError();
   then();
  });
 }
 function readEnvelope(ctx:TxContext,orderId:string,then:(value:ReturnType<typeof envelope>|null)=>void){
  ctx.read(ctx.orders.get([ctx.businessId,orderId]),raw=>{
   ctx.read(ctx.operations.index(ORDER_INDEX).getAll([ctx.businessId,orderId]),receipts=>{
    if(raw===undefined){if(receipts.length)throw integrityError();then(null);return;}
    const value=envelope(raw,ctx.businessId,orderId,receipts);if(value.order.discount){if(!ctx.discountAuthority)throw integrityError();ctx.discountAuthority.attest(value.order.discount);}if(value.order.bonus){if(!ctx.bonusAuthority)throw integrityError();ctx.bonusAuthority.attest(value.order.bonus.quote,value.order.bonus.ruleRevision);}then(value);
   });
  });
 }
 function readList(ctx:TxContext,finish:(rows:Order[])=>void){
   ctx.read(ctx.orders.index(BUSINESS_INDEX).getAll(ctx.businessId),raw=>{
    ctx.read(ctx.operations.index(BUSINESS_INDEX).getAll(ctx.businessId),receipts=>{
     const grouped=new Map<string,Receipt[]>();
     for(const receipt of receipts as Receipt[]){
      const group=grouped.get(receipt.orderId)??[];
      group.push(receipt);grouped.set(receipt.orderId,group);
     }
     const orders=raw.map(record=>{
      const orderId=id(record?.orderId),own=grouped.get(orderId)??[];
      grouped.delete(orderId);
      const order=envelope(record,ctx.businessId,orderId,own).order;if(order.discount){if(!ctx.discountAuthority)throw integrityError();ctx.discountAuthority.attest(order.discount);}if(order.bonus){if(!ctx.bonusAuthority)throw integrityError();ctx.bonusAuthority.attest(order.bonus.quote,order.bonus.ruleRevision);}return order;
     });
     if(grouped.size)throw integrityError();
     finish(orders);
    });
   });
 }
 return {
  createLocalOrder:(input,opId,expectedAutomaticStage)=>run<Order>(true,(ctx,finish)=>{
   if(input.businessId!==ctx.businessId)throw new Error('Заказ относится к другому бизнесу.');
   const {order,record,receipt}=prepareOrderCreation(input,opId);
   ctx.read(ctx.operations.get([ctx.businessId,receipt.opId]),rawReceipt=>{
    const repeated=matches(rawReceipt,receipt);
    checkAllocation(ctx,receipt.opId,repeated,()=>readEnvelope(ctx,order.id,existing=>{
     if(repeated){
      if(!existing||existing.record.creationOpId!==receipt.opId)throw integrityError();
      finish(existing.order);return;
     }
     if(existing!==null)throw new Error('Заказ с таким идентификатором уже существует.');
     // Automatic stage is a condition of this new creation, not another
     // historical field. Exact receipt replay above never reassigns it.
     if(expectedAutomaticStage!==undefined&&(!ctx.workflow||!sameOrderStage(initialOrderStage(ctx.workflow),expectedAutomaticStage)||!sameOrderStage(order.workStage,expectedAutomaticStage)))throw new OrderStageConflictError();
     attestNewSources(ctx,null,order,()=>{
      ctx.orders.add(record);
      ctx.operations.add(receipt);
      finish(order);
     });
    }));
   });
  }),
  applyLocalOrder:async original=>{
   // A submitted receipt/refund keeps its exact operation and references even
   // if the caller changes an input object while IndexedDB is opening.
   const payment=original?.action?.type==='receive'||original?.action?.type==='refund',priority=original?.action?.type==='set_priority',command=payment||priority||original.locationSources!==undefined||original.discountGeneration!==undefined||original.bonusGeneration!==undefined?structuredClone(original):original;
   const checkArchive=priority||payment&&Object.hasOwn(command.action,'payment');
   return run<Order>(true,(ctx,finish)=>{
   if(command.businessId!==ctx.businessId)throw new Error('Операция относится к другому бизнесу.');
   const orderId=id(command.orderId),opId=id(command.opId),action=normalizeOrderAction(command.action);
   if(action.type==='confirm'&&action.prepayment?.kind==='quick_sale')throw new Error('Быстрая продажа выполняется отдельной операцией.');
   const normalized:LocationOrderCommand={businessId:ctx.businessId,orderId,opId,expectedRevision:command.expectedRevision,action,...(Object.hasOwn(command,'locationSources')?{locationSources:normalizeOrderLocationSources(command.locationSources)}:{}),...(Object.hasOwn(command,'discountGeneration')?{discountGeneration:nonNegativeInteger(command.discountGeneration as number,'Версия восстановления')}: {}),...(Object.hasOwn(command,'bonusGeneration')?{bonusGeneration:nonNegativeInteger(command.bonusGeneration as number,'Версия восстановления')}: {})};if((action.type==='confirm'&&!!action.discount)!==Object.hasOwn(normalized,'discountGeneration'))throw integrityError();if(normalized.locationSources&&!['fulfill_line','manufacture_line'].includes(action.type))throw integrityError();
   const receipt:Receipt={businessId:ctx.businessId,opId,orderId,kind:'command',fingerprint:orderActionFingerprint(action),revision:command.expectedRevision+1};
   ctx.read(ctx.operations.get([ctx.businessId,opId]),rawReceipt=>{
    // For stock-aware commands the full fingerprint also binds the persisted
    // effects. Prove its action through the replayed envelope, not through a
    // caller-supplied reconstruction of that metadata.
    const repeated=rawReceipt!==undefined;
    if(repeated)matches(rawReceipt,{...receipt,fingerprint:(rawReceipt as Receipt).fingerprint});
    checkAllocation(ctx,opId,repeated,()=>readEnvelope(ctx,orderId,existing=>{
     if(existing===null)throw integrityError();
     const {record,order,scope}=existing;const requiresBonusGeneration=action.type==='confirm'?!!action.bonus:!!order.bonus&&bonusRelevant(action);if(requiresBonusGeneration!==Object.hasOwn(normalized,'bonusGeneration'))throw new Error('Версия восстановления бонусов не подтверждена. Откройте действие заново.');const next=applyOrderCommand(order,normalized);
     const v2=action.type==='confirm'?action.materialPlan!==undefined:order.materialPlan!==undefined&&['manufacture_line','fulfill_line','cancel_line','cancel_all'].includes(action.type);
     const hasStockEffect=v2||['fulfill_line','cancel_line','cancel_all'].includes(action.type)&&scope?.some(line=>line.mode==='tracked');
     if((hasStockEffect||checkArchive)&&!stockAccess)throw integrityError();
     const withStock=stockAccess&&(action.type==='confirm'||hasStockEffect||executionAction(action)||!!order.bonus&&bonusRelevant(action));
     const needed={record,order,next,scope,command:normalized,receipt,repeated};
     function commit(value:OrderStockCommit|null){
      if(!value)throw integrityError();
      ctx.orders.put(value.record);ctx.operations.add(value.receipt);
      for(const ledger of value.ledgers)ctx.transaction.objectStore(STOCK_STORE).put(ledger);if(value.bonusRecord)ctx.transaction.objectStore(BONUS_STORE).add(value.bonusRecord);
      finish(next);
     }
     if(repeated){
      const prior=record.events.find(event=>event.opId===opId);if(!matchesOrderLocations(prior,normalized)||normalized.locationSources&&prior?.expectedRevision!==normalized.expectedRevision)throw integrityError();
      if(v2&&record.events.find(event=>event.opId===opId)?.expectedRevision!==normalized.expectedRevision||normalized.bonusGeneration!==undefined&&prior?.bonusGeneration!==normalized.bonusGeneration)throw integrityError();
      if(next!==order)throw integrityError();
      if(withStock)stockAccess!.coordinate(ctx.transaction,ctx.read,needed,value=>{if(value!==null)throw integrityError();finish(order);});
      else finish(order);
      return;
     }
     if(next===order)throw integrityError();
     if(action.type==='set_work_stage')attestOrderStage(ctx,action.stage);
     attestNewSources(ctx,order,next,()=>{
      if(withStock||checkArchive)stockAccess!.coordinate(ctx.transaction,ctx.read,{...needed,receipt:{...receipt,revision:next.revision}},commit);
      else commit(appendOrderEvent(record,normalized,{...receipt,revision:next.revision}));
     });
    }));
   });
  },checkArchive||['confirm','manufacture_line','fulfill_line','cancel_line','cancel_all','receive','refund','set_price'].includes(command?.action?.type));
  },
  readLocalOrder:orderId=>run<Order|null>(false,(ctx,finish)=>readEnvelope(ctx,id(orderId),value=>finish(value?.order??null))),
  // Same readonly workspace/order/receipt transaction: the seller is independently current, not inferred from order revision.
  readLocalOrderDocumentSnapshot:orderId=>run<OrderDocumentSnapshot>(false,(ctx,finish)=>{
   const businessName=ctx.businessName;
   if(typeof businessName!=='string'||!businessName.trim())throw new Error('Название текущего бизнеса не подтверждено.');
   readEnvelope(ctx,id(orderId),value=>finish({businessId:ctx.businessId,businessName,...(ctx.documentTemplate?{documentTemplate:ctx.documentTemplate}:{}),order:value?.order??null}));
  }),
  listLocalOrders:()=>run<Order[]>(false,readList),
  readLocalOrderListSnapshot:()=>run<OrderListSnapshot>(false,(ctx,finish)=>{
   const {businessId,businessName,workspaceRevision,documentTemplate}=ctx;
   if(!businessName||workspaceRevision===undefined||!Number.isSafeInteger(workspaceRevision)||workspaceRevision<0)throw new Error('Рабочее пространство отчёта не подтверждено.');
   readList(ctx,rows=>finish({businessId,businessName,workspaceRevision,...(documentTemplate?{documentTemplate}:{}),rows}));
  }),
 };
}
