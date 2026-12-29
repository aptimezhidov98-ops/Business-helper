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
import {ORDER_CHANNEL} from '../apps/web/src/order-view.ts';
import type {OrderAction} from '../packages/domain/src/orders.ts';

// Real TSX handlers, lightweight hook host; fake-IDB, not native browser.
async function loadPanel(){const url=new URL('../apps/web/src/FinancePanel.tsx',import.meta.url),{code}=await transformWithOxc(await readFile(url,'utf8'),fileURLToPath(url),{jsx:{runtime:'automatic'}});
 const hooks=registerHooks({resolve(specifier,context,next){return context.parentURL===url.href&&specifier==='react'?{url:import.meta.url,shortCircuit:true}:next(specifier,context);},load(u,context,next){return u===url.href?{format:'module',source:code,shortCircuit:true}:next(u,context);}});try{return (await import('../apps/web/src/FinancePanel.tsx')).FinancePanel;}finally{hooks.deregister();}}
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
function metric(label:string){const row=visible.find(node=>node.type==='div'&&Array.isArray(node.props.children)&&node.props.children.some(n=>isValidElement<Record<string,unknown>>(n)&&n.type==='span'&&text(n.props.children)===label)&&node.props.children.some(n=>isValidElement<Record<string,unknown>>(n)&&n.type==='strong'));return row?text(nodes(row.props.children).find(n=>n.type==='strong')?.props.children):undefined;}
async function until(check:()=>boolean){const deadline=Date.now()+2000;do{render();if(check())return;await tick();}while(Date.now()<deadline);assert.fail('FinancePanel predicate not reached');}
async function fixture(){const Panel=await loadPanel(),factory=new IDBFactory(),real=await openLocalStore(factory,'finance-panel'),peer=await openLocalStore(factory,'finance-panel');await real.updateState(s=>createWorkspace(s,'biz','QA','universal'));
 await real.createLocalOrder({businessId:'biz',id:'order',title:'=QA',notes:'PRIVATE NOTE',lines:[{id:'one',label:'QA',unit:'piece',quantityMilli:10000,unitPrice:10000,unitCost:12000}]},'draft');
 const apply=async(action:OrderAction)=>{const order=(await peer.readLocalOrder('order'))!;return peer.applyLocalOrder({businessId:'biz',orderId:'order',expectedRevision:order.revision,opId:`qa-${order.revision}`,action});};await apply({type:'confirm'});await apply({type:'receive',amount:50000});
 let store:LocalStore=real,businessId='biz',demo=false,parentBusy=false,focus=()=>{},downloads=0,blob:Blob|null=null;const channels=new Map<string,(event:{data:unknown})=>void>();class Channel{onmessage:((event:{data:unknown})=>void)|null=null;private name:string;constructor(name:string){this.name=name;channels.set(name,e=>this.onmessage?.(e));}close(){channels.delete(this.name);}}
 const originals={BC:globalThis.BroadcastChannel,create:URL.createObjectURL,revoke:URL.revokeObjectURL};Object.assign(globalThis,{BroadcastChannel:Channel,window:{BroadcastChannel:Channel,addEventListener(type:string,handler:()=>void){if(type==='focus')focus=handler;},removeEventListener(){}},document:{createElement(){return {href:'',download:'',click(){downloads++;}};}}});URL.createObjectURL=value=>{blob=value as Blob;return 'blob:qa';};URL.revokeObjectURL=()=>{};
 slots=[];component=()=>Panel({store,businessId,demo,parentBusy,isParentBusy:()=>parentBusy});
 return {real,peer,apply,focus:()=>focus(),notify:(name:string,data:unknown)=>channels.get(name)?.({data}),setStore:(value:LocalStore)=>{store=value;},context:(id:string,isDemo=false)=>{businessId=id;demo=isDemo;},busy:(value:boolean)=>{parentBusy=value;},downloads:()=>downloads,blob:()=>blob,close(){for(const item of slots)item.cleanup?.();Reflect.deleteProperty(globalThis,'window');Reflect.deleteProperty(globalThis,'document');globalThis.BroadcastChannel=originals.BC;URL.createObjectURL=originals.create;URL.revokeObjectURL=originals.revoke;real.close();peer.close();}};
}
test('FinancePanel fresh export reads actual latest persisted order, never writes, and displays cash versus margins',async()=>{
 const f=await fixture();try{
  await until(()=>has('По сохранённым заказам')&&metric('Получено')==='500,00 ₽'&&metric('Стоимость выполненного')==='0,00 ₽'&&button('Скачать CSV')?.props.disabled===false);assert.equal(f.downloads(),0);
  await f.apply({type:'fulfill_line',lineId:'one',quantityMilli:4000});await f.apply({type:'cancel_all'});const before=await f.real.exportBackup(3);
  click('Скачать CSV');await until(()=>f.downloads()===1&&metric('Стоимость выполненного')==='400,00 ₽'&&metric('Нужно вернуть')==='100,00 ₽'&&metric('Расчётная маржа')==='−80,00 ₽');
  const csv=await f.blob()!.text();assert.match(csv,/"'=QA"/);assert.match(csv,/;400,00;500,00;0,00;500,00;0,00;100,00;400,00;480,00;-80,00/);assert.doesNotMatch(csv,/PRIVATE NOTE/);assert.deepEqual(await f.real.exportBackup(3),before);
  await f.apply({type:'refund',amount:10000});f.notify(ORDER_CHANNEL,{businessId:'biz'});await until(()=>metric('Получено за вычетом возвратов')==='400,00 ₽'&&metric('Возвращено деньгами')==='100,00 ₽'&&metric('Нужно вернуть')==='0,00 ₽'&&metric('Расчётная маржа')==='−80,00 ₽'&&button('Скачать CSV')?.props.disabled===false);assert.equal(f.downloads(),1);
  const after=await f.real.exportBackup(3);f.focus();await until(()=>button('Скачать CSV')?.props.disabled===false);assert.deepEqual(await f.real.exportBackup(3),after);
 }finally{f.close();}
});
test('FinancePanel loses old export authority on refresh/context/restore, never displays false zero or reads demo',async()=>{
 const f=await fixture();try{
  await until(()=>button('Скачать CSV')?.props.disabled===false);const stale=button('Скачать CSV')!;f.busy(true);(stale.props.onClick as ()=>void)();f.busy(false);assert.equal(f.downloads(),0);
  let release:()=>void=()=>{};const gate=new Promise<void>(ok=>{release=ok;});let reads=0;
  let hold=false;f.setStore({...f.real,listLocalOrders:async()=>{reads++;if(hold)await gate;return f.real.listLocalOrders();}});render();(stale.props.onClick as ()=>void)();assert.equal(f.downloads(),0);await until(()=>button('Скачать CSV')?.props.disabled===false);hold=true;const oldReads=reads;click('Скачать CSV');await until(()=>reads>oldReads);
  f.context('other');render();release();await until(()=>has('Данные отчёта не подтверждены'));assert.equal(button('Скачать CSV')?.props.disabled,true);assert.equal(has('500,00 ₽'),false);assert.equal(f.downloads(),0);
  f.context('other',true);render();const savedReads=reads;await tick();render();assert.equal(reads,savedReads);assert.ok(has('Демонстрационный режим'));assert.equal(f.downloads(),0);
  f.setStore(f.real);f.context('biz');await until(()=>has('500,00 ₽')&&button('Скачать CSV')?.props.disabled===false);
  const backup=await f.peer.exportBackup(3);await f.peer.restoreBackup(backup,await f.peer.previewBackup(backup));f.notify('business-helper-local',{revision:backup.revision+1});await until(()=>has('Данные отчёта не подтверждены'));assert.equal(has('500,00 ₽'),false);assert.equal(button('Скачать CSV')?.props.disabled,true);assert.equal(f.downloads(),0);
 }finally{f.close();}
});
