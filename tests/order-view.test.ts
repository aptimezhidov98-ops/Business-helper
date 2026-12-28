import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createOrder,applyOrderCommand } from '../packages/domain/src/orders.ts';
import { createOrderPreview, makeOrderForm, toOrderInput, filterOrders, orderDashboard, ORDER_STATUSES, orderBoard, type OrderForm } from '../apps/web/src/order-view.ts';

const row={id:'line1',label:'Торт',unit:'piece' as const,quantity:'1',price:'3000',cost:'1200'};
test('manual draft preview keeps empty price unknown, valid entered total exact',()=>{
 const form:OrderForm={...makeOrderForm('order','operation','2026-12-28T18:00:00.000Z'),title:'Торт',dueDate:'2027-01-03',lines:[row]};
 assert.equal(createOrderPreview(form,'biz')?.total,300000);
 assert.equal(createOrderPreview({...form,lines:[{...row,price:''}]},'biz')?.total,null);
 assert.equal(createOrderPreview({...form,lines:[{...row,price:'bad'}]},'biz'),null);
 assert.equal(toOrderInput(form,'biz').createdAt,'2026-12-28T18:00:00.000Z');
});
test('list and board preserve identical IDs and actual dashboard never treats unknown amount as zero',()=>{
 const make=(id:string,title:string,unitPrice:number|null,dueDate:string)=>createOrder({businessId:'biz',id,title,dueDate,lines:[{id:'one',label:title,unit:'piece',quantityMilli:1000,unitPrice,unitCost:null}]});
 const d=make('a','Тест A',100000,'2027-01-05');
 let c=make('b','Тест B',null,'2027-01-04');
 c=applyOrderCommand(c,{businessId:'biz',orderId:'b',opId:'c',expectedRevision:0,action:{type:'confirm'}});
 const entries=[d,c];
 assert.deepEqual(filterOrders(entries,'all','Тест').map(x=>x.id).sort(),orderBoard(entries,'all','Тест').flatMap(c=>c.orders.map(x=>x.id)).sort());
 assert.equal(ORDER_STATUSES.length,6);
 const info=orderDashboard(entries,'2027-01-04');
 assert.equal(info.openCount,1);assert.equal(info.draftCount,1);assert.equal(info.todayCount,1);assert.equal(info.finance.remainingDue,null);assert.equal(info.finance.unknownPriceOrders,1);
});
test('a payment form retains its original order revision and cannot silently rebase after another window records money',async()=>{
 const {captureOrderIntent,commandFromIntent}=await import('../apps/web/src/order-view.ts');
 const draft=createOrder({businessId:'biz',id:'order',lines:[{id:'one',label:'Тест',unit:'piece',quantityMilli:1000,unitPrice:100000,unitCost:null}]});
 const order=applyOrderCommand(draft,{businessId:'biz',orderId:'order',opId:'c',expectedRevision:0,action:{type:'confirm'}});
 const intent=captureOrderIntent(order,'attempt');
 const concurrent=applyOrderCommand(order,{businessId:'biz',orderId:'order',opId:'first',expectedRevision:1,action:{type:'receive',amount:50000}});
 assert.throws(()=>commandFromIntent(intent,concurrent,{type:'receive',amount:50000}),/измен/);
 const cmd=commandFromIntent(intent,order,{type:'receive',amount:50000});
 assert.equal(cmd.expectedRevision,1);assert.equal(cmd.opId,'attempt');
});
test('edit conflict retains the original, actual and proposed values until explicit resolution',async()=>{
 const {formFromOrder,makeEditConflict,resolveOrderEdit}=await import('../apps/web/src/order-view.ts');
 const draft=createOrder({businessId:'biz',id:'order',title:'Торт',lines:[{id:'one',label:'Тест',unit:'piece',quantityMilli:4000,unitPrice:10000,unitCost:null}]});
 const original=formFromOrder(draft,'original');
 const proposed={...original,notes:'Мой комментарий'};
 const actual=applyOrderCommand(draft,{businessId:'biz',orderId:'order',opId:'other',expectedRevision:0,action:{type:'replace_draft',title:'Торт',notes:'',dueDate:null,clientId:null,lines:[{...draft.lines[0],quantityMilli:6000}]}});
 const conflict=makeEditConflict(draft,actual,proposed);
 assert.equal(conflict.original.lines[0].quantity,'4');assert.equal(conflict.current.lines[0].quantity,'6');assert.equal(conflict.proposed.lines[0].quantity,'4');
 assert.equal(resolveOrderEdit(conflict,'current','new').form.lines[0].quantity,'6');
 assert.equal(resolveOrderEdit(conflict,'proposed','new').form.lines[0].quantity,'4');
 const confirmed=applyOrderCommand(actual,{businessId:'biz',orderId:'order',opId:'c',expectedRevision:1,action:{type:'confirm'}});
 const restricted=resolveOrderEdit(makeEditConflict(draft,confirmed,proposed),'proposed','new');
 assert.equal(restricted.detailsOnly,true);assert.equal(restricted.form.lines[0].quantity,'6');assert.equal(restricted.form.notes,'Мой комментарий');
});
