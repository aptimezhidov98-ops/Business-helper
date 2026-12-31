import { test } from 'node:test';
import assert from 'node:assert/strict';
import { IDBFactory } from 'fake-indexeddb';
import { openLocalStore } from '../apps/web/src/local-store.ts';
import { createOrderStores } from '../apps/web/src/order-store.ts';
import { createWorkspace,initialState } from '../packages/domain/src/workspace.ts';
import { snapshotClient,type ClientSnapshot } from '../packages/domain/src/clients.ts';
import { snapshotCatalogItem,type CatalogLineSnapshot } from '../packages/domain/src/catalog.ts';
import { orderSummary,type OrderCommand } from '../packages/domain/src/orders.ts';

const NAME='provenance-test',businessId='biz';
const state=createWorkspace(initialState(),businessId,'Мастерская','retail');
const line={id:'line',label:'Торт',unit:'piece' as const,quantityMilli:1000,unitPrice:90000,unitCost:45000};
const open=(factory:IDBFactory)=>openLocalStore(factory,NAME);
function rawOpen(factory:IDBFactory,version:number):Promise<IDBDatabase>{
 const request=factory.open(NAME,version);
 return new Promise((resolve,reject)=>{request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);});
}
function receiptRows(db:IDBDatabase):Promise<unknown[]>{
 return new Promise((resolve,reject)=>{const tx=db.transaction('order_operations'),get=tx.objectStore('order_operations').getAll();tx.oncomplete=()=>resolve(get.result);tx.onabort=()=>reject(tx.error);});
}
test('fixed original v3 envelopes and receipts reopen without new keys or changed fingerprints',async()=>{
 const f=new IDBFactory(),request=f.open(NAME,3),orderId='legacy';
 const initial={businessId,id:orderId,clientId:null,title:'Торт',dueDate:null,notes:'',createdAt:null,lines:[line]};
 const events:OrderCommand[]=[
  {businessId,orderId,expectedRevision:0,opId:'edit',action:{type:'replace_draft',title:'Торт 2',dueDate:null,notes:'',clientId:null,lines:[line]}},
  {businessId,orderId,expectedRevision:1,opId:'confirm',action:{type:'confirm'}},
  {businessId,orderId,expectedRevision:2,opId:'payment',action:{type:'receive',amount:50000}},
  {businessId,orderId,expectedRevision:3,opId:'details',action:{type:'set_details',title:'Торт 3',dueDate:null,notes:'',clientId:'old-client'}},
 ];
 const receipts=[
  {businessId,orderId,opId:'create',kind:'create',revision:0,fingerprint:'["biz","legacy",null,[["line","Торт","piece",1000,90000,45000]]]'},
  {businessId,orderId,opId:'edit',kind:'command',revision:1,fingerprint:'["replace_draft","Торт 2",null,"",null,[{"id":"line","label":"Торт","unit":"piece","quantityMilli":1000,"unitPrice":90000,"unitCost":45000}]]'},
  {businessId,orderId,opId:'confirm',kind:'command',revision:2,fingerprint:'["confirm"]'},
  {businessId,orderId,opId:'payment',kind:'command',revision:3,fingerprint:'["receive",50000]'},
  {businessId,orderId,opId:'details',kind:'command',revision:4,fingerprint:'["set_details","Торт 3",null,"","old-client"]'},
 ];
 request.onupgradeneeded=()=>{
  const db=request.result;db.createObjectStore('workspace_state').put({revision:1,state},'current');createOrderStores(db);
  request.transaction!.objectStore('orders').add({businessId,orderId,creationOpId:'create',operationKeys:receipts.map(r=>'biz:'+r.opId),initial,events});
  for(const receipt of receipts)request.transaction!.objectStore('order_operations').add(receipt);
 };
 const old=await new Promise<IDBDatabase>((resolve,reject)=>{request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);});old.close();
 const a=await open(f),reopened=(await a.readLocalOrder(orderId))!;
 assert.equal(reopened.revision,4);assert.equal(reopened.clientId,'old-client');assert.equal(reopened.title,'Торт 3');assert.equal(orderSummary(reopened).remainingDue,40000);
 assert.equal(Object.hasOwn(reopened,'clientSnapshot'),false);assert.equal(Object.hasOwn(reopened.lines[0],'catalogSnapshot'),false);
 assert.deepEqual(await a.createLocalOrder(initial,'create'),reopened);for(const event of events)assert.deepEqual(await a.applyLocalOrder(event),reopened);
 const archived=await a.exportBackup(2),restored=await open(new IDBFactory());
 await restored.restoreBackup(archived,await restored.previewBackup(archived));
 assert.deepEqual(await restored.readLocalOrder(orderId),reopened);
 assert.deepEqual((await restored.exportBackup(2)).orderOperations,archived.orderOperations);
 assert.deepEqual(await restored.createLocalOrder(initial,'create'),reopened);restored.close();
 a.close();const raw=await rawOpen(f,18);assert.deepEqual((await receiptRows(raw)).sort((a:any,b:any)=>a.opId.localeCompare(b.opId)),receipts.sort((a,b)=>a.opId.localeCompare(b.opId)));raw.close();
});
test('provenance survives canonical local replay and exact retries without repricing',async()=>{
 const f=new IDBFactory(),a=await open(f);await a.updateState(()=>state);
 const customer=snapshotClient(await a.createLocalClient({businessId,id:'client',name:'Анна'},'source-client'),businessId);
 const snapshot=snapshotCatalogItem(await a.createLocalCatalogItem({businessId,id:'catalog',name:'Торт',kind:'product',unit:'piece',unitCost:50000,priceRule:{kind:'manual',unitPrice:100000}},'source-catalog'),businessId);
 const input={businessId,id:'linked',clientId:customer.clientId,clientSnapshot:customer,lines:[{...line,catalogSnapshot:snapshot}]};
 const o=await a.createLocalOrder(input,'create-linked');
 assert.deepEqual(o.clientSnapshot,customer);assert.deepEqual(o.lines[0].catalogSnapshot,snapshot);
 const edit:OrderCommand={businessId,orderId:o.id,opId:'edit-linked',expectedRevision:0,action:{type:'replace_draft',title:'Торт',dueDate:null,notes:'',clientId:customer.clientId,lines:[{...line,quantityMilli:2000,unitPrice:80000}]}};
 const edited=await a.applyLocalOrder(edit);assert.equal(orderSummary(edited).total,160000);assert.deepEqual(edited.lines[0].catalogSnapshot,snapshot);
 a.close();const b=await open(f);
 assert.deepEqual(await b.readLocalOrder(o.id),edited);assert.deepEqual(await b.createLocalOrder(input,'create-linked'),edited);assert.deepEqual(await b.applyLocalOrder(edit),edited);
 await assert.rejects(b.createLocalOrder({...input,clientSnapshot:{...customer,clientRevision:1}},'create-linked'),/операц/i);
 await assert.rejects(b.createLocalOrder({...input,lines:[{...line,catalogSnapshot:{...snapshot,catalogVersion:1}}]},'create-linked'),/операц/i);
 const detach:OrderCommand={businessId,orderId:o.id,opId:'detach',expectedRevision:1,action:{type:'replace_draft',title:'Торт',dueDate:null,notes:'',clientId:null,clientSnapshot:null,lines:[{...line,catalogSnapshot:null}]}};
 const detached=await b.applyLocalOrder(detach);assert.equal(Object.hasOwn(detached,'clientSnapshot'),false);assert.equal(Object.hasOwn(detached.lines[0],'catalogSnapshot'),false);
 assert.deepEqual(await b.applyLocalOrder(detach),detached);assert.deepEqual(await b.applyLocalOrder(edit),detached);assert.deepEqual(await b.readLocalOrder(o.id),detached);b.close();
});
const clientInput={businessId,id:'client',name:'Анна',phone:null,contact:null,note:null};
const catalogInput={businessId,id:'catalog',name:'Торт',kind:'product' as const,unit:'piece' as const,active:true,unitCost:50000,priceRule:{kind:'manual' as const,unitPrice:100000}};
async function seededSources(f:IDBFactory){
 const a=await open(f);await a.updateState(()=>state);
 const customer=snapshotClient(await a.createLocalClient(clientInput,'source-client'),businessId);
 const snapshot=snapshotCatalogItem(await a.createLocalCatalogItem(catalogInput,'source-catalog'),businessId);
 return {a,customer,snapshot};
}
const linkedInput=(customer:ClientSnapshot,snapshot:CatalogLineSnapshot,id='linked')=>({businessId,id,clientId:customer.clientId,clientSnapshot:customer,lines:[{...line,catalogSnapshot:snapshot}]});
async function assertNoOrderWrites(f:IDBFactory,a:Awaited<ReturnType<typeof open>>){
 assert.deepEqual(await a.listLocalOrders(),[]);const raw=await rawOpen(f,18);
 try{assert.deepEqual(await receiptRows(raw),[]);}finally{raw.close();}
}
test('new links require the current canonical client and active catalog snapshot exactly; failed selections write nothing',async()=>{
 const f=new IDBFactory(),{a,customer,snapshot}=await seededSources(f);
 const currentClient=snapshotClient(await a.updateLocalClient({...clientInput,name:'Анна 2'},0,'client-edit'),businessId);
 const currentCatalog=snapshotCatalogItem(await a.updateLocalCatalogItem({...catalogInput,unitCost:60000,priceRule:{kind:'manual',unitPrice:120000}},0,'catalog-edit'),businessId);
 const {OrderSourceConflictError}=await import('../apps/web/src/order-store.ts');
 await assert.rejects(a.createLocalOrder(linkedInput(customer,currentCatalog),'typed-stale'),e=>e instanceof OrderSourceConflictError&&e.sourceKind==='client'&&e.sourceId==='client'&&e.reason==='changed');
 for(const proposal of [linkedInput(customer,snapshot),linkedInput(currentClient,snapshot),linkedInput(customer,currentCatalog),
  linkedInput({...currentClient,name:'Не совпадает'},currentCatalog),linkedInput(currentClient,{...currentCatalog,unitPrice:0}),linkedInput(currentClient,{...currentCatalog,unitCost:1}),linkedInput(currentClient,{...currentCatalog,name:'Не совпадает'}),
  linkedInput({...currentClient,clientId:'missing'},currentCatalog),linkedInput(currentClient,{...currentCatalog,catalogId:'missing'}),linkedInput(currentClient,{...currentCatalog,businessId:'other'})]){
  await assert.rejects(a.createLocalOrder(proposal,'try-create'));
 }
 const wrongUnit=linkedInput(currentClient,{...currentCatalog,unit:'kg'});
 await assert.rejects(a.createLocalOrder({...wrongUnit,lines:[{...wrongUnit.lines[0],unit:'kg'}]},'try-create'));
 const mixed=linkedInput(currentClient,currentCatalog);
 await assert.rejects(a.createLocalOrder({...mixed,lines:[mixed.lines[0],{...line,id:'second',catalogSnapshot:snapshot}]},'try-create'));
 await assertNoOrderWrites(f,a);
 const valid=await a.createLocalOrder(linkedInput(currentClient,currentCatalog),'try-create');assert.equal(valid.revision,0);assert.equal(orderSummary(valid).total,90000);
 const inactive=await a.updateLocalCatalogItem({...catalogInput,unitCost:60000,priceRule:{kind:'manual',unitPrice:120000},active:false},1,'inactive');
 await assert.rejects(a.createLocalOrder(linkedInput(currentClient,{...currentCatalog,catalogVersion:inactive.revision},'inactive-order'),'inactive-create'));
 assert.deepEqual(await a.listLocalOrders(),[valid]);const raw=await rawOpen(f,18);assert.equal((await receiptRows(raw)).length,1);raw.close();a.close();
});
test('unchanged stored provenance needs no re-attestation; new line or reselection does, exact retries still return the saved order',async()=>{
 const f=new IDBFactory(),{a,customer,snapshot}=await seededSources(f);
 const initial=linkedInput(customer,snapshot),original=await a.createLocalOrder(initial,'create');
 const newerClient=snapshotClient(await a.updateLocalClient({...clientInput,name:'Анна 2'},0,'client-edit'),businessId);
 const newerCatalog=snapshotCatalogItem(await a.updateLocalCatalogItem({...catalogInput,name:'Торт 2',unitCost:60000,priceRule:{kind:'manual',unitPrice:120000}},0,'catalog-edit'),businessId);
 const ordinary:OrderCommand={businessId,orderId:original.id,opId:'ordinary',expectedRevision:0,action:{type:'replace_draft',title:'Торт',dueDate:null,notes:'',clientId:customer.clientId,clientSnapshot:customer,lines:[{...line,quantityMilli:2000,catalogSnapshot:snapshot}]}};
 const preserved=await a.applyLocalOrder(ordinary);assert.deepEqual(preserved.clientSnapshot,customer);assert.deepEqual(preserved.lines[0].catalogSnapshot,snapshot);
 const newLine:OrderCommand={...ordinary,opId:'new-line',expectedRevision:1,action:{type:'replace_draft',title:'Торт',dueDate:null,notes:'',clientId:customer.clientId,lines:[{...line,id:'new-line',catalogSnapshot:snapshot}]}};
 await assert.rejects(a.applyLocalOrder(newLine));assert.deepEqual(await a.readLocalOrder(original.id),preserved);
 const reselect:OrderCommand={...ordinary,opId:'reselect',expectedRevision:1,action:{type:'replace_draft',title:'Торт',dueDate:null,notes:'',clientId:newerClient.clientId,clientSnapshot:newerClient,lines:[{...line,unitPrice:85000,catalogSnapshot:newerCatalog}]}};
 const chosen=await a.applyLocalOrder(reselect);assert.deepEqual(chosen.clientSnapshot,newerClient);assert.deepEqual(chosen.lines[0].catalogSnapshot,newerCatalog);assert.equal(orderSummary(chosen).total,85000);
 await a.updateLocalCatalogItem({...catalogInput,name:'Торт 2',unitCost:60000,priceRule:{kind:'manual',unitPrice:120000},active:false},1,'inactive');
 await a.updateLocalClient({...clientInput,name:'Анна 3'},1,'client-edit-later');
 const raw=await rawOpen(f,18),proto=Object.getPrototypeOf(raw.transaction('directory_records').objectStore('directory_records')) as IDBObjectStore;
 await new Promise<void>((resolve,reject)=>{const tx=raw.transaction('directory_operations','readwrite');tx.objectStore('directory_operations').delete([businessId,'source-catalog']);tx.oncomplete=()=>resolve();tx.onabort=()=>reject(tx.error);});
 await assert.rejects(a.readLocalCatalogItem('catalog'));
 const get=proto.get;let sourceReads=0;
 proto.get=function(this:IDBObjectStore,...args:Parameters<IDBObjectStore['get']>){if(this.name==='directory_records')sourceReads++;return get.apply(this,args);};
 try{
  assert.deepEqual(await a.createLocalOrder(initial,'create'),chosen);assert.deepEqual(await a.applyLocalOrder(reselect),chosen);assert.deepEqual(await a.applyLocalOrder(ordinary),chosen);
  let next=await a.applyLocalOrder({businessId,orderId:original.id,opId:'details',expectedRevision:2,action:{type:'set_details',title:'Торт',dueDate:null,notes:'Заметка',clientId:newerClient.clientId}});
  next=await a.applyLocalOrder({businessId,orderId:original.id,opId:'confirm',expectedRevision:3,action:{type:'confirm'}});
  next=await a.applyLocalOrder({businessId,orderId:original.id,opId:'payment',expectedRevision:4,action:{type:'receive',amount:50000}});
  assert.equal(orderSummary(next).remainingDue,35000);assert.deepEqual(next.clientSnapshot,newerClient);assert.deepEqual(next.lines[0].catalogSnapshot,newerCatalog);assert.equal(sourceReads,0);
 }finally{proto.get=get;raw.close();a.close();}
});
test('actual linked source reads and order/receipt writes share one transaction; interrupted source read rolls back and same ID retries',async()=>{
 const f=new IDBFactory(),{a,customer,snapshot}=await seededSources(f),input=linkedInput(customer,snapshot);
 const raw=await rawOpen(f,18),proto=Object.getPrototypeOf(raw.transaction('directory_records').objectStore('directory_records')) as IDBObjectStore;
 const get=proto.get,add=proto.add;
 proto.get=function(this:IDBObjectStore,...args:Parameters<IDBObjectStore['get']>){const req=get.apply(this,args);if(this.name==='directory_records')this.transaction.abort();return req;};
 try{await assert.rejects(a.createLocalOrder(input,'same-id'),/прервано|abort/i);}finally{proto.get=get;}
 await assertNoOrderWrites(f,a);
 let observed:IDBTransaction|null=null,sourceReads=0,writes=0;
 proto.get=function(this:IDBObjectStore,...args:Parameters<IDBObjectStore['get']>){
  if(this.name==='directory_records'){
   if(observed)assert.equal(this.transaction,observed);observed=this.transaction;sourceReads++;
   assert.deepEqual(Array.from(this.transaction.objectStoreNames).sort(),['directory_operations','directory_records','order_operations','orders','workspace_state']);
  }return get.apply(this,args);
 };
 proto.add=function(this:IDBObjectStore,...args:Parameters<IDBObjectStore['add']>){if(this.name==='orders'||this.name==='order_operations'){assert.ok(observed);assert.equal(this.transaction,observed);writes++;}return add.apply(this,args);};
 try{const saved=await a.createLocalOrder(input,'same-id');assert.equal(saved.revision,0);assert.equal(sourceReads,2);assert.equal(writes,2);}finally{proto.get=get;proto.add=add;raw.close();a.close();}
});
test('a source with an incomplete directory receipt history cannot attest a new order',async()=>{
 const f=new IDBFactory(),{a,customer,snapshot}=await seededSources(f),raw=await rawOpen(f,18);
 await new Promise<void>((resolve,reject)=>{const tx=raw.transaction('directory_operations','readwrite');tx.objectStore('directory_operations').delete([businessId,'source-catalog']);tx.oncomplete=()=>resolve();tx.onabort=()=>reject(tx.error);});
 raw.close();await assert.rejects(a.createLocalOrder(linkedInput(customer,snapshot),'create'));
 await assertNoOrderWrites(f,a);a.close();
});
test('a same-name same-ID same-revision client from a different business cannot be selected in a local order',async()=>{
 const f=new IDBFactory(),{a,customer,snapshot}=await seededSources(f);
 const foreign=await open(new IDBFactory());
 await foreign.updateState(()=>createWorkspace(initialState(),'other','Other business','retail'));
 const otherClient=await foreign.createLocalClient({...clientInput,businessId:'other',phone:'+79999999999'},'new');
 const foreignSnapshot=snapshotClient(otherClient,'other');foreign.close();
 await assert.rejects(a.createLocalOrder(linkedInput(foreignSnapshot,snapshot),'foreign'),/бизнес/i);
 await assertNoOrderWrites(f,a);
 const local=await a.createLocalOrder(linkedInput(customer,snapshot),'local');
 await assert.rejects(a.applyLocalOrder({businessId,orderId:local.id,opId:'foreign-edit',expectedRevision:0,action:{type:'set_details',title:'Торт',dueDate:null,notes:'',clientId:foreignSnapshot.clientId,clientSnapshot:foreignSnapshot}}),/бизнес/i);
 assert.deepEqual(await a.readLocalOrder(local.id),local);a.close();
});
test('deterministic directory history inconsistency after selection permits explicit detach, but never commits the linked attempt',async()=>{
 const {OrderSourceConflictError}=await import('../apps/web/src/order-store.ts');
 const {makeOrderForm,captureOrderCreation,detachCatalogLine}=await import('../apps/web/src/order-view.ts');
 for(const damaged of ['missing','bad-revision']){
  const f=new IDBFactory(),{a,customer,snapshot}=await seededSources(f);
  const form={...makeOrderForm('selected','attempt'),title:'Торт',clientId:customer.clientId,clientSnapshot:customer,lines:[{id:'one',label:'Торт',unit:'piece' as const,quantity:'1',price:'900',cost:'450',catalogSnapshot:snapshot}]};
  const attempt=captureOrderCreation(form,businessId),raw=await rawOpen(f,18);
  await new Promise<void>((resolve,reject)=>{
   const tx=raw.transaction('directory_operations','readwrite'),store=tx.objectStore('directory_operations');
   if(damaged==='missing')store.delete([businessId,'source-catalog']);
   else{const request=store.get([businessId,'source-catalog']);request.onsuccess=()=>{store.put({...request.result,revision:-1});};}
   tx.oncomplete=()=>resolve();tx.onabort=()=>reject(tx.error);
  });
  raw.close();
  await assert.rejects(a.createLocalOrder(attempt.input,attempt.opId),e=>e instanceof OrderSourceConflictError&&e.sourceKind==='catalog'&&e.sourceId==='catalog'&&e.reason==='unavailable');
  await assertNoOrderWrites(f,a);
  const detached=captureOrderCreation({...form,opId:'explicit-detach',lines:[detachCatalogLine(form.lines[0])]},businessId);
  const saved=await a.createLocalOrder(detached.input,detached.opId);
  assert.equal(Object.hasOwn(saved.lines[0],'catalogSnapshot'),false);assert.equal(saved.lines[0].unitPrice,90000);assert.equal(saved.lines[0].unitCost,45000);assert.deepEqual(saved.clientSnapshot,customer);
  const check=await rawOpen(f,18);assert.equal((await receiptRows(check)).length,1);check.close();a.close();
 }
});
test('unknown source request failure is not classified as a deterministic selection conflict',async()=>{
 const {OrderSourceConflictError}=await import('../apps/web/src/order-store.ts');
 const f=new IDBFactory(),{a,customer,snapshot}=await seededSources(f),input=linkedInput(customer,snapshot),raw=await rawOpen(f,18);
 const proto=Object.getPrototypeOf(raw.transaction('directory_records').objectStore('directory_records')) as IDBObjectStore,get=proto.get;
 proto.get=function(this:IDBObjectStore,...args:Parameters<IDBObjectStore['get']>){if(this.name==='directory_records')throw new DOMException('Temporary request failure','UnknownError');return get.apply(this,args);};
 try{await assert.rejects(a.createLocalOrder(input,'same-id'),e=>e instanceof DOMException&&e.name==='UnknownError'&&!(e instanceof OrderSourceConflictError));}finally{proto.get=get;raw.close();}
 await assertNoOrderWrites(f,a);assert.equal((await a.createLocalOrder(input,'same-id')).revision,0);a.close();
});
test('mixed catalog revisions identify only stale line IDs and allow correcting A without resetting valid B',async()=>{
 const {OrderSourceConflictError}=await import('../apps/web/src/order-store.ts');
 const {makeOrderForm,captureOrderCreation,selectCatalogLine}=await import('../apps/web/src/order-view.ts');
 const f=new IDBFactory(),{a,customer,snapshot}=await seededSources(f);
 const current=await a.updateLocalCatalogItem({...catalogInput,unitCost:60000,priceRule:{kind:'manual',unitPrice:120000}},0,'catalog-edit');
 const newest=snapshotCatalogItem(current,businessId);
 const lineA={id:'A',label:'Торт A',unit:'piece' as const,quantity:'1',price:'900',cost:'450',catalogSnapshot:snapshot};
 const lineB={id:'B',label:'Торт B',unit:'piece' as const,quantity:'1',price:'88',cost:'55',catalogSnapshot:newest};
 const form={...makeOrderForm('mixed','attempt'),title:'Два торта',clientId:customer.clientId,clientSnapshot:customer,lines:[lineA,lineB]};
 const attempt=captureOrderCreation(form,businessId);
 await assert.rejects(a.createLocalOrder(attempt.input,attempt.opId),e=>{
  assert.ok(e instanceof OrderSourceConflictError);assert.equal(e.reason,'changed');assert.equal(e.sourceId,'catalog');assert.deepEqual(e.affectedLineIds,['A']);return true;
 });
 await assertNoOrderWrites(f,a);
 const corrected=captureOrderCreation({...form,opId:'correct-A',lines:[selectCatalogLine(lineA,current,businessId),lineB]},businessId);
 const saved=await a.createLocalOrder(corrected.input,corrected.opId);
 assert.equal(saved.lines[0].catalogSnapshot?.catalogVersion,1);
 assert.equal(saved.lines[1].label,'Торт B');assert.equal(saved.lines[1].unitPrice,8800);assert.equal(saved.lines[1].unitCost,5500);assert.deepEqual(saved.lines[1].catalogSnapshot,newest);
 await a.updateLocalCatalogItem({...catalogInput,unitCost:60000,priceRule:{kind:'manual',unitPrice:120000},active:false},1,'inactive');
 await assert.rejects(a.createLocalOrder({...attempt.input,id:'inactive-order'},'inactive-attempt'),e=>{
  assert.ok(e instanceof OrderSourceConflictError);assert.equal(e.reason,'inactive');assert.deepEqual(e.affectedLineIds,['A','B']);return true;
 });
 assert.deepEqual(await a.listLocalOrders(),[saved]);a.close();
});
