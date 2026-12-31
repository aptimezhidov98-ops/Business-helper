import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createClient,updateClient,snapshotClient } from '../packages/domain/src/clients.ts';
import { createCatalogItem,updateCatalogItem,snapshotCatalogItem } from '../packages/domain/src/catalog.ts';
import { createOrder,applyOrderCommand,orderSummary } from '../packages/domain/src/orders.ts';
import { makeOrderForm,formFromOrder,toOrderInput,selectOrderClient,clearOrderClient,selectCatalogLine,detachCatalogLine,orderEditAction,captureOrderCreation,makeEditConflict,resolveOrderEdit } from '../apps/web/src/order-view.ts';

const biz='biz';
const client=createClient({businessId:biz,id:'client',name:'Анна'});
const product=createCatalogItem({businessId:biz,id:'catalog',name:'Торт',kind:'product',unit:'kg',unitCost:50000,priceRule:{kind:'manual',unitPrice:100000}});
const manual={id:'line',label:'Ручная позиция',unit:'piece' as const,quantity:'2',price:'900',cost:'450'};
const base=()=>({...makeOrderForm('order','attempt','2026-12-28T00:00:00.000Z'),title:'Заказ',lines:[{...manual}]});
function linkedForm(){const form=selectOrderClient(base(),client,biz);return {...form,lines:[selectCatalogLine(form.lines[0],product,biz)]};}

test('legacy order form roundtrip does not introduce source keys',()=>{
 const input=toOrderInput(base(),biz),saved=createOrder(input),form=formFromOrder(saved,'edit');
 assert.equal(Object.hasOwn(form,'clientSnapshot'),false);assert.equal(Object.hasOwn(form.lines[0],'catalogSnapshot'),false);
 assert.equal(Object.hasOwn(toOrderInput(form,biz),'clientSnapshot'),false);assert.equal(Object.hasOwn(toOrderInput(form,biz).lines[0],'catalogSnapshot'),false);
 assert.deepEqual(orderEditAction(form,biz,true),{type:'set_details',title:'Заказ',dueDate:null,notes:'',clientId:null});
});
test('explicit selection fills defaults once, negotiated amounts and normal roundtrip preserve detached source',()=>{
 const form=linkedForm();assert.equal(form.clientId,'client');assert.deepEqual(form.clientSnapshot,snapshotClient(client,biz));
 assert.equal(form.lines[0].id,'line');assert.equal(form.lines[0].quantity,'2');assert.equal(form.lines[0].label,'Торт');assert.equal(form.lines[0].unit,'kg');assert.equal(form.lines[0].price,'1000,00');assert.equal(form.lines[0].cost,'500,00');
 const edited={...form,lines:[{...form.lines[0],price:'850',cost:'420',quantity:'1,5'}]};
 const input=toOrderInput(edited,biz),saved=createOrder(input);
 assert.equal(input.lines[0].unitPrice,85000);assert.equal(input.lines[0].unitCost,42000);assert.equal(orderSummary(saved).total,127500);
 assert.deepEqual(saved.lines[0].catalogSnapshot,snapshotCatalogItem(product,biz));
 const newer=updateCatalogItem(product,0,{name:'Торт 2',priceRule:{kind:'manual',unitPrice:120000}});
 const refreshedClient=updateClient(client,0,{name:'Анна 2'});
 const reopened=formFromOrder(saved,'edit');assert.equal(reopened.clientSnapshot?.name,'Анна');assert.equal(reopened.lines[0].catalogSnapshot?.name,'Торт');assert.equal(reopened.lines[0].price,'850,00');
 assert.deepEqual(toOrderInput(reopened,biz).lines[0].catalogSnapshot,input.lines[0].catalogSnapshot);
 assert.notStrictEqual(reopened.lines[0].catalogSnapshot,saved.lines[0].catalogSnapshot);
 const selectedAgain=selectCatalogLine(reopened.lines[0],newer,biz);assert.equal(selectedAgain.price,'1200,00');assert.equal(selectedAgain.catalogSnapshot?.catalogVersion,1);assert.equal(reopened.lines[0].price,'850,00');
 assert.equal(selectOrderClient(reopened,refreshedClient,biz).clientSnapshot?.name,'Анна 2');
 assert.throws(()=>selectOrderClient(reopened,client,'other'));assert.throws(()=>selectCatalogLine(reopened.lines[0],product,'other'));assert.throws(()=>selectCatalogLine(reopened.lines[0],updateCatalogItem(product,0,{active:false}),biz));
});
test('detach is explicit null in actual edit action, keeps entered line amounts and enables freeform unit change',()=>{
 const form=linkedForm(),linkedLine={...form.lines[0],price:'777',cost:'333'};
 assert.throws(()=>toOrderInput({...form,lines:[{...linkedLine,unit:'piece'}]},biz));
 const detached=clearOrderClient({...form,lines:[detachCatalogLine(linkedLine)]});
 assert.equal(detached.clientId,null);assert.equal(detached.clientSnapshot,null);assert.equal(detached.lines[0].catalogSnapshot,null);assert.equal(detached.lines[0].price,'777');assert.equal(detached.lines[0].cost,'333');
 const changed={...detached,lines:[{...detached.lines[0],unit:'piece' as const}]};
 const action=orderEditAction(changed,biz,false);assert.equal(action.type,'replace_draft');if(action.type!=='replace_draft')throw new Error('Wrong action');
 assert.equal(action.clientSnapshot,null);assert.equal(action.lines[0].catalogSnapshot,null);
 const saved=createOrder(toOrderInput(form,biz));
 const after=applyOrderCommand(saved,{businessId:biz,orderId:saved.id,opId:'detach',expectedRevision:0,action});assert.equal(Object.hasOwn(after,'clientSnapshot'),false);assert.equal(Object.hasOwn(after.lines[0],'catalogSnapshot'),false);assert.equal(after.lines[0].unitPrice,77700);
 const details=orderEditAction(detached,biz,true);assert.equal(details.type,'set_details');if(details.type!=='set_details')throw new Error('Wrong action');assert.equal(details.clientSnapshot,null);
});
test('pending creation capture detaches exact selected inputs from later form edits',()=>{
 const form=linkedForm();const attempt=captureOrderCreation(form,biz);assert.equal(attempt.opId,'attempt');assert.equal(attempt.input.id,'order');
 form.lines[0].price='1';form.title='Изменено позже';assert.equal(attempt.input.lines[0].unitPrice,100000);assert.equal(attempt.input.title,'Заказ');
 assert.deepEqual(attempt.input.clientSnapshot,snapshotClient(client,biz));assert.deepEqual(attempt.input.lines[0].catalogSnapshot,snapshotCatalogItem(product,biz));
});
test('explicit conflict choice never silently inherits a newly linked client or catalog line',()=>{
 const original=createOrder(toOrderInput(base(),biz));const proposed={...formFromOrder(original,'old-attempt'),notes:'Мой комментарий'};
 const newlyLinked=linkedForm();const actual=applyOrderCommand(original,{businessId:biz,orderId:original.id,opId:'other',expectedRevision:0,action:orderEditAction(newlyLinked,biz,false)});
 const conflict=makeEditConflict(original,actual,proposed);
 assert.equal(conflict.current.clientSnapshot?.name,'Анна');assert.equal(conflict.current.lines[0].catalogSnapshot?.name,'Торт');
 const current=resolveOrderEdit(conflict,'current','choose-current');assert.deepEqual(current.form.clientSnapshot,actual.clientSnapshot);assert.deepEqual(current.form.lines[0].catalogSnapshot,actual.lines[0].catalogSnapshot);
 const mine=resolveOrderEdit(conflict,'proposed','choose-mine');assert.equal(mine.form.clientSnapshot,null);assert.equal(mine.form.lines[0].catalogSnapshot,null);assert.equal(mine.form.notes,'Мой комментарий');
 const resolved=applyOrderCommand(actual,{businessId:biz,orderId:actual.id,opId:mine.form.opId,expectedRevision:actual.revision,action:orderEditAction(mine.form,biz,false)});
 assert.equal(Object.hasOwn(resolved,'clientSnapshot'),false);assert.equal(Object.hasOwn(resolved.lines[0],'catalogSnapshot'),false);assert.equal(resolved.lines[0].unit,'piece');
 const confirmed=applyOrderCommand(actual,{businessId:biz,orderId:actual.id,opId:'confirm',expectedRevision:1,action:{type:'confirm'}});
 const restricted=resolveOrderEdit(makeEditConflict(original,confirmed,proposed),'proposed','restricted');assert.equal(restricted.detailsOnly,true);assert.deepEqual(restricted.form.lines[0].catalogSnapshot,confirmed.lines[0].catalogSnapshot);assert.equal(restricted.form.clientSnapshot,null);
});
test('legacy client ID cannot silently inherit another source when choosing proposed conflicted form',()=>{
 const original=createOrder({...toOrderInput(base(),biz),clientId:'legacy'});
 const proposed=formFromOrder(original,'old');
 const actual=applyOrderCommand(original,{businessId:biz,orderId:original.id,opId:'other',expectedRevision:0,action:orderEditAction(selectOrderClient(proposed,client,biz),biz,true)});
 const mine=resolveOrderEdit(makeEditConflict(original,actual,proposed),'proposed','new');
 assert.equal(mine.form.clientId,'legacy');assert.equal(mine.form.clientSnapshot,null);assert.throws(()=>toOrderInput(mine.form,biz));
 assert.equal(toOrderInput(clearOrderClient(mine.form),biz).clientId,null);
});
test('source recovery identifies only newly selected or changed catalog lines, not unchanged historical same-source lines',async()=>{
 const {affectedCatalogLineIds}=await import('../apps/web/src/order-view.ts');
 const original=createOrder(toOrderInput(linkedForm(),biz)),form=formFromOrder(original,'edit');
 const old=form.lines[0],newLine={...old,id:'second'};
 assert.deepEqual(affectedCatalogLineIds({...form,lines:[old,newLine]},original,product.id),['second']);
 const newer=updateCatalogItem(product,0,{priceRule:{kind:'manual',unitPrice:120000}});
 assert.deepEqual(affectedCatalogLineIds({...form,lines:[selectCatalogLine(old,newer,biz),newLine]},original,product.id),[old.id,'second']);
 assert.deepEqual(affectedCatalogLineIds({...form,lines:[detachCatalogLine(old)]},original,product.id),[]);
 assert.deepEqual(affectedCatalogLineIds(form,null,product.id),[old.id]);
});
