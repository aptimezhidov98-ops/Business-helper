import {test} from 'node:test';
import assert from 'node:assert/strict';
import {IDBFactory} from 'fake-indexeddb';
import * as XLSX from 'xlsx';
import {openLocalStore} from '../apps/web/src/local-store.ts';
import {createWorkspace} from '../packages/domain/src/workspace.ts';
import {snapshotClient} from '../packages/domain/src/clients.ts';
import {snapshotCatalogItem} from '../packages/domain/src/catalog.ts';
import {emptyImportConfig,parseDirectoryTable,previewDirectoryImport,prepareDirectoryMerge,prepareDirectoryReplacement,resolveImportSelection,createAppendPlan,type ImportConfig} from '../apps/web/src/directory-csv.ts';
import {openDirectoryTable} from '../apps/web/src/directory-tabular.ts';
const dbName='directory-replace',open=(factory:IDBFactory)=>openLocalStore(factory,dbName);
async function seed(factory=new IDBFactory(),businessId='biz'){const store=await open(factory);await store.updateState(state=>createWorkspace(state,businessId,'QA','universal'));return store;}
const parse=(text:string)=>parseDirectoryTable(new TextEncoder().encode(text),';');
const config:ImportConfig={...emptyImportConfig('client',';'),hasHeader:true,mapping:{name:0,phone:1,note:2}};
const replace=(id:string)=>({replaceTargetId:id}),merge=(id:string)=>({mergeTargetId:id});
const input={businessId:'biz',id:'target',name:'Старый',phone:'001',contact:'contact',note:'note'};
async function clientPlan(s:Awaited<ReturnType<typeof seed>>,text='Имя;Телефон;Заметка\nНовый;;'){
 const preview=previewDirectoryImport(await s.readDirectorySnapshot('client'),parse(text),config);
 return {preview,plan:createAppendPlan(preview,{2:replace('target')})};
}
test('full replacement explicitly chosen, different from merge; exact durable copy before any card write; prior slot is replaced only by explicit copy',async()=>{
 const s=await seed();const original=await s.createLocalClient(input,'old-op');
 const oldArchive=await s.exportBackup(3);await s.restoreBackup(oldArchive,await s.previewBackup(oldArchive));
 const before=await s.exportBackup(3);assert.deepEqual(await s.readRestoreReserve(),oldArchive);
 const {preview,plan}=await clientPlan(s);
 assert.throws(()=>createAppendPlan(preview,{2:'replace'}));assert.throws(()=>prepareDirectoryReplacement(preview,2,'missing'));
 assert.match(resolveImportSelection(preview,{2:'replace'})[0].error,/выберите/i);
 const partial=prepareDirectoryMerge(preview,2,'target'),replacement=prepareDirectoryReplacement(preview,2,'target');
 assert.ok('phone'in partial.after&&partial.after.phone==='001'&&partial.after.note==='note'&&partial.after.contact==='contact');
 assert.ok('phone'in replacement.after&&replacement.after.phone===null&&replacement.after.note===null&&replacement.after.contact===null);
 assert.equal(replacement.after.id,'target');assert.equal(replacement.after.revision,1);assert.equal(replacement.changes.length,4);assert.match(replacement.changes.find(row=>row.label==='Телефон')?.after??'',/пусто/i);
 assert.equal(plan.commands[0].replace,true);
 await assert.rejects(s.appendDirectoryImport(plan));assert.deepEqual(await s.exportBackup(3),before);assert.deepEqual(await s.readRestoreReserve(),oldArchive);
 await assert.rejects(s.prepareDirectoryReplacementBackup(createAppendPlan(preview,{2:merge('target')})));
 const pin=await s.prepareDirectoryReplacementBackup(plan);
 assert.deepEqual(await s.readRestoreReserve(),before);assert.deepEqual(await s.exportBackup(3),before);assert.deepEqual(await s.readLocalClient('target'),original);
 const confirmed={...plan,replacementBackup:pin};
 assert.deepEqual(await s.appendDirectoryImport(confirmed),{count:1,replayed:false});
 assert.deepEqual(await s.readLocalClient('target'),replacement.after);assert.deepEqual(await s.readRestoreReserve(),before);
 const after=await s.exportBackup(3);assert.equal(after.directoryOperations.length,2);
 assert.ok(after.directoryOperations.some(op=>JSON.stringify(op)===JSON.stringify(before.directoryOperations[0])));
 assert.deepEqual(await s.appendDirectoryImport(confirmed),{count:1,replayed:true});assert.deepEqual(await s.exportBackup(3),after);assert.deepEqual(await s.readRestoreReserve(),before);
 await assert.rejects(s.prepareDirectoryReplacementBackup(plan));assert.deepEqual(await s.readRestoreReserve(),before);
 s.close();
});
test('catalog full content uses explicit add defaults and clears optional unknowns visibly; incomplete, invalid and XLSX formula cannot replace',async()=>{
 const s=await seed();await s.createLocalCatalogItem({businessId:'biz',id:'target',name:'Старый',kind:'service',unit:'hour',active:false,unitCost:73123,priceRule:{kind:'markup',basisPoints:2500}},'old-item');
 const snapshot=await s.readDirectorySnapshot('catalog'),base:ImportConfig={...emptyImportConfig('catalog',';'),hasHeader:true,mapping:{name:0,cost:1,priceValue:2}};
 const table=parse('Название;Себестоимость;Цена\nНовый;;');
 const incomplete=previewDirectoryImport(snapshot,table,base);assert.throws(()=>prepareDirectoryReplacement(incomplete,2,'target'));
 const mapped:ImportConfig={...base,defaults:{itemKind:'product',unit:'piece',active:true,priceMode:'manual'}};
 const p=previewDirectoryImport(snapshot,table,mapped),proposal=prepareDirectoryReplacement(p,2,'target');
 assert.ok('priceRule'in proposal.after&&proposal.after.kind==='product'&&proposal.after.unit==='piece'&&proposal.after.active&&proposal.after.unitCost===null&&proposal.after.unitPrice===null&&proposal.after.priceRule.kind==='manual');
 assert.equal(proposal.changes.length,7);assert.ok(proposal.changes.some(c=>c.label==='Цена за единицу'&&c.after==='Уточняется'));
 const invalid=previewDirectoryImport(snapshot,parse('Название;Себестоимость;Цена\nНовый;bad;0'),mapped);assert.throws(()=>prepareDirectoryReplacement(invalid,2,'target'));
 const w=XLSX.utils.book_new(),sheet=XLSX.utils.aoa_to_sheet([['Название','Себестоимость','Цена'],['Новый',1,0]]);sheet.B2={t:'n',v:1,f:'1'};
 XLSX.utils.book_append_sheet(w,sheet,'Каталог');
 const src=await openDirectoryTable('test.xlsx',new Uint8Array(XLSX.write(w,{type:'array',bookType:'xlsx'})),mapped,false);
 const formula=previewDirectoryImport(snapshot,src.source.table!,{...src.config,hasHeader:true,defaults:mapped.defaults});assert.throws(()=>prepareDirectoryReplacement(formula,2,'target'));
 s.close();
});
test('backup bound to exact full pre-replacement state and confirmed plan: stale other scope, changed target, tampered pin and restore reject without writes',async()=>{
 const f=new IDBFactory(),s=await seed(f),peer=await open(f);await s.createLocalClient(input,'old-op');await s.createLocalClient({...input,id:'other',name:'Другой'},'other-op');
 let {preview,plan}=await clientPlan(s),pin=await s.prepareDirectoryReplacementBackup(plan);let before=await s.exportBackup(3);
 const changedPlan=createAppendPlan(preview,{2:replace('other')});
 await assert.rejects(s.appendDirectoryImport({...changedPlan,replacementBackup:pin}));assert.deepEqual(await s.exportBackup(3),before);
 await assert.rejects(s.appendDirectoryImport({...plan,replacementBackup:{...pin,currentToken:'invalid'}}));assert.deepEqual(await s.exportBackup(3),before);
 const request=f.open(dbName,6),raw=await new Promise<IDBDatabase>((resolve,reject)=>{request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);});
 await new Promise<void>((resolve,reject)=>{const tx=raw.transaction('workspace_state','readwrite');tx.oncomplete=()=>resolve();tx.onabort=()=>reject(tx.error);tx.objectStore('workspace_state').delete('restore_reserve');});raw.close();
 assert.equal(await s.readRestoreReserve(),null);
 await assert.rejects(s.appendDirectoryImport({...plan,replacementBackup:pin}));assert.deepEqual(await s.exportBackup(3),before);
 pin=await s.prepareDirectoryReplacementBackup(plan);assert.deepEqual(await s.readRestoreReserve(),before);
 await peer.createLocalCatalogItem({businessId:'biz',id:'other-scope',name:'Товар',kind:'product',unit:'piece',priceRule:{kind:'manual',unitPrice:0}},'cat-op');
 const stale=await s.exportBackup(3);await assert.rejects(s.appendDirectoryImport({...plan,replacementBackup:pin}));assert.deepEqual(await s.exportBackup(3),stale);assert.deepEqual(await s.readRestoreReserve(),before);
 ({preview,plan}=await clientPlan(s));pin=await s.prepareDirectoryReplacementBackup(plan);before=await s.exportBackup(3);
 await peer.updateLocalClient({...input,name:'Другой'},0,'changed-target');const changed=await s.exportBackup(3);
 await assert.rejects(s.prepareDirectoryReplacementBackup(plan));await assert.rejects(s.appendDirectoryImport({...plan,replacementBackup:pin}));assert.deepEqual(await s.exportBackup(3),changed);assert.deepEqual(await s.readRestoreReserve(),before);
 ({preview,plan}=await clientPlan(s));pin=await s.prepareDirectoryReplacementBackup(plan);before=await s.exportBackup(3);
 await s.restoreBackup(before,await s.previewBackup(before));const restored=await s.exportBackup(3);
 await assert.rejects(s.appendDirectoryImport({...plan,replacementBackup:pin}));assert.deepEqual(await s.exportBackup(3),restored);
 s.close();peer.close();
});
test('backup write failure rolls back reserve and blocks replacement; same target conflict across merge and replace',async()=>{
 const f=new IDBFactory(),s=await seed(f);await s.createLocalClient(input,'old-op');
 const {preview,plan}=await clientPlan(s,'Имя;Телефон;Заметка\nНовый;;\nЕщё;002;');
 assert.throws(()=>createAppendPlan(preview,{2:replace('target'),3:merge('target')}));
 const before=await s.exportBackup(3),request=f.open(dbName,6),raw=await new Promise<IDBDatabase>((resolve,reject)=>{request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);});
 const proto=Object.getPrototypeOf(raw.transaction('workspace_state').objectStore('workspace_state')) as IDBObjectStore,put=proto.put;
 let saved=0;proto.put=function(this:IDBObjectStore,...args:Parameters<IDBObjectStore['put']>){const result=put.apply(this,args);if(this.name==='workspace_state'&&args[1]==='restore_reserve'){saved++;this.transaction.abort();}return result;};
 try{await assert.rejects(s.prepareDirectoryReplacementBackup(plan));}finally{proto.put=put;raw.close();}
 assert.equal(saved,1);assert.equal(await s.readRestoreReserve(),null);assert.deepEqual(await s.exportBackup(3),before);
 await assert.rejects(s.appendDirectoryImport(plan));assert.deepEqual(await s.exportBackup(3),before);
 s.close();
});
test('mixed replace+merge+add single transaction, second receipt abort rolls back all and exact replay preserves backup and history',async()=>{
 const f=new IDBFactory(),s=await seed(f),peer=await open(f);
 const target=await s.createLocalClient(input,'old-op');const other=await s.createLocalClient({...input,id:'other',name:'Другой',phone:'002'},'other-op');
 const catalog=await s.createLocalCatalogItem({businessId:'biz',id:'item',name:'Товар',kind:'product',unit:'piece',unitCost:100,priceRule:{kind:'manual',unitPrice:200}},'cat-op');
 const order=await s.createLocalOrder({businessId:'biz',id:'order',clientId:target.id,clientSnapshot:snapshotClient(target,'biz'),lines:[{id:'one',label:catalog.name,unit:'piece',quantityMilli:1000,unitPrice:catalog.unitPrice,unitCost:catalog.unitCost,catalogSnapshot:snapshotCatalogItem(catalog,'biz')}]},'old-order');
 const p=previewDirectoryImport(await s.readDirectorySnapshot('client'),parse('Имя;Телефон;Заметка\nЗамена;;\nОбновление;002;\nДобавление;003;'),config);
 const plan=createAppendPlan(p,{2:replace('target'),3:merge('other')});const pin=await s.prepareDirectoryReplacementBackup(plan),confirmed={...plan,replacementBackup:pin};
 const before=await s.exportBackup(3),request=f.open(dbName,6),raw=await new Promise<IDBDatabase>((resolve,reject)=>{request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);});
 const proto=Object.getPrototypeOf(raw.transaction('directory_operations').objectStore('directory_operations')) as IDBObjectStore,add=proto.add;let receipts=0;
 proto.add=function(this:IDBObjectStore,...args:Parameters<IDBObjectStore['add']>){const result=add.apply(this,args);if(this.name==='directory_operations'&&++receipts===2)this.transaction.abort();return result;};
 try{await assert.rejects(s.appendDirectoryImport(confirmed));}finally{proto.add=add;raw.close();}
 assert.equal(receipts,2);assert.deepEqual(await s.exportBackup(3),before);assert.deepEqual(await s.readRestoreReserve(),before);
 const results=await Promise.all([s.appendDirectoryImport(confirmed),peer.appendDirectoryImport(confirmed)]);assert.deepEqual(results.map(r=>r.replayed).sort(),[false,true]);
 assert.equal((await s.readLocalClient('target'))?.revision,1);assert.equal((await s.readLocalClient('target'))?.phone,null);assert.equal((await s.readLocalClient('other'))?.contact,other.contact);
 assert.deepEqual(await s.readLocalOrder('order'),order);const after=await s.exportBackup(3);assert.deepEqual(after.orders,before.orders);assert.deepEqual(after.orderOperations,before.orderOperations);
 for(const old of before.directoryOperations)assert.ok(after.directoryOperations.some(op=>JSON.stringify(op)===JSON.stringify(old)));
 assert.equal(after.directoryOperations.length,before.directoryOperations.length+3);assert.deepEqual(await s.readRestoreReserve(),before);
 s.close();peer.close();
});
test('copy-only preparation cannot consume the last workspace key and break an otherwise valid full archive',async()=>{
 const f=new IDBFactory(),s=await seed(f);await s.createLocalClient(input,'old-op');
 const request=f.open(dbName,6),raw=await new Promise<IDBDatabase>((resolve,reject)=>{request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);});
 const record=await s.readState();
 await new Promise<void>((resolve,reject)=>{
  const tx=raw.transaction('workspace_state','readwrite'),state=tx.objectStore('workspace_state');
  tx.oncomplete=()=>resolve();tx.onabort=()=>reject(tx.error);
  state.put({...record,revision:19999},'current');
  for(let revision=2;revision<=19999;revision++)state.put({revision,businessId:'biz'},'journal:'+String(revision).padStart(16,'0'));
 });raw.close();
 const before=await s.exportBackup(3);assert.equal(before.journal.length,19999);
 const {plan}=await clientPlan(s);await assert.rejects(s.prepareDirectoryReplacementBackup(plan),/предел/i);
 assert.equal(await s.readRestoreReserve(),null);assert.deepEqual(await s.exportBackup(3),before);s.close();
});
async function injectHistory(factory:IDBFactory,count:number,noteAt:(revision:number)=>string|null=()=>null){
 const request=factory.open(dbName,6),db=await new Promise<IDBDatabase>((resolve,reject)=>{request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);});
 try{
  await new Promise<void>((resolve,reject)=>{
   const tx=db.transaction(['directory_records','directory_operations'],'readwrite'),records=tx.objectStore('directory_records'),operations=tx.objectStore('directory_operations');
   tx.oncomplete=()=>resolve();tx.onabort=()=>reject(tx.error);
   const operationKeys:string[]=[];
   for(let revision=0;revision<count;revision++){
    const opId='history-'+String(revision).padStart(5,'0');operationKeys.push('biz:'+opId);
    operations.add({businessId:'biz',kind:'client',entityId:'target',opId,revision,fingerprint:JSON.stringify(['client','biz','target',revision,'Original','001',null,noteAt(revision)])});
   }
   records.add({businessId:'biz',kind:'client',entityId:'target',operationKeys,record:{businessId:'biz',id:'target',revision:count-1,name:'Original',phone:'001',contact:null,note:noteAt(count-1)}});
  });
 }finally{db.close();}
}
test('replacement reserves must not turn a valid 20,000-receipt archive into an unexportable archive',async()=>{
 const f=new IDBFactory(),s=await seed(f);
 const previous=await s.exportBackup(3);await s.restoreBackup(previous,await s.previewBackup(previous));
 await injectHistory(f,20000);
 const before=await s.exportBackup(3),target=await s.readLocalClient('target');
 assert.equal(before.directoryOperations.length,20000);assert.equal(target?.revision,19999);
 assert.ok(Buffer.byteLength(JSON.stringify(before))<16*1024*1024);
 const {plan}=await clientPlan(s);
 await assert.rejects(s.prepareDirectoryReplacementBackup(plan),/предел/i);
 assert.deepEqual(await s.readRestoreReserve(),previous);assert.deepEqual(await s.readLocalClient('target'),target);
 assert.deepEqual(await s.exportBackup(3),before);await s.previewBackup(previous);
 // Model a valid copy/pin prepared by the earlier implementation. Even
 // with matching current and persisted full archives, mutation must recheck.
 const request=f.open(dbName,6),db=await new Promise<IDBDatabase>((resolve,reject)=>{request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);});
 await new Promise<void>((resolve,reject)=>{const tx=db.transaction('workspace_state','readwrite');tx.oncomplete=()=>resolve();tx.onabort=()=>reject(tx.error);tx.objectStore('workspace_state').put(before,'restore_reserve');});db.close();
 const legacyPin={currentToken:JSON.stringify([plan.snapshot.generation,before]),planToken:JSON.stringify([plan.snapshot.businessId,plan.snapshot.kind,plan.snapshot.generation,plan.commands])};
 await assert.rejects(s.appendDirectoryImport({...plan,replacementBackup:legacyPin}),/предел/i);
 assert.deepEqual(await s.readRestoreReserve(),before);assert.deepEqual(await s.readLocalClient('target'),target);
 assert.deepEqual(await s.exportBackup(3),before);s.close();
});
test('replacement pre-copy validates the projected serialized UTF-8 archive size as well as row counts',async()=>{
 const f=new IDBFactory(),s=await seed(f);
 const previous=await s.exportBackup(3);await s.restoreBackup(previous,await s.previewBackup(previous));
 // A single historical note is large but the current card is small. A new
 // non-ASCII note occurs in both the new record and its new receipt.
 const oldNote='я'.repeat(7_900_000);
 await injectHistory(f,2,revision=>revision===0?oldNote:null);
 const before=await s.exportBackup(3),size=Buffer.byteLength(JSON.stringify(before));
 assert.ok(size>15_800_000&&size<16*1024*1024);
 const note='я'.repeat(300_000),snapshot=await s.readDirectorySnapshot('client');
 const p=previewDirectoryImport(snapshot,[['Имя','Телефон','Заметка'],['Новый','001',note]],config);
 const plan=createAppendPlan(p,{2:replace('target')});
 assert.ok(size+2*Buffer.byteLength(note)>16*1024*1024);
 await assert.rejects(s.prepareDirectoryReplacementBackup(plan),/предел/i);
 assert.deepEqual(await s.readRestoreReserve(),previous);assert.equal((await s.readLocalClient('target'))?.revision,1);
 assert.equal(Buffer.byteLength(JSON.stringify(await s.exportBackup(3))),size);s.close();
});
