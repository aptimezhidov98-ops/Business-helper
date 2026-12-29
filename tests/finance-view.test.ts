import {test} from 'node:test';
import assert from 'node:assert/strict';
import {IDBFactory} from 'fake-indexeddb';
import {createOrder,applyOrderCommand,type Order,type OrderAction} from '../packages/domain/src/orders.ts';
import {createWorkspace} from '../packages/domain/src/workspace.ts';
import {snapshotCatalogItem} from '../packages/domain/src/catalog.ts';
import {openLocalStore} from '../apps/web/src/local-store.ts';
import {parseDirectoryTable} from '../apps/web/src/directory-csv.ts';
import {financeReport,readFinanceReport,exportFinanceCsv} from '../apps/web/src/finance-view.ts';
const order=(id:string,unitPrice:number|null=10000,unitCost:number|null=5000,qty=10000,businessId='biz',title=id)=>createOrder({businessId,id,title,notes:'PRIVATE NOTE',lines:[{id:'one',label:'QA',unit:'piece',quantityMilli:qty,unitPrice,unitCost}]});
const act=(o:Order,action:OrderAction)=>applyOrderCommand(o,{businessId:o.businessId,orderId:o.id,expectedRevision:o.revision,opId:`${o.id}-${o.revision}`,action});
const confirmed=(o:Order)=>act(o,{type:'confirm'});
const paid=(o:Order,amount:number)=>act(o,{type:'receive',amount});
const fulfilled=(o:Order,quantityMilli:number)=>act(o,{type:'fulfill_line',lineId:'one',quantityMilli});
test('finance separates received advance, debt and recognized fulfillment, excludes saved drafts from financial totals',()=>{
 const o=paid(confirmed(order('first',150000,70000,2000)),100000),r=financeReport('biz',[o,order('draft',999999,0)]);
 assert.equal(r.draftCount,1);assert.equal(r.rows.length,1);assert.deepEqual([r.received,r.refunded,r.netReceived,r.remainingDue.value,r.refundDue.value,r.revenue.value,r.cost.value,r.margin.value],[100000,0,100000,200000,0,0,0,0]);
 const after=financeReport('biz',[fulfilled(o,1000)]);assert.deepEqual([after.received,after.remainingDue.value,after.revenue.value,after.cost.value,after.margin.value],[100000,200000,150000,70000,80000]);
});
test('partial issuance and cancellation differ from cash; actual refund changes only financial cash and due',()=>{
 let o=paid(confirmed(order('partial')),50000);o=fulfilled(o,4000);o=act(o,{type:'cancel_all'});const r=financeReport('biz',[o]);
 assert.deepEqual([r.rows[0].summary.total,r.received,r.refunded,r.netReceived,r.remainingDue.value,r.refundDue.value,r.revenue.value,r.cost.value,r.margin.value],[40000,50000,0,50000,0,10000,40000,20000,20000]);
 const after=financeReport('biz',[act(o,{type:'refund',amount:10000})]);assert.deepEqual([after.received,after.refunded,after.netReceived,after.refundDue.value,after.revenue.value,after.cost.value,after.margin.value],[50000,10000,40000,0,40000,20000,20000]);
});
test('unknown amounts stay null, known zero and separate comparable signed margin subtotal are explicit',()=>{
 const unknownPrice=fulfilled(confirmed(order('unknown-price',null,10000)),1000),unknownCost=fulfilled(confirmed(order('unknown-cost',30000,null)),1000),loss=fulfilled(confirmed(order('loss',10000,15000)),1000),zero=fulfilled(confirmed(order('zero',0,0)),1000);
 const r=financeReport('biz',[unknownPrice,unknownCost,loss,zero]);
 assert.deepEqual(r.revenue,{value:null,known:40000,unknownOrders:1});assert.deepEqual(r.cost,{value:null,known:25000,unknownOrders:1});assert.deepEqual(r.margin,{value:null,known:-5000,unknownOrders:2});assert.equal(r.remainingDue.value,null);assert.equal(r.remainingDue.unknownOrders,1);assert.equal(r.refundDue.value,null);assert.equal(r.received,0);
 const complete=financeReport('biz',[zero,loss]);assert.deepEqual(complete.margin,{value:-5000,known:-5000,unknownOrders:0});assert.equal(complete.rows.find(x=>x.id==='zero')?.summary.recognizedProfit,0);
 assert.throws(()=>financeReport('biz',[loss,loss]),/повтор/i);assert.throws(()=>financeReport('biz',[order('foreign',0,0,1000,'other')]),/бизнес/i);
 const huge=fulfilled(confirmed(order('huge',Number.MAX_SAFE_INTEGER,0,1000)),1000),huge2=fulfilled(confirmed(order('huge2',1,0,1000)),1000);assert.throws(()=>financeReport('biz',[huge,huge2]),/предел/i);
});
test('CSV exports only scoped confirmed order rows, exact signed decimals, blanks and formula-safe literal title',()=>{
 const risky=fulfilled(confirmed(order('0007',10000,15001,1000,'biz','=2+2;"QA"')),1000),unknown=fulfilled(confirmed(order('unknown',null,0,1000)),1000);
 const csv=exportFinanceCsv(financeReport('biz',[risky,unknown,order('draft')]));assert.ok(csv.startsWith('\ufeff'));assert.ok(csv.includes(`"'0007";"'=2+2;""QA"""`));assert.ok(csv.includes(';-50,01\r\n'));const parsed=parseDirectoryTable(new TextEncoder().encode(csv),';');assert.deepEqual(parsed[2].slice(3),['','0,00','0,00','0,00','','','','0,00','']);assert.doesNotMatch(csv,/PRIVATE NOTE|draft|Телефон|Заметка/);
});
test('validated store projection uses old order price/cost, verifies even empty business and performs no writes',async()=>{
 const s=await openLocalStore(new IDBFactory(),'finance-view');try{
  await s.updateState(w=>createWorkspace(w,'biz','QA','universal'));assert.equal((await readFinanceReport(s,'biz')).rows.length,0);await assert.rejects(readFinanceReport(s,'foreign'),/бизнес/i);
  const item=await s.createLocalCatalogItem({businessId:'biz',id:'sku',name:'QA',kind:'product',unit:'piece',unitCost:7000,priceRule:{kind:'manual',unitPrice:10000}},'create-sku');
  let o=await s.createLocalOrder({businessId:'biz',id:'one',lines:[{id:'one',label:item.name,unit:'piece',quantityMilli:1000,unitPrice:10000,unitCost:7000,catalogSnapshot:snapshotCatalogItem(item,'biz')}]},'draft');
  o=await s.applyLocalOrder({businessId:'biz',orderId:o.id,expectedRevision:o.revision,opId:'confirm',action:{type:'confirm'}});await s.applyLocalOrder({businessId:'biz',orderId:o.id,expectedRevision:o.revision,opId:'fulfill',action:{type:'fulfill_line',lineId:'one',quantityMilli:1000}});
  await s.updateLocalCatalogItem({businessId:'biz',id:'sku',name:'QA',kind:'product',unit:'piece',active:true,unitCost:9000,priceRule:{kind:'manual',unitPrice:20000}},0,'change-sku');const before=await s.exportBackup(3);const r=await readFinanceReport(s,'biz');assert.deepEqual([r.revenue.value,r.cost.value,r.margin.value],[10000,7000,3000]);exportFinanceCsv(r);assert.deepEqual(await s.exportBackup(3),before);
 }finally{s.close();}
});
