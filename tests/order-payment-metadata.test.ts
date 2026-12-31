import {legacyExecutionFixture} from './legacy-execution-fixture.ts';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {IDBFactory} from 'fake-indexeddb';
import {openLocalStore,validateBackup,type LocalStore,type FullBackupV3} from '../apps/web/src/local-store.ts';
import {createWorkspace} from '../packages/domain/src/workspace.ts';
import {orderActionFingerprint,orderSummary,type Order,type OrderAction,type OrderCommand,type OrderInput} from '../packages/domain/src/orders.ts';
import {readFinanceDocument} from '../apps/web/src/finance-document.ts';
const businessId='biz';
const paid={date:'2027-01-02',method:'card',source:'QA терминал',account:'Банк'} as const;
const refund={date:'2027-01-03',method:'bank_transfer',account:'Банк'} as const;
const input=(id:string):OrderInput=>({businessId,id,title:'QA '+id,lines:[{id:'one',label:'Работа',unit:'service',quantityMilli:10000,unitPrice:10000,unitCost:12000}]});
const command=(o:Order,opId:string,action:OrderAction):OrderCommand=>({businessId,orderId:o.id,opId,expectedRevision:o.revision,action});
async function fixture(name:string){const factory=new IDBFactory(),s=await openLocalStore(factory,name),peer=await openLocalStore(factory,name);await s.updateState(w=>createWorkspace(w,businessId,'QA','universal'));return {s,peer,factory};}
async function ordinary(s:LocalStore){const o=await s.createLocalOrder(input('order'),'create');return s.applyLocalOrder(command(o,'confirm',{type:'confirm'}));}

test('actual receipt/refund retain optional metadata in immutable order operations without changing legacy fingerprints or copying cash',async()=>{
 const {s,peer}=await fixture('payments-core');try{
  let order=await ordinary(s);const oldCommand=command(order,'legacy-pay',{type:'receive',amount:10000});order=await s.applyLocalOrder(oldCommand);
  assert.deepEqual(order.payments,[{operationId:'legacy-pay',kind:'received',amount:10000}]);assert.equal(orderActionFingerprint(oldCommand.action),'["receive",10000]');
  const document=await readFinanceDocument(s,businessId,'QA');assert.match(document.text,/Даты денежных операций в этом отчёте не представлены/);await s.saveLocalPlanningDocument({kind:'finance',document},'QA old report','old-report');const saved=await s.readLocalSavedDocument('old-report');assert.ok(saved);assert.match(saved.document.text,/Даты денежных операций в этом отчёте не представлены/);
  const before=await s.exportBackup(3);
  const c=command(order,'pay',{type:'receive',amount:40000,payment:paid} as OrderAction);
  const [a,b]=await Promise.all([s.applyLocalOrder(c),peer.applyLocalOrder(c)]);assert.deepEqual(a,b);order=a;
  assert.deepEqual(order.payments[1],{operationId:'pay',kind:'received',amount:40000,payment:paid});
  assert.equal(orderActionFingerprint(c.action),JSON.stringify(['receive',40000,['payment_v1',paid]]));
  order=await s.applyLocalOrder(command(order,'fulfill',{type:'fulfill_line',lineId:'one',quantityMilli:4000}));order=await s.applyLocalOrder(command(order,'cancel',{type:'cancel_all'}));
  const ret=command(order,'refund',{type:'refund',amount:10000,payment:refund} as OrderAction);order=await s.applyLocalOrder(ret);
  assert.deepEqual(order.payments[2],{operationId:'refund',kind:'refunded',amount:10000,payment:refund});
  assert.deepEqual([orderSummary(order).received,orderSummary(order).refunded,orderSummary(order).netReceived],[50000,10000,40000]);assert.equal((await s.readLocalCashJournal()).revision,0);assert.deepEqual(await s.readLocalSavedDocument('old-report'),saved);const latest=await readFinanceDocument(s,businessId,'QA');assert.match(latest.text,/Даты денежных операций в этом отчёте не представлены/);assert.doesNotMatch(latest.text,/QA терминал|2027-01-02/);
  const after=await s.exportBackup(7);assert.deepEqual((after.orders[0] as any).events.slice(0,2),(before.orders[0] as any).events);assert.deepEqual((after.orderOperations as any[]).filter(r=>r.opId==='legacy-pay'),(before.orderOperations as any[]).filter(r=>r.opId==='legacy-pay'));
  assert.deepEqual(validateBackup(after),after);
  for(const changed of [{...c,action:{type:'receive',amount:40000}},...Object.entries({date:'2027-01-04',method:'cash',source:'QA другая запись',account:'Касса'}).map(([field,value])=>({...c,action:{...c.action,payment:{...paid,[field]:value}}})),{...c,expectedRevision:c.expectedRevision+1}])await assert.rejects(s.applyLocalOrder(changed as OrderCommand));
  assert.deepEqual(await s.applyLocalOrder(c),order);assert.deepEqual(await s.applyLocalOrder(oldCommand),order);assert.deepEqual(await s.exportBackup(7),after);
  const target=await openLocalStore(new IDBFactory(),'payment-restore');try{await target.restoreBackup(after,await target.previewBackup(after));assert.deepEqual(await target.readLocalOrder('order'),order);assert.deepEqual(await target.readLocalSavedDocument('old-report'),saved);assert.deepEqual(await target.applyLocalOrder(c),order);assert.deepEqual(await target.applyLocalOrder(ret),order);}finally{target.close();}
 }finally{s.close();peer.close();}
});

test('metadata must describe an actual payment, validates each optional field and leaves invalid requests or forged archives unchanged',async()=>{
 const {s,peer}=await fixture('payments-validation');try{
  let order=await ordinary(s);const before=await s.exportBackup(3);
  for(const payment of [null,{},[],{date:'2027-02-29'},{date:'0000-01-01'},{method:'wire-fake'},{source:''},{source:'x'.repeat(201)},{account:'  '},{account:'x'.repeat(101)},{account:'a\u0000b'},{date:null},{method:undefined},{date:'2027-01-02',extra:'bad'}])await assert.rejects(s.applyLocalOrder(command(order,'invalid',{type:'receive',amount:1,payment} as OrderAction)));
  await assert.rejects(s.applyLocalOrder(command(order,'invalid',{type:'fulfill_line',lineId:'one',quantityMilli:1000,payment:paid} as OrderAction)));
  assert.deepEqual(await s.exportBackup(3),before);
  order=await s.applyLocalOrder(command(order,'partial-meta',{type:'receive',amount:100,payment:{account:'  касса  ',source:'  QA   запись  '}} as OrderAction));
  assert.deepEqual(order.payments[0],{operationId:'partial-meta',kind:'received',amount:100,payment:{source:'QA запись',account:'Касса'}});
  order=await s.applyLocalOrder(command(order,'date-only',{type:'receive',amount:200,payment:{date:'2028-02-29'}} as OrderAction));
  assert.deepEqual(order.payments[1],{operationId:'date-only',kind:'received',amount:200,payment:{date:'2028-02-29'}});
  const archive=await s.exportBackup(3);
  for(const bad of [{account:'Другой'},{account:'Касса',source:'QA запись',date:'2027-02-30'},{source:'QA запись',account:'  касса  '},{source:'QA запись',account:'Касса',extra:1}]){
   const forged=structuredClone(archive);(forged.orders[0] as any).events.find((e:any)=>e.opId==='partial-meta').action.payment=bad;
   assert.throws(()=>validateBackup(forged));await assert.rejects(s.previewBackup(forged));assert.deepEqual(await s.exportBackup(3),archive);
  }
  const stale=command(order,'stale',{type:'receive',amount:100,payment:{method:'cash'}} as OrderAction);
  await s.restoreBackup(archive,await s.previewBackup(archive));await assert.rejects(peer.applyLocalOrder(stale),/восстановлен|обновите/i);
  assert.equal((await s.readLocalOrder(order.id))?.payments.length,2);
 }finally{s.close();peer.close();}
});

test('settled quick sale binds actual metadata to its one payment and identical retry; unpaid sale cannot carry it',async()=>{
 const {s,peer}=await fixture('payments-quick');try{
  const request=input('sale'),legacy=input('old'),unpaid=input('unpaid');const before=await s.exportBackup(3);
  await assert.rejects((s.completeLocalQuickSale as any)(unpaid,'unpaid',0,paid));assert.deepEqual(await s.exportBackup(3),before);
  const complete=(store:LocalStore,payment:unknown)=>(store.completeLocalQuickSale as any)(request,'sale',40000,payment);
  const [a,b]=await Promise.all([complete(s,paid),complete(peer,paid)]);assert.deepEqual(a,b);assert.equal(a.status,'completed');assert.deepEqual(a.payments,[{operationId:'sale-qs-pay',kind:'received',amount:40000,payment:paid}]);
  const after=await s.exportBackup(7);for(const wrong of [undefined,{...paid,date:'2027-01-04'},{...paid,source:'Другая запись'},{...paid,method:'cash'},{...paid,account:'Касса'}])await assert.rejects(complete(s,wrong));assert.deepEqual(await s.exportBackup(7),after);
  const old=await s.completeLocalQuickSale(legacy,'old',100);assert.deepEqual(old.payments,[{operationId:'old-qs-pay',kind:'received',amount:100}]);await assert.rejects((s.completeLocalQuickSale as any)(legacy,'old',100,paid));
  const pending=await s.completeLocalQuickSale(unpaid,'unpaid',0);assert.deepEqual(pending.payments,[]);
  assert.equal((await s.readLocalCashJournal()).revision,0);
  const archive=await s.exportBackup(7),target=await openLocalStore(new IDBFactory(),'sale-restore');try{await target.restoreBackup(archive,await target.previewBackup(archive));assert.deepEqual(await complete(target,paid),a);assert.deepEqual(await target.completeLocalQuickSale(legacy,'old',100),old);assert.deepEqual(await target.completeLocalQuickSale(unpaid,'unpaid',0),pending);}finally{target.close();}
 }finally{s.close();peer.close();}
});

import {createOrderStores} from '../apps/web/src/order-store.ts';
import {createDirectoryStores} from '../apps/web/src/directory-store.ts';
import {createStockStore} from '../apps/web/src/stock-store.ts';
import {createCostingStore} from '../apps/web/src/costing-store.ts';
import {createSavedDocumentStore} from '../apps/web/src/saved-document.ts';
import {createCashStore} from '../apps/web/src/cash-store.ts';

test('versions 15 and 16 upgrade retires incompatible old writers without rewriting legacy and dated receipts, cash or saved finance',async()=>{
 for(const version of [15,16]){
 const {s,peer}=await fixture('old-payment-data-'+version);let archive:FullBackupV3;
 try{
  const o=await ordinary(s);await s.applyLocalOrder(command(o,'legacy',{type:'receive',amount:50000,...(version===16?{payment:paid}:{})}));
  await s.applyLocalCashMovement({businessId,opId:'manual',expectedRevision:0,generation:0,action:{kind:'expense',date:'2027-01-02',note:'',amount:1000,account:'Банк',method:'card',category:'Материалы',source:''}});
  await s.saveLocalPlanningDocument({kind:'finance',document:await readFinanceDocument(s,businessId,'QA')},'QA frozen','old-report');
  archive=await s.exportBackup(3);
 }finally{s.close();peer.close();}
 const f=new IDBFactory(),raw=await new Promise<IDBDatabase>((ok,no)=>{const r=f.open('old-payment',version);r.onupgradeneeded=()=>{
  const db=r.result,tx=r.transaction!,state=db.createObjectStore('workspace_state');state.put({revision:archive.revision,state:archive.state},'current');for(const j of archive.journal)state.put(j,'journal:'+String(j.revision).padStart(16,'0'));
  createOrderStores(db);createDirectoryStores(db);createStockStore(db);createCostingStore(db);createSavedDocumentStore(db);createCashStore(db);
  for(const [name,rows] of [['orders',archive.orders],['order_operations',archive.orderOperations],['directory_records',archive.directoryRecords],['directory_operations',archive.directoryOperations],['stock_ledgers',archive.stockLedgers],['saved_documents',archive.savedDocuments??[]],['cash_movements',archive.cashMovements??[]]] as const)for(const row of rows)tx.objectStore(name).put(row);
 };r.onsuccess=()=>ok(r.result);r.onerror=()=>no(r.error);});
 const names=Array.from(raw.objectStoreNames),dump=(db:IDBDatabase)=>new Promise<unknown[]>((ok,no)=>{const tx=db.transaction(names),requests=names.map(n=>tx.objectStore(n).getAll());tx.oncomplete=()=>ok(requests.map(r=>r.result));tx.onabort=()=>no(tx.error);}),before=await dump(raw);
 await assert.rejects(openLocalStore(f,'old-payment'),/заблокировано/i);raw.close();await new Promise(ok=>setTimeout(ok,0));
 const upgraded=await openLocalStore(f,'old-payment');try{
  const db=await new Promise<IDBDatabase>((ok,no)=>{const r=f.open('old-payment');r.onsuccess=()=>ok(r.result);r.onerror=()=>no(r.error);});try{assert.equal(db.version,26);assert.deepEqual(Array.from(db.objectStoreNames).filter(n=>n!=='purchase_plan_versions'&&n!=='bonus_movements'),names);assert.deepEqual(await dump(db),before);const empty=await new Promise<unknown[]>((ok,no)=>{const q=db.transaction('purchase_plan_versions').objectStore('purchase_plan_versions').getAll();q.onsuccess=()=>ok(q.result);q.onerror=()=>no(q.error);});assert.deepEqual(empty,[]);}finally{db.close();}
  await assert.rejects(new Promise<IDBDatabase>((ok,no)=>{const r=f.open('old-payment',version);r.onsuccess=()=>ok(r.result);r.onerror=()=>no(r.error);}),/version/i);assert.deepEqual(await upgraded.exportBackup(3),archive);
 }finally{upgraded.close();}
 }
});


test('submitted dated payment pins the original operation metadata before asynchronous IndexedDB work',async()=>{
 const {s,peer}=await fixture('payments-input-pin');try{
  const o=await ordinary(s),metadata={date:'2027-01-02',method:'card' as const,source:'QA original',account:'Банк'};
  const c=command(o,'pin',{type:'receive',amount:100,payment:metadata}),pending=s.applyLocalOrder(c);metadata.source='QA modified after submit';metadata.date='2027-01-03';
  const actual=await pending;assert.deepEqual(actual.payments[0].payment,{date:'2027-01-02',method:'card',source:'QA original',account:'Банк'});
  await assert.rejects(peer.applyLocalOrder(c));assert.equal((await s.readLocalOrder(o.id))?.payments.length,1);
 }finally{s.close();peer.close();}
});

test('actual near-cap full backup rejects oversized dated receipt and refund before writes, preserves exact retry and legacy amount-only capacity',async t=>{
 const source=await fixture('payment-cap-source');
 let archive:FullBackupV3,receive:Order,refundOrder:Order,originalCommand:OrderCommand;
 try{
  receive=await ordinary(source.s);originalCommand=command(receive,'prior-dated',{type:'receive',amount:100,payment:{date:'2027-01-02'}});receive=await source.s.applyLocalOrder(originalCommand);
  refundOrder=await source.s.createLocalOrder(input('refund'),'refund-create');
  for(const [opId,action] of [['refund-confirm',{type:'confirm'}],['refund-paid',{type:'receive',amount:1000}],['refund-cancel',{type:'cancel_all'}]] as const)refundOrder=await source.s.applyLocalOrder(command(refundOrder,opId,action));
  archive=legacyExecutionFixture(await source.s.exportBackup(7),3);
 }finally{source.s.close();source.peer.close();}
 const cap=16*1024*1024,size=(value:unknown)=>Buffer.byteLength(JSON.stringify(value));
 // A valid historical directory receipt, not a bypassed size validator.
 const legacy=(note:string)=>({...archive,directoryRecords:[{businessId:'biz',kind:'client',entityId:'large',operationKeys:['biz:large0','biz:large1'],record:{businessId:'biz',id:'large',revision:1,name:'QA Client',phone:null,contact:null,note:null}}],directoryOperations:[{businessId:'biz',kind:'client',entityId:'large',opId:'large0',revision:0,fingerprint:JSON.stringify(['client','biz','large',0,'QA Client',null,null,note])},{businessId:'biz',kind:'client',entityId:'large',opId:'large1',revision:1,fingerprint:JSON.stringify(['client','biz','large',1,'QA Client',null,null,null])}]});
 const prior=legacy('x'.repeat(cap-500-size(legacy(''))));assert.equal(size(prior),cap-500);assert.deepEqual(validateBackup(prior),prior);
 const target=await openLocalStore(new IDBFactory(),'payment-cap-target');try{
  await target.restoreBackup(prior,await target.previewBackup(prior));const before=await target.exportBackup(3),reserve=await target.readRestoreReserve();
  assert.ok(cap-size(before)>250&&cap-size(before)<500);assert.deepEqual(await target.applyLocalOrder(originalCommand),receive);
  const payment={date:'2027-01-02',method:'card',source:'s'.repeat(200),account:'a'.repeat(100)} as const;
  const rejected=[command(receive,'too-big-receive',{type:'receive',amount:1,payment}),command(refundOrder,'too-big-refund',{type:'refund',amount:1,payment})];
  for(const c of rejected){await assert.rejects(target.applyLocalOrder(c),/предел|размер/i);assert.deepEqual(await target.exportBackup(3),before);assert.deepEqual(await target.readRestoreReserve(),reserve);}
  assert.deepEqual(await target.readLocalOrder(receive.id),receive);assert.deepEqual(await target.readLocalOrder(refundOrder.id),refundOrder);
  const legacyCommand=command(receive,'legacy-fits',{type:'receive',amount:1}),accepted=await target.applyLocalOrder(legacyCommand);assert.equal(accepted.payments.length,2);assert.ok(!Object.hasOwn(accepted.payments[1],'payment'));
  const after=await target.exportBackup(3);assert.ok(size(after)<=cap&&size(after)>size(before));t.diagnostic('Restored bytes '+size(before)+'; legacy amount-only bytes '+size(after)+'; cap '+cap);assert.equal((await target.readLocalCashJournal()).revision,0);assert.deepEqual(await target.readRestoreReserve(),reserve);
 }finally{target.close();}
});
