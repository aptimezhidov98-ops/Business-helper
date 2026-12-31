import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createClient, updateClient, phoneSuggestionKey, phoneDuplicateSuggestions } from '../packages/domain/src/clients.ts';
import { createCatalogItem, updateCatalogItem, snapshotCatalogItem, type CatalogInput } from '../packages/domain/src/catalog.ts';
import { createOrder, orderSummary } from '../packages/domain/src/orders.ts';

test('client needs only a name and a stable business-scoped identity',()=>{
 const empty=createClient({businessId:'one',id:'customer',name:'  Анна  '});
 assert.deepEqual(empty,{businessId:'one',id:'customer',revision:0,name:'Анна',phone:null,contact:null,note:null});
 const edited=updateClient(empty,0,{phone:' 8 (912) 345-67-89 ',contact:'Telegram @anna',note:'Удобно утром'});
 assert.equal(edited.id,empty.id);assert.equal(edited.businessId,empty.businessId);assert.equal(edited.revision,1);
 assert.equal(edited.phone,' 8 (912) 345-67-89 ');assert.equal(edited.contact,'Telegram @anna');assert.equal(edited.note,'Удобно утром');
 assert.equal(empty.phone,null);
 assert.throws(()=>updateClient(edited,0,{name:'Другое имя'}),/верси|измен/i);
 assert.equal(updateClient(edited,1,{phone:null,note:null}).phone,null);
 assert.throws(()=>createClient({businessId:'one',id:'customer',name:'   '}));
 assert.throws(()=>createClient({businessId:'',id:'customer',name:'Анна'}));
});
test('phone formatting produces suggestions, never identifies or merges customers',()=>{
 const raw='+7 (912) 345-67-89';
 for(const phone of [raw,'8 912 345 67 89','9123456789','+7-912-345-67-89']) assert.equal(phoneSuggestionKey(phone),'+79123456789');
 for(const phone of [null,'','91234567','+44 20 1234 5678',raw+' доб. 5']) assert.equal(phoneSuggestionKey(phone),null);
 const a=createClient({businessId:'one',id:'a',name:'Анна',phone:raw});
 const b=createClient({businessId:'one',id:'b',name:'Борис',phone:'89123456789'});
 const foreign=createClient({businessId:'two',id:'a',name:'Ирина',phone:raw});
 const other=createClient({businessId:'one',id:'c',name:'Другой',phone:'+79123456780'});
 const candidates=phoneDuplicateSuggestions([b,foreign,other,a],'one','9123456789');
 assert.deepEqual(candidates.map(x=>x.id).sort(),['a','b']);
 assert.deepEqual(phoneDuplicateSuggestions([a,b,foreign],'one',raw,'a').map(x=>x.id),['b']);
 assert.deepEqual(phoneDuplicateSuggestions([a,b],'one',null),[]);
 assert.equal(a.name,'Анна');assert.equal(b.name,'Борис');assert.equal(a.phone,raw);assert.notEqual(a.id,b.id);
});

const input:CatalogInput={businessId:'one',id:'item',name:'Торт',kind:'product',unit:'piece',unitCost:null,priceRule:{kind:'manual',unitPrice:null}};
test('catalog supports four item kinds and manual price independent of an unknown cost',()=>{
 for(const kind of ['product','service','recipe','kit'] as const){
  const item=createCatalogItem({...input,kind});
  assert.equal(item.kind,kind);assert.equal(item.active,true);assert.equal(item.revision,0);assert.equal(item.unitPrice,null);assert.equal(item.unitCost,null);
 }
 const free=createCatalogItem({...input,priceRule:{kind:'manual',unitPrice:0}});
 assert.equal(free.unitPrice,0);assert.equal(free.unitCost,null);
 const manual=createCatalogItem({...input,priceRule:{kind:'manual',unitPrice:120050}});
 assert.equal(manual.unitPrice,120050);
 const changed=updateCatalogItem(manual,0,{unitCost:50000});
 assert.equal(changed.unitPrice,120050);assert.equal(changed.unitCost,50000);assert.equal(changed.revision,1);assert.equal(manual.unitCost,null);
});
test('derived markup and fixed profit use integer kopecks, with unknown cost kept unknown',()=>{
 const markup=createCatalogItem({...input,unitCost:101,priceRule:{kind:'markup',basisPoints:5000}});
 assert.equal(markup.unitPrice,152);
 const changed=updateCatalogItem(markup,0,{unitCost:201});
 assert.equal(changed.unitPrice,302);assert.equal(markup.unitPrice,152);
 assert.equal(createCatalogItem({...input,unitCost:999,priceRule:{kind:'fixed_profit',profit:1}}).unitPrice,1000);
 for(const priceRule of [{kind:'markup',basisPoints:5000},{kind:'fixed_profit',profit:1000}] as const){
  const unknown=createCatalogItem({...input,priceRule});
  assert.equal(unknown.unitPrice,null);
  assert.equal(updateCatalogItem(unknown,0,{unitCost:0}).unitPrice,priceRule.kind==='markup'?0:1000);
 }
});
test('catalog rejects invalid and overflowing amounts even when the derived price is unknown',()=>{
 assert.throws(()=>createCatalogItem({...input,unitCost:-1}));
 assert.throws(()=>createCatalogItem({...input,unitCost:1.5}));
 assert.throws(()=>createCatalogItem({...input,priceRule:{kind:'manual',unitPrice:-1}}));
 assert.throws(()=>createCatalogItem({...input,priceRule:{kind:'manual',unitPrice:Number.MAX_SAFE_INTEGER+1}}));
 assert.throws(()=>createCatalogItem({...input,priceRule:{kind:'markup',basisPoints:-1}}));
 assert.throws(()=>createCatalogItem({...input,priceRule:{kind:'fixed_profit',profit:0.5}}));
 assert.throws(()=>createCatalogItem({...input,unitCost:Number.MAX_SAFE_INTEGER,priceRule:{kind:'fixed_profit',profit:1}}));
 assert.throws(()=>createCatalogItem({...input,unitCost:Number.MAX_SAFE_INTEGER,priceRule:{kind:'markup',basisPoints:1}}));
 assert.throws(()=>createCatalogItem({...input,name:'   '}));
 assert.throws(()=>createCatalogItem({...input,unit:'unknown' as never}));
});
test('a new order position snapshots the current catalog revision and old amounts remain unchanged',()=>{
 const old=createCatalogItem({...input,unitCost:50000,priceRule:{kind:'manual',unitPrice:100000}});
 const snapshot=snapshotCatalogItem(old,'one');
 assert.deepEqual(snapshot,{businessId:'one',catalogId:'item',catalogVersion:0,name:'Торт',unit:'piece',unitPrice:100000,unitCost:50000});
 const order=createOrder({businessId:'one',id:'order',lines:[{id:'line',label:snapshot.name,unit:snapshot.unit,quantityMilli:1000,unitPrice:snapshot.unitPrice,unitCost:snapshot.unitCost}]});
 const newer=updateCatalogItem(old,0,{name:'Торт новый',unitCost:60000,priceRule:{kind:'manual',unitPrice:120000}});
 assert.equal(newer.businessId,old.businessId);assert.equal(newer.id,old.id);assert.equal(newer.revision,1);
 const fresh=snapshotCatalogItem(newer,'one');
 assert.equal(fresh.catalogVersion,1);assert.equal(fresh.name,'Торт новый');assert.equal(fresh.unitPrice,120000);assert.equal(fresh.unitCost,60000);
 assert.equal(snapshot.name,'Торт');assert.equal(snapshot.unitPrice,100000);assert.equal(snapshot.unitCost,50000);assert.equal(orderSummary(order).total,100000);
 assert.throws(()=>updateCatalogItem(newer,0,{name:'Устаревшее изменение'}),/верси|измен/i);
 assert.throws(()=>snapshotCatalogItem(newer,'two'),/бизнес/i);
 const inactive=updateCatalogItem(newer,1,{active:false});
 assert.equal(inactive.active,false);assert.throws(()=>snapshotCatalogItem(inactive,'one'));
 assert.equal(snapshotCatalogItem(updateCatalogItem(inactive,2,{active:true}),'one').catalogVersion,3);
});
test('catalog names fit the existing order-line contract',()=>{
 const name='А'.repeat(200), long=name+'Б';
 const item=createCatalogItem({...input,name});
 const snapshot=snapshotCatalogItem(item,'one');
 assert.equal(createOrder({businessId:'one',id:'order-max-name',lines:[{id:'one',label:snapshot.name,unit:snapshot.unit,quantityMilli:1000,unitPrice:snapshot.unitPrice,unitCost:snapshot.unitCost}]}).lines[0].label,name);
 assert.throws(()=>createCatalogItem({...input,name:long}));
 assert.throws(()=>updateCatalogItem(item,0,{name:long}));
 assert.throws(()=>snapshotCatalogItem({...item,name:long},'one'));
});
test('new snapshots reject malformed current catalog values rather than using or silently changing prices',()=>{
 const item=createCatalogItem({...input,unitCost:50000,priceRule:{kind:'markup',basisPoints:2000}});
 assert.equal(snapshotCatalogItem(item,'one').unitPrice,60000);
 assert.throws(()=>snapshotCatalogItem({...item,unitPrice:90000},'one'));
 assert.throws(()=>snapshotCatalogItem({...item,kind:'invalid' as never},'one'));
 assert.throws(()=>snapshotCatalogItem({...item,priceRule:{kind:'unknown' as never} as never},'one'));
});
