import { test } from 'node:test';
import assert from 'node:assert/strict';
import { IDBFactory } from 'fake-indexeddb';
import { openLocalStore, type StateRecord } from '../apps/web/src/local-store.ts';
import { createOrderStores, makeOrderStore } from '../apps/web/src/order-store.ts';
import { createWorkspace, initialState, setTheme } from '../packages/domain/src/workspace.ts';
import { phoneDuplicateSuggestions, type ClientInput } from '../packages/domain/src/clients.ts';
import { type CatalogInput } from '../packages/domain/src/catalog.ts';
import { orderSummary } from '../packages/domain/src/orders.ts';

const NAME='directory-test';
const open=(f:IDBFactory)=>openLocalStore(f,NAME);
const client=(id='one',businessId='biz'):Required<ClientInput>=>({businessId,id,name:'Анна',phone:'+7 (912) 345-67-89',contact:null,note:null});
const item=(id='one',businessId='biz'):Required<CatalogInput>=>({businessId,id,name:'Торт',kind:'recipe',unit:'piece',active:true,unitCost:100,priceRule:{kind:'markup',basisPoints:5000}});
const state=setTheme(createWorkspace(initialState(),'biz','Мастерская','retail'),'calendar');
async function seeded(f:IDBFactory){const store=await open(f);await store.updateState(()=>state);return store;}
function rawOpen(f:IDBFactory,version:number,upgrade?:(db:IDBDatabase)=>void):Promise<IDBDatabase>{
 const request=f.open(NAME,version);
 if(upgrade)request.onupgradeneeded=()=>upgrade(request.result);
 return new Promise((resolve,reject)=>{request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);});
}
function rawEdit(db:IDBDatabase,storeName:string,key:IDBValidKey,change:(value:any)=>any|undefined):Promise<void>{
 return new Promise((resolve,reject)=>{
  const tx=db.transaction(storeName,'readwrite'),store=tx.objectStore(storeName),get=store.get(key);
  get.onsuccess=()=>{const next=change(get.result);if(next===undefined)store.delete(key);else store.put(next);};
  tx.oncomplete=()=>resolve();tx.onabort=()=>reject(tx.error);
 });
}
function legacyWorkspace(db:IDBDatabase,version:number){
 const s=db.createObjectStore('workspace_state');
 const {cards:_cards,...oldWorkspace}=state.workspace!;
 s.put({revision:7,state:version===1?{...state,workspace:oldWorkspace}:state},'current');
 s.put({revision:7,businessId:'biz'},'journal:0000000000000007');
}

test('actual v3 order and payment receipt survive additive directory and stock migration',async()=>{
 const f=new IDBFactory(),raw=await rawOpen(f,3,db=>{legacyWorkspace(db,3);createOrderStores(db);});
 assert.equal(raw.version,3);assert.equal(raw.objectStoreNames.contains('directory_records'),false);
 const orders=makeOrderStore(raw,value=>(value as StateRecord).state.workspace!.id,()=>false);
 const input={businessId:'biz',id:'order',lines:[{id:'line',label:'Торт',unit:'piece' as const,quantityMilli:1000,unitPrice:300000,unitCost:null}]};
 let o=await orders.createLocalOrder(input,'create');
 o=await orders.applyLocalOrder({businessId:'biz',orderId:o.id,opId:'confirm',expectedRevision:0,action:{type:'confirm'}});
 const payment={businessId:'biz',orderId:o.id,opId:'pay',expectedRevision:1,action:{type:'receive' as const,amount:100000}};
 o=await orders.applyLocalOrder(payment);raw.close();
 const a=await open(f);
 assert.deepEqual(await a.readState(),{revision:7,state});assert.deepEqual(await a.readJournal(),[{revision:7,businessId:'biz'}]);
 assert.deepEqual(await a.readLocalOrder(o.id),o);assert.deepEqual(await a.applyLocalOrder(payment),o);
 assert.equal(orderSummary(o).remainingDue,200000);assert.equal(o.payments.length,1);
 assert.deepEqual(await a.listLocalClients(),[]);assert.deepEqual(await a.listLocalCatalogItems(),[]);
 await a.createLocalClient(client(),'directory-create');
 assert.deepEqual(await a.readLocalOrder(o.id),o);a.close();
 const upgraded=await rawOpen(f,12);assert.equal(upgraded.version,12);assert.ok(upgraded.objectStoreNames.contains('directory_records'));assert.ok(upgraded.objectStoreNames.contains('directory_operations'));upgraded.close();
});
test('direct v1 and v2 migration preserves workspace, journal and opens empty directory stores',async()=>{
 for(const version of [1,2]){
  const f=new IDBFactory(),raw=await rawOpen(f,version,db=>legacyWorkspace(db,version));raw.close();
  const a=await open(f);assert.deepEqual(await a.readState(),{revision:7,state});
  assert.deepEqual(await a.readJournal(),[{revision:7,businessId:'biz'}]);
  assert.deepEqual(await a.listLocalClients(),[]);assert.deepEqual(await a.listLocalCatalogItems(),[]);
  assert.equal((await a.createLocalClient(client(),'new')).revision,0);a.close();
 }
});
test('directory creates and canonical edits are idempotent including retry after a later edit',async()=>{
 const f=new IDBFactory(),a=await seeded(f),b=await open(f);
 const c=await a.createLocalClient(client(),'client-new');
 assert.deepEqual(await b.createLocalClient({...client(),name:' Анна '},'client-new'),c);
 const p=await a.createLocalCatalogItem(item(),'catalog-new');assert.equal(p.id,c.id);assert.equal(p.unitPrice,150);
 const edit={...client(),name:'Анна 2',note:'Утром'};
 const c1=await a.updateLocalClient(edit,0,'edit');assert.equal(c1.revision,1);
 const latest=await b.updateLocalClient({...edit,note:null},1,'second');assert.equal(latest.revision,2);
 assert.deepEqual(await a.updateLocalClient(edit,0,'edit'),latest);
 assert.deepEqual(await b.createLocalClient(client(),'client-new'),latest);
 await assert.rejects(a.updateLocalClient({...edit,note:'Другое'},0,'edit'),/операц/i);
 await assert.rejects(a.updateLocalClient(edit,1,'edit'),/операц/i);
 await assert.rejects(a.createLocalCatalogItem(item('two'),'client-new'),/операц/i);
 await assert.rejects(a.createLocalClient(client(),'another'),/существ/i);
 const priced={...item(),unitCost:200};
 const p1=await a.updateLocalCatalogItem(priced,0,'repriced');assert.equal(p1.unitPrice,300);
 const p2=await b.updateLocalCatalogItem({...priced,active:false},1,'inactive');assert.equal(p2.active,false);
 assert.deepEqual(await a.updateLocalCatalogItem(priced,0,'repriced'),p2);
 const missing={businessId:'biz',id:'one',name:'Не стереть заметку'};
 await assert.rejects(a.updateLocalClient(missing as never,2,'missing'));
 assert.deepEqual(await b.readLocalClient('one'),latest);a.close();b.close();
 const reopened=await open(f);assert.deepEqual(await reopened.listLocalClients(),[latest]);assert.deepEqual(await reopened.listLocalCatalogItems(),[p2]);reopened.close();
});
test('concurrent edits reject stale revision, same receipt ID cannot be allocated twice, foreign business refused',async()=>{
 const f=new IDBFactory(),a=await seeded(f),b=await open(f);await a.createLocalClient(client(),'new');
 const outcomes=await Promise.allSettled([a.updateLocalClient({...client(),name:'А'},0,'a'),b.updateLocalClient({...client(),name:'Б'},0,'b')]);
 assert.equal(outcomes.filter(x=>x.status==='fulfilled').length,1);assert.equal(outcomes.filter(x=>x.status==='rejected').length,1);
 const repeated=await Promise.all([a.createLocalCatalogItem(item(),'same'),b.createLocalCatalogItem(item(),'same')]);
 assert.deepEqual(repeated[0],repeated[1]);assert.equal((await a.listLocalCatalogItems()).length,1);
 await assert.rejects(a.createLocalClient(client('foreign','other'),'foreign'),/бизнес/i);
 await assert.rejects(b.updateLocalClient(client('one','other'),1,'foreign-edit'),/бизнес/i);
 assert.equal((await a.readLocalClient('one'))?.revision,1);a.close();b.close();
});
test('separate customers sharing phone survive reopen; unknown and zero catalog prices remain distinct',async()=>{
 const f=new IDBFactory(),a=await seeded(f);
 await a.createLocalClient(client('one'),'first');await a.createLocalClient({...client('two'),name:'Борис',phone:'89123456789'},'second');
 await a.createLocalCatalogItem({...item('unknown'),unitCost:null},'unknown');
 await a.createLocalCatalogItem({...item('zero'),unitCost:null,priceRule:{kind:'manual',unitPrice:0}},'zero');
 a.close();const b=await open(f);
 assert.deepEqual(phoneDuplicateSuggestions(await b.listLocalClients(),'biz','9123456789').map(x=>x.id).sort(),['one','two']);
 assert.equal((await b.readLocalCatalogItem('unknown'))?.unitPrice,null);assert.equal((await b.readLocalCatalogItem('zero'))?.unitPrice,0);
 await assert.rejects(b.createLocalCatalogItem({...item('bad'),priceRule:{kind:'invalid'} as never},'bad'));
 assert.equal(await b.readLocalCatalogItem('bad'),null);b.close();
});
test('abort after directory receipt write rolls back record and retry counts once',async()=>{
 const f=new IDBFactory(),a=await seeded(f);const before=await a.createLocalClient(client(),'new');
 const raw=await rawOpen(f,12);const proto=Object.getPrototypeOf(raw.transaction('directory_operations').objectStore('directory_operations')) as IDBObjectStore;
 const add=proto.add;
 proto.add=function(this:IDBObjectStore,...args:Parameters<IDBObjectStore['add']>){const req=add.apply(this,args);if(this.name==='directory_operations')this.transaction.abort();return req;};
 const edit={...client(),name:'Другой'};
 try{await assert.rejects(a.updateLocalClient(edit,0,'edit'),/прервано|abort/i);}finally{proto.add=add;raw.close();}
 assert.deepEqual(await a.readLocalClient('one'),before);
 const saved=await a.updateLocalClient(edit,0,'edit');assert.equal(saved.revision,1);assert.deepEqual(await a.updateLocalClient(edit,0,'edit'),saved);a.close();
});
test('malformed current catalog price and incomplete receipt history reject reads and writes',async()=>{
 const f=new IDBFactory(),a=await seeded(f);await a.createLocalCatalogItem(item(),'new-catalog');
 await a.createLocalClient(client(),'new-client');await a.updateLocalClient({...client(),note:'Второй'},0,'edit-client');
 const raw=await rawOpen(f,12);
 await rawEdit(raw,'directory_records',['biz','catalog','one'],v=>({...v,record:{...v.record,unitPrice:0}}));
 await assert.rejects(a.readLocalCatalogItem('one'));await assert.rejects(a.listLocalCatalogItems());await assert.rejects(a.updateLocalCatalogItem(item(),0,'repair'));
 await rawEdit(raw,'directory_operations',['biz','new-client'],()=>undefined);
 await assert.rejects(a.readLocalClient('one'));await assert.rejects(a.createLocalClient(client('two'),'new-client'));
 await rawEdit(raw,'directory_records',['biz','client','one'],()=>undefined);
 await assert.rejects(a.listLocalClients());raw.close();a.close();
});
test('settings-only restore retains existing order, directory records and receipts',async()=>{
 const f=new IDBFactory(),a=await seeded(f);
 const c=await a.createLocalClient(client(),'new-client');
 const p=await a.createLocalCatalogItem(item(),'new-catalog');
 const input={businessId:'biz',id:'order',lines:[{id:'line',label:'Торт',unit:'piece' as const,quantityMilli:1000,unitPrice:300000,unitCost:null}]};
 const o=await a.createLocalOrder(input,'new-order');
 const backup=await a.exportBackup();
 assert.deepEqual(Object.keys(backup).sort(),['formatVersion','state']);
 const raw=await rawOpen(f,12);
 async function contents(){return Promise.all(['orders','order_operations','directory_records','directory_operations'].map(name=>new Promise<unknown[]>((resolve,reject)=>{const r=raw.transaction(name).objectStore(name).getAll();r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);}))); }
 const original=await contents();
 const latest=await a.updateState(s=>setTheme(s,'finance'));
 await a.restoreBackup(backup,latest.revision);
 assert.deepEqual(await contents(),original);
 assert.deepEqual(await a.readLocalClient('one'),c);
 assert.deepEqual(await a.readLocalCatalogItem('one'),p);
 assert.deepEqual(await a.readLocalOrder('order'),o);
 raw.close();a.close();
});
test('all directory operations reject an absent workspace without allocating records',async()=>{
 const f=new IDBFactory(),a=await open(f);
 const requests=[a.createLocalClient(client(),'new-client'),a.updateLocalClient(client(),0,'edit-client'),a.readLocalClient('one'),a.listLocalClients(),a.createLocalCatalogItem(item(),'new-catalog'),a.updateLocalCatalogItem(item(),0,'edit-catalog'),a.readLocalCatalogItem('one'),a.listLocalCatalogItems()];
 const results=await Promise.allSettled(requests);
 assert.ok(results.every(r=>r.status==='rejected'&&/бизнес/i.test(String(r.reason))));
 assert.equal((await a.readState()).state.workspace,null);assert.deepEqual(await a.readJournal(),[]);
 await a.updateState(()=>state);
 assert.deepEqual(await a.listLocalClients(),[]);assert.deepEqual(await a.listLocalCatalogItems(),[]);
 assert.equal((await a.createLocalClient(client(),'new-client')).revision,0);a.close();
});
test('stale full edit returns a typed deterministic conflict with exact canonical current record',async()=>{
 const {DirectoryRevisionConflictError}=await import('../apps/web/src/directory-store.ts');
 const f=new IDBFactory(),a=await seeded(f);await a.createLocalClient(client(),'new');
 const current=await a.updateLocalClient({...client(),note:'Актуальная заметка'},0,'first');
 await assert.rejects(a.updateLocalClient({...client(),name:'Устаревший вариант'},0,'stale'),error=>{
  assert.ok(error instanceof DirectoryRevisionConflictError);assert.deepEqual(error.current,current);return true;
 });
 assert.deepEqual(await a.readLocalClient('one'),current);a.close();
});
