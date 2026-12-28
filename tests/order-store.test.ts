import { test } from 'node:test';
import assert from 'node:assert/strict';
import { IDBFactory } from 'fake-indexeddb';
import { openLocalStore } from '../apps/web/src/local-store.ts';
import { createWorkspace, setTheme } from '../packages/domain/src/workspace.ts';
import { orderSummary, type OrderAction } from '../packages/domain/src/orders.ts';

const initial=(id='order1',businessId='biz')=>({businessId,id,lines:[{id:'one',label:'Тест',unit:'piece' as const,quantityMilli:1000,unitPrice:300000,unitCost:120000}]});
const open=(factory:IDBFactory)=>openLocalStore(factory,'order-store-test');
async function seeded(f:IDBFactory){const store=await open(f);await store.updateState(s=>createWorkspace(s,'biz','Тест','retail'));return store;}
const cmd=(orderId:string,opId:string,expectedRevision:number,action:OrderAction,businessId='biz')=>({orderId,opId,expectedRevision,action,businessId});

test('recorded order and manual advance persist across close/reopen without repeating payments',async()=>{
 const f=new IDBFactory(),a=await seeded(f);
 let o=await a.createLocalOrder(initial(),'create1');
 o=await a.applyLocalOrder(cmd(o.id,'confirm1',o.revision,{type:'confirm'}));
 o=await a.applyLocalOrder(cmd(o.id,'payment1',o.revision,{type:'receive',amount:100000}));
 a.close();
 const b=await open(f);
 assert.deepEqual(await b.readLocalOrder(o.id),o);
 assert.equal(orderSummary((await b.listLocalOrders())[0]).remainingDue,200000);
 const retry=await b.applyLocalOrder(cmd(o.id,'payment1',1,{type:'receive',amount:100000}));
 assert.equal(retry.revision,2);assert.equal(retry.payments.length,1);
 assert.deepEqual(await b.createLocalOrder(initial(),'create1'),retry);
 b.close();
});
test('global operation IDs are unique per business; stale writes reject and preserve latest',async()=>{
 const f=new IDBFactory(),a=await seeded(f),b=await open(f);
 const one=await a.createLocalOrder(initial('one'),'create-one');
 const two=await b.createLocalOrder(initial('two'),'create-two');
 await assert.rejects(a.createLocalOrder(initial('three'),'create-one'),/операц/i);
 const confirmed=await a.applyLocalOrder(cmd(one.id,'global',one.revision,{type:'confirm'}));
 await assert.rejects(b.applyLocalOrder(cmd(two.id,'global',two.revision,{type:'confirm'})),/операц/i);
 const paid=await a.applyLocalOrder(cmd(one.id,'payment',confirmed.revision,{type:'receive',amount:100000}));
 await assert.rejects(b.applyLocalOrder(cmd(one.id,'other-payment',confirmed.revision,{type:'receive',amount:50000})),/верси|измен/i);
 assert.deepEqual(await b.readLocalOrder(one.id),paid);
 await assert.rejects(b.applyLocalOrder(cmd(one.id,'payment',confirmed.revision,{type:'receive',amount:200000})),/операц/i);
 assert.equal((await b.listLocalOrders()).length,2);
 a.close();b.close();
});
test('two connections create different orders without stale overwrite; changing theme preserves both',async()=>{
 const f=new IDBFactory(),a=await seeded(f),b=await open(f);
 await Promise.all([a.createLocalOrder(initial('one'),'new-one'),b.createLocalOrder(initial('two'),'new-two'),b.updateState(s=>setTheme(s,'finance'))]);
 assert.deepEqual((await a.listLocalOrders()).map(o=>o.id).sort(),['one','two']);
 assert.equal((await a.readState()).state.theme,'finance');
 await assert.rejects(a.updateState(s=>({...s,workspace:{...s.workspace!,id:'wrong'}})),/бизнес/i);
 assert.equal((await b.listLocalOrders()).length,2);
 a.close();b.close();
});
test('order mutation interrupted between record and receipt is atomic and retry works once',async()=>{
 const f=new IDBFactory(),a=await seeded(f);
 let o=await a.createLocalOrder(initial(),'new');
 o=await a.applyLocalOrder(cmd(o.id,'confirmed',o.revision,{type:'confirm'}));
 const rawReq=f.open('order-store-test',4);
 const raw=await new Promise<IDBDatabase>((resolve,reject)=>{rawReq.onsuccess=()=>resolve(rawReq.result);rawReq.onerror=()=>reject(rawReq.error);});
 const proto=Object.getPrototypeOf(raw.transaction('orders').objectStore('orders')) as IDBObjectStore;
 const original=proto.put;
 proto.put=function(this:IDBObjectStore,...args:Parameters<IDBObjectStore['put']>){
  const req=original.apply(this,args);if(this.name==='orders')this.transaction.abort();return req;
 };
 const payment=cmd(o.id,'pay1',o.revision,{type:'receive',amount:100000});
 try{await assert.rejects(a.applyLocalOrder(payment),/прервано|abort/i);}finally{proto.put=original;raw.close();}
 assert.deepEqual(await a.readLocalOrder(o.id),o);
 const saved=await a.applyLocalOrder(payment);
 assert.equal(saved.revision,o.revision+1);assert.equal(saved.payments.length,1);
 assert.deepEqual(await a.applyLocalOrder(payment),saved);
 a.close();
});
test('cross-business create/application refused and settings backup cannot replace existing identity',async()=>{
 const f=new IDBFactory(),a=await seeded(f);
 await assert.rejects(a.createLocalOrder(initial('foreign','other'),'new'),/бизнес/i);
 await a.createLocalOrder(initial(),'newlocal');
 await assert.rejects(a.applyLocalOrder(cmd('order1','bad',0,{type:'confirm'},'other')),/бизнес/i);
 const next=await a.readState();
 await assert.rejects(a.replaceState(next.revision,{...next.state,workspace:{...next.state.workspace!,id:'other'}}),/бизнес/i);
 assert.equal((await a.listLocalOrders()).length,1);
 a.close();
});
test('v2 workspace migrates to order schema without losing existing settings or journal',async()=>{
 const f=new IDBFactory(),req=f.open('order-store-test',2);
 const state=setTheme(createWorkspace({version:1,theme:'desk',workspace:null},'biz','Legacy v2','retail'),'calendar');
 req.onupgradeneeded=()=>{
  const store=req.result.createObjectStore('workspace_state');
  store.put({revision:7,state},'current');
  store.put({revision:7,businessId:'biz'},'journal:0000000000000007');
 };
 const previous=await new Promise<IDBDatabase>((resolve,reject)=>{req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);});
 previous.close();
 const a=await open(f);
 assert.deepEqual(await a.readState(),{revision:7,state});
 assert.deepEqual(await a.readJournal(),[{revision:7,businessId:'biz'}]);
 assert.equal((await a.listLocalOrders()).length,0);
 await a.createLocalOrder(initial(),'new');
 const old=f.open('order-store-test',2);
 await assert.rejects(new Promise<IDBDatabase>((resolve,reject)=>{old.onsuccess=()=>resolve(old.result);old.onerror=()=>reject(old.error);}),/version/i);
 assert.equal((await a.listLocalOrders()).length,1);
 a.close();
});
test('failure writing operation receipt rolls back the previously written order and allows same operation retry',async()=>{
 const f=new IDBFactory(),a=await seeded(f);
 let o=await a.createLocalOrder(initial(),'new');
 o=await a.applyLocalOrder(cmd(o.id,'confirmed',o.revision,{type:'confirm'}));
 const rawReq=f.open('order-store-test',4);
 const raw=await new Promise<IDBDatabase>((resolve,reject)=>{rawReq.onsuccess=()=>resolve(rawReq.result);rawReq.onerror=()=>reject(rawReq.error);});
 const proto=Object.getPrototypeOf(raw.transaction('order_operations').objectStore('order_operations')) as IDBObjectStore;
 const original=proto.add;
 proto.add=function(this:IDBObjectStore,...args:Parameters<IDBObjectStore['add']>){
  const req=original.apply(this,args);if(this.name==='order_operations')this.transaction.abort();return req;
 };
 const payment=cmd(o.id,'p1',o.revision,{type:'receive',amount:100000});
 try{await assert.rejects(a.applyLocalOrder(payment),/прервано|abort/i);}finally{proto.add=original;raw.close();}
 assert.deepEqual(await a.readLocalOrder(o.id),o);
 const saved=await a.applyLocalOrder(payment);
 assert.equal(saved.payments.length,1);assert.deepEqual(await a.applyLocalOrder(payment),saved);
 a.close();
});
async function rawDatabase(f:IDBFactory):Promise<IDBDatabase>{
 const request=f.open('order-store-test',4);
 return new Promise((resolve,reject)=>{request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);});
}
async function rawEdit(db:IDBDatabase,storeName:string,key:IDBValidKey,change:(value:any)=>any|undefined):Promise<void>{
 return new Promise((resolve,reject)=>{
  const tx=db.transaction(storeName,'readwrite'),store=tx.objectStore(storeName),get=store.get(key);
  tx.oncomplete=()=>resolve();tx.onabort=()=>reject(tx.error);
  get.onsuccess=()=>{const next=change(get.result);if(next===undefined)store.delete(key);else store.put(next);};
 });
}
test('inconsistent payment event and receipt cannot report false money or accept another mutation',async()=>{
 const f=new IDBFactory(),a=await seeded(f);
 let o=await a.createLocalOrder(initial(),'new');
 o=await a.applyLocalOrder(cmd(o.id,'c',o.revision,{type:'confirm'}));
 o=await a.applyLocalOrder(cmd(o.id,'p',o.revision,{type:'receive',amount:100000}));
 const db=await rawDatabase(f);
 await rawEdit(db,'orders',['biz',o.id],value=>({...value,events:value.events.map((e:any)=>e.opId==='p'?{...e,action:{...e.action,amount:50000}}:e)}));
 db.close();
 await assert.rejects(a.readLocalOrder(o.id),/истори|журнал|подтвержден/i);
 await assert.rejects(a.listLocalOrders(),/истори|журнал|подтвержден/i);
 await assert.rejects(a.applyLocalOrder(cmd(o.id,'newpay',o.revision,{type:'receive',amount:20000})),/истори|журнал|подтвержден/i);
 a.close();
});
test('missing global receipt does not allow operation ID reuse on another order',async()=>{
 const f=new IDBFactory(),a=await seeded(f);
 let o=await a.createLocalOrder(initial('one'),'new-one');
 let other=await a.createLocalOrder(initial('two'),'new-two');
 o=await a.applyLocalOrder(cmd(o.id,'c1',o.revision,{type:'confirm'}));
 other=await a.applyLocalOrder(cmd(other.id,'c2',other.revision,{type:'confirm'}));
 o=await a.applyLocalOrder(cmd(o.id,'p1',o.revision,{type:'receive',amount:100000}));
 const db=await rawDatabase(f);
 await rawEdit(db,'order_operations',['biz','p1'],()=>undefined);
 db.close();
 await assert.rejects(a.readLocalOrder(o.id),/истори|журнал|подтвержден/i);
 await assert.rejects(a.applyLocalOrder(cmd(other.id,'p1',other.revision,{type:'receive',amount:100000})),/истори|журнал|подтвержден/i);
 assert.equal((await a.readLocalOrder(other.id))!.payments.length,0);
 a.close();
});
test('creation receipt and orphaned operation are checked rather than silently ignored',async()=>{
 const f=new IDBFactory(),a=await seeded(f);
 await a.createLocalOrder(initial('one'),'create-one');
 const db=await rawDatabase(f);
 await rawEdit(db,'order_operations',['biz','create-one'],()=>undefined);
 await assert.rejects(a.readLocalOrder('one'),/истори|журнал|подтвержден/i);
 await assert.rejects(a.createLocalOrder(initial('two'),'create-one'),/истори|журнал|подтвержден/i);
 await a.createLocalOrder(initial('three'),'create-three');
 await rawEdit(db,'orders',['biz','three'],()=>undefined);
 await assert.rejects(a.readLocalOrder('three'),/истори|журнал|подтвержден/i);
 await assert.rejects(a.listLocalOrders(),/истори|журнал|подтвержден/i);
 db.close();a.close();
});
test('canonical creation and replay preserve order details and draft revisions',async()=>{
 const f=new IDBFactory(),a=await seeded(f);
 let o=await a.createLocalOrder({...initial(),title:'Торт',dueDate:'2027-01-03',notes:'Без орехов',createdAt:'2026-12-28T18:00:00.000Z'},'new');
 o=await a.applyLocalOrder(cmd(o.id,'edit',o.revision,{type:'replace_draft',title:'Торт исправлен',dueDate:'2027-01-04',notes:'Дизайн',clientId:null,lines:[{id:'one',label:'Тест',unit:'piece',quantityMilli:2000,unitPrice:200000,unitCost:null}]}));
 a.close();const b=await open(f);
 assert.deepEqual(await b.readLocalOrder(o.id),o);assert.equal(o.dueDate,'2027-01-04');
 assert.equal(orderSummary(o).total,400000);
 await assert.rejects(b.createLocalOrder({...initial(),title:'Другой заголовок',dueDate:'2027-01-03',notes:'Без орехов',createdAt:'2026-12-28T18:00:00.000Z'},'new'),/операц/i);
 b.close();
});
