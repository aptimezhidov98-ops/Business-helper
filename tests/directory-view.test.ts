import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createClient,updateClient } from '../packages/domain/src/clients.ts';
import { createCatalogItem } from '../packages/domain/src/catalog.ts';
import { makeClientForm,makeCatalogForm,formFromDirectory,toClientInput,toCatalogInput,parseMarkupPercent,previewCatalog,searchClients,filterCatalog,directoryFields,prepareDirectoryCommand,makeDirectoryConflict,resolveDirectoryConflict,CATALOG_KIND_LABELS,type CatalogForm,type ClientForm } from '../apps/web/src/directory-view.ts';

test('client form preserves original phone and produces explicit optional full-form values',()=>{
 const form={...makeClientForm('one','op'),name:'  Анна  ',phone:' 8 (912) 345-67-89 ',contact:'Telegram @anna',note:''};
 const input=toClientInput(form,'biz');
 assert.deepEqual(input,{businessId:'biz',id:'one',name:'Анна',phone:' 8 (912) 345-67-89 ',contact:'Telegram @anna',note:null});
 const reopened=formFromDirectory(createClient(input),'edit');
 assert.deepEqual(reopened,{...form,name:'Анна',opId:'edit'});
 assert.throws(()=>toClientInput({...form,name:' '},'biz'));
});
test('search by name, contact, formatted full or partial phone; no customer merge',()=>{
 const a=createClient({businessId:'biz',id:'a',name:'Анна',phone:'+7 (912) 345-67-89',contact:'Telegram @anna'});
 const b=createClient({businessId:'biz',id:'b',name:'Борис',phone:'89123456789'});
 const c=createClient({businessId:'biz',id:'c',name:'Света',phone:'+7 999 111-22-33'});
 const rows=[a,b,c];
 assert.deepEqual(searchClients(rows,'АННА').map(x=>x.id),['a']);
 assert.deepEqual(searchClients(rows,'telegram').map(x=>x.id),['a']);
 for(const query of ['8 912 345 67 89','+79123456789','3456789'])assert.deepEqual(searchClients(rows,query).map(x=>x.id),['a','b']);
 assert.equal(searchClients(rows,'').length,3);assert.equal(a.name,'Анна');assert.equal(b.name,'Борис');
});
test('catalog uses exact price and two-decimal percent input, unknown and zero stay different',()=>{
 const form:CatalogForm={...makeCatalogForm('one','op'),name:'Торт',itemKind:'recipe',unit:'kg',cost:'1 200,50',priceMode:'manual',priceValue:''};
 assert.deepEqual(toCatalogInput(form,'biz'),{businessId:'biz',id:'one',name:'Торт',kind:'recipe',unit:'kg',active:true,unitCost:120050,priceRule:{kind:'manual',unitPrice:null}});
 assert.equal(previewCatalog(form,'biz')?.unitPrice,null);
 assert.equal(previewCatalog({...form,priceValue:'0'},'biz')?.unitPrice,0);
 assert.equal(previewCatalog({...form,cost:'1,01',priceMode:'markup',priceValue:'50'},'biz')?.unitPrice,152);
 assert.equal(previewCatalog({...form,cost:'',priceMode:'markup',priceValue:'12,34 %'},'biz')?.unitPrice,null);
 assert.equal(previewCatalog({...form,cost:'1 200,50',priceMode:'fixed_profit',priceValue:'99,50'},'biz')?.unitPrice,130000);
 assert.equal(previewCatalog({...form,priceMode:'markup',priceValue:''},'biz'),null);
 assert.equal(parseMarkupPercent('12,34 %'),1234);assert.equal(parseMarkupPercent('0'),0);
 for(const bad of ['','-1','1,234','2e2','100%%'])assert.throws(()=>parseMarkupPercent(bad));
});
test('catalog roundtrip preserves rule, unknown and zero; active filter and type labels',()=>{
 const form={...makeCatalogForm('one','op'),name:'Торт',itemKind:'kit' as const,cost:'',priceMode:'manual' as const,priceValue:'0'};
 const active=createCatalogItem(toCatalogInput(form,'biz'));
 const reopened=formFromDirectory(active,'edit') as CatalogForm;
 assert.equal(reopened.priceValue,'0,00');assert.equal(reopened.cost,'');assert.equal(reopened.itemKind,'kit');assert.equal(reopened.opId,'edit');
 assert.deepEqual(toCatalogInput(reopened,'biz'),toCatalogInput(form,'biz'));
 const inactive=createCatalogItem({...toCatalogInput(form,'biz'),id:'two',name:'Торт старый',active:false});
 assert.deepEqual(filterCatalog([active,inactive],'active','Торт').map(x=>x.id),['one']);
 assert.deepEqual(filterCatalog([active,inactive],'inactive','старый').map(x=>x.id),['two']);
 assert.equal(filterCatalog([active,inactive],'all','').length,2);
 assert.deepEqual(Object.keys(CATALOG_KIND_LABELS),['product','service','recipe','kit']);
 const fields=Object.fromEntries(directoryFields(active).map(x=>[x.label,x.value]));
 assert.equal(fields['Цена за единицу'],'0,00 ₽');assert.equal(fields['Себестоимость за единицу'],'Неизвестна');
});
test('edit command pins exact payload, identity, revision and retry ID; explicit conflict choice is a new intent',()=>{
 const original=createClient({businessId:'biz',id:'one',name:'Анна',note:'Первая заметка'});
 const form={...(formFromDirectory(original,'old-attempt') as ClientForm),name:'Анна 2',note:'Моя заметка'};
 const command=prepareDirectoryCommand({form,original},'biz');
 assert.equal(command.expectedRevision,0);assert.equal(command.opId,'old-attempt');assert.equal(command.input.name,'Анна 2');
 assert.equal(command.input.id,original.id);assert.equal(command.input.businessId,original.businessId);
 assert.throws(()=>prepareDirectoryCommand({form:{...form,id:'other'},original},'biz'));
 form.name='Изменённый текст после отправки';assert.equal(command.input.name,'Анна 2');
 const current=updateClient(original,0,{name:'Анна сейчас',note:'Другая заметка'});
 const conflict=makeDirectoryConflict(original,current,command);
 assert.throws(()=>makeDirectoryConflict(original,null,command));
 assert.equal(conflict.original.name,'Анна');assert.equal(conflict.current.name,'Анна сейчас');assert.equal(conflict.proposed.name,'Анна 2');
 const chosen=resolveDirectoryConflict(conflict,'proposed','new-attempt');
 assert.equal(chosen.original?.revision,1);assert.equal(chosen.form.name,'Анна 2');
 const next=prepareDirectoryCommand(chosen,'biz');assert.equal(next.opId,'new-attempt');assert.equal(next.expectedRevision,1);assert.equal(next.input.name,'Анна 2');
 assert.equal(resolveDirectoryConflict(conflict,'current','choose-current').form.name,'Анна сейчас');
 assert.equal(command.expectedRevision,0);assert.equal(command.opId,'old-attempt');assert.equal(original.name,'Анна');
});
test('catalog form remembers the value of each price mode independently until save',async()=>{
 const {switchCatalogPriceMode}=await import('../apps/web/src/directory-view.ts');
 const manual={...makeCatalogForm('one','op'),priceValue:'1 600,00'};
 const markup=switchCatalogPriceMode(manual,'markup',{});
 assert.equal(markup.form.priceValue,'');
 const profit=switchCatalogPriceMode({...markup.form,priceValue:'20'},'fixed_profit',markup.drafts);
 assert.equal(profit.form.priceValue,'');
 const back=switchCatalogPriceMode({...profit.form,priceValue:'100'},'manual',profit.drafts);
 assert.equal(back.form.priceValue,'1 600,00');
 assert.equal(switchCatalogPriceMode(back.form,'markup',back.drafts).form.priceValue,'20');
 assert.equal(switchCatalogPriceMode(back.form,'fixed_profit',back.drafts).form.priceValue,'100');
});
test('new catalog entry defaults to a service only for services and salons',()=>{
 for(const profile of ['services','salon'] as const){
  const form=makeCatalogForm('one','op',profile);assert.equal(form.itemKind,'service');assert.equal(form.unit,'service');
 }
 const form=makeCatalogForm('one','op','retail');assert.equal(form.itemKind,'product');assert.equal(form.unit,'piece');
 const existing=createCatalogItem(toCatalogInput({...form,name:'Товар'},'biz'));
 assert.equal((formFromDirectory(existing,'edit') as CatalogForm).itemKind,'product');
});
