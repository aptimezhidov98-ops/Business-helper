import {test} from 'node:test';
import assert from 'node:assert/strict';
import {IDBFactory} from 'fake-indexeddb';
import {openLocalStore} from '../apps/web/src/local-store.ts';
import {createWorkspace} from '../packages/domain/src/workspace.ts';
import type {Unit} from '../packages/domain/src/orders.ts';

async function fixture(){
 const factory=new IDBFactory(),s=await openLocalStore(factory,'stock-opening'),peer=await openLocalStore(factory,'stock-opening');
 await s.updateState(w=>createWorkspace(w,'biz','QA','universal'));
 const item=(id:string,name:string,unit:Unit,kind:'product'|'service'='product')=>s.createLocalCatalogItem({businessId:'biz',id,name,kind,unit,active:true,unitCost:null,priceRule:{kind:'manual',unitPrice:null}},'create-'+id);
 const first=await item('0007','Гайка','piece'),second=await item('kg','Мука','kg');await item('zero','Клей','liter');await item('duplicate','Дубликат','piece');await item('d1','Спорный','piece');await item('d2','Спорный','piece');await item('opened','Открыт','piece');await item('service','Услуга','service','service');
 await s.applyLocalStock({businessId:'biz',catalogId:'opened',unit:'piece',opId:'existing',expectedRevision:0,action:{type:'opening',quantityMilli:7000}});
 return {factory,s,peer,first,second};
}
test('real atomic opening stock import exists, supports zero and subsequent exact replay without changing other stores',async()=>{
 const f=await fixture();try{
  assert.equal(typeof f.s.applyLocalStockOpeningImport,'function','Expected atomic opening import operation');
  const plan={businessId:'biz',batchId:'qa-batch',generation:0,entries:[{catalogId:'0007',catalogRevision:0,name:'Гайка',unit:'piece',match:'id',quantityMilli:5000},{catalogId:'zero',catalogRevision:0,name:'Клей',unit:'liter',match:'name',quantityMilli:0}]} as const;
  const before=await f.s.exportBackup(3);
  assert.deepEqual(await f.s.applyLocalStockOpeningImport(plan),{count:2,replayed:false});
  assert.equal((await f.s.readLocalStock('zero'))?.events.length,1);assert.equal((await f.s.readLocalStock('0007'))?.events.length,1);
  const after=await f.s.exportBackup(3);assert.deepEqual({...after,stockLedgers:undefined},{...before,stockLedgers:undefined});
  assert.deepEqual(await f.peer.applyLocalStockOpeningImport(plan),{count:2,replayed:true});assert.deepEqual(await f.s.exportBackup(3),after);
  await assert.rejects(f.s.applyLocalStockOpeningImport({...plan,batchId:'new-batch'}));assert.deepEqual(await f.s.exportBackup(3),after);
 }finally{f.s.close();f.peer.close();}
});

import {openDirectoryTable,selectDirectorySheet} from '../apps/web/src/directory-tabular.ts';
import {emptyImportConfig,tableRows} from '../apps/web/src/directory-csv.ts';
import {openingMapping,previewStockOpening,createStockOpeningPlan,StockOpeningConflictError,type StockOpeningPlan} from '../apps/web/src/stock-opening-import.ts';
import {stockSummaryV2,createStockLedger,applyStockCommandV2} from '../packages/domain/src/stock.ts';
import * as XLSX from 'xlsx';
const csvConfig=emptyImportConfig('catalog',';');
test('real CSV reader: selected range/header, exact ID and name+unit, invalid and duplicate rows explicitly skipped',async()=>{
 const f=await fixture();try{
  const csv=['Ввод остатков;;;;','не импортируй;;;999','ID товара;Название товара;Единица;Начальный остаток','0007;Гайка;шт.;5',';Мука;кг;1,25','zero;Клей;л;0','duplicate;Дубликат;шт.;1','duplicate;Дубликат;шт.;bad',';Спорный;шт.;1','opened;Открыт;шт.;100','0007-not-real;Гайка;шт.;7','service;Услуга;услуга;1',';Мука;л;1',';Клей;л;',';Ничего;шт.;1','после диапазона;;;99'].join('\r\n');
  const source=(await openDirectoryTable('stocks.csv',new TextEncoder().encode(csv),csvConfig,true)).source;assert.ok(source?.table);
  const c={first:3,last:15,header:true,mapping:openingMapping(tableRows(source.table)[2])};
  assert.deepEqual(c.mapping,{id:0,name:1,unit:2,quantity:3});
  const snapshot=await f.s.readLocalStockDirectory(),preview=previewStockOpening(snapshot,source.table,c),ready=preview.rows.filter(r=>r.entry);
  // zero and missing-qty name resolve to same SKU, both deliberately skipped.
  assert.deepEqual(ready.map(r=>[r.number,r.entry?.catalogId,r.entry?.quantityMilli,r.entry?.match]),[[4,'0007',5000,'id'],[5,'kg',1250,'name']]);
  assert.match(preview.rows.find(r=>r.number===7)!.reason!,/Несколько строк/);assert.match(preview.rows.find(r=>r.number===8)!.reason!,/Несколько строк/);
  assert.match(preview.rows.find(r=>r.number===9)!.reason!,/Неоднозначное/);assert.match(preview.rows.find(r=>r.number===10)!.reason!,/уже открыт/);assert.match(preview.rows.find(r=>r.number===11)!.reason!,/ID не найден/);
  assert.ok(preview.rows.every(r=>r.number>=4&&r.number<=15));assert.throws(()=>createStockOpeningPlan(preview,[7],'invalid-selection'));
  const selected=createStockOpeningPlan(preview,[4,5],'csv-batch');assert.deepEqual(await f.s.applyLocalStockOpeningImport(selected),{count:2,replayed:false});
  assert.equal(stockSummaryV2((await f.s.readLocalStock('0007'))!).physicalMilli,5000);assert.equal(stockSummaryV2((await f.s.readLocalStock('kg'))!).physicalMilli,1250);
  assert.equal(await f.s.readLocalStock('zero'),null);assert.equal(await f.s.readLocalStock('duplicate'),null);assert.equal(stockSummaryV2((await f.s.readLocalStock('opened'))!).physicalMilli,7000);
  const again=previewStockOpening(await f.s.readLocalStockDirectory(),source.table,c);assert.equal(again.rows.filter(r=>r.entry).length,0);
 }finally{f.s.close();f.peer.close();}
});

test('actual multi-sheet XLSX: sheet/range, truthful cell types, formula and numeric ID refusal, zero plus leading zero preserved',async()=>{
 const f=await fixture();try{
  const book=XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet([['Лишний лист']]),'Лишний');
  const sheet=XLSX.utils.aoa_to_sheet([['Начальные остатки'],['ID товара','Единица','Начальный остаток'],[7,'шт.',5],['zero','л',0],['duplicate','шт.',2],[7,'шт.',8],['kg','кг',1.25]]);
  sheet.A3={t:'n',v:7,z:'0000'};sheet.C5={t:'n',v:2,f:'1+1'};
  XLSX.utils.book_append_sheet(book,sheet,'Остатки');
  const data=new Uint8Array(XLSX.write(book,{type:'array',bookType:'xlsx',compression:true}));const opened=await openDirectoryTable('остатки.xlsx',data,csvConfig,false);
  assert.equal(opened.source?.format,'xlsx');if(opened.source?.format!=='xlsx')throw Error('wrong format');assert.equal(opened.source.table,null);
  const source=selectDirectorySheet(opened.source,'Остатки',csvConfig,false).source;assert.ok(source.table);
  const table=source.table,config={first:2,last:7,header:true,mapping:openingMapping(table.rows[1])};
  assert.equal(table.rows[2][0],'0007');assert.equal(table.kinds[2][0],'zero-padded');assert.equal(table.kinds[4][2],'issue');
  const preview=previewStockOpening(await f.s.readLocalStockDirectory(),table,config);assert.deepEqual(preview.rows.filter(r=>r.entry).map(r=>[r.number,r.entry?.catalogId,r.entry?.quantityMilli]),[[3,'0007',5000],[4,'zero',0],[7,'kg',1250]]);
  assert.match(preview.rows.find(r=>r.number===5)!.reason!,/формулы/);assert.match(preview.rows.find(r=>r.number===6)!.reason!,/ID выбирайте текстом/);
  const plan=createStockOpeningPlan(preview,[3,4,7],'xlsx-batch');assert.equal(await f.s.reviewLocalStockOpeningImport(plan),'absent');assert.deepEqual(await f.s.applyLocalStockOpeningImport(plan),{count:3,replayed:false});assert.equal(await f.s.reviewLocalStockOpeningImport(plan),'committed');
  const archive=await f.s.exportBackup(3);const target=await openLocalStore(new IDBFactory(),'open-restore');try{await target.restoreBackup(archive,await target.previewBackup(archive));assert.equal(stockSummaryV2((await target.readLocalStock('0007'))!).physicalMilli,5000);assert.equal(stockSummaryV2((await target.readLocalStock('zero'))!).physicalMilli,0);assert.deepEqual(await target.applyLocalStockOpeningImport(plan),{count:3,replayed:true});}finally{target.close();}
 }finally{f.s.close();f.peer.close();}
});
function batch(batchId='atomic'):StockOpeningPlan{return {businessId:'biz',batchId,generation:0,entries:[{catalogId:'0007',catalogRevision:0,name:'Гайка',unit:'piece',match:'id',quantityMilli:5000},{catalogId:'kg',catalogRevision:0,name:'Мука',unit:'kg',match:'name',quantityMilli:1250}]};}
test('batch receipt exact concurrent replay after changes, conflicting/subset IDs and newly opened ledgers do not modify stock',async()=>{
 const f=await fixture();try{
  const plan=batch(),[a,b]=await Promise.all([f.s.applyLocalStockOpeningImport(plan),f.peer.applyLocalStockOpeningImport(plan)]);assert.deepEqual([a.replayed,b.replayed].sort(),[false,true]);
  await f.peer.applyLocalStock({businessId:'biz',catalogId:'0007',unit:'piece',opId:'later-intake',expectedRevision:1,action:{type:'intake',quantityMilli:2000}});
  const before=await f.s.exportBackup(3);
  assert.equal(await f.s.reviewLocalStockOpeningImport(plan),'committed');assert.deepEqual(await f.s.applyLocalStockOpeningImport(plan),{count:2,replayed:true});assert.equal(stockSummaryV2((await f.s.readLocalStock('0007'))!).physicalMilli,7000);
  for(const forged of [{...plan,entries:[plan.entries[0]]},{...plan,entries:[{...plan.entries[0],quantityMilli:8000},plan.entries[1]]},{...plan,entries:[...plan.entries].reverse()}]){
   assert.equal(await f.s.reviewLocalStockOpeningImport(forged),'conflict');await assert.rejects(f.s.applyLocalStockOpeningImport(forged),StockOpeningConflictError);
  }
  await assert.rejects(f.s.applyLocalStockOpeningImport({...plan,batchId:'new-batch'}),StockOpeningConflictError);
  await assert.rejects(f.s.applyLocalStockOpeningImport({...plan,batchId:'foreign',businessId:'other'}),StockOpeningConflictError);
  assert.deepEqual(await f.s.exportBackup(3),before);
 }finally{f.s.close();f.peer.close();}
});

test('atomic stale target/catalog and ambiguity fail before any write, actual IndexedDB abort on second add leaves no half batch',async()=>{
 const f=await fixture();try{
  const plan=batch('ambiguous');
  await f.peer.createLocalCatalogItem({businessId:'biz',id:'extra',name:'Мука',kind:'product',unit:'kg',active:true,unitCost:null,priceRule:{kind:'manual',unitPrice:null}},'extra');
  let before=await f.s.exportBackup(3);await assert.rejects(f.s.applyLocalStockOpeningImport(plan),StockOpeningConflictError);assert.deepEqual(await f.s.exportBackup(3),before);assert.equal(await f.s.readLocalStock('0007'),null);
  const byId={...plan,batchId:'abort',entries:plan.entries.map(r=>({...r,match:'id' as const}))};
  const raw=await new Promise<IDBDatabase>((ok,no)=>{const r=f.factory.open('stock-opening');r.onsuccess=()=>ok(r.result);r.onerror=()=>no(r.error);});
  const proto=Object.getPrototypeOf(raw.transaction('stock_ledgers').objectStore('stock_ledgers')) as IDBObjectStore,add=proto.add;let calls=0;
  proto.add=function(...args:Parameters<IDBObjectStore['add']>){if(this.name==='stock_ledgers'&&++calls===2){this.transaction.abort();throw Error('QA abort second ledger');}return add.apply(this,args);};
  try{await assert.rejects(f.s.applyLocalStockOpeningImport(byId));}finally{proto.add=add;raw.close();}
  assert.equal(calls,2);assert.deepEqual(await f.s.exportBackup(3),before);assert.equal(await f.s.reviewLocalStockOpeningImport(byId),'absent');assert.equal(await f.s.readLocalStock('kg'),null);
  const {revision,unitPrice,...item}=f.second;await f.peer.updateLocalCatalogItem({...item,name:'Мука новая'},revision,'rename');before=await f.s.exportBackup(3);
  await assert.rejects(f.s.applyLocalStockOpeningImport(byId),StockOpeningConflictError);assert.deepEqual(await f.s.exportBackup(3),before);assert.equal(await f.s.readLocalStock('0007'),null);
  const fresh={...byId,entries:[byId.entries[0],{...byId.entries[1],catalogRevision:1,name:'Мука новая'}]};
  await f.peer.applyLocalStock({businessId:'biz',catalogId:'kg',unit:'kg',expectedRevision:0,opId:'other-opening',action:{type:'opening',quantityMilli:9000}});
  before=await f.s.exportBackup(3);await assert.rejects(f.s.applyLocalStockOpeningImport(fresh),StockOpeningConflictError);assert.equal(await f.s.readLocalStock('0007'),null);assert.deepEqual(await f.s.exportBackup(3),before);
 }finally{f.s.close();f.peer.close();}
});

test('same local store after restore cannot submit retired opening plan, exact retained receipt still replayable',async()=>{
 const f=await fixture();try{
  const plan=batch('before-restore'),archive=await f.s.exportBackup(3);await f.s.restoreBackup(archive,await f.s.previewBackup(archive));
  const restored=await f.s.exportBackup(3);
  await assert.rejects(f.s.applyLocalStockOpeningImport(plan),StockOpeningConflictError);assert.deepEqual(await f.s.exportBackup(3),restored);
  const fresh={...plan,generation:(await f.s.readLocalStockDirectory()).generation};assert.notEqual(fresh.generation,plan.generation);assert.deepEqual(await f.s.applyLocalStockOpeningImport(fresh),{count:2,replayed:false});const recorded=await f.s.exportBackup(3);await f.s.restoreBackup(recorded,await f.s.previewBackup(recorded));const again=await f.s.exportBackup(3);assert.deepEqual(await f.s.applyLocalStockOpeningImport(fresh),{count:2,replayed:true});assert.deepEqual(await f.s.exportBackup(3),again);
 }finally{f.s.close();f.peer.close();}
});

test('invalid range and mapping, incompatible unit, fractional pieces, negative quantity and missing unit never prepare a write',async()=>{
 const f=await fixture();try{
  const table=[['ID товара','Название товара','Единица','Начальный остаток'],['0007','','шт.','0,5'],['kg','','шт.','1'],['','Клей','','1'],['zero','','л','-1']];
  const snapshot=await f.s.readLocalStockDirectory(),config={first:1,last:5,header:true,mapping:openingMapping(table[0])},before=await f.s.exportBackup(3);
  const preview=previewStockOpening(snapshot,table,config);assert.equal(preview.rows.filter(r=>r.entry).length,0);
  assert.match(preview.rows[0].reason!,/целое количество/);assert.match(preview.rows[1].reason!,/Единица не совпадает/);assert.match(preview.rows[2].reason!,/название и единица/);assert.ok(preview.rows[3].reason);
  for(const invalid of [{...config,first:0},{...config,last:6},{...config,header:null},{...config,mapping:{id:0,quantity:0}},{...config,mapping:{name:1,quantity:3}}])assert.throws(()=>previewStockOpening(snapshot,table,invalid));
  assert.deepEqual(await f.s.exportBackup(3),before);
 }finally{f.s.close();f.peer.close();}
});

test('opening batch receipts bind exact approved metadata, generation and order',async()=>{
 const f=await fixture();try{
  const plan=batch('metadata');await f.s.applyLocalStockOpeningImport(plan);
  const before=await f.s.exportBackup(3);
  const changes=[
   {...plan,entries:[{...plan.entries[0],name:'Not A'},plan.entries[1]]},
   {...plan,entries:[{...plan.entries[0],catalogRevision:99},plan.entries[1]]},
   {...plan,entries:[{...plan.entries[0],match:'name' as const},plan.entries[1]]},
   {...plan,generation:plan.generation+1}
  ];
  const reviews=await Promise.all(changes.map(forged=>f.s.reviewLocalStockOpeningImport(forged)));assert.deepEqual(reviews,['conflict','conflict','conflict','conflict']);
  for(const forged of changes)await assert.rejects(f.s.applyLocalStockOpeningImport(forged),StockOpeningConflictError);
  assert.deepEqual(await f.s.exportBackup(3),before);assert.deepEqual(await f.s.applyLocalStockOpeningImport(plan),{count:2,replayed:true});
  const reordered={entries:plan.entries.map(e=>({quantityMilli:e.quantityMilli,match:e.match,unit:e.unit,name:e.name,catalogRevision:e.catalogRevision,catalogId:e.catalogId})),generation:plan.generation,batchId:plan.batchId,businessId:plan.businessId};
  assert.deepEqual(await f.s.applyLocalStockOpeningImport(reordered),{count:2,replayed:true});assert.deepEqual(await f.s.exportBackup(3),before);
 }finally{f.s.close();f.peer.close();}
});
test('unrelated ordinary manual opening ID cannot impersonate a file import',async()=>{
 const f=await fixture();try{
  // A real ordinary opening with an old arbitrary manual op ID must not
  // be treated as evidence that an approved file batch was executed.
  const manual={businessId:'biz',catalogId:'zero',unit:'liter',opId:'stock-import_manual_1',expectedRevision:0,action:{type:'opening',quantityMilli:0}} as const;
  const ledger=await f.s.applyLocalStock(manual),originalManual=await f.s.exportBackup(3);
  const impostor={businessId:'biz',batchId:'manual',generation:0,entries:[{catalogId:'zero',catalogRevision:0,name:'Клей',unit:'liter',match:'id',quantityMilli:0}]} as const;
  assert.equal(await f.s.reviewLocalStockOpeningImport(impostor),'absent');await assert.rejects(f.s.applyLocalStockOpeningImport(impostor),StockOpeningConflictError);
  assert.deepEqual(await f.s.applyLocalStock(manual),ledger);assert.deepEqual(await f.s.exportBackup(3),originalManual);
 }finally{f.s.close();f.peer.close();}
});

test('ordinary manual writes cannot create reserved new opening import operation IDs',async()=>{
 const f=await fixture();try{
  const before=await f.s.exportBackup(3);
  const opId='stock-opening-v1_manual_'+'0'.repeat(64)+'_1';
  await assert.rejects(f.s.applyLocalStock({businessId:'biz',catalogId:'zero',unit:'liter',opId,expectedRevision:0,action:{type:'opening',quantityMilli:0}}));
  assert.deepEqual(await f.s.exportBackup(3),before);assert.equal(await f.s.readLocalStock('zero'),null);
  // An older valid backup can contain an arbitrary manual operation ID
  // from before reserving this namespace. Exact old replay remains a no-op.
  const item=(await f.s.readLocalStockDirectory()).rows.find(r=>r.item.id==='zero')!.item;
  const manual={businessId:'biz',catalogId:'zero',unit:'liter',opId,expectedRevision:0,action:{type:'opening',quantityMilli:0}} as const;
  const oldLedger=applyStockCommandV2(createStockLedger(item),manual),legacy={...before,stockLedgers:[...before.stockLedgers,oldLedger]};
  await f.s.restoreBackup(legacy,await f.s.previewBackup(legacy));const restored=await f.s.exportBackup(3);
  assert.deepEqual(await f.s.applyLocalStock(manual),oldLedger);assert.deepEqual(await f.s.exportBackup(3),restored);
  const impostor={businessId:'biz',batchId:'manual',generation:0,entries:[{catalogId:'zero',catalogRevision:0,name:'Клей',unit:'liter',match:'id',quantityMilli:0}]} as const;
  assert.equal(await f.s.reviewLocalStockOpeningImport(impostor),'conflict');await assert.rejects(f.s.applyLocalStockOpeningImport(impostor),StockOpeningConflictError);
 }finally{f.s.close();f.peer.close();}
});
