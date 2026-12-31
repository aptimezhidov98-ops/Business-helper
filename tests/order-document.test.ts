import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createOrder,applyOrderCommand,type Order,type OrderAction} from '../packages/domain/src/orders.ts';
import {buildOrderDocument,orderDocumentCurrent,type OrderDocumentContext} from '../apps/web/src/order-document.ts';

const business:OrderDocumentContext={businessId:'biz',businessName:'Булочная',demo:false};
const sourceClient={businessId:'biz',clientId:'private-id',clientRevision:2,name:'Мария'};
const base=()=>createOrder({businessId:'biz',id:'order-005',title:'Праздничный заказ',clientId:sourceClient.clientId,clientSnapshot:sourceClient,
 dueDate:'2027-01-03',notes:'PRIVATE INTERNAL COMMENT',lines:[
  {id:'one',label:'Торт',unit:'piece',quantityMilli:2000,unitPrice:150000,unitCost:73123,catalogSnapshot:{businessId:'biz',catalogId:'private-catalog',catalogVersion:1,name:'PRIVATE OLD CATALOG NAME',unit:'piece',unitPrice:400000,unitCost:33333}},
  {id:'two',label:'Капкейки',unit:'piece',quantityMilli:1000,unitPrice:50000,unitCost:12345}
 ]});
const act=(order:Order,action:OrderAction)=>applyOrderCommand(order,{businessId:order.businessId,orderId:order.id,expectedRevision:order.revision,opId:'op'+order.revision,action});

test('customer documents use stored recipient, negotiated prices and active quantities, never internal costs/comments',()=>{
 let order=act(base(),{type:'confirm'});
 order=act(order,{type:'receive',amount:100000});
 order=act(order,{type:'cancel_line',lineId:'one',quantityMilli:1000});
 const snapshot=JSON.stringify(order);
 for(const kind of ['invoice','proposal','summary'] as const){
  const doc=buildOrderDocument(order,business,kind);
  assert.match(doc.text,/Булочная/);assert.match(doc.text,/order-005/);assert.match(doc.text,/Мария/);assert.match(doc.text,/2027-01-03/);
  assert.match(doc.text,/Торт.*1 шт\./);assert.match(doc.text,/1 500,00 ₽/);assert.match(doc.text,/2 000,00 ₽/);
  assert.match(doc.text,/1 000,00 ₽/);assert.match(doc.text,/Предоплат|предоплат/);
  for(const secret of ['PRIVATE INTERNAL COMMENT','PRIVATE OLD CATALOG NAME','private-id','private-catalog','731,23','333,33','4 000,00','123,45','Себестоимость','Прибыль'])assert.ok(!doc.text.includes(secret),secret);
  assert.equal(doc.payable,100000);
 }
 assert.equal(JSON.stringify(order),snapshot);
});

test('draft, unknown price, zero, cancellation and money records do not become proof of payment',()=>{
 const draft=base(),d=buildOrderDocument(draft,business,'invoice');
 assert.match(d.text,/Проект счёта/);assert.equal(d.payable,null);
 let order=createOrder({businessId:'biz',id:'unknown',lines:[{id:'one',label:'Услуга',unit:'service',quantityMilli:1000,unitPrice:null,unitCost:0}]});
 order=act(order,{type:'confirm'});
 const unknown=buildOrderDocument(order,business,'invoice');
 assert.equal(unknown.payable,null);assert.match(unknown.text,/уточняется/i);assert.match(unknown.text,/не подтверждение оплаты/i);
 const zero=act(createOrder({businessId:'biz',id:'zero',lines:[{id:'one',label:'Бесплатная услуга',unit:'service',quantityMilli:1000,unitPrice:0,unitCost:null}]}),{type:'confirm'});
 assert.equal(buildOrderDocument(zero,business,'invoice').payable,0);
 assert.doesNotMatch(buildOrderDocument(zero,business,'invoice').text,/Оплачено/);
 let paid=act(base(),{type:'confirm'});
 paid=act(paid,{type:'receive',amount:100000});
 paid=act(paid,{type:'cancel_all'});
 const canceled=buildOrderDocument(paid,business,'invoice');
 assert.equal(canceled.payable,null);assert.match(canceled.text,/не к оплате/i);assert.match(canceled.text,/возврату.*1 000,00 ₽/i);assert.doesNotMatch(canceled.text,/Торт.*шт\./);
});

test('no demo or cross-business, legacy client never leaks id, current pin checks revision and seller',()=>{
 const order=base();
 assert.throws(()=>buildOrderDocument(order,{...business,demo:true},'invoice'),/демо/i);
 assert.throws(()=>buildOrderDocument(order,{...business,businessId:'other'},'summary'),/бизнес/i);
 const legacy=createOrder({businessId:'biz',id:'legacy',clientId:'secret-legacy-id',lines:[{id:'l',label:'Работа',unit:'piece',quantityMilli:1000,unitPrice:100,unitCost:null}]});
 const legacyDoc=buildOrderDocument(legacy,business,'summary');
 assert.match(legacyDoc.text,/Имя не сохранено/);assert.ok(!legacyDoc.text.includes('secret-legacy-id'));
 const doc=buildOrderDocument(order,business,'proposal');
 assert.equal(orderDocumentCurrent(doc,order,business),true);
 assert.equal(orderDocumentCurrent(doc,act(order,{type:'confirm'}),business),false);
 assert.equal(orderDocumentCurrent(doc,order,{...business,businessName:'Другое имя'}),false);
 assert.equal(orderDocumentCurrent(doc,legacy,business),false);
});

test('printing uses an isolated plain-text frame, not the surrounding order screen',async()=>{
 const {printOrderDocument}=await import('../apps/web/src/order-document.ts');
 const doc=buildOrderDocument(base(),business,'invoice');
 const pre={textContent:''},style={textContent:''};let printed=0,appended=0,removed=0;
 const target={title:'',head:{append:(x:unknown)=>assert.equal(x,style)},body:{replaceChildren:(x:unknown)=>assert.equal(x,pre)},
  createElement:(name:string)=>name==='pre'?pre:style};
 const printer={addEventListener:(name:string,cb:()=>void)=>{assert.equal(name,'afterprint');after=cb;},focus:()=>{},print:()=>{printed++;}};
 let after:()=>void=()=>{};
 const frame={title:'',style:{cssText:''},setAttribute:()=>{},contentDocument:target,contentWindow:printer,remove:()=>{removed++;}};
 const prior=Object.getOwnPropertyDescriptor(globalThis,'window');
 Object.defineProperty(globalThis,'window',{configurable:true,value:{document:{createElement:(name:string)=>{assert.equal(name,'iframe');return frame;},body:{append:(x:unknown)=>{assert.equal(x,frame);appended++;}}},setTimeout:()=>0}});
 try{
  printOrderDocument(doc);
  assert.equal(appended,1);assert.equal(printed,1);assert.equal(pre.textContent,doc.text);assert.equal(target.title,doc.title);
  assert.ok(!pre.textContent.includes('PRIVATE INTERNAL COMMENT'));
  after();assert.equal(removed,1);
 }finally{if(prior)Object.defineProperty(globalThis,'window',prior);else Reflect.deleteProperty(globalThis,'window');}
});

test('two actual IDB connections: a renamed workspace invalidates a document even when order revision is unchanged',async()=>{
 const {IDBFactory}=await import('fake-indexeddb');
 const {openLocalStore}=await import('../apps/web/src/local-store.ts');
 const {createWorkspace}=await import('../packages/domain/src/workspace.ts');
 const f=new IDBFactory(),a=await openLocalStore(f,'document-rename'),b=await openLocalStore(f,'document-rename');
 try{
  await a.updateState(s=>createWorkspace(s,'biz','Старое название','retail'));
  const order=await a.createLocalOrder({businessId:'biz',id:'order',lines:[{id:'one',label:'Тест',unit:'piece',quantityMilli:1000,unitPrice:50000,unitCost:null}]},'create');
  const staleContext:OrderDocumentContext={businessId:'biz',businessName:'Старое название',demo:false};
  const doc=buildOrderDocument(order,staleContext,'invoice');
  const current=await b.readState();
  await b.replaceState(current.revision,{...current.state,workspace:{...current.state.workspace!,name:'Новое название'}});
  // The old A2.5 read and predicate previously missed the independent workspace update.
  const legacy=await a.readLocalOrder(order.id);
  assert.deepEqual(legacy,order);
  assert.equal(orderDocumentCurrent(doc,legacy!,staleContext),true);
  const observed=await a.readLocalOrderDocumentSnapshot(order.id);
  assert.equal(observed.businessId,'biz');
  assert.equal(observed.businessName,'Новое название');
  assert.deepEqual(observed.order,order);
  const {orderDocumentObservationCurrent}=await import('../apps/web/src/order-document.ts');
  assert.equal(orderDocumentObservationCurrent(doc,observed,staleContext),false);
  const liveContext={...staleContext,businessName:'Новое название'};
  const refreshed=buildOrderDocument(observed.order!,liveContext,'invoice');
  assert.equal(orderDocumentObservationCurrent(refreshed,observed,liveContext),true);
  assert.match(refreshed.text,/Новое название/);
  assert.doesNotMatch(refreshed.text,/Старое название/);
  // Read-only observation has not advanced either order or settings.
  assert.equal((await a.readState()).revision,current.revision+1);
  assert.deepEqual(await a.readLocalOrder(order.id),order);
 }finally{a.close();b.close();}
});

test('same id and revision from a different restored history cannot prove the previously viewed customer document',()=>{
 const first=base(),replacement=createOrder({businessId:first.businessId,id:first.id,title:'Иное содержимое',lines:[{id:'one',label:'Другая позиция',unit:'piece',quantityMilli:1000,unitPrice:10,unitCost:null}]});
 assert.equal(first.revision,replacement.revision);
 const doc=buildOrderDocument(first,business,'invoice');
 assert.equal(orderDocumentCurrent(doc,replacement,business),false);
});

test('completion act selects only confirmed fulfillment, with strict full-line mode and exact local amounts',()=>{
 let order=act(createOrder({businessId:'biz',id:'work',title:'Монтаж',notes:'PRIVATE INTERNAL',lines:[
  {id:'full',label:'Установка',unit:'service',quantityMilli:1000,unitPrice:10000,unitCost:73123},
  {id:'partial',label:'Настройка',unit:'hour',quantityMilli:2000,unitPrice:12345,unitCost:2000},
  {id:'closed',label:'Доставка',unit:'piece',quantityMilli:10000,unitPrice:10000,unitCost:null},
  {id:'waiting',label:'Неисполненная работа',unit:'service',quantityMilli:1000,unitPrice:70000,unitCost:null},
  {id:'cancelled',label:'Отменённая работа',unit:'service',quantityMilli:1000,unitPrice:50000,unitCost:null},
  {id:'unknown',label:'Цена неизвестна',unit:'hour',quantityMilli:2000,unitPrice:null,unitCost:1},
  {id:'free',label:'Бесплатная работа',unit:'service',quantityMilli:1000,unitPrice:0,unitCost:null}
 ]}),{type:'confirm'});
 for(const [lineId,quantityMilli] of [['full',1000],['partial',1250],['closed',4000],['unknown',1000],['free',1000]] as const)order=act(order,{type:'fulfill_line',lineId,quantityMilli});
 for(const [lineId,quantityMilli] of [['closed',6000],['cancelled',1000]] as const)order=act(order,{type:'cancel_line',lineId,quantityMilli});
 const before=JSON.stringify(order);
 const partial=buildOrderDocument(order,business,'act',{mode:'partial',lineIds:['closed','full','partial']});
 assert.match(partial.title,/Акт выполненных работ/);
 assert.match(partial.text,/Установка — 1 услуга × 100,00 ₽ = 100,00 ₽/);
 assert.match(partial.text,/Настройка — 1,25 ч × 123,45 ₽ = 154,31 ₽/);
 assert.match(partial.text,/Доставка — 4 шт\. × 100,00 ₽ = 400,00 ₽/);
 assert.match(partial.text,/Итого.*654,31 ₽/);
 assert.doesNotMatch(partial.text,/Неисполненная работа|Отменённая работа|Цена неизвестна|Бесплатная работа|PRIVATE INTERNAL|731,23|Получено|Осталось получить/);
 assert.equal(partial.payable,null);
 assert.match(partial.text,/не подтверждение оплаты/i);
 assert.match(partial.text,/не.*официальн/i);
 assert.match(partial.text,/на дату|на момент|на текущую версию/i);
 const full=buildOrderDocument(order,business,'act',{mode:'full',lineIds:['full','free']});
 assert.match(full.text,/Установка/);assert.match(full.text,/Бесплатная работа.*0,00 ₽/);
 assert.match(full.text,/Итого.*100,00 ₽/);assert.doesNotMatch(full.text,/Настройка|Доставка/);
 for(const id of ['partial','closed','waiting','cancelled','unknown'])assert.throws(()=>buildOrderDocument(order,business,'act',{mode:'full',lineIds:[id]}),/выполн/i);
 const unknown=buildOrderDocument(order,business,'act',{mode:'partial',lineIds:['full','unknown']});
 assert.match(unknown.text,/Цена неизвестна.*Цена уточняется/);
 assert.match(unknown.text,/Итого.*Цена уточняется/);assert.equal(unknown.payable,null);
 assert.throws(()=>buildOrderDocument(order,business,'act',{mode:'partial',lineIds:[]}),/выберите|позици/i);
 for(const ids of [['ghost'],['waiting'],['cancelled'],['full','full']])assert.throws(()=>buildOrderDocument(order,business,'act',{mode:'partial',lineIds:ids}),/позици|выполн/i);
 assert.throws(()=>buildOrderDocument(base(),business,'act',{mode:'partial',lineIds:['one']}),/выполн|подтвержд/i);
 assert.throws(()=>buildOrderDocument(order,business,'act'),/выберите|режим|позици/i);
 assert.equal(JSON.stringify(order),before);
 assert.equal(orderDocumentCurrent(partial,order,business),true);
 assert.equal(orderDocumentCurrent(partial,act(order,{type:'fulfill_line',lineId:'partial',quantityMilli:750}),business),false);
 // A valid restored history can reuse revision and ID. Exact content must still agree.
 const substituted={...order,lines:order.lines.map(line=>line.id==='partial'?{...line,fulfilledMilli:1000}:line)};
 assert.equal(orderDocumentCurrent(partial,substituted,business),false);
});

test('discounted active and fulfilled document positions reconcile original price, gross, discount and net',async()=>{
 const {discountBasisForOrder,quoteSelectedDiscounts}=await import('../packages/domain/src/loyalty-discount.ts');const {exportOrderDocumentCsv}=await import('../apps/web/src/order-document.ts');const {exportOrderDocumentXlsx}=await import('../apps/web/src/directory-xlsx.ts');const XLSX=await import('xlsx');
 const d=createOrder({businessId:'biz',id:'discount-doc',lines:[{id:'one',label:'QA',unit:'kg',quantityMilli:1000,unitPrice:101,unitCost:50}]});const quote=quoteSelectedDiscounts(discountBasisForOrder(d),[{opId:'rule',rule:{businessId:'biz',id:'discount',revision:0,name:'QA',active:true,kind:'ordinary',clientId:null,promoCode:null,scope:{kind:'all'},amount:{kind:'fixed',kopecks:34},activeFrom:null,activeThrough:null,minimumKopecks:0,maxDiscountKopecks:null,order:0,stackWith:[]}}],{asOfDay:'2027-01-02',selected:[{id:'discount',revision:0}],promoCode:null,capKopecks:null});let o=act(d,{type:'confirm',discount:{quote,ruleRevision:1}});o=act(o,{type:'fulfill_line',lineId:'one',quantityMilli:667});o=act(o,{type:'cancel_line',lineId:'one',quantityMilli:333});
 for(const kind of ['invoice','proposal','summary','act'] as const){const doc=buildOrderDocument(o,business,kind,kind==='act'?{mode:'partial',lineIds:['one']}:undefined);assert.deepEqual(doc.positions.map(p=>[p.unitPrice,p.gross,p.discount,p.total]),[[101,67,23,44]]);assert.match(doc.text,/Скидка:/i);assert.match(exportOrderDocumentCsv(doc),/"До скидки, ₽";"Скидка, ₽";"Сумма, ₽"/);const wb=XLSX.read(exportOrderDocumentXlsx(doc),{type:'array'});const rows=XLSX.utils.sheet_to_json(wb.Sheets['Позиции'],{header:1}) as unknown[][];assert.deepEqual(rows[1].slice(3),[1.01,0.67,0.23,0.44]);}
});
