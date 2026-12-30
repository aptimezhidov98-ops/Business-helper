import {test} from 'node:test';
import assert from 'node:assert/strict';
import {IDBFactory} from 'fake-indexeddb';
import {openLocalStore,validateBackup,type LocalStore} from '../apps/web/src/local-store.ts';
import {readFinanceReport} from '../apps/web/src/finance-view.ts';
import {approveMaterialPlan} from '../apps/web/src/material-order.ts';
import {createWorkspace} from '../packages/domain/src/workspace.ts';
import {snapshotCatalogItem,type CatalogItem,type CatalogInput} from '../packages/domain/src/catalog.ts';
import {orderSummary,type OrderInput,type OrderLineInput} from '../packages/domain/src/orders.ts';
import {stockSummaryV2} from '../packages/domain/src/stock.ts';
const businessId='biz',db='quick-sale';
const catalog=(id:string):Required<CatalogInput>=>({businessId,id,name:id,kind:'product',unit:'piece',active:true,unitCost:500,priceRule:{kind:'manual',unitPrice:1000}});
const line=(id:string,item:CatalogItem,quantityMilli=1000):OrderLineInput=>({id,label:item.name,unit:item.unit,quantityMilli,unitPrice:item.unitPrice,unitCost:item.unitCost,catalogSnapshot:snapshotCatalogItem(item,businessId)});
const input=(id:string,lines:readonly OrderLineInput[]):OrderInput=>({businessId,id,title:'QA '+id,lines});
const open=(factory:IDBFactory)=>openLocalStore(factory,db);
async function fixture(factory=new IDBFactory()){
 const s=await open(factory);await s.updateState(w=>createWorkspace(w,businessId,'QA','universal'));
 const sku=await s.createLocalCatalogItem(catalog('sku'),'create-sku'),other=await s.createLocalCatalogItem(catalog('other'),'create-other'),
 service=await s.createLocalCatalogItem({...catalog('service'),kind:'service',unit:'service'},'create-service');
 for(const item of [sku,other])await s.applyLocalStock({businessId,catalogId:item.id,unit:'piece',expectedRevision:0,opId:'open-'+item.id,action:{type:'opening',quantityMilli:5000}});
 const prior=await s.createLocalOrder(input('prior',[line('old',sku,2000)]),'prior-create');
 await s.applyLocalOrder({businessId,orderId:prior.id,opId:'prior-confirm',expectedRevision:0,action:{type:'confirm'}});
 return {s,sku,other,service,factory};
}
async function balance(s:LocalStore,id:string){const x=stockSummaryV2((await s.readLocalStock(id))!);return [x.physicalMilli,x.reservedMilli,x.availableMilli,x.shortMilli];}
async function rawOpen(factory:IDBFactory):Promise<IDBDatabase>{const request=factory.open(db);return new Promise((ok,no)=>{request.onsuccess=()=>ok(request.result);request.onerror=()=>no(request.error);});}

test('quick sale commits new anonymous order, completed quantities, exact cash, shared stock and original order history in one replayable operation',async()=>{
 const {s,sku,other,service,factory}=await fixture(),peer=await open(factory);
 try{
  const before=await s.exportBackup(3),prior=await s.readLocalOrder('prior');
  const sale=input('sale',[line('a',sku,1000),line('b',sku,2000),line('c',other),line('d',service)]);
  const [a,b]=await Promise.all([s.completeLocalQuickSale(sale,'sale-op',2300),peer.completeLocalQuickSale(sale,'sale-op',2300)]);
  assert.deepEqual(a,b);assert.equal(a.clientId,null);assert.equal(a.status,'completed');assert.equal(a.confirmed,true);assert.ok(a.lines.every(l=>l.fulfilledMilli===l.quantityMilli&&l.cancelledMilli===0));
  assert.equal(orderSummary(a).total,5000);assert.equal(orderSummary(a).received,2300);assert.equal(orderSummary(a).remainingDue,2700);assert.equal(orderSummary(a).recognizedRevenue,5000);assert.equal(orderSummary(a).recognizedCost,2500);
  assert.deepEqual(await balance(s,'sku'),[2000,2000,0,0]);assert.deepEqual(await balance(s,'other'),[4000,0,4000,0]);assert.deepEqual(await s.readLocalOrder('prior'),prior);
  const after=await s.exportBackup(3);assert.equal(after.orders.length,2);assert.equal(after.orderOperations.length,before.orderOperations.length+7);assert.deepEqual(after.directoryRecords,before.directoryRecords);assert.deepEqual(after.directoryOperations,before.directoryOperations);
  assert.deepEqual(after.stockLedgers.map(l=>[l.scope.catalogId,l.events.slice(-2).map(e=>e.action.type)]),[['other',['reserve','fulfill']],['sku',['fulfill','fulfill']]]);
  const report=await readFinanceReport(s,businessId);assert.equal(report.rows.length,2);assert.equal(report.revenue.value,5000);assert.equal(report.received,2300);
  for(const changed of [0,5000])await assert.rejects(s.completeLocalQuickSale(sale,'sale-op',changed),/операц|данн/i);
  await assert.rejects(s.completeLocalQuickSale({...sale,lines:[...sale.lines.slice(0,3),{...sale.lines[3],unitPrice:2000}]},'sale-op',2300),/операц|данн/i);
  assert.deepEqual(await s.exportBackup(3),after);assert.deepEqual(validateBackup(after),after);
  const restored=await open(new IDBFactory());try{await restored.restoreBackup(after,await restored.previewBackup(after));assert.deepEqual(await restored.readLocalOrder('sale'),a);assert.deepEqual(await restored.completeLocalQuickSale(sale,'sale-op',2300),a);assert.deepEqual(await restored.readLocalStock('sku'),await s.readLocalStock('sku'));}finally{restored.close();}
 }finally{s.close();peer.close();}
});

test('quick sale shortage, stale catalogue, unknown price, excessive payment, old operation collision and foreign scope leave all stores unchanged',async()=>{
 const {s,sku,other,service}=await fixture();
 try{
  const before=await s.exportBackup(3);
  const rejected=[
   [input('short',[line('a',other),line('b',sku,4000)]),'short',0,/резерв|остат|не хват|доступ/i],
   [input('unknown',[{...line('a',service),unitPrice:null}]),'unknown',0,/цен/i],
   [input('extra',[line('a',service)]),'extra',1001,/сумм|оплат|задолж/i],
   [{...input('foreign',[line('a',sku)]),businessId:'bad'},'foreign',0,/бизнес/i],
   [{...input('client',[line('a',service)]),clientId:'client'},'client',0,/клиент|аноним/i],
   [input('collision',[line('a',service)]),'prior-create',0,/операц|данн/i],
  ] as const;
  for(const [req,id,amount,error] of rejected){await assert.rejects(s.completeLocalQuickSale(req,id,amount),(e:unknown)=>e instanceof Error&&e.name==='QuickSaleRejectedError'&&error.test(e.message));assert.deepEqual(await s.exportBackup(3),before);}
  await s.updateLocalCatalogItem({...catalog('other'),priceRule:{kind:'manual',unitPrice:1200}},0,'change-price');
  const updated=await s.exportBackup(3);await assert.rejects(s.completeLocalQuickSale(input('stale',[line('a',other)]),'stale',1000),/измен|выбер/i);assert.deepEqual(await s.exportBackup(3),updated);
  const unpaid=await s.completeLocalQuickSale(input('unpaid',[line('a',service)]),'unpaid',0);assert.equal(unpaid.status,'completed');assert.deepEqual(unpaid.payments,[]);
  const paid=await s.completeLocalQuickSale(input('paid',[line('a',service)]),'paid',1000);assert.equal(orderSummary(paid).remainingDue,0);assert.equal(orderSummary(paid).received,1000);
  const report=await readFinanceReport(s,businessId);assert.equal(report.received,1000);assert.equal(report.revenue.value,2000);
  const later=await s.applyLocalOrder({businessId,orderId:unpaid.id,opId:'later-pay',expectedRevision:unpaid.revision,action:{type:'receive',amount:500}});
  assert.deepEqual(await s.completeLocalQuickSale(input('unpaid',[line('a',service)]),'unpaid',0),later);
  await assert.rejects(s.completeLocalQuickSale(input('unpaid',[line('a',service)]),'unpaid',500),/операц|данн/i);
 }finally{s.close();}
});

test('quick sale aborts every new order receipt and all ledger writes on actual second ledger transaction failure; stale restored handle fails',async()=>{
 const {s,sku,other,factory}=await fixture(),peer=await open(factory);
 try{
  const before=await s.exportBackup(3),sale=input('rollback',[line('a',sku),line('b',other)]);
  const raw=await rawOpen(factory),proto=Object.getPrototypeOf(raw.transaction('stock_ledgers').objectStore('stock_ledgers')) as IDBObjectStore,put=proto.put;
  let writes=0;proto.put=function(this:IDBObjectStore,...args:Parameters<IDBObjectStore['put']>){const result=put.apply(this,args);if(this.name==='stock_ledgers'&&++writes===2)this.transaction.abort();return result;};
  try{await assert.rejects(s.completeLocalQuickSale(sale,'rollback',2000),(e:unknown)=>e instanceof Error&&e.name!=='QuickSaleRejectedError');}finally{proto.put=put;raw.close();}
  assert.equal(writes,2);assert.deepEqual(await s.exportBackup(3),before);assert.equal(await s.readLocalOrder('rollback'),null);
  await s.restoreBackup(before,await s.previewBackup(before));await assert.rejects(peer.completeLocalQuickSale(sale,'rollback',2000),/восстановлен|обновите/i);
  const made=await s.completeLocalQuickSale(sale,'rollback',2000);assert.equal(made.status,'completed');assert.deepEqual(await balance(s,'sku'),[4000,2000,2000,0]);assert.deepEqual(await balance(s,'other'),[4000,0,4000,0]);
 }finally{s.close();peer.close();}
});

test('quick sale rejects saved recipe or kit without actual consumption confirmation, ordinary material order remains available',async()=>{
 const {s,sku}=await fixture();
 try{
  for(const kind of ['recipe','kit'] as const){
   await s.saveLocalCosting({businessId,id:kind,revision:0,name:kind,kind,output:{quantityMilli:1000,unit:'piece'},lines:[{id:'p',label:'component',category:'material',consumed:{quantityMilli:1000,unit:'piece'},rate:{kind:'catalog',item:sku}}],overhead:{kind:'fixed',amount:0},priceRule:{kind:'manual',unitPrice:2000}},null,'save-'+kind);
   const item=await s.applyLocalCostingToCatalog({businessId,generation:0,costingId:kind,costingRevision:0,catalogId:'card-'+kind,expectedRevision:null,newName:kind,opId:'apply-'+kind});
   const req=input('sale-'+kind,[line('a',item)]),before=await s.exportBackup(4);
   await assert.rejects(s.completeLocalQuickSale(req,'sale-'+kind,2000),/рецепт|набор|материал|обычн/i);assert.deepEqual(await s.exportBackup(4),before);
   const draft=await s.createLocalOrder(req,'ordinary-'+kind);assert.equal(draft.status,'draft');assert.ok((await s.readLocalOrderStockSnapshot(draft.id))?.materialProposal);
  }
  const ordinary=(await s.readLocalOrder('sale-recipe'))!,proposal=(await s.readLocalOrderStockSnapshot(ordinary.id))!.materialProposal!;
  const plan=approveMaterialPlan(proposal,new Map(proposal.groups.map(g=>[g.catalogId,g.suggestedMilli!])));
  const confirmed=await s.applyLocalOrder({businessId,orderId:ordinary.id,opId:'confirm-recipe',expectedRevision:ordinary.revision,action:{type:'confirm',materialPlan:plan}});
  const before=await s.exportBackup(4);assert.deepEqual(await balance(s,'sku'),[5000,3000,2000,0]);
  const sold=await s.completeLocalQuickSale(input('direct-mixed',[line('a',sku,2000)]),'direct-mixed',2000);
  assert.equal(sold.status,'completed');assert.deepEqual(await balance(s,'sku'),[3000,3000,0,0]);assert.deepEqual(await s.readLocalOrder(confirmed.id),confirmed);
  const mixed=await s.exportBackup(4);assert.deepEqual(mixed.costingVersions,before.costingVersions);assert.deepEqual(mixed.directoryOperations,before.directoryOperations);assert.deepEqual(validateBackup(mixed),mixed);
  const ledger=mixed.stockLedgers.find(l=>l.scope.catalogId==='sku')!;assert.deepEqual(ledger.events.map(e=>e.action.type),['opening','reserve','reserve_v2','reserve','fulfill']);
  assert.deepEqual(await s.completeLocalQuickSale(input('direct-mixed',[line('a',sku,2000)]),'direct-mixed',2000),sold);assert.deepEqual(await s.exportBackup(4),mixed);
 }finally{s.close();}
});
