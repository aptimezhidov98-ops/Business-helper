import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {IDBFactory} from 'fake-indexeddb';
import {createOrder,applyOrderCommand,type Order,type OrderAction} from '../packages/domain/src/orders.ts';
import {createWorkspace} from '../packages/domain/src/workspace.ts';
import {openLocalStore} from '../apps/web/src/local-store.ts';
import {financeReport} from '../apps/web/src/finance-view.ts';
import {buildFinanceDocument,readFinanceDocument,financeDocumentCurrent} from '../apps/web/src/finance-document.ts';
import {exportFinanceDocumentPdf} from '../apps/web/src/finance-pdf.ts';
import {exportFinanceXlsx,openDirectoryXlsx} from '../apps/web/src/directory-xlsx.ts';
import {readPdfText} from './pdf-text.ts';
const act=(o:Order,action:OrderAction)=>applyOrderCommand(o,{businessId:o.businessId,orderId:o.id,expectedRevision:o.revision,opId:o.id+'-'+o.revision,action});
const make=(id:string,title:string,unitPrice:number|null,unitCost:number|null,quantityMilli=1000)=>createOrder({businessId:'biz',id,title,notes:'PRIVATE NOTE',clientId:'private-id',clientSnapshot:{businessId:'biz',clientId:'private-id',name:'PRIVATE CLIENT',clientRevision:0},lines:[{id:'one',label:'QA',unit:'piece',quantityMilli,unitPrice,unitCost}]});
const fulfilled=(o:Order,qty=1000)=>act(act(o,{type:'confirm'}),{type:'fulfill_line',lineId:'one',quantityMilli:qty});
const font=()=>readFile(new URL('../apps/web/src/assets/NotoSans-Regular.ttf',import.meta.url));
test('finance document exact all-time cash, obligations and fulfillment, signed and unknown totals, private fields excluded',async()=>{
 let partial=act(act(make('partial','Частичная выдача',10000,12000,10000),{type:'confirm'}),{type:'receive',amount:50000});
 partial=act(act(partial,{type:'fulfill_line',lineId:'one',quantityMilli:4000}),{type:'cancel_all'});
 const zero=fulfilled(make('zero','Бесплатная услуга',0,0)),unknown=fulfilled(make('unknown','Цена не согласована',null,100));const draft=make('draft','PRIVATE DRAFT',500000,0);
 const report=financeReport('biz',[partial,zero,unknown,draft]),doc=buildFinanceDocument(report,'Мастерская Ёлка',7);
 assert.match(doc.text,/Бизнес: Мастерская Ёлка/);assert.match(doc.text,/Подтверждённых заказов: 3\. Черновиков исключено: 1/);
 assert.match(doc.text,/Получено: 500,00 ₽/);assert.match(doc.text,/Возвращено деньгами: 0,00 ₽/);
 assert.match(doc.text,/Нужно вернуть: Неизвестно.*100,00 ₽.*Неизвестно: 1/);
 assert.match(doc.text,/Стоимость выполненного: Неизвестно.*400,00 ₽.*Неизвестно: 1/);
 assert.match(doc.text,/Расчётная маржа: Неизвестно.*-80,00 ₽.*Неизвестно: 1/);
 assert.match(doc.text,/Заказ: zero[^\n]*\n[^]*?Расчётная маржа: 0,00 ₽/);
 assert.doesNotMatch(doc.text,/PRIVATE NOTE|PRIVATE CLIENT|private-id|PRIVATE DRAFT/);
 assert.match(doc.text,/за всё время/i);assert.match(doc.text,/не.*налоговый/i);assert.match(doc.text,/не.*чистая прибыль/i);
 const result=readPdfText(exportFinanceDocumentPdf(doc,new Uint8Array(await font()))),normalized=result.text.replace(/\s+/gu,' ');
 assert.match(normalized,/Расчётная маржа: Неизвестно.*-80,00 ₽/);assert.match(normalized,/Нужно вернуть: 100,00 ₽/);assert.doesNotMatch(normalized,/PRIVATE NOTE|PRIVATE CLIENT|PRIVATE DRAFT/);
 const refunded=act(partial,{type:'refund',amount:10000});
 const next=buildFinanceDocument(financeReport('biz',[refunded,zero,unknown,draft]),'Мастерская Ёлка',7);
 assert.match(next.text,/Возвращено деньгами: 100,00 ₽/);assert.match(next.text,/Получено за вычетом возвратов: 400,00 ₽/);assert.equal(financeDocumentCurrent(doc,next),false);
 assert.equal(financeDocumentCurrent(doc,buildFinanceDocument(report,'Мастерская Ёлка',7)),true);
 assert.equal(financeDocumentCurrent(doc,buildFinanceDocument(report,'Другое имя',7)),false);
 assert.equal(financeDocumentCurrent(doc,buildFinanceDocument(report,'Мастерская Ёлка',8)),false);
});
test('finance spreadsheet signed literal rows, true zero, unknown, and precision-safe large signed values',async()=>{
 const report=financeReport('biz',[fulfilled(make('0007','=2+2;QA',10000,15001)),fulfilled(make('unknown','Цена',null,0)),fulfilled(make('zero','Ноль',0,0)),make('draft','PRIVATE DRAFT',100,0)]);
 const doc=buildFinanceDocument(report,'QA',0),bytes=exportFinanceXlsx(doc),workbook=await openDirectoryXlsx(bytes);
 assert.deepEqual(workbook.visibleSheets,['Итоги','Заказы']);const rows=workbook.readSheet('Заказы');
 assert.equal(rows.issues.length,0);assert.equal(rows.rows[1][0],'0007');assert.equal(rows.kinds[1][0],'text');assert.equal(rows.rows[1][1],'=2+2;QA');assert.equal(rows.kinds[1][1],'text');
 assert.equal(rows.rows[1].at(-1),'-50.01');assert.equal(rows.kinds[1].at(-1),'number');assert.equal(rows.rows[2].at(-1),'Неизвестно');assert.equal(rows.rows[3].at(-1),'0');assert.equal(rows.kinds[3].at(-1),'number');assert.equal(rows.rows.length,4);
 const totals=workbook.readSheet('Итоги');assert.equal(totals.issues.length,0);const margin=totals.rows.find(row=>row[0]==='Расчётная маржа')!;assert.deepEqual(margin.slice(1,4),['Неизвестно','-50.01','1']);
 const huge=buildFinanceDocument(financeReport('biz',[fulfilled(make('huge','Большая сумма',0,Number.MAX_SAFE_INTEGER))]),'QA',0);const exact=(await openDirectoryXlsx(exportFinanceXlsx(huge))).readSheet('Заказы');
 assert.equal(exact.rows[1].at(-1),'-90071992547409.91');assert.equal(exact.kinds[1].at(-1),'text');
});
test('long Cyrillic PDF contains every order marker without truncation and rejects unsupported glyph explicitly',async()=>{
 const orders=Array.from({length:80},(_,i)=>fulfilled(make('id'+String(i).padStart(3,'0'),'ДлиннаяСтрока'.repeat(12)+' END-'+i,100,10)));
 const doc=buildFinanceDocument(financeReport('biz',orders),'QA',1);
 const result=readPdfText(exportFinanceDocumentPdf(doc,new Uint8Array(await font())));assert.ok(result.pages>5);
 assert.deepEqual([...result.text.matchAll(/\bEND-(\d+)\b/g)].map(m=>Number(m[1])),Array.from({length:80},(_,i)=>i));
 const fontBytes=new Uint8Array(await font());const emoji=buildFinanceDocument(financeReport('biz',[fulfilled(make('emoji','Работа 😀',100,10))]),'QA',1);assert.throws(()=>exportFinanceDocumentPdf(emoji,fontBytes),/U\+1F600/);
});
test('finance observation binds real workspace name and refuses change during read, never writes',async()=>{
 const factory=new IDBFactory(),s=await openLocalStore(factory,'finance-doc'),peer=await openLocalStore(factory,'finance-doc');
 try{
  await s.updateState(w=>createWorkspace(w,'biz','QA','universal'));const before=await s.exportBackup(3);
  const doc=await readFinanceDocument(s,'biz','QA');assert.match(doc.text,/Подтверждённых заказов: 0/);assert.match(doc.text,/Нет подтверждённых заказов/);assert.deepEqual(await s.exportBackup(3),before);
  await assert.rejects(readFinanceDocument(s,'biz','Другое имя'),/бизнес|название/i);
  await assert.rejects(readFinanceDocument({...s,readLocalOrderListSnapshot:async()=>{const snapshot=await s.readLocalOrderListSnapshot();await peer.updateState(w=>({...w,workspace:{...w.workspace!,name:'Новое имя'}}));return snapshot;}},'biz','QA'),/изменил/i);
  assert.match((await readFinanceDocument(s,'biz','Новое имя')).text,/Бизнес: Новое имя/);
 }finally{s.close();peer.close();}
});

test('finance XLSX keeps exactly 1000 complete order rows and refuses a larger sheet without silently truncating',async()=>{
 const orders=Array.from({length:1001},(_,i)=>fulfilled(make('row'+String(i).padStart(4,'0'),'Заказ '+i,100,150)));
 const doc=buildFinanceDocument(financeReport('biz',orders.slice(0,1000)),'QA',0);
 const sheet=(await openDirectoryXlsx(exportFinanceXlsx(doc))).readSheet('Заказы');
 assert.equal(sheet.rows.length,1001);assert.equal(sheet.rows.at(-1)?.[0],'row0999');assert.equal(sheet.rows.at(-1)?.at(-1),'-0.5');assert.equal(sheet.issues.length,0);
 assert.throws(()=>exportFinanceXlsx(buildFinanceDocument(financeReport('biz',orders),'QA',0)),/предел|строк/i);
 const unknown=buildFinanceDocument(financeReport('biz',[fulfilled(make('unknown-all','Неизвестны суммы',null,null))]),'QA',0);
 assert.match(unknown.text,/Расчётная маржа: Неизвестно\. Нет заказов с известным значением\. Неизвестно: 1/);
 const total=(await openDirectoryXlsx(exportFinanceXlsx(unknown))).readSheet('Итоги').rows.find(row=>row[0]==='Расчётная маржа')!;
 assert.deepEqual(total.slice(1,4),['Неизвестно','Нет известных значений','1']);
});
