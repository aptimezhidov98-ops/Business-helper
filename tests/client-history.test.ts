import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {registerHooks} from 'node:module';
import {fileURLToPath} from 'node:url';
import {setImmediate as tick} from 'node:timers/promises';
import {transformWithOxc} from 'vite';
import {isValidElement} from 'react';
import {IDBFactory} from 'fake-indexeddb';
import {openLocalStore,type LocalStore} from '../apps/web/src/local-store.ts';
import {createWorkspace} from '../packages/domain/src/workspace.ts';
import {snapshotClient} from '../packages/domain/src/clients.ts';
import type {Order,OrderAction} from '../packages/domain/src/orders.ts';
import * as view from '../apps/web/src/directory-view.ts';
import {ORDER_CHANNEL} from '../apps/web/src/order-view.ts';

const biz='biz',aName='QA Анна новая',bName='QA Другой клиент',archiveTitle='QA Архивный возврат',unknownTitle='QA Неизвестная цена',zeroTitle='QA Нулевая цена',legacyTitle='QA Старая ссылка',saleTitle='QA Позднее привязана продажа',otherTitle='QA Чужой заказ',anonTitle='QA Анонимный заказ',relinkedTitle='QA Перенесён другому клиенту';
async function fixture(label='QA'){
 const store=await openLocalStore(new IDBFactory(),label);await store.updateState(s=>createWorkspace(s,biz,label,'universal'));
 const a=await store.createLocalClient({businessId:biz,id:'a',name:'QA Анна прежняя',phone:'89991234567'},'client-a'),b=await store.createLocalClient({businessId:biz,id:'b',name:bName,phone:'89991234567'},'client-b');
 const line=(price:number|null=1000,quantityMilli=1000)=>[{id:'line',label:'QA',unit:'piece' as const,quantityMilli,unitPrice:price,unitCost:500}];
 const act=(order:Order,opId:string,action:OrderAction)=>store.applyLocalOrder({businessId:biz,orderId:order.id,opId,expectedRevision:order.revision,action});
 const input=(id:string,title:string,price:number|null=1000,quantity=1000)=>({businessId:biz,id,title:label+' '+title,lines:line(price,quantity)});
 const oldA=snapshotClient(a,biz),snapB=snapshotClient(b,biz);
 let archive=await store.createLocalOrder({...input('archive',archiveTitle,1000,2000),clientId:a.id,clientSnapshot:oldA,createdAt:'2026-12-20T12:00:00.000Z',dueDate:'2026-12-22'},'archive-create');
 archive=await act(archive,'archive-confirm',{type:'confirm'});archive=await act(archive,'archive-pay',{type:'receive',amount:1500});archive=await act(archive,'archive-deliver',{type:'fulfill_line',lineId:'line',quantityMilli:1000});archive=await act(archive,'archive-cancel',{type:'cancel_all'});archive=await act(archive,'archive-hide',{type:'set_archived',archived:true,acknowledgedObligations:{remainingDue:0,refundDue:500}});
 const renamed=await store.updateLocalClient({businessId:biz,id:a.id,name:aName,phone:a.phone,contact:a.contact,note:a.note},a.revision,'rename'),snapA=snapshotClient(renamed,biz);
 const unknown=await store.createLocalOrder({...input('unknown',unknownTitle,null),clientId:a.id,clientSnapshot:snapA,createdAt:'2026-12-21T12:00:00.000Z'},'unknown-create');await act(unknown,'unknown-confirm',{type:'confirm'});
 await store.createLocalOrder({...input('zero',zeroTitle,0),clientId:a.id,clientSnapshot:snapA,createdAt:'2026-12-22T12:00:00.000Z'},'zero-create');
 await store.createLocalOrder({...input('legacy',legacyTitle),clientId:a.id},'legacy-create');
 await store.createLocalOrder({...input('other',otherTitle),clientId:b.id,clientSnapshot:snapB},'other-create');
 await store.createLocalOrder(input('anonymous',anonTitle),'anon-create');
 let sale=await store.completeLocalQuickSale({...input('sale',saleTitle),createdAt:'2026-12-23T12:00:00.000Z'},'sale-create',400);
 sale=await act(sale,'sale-link',{type:'set_details',title:sale.title,dueDate:sale.dueDate,notes:sale.notes,clientId:a.id,clientSnapshot:snapA});
 const relink=await store.createLocalOrder({...input('relinked',relinkedTitle),clientId:a.id,clientSnapshot:snapA},'relink-create');
 await act(relink,'relink-other',{type:'set_details',title:relink.title,dueDate:relink.dueDate,notes:relink.notes,clientId:b.id,clientSnapshot:snapB});
 return {store,a:renamed,b,archive,sale,act};
}
test('client history uses current exact link only, retains archived facts and original name, separates legacy IDs and never writes',async()=>{
 const f=await fixture();try{
  const before=await f.store.exportBackup(7);
  const a=await view.readClientOrderHistory(f.store,biz,'a');
  assert.equal(a.client.name,aName);assert.deepEqual(a.linked.map(row=>row.order.id),['sale','zero','unknown','archive']);assert.deepEqual(a.unverified.map(order=>order.id),['legacy']);
  const archive=a.linked.find(r=>r.order.id==='archive')!;assert.equal(archive.order.clientSnapshot?.name,'QA Анна прежняя');assert.equal(archive.order.archived,true);assert.equal(archive.summary.total,1000);assert.equal(archive.summary.received,1500);assert.equal(archive.summary.refundDue,500);assert.equal(archive.summary.refunded,0);
  assert.equal(a.linked.find(r=>r.order.id==='unknown')?.summary.total,null);assert.equal(a.linked.find(r=>r.order.id==='unknown')?.summary.remainingDue,null);assert.equal(a.linked.find(r=>r.order.id==='zero')?.summary.total,0);
  assert.equal(a.linked.find(r=>r.order.id==='sale')?.summary.remainingDue,600);assert.equal(a.linked.find(r=>r.order.id==='sale')?.summary.received,400);
  const b=await view.readClientOrderHistory(f.store,biz,'b');assert.deepEqual(b.linked.map(r=>r.order.id),['other','relinked']);assert.deepEqual(b.unverified,[]);
  await assert.rejects(view.readClientOrderHistory(f.store,'foreign','a'),/бизнес/i);await assert.rejects(view.readClientOrderHistory(f.store,biz,'missing'),/клиент/i);
  const foreign={...f.store,listLocalOrders:async()=>[{...f.archive,businessId:'other'}]};await assert.rejects(view.readClientOrderHistory(foreign,biz,'a'),/бизнес/i);
  assert.deepEqual(await f.store.exportBackup(7),before);
 }finally{f.store.close();}
});

async function loadPanel(){
 const url=new URL('../apps/web/src/DirectoryPanel.tsx',import.meta.url),{code}=await transformWithOxc(await readFile(url,'utf8'),fileURLToPath(url),{jsx:{runtime:'automatic'}});
 const hooks=registerHooks({resolve(specifier,context,next){return context.parentURL===url.href&&['react','./DirectoryCsvPanel.tsx'].includes(specifier)?{url:import.meta.url,shortCircuit:true}:next(specifier,context);},load(u,context,next){return u===url.href?{format:'module',source:code,shortCircuit:true}:next(u,context);}});
 try{return (await import('../apps/web/src/DirectoryPanel.tsx')).DirectoryPanel;}finally{hooks.deregister();}
}
export const DirectoryCsvPanel=()=>null; // Not mounted by these history tests.
type Slot={value?:unknown;deps?:readonly unknown[];cleanup?:()=>void};let slots:Slot[]=[],index=0,effects:(()=>void)[]=[];
function slot():Slot{return slots[index++]??(slots[index-1]={});}
export function useState<T>(initial:T){const current=slot();if(!Object.hasOwn(current,'value'))current.value=initial;return [current.value,(next:T|((previous:T)=>T))=>{current.value=typeof next==='function'?(next as (previous:T)=>T)(current.value as T):next;}];}
export function useRef<T>(initial:T){const current=slot();return current.value??(current.value={current:initial});}
export function useEffect(effect:()=>void|(()=>void),deps:readonly unknown[]){const current=slot();if(!current.deps||deps.some((value,i)=>!Object.is(value,current.deps![i]))||deps.length!==current.deps.length){current.deps=deps;effects.push(()=>{current.cleanup?.();const cleanup=effect();current.cleanup=typeof cleanup==='function'?cleanup:undefined;});}}
export const useLayoutEffect=useEffect;
type Node={type:unknown;props:Record<string,unknown>};function nodes(value:unknown):Node[]{if(Array.isArray(value))return value.flatMap(nodes);if(!isValidElement<Record<string,unknown>>(value))return [];return [value,...nodes(value.props.children)];}
function text(value:unknown):string{return typeof value==='string'?value:typeof value==='number'?String(value):Array.isArray(value)?value.map(text).join(''):isValidElement<Record<string,unknown>>(value)?text(value.props.children):'';}
let visible:Node[]=[],component:()=>unknown;
function render(){index=0;effects=[];visible=nodes(component());for(const effect of effects)effect();}
function button(label:string){return visible.find(n=>n.type==='button'&&(n.props['aria-label']===label||text(n.props.children)===label));}
function click(label:string){const n=button(label);assert.ok(n,'missing '+label);assert.notEqual(n.props.disabled,true);(n.props.onClick as ()=>void)();}
function has(label:string){return visible.some(node=>text(node.props.children).includes(label));}
function card(label:string){const node=visible.find(node=>node.type==='article'&&text(node.props.children).includes(label));return node?text(node.props.children):'';}
async function until(check:()=>boolean){const deadline=Date.now()+2000;do{render();if(check())return;await tick();}while(Date.now()<deadline);assert.fail('Client history predicate not reached');}
async function host(real:LocalStore){
 const Panel=await loadPanel();let store=real,businessId=biz,demo=false,kind:'client'|'catalog'='client';const listeners=new Map<string,Set<()=>void>>(),channels=new Map<string,Set<(data:unknown)=>void>>();
 class Channel{onmessage:((event:{data:unknown})=>void)|null=null;private readonly receive=(data:unknown)=>this.onmessage?.({data});private name:string;constructor(name:string){this.name=name;if(!channels.has(name))channels.set(name,new Set());channels.get(name)!.add(this.receive);}close(){channels.get(this.name)?.delete(this.receive);}}
 const originalBC=globalThis.BroadcastChannel;Object.assign(globalThis,{BroadcastChannel:Channel,window:{BroadcastChannel:Channel,addEventListener(type:string,handler:()=>void){if(!listeners.has(type))listeners.set(type,new Set());listeners.get(type)!.add(handler);},removeEventListener(type:string,handler:()=>void){listeners.get(type)?.delete(handler);},confirm(){return true;}}});
 slots=[];component=()=>Panel({store,businessId,kind,profile:'universal',demo,demoEntries:[],parentBusy:false,isParentBusy:()=>false,onDemoEntry(){},onInteractionState(){}});
 return {store(value:LocalStore){store=value;},context(value:string,isDemo=false,nextKind:'client'|'catalog'='client'){businessId=value;demo=isDemo;kind=nextKind;},notify(name:string,data:unknown){channels.get(name)?.forEach(f=>f(data));},focus(){listeners.get('focus')?.forEach(f=>f());},close(){for(const item of slots)item.cleanup?.();Reflect.deleteProperty(globalThis,'window');globalThis.BroadcastChannel=originalBC;}};
}
test('actual client card history shows exact records, unknown vs zero, archived refund and confirmed debt; refresh reflects real payment and close writes nothing',async()=>{
 const f=await fixture(),h=await host(f.store);
 try{
  const before=await f.store.exportBackup(7);await until(()=>has(aName)&&has(bName));
  click('История заказов: '+aName);await until(()=>has('История заказов')&&has(archiveTitle)&&has(saleTitle));
  assert.ok(card(archiveTitle).includes('Архив')&&card(archiveTitle).includes('QA Анна прежняя')&&card(archiveTitle).includes('15,00 ₽')&&card(archiveTitle).includes('Нужно вернуть: 5,00 ₽'));
  assert.ok(card(unknownTitle).includes('Неизвестно'));assert.ok(card(zeroTitle).includes('0,00 ₽')&&card(zeroTitle).includes('Черновик')&&!card(zeroTitle).includes('Осталось получить'));
  assert.ok(card(saleTitle).includes('Осталось получить: 6,00 ₽'));assert.ok(has('Неподтверждённые ссылки')&&has(legacyTitle));assert.ok(!has(otherTitle)&&!has(anonTitle)&&!has(relinkedTitle));
  assert.deepEqual(await f.store.exportBackup(7),before);
  await f.act(f.sale,'sale-pay-late',{type:'receive',amount:600});const paid=await f.store.exportBackup(7);h.notify(ORDER_CHANNEL,{businessId:biz});await until(()=>card(saleTitle).includes('Осталось получить: 0,00 ₽'));
  assert.deepEqual(await f.store.exportBackup(7),paid);click('К клиентам');await until(()=>has(aName)&&has(bName)&&!has(saleTitle));click('История заказов: '+bName);await until(()=>has(otherTitle)&&has(relinkedTitle));assert.equal(has(archiveTitle),false);assert.equal(has(saleTitle),false);
  assert.deepEqual(await f.store.exportBackup(7),paid);
 }finally{h.close();f.store.close();}
});
test('retired history read after changing clients, store and error never displays stale or false empty results',async()=>{
 const f=await fixture('ALPHA'),g=await fixture('BETA');let hold=false,fail=false,reads=0,release=()=>{};const delayed=new Promise<void>(ok=>release=ok);
 const proxy={...f.store,listLocalOrders:async()=>{reads++;const rows=await f.store.listLocalOrders();if(hold)await delayed;if(fail)throw Error('QA read failure');return rows;}};
 const h=await host(proxy);
 try{
  await until(()=>has(aName)&&has(bName));hold=true;click('История заказов: '+aName);await until(()=>reads===1&&has('Загружаем историю'));const oldBack=button('К клиентам')!;click('К клиентам');await until(()=>has(aName)&&has(bName));hold=false;
  click('История заказов: '+bName);await until(()=>has('ALPHA '+otherTitle));(oldBack.props.onClick as ()=>void)();render();assert.equal(has('ALPHA '+otherTitle),true);
  release();await tick();render();assert.equal(has('ALPHA '+archiveTitle),false);
  const oldRefresh=button('Обновить историю')!;h.store(g.store);render();assert.ok(!has('ALPHA '+otherTitle)&&!has('ALPHA '+archiveTitle));await until(()=>has(aName)&&has(bName)&&!!button('История заказов: '+aName));
  (oldRefresh.props.onClick as ()=>void)();render();assert.equal(reads,2);click('История заказов: '+aName);await until(()=>has('BETA '+archiveTitle));assert.ok(!has('ALPHA '+archiveTitle));
  click('К клиентам');h.store(proxy);await until(()=>!!button('История заказов: '+aName));fail=true;click('История заказов: '+aName);await until(()=>has('История заказов не подтверждена')&&has('QA read failure'));assert.ok(!has('ALPHA '+archiveTitle)&&!has('BETA '+archiveTitle)&&!has('Связанных заказов пока нет'));
  fail=false;click('Обновить историю');await until(()=>has('ALPHA '+archiveTitle));h.context('other',true);render();assert.ok(!has('ALPHA '+archiveTitle)&&!has('BETA '+archiveTitle));
 }finally{release();h.close();f.store.close();g.store.close();}
});

test('workspace restore refreshes the client list with history; old row buttons retire before replacement list and do not reopen after it',async()=>{
 const f=await fixture('BEFORE'),replacement=await openLocalStore(new IDBFactory(),'replacement'),replacementName='QA Восстановленная карточка';
 await replacement.updateState(s=>createWorkspace(s,biz,'QA restored','universal'));await replacement.createLocalClient({businessId:biz,id:'a',name:replacementName,phone:'89991234567'},'replacement-a');
 let hold=false,listCalls=0,release=()=>{};const delayed=new Promise<void>(ok=>release=ok);
 const proxy={...f.store,listLocalClients:async()=>{listCalls++;const rows=await f.store.listLocalClients();if(hold)await delayed;return rows;}},h=await host(proxy);
 try{
  await until(()=>!!button('История заказов: '+aName)&&!!button('История заказов: '+bName));
  const oldHistory=button('История заказов: '+aName)!,oldEdit=button('Изменить: '+aName)!,removed=button('История заказов: '+bName)!;
  click('История заказов: '+aName);await until(()=>has('BEFORE '+archiveTitle));const previousReads=listCalls;
  const source=await replacement.exportBackup(3);await f.store.restoreBackup(source,await f.store.previewBackup(source));const restored=await f.store.exportBackup(3);
  hold=true;h.notify('business-helper-local',{revision:restored.revision});
  await until(()=>has(replacementName)&&has('Связанных заказов пока нет'));
  click('К клиентам');render();assert.equal(has(aName),false,'retired client list visible after restore');assert.equal(has(bName),false);
  assert.ok(listCalls>previousReads,'workspace broadcast must refresh directory too');
  for(const node of [oldHistory,oldEdit,removed]){(node.props.onClick as ()=>void)();render();assert.ok(!has('История заказов')&&!has('Изменить клиента'),'stale row opened an action during refresh');}
  release();hold=false;await until(()=>!!button('История заказов: '+replacementName));assert.ok(!has(aName)&&!has(bName));
  for(const node of [oldHistory,oldEdit,removed]){(node.props.onClick as ()=>void)();render();assert.ok(!has('Изменить клиента')&&!has('Связанных заказов пока нет'),'stale row reopened after refresh');}
  click('История заказов: '+replacementName);await until(()=>has(replacementName)&&has('Связанных заказов пока нет'));click('К клиентам');await until(()=>!!button('Изменить: '+replacementName));
  assert.deepEqual(await f.store.exportBackup(3),restored);
  // A normal workspace update while editing is not a request to discard a draft.
  click('Изменить: '+replacementName);await until(()=>has('Изменить клиента'));
  const nameInput=visible.find(node=>node.type==='input'&&node.props.value===replacementName)!;assert.ok(nameInput);
  (nameInput.props.onChange as (e:unknown)=>void)({target:{value:'QA Несохранённое имя'}});render();
  const oldCalls=listCalls;h.notify('business-helper-local',{revision:restored.revision});await until(()=>listCalls>oldCalls&&visible.some(node=>node.type==='input'&&node.props.value==='QA Несохранённое имя'));
  await tick();render();assert.ok(has('Изменить клиента')&&visible.some(node=>node.type==='input'&&node.props.value==='QA Несохранённое имя'));assert.deepEqual(await f.store.exportBackup(3),restored);
 }finally{release();h.close();f.store.close();replacement.close();}
});

test('actual DirectoryPanel edits explicit client inherit/none/percent and product fixed rules without touching unrelated data; retired form controls cannot change another card',async()=>{
 const real=await openLocalStore(new IDBFactory(),'prepayment-panel');await real.updateState(s=>createWorkspace(s,biz,'QA','universal'));
 await real.createLocalClient({businessId:biz,id:'a',name:'QA Клиент А'},'a');await real.createLocalClient({businessId:biz,id:'b',name:'QA Клиент Б'},'b');
 await real.createLocalCatalogItem({businessId:biz,id:'sku',name:'QA Товар',kind:'product',unit:'piece',active:true,unitCost:500,priceRule:{kind:'manual',unitPrice:1000}},'sku');
 const h=await host(real);
 const control=(tag:string,label:string)=>visible.find(n=>n.type===tag&&n.props['aria-label']===label);
 function change(n:Node|undefined,value:string){assert.ok(n);(n.props.onChange as (e:unknown)=>void)({target:{value}});render();}
 function submitCurrent(){const form=visible.find(n=>n.type==='form');assert.ok(form);(form.props.onSubmit as (e:unknown)=>void)({preventDefault(){}});}
 async function saved(){await until(()=>has('Запись сохранена на устройстве.')&&!!button('Изменить: QA Клиент А'));}
 try{
  const before=await real.exportBackup(3);await until(()=>!!button('Изменить: QA Клиент А'));
  click('Изменить: QA Клиент А');await until(()=>has('Изменить клиента'));
  const retired=control('select','Условие предоплаты');assert.equal(retired?.props.value,'inherit');
  change(retired,'percent');change(control('input','Значение предоплаты'),'100,01');submitCurrent();await until(()=>has('предоплат')&&visible.some(n=>n.props.role==='alert'));assert.deepEqual(await real.exportBackup(3),before);
  change(control('input','Значение предоплаты'),'33,33');submitCurrent();await saved();assert.deepEqual((await real.readLocalClient('a'))?.prepaymentRule,{kind:'percent',basisPoints:3333});
  click('Изменить: QA Клиент А');await until(()=>control('select','Условие предоплаты')?.props.value==='percent');
  assert.equal(control('input','Значение предоплаты')?.props.value,'33,33');const oldForm=visible.find(n=>n.type==='form')!,oldMode=control('select','Условие предоплаты')!;
  click('Назад');await until(()=>!!button('Изменить: QA Клиент Б'));click('Изменить: QA Клиент Б');await until(()=>control('select','Условие предоплаты')?.props.value==='inherit');
  (oldMode.props.onChange as (e:unknown)=>void)({target:{value:'none'}});(oldForm.props.onSubmit as (e:unknown)=>void)({preventDefault(){}});render();assert.equal(control('select','Условие предоплаты')?.props.value,'inherit');assert.equal((await real.readLocalClient('b'))?.revision,0);click('Назад');await until(()=>!!button('Изменить: QA Клиент А'));
  click('Изменить: QA Клиент А');await until(()=>control('select','Условие предоплаты')?.props.value==='percent');change(control('select','Условие предоплаты'),'none');submitCurrent();await saved();assert.deepEqual((await real.readLocalClient('a'))?.prepaymentRule,{kind:'none'});
  click('Изменить: QA Клиент А');await until(()=>control('select','Условие предоплаты')?.props.value==='none');change(control('select','Условие предоплаты'),'inherit');submitCurrent();await saved();assert.equal('prepaymentRule'in (await real.readLocalClient('a'))!,false);assert.equal((await real.readLocalClient('a'))?.revision,3);
  h.context(biz,false,'catalog');await until(()=>!!button('Изменить: QA Товар'));click('Изменить: QA Товар');await until(()=>control('select','Условие предоплаты')?.props.value==='none');
  change(control('select','Условие предоплаты'),'fixed');change(control('input','Значение предоплаты'),'12,50');submitCurrent();await until(()=>has('Запись сохранена на устройстве.')&&!!button('Изменить: QA Товар'));const sku=(await real.readLocalCatalogItem('sku'))!;assert.deepEqual(sku.prepaymentRule,{kind:'fixed',amount:1250});assert.equal(sku.unitPrice,1000);assert.equal(sku.unitCost,500);
  click('Изменить: QA Товар');await until(()=>control('select','Условие предоплаты')?.props.value==='fixed');assert.equal(control('input','Значение предоплаты')?.props.value,'12,50');
  click('Назад');await until(()=>!!button('Изменить: QA Товар'));
  const after=await real.exportBackup(3);assert.deepEqual(after.orders,before.orders);assert.deepEqual(after.orderOperations,before.orderOperations);assert.deepEqual(after.stockLedgers,before.stockLedgers);assert.equal(after.directoryOperations.length,before.directoryOperations.length+4);
 }finally{h.close();real.close();}
});
