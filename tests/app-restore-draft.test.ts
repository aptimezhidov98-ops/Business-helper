import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {registerHooks} from 'node:module';
import {fileURLToPath} from 'node:url';
import {setImmediate as tick} from 'node:timers/promises';
import {transformWithOxc} from 'vite';
import {isValidElement} from 'react';
import {IDBFactory} from 'fake-indexeddb';
import {openLocalStore as openStore,DraftConflictError,type LocalStore,type SetupDraft} from '../apps/web/src/local-store.ts';
import {createWorkspace,selectPage} from '../packages/domain/src/workspace.ts';
import {localOrderDate} from '../apps/web/src/order-view.ts';
import {readCalendarReport} from '../apps/web/src/calendar-view.ts';

// Exercise App's actual TSX handlers and refs with a tiny hook host. There is
// deliberately no browser/DOM claim here; storage operations use fake IndexedDB.
const appURL=new URL('../apps/web/src/App.tsx',import.meta.url);
const {code}=await transformWithOxc(await readFile(appURL,'utf8'),fileURLToPath(appURL),{jsx:{runtime:'automatic'}});
let App:typeof import('../apps/web/src/App.tsx').App|undefined;
async function loadApp(){
 if(App)return;
 const modules=registerHooks({
 resolve(specifier,context,next){
  if(context.parentURL===appURL.href&&['react','./local-store.ts','./OrdersPanel.tsx','./DirectoryPanel.tsx','./StockPanel.tsx','./FinancePanel.tsx','./CalendarPanel.tsx','./CalculatorPanel.tsx','./EstimatePanel.tsx','./DocumentTemplateSettings.tsx','./AlertsPanel.tsx'].includes(specifier))return {url:import.meta.url,shortCircuit:true};
  return next(specifier,context);
 },
 load(url,context,next){return url===appURL.href?{format:'module',source:code,shortCircuit:true}:next(url,context);},
});
try{({App}=await import('../apps/web/src/App.tsx'));}finally{modules.deregister();}
}
export {DraftConflictError};
export const ORDER_CHANNEL='qa-orders';
export const OrdersPanel=()=>null,DirectoryPanel=()=>null,StockPanel=()=>null,FinancePanel=()=>null,CalendarPanel=()=>null,CalculatorPanel=()=>null,EstimatePanel=()=>null,DocumentTemplateSettings=()=>null,AlertsPanel=()=>null; // Welcome screen never mounts these.
let store:LocalStore;
export const openLocalStore=async()=>store;
type Slot={value?:unknown;deps?:readonly unknown[];cleanup?:()=>void};
let slots:Slot[]=[],index=0,effects:(()=>void)[]=[];
function slot():Slot{return slots[index++]??(slots[index-1]={});}
export function useState<T>(initial:T){const current=slot();if(!Object.hasOwn(current,'value'))current.value=initial;return [current.value,(next:T|((previous:T)=>T))=>{current.value=typeof next==='function'?(next as (previous:T)=>T)(current.value as T):next;}];}
export function useRef<T>(initial:T){const current=slot();return current.value??(current.value={current:initial});}
export function useEffect(effect:()=>void|(()=>void),deps:readonly unknown[]){const current=slot();if(!current.deps||deps.some((value,i)=>!Object.is(value,current.deps![i]))||deps.length!==current.deps.length){current.deps=deps;effects.push(()=>{current.cleanup?.();const cleanup=effect();current.cleanup=typeof cleanup==='function'?cleanup:undefined;});}}
type Node={type:unknown;props:Record<string,unknown>};
function nodes(value:unknown):Node[]{
 if(Array.isArray(value))return value.flatMap(nodes);
 if(!isValidElement<Record<string,unknown>>(value))return [];
 return [value,...nodes(value.props.children)];
}
function text(value:unknown):string{return typeof value==='string'?value:Array.isArray(value)?value.map(text).join(''):isValidElement<Record<string,unknown>>(value)?text(value.props.children):'';}
let visible:Node[]=[];
function render(){index=0;effects=[];visible=nodes(App!());for(const effect of effects)effect();}
function find(type:string,predicate:(props:Record<string,unknown>)=>boolean=()=>true):Node{const found=visible.find(node=>node.type===type&&predicate(node.props));assert.ok(found,`missing ${type}`);return found;}
function button(label:string):Node{return find('button',props=>text(props.children)===label);}
function click(node:Node){(node.props.onClick as ()=>void)();}
function change(node:Node,value:unknown){(node.props.onChange as (event:{target:unknown})=>void)({target:value});}
function has(label:string){return visible.some(node=>text(node.props.children)===label);}
async function until(check:()=>boolean){const deadline=Date.now()+2000;do{render();if(check())return;await tick();}while(Date.now()<deadline);assert.fail('App predicate not reached');}
async function fixture(save:(real:LocalStore,patch:Partial<SetupDraft>)=>Promise<void>){
 await loadApp();
 const archiveStore=await openStore(new IDBFactory(),'app-archive');
 await archiveStore.saveSetupDraft({name:'QA Restored',profile:'services'});
 const archive=await archiveStore.exportBackup(3);archiveStore.close();
 const factory=new IDBFactory(),real=await openStore(factory,'app-target');
 await real.saveSetupDraft({name:'QA previous',profile:'universal'});
 store={...real,saveSetupDraft:patch=>save(real,patch)};
 slots=[];Object.assign(globalThis,{window:{addEventListener(){},removeEventListener(){}},document:{documentElement:{dataset:{}}}});
 await until(()=>visible.some(node=>node.type==='input'&&node.props.value==='QA previous'));
 async function restore(beforeConfirm?:()=>void){
  change(find('input',props=>props.type==='file'),{files:[new File([JSON.stringify(archive)],'archive.json')]});
  beforeConfirm?.();
  await until(()=>has('Проверить полную копию')&&button('Подтвердить восстановление').props.disabled===false);
  click(button('Подтвердить восстановление'));
  await until(()=>visible.some(node=>node.type==='input'&&node.props.value==='QA Restored')&&has('Черновик восстановлен'));
 }
 async function verifyReopen(){const fresh=await openStore(factory,'app-target');try{assert.deepEqual(await fresh.readSetupDraft(),{name:'QA Restored',profile:'repair'});}finally{fresh.close();}}
 return {restore,verifyReopen,close(){for(const item of slots)item.cleanup?.();Reflect.deleteProperty(globalThis,'window');Reflect.deleteProperty(globalThis,'document');real.close();}};
}

test('App explicit restore discards failed pending name',async()=>{
 let fail=true,attempts=0;
 const f=await fixture((real,patch)=>{attempts++;return fail?Promise.reject(new Error('QA draft save failed')):real.saveSetupDraft(patch);});
 try{
  change(find('input',props=>props.value==='QA previous'),{value:'QA Old unsaved'});
  await until(()=>has('Черновик не сохранён'));
  await f.restore();
  fail=false;
  change(find('select',props=>props.value==='services'),{value:'repair'});
  await until(()=>has('Черновик сохранён на устройстве'));
  await f.verifyReopen();
  assert.equal(attempts,2,'only initial failed edit and explicit post-restore profile edit');
 }finally{f.close();}
});

test('App ignores late failed-save completion from before acknowledged full restore',async()=>{
 let release:(reason:Error)=>void=()=>assert.fail('draft save not pending');
 const pending=new Promise<void>((_resolve,reject)=>{release=reject;});let first=true;
 const f=await fixture((real,patch)=>{if(first){first=false;return pending;}return real.saveSetupDraft(patch);});
 try{
  change(find('input',props=>props.value==='QA previous'),{value:'QA Old unsaved'});
  await f.restore();
  release(new Error('QA delayed failure'));await tick();render();
  assert.ok(has('Черновик восстановлен'),'previous completion must not replace restored status');
  assert.equal(has('Черновик не сохранён'),false);
  change(find('select',props=>props.value==='services'),{value:'repair'});
  await until(()=>has('Черновик сохранён на устройстве'));await f.verifyReopen();
 }finally{f.close();}
});


test('App blocks previously rendered draft retry synchronously while full backup is being checked',async()=>{
 let attempts=0;
 const f=await fixture(()=>{attempts++;return Promise.reject(new Error('QA draft save failed'));});
 try{
  change(find('input',props=>props.value==='QA previous'),{value:'QA Old unsaved'});
  await until(()=>has('Черновик не сохранён'));
  const retry=button('Повторить сохранение черновика');
  await f.restore(()=>{click(retry);assert.equal(attempts,1,'busy backup must not start another save');});
 }finally{f.close();}
});


test('App home preserves deadline widgets and Calendar navigation when individually valid order amounts overflow aggregate finance',async()=>{
 await loadApp();const real=await openStore(new IDBFactory(),'app-dashboard-overflow'),today=localOrderDate();await real.updateState(w=>createWorkspace(w,'biz','QA','universal'));
 for(const id of ['one','two']){const o=await real.createLocalOrder({businessId:'biz',id,title:`QA ${id}`,dueDate:today,lines:[{id:'line',label:'QA',unit:'piece',quantityMilli:1000,unitPrice:Number.MAX_SAFE_INTEGER,unitCost:null}]},`draft-${id}`);await real.applyLocalOrder({businessId:'biz',orderId:id,expectedRevision:o.revision,opId:`confirm-${id}`,action:{type:'confirm'}});}
 const baseline=await real.exportBackup(3);let writes=0;store={...real,updateState:async change=>{writes++;return real.updateState(change);}};
 slots=[];Object.assign(globalThis,{window:{addEventListener(){},removeEventListener(){}},document:{documentElement:{dataset:{}}}});
 const widget=(id:string)=>visible.find(node=>node.props['data-widget']===id);
 try{
  await until(()=>text(widget('orders')?.props.children).includes('2активных заказов')&&text(widget('calendar')?.props.children).includes('2сроков сегодня'));
  const finance=text(widget('finance')?.props.children);assert.match(finance,/Неизвестно/);assert.match(finance,/не подтверждён/i);assert.match(finance,/предел/i);assert.equal(writes,0);assert.deepEqual(await real.exportBackup(3),baseline);
  click(find('button',props=>text(props.children).endsWith('Календарь')));await until(()=>visible.some(node=>node.type===CalendarPanel));
  const route=visible.find(node=>node.type===CalendarPanel)!;assert.equal(route.props.businessId,'biz');assert.equal(route.props.store,store);const navigated=await real.exportBackup(3);assert.equal(writes,1,'only the existing explicit page selection is persisted');assert.equal(navigated.state.workspace?.page,'calendar');assert.deepEqual(navigated.orders,baseline.orders);assert.deepEqual(navigated.orderOperations,baseline.orderOperations);assert.deepEqual(navigated.stockLedgers,baseline.stockLedgers);
  const report=await readCalendarReport(route.props.store as LocalStore,'biz',today);assert.deepEqual(report.dueToday.map(row=>row.id),['one','two']);assert.equal(report.overdue.length,0);assert.deepEqual(await real.exportBackup(3),navigated);assert.equal(writes,1);
 }finally{for(const item of slots)item.cleanup?.();Reflect.deleteProperty(globalThis,'window');Reflect.deleteProperty(globalThis,'document');real.close();}
});


test('App calculator route shares synchronous busy and dirty navigation protection',async()=>{
 await loadApp();const real=await openStore(new IDBFactory(),'app-calculator-navigation');await real.updateState(s=>selectPage(createWorkspace(s,'biz','QA','universal'),'calculator'));let writes=0,confirmations=0,allow=false;store={...real,updateState:async change=>{writes++;return real.updateState(change);}};slots=[];Object.assign(globalThis,{window:{addEventListener(){},removeEventListener(){},confirm(){confirmations++;return allow;}},document:{documentElement:{dataset:{}}}});
 try{
  await until(()=>visible.some(node=>node.type===CalculatorPanel));const route=visible.find(node=>node.type===CalculatorPanel)!;assert.equal(route.props.store,store);const interaction=route.props.onInteractionState as (dirty:boolean,busy:boolean)=>void;const calendar=find('button',props=>text(props.children).endsWith('Календарь'));
  interaction(true,true);click(calendar);await tick();render();assert.equal(writes,0);assert.equal(confirmations,0);assert.ok(has('Сначала завершите или проверьте сохранение расчёта.'));interaction(true,false);click(calendar);await tick();render();assert.equal(writes,0);assert.equal(confirmations,1);
  allow=true;click(calendar);await until(()=>visible.some(node=>node.type===CalendarPanel));assert.equal(writes,1);assert.equal((await real.readState()).state.workspace?.page,'calendar');assert.equal((await real.exportBackup(3)).orders.length,0);
 }finally{for(const item of slots)item.cleanup?.();Reflect.deleteProperty(globalThis,'window');Reflect.deleteProperty(globalThis,'document');real.close();}
});


test('App repair Documents route uses actual local estimate props and shares synchronous dirty/busy navigation guard',async()=>{
 await loadApp();const real=await openStore(new IDBFactory(),'app-estimate-navigation');await real.updateState(s=>selectPage(createWorkspace(s,'biz','QA','repair'),'documents'));let writes=0,confirmations=0,allow=false;store={...real,updateState:async change=>{writes++;return real.updateState(change);}};slots=[];Object.assign(globalThis,{window:{addEventListener(){},removeEventListener(){},confirm(){confirmations++;return allow;}},document:{documentElement:{dataset:{}}}});
 try{
  await until(()=>visible.some(node=>node.type===EstimatePanel));const route=visible.find(node=>node.type===EstimatePanel)!;assert.equal(route.props.store,store);assert.equal(route.props.businessId,'biz');const interaction=route.props.onInteractionState as (dirty:boolean,busy:boolean)=>void;const orders=find('button',props=>text(props.children).endsWith('Заказы'));
  interaction(true,true);click(orders);await tick();render();assert.equal(writes,0);assert.equal(confirmations,0);assert.ok(has('Сначала завершите или проверьте сохранение сметы.'));
  interaction(true,false);click(orders);await tick();render();assert.equal(writes,0);assert.equal(confirmations,1);
  allow=true;click(orders);await until(()=>visible.some(node=>node.type===OrdersPanel));assert.equal(writes,1);assert.equal((await real.readState()).state.workspace?.page,'orders');assert.equal((await real.exportBackup(3)).orders.length,0);
 }finally{for(const item of slots)item.cleanup?.();Reflect.deleteProperty(globalThis,'window');Reflect.deleteProperty(globalThis,'document');real.close();}
});

test('actual App settings route delegates explicit template save to the exact local store and updates active workspace',async()=>{
 await loadApp();const {defaultDocumentTemplate,documentTemplateDraft,documentTemplate}=await import('../packages/domain/src/document-template.ts');const real=await openStore(new IDBFactory(),'app-template');await real.updateState(s=>selectPage(createWorkspace(s,'biz','QA','retail'),'settings'));store=real;
 slots=[];Object.assign(globalThis,{window:{addEventListener(){},removeEventListener(){}},document:{documentElement:{dataset:{}}}});
 try{
  await until(()=>visible.some(n=>n.type===DocumentTemplateSettings));const props=visible.find(n=>n.type===DocumentTemplateSettings)!.props;
  const base=defaultDocumentTemplate('biz'),draft={...documentTemplateDraft(base),requisites:'QA реквизиты'};
  const onSave=props.onSave as (a:typeof base,b:typeof draft)=>Promise<boolean>;assert.equal(await onSave(base,draft),true);
  await until(()=>visible.some(n=>n.type===DocumentTemplateSettings&&(n.props.workspace as import('../packages/domain/src/workspace.ts').Workspace).documentTemplates?.versions.length===1));assert.equal(documentTemplate((await real.readState()).state.workspace!).requisites,'QA реквизиты');
 }finally{for(const item of slots)item.cleanup?.();Reflect.deleteProperty(globalThis,'window');Reflect.deleteProperty(globalThis,'document');real.close();}
});

test('App finance route cannot lose an unresolved cash operation through active-tab or global navigation',async()=>{
 await loadApp();const real=await openStore(new IDBFactory(),'app-cash-navigation');await real.updateState(s=>selectPage(createWorkspace(s,'biz','QA','universal'),'finance'));let writes=0,confirmations=0,allow=false;store={...real,updateState:async change=>{writes++;return real.updateState(change);}};slots=[];Object.assign(globalThis,{window:{addEventListener(){},removeEventListener(){},confirm(){confirmations++;return allow;}},document:{documentElement:{dataset:{}}}});
 try{
  await until(()=>visible.some(node=>node.type===FinancePanel));const route=visible.find(node=>node.type===FinancePanel)!;assert.equal(route.props.store,store);const interaction=route.props.onInteractionState as (dirty:boolean,busy:boolean)=>void;const finance=find('button',props=>text(props.children).endsWith('Финансы')),calendar=find('button',props=>text(props.children).endsWith('Календарь'));
  interaction(true,true);click(finance);await tick();render();const activeWrites=writes;click(calendar);await tick();render();assert.equal(activeWrites,0,'clicking the active finance tab must not perform a workspace write or busy pulse');assert.equal(writes,0,'unresolved cash save must block navigation');assert.equal(confirmations,0);assert.ok(has('Сначала завершите или проверьте сохранение финансового движения.'));assert.equal((await real.readState()).state.workspace?.page,'finance');
  interaction(true,false);click(calendar);await tick();render();assert.equal(writes,0);assert.equal(confirmations,1,'dirty, not saving, allows only explicit discard');
  allow=true;click(calendar);await until(()=>visible.some(node=>node.type===CalendarPanel));assert.equal(writes,1);assert.equal((await real.readState()).state.workspace?.page,'calendar');assert.equal((await real.readLocalCashJournal()).revision,0);
 }finally{for(const item of slots)item.cleanup?.();Reflect.deleteProperty(globalThis,'window');Reflect.deleteProperty(globalThis,'document');real.close();}
});
