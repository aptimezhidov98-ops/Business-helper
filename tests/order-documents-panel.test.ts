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
import type {Order} from '../packages/domain/src/orders.ts';
import {readPdfText} from './pdf-text.ts';

async function loadPanel(){
 const url=new URL('../apps/web/src/OrderDocuments.tsx',import.meta.url),{code}=await transformWithOxc(await readFile(url,'utf8'),fileURLToPath(url),{jsx:{runtime:'automatic'}});
 const hooks=registerHooks({resolve(specifier,ctx,next){return ctx.parentURL===url.href&&specifier==='react'?{url:import.meta.url,shortCircuit:true}:next(specifier,ctx);},load(u,ctx,next){return u===url.href?{format:'module',source:code,shortCircuit:true}:next(u,ctx);}});
 try{return (await import('../apps/web/src/OrderDocuments.tsx')).OrderDocuments;}finally{hooks.deregister();}
}
type Slot={value?:unknown;deps?:readonly unknown[];cleanup?:()=>void};let slots:Slot[]=[],index=0,effects:(()=>void)[]=[];
function slot():Slot{return slots[index++]??(slots[index-1]={});}
export function useState<T>(initial:T){const current=slot();if(!Object.hasOwn(current,'value'))current.value=initial;return [current.value,(next:T|((previous:T)=>T))=>{current.value=typeof next==='function'?(next as (previous:T)=>T)(current.value as T):next;}];}
export function useRef<T>(initial:T){const current=slot();return current.value??(current.value={current:initial});}
export function useLayoutEffect(effect:()=>void|(()=>void),deps:readonly unknown[]){const current=slot();if(!current.deps||deps.some((value,i)=>!Object.is(value,current.deps![i]))||deps.length!==current.deps.length){current.deps=deps;effects.push(()=>{current.cleanup?.();const cleanup=effect();current.cleanup=typeof cleanup==='function'?cleanup:undefined;});}}
type Node={type:unknown;props:Record<string,unknown>};
function nodes(v:unknown):Node[]{if(Array.isArray(v))return v.flatMap(nodes);if(!isValidElement<Record<string,unknown>>(v))return [];return [v,...nodes(v.props.children)];}
function text(v:unknown):string{return typeof v==='string'?v:typeof v==='number'?String(v):Array.isArray(v)?v.map(text).join(''):isValidElement<Record<string,unknown>>(v)?text(v.props.children):'';}
let visible:Node[]=[],component:()=>unknown;
function render(){index=0;effects=[];visible=nodes(component());for(const effect of effects)effect();}
function button(label:string){return visible.find(n=>n.type==='button'&&text(n.props.children)===label);}
function click(label:string){const node=button(label);assert.ok(node,'missing '+label);assert.notEqual(node.props.disabled,true);(node.props.onClick as ()=>void)();render();}
function has(label:string){return visible.some(n=>text(n.props.children).includes(label));}
async function until(check:()=>boolean){const deadline=Date.now()+3000;do{render();if(check())return;await tick();}while(Date.now()<deadline);assert.fail('Predicate not reached: '+visible.map(n=>text(n.props.children)).join(' | ').slice(0,2000));}
test('actual documents UI downloads only the current template and exact observed order; retired callbacks, restore, pending font scope changes and duplicate clicks are blocked',async()=>{
 const Panel=await loadPanel(),factory=new IDBFactory(),real=await openLocalStore(factory,'order-doc-pdf');
 const second=await openLocalStore(new IDBFactory(),'order-doc-replacement');
 await real.updateState(s=>createWorkspace(s,'biz','QA Мастерская','retail'));await second.updateState(s=>createWorkspace(s,'biz','QA Мастерская','retail'));
 const input={businessId:'biz',id:'order',title:'QA История A',notes:'PRIVATE INTERNAL',lines:[{id:'one',label:'Торт',unit:'piece' as const,quantityMilli:1000,unitPrice:1201,unitCost:999}]};
 const first=await real.createLocalOrder(input,'create'),replacement=await second.createLocalOrder({...input,title:'QA История B',lines:[{...input.lines[0],label:'Другая позиция',unitPrice:5001}]},'create');
 assert.equal(first.revision,replacement.revision);
 const archiveB=await second.exportBackup(3),baseline=await real.exportBackup(3);
 let order:Order=first,businessName='QA Мастерская',reads=0,holdRead=false,releaseRead:()=>void=()=>{},readGate=Promise.resolve(),holdFont=false,releaseFont:()=>void=()=>{},fontGate=Promise.resolve(),fontReads=0;
 const proxy:LocalStore={...real,readLocalOrderDocumentSnapshot:async id=>{reads++;if(holdRead)await readGate;return real.readLocalOrderDocumentSnapshot(id);}};
 let store:LocalStore=proxy,workspaceChanged=0;
 component=()=>Panel({order,context:{businessId:'biz',businessName,demo:false},store,disabled:false,isParentBusy:()=>false,onObserved:actual=>{order=actual;},onWorkspaceChanged(){workspaceChanged++;businessName='QA Новое имя';}});
 const blobs:Blob[]=[],downloads:string[]=[],oldCreate=URL.createObjectURL,oldRevoke=URL.revokeObjectURL,oldFetch=globalThis.fetch;
 URL.createObjectURL=(blob:Blob)=>{blobs.push(blob);return 'blob:qa-'+blobs.length;};URL.revokeObjectURL=()=>{};
 globalThis.fetch=async input=>{assert.match(String(input),/NotoSans-Regular\.ttf$/);fontReads++;if(holdFont)await fontGate;return new Response(await readFile(new URL('../apps/web/src/assets/NotoSans-Regular.ttf',import.meta.url)));};
 Object.assign(globalThis,{window:{atob:globalThis.atob,btoa:globalThis.btoa},document:{body:{append(){}},createElement(tag:string){assert.equal(tag,'a');return {href:'',download:'',click(){downloads.push(this.download);},remove(){}};}}});slots=[];
 try{
  render();click('Счёт');assert.ok(button('Скачать PDF'),'Separate real order PDF action must exist.');
  const old=button('Скачать PDF')!.props.onClick as ()=>void,oldCopy=button('Копировать текст')!.props.onClick as ()=>void,oldPrint=button('Печать')!.props.onClick as ()=>void;
  click('Предложение');old();oldCopy();oldPrint();await tick();assert.equal(reads,0);assert.equal(fontReads,0);assert.equal(downloads.length,0);
  const trigger=button('Скачать PDF')!.props.onClick as ()=>void;trigger();trigger();
  await until(()=>downloads.length===1&&has('PDF сформирован'));assert.equal(reads,1);assert.equal(fontReads,1);assert.equal(blobs[0].type,'application/pdf');assert.match(downloads[0],/Предложение.*order.*версия 0\.pdf/);
  const contents=readPdfText(new Uint8Array(await blobs[0].arrayBuffer())).text;assert.match(contents,/Предложение по заказу/);assert.match(contents,/QA История A/);assert.match(contents,/12,01 ₽/);assert.doesNotMatch(contents,/PRIVATE INTERNAL|9,99 ₽/);
  assert.deepEqual(await real.exportBackup(3),baseline);
  const closed=button('Скачать PDF')!.props.onClick as ()=>void;click('Закрыть');closed();await tick();assert.equal(reads,1);assert.equal(downloads.length,1);
  click('Счёт');holdRead=true;readGate=new Promise<void>(ok=>{releaseRead=ok;});click('Скачать PDF');await until(()=>reads===2);
  await real.restoreBackup(archiveB,await real.previewBackup(archiveB));const restored=await real.exportBackup(3);releaseRead();
  await until(()=>has('Актуальность документа не подтверждена')&&!!button('Обновить предпросмотр'));assert.equal(downloads.length,1);assert.deepEqual(await real.exportBackup(3),restored);
  holdRead=false;click('Обновить предпросмотр');click('Скачать PDF');await until(()=>downloads.length===2&&has('PDF сформирован'));
  const current=readPdfText(new Uint8Array(await blobs[1].arrayBuffer())).text;assert.match(current,/QA История B/);assert.match(current,/50,01 ₽/);assert.doesNotMatch(current,/QA История A/);
  holdRead=true;readGate=new Promise<void>(ok=>{releaseRead=ok;});click('Скачать PDF');await until(()=>reads===4);
  await real.updateState(s=>({...s,workspace:{...s.workspace!,name:'QA Новое имя'}}));const renamed=await real.exportBackup(3);releaseRead();
  await until(()=>workspaceChanged===1&&!!button('Обновить предпросмотр'));assert.equal(downloads.length,2);assert.deepEqual(await real.exportBackup(3),renamed);
  holdRead=false;click('Обновить предпросмотр');click('Скачать PDF');await until(()=>downloads.length===3&&has('PDF сформирован'));
  assert.match(readPdfText(new Uint8Array(await blobs[2].arrayBuffer())).text,/Исполнитель: QA Новое имя/);
  holdFont=true;fontGate=new Promise<void>(ok=>{releaseFont=ok;});click('Скачать PDF');await until(()=>fontReads===6);store=second;order=replacement;businessName='QA Мастерская';render();releaseFont();
  await until(()=>!button('Закрыть')?.props.disabled);assert.equal(reads,5);assert.equal(downloads.length,3);
  assert.deepEqual(await real.exportBackup(3),renamed);assert.deepEqual(await second.exportBackup(3),archiveB);
 }finally{URL.createObjectURL=oldCreate;URL.revokeObjectURL=oldRevoke;globalThis.fetch=oldFetch;for(const s of slots)s.cleanup?.();Reflect.deleteProperty(globalThis,'window');Reflect.deleteProperty(globalThis,'document');real.close();second.close();}
});

test('actual act UI chooses full or partial positions, exports recorded fulfillment, and refuses stale selection and zero fulfillment',async()=>{
 const Panel=await loadPanel(),factory=new IDBFactory(),real=await openLocalStore(factory,'order-act'),second=await openLocalStore(factory,'order-act');
 await real.updateState(s=>createWorkspace(s,'biz','QA Мастерская','retail'));
 let order=await real.createLocalOrder({businessId:'biz',id:'act',title:'QA Монтаж',notes:'PRIVATE INTERNAL',lines:[
  {id:'full',label:'Установка',unit:'service',quantityMilli:1000,unitPrice:10000,unitCost:73123},
  {id:'partial',label:'Настройка',unit:'hour',quantityMilli:2000,unitPrice:12345,unitCost:2000},
  {id:'closed',label:'Доставка',unit:'piece',quantityMilli:10000,unitPrice:10000,unitCost:null},
  {id:'waiting',label:'Ожидание',unit:'service',quantityMilli:1000,unitPrice:90000,unitCost:null}
 ]},'create');
 const original=order;
 const command=async(action:import('../packages/domain/src/orders.ts').OrderAction,store=real)=>store.applyLocalOrder({businessId:'biz',orderId:order.id,expectedRevision:order.revision,opId:'op'+order.revision,action});
 component=()=>Panel({order,context:{businessId:'biz',businessName:'QA Мастерская',demo:false},store:real,disabled:false,isParentBusy:()=>false,onObserved:actual=>{order=actual;},onWorkspaceChanged(){}});
 const blobs:Blob[]=[],downloads:string[]=[],oldCreate=URL.createObjectURL,oldRevoke=URL.revokeObjectURL,oldFetch=globalThis.fetch;
 URL.createObjectURL=(blob:Blob)=>{blobs.push(blob);return 'blob:act-'+blobs.length;};URL.revokeObjectURL=()=>{};
 globalThis.fetch=async input=>{assert.match(String(input),/NotoSans-Regular\.ttf$/);return new Response(await readFile(new URL('../apps/web/src/assets/NotoSans-Regular.ttf',import.meta.url)));};
 Object.assign(globalThis,{window:{atob:globalThis.atob,btoa:globalThis.btoa},document:{body:{append(){}},createElement(tag:string){assert.equal(tag,'a');return {href:'',download:'',click(){downloads.push(this.download);},remove(){}};}}});slots=[];
 const checkboxes=()=>visible.filter(n=>n.type==='input'&&n.props.type==='checkbox');
 const toggle=(id:string)=>{const entry=checkboxes().find(n=>n.props.value===id);assert.ok(entry);assert.notEqual(entry.props.disabled,true);(entry.props.onChange as ()=>void)();render();};
 const preview=()=>visible.find(n=>n.type==='pre'&&n.props['aria-label']==='Текст документа');
 try{
  render();click('Акт');assert.ok(has('Нет подтверждённого выполнения'));assert.ok(!button('Скачать PDF'));
  order=await command({type:'confirm'});order=await command({type:'fulfill_line',lineId:'full',quantityMilli:1000});
  order=await command({type:'fulfill_line',lineId:'partial',quantityMilli:1250});order=await command({type:'fulfill_line',lineId:'closed',quantityMilli:4000});
  order=await command({type:'cancel_line',lineId:'closed',quantityMilli:6000});order=await command({type:'receive',amount:20000});
  const baseline=await real.exportBackup(3);
  render();assert.ok(has('Заказ или бизнес изменился. Откройте актуальный акт.'));click('Акт');click('Только полностью выполненные');
  assert.deepEqual(checkboxes().map(n=>n.props.value),['full']);assert.equal(checkboxes()[0].props.checked,true);
  toggle('full');assert.equal(button('Предпросмотр акта')?.props.disabled,true);toggle('full');
  click('Предпросмотр акта');assert.match(text(preview()?.props.children),/Установка.*100,00 ₽/);assert.doesNotMatch(text(preview()?.props.children),/Настройка|Доставка|Ожидание|PRIVATE INTERNAL/);
  click('Скачать PDF');await until(()=>downloads.length===1&&has('PDF сформирован'));
  assert.match(downloads[0],/Акт выполненных работ.*act.*версия 6\.pdf/);
  assert.match(readPdfText(new Uint8Array(await blobs[0].arrayBuffer())).text,/Установка.*100,00 ₽/);
  assert.deepEqual(await real.exportBackup(3),baseline);
  click('Акт');click('Частичное выполнение');assert.deepEqual(checkboxes().map(n=>n.props.value),['full','partial','closed']);
  toggle('full');click('Предпросмотр акта');assert.match(text(preview()?.props.children),/Итого.*554,31 ₽/);assert.doesNotMatch(text(preview()?.props.children),/Установка|Ожидание|Получено/);
  // A second tab changes recorded fulfillment before delivering the old preview.
  const newer=await command({type:'fulfill_line',lineId:'partial',quantityMilli:750},second);
  click('Скачать PDF');await until(()=>has('Актуальность документа не подтверждена')&&!!button('Обновить предпросмотр'));
  assert.equal(order.revision,newer.revision);assert.equal(downloads.length,1);
  click('Обновить предпросмотр');assert.equal(checkboxes().length,0);assert.ok(!button('Скачать PDF'));
  click('Только полностью выполненные');assert.deepEqual(checkboxes().map(n=>n.props.value),['full','partial']);
  const retired=button('Предпросмотр акта')!.props.onClick as ()=>void;click('Частичное выполнение');retired();render();assert.ok(!preview());
  click('Предпросмотр акта');click('Скачать PDF');await until(()=>downloads.length===2&&has('PDF сформирован'));
  const content=readPdfText(new Uint8Array(await blobs[1].arrayBuffer())).text;
  assert.match(content,/Настройка — 2 ч.*246,90 ₽/);assert.match(content,/Итого.*746,90 ₽/);assert.doesNotMatch(content,/Ожидание|PRIVATE INTERNAL|731,23|Получено/);
  assert.deepEqual(await real.readLocalOrder(order.id),newer);assert.deepEqual((await real.readLocalOrder(order.id))?.payments,newer.payments);assert.equal(original.revision,0);
 }finally{URL.createObjectURL=oldCreate;URL.revokeObjectURL=oldRevoke;globalThis.fetch=oldFetch;for(const s of slots)s.cleanup?.();Reflect.deleteProperty(globalThis,'window');Reflect.deleteProperty(globalThis,'document');real.close();second.close();}
});
