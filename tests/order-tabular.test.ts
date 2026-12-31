import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createOrder,applyOrderCommand,type Order,type OrderAction} from '../packages/domain/src/orders.ts';
import {buildOrderDocument,orderDocumentCurrent,type OrderDocument,type OrderDocumentContext} from '../apps/web/src/order-document.ts';
import {openDirectoryXlsx} from '../apps/web/src/directory-xlsx.ts';
import {parseDirectoryTable} from '../apps/web/src/directory-csv.ts';
const xlsx=await import('../apps/web/src/directory-xlsx.ts');
const csv=await import('../apps/web/src/order-document.ts');
const context:OrderDocumentContext={businessId:'biz',businessName:'@QA Мастерская',demo:false};
const step=(order:Order,action:OrderAction)=>applyOrderCommand(order,{businessId:order.businessId,orderId:order.id,expectedRevision:order.revision,opId:'op-'+order.revision,action});
const make=(price:number|null,qty=10000)=>createOrder({businessId:'biz',id:'0007',title:'=2+2;заказ',notes:'PRIVATE NOTE',clientId:'private-id',clientSnapshot:{businessId:'biz',clientId:'private-id',clientRevision:0,name:'Мария'},lines:[{id:'one',label:'=1+1;позиция',unit:'hour',quantityMilli:qty,unitPrice:price,unitCost:73123}]});
async function sheets(doc:OrderDocument){
 assert.ok(typeof xlsx.exportOrderDocumentXlsx==='function','Order document must export real XLSX');
 const book=await openDirectoryXlsx(xlsx.exportOrderDocumentXlsx(doc));
 assert.deepEqual(book.visibleSheets,['Итоги','Позиции']);
 const totals=book.readSheet('Итоги'),positions=book.readSheet('Позиции');assert.equal(totals.issues.length+positions.issues.length,0);
 return {totals,positions};
}
function csvRows(doc:OrderDocument){
 assert.ok(typeof csv.exportOrderDocumentCsv==='function','Order document must export CSV');
 const data=csv.exportOrderDocumentCsv(doc);assert.ok(data.startsWith('\ufeff'));assert.ok(data.endsWith('\r\n'));
 return parseDirectoryTable(new TextEncoder().encode(data),';');
}
const row=(rows:readonly string[][],name:string)=>{const found=rows.find(r=>r[0]===name);assert.ok(found,'Missing '+name);return found;};
const value=(rows:readonly string[][],name:string)=>row(rows,name)[1];
test('all three customer documents export same active positions, status, exact paid/refund due, literal identifiers and no private source data',async()=>{
 let order=step(make(10000),{type:'confirm'});order=step(order,{type:'receive',amount:50000});order=step(order,{type:'fulfill_line',lineId:'one',quantityMilli:4000});order=step(order,{type:'cancel_all'});
 const original=JSON.stringify(order);
 for(const kind of ['invoice','proposal','summary'] as const){
  const doc=buildOrderDocument(order,context,kind),{totals,positions}=await sheets(doc),table=csvRows(doc);
  assert.match(doc.text,/Стоимость заказа: 400,00 ₽/);assert.match(doc.text,/К возврату.*100,00 ₽/);assert.equal(doc.payable,null);
  assert.equal(value(totals.rows,'Документ'),doc.title);assert.equal(value(totals.rows,'Номер заказа'),'0007');assert.equal(totals.kinds[totals.rows.findIndex(r=>r[0]==='Номер заказа')][1],'text');
  assert.equal(value(totals.rows,'Заказ'),'=2+2;заказ');assert.equal(value(totals.rows,'Исполнитель'),'@QA Мастерская');assert.equal(value(totals.rows,'Получатель'),'Мария');
  assert.equal(value(totals.rows,'Версия заказа'),String(order.revision));assert.equal(value(totals.rows,'Статус'),'Выполнен частично');
  for(const [label,amount] of [['Стоимость заказа, ₽','400'],['Предоплата / оплата, записано получено, ₽','500'],['К возврату по локальным записям, ₽','100']]){
   assert.equal(value(totals.rows,label),amount);assert.equal(totals.kinds[totals.rows.findIndex(r=>r[0]===label)][1],'number');
  }
  assert.ok(totals.rows.some(r=>r.includes('Не к оплате: по локальным записям есть сумма к возврату.')));
  assert.deepEqual(positions.rows[1],['=1+1;позиция','4','ч','100','400']);assert.deepEqual(positions.kinds[1],['text','number','text','number','number']);
  assert.equal(value(table,'Документ'),doc.title);assert.equal(value(table,'Номер заказа'),"'0007");assert.equal(value(table,'Заказ'),"'=2+2;заказ");assert.equal(value(table,'Исполнитель'),"'@QA Мастерская");
  assert.equal(value(table,'Стоимость заказа, ₽'),'400,00');assert.equal(value(table,'К возврату по локальным записям, ₽'),'100,00');assert.deepEqual(row(table,"'=1+1;позиция").slice(1,5),['4','ч','100,00','400,00']);
  assert.doesNotMatch(JSON.stringify([totals.rows,positions.rows,table]),/PRIVATE NOTE|private-id|731[.,]23|Себестоимость/);
 }
 assert.equal(JSON.stringify(order),original);
});
test('due date, actual refund and no active positions retain the visible money distinctions',async()=>{
 let order=createOrder({businessId:'biz',id:'prepay',dueDate:'2027-01-03',lines:[{id:'one',label:'Работа',unit:'service',quantityMilli:1000,unitPrice:10000,unitCost:null}]});
 order=step(order,{type:'confirm'});order=step(order,{type:'receive',amount:5000});order=step(order,{type:'cancel_all'});order=step(order,{type:'refund',amount:5000});
 const doc=buildOrderDocument(order,context,'summary'),{totals,positions}=await sheets(doc),table=csvRows(doc);
 assert.equal(value(totals.rows,'Срок'),'2027-01-03');assert.equal(value(totals.rows,'Предоплата / оплата, записано получено, ₽'),'50');assert.equal(value(totals.rows,'Возвращено по записям, ₽'),'50');
 assert.ok(totals.rows.some(r=>r.includes('Нет действующих позиций.')));assert.ok(totals.rows.some(r=>r.includes('Заказ отменён — не к оплате.')));assert.equal(positions.rows.length,1);
 assert.equal(value(table,'Возвращено по записям, ₽'),'50,00');assert.ok(!totals.rows.some(r=>r[0]==='Осталось получить по локальным записям, ₽'));
});
test('act full/partial snapshots only confirmed selected quantities, unknown versus zero and no payment or due fields',async()=>{
 let order=step(createOrder({businessId:'biz',id:'act',title:'Монтаж',notes:'PRIVATE NOTE',lines:[
  {id:'full',label:'Полностью',unit:'hour',quantityMilli:1250,unitPrice:12345,unitCost:null},
  {id:'partial',label:'Частично',unit:'hour',quantityMilli:10000,unitPrice:10000,unitCost:1},
  {id:'unknown',label:'Неизвестная цена',unit:'hour',quantityMilli:2000,unitPrice:null,unitCost:null},
  {id:'zero',label:'Бесплатная',unit:'service',quantityMilli:1000,unitPrice:0,unitCost:null},
  {id:'none',label:'Не включать',unit:'hour',quantityMilli:1000,unitPrice:99999,unitCost:null},
 ]}),{type:'confirm'});
 for(const [lineId,quantityMilli] of [['full',1250],['partial',4000],['unknown',1000],['zero',1000]] as const)order=step(order,{type:'fulfill_line',lineId,quantityMilli});
 order=step(order,{type:'cancel_line',lineId:'partial',quantityMilli:6000});
 for(const [mode,lineIds,expected,total] of [
  ['full',['full','zero'],[['Полностью','1.25','ч','123.45','154.31'],['Бесплатная','1','услуга','0','0']],'154.31'],
  ['partial',['partial','unknown','zero'],[['Частично','4','ч','100','400'],['Неизвестная цена','1','ч','Цена уточняется','Цена уточняется'],['Бесплатная','1','услуга','0','0']],'Цена уточняется'],
 ] as const){
  const doc=buildOrderDocument(order,context,'act',{mode,lineIds});const {totals,positions}=await sheets(doc);const table=csvRows(doc);
  assert.deepEqual(positions.rows.slice(1),expected);assert.equal(value(totals.rows,'Итого за включённые работы, ₽'),total);
  assert.equal(value(table,'Итого за включённые работы, ₽'),total==='154.31'?'154,31':total);assert.equal(value(totals.rows,'Режим'),mode==='full'?'Только полностью выполненные позиции':'Фактически выполненные количества');
  assert.equal(positions.kinds.at(-1)?.at(-1),'number');assert.ok(totals.rows.some(r=>r.join(' ').includes('не требование платежа')));
  assert.doesNotMatch(JSON.stringify([totals.rows,positions.rows,table]),/Не включать|PRIVATE NOTE|Осталось получить|записано получено|К возврату по локальным записям/);
 }
});
test('table documents distinguish draft, unknown, free, precision-safe large decimals and exact current projection',async()=>{
 const huge=buildOrderDocument(step(make(Number.MAX_SAFE_INTEGER,1000),{type:'confirm'}),context,'invoice'),exact=await sheets(huge);
 assert.equal(value(exact.totals.rows,'Стоимость заказа, ₽'),'90071992547409.91');assert.equal(exact.positions.kinds[1][3],'text');assert.equal(value(csvRows(huge),'Стоимость заказа, ₽'),'90071992547409,91');
 const draft=buildOrderDocument(make(10000),context,'invoice'),unknown=buildOrderDocument(step(make(null),{type:'confirm'}),context,'invoice'),zero=buildOrderDocument(step(make(0),{type:'confirm'}),context,'invoice');
 for(const [doc,label,expected] of [[draft,'Предварительная стоимость, ₽','1000'],[unknown,'Стоимость заказа, ₽','Цена уточняется'],[zero,'Осталось получить по локальным записям, ₽','0']] as const){
  const {totals}=await sheets(doc);assert.equal(value(totals.rows,label),expected);assert.equal(value(csvRows(doc),label),expected==='1000'?'1000,00':expected==='0'?'0,00':expected);
 }
 assert.equal(draft.title,'Проект счёта');assert.equal(draft.payable,null);assert.equal(unknown.payable,null);assert.equal(zero.payable,0);
 assert.throws(()=>buildOrderDocument(make(10000),{...context,demo:true},'invoice'),/демо/i);
 const order=step(make(0),{type:'confirm'});assert.equal(orderDocumentCurrent(zero,order,context),true);
 assert.equal(orderDocumentCurrent({...zero,positions:zero.positions.map(r=>({...r,unitPrice:1}))},order,context),false);
});
test('all 1000 allowed positions survive CSV and XLSX, larger or oversized projection fails explicitly',async()=>{
 const order=createOrder({businessId:'biz',id:'long',title:'Многостраничный заказ',lines:Array.from({length:1000},(_,i)=>({id:'l'+i,label:'ДлиннаяСтрока'.repeat(12)+' END-'+i,unit:'piece',quantityMilli:1000,unitPrice:100,unitCost:null}))});
 const doc=buildOrderDocument(order,context,'proposal'),{positions}=await sheets(doc);assert.equal(positions.rows.length,1001);assert.match(positions.rows.at(-1)![0],/END-999$/);
 const result=csv.exportOrderDocumentCsv(doc);assert.equal([...result.matchAll(/END-\d+/g)].length,1000);assert.match(result,/END-999/);
 const tooMany={...doc,positions:[...doc.positions,doc.positions[0]]};assert.throws(()=>xlsx.exportOrderDocumentXlsx(tooMany),/предел|строк/i);assert.throws(()=>csv.exportOrderDocumentCsv(tooMany),/предел|строк/i);
 const tooLarge={...doc,positions:[{...doc.positions[0],label:'Ж'.repeat(2*1024*1024)}]};assert.throws(()=>xlsx.exportOrderDocumentXlsx(tooLarge),/предел|размер|XLSX/i);assert.throws(()=>csv.exportOrderDocumentCsv(tooLarge),/предел|размер/i);
});
