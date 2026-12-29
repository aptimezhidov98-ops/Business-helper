import {initialState,PROFILES,validateSnapshot,type ProfileId,type WorkspaceState} from '../../../packages/domain/src/workspace.ts';
import {snapshotClient} from '../../../packages/domain/src/clients.ts';
import {snapshotCatalogItem,type CatalogItem} from '../../../packages/domain/src/catalog.ts';
import {createStockLedger,applyStockCommand,type StockCommand,type StockLedger} from '../../../packages/domain/src/stock.ts';
import {STOCK_STORE,assertManualStockAction,validateStockArchive} from './stock-store.ts';
import type {Order} from '../../../packages/domain/src/orders.ts';
import {DIRECTORY_STORES,validateDirectoryArchive} from './directory-store.ts';
import {ORDER_STORE,OPERATION_STORE,validateOrderArchive} from './order-store.ts';
import type {StateRecord,SetupDraft,JournalEntry} from './local-store.ts';

export type SettingsBackup={readonly formatVersion:1;readonly state:WorkspaceState};
export type FullBackupV2={readonly formatVersion:2;readonly state:WorkspaceState;readonly revision:number;readonly draft:SetupDraft|null;
 readonly journal:JournalEntry[];readonly orders:unknown[];readonly orderOperations:unknown[];
 readonly directoryRecords:unknown[];readonly directoryOperations:unknown[]};
export type FullBackupV3=Omit<FullBackupV2,'formatVersion'>&{readonly formatVersion:3;readonly stockLedgers:readonly StockLedger[]};
export type FullBackup=FullBackupV2|FullBackupV3;
export type LocalBackup=SettingsBackup|FullBackup;
export type BackupCounts={readonly orders:number;readonly clients:number;readonly catalog:number;readonly orderOperations:number;readonly directoryOperations:number;readonly stockLedgers:number;readonly stockEvents:number};
export type BackupPreview={readonly value:LocalBackup;readonly revision:number;readonly counts:BackupCounts|null;readonly currentCounts:BackupCounts|null;
 readonly currentToken:string|null;readonly sourceToken:string};
export const FULL_BACKUP_MAX_BYTES=16*1024*1024;
const MAX_ROWS=20000;
const WORKSPACE='workspace_state',CURRENT='current',DRAFT='setup_draft',RESERVE='restore_reserve';
export const RESTORE_GENERATION_KEY='restore_generation';
export class RestoreGenerationError extends Error{
 constructor(){super('Данные восстановлены в другом окне. Обновите страницу приложения.');this.name='RestoreGenerationError';}
}
export function readRestoreGeneration(raw:unknown):number{if(raw===undefined)return 0;if(!revision(raw))throw fail();return raw;}
export type TransactionRead=<T>(request:IDBRequest<T>,success:(value:T)=>void)=>void;
export type TransactionGuard=(tx:IDBTransaction,read:TransactionRead,start:()=>void)=>void;
export type DirectoryReplacementPin={readonly currentToken:string;readonly planToken:string};
export type DirectoryReplacementProjection={readonly records:readonly unknown[];readonly receipts:readonly unknown[]};
/** Use the existing full archive and previous-copy slot inside the caller's
 * transaction. No additional store, generation or persistent format. */
export type DirectoryReplacementBackupAccess={
 readonly stores:readonly string[];
 prepare(tx:IDBTransaction,read:TransactionRead,expectedGeneration:number,planToken:string,projection:DirectoryReplacementProjection,done:(pin:DirectoryReplacementPin)=>void):void;
 verify(tx:IDBTransaction,read:TransactionRead,expectedGeneration:number,pin:DirectoryReplacementPin,projection:DirectoryReplacementProjection,done:(matched:boolean)=>void):void;
};

const STORES=[WORKSPACE,ORDER_STORE,OPERATION_STORE,...DIRECTORY_STORES,STOCK_STORE];
const DATA_STORES=[ORDER_STORE,OPERATION_STORE,...DIRECTORY_STORES,STOCK_STORE];
const fields=['formatVersion','state','revision','draft','journal','orders','orderOperations','directoryRecords','directoryOperations'];
const fail=()=>new Error('Полная копия повреждена или не согласована. Данные не изменены.');
const tooLarge=()=>new Error('Копия превышает локальный предел размера. Данные не изменены.');
// Separate the serialized byte cap from invalid content and row-count failures.
class BackupByteLimitError extends Error{constructor(){super(tooLarge().message);}}
function obj(value:unknown):value is Record<string,unknown>{return typeof value==='object'&&value!==null&&!Array.isArray(value);}
function exact(value:unknown,keys:readonly string[]):value is Record<string,unknown>{return obj(value)&&Object.keys(value).length===keys.length&&keys.every(k=>Object.hasOwn(value,k));}
function revision(value:unknown):value is number{return typeof value==='number'&&Number.isSafeInteger(value)&&value>=0;}
function plainJSON(value:unknown,depth=0):boolean{
 if(depth>32)return false;
 if(value===null||typeof value==='string'||typeof value==='boolean')return true;
 if(typeof value==='number')return Number.isSafeInteger(value);
 if(Array.isArray(value))return Object.keys(value).length===value.length&&value.every(item=>plainJSON(item,depth+1));
 return obj(value)&&(Object.getPrototypeOf(value)===Object.prototype||Object.getPrototypeOf(value)===null)&&Object.values(value).every(item=>plainJSON(item,depth+1));
}
function equal(value:unknown,wanted:unknown):boolean{
 if(Array.isArray(wanted))return Array.isArray(value)&&value.length===wanted.length&&wanted.every((item,i)=>equal(value[i],item));
 if(obj(wanted))return exact(value,Object.keys(wanted))&&Object.entries(wanted).every(([key,item])=>equal(value[key],item));
 return value===wanted;
}
function assertSize(value:unknown):void{
 if(!plainJSON(value))throw fail();
 if(new TextEncoder().encode(JSON.stringify(value)).length>FULL_BACKUP_MAX_BYTES)throw new BackupByteLimitError();
}
function draftValue(value:unknown):SetupDraft|null{
 if(value===null)return null;
 if(!exact(value,['name','profile'])||typeof value.name!=='string'||value.name.length>100||typeof value.profile!=='string'||!Object.hasOwn(PROFILES,value.profile))throw fail();
 return {name:value.name,profile:value.profile as ProfileId};
}
function checkedJournal(value:unknown,wsRevision:number,businessId:string|null):JournalEntry[]{
 if(!Array.isArray(value)||value.length>MAX_ROWS)throw fail();
 let previous=0;
 return value.map(row=>{
  if(!exact(row,['revision','businessId'])||!revision(row.revision)||row.revision<=previous||row.revision>wsRevision||(row.businessId!==null&&row.businessId!==businessId))throw fail();
  previous=row.revision;return {revision:row.revision,businessId:row.businessId as string|null};
 });
}
function rows(value:unknown):unknown[]{if(!Array.isArray(value)||value.length>MAX_ROWS)throw tooLarge();return value;}
function checkSources(order:Order,history:ReturnType<typeof validateDirectoryArchive>):void{
 if(order.clientSnapshot){const source=order.clientSnapshot,record=history.get(JSON.stringify(['client',source.clientId,source.clientRevision]));if(!record||!('phone'in record)||!equal(source,snapshotClient(record,order.businessId)))throw fail();}
 for(const line of order.lines){if(!line.catalogSnapshot)continue;const source=line.catalogSnapshot,record=history.get(JSON.stringify(['catalog',source.catalogId,source.catalogVersion]));if(!record||!('priceRule'in record)||!equal(source,snapshotCatalogItem(record,order.businessId)))throw fail();}
}
// Directory archive validation already proves each current envelope and its receipts.
function catalogMap(records:readonly unknown[]):Map<string,CatalogItem>{
 const result=new Map<string,CatalogItem>();
 for(const row of records)if(obj(row)&&row.kind==='catalog'){const item=row.record as CatalogItem;result.set(item.id,item);}
 return result;
}
export function validateBackup(input:unknown):LocalBackup{
 if(exact(input,['formatVersion','state'])&&input.formatVersion===1)return {formatVersion:1,state:validateSnapshot(input.state)};
 if(!obj(input)||(input.formatVersion!==2&&input.formatVersion!==3)||!exact(input,input.formatVersion===3?[...fields,'stockLedgers']:fields))throw new Error('Не поддерживается версия резервной копии.');
 assertSize(input);
 const state=validateSnapshot(input.state),businessId=state.workspace?.id??null;
 if(!equal(input.state,state)||!revision(input.revision)||(input.revision===0&&!equal(state,initialState())))throw fail();
 const draft=draftValue(input.draft);if(state.workspace&&draft)throw fail();
 const journal=checkedJournal(input.journal,input.revision,businessId);
 const orders=rows(input.orders),orderOperations=rows(input.orderOperations),directoryRecords=rows(input.directoryRecords),directoryOperations=rows(input.directoryOperations);
 const history=validateDirectoryArchive(businessId,directoryRecords,directoryOperations);
 validateOrderArchive(businessId,orders,orderOperations,order=>checkSources(order,history));
 const base={state,revision:input.revision,draft,journal,orders,orderOperations,directoryRecords,directoryOperations};
 if(input.formatVersion===2)return {formatVersion:2,...base};
 const stockLedgers=validateStockArchive(businessId,rows(input.stockLedgers),catalogMap(directoryRecords),MAX_ROWS);
 return {formatVersion:3,...base,stockLedgers};
}
function full(input:unknown):FullBackup{const value=validateBackup(input);if(value.formatVersion===1)throw fail();return value;}
function fullV3(input:unknown):FullBackupV3{const value=full(input);if(value.formatVersion!==3)throw fail();return value;}
function v3(value:FullBackup):FullBackupV3{return value.formatVersion===3?value:{...value,formatVersion:3,stockLedgers:[]};}
/** Only a genuine empty store may use the old envelope when the added
 * V3 field alone crosses the old byte cap. Both declared formats retain
 * their original validation and limits; invalid data never triggers fallback. */
function compatibleSnapshot(input:Record<string,unknown>&{formatVersion:3;stockLedgers:readonly unknown[]}):FullBackup{
 try{return fullV3(input);}catch(error){
  if(!(error instanceof BackupByteLimitError)||input.stockLedgers.length!==0||Object.keys(input.stockLedgers).length!==0)throw error;
  const {stockLedgers:_,...legacy}=input;return full({...legacy,formatVersion:2});
 }
}
function checkLegacyStock(current:FullBackup,incoming:FullBackup):void{
 if(incoming.formatVersion===2&&current.formatVersion===3&&current.stockLedgers.length)throw new Error('Копия формата 2 не содержит склада. Нельзя заменить существующий склад этой копией.');
}
/** Validate the exact content that the confirmed replacement batch would
 * leave in the full archive, using the same validation and bounds as export. */
function validateReplacementProjection(value:FullBackup,projection:DirectoryReplacementProjection):void{
 function key(row:unknown,receipt=false):string{
  if(!obj(row))throw fail();
  const parts=receipt?[row.businessId,row.opId]:[row.businessId,row.kind,row.entityId];
  if(parts.some(part=>typeof part!=='string'))throw fail();
  return JSON.stringify(parts);
 }
 // The current archive is already validated. Replace envelopes by their
 // primary keys, append receipts, and order by the same ASCII key tuples.
 const records=new Map(value.directoryRecords.map(row=>[key(row),row]));
 for(const row of projection.records)records.set(key(row),row);
 if(records.size>MAX_ROWS||value.directoryOperations.length+projection.receipts.length>MAX_ROWS)throw tooLarge();
 const ordered=(rows:Iterable<readonly [string,unknown]>)=>[...rows].sort(([a],[b])=>a<b?-1:a>b?1:0).map(([,row])=>row);
 const operations=[...value.directoryOperations,...projection.receipts];
 compatibleSnapshot({...v3(value),directoryRecords:ordered(records),directoryOperations:ordered(operations.map(row=>[key(row,true),row] as const))});
}
function counts(value:FullBackup):BackupCounts{
 const clients=value.directoryRecords.filter(row=>obj(row)&&row.kind==='client').length;
 const stock=value.formatVersion===3?value.stockLedgers:[];
 return {orders:value.orders.length,clients,catalog:value.directoryRecords.length-clients,orderOperations:value.orderOperations.length,directoryOperations:value.directoryOperations.length,stockLedgers:stock.length,stockEvents:stock.reduce((n,ledger)=>n+ledger.events.length,0)};
}
function sameBusiness(current:WorkspaceState,incoming:WorkspaceState):void{
 if(current.workspace&&current.workspace.id!==incoming.workspace?.id)throw new Error('Это копия другого бизнеса. Текущие данные сохранены.');
}
function journalKey(rev:number):string{return 'journal:'+String(rev).padStart(16,'0');}
function snapshot(keys:IDBValidKey[],values:unknown[],data:unknown[][]):{value:FullBackup;reserve:unknown;generation:number;workspaceKeys:number}{
 if(keys.length!==values.length||keys.length>MAX_ROWS)throw tooLarge();
 let record:StateRecord={revision:0,state:initialState()},draft:unknown=null,reserve:unknown,generation=0;
 const journal:unknown[]=[];
 for(let i=0;i<keys.length;i++){
  const key=keys[i],value=values[i];
  if(key===CURRENT){if(!exact(value,['revision','state'])||!revision(value.revision)||value.revision===0)throw fail();record={revision:value.revision,state:validateSnapshot(value.state)};if(!equal(value.state,record.state))throw fail();}
  else if(key===DRAFT)draft=value;
  else if(key===RESERVE)reserve=value;
  else if(key===RESTORE_GENERATION_KEY)generation=readRestoreGeneration(value);
  else if(typeof key==='string'&&obj(value)&&revision(value.revision)&&key===journalKey(value.revision))journal.push(value);
  else throw fail();
 }
 return {value:compatibleSnapshot({formatVersion:3,state:record.state,revision:record.revision,draft,journal,orders:data[0],orderOperations:data[1],directoryRecords:data[2],directoryOperations:data[3],stockLedgers:data[4]}),reserve,generation,workspaceKeys:keys.length};
}
function readSnapshot(tx:IDBTransaction,read:TransactionRead,done:(value:ReturnType<typeof snapshot>)=>void){
 const data:unknown[][]=[],store=tx.objectStore(WORKSPACE);let keys:IDBValidKey[]=[];let values:unknown[]=[];let pending=2+DATA_STORES.length;
 const finish=()=>{if(--pending===0)done(snapshot(keys,values,data));};
 read(store.getAllKeys(undefined,MAX_ROWS+1),value=>{keys=value;finish();});
 read(store.getAll(undefined,MAX_ROWS+1),value=>{values=value;finish();});
 DATA_STORES.forEach((name,index)=>read(tx.objectStore(name).getAll(undefined,MAX_ROWS+1),value=>{data[index]=value;finish();}));
}
export function makeFullBackupStore(db:IDBDatabase,isClosed:()=>boolean,generation:()=>number,restored:(value:number)=>void){
 function currentGeneration(raw:number,expected:number){if(raw!==expected)throw new RestoreGenerationError();}
 function interrupted(error:unknown):unknown{return error instanceof DOMException&&['InvalidStateError','TransactionInactiveError','AbortError'].includes(error.name)?new Error('Восстановление прервано.',{cause:error}):error;}
 function run<T>(write:boolean,work:(tx:IDBTransaction,current:ReturnType<typeof snapshot>,finish:(value:T)=>void)=>void):Promise<T>{
  return new Promise((resolve,reject)=>{
   if(isClosed()){reject(new Error('Локальная база закрыта или обновлена.'));return;}
   const expectedGeneration=generation();
   const tx=db.transaction(STORES,write?'readwrite':'readonly');
   let result:T,completed=false,failure:unknown;
   const read:TransactionRead=(request,success)=>{request.onsuccess=()=>{try{success(request.result);}catch(error){failure=interrupted(error);try{tx.abort();}catch{}}};};
   tx.oncomplete=()=>completed?resolve(result):reject(failure??new Error('Копия не подтверждена.'));
   tx.onabort=()=>reject(failure??tx.error??new Error('Восстановление прервано.'));
   readSnapshot(tx,read,current=>{currentGeneration(current.generation,expectedGeneration);work(tx,current,value=>{result=value;completed=true;});});
  });
 }
 const replacementAccess:DirectoryReplacementBackupAccess={
  stores:STORES,
  prepare:(tx,read,expectedGeneration,planToken,projection,done)=>readSnapshot(tx,read,current=>{
   currentGeneration(current.generation,expectedGeneration);
   if(current.reserve!==undefined)full(current.reserve); // same recovery-slot integrity rule as restore
   else if(current.workspaceKeys>=MAX_ROWS)throw tooLarge(); // adding a slot must keep subsequent full snapshots readable
   validateReplacementProjection(current.value,projection);
   tx.objectStore(WORKSPACE).put(current.value,RESERVE);
   done({currentToken:JSON.stringify([current.generation,current.value]),planToken});
  }),
  verify:(tx,read,expectedGeneration,pin,projection,done)=>readSnapshot(tx,read,current=>{
   currentGeneration(current.generation,expectedGeneration);
   if(current.reserve===undefined){done(false);return;}
   const previous=full(current.reserve);
   const matched=pin.currentToken===JSON.stringify([current.generation,current.value])&&
                 pin.currentToken===JSON.stringify([current.generation,previous]);
   if(matched)validateReplacementProjection(current.value,projection);
   done(matched);
  }),
 };
 return {
  replacementAccess,
  exportFullBackup:()=>run<FullBackup>(false,(_tx,current,finish)=>finish(current.value)),
  readLocalStock:(catalogId:string)=>run<StockLedger|null>(false,(_tx,current,finish)=>{
   if(typeof catalogId!=='string'||!/^[a-zA-Z0-9_-]{1,128}$/.test(catalogId))throw new Error('Некорректный идентификатор склада.');
   if(!current.value.state.workspace)throw new Error('Сначала создайте бизнес.');
   finish(v3(current.value).stockLedgers.find(ledger=>ledger.scope.catalogId===catalogId)??null);
  }),
  applyLocalStock:async(original:StockCommand)=>{
   const command=structuredClone(original);
   return run<StockLedger>(true,(tx,current,finish)=>{
    if(!command||command.businessId!==current.value.state.workspace?.id)throw new Error('Операция склада относится к другому бизнесу.');
    assertManualStockAction(command.action);
    const item=catalogMap(current.value.directoryRecords).get(command.catalogId);
    if(!item)throw new Error('Товар склада не найден в каталоге.');
    const archive=v3(current.value);
    const previous=archive.stockLedgers.find(ledger=>ledger.scope.catalogId===command.catalogId);
    const next=applyStockCommand(previous??createStockLedger(item),command);
    // Exact replay is a no-op, including no rewrite of the recovery slot.
    if(previous===next){finish(next);return;}
    const stockLedgers=[...archive.stockLedgers.filter(ledger=>ledger!==previous),next];
    fullV3({...archive,stockLedgers});
    tx.objectStore(STOCK_STORE).put(next);finish(next);
   });
  },
  previewFullBackup:(value:FullBackup)=>run<BackupPreview>(false,(_tx,current,finish)=>{
   sameBusiness(current.value.state,value.state);checkLegacyStock(current.value,value);finish({value,revision:current.value.revision,counts:counts(value),currentCounts:counts(current.value),currentToken:JSON.stringify([current.generation,current.value]),sourceToken:JSON.stringify(value)});
  }),
  restoreFullBackup:async(value:FullBackup,preview:BackupPreview):Promise<StateRecord>=>{
   const committed=await run<{record:StateRecord;generation:number}>(true,(tx,current,finish)=>{
   sameBusiness(current.value.state,value.state);checkLegacyStock(current.value,value);
   if(preview.sourceToken!==JSON.stringify(value)||preview.currentToken!==JSON.stringify([current.generation,current.value]))throw new Error('Данные изменились после предпросмотра. Перепроверьте копию.');
   if(current.reserve!==undefined)full(current.reserve); // Never silently overwrite unreadable recovery data.
   const nextRevision=Math.max(current.value.revision,value.revision)+1;
   const nextGeneration=current.generation+1;
   if(!Number.isSafeInteger(nextRevision)||!Number.isSafeInteger(nextGeneration))throw new Error('Достигнут предел версий.');
   const next={revision:nextRevision,state:value.state};
   const nextJournal={revision:nextRevision,businessId:value.state.workspace?.id??null};
   // The restored state itself must remain exportable at the same bounds.
   if(value.journal.length+4+(value.draft===null?0:1)>MAX_ROWS)throw tooLarge();
   const incoming=v3(value);
   // A restored V2 must still fit V2, including the new journal entry.
   // The next snapshot may use V3, or the validated stockless V2 envelope.
   assertSize({...value,revision:nextRevision,journal:[...value.journal,nextJournal]});
   STORES.forEach(name=>tx.objectStore(name).clear());
   const state=tx.objectStore(WORKSPACE);
   state.put(current.value,RESERVE);state.put(next,CURRENT);state.put(nextGeneration,RESTORE_GENERATION_KEY);
   if(value.draft!==null)state.put(value.draft,DRAFT);
   for(const row of value.journal)state.put(row,journalKey(row.revision));
   state.put(nextJournal,journalKey(nextRevision));
   [value.orders,value.orderOperations,value.directoryRecords,value.directoryOperations,incoming.stockLedgers].forEach((list,index)=>list.forEach(row=>tx.objectStore(DATA_STORES[index]).put(row)));
   finish({record:next,generation:nextGeneration});
   });
   restored(committed.generation);return committed.record;
  },
  readRestoreReserve:()=>new Promise<FullBackup|null>((resolve,reject)=>{
   if(isClosed()){reject(new Error('Локальная база закрыта или обновлена.'));return;}
   const expectedGeneration=generation();
   const tx=db.transaction(WORKSPACE,'readonly'),state=tx.objectStore(WORKSPACE),get=state.get(RESTORE_GENERATION_KEY);
   let result:FullBackup|null=null,failure:unknown;
   function failRead(error:unknown){failure=error;try{tx.abort();}catch{}}
   get.onsuccess=()=>{try{currentGeneration(readRestoreGeneration(get.result),expectedGeneration);const previous=state.get(RESERVE);previous.onsuccess=()=>{try{result=previous.result===undefined?null:full(previous.result);}catch(error){failRead(error);}};}catch(error){failRead(error);}};
   tx.oncomplete=()=>resolve(result);tx.onabort=()=>reject(failure??tx.error??new Error('Чтение копии прервано.'));
  }),
 };
}
