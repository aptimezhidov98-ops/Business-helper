import { applyOrderCommand,createOrder,normalizeOrderAction,orderActionFingerprint,normalizedLineInput,type Order,type OrderCommand,type OrderInput } from '../../../packages/domain/src/orders.ts';
import { snapshotClient,type ClientSnapshot } from '../../../packages/domain/src/clients.ts';
import { snapshotCatalogItem,type CatalogLineSnapshot } from '../../../packages/domain/src/catalog.ts';
import { DIRECTORY_STORES,readValidatedDirectoryEntry } from './directory-store.ts';

export const ORDER_STORE='orders';
export const OPERATION_STORE='order_operations';
const BUSINESS_INDEX='business';
const ORDER_INDEX='order';
const OP_KEYS_INDEX='operation_keys';
const WORKSPACE_STORE='workspace_state';
type RecordEnvelope={businessId:string;orderId:string;creationOpId:string;operationKeys:readonly string[];initial:OrderInput;events:readonly OrderCommand[]};
type Receipt={businessId:string;opId:string;orderId:string;kind:'create'|'command';fingerprint:string;revision:number};
function id(value:string):string{
 if(typeof value!=='string'||!/^[a-zA-Z0-9_-]{1,128}$/.test(value))throw new Error('Некорректный идентификатор.');
 return value;
}
const opKey=(businessId:string,opId:string)=>businessId+':'+opId;
function normalizedInitial(order:Order):OrderInput{
 return {businessId:order.businessId,id:order.id,clientId:order.clientId,title:order.title,dueDate:order.dueDate,notes:order.notes,createdAt:order.createdAt,lines:order.lines.map(normalizedLineInput),...(order.clientSnapshot?{clientSnapshot:{...order.clientSnapshot}}:{})};
}
function creationFingerprint(initial:OrderInput):string{
 const root=[initial.businessId,initial.id,initial.clientId??null,initial.lines.map(l=>[l.id,l.label,l.unit,l.quantityMilli,l.unitPrice,l.unitCost])];
 const metadata=[initial.title??initial.lines[0].label,initial.dueDate??null,initial.notes??'',initial.createdAt??null];
 // Preserve established fingerprints for old orders, including default-metadata orders.
 const legacy=metadata[0]===initial.lines[0].label&&metadata[1]===null&&metadata[2]===''&&metadata[3]===null?root:[...root,...metadata];
 if(!initial.clientSnapshot&&!initial.lines.some(line=>line.catalogSnapshot))return JSON.stringify(legacy);
 return JSON.stringify([...legacy,{clientSnapshot:initial.clientSnapshot??null,lineCatalogSnapshots:initial.lines.map(line=>line.catalogSnapshot??null)}]);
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
function envelope(value:unknown,businessId:string,orderId:string,receipts:readonly unknown[]):{record:RecordEnvelope;order:Order}{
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
 const keys=[opKey(businessId,creationId)];
 for(const event of record.events){
  const next=applyOrderCommand(order,event);
  if(next===order)throw integrityError();
  if(!verifyReceipt(receiptById.get(event.opId),{businessId,orderId,opId:event.opId,kind:'command',fingerprint:orderActionFingerprint(event.action),revision:next.revision},true))throw integrityError();
  keys.push(opKey(businessId,event.opId));
  order=next;
 }
 if(record.operationKeys.length!==keys.length||keys.some((key,i)=>record.operationKeys[i]!==key)||new Set(keys).size!==keys.length)throw integrityError();
 return {record,order};
}
type TxContext={
 businessId:string;
 businessName?:string;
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
 return !!a&&a.businessId===b.businessId&&a.clientId===b.clientId&&a.clientRevision===b.clientRevision&&a.name===b.name;
}
function sameCatalogSource(a:CatalogLineSnapshot|undefined,b:CatalogLineSnapshot):boolean{
 return !!a&&a.businessId===b.businessId&&a.catalogId===b.catalogId&&a.catalogVersion===b.catalogVersion&&a.name===b.name&&a.unit===b.unit&&a.unitPrice===b.unitPrice&&a.unitCost===b.unitCost;
}
/** Only new/changed selections require current directory evidence; historical source data remains detached. */
function attestNewSources(ctx:TxContext,previous:Order|null,next:Order,done:()=>void){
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
export type OrderDocumentSnapshot={readonly businessId:string;readonly businessName:string;readonly order:Order|null};
export interface LocalOrderStore{
 createLocalOrder(input:OrderInput,opId:string):Promise<Order>;
 applyLocalOrder(command:OrderCommand):Promise<Order>;
 readLocalOrder(orderId:string):Promise<Order|null>;
 readLocalOrderDocumentSnapshot(orderId:string):Promise<OrderDocumentSnapshot>;
 listLocalOrders():Promise<Order[]>;
}
export function createOrderStores(db:IDBDatabase){
 if(!db.objectStoreNames.contains(ORDER_STORE)){
  const s=db.createObjectStore(ORDER_STORE,{keyPath:['businessId','orderId']});s.createIndex(BUSINESS_INDEX,'businessId');s.createIndex(OP_KEYS_INDEX,'operationKeys',{multiEntry:true,unique:true});
 }
 if(!db.objectStoreNames.contains(OPERATION_STORE)){
  const s=db.createObjectStore(OPERATION_STORE,{keyPath:['businessId','opId']});s.createIndex(ORDER_INDEX,['businessId','orderId']);s.createIndex(BUSINESS_INDEX,'businessId');
 }
}
export function makeOrderStore(db:IDBDatabase,readWorkspaceIdentity:(raw:unknown)=>string|{businessId:string;businessName:string},isClosed:()=>boolean):LocalOrderStore{
 function run<T>(write:boolean,work:(ctx:TxContext,finish:(value:T)=>void)=>void):Promise<T>{
  return new Promise((resolve,reject)=>{
   if(isClosed()){reject(new Error('Локальная база закрыта или обновлена.'));return;}
   // A v4 write holds both directory stores for an atomic source check; old v3 callers still support unlinked orders.
   const scope=[WORKSPACE_STORE,ORDER_STORE,OPERATION_STORE,...(write&&DIRECTORY_STORES.every(name=>db.objectStoreNames.contains(name))?DIRECTORY_STORES:[])];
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
   read(tx.objectStore(WORKSPACE_STORE).get('current'),raw=>{
    const identity=readWorkspaceIdentity(raw),businessId=typeof identity==='string'?identity:identity.businessId;
    const businessName=typeof identity==='string'?undefined:identity.businessName;
    work({businessId,businessName,transaction:tx,orders,operations,read},value=>{result=value;completed=true;});
   });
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
    then(envelope(raw,ctx.businessId,orderId,receipts));
   });
  });
 }
 return {
  createLocalOrder:(input,opId)=>run<Order>(true,(ctx,finish)=>{
   if(input.businessId!==ctx.businessId)throw new Error('Заказ относится к другому бизнесу.');
   const order=createOrder(input),initial=normalizedInitial(order);
   const receipt:Receipt={businessId:ctx.businessId,opId:id(opId),orderId:order.id,kind:'create',fingerprint:creationFingerprint(initial),revision:0};
   ctx.read(ctx.operations.get([ctx.businessId,receipt.opId]),rawReceipt=>{
    const repeated=matches(rawReceipt,receipt);
    checkAllocation(ctx,receipt.opId,repeated,()=>readEnvelope(ctx,order.id,existing=>{
     if(repeated){
      if(!existing||existing.record.creationOpId!==receipt.opId)throw integrityError();
      finish(existing.order);return;
     }
     if(existing!==null)throw new Error('Заказ с таким идентификатором уже существует.');
     attestNewSources(ctx,null,order,()=>{
      ctx.orders.add({businessId:ctx.businessId,orderId:order.id,creationOpId:receipt.opId,operationKeys:[opKey(ctx.businessId,receipt.opId)],initial,events:[]} satisfies RecordEnvelope);
      ctx.operations.add(receipt);
      finish(order);
     });
    }));
   });
  }),
  applyLocalOrder:command=>run<Order>(true,(ctx,finish)=>{
   if(command.businessId!==ctx.businessId)throw new Error('Операция относится к другому бизнесу.');
   const orderId=id(command.orderId),opId=id(command.opId),action=normalizeOrderAction(command.action);
   const normalized:OrderCommand={businessId:ctx.businessId,orderId,opId,expectedRevision:command.expectedRevision,action};
   const receipt:Receipt={businessId:ctx.businessId,opId,orderId,kind:'command',fingerprint:orderActionFingerprint(action),revision:command.expectedRevision+1};
   ctx.read(ctx.operations.get([ctx.businessId,opId]),rawReceipt=>{
    const repeated=matches(rawReceipt,receipt);
    checkAllocation(ctx,opId,repeated,()=>readEnvelope(ctx,orderId,existing=>{
     if(existing===null)throw integrityError();
     const {record,order}=existing,next=applyOrderCommand(order,normalized);
     if(repeated){
      if(next!==order)throw integrityError();
      finish(order);return;
     }
     if(next===order)throw integrityError();
     attestNewSources(ctx,order,next,()=>{
      ctx.orders.put({...record,events:[...record.events,normalized],operationKeys:[...record.operationKeys,opKey(ctx.businessId,opId)]} satisfies RecordEnvelope);
      ctx.operations.add({...receipt,revision:next.revision});
      finish(next);
     });
    }));
   });
  }),
  readLocalOrder:orderId=>run<Order|null>(false,(ctx,finish)=>readEnvelope(ctx,id(orderId),value=>finish(value?.order??null))),
  // Same readonly workspace/order/receipt transaction: the seller is independently current, not inferred from order revision.
  readLocalOrderDocumentSnapshot:orderId=>run<OrderDocumentSnapshot>(false,(ctx,finish)=>{
   const businessName=ctx.businessName;
   if(typeof businessName!=='string'||!businessName.trim())throw new Error('Название текущего бизнеса не подтверждено.');
   readEnvelope(ctx,id(orderId),value=>finish({businessId:ctx.businessId,businessName,order:value?.order??null}));
  }),
  listLocalOrders:()=>run<Order[]>(false,(ctx,finish)=>{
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
      return envelope(record,ctx.businessId,orderId,own).order;
     });
     if(grouped.size)throw integrityError();
     finish(orders);
    });
   });
  }),
 };
}
