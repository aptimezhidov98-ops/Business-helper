import {test} from 'node:test';
import assert from 'node:assert/strict';
import {IDBFactory} from 'fake-indexeddb';
import {openLocalStore} from '../apps/web/src/local-store.ts';
import {createWorkspace} from '../packages/domain/src/workspace.ts';
import {createClient} from '../packages/domain/src/clients.ts';
import {parseDirectoryTable,guessDelimiter,guessDirectoryMapping,emptyImportConfig,proposeDirectoryMapping,previewDirectoryImport,createAppendPlan,encodeMappingTemplate,decodeMappingTemplate,exportDirectoryCsv,type ImportConfig} from '../apps/web/src/directory-csv.ts';

const bytes=(text:string)=>new TextEncoder().encode(text);
const name='directory-csv';
const open=(factory:IDBFactory)=>openLocalStore(factory,name);
async function seed(factory=new IDBFactory(),businessId='biz'){
 const store=await open(factory);await store.updateState(state=>createWorkspace(state,businessId,'QA','universal'));return store;
}
const clientConfig:ImportConfig={...emptyImportConfig('client',';'),hasHeader:true,mapping:{name:0,phone:1,note:2}};
function clientPlan(snapshot:Awaited<ReturnType<Awaited<ReturnType<typeof seed>>['readDirectorySnapshot']>>,rows='Имя;Телефон;Заметка\nАнна;00123;Утром\nБорис;+7 900 000-00-00;'){
 const preview=previewDirectoryImport(snapshot,parseDirectoryTable(bytes(rows),';'),clientConfig);
 return createAppendPlan(preview,{});
}
test('UTF-8 BOM, semicolon/comma/tab, quoted multiline and doubled quotes preserve text',()=>{
 assert.deepEqual(parseDirectoryTable(bytes('\ufeffИмя;Телефон;Заметка\r\n"Анна; А.";"00123";"утро\r\n""да"""\r\n'),';'),[['Имя','Телефон','Заметка'],['Анна; А.','00123','утро\r\n"да"']]);
 assert.deepEqual(parseDirectoryTable(bytes('a,b\n"c,d",e'),','),[['a','b'],['c,d','e']]);
 assert.deepEqual(parseDirectoryTable(bytes('a\tb\nc\td'),'\t'),[['a','b'],['c','d']]);
 assert.equal(guessDelimiter(bytes('Имя;Цена\nТорт;1 234,50')),';');
 assert.equal(guessDelimiter(bytes('a,b;c\nx,y;z')),null);
 assert.equal(guessDelimiter(bytes('Имя\nАнна')),null);
});
test('strict CSV rejects malformed quotes, non-UTF8, binary, and limits',()=>{
 for(const bad of ['"a','a"b;c','"a"x;b','a\u0000;b'])assert.throws(()=>parseDirectoryTable(bytes(bad),';'));
 assert.throws(()=>parseDirectoryTable(new Uint8Array([0xff]),';'));
 assert.throws(()=>parseDirectoryTable(new Uint8Array(2*1024*1024+1),';'));
 assert.throws(()=>parseDirectoryTable(bytes(Array(81).fill('a').join(';')),';'));
 assert.throws(()=>parseDirectoryTable(bytes(Array(1002).fill('a').join('\n')),';'));
});
test('header guessing marks duplicate aliases ambiguous and manual mapping works without headers',async()=>{
 assert.deepEqual(guessDirectoryMapping('client',['Имя','ФИО','Телефон','Заметка']),{phone:2,note:3});
 assert.deepEqual(guessDirectoryMapping('client',['Неизвестный','Код']),{});
 const s=await seed(),snapshot=await s.readDirectorySnapshot('client');
 const preview=previewDirectoryImport(snapshot,[['Анна','00123']],{...emptyImportConfig('client',';'),hasHeader:false,mapping:{name:0,phone:1}});
 assert.equal(preview.rows[0].entry?.name,'Анна');
 assert.equal(preview.rows[0].entry&&'phone'in preview.rows[0].entry?preview.rows[0].entry.phone:null,'00123');
 assert.throws(()=>previewDirectoryImport(snapshot,[['Анна','00123']],{...emptyImportConfig('client',';'),hasHeader:false,mapping:{name:0,phone:0}}));
 s.close();
});
test('catalog uses explicit kind/unit/active/mode and existing Russian money parsing; blank is not zero',async()=>{
 const s=await seed(),snapshot=await s.readDirectorySnapshot('catalog');
 const config:ImportConfig={...emptyImportConfig('catalog',';'),hasHeader:true,mapping:{name:0,cost:1,priceValue:2},
  defaults:{itemKind:'product',unit:'piece',active:true,priceMode:'manual'}};
 const preview=previewDirectoryImport(snapshot,[['Название','Себестоимость','Цена'],['Торт','1 234,56','0'],['Пирог','',''],['Ошибка','1.2.3','1']],config);
 const first=preview.rows[0].entry,second=preview.rows[1].entry;
 assert.ok(first&&'unitPrice'in first&&second&&'unitPrice'in second);
 assert.equal(first.unitCost,123456);assert.equal(first.unitPrice,0);assert.equal(second.unitPrice,null);assert.equal(second.unitCost,null);
 assert.ok(preview.rows[2].error);assert.throws(()=>createAppendPlan(preview,{}));
 assert.equal(createAppendPlan(preview,{4:'skip'}).commands.length,2);
 const noDefaults=previewDirectoryImport(snapshot,[['Название','Себестоимость','Цена'],['Торт','0','0']],{...config,defaults:{}});
 assert.ok(noDefaults.rows[0].error);
 s.close();
});
test('duplicates in existing and same file require explicit separate or skip, invalid rows require skip',async()=>{
 const s=await seed();await s.createLocalClient({businessId:'biz',id:'existing',name:'Анна',phone:'89123456789'},'existing-op');
 const snapshot=await s.readDirectorySnapshot('client');
 const preview=previewDirectoryImport(snapshot,parseDirectoryTable(bytes('Имя;Телефон;Заметка\nАнна;001;\nБорис;+7 (912) 345-67-89;\nБорис;002;\n;003;'),';'),clientConfig);
 assert.ok(preview.rows[0].duplicates.length);assert.ok(preview.rows[1].duplicates.length);assert.ok(preview.rows[2].duplicates.length);assert.ok(preview.rows[3].error);
 assert.throws(()=>createAppendPlan(preview,{}));
 assert.throws(()=>createAppendPlan(preview,{2:'include',3:'separate',4:'skip',5:'skip'}));
 const plan=createAppendPlan(preview,{2:'separate',3:'skip',4:'separate',5:'skip'});
 assert.equal(plan.commands.length,2);
 assert.deepEqual(createAppendPlan(preview,{2:'separate',3:'skip',4:'separate',5:'skip'}),plan);
 s.close();
});
test('local reusable mapping template contains only settings and validates scope/indices',()=>{
 const encoded=encodeMappingTemplate(clientConfig);
 assert.deepEqual(decodeMappingTemplate(encoded,'client'),clientConfig);
 assert.throws(()=>decodeMappingTemplate(encoded,'catalog'));
 assert.throws(()=>decodeMappingTemplate(JSON.stringify({...JSON.parse(encoded),businessId:'secret'}),'client'));
 assert.throws(()=>decodeMappingTemplate(JSON.stringify({...JSON.parse(encoded),mapping:{name:1000}}),'client'));
});
test('atomic append and exact replay; selected scope and receipts preserved',async()=>{
 const f=new IDBFactory(),s=await seed(f),peer=await open(f);
 const before=await s.createLocalClient({businessId:'biz',id:'before',name:'Старый'},'before-op');
 const plan=clientPlan(await s.readDirectorySnapshot('client'));
 const added=await s.appendDirectoryImport(plan);
 assert.equal(added.replayed,false);assert.equal(added.count,2);
 assert.deepEqual(await peer.appendDirectoryImport(plan),{replayed:true,count:2});
 assert.equal((await s.listLocalClients()).length,3);assert.deepEqual(await s.readLocalClient('before'),before);
 const full=await s.exportBackup(2);assert.equal(full.directoryOperations.length,3);assert.equal(full.directoryRecords.length,3);
 s.close();peer.close();
});
test('concurrent edit, cross-business and mixed replay fail without touching current records',async()=>{
 const f=new IDBFactory(),s=await seed(f),peer=await open(f);
 const before=await s.createLocalClient({businessId:'biz',id:'before',name:'Старый'},'before-op');
 const plan=clientPlan(await s.readDirectorySnapshot('client'));
 await peer.updateLocalClient({businessId:'biz',id:before.id,name:'Новый',phone:null,note:null,contact:null},0,'new-edit');
 const current=await s.exportBackup(2);await assert.rejects(s.appendDirectoryImport(plan));assert.deepEqual(await s.exportBackup(2),current);
 const foreign=await seed(new IDBFactory(),'other');await assert.rejects(foreign.appendDirectoryImport(plan));assert.deepEqual(await foreign.listLocalClients(),[]);
 const mixed=clientPlan(await peer.readDirectorySnapshot('client'));
 const first=mixed.commands[0];assert.equal(first.kind,'client');if(first.kind!=='client')throw Error('wrong fixture');
 await peer.createLocalClient(first.input,first.opId);
 const mixedBefore=await s.exportBackup(2);await assert.rejects(s.appendDirectoryImport(mixed));assert.deepEqual(await s.exportBackup(2),mixedBefore);
 s.close();peer.close();foreign.close();
});
test('abort on second receipt rolls back the full batch and same plan retries exactly once',async()=>{
 const f=new IDBFactory(),s=await seed(f),plan=clientPlan(await s.readDirectorySnapshot('client'));
 const request=f.open(name,6),raw=await new Promise<IDBDatabase>((resolve,reject)=>{request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);});
 const proto=Object.getPrototypeOf(raw.transaction('directory_operations').objectStore('directory_operations')) as IDBObjectStore;
 const add=proto.add;let receipts=0;
 proto.add=function(this:IDBObjectStore,...args:Parameters<IDBObjectStore['add']>){const result=add.apply(this,args);if(this.name==='directory_operations'&&++receipts===2)this.transaction.abort();return result;};
 try{await assert.rejects(s.appendDirectoryImport(plan));}finally{proto.add=add;raw.close();}
 assert.equal(receipts,2);assert.deepEqual(await s.listLocalClients(),[]);assert.equal((await s.exportBackup(2)).directoryOperations.length,0);
 assert.equal((await s.appendDirectoryImport(plan)).count,2);assert.equal((await s.appendDirectoryImport(plan)).replayed,true);s.close();
});
test('restore generation invalidates preview even when directory data matches',async()=>{
 const s=await seed(),plan=clientPlan(await s.readDirectorySnapshot('client')),archive=await s.exportBackup(2);
 await s.restoreBackup(archive,await s.previewBackup(archive));
 const after=await s.exportBackup(2);
 await assert.rejects(s.appendDirectoryImport(plan));assert.deepEqual(await s.exportBackup(2),after);s.close();
});
test('CSV export quotes multiline and neutralizes spreadsheet formulas, including phone text',()=>{
 const entry=createClient({businessId:'biz',id:'a',name:'=1+1',phone:'00123',note:'\t@bad\n"note"',contact:' +test'});
 const csv=exportDirectoryCsv('client',[entry]);
 assert.ok(csv.startsWith('\ufeff'));
 const rows=parseDirectoryTable(bytes(csv),';');
 assert.equal(rows[1][0],"'=1+1");assert.equal(rows[1][1],"'00123");assert.equal(rows[1][2],"' +test");assert.equal(rows[1][3],"'\t@bad\n\"note\"");
});
test('catalog import and export use all explicit fields, preserve historical order snapshots and append only',async()=>{
 const s=await seed();
 const original=await s.createLocalCatalogItem({businessId:'biz',id:'existing',name:'Старый товар',kind:'product',unit:'piece',unitCost:73123,priceRule:{kind:'manual',unitPrice:120000}},'catalog-old');
 const o=await s.createLocalOrder({businessId:'biz',id:'order',lines:[{id:'one',label:original.name,unit:'piece',quantityMilli:1000,unitPrice:original.unitPrice,unitCost:original.unitCost,catalogSnapshot:{businessId:'biz',catalogId:original.id,catalogVersion:original.revision,name:original.name,unit:original.unit,unitPrice:original.unitPrice,unitCost:original.unitCost}}]},'order-old');
 const csv='Название;Вид позиции;Единица;Активность;Себестоимость за единицу, ₽;Способ расчёта цены;Цена / наценка % / прибыль\nТорт;recipe;kg;false;1 000,00;markup;25%\nУслуга;service;service;true;;fixed_profit;0';
 const table=parseDirectoryTable(bytes(csv),';'),config:ImportConfig={...emptyImportConfig('catalog',';'),hasHeader:true,mapping:guessDirectoryMapping('catalog',table[0])};
 const preview=previewDirectoryImport(await s.readDirectorySnapshot('catalog'),table,config);
 assert.equal(preview.rows[0].error,'');assert.equal(preview.rows[1].error,'');
 const plan=createAppendPlan(preview,{});assert.equal((await s.appendDirectoryImport(plan)).count,2);
 assert.equal((await s.appendDirectoryImport(plan)).replayed,true);
 assert.deepEqual(await s.readLocalOrder('order'),o);assert.deepEqual(await s.readLocalCatalogItem(original.id),original);
 const entries=await s.listLocalCatalogItems(),cake=entries.find(x=>x.name==='Торт')!,service=entries.find(x=>x.name==='Услуга')!;
 assert.equal(cake.unitPrice,125000);assert.equal(cake.active,false);assert.equal(service.unitCost,null);assert.equal(service.unitPrice,null);
 const exported=parseDirectoryTable(bytes(exportDirectoryCsv('catalog',[cake,service])),';');
 const reimport=previewDirectoryImport(await s.readDirectorySnapshot('catalog'),exported,{...config,mapping:guessDirectoryMapping('catalog',exported[0])});
 assert.ok(reimport.rows.every(row=>!row.error&&row.duplicates.length));assert.equal(reimport.rows[0].entry&&'unitPrice'in reimport.rows[0].entry?reimport.rows[0].entry.unitPrice:null,125000);
 s.close();
});
test('op ID collisions across kinds and stale replay never partially append',async()=>{
 const s=await seed(),plan=clientPlan(await s.readDirectorySnapshot('client'));
 await s.createLocalCatalogItem({businessId:'biz',id:'collision',name:'Другой каталог',kind:'product',unit:'piece',priceRule:{kind:'manual',unitPrice:null}},plan.commands[1].opId);
 const before=await s.exportBackup(2);await assert.rejects(s.appendDirectoryImport(plan));assert.deepEqual(await s.exportBackup(2),before);
 const valid=clientPlan(await s.readDirectorySnapshot('client'));await s.appendDirectoryImport(valid);
 const first=valid.commands[0];assert.equal(first.kind,'client');if(first.kind!=='client')throw Error('wrong fixture');
 await s.updateLocalClient({...first.input,name:'После импорта'},0,'edited-after-import');
 const after=await s.exportBackup(2);await assert.rejects(s.appendDirectoryImport(valid));assert.deepEqual(await s.exportBackup(2),after);
 s.close();
});

test('a header-like first client name cannot silently remove a data row; explicit choice is required for every file',async()=>{
 const s=await seed(),snapshot=await s.readDirectorySnapshot('client');
 const table=parseDirectoryTable(bytes('Клиент;00123\nАнна;00456'),';');
 const proposal=proposeDirectoryMapping(emptyImportConfig('client',';'),table[0],false);
 const mapped={...proposal,mapping:{...proposal.mapping,phone:1}};
 // This is the same proposal the UI consumes on parsing a new file.
 assert.throws(()=>previewDirectoryImport(snapshot,table,mapped),/заголов/i);
 assert.throws(()=>encodeMappingTemplate(mapped),/заголов/i);
 const preview=previewDirectoryImport(snapshot,table,{...mapped,hasHeader:false});
 assert.deepEqual(preview.rows.map(row=>[row.number,row.entry?.name]),[[1,'Клиент'],[2,'Анна']]);
 assert.equal(createAppendPlan(preview,{}).commands.length,2);
 const realHeader=parseDirectoryTable(bytes('Имя;Телефон\nБорис;00125'),';');
 const proposed=proposeDirectoryMapping(emptyImportConfig('client',';'),realHeader[0],false);
 assert.throws(()=>previewDirectoryImport(snapshot,realHeader,proposed),/заголов/i);
 assert.deepEqual(previewDirectoryImport(snapshot,realHeader,{...proposed,hasHeader:true}).rows.map(row=>[row.number,row.entry?.name]),[[2,'Борис']]);
 const reused=proposeDirectoryMapping(clientConfig,table[0],true);
 assert.throws(()=>previewDirectoryImport(snapshot,table,{...reused,mapping:{name:0,phone:1}}),/заголов/i);
 s.close();
});
test('reimporting protected exported phone suggests existing client without modifying literal or arbitrary apostrophe text',async()=>{
 const s=await seed();
 const first=await s.createLocalClient({businessId:'biz',id:'first',name:'First',phone:'+7 (912) 345-67-89'},'first-op');
 const short=await s.createLocalClient({businessId:'biz',id:'short',name:'Short',phone:'00123'},'short-op');
 await s.createLocalClient({businessId:'biz',id:'text',name:'Text',phone:'call-me'},'text-op');
 const data=parseDirectoryTable(bytes(exportDirectoryCsv('client',[first,short])),';');
 data[1][0]='New name';data[2][0]='New short';
 data.push(['Arbitrary',"'call-me",'',''],['Double quote',"''00123",'','']);
 const snapshot=await s.readDirectorySnapshot('client'),config:ImportConfig={...clientConfig,mapping:guessDirectoryMapping('client',data[0])};
 const preview=previewDirectoryImport(snapshot,data,config);
 assert.deepEqual(preview.rows[0].duplicates,['В справочнике: First']);
 assert.deepEqual(preview.rows[1].duplicates,['В справочнике: Short']);
 assert.deepEqual(preview.rows[2].duplicates,[]);
 assert.deepEqual(preview.rows[3].duplicates,[]);
 assert.deepEqual(preview.rows.map(row=>row.entry&&'phone'in row.entry?row.entry.phone:null),["'+7 (912) 345-67-89","'00123","'call-me","''00123"]);
 assert.throws(()=>createAppendPlan(preview,{}));
 const plan=createAppendPlan(preview,{2:'separate',3:'skip',4:'skip',5:'skip'});
 await s.appendDirectoryImport(plan);
 const saved=(await s.listLocalClients()).find(row=>row.name==='New name');
 assert.equal(saved?.phone,"'+7 (912) 345-67-89");
 assert.equal((await s.readLocalClient('first'))?.phone,'+7 (912) 345-67-89');s.close();
});
