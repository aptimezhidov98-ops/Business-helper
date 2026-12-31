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

test('repeat order prepares new identities and current prices, never historical obligations or unavailable links',async()=>{
 const {repeatOrderForm,toOrderInput}=await import('../apps/web/src/order-view.ts');
 const {createCatalogItem,updateCatalogItem,snapshotCatalogItem}=await import('../packages/domain/src/catalog.ts');
 const {createClient,updateClient,snapshotClient}=await import('../packages/domain/src/clients.ts');
 const sku=(id:string)=>createCatalogItem({businessId:'biz',id,name:'Old '+id,kind:'product',unit:'piece',unitCost:100,priceRule:{kind:'manual',unitPrice:200}});
 const active=sku('active'),inactive=sku('inactive'),changed=sku('changed'),missing=sku('missing'),client=createClient({businessId:'biz',id:'customer',name:'Old client'});
 const line=(id:string,item:ReturnType<typeof sku>)=>({id,label:item.name,unit:item.unit,quantityMilli:2000,unitPrice:123,unitCost:45,catalogSnapshot:snapshotCatalogItem(item,'biz')});
 let old=createOrder({businessId:'biz',id:'old',clientId:client.id,clientSnapshot:snapshotClient(client,'biz'),title:'Old order',dueDate:'2027-01-03',notes:'Old delivery arrangement',createdAt:'2026-12-28T18:00:00.000Z',lines:[line('a',active),line('b',inactive),line('c',changed),line('d',missing),{id:'m',label:'Manual',unit:'piece',quantityMilli:1000,unitPrice:800,unitCost:300}]});
 const command=(opId:string,action:Parameters<typeof applyOrderCommand>[1]['action'])=>{old=applyOrderCommand(old,{businessId:'biz',orderId:old.id,opId,expectedRevision:old.revision,action});};
 command('confirm',{type:'confirm'});command('pay',{type:'receive',amount:100});command('issue',{type:'fulfill_line',lineId:'a',quantityMilli:1000});command('cancel',{type:'cancel_all'});
 const original=structuredClone(old),fresh=updateCatalogItem(active,0,{name:'Current',unitCost:321,priceRule:{kind:'manual',unitPrice:654}}),off=updateCatalogItem(inactive,0,{active:false}),kg=updateCatalogItem(changed,0,{unit:'kg'}),customer=updateClient(client,0,{name:'Current client'});
 const {form,lineIssues,clientIssue}=repeatOrderForm(old,'biz',[customer],[fresh,off,kg]);
 assert.notEqual(form.id,old.id);assert.notEqual(form.createdAt,old.createdAt);assert.equal(form.dueDate,'');assert.equal(form.notes,'');assert.equal(form.title,old.title);assert.equal(form.clientSnapshot?.name,'Current client');assert.equal(form.clientSnapshot?.clientRevision,1);assert.equal(clientIssue,null);
 assert.equal(new Set(form.lines.map(l=>l.id)).size,5);assert.ok(form.lines.every(l=>!old.lines.some(x=>x.id===l.id)));
 assert.deepEqual([form.lines[0].label,form.lines[0].quantity,form.lines[0].price,form.lines[0].cost,form.lines[0].catalogSnapshot?.catalogVersion],['Current','2','6,54','3,21',1]);
 assert.deepEqual(form.lines.slice(1).map(l=>[l.quantity,l.unit,l.price,l.cost,l.catalogSnapshot,lineIssues[l.id]]),[['2','piece','','',null,'inactive'],['2','piece','','',null,'unit_changed'],['2','piece','','',null,'missing'],['1','piece','','',null,'manual']]);
 const draft=createOrder(toOrderInput(form,'biz'));assert.equal(draft.status,'draft');assert.equal(draft.revision,0);assert.deepEqual(draft.payments,[]);assert.ok(draft.lines.every(l=>l.fulfilledMilli===0&&l.cancelledMilli===0));assert.deepEqual(old,original);
 const unknown=updateCatalogItem(fresh,1,{unitCost:null,priceRule:{kind:'manual',unitPrice:null}}),unknownPrice=repeatOrderForm(old,'biz',[customer],[unknown]);
 assert.deepEqual([unknownPrice.form.lines[0].price,unknownPrice.form.lines[0].cost,unknownPrice.form.lines[0].catalogSnapshot?.catalogVersion,unknownPrice.lineIssues[unknownPrice.form.lines[0].id]],['','',2,undefined]);
 const missingClient=repeatOrderForm(old,'biz',[],[fresh]);assert.equal(missingClient.form.clientId,null);assert.equal(missingClient.clientIssue,'missing');assert.throws(()=>repeatOrderForm(old,'other',[],[]));
});

test('recent catalog suggestions are at most five unique current active exact links from dated saved orders',async()=>{
 const {recentCatalogItems}=await import('../apps/web/src/order-view.ts');
 const {createCatalogItem,updateCatalogItem,snapshotCatalogItem}=await import('../packages/domain/src/catalog.ts');
 const item=(id:string)=>createCatalogItem({businessId:'biz',id,name:'Old '+id,kind:'product',unit:'piece',unitCost:100,priceRule:{kind:'manual',unitPrice:200}});
 const [a,b,c,d,e,f,off,missing,legacy,stale]=['a','b','c','d','e','f','off','missing','legacy','stale'].map(item);
 const newer=updateCatalogItem(a,0,{name:'Current A',unit:'kg',unitCost:null,priceRule:{kind:'manual',unitPrice:654}}),older=stale;
 const row=(id:string,source?:ReturnType<typeof item>)=>({id,label:source?.name??missing.name,unit:'piece' as const,quantityMilli:1000,unitPrice:123,unitCost:45,...(source?{catalogSnapshot:snapshotCatalogItem(source,'biz')}:{})});
 const order=(id:string,createdAt:string|null,lines:ReturnType<typeof row>[])=>createOrder({businessId:'biz',id,createdAt,lines});
 const dated=order('A','2026-12-30T00:00:00.000Z',[row('one',a),row('two',a),row('off',off),row('missing',missing),row('manual'),row('stale',updateCatalogItem(stale,0,{name:'Later'})),row('b',b)]);
 const sameDate=order('a','2026-12-30T00:00:00.000Z',[row('c',c),row('a',a)]);
 const previous=order('old','2026-12-29T00:00:00.000Z',[row('d',d),row('e',e),row('f',f)]);
 const undated=order('undated',null,[row('legacy',legacy)]);
 const active=[f,legacy,older,e,d,c,b,newer,updateCatalogItem(off,0,{active:false})];
 const saved=[undated,previous,sameDate,dated],before=structuredClone(saved);
 const suggestions=recentCatalogItems(saved,active,'biz');
 assert.deepEqual(suggestions,[newer,b,c,d,e]);
 assert.deepEqual(recentCatalogItems(saved,active,'biz',['f','b','off','missing']),[f,b,newer,c,d]);
 assert.deepEqual(recentCatalogItems([],active,'biz',['f','b','off','missing']),[f,b]);
 assert.equal(suggestions[0].unit,'kg');assert.equal(suggestions[0].unitPrice,654);assert.equal(suggestions[0].unitCost,null);
 assert.deepEqual(recentCatalogItems([...saved].reverse(),[...active].reverse(),'biz'),suggestions);
 assert.deepEqual(recentCatalogItems([],active,'biz'),[]);
 assert.deepEqual(recentCatalogItems([undated],active,'biz'),[]);
 assert.deepEqual(recentCatalogItems([dated],[], 'biz'),[]);
 assert.deepEqual(recentCatalogItems(saved,active,'other'),[]);
 assert.deepEqual(saved,before);
});

test('recent catalog uses chronology for every valid ISO creation timestamp, including extended years',async()=>{
 const {recentCatalogItems}=await import('../apps/web/src/order-view.ts');
 const {createCatalogItem,snapshotCatalogItem}=await import('../packages/domain/src/catalog.ts');
 const item=(id:string)=>createCatalogItem({businessId:'biz',id,name:id,kind:'product',unit:'piece',unitCost:null,priceRule:{kind:'manual',unitPrice:200}});
 const [old,normal,future,futureTie]=['old','normal','future','futureTie'].map(item);
 const saved=(id:string,createdAt:string,source:ReturnType<typeof item>)=>createOrder({businessId:'biz',id,createdAt,lines:[{id:'one',label:source.name,unit:'piece',quantityMilli:1000,unitPrice:200,unitCost:null,catalogSnapshot:snapshotCatalogItem(source,'biz')}]});
 const orders=[saved('old','-000001-01-01T00:00:00.000Z',old),saved('normal','2026-12-30T00:00:00.000Z',normal),saved('a','+010000-01-01T00:00:00.000Z',futureTie),saved('A','+010000-01-01T00:00:00.000Z',future)];
 assert.deepEqual(recentCatalogItems(orders,[old,normal,future,futureTie],'biz'),[future,futureTie,normal,old]);
});
