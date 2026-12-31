import {test} from 'node:test';
import assert from 'node:assert/strict';
import {IDBFactory} from 'fake-indexeddb';
import {openLocalStore,type LocalStore} from '../apps/web/src/local-store.ts';
import {createWorkspace,setTheme} from '../packages/domain/src/workspace.ts';
import {snapshotClient} from '../packages/domain/src/clients.ts';
import {snapshotCatalogItem} from '../packages/domain/src/catalog.ts';
import type {OrderAction,Order} from '../packages/domain/src/orders.ts';

const name='backup-test';
const open=(factory:IDBFactory)=>openLocalStore(factory,name);
const client=(businessId='biz',label='QA Клиент')=>({businessId,id:'client',name:label,phone:'+7 900 000-00-00',contact:null,note:'QA note'});
const catalog=(businessId='biz',label='QA Торт')=>({businessId,id:'item',name:label,kind:'product' as const,unit:'piece' as const,active:true,unitCost:73123,priceRule:{kind:'manual' as const,unitPrice:150000}});
async function seed(factory:IDBFactory,businessId='biz'){
 const s=await open(factory);await s.updateState(w=>createWorkspace(w,businessId,'QA Булочная','universal'));return s;
}
const command=(o:Order,opId:string,action:OrderAction)=>({businessId:o.businessId,orderId:o.id,opId,expectedRevision:o.revision,action});
async function fixture(s:LocalStore){
 const c=await s.createLocalClient(client(),'client-new'),p=await s.createLocalCatalogItem(catalog(),'item-new');
 const input={businessId:'biz',id:'order',title:'QA Заказ',clientId:c.id,clientSnapshot:snapshotClient(c,'biz'),dueDate:'2027-01-03',notes:'QA private',lines:[{id:'one',label:'QA Торт',unit:'piece' as const,quantityMilli:2000,unitPrice:120000,unitCost:null,catalogSnapshot:snapshotCatalogItem(p,'biz')}]};
 let o=await s.createLocalOrder(input,'order-new');
 o=await s.applyLocalOrder(command(o,'confirmed',{type:'confirm'}));
 const payment=command(o,'payment',{type:'receive',amount:200000});o=await s.applyLocalOrder(payment);
 o=await s.applyLocalOrder(command(o,'cancel-one',{type:'cancel_line',lineId:'one',quantityMilli:1000}));
 o=await s.applyLocalOrder(command(o,'refund',{type:'refund',amount:80000}));
 const latestClient=await s.updateLocalClient(client('biz','QA Новое имя'),c.revision,'client-edit');
 const latestCatalog=await s.updateLocalCatalogItem({...catalog('biz','QA Новый товар'),active:false},p.revision,'item-edit');
 return {input,o,payment,latestClient,latestCatalog};
}
async function full(s:LocalStore,expected:3|7=7){const backup=expected===7?await s.exportBackup(7):await s.exportBackup(3);assert.equal(backup.formatVersion,expected);return backup;}

test('full archive restores exact order history, payments, directory versions and old operation receipts to empty database',async()=>{
 const f=new IDBFactory(),a=await seed(f),expected=await fixture(a);
 const archive=await full(a),old=await a.readState(),journal=await a.readJournal();
 assert.equal(archive.revision,old.revision);assert.deepEqual(archive.journal,journal);
 assert.equal(archive.orders.length,1);assert.equal(archive.orderOperations.length,5);
 assert.equal(archive.directoryRecords.length,2);assert.equal(archive.directoryOperations.length,4);
 const b=await open(new IDBFactory());
 const imported=JSON.parse(JSON.stringify(archive));
 const preview=await b.previewBackup(imported);
 assert.equal(preview.value.formatVersion,7);assert.deepEqual(await b.readState(),{revision:0,state:{version:1,theme:'desk',workspace:null}});
 await b.restoreBackup(imported,preview);
 assert.deepEqual(await b.readLocalOrder('order'),expected.o);
 assert.deepEqual(await b.readLocalClient('client'),expected.latestClient);
 assert.deepEqual(await b.readLocalCatalogItem('item'),expected.latestCatalog);
 assert.deepEqual(await b.createLocalOrder(expected.input,'order-new'),expected.o);
 assert.deepEqual(await b.applyLocalOrder(expected.payment),expected.o);
 assert.deepEqual((await b.readJournal()).slice(0,journal.length),journal);
 const after=await full(b);
 for(const field of ['orders','orderOperations','directoryRecords','directoryOperations'] as const)assert.deepEqual(after[field],archive[field]);
 a.close();b.close();
});

test('dry preview rejects missing receipts, wrong historical snapshot, unknown version and foreign business without writes',async()=>{
 const a=await seed(new IDBFactory());await fixture(a);const archive=await full(a),before=JSON.stringify(archive);
 const corrupt=structuredClone(archive);corrupt.directoryOperations.splice(0,1);
 await assert.rejects(a.previewBackup(corrupt),/журнал|запис|истори|согласован/i);
 const lost=structuredClone(archive);lost.orderOperations.splice(0,1);
 await assert.rejects(a.previewBackup(lost),/журнал|истори|согласован/i);
 // Internally consistent directory subset still cannot erase a source that
 // the order's preserved historical snapshot refers to.
 const missingSource={...archive,directoryRecords:archive.directoryRecords.filter(row=>(row as {kind:string}).kind!=='client'),directoryOperations:archive.directoryOperations.filter(row=>(row as {kind:string}).kind!=='client')};
 await assert.rejects(a.previewBackup(missingSource),/согласован|повреждена/i);
 const historical=structuredClone(archive);const entry=historical.orders[0] as {initial:{clientSnapshot:{name:string}}};entry.initial.clientSnapshot.name='Другое имя';
 await assert.rejects(a.previewBackup(historical));
 await assert.rejects(a.previewBackup({...archive,formatVersion:99}),/версия|формат/i);
 const foreign=await seed(new IDBFactory(),'foreign');
 await assert.rejects(foreign.previewBackup(archive),/другого бизнеса|бизнес/i);
 assert.equal(JSON.stringify(await full(a)),before);assert.equal(await a.readRestoreReserve(),null);
 a.close();foreign.close();
});

test('order or directory update after dry preview invalidates the whole-state confirmation',async()=>{
 const f=new IDBFactory(),a=await seed(f);await fixture(a);const archive=await full(a);const b=await open(f);
 const preview=await a.previewBackup(archive);
 const c=await b.readLocalClient('client');assert.ok(c);
 await b.updateLocalClient(client('biz','QA позднее изменение'),c.revision,'late-client');
 const latest=await full(b);assert.equal(latest.revision,archive.revision);
 await assert.rejects(a.restoreBackup(archive,preview),/изменил|провер/i);
 assert.deepEqual(await full(b),latest);assert.equal(await a.readRestoreReserve(),null);
 const again=await a.previewBackup(archive),order=await b.readLocalOrder('order');assert.ok(order);
 await b.applyLocalOrder(command(order,'late-details',{type:'set_details',title:'QA Поздний заказ',dueDate:order.dueDate,notes:order.notes,clientId:order.clientId}));
 const newer=await full(b);assert.equal(newer.revision,archive.revision);
 await assert.rejects(a.restoreBackup(archive,again),/изменил|провер/i);
 const fresh=await a.previewBackup(archive),changed={...archive,state:{...archive.state,workspace:{...archive.state.workspace!,name:'QA Изменённая копия'}}};
 await assert.rejects(a.restoreBackup(changed,fresh),/изменил|провер/i);
 assert.deepEqual(await full(b),newer);assert.equal(await a.readRestoreReserve(),null);
 a.close();b.close();
});

test('successful full replacement preserves previous complete reserve and failed transaction preserves both datasets',async()=>{
 const f=new IDBFactory(),a=await seed(f);await fixture(a);const old=await full(a);
 await a.updateState(s=>setTheme(s,'finance'));
 const before=await full(a);
 await a.restoreBackup(old,await a.previewBackup(old));
 assert.deepEqual(await a.readRestoreReserve(),before);
 const current=await full(a);assert.ok(current.revision>before.revision);const peer=await open(f);
 const rawReq=f.open(name),raw=await new Promise<IDBDatabase>((resolve,reject)=>{rawReq.onsuccess=()=>resolve(rawReq.result);rawReq.onerror=()=>reject(rawReq.error);});
 const proto=Object.getPrototypeOf(raw.transaction('orders').objectStore('orders')) as IDBObjectStore,put=proto.put;
 proto.put=function(this:IDBObjectStore,...args:Parameters<IDBObjectStore['put']>){const req=put.apply(this,args);if(this.name==='order_operations')this.transaction.abort();return req;};
 try{await assert.rejects(a.restoreBackup(before,await a.previewBackup(before)),/прервано|abort/i);}
 finally{proto.put=put;raw.close();}
 assert.deepEqual(await full(a),current);assert.deepEqual(await a.readRestoreReserve(),before);
 assert.deepEqual(await full(peer),current); // Aborted restore did not advance generation or replace the reserve.
 a.close();peer.close();
});

test('different history at the same restored order revision cannot be mutated by stale open connection',async()=>{
 const a=await seed(new IDBFactory()),f=new IDBFactory(),target=await seed(f);
 const basic={businessId:'biz',id:'branch',title:'QA Первоначальный',lines:[{id:'one',label:'QA Работа',unit:'piece' as const,quantityMilli:1000,unitPrice:10000,unitCost:null}]};
 await a.createLocalClient(client('biz','QA Архивный клиент'),'source-client');
 await target.createLocalClient(client('biz','QA Текущий клиент'),'target-client');
 const archived=await a.createLocalOrder(basic,'branch-new');
 await a.applyLocalOrder(command(archived,'archived-edit',{type:'set_details',title:'QA Архив',dueDate:null,notes:'',clientId:null}));
 const copied=await full(a,3),local=await target.createLocalOrder(basic,'branch-new');
 const different=await target.applyLocalOrder(command(local,'local-edit',{type:'set_details',title:'QA Текущий',dueDate:null,notes:'',clientId:null}));
 const stale=await open(f);assert.deepEqual(await stale.readLocalOrder('branch'),different);
 await target.restoreBackup(copied,await target.previewBackup(copied));
 const restored=await target.readLocalOrder('branch');assert.ok(restored);assert.equal(restored.revision,different.revision);assert.equal(restored.title,'QA Архив');
 await assert.rejects(stale.applyLocalOrder(command(different,'stale-edit',{type:'set_details',title:'QA Старое окно',dueDate:null,notes:'',clientId:null})),/восстановлен|обновите|откройте/i);
 await assert.rejects(stale.readLocalOrderDocumentSnapshot('branch'),/восстановлен|обновите|откройте/i);
 await assert.rejects(stale.updateLocalClient(client('biz','QA Старый клиент'),0,'stale-client'),/восстановлен|обновите|откройте/i);
 await assert.rejects(stale.updateState(s=>setTheme(s,'calendar')),/восстановлен|обновите|откройте/i);
 await assert.rejects(stale.readState(),/восстановлен|обновите|откройте/i);
 assert.equal((await target.readLocalClient('client'))?.name,'QA Архивный клиент');
 assert.deepEqual(await target.readLocalOrder('branch'),restored);
 const reopened=await open(f);assert.deepEqual(await reopened.readLocalOrder('branch'),restored);
 a.close();target.close();stale.close();reopened.close();
});

test('draft-only full archive restores an unfinished setup without pretending a business exists',async()=>{
 const a=await open(new IDBFactory());await a.saveSetupDraft({name:'QA Черновик',profile:'services'});
 const archive=await full(a,3);assert.equal(archive.state.workspace,null);assert.deepEqual(archive.draft,{name:'QA Черновик',profile:'services'});
 const b=await open(new IDBFactory());await b.restoreBackup(archive,await b.previewBackup(archive));
 assert.deepEqual(await b.readSetupDraft(),archive.draft);assert.equal((await b.readState()).state.workspace,null);
 await b.createFromDraft('new-biz',archive.draft!);assert.equal((await b.readState()).state.workspace?.name,'QA Черновик');
 a.close();b.close();
});

test('operations queued on restoring connection pin old generation until acknowledged restore',async()=>{
 const a=await seed(new IDBFactory()),f=new IDBFactory(),b=await seed(f);
 const basic={businessId:'biz',id:'branch',title:'QA Заказ',lines:[{id:'one',label:'QA Работа',unit:'piece' as const,quantityMilli:1000,unitPrice:10000,unitCost:null}]};
 const archiveOrder=await a.createLocalOrder(basic,'branch-new');
 const archived=await a.applyLocalOrder(command(archiveOrder,'archive-edit',{type:'set_details',title:'QA Архив',dueDate:null,notes:'',clientId:null}));
 await a.createLocalClient(client('biz','QA Архивный клиент'),'archive-client');
 const localOrder=await b.createLocalOrder(basic,'branch-new');
 const old=await b.applyLocalOrder(command(localOrder,'local-edit',{type:'set_details',title:'QA Старый',dueDate:null,notes:'',clientId:null}));
 await b.createLocalClient(client('biz','QA Старый клиент'),'local-client');
 assert.equal(archived.revision,old.revision);
 const archive=await full(a,3),preview=await b.previewBackup(archive);
 const restored=b.restoreBackup(archive,preview);
 const writes=Promise.allSettled([
  b.applyLocalOrder(command(old,'old-edit',{type:'set_details',title:'QA Устаревший',dueDate:null,notes:'',clientId:null})),
  b.updateLocalClient(client('biz','QA Устаревший клиент'),0,'old-client'),
  b.updateState(state=>setTheme(state,'finance')),
  b.exportBackup(3),b.readRestoreReserve(),b.previewBackup(archive),
 ]);
 await restored;
 const queued=await writes;
 assert.deepEqual(queued.map(result=>result.status),Array(queued.length).fill('rejected'));
 for(const result of queued)if(result.status==='rejected')assert.equal(result.reason.name,'RestoreGenerationError');
 assert.deepEqual(await b.readLocalOrder('branch'),archived);
 assert.equal((await b.readLocalClient('client'))?.name,'QA Архивный клиент');
 const [changed,newest]=await Promise.all([
  b.applyLocalOrder(command(archived,'fresh-edit',{type:'set_details',title:'QA Новое изменение',dueDate:null,notes:'',clientId:null})),
  b.updateLocalClient(client('biz','QA Новый клиент'),0,'fresh-client'),
 ]);
 assert.equal(changed.title,'QA Новое изменение');
 assert.equal(newest.name,'QA Новый клиент');
 assert.equal((await b.readRestoreReserve())?.orders.length,1);
 const peer=await open(f);assert.deepEqual(await peer.readLocalOrder('branch'),changed);
 a.close();b.close();peer.close();
});
