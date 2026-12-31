import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createOrder,applyOrderCommand,type Order,type OrderAction} from '../packages/domain/src/orders.ts';
import {buildOrderDocument,type OrderDocument,type OrderDocumentContext} from '../apps/web/src/order-document.ts';
import {readPdfText} from './pdf-text.ts';
const lib=await import('../apps/web/src/order-pdf.ts').catch(e=>{if((e as NodeJS.ErrnoException).code==='ERR_MODULE_NOT_FOUND'&&String(e).includes('/order-pdf.ts'))return null;throw e;});
const context:OrderDocumentContext={businessId:'biz',businessName:'Булочная Ёлка',demo:false};
const act=(order:Order,action:OrderAction)=>applyOrderCommand(order,{businessId:order.businessId,orderId:order.id,expectedRevision:order.revision,opId:'op'+order.revision,action});
const norm=(s:string)=>s.replace(/\s+/gu,' ').trim();
async function pdf(doc:OrderDocument){
 assert.ok(lib&&typeof lib.exportOrderDocumentPdf==='function','Order document must generate real PDF bytes.');
 const font=new Uint8Array(await readFile(new URL('../apps/web/src/assets/NotoSans-Regular.ttf',import.meta.url)));
 const result=readPdfText(lib.exportOrderDocumentPdf(doc,font));
 assert.ok(result.text.includes('Версия заказа: '+doc.revision));
 // All existing template lines appear, in order, even after line wrapping.
 let rest=norm(result.text);
 for(const line of doc.text.split('\n').filter(Boolean)){const target=norm(line),start=rest.indexOf(target);assert.ok(start>=0,'Missing or changed template line: '+line);rest=rest.slice(start+target.length);}
 return result;
}
test('real order PDF preserves each existing customer template and exact amounts, without internal information',async()=>{
 const client={businessId:'biz',clientId:'private-id',clientRevision:2,name:'Мария'};
 let order=createOrder({businessId:'biz',id:'order-005',title:'Праздничный заказ',clientId:client.clientId,clientSnapshot:client,dueDate:'2027-01-03',notes:'PRIVATE INTERNAL COMMENT',lines:[
  {id:'one',label:'<b>Торт</b>',unit:'piece',quantityMilli:2000,unitPrice:150001,unitCost:73123,catalogSnapshot:{businessId:'biz',catalogId:'private-catalog',catalogVersion:1,name:'PRIVATE OLD CATALOG NAME',unit:'piece',unitPrice:400000,unitCost:33333}},
  {id:'two',label:'Капкейки',unit:'piece',quantityMilli:1000,unitPrice:50001,unitCost:12345}]});
 order=act(order,{type:'confirm'});order=act(order,{type:'receive',amount:100001});order=act(order,{type:'cancel_line',lineId:'one',quantityMilli:1000});
 const before=JSON.stringify(order);
 for(const kind of ['invoice','proposal','summary'] as const){
  const doc=buildOrderDocument(order,context,kind),result=await pdf(doc);
  assert.ok(result.text.includes(doc.title)&&result.text.includes('Мария')&&result.text.includes('2027-01-03')&&result.text.includes('2 000,02 ₽')&&result.text.includes('Осталось получить по локальным записям: 1 000,01 ₽'));
  for(const secret of ['PRIVATE INTERNAL COMMENT','PRIVATE OLD CATALOG NAME','private-id','private-catalog','731,23','333,33','4 000,00','123,45','Себестоимость'])assert.ok(!result.text.includes(secret),secret);
 }
 assert.equal(JSON.stringify(order),before);
});
test('draft unknown and zero, cancellation and pending refund are not mistaken for payable or proof of payment',async()=>{
 const make=(price:number|null)=>createOrder({businessId:'biz',id:'order',title:'Работа',lines:[{id:'one',label:'Работа',unit:'service',quantityMilli:1000,unitPrice:price,unitCost:0}]});
 const draft=await pdf(buildOrderDocument(make(null),context,'invoice'));assert.ok(draft.text.includes('Проект счёта')&&draft.text.includes('Цена уточняется')&&draft.text.includes('сумма к оплате не определена'));
 const zero=await pdf(buildOrderDocument(act(make(0),{type:'confirm'}),context,'invoice'));assert.ok(zero.text.includes('0,00 ₽')&&!zero.text.includes('Оплачено'));
 const canceled=act(act(act(make(100001),{type:'confirm'}),{type:'receive',amount:50001}),{type:'cancel_all'});
 const result=await pdf(buildOrderDocument(canceled,context,'summary'));assert.match(result.text,/К возврату по локальным записям: 500,01 ₽/);assert.match(result.text,/Заказ отменён — не к оплате/);
});
test('multipage order PDF includes all 1000 long positions and explicit unsupported glyph error',async()=>{
 const long='ДлиннаяСтрока'.repeat(12);
 const order=createOrder({businessId:'biz',id:'order-long',title:'Многостраничный заказ',lines:Array.from({length:1000},(_,i)=>({id:'l'+i,label:long+' END-'+i,unit:'piece' as const,quantityMilli:1000,unitPrice:1,unitCost:null}))});
 const doc=buildOrderDocument(order,context,'proposal');
 assert.ok(lib);const font=new Uint8Array(await readFile(new URL('../apps/web/src/assets/NotoSans-Regular.ttf',import.meta.url)));
 const result=readPdfText(lib.exportOrderDocumentPdf(doc,font));assert.ok(result.pages>10);
 const markers=[...result.text.matchAll(/\bEND-(\d+)\b/g)].map(m=>Number(m[1]));assert.deepEqual(markers,Array.from({length:1000},(_,i)=>i));
 assert.match(result.text,/Предварительная стоимость: 10,00 ₽/);assert.ok(result.text.includes('Страница '+result.pages));
 const unsupported=buildOrderDocument(createOrder({businessId:'biz',id:'emoji',title:'Работа 😀',lines:[{id:'l',label:'Работа',unit:'piece',quantityMilli:1000,unitPrice:1,unitCost:null}]}),context,'summary');
 assert.throws(()=>lib.exportOrderDocumentPdf(unsupported,font),/U\+1F600.*текст/i);
});

test('actual act PDF preserves fulfilled quantities, explicitly unknown price, 0-price completed work and a single revision marker',async()=>{
 let order=act(createOrder({businessId:'biz',id:'act-unknown',title:'Монтаж',notes:'PRIVATE INTERNAL',lines:[
  {id:'unknown',label:'Наладка',unit:'hour',quantityMilli:2000,unitPrice:null,unitCost:73123},
  {id:'free',label:'Осмотр',unit:'service',quantityMilli:1000,unitPrice:0,unitCost:12345},
  {id:'waiting',label:'Ожидание',unit:'service',quantityMilli:1000,unitPrice:50000,unitCost:null}
 ]}),{type:'confirm'});
 order=act(order,{type:'fulfill_line',lineId:'unknown',quantityMilli:1250});order=act(order,{type:'cancel_line',lineId:'unknown',quantityMilli:750});
 order=act(order,{type:'fulfill_line',lineId:'free',quantityMilli:1000});
 const before=JSON.stringify(order);
 const doc=buildOrderDocument(order,context,'act',{mode:'partial',lineIds:['unknown','free']});
 const result=await pdf(doc);
 assert.match(result.text,/Наладка — 1,25 ч × Цена уточняется = Цена уточняется/);
 assert.match(result.text,/Осмотр — 1 услуга × 0,00 ₽ = 0,00 ₽/);
 assert.match(result.text,/Итого за включённые работы: Цена уточняется/);
 assert.equal(result.text.split('Версия заказа: '+order.revision).length-1,1);
 assert.doesNotMatch(result.text,/Ожидание|PRIVATE INTERNAL|731,23|123,45|Осталось получить/);
 assert.equal(JSON.stringify(order),before);
});
