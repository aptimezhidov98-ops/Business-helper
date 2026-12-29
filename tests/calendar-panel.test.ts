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
import {ORDER_CHANNEL,localOrderDate} from '../apps/web/src/order-view.ts';
import {shiftCalendarDay} from '../apps/web/src/calendar-view.ts';

// Real TSX handlers, lightweight hook host; fake-IDB, not native browser.
async function loadPanel(){const url=new URL('../apps/web/src/CalendarPanel.tsx',import.meta.url),{code}=await transformWithOxc(await readFile(url,'utf8'),fileURLToPath(url),{jsx:{runtime:'automatic'}});
 const hooks=registerHooks({resolve(specifier,context,next){return context.parentURL===url.href&&specifier==='react'?{url:import.meta.url,shortCircuit:true}:next(specifier,context);},load(u,context,next){return u===url.href?{format:'module',source:code,shortCircuit:true}:next(u,context);}});try{return (await import('../apps/web/src/CalendarPanel.tsx')).CalendarPanel;}finally{hooks.deregister();}}
type Slot={value?:unknown;deps?:readonly unknown[];cleanup?:()=>void};let slots:Slot[]=[],index=0,effects:(()=>void)[]=[];
function slot():Slot{return slots[index++]??(slots[index-1]={});}
export function useState<T>(initial:T){const current=slot();if(!Object.hasOwn(current,'value'))current.value=initial;return [current.value,(next:T|((previous:T)=>T))=>{current.value=typeof next==='function'?(next as (previous:T)=>T)(current.value as T):next;}];}
export function useRef<T>(initial:T){const current=slot();return current.value??(current.value={current:initial});}
export function useEffect(effect:()=>void|(()=>void),deps:readonly unknown[]){const current=slot();if(!current.deps||deps.some((value,i)=>!Object.is(value,current.deps![i]))||deps.length!==current.deps.length){current.deps=deps;effects.push(()=>{current.cleanup?.();const cleanup=effect();current.cleanup=typeof cleanup==='function'?cleanup:undefined;});}}
export const useLayoutEffect=useEffect;
type Node={type:unknown;props:Record<string,unknown>};
function nodes(value:unknown):Node[]{if(Array.isArray(value))return value.flatMap(nodes);if(!isValidElement<Record<string,unknown>>(value))return [];return [value,...nodes(value.props.children)];}
function text(value:unknown):string{return typeof value==='string'?value:typeof value==='number'?String(value):Array.isArray(value)?value.map(text).join(''):isValidElement<Record<string,unknown>>(value)?text(value.props.children):'';}
let visible:Node[]=[],component:()=>unknown;
function render(){index=0;effects=[];visible=nodes(component());for(const effect of effects)effect();}
function button(label:string){return visible.find(node=>node.type==='button'&&text(node.props.children).includes(label));}
function click(label:string){const node=button(label);assert.ok(node,`missing ${label}`);assert.notEqual(node.props.disabled,true);(node.props.onClick as ()=>void)();}
function has(label:string){return visible.some(node=>text(node.props.children).includes(label));}
async function until(check:()=>boolean){const deadline=Date.now()+2000;do{render();if(check())return;await tick();}while(Date.now()<deadline);assert.fail('CalendarPanel predicate not reached');}
async function fixture(){const Panel=await loadPanel(),factory=new IDBFactory(),real=await openLocalStore(factory,'calendar-panel'),peer=await openLocalStore(factory,'calendar-panel');await real.updateState(s=>createWorkspace(s,'biz','QA','universal'));
 const today=localOrderDate(),past=shiftCalendarDay(today,-1)!,future=shiftCalendarDay(today,1)!;
 async function make(id:string,title:string,dueDate:string|null,mode:'draft'|'active'|'closed'){
  let o=await real.createLocalOrder({businessId:'biz',id,title,dueDate,lines:[{id:'one',label:'QA',unit:'piece',quantityMilli:1000,unitPrice:null,unitCost:null}]},`create-${id}`);
  if(mode!=='draft')o=await real.applyLocalOrder({businessId:'biz',orderId:id,expectedRevision:o.revision,opId:`confirm-${id}`,action:{type:'confirm'}});
  if(mode==='closed')await real.applyLocalOrder({businessId:'biz',orderId:id,expectedRevision:o.revision,opId:`issue-${id}`,action:{type:'fulfill_line',lineId:'one',quantityMilli:1000}});
 }
 await make('today','QA Сегодня',today,'active');await make('past','QA Просроченный',past,'active');await make('done','QA Завершённый',past,'closed');await make('draft','QA Черновик',today,'draft');await make('undated','QA Без даты',null,'active');
 let reads=0,store:LocalStore={...real,listLocalOrders:async()=>{reads++;return real.listLocalOrders();}},businessId='biz',demo=false,parentBusy=false,focus=()=>{},opens=0;const channels=new Map<string,(event:{data:unknown})=>void>();class Channel{onmessage:((event:{data:unknown})=>void)|null=null;private name:string;constructor(name:string){this.name=name;channels.set(name,e=>this.onmessage?.(e));}close(){channels.delete(this.name);}}
 const original=globalThis.BroadcastChannel;Object.assign(globalThis,{BroadcastChannel:Channel,window:{BroadcastChannel:Channel,addEventListener(type:string,handler:()=>void){if(type==='focus')focus=handler;},removeEventListener(){}}});
 slots=[];component=()=>Panel({store,businessId,demo,parentBusy,isParentBusy:()=>parentBusy,onOpenOrders:()=>{opens++;}});
 const reschedule=async(id:string,dueDate:string|null)=>{const o=(await peer.readLocalOrder(id))!;return peer.applyLocalOrder({businessId:'biz',orderId:id,expectedRevision:o.revision,opId:`move-${id}-${o.revision}`,action:{type:'set_details',title:o.title,dueDate,notes:o.notes,clientId:null}});};
 return {real,peer,today,past,future,reschedule,reads:()=>reads,opens:()=>opens,focus:()=>focus(),notify:(name:string,data:unknown)=>channels.get(name)?.({data}),setStore:(value:LocalStore)=>{store=value;},context:(id:string,isDemo=false)=>{businessId=id;demo=isDemo;},busy:(value:boolean)=>{parentBusy=value;},close(){for(const item of slots)item.cleanup?.();Reflect.deleteProperty(globalThis,'window');globalThis.BroadcastChannel=original;real.close();peer.close();}};
}
function day(date:string){return visible.find(node=>node.type==='button'&&typeof node.props['aria-label']==='string'&&node.props['aria-label'].startsWith(date));}
test('CalendarPanel date navigation is local, actual statuses and active deadlines update on focus and order notification without writes',async()=>{
 const f=await fixture();try{
  await until(()=>has('Активных сроков сегодня: 1')&&has('Просрочено: 1')&&day(f.today)?.props['aria-pressed']===true);assert.ok(has('QA Сегодня'));assert.ok(has('QA Черновик'));assert.ok(has('QA Без даты'));assert.equal(f.reads(),1);
  const before=await f.real.exportBackup(3);click('Неделя');render();assert.ok(day(f.today));click('Следующая неделя');render();assert.equal(day(f.today),undefined);click('Сегодня');render();assert.equal(day(f.today)?.props['aria-pressed'],true);click('Месяц');render();click('Следующий месяц');render();assert.equal(day(f.today),undefined);click('Сегодня');render();click('Список');render();assert.ok(has('Заказы месяца'));assert.equal(f.reads(),1);assert.deepEqual(await f.real.exportBackup(3),before);
  click('Месяц');render();if(!day(f.past)){click('Предыдущий месяц');render();}const prior=day(f.past);assert.ok(prior);(prior.props.onClick as ()=>void)();render();assert.ok(has('QA Завершённый'));assert.ok(has('Выполнен'));click('Сегодня');render();click('К заказам');assert.equal(f.opens(),1);
  await f.reschedule('today',f.future);f.notify(ORDER_CHANNEL,{businessId:'other'});await tick();assert.equal(f.reads(),1);f.notify(ORDER_CHANNEL,{businessId:'biz'});await until(()=>has('Активных сроков сегодня: 0')&&has('QA Сегодня')&&has('Предстоящие: 1'));assert.equal(f.reads(),2);
  await f.reschedule('past',null);const after=await f.real.exportBackup(3);f.focus();await until(()=>has('Просрочено: 0')&&has('QA Просроченный'));assert.equal(f.reads(),3);assert.deepEqual(await f.real.exportBackup(3),after);
 }finally{f.close();}
});
test('CalendarPanel refuses late prior-context reads, demo reads no local data, peer restore is error rather than empty calendar',async()=>{
 const f=await fixture();try{
  await until(()=>has('Активных сроков сегодня: 1'));const stale=button('Обновить')!;f.busy(true);(stale.props.onClick as ()=>void)();f.busy(false);assert.equal(f.reads(),1);
  let release:()=>void=()=>{};const gate=new Promise<void>(ok=>{release=ok;});let reads=0;f.setStore({...f.real,listLocalOrders:async()=>{reads++;await gate;return f.real.listLocalOrders();}});render();await until(()=>reads===1);f.context('other');render();release();await until(()=>has('Данные календаря не подтверждены'));assert.equal(has('QA Сегодня'),false);assert.equal(has('Активных сроков сегодня: 0'),false);assert.equal(day(f.today),undefined);
  f.context('other',true);render();const count=reads;await tick();render();assert.equal(reads,count);assert.ok(has('Демонстрационный режим'));
  f.setStore(f.real);f.context('biz');await until(()=>has('Активных сроков сегодня: 1'));
  const backup=await f.peer.exportBackup(3);await f.peer.restoreBackup(backup,await f.peer.previewBackup(backup));f.notify('business-helper-local',{revision:backup.revision+1});await until(()=>has('Данные календаря не подтверждены'));assert.equal(has('Активных сроков сегодня: 0'),false);assert.equal(has('QA Сегодня'),false);assert.equal(day(f.today),undefined);
 }finally{f.close();}
});
