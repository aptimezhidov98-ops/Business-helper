import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createClient,updateClient,snapshotClient } from '../packages/domain/src/clients.ts';
import { createCatalogItem,updateCatalogItem,snapshotCatalogItem } from '../packages/domain/src/catalog.ts';
import { createOrder,applyOrderCommand,normalizeOrderAction,orderActionFingerprint,normalizedLineInput,orderSummary,type Order,type OrderAction } from '../packages/domain/src/orders.ts';

const businessId='biz';
const client=createClient({businessId,id:'client',name:'Анна'});
const catalog=createCatalogItem({businessId,id:'catalog',name:'Торт',kind:'product',unit:'piece',unitCost:50000,priceRule:{kind:'manual',unitPrice:100000}});
const customer=snapshotClient(client,businessId),source=snapshotCatalogItem(catalog,businessId);
const line={id:'line',label:'Торт',unit:'piece' as const,quantityMilli:1000,unitPrice:90000,unitCost:45000};
const details={title:'Торт',dueDate:null,notes:'',clientId:client.id};
const linked=()=>createOrder({businessId,id:'order',...details,clientSnapshot:customer,lines:[{...line,catalogSnapshot:source}]});
function cmd(order:Order,opId:string,action:OrderAction){return applyOrderCommand(order,{businessId,orderId:order.id,opId,expectedRevision:order.revision,action});}

test('legacy omitted fields preserve exact unlinked shape and old action fingerprints',()=>{
 const o=createOrder({businessId,id:'legacy',clientId:'old-client',lines:[line]});
 assert.equal(Object.hasOwn(o,'clientSnapshot'),false);assert.equal(Object.hasOwn(o.lines[0],'catalogSnapshot'),false);
 assert.deepEqual(normalizedLineInput(o.lines[0]),line);
 const old={title:'Торт',dueDate:null,notes:'',clientId:null};
 assert.equal(orderActionFingerprint({type:'set_details',...old}),'["set_details","Торт",null,"",null]');
 assert.equal(orderActionFingerprint({type:'replace_draft',...old,lines:[line]}),'["replace_draft","Торт",null,"",null,[{"id":"line","label":"Торт","unit":"piece","quantityMilli":1000,"unitPrice":90000,"unitCost":45000}]]');
 assert.equal(Object.hasOwn(normalizeOrderAction({type:'set_details',...old}),'clientSnapshot'),false);
 assert.equal(Object.hasOwn(cmd(o,'details',{type:'set_details',...old}),'clientSnapshot'),false);
});
test('detached client and catalog source snapshots stay historical and separate from negotiated money',()=>{
 const o=linked();assert.deepEqual(o.clientSnapshot,{businessId,clientId:'client',clientRevision:0,name:'Анна'});
 assert.deepEqual(o.lines[0].catalogSnapshot,source);assert.deepEqual(normalizedLineInput(o.lines[0]),{...line,catalogSnapshot:source});
 assert.equal(orderSummary(o).total,90000);
 const changedClient=updateClient(client,0,{name:'Анна 2'}),changedCatalog=updateCatalogItem(catalog,0,{name:'Торт новый',unitCost:60000,priceRule:{kind:'manual',unitPrice:120000}});
 assert.equal(snapshotClient(changedClient,businessId).clientRevision,1);assert.equal(snapshotCatalogItem(changedCatalog,businessId).catalogVersion,1);
 assert.equal(o.clientSnapshot?.name,'Анна');assert.equal(o.lines[0].catalogSnapshot?.name,'Торт');assert.equal(o.lines[0].catalogSnapshot?.unitPrice,100000);assert.equal(o.lines[0].catalogSnapshot?.unitCost,50000);
 assert.equal(o.lines[0].unitPrice,90000);assert.equal(o.lines[0].unitCost,45000);
 assert.throws(()=>snapshotClient(client,'other'),/бизнес/i);
});
test('ordinary draft/details edits preserve omitted source; explicit detach and reselection are distinct',()=>{
 const o=linked();
 const edited=cmd(o,'quantity',{type:'replace_draft',...details,lines:[{...line,quantityMilli:2000,unitPrice:80000}]});
 assert.deepEqual(edited.clientSnapshot,customer);assert.deepEqual(edited.lines[0].catalogSnapshot,source);assert.equal(orderSummary(edited).total,160000);
 const editedDetails=cmd(edited,'details',{type:'set_details',...details,title:'Другой заголовок'});
 assert.deepEqual(editedDetails.clientSnapshot,customer);
 assert.throws(()=>cmd(editedDetails,'bad-client',{type:'set_details',...details,clientId:'other-client'}));
 assert.throws(()=>cmd(editedDetails,'bad-unit',{type:'replace_draft',...details,lines:[{...line,unit:'kg'}]}));
 const newClient=snapshotClient(updateClient(client,0,{name:'Анна новая'}),businessId);
 const newSource=snapshotCatalogItem(updateCatalogItem(catalog,0,{name:'Торт новый',priceRule:{kind:'manual',unitPrice:130000}}),businessId);
 const selected=cmd(editedDetails,'reselect',{type:'replace_draft',...details,clientSnapshot:newClient,lines:[{...line,label:newSource.name,unitPrice:85000,catalogSnapshot:newSource}]});
 assert.equal(selected.clientSnapshot?.clientRevision,1);assert.equal(selected.lines[0].catalogSnapshot?.catalogVersion,1);assert.equal(selected.lines[0].catalogSnapshot?.unitPrice,130000);assert.equal(orderSummary(selected).total,85000);
 assert.equal(editedDetails.lines[0].catalogSnapshot?.catalogVersion,0);
 const detached=cmd(selected,'detach',{type:'replace_draft',...details,clientId:null,clientSnapshot:null,lines:[{...line,unit:'kg',catalogSnapshot:null}]});
 assert.equal(detached.clientId,null);assert.equal(Object.hasOwn(detached,'clientSnapshot'),false);assert.equal(Object.hasOwn(detached.lines[0],'catalogSnapshot'),false);assert.equal(detached.lines[0].unit,'kg');
});
test('confirmation and later actual price keep source provenance and attach client without changing recorded money',()=>{
 let o=cmd(linked(),'confirm',{type:'confirm'});
 o=cmd(o,'pay',{type:'receive',amount:50000});
 const changed=cmd(o,'price',{type:'set_price',lineId:'line',unitPrice:80000});
 assert.equal(changed.lines[0].catalogSnapshot?.unitPrice,100000);assert.equal(orderSummary(changed).remainingDue,30000);assert.deepEqual(changed.payments,o.payments);
 let free=cmd(createOrder({businessId,id:'free',lines:[line]}),'confirm-free',{type:'confirm'});
 free=cmd(free,'pay-free',{type:'receive',amount:50000});
 const attached=cmd(free,'attach',{type:'set_details',...details,clientSnapshot:customer});
 assert.deepEqual(attached.clientSnapshot,customer);assert.deepEqual(attached.payments,free.payments);assert.equal(orderSummary(attached).received,50000);
});
test('snapshot fields, identity, version and units must be consistent; same pinned source cannot silently change facts',()=>{
 const o=linked();
 for(const invalid of [{...source,businessId:'other'},{...source,catalogVersion:-1},{...source,unitPrice:-1},{...source,unit:'kg' as const}])assert.throws(()=>createOrder({businessId,id:'bad',lines:[{...line,catalogSnapshot:invalid}]}));
 assert.throws(()=>createOrder({businessId,id:'bad',clientId:'other',clientSnapshot:customer,lines:[line]}));
 assert.throws(()=>createOrder({businessId,id:'bad',clientId:client.id,clientSnapshot:{...customer,clientRevision:1.5},lines:[line]}));
 assert.throws(()=>cmd(o,'mismatch',{type:'set_details',...details,clientSnapshot:{...customer,name:'Не тот снимок'}}));
 assert.throws(()=>cmd(o,'mismatch-line',{type:'replace_draft',...details,lines:[{...line,catalogSnapshot:{...source,unitPrice:1}}]}));
 assert.throws(()=>cmd(o,'bad-detach',{type:'set_details',...details,clientSnapshot:null}));
});
test('linked action fingerprints bind historical source fields and explicit detach markers without changing legacy omission',()=>{
 const old:OrderAction={type:'replace_draft',...details,lines:[line]};
 const chosen:OrderAction={type:'replace_draft',...details,clientSnapshot:customer,lines:[{...line,catalogSnapshot:source}]};
 assert.notEqual(orderActionFingerprint(chosen),orderActionFingerprint(old));
 assert.notEqual(orderActionFingerprint(chosen),orderActionFingerprint({...chosen,clientSnapshot:{...customer,clientRevision:1}}));
 assert.notEqual(orderActionFingerprint(chosen),orderActionFingerprint({...chosen,lines:[{...line,catalogSnapshot:{...source,catalogVersion:1}}]}));
 const detached:OrderAction={type:'replace_draft',...details,clientId:null,clientSnapshot:null,lines:[{...line,catalogSnapshot:null}]};
 const omitted:OrderAction={type:'replace_draft',...details,clientId:null,lines:[line]};
 assert.notEqual(orderActionFingerprint(detached),orderActionFingerprint(omitted));
 const normalized=normalizeOrderAction(detached);
 assert.equal(normalized.type,'replace_draft');if(normalized.type!=='replace_draft')throw new Error('Wrong action');
 assert.equal(normalized.clientSnapshot,null);assert.equal(normalized.lines[0].catalogSnapshot,null);
});
