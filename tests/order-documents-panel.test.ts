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
  const baseline=await real.exportBackup(7);
  render();assert.ok(has('Заказ или бизнес изменился. Откройте актуальный акт.'));click('Акт');click('Только полностью выполненные');
  assert.deepEqual(checkboxes().map(n=>n.props.value),['full']);assert.equal(checkboxes()[0].props.checked,true);
  toggle('full');assert.equal(button('Предпросмотр акта')?.props.disabled,true);toggle('full');
  click('Предпросмотр акта');assert.match(text(preview()?.props.children),/Установка.*100,00 ₽/);assert.doesNotMatch(text(preview()?.props.children),/Настройка|Доставка|Ожидание|PRIVATE INTERNAL/);
  click('Скачать PDF');await until(()=>downloads.length===1&&has('PDF сформирован'));
  assert.match(downloads[0],/Акт выполненных работ.*act.*версия 6\.pdf/);
  assert.match(readPdfText(new Uint8Array(await blobs[0].arrayBuffer())).text,/Установка.*100,00 ₽/);
  assert.deepEqual(await real.exportBackup(7),baseline);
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

test('actual order-document XLSX and CSV actions use selected fresh preview; cross-tab restore and A→B→A scope retire pending outputs',async()=>{
 const Panel=await loadPanel(),factory=new IDBFactory(),real=await openLocalStore(factory,'order-doc-tables'),other=await openLocalStore(new IDBFactory(),'order-doc-tables-other');
 await real.updateState(s=>createWorkspace(s,'biz','QA Мастерская','retail'));await other.updateState(s=>createWorkspace(s,'biz','QA Мастерская','retail'));
 const input={businessId:'biz',id:'0007',title:'QA История A',notes:'PRIVATE INTERNAL',lines:[{id:'one',label:'=1+1;позиция',unit:'piece' as const,quantityMilli:10000,unitPrice:10000,unitCost:999}]};
 let order=await real.createLocalOrder(input,'create'),replacement=await other.createLocalOrder({...input,title:'QA История B',lines:[{...input.lines[0],unitPrice:5001}]},'create');
 const operations:import('../packages/domain/src/orders.ts').OrderAction[]=[{type:'confirm'},{type:'receive',amount:50000},{type:'fulfill_line',lineId:'one',quantityMilli:4000},{type:'cancel_all'}];
 for(const action of operations){order=await real.applyLocalOrder({businessId:'biz',orderId:order.id,expectedRevision:order.revision,opId:'op'+order.revision,action});replacement=await other.applyLocalOrder({businessId:'biz',orderId:replacement.id,expectedRevision:replacement.revision,opId:'op'+replacement.revision,action});}
 assert.equal(order.revision,replacement.revision);const baseline=await real.exportBackup(7),archiveB=await other.exportBackup(7);
 let shown=order,reads=0,hold=false,release:()=>void=()=>{},gate=Promise.resolve(),demo=false;
 const proxy:LocalStore={...real,readLocalOrderDocumentSnapshot:async id=>{reads++;if(hold)await gate;return real.readLocalOrderDocumentSnapshot(id);}};
 let store:LocalStore=proxy;
 component=()=>Panel({order:shown,context:{businessId:'biz',businessName:'QA Мастерская',demo},store,disabled:false,isParentBusy:()=>false,onObserved:actual=>{shown=actual;},onWorkspaceChanged(){}});
 const blobs:Blob[]=[],downloads:string[]=[],oldCreate=URL.createObjectURL,oldRevoke=URL.revokeObjectURL;
 URL.createObjectURL=(blob:Blob)=>{blobs.push(blob);return 'blob:order-table-'+blobs.length;};URL.revokeObjectURL=()=>{};
 Object.assign(globalThis,{window:{},document:{body:{append(){}},createElement(tag:string){assert.equal(tag,'a');return {href:'',download:'',click(){downloads.push(this.download);},remove(){}};}}});slots=[];
 const inspect=async(index:number)=>{const {openDirectoryXlsx}=await import('../apps/web/src/directory-xlsx.ts');const workbook=await openDirectoryXlsx(new Uint8Array(await blobs[index].arrayBuffer()));return [workbook.readSheet('Итоги').rows,workbook.readSheet('Позиции').rows];};
 try{
  render();click('Счёт');assert.ok(button('Скачать XLSX')&&button('Скачать CSV'),'Two real download actions must be present in preview');
  const retired=button('Скачать XLSX')!.props.onClick as ()=>void;click('Предложение');retired();await tick();assert.equal(reads,0);
  const duplicate=button('Скачать XLSX')!.props.onClick as ()=>void;duplicate();duplicate();await until(()=>downloads.length===1&&has('XLSX сформирован'));assert.equal(reads,1);assert.match(downloads[0],/Предложение.*0007.*версия 4\.xlsx/);
  const [totals,positions]=await inspect(0);assert.ok(totals.some(r=>r[0]==='К возврату по локальным записям, ₽'&&r[1]==='100'));assert.deepEqual(positions[1],['=1+1;позиция','4','шт.','100','400']);
  click('Скачать CSV');await until(()=>downloads.length===2&&has('CSV сформирован'));assert.equal(reads,2);assert.match(downloads[1],/Предложение.*версия 4\.csv/);assert.equal(blobs[1].type,'text/csv;charset=utf-8');assert.match(await blobs[1].text(),/"'0007"/);assert.match(await blobs[1].text(),/"'=1\+1;позиция";4;"шт\.";100,00;400,00/);assert.deepEqual(await real.exportBackup(7),baseline);
  click('Сводка');click('Скачать XLSX');await until(()=>downloads.length===3&&has('XLSX сформирован'));assert.equal(reads,3);assert.ok((await inspect(2))[0].some(r=>r[0]==='Документ'&&r[1]==='Сводка заказа'));
  click('Акт');click('Частичное выполнение');click('Предпросмотр акта');click('Скачать XLSX');await until(()=>downloads.length===4&&has('XLSX сформирован'));assert.equal(reads,4);const [actRows,actPositions]=await inspect(3);assert.ok(actRows.some(r=>r[0]==='Итого за включённые работы, ₽'&&r[1]==='400'));assert.deepEqual(actPositions[1],positions[1]);assert.doesNotMatch(JSON.stringify(actRows),/К возврату|Получено|Осталось получить/);
  click('Скачать CSV');await until(()=>downloads.length===5&&has('CSV сформирован'));assert.equal(reads,5);assert.match(await blobs[4].text(),/Итого за включённые работы, ₽";400,00/);assert.deepEqual(await real.exportBackup(7),baseline);
  click('Счёт');hold=true;gate=new Promise<void>(ok=>{release=ok;});click('Скачать CSV');await until(()=>reads===6);store=other;shown=replacement;render();store=proxy;shown=order;render();release();await until(()=>!button('Закрыть')?.props.disabled);assert.equal(downloads.length,5,'No output after A→B→A');assert.ok(button('Обновить предпросмотр'));
  hold=false;click('Обновить предпросмотр');hold=true;gate=new Promise<void>(ok=>{release=ok;});click('Скачать XLSX');await until(()=>reads===7);await real.restoreBackup(archiveB,await real.previewBackup(archiveB));const restored=await real.exportBackup(7);release();await until(()=>has('Актуальность документа не подтверждена')&&!!button('Обновить предпросмотр')&&!button('Закрыть')?.props.disabled);assert.equal(downloads.length,5);
  hold=false;click('Обновить предпросмотр');click('Скачать XLSX');await until(()=>downloads.length===6&&has('XLSX сформирован'));assert.ok((await inspect(5))[0].some(r=>r[0]==='Заказ'&&r[1]==='QA История B'));assert.deepEqual(await real.exportBackup(7),restored);assert.deepEqual(await other.exportBackup(7),archiveB);
  demo=true;render();assert.ok(!button('Скачать XLSX')&&!button('Скачать CSV'));
 }finally{URL.createObjectURL=oldCreate;URL.revokeObjectURL=oldRevoke;for(const s of slots)s.cleanup?.();Reflect.deleteProperty(globalThis,'window');Reflect.deleteProperty(globalThis,'document');real.close();other.close();}
});

test('pending existing PDF cannot revive when workspace scope leaves A and returns to A before readonly transaction finishes',async()=>{
 const Panel=await loadPanel(),real=await openLocalStore(new IDBFactory(),'order-context-a'),other=await openLocalStore(new IDBFactory(),'order-context-b');
 await real.updateState(s=>createWorkspace(s,'biz','QA A','retail'));await other.updateState(s=>createWorkspace(s,'other','QA B','retail'));
 const input={id:'same',title:'QA История',lines:[{id:'one',label:'Работа',unit:'piece' as const,quantityMilli:1000,unitPrice:1200,unitCost:null}]};
 const a=await real.createLocalOrder({...input,businessId:'biz'},'create'),b=await other.createLocalOrder({...input,businessId:'other'},'create');
 let reads=0,release:()=>void=()=>{};const gate=new Promise<void>(ok=>{release=ok;});const proxy:LocalStore={...real,readLocalOrderDocumentSnapshot:async id=>{reads++;await gate;return real.readLocalOrderDocumentSnapshot(id);}};
 let store:LocalStore=proxy,order=a;component=()=>Panel({order,context:{businessId:order.businessId,businessName:store===proxy?'QA A':'QA B',demo:false},store,disabled:false,isParentBusy:()=>false,onObserved:actual=>{order=actual;},onWorkspaceChanged(){}});
 const downloads:string[]=[],oldCreate=URL.createObjectURL,oldRevoke=URL.revokeObjectURL,oldFetch=globalThis.fetch;URL.createObjectURL=()=> 'blob:qa';URL.revokeObjectURL=()=>{};
 globalThis.fetch=async()=>new Response(await readFile(new URL('../apps/web/src/assets/NotoSans-Regular.ttf',import.meta.url)));Object.assign(globalThis,{window:{atob:globalThis.atob,btoa:globalThis.btoa},document:{body:{append(){}},createElement(){return {href:'',download:'',click(){downloads.push(this.download);},remove(){}};}}});slots=[];
 try{render();click('Счёт');click('Скачать PDF');await until(()=>reads===1);store=other;order=b;render();store=proxy;order=a;render();release();await until(()=>!button('Закрыть')?.props.disabled);assert.equal(downloads.length,0);assert.ok(button('Обновить предпросмотр'));}
 finally{URL.createObjectURL=oldCreate;URL.revokeObjectURL=oldRevoke;globalThis.fetch=oldFetch;for(const s of slots)s.cleanup?.();Reflect.deleteProperty(globalThis,'window');Reflect.deleteProperty(globalThis,'document');real.close();other.close();}
});

test('actual branded order print waits for decoded local logo and fresh template pin; cross-tab change and A→B→A do not print stale preview',async()=>{
 const {documentLogo,defaultDocumentTemplate,documentTemplateDraft,documentTemplate}=await import('../packages/domain/src/document-template.ts');const Panel=await loadPanel(),factory=new IDBFactory(),real=await openLocalStore(factory,'order-brand-print'),peer=await openLocalStore(factory,'order-brand-print');
 await real.updateState(s=>createWorkspace(s,'biz','QA Мастерская','retail'));let order=await real.createLocalOrder({businessId:'biz',id:'order',title:'QA Заказ',lines:[{id:'one',label:'Работа',unit:'piece',quantityMilli:1000,unitPrice:1200,unitCost:null}]},'create');
 const logo=documentLogo('image/png','iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR4nGOQs4n6/5+BAYxAxH8APuIHruq2P/cAAAAASUVORK5CYII='),base=defaultDocumentTemplate('biz'),draft={...documentTemplateDraft(base),logo,accent:'#226644',requisites:'ИНН QA'};const v1=documentTemplate((await real.saveLocalDocumentTemplate(base,draft)).state.workspace!);let template=v1,newTemplate=v1;
 let reads=0,decodeCalls=0,printed=0,removed=0,changed=0,hold=true,broken=false,release:()=>void=()=>{},gate=new Promise<void>(ok=>{release=ok;});const proxy:LocalStore={...real,readLocalOrderDocumentSnapshot:async id=>{reads++;return real.readLocalOrderDocumentSnapshot(id);}};
 class QAImage{src='';complete=false;naturalWidth=0;naturalHeight=0;alt='';style={cssText:''};async decode(){decodeCalls++;if(hold)await gate;if(broken)throw Error('decode failed');this.complete=true;this.naturalWidth=2;this.naturalHeight=2;}}
 const frames:{children:unknown[];bodyText:string}[]=[];
 const fakeDocument={body:{append(){}},createElement(tag:string){assert.equal(tag,'iframe');const row={children:[] as unknown[],bodyText:''};frames.push(row);const target={title:'',head:{append(){}},body:{replaceChildren(pre:{textContent:string}){row.children=[pre];row.bodyText=pre.textContent;},prepend(node:unknown){row.children.unshift(node);}},createElement(){return {textContent:'',style:{cssText:''}};},adoptNode(image:QAImage){assert.ok(image.complete&&image.naturalWidth===2);return image;}};
  return {title:'',style:{cssText:''},setAttribute(){},contentDocument:target,contentWindow:{addEventListener(){},focus(){},print(){assert.ok(row.children.some(x=>x instanceof QAImage&&x.complete&&x.src.startsWith('data:image/png;base64,')));assert.match(row.bodyText,/Версия оформления: [12]/);printed++;}},remove(){removed++;}};}};
 Object.assign(globalThis,{window:{Image:QAImage,document:fakeDocument,setTimeout:()=>0},document:fakeDocument});slots=[];component=()=>Panel({order,context:{businessId:'biz',businessName:'QA Мастерская',demo:false,template},store:proxy,disabled:false,isParentBusy:()=>false,onObserved:actual=>{order=actual;},onWorkspaceChanged(){changed++;template=newTemplate;}});
 try{
  const baseline=await real.exportBackup(3);render();click('Счёт');assert.ok(visible.some(n=>n.type==='img'&&(n.props.src as string).startsWith('data:image/png;base64,')));click('Печать');await until(()=>decodeCalls===1);assert.equal(reads,0);assert.equal(printed,0);release();hold=false;await until(()=>printed===1&&has('Печать запрошена'));assert.equal(reads,1);assert.deepEqual(await real.exportBackup(3),baseline);
  hold=true;gate=new Promise<void>(ok=>{release=ok;});click('Печать');await until(()=>decodeCalls===2);newTemplate=documentTemplate((await peer.saveLocalDocumentTemplate(v1,{...draft,requisites:'ИНН новый'})).state.workspace!);const changedBackup=await real.exportBackup(3);release();hold=false;await until(()=>changed===1&&!!button('Обновить предпросмотр'));assert.equal(printed,1);assert.equal(reads,2);assert.deepEqual(await real.exportBackup(3),changedBackup);
  click('Обновить предпросмотр');hold=true;gate=new Promise<void>(ok=>{release=ok;});click('Печать');await until(()=>decodeCalls===3);template=v1;render();template=newTemplate;render();release();hold=false;await until(()=>!!button('Обновить предпросмотр')&&!button('Закрыть')?.props.disabled);assert.equal(printed,1);assert.equal(reads,2);
  click('Обновить предпросмотр');broken=true;click('Печать');await until(()=>has('Не удалось декодировать логотип')&&!!button('Обновить предпросмотр'));assert.equal(printed,1);assert.equal(reads,2);assert.equal(frames.length,1);assert.equal(removed,0);assert.deepEqual(await real.exportBackup(3),changedBackup);
 }finally{release();for(const n of slots)n.cleanup?.();Reflect.deleteProperty(globalThis,'window');Reflect.deleteProperty(globalThis,'document');real.close();peer.close();}
});

test('actual order save version is explicit, pins note and stable retry ID, reconciles lost acknowledgement and retires stale callbacks',async()=>{
 const Panel=await loadPanel(),factory=new IDBFactory(),real=await openLocalStore(factory,'order-save-versions'),peer=await openLocalStore(factory,'order-save-versions');await real.updateState(s=>createWorkspace(s,'biz','QA','retail'));let order=await real.createLocalOrder({businessId:'biz',id:'order',title:'QA Заказ',lines:[{id:'one',label:'QA',unit:'piece',quantityMilli:1000,unitPrice:1200,unitCost:null}]},'create');
 let mode:'lost'|'absent'|'normal'='lost',readFails=true,name='QA',downloads=0,blob:Blob|null=null;const ids:string[]=[];const proxy:LocalStore={...real,saveLocalOrderDocument:async(doc,note,id)=>{ids.push(id);if(mode==='absent')throw Error('QA not written');const row=await real.saveLocalOrderDocument(doc,note,id);if(mode==='lost')throw Error('QA lost acknowledgement');return row;},readLocalSavedDocument:async id=>{if(readFails)throw Error('QA unavailable');return real.readLocalSavedDocument(id);}};
 const oldCreate=URL.createObjectURL,oldRevoke=URL.revokeObjectURL;URL.createObjectURL=value=>{blob=value as Blob;return 'blob:qa';};URL.revokeObjectURL=()=>{};Object.assign(globalThis,{window:{},document:{body:{append(){}},createElement(tag:string){assert.equal(tag,'a');return {href:'',download:'',click(){downloads++;},remove(){}};}}});slots=[];component=()=>Panel({order,context:{businessId:'biz',businessName:name,demo:false},store:proxy,disabled:false,isParentBusy:()=>false,onObserved:actual=>{order=actual;},onWorkspaceChanged(){}});
 function setNote(value:string){const input=visible.find(n=>n.type==='textarea');assert.ok(input);(input.props.onChange as (e:{target:{value:string}})=>void)({target:{value}});render();}
 try{
  render();click('Счёт');click('Скачать CSV');await until(()=>downloads===1&&has('CSV сформирован'));assert.ok(blob);assert.deepEqual(await real.listLocalSavedDocuments(),[]);
  setNote('QA первая');const old=button('Сохранить версию')!.props.onClick as ()=>void;old();old();await until(()=>has('Результат сохранения не подтверждён')&&!!button('Проверить сохранение'));assert.equal(ids.length,1);assert.equal((await real.listLocalSavedDocuments()).length,1);assert.equal(button('Сохранить версию')?.props.disabled,true);readFails=false;click('Проверить сохранение');await until(()=>has('Сохранена версия документа 1'));assert.equal(button('Сохранить версию')?.props.disabled,true);old();await tick();assert.equal(ids.length,1);
  mode='absent';setNote('QA вторая');click('Сохранить версию');await until(()=>has('Сохранённая версия не найдена')&&!button('Сохранить версию')?.props.disabled);assert.equal((await real.listLocalSavedDocuments()).length,1);mode='normal';click('Сохранить версию');await until(()=>has('Сохранена версия документа 2'));assert.equal(ids.length,3);assert.equal(ids[1],ids[2]);assert.equal((await real.readLocalSavedDocument(ids[2]))?.record.note,'QA вторая');
  setNote('QA stale');const retired=button('Сохранить версию')!.props.onClick as ()=>void;name='Временно';render();name='QA';render();retired();await tick();assert.equal(ids.length,3);assert.ok(button('Обновить предпросмотр'));click('Обновить предпросмотр');
  await peer.applyLocalOrder({businessId:'biz',orderId:'order',expectedRevision:0,opId:'peer-price',action:{type:'set_price',lineId:'one',unitPrice:1300}});click('Сохранить версию');await until(()=>!!button('Обновить предпросмотр')&&has('изменил'));assert.equal(ids.length,4);assert.equal((await real.listLocalSavedDocuments()).length,2);assert.equal(order.revision,1);
 }finally{URL.createObjectURL=oldCreate;URL.revokeObjectURL=oldRevoke;for(const s of slots)s.cleanup?.();Reflect.deleteProperty(globalThis,'window');Reflect.deleteProperty(globalThis,'document');real.close();peer.close();}
});
