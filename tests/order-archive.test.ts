import {legacyExecutionFixture} from './legacy-execution-fixture.ts';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {IDBFactory} from 'fake-indexeddb';
import {openLocalStore,validateBackup,type FullBackupV3,type LocalStore} from '../apps/web/src/local-store.ts';
import {createWorkspace} from '../packages/domain/src/workspace.ts';
import {createOrder,applyOrderCommand,orderSummary,orderActionFingerprint,type Order,type OrderAction} from '../packages/domain/src/orders.ts';
import {snapshotCatalogItem} from '../packages/domain/src/catalog.ts';
import {filterOrders,orderBoard,repeatOrderForm,orderDashboard} from '../apps/web/src/order-view.ts';
import {readFinanceReport} from '../apps/web/src/finance-view.ts';
import {approveMaterialPlan} from '../apps/web/src/material-order.ts';
import {createOrderStores,type RecordEnvelope,type Receipt} from '../apps/web/src/order-store.ts';
import {createDirectoryStores} from '../apps/web/src/directory-store.ts';
import {createStockStore} from '../apps/web/src/stock-store.ts';
import {createCostingStore} from '../apps/web/src/costing-store.ts';
const businessId='biz',db='archive-order';
const plain=(id:string)=>({businessId,id,title:id,lines:[{id:'a',label:'QA',unit:'piece' as const,quantityMilli:1000,unitPrice:1000,unitCost:500}]});
const command=(o:Order,opId:string,action:OrderAction)=>({businessId,orderId:o.id,opId,expectedRevision:o.revision,action});
const change=(o:Order,id:string,action:OrderAction)=>applyOrderCommand(o,command(o,id,action));
const archived=(o:Order,id:string,value=true)=>command(o,id,{type:'set_archived',archived:value});
const orderData=(o:Order)=>{const {revision,operations,archived,...rest}=o;return rest;};

test('archiving a settled closed order is an explicit reversible history event; all factual quantities and money unchanged',()=>{
 const draft=createOrder(plain('a'));assert.equal('archived'in draft,false);
 const open=change(draft,'confirm',{type:'confirm'});assert.throws(()=>applyOrderCommand(draft,archived(draft,'draft-archive')),/заверш|закры|архив/i);assert.throws(()=>applyOrderCommand(open,archived(open,'open-archive')),/заверш|закры|архив/i);
 const fulfilled=change(open,'issue',{type:'fulfill_line',lineId:'a',quantityMilli:1000});
 const paid=change(fulfilled,'pay',{type:'receive',amount:1000}),action=archived(paid,'archive');
 const hidden=applyOrderCommand(paid,action);assert.equal(hidden.archived,true);assert.equal(hidden.revision,paid.revision+1);assert.deepEqual(orderData(hidden),orderData(paid));assert.deepEqual(orderSummary(hidden),orderSummary(paid));
 assert.strictEqual(applyOrderCommand(hidden,action),hidden);assert.throws(()=>applyOrderCommand(hidden,archived(hidden,'another-archive')),/архив/i);assert.throws(()=>applyOrderCommand(hidden,archived(paid,'stale-return',false)),/верси/i);
 assert.throws(()=>applyOrderCommand(paid,command(paid,'bad',{type:'set_archived',archived:'true'} as unknown as OrderAction)),/архив|некоррект/i);
 const visible=applyOrderCommand(hidden,archived(hidden,'return',false));assert.equal('archived'in visible,false);assert.deepEqual(orderData(visible),orderData(paid));assert.equal(visible.operations.length,paid.operations.length+2);
 const otherDraft=createOrder(plain('other'));assert.deepEqual(filterOrders([otherDraft,hidden],'all',''),[otherDraft]);assert.deepEqual(filterOrders([otherDraft,hidden],'archive',''),[hidden]);
 assert.deepEqual(filterOrders([hidden],'completed',''),[]);assert.deepEqual(orderBoard([otherDraft,hidden],'archive','').flatMap(c=>c.orders),[hidden]);assert.deepEqual(orderDashboard([paid],'2027-01-01'),orderDashboard([hidden],'2027-01-01'));
});

async function fixture(factory=new IDBFactory(),name=db){
 const s=await openLocalStore(factory,name);await s.updateState(w=>createWorkspace(w,businessId,'QA','universal'));
 const sku=await s.createLocalCatalogItem({businessId,id:'sku',name:'QA товар',kind:'product',unit:'piece',active:true,unitCost:500,priceRule:{kind:'manual',unitPrice:1000}},'sku');
 await s.applyLocalStock({businessId,catalogId:'sku',unit:'piece',opId:'open',expectedRevision:0,action:{type:'opening',quantityMilli:5000}});
 const sale=await s.completeLocalQuickSale({businessId,id:'sale',lines:[{id:'a',label:sku.name,unit:'piece',quantityMilli:1000,unitPrice:1000,unitCost:500,catalogSnapshot:snapshotCatalogItem(sku,businessId)}]},'sale',1000);
 const draft=await s.createLocalOrder(plain('draft'),'draft');return {s,sku,sale,draft,factory};
}
test('real archive/return preserves stock, finance, history, repeat order and all old receipts; backup restore and exact replay',async()=>{
 const {s,sale,draft,factory}=await fixture(),peer=await openLocalStore(factory,db);
 try{
  const before=await s.exportBackup(7),finance=await readFinanceReport(s,businessId),stock=await s.readLocalStock('sku'),req=archived(sale,'archive');
  await assert.rejects(s.applyLocalOrder(archived(draft,'wrong')),/заверш|закры|архив/i);assert.deepEqual(await s.exportBackup(7),before);
  const [a,b]=await Promise.all([s.applyLocalOrder(req),peer.applyLocalOrder(req)]);
  assert.deepEqual(a,b);assert.equal(a.archived,true);assert.deepEqual(orderData(a),orderData(sale));assert.deepEqual(await readFinanceReport(s,businessId),finance);assert.deepEqual(await s.readLocalStock('sku'),stock);
  const after=await s.exportBackup(7);assert.equal(after.orderOperations.length,before.orderOperations.length+1);assert.ok(before.orderOperations.every(row=>after.orderOperations.some(other=>JSON.stringify(row)===JSON.stringify(other))));assert.deepEqual(after.stockLedgers,before.stockLedgers);assert.deepEqual(after.directoryRecords,before.directoryRecords);assert.deepEqual(after.directoryOperations,before.directoryOperations);
  const stored=(after.orders as RecordEnvelope[]).find(o=>o.orderId===sale.id)!;assert.deepEqual(stored.events.at(-1),req);assert.deepEqual(validateBackup(after),after);
  const repeat=repeatOrderForm(a,businessId,await s.listLocalClients(),await s.listLocalCatalogItems());assert.equal(repeat.form.lines[0].price,'10,00');assert.notEqual(repeat.form.id,a.id);assert.equal('archived'in repeat.form,false);
  const restored=await openLocalStore(new IDBFactory(),db);try{
   await restored.restoreBackup(after,await restored.previewBackup(after));assert.deepEqual(await restored.readLocalOrder(a.id),a);assert.deepEqual(await restored.applyLocalOrder(req),a);assert.deepEqual(await restored.readLocalStock('sku'),stock);
   await restored.restoreBackup(before,await restored.previewBackup(before));assert.deepEqual(await restored.readLocalOrder(sale.id),sale);assert.deepEqual(await restored.readLocalStock('sku'),stock);
  }finally{restored.close();}
  const returned=await s.applyLocalOrder(archived(a,'return',false));assert.equal('archived'in returned,false);assert.deepEqual(orderData(returned),orderData(sale));assert.deepEqual(await readFinanceReport(s,businessId),finance);assert.deepEqual(await s.readLocalStock('sku'),stock);
  assert.deepEqual(await s.applyLocalOrder(req),returned);assert.deepEqual(await s.applyLocalOrder(archived(a,'return',false)),returned);
 }finally{s.close();peer.close();}
});

test('forged archive event for a draft fails full validation and restore before writes even with matching receipt',async()=>{
 const {s,draft}=await fixture();try{
  const before=await s.exportBackup(7),bad=structuredClone(before),row=(bad.orders as RecordEnvelope[]).find(o=>o.orderId===draft.id)!;
  const event=archived(draft,'forged');row.events=[...row.events,event];row.operationKeys=[...row.operationKeys,businessId+':'+event.opId];
  const receipt:Receipt={businessId,orderId:draft.id,opId:event.opId,kind:'command',fingerprint:orderActionFingerprint(event.action),revision:draft.revision+1};bad.orderOperations.push(receipt);
  assert.throws(()=>validateBackup(bad),/заверш|закры|архив/i);await assert.rejects(s.previewBackup(bad));await assert.rejects(s.restoreBackup(bad,before.revision));assert.deepEqual(await s.exportBackup(7),before);
 }finally{s.close();}
});

async function rawV8(factory:IDBFactory,name:string,old:FullBackupV3){
 return new Promise<IDBDatabase>((ok,no)=>{
  const r=factory.open(name,8);r.onupgradeneeded=()=>{
   const base=r.result,tx=r.transaction!,workspace=base.createObjectStore('workspace_state');workspace.put({revision:old.revision,state:old.state},'current');
   if(old.draft)workspace.put(old.draft,'setup_draft');
   for(const j of old.journal)workspace.put(j,'journal:'+String(j.revision).padStart(16,'0'));
   createOrderStores(base);createDirectoryStores(base);createStockStore(base);createCostingStore(base);
   for(const [name,rows] of [['orders',old.orders],['order_operations',old.orderOperations],['directory_records',old.directoryRecords],['directory_operations',old.directoryOperations],['stock_ledgers',old.stockLedgers]] as const)for(const row of rows)tx.objectStore(name).put(row);
  };r.onsuccess=()=>ok(r.result);r.onerror=()=>no(r.error);
 });
}
const rawAll=(f:IDBFactory,name:string,version?:number)=>new Promise<IDBDatabase>((ok,no)=>{const r=version===undefined?f.open(name):f.open(name,version);r.onsuccess=()=>ok(r.result);r.onerror=()=>no(r.error);});
const snapshot=(base:IDBDatabase)=>new Promise<unknown[]>((ok,no)=>{const names=Array.from(base.objectStoreNames),tx=base.transaction(names),gets=names.map(name=>tx.objectStore(name).getAll());tx.oncomplete=()=>ok(gets.map(g=>g.result));tx.onabort=()=>no(tx.error);});
test('existing V8 blocks incompatible writer; V15 opens byte-equivalent old rows with empty document/cash stores',async()=>{
 const {s,sale}=await fixture(),before=legacyExecutionFixture(await s.exportBackup(7),3);s.close();
 const target=new IDBFactory(),old=await rawV8(target,'upgrade',before),names=Array.from(old.objectStoreNames),rows=await snapshot(old);
 try{await assert.rejects(openLocalStore(target,'upgrade'),/заблокировано/i);}finally{old.close();}
 await new Promise(resolve=>setTimeout(resolve,0));
 const accepted=await openLocalStore(target,'upgrade');
 try{
  const raw=await rawAll(target,'upgrade');try{assert.equal(raw.version,26);const currentNames=Array.from(raw.objectStoreNames),currentRows=await snapshot(raw);assert.deepEqual(currentNames.filter(n=>n!=='saved_documents'&&n!=='cash_movements'&&n!=='purchase_plan_versions'&&n!=='bonus_movements'),names);assert.deepEqual(currentRows.filter((_,i)=>currentNames[i]!=='saved_documents'&&currentNames[i]!=='cash_movements'&&currentNames[i]!=='purchase_plan_versions'&&currentNames[i]!=='bonus_movements'),rows);assert.deepEqual(currentRows[currentNames.indexOf('saved_documents')],[]);assert.deepEqual(currentRows[currentNames.indexOf('cash_movements')],[]);assert.deepEqual(currentRows[currentNames.indexOf('purchase_plan_versions')],[]);assert.deepEqual(currentRows[currentNames.indexOf('bonus_movements')],[]);}finally{raw.close();}
  await assert.rejects(rawAll(target,'upgrade',8),/version/i);assert.deepEqual(await accepted.exportBackup(3),before);assert.deepEqual(await accepted.readLocalOrder(sale.id),sale);
  const archivedOrder=await accepted.applyLocalOrder(archived(sale,'archive'));assert.equal(archivedOrder.archived,true);
  const rollback=await rawV8(new IDBFactory(),'rollback',before);try{assert.equal(rollback.version,8);assert.deepEqual(await snapshot(rollback),rows);}finally{rollback.close();}
 }finally{accepted.close();}
});

test('archive with current unpaid debt or pending refund requires exact acknowledged amounts; finance and stock remain factual',async()=>{
 const {s,sku}=await fixture();try{
  const req={businessId,id:'unpaid',lines:[{id:'a',label:sku.name,unit:'piece' as const,quantityMilli:1000,unitPrice:1000,unitCost:500,catalogSnapshot:snapshotCatalogItem(sku,businessId)}]};
  const unpaid=await s.completeLocalQuickSale(req,'unpaid-create',400);
  const x={...req,id:'refund',lines:[{...req.lines[0],quantityMilli:2000}]};
  let refund=await s.createLocalOrder(x,'refund-create');
  for(const [id,action] of [['refund-confirm',{type:'confirm'}],['refund-pay',{type:'receive',amount:2000}],['refund-issue',{type:'fulfill_line',lineId:'a',quantityMilli:1000}],['refund-cancel',{type:'cancel_all'}]] as [string,OrderAction][])refund=await s.applyLocalOrder(command(refund,id,action));
  assert.equal(orderSummary(unpaid).remainingDue,600);assert.equal(orderSummary(refund).refundDue,1000);
  const before=await s.exportBackup(7),finance=await readFinanceReport(s,businessId);
  const ack=(order:Order,id:string,remainingDue:number|null,refundDue:number|null)=>command(order,id,{type:'set_archived',archived:true,acknowledgedObligations:{remainingDue,refundDue}});
  for(const bad of [archived(unpaid,'missing'),ack(unpaid,'wrong',1000,0),archived(refund,'no-refund-proof'),ack(refund,'wrong-refund',0,500)]){await assert.rejects(s.applyLocalOrder(bad),/подтверж|сумм|долг|возврат/i);assert.deepEqual(await s.exportBackup(7),before);}
  const a=await s.applyLocalOrder(ack(unpaid,'archive-unpaid',600,0)),b=await s.applyLocalOrder(ack(refund,'archive-refund',0,1000));
  assert.equal(a.archived,true);assert.equal(b.archived,true);assert.deepEqual(await readFinanceReport(s,businessId),finance);
  const hidden=await s.exportBackup(7);assert.deepEqual(hidden.stockLedgers,before.stockLedgers);assert.deepEqual(validateBackup(hidden),hidden);
  const tampered=structuredClone(hidden),row=(tampered.orders as RecordEnvelope[]).find(o=>o.orderId===a.id)!,event={...row.events.at(-1)!,action:{type:'set_archived' as const,archived:true,acknowledgedObligations:{remainingDue:500,refundDue:0}}};
  row.events=[...row.events.slice(0,-1),event];(tampered.orderOperations as Receipt[]).find(r=>r.opId===event.opId)!.fingerprint=orderActionFingerprint(event.action);
  assert.throws(()=>validateBackup(tampered),/подтверж|сумм|долг|возврат/i);await assert.rejects(s.previewBackup(tampered));assert.deepEqual(await s.exportBackup(7),hidden);
  assert.deepEqual(orderData(a),orderData(unpaid));assert.deepEqual(orderData(b),orderData(refund));
  const settled=await s.applyLocalOrder(command(a,'late-pay',{type:'receive',amount:600})),returned=await s.applyLocalOrder(command(b,'refund-money',{type:'refund',amount:1000}));
  assert.equal(settled.archived,true);assert.equal(returned.archived,true);assert.equal(orderSummary(settled).remainingDue,0);assert.equal(orderSummary(returned).refundDue,0);assert.deepEqual((await s.exportBackup(7)).stockLedgers,before.stockLedgers);
  const financeNow=await readFinanceReport(s,businessId);await s.applyLocalOrder(archived(settled,'unarchive-one',false));await s.applyLocalOrder(archived(returned,'unarchive-two',false));assert.deepEqual(await readFinanceReport(s,businessId),financeNow);
  const newer=await s.readLocalOrder(a.id);await assert.rejects(s.applyLocalOrder(ack(newer!,'stale-proof',600,0)),/подтверж|сумм|долг|возврат/i);
 }finally{s.close();}
});

test('unknown closed price requires explicit null obligations; archived recipe keeps every V4 costing and material stock record',async()=>{
 const {s,sku}=await fixture();try{
  let unknown=await s.createLocalOrder({...plain('unknown'),lines:[{...plain('unknown').lines[0],unitPrice:null}]},'unknown-create');
  unknown=await s.applyLocalOrder(command(unknown,'unknown-confirm',{type:'confirm'}));unknown=await s.applyLocalOrder(command(unknown,'unknown-issue',{type:'fulfill_line',lineId:'a',quantityMilli:1000}));
  await assert.rejects(s.applyLocalOrder(archived(unknown,'unknown-no-proof')),/подтверд/i);
  const hiddenUnknown=await s.applyLocalOrder(command(unknown,'unknown-archive',{type:'set_archived',archived:true,acknowledgedObligations:{remainingDue:null,refundDue:null}}));assert.equal(hiddenUnknown.archived,true);assert.equal(orderSummary(hiddenUnknown).remainingDue,null);
  await s.saveLocalCosting({businessId,id:'recipe',revision:0,name:'QA рецепт',kind:'recipe',output:{quantityMilli:1000,unit:'piece'},lines:[{id:'p',label:'component',category:'material',consumed:{quantityMilli:1000,unit:'piece'},rate:{kind:'catalog',item:sku}}],overhead:{kind:'fixed',amount:0},priceRule:{kind:'manual',unitPrice:2000}},null,'recipe-save');
  const recipe=await s.applyLocalCostingToCatalog({businessId,generation:0,costingId:'recipe',costingRevision:0,catalogId:'recipe-card',expectedRevision:null,newName:'QA рецепт',opId:'recipe-apply'});
  let order=await s.createLocalOrder({businessId,id:'recipe-order',lines:[{id:'a',label:recipe.name,unit:'piece',quantityMilli:1000,unitPrice:2000,unitCost:recipe.unitCost,catalogSnapshot:snapshotCatalogItem(recipe,businessId)}]},'recipe-order');
  const proposal=(await s.readLocalOrderStockSnapshot(order.id))!.materialProposal!,plan=approveMaterialPlan(proposal,new Map(proposal.groups.map(g=>[g.catalogId,g.suggestedMilli!])));
  order=await s.applyLocalOrder(command(order,'recipe-confirm',{type:'confirm',materialPlan:plan}));
  const rev=(await s.readLocalStock('sku'))!.events.length;
  order=await s.applyLocalOrder(command(order,'recipe-issue',{type:'fulfill_line',lineId:'a',quantityMilli:1000,material:{pins:[{catalogId:'sku',revision:rev}],actual:[{catalogId:'sku',quantityMilli:1000}]}}));
  order=await s.applyLocalOrder(command(order,'recipe-pay',{type:'receive',amount:2000}));
  const before=await s.exportBackup(7),sources=(await s.readLocalOrderStockSnapshot(order.id))!.costingSources;
  const hidden=await s.applyLocalOrder(archived(order,'recipe-archive'));assert.deepEqual(orderData(hidden),orderData(order));assert.deepEqual((await s.readLocalOrderStockSnapshot(order.id))!.costingSources,sources);
  const after=await s.exportBackup(7);assert.deepEqual(after.stockLedgers,before.stockLedgers);assert.deepEqual(after.costingVersions,before.costingVersions);assert.deepEqual(after.directoryOperations,before.directoryOperations);assert.deepEqual(validateBackup(after),after);
  const restored=await openLocalStore(new IDBFactory(),db);try{await restored.restoreBackup(after,await restored.previewBackup(after));assert.deepEqual(await restored.readLocalOrder(hidden.id),hidden);assert.deepEqual((await restored.readLocalOrderStockSnapshot(hidden.id))!.costingSources,sources);const returned=await restored.applyLocalOrder(archived(hidden,'recipe-return',false));assert.deepEqual(orderData(returned),orderData(order));assert.deepEqual((await restored.exportBackup(7)).stockLedgers,before.stockLedgers);}finally{restored.close();}
 }finally{s.close();}
});
