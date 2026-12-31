import {test} from 'node:test';
import assert from 'node:assert/strict';
import {IDBFactory} from 'fake-indexeddb';
import {openLocalStore,validateBackup} from '../apps/web/src/local-store.ts';
import {createWorkspace} from '../packages/domain/src/workspace.ts';
import {buildPurchaseDocument} from '../apps/web/src/purchase-document.ts';
import {purchaseFixture} from './purchase-fixture.ts';
const input={businessId:'biz',id:'supplier',name:'QA Поставщик',contact:'qa contact',note:'qa note',archived:false};
test('supplier history and revisions isolated from clients/catalog/orders/stock, exact replay and stale, archive without deletion',async()=>{
 const {s,peer}=await purchaseFixture();try{
 const legacy=await s.exportBackup(4),purchase=buildPurchaseDocument(await s.readLocalStockDirectory());const current=await s.readLocalSupplierDirectory();assert.deepEqual(current.entries,[]);
 const created=await s.createLocalSupplier(input,'supplier-create',current.generation);assert.equal(created.revision,0);assert.equal(created.archived,false);
 assert.deepEqual(await s.createLocalSupplier(input,'supplier-create',current.generation),created);await assert.rejects(s.createLocalSupplier({...input,name:'Different'},'supplier-create',current.generation));
 const renamed=await peer.updateLocalSupplier({...input,name:'Новое имя'},0,'supplier-edit',current.generation);assert.equal(renamed.revision,1);
 await assert.rejects(s.updateLocalSupplier({...input,name:'Устаревшее'},0,'supplier-stale',current.generation),/Версия/);
 const archived=await s.updateLocalSupplier({...input,name:renamed.name,archived:true},1,'supplier-archive',current.generation);assert.equal(archived.revision,2);assert.equal(archived.archived,true);assert.deepEqual((await s.readLocalSupplierDirectory()).entries,[archived]);
 const final=await s.exportBackup(4);assert.deepEqual(validateBackup(final),final);assert.deepEqual(final.stockLedgers,legacy.stockLedgers);assert.deepEqual(final.orders,legacy.orders);assert.deepEqual(final.orderOperations,legacy.orderOperations);assert.deepEqual(final.costingVersions,legacy.costingVersions);assert.deepEqual(buildPurchaseDocument(await s.readLocalStockDirectory()),purchase);
 assert.deepEqual(final.directoryRecords.filter(r=>(r as {kind:string}).kind!=='supplier'),legacy.directoryRecords);assert.deepEqual(final.directoryOperations.filter(r=>(r as {kind:string}).kind!=='supplier'),legacy.directoryOperations);
 assert.equal(final.directoryRecords.filter(r=>(r as {kind:string}).kind==='supplier').length,1);assert.equal(final.directoryOperations.filter(r=>(r as {kind:string}).kind==='supplier').length,3);
 assert.equal(await s.readLocalClient('supplier'),null);assert.equal(await s.readLocalCatalogItem('supplier'),null);assert.equal((await s.readDirectorySnapshot('catalog')).entries.length,legacy.directoryRecords.length);
 const counts=(await s.previewBackup(final)).counts!;assert.equal(counts.suppliers,1);assert.equal(counts.catalog,legacy.directoryRecords.length);
 }finally{s.close();peer.close();}
});
test('supplier full backup round-trip, legacy clear, settings-only untouched, wrong scope and corrupted receipts rejected',async()=>{
 const s=await openLocalStore(new IDBFactory(),'supplier-source'),target=await openLocalStore(new IDBFactory(),'supplier-target');await s.updateState(w=>createWorkspace(w,'biz','QA','universal'));
 try{
 const legacy=await s.exportBackup(3),settings=await s.exportBackup();const snapshot=await s.readLocalSupplierDirectory();const row=await s.createLocalSupplier(input,'create',snapshot.generation),full=await s.exportBackup(3);
 for(const patch of [{businessId:'another'},{name:'  '},{archived:'wrong'},{contact:2},{name:'a'.repeat(201)},{note:'a'.repeat(4001)}])await assert.rejects(s.createLocalSupplier({...input,id:'bad',...patch} as typeof input,'bad',snapshot.generation));
 await assert.rejects(s.createLocalSupplier({...input,id:'bad',prepaymentRule:{kind:'none'}} as typeof input,'bad',snapshot.generation));assert.deepEqual(await s.exportBackup(3),full);
 await target.restoreBackup(full,await target.previewBackup(full));assert.deepEqual((await target.readLocalSupplierDirectory()).entries,[row]);
 await target.restoreBackup(settings,await target.previewBackup(settings));assert.deepEqual((await target.readLocalSupplierDirectory()).entries,[row]);
 const bad={...full,directoryOperations:[]};await assert.rejects(target.previewBackup(bad));
 const prior=await target.exportBackup(3),old=(await target.readLocalSupplierDirectory()).generation;
 await target.restoreBackup(legacy,await target.previewBackup(legacy));assert.deepEqual((await target.readLocalSupplierDirectory()).entries,[]);assert.deepEqual(await target.readRestoreReserve(),prior);
 await assert.rejects(target.createLocalSupplier(input,'stale-after-restore',old));assert.deepEqual((await target.readLocalSupplierDirectory()).entries,[]);
 }finally{s.close();target.close();}
});


test('supplier receipt write abort is atomic, exact retry once, review only confirms validated matching receipt',async()=>{
 const factory=new IDBFactory(),s=await openLocalStore(factory,'supplier-atomic');await s.updateState(w=>createWorkspace(w,'biz','QA','universal'));const before=await s.exportBackup(3);
 const raw=await new Promise<IDBDatabase>((ok,no)=>{const r=factory.open('supplier-atomic');r.onsuccess=()=>ok(r.result);r.onerror=()=>no(r.error);});const proto=Object.getPrototypeOf(raw.transaction('directory_operations').objectStore('directory_operations')) as IDBObjectStore,add=proto.add;
 proto.add=function(this:IDBObjectStore,...args:Parameters<IDBObjectStore['add']>){const result=add.apply(this,args);if(this.name==='directory_operations')this.transaction.abort();return result;};
 try{await assert.rejects(s.createLocalSupplier(input,'atomic-op',0));}finally{proto.add=add;raw.close();}
 try{assert.deepEqual(await s.exportBackup(3),before);assert.equal(await s.reviewLocalSupplierOperation(input,null,'atomic-op',0),'absent');
 const created=await s.createLocalSupplier(input,'atomic-op',0);assert.deepEqual(await s.createLocalSupplier(input,'atomic-op',0),created);assert.equal(await s.reviewLocalSupplierOperation(input,null,'atomic-op',0),'committed');assert.equal(await s.reviewLocalSupplierOperation({...input,name:'Other'},null,'atomic-op',0),'conflict');assert.equal((await s.exportBackup(3)).directoryOperations.length,1);assert.equal(await s.readRestoreReserve(),null);
 }finally{s.close();}
});

test('supplier projection cannot cross existing aggregate backup byte cap, no new record/receipt or recovery-slot changes',async()=>{
 const s=await openLocalStore(new IDBFactory(),'supplier-byte-cap');await s.updateState(w=>createWorkspace(w,'biz','QA','universal'));
 try{const empty=await s.exportBackup(3),bytes=Buffer.byteLength(JSON.stringify(empty));const note='x'.repeat(Math.floor((16*1024*1024-bytes-6000)/2));await s.createLocalClient({businessId:'biz',id:'large',name:'QA Large',note},'client');
 const before=await s.exportBackup(3),size=Buffer.byteLength(JSON.stringify(before));assert.ok(size>16*1024*1024-6000&&size<16*1024*1024);
 await assert.rejects(s.createLocalSupplier({...input,note:'я'.repeat(4000)},'overflow',0),/предел/i);assert.equal(await s.reviewLocalSupplierOperation({...input,note:'я'.repeat(4000)},null,'overflow',0),'absent');assert.deepEqual((await s.readLocalSupplierDirectory()).entries,[]);assert.equal(await s.readRestoreReserve(),null);assert.deepEqual(await s.exportBackup(3),before);
 }finally{s.close();}
});

test('supplier shares existing aggregate journal row cap, no new row after exactly 20000 receipts',async()=>{
 const s=await openLocalStore(new IDBFactory(),'supplier-row-cap');await s.updateState(w=>createWorkspace(w,'biz','QA','universal'));try{
 const legacy=await s.exportBackup(3),directoryOperations=Array.from({length:20000},(_,revision)=>{const opId='history-'+String(revision).padStart(5,'0');return {businessId:'biz',kind:'supplier',entityId:'history',opId,revision,fingerprint:JSON.stringify(['supplier','biz','history',revision,'QA History',null,null,false])};});
 const archive={...legacy,directoryOperations,directoryRecords:[{businessId:'biz',kind:'supplier',entityId:'history',operationKeys:directoryOperations.map(r=>'biz:'+r.opId),record:{businessId:'biz',id:'history',name:'QA History',contact:null,note:null,archived:false,revision:19999}}]};
 await s.restoreBackup(archive,await s.previewBackup(archive));const before=await s.exportBackup(3),generation=(await s.readLocalSupplierDirectory()).generation;
 assert.equal(before.directoryOperations.length,20000);await assert.rejects(s.createLocalSupplier(input,'overflow',generation),/предел/i);
 assert.deepEqual(await s.exportBackup(3),before);assert.deepEqual(await s.readRestoreReserve(),legacy);assert.equal(await s.reviewLocalSupplierOperation(input,null,'overflow',generation),'absent');
 }finally{s.close();}
});
