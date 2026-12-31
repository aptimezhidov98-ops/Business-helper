import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {IDBFactory} from 'fake-indexeddb';
import {openLocalStore} from '../apps/web/src/local-store.ts';
import {createWorkspace} from '../packages/domain/src/workspace.ts';
import {purchaseFixture} from './purchase-fixture.ts';
import {buildPurchaseDocument,purchaseDocumentCurrent,readPurchaseDocument} from '../apps/web/src/purchase-document.ts';
import {exportPurchaseDocumentPdf} from '../apps/web/src/purchase-pdf.ts';
import {exportPurchaseXlsx,openDirectoryXlsx} from '../apps/web/src/directory-xlsx.ts';
import {readPdfText} from './pdf-text.ts';
import {exportPurchaseCsv} from '../apps/web/src/planning-csv.ts';
import {parseDirectoryTable} from '../apps/web/src/directory-csv.ts';

test('purchase uses actual combined direct/material approved demand once per ID, net shortage, inactive and unknown/zero costs, leaves orders/stock unchanged',async()=>{
 const f=await purchaseFixture();try{
  const snapshot=await f.s.readLocalStockDirectory(),shared=snapshot.rows.find(r=>r.item.id==='shared')!;
  assert.deepEqual([shared.summary!.outstandingMilli,shared.summary!.reservedMilli,shared.summary!.shortMilli],[8000,5000,3000]);
  assert.deepEqual(shared.summary!.reservations.map(r=>['kind'in r?r.kind:'direct',r.outstandingMilli]),[['direct',4000],['material',4000]]);
  const before=await f.s.exportBackup(7),doc=buildPurchaseDocument(snapshot);
  assert.deepEqual(doc.rows.map(r=>r.catalogId).sort(),['free','other','reserved','shared']);
  assert.deepEqual(doc.rows.find(r=>r.catalogId==='shared'),{catalogId:'shared',name:'Крепёж',active:true,unit:'piece',catalogRevision:0,ledgerRevision:2,outstandingMilli:8000,reservedMilli:5000,shortMilli:3000,unitCost:10000,needCost:80000,purchaseCost:30000});
  assert.equal(doc.rows.find(r=>r.catalogId==='other')!.active,false);assert.equal(doc.rows.find(r=>r.catalogId==='other')!.purchaseCost,null);assert.equal(doc.rows.find(r=>r.catalogId==='reserved')!.purchaseCost,0);
  assert.equal(doc.rows.find(r=>r.catalogId==='free')!.shortMilli,1250);assert.equal(doc.rows.find(r=>r.catalogId==='free')!.purchaseCost,0);
  assert.deepEqual(doc.needTotal,{value:null,known:80000,unknownRows:2});assert.deepEqual(doc.purchaseTotal,{value:null,known:30000,unknownRows:1});assert.equal(doc.untrackedCount,1);
  assert.match(doc.text,/Бизнес: QA Закупка/);assert.match(doc.text,/Список к закупке/);assert.match(doc.text,/К закупке: 3 шт\./);assert.match(doc.text,/К закупке: 1,25 кг/);assert.match(doc.text,/Известный подытог: 300,00 ₽/);assert.match(doc.text,/без складского учёта: 1/);assert.doesNotMatch(doc.text,/Закрытые работы|Без учёта/);
  const bytes=exportPurchaseDocumentPdf(doc,new Uint8Array(await readFile(new URL('../apps/web/src/assets/NotoSans-Regular.ttf',import.meta.url)))),pdf=readPdfText(bytes).text.replace(/\s+/gu,' ');
  assert.match(pdf,/К закупке: 3 шт\./);assert.match(pdf,/Известный подытог: 300,00 ₽/);assert.match(pdf,/Цена неизвестна|Неизвестно/);assert.doesNotMatch(pdf,/Закрытые работы/);
  const xlsx=await openDirectoryXlsx(exportPurchaseXlsx(doc));assert.deepEqual(xlsx.visibleSheets,['Итоги','Позиции']);const table=xlsx.readSheet('Позиции');assert.equal(table.issues.length,0);
  const r=table.rows.find(row=>row[0]==='shared')!;assert.equal(r[1],'Крепёж');assert.deepEqual(r.slice(4,10),['8','5','3','100','800','300']);
  const other=table.rows.find(row=>row[0]==='other')!;assert.equal(other[1],'Крепёж');assert.equal(other.at(-1),'Неизвестно');assert.equal(table.rows.find(row=>row[0]==='reserved')!.at(-1),'0');
  assert.deepEqual(await f.s.exportBackup(7),before);
  await f.intake();const next=await readPurchaseDocument(f.s,'biz','QA Закупка');
  assert.equal(next.rows.find(r=>r.catalogId==='shared')!.shortMilli,1000);assert.equal(next.purchaseTotal.known,10000);assert.equal(purchaseDocumentCurrent(doc,next),false);
  const {revision,unitPrice,...input}=f.shared;await f.peer.updateLocalCatalogItem({...input,unitCost:15000},revision,'new-cost');
  const current=await readPurchaseDocument(f.s,'biz','QA Закупка');assert.equal(current.rows.find(r=>r.catalogId==='shared')!.needCost,120000);assert.equal(current.purchaseTotal.known,15000);assert.equal(purchaseDocumentCurrent(next,current),false);
 }finally{f.s.close();f.peer.close();}
});

test('an empty tracked procurement scope reports only tracked zero, not unknown external demand; no writes',async()=>{
 const s=await openLocalStore(new IDBFactory(),'purchase-empty');try{
  await s.updateState(w=>createWorkspace(w,'empty','QA','universal'));await s.createLocalCatalogItem({businessId:'empty',id:'unknown',name:'Неотслеживаемый товар',kind:'product',unit:'piece',unitCost:null,priceRule:{kind:'manual',unitPrice:null}},'create');
  const before=await s.exportBackup(3),doc=await readPurchaseDocument(s,'empty','QA');assert.equal(doc.trackedCount,0);assert.equal(doc.untrackedCount,1);assert.equal(doc.rows.length,0);
  assert.deepEqual(doc.purchaseTotal,{value:0,known:0,unknownRows:0});assert.match(doc.text,/Потребность вне складского учёта неизвестна/);assert.match(doc.text,/Итоги только по отслеживаемым позициям:/);assert.match(doc.text,/Нет подтверждённой остаточной потребности по отслеживаемым товарам/);
  const xlsx=await openDirectoryXlsx(exportPurchaseXlsx(doc));assert.equal(xlsx.readSheet('Позиции').rows.length,1);assert.ok(xlsx.readSheet('Итоги').rows.some(r=>r[0]==='Потребность вне складского учёта неизвестна.'));
  const csv=parseDirectoryTable(new TextEncoder().encode(exportPurchaseCsv(doc)),';');assert.deepEqual(csv.find(r=>r[0]==='Оценка к закупке'),['Оценка к закупке','0,00','0,00','0']);assert.ok(csv.some(r=>r[0]==='Потребность вне складского учёта неизвестна.'));assert.ok(csv.some(r=>r[0]==='Нет подтверждённой остаточной потребности по отслеживаемым товарам.'));assert.deepEqual(csv.at(-1)?.slice(0,2),['ID товара','Товар']);
  assert.deepEqual(await s.exportBackup(3),before);await assert.rejects(readPurchaseDocument(s,'other','QA'),/бизнес/i);
 }finally{s.close();}
});
