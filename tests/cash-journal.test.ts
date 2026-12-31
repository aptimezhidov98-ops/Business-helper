import {legacyExecutionFixture} from './legacy-execution-fixture.ts';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {IDBFactory} from 'fake-indexeddb';
import {openLocalStore} from '../apps/web/src/local-store.ts';
import {createWorkspace} from '../packages/domain/src/workspace.ts';
import {readFinanceDocument} from '../apps/web/src/finance-document.ts';
import type {CashAction,CashCommand} from '../packages/domain/src/cash.ts';
async function fixture(){
 const factory=new IDBFactory(),s=await openLocalStore(factory,'cash'),peer=await openLocalStore(factory,'cash');
 await s.updateState(w=>createWorkspace(w,'biz','QA','universal'));
 let order=await s.createLocalOrder({businessId:'biz',id:'order',title:'QA Заказ',lines:[{id:'one',label:'Работа',unit:'service',quantityMilli:10000,unitPrice:10000,unitCost:12000}]},'create');
 for(const action of [{type:'confirm'},{type:'receive',amount:50000},{type:'fulfill_line',lineId:'one',quantityMilli:4000},{type:'cancel_all'},{type:'refund',amount:10000}] as const)order=await s.applyLocalOrder({businessId:'biz',orderId:order.id,expectedRevision:order.revision,opId:'order-'+order.revision,action});
 return {factory,s,peer};
}
const income:CashAction={kind:'income',date:'2027-01-02',amount:100000,account:'Касса',method:'cash',category:'Прочее',source:'QA',note:'Начальная запись'};
const expense:CashAction={kind:'expense',date:'2027-01-03',amount:30000,account:'Касса',method:'cash',category:'Материалы',source:'QA',note:''};
const transfer:CashAction={kind:'transfer',date:'2027-01-04',amount:20000,fromAccount:'Касса',toAccount:'Банк',method:'bank_transfer',note:'Между счетами'};
const command=(opId:string,expectedRevision:number,action:CashAction,generation=0):CashCommand=>({businessId:'biz',opId,expectedRevision,generation,action});
test('real local journal keeps manual income and expense separate from order cash, transfer net zero, exact retry',async()=>{
 const f=await fixture();try{
  assert.equal(typeof f.s.applyLocalCashMovement,'function','Expected local manual cash journal');
  const originalFinance=await readFinanceDocument(f.s,'biz','QA');await f.s.saveLocalPlanningDocument({kind:'finance',document:originalFinance},'QA old report','original-report');const pinned=await f.s.readLocalSavedDocument('original-report');
  const before=await f.s.exportBackup(7);
  const a=await f.s.applyLocalCashMovement(command('income',0,income));await f.s.applyLocalCashMovement(command('expense',1,expense));await f.s.applyLocalCashMovement(command('transfer',2,transfer));
  const snapshot=await f.s.readLocalCashJournal();
  assert.deepEqual([snapshot.totals.income,snapshot.totals.expense,snapshot.totals.net],[100000,30000,70000]);assert.deepEqual(snapshot.totals.accounts.map(a=>[a.name,a.net]),[['Касса',50000],['Банк',20000]]);
  const order=await readFinanceDocument(f.s,'biz','QA');assert.deepEqual([order.report.received,order.report.refunded,order.report.netReceived],[50000,10000,40000]);assert.deepEqual(order,originalFinance);assert.deepEqual(await f.s.readLocalSavedDocument('original-report'),pinned);
  const after=await f.s.exportBackup(7);assert.deepEqual({...after,cashMovements:undefined},{...before,cashMovements:undefined});assert.deepEqual(await f.peer.applyLocalCashMovement(command('income',0,income)),a);assert.deepEqual(await f.s.exportBackup(7),after);
 }finally{f.s.close();f.peer.close();}
});

import {validateBackup} from '../apps/web/src/local-store.ts';
import {CashConflictError} from '../packages/domain/src/cash.ts';
test('date, canonical aliases, transfers and one linked correction remain in the journal with exact signed effects',async()=>{
 const f=await fixture();try{
  const a=await f.s.applyLocalCashMovement(command('income',0,{...income,account:'  касса  '}));assert.equal(a.action.kind==='income'?a.action.account:null,'Касса');
  await f.s.applyLocalCashMovement(command('expense',1,expense));
  await f.s.applyLocalCashMovement(command('transfer',2,{...transfer,fromAccount:'касса',toAccount:' Банк '}));
  const before=await f.s.exportBackup(7);
  for(const [id,action] of [
   ['same-account',{...transfer,fromAccount:'банк',toAccount:'БАНК'}],['negative',{...expense,amount:-1}],['zero',{...expense,amount:0}],['fraction',{...expense,amount:1.5}],['bad-date',{...expense,date:'2027-02-29'}],['no-category',{...expense,category:''}],['wrong-method',{...expense,method:'fake'}],
  ] as const)await assert.rejects(f.s.applyLocalCashMovement(command(id,3,action as CashAction)));
  assert.deepEqual(await f.s.exportBackup(7),before);
  const inverse=command('reverse-expense',3,{kind:'reverse',targetId:'expense',date:'2027-01-05',note:'Ошибка записи'});
  const correction=await f.s.applyLocalCashMovement(inverse);assert.deepEqual(await f.peer.applyLocalCashMovement(inverse),correction);
  let snapshot=await f.s.readLocalCashJournal();assert.deepEqual([snapshot.totals.income,snapshot.totals.expense,snapshot.totals.net],[100000,0,100000]);assert.deepEqual(snapshot.totals.accounts.map(a=>[a.name,a.net]),[['Касса',80000],['Банк',20000]]);
  assert.equal(snapshot.rows[1].action.kind,'expense');assert.deepEqual(snapshot.totals.reversedIds,['expense']);assert.equal(correction.action.kind==='reverse'?correction.action.targetId:null,'expense');
  const corrected=await f.s.exportBackup(7);
  for(const targetId of ['expense','reverse-expense','missing'])await assert.rejects(f.s.applyLocalCashMovement(command('bad-'+targetId,4,{kind:'reverse',targetId,date:'2027-01-06',note:''})));
  assert.deepEqual(await f.s.exportBackup(7),corrected);
  await f.s.applyLocalCashMovement(command('reverse-transfer',4,{kind:'reverse',targetId:'transfer',date:'2027-01-06',note:''}));
  snapshot=await f.s.readLocalCashJournal();assert.deepEqual([snapshot.totals.net,snapshot.totals.transfers],[100000,0]);assert.deepEqual(snapshot.totals.accounts.map(a=>[a.name,a.net]),[['Касса',100000],['Банк',0]]);
  await f.s.applyLocalCashMovement(command('bank-out',5,{...expense,account:'банк',amount:15000}));
  snapshot=await f.s.readLocalCashJournal();assert.equal(snapshot.totals.accounts.find(a=>a.name==='Банк')?.net,-15000);assert.equal(snapshot.totals.accounts.length,2);assert.equal(snapshot.totals.net,85000);
 }finally{f.s.close();f.peer.close();}
});

test('cash commands bind exact original scope, generation, revision and action; real aborted write and stale view leave no entry',async()=>{
 const f=await fixture();try{
  const first=command('income',0,income),requests=await Promise.all([f.s.applyLocalCashMovement(first),f.peer.applyLocalCashMovement(first)]);assert.deepEqual(requests[0],requests[1]);assert.equal((await f.s.readLocalCashJournal()).revision,1);
  const before=await f.s.exportBackup(7);
  for(const changed of [{...first,action:{...income,note:'Подмена'}},{...first,generation:1},{...first,expectedRevision:1}]){
   assert.equal(await f.s.reviewLocalCashMovement(changed),'conflict');await assert.rejects(f.s.applyLocalCashMovement(changed));
  }
  await assert.rejects(f.s.applyLocalCashMovement(command('stale',0,expense)),CashConflictError);
  await assert.rejects(f.s.applyLocalCashMovement({...command('foreign',1,expense),businessId:'other'}),CashConflictError);assert.deepEqual(await f.s.exportBackup(7),before);
  const db=await new Promise<IDBDatabase>((ok,no)=>{const r=f.factory.open('cash');r.onsuccess=()=>ok(r.result);r.onerror=()=>no(r.error);});
  const proto=Object.getPrototypeOf(db.transaction('cash_movements').objectStore('cash_movements')) as IDBObjectStore,add=proto.add;
  proto.add=function(...args:Parameters<IDBObjectStore['add']>){if(this.name==='cash_movements'){this.transaction.abort();throw Error('QA abort');}return add.apply(this,args);};
  const second=command('expense',1,expense);
  try{await assert.rejects(f.s.applyLocalCashMovement(second));}finally{proto.add=add;db.close();}
  assert.deepEqual(await f.s.exportBackup(7),before);assert.equal(await f.s.reviewLocalCashMovement(second),'absent');
  await f.s.restoreBackup(before,await f.s.previewBackup(before));const restored=await f.s.exportBackup(7);
  await assert.rejects(f.s.applyLocalCashMovement(second),CashConflictError);assert.deepEqual(await f.s.exportBackup(7),restored);
  assert.deepEqual(await f.s.applyLocalCashMovement(first),requests[0]);assert.equal(await f.s.reviewLocalCashMovement(first),'committed');
  const fresh={...second,generation:(await f.s.readLocalCashJournal()).generation};
  await f.s.applyLocalCashMovement(fresh);assert.equal((await f.s.readLocalCashJournal()).revision,2);assert.equal(await f.s.reviewLocalCashMovement(fresh),'committed');
 }finally{f.s.close();f.peer.close();}
});

test('legacy archives omit the journal; immutable history survives full/settings restore and malformed journals reject before writes',async()=>{
 const f=await fixture();try{
  const old=await f.s.exportBackup(7);assert.ok(!Object.hasOwn(old,'cashMovements'));assert.deepEqual(validateBackup(old),old);
  await f.s.applyLocalCashMovement(command('income',0,income));await f.s.applyLocalCashMovement(command('expense',1,expense));await f.s.applyLocalCashMovement(command('reversal',2,{kind:'reverse',targetId:'expense',date:'2027-01-04',note:'QA'}));
  const full=await f.s.exportBackup(7);assert.equal(full.cashMovements?.length,3);assert.deepEqual(validateBackup(full),full);assert.equal((await f.s.previewBackup(full)).counts?.cashMovements,3);
  await assert.rejects(f.s.previewBackup(old),/историю денежных движений/);assert.deepEqual(await f.s.exportBackup(7),full);
  const rows=full.cashMovements!,bad=[
   [],[rows[0],rows[0]],[rows[0],{...rows[1],revision:3}],
   [{...rows[0],businessId:'foreign'}],[{...rows[0],action:{...rows[0].action,date:'2027-02-30'}}],
   [...rows.slice(0,2),{...rows[2],action:{...rows[2].action,targetId:'missing'}}],
   [...rows,{...rows[2],id:'duplicate-reverse',revision:4}],
   [...rows,{...rows[2],id:'reverse-reverse',revision:4,action:{...rows[2].action,targetId:'reversal'}}],
   [{...rows[0],action:{...rows[0].action,amount:0}}],
   [{...rows[0],extra:'unexpected'}]
  ];
  for(const cashMovements of bad){const malformed={...full,cashMovements};assert.throws(()=>validateBackup(malformed));await assert.rejects(f.s.previewBackup(malformed));}
  const target=await openLocalStore(new IDBFactory(),'cash-restore');try{await target.restoreBackup(full,await target.previewBackup(full));assert.deepEqual((await target.readLocalCashJournal()).rows,rows);assert.deepEqual((await target.readLocalCashJournal()).totals,(await f.s.readLocalCashJournal()).totals);}finally{target.close();}
  const settings=await f.s.exportBackup();await f.s.restoreBackup(settings,await f.s.previewBackup(settings));assert.deepEqual((await f.s.readLocalCashJournal()).rows,rows);
  const latest=await f.s.exportBackup(7);const changed={...latest,cashMovements:latest.cashMovements!.map(row=>row.id==='income'?{...row,action:{...row.action,note:'Другой текст'}}:row)};
  assert.doesNotThrow(()=>validateBackup(changed));await assert.rejects(f.s.previewBackup(changed),/историю денежных движений/);assert.deepEqual(await f.s.exportBackup(7),latest);
 }finally{f.s.close();f.peer.close();}
});

import {createOrderStores} from '../apps/web/src/order-store.ts';
import {createDirectoryStores} from '../apps/web/src/directory-store.ts';
import {createStockStore} from '../apps/web/src/stock-store.ts';
import {createCostingStore} from '../apps/web/src/costing-store.ts';
import {createSavedDocumentStore} from '../apps/web/src/saved-document.ts';
import type {FullBackupV2,FullBackupV3} from '../apps/web/src/local-store.ts';

async function oldV14(f:IDBFactory,name:string,archive:FullBackupV2|FullBackupV3){
 return new Promise<IDBDatabase>((ok,no)=>{const r=f.open(name,14);r.onupgradeneeded=()=>{
  const db=r.result,tx=r.transaction!,store=db.createObjectStore('workspace_state');store.put({revision:archive.revision,state:archive.state},'current');for(const j of archive.journal)store.put(j,'journal:'+String(j.revision).padStart(16,'0'));
  createOrderStores(db);createDirectoryStores(db);createStockStore(db);createCostingStore(db);createSavedDocumentStore(db);
  for(const [name,rows] of [['orders',archive.orders],['order_operations',archive.orderOperations],['directory_records',archive.directoryRecords],['directory_operations',archive.directoryOperations],['stock_ledgers',archive.formatVersion===3?archive.stockLedgers:[]],['saved_documents',archive.savedDocuments??[]]] as const)for(const row of rows)tx.objectStore(name).put(row);
 };r.onsuccess=()=>ok(r.result);r.onerror=()=>no(r.error);});
}
function rawRows(db:IDBDatabase,names:readonly string[]){return new Promise<unknown[]>((ok,no)=>{const tx=db.transaction([...names]),requests=names.map(name=>tx.objectStore(name).getAll());tx.oncomplete=()=>ok(requests.map(r=>r.result));tx.onabort=()=>no(tx.error);});}

test('DB14 upgrades add only an empty cash store and retire old writers; stockless V2 cash archive restores exactly',async()=>{
 const source=await fixture();let archive:FullBackupV3;
 try{const original=await readFinanceDocument(source.s,'biz','QA');await source.s.saveLocalPlanningDocument({kind:'finance',document:original},'QA','history');archive=legacyExecutionFixture(await source.s.exportBackup(7),3);}finally{source.s.close();source.peer.close();}
 const f=new IDBFactory(),raw=await oldV14(f,'v14-upgrade',archive!),names=Array.from(raw.objectStoreNames),rows=await rawRows(raw,names);
 await assert.rejects(openLocalStore(f,'v14-upgrade'),/заблокировано/i);raw.close();await new Promise(ok=>setTimeout(ok,0));
 const s=await openLocalStore(f,'v14-upgrade');try{
  const upgraded=await new Promise<IDBDatabase>((ok,no)=>{const r=f.open('v14-upgrade');r.onsuccess=()=>ok(r.result);r.onerror=()=>no(r.error);});try{assert.equal(upgraded.version,26);assert.deepEqual(Array.from(upgraded.objectStoreNames).filter(n=>n!=='cash_movements'&&n!=='purchase_plan_versions'&&n!=='bonus_movements'),names);assert.deepEqual(await rawRows(upgraded,names),rows);assert.deepEqual(await rawRows(upgraded,['cash_movements','purchase_plan_versions']),[[],[]]);}finally{upgraded.close();}
  await assert.rejects(new Promise<IDBDatabase>((ok,no)=>{const r=f.open('v14-upgrade',14);r.onsuccess=()=>ok(r.result);r.onerror=()=>no(r.error);}),/version/i);assert.deepEqual(await s.exportBackup(3),archive);
 }finally{s.close();}
 const stockless=await openLocalStore(new IDBFactory(),'v2-cash');try{
  await stockless.updateState(w=>createWorkspace(w,'biz','QA','universal'));await stockless.applyLocalCashMovement(command('income',0,income));const v2=await stockless.exportBackup(2);assert.deepEqual(validateBackup(v2),v2);
  const target=await openLocalStore(new IDBFactory(),'v2-restored');try{await target.restoreBackup(v2,await target.previewBackup(v2));assert.deepEqual((await target.readLocalCashJournal()).rows,v2.cashMovements);assert.equal((await target.readLocalCashJournal()).totals.net,100000);}finally{target.close();}
 }finally{stockless.close();}
});

test('near 16MiB old archive refuses additional cash movement before write, original rows and reserve remain unchanged',async()=>{
 const source=await openLocalStore(new IDBFactory(),'cap-source');await source.updateState(w=>createWorkspace(w,'biz','QA','universal'));const base=await source.exportBackup(2);source.close();
 const legacy=(note:string)=>({...base,directoryRecords:[{businessId:'biz',kind:'client',entityId:'large',operationKeys:['biz:large0','biz:large1'],record:{businessId:'biz',id:'large',revision:1,name:'QA Client',phone:null,contact:null,note:null}}],directoryOperations:[{businessId:'biz',kind:'client',entityId:'large',opId:'large0',revision:0,fingerprint:JSON.stringify(['client','biz','large',0,'QA Client',null,null,note])},{businessId:'biz',kind:'client',entityId:'large',opId:'large1',revision:1,fingerprint:JSON.stringify(['client','biz','large',1,'QA Client',null,null,null])}]});
 const cap=16*1024*1024,exactBytes=(value:unknown)=>Buffer.byteLength(JSON.stringify(value)),prior=legacy('x'.repeat(cap-256-exactBytes(legacy(''))));assert.equal(exactBytes(prior),cap-256);assert.equal(validateBackup(prior).formatVersion,2);
 const f=new IDBFactory(),raw=await oldV14(f,'cap-cash',prior);raw.close();const s=await openLocalStore(f,'cap-cash');try{
  await assert.rejects(s.applyLocalCashMovement(command('too-large',0,{...income,note:'x'.repeat(1000)})),/предел|размер/i);
  assert.deepEqual(await s.exportBackup(2),prior);assert.equal(await s.readRestoreReserve(),null);assert.equal((await s.readLocalCashJournal()).revision,0);
 }finally{s.close();}
});

test('fresh archive cannot hide a historically impossible overflow behind a later reversal',async()=>{
 const s=await openLocalStore(new IDBFactory(),'overflow-source');try{
  await s.updateState(w=>createWorkspace(w,'biz','QA','universal'));
  const large={...income,amount:Number.MAX_SAFE_INTEGER};
  const first=await s.applyLocalCashMovement(command('large',0,large)),before=await s.exportBackup(3);
  await assert.rejects(s.applyLocalCashMovement(command('extra',1,{...income,amount:1})),/предел/);assert.deepEqual(await s.exportBackup(3),before);
  // Same invalid intermediate result plus a later reversal. It must not be
  // admitted as an apparently valid final balance by archive replay.
  const impossible={...before,cashMovements:[first,{...first,id:'extra',revision:2,action:{...income,amount:1}},{...first,id:'reverse-extra',revision:3,action:{kind:'reverse',targetId:'extra',date:'2027-01-03',note:''}}]};
  assert.throws(()=>validateBackup(impossible),/предел/);
  await s.applyLocalCashMovement(command('undo-large',1,{kind:'reverse',targetId:'large',date:'2027-01-03',note:''}));await s.applyLocalCashMovement(command('small',2,{...income,amount:1}));assert.equal((await s.readLocalCashJournal()).totals.net,1);
 }finally{s.close();}
});
