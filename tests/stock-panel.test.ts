import {v1Ledger} from './v1-stock-fixture.ts';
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
import {createWorkspace,orderWorkflow,setOrderWorkflow,type OrderWorkflow} from '../packages/domain/src/workspace.ts';
import {stockSummary} from '../packages/domain/src/stock.ts';
import {purchaseFixture} from './purchase-fixture.ts';
import {readPdfText} from './pdf-text.ts';
import {snapshotCatalogItem} from '../packages/domain/src/catalog.ts';

// Actual TSX handlers with the real fake-IDB store and a tiny React hook host;
// this is not a native browser/layout claim.
const panelURL=new URL('../apps/web/src/StockPanel.tsx',import.meta.url);
const urls=[panelURL,new URL('../apps/web/src/PurchaseDraftPanel.tsx',import.meta.url),new URL('../apps/web/src/SupplierPanel.tsx',import.meta.url),new URL('../apps/web/src/PlanningSaveControl.tsx',import.meta.url),new URL('../apps/web/src/StockOpeningImportPanel.tsx',import.meta.url)],codes=new Map(await Promise.all(urls.map(async url=>[url.href,(await transformWithOxc(await readFile(url,'utf8'),fileURLToPath(url),{jsx:{runtime:'automatic'}})).code] as const)));
let Panel:typeof import('../apps/web/src/StockPanel.tsx').StockPanel;
async function loadPanel(){
 const modules=registerHooks({resolve(specifier,context,next){if(codes.has(context.parentURL??'')&&specifier==='react')return {url:import.meta.url,shortCircuit:true};return next(specifier,context);},load(url,context,next){const code=codes.get(url);return code!==undefined?{format:'module',source:code,shortCircuit:true}:next(url,context);}});
 try{({StockPanel:Panel}=await import('../apps/web/src/StockPanel.tsx'));}finally{modules.deregister();}
}
type Slot={value?:unknown;deps?:readonly unknown[];cleanup?:()=>void};
let slots:Slot[]=[],index=0,effects:(()=>void)[]=[];
function slot():Slot{return slots[index++]??(slots[index-1]={});}
export function useState<T>(initial:T){const current=slot();if(!Object.hasOwn(current,'value'))current.value=initial;return [current.value,(next:T|((previous:T)=>T))=>{current.value=typeof next==='function'?(next as (previous:T)=>T)(current.value as T):next;}];}
export function useRef<T>(initial:T){const current=slot();return current.value??(current.value={current:initial});}
export function useEffect(effect:()=>void|(()=>void),deps:readonly unknown[]){const current=slot();if(!current.deps||deps.some((value,i)=>!Object.is(value,current.deps![i]))||deps.length!==current.deps.length){current.deps=deps;effects.push(()=>{current.cleanup?.();const cleanup=effect();current.cleanup=typeof cleanup==='function'?cleanup:undefined;});}}
export const useLayoutEffect=useEffect;
type Node={type:unknown;props:Record<string,unknown>};
function nodes(value:unknown):Node[]{if(Array.isArray(value))return value.flatMap(nodes);if(!isValidElement<Record<string,unknown>>(value))return [];return [value,...nodes(value.props.children)];}
function text(value:unknown):string{return typeof value==='string'?value:typeof value==='number'?String(value):Array.isArray(value)?value.map(text).join(''):isValidElement<Record<string,unknown>>(value)?text(value.props.children):'';}
let visible:Node[]=[],store:LocalStore,parentBusy=false,interaction={dirty:false,busy:false},component:()=>unknown;
function render(){index=0;effects=[];visible=nodes(component());for(const effect of effects)effect();}
function find(type:string,predicate:(props:Record<string,unknown>)=>boolean=()=>true):Node{const found=visible.find(node=>node.type===type&&predicate(node.props));assert.ok(found,`missing ${type}`);return found;}
function button(label:string):Node{return find('button',props=>text(props.children).includes(label));}
function click(node:Node){(node.props.onClick as ()=>void)();}
function change(node:Node,value:unknown){(node.props.onChange as (event:{target:unknown})=>void)({target:{value}});}
function submit(node:Node){(node.props.onSubmit as (event:{preventDefault:()=>void})=>void)({preventDefault(){}});}
function has(label:string){return visible.some(node=>text(node.props.children).includes(label));}
async function until(check:()=>boolean){const deadline=Date.now()+2000;do{render();if(check())return;await tick();}while(Date.now()<deadline);assert.fail('StockPanel predicate not reached');}

test('actual StockPanel handler blocks stale parent busy/double submit, reconciles lost acknowledgment without duplicating intake',async()=>{
 await loadPanel();const real=await openLocalStore(new IDBFactory(),'stock-panel-qa');await real.updateState(s=>createWorkspace(s,'biz','QA','universal'));await real.createLocalCatalogItem({businessId:'biz',id:'sku',name:'QA товар',kind:'product',unit:'piece',unitCost:null,priceRule:{kind:'manual',unitPrice:null}},'create');
 let calls=0,release:()=>void=()=>{},mode:'wait'|'lost'='wait';const gate=new Promise<void>(ok=>{release=ok;});
 component=()=>Panel({store,businessId:'biz',businessName:'QA',demo:false,parentBusy:false,isParentBusy:()=>parentBusy,onInteractionState:(dirty,busy)=>{interaction={dirty,busy};}});
 store={...real,applyLocalStock:async command=>{calls++;if(mode==='wait'){await gate;return real.applyLocalStock(command);}await real.applyLocalStock(command);throw Error('QA lost acknowledgment');}};
 Object.assign(globalThis,{window:{addEventListener(){},removeEventListener(){},confirm(){return true;}}});slots=[];
 try{
  await until(()=>has('Учёт не включён'));click(button('Включить учёт'));render();const input=find('input',p=>p.inputMode==='decimal');change(input,'0');render();
  const form=find('form');parentBusy=true;submit(form);assert.equal(calls,0);parentBusy=false;
  submit(form);submit(form);assert.equal(calls,1);assert.equal(interaction.busy,true);assert.equal(await real.readLocalStock('sku'),null);release();
  await until(()=>has('Движение сохранено')&&has('Приход товара'));assert.equal((await real.readLocalStock('sku'))?.events.length,1);
  mode='lost';click(button('Приход товара'));render();change(find('input',p=>p.inputMode==='decimal'),'3');render();submit(find('form'));await until(()=>has('Проверьте сохранение')&&button('Сверить с базой').props.disabled===false);
  assert.equal(interaction.busy,true);assert.equal(calls,2);assert.equal(stockSummary(v1Ledger((await real.readLocalStock('sku'))!)).physicalMilli,3000);
  click(button('Сверить с базой'));await until(()=>has('Операция уже была сохранена')&&has('Приход товара'));assert.equal(calls,2);assert.equal((await real.readLocalStock('sku'))?.events.length,2);assert.equal(interaction.busy,false);
 }finally{for(const item of slots)item.cleanup?.();Reflect.deleteProperty(globalThis,'window');real.close();}
});

test('stale opening button after peer enabled stock does not throw or change the current selection',async()=>{
 await loadPanel();const real=await openLocalStore(new IDBFactory(),'stock-panel-stale-opening');await real.updateState(s=>createWorkspace(s,'biz','QA','universal'));await real.createLocalCatalogItem({businessId:'biz',id:'sku',name:'QA товар',kind:'product',unit:'piece',unitCost:null,priceRule:{kind:'manual',unitPrice:null}},'create');
 let focus:()=>void=()=>{},readDone:()=>void=()=>{},calls=0;
 store={...real,readLocalStockDirectory:async()=>{const value=await real.readLocalStockDirectory();readDone();return value;},applyLocalStock:async command=>{calls++;return real.applyLocalStock(command);}};
 component=()=>Panel({store,businessId:'biz',businessName:'QA',demo:false,parentBusy:false,isParentBusy:()=>parentBusy,onInteractionState:(dirty,busy)=>{interaction={dirty,busy};}});
 Object.assign(globalThis,{window:{addEventListener(type:string,handler:()=>void){if(type==='focus')focus=handler;},removeEventListener(){},confirm(){return true;}}});slots=[];parentBusy=false;
 try{
  await until(()=>has('Учёт не включён'));const stale=button('Включить учёт');
  const actual=await real.applyLocalStock({businessId:'biz',catalogId:'sku',unit:'piece',opId:'peer-opening',expectedRevision:0,action:{type:'opening',quantityMilli:2000}});
  const refreshed=new Promise<void>(ok=>{readDone=ok;});focus();await refreshed;await tick(); // ref updated, rendered click still stale
  assert.doesNotThrow(()=>click(stale));render();assert.equal(has('Состояние учёта изменилось'),true);assert.equal(has('Физически'),true);assert.equal(has('К списку'),false);assert.equal(has('Подтвердить движение'),false);assert.equal(has('Движение сохранено'),false);assert.deepEqual(interaction,{dirty:false,busy:false});assert.equal(calls,0);
  click(button('Открыть товар'));render();assert.equal(has('К списку'),true);assert.equal(has('Приход товара'),true);assert.equal(has('Подтвердить движение'),false);assert.equal(has('Состояние учёта изменилось'),false);assert.equal(calls,0);assert.deepEqual(await real.readLocalStock('sku'),actual);
 }finally{for(const item of slots)item.cleanup?.();Reflect.deleteProperty(globalThis,'window');real.close();}
});

export const OrderDocuments=()=>null; // Document rendering is outside this focused handler test.
async function loadOrdersPanel(){
 const url=new URL('../apps/web/src/OrdersPanel.tsx',import.meta.url),discountURL=new URL('../apps/web/src/DiscountControls.tsx',import.meta.url),transformed=await transformWithOxc(await readFile(url,'utf8'),fileURLToPath(url),{jsx:{runtime:'automatic'}}),discountCode=await transformWithOxc(await readFile(discountURL,'utf8'),fileURLToPath(discountURL),{jsx:{runtime:'automatic'}});
 const modules=registerHooks({resolve(specifier,context,next){if(context.parentURL===url.href&&['react','./OrderDocuments.tsx'].includes(specifier)||context.parentURL===discountURL.href&&specifier==='react')return {url:import.meta.url,shortCircuit:true};return next(specifier,context);},load(u,context,next){return u===url.href||u===discountURL.href?{format:'module',source:u===url.href?transformed.code:discountCode.code,shortCircuit:true}:next(u,context);}});
 try{return (await import('../apps/web/src/OrdersPanel.tsx')).OrdersPanel;}finally{modules.deregister();}
}
test('actual order handler labels draft shortage, reflects committed concurrent stock, and guards/reconciles physical return separately from money',async()=>{
 const OrdersPanel=await loadOrdersPanel(),real=await openLocalStore(new IDBFactory(),'order-stock-panel-qa');await real.updateState(s=>createWorkspace(s,'biz','QA','universal'));
 const item=await real.createLocalCatalogItem({businessId:'biz',id:'sku',name:'QA товар',kind:'product',unit:'piece',unitCost:null,priceRule:{kind:'manual',unitPrice:10000}},'create');
 await real.applyLocalStock({businessId:'biz',catalogId:'sku',unit:'piece',opId:'opening',expectedRevision:0,action:{type:'opening',quantityMilli:5000}});
 const draft=await real.createLocalOrder({businessId:'biz',id:'order',title:'QA заказ',lines:[{id:'line',label:item.name,unit:'piece',quantityMilli:6000,unitPrice:10000,unitCost:null,catalogSnapshot:snapshotCatalogItem(item,'biz')}]},'draft');
 let calls=0,release:()=>void=()=>{},mode:'wait'|'lost'='wait';const gate=new Promise<void>(ok=>{release=ok;});
 store={...real,applyLocalStockReturn:async command=>{calls++;if(mode==='wait'){await gate;return real.applyLocalStockReturn(command);}await real.applyLocalStockReturn(command);throw Error('QA lost physical return acknowledgment');}};
 component=()=>OrdersPanel({store,businessId:'biz',businessName:'QA',demo:false,demoEntries:[],parentBusy:false,isParentBusy:()=>parentBusy,onChanged(){},onWorkspaceChanged(){},onInteractionState:(dirty,busy)=>{interaction={dirty,busy};}});
 Object.assign(globalThis,{window:{addEventListener(){},removeEventListener(){},confirm(){return true;}}});slots=[];parentBusy=false;
 try{
  await until(()=>has('QA заказ'));click(button('Подробнее'));await until(()=>has('Предварительный резерв')&&has('Нехватка: 1 шт.'));
  assert.notEqual(button('Подтвердить заказ').props.disabled,true);await real.applyLocalStock({businessId:'biz',catalogId:'sku',unit:'piece',opId:'concurrent-intake',expectedRevision:1,action:{type:'intake',quantityMilli:1000}});
  click(button('Подтвердить заказ'));await until(()=>has('В резерве: 6 шт.')&&has('Нехватка: 0 шт.'));assert.equal(has('Предварительный резерв'),false);
  click(button('Отметить выполнение'));render();const action=find('input',p=>p.inputMode==='decimal');change(action,'4');render();submit(find('form'));await until(()=>has('Физический возврат')&&has('Выполнено 4'));
  const issued=(await real.readLocalOrder(draft.id))!;click(button('Физический возврат'));render();change(find('input',p=>p.inputMode==='decimal'),'1');render();const form=find('form');
  parentBusy=true;submit(form);assert.equal(calls,0);parentBusy=false;submit(form);submit(form);assert.equal(calls,1);assert.equal(interaction.busy,true);release();
  await until(()=>has('Физический возврат сохранён')&&has('Физически возвращено: 1 шт.'));assert.deepEqual(await real.readLocalOrder(draft.id),issued);
  mode='lost';click(button('Физический возврат'));render();change(find('input',p=>p.inputMode==='decimal'),'1');render();submit(find('form'));await until(()=>has('Проверьте физический возврат')&&button('Сверить возврат с базой').props.disabled===false);
  assert.equal(interaction.busy,true);assert.equal(calls,2);click(button('Сверить возврат с базой'));await until(()=>has('Физический возврат уже был сохранён')&&has('Физически возвращено: 2 шт.'));assert.equal(calls,2);assert.equal(interaction.busy,false);assert.deepEqual(await real.readLocalOrder(draft.id),issued);
 }finally{for(const item of slots)item.cleanup?.();Reflect.deleteProperty(globalThis,'window');real.close();}
});

test('order UI cannot report successful confirmation from only an order receipt when its actual stock movement is lost',async()=>{
 const OrdersPanel=await loadOrdersPanel(),factory=new IDBFactory(),real=await openLocalStore(factory,'order-stock-corrupt');await real.updateState(s=>createWorkspace(s,'biz','QA','universal'));
 const item=await real.createLocalCatalogItem({businessId:'biz',id:'sku',name:'QA товар',kind:'product',unit:'piece',unitCost:null,priceRule:{kind:'manual',unitPrice:10000}},'create');
 await real.applyLocalStock({businessId:'biz',catalogId:'sku',unit:'piece',opId:'open',expectedRevision:0,action:{type:'opening',quantityMilli:1000}});
 await real.createLocalOrder({businessId:'biz',id:'order',title:'QA заказ',lines:[{id:'line',label:item.name,unit:'piece',quantityMilli:1000,unitPrice:10000,unitCost:null,catalogSnapshot:snapshotCatalogItem(item,'biz')}]},'draft');
 store={...real,applyLocalOrder:async cmd=>{await real.applyLocalOrder(cmd);throw Error('QA lost order acknowledgment');}};
 component=()=>OrdersPanel({store,businessId:'biz',businessName:'QA',demo:false,demoEntries:[],parentBusy:false,isParentBusy:()=>parentBusy,onChanged(){},onWorkspaceChanged(){},onInteractionState:(dirty,busy)=>{interaction={dirty,busy};}});
 Object.assign(globalThis,{window:{addEventListener(){},removeEventListener(){},confirm(){return true;}}});slots=[];parentBusy=false;
 try{
  await until(()=>has('QA заказ'));click(button('Подробнее'));await until(()=>has('Предварительный резерв'));click(button('Подтвердить заказ'));await until(()=>has('Проверьте сохранение')&&button('Сверить с базой').props.disabled===false);
  const request=factory.open('order-stock-corrupt'),raw=await new Promise<IDBDatabase>((ok,no)=>{request.onsuccess=()=>ok(request.result);request.onerror=()=>no(request.error);});
  await new Promise<void>((ok,no)=>{const tx=raw.transaction('stock_ledgers','readwrite');tx.objectStore('stock_ledgers').delete(['biz','sku']);tx.oncomplete=()=>ok();tx.onabort=()=>no(tx.error);});raw.close();
  click(button('Сверить с базой'));await until(()=>has('Проверьте сохранение')&&has('В истории склада отсутствуют')&&button('Сверить с базой').props.disabled===false);
  assert.equal(has('Операция уже была сохранена'),false);assert.equal(has('В резерве:'),false);assert.equal(interaction.busy,true);
 }finally{for(const item of slots)item.cleanup?.();Reflect.deleteProperty(globalThis,'window');real.close();}
});
test('actual order owner UI shows only the historical applied recipe version and opens its saved composition without changing any record',async()=>{
 const OrdersPanel=await loadOrdersPanel(),real=await openLocalStore(new IDBFactory(),'order-costing-panel');await real.updateState(s=>createWorkspace(s,'biz','QA','universal'));
 const output={businessId:'biz',id:'cake',name:'QA карточка',kind:'recipe',unit:'piece',active:true,unitCost:5000,priceRule:{kind:'manual',unitPrice:10000}} as const;
 await real.createLocalCatalogItem(output,'new-item');const q={quantityMilli:1000,unit:'piece'} as const;
 const recipe={businessId:'biz',id:'recipe',name:'QA рецепт старый',revision:0,kind:'recipe',output:q,lines:[{id:'one',label:'QA старый состав',category:'material',consumed:q,rate:{kind:'manual',amount:2000,basis:q}}],overhead:{kind:'fixed',amount:0},priceRule:{kind:'markup',basisPoints:5000}} as const;
 await real.saveLocalCosting(recipe,null,'r0');
 const first=await real.applyLocalCostingToCatalog({businessId:'biz',generation:0,costingId:'recipe',costingRevision:0,catalogId:'cake',expectedRevision:0,opId:'apply'});
 await real.createLocalOrder({businessId:'biz',id:'order',title:'QA старый заказ',lines:[{id:'line',label:first.name,unit:'piece',quantityMilli:1000,unitPrice:3100,unitCost:2100,catalogSnapshot:snapshotCatalogItem(first,'biz')},{id:'manual',label:first.name,unit:'piece',quantityMilli:1000,unitPrice:3100,unitCost:2100}]},'draft');
 await real.saveLocalCosting({...recipe,revision:1,name:'QA рецепт новый',lines:[{...recipe.lines[0],label:'QA новый состав'}]},0,'r1');
 await real.applyLocalCostingToCatalog({businessId:'biz',generation:0,costingId:'recipe',costingRevision:1,catalogId:'cake',expectedRevision:1,opId:'apply1'});
 const before=await real.exportBackup(4);store=real;component=()=>OrdersPanel({store,businessId:'biz',businessName:'QA',demo:false,demoEntries:[],parentBusy:false,isParentBusy:()=>parentBusy,onChanged(){},onWorkspaceChanged(){},onInteractionState:(dirty,busy)=>{interaction={dirty,busy};}});
 Object.assign(globalThis,{window:{addEventListener(){},removeEventListener(){},confirm(){return true;}}});slots=[];parentBusy=false;
 try{
  await until(()=>has('QA старый заказ'));click(button('Подробнее'));await until(()=>has('QA рецепт старый')&&has('версия 0'));assert.equal(has('QA рецепт новый'),false);assert.equal(visible.filter(node=>node.type==='button'&&text(node.props.children).includes('Показать состав расчёта')).length,1);assert.equal(has('QA старый состав'),false);
  click(button('Показать состав расчёта'));render();assert.ok(has('QA старый состав'));assert.equal(has('QA новый состав'),false);assert.ok(has('31,00 ₽'));assert.ok(has('21,00 ₽'));assert.ok(has('20,00 ₽'));assert.ok(has('30,00 ₽'));
  click(button('Скрыть состав расчёта'));render();assert.equal(has('QA старый состав'),false);assert.deepEqual(await real.exportBackup(4),before);
 }finally{for(const item of slots)item.cleanup?.();Reflect.deleteProperty(globalThis,'window');real.close();}
});
test('same business/order/revision in different stores never mixes order details, source snapshots or delayed list results during A→B→A',async()=>{
 const OrdersPanel=await loadOrdersPanel();
 async function seed(name:string,kind:'recipe'|'kit',amount:number){
  const real=await openLocalStore(new IDBFactory(),'context-'+name);await real.updateState(s=>createWorkspace(s,'biz','QA','universal'));
  const q={quantityMilli:1000,unit:'piece'} as const;await real.saveLocalCosting({businessId:'biz',id:'calc',revision:0,name:'Recipe '+name,kind,output:q,lines:[{id:'one',label:'Composition '+name,category:'material',consumed:q,rate:{kind:'manual',amount,basis:q}}],overhead:{kind:'fixed',amount:0},priceRule:{kind:'markup',basisPoints:5000}},null,'recipe');
  const item=await real.applyLocalCostingToCatalog({businessId:'biz',generation:0,costingId:'calc',costingRevision:0,catalogId:'item',expectedRevision:null,newName:'Line '+name,opId:'apply'});
  await real.createLocalOrder({businessId:'biz',id:'same-order',title:'Order '+name,lines:[{id:'same-line',label:item.name,unit:'piece',quantityMilli:1000,unitPrice:amount+11,unitCost:amount,catalogSnapshot:snapshotCatalogItem(item,'biz')}]},'draft');
  let listGate:Promise<void>|null=null,stockGate:Promise<void>|null=null,listReads=0,stockReads=0,listFinished=0,stockFinished=0;
  const proxy:LocalStore={...real,listLocalOrders:async()=>{listReads++;const gate=listGate,rows=await real.listLocalOrders();if(gate)await gate;listFinished++;return rows;},readLocalOrderStockSnapshot:async id=>{stockReads++;const gate=stockGate,row=await real.readLocalOrderStockSnapshot(id);if(gate)await gate;stockFinished++;return row;}};
  return {real,proxy,listReads:()=>listReads,stockReads:()=>stockReads,listFinished:()=>listFinished,stockFinished:()=>stockFinished,holdList(){let release!:()=>void;listGate=new Promise<void>(ok=>release=ok);return ()=>{listGate=null;release();};},holdStock(){let release!:()=>void;stockGate=new Promise<void>(ok=>release=ok);return ()=>{stockGate=null;release();};}};
 }
 const a=await seed('ALPHA','recipe',2000),b=await seed('BETA','kit',5000),beforeA=await a.real.exportBackup(4),beforeB=await b.real.exportBackup(4);
 store=a.proxy;component=()=>OrdersPanel({store,businessId:'biz',businessName:'QA',demo:false,demoEntries:[],parentBusy:false,isParentBusy:()=>parentBusy,onChanged(){},onWorkspaceChanged(){},onInteractionState:(dirty,busy)=>{interaction={dirty,busy};}});
 Object.assign(globalThis,{window:{addEventListener(){},removeEventListener(){},confirm(){return true;}}});slots=[];parentBusy=false;
 async function select(name:string){await until(()=>has('Order '+name));if(!has('Позиции заказа')){click(button('Подробнее'));render();}}
 try{
  await select('ALPHA');await until(()=>has('Recipe ALPHA')&&has('20,11 ₽'));click(button('Показать состав расчёта'));render();assert.ok(has('Composition ALPHA'));
  const releaseB=b.holdList();store=b.proxy;render();await until(()=>b.listReads()===1);
  // A full tick lets a fast B detail request resolve if one was wrongly started
  // with the stale A selection (all IDs/versions deliberately match).
  for(let i=0;i<5;i++)await tick();render();if(b.stockReads())await until(()=>has('Recipe BETA'));assert.equal(has('Order ALPHA')&&has('Recipe BETA'),false,'mixed old order with new scope recipe');assert.equal(b.stockReads(),0,'new detail read started before current list');assert.equal(has('Order ALPHA'),false);assert.equal(has('Recipe ALPHA'),false);assert.equal(has('Recipe BETA'),false);
  const releaseBStock=b.holdStock();releaseB();await select('BETA');await until(()=>b.stockReads()===1);assert.equal(has('Recipe ALPHA'),false);
  const aBefore=a.stockReads(),releaseA=a.holdList();store=a.proxy;render();await until(()=>a.listReads()===2);releaseBStock();await until(()=>b.stockFinished()===1);await tick();render();assert.equal(a.stockReads(),aBefore);assert.equal(has('Order BETA'),false);assert.equal(has('Recipe BETA'),false);assert.equal(has('Recipe ALPHA'),false);
  releaseA();await select('ALPHA');await until(()=>has('Recipe ALPHA')&&has('20,11 ₽'));assert.equal(has('Recipe BETA'),false);
  const releaseLateB=b.holdList();store=b.proxy;render();await until(()=>b.listReads()===2);store=a.proxy;render();await select('ALPHA');await until(()=>has('Recipe ALPHA'));releaseLateB();await until(()=>b.listFinished()===2);await tick();render();assert.ok(has('Recipe ALPHA'));assert.equal(has('Order BETA'),false);assert.equal(has('Recipe BETA'),false);
  assert.deepEqual(await a.real.exportBackup(4),beforeA);assert.deepEqual(await b.real.exportBackup(4),beforeB);
 }finally{for(const item of slots)item.cleanup?.();Reflect.deleteProperty(globalThis,'window');a.real.close();b.real.close();}
});
test('actual draft order shows combined material/direct shortage and exact manual need without writing stock or order',async()=>{
 const OrdersPanel=await loadOrdersPanel(),real=await openLocalStore(new IDBFactory(),'component-demand-ui');await real.updateState(s=>createWorkspace(s,'biz','QA','universal'));
 const flour=await real.createLocalCatalogItem({businessId:'biz',id:'flour',name:'QA Мука',kind:'product',unit:'kg',unitCost:null,priceRule:{kind:'manual',unitPrice:null}},'flour');
 await real.applyLocalStock({businessId:'biz',catalogId:'flour',unit:'kg',opId:'opening',expectedRevision:0,action:{type:'opening',quantityMilli:5000}});
 const q={quantityMilli:1000,unit:'piece'} as const;await real.saveLocalCosting({businessId:'biz',id:'recipe',revision:0,name:'QA Рецепт',kind:'recipe',output:q,lines:[{id:'one',label:'QA Мука в рецепте',category:'material',consumed:{quantityMilli:4000,unit:'kg'},rate:{kind:'catalog',item:flour}},{id:'manual',label:'QA Упаковка',category:'packaging',consumed:q,rate:{kind:'manual',amount:null,basis:q}}],overhead:{kind:'fixed',amount:0},priceRule:{kind:'manual',unitPrice:null}},null,'recipe');
 const item=await real.applyLocalCostingToCatalog({businessId:'biz',generation:0,costingId:'recipe',costingRevision:0,catalogId:'recipe-item',expectedRevision:null,newName:'QA Торт',opId:'apply'});
 await real.createLocalOrder({businessId:'biz',id:'draft',title:'QA Потребность',lines:[{id:'cake',label:item.name,unit:'piece',quantityMilli:1000,unitPrice:null,unitCost:null,catalogSnapshot:snapshotCatalogItem(item,'biz')},{id:'sale',label:flour.name,unit:'kg',quantityMilli:2000,unitPrice:null,unitCost:null,catalogSnapshot:snapshotCatalogItem(flour,'biz')}]},'draft');
 const before=await real.exportBackup(4);store=real;component=()=>OrdersPanel({store,businessId:'biz',businessName:'QA',demo:false,demoEntries:[],parentBusy:false,isParentBusy:()=>parentBusy,onChanged(){},onWorkspaceChanged(){},onInteractionState:(dirty,busy)=>{interaction={dirty,busy};}});
 Object.assign(globalThis,{window:{addEventListener(){},removeEventListener(){},confirm(){return true;}}});slots=[];parentBusy=false;
 try{
  await until(()=>has('QA Потребность'));click(button('Подробнее'));await until(()=>has('Потребность материалов')&&has('Нужно: 6 кг')&&has('Доступно: 5 кг')&&has('Не хватает: 1 кг'));
  assert.ok(has('не резерв и не фактический расход'));click(button('Из чего сложилась потребность'));render();assert.ok(has('QA Мука в рецепте'));assert.ok(has('4 кг'));assert.ok(has('Прямая позиция заказа'));assert.ok(has('2 кг'));
  click(button('Строки без подтверждённого склада'));render();assert.ok(has('QA Упаковка'));assert.ok(has('1 шт.'));assert.ok(has('Без складской связи'));assert.deepEqual(await real.exportBackup(4),before);
 }finally{for(const item of slots)item.cleanup?.();Reflect.deleteProperty(globalThis,'window');real.close();}
});

test('actual OrdersPanel asks seller to confirm a shared reserve and editable actual consumption, then issues already made output without another debit',async()=>{
 const OrdersPanel=await loadOrdersPanel(),real=await openLocalStore(new IDBFactory(),'material-order-panel');await real.updateState(s=>createWorkspace(s,'biz','QA','universal'));
 const flour=await real.createLocalCatalogItem({businessId:'biz',id:'flour',name:'QA мука',kind:'product',unit:'kg',unitCost:100,priceRule:{kind:'manual',unitPrice:200}},'flour');
 await real.applyLocalStock({businessId:'biz',catalogId:'flour',unit:'kg',opId:'open',expectedRevision:0,action:{type:'opening',quantityMilli:1000}});
 await real.saveLocalCosting({businessId:'biz',id:'cake',revision:0,name:'QA торт',kind:'recipe',output:{quantityMilli:2000,unit:'piece'},lines:[{id:'one',label:'мука',category:'material',consumed:{quantityMilli:600,unit:'kg'},rate:{kind:'catalog',item:flour}}],overhead:{kind:'fixed',amount:0},priceRule:{kind:'manual',unitPrice:3000}},null,'save');
 const applied=await real.applyLocalCostingToCatalog({businessId:'biz',generation:0,costingId:'cake',costingRevision:0,catalogId:'cake-card',expectedRevision:null,newName:'QA торт',opId:'apply'});
 const cake=await real.updateLocalCatalogItem({businessId:applied.businessId,id:applied.id,name:applied.name,kind:applied.kind,unit:applied.unit,active:applied.active,unitCost:applied.unitCost,priceRule:applied.priceRule,prepaymentRule:{kind:'percent',basisPoints:2500}},applied.revision,'advance');
 await real.createLocalOrder({businessId:'biz',id:'order',title:'QA заказ материалов',lines:[{id:'cake',label:cake.name,unit:'piece',quantityMilli:2000,unitPrice:cake.unitPrice,unitCost:cake.unitCost,catalogSnapshot:snapshotCatalogItem(cake,'biz')}]},'draft');
 let lost=false,calls=0;
 store={...real,applyLocalOrder:async command=>{calls++;const result=await real.applyLocalOrder(command);if(command.action.type==='manufacture_line'&&!lost){lost=true;throw Error('QA lost acknowledgment');}return result;}};component=()=>OrdersPanel({store,businessId:'biz',businessName:'QA',demo:false,demoEntries:[],parentBusy:false,isParentBusy:()=>parentBusy,onChanged(){},onWorkspaceChanged(){},onInteractionState:(dirty,busy)=>{interaction={dirty,busy};}});
 Object.assign(globalThis,{window:{addEventListener(){},removeEventListener(){},confirm(){return true;}}});slots=[];parentBusy=false;
 try{
  await until(()=>has('QA заказ материалов'));click(button('Подробнее'));await until(()=>has('Потребность материалов'));
  const before=await real.exportBackup(4);click(button('Подтвердить заказ'));render();
  assert.ok(has('Подтвердить норму и резерв материалов'));assert.ok(has('Предоплата: 15,00 ₽'));assert.deepEqual(await real.exportBackup(4),before);
  click(button('Отмена'));render();assert.deepEqual(await real.exportBackup(4),before);
  click(button('Подтвердить заказ'));render();submit(find('form'));await until(()=>has('Резерв материалов')&&has('Отметить изготовление'));
  assert.equal((await real.readLocalOrder('order'))?.prepayment?.amount,1500);assert.deepEqual((await real.readLocalOrder('order'))?.payments,[]);
  click(button('Отметить изготовление'));render();change(find('input',p=>p.inputMode==='decimal'&&p.name==='quantity'),'1');render();
  const actual=find('input',p=>p.name==='actual-flour');assert.equal(actual.props.value,'0,3');change(actual,'0,32');render();submit(find('form'));
  await until(()=>has('Проверьте сохранение')&&button('Сверить с базой').props.disabled===false);
  assert.equal(calls,2);click(button('Сверить с базой'));await until(()=>has('Операция уже была сохранена')&&has('Изготовлено 1')&&has('Фактический расход: 0,32 кг'));assert.equal(calls,2);
  click(button('Отметить выполнение'));render();change(find('input',p=>p.name==='quantity'),'1');render();assert.equal(visible.some(n=>n.type==='input'&&n.props.name==='actual-flour'),false);
  submit(find('form'));await until(()=>has('Выполнено 1')&&has('Фактический расход: 0,32 кг'));
  assert.equal((await real.readLocalStock('flour'))?.events.length,3);assert.equal((await real.readLocalOrder('order'))?.lines[0].fulfilledMilli,1000);
  click(button('Отменить остаток заказа'));render();submit(find('form'));await until(()=>has('В резерве: 0 кг')&&has('Фактический расход: 0,32 кг'));
  assert.equal((await real.readLocalStock('flour'))?.events.length,4);assert.equal((await real.readLocalOrder('order'))?.prepayment?.amount,1500);assert.deepEqual((await real.readLocalOrder('order'))?.payments,[]);await real.exportBackup(7);
 }finally{for(const item of slots)item.cleanup?.();Reflect.deleteProperty(globalThis,'window');real.close();}
});

async function materialGuardFixture(name:string){
 const OrdersPanel=await loadOrdersPanel(),real=await openLocalStore(new IDBFactory(),name);await real.updateState(s=>createWorkspace(s,'biz','QA','universal'));
 const flour=await real.createLocalCatalogItem({businessId:'biz',id:'flour',name:'QA мука',kind:'product',unit:'kg',unitCost:100,priceRule:{kind:'manual',unitPrice:200}},'flour');
 await real.applyLocalStock({businessId:'biz',catalogId:'flour',unit:'kg',opId:'open',expectedRevision:0,action:{type:'opening',quantityMilli:2000}});
 await real.saveLocalCosting({businessId:'biz',id:'cake',revision:0,name:'QA торт',kind:'recipe',output:{quantityMilli:2000,unit:'piece'},lines:[{id:'one',label:'мука',category:'material',consumed:{quantityMilli:600,unit:'kg'},rate:{kind:'catalog',item:flour}}],overhead:{kind:'fixed',amount:0},priceRule:{kind:'manual',unitPrice:3000}},null,'save');
 const cake=await real.applyLocalCostingToCatalog({businessId:'biz',generation:0,costingId:'cake',costingRevision:0,catalogId:'cake-card',expectedRevision:null,newName:'QA торт',opId:'apply'});
 await real.createLocalOrder({businessId:'biz',id:'order',title:'QA заказ материалов',lines:[{id:'a',label:'Первый торт',unit:'piece',quantityMilli:1000,unitPrice:cake.unitPrice,unitCost:cake.unitCost,catalogSnapshot:snapshotCatalogItem(cake,'biz')},{id:'b',label:'Второй торт',unit:'piece',quantityMilli:2000,unitPrice:cake.unitPrice,unitCost:cake.unitCost,catalogSnapshot:snapshotCatalogItem(cake,'biz')}]},'draft');
 let calls=0,hold:Promise<void>|null=null;
 store={...real,applyLocalOrder:async command=>{calls++;if(hold)await hold;return real.applyLocalOrder(command);}};
 component=()=>OrdersPanel({store,businessId:'biz',businessName:'QA',demo:false,demoEntries:[],parentBusy:false,isParentBusy:()=>parentBusy,onChanged(){},onWorkspaceChanged(){},onInteractionState:(dirty,busy)=>{interaction={dirty,busy};}});
 Object.assign(globalThis,{window:{addEventListener(){},removeEventListener(){},confirm(){return true;}}});slots=[];parentBusy=false;
 await until(()=>has('QA заказ материалов'));click(button('Подробнее'));await until(()=>has('Потребность материалов'));
 return {real,calls:()=>calls,hold(value:Promise<void>|null){hold=value;},close(){for(const item of slots)item.cleanup?.();Reflect.deleteProperty(globalThis,'window');real.close();}};
}

test('cancelled material confirmation submit and cancel controls cannot revive or close a subsequently opened form',async()=>{
 const qa=await materialGuardFixture('material-confirm-stale-form');
 try{
  const before=await qa.real.exportBackup(4);click(button('Подтвердить заказ'));render();
  const oldSubmit=find('form'),oldCancel=button('Отмена');click(oldCancel);submit(oldSubmit);assert.equal(qa.calls(),0,'cancel must retire the form before React rerenders');render();
  assert.equal(has('Подтвердить норму и резерв материалов'),false);
  submit(oldSubmit);await tick();assert.equal(qa.calls(),0,'cancelled form must not confirm an order');assert.deepEqual(await qa.real.exportBackup(4),before);
  click(button('Подтвердить заказ'));render();click(oldCancel);render();assert.ok(has('Подтвердить норму и резерв материалов'),'stale cancel cannot close the new form');
  const current=find('form');submit(current);submit(current);await until(()=>has('Резерв материалов')&&has('Отметить изготовление'));assert.equal(qa.calls(),1);
  assert.equal((await qa.real.readLocalStock('flour'))?.events.length,2);
 }finally{qa.close();}
});

test('old production form submit, quantity, actual and cancel controls cannot mutate another parent form; started command saves once',async()=>{
 const qa=await materialGuardFixture('material-production-stale-form');
 try{
  click(button('Подтвердить заказ'));render();submit(find('form'));await until(()=>has('Резерв материалов')&&has('Отметить изготовление'));
  const before=await qa.real.exportBackup(4);let make=visible.filter(n=>n.type==='button'&&text(n.props.children)==='Отметить изготовление');assert.equal(make.length,2);
  click(make[0]);render();
  const oldSubmit=find('form'),oldCancel=button('Отмена'),oldQty=find('input',p=>p.name==='quantity'),oldActual=find('input',p=>p.name==='actual-flour');
  click(oldCancel);render();make=visible.filter(n=>n.type==='button'&&text(n.props.children)==='Отметить изготовление');click(make[1]);render();
  submit(oldSubmit);await tick();assert.equal(qa.calls(),1,'cancelled production must not spend materials');
  change(oldQty,'9');change(oldActual,'0,9');click(oldCancel);render();
  assert.equal(find('input',p=>p.name==='quantity').props.value,'2');assert.equal(find('input',p=>p.name==='actual-flour').props.value,'0,6');
  assert.deepEqual(await qa.real.exportBackup(4),before);
  // Returning to the list retires the form too, even when the same order
  // and ingredient snapshot are opened again.
  const beforeBack=find('form');click(button('К списку'));submit(beforeBack);assert.equal(qa.calls(),1);render();
  click(button('Подробнее'));await until(()=>has('Резерв материалов')&&has('Отметить изготовление'));
  make=visible.filter(n=>n.type==='button'&&text(n.props.children)==='Отметить изготовление');click(make[1]);render();submit(beforeBack);assert.equal(qa.calls(),1);
  // A control rendered for the old amount cannot reapply its old actual.
  const prevActual=find('input',p=>p.name==='actual-flour');change(find('input',p=>p.name==='quantity'),'1');render();change(prevActual,'0,99');render();
  assert.equal(find('input',p=>p.name==='actual-flour').props.value,'0,3');
  let release:()=>void=()=>{};qa.hold(new Promise<void>(ok=>{release=ok;}));
  const live=find('form'),currentCancel=button('Отмена');submit(live);submit(live);click(currentCancel);assert.equal(qa.calls(),2);
  release();await until(()=>has('Изготовлено 1')&&has('Фактический расход: 0,3 кг'));
  const order=(await qa.real.readLocalOrder('order'))!;assert.equal(order.lines.find(l=>l.id==='a')?.manufacturedMilli,0);assert.equal(order.lines.find(l=>l.id==='b')?.manufacturedMilli,1000);assert.equal(qa.calls(),2);
  const ledger=(await qa.real.readLocalStock('flour'))!;assert.equal(ledger.events.length,3);assert.equal(ledger.events.at(-1)?.action.type,'material_settle');
 }finally{qa.close();}
});

test('actual repeat order prepares a reviewed draft with current prices and no old payments or stock, and cancelled form never saves',async()=>{
 const OrdersPanel=await loadOrdersPanel(),real=await openLocalStore(new IDBFactory(),'repeat-order-ui');await real.updateState(s=>createWorkspace(s,'biz','QA','universal'));
 const {snapshotClient}=await import('../packages/domain/src/clients.ts');
 const input=(id:string)=>({businessId:'biz',id,name:'QA '+id,kind:'product' as const,unit:'piece' as const,active:true,unitCost:500,priceRule:{kind:'manual' as const,unitPrice:1000}});
 const sku=await real.createLocalCatalogItem(input('sku'),'sku'),off=await real.createLocalCatalogItem(input('off'),'off'),unit=await real.createLocalCatalogItem(input('unit'),'unit');
 const client=await real.createLocalClient({businessId:'biz',id:'client',name:'QA Клиент старый',phone:null,contact:null,note:null},'client');
 await real.applyLocalStock({businessId:'biz',catalogId:'sku',unit:'piece',opId:'open',expectedRevision:0,action:{type:'opening',quantityMilli:10000}});
 const composed=(id:string,item:typeof sku)=>({id,label:item.name,unit:item.unit,quantityMilli:2000,unitPrice:item.unitPrice,unitCost:item.unitCost,catalogSnapshot:snapshotCatalogItem(item,'biz')});
 let original=await real.createLocalOrder({businessId:'biz',id:'old',title:'QA Повтор заказа',dueDate:'2027-01-03',notes:'Старый срок и договорённость',createdAt:'2026-12-28T18:00:00.000Z',clientId:client.id,clientSnapshot:snapshotClient(client,'biz'),lines:[composed('a',sku),composed('b',off),composed('c',unit),{id:'d',label:'Ручная работа',unit:'piece',quantityMilli:1000,unitPrice:900,unitCost:300}]},'old-create');
 const act=async(opId:string,action:Parameters<LocalStore['applyLocalOrder']>[0]['action'])=>{original=await real.applyLocalOrder({businessId:'biz',orderId:original.id,opId,expectedRevision:original.revision,action});};
 await act('confirm',{type:'confirm'});await act('payment',{type:'receive',amount:1000});await act('issue',{type:'fulfill_line',lineId:'a',quantityMilli:1000});await act('cancel',{type:'cancel_all'});
 const fresh=await real.updateLocalCatalogItem({...input('sku'),name:'QA Актуальный товар',unitCost:700,priceRule:{kind:'manual',unitPrice:2300}},0,'sku-update');
 await real.updateLocalCatalogItem({...input('off'),active:false},0,'off-update');await real.updateLocalCatalogItem({...input('unit'),unit:'kg'},0,'unit-update');
 const currentClient=await real.updateLocalClient({businessId:'biz',id:'client',name:'QA Клиент актуальный',phone:null,contact:null,note:null},0,'client-update');
 let creates=0;store={...real,createLocalOrder:async(...a)=>{creates++;return real.createLocalOrder(...a);}};
 component=()=>OrdersPanel({store,businessId:'biz',businessName:'QA',demo:false,demoEntries:[],parentBusy:false,isParentBusy:()=>parentBusy,onChanged(){},onWorkspaceChanged(){},onInteractionState:(dirty,busy)=>{interaction={dirty,busy};}});
 Object.assign(globalThis,{window:{addEventListener(){},removeEventListener(){},confirm(){return true;}}});slots=[];parentBusy=false;
 const before=await real.exportBackup(7);
 try{
  await until(()=>has('QA Повтор заказа'));click(button('Подробнее'));await until(()=>has('Позиции заказа')&&has('Выполнен частично'));
  click(button('Повторить заказ'));await until(()=>has('Повтор заказа: новый черновик')&&has('QA Клиент актуальный')&&has('QA Актуальный товар'));
  assert.ok(visible.some(n=>n.type==='input'&&n.props.value==='23,00'));assert.ok(visible.some(n=>n.type==='input'&&n.props.value==='7,00'));assert.equal(find('input',p=>p.type==='date').props.value,'');assert.equal(find('textarea').props.value,'');
  assert.equal(visible.filter(n=>n.type==='button'&&text(n.props.children)==='Оставить ручной строкой').length,3);assert.equal(button('Сохранить заказ как черновик').props.disabled,true);
  const stale=find('form');submit(stale);assert.equal(creates,0);click(button('Назад'));submit(stale);assert.equal(creates,0);render();
  assert.deepEqual(await real.exportBackup(7),before);
  click(button('Повторить заказ'));await until(()=>has('Повтор заказа: новый черновик')&&has('QA Клиент актуальный'));
  click(button('Оставить ручной строкой'));render();change(find('select',p=>p['aria-label']==='Выбрать из каталога: позиция 3'),'unit');render();
  click(button('Оставить ручной строкой'));render();assert.equal(button('Сохранить заказ как черновик').props.disabled,false);
  const form=find('form');submit(form);submit(form);await until(()=>has('Черновик сохранён на устройстве.')&&has('Позиции заказа'));assert.equal(creates,1);
  const orders=await real.listLocalOrders(),copy=orders.find(o=>o.id!=='old')!;assert.equal(orders.length,2);assert.equal(copy.status,'draft');assert.equal(copy.revision,0);assert.equal(copy.dueDate,null);assert.equal(copy.notes,'');assert.deepEqual(copy.payments,[]);assert.equal(copy.clientSnapshot?.clientRevision,currentClient.revision);
  assert.deepEqual(copy.lines.map(l=>[l.quantityMilli,l.unit,l.unitPrice,l.unitCost,l.catalogSnapshot?.catalogVersion]),[[2000,'piece',2300,700,fresh.revision],[2000,'piece',null,null,undefined],[2000,'kg',1000,500,1],[1000,'piece',null,null,undefined]]);
  assert.ok(copy.lines.every(l=>l.fulfilledMilli===0&&l.cancelledMilli===0&&!original.lines.some(old=>old.id===l.id)));assert.deepEqual(await real.readLocalOrder('old'),original);
  const after=await real.exportBackup(7);assert.deepEqual(after.stockLedgers,before.stockLedgers);assert.deepEqual(after.directoryRecords,before.directoryRecords);assert.deepEqual(after.directoryOperations,before.directoryOperations);assert.equal(after.orderOperations.length,before.orderOperations.length+1);
 }finally{for(const item of slots)item.cleanup?.();Reflect.deleteProperty(globalThis,'window');real.close();}
});

test('repeat order rejects a valid retired draft callback, requires reselect on concurrent price change, and preserves an exact retry',async()=>{
 const OrdersPanel=await loadOrdersPanel(),real=await openLocalStore(new IDBFactory(),'repeat-stale-price');await real.updateState(s=>createWorkspace(s,'biz','QA','universal'));
 const base={businessId:'biz',id:'sku',name:'QA Товар',kind:'product' as const,unit:'piece' as const,active:true,unitCost:500,priceRule:{kind:'manual' as const,unitPrice:1000}};
 const sku=await real.createLocalCatalogItem(base,'sku');
 await real.createLocalOrder({businessId:'biz',id:'old',clientId:'unverified-client',title:'QA Повтор актуальной цены',lines:[{id:'one',label:sku.name,unit:'piece',quantityMilli:1000,unitPrice:1000,unitCost:500,catalogSnapshot:snapshotCatalogItem(sku,'biz')}]},'old');
 let calls=0,lost=false,recorded:{id:string;opId:string}[]=[];
 store={...real,createLocalOrder:async(input,opId)=>{calls++;recorded.push({id:input.id,opId});const result=await real.createLocalOrder(input,opId);if(!lost){lost=true;throw Error('QA lost create acknowledgment');}return result;}};
 component=()=>OrdersPanel({store,businessId:'biz',businessName:'QA',demo:false,demoEntries:[],parentBusy:false,isParentBusy:()=>parentBusy,onChanged(){},onWorkspaceChanged(){},onInteractionState:(dirty,busy)=>{interaction={dirty,busy};}});
 Object.assign(globalThis,{window:{addEventListener(){},removeEventListener(){},confirm(){return true;}}});slots=[];parentBusy=false;
 const initial=await real.exportBackup(3);
 async function repeat(){
  click(button('Повторить заказ'));await until(()=>has('Повтор заказа: новый черновик')&&has('Прежний клиент недоступен'));
  assert.equal(button('Сохранить заказ как черновик').props.disabled,true);click(button('Продолжить без клиента'));render();assert.equal(button('Сохранить заказ как черновик').props.disabled,false);
 }
 try{
  await until(()=>has('QA Повтор актуальной цены'));click(button('Подробнее'));await until(()=>has('Позиции заказа')&&!button('Подтвердить заказ').props.disabled);
  const formerConfirm=button('Подтвердить заказ');await repeat();click(formerConfirm);await tick();assert.deepEqual(await real.exportBackup(3),initial,'hidden source order control may not confirm the original while reviewing the repeat');
  const retired=find('form');click(button('Назад'));submit(retired);assert.equal(calls,0);render();
  await repeat();submit(retired);assert.equal(calls,0);assert.deepEqual(await real.exportBackup(3),initial);
  const updated=await real.updateLocalCatalogItem({...base,unitCost:800,priceRule:{kind:'manual',unitPrice:2400}},0,'new-price'),before=await real.exportBackup(3);
  submit(find('form'));await until(()=>has('Источник требует проверки'));assert.equal(calls,1);assert.deepEqual(await real.exportBackup(3),before);assert.equal(button('Сохранить заказ как черновик').props.disabled,true);
  click(button('Обновить справочники'));await until(()=>visible.some(n=>n.type==='option'&&text(n.props.children).includes('24,00 ₽')));
  change(find('select',p=>p['aria-label']==='Выбрать из каталога: позиция 1'),'sku');render();assert.ok(visible.some(n=>n.type==='input'&&n.props.value==='24,00'));
  submit(find('form'));await until(()=>has('Проверьте создание заказа')&&button('Повторить ту же операцию').props.disabled===false);assert.equal(calls,2);assert.equal((await real.listLocalOrders()).length,2);
  click(button('Повторить ту же операцию'));await until(()=>has('Черновик сохранён на устройстве.')&&has('Позиции заказа'));assert.equal(calls,3);assert.deepEqual(recorded[1],recorded[2]);assert.equal(recorded[0].id,recorded[1].id);assert.notEqual(recorded[0].opId,recorded[1].opId);
  const rows=await real.listLocalOrders(),copy=rows.find(o=>o.id!=='old')!;assert.equal(rows.length,2);assert.equal(copy.clientId,null);assert.equal(copy.lines[0].unitPrice,2400);assert.equal(copy.lines[0].unitCost,800);assert.equal(copy.lines[0].catalogSnapshot?.catalogVersion,updated.revision);assert.equal(copy.confirmed,false);
  const final=await real.exportBackup(3);assert.deepEqual(final.stockLedgers,before.stockLedgers);assert.equal(final.orderOperations.length,before.orderOperations.length+1);
 }finally{for(const item of slots)item.cleanup?.();Reflect.deleteProperty(globalThis,'window');real.close();}
});

test('delayed repeat directory read from store A cannot overwrite a repeat preview in store B with the same IDs',async()=>{
 const OrdersPanel=await loadOrdersPanel();
 async function seed(name:string,price:number){
  const real=await openLocalStore(new IDBFactory(),'repeat-context-'+name);await real.updateState(s=>createWorkspace(s,'biz','QA','universal'));
  const sku=await real.createLocalCatalogItem({businessId:'biz',id:'sku',name:'QA Card '+name,kind:'product',unit:'piece',active:true,unitCost:500,priceRule:{kind:'manual',unitPrice:price}},'sku');
  await real.createLocalOrder({businessId:'biz',id:'same',title:'QA Order '+name,lines:[{id:'one',label:sku.name,unit:'piece',quantityMilli:1000,unitPrice:price,unitCost:500,catalogSnapshot:snapshotCatalogItem(sku,'biz')}]},'create');
  let gate:Promise<void>|null=null,reads=0,finished=0;
  const proxy:LocalStore={...real,listLocalCatalogItems:async()=>{reads++;const rows=await real.listLocalCatalogItems();if(gate)await gate;finished++;return rows;}};
  return {real,proxy,reads:()=>reads,finished:()=>finished,hold(){let release!:()=>void;gate=new Promise<void>(ok=>release=ok);return ()=>{gate=null;release();};}};
 }
 const a=await seed('A',1000),b=await seed('B',2500),beforeA=await a.real.exportBackup(3),beforeB=await b.real.exportBackup(3);store=a.proxy;
 component=()=>OrdersPanel({store,businessId:'biz',businessName:'QA',demo:false,demoEntries:[],parentBusy:false,isParentBusy:()=>parentBusy,onChanged(){},onWorkspaceChanged(){},onInteractionState:(dirty,busy)=>{interaction={dirty,busy};}});
 Object.assign(globalThis,{window:{addEventListener(){},removeEventListener(){},confirm(){return true;}}});slots=[];parentBusy=false;
 try{
  await until(()=>has('QA Order A'));click(button('Подробнее'));await until(()=>has('Позиции заказа'));
  const release=a.hold();click(button('Повторить заказ'));await until(()=>a.reads()===1);
  store=b.proxy;render();await until(()=>has('QA Order B'));click(button('Подробнее'));await until(()=>has('Позиции заказа'));
  click(button('Повторить заказ'));await until(()=>has('Повтор заказа: новый черновик')&&visible.some(n=>n.type==='input'&&n.props.value==='25,00'));const current=find('form');release();await until(()=>a.finished()===1);render();
  assert.ok(visible.some(n=>n.type==='input'&&n.props.value==='25,00'));assert.equal(visible.some(n=>n.type==='input'&&n.props.value==='10,00'),false);
  submit(current);await until(()=>has('Черновик сохранён на устройстве.'));assert.deepEqual(await a.real.exportBackup(3),beforeA);const after=await b.real.exportBackup(3);assert.equal(after.orders.length,2);assert.equal(after.orderOperations.length,beforeB.orderOperations.length+1);assert.deepEqual(after.stockLedgers,beforeB.stockLedgers);
 }finally{for(const item of slots)item.cleanup?.();Reflect.deleteProperty(globalThis,'window');a.real.close();b.real.close();}
});

test('actual quick sale requires explicit cash choice; partial amount, cancel, full and zero payments produce only verified completed orders',async()=>{
 const OrdersPanel=await loadOrdersPanel(),real=await openLocalStore(new IDBFactory(),'quick-sale-panel');await real.updateState(s=>createWorkspace(s,'biz','QA','universal'));
 const item=await real.createLocalCatalogItem({businessId:'biz',id:'sku',name:'QA товар',kind:'product',unit:'piece',active:true,unitCost:500,priceRule:{kind:'manual',unitPrice:1000}},'sku');
 await real.applyLocalStock({businessId:'biz',catalogId:item.id,unit:'piece',opId:'open',expectedRevision:0,action:{type:'opening',quantityMilli:5000}});
 let calls=0;store={...real,completeLocalQuickSale:async(...a)=>{calls++;return real.completeLocalQuickSale(...a);}};
 component=()=>OrdersPanel({store,businessId:'biz',businessName:'QA',demo:false,demoEntries:[],parentBusy:false,isParentBusy:()=>parentBusy,onChanged(){},onWorkspaceChanged(){},onInteractionState:(dirty,busy)=>{interaction={dirty,busy};}});
 Object.assign(globalThis,{window:{addEventListener(){},removeEventListener(){},confirm(){return true;}}});slots=[];parentBusy=false;
 async function open(){
  await until(()=>has('Быстрая продажа'));click(button('Быстрая продажа'));await until(()=>has('Быстрая продажа')&&visible.some(n=>n.type==='select'&&n.props['aria-label']==='Выбрать из каталога: позиция 1'&&!n.props.disabled));
  change(find('select',p=>p['aria-label']==='Выбрать из каталога: позиция 1'),'sku');render();assert.ok(has('Итого: 10,00 ₽'));assert.equal(button('Подтвердить продажу').props.disabled,true);
  assert.ok(!visible.some(n=>n.type==='legend'&&text(n.props.children)==='Клиент (необязательно)'));
 }
 const payment=(choice:string)=>{change(find('select',p=>p['aria-label']==='Полученная оплата'),choice);render();};
 const amount=(value:string)=>{change(find('input',p=>p['aria-label']==='Фактически получено, ₽'),value);render();};
 try{
  const before=await real.exportBackup(3);
  await open();const noChoice=find('form');submit(noChoice);assert.equal(calls,0);
  payment('partial');amount('11,00');assert.equal(button('Подтвердить продажу').props.disabled,true);submit(find('form'));assert.equal(calls,0);
  amount('4,00');assert.equal(button('Подтвердить продажу').props.disabled,false);assert.ok(has('Осталось получить: 6,00 ₽'));
  const retired=find('form');click(button('Назад'));submit(retired);assert.equal(calls,0);assert.deepEqual(await real.exportBackup(3),before);
  await open();submit(retired);assert.equal(calls,0);
  payment('partial');amount('4,00');submit(find('form'));submit(find('form'));await until(()=>has('Продажа сохранена')&&has('Позиции заказа'));assert.equal(calls,1);
  click(button('К списку'));await open();payment('full');assert.ok(has('Получено: 10,00 ₽'));change(find('input',p=>p['aria-label']==='Фактическая дата оплаты'),'');render();submit(find('form'));await until(()=>has('Продажа сохранена')&&has('Позиции заказа'));
  click(button('К списку'));await open();payment('none');assert.ok(has('Осталось получить: 10,00 ₽'));assert.ok(!visible.some(n=>n.props['aria-label']==='Фактическая дата оплаты'));submit(find('form'));await until(()=>has('Продажа сохранена')&&has('Позиции заказа'));
  const orders=await real.listLocalOrders();assert.equal(calls,3);assert.equal(orders.length,3);assert.ok(orders.every(o=>o.clientId===null&&o.status==='completed'&&o.lines[0].fulfilledMilli===1000));assert.deepEqual(orders.map(o=>o.payments.reduce((sum,p)=>sum+p.amount,0)).sort((a,b)=>a-b),[0,400,1000]);assert.ok(!Object.hasOwn(orders.find(o=>o.payments[0]?.amount===1000)!.payments[0],'payment'));assert.equal(stockSummary(v1Ledger((await real.readLocalStock('sku'))!)).physicalMilli,2000);
 }finally{for(const item of slots)item.cleanup?.();Reflect.deleteProperty(globalThis,'window');real.close();}
});

test('quick sale UI shortage is editable, changing quantity clears cash choice; lost acknowledgement retries the exact sale with no duplicate',async()=>{
 const OrdersPanel=await loadOrdersPanel(),real=await openLocalStore(new IDBFactory(),'quick-sale-retry');await real.updateState(s=>createWorkspace(s,'biz','QA','universal'));
 await real.createLocalCatalogItem({businessId:'biz',id:'sku',name:'QA товар',kind:'product',unit:'piece',active:true,unitCost:500,priceRule:{kind:'manual',unitPrice:1000}},'sku');
 await real.applyLocalStock({businessId:'biz',catalogId:'sku',unit:'piece',opId:'open',expectedRevision:0,action:{type:'opening',quantityMilli:1000}});
 let calls:unknown[][]=[],lost=false;store={...real,completeLocalQuickSale:async(...a)=>{calls.push(structuredClone(a));const result=await real.completeLocalQuickSale(...a);if(!lost){lost=true;throw Error('QA lost acknowledgment');}return result;}};
 component=()=>OrdersPanel({store,businessId:'biz',businessName:'QA',demo:false,demoEntries:[],parentBusy:false,isParentBusy:()=>parentBusy,onChanged(){},onWorkspaceChanged(){},onInteractionState:(dirty,busy)=>{interaction={dirty,busy};}});
 Object.assign(globalThis,{window:{addEventListener(){},removeEventListener(){},confirm(){return true;}}});slots=[];parentBusy=false;
 try{
  await until(()=>has('Быстрая продажа'));click(button('Быстрая продажа'));await until(()=>visible.some(n=>n.type==='select'&&n.props['aria-label']==='Выбрать из каталога: позиция 1'&&!n.props.disabled));
  change(find('select',p=>p['aria-label']==='Выбрать из каталога: позиция 1'),'sku');render();
  change(find('input',p=>p.inputMode==='decimal'&&p.value==='1'),'2');render();change(find('select',p=>p['aria-label']==='Полученная оплата'),'full');render();
  const before=await real.exportBackup(3);submit(find('form'));await until(()=>has('Недостаточно физического резерва')&&!button('Подтвердить продажу').props.disabled);assert.equal(calls.length,1);assert.deepEqual(await real.exportBackup(3),before);
  change(find('input',p=>p.inputMode==='decimal'&&p.value==='2'),'1');render();assert.equal(find('select',p=>p['aria-label']==='Полученная оплата').props.value,'');assert.equal(button('Подтвердить продажу').props.disabled,true);
  change(find('select',p=>p['aria-label']==='Полученная оплата'),'full');render();
  for(const [tag,label,value] of [['input','Фактическая дата оплаты','2027-01-02'],['select','Способ оплаты','card'],['input','Счёт оплаты','Банк'],['input','Источник оплаты','QA терминал']]){change(find(tag,p=>p['aria-label']===label),value);render();}
  const form=find('form');submit(form);submit(form);await until(()=>has('Проверьте сохранение быстрой продажи')&&has('Повторить ту же операцию'));assert.equal(calls.length,2);assert.equal(interaction.busy,true);
  const saved=await real.exportBackup(7);assert.equal(saved.orders.length,1);assert.equal(stockSummary(v1Ledger((await real.readLocalStock('sku'))!)).physicalMilli,0);
  click(button('Повторить ту же операцию'));await until(()=>has('Продажа сохранена')&&has('Позиции заказа'));
  assert.equal(calls.length,3);assert.deepEqual(calls[1],calls[2]);assert.deepEqual(calls[1][3],{date:'2027-01-02',method:'card',source:'QA терминал',account:'Банк'});assert.deepEqual((await real.listLocalOrders())[0].payments[0].payment,calls[1][3]);assert.ok(has('2027-01-02')&&has('QA терминал')&&has('Банк'));assert.deepEqual(await real.exportBackup(7),saved);assert.equal(interaction.busy,false);
 }finally{for(const item of slots)item.cleanup?.();Reflect.deleteProperty(globalThis,'window');real.close();}
});

test('quick sale callback from an old store cannot sell in either business after same-ID context switch',async()=>{
 const OrdersPanel=await loadOrdersPanel();
 async function prepare(price:number){
  const real=await openLocalStore(new IDBFactory(),'quick-sale-context');await real.updateState(s=>createWorkspace(s,'biz','QA','universal'));
  await real.createLocalCatalogItem({businessId:'biz',id:'sku',name:'QA товар',kind:'product',unit:'piece',active:true,unitCost:500,priceRule:{kind:'manual',unitPrice:price}},'sku');
  let calls=0;return {real,wrapped:{...real,completeLocalQuickSale:async(...a:Parameters<LocalStore['completeLocalQuickSale']>)=>{calls++;return real.completeLocalQuickSale(...a);}},calls:()=>calls};
 }
 const a=await prepare(1000),b=await prepare(2500);store=a.wrapped;
 component=()=>OrdersPanel({store,businessId:'biz',businessName:'QA',demo:false,demoEntries:[],parentBusy:false,isParentBusy:()=>parentBusy,onChanged(){},onWorkspaceChanged(){},onInteractionState:(dirty,busy)=>{interaction={dirty,busy};}});
 Object.assign(globalThis,{window:{addEventListener(){},removeEventListener(){},confirm(){return true;}}});slots=[];parentBusy=false;
 async function open(){await until(()=>has('Быстрая продажа'));click(button('Быстрая продажа'));await until(()=>visible.some(n=>n.type==='select'&&n.props['aria-label']==='Выбрать из каталога: позиция 1'&&!n.props.disabled));change(find('select',p=>p['aria-label']==='Выбрать из каталога: позиция 1'),'sku');render();change(find('select',p=>p['aria-label']==='Полученная оплата'),'none');render();}
 try{
  const old=await a.real.exportBackup(3);await open();const retired=find('form');store=b.wrapped;await until(()=>has('Заказов ещё нет')&&has('Быстрая продажа'));await open();
  assert.ok(has('Итого: 25,00 ₽'));submit(retired);assert.equal(a.calls(),0);assert.equal(b.calls(),0);submit(find('form'));await until(()=>has('Продажа сохранена')&&has('Позиции заказа'));
  assert.equal(b.calls(),1);assert.deepEqual(await a.real.exportBackup(3),old);const [sold]=await b.real.listLocalOrders();assert.equal(sold.lines[0].unitPrice,2500);assert.equal(sold.status,'completed');
 }finally{for(const item of slots)item.cleanup?.();Reflect.deleteProperty(globalThis,'window');a.real.close();b.real.close();}
});

test('retired quick sale retry cannot complete an explicitly rejected and cancelled sale after stock replenishment',async()=>{
 const OrdersPanel=await loadOrdersPanel(),real=await openLocalStore(new IDBFactory(),'quick-sale-retired-retry');await real.updateState(s=>createWorkspace(s,'biz','QA','universal'));
 await real.createLocalCatalogItem({businessId:'biz',id:'sku',name:'QA товар',kind:'product',unit:'piece',active:true,unitCost:500,priceRule:{kind:'manual',unitPrice:1000}},'sku');
 await real.applyLocalStock({businessId:'biz',catalogId:'sku',unit:'piece',opId:'open',expectedRevision:0,action:{type:'opening',quantityMilli:1000}});
 let calls:Parameters<LocalStore['completeLocalQuickSale']>[]=[],latest:Promise<unknown>=Promise.resolve(),loseFirst=true,loseAcknowledgment=false;
 store={...real,completeLocalQuickSale:(...a)=>{
  calls.push(structuredClone(a));const result=(async()=>{
   if(loseFirst){loseFirst=false;throw Error('QA unknown pretransaction failure');}
   const saved=await real.completeLocalQuickSale(...a);
   if(loseAcknowledgment){loseAcknowledgment=false;throw Error('QA lost acknowledgment');}return saved;
  })();latest=result;return result;
 }};
 component=()=>OrdersPanel({store,businessId:'biz',businessName:'QA',demo:false,demoEntries:[],parentBusy:false,isParentBusy:()=>parentBusy,onChanged(){},onWorkspaceChanged(){},onInteractionState:(dirty,busy)=>{interaction={dirty,busy};}});
 Object.assign(globalThis,{window:{addEventListener(){},removeEventListener(){},confirm(){return true;}}});slots=[];parentBusy=false;
 async function open(qty:string){
  await until(()=>has('Быстрая продажа'));click(button('Быстрая продажа'));await until(()=>visible.some(n=>n.type==='select'&&n.props['aria-label']==='Выбрать из каталога: позиция 1'&&!n.props.disabled));
  change(find('select',p=>p['aria-label']==='Выбрать из каталога: позиция 1'),'sku');render();change(find('input',p=>p.inputMode==='decimal'&&p.value==='1'),qty);render();change(find('select',p=>p['aria-label']==='Полученная оплата'),'full');render();
 }
 try{
  await open('2');const before=await real.exportBackup(3);
  submit(find('form'));await until(()=>has('Проверьте сохранение быстрой продажи')&&!button('Повторить ту же операцию').props.disabled);assert.equal(calls.length,1);assert.deepEqual(await real.exportBackup(3),before);
  const retired=button('Повторить ту же операцию');click(retired);await until(()=>has('Недостаточно физического резерва')&&!button('Подтвердить продажу').props.disabled);assert.equal(calls.length,2);assert.deepEqual(calls[0],calls[1]);assert.deepEqual(await real.exportBackup(3),before);
  click(button('Назад'));await until(()=>has('Заказов ещё нет')&&has('Быстрая продажа'));await real.applyLocalStock({businessId:'biz',catalogId:'sku',unit:'piece',expectedRevision:1,opId:'intake',action:{type:'intake',quantityMilli:1000}});
  const replenished=await real.exportBackup(3);assert.equal(stockSummary(v1Ledger((await real.readLocalStock('sku'))!)).physicalMilli,2000);
  click(retired);await latest.catch(()=>{});await tick();render();
  assert.deepEqual(await real.exportBackup(3),replenished,'Отменённая продажа не должна появиться после старого retry-callback и прихода склада.');assert.equal(calls.length,2);assert.equal(await real.readLocalOrder(calls[0][0].id),null);
  await open('1');click(retired);assert.equal(calls.length,2);
  loseAcknowledgment=true;submit(find('form'));await until(()=>has('Проверьте сохранение быстрой продажи')&&!button('Повторить ту же операцию').props.disabled);assert.equal(calls.length,3);
  const current=button('Повторить ту же операцию');click(retired);assert.equal(calls.length,3);click(current);await until(()=>has('Продажа сохранена')&&has('Позиции заказа'));assert.equal(calls.length,4);assert.deepEqual(calls[2],calls[3]);
  const sold=await real.exportBackup(7);assert.equal(sold.orders.length,1);assert.equal(stockSummary(v1Ledger((await real.readLocalStock('sku'))!)).physicalMilli,1000);assert.equal(sold.orderOperations.length,replenished.orderOperations.length+4);
  click(current);await latest.catch(()=>{});await tick();assert.equal(calls.length,4);assert.deepEqual(await real.exportBackup(7),sold);
 }finally{for(const item of slots)item.cleanup?.();Reflect.deleteProperty(globalThis,'window');real.close();}
});

test('actual archive screen keeps closed orders in separate list and board, can repeat or return, never changes stock or cash',async()=>{
 const OrdersPanel=await loadOrdersPanel(),real=await openLocalStore(new IDBFactory(),'order-archive-ui');await real.updateState(s=>createWorkspace(s,'biz','QA','universal'));
 const item=await real.createLocalCatalogItem({businessId:'biz',id:'sku',name:'QA товар',kind:'product',unit:'piece',active:true,unitCost:500,priceRule:{kind:'manual',unitPrice:1000}},'sku');
 await real.applyLocalStock({businessId:'biz',catalogId:'sku',unit:'piece',opId:'open',expectedRevision:0,action:{type:'opening',quantityMilli:5000}});
 const sale=await real.completeLocalQuickSale({businessId:'biz',id:'sale',title:'QA Архивный заказ',lines:[{id:'a',label:item.name,unit:'piece',quantityMilli:1000,unitPrice:1000,unitCost:500,catalogSnapshot:snapshotCatalogItem(item,'biz')}]},'sale',1000);
 await real.createLocalOrder({businessId:'biz',id:'draft',title:'QA Открытый черновик',lines:[{id:'d',label:'QA',unit:'piece',quantityMilli:1000,unitPrice:1000,unitCost:500}]},'draft');
 store=real;component=()=>OrdersPanel({store,businessId:'biz',businessName:'QA',demo:false,demoEntries:[],parentBusy:false,isParentBusy:()=>parentBusy,onChanged(){},onWorkspaceChanged(){},onInteractionState:(dirty,busy)=>{interaction={dirty,busy};}});
 Object.assign(globalThis,{window:{addEventListener(){},removeEventListener(){},confirm(){return true;}}});slots=[];parentBusy=false;
 const before=await real.exportBackup(7);
 function details(title:string){const card=find('article',p=>text(p.children).includes(title));const b=nodes(card.props.children).find(n=>n.type==='button'&&text(n.props.children)==='Подробнее');assert.ok(b);click(b);}
 try{
  await until(()=>has('QA Архивный заказ')&&has('QA Открытый черновик'));details('QA Открытый черновик');await until(()=>has('Позиции заказа'));assert.ok(!visible.some(n=>n.type==='button'&&text(n.props.children)==='Переместить в архив'));click(button('К списку'));await until(()=>has('QA Архивный заказ'));
  details('QA Архивный заказ');await until(()=>has('Позиции заказа')&&has('Переместить в архив'));click(button('Переместить в архив'));await until(()=>has('Заказ в архиве')&&has('Вернуть в список'));
  const hidden=(await real.readLocalOrder(sale.id))!;assert.equal(hidden.archived,true);assert.equal(hidden.revision,sale.revision+1);
  click(button('К списку'));await until(()=>has('QA Открытый черновик')&&!has('QA Архивный заказ'));change(find('select',p=>p.value==='all'),'archive');render();assert.ok(has('QA Архивный заказ'));assert.ok(!has('QA Открытый черновик'));
  click(button('Доска'));render();assert.ok(has('QA Архивный заказ'));assert.ok(!has('QA Открытый черновик'));details('QA Архивный заказ');await until(()=>has('Заказ в архиве')&&has('Повторить заказ'));
  click(button('Повторить заказ'));await until(()=>has('Повтор заказа: новый черновик'));click(button('Назад'));await until(()=>has('Заказ в архиве'));
  click(button('Вернуть в список'));await until(()=>!has('Заказ в архиве')&&has('Переместить в архив'));click(button('К списку'));await until(()=>has('Нет заказов по фильтру'));
  change(find('select',p=>p.value==='archive'),'all');render();assert.ok(has('QA Архивный заказ'));assert.ok(has('QA Открытый черновик'));
  const after=await real.exportBackup(7);assert.deepEqual(after.stockLedgers,before.stockLedgers);assert.deepEqual(after.directoryRecords,before.directoryRecords);assert.deepEqual(after.directoryOperations,before.directoryOperations);assert.equal(after.orderOperations.length,before.orderOperations.length+2);assert.equal('archived'in (await real.readLocalOrder(sale.id))!,false);assert.deepEqual((await real.readLocalOrder(sale.id))!.payments,sale.payments);
 }finally{for(const item of slots)item.cleanup?.();Reflect.deleteProperty(globalThis,'window');real.close();}
});

test('obsolete archive retry cannot hide paid order after user reconciles the failed attempt; genuine lost acknowledgement replay works',async()=>{
 const OrdersPanel=await loadOrdersPanel(),real=await openLocalStore(new IDBFactory(),'order-archive-stale-retry');await real.updateState(s=>createWorkspace(s,'biz','QA','universal'));
 const sale=await real.completeLocalQuickSale({businessId:'biz',id:'sale',title:'QA Архивный заказ',lines:[{id:'a',label:'QA',unit:'piece',quantityMilli:1000,unitPrice:1000,unitCost:500}]},'sale',1000);
 let calls:Parameters<LocalStore['applyLocalOrder']>[0][]=[],latest:Promise<unknown>=Promise.resolve(),mode:'pre'|'lost'|'ok'='pre';
 store={...real,applyLocalOrder:command=>{
  calls.push(structuredClone(command));const result=(async()=>{
   if(mode==='pre'){mode='ok';throw Error('QA unknown pretransaction failure');}
   const saved=await real.applyLocalOrder(command);if(mode==='lost'){mode='ok';throw Error('QA lost acknowledgment');}return saved;
  })();latest=result;return result;
 }};
 component=()=>OrdersPanel({store,businessId:'biz',businessName:'QA',demo:false,demoEntries:[],parentBusy:false,isParentBusy:()=>parentBusy,onChanged(){},onWorkspaceChanged(){},onInteractionState:(dirty,busy)=>{interaction={dirty,busy};}});
 Object.assign(globalThis,{window:{addEventListener(){},removeEventListener(){},confirm(){return true;}}});slots=[];parentBusy=false;
 try{
  const before=await real.exportBackup(7);
  await until(()=>has('QA Архивный заказ'));click(button('Подробнее'));await until(()=>has('Переместить в архив'));click(button('Переместить в архив'));
  await until(()=>has('Проверьте сохранение')&&!button('Повторить ту же операцию').props.disabled);assert.equal(calls.length,1);const retired=button('Повторить ту же операцию');click(button('Сверить с базой'));await until(()=>has('Операция не записана')&&!button('Переместить в архив').props.disabled);
  click(button('К списку'));await until(()=>has('QA Архивный заказ')&&has('Подробнее'));click(retired);await latest.catch(()=>{});await tick();render();
  assert.deepEqual(await real.exportBackup(7),before,'После явной сверки без записи старый callback не вправе скрыть заказ.');assert.equal(calls.length,1);assert.deepEqual(await real.readLocalOrder(sale.id),sale);
  click(button('Подробнее'));await until(()=>has('Переместить в архив'));mode='lost';click(button('Переместить в архив'));await until(()=>has('Проверьте сохранение')&&!button('Повторить ту же операцию').props.disabled);const current=button('Повторить ту же операцию');assert.equal(calls.length,2);
  click(retired);assert.equal(calls.length,2);click(current);await until(()=>has('Заказ в архиве')&&has('Вернуть в список'));assert.equal(calls.length,3);assert.deepEqual(calls[1],calls[2]);
  const stored=await real.exportBackup(7);click(current);await latest.catch(()=>{});await tick();assert.equal(calls.length,3);assert.deepEqual(await real.exportBackup(7),stored);
 }finally{for(const item of slots)item.cleanup?.();Reflect.deleteProperty(globalThis,'window');real.close();}
});

test('archive UI warns exact debt and refund, refuses stale warned amount after payment, and preserves archived payment actions',async()=>{
 const OrdersPanel=await loadOrdersPanel(),real=await openLocalStore(new IDBFactory(),'order-archive-obligations-ui');await real.updateState(s=>createWorkspace(s,'biz','QA','universal'));
 const sale=await real.completeLocalQuickSale({businessId:'biz',id:'unpaid',title:'QA Долг',lines:[{id:'a',label:'QA',unit:'piece',quantityMilli:1000,unitPrice:1000,unitCost:500}]},'unpaid',0);
 let refund=await real.createLocalOrder({businessId:'biz',id:'refund',title:'QA Возврат',lines:[{id:'a',label:'QA',unit:'piece',quantityMilli:2000,unitPrice:1000,unitCost:500}]},'ref-create');
 for(const [opId,action] of [['ref-confirm',{type:'confirm'}],['ref-pay',{type:'receive',amount:2000}],['ref-issue',{type:'fulfill_line',lineId:'a',quantityMilli:1000}],['ref-cancel',{type:'cancel_all'}]] as [string,Parameters<LocalStore['applyLocalOrder']>[0]['action']][])refund=await real.applyLocalOrder({businessId:'biz',orderId:refund.id,opId,expectedRevision:refund.revision,action});
 let unknown=await real.createLocalOrder({businessId:'biz',id:'unknown',title:'QA Неопределённая цена',lines:[{id:'a',label:'QA',unit:'piece',quantityMilli:1000,unitPrice:null,unitCost:500}]},'unknown-create');
 for(const [opId,action] of [['unknown-confirm',{type:'confirm'}],['unknown-issue',{type:'fulfill_line',lineId:'a',quantityMilli:1000}]] as [string,Parameters<LocalStore['applyLocalOrder']>[0]['action']][])unknown=await real.applyLocalOrder({businessId:'biz',orderId:unknown.id,opId,expectedRevision:unknown.revision,action});
 let calls:Parameters<LocalStore['applyLocalOrder']>[0][]=[],warnings:string[]=[],approve=false;
 store={...real,applyLocalOrder:async command=>{calls.push(structuredClone(command));return real.applyLocalOrder(command);}};
 component=()=>OrdersPanel({store,businessId:'biz',businessName:'QA',demo:false,demoEntries:[],parentBusy:false,isParentBusy:()=>parentBusy,onChanged(){},onWorkspaceChanged(){},onInteractionState:(dirty,busy)=>{interaction={dirty,busy};}});
 Object.assign(globalThis,{window:{addEventListener(){},removeEventListener(){},confirm(message:string){warnings.push(message);return approve;}}});slots=[];parentBusy=false;
 function details(title:string){const card=find('article',p=>text(p.children).includes(title));const b=nodes(card.props.children).find(n=>n.type==='button'&&text(n.props.children)==='Подробнее');assert.ok(b);click(b);}
 try{
  const before=await real.exportBackup(7);
  await until(()=>has('QA Долг'));details('QA Долг');await until(()=>has('Переместить в архив')&&has('Осталось получить: 10,00 ₽'));
  click(button('Переместить в архив'));assert.ok(warnings.at(-1)?.includes('10,00 ₽'));assert.equal(calls.length,0);assert.deepEqual(await real.exportBackup(7),before);
  await real.applyLocalOrder({businessId:'biz',orderId:sale.id,opId:'peer-pay',expectedRevision:sale.revision,action:{type:'receive',amount:400}});
  const updated=await real.exportBackup(7);approve=true;click(button('Переместить в архив'));await until(()=>has('Проверьте сохранение')&&has('Версия заказа изменилась'));assert.ok(warnings.at(-1)?.includes('10,00 ₽'));assert.equal(calls.length,1);assert.deepEqual(await real.exportBackup(7),updated);
  click(button('Сверить с базой'));await until(()=>has('Осталось получить: 6,00 ₽')&&!button('Переместить в архив').props.disabled);click(button('Переместить в архив'));await until(()=>has('Заказ в архиве')&&has('Записать полученную оплату'));assert.ok(warnings.at(-1)?.includes('6,00 ₽'));assert.equal(calls.length,2);
  assert.deepEqual(calls[1].action,{type:'set_archived',archived:true,acknowledgedObligations:{remainingDue:600,refundDue:0}});
  click(button('Записать полученную оплату'));await until(()=>has('Отметь только уже полученные'));submit(find('form'));await until(()=>has('Заказ в архиве')&&!visible.some(n=>n.type==='button'&&text(n.props.children)==='Записать полученную оплату'));
  assert.equal((await real.readLocalOrder(sale.id))?.archived,true);assert.equal((await real.readLocalOrder(sale.id))?.payments.length,2);
  click(button('К списку'));await until(()=>has('QA Возврат')&&!has('QA Долг'));details('QA Возврат');await until(()=>has('Переместить в архив')&&has('Нужно вернуть: 10,00 ₽'));
  approve=false;click(button('Переместить в архив'));assert.ok(warnings.at(-1)?.includes('10,00 ₽'));assert.equal(calls.length,3);approve=true;click(button('Переместить в архив'));await until(()=>has('Заказ в архиве')&&has('Записать возврат денег'));
  assert.deepEqual(calls[3].action,{type:'set_archived',archived:true,acknowledgedObligations:{remainingDue:0,refundDue:1000}});
  click(button('Записать возврат денег'));await until(()=>has('Отметь только уже полученные'));submit(find('form'));await until(()=>has('Заказ в архиве')&&!visible.some(n=>n.type==='button'&&text(n.props.children)==='Записать возврат денег'));
  assert.equal((await real.readLocalOrder(refund.id))?.archived,true);assert.equal((await real.readLocalOrder(refund.id))?.payments.at(-1)?.kind,'refunded');assert.deepEqual((await real.exportBackup(7)).stockLedgers,before.stockLedgers);
  click(button('К списку'));await until(()=>has('QA Неопределённая цена'));details('QA Неопределённая цена');await until(()=>has('Переместить в архив')&&has('Сумма задолженности или возврата не определена.'));
  click(button('Переместить в архив'));await until(()=>has('Заказ в архиве')&&has('Сумма задолженности или возврата не определена.'));
  assert.ok(warnings.at(-1)?.includes('не определена')&&!warnings.at(-1)?.includes('₽'));assert.deepEqual(calls.at(-1)?.action,{type:'set_archived',archived:true,acknowledgedObligations:{remainingDue:null,refundDue:null}});
  assert.equal((await real.readLocalOrder(unknown.id))?.archived,true);assert.deepEqual((await real.exportBackup(7)).stockLedgers,before.stockLedgers);
 }finally{for(const item of slots)item.cleanup?.();Reflect.deleteProperty(globalThis,'window');real.close();}
});

test('actual order stages UI renames, reorders, adds and assigns a working stage without changing system status or stock',async()=>{
 const OrdersPanel=await loadOrdersPanel(),real=await openLocalStore(new IDBFactory(),'order-stages-ui');await real.updateState(s=>createWorkspace(s,'biz','QA','confectionery'));
 const item=await real.createLocalCatalogItem({businessId:'biz',id:'sku',name:'QA товар',kind:'product',unit:'piece',active:true,unitCost:500,priceRule:{kind:'manual',unitPrice:1000}},'sku');
 await real.applyLocalStock({businessId:'biz',catalogId:'sku',unit:'piece',opId:'open',expectedRevision:0,action:{type:'opening',quantityMilli:5000}});
 const draft=await real.createLocalOrder({businessId:'biz',id:'order',title:'QA Заказ на изготовление',lines:[{id:'a',label:item.name,unit:'piece',quantityMilli:1000,unitPrice:1000,unitCost:500,catalogSnapshot:snapshotCatalogItem(item,'biz')}]},'order');
 const original=await real.applyLocalOrder({businessId:'biz',orderId:draft.id,opId:'confirm',expectedRevision:0,action:{type:'confirm'}});
 await real.completeLocalQuickSale({businessId:'biz',id:'closed',title:'QA Завершённый',lines:[{id:'a',label:'QA',unit:'piece',quantityMilli:1000,unitPrice:1000,unitCost:500}]},'closed',1000);
 let workflow=orderWorkflow((await real.readState()).state.workspace!),saves=0;
 const onSaveWorkflow=async(base:OrderWorkflow,next:OrderWorkflow)=>{
  saves++;
  const record=await real.updateState(s=>{assert.deepEqual(orderWorkflow(s.workspace!),base);return setOrderWorkflow(s,next);});workflow=orderWorkflow(record.state.workspace!);return true;
 };
 store=real;component=()=>OrdersPanel({store,businessId:'biz',businessName:'QA',workflow,onSaveWorkflow,demo:false,demoEntries:[],parentBusy:false,isParentBusy:()=>parentBusy,onChanged(){},onWorkspaceChanged(){},onInteractionState:(dirty,busy)=>{interaction={dirty,busy};}});
 Object.assign(globalThis,{window:{addEventListener(){},removeEventListener(){},confirm(){return true;}}});slots=[];parentBusy=false;
 function details(title:string){const card=find('article',p=>text(p.children).includes(title));const b=nodes(card.props.children).find(n=>n.type==='button'&&text(n.props.children)==='Подробнее');assert.ok(b);click(b);}
 try{
  const before=await real.exportBackup(7),old=workflow,first=old.stages[0],second=old.stages[1];
  await until(()=>has('QA Заказ на изготовление')&&has('Настроить этапы'));click(button('Доска'));render();assert.equal(button('По этапам').props['aria-pressed'],true);assert.ok(has('Без текущего этапа'));click(button('Настроить этапы'));await until(()=>has('Настройка этапов')&&has('Сохранить этапы'));
  change(find('input',p=>p['aria-label']==='Название этапа 1'),'QA Переименован');render();click(find('button',p=>p['aria-label']==='Переместить этап 2 выше'));render();
  click(button('Добавить этап'));render();change(find('input',p=>p['aria-label']==='Название этапа '+(old.stages.length+1)),'QA Дополнительный');render();
  change(find('select',p=>p['aria-label']==='Доска по умолчанию'),'status');render();
  const retiredForm=find('form');submit(retiredForm);await until(()=>has('Этапы сохранены')&&has('QA Заказ на изготовление'));assert.equal(button('По статусам').props['aria-pressed'],true);assert.equal(orderWorkflow((await real.readState()).state.workspace!).boardGrouping,'status');assert.equal(saves,1);assert.equal(workflow.stages[0].id,second.id);assert.equal(workflow.stages[1].id,first.id);assert.equal(workflow.stages[1].name,'QA Переименован');const custom=workflow.stages.at(-1)!;assert.equal(custom.name,'QA Дополнительный');
  submit(retiredForm);assert.equal(saves,1);
  details('QA Заказ на изготовление');await until(()=>visible.some(n=>n.type==='select'&&n.props['aria-label']==='Рабочий этап'&&!n.props.disabled));change(find('select',p=>p['aria-label']==='Рабочий этап'),custom.id);await until(()=>has('QA Дополнительный')&&has('Изменение сохранено'));
  const selected=(await real.readLocalOrder(original.id))!;assert.equal(selected.status,'confirmed');assert.deepEqual(selected.workStage,custom);assert.deepEqual(selected.payments,original.payments);assert.deepEqual(selected.lines,original.lines);
  click(button('К списку'));await until(()=>has('QA Заказ на изготовление'));click(button('Доска'));render();click(button('По этапам'));render();
  const column=find('section',p=>String(p.className).includes('order-column')&&text(p.children).includes('QA Дополнительный'));assert.ok(text(column.props.children).includes('QA Заказ на изготовление'));
  const terminal=find('section',p=>String(p.className).includes('order-column')&&text(p.children).includes('Выполненные'));assert.ok(text(terminal.props.children).includes('QA Завершённый'));
  click(button('По статусам'));render();const confirmed=find('section',p=>String(p.className).includes('order-column')&&text(p.children).includes('Подтверждённые'));assert.ok(text(confirmed.props.children).includes('QA Заказ на изготовление'));
  details('QA Завершённый');await until(()=>has('Позиции заказа'));assert.ok(!visible.some(n=>n.type==='select'&&n.props['aria-label']==='Рабочий этап'&&!n.props.disabled));
  const after=await real.exportBackup(7);assert.equal(after.orderOperations.length,before.orderOperations.length+1);assert.deepEqual(after.stockLedgers,before.stockLedgers);assert.deepEqual(after.directoryRecords,before.directoryRecords);assert.deepEqual(after.directoryOperations,before.directoryOperations);
 }finally{for(const item of slots)item.cleanup?.();Reflect.deleteProperty(globalThis,'window');real.close();}
});

test('new order UI defaults to first stage, permits manual revision-zero snapshot, repeat uses current default and quick sale has no selector',async()=>{
 const OrdersPanel=await loadOrdersPanel(),real=await openLocalStore(new IDBFactory(),'order-stage-create-ui');await real.updateState(s=>createWorkspace(s,'biz','QA','confectionery'));
 await real.createLocalCatalogItem({businessId:'biz',id:'sku',name:'QA товар',kind:'product',unit:'piece',active:true,unitCost:500,priceRule:{kind:'manual',unitPrice:1000}},'sku');
 let flow=orderWorkflow((await real.readState()).state.workspace!);const initial=flow.stages[0],stage=flow.stages[1],third=flow.stages[2];
 const onSaveWorkflow=async(base:OrderWorkflow,next:OrderWorkflow)=>{const saved=await real.updateState(s=>setOrderWorkflow(s,next,base));flow=orderWorkflow(saved.state.workspace!);return true;};
 store=real;component=()=>OrdersPanel({store,businessId:'biz',businessName:'QA',workflow:flow,onSaveWorkflow,demo:false,demoEntries:[],parentBusy:false,isParentBusy:()=>parentBusy,onChanged(){},onWorkspaceChanged(){},onInteractionState:(dirty,busy)=>{interaction={dirty,busy};}});
 Object.assign(globalThis,{window:{addEventListener(){},removeEventListener(){},confirm(){return true;}}});slots=[];parentBusy=false;
 async function chooseCatalog(){await until(()=>visible.some(n=>n.type==='select'&&n.props['aria-label']==='Выбрать из каталога: позиция 1'&&!n.props.disabled));change(find('select',p=>p['aria-label']==='Выбрать из каталога: позиция 1'),'sku');render();}
 try{
  await until(()=>has('Создать первый заказ'));click(button('Создать первый заказ'));await chooseCatalog();assert.equal(find('select',p=>p['aria-label']==='Начальный этап').props.value,initial.id);
  change(find('select',p=>p['aria-label']==='Начальный этап'),stage.id);render();submit(find('form'));await until(()=>has('Черновик сохранён')&&has('Рабочий этап'));
  const [created]=await real.listLocalOrders();assert.deepEqual(created.workStage,stage);assert.equal(created.revision,0);
  const reordered={...flow,stages:[third,...flow.stages.filter(row=>row.id!==third.id)]};await real.updateState(s=>setOrderWorkflow(s,reordered));flow=reordered;render();
  click(button('Повторить заказ'));await until(()=>has('Повтор заказа: новый черновик'));assert.equal(find('select',p=>p['aria-label']==='Начальный этап').props.value,third.id);submit(find('form'));await until(()=>has('Черновик сохранён')&&has('Рабочий этап'));
  const repeated=(await real.listLocalOrders()).find(o=>o.id!==created.id)!;assert.deepEqual(repeated.workStage,third);assert.equal(repeated.revision,0);
  click(button('К списку'));await until(()=>has('Настроить этапы'));click(button('Настроить этапы'));await until(()=>has('Сохранить этапы'));const auto=find('input',p=>p['aria-label']==='Автоматически назначать первый этап');assert.equal(auto.props.checked,true);(auto.props.onChange as (e:unknown)=>void)({target:{checked:false}});render();
  submit(find('form'));await until(()=>has('Этапы сохранены')&&has('Новый заказ'));assert.equal(flow.autoAssignFirst,false);
  click(button('Новый заказ'));await chooseCatalog();assert.equal(find('select',p=>p['aria-label']==='Начальный этап').props.value,'');submit(find('form'));await until(()=>has('Черновик сохранён')&&has('Рабочий этап'));
  const unassigned=(await real.listLocalOrders()).find(o=>o.id!==created.id&&o.id!==repeated.id)!;assert.equal('workStage'in unassigned,false);assert.equal(unassigned.revision,0);
  click(button('К списку'));await until(()=>has('Быстрая продажа'));click(button('Быстрая продажа'));await chooseCatalog();assert.ok(!visible.some(n=>n.type==='select'&&n.props['aria-label']==='Начальный этап'));change(find('select',p=>p['aria-label']==='Полученная оплата'),'none');render();submit(find('form'));await until(()=>has('Продажа сохранена'));
  const quick=(await real.listLocalOrders()).find(o=>o.status==='completed')!;assert.equal('workStage'in quick,false);
  assert.deepEqual(await real.readLocalOrder(created.id),created);assert.deepEqual(await real.readLocalOrder(repeated.id),repeated);
 }finally{for(const item of slots)item.cleanup?.();Reflect.deleteProperty(globalThis,'window');real.close();}
});

test('stale initial stage renamed before save does not create an order and allows explicit reselection of current name',async()=>{
 const OrdersPanel=await loadOrdersPanel(),real=await openLocalStore(new IDBFactory(),'order-stage-create-stale');await real.updateState(s=>createWorkspace(s,'biz','QA','confectionery'));
 await real.createLocalCatalogItem({businessId:'biz',id:'sku',name:'QA товар',kind:'product',unit:'piece',active:true,unitCost:500,priceRule:{kind:'manual',unitPrice:1000}},'sku');
 let flow=orderWorkflow((await real.readState()).state.workspace!);const oldStage=flow.stages[0],newStage={...oldStage,name:'QA Новый этап'},renamed={...flow,stages:[newStage,...flow.stages.slice(1)]};let calls=0;
 store={...real,createLocalOrder:async(...a)=>{calls++;return real.createLocalOrder(...a);}};
 component=()=>OrdersPanel({store,businessId:'biz',businessName:'QA',workflow:flow,demo:false,demoEntries:[],parentBusy:false,isParentBusy:()=>parentBusy,onChanged(){},onWorkspaceChanged(){flow=renamed;},onInteractionState:(dirty,busy)=>{interaction={dirty,busy};}});
 Object.assign(globalThis,{window:{addEventListener(){},removeEventListener(){},confirm(){return true;}}});slots=[];parentBusy=false;
 try{
  await until(()=>has('Создать первый заказ'));click(button('Создать первый заказ'));await until(()=>visible.some(n=>n.type==='select'&&n.props['aria-label']==='Выбрать из каталога: позиция 1'&&!n.props.disabled));
  change(find('select',p=>p['aria-label']==='Выбрать из каталога: позиция 1'),'sku');render();change(find('select',p=>p['aria-label']==='Начальный этап'),oldStage.id);render();
  await real.updateState(w=>setOrderWorkflow(w,renamed));const before=await real.exportBackup(3);
  submit(find('form'));await until(()=>has('Начальный этап изменился')&&button('Сохранить заказ как черновик').props.disabled===true);assert.equal(calls,1);assert.deepEqual(await real.exportBackup(3),before);assert.ok(!has('Проверьте создание заказа'));
  change(find('select',p=>p['aria-label']==='Начальный этап'),newStage.id);render();submit(find('form'));await until(()=>has('Черновик сохранён')&&has('Рабочий этап'));assert.equal(calls,2);const [created]=await real.listLocalOrders();assert.deepEqual(created.workStage,newStage);assert.equal(created.revision,0);
 }finally{for(const item of slots)item.cleanup?.();Reflect.deleteProperty(globalThis,'window');real.close();}
});

test('automatic stage stale reorder in another connection requires explicit choice; lost acknowledgement exact retry preserves original revision-zero stage',async()=>{
 const OrdersPanel=await loadOrdersPanel(),factory=new IDBFactory(),real=await openLocalStore(factory,'order-stage-auto-race'),peer=await openLocalStore(factory,'order-stage-auto-race');
 await real.updateState(s=>createWorkspace(s,'biz','QA','confectionery'));
 await real.createLocalCatalogItem({businessId:'biz',id:'sku',name:'QA товар',kind:'product',unit:'piece',active:true,unitCost:500,priceRule:{kind:'manual',unitPrice:1000}},'sku');
 let flow=orderWorkflow((await real.readState()).state.workspace!);const first=flow.stages[0],second=flow.stages[1],reordered={...flow,stages:[second,first,...flow.stages.slice(2)]};let calls=0,lost=false;
 store={...real,createLocalOrder:async(...a)=>{calls++;const result=await real.createLocalOrder(...a);if(lost)throw Error('QA ack lost');return result;}};
 component=()=>OrdersPanel({store,businessId:'biz',businessName:'QA',workflow:flow,demo:false,demoEntries:[],parentBusy:false,isParentBusy:()=>parentBusy,onChanged(){},onWorkspaceChanged(){flow=reordered;},onInteractionState:(dirty,busy)=>{interaction={dirty,busy};}});
 Object.assign(globalThis,{window:{addEventListener(){},removeEventListener(){},confirm(){return true;}}});slots=[];parentBusy=false;
 async function chooseCatalog(){await until(()=>visible.some(n=>n.type==='select'&&n.props['aria-label']==='Выбрать из каталога: позиция 1'&&!n.props.disabled));change(find('select',p=>p['aria-label']==='Выбрать из каталога: позиция 1'),'sku');render();}
 try{
  await until(()=>has('Создать первый заказ'));click(button('Создать первый заказ'));await chooseCatalog();
  assert.equal(find('select',p=>p['aria-label']==='Начальный этап').props.value,first.id);
  await peer.updateState(s=>setOrderWorkflow(s,reordered));const before=await real.exportBackup(3);submit(find('form'));await until(()=>has('Начальный этап изменился')&&has('Сохранить заказ как черновик')&&button('Сохранить заказ как черновик').props.disabled===true);assert.equal(calls,1);assert.deepEqual(await real.exportBackup(3),before);
  change(find('select',p=>p['aria-label']==='Начальный этап'),first.id);render();submit(find('form'));await until(()=>has('Черновик сохранён')&&has('Рабочий этап'));assert.equal(calls,2);const [manual]=await real.listLocalOrders();assert.deepEqual(manual.workStage,first);
  click(button('К списку'));await until(()=>has('Новый заказ'));click(button('Новый заказ'));await chooseCatalog();assert.equal(find('select',p=>p['aria-label']==='Начальный этап').props.value,second.id);
  lost=true;submit(find('form'));await until(()=>has('Проверьте создание заказа')&&button('Повторить ту же операцию').props.disabled===false);assert.equal(calls,3);
  const already=(await real.listLocalOrders()).find(row=>row.id!==manual.id)!;assert.deepEqual(already.workStage,second);
  const disabled={...reordered,autoAssignFirst:false};await peer.updateState(s=>setOrderWorkflow(s,disabled));flow=disabled;render();lost=false;
  click(button('Повторить ту же операцию'));await until(()=>has('Черновик сохранён')&&has('Рабочий этап'));assert.equal(calls,4);assert.equal((await real.listLocalOrders()).length,2);assert.deepEqual(await real.readLocalOrder(already.id),already);assert.equal(already.revision,0);
 }finally{for(const item of slots)item.cleanup?.();Reflect.deleteProperty(globalThis,'window');real.close();peer.close();}
});

test('actual order confirmation reviews saved prepayment, cancellation retires the form, due date and lost acknowledgement preserve only agreed terms',async()=>{
 const OrdersPanel=await loadOrdersPanel(),real=await openLocalStore(new IDBFactory(),'prepayment-panel-qa');
 await real.updateState(s=>createWorkspace(s,'biz','QA','universal'));
 const item=await real.createLocalCatalogItem({businessId:'biz',id:'sku',name:'QA товар',kind:'product',unit:'piece',unitCost:null,priceRule:{kind:'manual',unitPrice:10000},prepaymentRule:{kind:'fixed',amount:501}},'create');
 const draft=await real.createLocalOrder({businessId:'biz',id:'order',title:'QA Предоплата',lines:[{id:'line',label:item.name,unit:'piece',quantityMilli:2000,unitPrice:10000,unitCost:null,catalogSnapshot:snapshotCatalogItem(item,'biz')}]},'draft');
 const before=await real.exportBackup(3);let calls=0;
 store={...real,applyLocalOrder:async cmd=>{calls++;await real.applyLocalOrder(cmd);throw Error('QA lost acknowledgment');}};
 component=()=>OrdersPanel({store,businessId:'biz',businessName:'QA',demo:false,demoEntries:[],parentBusy:false,isParentBusy:()=>parentBusy,onChanged(){},onWorkspaceChanged(){},onInteractionState:(dirty,busy)=>{interaction={dirty,busy};}});
 Object.assign(globalThis,{window:{addEventListener(){},removeEventListener(){},confirm(){return true;}}});slots=[];parentBusy=false;
 try{
  await until(()=>has('QA Предоплата'));click(button('Подробнее'));await until(()=>has('Предоплата по сохранённым условиям')&&has('10,02 ₽')&&button('Подтвердить заказ').props.disabled===false);
  click(button('Подтвердить заказ'));render();const first=find('form');assert.equal(calls,0);assert.deepEqual(await real.exportBackup(3),before);
  click(button('Отмена'));render();submit(first);assert.equal(calls,0);assert.deepEqual(await real.exportBackup(3),before);
  click(button('Подтвердить заказ'));render();change(find('input',p=>p['aria-label']==='Срок предоплаты'),'2030-01-02');render();submit(first);assert.equal(calls,0);
  const current=find('form');submit(current);submit(current);await until(()=>has('Проверьте сохранение')&&button('Сверить с базой').props.disabled===false);
  assert.equal(calls,1);const actual=(await real.readLocalOrder(draft.id))!;assert.equal(actual.prepayment?.amount,1002);assert.equal(actual.prepayment?.dueDate,'2030-01-02');assert.deepEqual(actual.payments,[]);
  click(button('Сверить с базой'));await until(()=>has('Операция уже была сохранена')&&has('Согласованная предоплата'));
  assert.equal(calls,1);assert.deepEqual(await real.readLocalOrder(draft.id),actual);assert.equal(has('2030-01-02'),true);
 }finally{for(const item of slots)item.cleanup?.();Reflect.deleteProperty(globalThis,'window');real.close();}
});

test('recent catalog options are optional, use the current card and ordinary draft save without altering historical records',async()=>{
 const OrdersPanel=await loadOrdersPanel(),real=await openLocalStore(new IDBFactory(),'order-recent-catalog');
 await real.updateState(s=>createWorkspace(s,'biz','QA','universal'));
 const base={businessId:'biz',id:'sku',name:'QA старое имя',kind:'product' as const,unit:'piece' as const,active:true,unitCost:500,priceRule:{kind:'manual' as const,unitPrice:1000}};
 const sku=await real.createLocalCatalogItem(base,'sku');
 const other=await real.createLocalCatalogItem({...base,id:'other',name:'QA иной товар'},'other');
 const original=await real.createLocalOrder({businessId:'biz',id:'old',createdAt:'2026-12-30T00:00:00.000Z',title:'QA старый заказ',lines:[{id:'one',label:sku.name,unit:sku.unit,quantityMilli:2000,unitPrice:1000,unitCost:500,catalogSnapshot:snapshotCatalogItem(sku,'biz')}]},'old');
 const current=await real.updateLocalCatalogItem({...base,name:'QA актуальный товар',unit:'kg',unitCost:800,priceRule:{kind:'manual',unitPrice:2400}},0,'new-price');
 let reads=0;store={...real,listLocalOrders:async()=>{reads++;return real.listLocalOrders();}};
 component=()=>OrdersPanel({store,businessId:'biz',businessName:'QA',demo:false,demoEntries:[],parentBusy:false,isParentBusy:()=>parentBusy,onChanged(){},onWorkspaceChanged(){},onInteractionState:(dirty,busy)=>{interaction={dirty,busy};}});
 Object.assign(globalThis,{window:{addEventListener(){},removeEventListener(){},confirm(){return true;}}});slots=[];parentBusy=false;
 const select=()=>find('select',p=>p['aria-label']==='Выбрать из каталога: позиция 1');
 const group=()=>find('optgroup',p=>String(p.label).startsWith('Недавние позиции'));
 const optionIds=(n:Node)=>nodes(n.props.children).filter(row=>row.type==='option').map(row=>row.props.value);
 try{
  const before=await real.exportBackup(3);
  await until(()=>has('QA старый заказ'));click(button('+ Новый заказ'));
  await until(()=>visible.some(n=>n.type==='select'&&n.props['aria-label']==='Выбрать из каталога: позиция 1'&&!n.props.disabled));
  assert.deepEqual(optionIds(group()),['sku']);assert.match(text(group().props.children),/QA актуальный товар.*кг.*24,00 ₽/);
  assert.deepEqual(optionIds(select()),['','sku','other'],'Каталог остается доступен без дубликатов.');
  assert.ok(!visible.some(n=>n.type==='input'&&n.props.value==='24,00'),'Предложение не выбирается автоматически.');
  const search=find('input',p=>p['aria-label']==='Поиск в каталоге: позиция 1');change(search,'иной');render();
  assert.equal(visible.some(n=>n.type==='optgroup'&&String(n.props.label).startsWith('Недавние позиции')),false);
  assert.deepEqual(optionIds(select()),['','other']);change(find('input',p=>p['aria-label']==='Поиск в каталоге: позиция 1'),'');render();
  assert.deepEqual(optionIds(group()),['sku']);assert.equal(reads,1);
  change(select(),'sku');render();assert.ok(visible.some(n=>n.type==='input'&&n.props.value==='24,00'));assert.ok(has('Итого: 24,00 ₽'));assert.deepEqual(await real.exportBackup(3),before);
  submit(find('form'));await until(()=>has('Черновик сохранён на устройстве.')&&has('Позиции заказа'));
  const all=await real.listLocalOrders(),created=all.find(o=>o.id!=='old')!;
  assert.equal(all.length,2);assert.equal(created.lines[0].unit,'kg');assert.equal(created.lines[0].unitPrice,2400);assert.equal(created.lines[0].unitCost,800);assert.equal(created.lines[0].quantityMilli,1000);assert.deepEqual(created.lines[0].catalogSnapshot,snapshotCatalogItem(current,'biz'));assert.deepEqual(created.payments,[]);
  assert.deepEqual(await real.readLocalOrder('old'),original);
  const after=await real.exportBackup(3);assert.deepEqual(after.stockLedgers,before.stockLedgers);assert.deepEqual(after.directoryRecords,before.directoryRecords);assert.deepEqual(after.directoryOperations,before.directoryOperations);assert.equal(after.orderOperations.length,before.orderOperations.length+1);
 }finally{for(const item of slots)item.cleanup?.();Reflect.deleteProperty(globalThis,'window');real.close();}
});

test('recent catalog selection retires stale callbacks immediately on workspace restore and shows only restored current choices',async()=>{
 const OrdersPanel=await loadOrdersPanel();
 const real=await openLocalStore(new IDBFactory(),'recent-restore-a'),replacement=await openLocalStore(new IDBFactory(),'recent-restore-b');
 async function seed(db:LocalStore,name:string,price:number,id:string){
  await db.updateState(s=>createWorkspace(s,'biz','QA','universal'));
  const item=await db.createLocalCatalogItem({businessId:'biz',id,name,kind:'product',unit:'piece',unitCost:null,priceRule:{kind:'manual',unitPrice:price}},'item');
  await db.createLocalOrder({businessId:'biz',id:'old',title:'QA предыдущий заказ',createdAt:'2026-12-30T00:00:00.000Z',lines:[{id:'line',label:item.name,unit:item.unit,quantityMilli:1000,unitPrice:item.unitPrice,unitCost:null,catalogSnapshot:snapshotCatalogItem(item,'biz')}]},'old');
 }
 await seed(real,'QA прежний источник',1100,'sku-a');await seed(replacement,'QA восстановленный источник',2200,'sku-b');
 let hold=false,release:()=>void=()=>{},reads=0,sourceReads=0;const gate=new Promise<void>(ok=>{release=ok;});
 store={...real,listLocalOrders:async()=>{reads++;if(hold)await gate;return real.listLocalOrders();},listLocalCatalogItems:async()=>{sourceReads++;if(hold)await gate;return real.listLocalCatalogItems();}};
 component=()=>OrdersPanel({store,businessId:'biz',businessName:'QA',demo:false,demoEntries:[],parentBusy:false,isParentBusy:()=>parentBusy,onChanged(){},onWorkspaceChanged(){},onInteractionState:(dirty,busy)=>{interaction={dirty,busy};}});
 const workspaceChannel=new BroadcastChannel('business-helper-local');
 Object.assign(globalThis,{window:{BroadcastChannel,addEventListener(){},removeEventListener(){},confirm(){return true;}}});slots=[];parentBusy=false;
 const select=()=>find('select',p=>p['aria-label']==='Выбрать из каталога: позиция 1');
 const recent=()=>visible.find(n=>n.type==='optgroup'&&String(n.props.label).startsWith('Недавние позиции'));
 try{
  await until(()=>has('QA предыдущий заказ'));click(button('+ Новый заказ'));await until(()=>visible.some(n=>n.type==='select'&&n.props['aria-label']==='Выбрать из каталога: позиция 1'&&!n.props.disabled));
  assert.ok(recent());assert.match(text(recent()!.props.children),/QA прежний источник/);const retired=select();
  const backup=await replacement.exportBackup(3);await real.restoreBackup(backup,await real.previewBackup(backup));const restored=await real.exportBackup(3);
  hold=true;workspaceChannel.postMessage({revision: (await real.readState()).revision});
  await until(()=>reads>=2&&sourceReads>=2);
  // A stale event from the previous options may arrive before the reads finish.
  change(retired,'sku-a');render();assert.ok(!recent());assert.ok(!visible.some(n=>n.type==='input'&&n.props.value==='11,00'));assert.deepEqual(await real.exportBackup(3),restored);
  release();hold=false;await until(()=>!!recent()&&text(recent()!.props.children).includes('QA восстановленный источник'));
  assert.ok(!text(select().props.children).includes('QA прежний источник'));change(retired,'sku-a');render();assert.ok(!visible.some(n=>n.type==='input'&&n.props.value==='11,00'));
  change(select(),'sku-b');render();assert.ok(has('Итого: 22,00 ₽'));assert.deepEqual(await real.exportBackup(3),restored);
  click(button('Назад'));render();assert.deepEqual(await real.exportBackup(3),restored);
 }finally{release();workspaceChannel.close();for(const item of slots)item.cleanup?.();Reflect.deleteProperty(globalThis,'window');real.close();replacement.close();}
});

test('actual StockPanel purchase preview and PDF/XLSX/print recheck current stock, price and business, without procurement or stock writes',async()=>{
 await loadPanel();const f=await purchaseFixture();let name='QA Закупка',businessId='biz',demo=false,downloads:Blob[]=[],lastBlob:Blob|null=null,printed='',printedCount=0,holdFont=false,fontReads=0,fontGate=Promise.resolve(),releaseFont=()=>{},fontDone=()=>{};
 const originalCreate=URL.createObjectURL,originalRevoke=URL.revokeObjectURL,originalFetch=globalThis.fetch;
 const fakeDocument={body:{append(){}},createElement(tag:string){
  if(tag==='a')return {href:'',download:'',click(){assert.ok(lastBlob);downloads.push(lastBlob);},remove(){}};
  assert.equal(tag,'iframe');const target={title:'',head:{append(){}},body:{replaceChildren(pre:{textContent:string}){printed=pre.textContent;}},createElement(){return {textContent:''};}};
  return {title:'',style:{cssText:''},setAttribute(){},contentDocument:target,contentWindow:{addEventListener(){},focus(){},print(){printedCount++;}},remove(){}};
 }};
 URL.createObjectURL=value=>{lastBlob=value as Blob;return 'blob:purchase';};URL.revokeObjectURL=()=>{};
 globalThis.fetch=async input=>{assert.match(String(input),/NotoSans-Regular\.ttf$/);fontReads++;if(holdFont)await fontGate;const response=new Response(await readFile(new URL('../apps/web/src/assets/NotoSans-Regular.ttf',import.meta.url))),buffer=response.arrayBuffer.bind(response);response.arrayBuffer=async()=>{const bytes=await buffer();fontDone();return bytes;};return response;};
 Object.assign(globalThis,{window:{document:fakeDocument,atob:globalThis.atob,btoa:globalThis.btoa,setTimeout:()=>0,addEventListener(){},removeEventListener(){},confirm(){return true;}},document:fakeDocument});
 slots=[];parentBusy=false;store=f.s;component=()=>Panel({store,businessId,businessName:name,demo,parentBusy,isParentBusy:()=>parentBusy,onInteractionState:(dirty,busy)=>{interaction={dirty,busy};}});
 const preview=()=>visible.find(n=>n.type==='pre'&&n.props['aria-label']==='Текст списка к закупке');
 try{
  await until(()=>has('Крепёж')&&has('Не хватает'));
  click(button('Список к закупке'));render();assert.ok(preview());assert.match(text(preview()!.props.children),/К закупке: 3 шт\./);
  const before=await f.s.exportBackup(7),old=button('Скачать PDF');click(old);click(old);
  await until(()=>downloads.length===1&&has('PDF сформирован'));const pdf=readPdfText(new Uint8Array(await downloads[0].arrayBuffer())).text;assert.match(pdf,/К закупке: 3 шт\./);assert.deepEqual(await f.s.exportBackup(7),before);
  click(button('Печать'));await until(()=>printedCount===1&&has('Печать запрошена'));assert.equal(printed,text(preview()!.props.children));
  click(button('Скачать XLSX'));await until(()=>downloads.length===2&&has('XLSX сформирован'));
  const {openDirectoryXlsx}=await import('../apps/web/src/directory-xlsx.ts');assert.deepEqual((await openDirectoryXlsx(new Uint8Array(await downloads[1].arrayBuffer()))).visibleSheets,['Итоги','Позиции']);assert.deepEqual(await f.s.exportBackup(7),before);
  await f.intake();click(button('Скачать PDF'));await until(()=>!preview()&&has('Откройте актуальный список'));assert.equal(downloads.length,2);
  click(button('Список к закупке'));render();assert.match(text(preview()!.props.children),/К закупке: 1 шт\./);click(old);await tick();assert.equal(downloads.length,2);
  const {revision,unitPrice,...input}=f.shared;await f.peer.updateLocalCatalogItem({...input,unitCost:15000},revision,'price-change');click(button('Скачать XLSX'));await until(()=>!preview()&&has('Откройте актуальный список'));assert.equal(downloads.length,2);
  click(button('Список к закупке'));render();assert.match(text(preview()!.props.children),/Известный подытог: 150,00 ₽/);
  holdFont=true;fontGate=new Promise<void>(ok=>{releaseFont=ok;});const busyRead=fontReads,finished=new Promise<void>(ok=>{fontDone=ok;});click(button('Скачать PDF'));await until(()=>fontReads>busyRead);
  // A synchronous parent busy guard can change before props render.
  parentBusy=true;releaseFont();holdFont=false;await finished;await tick();parentBusy=false;render();assert.equal(button('Скачать PDF').props.disabled,false);assert.equal(downloads.length,2);
  holdFont=true;fontGate=new Promise<void>(ok=>{releaseFont=ok;});const readCount=fontReads;click(button('Скачать PDF'));await until(()=>fontReads>readCount);
  const otherStore=await openLocalStore(new IDBFactory(),'purchase-other-store');await otherStore.updateState(w=>createWorkspace(w,'biz','QA Закупка','universal'));
  try{
   store=otherStore;render();await until(()=>has('Нет товаров для склада')&&button('Список к закупке').props.disabled===false);
   click(button('Список к закупке'));render();assert.match(text(preview()!.props.children),/Нет подтверждённой остаточной потребности/);assert.doesNotMatch(text(preview()!.props.children),/Крепёж/);
   store=f.s;render();releaseFont();holdFont=false;await until(()=>has('Крепёж')&&!preview());assert.equal(downloads.length,2);
  }finally{otherStore.close();}
  click(button('Список к закупке'));render();await f.peer.updateState(w=>({...w,workspace:{...w.workspace!,name:'Новое имя'}}));click(button('Печать'));
  await until(()=>!preview()&&has('Остатки не подтверждены'));assert.equal(printedCount,1);
  name='Новое имя';await until(()=>has('Крепёж')&&has('Список к закупке'));click(button('Список к закупке'));render();assert.match(text(preview()!.props.children),/Бизнес: Новое имя/);
  const backup=await f.peer.exportBackup(7);await f.peer.restoreBackup(backup,await f.peer.previewBackup(backup));click(button('Скачать PDF'));await until(()=>!preview()&&has('Остатки не подтверждены'));assert.equal(downloads.length,2);
  demo=true;render();assert.ok(has('Демонстрационный режим'));assert.ok(!has('Скачать PDF'));
 }finally{for(const item of slots)item.cleanup?.();URL.createObjectURL=originalCreate;URL.revokeObjectURL=originalRevoke;globalThis.fetch=originalFetch;Reflect.deleteProperty(globalThis,'window');Reflect.deleteProperty(globalThis,'document');f.s.close();f.peer.close();}
});

test('actual purchase CSV fresh scope and backup equality, intake/restore and A→B→A retire old bytes',async()=>{
 await loadPanel();const f=await purchaseFixture();let name='QA Закупка',demo=false,downloads:Blob[]=[],names:string[]=[],last:Blob|null=null,reads=0,hold=false,release:()=>void=()=>{},gate=Promise.resolve();
 const proxy:LocalStore={...f.s,readLocalStockDirectory:async()=>{reads++;if(hold)await gate;return f.s.readLocalStockDirectory();}};
 const oldCreate=URL.createObjectURL,oldRevoke=URL.revokeObjectURL;URL.createObjectURL=value=>{last=value as Blob;return 'blob:qa';};URL.revokeObjectURL=()=>{};Object.assign(globalThis,{window:{addEventListener(){},removeEventListener(){},confirm(){return true;}},document:{createElement(){return {href:'',download:'',click(){assert.ok(last);downloads.push(last);names.push(this.download);}};}}});
 slots=[];parentBusy=false;store=proxy;component=()=>Panel({store,businessId:'biz',businessName:name,demo,parentBusy,isParentBusy:()=>parentBusy,onInteractionState:(dirty,busy)=>{interaction={dirty,busy};}});
 const preview=()=>visible.find(n=>n.type==='pre'&&n.props['aria-label']==='Текст списка к закупке');
 try{
  await until(()=>has('Крепёж')&&has('Не хватает'));click(button('Список к закупке'));render();assert.ok(preview());assert.ok(button('Скачать CSV'),'Actual purchase CSV action must exist');
  const before=await f.s.exportBackup(7),old=button('Скачать CSV'),read0=reads;click(old);click(old);await until(()=>downloads.length===1&&has('CSV сформирован'));assert.equal(reads,read0+1);assert.equal(names[0],'business-helper-purchase.csv');assert.equal(downloads[0].type,'text/csv;charset=utf-8');assert.match(await downloads[0].text(),/"'shared";"Крепёж";"Активная";"шт\.";8;5;3;100,00;800,00;300,00/);assert.deepEqual(await f.s.exportBackup(7),before);
  await f.intake();click(button('Скачать CSV'));await until(()=>!preview()&&has('Откройте актуальный список'));assert.equal(downloads.length,1);
  click(button('Список к закупке'));render();assert.match(text(preview()!.props.children),/К закупке: 1 шт\./);click(old);await tick();assert.equal(downloads.length,1);
  hold=true;gate=new Promise<void>(ok=>{release=ok;});const read1=reads;click(button('Скачать CSV'));await until(()=>reads===read1+1);name='QA Временно';render();name='QA Закупка';render();release();hold=false;await until(()=>has('Крепёж')&&!preview()&&button('Список к закупке').props.disabled===false);assert.equal(downloads.length,1);
  click(button('Список к закупке'));render();const backup=await f.peer.exportBackup(7);await f.peer.restoreBackup(backup,await f.peer.previewBackup(backup));click(button('Скачать CSV'));await until(()=>!preview()&&has('Остатки не подтверждены'));assert.equal(downloads.length,1);demo=true;render();assert.ok(!has('Скачать CSV'));
 }finally{release();for(const item of slots)item.cleanup?.();URL.createObjectURL=oldCreate;URL.revokeObjectURL=oldRevoke;Reflect.deleteProperty(globalThis,'window');Reflect.deleteProperty(globalThis,'document');f.s.close();f.peer.close();}
});

test('actual StockPanel branded purchase preview and CSV/print pin current branding; changed template retires print',async()=>{
 await loadPanel();const f=await purchaseFixture(),{fakePrintWindow}=await import('./print-window.ts'),{documentLogo,defaultDocumentTemplate,documentTemplateDraft,documentTemplate}=await import('../packages/domain/src/document-template.ts'),host=fakePrintWindow();
 const base=defaultDocumentTemplate('biz'),empty=documentTemplateDraft(base),draft={...empty,logo:documentLogo('image/png','iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR4nGOQs4n6/5+BAYxAxH8APuIHruq2P/cAAAAASUVORK5CYII='),accent:'#226644',requisites:'ИНН QA',documents:{...empty.documents,purchase:{subtitle:'=QA Закупка',extra:'Условия закупки'}}},v1=documentTemplate((await f.s.saveLocalDocumentTemplate(base,draft)).state.workspace!);
 const originalCreate=URL.createObjectURL,originalRevoke=URL.revokeObjectURL;let downloads=0,blob:Blob|null=null;URL.createObjectURL=value=>{blob=value as Blob;return 'blob:qa';};URL.revokeObjectURL=()=>{};
 Object.assign(globalThis,{window:host.window,document:{body:{append(){}},createElement(tag:string){assert.equal(tag,'a');return {href:'',download:'',click(){downloads++;},remove(){}};}}});slots=[];parentBusy=false;store=f.s;component=()=>Panel({store,businessId:'biz',businessName:'QA Закупка',demo:false,parentBusy,isParentBusy:()=>parentBusy,onInteractionState:(dirty,busy)=>{interaction={dirty,busy};}});
 const preview=()=>visible.find(n=>n.type==='pre'&&n.props['aria-label']==='Текст списка к закупке');try{
  await until(()=>has('Крепёж')&&has('Не хватает'));click(button('Список к закупке'));render();assert.match(text(preview()!.props.children),/Версия оформления: 1/);assert.ok(visible.some(n=>n.type==='img'&&(n.props.src as string).startsWith('data:image/png')));
  const save=visible.find(n=>typeof n.type==='function'&&n.type.name==='PlanningSaveControl');assert.ok(save);const args=save.props.input as import('../apps/web/src/saved-report-document.ts').PlanningDocument;assert.equal(args.kind,'purchase');if(args.kind==='purchase')assert.equal(args.document.text,text(preview()!.props.children));const lease=(save.props.begin as ()=>{valid():boolean;end():void}|null)();assert.ok(lease);assert.ok(lease.valid());render();assert.ok(button('Печать').props.disabled);lease.end();render();
  host.holdLogo();click(button('Печать'));await until(()=>host.logoDecodes()===1);await f.peer.saveLocalDocumentTemplate(v1,{...draft,requisites:'ИНН новый'});const changed=await f.s.exportBackup(7);host.releaseLogo();await until(()=>!preview()&&has('Откройте актуальный список'));assert.equal(host.frames.length,0);
  click(button('Список к закупке'));render();assert.match(text(preview()!.props.children),/Версия оформления: 2/);click(button('Печать'));await until(()=>host.frames[0]?.printCalls===1&&has('Печать запрошена'));assert.ok(host.frames[0].target.body.children.some(e=>e.tag==='img'&&e.complete));assert.match(host.text(host.frames[0].target.body),/К закупке: 3 шт\./);
  click(button('Скачать CSV'));await until(()=>downloads===1&&has('CSV сформирован'));const csv=await (blob as unknown as Blob).text();assert.match(csv,/"Версия оформления";2/);assert.match(csv,/"'=QA Закупка"/);assert.match(csv,/"'shared";"Крепёж";"Активная";"шт\.";8;5;3;100,00;800,00;300,00/);assert.deepEqual(await f.s.exportBackup(7),changed);
 }finally{host.releaseLogo();URL.createObjectURL=originalCreate;URL.revokeObjectURL=originalRevoke;for(const s of slots)s.cleanup?.();Reflect.deleteProperty(globalThis,'window');Reflect.deleteProperty(globalThis,'document');f.s.close();f.peer.close();}
});


test('actual order payment and refund forms keep optional factual metadata, exact review and legacy undated history',async()=>{
 const OrdersPanel=await loadOrdersPanel(),real=await openLocalStore(new IDBFactory(),'payment-metadata-ui');await real.updateState(s=>createWorkspace(s,'biz','QA','universal'));
 let order=await real.createLocalOrder({businessId:'biz',id:'order',title:'QA Оплата',lines:[{id:'one',label:'QA',unit:'service',quantityMilli:10000,unitPrice:10000,unitCost:10000}]},'create');
 order=await real.applyLocalOrder({businessId:'biz',orderId:order.id,expectedRevision:order.revision,opId:'confirm',action:{type:'confirm'}});
 order=await real.applyLocalOrder({businessId:'biz',orderId:order.id,expectedRevision:order.revision,opId:'legacy',action:{type:'receive',amount:10000}});
 const before=await real.exportBackup(3);let calls:Parameters<LocalStore['applyLocalOrder']>[0][]=[],focus=()=>{};
 store={...real,applyLocalOrder:async cmd=>{calls.push(structuredClone(cmd));const next=await real.applyLocalOrder(cmd);if(calls.length===1)throw Error('QA lost acknowledgment');return next;}};
 Object.assign(globalThis,{window:{addEventListener(type:string,handler:()=>void){if(type==='focus')focus=handler;},removeEventListener(){},confirm(){return true;}}});slots=[];parentBusy=false;
 component=()=>OrdersPanel({store,businessId:'biz',businessName:'QA',demo:false,demoEntries:[],parentBusy:false,isParentBusy:()=>parentBusy,onChanged(){},onWorkspaceChanged(){},onInteractionState:(dirty,busy)=>{interaction={dirty,busy};}});
 const field=(tag:string,label:string,value:string)=>{change(find(tag,p=>p['aria-label']===label),value);render();};
 try{
  await until(()=>has('QA Оплата'));click(button('Подробнее'));await until(()=>has('Дата не указана')&&has('Записать полученную оплату'));
  click(button('Записать полученную оплату'));render();change(find('input',p=>p.inputMode==='decimal'),'400');render();
  field('input','Фактическая дата оплаты','2027-02-30');submit(find('form'));await until(()=>has('Некорректная дата'));assert.equal(calls.length,0);
  field('input','Фактическая дата оплаты','2027-01-02');field('select','Способ оплаты','card');field('input','Счёт оплаты','Банк');field('input','Источник оплаты','QA терминал');
  const stale=find('form');submit(stale);submit(stale);await until(()=>has('Проверьте сохранение')&&has('Сверить с базой'));assert.equal(calls.length,1);assert.equal(interaction.busy,true);
  click(button('Сверить с базой'));await until(()=>has('Операция уже была сохранена')&&has('QA терминал'));assert.equal(calls.length,1);assert.equal(interaction.busy,false);assert.deepEqual((await real.readLocalOrder('order'))?.payments[1].payment,{date:'2027-01-02',method:'card',source:'QA терминал',account:'Банк'});
  order=(await real.readLocalOrder('order'))!;for(const action of [{type:'fulfill_line',lineId:'one',quantityMilli:4000},{type:'cancel_all'}] as const)order=await real.applyLocalOrder({businessId:'biz',orderId:order.id,expectedRevision:order.revision,opId:'peer-'+order.revision,action});
  focus();await until(()=>has('Записать возврат денег'));
  click(button('Записать возврат денег'));render();field('input','Фактическая дата оплаты','');field('select','Способ оплаты','bank_transfer');field('input','Источник оплаты','QA возврат');
  const current=find('form');submit(stale);assert.equal(calls.length,1);submit(current);await until(()=>has('QA возврат')&&has('Счёт не указан'));assert.equal(calls.length,2);
  const actual=(await real.readLocalOrder('order'))!;assert.deepEqual(actual.payments[2].payment,{method:'bank_transfer',source:'QA возврат'});assert.equal(actual.payments[2].amount,10000);assert.equal((await real.readLocalCashJournal()).revision,0);const after=await real.exportBackup(7);assert.deepEqual(after.stockLedgers,before.stockLedgers);assert.deepEqual(after.cashMovements,before.cashMovements);assert.deepEqual(after.directoryRecords,before.directoryRecords);
 }finally{for(const item of slots)item.cleanup?.();Reflect.deleteProperty(globalThis,'window');real.close();}
});

test('actual order quick suggestions pin selected card without order write, reopen persisted ordering, unpin unavailable and reject retired controls',async()=>{
 const OrdersPanel=await loadOrdersPanel(),factory=new IDBFactory(),real=await openLocalStore(factory,'pin-order-ui'),peer=await openLocalStore(factory,'pin-order-ui');
 await real.updateState(s=>createWorkspace(s,'biz','QA','universal'));
 const base={businessId:'biz',id:'a',name:'QA Recent',kind:'product' as const,unit:'piece' as const,active:true,unitCost:500,priceRule:{kind:'manual' as const,unitPrice:1000}},a=await real.createLocalCatalogItem(base,'a'),other=await real.createLocalCatalogItem({...base,id:'b',name:'QA Pinned'},'b');
 await real.createLocalOrder({businessId:'biz',id:'old',createdAt:'2026-12-30T00:00:00.000Z',title:'QA старый',lines:[{id:'one',label:a.name,unit:a.unit,quantityMilli:1000,unitPrice:a.unitPrice,unitCost:a.unitCost,catalogSnapshot:snapshotCatalogItem(a,'biz')}]},'old');
 let calls=0,focus=()=>{};store={...real,setLocalCatalogPin:async(...args)=>{calls++;return real.setLocalCatalogPin(...args);}};
 component=()=>OrdersPanel({store,businessId:'biz',businessName:'QA',demo:false,demoEntries:[],parentBusy:false,isParentBusy:()=>parentBusy,onChanged(){},onWorkspaceChanged(){},onInteractionState:(dirty,busy)=>{interaction={dirty,busy};}});
 Object.assign(globalThis,{window:{addEventListener(type:string,handler:()=>void){if(type==='focus')focus=handler;},removeEventListener(){},confirm(){return true;}}});slots=[];parentBusy=false;
 const select=()=>find('select',p=>p['aria-label']==='Выбрать из каталога: позиция 1'),group=(label:string)=>visible.find(n=>n.type==='optgroup'&&String(n.props.label).startsWith(label)),ids=(n:Node)=>nodes(n.props.children).filter(row=>row.type==='option').map(row=>row.props.value);
 try{
  const before=await real.exportBackup(3);
  await until(()=>has('QA старый'));click(button('+ Новый заказ'));await until(()=>!!group('Недавние позиции'));assert.deepEqual(ids(group('Недавние позиции')!),['a']);change(select(),'b');render();assert.ok(has('Итого: 10,00 ₽'));
  const pin=button('Закрепить позицию');click(pin);click(pin);await until(()=>!!group('Закреплённые позиции')&&ids(group('Закреплённые позиции')!)[0]==='b');assert.equal(calls,1);assert.deepEqual(ids(select()),['','b','a']);assert.ok(has('Итого: 10,00 ₽'));
  const pinned=await real.exportBackup(3);assert.deepEqual(pinned.orders,before.orders);assert.deepEqual(pinned.orderOperations,before.orderOperations);assert.deepEqual(pinned.directoryRecords,before.directoryRecords);assert.deepEqual(pinned.stockLedgers,before.stockLedgers);
  await peer.updateLocalCatalogItem({...base,id:other.id,name:'QA Pinned current',priceRule:{kind:'manual',unitPrice:2400}},0,'new-price');focus();await until(()=>!!group('Закреплённые позиции')&&text(group('Закреплённые позиции')!.props.children).includes('24,00 ₽'));assert.ok(has('Итого: 10,00 ₽'),'pin or refresh must not reprice a selected draft');
  click(button('Назад'));await until(()=>has('QA старый'));click(button('+ Новый заказ'));await until(()=>!!group('Закреплённые позиции'));assert.deepEqual(ids(select()),['','b','a']);assert.ok(!visible.some(n=>n.type==='input'&&n.props.value==='24,00'));
  change(select(),'b');render();assert.ok(has('Итого: 24,00 ₽'));submit(find('form'));await until(()=>has('Черновик сохранён на устройстве.')&&has('Позиции заказа'));
  const made=(await real.listLocalOrders()).find(o=>o.id!=='old')!;assert.equal(made.lines[0].unitPrice,2400);assert.equal(made.lines[0].catalogSnapshot?.catalogId,'b');assert.equal((await real.readLocalOrder('old'))?.lines[0].unitPrice,1000);const ordersSaved=await real.exportBackup(3);
  click(button('К списку'));await until(()=>has('QA старый'));click(button('Быстрая продажа'));await until(()=>!!group('Закреплённые позиции'));assert.deepEqual(ids(select()),['','b','a']);assert.ok(!visible.some(n=>n.type==='input'&&n.props.value==='24,00'));
  click(pin);assert.equal(calls,1);
  await peer.updateLocalCatalogItem({...base,id:other.id,name:'QA Pinned current',priceRule:{kind:'manual',unitPrice:2400},active:false},1,'inactive');focus();await until(()=>!group('Закреплённые позиции')&&has('QA Pinned')&&has('неактивна'));
  const unpin=visible.find(n=>n.type==='button'&&n.props['aria-label']==='Снять закрепление b');assert.ok(unpin);click(unpin);await until(()=>!group('Закреплённые позиции')&&!visible.some(n=>n.props['aria-label']==='Снять закрепление b')&&button('Назад').props.disabled===false);assert.equal(calls,2);assert.deepEqual((await real.readState()).state.workspace?.pinnedCatalogIds,[]);
  const after=await real.exportBackup(3);assert.deepEqual(after.orders,ordersSaved.orders);assert.deepEqual(after.orderOperations,ordersSaved.orderOperations);assert.deepEqual(after.stockLedgers,before.stockLedgers);
 }finally{for(const item of slots)item.cleanup?.();Reflect.deleteProperty(globalThis,'window');real.close();peer.close();}
});

test('stock minimum actual setting handler warns only on available quantity after reserve, equality and off stay quiet',async()=>{
 await loadPanel();const real=await openLocalStore(new IDBFactory(),'stock-panel-minimum');await real.updateState(s=>createWorkspace(s,'biz','QA','universal'));
 const item=await real.createLocalCatalogItem({businessId:'biz',id:'sku',name:'QA товар',kind:'product',unit:'piece',unitCost:100,priceRule:{kind:'manual',unitPrice:200}},'create');
 await real.applyLocalStock({businessId:'biz',catalogId:'sku',unit:'piece',opId:'opening',expectedRevision:0,action:{type:'opening',quantityMilli:5000}});
 const order=await real.createLocalOrder({businessId:'biz',id:'order',title:'QA заказ',lines:[{id:'line',label:item.name,unit:'piece',quantityMilli:3000,unitPrice:200,unitCost:100,catalogSnapshot:snapshotCatalogItem(item,'biz')}]},'draft');
 await real.applyLocalOrder({businessId:'biz',orderId:order.id,opId:'confirm',expectedRevision:0,action:{type:'confirm'}});
 const original=await real.exportBackup(3);store=real;parentBusy=false;
 component=()=>Panel({store,businessId:'biz',businessName:'QA',demo:false,parentBusy:false,isParentBusy:()=>parentBusy,onInteractionState:(dirty,busy)=>{interaction={dirty,busy};}});
 Object.assign(globalThis,{window:{addEventListener(){},removeEventListener(){},confirm(){return true;}}});slots=[];
 try{
  await until(()=>has('QA товар'));assert.equal(has('Ниже минимального запаса'),false);click(button('Открыть товар'));render();click(button('Настроить минимум'));render();
  change(find('input',p=>p.inputMode==='decimal'),'3');render();submit(find('form'));await until(()=>has('Минимальный запас сохранён')&&has('Ниже минимального запаса'));
  const after=await real.exportBackup(3);assert.deepEqual(after.stockLedgers,original.stockLedgers);assert.deepEqual(after.orders,original.orders);assert.deepEqual(after.directoryRecords,original.directoryRecords);
  click(button('К списку'));render();assert.equal(has('Ниже минимального запаса'),true);click(button('Открыть товар'));render();
  click(button('Настроить минимум'));render();change(find('input',p=>p.inputMode==='decimal'),'2');render();submit(find('form'));await until(()=>has('Минимальный запас: 2 шт.')&&!has('Ниже минимального запаса'));
  click(button('Настроить минимум'));render();change(find('input',p=>p.inputMode==='decimal'),'0');render();submit(find('form'));await until(()=>has('Минимальный запас не настроен')&&!has('Ниже минимального запаса'));
 }finally{for(const item of slots)item.cleanup?.();Reflect.deleteProperty(globalThis,'window');real.close();}
});


test('stock opens dedicated supplier panel and actual supplier UI creates, archives, handles stale edit and exact lost save',async()=>{
 await loadPanel();const {SupplierPanel}=await import('../apps/web/src/SupplierPanel.tsx'),factory=new IDBFactory(),real=await openLocalStore(factory,'supplier-panel'),peer=await openLocalStore(factory,'supplier-panel');await real.updateState(s=>createWorkspace(s,'biz','QA','universal'));
 let calls=0,lost=false,closed=false;store={...real,createLocalSupplier:async(...args)=>{calls++;const result=await real.createLocalSupplier(...args);if(lost)throw Error('QA lost acknowledgment');return result;}};parentBusy=false;slots=[];
 Object.assign(globalThis,{window:{addEventListener(){},removeEventListener(){},confirm(){return true;}}});
 const base={store,businessId:'biz',parentBusy:false,isParentBusy:()=>parentBusy,onInteractionState:(dirty:boolean,busy:boolean)=>{interaction={dirty,busy};}};
 component=()=>Panel({...base,businessName:'QA',demo:false});
 try{
  await until(()=>has('Нет товаров для склада'));click(button('Поставщики'));render();assert.ok(visible.some(v=>v.type===SupplierPanel));
  for(const item of slots)item.cleanup?.();slots=[];component=()=>SupplierPanel({...base,onClose(){closed=true;}});
  await until(()=>has('Нет поставщиков'));click(button('Добавить поставщика'));render();change(find('input',p=>p.maxLength===200),'QA Поставщик');render();change(find('textarea',p=>p.maxLength===1000),'qa-contact');render();change(find('textarea',p=>p.maxLength===4000),'qa-note');render();
  const form=find('form');parentBusy=true;submit(form);assert.equal(calls,0);parentBusy=false;lost=true;submit(form);submit(form);assert.equal(calls,1);await until(()=>has('Проверьте сохранение'));assert.equal(interaction.busy,true);
  click(button('Сверить с базой'));await until(()=>has('Операция уже была сохранена')&&has('QA Поставщик'));assert.equal(calls,1);const original=(await real.readLocalSupplierDirectory()).entries[0];assert.equal(original.contact,'qa-contact');assert.equal(original.note,'qa-note');
  click(button('Изменить'));render();change(find('input',p=>p.maxLength===200),'Stale');render();const {revision,...input}=original;await peer.updateLocalSupplier({...input,name:'QA Peer'},revision,'peer-edit',0);submit(find('form'));await until(()=>has('Версия поставщика изменилась')&&has('QA Peer'));assert.equal((await real.readLocalSupplierDirectory()).entries[0].name,'QA Peer');assert.equal(find('input',p=>p.maxLength===200).props.value,'Stale');assert.equal(button('Сохранить поставщика').props.disabled,true);
  click(button('Загрузить актуальные данные'));render();assert.equal(find('input',p=>p.maxLength===200).props.value,'QA Peer');const checkbox=find('input',p=>p.type==='checkbox');(checkbox.props.onChange as (e:{target:{checked:boolean}})=>void)({target:{checked:true}});render();submit(find('form'));await until(()=>has('Поставщик сохранён')&&has('В архиве')&&has('QA Peer'));
  const archived=(await real.readLocalSupplierDirectory()).entries[0];assert.equal(archived.id,original.id);assert.equal(archived.revision,2);assert.equal(archived.archived,true);change(find('select'),'active');render();assert.equal(has('QA Peer'),false);change(find('select'),'archive');render();assert.equal(has('QA Peer'),true);click(button('К складу'));assert.equal(closed,true);
 }finally{for(const item of slots)item.cleanup?.();Reflect.deleteProperty(globalThis,'window');real.close();peer.close();}
});


test('supplier definite absent confirmation retains typed draft and permits one new exact save, stale retry cannot discard it',async()=>{
 await loadPanel();const {SupplierPanel}=await import('../apps/web/src/SupplierPanel.tsx'),real=await openLocalStore(new IDBFactory(),'supplier-absent');await real.updateState(s=>createWorkspace(s,'biz','QA','universal'));let calls=0,fail=true;const opIds:string[]=[];
 store={...real,createLocalSupplier:async(input,opId,generation)=>{calls++;opIds.push(opId);if(fail)throw Error('QA failure before any write');return real.createLocalSupplier(input,opId,generation);}};parentBusy=false;slots=[];
 Object.assign(globalThis,{window:{addEventListener(){},removeEventListener(){},confirm(){return true;}}});component=()=>SupplierPanel({store,businessId:'biz',parentBusy:false,isParentBusy:()=>parentBusy,onClose(){},onInteractionState:(dirty,busy)=>{interaction={dirty,busy};}});
 try{await until(()=>has('Нет поставщиков'));click(button('Добавить поставщика'));render();change(find('input',p=>p.maxLength===200),'QA Черновик');render();change(find('textarea',p=>p.maxLength===1000),'Contact draft');render();change(find('textarea',p=>p.maxLength===4000),'Note draft');render();submit(find('form'));await until(()=>has('Проверьте сохранение'));const stale=button('Повторить ту же операцию');click(button('Сверить с базой'));await until(()=>has('Операция не записана')&&button('Сохранить поставщика').props.disabled===false);
  assert.equal(find('input',p=>p.maxLength===200).props.value,'QA Черновик');assert.equal(find('textarea',p=>p.maxLength===1000).props.value,'Contact draft');assert.equal(find('textarea',p=>p.maxLength===4000).props.value,'Note draft');assert.equal(interaction.dirty,true);assert.equal((await real.readLocalSupplierDirectory()).entries.length,0);click(stale);assert.equal(calls,1);
  fail=false;submit(find('form'));await until(()=>has('Поставщик сохранён')&&has('QA Черновик'));assert.equal(calls,2);assert.notEqual(opIds[0],opIds[1]);assert.equal((await real.readLocalSupplierDirectory()).entries.length,1);assert.equal((await real.exportBackup(3)).directoryOperations.length,1);
 }finally{for(const item of slots)item.cleanup?.();Reflect.deleteProperty(globalThis,'window');real.close();}
});


test('supplier explicit use-my-fields rebases only after comparison and another save; restored generation retires edit without losing typed draft',async()=>{
 await loadPanel();const {SupplierPanel}=await import('../apps/web/src/SupplierPanel.tsx'),factory=new IDBFactory(),real=await openLocalStore(factory,'supplier-rebase'),peer=await openLocalStore(factory,'supplier-rebase');await real.updateState(s=>createWorkspace(s,'biz','QA','universal'));const initial={businessId:'biz',id:'supplier',name:'Original',contact:null,note:null,archived:false};await real.createLocalSupplier(initial,'initial',0);const legacy=await real.exportBackup(3);store=real;parentBusy=false;slots=[];
 Object.assign(globalThis,{window:{addEventListener(){},removeEventListener(){},confirm(){return true;}}});component=()=>SupplierPanel({store,businessId:'biz',parentBusy:false,isParentBusy:()=>parentBusy,onClose(){},onInteractionState:(dirty,busy)=>{interaction={dirty,busy};}});
 try{await until(()=>has('Original'));click(button('Изменить'));render();change(find('input',p=>p.maxLength===200),'Mine');render();await peer.updateLocalSupplier({...initial,name:'Peer'},0,'peer',0);submit(find('form'));await until(()=>has('Peer')&&has('Версия поставщика изменилась'));const useMine=button('Использовать мои поля для новой версии');assert.equal(button('Сохранить поставщика').props.disabled,true);click(useMine);render();assert.equal(find('input',p=>p.maxLength===200).props.value,'Mine');assert.equal((await real.readLocalSupplierDirectory()).entries[0].name,'Peer');submit(find('form'));await until(()=>has('Поставщик сохранён')&&has('Mine'));assert.equal((await real.readLocalSupplierDirectory()).entries[0].revision,2);
  click(button('Изменить'));render();change(find('input',p=>p.maxLength===200),'Uncommitted restore draft');render();await real.restoreBackup(legacy,await real.previewBackup(legacy));submit(find('form'));await until(()=>has('Версия поставщика изменилась')&&has('данные восстановлены'));assert.equal(find('input',p=>p.maxLength===200).props.value,'Uncommitted restore draft');assert.equal(button('Сохранить поставщика').props.disabled,true);assert.equal(visible.some(n=>n.type==='button'&&text(n.props.children).includes('Использовать мои поля')),false);assert.equal((await real.readLocalSupplierDirectory()).entries[0].name,'Original');
 }finally{for(const item of slots)item.cleanup?.();Reflect.deleteProperty(globalThis,'window');real.close();peer.close();}
});

test('stock opens editable purchase draft, default shortage and optional minimum, exact zero overrides and durable reopen',async()=>{
 await loadPanel();const {PurchaseDraftPanel}=await import('../apps/web/src/PurchaseDraftPanel.tsx'),{s:real,peer,intake}=await purchaseFixture();let calls=0,lost=true;store={...real,saveLocalPurchaseDraft:async(command)=>{calls++;const result=await real.saveLocalPurchaseDraft(command);if(lost)throw Error('QA lost acknowledgment');return result;}};parentBusy=false;slots=[];const stock=await real.readLocalStockDirectory(),shared=stock.rows.find(r=>r.item.id==='shared')!;await real.setLocalStockMinimum({businessId:'biz',catalogId:'shared',unit:'piece',expectedWorkspaceRevision:stock.workspaceRevision,expectedGeneration:stock.generation,expectedCatalogRevision:shared.item.revision,expectedLedgerRevision:shared.ledger!.events.length,minimumMilli:2000});const vendor=await real.createLocalSupplier({businessId:'biz',id:'vendor',name:'QA Vendor'},'vendor',0),before=await real.exportBackup(7);
 Object.assign(globalThis,{window:{addEventListener(){},removeEventListener(){},confirm(){return true;}}});const base={store,businessId:'biz',parentBusy:false,isParentBusy:()=>parentBusy,onInteractionState:(dirty:boolean,busy:boolean)=>{interaction={dirty,busy};}};component=()=>Panel({...base,businessName:'QA Закупка',demo:false});
 const amount=(id:string)=>find('input',p=>p['aria-label']==='Количество '+id);const select=(id:string)=>find('select',p=>p['aria-label']==='Поставщик '+id);const toggle=()=>{const el=find('input',p=>p.type==='checkbox');(el.props.onChange as (e:{target:{checked:boolean}})=>void)({target:{checked:!el.props.checked}});render();};
 try{await until(()=>has('Крепёж'));click(button('Черновик закупки'));render();assert.ok(visible.some(v=>v.type===PurchaseDraftPanel));for(const item of slots)item.cleanup?.();slots=[];component=()=>PurchaseDraftPanel({...base,onClose(){}});
  await until(()=>has('Новый черновик')&&has('Крепёж'));assert.equal(amount('shared').props.value,'3');assert.equal(amount('other').props.value,'2');assert.equal(has('Неактивная позиция'),true);toggle();assert.equal(amount('shared').props.value,'5');change(amount('shared'),'4');render();change(amount('other'),'0');render();change(select('shared'),'vendor:0');render();assert.equal(interaction.dirty,true);
  const form=find('form');parentBusy=true;submit(form);assert.equal(calls,0);parentBusy=false;submit(form);submit(form);assert.equal(calls,1);await until(()=>has('Проверьте сохранение'));click(button('Сверить с базой'));await until(()=>has('Черновик уже был сохранён')&&has('Сохранённая версия: 0'));assert.equal(calls,1);assert.equal(amount('shared').props.value,'4');assert.equal(amount('other').props.value,'0');assert.equal(button('Сохранить черновик').props.disabled,true);
  const full=await real.exportBackup(7),{purchasePlans,...other}=full;assert.deepEqual(other,before);assert.equal(purchasePlans?.length,1);assert.equal(purchasePlans?.[0].snapshot.rows.find(r=>r.source.catalogId==='shared')?.supplier?.id,vendor.id);
  for(const item of slots)item.cleanup?.();slots=[];await until(()=>has('Сохранённая версия: 0'));assert.equal(amount('shared').props.value,'4');assert.equal(amount('other').props.value,'0');assert.equal(select('shared').props.value,'vendor:0');assert.equal(find('input',p=>p.type==='checkbox').props.checked,true);
  change(amount('shared'),'6');render();await intake();await peer.updateLocalSupplier({businessId:'biz',id:'vendor',name:vendor.name,contact:null,note:null,archived:true},0,'archive-vendor',0);lost=false;submit(find('form'));await until(()=>has('Склад, каталог или минимальные остатки изменились')&&has('изменён / в архиве'));assert.equal(amount('shared').props.value,'6');assert.equal(button('Сохранить черновик').props.disabled,true);assert.equal((await real.readLocalPurchaseDraft()).latest?.revision,0);
  click(button('Обновить исходные данные'));render();assert.equal(amount('shared').props.value,'6');assert.equal(button('Сохранить черновик').props.disabled,true);change(select('shared'),'');render();submit(find('form'));await until(()=>has('Черновик закупки сохранён')&&has('Сохранённая версия: 1'));const latest=(await real.readLocalPurchaseDraft()).latest!;assert.equal(latest.rows.find(r=>r.source.catalogId==='shared')!.quantityMilli,6000);assert.equal(latest.rows.find(r=>r.source.catalogId==='shared')!.supplier,null);assert.equal(latest.rows.find(r=>r.source.catalogId==='other')!.quantityMilli,0);
 }finally{for(const item of slots)item.cleanup?.();Reflect.deleteProperty(globalThis,'window');real.close();peer.close();}
});

test('purchase draft absent receipt and concurrent revision retain typed quantities; explicit rebase and restored epoch fencing',async()=>{
 await loadPanel();const {PurchaseDraftPanel}=await import('../apps/web/src/PurchaseDraftPanel.tsx'),factory=new IDBFactory(),real=await openLocalStore(factory,'purchase-draft-conflict'),peer=await openLocalStore(factory,'purchase-draft-conflict');await real.updateState(w=>createWorkspace(w,'biz','QA','universal'));await real.createLocalCatalogItem({businessId:'biz',id:'sku',name:'QA',kind:'product',unit:'piece',priceRule:{kind:'manual',unitPrice:null}},'sku');await real.applyLocalStock({businessId:'biz',catalogId:'sku',unit:'piece',opId:'open',expectedRevision:0,action:{type:'opening',quantityMilli:0}});
 let calls=0,fail=true;const opIds:string[]=[];store={...real,saveLocalPurchaseDraft:async(command)=>{calls++;opIds.push(command.opId);if(fail)throw Error('QA failure before write');return real.saveLocalPurchaseDraft(command);}};parentBusy=false;slots=[];const amount=()=>find('input',p=>p['aria-label']==='Количество sku');
 Object.assign(globalThis,{window:{addEventListener(){},removeEventListener(){},confirm(){return true;}}});component=()=>PurchaseDraftPanel({store,businessId:'biz',parentBusy:false,isParentBusy:()=>parentBusy,onClose(){},onInteractionState:(dirty,busy)=>{interaction={dirty,busy};}});
 try{await until(()=>has('Новый черновик')&&has('QA'));change(amount(),'2');render();submit(find('form'));await until(()=>has('Проверьте сохранение'));const stale=button('Повторить ту же операцию');click(button('Сверить с базой'));await until(()=>has('Операция не записана')&&button('Сохранить черновик').props.disabled===false);assert.equal(amount().props.value,'2');assert.equal(interaction.dirty,true);assert.equal((await real.readLocalPurchaseDraft()).latest,null);click(stale);assert.equal(calls,1);
  fail=false;submit(find('form'));await until(()=>has('Сохранённая версия: 0'));const legacy=await real.exportBackup(3);assert.notEqual(opIds[0],opIds[1]);assert.equal((await real.readLocalPurchaseDraft()).latest?.rows[0].quantityMilli,2000);
  change(amount(),'4');render();const observed=await peer.readLocalPurchaseDraft(),latest=observed.latest!;await peer.saveLocalPurchaseDraft({generation:observed.generation,expectedRevision:0,opId:'peer',snapshot:{...latest,...(latest.formatVersion===2?{sequence:observed.nextSequence}:{}),revision:1,rows:[{...latest.rows[0],manualMilli:3000,quantityMilli:3000}]}});submit(find('form'));await until(()=>has('Черновик изменился в другом окне')&&has('Актуальный черновик: 3 шт.'));assert.equal(amount().props.value,'4');assert.equal(button('Сохранить черновик').props.disabled,true);click(button('Использовать мои поля в актуальной версии'));render();assert.equal(amount().props.value,'4');assert.equal((await real.readLocalPurchaseDraft()).latest?.rows[0].quantityMilli,3000);submit(find('form'));await until(()=>has('Сохранённая версия: 2'));assert.equal((await real.readLocalPurchaseDraft()).latest?.rows[0].quantityMilli,4000);
  change(amount(),'5');render();await real.restoreBackup(legacy,await real.previewBackup(legacy));submit(find('form'));await until(()=>has('Данные восстановлены.')&&button('Сохранить черновик').props.disabled===true);assert.equal(amount().props.value,'5');assert.equal(visible.some(n=>n.type==='button'&&text(n.props.children).includes('Использовать мои поля')),false);assert.equal((await real.readLocalPurchaseDraft()).latest?.rows[0].quantityMilli,2000);
 }finally{for(const item of slots)item.cleanup?.();Reflect.deleteProperty(globalThis,'window');real.close();peer.close();}
});

test('purchase draft committed refresh locks edits and navigation while exact saved version reloads, including lost-ack review',async()=>{
 await loadPanel();const {PurchaseDraftPanel}=await import('../apps/web/src/PurchaseDraftPanel.tsx'),real=await openLocalStore(new IDBFactory(),'purchase-committed-reload');await real.updateState(w=>createWorkspace(w,'biz','QA','universal'));await real.createLocalCatalogItem({businessId:'biz',id:'sku',name:'QA',kind:'product',unit:'piece',priceRule:{kind:'manual',unitPrice:null}},'sku');await real.applyLocalStock({businessId:'biz',catalogId:'sku',unit:'piece',opId:'open',expectedRevision:0,action:{type:'opening',quantityMilli:0}});
 let calls=0,lost=false,blocked=false,release:()=>void=()=>{},gate=Promise.resolve(),focus=()=>{},closed=false;const block=()=>{blocked=true;gate=new Promise<void>(ok=>{release=ok;});};const unblock=()=>{blocked=false;release();};
 store={...real,readLocalPurchaseDraft:async()=>{if(blocked)await gate;return real.readLocalPurchaseDraft();},saveLocalPurchaseDraft:async command=>{calls++;const result=await real.saveLocalPurchaseDraft(command);if(lost)throw Error('QA lost acknowledgment');block();return result;},reviewLocalPurchaseDraft:async command=>{const result=await real.reviewLocalPurchaseDraft(command);if(result==='committed')block();return result;}};parentBusy=false;slots=[];const amount=()=>find('input',p=>p['aria-label']==='Количество sku');
 Object.assign(globalThis,{window:{addEventListener(type:string,handler:()=>void){if(type==='focus')focus=handler;},removeEventListener(){},confirm(){return true;}}});component=()=>PurchaseDraftPanel({store,businessId:'biz',parentBusy:false,isParentBusy:()=>parentBusy,onClose(){closed=true;},onInteractionState:(dirty,busy)=>{interaction={dirty,busy};}});
 try{await until(()=>has('Новый черновик')&&has('QA'));change(amount(),'2');render();submit(find('form'));await until(()=>has('Черновик закупки сохранён')&&has('Проверяем исходные данные'));assert.equal(amount().props.disabled,true);assert.equal(interaction.busy,true);change(amount(),'7');click(button('К складу'));assert.equal(closed,false);focus();unblock();await until(()=>has('Сохранённая версия: 0'));assert.equal(amount().props.value,'2');assert.equal(interaction.dirty,false);assert.equal(calls,1);
  change(amount(),'3');render();lost=true;submit(find('form'));await until(()=>has('Проверьте сохранение'));click(button('Сверить с базой'));await until(()=>has('Черновик уже был сохранён')&&has('Проверяем исходные данные'));assert.equal(amount().props.disabled,true);assert.equal(interaction.busy,true);change(amount(),'9');focus();unblock();await until(()=>has('Сохранённая версия: 1'));assert.equal(amount().props.value,'3');assert.equal(interaction.dirty,false);assert.equal(calls,2);assert.equal((await real.exportBackup(3)).purchasePlans?.length,2);
 }finally{unblock();for(const item of slots)item.cleanup?.();Reflect.deleteProperty(globalThis,'window');real.close();}
});

test('purchase draft failed committed reread preserves fields, no duplicate, retry locks old close and scope handoff discards stale callback',async()=>{
 await loadPanel();const {PurchaseDraftPanel}=await import('../apps/web/src/PurchaseDraftPanel.tsx'),real=await openLocalStore(new IDBFactory(),'purchase-reread-failed'),other=await openLocalStore(new IDBFactory(),'purchase-reread-other');await real.updateState(w=>createWorkspace(w,'biz','QA','universal'));await other.updateState(w=>createWorkspace(w,'other','Other QA','universal'));await real.createLocalCatalogItem({businessId:'biz',id:'sku',name:'QA',kind:'product',unit:'piece',priceRule:{kind:'manual',unitPrice:null}},'sku');await real.applyLocalStock({businessId:'biz',catalogId:'sku',unit:'piece',opId:'open',expectedRevision:0,action:{type:'opening',quantityMilli:0}});
 let calls=0,mode:'normal'|'fail'|'wait'='normal',release:()=>void=()=>{},gate=Promise.resolve(),closed=false;const proxy:LocalStore={...real,readLocalPurchaseDraft:async()=>{if(mode==='fail')throw Error('QA reread failure');if(mode==='wait')await gate;return real.readLocalPurchaseDraft();},saveLocalPurchaseDraft:async command=>{calls++;const result=await real.saveLocalPurchaseDraft(command);mode='fail';return result;}};store=proxy;let scope='biz';parentBusy=false;slots=[];const amount=()=>find('input',p=>p['aria-label']==='Количество sku');
 Object.assign(globalThis,{window:{addEventListener(){},removeEventListener(){},confirm(){return true;}}});component=()=>PurchaseDraftPanel({store,businessId:scope,parentBusy:false,isParentBusy:()=>parentBusy,onClose(){closed=true;},onInteractionState:(dirty,busy)=>{interaction={dirty,busy};}});
 try{await until(()=>has('Новый черновик')&&has('QA'));change(amount(),'2');render();submit(find('form'));await until(()=>has('QA reread failure')&&has('Сохранение подтверждено'));assert.equal(amount().props.value,'2');assert.equal(amount().props.disabled,true);assert.equal(button('Сохранить черновик').props.disabled,true);assert.equal(interaction.busy,true);assert.equal(calls,1);const oldClose=button('Закрыть после подтверждённого сохранения'),oldField=amount();mode='wait';gate=new Promise<void>(ok=>{release=ok;});click(button('Повторить загрузку'));render();click(oldClose);assert.equal(closed,false);change(oldField,'8');
  store=other;scope='other';render();await until(()=>has('Нет отслеживаемых товаров'));release();await tick();render();assert.equal(has('Нет отслеживаемых товаров'),true);assert.equal(visible.some(n=>n.type==='input'&&n.props['aria-label']==='Количество sku'),false);
  mode='normal';store=proxy;scope='biz';render();await until(()=>has('Сохранённая версия: 0'));assert.equal(amount().props.value,'2');assert.equal(calls,1);assert.equal((await real.exportBackup(3)).purchasePlans?.length,1);assert.equal(interaction.busy,false);
 }finally{release();for(const item of slots)item.cleanup?.();Reflect.deleteProperty(globalThis,'window');real.close();other.close();}
});

test('purchase draft actual explicit ordered confirmation, lost acknowledgment, fresh draft deducts confirmed quantity without stock writes',async()=>{
 await loadPanel();const {PurchaseDraftPanel}=await import('../apps/web/src/PurchaseDraftPanel.tsx'),{s:real,peer}=await purchaseFixture();let calls=0,confirm=false;store={...real,confirmLocalPurchaseOrder:async command=>{calls++;await real.confirmLocalPurchaseOrder(command);throw Error('QA lost acknowledgment');}};parentBusy=false;slots=[];const amount=(id:string)=>find('input',p=>p['aria-label']==='Количество '+id);const before=await real.exportBackup(7);
 Object.assign(globalThis,{window:{addEventListener(){},removeEventListener(){},confirm(){return confirm;}}});component=()=>PurchaseDraftPanel({store,businessId:'biz',parentBusy:false,isParentBusy:()=>parentBusy,onClose(){},onInteractionState:(dirty,busy)=>{interaction={dirty,busy};}});
 try{await until(()=>has('Новый черновик')&&has('Крепёж'));change(amount('shared'),'2');render();submit(find('form'));await until(()=>has('Сохранённая версия: 0'));const order=button('Отметить заказанным');click(order);assert.equal(calls,0);confirm=true;click(order);click(order);assert.equal(calls,1);await until(()=>has('Проверьте сохранение'));click(button('Сверить с базой'));await until(()=>has('Закупка уже отмечена заказанной')&&has('Новый черновик')&&has('Заказано / в пути'));assert.equal(amount('shared').props.value,'1');assert.equal(has('В пути: 2 шт.'),true);assert.equal(calls,1);const after=await real.exportBackup(7),{purchasePlans,...other}=after;assert.deepEqual(other,before);assert.equal(purchasePlans?.length,2);assert.equal((await real.readLocalPurchaseDraft()).ordered.length,1);assert.equal((await real.readLocalPurchaseDraft()).latest,null);
 }finally{for(const item of slots)item.cleanup?.();Reflect.deleteProperty(globalThis,'window');real.close();peer.close();}
});

test('peer ordered saved draft cannot silently carry its clean quantities; dirty copy requires separate confirmation',async()=>{
 await loadPanel();const {PurchaseDraftPanel}=await import('../apps/web/src/PurchaseDraftPanel.tsx'),real=await openLocalStore(new IDBFactory(),'purchase-peer-ordered');await real.updateState(w=>createWorkspace(w,'biz','QA','universal'));await real.createLocalCatalogItem({businessId:'biz',id:'sku',name:'QA',kind:'product',unit:'piece',priceRule:{kind:'manual',unitPrice:null}},'sku');await real.applyLocalStock({businessId:'biz',catalogId:'sku',unit:'piece',expectedRevision:0,opId:'open',action:{type:'opening',quantityMilli:0}});store=real;parentBusy=false;slots=[];let focus=()=>{},allowCopy=false,confirmations=0;const amount=()=>find('input',p=>p['aria-label']==='Количество sku');const orderPeer=async(opId:string)=>{const v=await real.readLocalPurchaseDraft();await real.confirmLocalPurchaseOrder({businessId:'biz',generation:v.generation,id:v.latest!.id,expectedRevision:v.latest!.revision,opId});focus();};
 Object.assign(globalThis,{window:{addEventListener(type:string,handler:()=>void){if(type==='focus')focus=handler;},removeEventListener(){},confirm(){confirmations++;return allowCopy;}}});component=()=>PurchaseDraftPanel({store,businessId:'biz',parentBusy:false,isParentBusy:()=>parentBusy,onClose(){},onInteractionState:(dirty,busy)=>{interaction={dirty,busy};}});
 try{await until(()=>has('Новый черновик'));change(amount(),'2');render();submit(find('form'));await until(()=>has('Сохранённая версия: 0'));await orderPeer('peer-1');await until(()=>has('Черновик уже отмечен заказанным'));assert.equal(visible.some(n=>n.type==='button'&&text(n.props.children).includes('Использовать мои поля')),false);assert.equal(visible.some(n=>n.type==='button'&&text(n.props.children).includes('Создать дополнительный черновик')),false);click(button('Загрузить сохранённый черновик'));render();assert.equal(amount().props.value,'0');assert.equal(has('Новый черновик'),true);
  change(amount(),'3');render();submit(find('form'));await until(()=>has('Сохранённая версия: 0'));change(amount(),'4');render();await orderPeer('peer-2');await until(()=>has('Черновик уже отмечен заказанным'));assert.equal(amount().props.value,'4');assert.equal(button('Сохранить черновик').props.disabled,true);const copy=button('Создать дополнительный черновик с моими количествами');click(copy);render();assert.equal(confirmations,1);assert.equal(button('Сохранить черновик').props.disabled,true);allowCopy=true;click(copy);render();assert.equal(confirmations,2);assert.equal(amount().props.value,'4');assert.equal(has('Новый черновик'),true);assert.equal((await real.readLocalPurchaseDraft()).latest,null);assert.equal((await real.readLocalPurchaseDraft()).ordered.length,2);
 }finally{for(const item of slots)item.cleanup?.();Reflect.deleteProperty(globalThis,'window');real.close();}
});

test('actual UI receives partial purchase, rechecks lost acknowledgement and cancels outstanding without duplicate physical movement',async()=>{
 await loadPanel();const {PurchaseDraftPanel}=await import('../apps/web/src/PurchaseDraftPanel.tsx'),real=await openLocalStore(new IDBFactory(),'purchase-receive-ui');await real.updateState(w=>createWorkspace(w,'biz','QA','universal'));await real.createLocalCatalogItem({businessId:'biz',id:'sku',name:'QA',kind:'product',unit:'kg',priceRule:{kind:'manual',unitPrice:null}},'sku');await real.applyLocalStock({businessId:'biz',catalogId:'sku',unit:'kg',opId:'open',expectedRevision:0,action:{type:'opening',quantityMilli:0}});const v=await real.readLocalPurchaseDraft();await real.saveLocalPurchaseDraft({generation:0,expectedRevision:null,opId:'draft',snapshot:{formatVersion:2,sequence:v.nextSequence,businessId:'biz',id:'batch',revision:0,state:'draft',includeMinimum:false,rows:v.planningSources.map(source=>({source,manualMilli:2500,quantityMilli:2500,supplier:null}))}});await real.confirmLocalPurchaseOrder({businessId:'biz',generation:0,id:'batch',expectedRevision:0,opId:'order'});let calls=0,lost=true,confirm=true;store={...real,applyLocalPurchaseMovement:async command=>{calls++;const result=await real.applyLocalPurchaseMovement(command);if(lost)throw Error('QA lost acknowledgment');return result;}};parentBusy=false;slots=[];const field=()=>find('input',p=>p['aria-label']==='Движение batch:sku');
 Object.assign(globalThis,{window:{addEventListener(){},removeEventListener(){},confirm(){return confirm;}}});component=()=>PurchaseDraftPanel({store,businessId:'biz',parentBusy:false,isParentBusy:()=>parentBusy,onClose(){},onInteractionState:(dirty,busy)=>{interaction={dirty,busy};}});
 try{await until(()=>has('В пути: 2,5 кг'));change(field(),'1');render();const old=button('Принять на склад');change(field(),'0,75');render();click(old);assert.equal(calls,0);confirm=false;click(button('Принять на склад'));assert.equal(calls,0);confirm=true;const receive=button('Принять на склад');click(receive);click(receive);assert.equal(calls,1);await until(()=>has('Проверьте сохранение'));click(button('Сверить с базой'));await until(()=>has('Движение закупки уже сохранено')&&has('В пути: 1,75 кг'));assert.equal(field().props.value,'');assert.equal((await real.readLocalStock('sku'))!.events.filter(e=>e.action.type==='purchase_intake').length,1);lost=false;change(field(),'1,75');render();click(button('Отменить количество'));await until(()=>has('Остаток закупки отменён')&&has('В пути: 0 кг'));assert.equal(calls,2);assert.equal((await real.readLocalStock('sku'))!.events.length,2);assert.equal((await real.readLocalPurchaseDraft()).ordered[0].balances[0].remainingMilli,0);assert.equal((await real.exportBackup('full')).formatVersion,4);
 }finally{for(const item of slots)item.cleanup?.();Reflect.deleteProperty(globalThis,'window');real.close();}
});

test('actual inventory delta and reserve impact, optional spoilage reason, stale form cannot submit replaced reason; exact lost-ack review',async()=>{
 await loadPanel();const real=await openLocalStore(new IDBFactory(),'inventory-spoilage-ui');await real.updateState(w=>createWorkspace(w,'biz','QA','universal'));const item=await real.createLocalCatalogItem({businessId:'biz',id:'sku',name:'QA',kind:'product',unit:'piece',priceRule:{kind:'manual',unitPrice:null}},'sku');await real.applyLocalStock({businessId:'biz',catalogId:'sku',unit:'piece',expectedRevision:0,opId:'open',action:{type:'opening',quantityMilli:5000}});await real.createLocalOrder({businessId:'biz',id:'order',lines:[{id:'line',label:'QA',unit:'piece',quantityMilli:4000,unitPrice:null,unitCost:null,catalogSnapshot:snapshotCatalogItem(item,'biz')}]},'create');await real.applyLocalOrder({businessId:'biz',orderId:'order',expectedRevision:0,opId:'confirm',action:{type:'confirm'}});let calls=0,lost=false;store={...real,applyLocalStock:async command=>{calls++;const result=await real.applyLocalStock(command);if(lost)throw Error('QA lost acknowledgment');return result;}};parentBusy=false;slots=[];const before=await real.exportBackup(3);
 Object.assign(globalThis,{window:{addEventListener(){},removeEventListener(){},confirm(){return true;}}});component=()=>Panel({store,businessId:'biz',businessName:'QA',demo:false,parentBusy:false,isParentBusy:()=>parentBusy,onInteractionState:(dirty,busy)=>{interaction={dirty,busy};}});
 try{await until(()=>has('QA'));click(button('Открыть товар'));render();click(button('Инвентаризация / пересчёт остатка'));render();change(find('input',p=>p.inputMode==='decimal'),'2');render();assert.ok(has('Разница физического остатка: −3 шт.')&&has('Резерв: 4 шт. → 2 шт.')&&has('Нехватка: 0 шт. → 2 шт.')&&has('Подтверждённые обязательства по заказам не отменяются'));submit(find('form'));await until(()=>has('Движение сохранено')&&has('Инвентаризация / пересчёт остатка: 2 шт.'));assert.equal(calls,1);click(button('Списание'));render();change(find('input',p=>p.inputMode==='decimal'),'1');render();const untagged=find('form');change(find('select'),'other');render();const outdated=find('form');change(find('select'),'spoilage');render();submit(untagged);submit(outdated);assert.equal(calls,1);assert.ok(has('Разница физического остатка: −1 шт.'));lost=true;submit(find('form'));await until(()=>has('Проверьте сохранение'));assert.equal(calls,2);click(button('Сверить с базой'));await until(()=>has('Операция уже была сохранена')&&has('Списание (порча): 1 шт.'));assert.equal(calls,2);const full=await real.exportBackup(3),{stockLedgers,...other}=full,{stockLedgers:_,...old}=before;assert.deepEqual(other,old);assert.equal(stockLedgers[0].events.length,4);assert.deepEqual(stockLedgers[0].events.at(-1)?.action,{type:'writeoff',quantityMilli:1000,reason:'spoilage'});
 }finally{for(const item of slots)item.cleanup?.();Reflect.deleteProperty(globalThis,'window');real.close();}
});

test('actual expiry UI classifies opening lots explicitly, blocks stale day, preserves physical expired and unknown, FEFO issuance and return',async()=>{
 await loadPanel();const OrdersPanel=await loadOrdersPanel();let day='2026-12-31';const real=await openLocalStore(new IDBFactory(),'expiry-ui',()=>day);await real.updateState(w=>createWorkspace(w,'biz','QA','universal'));const item=await real.createLocalCatalogItem({businessId:'biz',id:'sku',name:'QA expiry',kind:'product',unit:'piece',priceRule:{kind:'manual',unitPrice:null}},'sku');await real.applyLocalStock({businessId:'biz',catalogId:'sku',unit:'piece',opId:'open',expectedRevision:0,action:{type:'opening',quantityMilli:5000}});let failReturn=true,returnCalls=0;store={...real,applyLocalStockReturn:async command=>{returnCalls++;if(failReturn)throw Error('QA before physical return write');return real.applyLocalStockReturn(command);}};parentBusy=false;slots=[];let focus=()=>{};Object.assign(globalThis,{window:{addEventListener(type:string,handler:()=>void){if(type==='focus')focus=handler;},removeEventListener(){},confirm(){return true;}}});component=()=>Panel({store,businessId:'biz',businessName:'QA',demo:false,parentBusy:false,isParentBusy:()=>parentBusy,onInteractionState:(dirty,busy)=>{interaction={dirty,busy};}});const qty=(i:number)=>find('input',p=>p['aria-label']==='Количество партии '+i),date=(i:number)=>find('input',p=>p['aria-label']==='Срок партии '+i);
 try{await until(()=>has('QA expiry'));click(button('Открыть товар'));render();click(button('Включить учёт сроков годности'));render();assert.equal(button('Подтвердить движение').props.disabled,true);change(qty(1),'2');render();change(date(1),'2026-12-31');render();click(button('Добавить партию'));render();change(qty(2),'3');render();change(date(2),'2026-12-30');render();assert.equal(button('Подтвердить движение').props.disabled,false);submit(find('form'));await until(()=>has('Учёт сроков годности включён')&&has('просрочено 3 шт.'));assert.equal(has('годно 2 шт.'),true);assert.equal((await real.readLocalStock('sku'))!.events.length,2);
  click(button('Приход товара'));render();change(qty(1),'1');render();const checkbox=find('input',p=>p.type==='checkbox');(checkbox.props.onChange as (e:unknown)=>void)({target:{checked:true}});render();submit(find('form'));await until(()=>has('срок неизвестен 1 шт.')&&has('Приход товара'));assert.equal((await real.readLocalStockDirectory()).rows[0].summary!.physicalMilli,6000);
  click(button('Списание'));render();const stale=find('form');day='2027-01-01';focus();await until(()=>has('Данные изменились'));submit(stale);assert.equal((await real.readLocalStock('sku'))!.events.length,3);click(button('Отмена'));render();assert.equal(has('годно 0 шт.'),true);
  day='2026-12-31';for(const slot of slots)slot.cleanup?.();slots=[];await real.createLocalOrder({businessId:'biz',id:'order',title:'QA expiry order',lines:[{id:'line',label:item.name,unit:'piece',quantityMilli:2000,unitPrice:null,unitCost:null,catalogSnapshot:snapshotCatalogItem(item,'biz')}]},'create');await real.applyLocalOrder({businessId:'biz',orderId:'order',expectedRevision:0,opId:'confirm',action:{type:'confirm'}});await real.applyLocalOrder({businessId:'biz',orderId:'order',expectedRevision:1,opId:'issue',action:{type:'fulfill_line',lineId:'line',quantityMilli:1000}});component=()=>OrdersPanel({store,businessId:'biz',businessName:'QA',demo:false,demoEntries:[],parentBusy:false,isParentBusy:()=>parentBusy,onChanged(){},onWorkspaceChanged(){},onInteractionState:(dirty,busy)=>{interaction={dirty,busy};}});await until(()=>has('QA expiry order'));click(button('Подробнее'));await until(()=>has('Физический возврат'));const idleReturn=button('Физический возврат'),idleCancel=button('Отменить часть'),idleBack=button('К списку');click(idleReturn);render();change(qty(1),'1');render();click(idleReturn);render();assert.equal(qty(1).props.value,'1');click(idleCancel);render();assert.equal(qty(1).props.value,'1');click(idleBack);render();assert.equal(qty(1).props.value,'1');assert.equal(has('Отменить заполненное действие'),false);submit(find('form'));await until(()=>has('Проверьте физический возврат'));const obsoleteRetry=button('Повторить тот же физический возврат'),obsoleteReview=button('Сверить возврат с базой');click(obsoleteReview);await until(()=>has('Возврат не записан'));assert.equal(qty(1).props.value,'1');assert.equal(returnCalls,1);failReturn=false;change(qty(1),'0');render();const prior=await real.readLocalStock('sku');click(obsoleteRetry);click(obsoleteReview);assert.equal(returnCalls,1);assert.deepEqual(await real.readLocalStock('sku'),prior);change(qty(1),'1');render();await until(()=>!button('Подтвердить физический возврат').props.disabled);submit(find('form'));await until(()=>has('Физический возврат сохранён'));assert.equal(returnCalls,2);const row=(await real.readLocalStockDirectory()).rows[0];assert.equal(row.summary!.physicalMilli,6000);assert.equal(row.summary!.expiry!.eligibleMilli,2000);assert.equal(row.ledger!.events.at(-1)!.action.type,'return');
 }finally{for(const slot of slots)slot.cleanup?.();Reflect.deleteProperty(globalThis,'window');real.close();}
});

test('actual purchase expiry receipt requires dated or unknown lots and preserves exact replay',async()=>{
 await loadPanel();const {PurchaseDraftPanel}=await import('../apps/web/src/PurchaseDraftPanel.tsx'),real=await openLocalStore(new IDBFactory(),'purchase-expiry-ui',()=> '2026-12-31');await real.updateState(w=>createWorkspace(w,'biz','QA','universal'));await real.createLocalCatalogItem({businessId:'biz',id:'sku',name:'QA',kind:'product',unit:'kg',priceRule:{kind:'manual',unitPrice:null}},'sku');await real.applyLocalStock({businessId:'biz',catalogId:'sku',unit:'kg',opId:'open',expectedRevision:0,action:{type:'opening',quantityMilli:0}});await real.applyLocalStock({businessId:'biz',catalogId:'sku',unit:'kg',opId:'enable',expectedRevision:1,action:{type:'expiry_enable',day:'2026-12-31',lots:[]}});const v=await real.readLocalPurchaseDraft();await real.saveLocalPurchaseDraft({generation:0,expectedRevision:null,opId:'draft',snapshot:{formatVersion:2,sequence:v.nextSequence,businessId:'biz',id:'batch',revision:0,state:'draft',includeMinimum:false,rows:v.planningSources.map(source=>({source,manualMilli:2500,quantityMilli:2500,supplier:null}))}});await real.confirmLocalPurchaseOrder({businessId:'biz',generation:0,id:'batch',expectedRevision:0,opId:'ordered'});let calls=0;store={...real,applyLocalPurchaseMovement:async command=>{calls++;await real.applyLocalPurchaseMovement(command);throw Error('QA lost acknowledgment');}};slots=[];parentBusy=false;let focus=()=>{};Object.assign(globalThis,{window:{addEventListener(type:string,handler:()=>void){if(type==='focus')focus=handler;},removeEventListener(){},confirm(){return true;}}});component=()=>PurchaseDraftPanel({store,businessId:'biz',parentBusy:false,isParentBusy:()=>parentBusy,onClose(){},onInteractionState:(dirty,busy)=>{interaction={dirty,busy};}});
 try{await until(()=>has('В пути: 2,5 кг'));change(find('input',p=>p['aria-label']==='Движение batch:sku'),'1,235');render();click(button('Принять на склад'));render();click(button('Подтвердить приёмку партий'));assert.equal(calls,0);change(find('input',p=>p['aria-label']==='Срок партии 1'),'2027-01-01');render();const stale=button('Подтвердить приёмку партий');await real.applyLocalStock({businessId:'biz',catalogId:'sku',unit:'kg',opId:'peer-count',expectedRevision:2,action:{type:'adjust',physicalMilli:0},lot:{day:'2026-12-31',kind:'count',lots:[]}});focus();await until(()=>has('Введённые партии сохранены')&&has('Актуальная дата'));click(stale);click(button('Подтвердить приёмку партий'));assert.equal(calls,0);assert.equal(find('input',p=>p['aria-label']==='Срок партии 1').props.value,'2027-01-01');click(button('Обновить исходные данные партий'));render();click(button('Подтвердить приёмку партий'));await until(()=>has('Проверьте сохранение'));assert.equal(calls,1);click(button('Сверить с базой'));await until(()=>has('Движение закупки уже сохранено'));assert.equal((await real.readLocalStockDirectory()).rows[0].summary!.expiry!.eligibleMilli,1235);assert.equal((await real.readLocalPurchaseDraft()).ordered[0].balances[0].remainingMilli,1265);assert.equal(calls,1);
 }finally{for(const slot of slots)slot.cleanup?.();Reflect.deleteProperty(globalThis,'window');real.close();}
});

test('expiry activation definite absent review retains entered date without another write; idle stale callback cannot replace it',async()=>{
 await loadPanel();const real=await openLocalStore(new IDBFactory(),'expiry-review-absent',()=> '2026-12-31');await real.updateState(w=>createWorkspace(w,'biz','QA','universal'));await real.createLocalCatalogItem({businessId:'biz',id:'sku',name:'QA expiry',kind:'product',unit:'piece',priceRule:{kind:'manual',unitPrice:null}},'sku');await real.applyLocalStock({businessId:'biz',catalogId:'sku',unit:'piece',opId:'open',expectedRevision:0,action:{type:'opening',quantityMilli:2000}});let calls=0,fail=true;store={...real,applyLocalStock:async command=>{calls++;if(fail)throw Error('QA before write');return real.applyLocalStock(command);}};slots=[];parentBusy=false;Object.assign(globalThis,{window:{addEventListener(){},removeEventListener(){},confirm(){return true;}}});component=()=>Panel({store,businessId:'biz',businessName:'QA',demo:false,parentBusy:false,isParentBusy:()=>parentBusy,onInteractionState:(dirty,busy)=>{interaction={dirty,busy};}});
 try{await until(()=>has('QA expiry'));click(button('Открыть товар'));render();const staleIntake=button('Приход товара');click(button('Включить учёт сроков годности'));render();change(find('input',p=>p['aria-label']==='Срок партии 1'),'2027-01-05');render();click(staleIntake);render();assert.equal(find('input',p=>p['aria-label']==='Срок партии 1').props.value,'2027-01-05');submit(find('form'));await until(()=>has('Проверьте сохранение'));const obsoleteRetry=button('Повторить ту же операцию'),obsoleteReview=button('Сверить с базой');click(obsoleteReview);await until(()=>has('Операция не записана'));assert.equal(find('input',p=>p['aria-label']==='Срок партии 1').props.value,'2027-01-05');assert.equal(calls,1);assert.equal((await real.readLocalStock('sku'))!.events.length,1);fail=false;change(find('input',p=>p['aria-label']==='Срок партии 1'),'2027-01-06');render();click(obsoleteRetry);click(obsoleteReview);assert.equal(calls,1);assert.equal((await real.readLocalStock('sku'))!.events.length,1);submit(find('form'));await until(()=>has('Движение сохранено')&&has('Срок истекает'));assert.equal(calls,2);click(button('К списку'));render();assert.equal(has('Срок истекает'),true);change(find('select',p=>p.value===7),'3');render();assert.equal(has('Срок истекает'),false);change(find('select',p=>p.value===3),'14');render();assert.equal(has('Срок истекает'),true);
 }finally{for(const slot of slots)slot.cleanup?.();Reflect.deleteProperty(globalThis,'window');real.close();}
});

test('lot purchase receipt does not discard an edited row; peer-cancelled receipt stays visible read-only until discard',async()=>{
 await loadPanel();const {PurchaseDraftPanel}=await import('../apps/web/src/PurchaseDraftPanel.tsx'),real=await openLocalStore(new IDBFactory(),'purchase-expiry-two',()=> '2026-12-31');await real.updateState(w=>createWorkspace(w,'biz','QA','universal'));for(const id of ['a','b']){await real.createLocalCatalogItem({businessId:'biz',id,name:id,kind:'product',unit:'piece',priceRule:{kind:'manual',unitPrice:null}},id);await real.applyLocalStock({businessId:'biz',catalogId:id,unit:'piece',opId:'open-'+id,expectedRevision:0,action:{type:'opening',quantityMilli:0}});await real.applyLocalStock({businessId:'biz',catalogId:id,unit:'piece',opId:'enable-'+id,expectedRevision:1,action:{type:'expiry_enable',day:'2026-12-31',lots:[]}});}const v=await real.readLocalPurchaseDraft();await real.saveLocalPurchaseDraft({generation:0,expectedRevision:null,opId:'draft',snapshot:{formatVersion:2,sequence:v.nextSequence,businessId:'biz',id:'batch',revision:0,state:'draft',includeMinimum:false,rows:v.planningSources.map(source=>({source,manualMilli:1000,quantityMilli:1000,supplier:null}))}});await real.confirmLocalPurchaseOrder({businessId:'biz',generation:0,id:'batch',expectedRevision:0,opId:'ordered'});store=real;slots=[];parentBusy=false;let confirmations=0,allow=false,focus=()=>{};Object.assign(globalThis,{window:{addEventListener(type:string,handler:()=>void){if(type==='focus')focus=handler;},removeEventListener(){},confirm(){confirmations++;return allow;}}});component=()=>PurchaseDraftPanel({store,businessId:'biz',parentBusy:false,isParentBusy:()=>parentBusy,onClose(){},onInteractionState:(dirty,busy)=>{interaction={dirty,busy};}});
 try{await until(()=>has('Заказано / в пути'));change(find('input',p=>p['aria-label']==='Движение batch:a'),'1');render();change(find('input',p=>p['aria-label']==='Движение batch:b'),'1');render();const receives=()=>visible.filter(n=>n.type==='button'&&text(n.props.children)==='Принять на склад');click(receives()[0]);render();change(find('input',p=>p['aria-label']==='Срок партии 1'),'2027-01-03');render();click(receives()[0]);render();assert.equal(confirmations,1);assert.equal(find('input',p=>p['aria-label']==='Срок партии 1').props.value,'2027-01-03');allow=true;click(receives()[0]);render();assert.equal(confirmations,2);assert.equal(find('input',p=>p['aria-label']==='Срок партии 1').props.value,'');assert.equal((await real.readLocalStock('a'))!.events.length,2);change(find('input',p=>p['aria-label']==='Срок партии 1'),'2027-01-05');render();const saved=await real.readLocalPurchaseDraft();await real.applyLocalPurchaseMovement({businessId:'biz',generation:saved.generation,id:'batch',expectedRevision:saved.ordered[0].revision,opId:'peer-cancel-b',action:{type:'cancel',catalogId:'b',unit:'piece',quantityMilli:1000}});focus();await until(()=>has('В пути: 0 шт.'));assert.equal(has('2027-01-05'),true);assert.equal(has('Введённые партии сохранены'),true);assert.equal(visible.some(n=>n.type==='button'&&text(n.props.children)==='Подтвердить приёмку партий'),false);allow=false;click(button('Закрыть сохранённые партии'));render();assert.equal(has('2027-01-05'),true);allow=true;click(button('Закрыть сохранённые партии'));render();assert.equal(has('2027-01-05'),false);assert.equal((await real.readLocalStock('b'))!.events.length,2);
 }finally{for(const slot of slots)slot.cleanup?.();Reflect.deleteProperty(globalThis,'window');real.close();}
});

test('actual legacy physical return conflict preserves typed unknown lot, explicit rebase uses fresh operation ID once',async()=>{
 const OrdersPanel=await loadOrdersPanel(),real=await openLocalStore(new IDBFactory(),'expiry-return-conflict',()=> '2026-12-31');await real.updateState(w=>createWorkspace(w,'biz','QA','universal'));const item=await real.createLocalCatalogItem({businessId:'biz',id:'sku',name:'QA',kind:'product',unit:'piece',priceRule:{kind:'manual',unitPrice:null}},'sku');const scope={businessId:'biz',catalogId:'sku',unit:'piece' as const};await real.applyLocalStock({...scope,opId:'open',expectedRevision:0,action:{type:'opening',quantityMilli:2000}});await real.createLocalOrder({businessId:'biz',id:'order',title:'QA legacy return',lines:[{id:'line',label:'QA',unit:'piece',quantityMilli:1000,unitPrice:null,unitCost:null,catalogSnapshot:snapshotCatalogItem(item,'biz')}]},'create');await real.applyLocalOrder({businessId:'biz',orderId:'order',expectedRevision:0,opId:'confirm',action:{type:'confirm'}});await real.applyLocalOrder({businessId:'biz',orderId:'order',expectedRevision:1,opId:'issue',action:{type:'fulfill_line',lineId:'line',quantityMilli:1000}});await real.applyLocalStock({...scope,opId:'enable',expectedRevision:3,action:{type:'expiry_enable',day:'2026-12-31',lots:[{id:'stock',expiresOn:'2027-01-02',quantityMilli:1000}]}});
 let calls=0,firstId='';store={...real,applyLocalStockReturn:async command=>{calls++;if(calls===1){firstId=command.opId;await real.applyLocalStock({...scope,opId:firstId,expectedRevision:4,action:{type:'adjust',physicalMilli:1000},lot:{day:'2026-12-31',kind:'count',lots:[{id:'stock',expiresOn:'2027-01-02',quantityMilli:1000}]}});throw Error('QA conflicting operation');}assert.notEqual(command.opId,firstId);assert.equal(command.lot?.lots[0].id,command.opId);return real.applyLocalStockReturn(command);}};slots=[];parentBusy=false;Object.assign(globalThis,{window:{addEventListener(){},removeEventListener(){},confirm(){return true;}}});component=()=>OrdersPanel({store,businessId:'biz',businessName:'QA',demo:false,demoEntries:[],parentBusy:false,isParentBusy:()=>parentBusy,onChanged(){},onWorkspaceChanged(){},onInteractionState:(dirty,busy)=>{interaction={dirty,busy};}});const qty=()=>find('input',p=>p['aria-label']==='Количество партии 1');
 try{await until(()=>has('QA legacy return'));click(button('Подробнее'));await until(()=>has('Физический возврат'));click(button('Физический возврат'));render();change(qty(),'1');render();submit(find('form'));await until(()=>has('Проверьте физический возврат'));click(button('Сверить возврат с базой'));await until(()=>has('Введённые партии сохранены')&&has('Обновить исходные данные партий'));assert.equal(qty().props.value,'1');const stale=find('form');submit(stale);assert.equal(calls,1);click(button('Обновить исходные данные партий'));render();assert.equal(qty().props.value,'1');submit(find('form'));await until(()=>has('Физический возврат сохранён'));assert.equal(calls,2);const ledger=(await real.readLocalStock('sku'))!;assert.equal(ledger.events.length,6);assert.equal(ledger.events.at(-1)?.lot?.lots[0].expiresOn,null);assert.notEqual(ledger.events.at(-1)?.opId,firstId);
 }finally{for(const slot of slots)slot.cleanup?.();Reflect.deleteProperty(globalThis,'window');real.close();}
});

test('actual costing stock UI opts in, distinguishes free and unknown, retains rejected price and prevents obsolete retries',async()=>{
 await loadPanel();const real=await openLocalStore(new IDBFactory(),'actual-cost-ui');await real.updateState(w=>createWorkspace(w,'biz','QA','universal'));await real.createLocalCatalogItem({businessId:'biz',id:'sku',name:'QA costing',kind:'product',unit:'kg',priceRule:{kind:'manual',unitPrice:null}},'sku');let calls=0,fail=true;store={...real,applyLocalStock:async command=>{calls++;if(fail)throw Error('QA before write');return real.applyLocalStock(command);}};slots=[];parentBusy=false;Object.assign(globalThis,{window:{addEventListener(){},removeEventListener(){},confirm(){return true;}}});component=()=>Panel({store,businessId:'biz',businessName:'QA',demo:false,parentBusy:false,isParentBusy:()=>parentBusy,onInteractionState:(dirty,busy)=>{interaction={dirty,busy};}});const price=()=>find('input',p=>p.placeholder==='Неизвестна');
 try{await until(()=>has('QA costing'));click(button('Включить учёт'));render();change(find('input',p=>p.inputMode==='decimal'),'2');render();(find('input',p=>p.type==='checkbox').props.onChange as (e:unknown)=>void)({target:{checked:true}});render();change(find('select',p=>p.value==='average'),'fifo');render();change(price(),'1,23');render();submit(find('form'));await until(()=>has('Проверьте сохранение'));const stale=button('Повторить ту же операцию');click(button('Сверить с базой'));await until(()=>has('Операция не записана'));assert.equal(price().props.value,'1,23');fail=false;change(price(),'0');render();click(stale);assert.equal(calls,1);submit(find('form'));await until(()=>has('Движение сохранено')&&has('Приход товара'));assert.equal((await real.readLocalStockDirectory()).rows[0].summary!.cost!.totalKopecks,0);assert.equal(has('FIFO'),true);click(button('Приход товара'));render();change(find('input',p=>p.inputMode==='decimal'&&!p.placeholder),'1');render();submit(find('form'));await until(()=>has('Фактическая стоимость остатка: Неизвестна')&&visible.some(v=>v.type==='button'&&text(v.props.children)==='Инвентаризация / пересчёт остатка'));assert.equal((await real.readLocalStockDirectory()).rows[0].summary!.cost!.totalKopecks,null);click(button('Инвентаризация / пересчёт остатка'));render();change(find('input',p=>p.inputMode==='decimal'&&!p.placeholder),'0');render();submit(find('form'));await until(()=>has('Изменить метод себестоимости'));click(button('Изменить метод себестоимости'));render();submit(find('form'));await until(()=>has('Средневзвешенная')&&has('Приход товара'));assert.equal((await real.readLocalStockDirectory()).rows[0].summary!.cost!.method,'average');assert.equal((await real.exportBackup(6)).cashMovements,undefined);
 }finally{for(const slot of slots)slot.cleanup?.();Reflect.deleteProperty(globalThis,'window');real.close();}
});

test('actual valued purchase UI pins price and quantity, absent review retains them, zero purchase has no payment',async()=>{
 await loadPanel();const {PurchaseDraftPanel}=await import('../apps/web/src/PurchaseDraftPanel.tsx'),real=await openLocalStore(new IDBFactory(),'purchase-cost-ui');await real.updateState(w=>createWorkspace(w,'biz','QA','universal'));await real.createLocalCatalogItem({businessId:'biz',id:'sku',name:'QA',kind:'product',unit:'kg',priceRule:{kind:'manual',unitPrice:null}},'sku');await real.applyLocalStock({businessId:'biz',catalogId:'sku',unit:'kg',opId:'open',expectedRevision:0,action:{type:'opening',quantityMilli:0},cost:{method:'fifo',kind:'acquire',totalKopecks:0}});const v=await real.readLocalPurchaseDraft();await real.saveLocalPurchaseDraft({generation:0,expectedRevision:null,opId:'draft',snapshot:{formatVersion:2,sequence:v.nextSequence,businessId:'biz',id:'batch',revision:0,state:'draft',includeMinimum:false,rows:v.planningSources.map(source=>({source,manualMilli:2000,quantityMilli:2000,supplier:null}))}});await real.confirmLocalPurchaseOrder({businessId:'biz',generation:0,id:'batch',expectedRevision:0,opId:'ordered'});let calls=0,fail=true;store={...real,applyLocalPurchaseMovement:async command=>{calls++;if(fail)throw Error('QA no write');return real.applyLocalPurchaseMovement(command);}};slots=[];parentBusy=false;Object.assign(globalThis,{window:{addEventListener(){},removeEventListener(){},confirm(){return true;}}});component=()=>PurchaseDraftPanel({store,businessId:'biz',parentBusy:false,isParentBusy:()=>parentBusy,onClose(){},onInteractionState:(dirty,busy)=>{interaction={dirty,busy};}});const price=()=>find('input',p=>p.placeholder==='Неизвестна');
 try{await until(()=>has('В пути: 2 кг'));change(find('input',p=>p['aria-label']==='Движение batch:sku'),'1');render();click(button('Принять на склад'));render();change(price(),'1,23');render();click(button('Подтвердить приёмку'));await until(()=>has('Проверьте сохранение'));const obsolete=button('Повторить ту же операцию');click(button('Сверить с базой'));await until(()=>has('Операция не записана')&&!has('Проверяем исходные данные')&&!price().props.disabled);assert.equal(price().props.value,'1,23');fail=false;change(price(),'0');render();click(obsolete);assert.equal(calls,1);click(button('Подтвердить приёмку'));await until(()=>has('Приёмка закупки сохранена')&&has('В пути: 1 кг'));assert.equal((await real.readLocalStockDirectory()).rows[0].summary!.cost!.totalKopecks,0);assert.equal((await real.exportBackup(6)).cashMovements,undefined);assert.equal(calls,2);
 }finally{for(const slot of slots)slot.cleanup?.();Reflect.deleteProperty(globalThis,'window');real.close();}
});

test('actual order detail separates actual known stock margin from order calculation',async()=>{
 const OrdersPanel=await loadOrdersPanel(),real=await openLocalStore(new IDBFactory(),'actual-order-cost-ui');await real.updateState(w=>createWorkspace(w,'biz','QA','universal'));const item=await real.createLocalCatalogItem({businessId:'biz',id:'sku',name:'QA',kind:'product',unit:'piece',unitCost:500,priceRule:{kind:'manual',unitPrice:900}},'sku');await real.applyLocalStock({businessId:'biz',catalogId:'sku',unit:'piece',opId:'open',expectedRevision:0,action:{type:'opening',quantityMilli:1000},cost:{method:'average',kind:'acquire',totalKopecks:101}});await real.createLocalOrder({businessId:'biz',id:'order',title:'QA cost order',lines:[{id:'line',label:'QA',unit:'piece',quantityMilli:1000,unitPrice:900,unitCost:500,catalogSnapshot:snapshotCatalogItem(item,'biz')}]},'new');await real.applyLocalOrder({businessId:'biz',orderId:'order',expectedRevision:0,opId:'confirm',action:{type:'confirm'}});await real.applyLocalOrder({businessId:'biz',orderId:'order',expectedRevision:1,opId:'fulfill',action:{type:'fulfill_line',lineId:'line',quantityMilli:1000}});store=real;slots=[];parentBusy=false;Object.assign(globalThis,{window:{addEventListener(){},removeEventListener(){},confirm(){return true;}}});component=()=>OrdersPanel({store,businessId:'biz',businessName:'QA',demo:false,demoEntries:[],parentBusy:false,isParentBusy:()=>parentBusy,onChanged(){},onWorkspaceChanged(){},onInteractionState:(dirty,busy)=>{interaction={dirty,busy};}});
 try{await until(()=>has('QA cost order'));click(button('Подробнее'));await until(()=>has('Фактические складские затраты по заказу'));assert.equal(has('Выданные товары и израсходованные материалы: 1,01 ₽'),true);assert.equal(has('Фактическая валовая маржа по прямой продаже: 7,99 ₽'),true);assert.equal(has('Расчётная прибыль по выполненному'),true);assert.equal(has('Себестоимость в заказе за единицу: 5,00 ₽'),true);
 }finally{for(const slot of slots)slot.cleanup?.();Reflect.deleteProperty(globalThis,'window');real.close();}
});

test('actual order priority control and board preserve order facts, retire stale callbacks and close editing on completion',async()=>{const OrdersPanel=await loadOrdersPanel(),real=await openLocalStore(new IDBFactory(),'priority-ui',()=> '2027-01-01');await real.updateState(w=>createWorkspace(w,'biz','QA','universal'));await real.createLocalOrder({businessId:'biz',id:'order',title:'QA priority',dueDate:'2027-01-02',lines:[{id:'line',label:'QA',unit:'service',quantityMilli:1000,unitPrice:900,unitCost:null}]},'new');await real.applyLocalOrder({businessId:'biz',orderId:'order',expectedRevision:0,opId:'confirm',action:{type:'confirm'}});let calls=0;store={...real,applyLocalOrder:async c=>{calls++;return real.applyLocalOrder(c);}};slots=[];parentBusy=false;Object.assign(globalThis,{window:{addEventListener(){},removeEventListener(){},confirm(){return true;}}});component=()=>OrdersPanel({store,businessId:'biz',businessName:'QA',demo:false,demoEntries:[],parentBusy:false,isParentBusy:()=>parentBusy,onChanged(){},onWorkspaceChanged(){},onInteractionState:(dirty,busy)=>{interaction={dirty,busy};}});try{const prior=await real.readLocalOrder('order');await until(()=>has('Приоритет: Обычный'));click(button('Подробнее'));await until(()=>has('Приоритет заказа'));const select=()=>find('select',p=>p['aria-label']==='Приоритет заказа'),old=select();change(old,'high');await until(()=>select().props.value==='high'&&has('Изменение сохранено'));assert.equal(calls,1);change(old,'low');await tick();assert.equal(calls,1);const saved=await real.readLocalOrder('order');assert.equal(saved?.priority,'high');assert.equal(saved?.dueDate,prior?.dueDate);assert.deepEqual(saved?.lines,prior?.lines);assert.deepEqual(saved?.payments,prior?.payments);click(button('К списку'));await until(()=>has('Приоритет: Высокий'));click(button('Доска'));await until(()=>has('Приоритет: Высокий'));click(button('Подробнее'));await until(()=>select().props.value==='high');click(button('Отметить выполнение'));await until(()=>has('Подтвердить выполнение'));assert.equal(select().props.disabled,true);change(select(),'low');assert.equal(calls,1);submit(find('form'));await until(()=>has('Выполнен')&&!visible.some(n=>n.type==='select'&&n.props['aria-label']==='Приоритет заказа'));assert.equal((await real.readLocalOrder('order'))?.priority,'high');assert.equal(calls,2);}finally{for(const s of slots)s.cleanup?.();Reflect.deleteProperty(globalThis,'window');real.close();}});

test('actual location-enabled purchase receipt requires explicit destination, preserves chosen place and exact review',async()=>{
 await loadPanel();const {PurchaseDraftPanel}=await import('../apps/web/src/PurchaseDraftPanel.tsx'),real=await openLocalStore(new IDBFactory(),'purchase-location-ui',()=> '2027-01-01');await real.updateState(w=>createWorkspace(w,'biz','QA','universal'));await real.createLocalCatalogItem({businessId:'biz',id:'sku',name:'QA',kind:'product',unit:'kg',priceRule:{kind:'manual',unitPrice:null}},'sku');await real.applyLocalStock({businessId:'biz',catalogId:'sku',unit:'kg',opId:'open',expectedRevision:0,action:{type:'opening',quantityMilli:0}});await real.saveLocalLocation({businessId:'biz',expectedGeneration:0,expectedRevision:null,id:'a',name:'QA Полка',archived:false,opId:'loc'});await real.applyLocalStock({businessId:'biz',catalogId:'sku',unit:'kg',opId:'enable',expectedRevision:1,expectedGeneration:0,action:{type:'location_enable'}});const v=await real.readLocalPurchaseDraft();await real.saveLocalPurchaseDraft({generation:0,expectedRevision:null,opId:'draft',snapshot:{formatVersion:2,sequence:v.nextSequence,businessId:'biz',id:'batch',revision:0,state:'draft',includeMinimum:false,rows:v.planningSources.map(source=>({source,manualMilli:2000,quantityMilli:2000,supplier:null}))}});await real.confirmLocalPurchaseOrder({businessId:'biz',generation:0,id:'batch',expectedRevision:0,opId:'ordered'});let calls=0;store={...real,applyLocalPurchaseMovement:async command=>{calls++;await real.applyLocalPurchaseMovement(command);throw Error('QA lost acknowledgment');}};slots=[];parentBusy=false;Object.assign(globalThis,{window:{addEventListener(){},removeEventListener(){},confirm(){return true;}}});component=()=>PurchaseDraftPanel({store,businessId:'biz',parentBusy:false,isParentBusy:()=>parentBusy,onClose(){},onInteractionState:(dirty,busy)=>{interaction={dirty,busy};}});
 try{await until(()=>has('В пути: 2 кг'));change(find('input',p=>p['aria-label']==='Движение batch:sku'),'1');render();click(button('Принять на склад'));render();click(button('Подтвердить приёмку'));assert.equal(calls,0);change(find('select',p=>p['aria-label']==='Место приёмки'),'a:0');render();click(button('Подтвердить приёмку'));await until(()=>has('Проверьте сохранение'));assert.equal(calls,1);click(button('Сверить с базой'));await until(()=>has('Движение закупки уже сохранено'));assert.equal((await real.readLocalStockDirectory()).rows[0].summary!.locations!.rows[0].placeId,'a');assert.equal((await real.readLocalPurchaseDraft()).ordered[0].balances[0].remainingMilli,1000);assert.equal(calls,1);
 }finally{for(const slot of slots)slot.cleanup?.();Reflect.deleteProperty(globalThis,'window');real.close();}
});

test('actual stock location UI creates named place, enables and transfers existing balances, requires explicit per-place count',async()=>{
 await loadPanel();const real=await openLocalStore(new IDBFactory(),'stock-location-ui',()=> '2027-01-01');await real.updateState(w=>createWorkspace(w,'biz','QA','universal'));await real.createLocalCatalogItem({businessId:'biz',id:'sku',name:'QA',kind:'product',unit:'piece',priceRule:{kind:'manual',unitPrice:null}},'sku');await real.applyLocalStock({businessId:'biz',catalogId:'sku',unit:'piece',opId:'open',expectedRevision:0,action:{type:'opening',quantityMilli:5000}});store=real;slots=[];parentBusy=false;Object.assign(globalThis,{window:{addEventListener(){},removeEventListener(){},confirm(){return true;}}});component=()=>Panel({store,businessId:'biz',businessName:'QA',demo:false,parentBusy:false,isParentBusy:()=>parentBusy,onInteractionState:(dirty,busy)=>{interaction={dirty,busy};}});
 try{await until(()=>has('QA'));click(button('Добавить место хранения'));render();change(find('input',p=>p['aria-label']==='Название места'),'Полка А');render();submit(find('form'));await until(()=>has('Место хранения сохранено')&&has('Полка А'));const place=(await real.readLocalLocations()).locations[0],key=place.id+':0';click(button('Открыть товар'));render();click(button('Включить учёт мест хранения'));render();submit(find('form'));await until(()=>has('Движение сохранено')&&has('Переместить товар'));click(button('Переместить товар'));render();change(find('select',p=>p['aria-label']==='Место движения'),'unallocated:0');render();change(find('select',p=>p['aria-label']==='Место назначения'),key);render();change(find('input',p=>p.inputMode==='decimal'),'2');render();submit(find('form'));await until(()=>has('Полка А')&&has('Движение сохранено'));let row=(await real.readLocalStockDirectory()).rows[0];assert.equal(row.summary!.physicalMilli,5000);assert.equal(row.summary!.locations!.rows.find(r=>r.placeId===place.id)!.quantityMilli,2000);
 click(button('Инвентаризация / пересчёт остатка'));render();change(find('select',p=>p['aria-label']==='Место движения'),key);render();change(find('input',p=>p.inputMode==='decimal'),'1');render();submit(find('form'));await until(()=>has('Движение сохранено')&&has('Переместить товар'));row=(await real.readLocalStockDirectory()).rows[0];assert.equal(row.summary!.physicalMilli,4000);assert.equal(row.summary!.locations!.rows.find(r=>r.placeId===place.id)!.quantityMilli,1000);assert.equal(row.summary!.locations!.rows.find(r=>r.placeId==='unallocated')!.quantityMilli,3000);
 click(button('Включить учёт сроков годности'));render();change(find('input',p=>p['aria-label']==='Срок партии 1'),'2027-01-03');render();change(find('input',p=>p['aria-label']==='Срок партии 2'),'2027-01-04');render();submit(find('form'));await until(()=>has('Движение сохранено')&&has('Сроки на 2027-01-01'));row=(await real.readLocalStockDirectory()).rows[0];assert.equal(row.summary!.locations!.rows.find(r=>r.placeId===place.id)!.quantityMilli,1000);assert.equal(row.summary!.expiry!.eligibleMilli,4000);
 click(button('Приход товара'));render();change(find('select',p=>p['aria-label']==='Место движения'),key);render();change(find('input',p=>p['aria-label']==='Количество партии 1'),'1');render();change(find('input',p=>p['aria-label']==='Срок партии 1'),'2027-01-05');render();submit(find('form'));await until(()=>has('Движение сохранено')&&has('Переместить товар'));row=(await real.readLocalStockDirectory()).rows[0];assert.equal(row.summary!.physicalMilli,5000);assert.equal(row.summary!.locations!.rows.filter(r=>r.placeId===place.id).reduce((n,r)=>n+r.quantityMilli,0),2000);
 click(button('Инвентаризация / пересчёт остатка'));render();change(find('select',p=>p['aria-label']==='Место движения'),key);render();change(find('input',p=>p['aria-label']==='Количество партии 1'),'0');render();change(find('input',p=>p['aria-label']==='Количество партии 2'),'0');render();submit(find('form'));await until(()=>has('Движение сохранено')&&has('Переместить товар'));row=(await real.readLocalStockDirectory()).rows[0];assert.equal(row.summary!.physicalMilli,3000);assert.equal(row.summary!.locations!.rows.length,1);assert.equal(row.summary!.expiry!.eligibleMilli,3000);
 click(button('К списку'));render();click(button('Изменить место'));render();change(find('input',p=>p['aria-label']==='Название места'),'Полка Б');render();submit(find('form'));await until(()=>has('Место хранения сохранено')&&has('Полка Б'));click(button('Изменить место'));render();const checkbox=find('input',p=>p.type==='checkbox');(checkbox.props.onChange as (e:unknown)=>void)({target:{checked:true}});render();submit(find('form'));await until(()=>has('Место хранения сохранено')&&has('Архив'));assert.equal((await real.readLocalLocations()).locations[0].archived,true);
 }finally{for(const slot of slots)slot.cleanup?.();Reflect.deleteProperty(globalThis,'window');real.close();}
});

test('actual order location source confirmation permits compatible alternate and physical return destination; quick sale explicitly confirms allocation',async()=>{
 const OrdersPanel=await loadOrdersPanel(),real=await openLocalStore(new IDBFactory(),'orders-location-ui',()=> '2027-01-01');await real.updateState(w=>createWorkspace(w,'biz','QA','universal'));const item=await real.createLocalCatalogItem({businessId:'biz',id:'sku',name:'QA товар',kind:'product',unit:'piece',priceRule:{kind:'manual',unitPrice:900}},'sku');const stockScope={businessId:'biz',catalogId:'sku',unit:'piece' as const};await real.applyLocalStock({...stockScope,opId:'open',expectedRevision:0,action:{type:'opening',quantityMilli:5000}});await real.saveLocalLocation({businessId:'biz',expectedGeneration:0,expectedRevision:null,id:'a',name:'Полка А',archived:false,opId:'place'});await real.applyLocalStock({...stockScope,opId:'enable',expectedRevision:1,expectedGeneration:0,action:{type:'location_enable'}});await real.applyLocalStock({...stockScope,opId:'transfer',expectedRevision:2,expectedGeneration:0,action:{type:'location_transfer',from:{id:'unallocated',revision:0},to:{id:'a',revision:0},portions:[{lotId:null,quantityMilli:2000}]}});
 await real.createLocalOrder({businessId:'biz',id:'order',title:'QA заказ',lines:[{id:'line',label:item.name,unit:'piece',quantityMilli:2000,unitPrice:900,unitCost:null,catalogSnapshot:snapshotCatalogItem(item,'biz')}]},'draft');await real.applyLocalOrder({businessId:'biz',orderId:'order',expectedRevision:0,opId:'confirm',action:{type:'confirm'}});
 let issueCalls=0,quickCalls=0;store={...real,applyLocalOrder:async cmd=>{issueCalls++;return real.applyLocalOrder(cmd);},completeLocalQuickSale:async(...a)=>{quickCalls++;return real.completeLocalQuickSale(...a);}};component=()=>OrdersPanel({store,businessId:'biz',businessName:'QA',demo:false,demoEntries:[],parentBusy:false,isParentBusy:()=>parentBusy,onChanged(){},onWorkspaceChanged(){},onInteractionState:(dirty,busy)=>{interaction={dirty,busy};}});Object.assign(globalThis,{window:{addEventListener(){},removeEventListener(){},confirm(){return true;}}});slots=[];parentBusy=false;
 try{await until(()=>has('QA заказ'));click(button('Подробнее'));await until(()=>has('В резерве: 2 шт.'));click(button('Отметить выполнение'));render();change(find('input',p=>p.inputMode==='decimal'),'1');render();submit(find('form'));await until(()=>has('Подтвердите фактические места выдачи'));assert.equal(issueCalls,0);const retired=button('Подтвердить места выдачи');click(button('Отмена выбора мест'));render();click(retired);assert.equal(issueCalls,0);submit(find('form'));await until(()=>has('Подтвердите фактические места выдачи'));const choice=find('select',p=>p['aria-label']==='Место выдачи 1:1:1');assert.equal(choice.props.value,'a:0');change(choice,'unallocated:0');render();click(button('Подтвердить места выдачи'));await until(()=>has('Физический возврат')&&has('Выполнено 1'));assert.equal(issueCalls,1);let row=(await real.readLocalStockDirectory()).rows[0];assert.equal(row.summary!.locations!.rows.find(r=>r.placeId==='unallocated')!.quantityMilli,2000);
 click(button('Физический возврат'));render();submit(find('form'));assert.equal((await real.readLocalStock('sku'))!.events.length,5);change(find('select',p=>p['aria-label']==='Место возврата'),'a:0');render();submit(find('form'));await until(()=>has('Физический возврат сохранён')&&has('Физически возвращено: 1 шт.'));row=(await real.readLocalStockDirectory()).rows[0];assert.equal(row.summary!.locations!.rows.find(r=>r.placeId==='a')!.quantityMilli,3000);assert.equal(row.summary!.physicalMilli,5000);
 click(button('К списку'));await until(()=>has('Быстрая продажа'));click(button('Быстрая продажа'));await until(()=>visible.some(n=>n.type==='select'&&n.props['aria-label']==='Выбрать из каталога: позиция 1'&&!n.props.disabled));change(find('select',p=>p['aria-label']==='Выбрать из каталога: позиция 1'),'sku');render();click(button('+ Добавить позицию'));render();change(find('select',p=>p['aria-label']==='Выбрать из каталога: позиция 2'),'sku');render();change(find('select',p=>p['aria-label']==='Полученная оплата'),'none');render();submit(find('form'));await until(()=>has('Подтвердите фактические места выдачи'));assert.equal(quickCalls,0);click(button('Подтвердить места выдачи'));await until(()=>has('Продажа сохранена'));assert.equal(quickCalls,1);row=(await real.readLocalStockDirectory()).rows[0];assert.equal(row.summary!.physicalMilli,3000);
 }finally{for(const slot of slots)slot.cleanup?.();Reflect.deleteProperty(globalThis,'window');real.close();}
});

test('actual material UI confirms proposed warehouse source only after seller choice',async()=>{
 const qa=await materialGuardFixture('material-location-ui');try{const real=qa.real;await real.applyLocalStock({businessId:'biz',catalogId:'flour',unit:'kg',expectedRevision:1,opId:'location-enable',expectedGeneration:0,action:{type:'location_enable'}});click(button('К списку'));await until(()=>has('QA заказ материалов'));click(button('Подробнее'));await until(()=>has('Потребность материалов'));click(button('Подтвердить заказ'));render();submit(find('form'));await until(()=>has('Резерв материалов')&&has('Отметить изготовление'));const make=visible.find(n=>n.type==='button'&&text(n.props.children)==='Отметить изготовление')!;click(make);render();change(find('input',p=>p.name==='quantity'),'1');render();change(find('input',p=>p.name==='actual-flour'),'0,32');render();submit(find('form'));await until(()=>has('Подтвердите фактические места выдачи'));assert.equal(qa.calls(),1);assert.equal((await real.readLocalStock('flour'))!.events.length,3);click(button('Подтвердить места выдачи'));await until(()=>has('Изготовлено 1')&&has('Фактический расход: 0,32 кг'));assert.equal(qa.calls(),2);assert.equal((await real.readLocalStockDirectory()).rows.find(r=>r.item.id==='flour')!.summary!.physicalMilli,1680);
 }finally{qa.close();}
});


test('actual seller discount editor, explicit stale ordinary preview and discounted two-location quick sale',async()=>{
 const OrdersPanel=await loadOrdersPanel(),{localStockCivilDay}=await import('../apps/web/src/local-backup.ts'),day=localStockCivilDay(),real=await openLocalStore(new IDBFactory(),'discount-actual-ui',()=>day);await real.updateState(w=>createWorkspace(w,'biz','QA','universal'));const item=await real.createLocalCatalogItem({businessId:'biz',id:'sku',name:'QA товар',kind:'product',unit:'piece',unitCost:300,priceRule:{kind:'manual',unitPrice:900}},'sku');const stockScope={businessId:'biz',catalogId:'sku',unit:'piece' as const};await real.applyLocalStock({...stockScope,opId:'open',expectedRevision:0,action:{type:'opening',quantityMilli:5000}});await real.saveLocalLocation({businessId:'biz',expectedGeneration:0,expectedRevision:null,id:'a',name:'Полка А',archived:false,opId:'place'});await real.applyLocalStock({...stockScope,opId:'enable',expectedRevision:1,expectedGeneration:0,action:{type:'location_enable'}});await real.applyLocalStock({...stockScope,opId:'transfer',expectedRevision:2,expectedGeneration:0,action:{type:'location_transfer',from:{id:'unallocated',revision:0},to:{id:'a',revision:0},portions:[{lotId:null,quantityMilli:2000}]}});await real.createLocalOrder({businessId:'biz',id:'order',title:'QA заказ скидка',lines:[{id:'line',label:'QA',unit:'piece',quantityMilli:1000,unitPrice:1000,unitCost:300}]},'draft');const {snapshotClient}=await import('../packages/domain/src/clients.ts'),client=await real.createLocalClient({businessId:'biz',id:'client',name:'QA Клиент',prepaymentRule:{kind:'percent',basisPoints:5000}},'client');await real.createLocalOrder({businessId:'biz',id:'prepay',title:'QA заказ предоплата',clientId:client.id,clientSnapshot:snapshotClient(client,'biz'),lines:[{id:'line',label:'QA',unit:'piece',quantityMilli:1000,unitPrice:1000,unitCost:300}]},'draft-prepay');
 store=real;slots=[];parentBusy=false;Object.assign(globalThis,{window:{addEventListener(){},removeEventListener(){},confirm(){return true;}}});let childSlots:Slot[]=[],childKey:unknown=null;const root=()=>OrdersPanel({store,businessId:'biz',businessName:'QA',demo:false,demoEntries:[],parentBusy:false,isParentBusy:()=>parentBusy,onChanged(){},onWorkspaceChanged(){},onInteractionState:(dirty,busy)=>{interaction={dirty,busy};}});
 // Render actual nested discount component in its own hook host; existing
 // older tests intentionally do not mount unrelated nested document panels.
 component=()=>{const v=root(),child=nodes(v).find(n=>typeof n.type==='function'&&['DiscountSelector','DiscountRuleManager'].includes((n.type as Function).name));const key=child?(child as any).key??child.type:null;if(childKey!==key){for(const slot of childSlots)slot.cleanup?.();childSlots=[];childKey=key;}if(!child)return v;const rootSlots=slots,rootIndex=index;slots=childSlots;index=0;const actual=(child.type as (p:unknown)=>unknown)(child.props);slots=rootSlots;index=rootIndex;return [v,actual];};
 try{await until(()=>has('QA заказ скидка'));click(button('Правила скидок'));await until(()=>has('+ Новое правило скидки'));click(button('+ Новое правило скидки'));render();change(find('input',p=>p['aria-label']==='Название скидки'),'QA десять');render();change(find('input',p=>p['aria-label']==='Значение скидки'),'10');render();submit(find('form'));await until(()=>has('QA десять')&&has('Версия 0'));const rule=(await real.readLocalDiscountRules()).rules[0];assert.equal(rule.amount.kind==='percent'&&rule.amount.basisPoints,1000);click(button('Назад'));await until(()=>has('QA заказ скидка'));click(find('button',p=>p['aria-label']==='Открыть заказ: QA заказ скидка'));await until(()=>has('Подтвердить заказ')&&button('Подтвердить заказ').props.disabled===false);click(button('Выбрать скидки'));await until(()=>has('QA десять'));const selectRule=()=>{const input=find('input',p=>p.type==='checkbox');(input.props.onChange as (e:unknown)=>void)({target:{checked:true}});render();};selectRule();assert.equal(button('Подтвердить заказ').props.disabled,true);click(button('Рассчитать скидки'));await until(()=>has('После скидок: 9,00 ₽'));const retiredConfirm=button('Подтвердить заказ'),unchanged=await real.exportBackup(10);click(button('Без скидки'));render();click(retiredConfirm);await tick();assert.deepEqual(await real.exportBackup(10),unchanged);click(button('Выбрать скидки'));await until(()=>has('QA десять')&&visible.some(n=>n.type==='input'&&n.props.type==='checkbox'&&!n.props.disabled));selectRule();click(button('Рассчитать скидки'));await until(()=>has('После скидок: 9,00 ₽'));await real.saveLocalDiscountRule({expectedGeneration:0,expectedRevision:0,opId:'peer',rule:{...rule,revision:1,amount:{kind:'percent',basisPoints:2000}}});const before=await real.exportBackup(10);click(button('Подтвердить заказ'));await until(()=>has('Проверьте сохранение'));assert.deepEqual(await real.exportBackup(10),before);click(button('Сверить с базой'));await until(()=>has('Операция не записана'));click(button('Обновить правила'));await until(()=>has('20 %'));selectRule();click(button('Рассчитать скидки'));await until(()=>has('После скидок: 8,00 ₽'));click(button('Подтвердить заказ'));await until(()=>has('Изменение сохранено'));assert.equal((await real.readLocalOrder('order'))!.discount!.quote.netKopecks,800);
 click(button('К списку'));await until(()=>has('QA заказ предоплата'));click(find('button',p=>p['aria-label']==='Открыть заказ: QA заказ предоплата'));await until(()=>has('Подтвердить заказ')&&button('Подтвердить заказ').props.disabled===false);click(button('Выбрать скидки'));await until(()=>has('20 %')&&visible.some(n=>n.type==='input'&&n.props.type==='checkbox'&&!n.props.disabled));selectRule();click(button('Рассчитать скидки'));await until(()=>has('После скидок: 8,00 ₽'));click(button('Подтвердить заказ'));await until(()=>has('Предоплата: 4,00 ₽'));submit(find('form'));await until(()=>has('Изменение сохранено'));assert.equal((await real.readLocalOrder('prepay'))!.prepayment!.amount,400);assert.equal((await real.readLocalOrder('prepay'))!.payments.length,0);
 click(button('К списку'));await until(()=>has('Быстрая продажа'));click(button('Быстрая продажа'));await until(()=>visible.some(n=>n.type==='select'&&n.props['aria-label']==='Выбрать из каталога: позиция 1'&&!n.props.disabled));change(find('select',p=>p['aria-label']==='Выбрать из каталога: позиция 1'),'sku');render();click(button('+ Добавить позицию'));render();change(find('select',p=>p['aria-label']==='Выбрать из каталога: позиция 2'),'sku');render();click(button('Выбрать скидки'));await until(()=>has('20 %'));selectRule();click(button('Рассчитать скидки'));await until(()=>has('После скидок: 14,40 ₽'));change(find('select',p=>p['aria-label']==='Полученная оплата'),'full');render();assert.ok(has('Получено: 14,40 ₽'));submit(find('form'));await until(()=>has('Подтвердите фактические места выдачи'));assert.equal((await real.listLocalOrders()).length,2);click(button('Подтвердить места выдачи'));await until(()=>has('Продажа сохранена'));const sales=(await real.listLocalOrders()).find(o=>o.id!=='order'&&o.id!=='prepay')!;assert.equal(sales.discount!.quote.netKopecks,1440);assert.equal(sales.payments[0].amount,1440);assert.equal((await real.readLocalStockDirectory()).rows[0].summary!.physicalMilli,3000);
 }finally{for(const slot of [...slots,...childSlots])slot.cleanup?.();Reflect.deleteProperty(globalThis,'window');real.close();}
});
