import {legacyExecutionFixture} from './legacy-execution-fixture.ts';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {IDBFactory} from 'fake-indexeddb';
import {createOrder,applyOrderCommand,orderSummary,orderActionFingerprint,type Order,type OrderAction} from '../packages/domain/src/orders.ts';
import * as advance from '../packages/domain/src/prepayment.ts';
import {createClient,snapshotClient} from '../packages/domain/src/clients.ts';
import {createCatalogItem,snapshotCatalogItem,type CatalogItem} from '../packages/domain/src/catalog.ts';
import {buildOrderDocument,exportOrderDocumentCsv} from '../apps/web/src/order-document.ts';
import {exportOrderDocumentXlsx,openDirectoryXlsx} from '../apps/web/src/directory-xlsx.ts';
import {parseDirectoryTable} from '../apps/web/src/directory-csv.ts';
import {createWorkspace} from '../packages/domain/src/workspace.ts';
import {openLocalStore,validateBackup} from '../apps/web/src/local-store.ts';
import {createOrderStores} from '../apps/web/src/order-store.ts';
import {createDirectoryStores} from '../apps/web/src/directory-store.ts';
import {storedOrderFingerprint} from '../apps/web/src/order-stock.ts';
import {createStockStore} from '../apps/web/src/stock-store.ts';
import {createCostingStore} from '../apps/web/src/costing-store.ts';
const businessId='biz',none={kind:'none'} as const,fixed={kind:'fixed',amount:501} as const,percent={kind:'percent',basisPoints:3333} as const;
const cInput={businessId,id:'client',name:'QA Клиент',phone:null,contact:null,note:null};
const itemInput={businessId,id:'item',name:'QA Товар',kind:'service',unit:'hour',active:true,unitCost:500,priceRule:{kind:'manual',unitPrice:1000}} as const;
const line=(item:CatalogItem,quantityMilli=1500,unitPrice=item.unitPrice)=>({id:item.id,label:item.name,unit:item.unit,quantityMilli,unitPrice,unitCost:item.unitCost,catalogSnapshot:snapshotCatalogItem(item,businessId)});
const command=(o:Order,opId:string,action:OrderAction)=>({businessId,orderId:o.id,opId,expectedRevision:o.revision,action});
const agree=(order:Order,amount:number|null,dueDate:string|null=null)=>({type:'confirm',prepayment:{kind:'agreed',amount,dueDate,quoteKey:advance.prepaymentQuoteKey(quote(order)!)}} as const);
const quote=(order:Order)=>advance.quotePrepayment(order);
const a=createCatalogItem({...itemInput,prepaymentRule:fixed});
const b=createCatalogItem({...itemInput,id:'b',prepaymentRule:percent});
const order=(rule?:advance.PrepaymentRule,unknown=false)=>{
 const c=createClient({...cInput,...(rule?{prepaymentRule:rule}:{})});
 return createOrder({businessId,id:'order',clientId:c.id,clientSnapshot:snapshotClient(c,businessId),lines:[line(a),line(b,500,unknown?null:1000)]});
};
test('client overrides item terms, exact per-line rounded amounts and total cap; unknown never passes for exact money',()=>{
 assert.equal(orderSummary(order()).total,2000);
 assert.equal(quote(order())?.amount,919); // 501*1.5 = 752; 500*33.33% = 167
 assert.equal(quote(order(fixed))?.amount,501);
 assert.equal(quote(order(percent))?.amount,667);
 assert.equal(quote(order(none))?.amount,0);
 assert.equal(quote(order(undefined,true))?.amount,null);
 assert.equal(quote(order(fixed,true))?.amount,null);
 assert.equal(quote(order(none,true))?.amount,0);
 assert.equal(quote(order({kind:'fixed',amount:Number.MAX_SAFE_INTEGER}))?.amount,2000);
 const huge=createCatalogItem({...itemInput,prepaymentRule:{kind:'fixed',amount:Number.MAX_SAFE_INTEGER}});
 assert.equal(quote(createOrder({businessId,id:'huge',lines:[line(huge,2000,1)]}))?.amount,2);
 const empty=createOrder({businessId,id:'legacy',lines:[{...line(a),catalogSnapshot:null}]});
 assert.equal(quote(empty),null);
 assert.equal(orderActionFingerprint({type:'confirm'}),'["confirm"]');
});
test('confirmation attests the displayed amount and valid optional date, freezes derived historical sources and does not receive money',async()=>{
 const draft=order();
 assert.throws(()=>applyOrderCommand(draft,command(draft,'missing',{type:'confirm'})),/предоплат/i);
 assert.throws(()=>applyOrderCommand(draft,command(draft,'forged',agree(draft,918))),/предоплат/i);
 const other=order({kind:'fixed',amount:919}); // same exact sum, different source
 assert.throws(()=>applyOrderCommand(draft,command(draft,'stale-source',agree(other,919))),/предоплат/i);
 assert.throws(()=>applyOrderCommand(draft,command(draft,'date',agree(draft,919,'2030-02-30'))),/дат|срок/i);
 const op=command(draft,'confirm',agree(draft,919,'2030-01-02'));
 const newer=applyOrderCommand(draft,command(draft,'rename',{type:'set_details',title:'QA Изменён',dueDate:null,notes:'',clientId:draft.clientId}));
 assert.throws(()=>applyOrderCommand(newer,op),/версия/i);
 const confirmed=applyOrderCommand(draft,op);
 assert.equal(confirmed.prepayment?.amount,919);assert.equal(confirmed.prepayment?.dueDate,'2030-01-02');assert.equal(confirmed.prepayment?.sources.length,2);
 assert.deepEqual(confirmed.prepayment?.sources.map(s=>[s.id,s.revision,s.rule]),[[a.id,0,fixed],[b.id,0,percent]]);
 assert.deepEqual(confirmed.payments,[]);assert.equal(orderSummary(confirmed).remainingDue,2000);
 const doc=buildOrderDocument(confirmed,{businessId,businessName:'QA',demo:false},'invoice');
 assert.match(doc.text,/Согласованная предоплата: 9,19 ₽ · Срок: 2030-01-02/);
 assert.match(doc.text,/Фактически записано получено: 0,00 ₽/);assert.equal(doc.payable,2000);
 const sheet=(await openDirectoryXlsx(exportOrderDocumentXlsx(doc))).readSheet('Итоги'),csv=parseDirectoryTable(new TextEncoder().encode(exportOrderDocumentCsv(doc)),';');
 assert.deepEqual(sheet.rows.find(row=>row[0]==='Согласованная предоплата, ₽'),['Согласованная предоплата, ₽','9.19','· Срок: 2030-01-02']);
 assert.deepEqual(csv.find(row=>row[0]==='Согласованная предоплата, ₽'),['Согласованная предоплата, ₽','9,19','· Срок: 2030-01-02']);
 assert.deepEqual(sheet.rows.find(row=>row[0]==='Фактически записано получено, ₽'),['Фактически записано получено, ₽','0','(записей нет)']);
 const changed=applyOrderCommand(confirmed,command(confirmed,'price',{type:'set_price',lineId:a.id,unitPrice:2000}));
 assert.deepEqual(changed.prepayment,confirmed.prepayment);assert.equal(applyOrderCommand(changed,op),changed);
 assert.throws(()=>applyOrderCommand(changed,{...op,action:agree(draft,919,'2030-01-03')}),/идентификатор/i);
 const unknown=order(undefined,true);
 const unknownConfirmed=applyOrderCommand(unknown,command(unknown,'unknown',agree(unknown,null)));assert.equal(unknownConfirmed.prepayment?.amount,null);
 const unknownDoc=buildOrderDocument(unknownConfirmed,{businessId,businessName:'QA',demo:false},'invoice');
 const unknownSheet=(await openDirectoryXlsx(exportOrderDocumentXlsx(unknownDoc))).readSheet('Итоги');
 assert.equal(unknownSheet.rows.find(row=>row[0]==='Согласованная предоплата, ₽')?.[1],'Сумма уточняется');
});
test('actual store confirmation/replay, old snapshot versions, ordinary quick-sale marker rejected, completed sale and backup preserve real finance',async()=>{
 const s=await openLocalStore(new IDBFactory(),'prepayment-orders');try{
  await s.updateState(w=>createWorkspace(w,businessId,'QA','universal'));
  const client=await s.createLocalClient(cInput,'c'),item=await s.createLocalCatalogItem({...itemInput,prepaymentRule:fixed},'i');
  const draft=await s.createLocalOrder({businessId,id:'draft',clientId:client.id,clientSnapshot:snapshotClient(client,businessId),lines:[line(item)]},'draft');
  const newClient=await s.updateLocalClient({...cInput,prepaymentRule:none},0,'c-new');
  const latest=await s.updateLocalCatalogItem({...itemInput,prepaymentRule:percent},0,'i-new');
  const before=await s.exportBackup(3);
  for(const [id,action] of [['missing',{type:'confirm'}],['wrong',agree(draft,751)],['sale',{type:'confirm',prepayment:{kind:'quick_sale'}}]] as const){
   await assert.rejects(s.applyLocalOrder(command(draft,id,action)),/предоплат|продаж/i);assert.deepEqual(await s.exportBackup(3),before);
  }
  const op=command(draft,'confirm',agree(draft,752,'2030-01-02')),confirmed=await s.applyLocalOrder(op);
  assert.equal(confirmed.prepayment?.amount,752);assert.equal(confirmed.prepayment?.sources[0].revision,0);assert.deepEqual(confirmed.payments,[]);
  const edited=await s.applyLocalOrder(command(confirmed,'edit',{type:'set_details',title:'QA Изменён',dueDate:null,notes:'',clientId:client.id,clientSnapshot:snapshotClient(newClient,businessId)}));
  assert.deepEqual(edited.prepayment,confirmed.prepayment);assert.deepEqual(await s.applyLocalOrder(op),edited);
  const quickInput={businessId,id:'fast',lines:[line(latest,1000)]};const completed=await s.completeLocalQuickSale(quickInput,'fast',250);
  assert.equal(completed.status,'completed');assert.equal('prepayment'in completed,false);assert.equal(orderSummary(completed).netReceived,250);assert.deepEqual(await s.completeLocalQuickSale(quickInput,'fast',250),completed);
  const archive=await s.exportBackup(7);assert.deepEqual(validateBackup(archive),archive);
  const fakeSale=structuredClone(archive) as any,fast=fakeSale.orders.find((o:any)=>o.orderId==='fast');
  const removed=fast.events.splice(1);const removedIds=new Set(removed.map((e:any)=>e.opId));
  fast.operationKeys=fast.operationKeys.filter((key:string)=>!removedIds.has(key.slice(4)));
  fakeSale.orderOperations=fakeSale.orderOperations.filter((r:any)=>!removedIds.has(r.opId));
  assert.throws(()=>validateBackup(fakeSale),/истори|поврежд/i);
  const restored=await openLocalStore(new IDBFactory(),'restore');try{await restored.restoreBackup(archive,await restored.previewBackup(archive));assert.deepEqual(await restored.readLocalOrder('draft'),edited);assert.deepEqual(await restored.readLocalOrder('fast'),completed);}finally{restored.close();}
  const forged=structuredClone(archive) as any;const record=forged.orders.find((o:any)=>o.orderId==='draft'),event=record.events[0];event.action.prepayment.amount=751;
  const receipt=forged.orderOperations.find((o:any)=>o.opId==='confirm');
  // Even an attacker who reconstructs the receipt cannot change the approved sum.
  receipt.fingerprint=storedOrderFingerprint(event);
  assert.throws(()=>validateBackup(forged),/предоплат|истори|поврежд/i);
  await assert.rejects(s.previewBackup(forged));assert.deepEqual(await s.exportBackup(7),archive);
  for(const policy of [undefined,{kind:'quick_sale'}]){
   const bad=structuredClone(archive) as any,first=bad.orders.find((o:any)=>o.orderId==='draft').events[0];
   if(policy===undefined)delete first.action.prepayment;else first.action.prepayment=policy;
   bad.orderOperations.find((o:any)=>o.opId==='confirm').fingerprint=storedOrderFingerprint(first);
   assert.throws(()=>validateBackup(bad),/предоплат|истори|поврежд/i);
  }
 }finally{s.close();}
});

const openRaw=(f:IDBFactory,name:string,version?:number)=>new Promise<IDBDatabase>((ok,no)=>{const r=version===undefined?f.open(name):f.open(name,version);r.onsuccess=()=>ok(r.result);r.onerror=()=>no(r.error);});
const snapshot=(db:IDBDatabase)=>new Promise<unknown[]>((ok,no)=>{const names=Array.from(db.objectStoreNames),tx=db.transaction(names),gets=names.map(n=>tx.objectStore(n).getAll());tx.oncomplete=()=>ok(gets.map(g=>g.result));tx.onabort=()=>no(tx.error);});
test('V10 prior order/stock/archive data upgrades byte-identical to V15, obsolete writer blocked, separate V10 rollback copy is unchanged',async()=>{
 const source=await openLocalStore(new IDBFactory(),'old-fixture');
 await source.updateState(w=>createWorkspace(w,businessId,'QA','universal'));
 const item=await source.createLocalCatalogItem({...itemInput,kind:'product',unit:'piece'},'item');
 await source.applyLocalStock({businessId,catalogId:item.id,unit:'piece',opId:'stock',expectedRevision:0,action:{type:'opening',quantityMilli:10000}});
 const sale=await source.completeLocalQuickSale({businessId,id:'sale',lines:[line(item,1000)]},'sale',1000);
 await source.applyLocalOrder(command(sale,'archive',{type:'set_archived',archived:true}));
 const old=legacyExecutionFixture(await source.exportBackup(7),3);source.close();
 function rawV10(factory:IDBFactory,name:string){
  return new Promise<IDBDatabase>((ok,no)=>{const r=factory.open(name,10);r.onupgradeneeded=()=>{
   const db=r.result,tx=r.transaction!,store=db.createObjectStore('workspace_state');store.put({revision:old.revision,state:old.state},'current');
   if(old.draft)store.put(old.draft,'setup_draft');
   for(const j of old.journal)store.put(j,'journal:'+String(j.revision).padStart(16,'0'));
   createOrderStores(db);createDirectoryStores(db);createStockStore(db);createCostingStore(db);
   for(const [name,rows] of [['orders',old.orders],['order_operations',old.orderOperations],['directory_records',old.directoryRecords],['directory_operations',old.directoryOperations],['stock_ledgers',old.stockLedgers]] as const)for(const row of rows)tx.objectStore(name).put(row);
  };r.onsuccess=()=>ok(r.result);r.onerror=()=>no(r.error);});
 }
 const f=new IDBFactory(),raw=await rawV10(f,'upgrade'),names=Array.from(raw.objectStoreNames),rows=await snapshot(raw);raw.close();
 const app=await openLocalStore(f,'upgrade');try{
  const upgraded=await openRaw(f,'upgrade');try{assert.equal(upgraded.version,26);const currentNames=Array.from(upgraded.objectStoreNames),currentRows=await snapshot(upgraded);assert.deepEqual(currentNames.filter(n=>n!=='saved_documents'&&n!=='cash_movements'&&n!=='purchase_plan_versions'&&n!=='bonus_movements'),names);assert.deepEqual(currentRows.filter((_,i)=>currentNames[i]!=='saved_documents'&&currentNames[i]!=='cash_movements'&&currentNames[i]!=='purchase_plan_versions'&&currentNames[i]!=='bonus_movements'),rows);assert.deepEqual(currentRows[currentNames.indexOf('saved_documents')],[]);assert.deepEqual(currentRows[currentNames.indexOf('cash_movements')],[]);assert.deepEqual(currentRows[currentNames.indexOf('purchase_plan_versions')],[]);assert.deepEqual(currentRows[currentNames.indexOf('bonus_movements')],[]);}finally{upgraded.close();}
  await assert.rejects(openRaw(f,'upgrade',10),/version/i);assert.equal(JSON.stringify(await app.exportBackup(3)),JSON.stringify(old));
  assert.equal((await app.readLocalOrder('sale'))?.archived,true);
  const rollback=await rawV10(new IDBFactory(),'rollback');try{assert.equal(rollback.version,10);assert.deepEqual(await snapshot(rollback),rows);}finally{rollback.close();}
 }finally{app.close();}
});
