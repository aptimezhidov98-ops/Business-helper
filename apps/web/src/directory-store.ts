import {locationRecords,type StockLocation} from '../../../packages/domain/src/stock-locations.ts';
import {createSupplier,type Supplier,type SupplierInput,type SupplierEditInput} from '../../../packages/domain/src/suppliers.ts';
import type {TransactionGuard,DirectoryReplacementPin,DirectoryReplacementBackupAccess} from './local-backup.ts';
import type {CostingRef} from './costing-store.ts';
import { createClient,type Client,type ClientRecordInput,type ClientEditInput } from '../../../packages/domain/src/clients.ts';
import { createCatalogItem,type CatalogItem,type CatalogRecordInput,type CatalogEditInput,type PriceRule } from '../../../packages/domain/src/catalog.ts';
import {normalizePrepaymentRule,samePrepaymentRule,type PrepaymentRule} from '../../../packages/domain/src/prepayment.ts';
import { nonNegativeInteger,positiveInteger } from '../../../packages/domain/src/money.ts';
import {STOCK_STORE,assertStockCatalogChange} from './stock-store.ts';

export const DIRECTORY_STORES=['directory_records','directory_operations'] as const;
const [RECORDS,OPERATIONS]=DIRECTORY_STORES;
const WORKSPACE='workspace_state';
const SCOPE='scope',ENTITY='entity',OP_KEYS='operation_keys';
export type DirectoryKind='client'|'catalog';
type Kind=DirectoryKind|'supplier';
type EntryByKind={client:Client;catalog:CatalogItem;supplier:Supplier};
type InputByKind={client:ClientRecordInput;catalog:CatalogRecordInput;supplier:SupplierInput};
type Entry=EntryByKind[Kind];
export type DirectoryImportSnapshot={readonly businessId:string;readonly kind:DirectoryKind;readonly generation:number;readonly entries:readonly EntryByKind[DirectoryKind][]};
export type SupplierDirectorySnapshot={readonly businessId:string;readonly generation:number;readonly entries:readonly Supplier[]};
export type DirectoryAppendCommand=
 | {readonly kind:'client';readonly input:ClientEditInput;readonly expectedRevision:number|null;readonly opId:string;readonly replace?:true}
 | {readonly kind:'catalog';readonly input:CatalogEditInput;readonly expectedRevision:number|null;readonly opId:string;readonly replace?:true};
export type DirectoryAppendPlan={readonly snapshot:DirectoryImportSnapshot;readonly commands:readonly DirectoryAppendCommand[];readonly replacementBackup?:DirectoryReplacementPin};
export type DirectoryAppendResult={readonly count:number;readonly replayed:boolean};
export class DirectoryImportConflictError extends Error{
 constructor(){super('Справочник или бизнес изменился после предпросмотра. Проверьте файл заново. Данные не изменены.');this.name='DirectoryImportConflictError';}
}
export class DirectoryRevisionConflictError extends Error{
 readonly current:Client|CatalogItem|null;
 constructor(current:Client|CatalogItem|null){
  super('Версия записи изменилась. Проверьте текущие данные.');this.name='DirectoryRevisionConflictError';this.current=current;
 }
}
export class SupplierRevisionConflictError extends Error{
 constructor(){super('Версия поставщика изменилась. Откройте актуальную карточку.');this.name='SupplierRevisionConflictError';}
}
type Envelope={businessId:string;kind:Kind;entityId:string;operationKeys:readonly string[];record:Entry};
type Receipt={businessId:string;kind:Kind;entityId:string;opId:string;revision:number;fingerprint:string};
const CLIENT_FIELDS=['businessId','id','name','phone','contact','note'];
const SUPPLIER_FIELDS=['businessId','id','name','contact','note','archived'];
const CATALOG_FIELDS=['businessId','id','name','kind','unit','active','unitCost','priceRule'];
function obj(value:unknown):value is Record<string,unknown>{return typeof value==='object'&&value!==null&&!Array.isArray(value);}
function exact(value:unknown,keys:readonly string[]):value is Record<string,unknown>{return obj(value)&&Object.keys(value).length===keys.length&&keys.every(k=>Object.hasOwn(value,k));}
function id(value:unknown):string{
 if(typeof value!=='string'||!/^[a-zA-Z0-9_-]{1,128}$/.test(value))throw new Error('Некорректный идентификатор справочника.');
 return value;
}
export class DirectoryIntegrityError extends Error{
 constructor(){super('Запись справочника и журнал операций не согласованы. Данные не изменены.');this.name='DirectoryIntegrityError';}
}
function integrity():DirectoryIntegrityError{return new DirectoryIntegrityError();}
const operationKey=(businessId:string,opId:string)=>businessId+':'+opId;
function sameShape(value:unknown,canonical:unknown):boolean{
 if(!obj(canonical))return value===canonical;
 return exact(value,Object.keys(canonical))&&Object.entries(canonical).every(([key,wanted])=>sameShape(value[key],wanted));
}
function normalized<K extends Kind>(kind:K,input:unknown,revision:number):EntryByKind[K]{
 const entry=kind==='client'?createClient(input as ClientRecordInput):kind==='catalog'?createCatalogItem(input as CatalogRecordInput):createSupplier(input as SupplierInput);
 return {...entry,revision} as EntryByKind[K];
}
function canonical<K extends Kind>(kind:K,value:unknown):EntryByKind[K]{
 if(!obj(value))throw integrity();
 try{
  const entry=normalized(kind,value,nonNegativeInteger(value.revision as number,'Версия'));
  if(!sameShape(value,entry))throw integrity();
  return entry;
 }catch{throw integrity();}
}
function priceTuple(rule:PriceRule):readonly unknown[]{
 switch(rule.kind){
  case 'manual':return [rule.kind,rule.unitPrice];
  case 'markup':return [rule.kind,rule.basisPoints];
  case 'fixed_profit':return [rule.kind,rule.profit];
 }
}
function prepaymentTag(value:unknown):PrepaymentRule{
 if(!Array.isArray(value)||value.length!==2||value[0]!=='prepayment_v1')throw integrity();
 return normalizePrepaymentRule(value[1]);
}
function fingerprint(kind:Kind,entry:Entry,ref:CostingRef|null=null):string{
 const root=[kind,entry.businessId,entry.id,entry.revision,entry.name];
 if(kind==='supplier'&&'archived'in entry)return JSON.stringify([...root,entry.contact,entry.note,entry.archived]);
 const prepayment='prepaymentRule'in entry&&entry.prepaymentRule?[['prepayment_v1',entry.prepaymentRule]]:[];
 if(kind==='client'&&'phone'in entry)return JSON.stringify([...root,entry.phone,entry.contact,entry.note,...prepayment]);
 if(kind==='catalog'&&'priceRule'in entry)return JSON.stringify([...root,entry.kind,entry.unit,entry.active,entry.unitCost,entry.unitPrice,priceTuple(entry.priceRule),...(ref?[['costing_apply_v1',ref.costingId,ref.costingRevision]]:[]),...prepayment]);
 throw integrity();
}
function decodeFingerprint(kind:Kind,value:string):{entry:Entry;ref:CostingRef|null}{
 try{
  const row:unknown=JSON.parse(value);
  if(!Array.isArray(row)||row[0]!==kind)throw integrity();
  const [,businessId,entityId,revision,name]=row;
  let entry:Entry,ref:CostingRef|null=null;
  if(kind==='client'&&(row.length===8||row.length===9)){
   entry=canonical(kind,{businessId,id:entityId,revision,name,phone:row[5],contact:row[6],note:row[7],...(row.length===9?{prepaymentRule:prepaymentTag(row[8])}:{})});
  }else if(kind==='supplier'&&row.length===8){
   entry=canonical(kind,{businessId,id:entityId,revision,name,contact:row[5],note:row[6],archived:row[7]});
   if(revision===0&&row[7]!==false)throw integrity();
  }else if(kind==='catalog'&&row.length>=11&&row.length<=13){
   let i=11;const tag:unknown=row[i];
   if(Array.isArray(tag)&&tag[0]==='costing_apply_v1'){
    if(tag.length!==3)throw integrity();
    ref={costingId:id(tag[1]),costingRevision:nonNegativeInteger(tag[2],'Версия расчёта')};i++;
   }
   const prepayment=i<row.length?{prepaymentRule:prepaymentTag(row[i++])}:{};
   if(i!==row.length)throw integrity();
   const rule:unknown=row[10];
   if(!Array.isArray(rule)||rule.length!==2)throw integrity();
   const priceRule=rule[0]==='manual'?{kind:rule[0],unitPrice:rule[1]}:rule[0]==='markup'?{kind:rule[0],basisPoints:rule[1]}:rule[0]==='fixed_profit'?{kind:rule[0],profit:rule[1]}:null;
   if(!priceRule)throw integrity();
   entry=canonical(kind,{businessId,id:entityId,revision,name,kind:row[5],unit:row[6],active:row[7],unitCost:row[8],unitPrice:row[9],priceRule,...prepayment});
  }else throw integrity();
  if(fingerprint(kind,entry,ref)!==value)throw integrity();
  return {entry,ref};
 }catch{throw integrity();}
}
function validateEnvelope<K extends Kind>(kind:K,businessId:string,entityId:string,value:unknown,receipts:readonly unknown[]):{envelope:Envelope;entry:EntryByKind[K]}{
 if(!exact(value,['businessId','kind','entityId','operationKeys','record'])||value.businessId!==businessId||value.kind!==kind||value.entityId!==entityId||!Array.isArray(value.operationKeys))throw integrity();
 const entry=canonical(kind,value.record);
 if(entry.id!==entityId||entry.businessId!==businessId||receipts.length!==entry.revision+1||value.operationKeys.length!==receipts.length)throw integrity();
 const history=new Map<number,Receipt>(),ids=new Set<string>();
 for(const row of receipts){
  if(!exact(row,['businessId','kind','entityId','opId','revision','fingerprint'])||row.businessId!==businessId||row.kind!==kind||row.entityId!==entityId||typeof row.opId!=='string'||typeof row.revision!=='number'||typeof row.fingerprint!=='string')throw integrity();
  let revision:number,opId:string;
  try{revision=nonNegativeInteger(row.revision,'Версия');opId=id(row.opId);}catch{throw integrity();}
  if(revision>entry.revision||history.has(revision)||ids.has(opId))throw integrity();
  const historical=decodeFingerprint(kind,row.fingerprint).entry;
  if(revision===entry.revision&&!sameShape(historical,entry))throw integrity();
  if(historical.businessId!==businessId||historical.id!==entityId||historical.revision!==revision)throw integrity();
  history.set(revision,{businessId,kind,entityId,opId,revision,fingerprint:row.fingerprint});ids.add(opId);
 }
 const operationKeys:string[]=[];
 for(let revision=0;revision<receipts.length;revision++){
  const receipt=history.get(revision);
  if(!receipt||value.operationKeys[revision]!==operationKey(businessId,receipt.opId))throw integrity();
  operationKeys.push(operationKey(businessId,receipt.opId));
 }
 return {envelope:{businessId,kind,entityId,operationKeys,record:entry},entry};
}
function wantedEntry<K extends Kind>(kind:K,input:InputByKind[K],expected:number|null):EntryByKind[K]{
 const fields=kind==='client'?CLIENT_FIELDS:kind==='catalog'?CATALOG_FIELDS:SUPPLIER_FIELDS;
 const raw:unknown=input;
 if(!obj(raw)||Object.keys(raw).some(k=>!(kind!=='supplier'&&k==='prepaymentRule')&&!fields.includes(k)))throw new Error('Некорректные данные справочника.');
 if(expected!==null&&fields.some(k=>!Object.hasOwn(raw,k)||raw[k]===undefined))throw new Error('Укажите все поля редактируемой записи.');
 if(kind==='catalog'){
  const rule=raw.priceRule;
  if(!obj(rule)||!(rule.kind==='manual'?exact(rule,['kind','unitPrice']):rule.kind==='markup'?exact(rule,['kind','basisPoints']):rule.kind==='fixed_profit'?exact(rule,['kind','profit']):false))throw new Error('Некорректный способ расчёта цены.');
 }
 const revision=expected===null?0:positiveInteger(nonNegativeInteger(expected,'Версия')+1,'Версия');
 const entry=normalized(kind,input,revision);if(expected===null&&'archived'in entry&&entry.archived)throw Error('Новый поставщик должен быть активным.');return entry;
}

/** Full archives use the existing record/receipt validation, including historical source versions. */
export function validateDirectoryArchive(businessId:string|null,records:readonly unknown[],receipts:readonly unknown[],applied?:(item:CatalogItem,ref:CostingRef)=>void):ReadonlyMap<string,Entry>{
 const history=new Map<string,Entry>(),groups=new Map<string,unknown[]>(),opIds=new Set<string>(),entities=new Set<string>();
 const entityKey=(kind:Kind,entityId:string)=>JSON.stringify([kind,entityId]);
 for(const row of receipts){
  if(!obj(row)||row.businessId!==businessId||businessId===null||(row.kind!=='client'&&row.kind!=='catalog'&&row.kind!=='supplier'))throw integrity();
  const entityId=id(row.entityId),opId=id(row.opId),key=entityKey(row.kind,entityId);
  if(opIds.has(opId))throw integrity();opIds.add(opId);
  const group=groups.get(key)??[];group.push(row);groups.set(key,group);
 }
 for(const row of records){
  if(!obj(row)||row.businessId!==businessId||businessId===null||(row.kind!=='client'&&row.kind!=='catalog'&&row.kind!=='supplier'))throw integrity();
  const entityId=id(row.entityId),key=entityKey(row.kind,entityId);
  if(entities.has(key))throw integrity();entities.add(key);
  const own=groups.get(key)??[];groups.delete(key);
  validateEnvelope(row.kind,businessId,entityId,row,own);
  for(const raw of own){const receipt=raw as Receipt;const {entry,ref}=decodeFingerprint(row.kind,receipt.fingerprint);if(ref){if(!applied||!('priceRule'in entry))throw integrity();applied(entry,ref);}history.set(JSON.stringify([row.kind,entityId,entry.revision]),entry);}
 }
 if(groups.size)throw integrity();
 return history;
}

// Only used after full archive validation. Ordinary directory inputs cannot manufacture a costing tag.
// The legacy stockless fallback cannot ignore a positive witness of costing, even if its store was damaged.
export function hasCostingReceipt(rows:readonly unknown[]):boolean{
 return rows.some(raw=>{
  if(!obj(raw)||raw.kind!=='catalog'||typeof raw.fingerprint!=='string')return false;
  try{
   const row:unknown=JSON.parse(raw.fingerprint);if(!Array.isArray(row)||row.length<=11)return false;
   // A valid rule-only tail is not a costing application. Any other
   // positive tail remains a conservative witness for the legacy guard.
   if(row.length===12){try{prepaymentTag(row[11]);return false;}catch{/* costing or malformed tag */}}
   return true;
  }catch{return false;}
 });
}
export function applicationHistory(receipts:readonly unknown[],entityId:string){
 return (receipts as readonly Receipt[]).filter(r=>r.kind==='catalog'&&r.entityId===entityId).sort((a,b)=>a.revision-b.revision).map(r=>{
  const decoded=decodeFingerprint('catalog',r.fingerprint);return {entry:decoded.entry as CatalogItem,ref:decoded.ref,opId:r.opId};
 });
}
export function applicationProjection(records:readonly unknown[],next:CatalogItem,ref:CostingRef,opId:string){
 const key=operationKey(next.businessId,id(opId));
 const previous=(records as readonly Envelope[]).find(e=>e.kind==='catalog'&&e.entityId===next.id);
 const envelope:Envelope={businessId:next.businessId,kind:'catalog',entityId:next.id,operationKeys:[...(previous?.operationKeys??[]),key],record:next};
 const receipt:Receipt={businessId:next.businessId,kind:'catalog',entityId:next.id,opId,revision:next.revision,fingerprint:fingerprint('catalog',next,ref)};
 return {envelope,receipt};
}

export interface LocalDirectoryStore{
 readDirectorySnapshot(kind:DirectoryKind):Promise<DirectoryImportSnapshot>;
 prepareDirectoryReplacementBackup(plan:DirectoryAppendPlan):Promise<DirectoryReplacementPin>;
 appendDirectoryImport(plan:DirectoryAppendPlan):Promise<DirectoryAppendResult>;
 createLocalClient(input:ClientRecordInput,opId:string):Promise<Client>;
 updateLocalClient(input:ClientEditInput,expectedRevision:number,opId:string):Promise<Client>;
 readLocalClient(id:string):Promise<Client|null>;
 listLocalClients():Promise<Client[]>;
 createLocalCatalogItem(input:CatalogRecordInput,opId:string):Promise<CatalogItem>;
 updateLocalCatalogItem(input:CatalogEditInput,expectedRevision:number,opId:string):Promise<CatalogItem>;
 readLocalCatalogItem(id:string):Promise<CatalogItem|null>;
 listLocalCatalogItems():Promise<CatalogItem[]>;
 readLocalSupplierDirectory():Promise<SupplierDirectorySnapshot>;
 createLocalSupplier(input:SupplierInput,opId:string,generation:number):Promise<Supplier>;
 updateLocalSupplier(input:SupplierEditInput,expectedRevision:number,opId:string,generation:number):Promise<Supplier>;
 reviewLocalSupplierOperation(input:SupplierInput,expectedRevision:number|null,opId:string,generation:number):Promise<'committed'|'absent'|'conflict'>;
}
export function createDirectoryStores(db:IDBDatabase){
 if(!db.objectStoreNames.contains(RECORDS)){
  const records=db.createObjectStore(RECORDS,{keyPath:['businessId','kind','entityId']});
  records.createIndex(SCOPE,['businessId','kind']);records.createIndex(OP_KEYS,'operationKeys',{multiEntry:true,unique:true});
 }
 if(!db.objectStoreNames.contains(OPERATIONS)){
  const operations=db.createObjectStore(OPERATIONS,{keyPath:['businessId','opId']});
  operations.createIndex(ENTITY,['businessId','kind','entityId']);operations.createIndex(SCOPE,['businessId','kind']);
 }
}
type TxContext={
 businessId:string;records:IDBObjectStore;operations:IDBObjectStore;places?:readonly StockLocation[];
 read:<T>(request:IDBRequest<T>,success:(value:T)=>void)=>void;
};
type Loaded<K extends Kind>={envelope:Envelope;entry:EntryByKind[K]};
 function readEnvelope<K extends Kind>(ctx:TxContext,kind:K,entityId:string,then:(loaded:Loaded<K>|null)=>void,onIntegrityError?:(error:DirectoryIntegrityError)=>never){
 const key=[ctx.businessId,kind,entityId];
 ctx.read(ctx.records.get(key),raw=>ctx.read(ctx.operations.index(ENTITY).getAll(key),receipts=>{
  let loaded:Loaded<K>|null;
  try{
   if(raw===undefined){if(receipts.length)throw integrity();loaded=null;}
   else loaded=validateEnvelope(kind,ctx.businessId,entityId,raw,receipts);
  }catch(error){
   if(error instanceof DirectoryIntegrityError&&onIntegrityError)return onIntegrityError(error);
   throw error;
  }
  then(loaded);
 }));
}
/** Read through the caller's active transaction, with the same canonical record/receipt checks. */
export function readValidatedDirectoryEntry<K extends Kind>(tx:IDBTransaction,businessId:string,kind:K,entityId:string,read:TxContext['read'],then:(entry:EntryByKind[K]|null)=>void,onIntegrityError?:(error:DirectoryIntegrityError)=>never){
 readEnvelope({businessId,records:tx.objectStore(RECORDS),operations:tx.objectStore(OPERATIONS),read},kind,id(entityId),loaded=>then(loaded?.entry??null),onIntegrityError);
}

export function makeDirectoryStore(db:IDBDatabase,readWorkspaceId:(raw:unknown)=>string,isClosed:()=>boolean,guard?:TransactionGuard,getGeneration:()=>number=()=>0,replacementBackup?:DirectoryReplacementBackupAccess):LocalDirectoryStore{
 function run<T>(write:boolean,work:(ctx:TxContext,finish:(value:T)=>void)=>void,fullArchive=false):Promise<T>{
  return new Promise((resolve,reject)=>{
   if(isClosed()){reject(new Error('Локальная база закрыта или обновлена.'));return;}
   const tx=db.transaction(fullArchive&&replacementBackup?[...replacementBackup.stores]:[WORKSPACE,RECORDS,OPERATIONS,...(write?[STOCK_STORE]:[])],write?'readwrite':'readonly');
   const records=tx.objectStore(RECORDS),operations=tx.objectStore(OPERATIONS);
   let result:T,completed=false,failure:unknown;
   function fail(error:unknown){
    failure=error instanceof DOMException&&error.name==='TransactionInactiveError'?new Error('Сохранение прервано.',{cause:error}):error;
    try{tx.abort();}catch{}
   }
   function read<R>(request:IDBRequest<R>,success:(value:R)=>void){request.onsuccess=()=>{try{success(request.result);}catch(error){fail(error);}};}
   tx.oncomplete=()=>completed?resolve(result):reject(failure??new Error('Операция справочника не подтверждена.'));
   tx.onabort=()=>reject(failure??tx.error??new Error('Сохранение прервано.'));
   const start=()=>read(tx.objectStore(WORKSPACE).get('current'),raw=>{
    const businessId=readWorkspaceId(raw);
    work({businessId,records,operations,read,places:locationRecords((raw as {state?:import('../../../packages/domain/src/workspace.ts').WorkspaceState})?.state?.workspace?.stockLocations)},value=>{result=value;completed=true;});
   });
   if(guard)guard(tx,read,start);else start();
  });
 }
 function checkStockChange(ctx:TxContext,previous:Entry|null,next:Entry,done:()=>void):void{
  if(!('priceRule'in next)){done();return;}
  ctx.read(ctx.records.transaction.objectStore(STOCK_STORE).get([next.businessId,next.id]),raw=>{
   assertStockCatalogChange(raw,previous&&'priceRule'in previous?previous:null,next,ctx.places);done();
  });
 }
 function mutate<K extends Kind>(kind:K,input:InputByKind[K],opId:string,mode:'create'|'edit',revision?:number,supplierGeneration?:number):Promise<EntryByKind[K]>{
  return run<EntryByKind[K]>(true,(ctx,finish)=>{
   if(kind==='supplier'&&(!replacementBackup||!Number.isSafeInteger(supplierGeneration)||supplierGeneration!==getGeneration()))throw new SupplierRevisionConflictError();
   const expected=mode==='create'?null:nonNegativeInteger(revision as number,'Версия');
   const next=wantedEntry(kind,input,expected),checkedOp=id(opId);
   if(next.businessId!==ctx.businessId)throw new Error('Запись относится к другому бизнесу.');
   const businessId=ctx.businessId,entityId=next.id,key=operationKey(businessId,checkedOp);
   const receipt:Receipt={businessId,kind,entityId,opId:checkedOp,revision:next.revision,fingerprint:fingerprint(kind,next)};
   ctx.read(ctx.operations.get([businessId,checkedOp]),existingReceipt=>{
    if(existingReceipt!==undefined){
     if(!sameShape(existingReceipt,receipt))throw new Error('Идентификатор операции уже занят другими данными.');
     readEnvelope(ctx,kind,entityId,loaded=>{
      if(!loaded||!loaded.envelope.operationKeys.includes(key))throw integrity();
      finish(loaded.entry);
     });return;
    }
    ctx.read(ctx.records.index(OP_KEYS).get(key),allocated=>{
     if(allocated!==undefined)throw integrity();
     readEnvelope(ctx,kind,entityId,loaded=>{
      if(expected===null&&loaded!==null)throw new Error('Запись с таким идентификатором уже существует.');
      if(expected!==null&&(!loaded||loaded.entry.revision!==expected)){if(kind==='supplier')throw new SupplierRevisionConflictError();throw new DirectoryRevisionConflictError(loaded?loaded.entry as Client|CatalogItem:null);}
      if(loaded&&'prepaymentRule'in loaded.entry&&loaded.entry.prepaymentRule&&(!('prepaymentRule'in input)||input.prepaymentRule===undefined))throw new Error('Сохраните или явно измените действующее условие предоплаты.');
      const envelope:Envelope={businessId,kind,entityId,operationKeys:[...(loaded?.envelope.operationKeys??[]),key],record:next};
      const write=()=>{if(expected===null)ctx.records.add(envelope);else ctx.records.put(envelope);ctx.operations.add(receipt);finish(next);};
      if(kind==='supplier')replacementBackup!.validate(ctx.records.transaction,ctx.read,supplierGeneration!,{records:[envelope],receipts:[receipt]},write);
      else checkStockChange(ctx,loaded?.entry??null,next,write);
     });
    });
   });
  },kind==='supplier');
 }
 async function reviewSupplier(original:SupplierInput,expected:number|null,opId:string,generation:number):Promise<'committed'|'absent'|'conflict'>{
  const input=structuredClone(original);
  return run(false,(ctx,finish)=>{
   if(!Number.isSafeInteger(generation)||generation!==getGeneration())throw new SupplierRevisionConflictError();
   const next=wantedEntry('supplier',input,expected),checkedOp=id(opId),businessId=ctx.businessId,entityId=next.id,key=operationKey(businessId,checkedOp);
   if(next.businessId!==businessId)throw Error('Запись относится к другому бизнесу.');
   const receipt:Receipt={businessId,kind:'supplier',entityId,opId:checkedOp,revision:next.revision,fingerprint:fingerprint('supplier',next)};
   ctx.read(ctx.operations.get([businessId,checkedOp]),existing=>{
    if(existing!==undefined&&!sameShape(existing,receipt)){finish('conflict');return;}
    readEnvelope(ctx,'supplier',entityId,loaded=>{
     if(existing!==undefined){if(!loaded||!loaded.envelope.operationKeys.includes(key))throw integrity();finish('committed');return;}
     ctx.read(ctx.records.index(OP_KEYS).get(key),allocated=>{if(allocated!==undefined)throw integrity();finish('absent');});
    });
   });
  });
 }
 function readEntry<K extends Kind>(kind:K,entityId:string):Promise<EntryByKind[K]|null>{
  return run(false,(ctx,finish)=>readEnvelope(ctx,kind,id(entityId),loaded=>finish(loaded?.entry??null)));
 }
 function readScope<K extends Kind>(ctx:TxContext,kind:K,finish:(entries:EntryByKind[K][],envelopes:ReadonlyMap<string,Envelope>)=>void){
   const key=[ctx.businessId,kind];
   ctx.read(ctx.records.index(SCOPE).getAll(key),rows=>ctx.read(ctx.operations.index(SCOPE).getAll(key),receipts=>{
    const byEntity=new Map<string,unknown[]>();
    for(const receipt of receipts){
     if(!obj(receipt))throw integrity();
     const entityId=id(receipt.entityId),group=byEntity.get(entityId)??[];
     group.push(receipt);byEntity.set(entityId,group);
    }
    const envelopes=new Map<string,Envelope>();
    const entries=rows.map(raw=>{
     if(!obj(raw))throw integrity();
     const entityId=id(raw.entityId),own=byEntity.get(entityId)??[];
     byEntity.delete(entityId);
     const loaded=validateEnvelope(kind,ctx.businessId,entityId,raw,own);
     envelopes.set(entityId,loaded.envelope);return loaded.entry;
    });
    if(byEntity.size)throw integrity();
    finish(entries,envelopes);
   }));
 }
 function list<K extends Kind>(kind:K):Promise<EntryByKind[K][]> {
  return run(false,(ctx,finish)=>readScope(ctx,kind,finish));
 }
 function readSnapshot(kind:DirectoryKind):Promise<DirectoryImportSnapshot>{
  return run(false,(ctx,finish)=>{
   if(kind!=='client'&&kind!=='catalog')throw new Error('Неизвестный справочник.');
   readScope(ctx,kind,entries=>finish({businessId:ctx.businessId,kind,generation:getGeneration(),entries}));
  });
 }
 function scopeMatches(kind:Kind,expected:readonly Entry[],actual:readonly Entry[]):boolean{
  if(expected.length!==actual.length)return false;
  const tokens=new Map(expected.map(entry=>[entry.id,fingerprint(kind,entry)]));
  return tokens.size===expected.length&&actual.every(entry=>tokens.get(entry.id)===fingerprint(kind,entry));
 }
 function importBatch(original:DirectoryAppendPlan,prepare:true):Promise<DirectoryReplacementPin>;
 function importBatch(original:DirectoryAppendPlan,prepare:false):Promise<DirectoryAppendResult>;
 async function importBatch(original:DirectoryAppendPlan,prepare:boolean):Promise<DirectoryAppendResult|DirectoryReplacementPin>{
  // Copy the confirmed plan before the asynchronous transaction can run.
  const plan=structuredClone(original);
  if(!obj(plan))throw new DirectoryImportConflictError();
  const replaces=Array.isArray(plan.commands)&&plan.commands.some(command=>obj(command)&&command.replace===true);
  const hasPin=Object.hasOwn(plan,'replacementBackup');
  if(!exact(plan,hasPin?['snapshot','commands','replacementBackup']:['snapshot','commands'])||
     (prepare?(!replaces||hasPin):replaces!==hasPin)||((prepare||replaces)&&!replacementBackup))throw new DirectoryImportConflictError();
  return run<DirectoryAppendResult|DirectoryReplacementPin>(true,(ctx,finish)=>{
   const snapshot=plan.snapshot;
   if(!exact(snapshot,['businessId','kind','generation','entries'])||!Array.isArray(snapshot.entries)||
      (snapshot.kind!=='client'&&snapshot.kind!=='catalog')||snapshot.businessId!==ctx.businessId||
      snapshot.generation!==getGeneration())throw new DirectoryImportConflictError();
   const kind=snapshot.kind,businessId=ctx.businessId;
   const before=snapshot.entries.map(raw=>canonical(kind,raw)),beforeById=new Map(before.map(entry=>[entry.id,entry]));
   if(beforeById.size!==before.length||before.some(entry=>entry.businessId!==businessId))throw new DirectoryImportConflictError();
   if(!Array.isArray(plan.commands)||!plan.commands.length||plan.commands.length>1000)throw new Error('Выберите от 1 до 1000 записей.');
   const planToken=replaces?JSON.stringify([snapshot.businessId,snapshot.kind,snapshot.generation,plan.commands]):'';
   const pin=plan.replacementBackup;
   if(!prepare&&replaces&&(!exact(pin,['currentToken','planToken'])||typeof pin.currentToken!=='string'||pin.planToken!==planToken))throw new DirectoryImportConflictError();
   const opIds=new Set<string>(),targets=new Set<string>(),afterById=new Map(beforeById);
   const changes=plan.commands.map(command=>{
    const replacement=obj(command)&&Object.hasOwn(command,'replace');
    if(!exact(command,replacement?['kind','input','expectedRevision','opId','replace']:['kind','input','expectedRevision','opId'])||command.kind!==kind||
       (replacement&&(command.replace!==true||command.expectedRevision===null))||
       (command.expectedRevision!==null&&(!Number.isSafeInteger(command.expectedRevision)||(command.expectedRevision as number)<0)))throw new DirectoryImportConflictError();
    const expected=command.expectedRevision as number|null,next=wantedEntry(kind,command.input as InputByKind[typeof kind],expected),opId=id(command.opId);
    const previous=beforeById.get(next.id);
    if(next.businessId!==businessId||targets.has(next.id)||opIds.has(opId)||
       (expected===null?previous!==undefined:!previous||previous.revision!==expected))throw new DirectoryImportConflictError();
    if(previous&&!samePrepaymentRule(previous.prepaymentRule,next.prepaymentRule))throw new Error('Табличный импорт не изменяет условия предоплаты.');
    targets.add(next.id);opIds.add(opId);afterById.set(next.id,next);
    const key=operationKey(businessId,opId);
    const receipt:Receipt={businessId,kind,entityId:next.id,opId,revision:next.revision,fingerprint:fingerprint(kind,next)};
    return {key,receipt,next,expected};
   });
   readScope(ctx,kind,(current,envelopes)=>{
    let checked=0,replayed=0;
    function checkedOne(existing:boolean){
     checked++;if(existing)replayed++;
     if(checked!==changes.length)return;
     // All receipts must be absent, or all must match the exact replay of
     // the complete resulting scope (including updated revisions).
     if(replayed&&replayed!==changes.length)throw new DirectoryImportConflictError();
     const expected=replayed?[...afterById.values()]:before;
     if(!scopeMatches(kind,expected,current))throw new DirectoryImportConflictError();
     if(replayed){
      if(prepare)throw new DirectoryImportConflictError();
      finish({count:changes.length,replayed:true});return;
     }
     const writes=changes.map(row=>{
      const previous=envelopes.get(row.next.id);
      if(row.expected===null?previous!==undefined:!previous||previous.record.revision!==row.expected)throw new DirectoryImportConflictError();
      const envelope:Envelope={businessId,kind,entityId:row.next.id,operationKeys:[...(previous?.operationKeys??[]),row.key],record:row.next};
      return {envelope,receipt:row.receipt,create:row.expected===null};
     });
     function writeChanges(){
      for(const row of writes){
       if(row.create)ctx.records.add(row.envelope);else ctx.records.put(row.envelope);
       ctx.operations.add(row.receipt);
      }
      finish({count:changes.length,replayed:false});
     }
     if(replaces){
      // Check the exact projected archive against the ordinary full-backup
      // bounds before saving the reserve, and recheck in the mutation tx.
      const projection={records:writes.map(row=>row.envelope),receipts:writes.map(row=>row.receipt)};
      if(prepare){replacementBackup!.prepare(ctx.records.transaction,ctx.read,snapshot.generation,planToken,projection,finish);return;}
      replacementBackup!.verify(ctx.records.transaction,ctx.read,snapshot.generation,pin!,projection,matched=>{
       if(!matched)throw new DirectoryImportConflictError();writeChanges();
      });
     }else if(kind==='catalog'){
      let pending=writes.length;
      for(const row of writes)checkStockChange(ctx,envelopes.get(row.envelope.entityId)?.record??null,row.envelope.record,()=>{if(--pending===0)writeChanges();});
     }else writeChanges();
    }
    for(const row of changes)ctx.read(ctx.operations.get([businessId,row.receipt.opId]),existing=>{
     if(existing!==undefined){
      if(!sameShape(existing,row.receipt))throw new DirectoryImportConflictError();
      checkedOne(true);
     }else ctx.read(ctx.records.index(OP_KEYS).get(row.key),allocated=>{
      if(allocated!==undefined)throw integrity();
      checkedOne(false);
     });
    });
   });
  },replaces);
 }
 return {
  readDirectorySnapshot:readSnapshot,prepareDirectoryReplacementBackup:plan=>importBatch(plan,true),appendDirectoryImport:plan=>importBatch(plan,false),
  createLocalClient:(input,opId)=>mutate('client',input,opId,'create'),
  updateLocalClient:(input,revision,opId)=>mutate('client',input,opId,'edit',revision),
  readLocalClient:entityId=>readEntry('client',entityId),listLocalClients:()=>list('client'),
  createLocalCatalogItem:(input,opId)=>mutate('catalog',input,opId,'create'),
  updateLocalCatalogItem:(input,revision,opId)=>mutate('catalog',input,opId,'edit',revision),
  readLocalCatalogItem:entityId=>readEntry('catalog',entityId),listLocalCatalogItems:()=>list('catalog'),
  readLocalSupplierDirectory:()=>run(false,(ctx,finish)=>readScope(ctx,'supplier',entries=>finish({businessId:ctx.businessId,generation:getGeneration(),entries}))),
  createLocalSupplier:async(input,opId,generation)=>mutate('supplier',structuredClone(input),opId,'create',undefined,generation),
  updateLocalSupplier:async(input,revision,opId,generation)=>mutate('supplier',structuredClone(input),opId,'edit',revision,generation),
  reviewLocalSupplierOperation:reviewSupplier,
 };
}
