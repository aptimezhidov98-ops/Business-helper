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
import {readPdfText} from './pdf-text.ts';
import {ORDER_CHANNEL} from '../apps/web/src/order-view.ts';
import type {OrderAction} from '../packages/domain/src/orders.ts';

// Real TSX handlers, lightweight hook host; fake-IDB, not native browser.
async function loadPanel(){const urls=[new URL('../apps/web/src/FinancePanel.tsx',import.meta.url),new URL('../apps/web/src/PlanningSaveControl.tsx',import.meta.url),new URL('../apps/web/src/CashJournalPanel.tsx',import.meta.url),new URL('../apps/web/src/AnalyticsPanel.tsx',import.meta.url)],codes=new Map(await Promise.all(urls.map(async url=>[url.href,(await transformWithOxc(await readFile(url,'utf8'),fileURLToPath(url),{jsx:{runtime:'automatic'}})).code] as const)));
 const hooks=registerHooks({resolve(specifier,context,next){return codes.has(context.parentURL??'')&&specifier==='react'?{url:import.meta.url,shortCircuit:true}:next(specifier,context);},load(u,context,next){const code=codes.get(u);return code!==undefined?{format:'module',source:code,shortCircuit:true}:next(u,context);}});try{return (await import('../apps/web/src/FinancePanel.tsx')).FinancePanel;}finally{hooks.deregister();}}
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
 let store:LocalStore=real,businessId='biz',businessName='QA',demo=false,parentBusy=false,focus=()=>{},downloads=0,blob:Blob|null=null,printed='',printedCount=0,holdFont=false,fontGate=Promise.resolve(),releaseFont=()=>{},fontReads=0;const channels=new Map<string,(event:{data:unknown})=>void>();class Channel{onmessage:((event:{data:unknown})=>void)|null=null;private name:string;constructor(name:string){this.name=name;channels.set(name,e=>this.onmessage?.(e));}close(){channels.delete(this.name);}}
 const originals={BC:globalThis.BroadcastChannel,create:URL.createObjectURL,revoke:URL.revokeObjectURL,fetch:globalThis.fetch};
 const fakeDocument={body:{append(){}},createElement(tag:string){
  if(tag==='a')return {href:'',download:'',click(){downloads++;},remove(){}};
  assert.equal(tag,'iframe');
  const target={title:'',head:{append(){}},body:{replaceChildren(pre:{textContent:string}){printed=pre.textContent;}},createElement(){return {textContent:''};}};
  return {title:'',style:{cssText:''},setAttribute(){},contentDocument:target,contentWindow:{addEventListener(){},focus(){},print(){printedCount++;}},remove(){}};
 }};
 Object.assign(globalThis,{BroadcastChannel:Channel,window:{document:fakeDocument,atob:globalThis.atob,btoa:globalThis.btoa,setTimeout:()=>0,BroadcastChannel:Channel,addEventListener(type:string,handler:()=>void){if(type==='focus')focus=handler;},removeEventListener(){}},document:fakeDocument});URL.createObjectURL=value=>{blob=value as Blob;return 'blob:qa';};URL.revokeObjectURL=()=>{};
 globalThis.fetch=async input=>{assert.match(String(input),/NotoSans-Regular\.ttf$/);fontReads++;if(holdFont)await fontGate;return new Response(await readFile(new URL('../apps/web/src/assets/NotoSans-Regular.ttf',import.meta.url)));};
 slots=[];component=()=>Panel({store,businessId,businessName,demo,parentBusy,isParentBusy:()=>parentBusy});
 return {real,peer,apply,focus:()=>focus(),notify:(name:string,data:unknown)=>channels.get(name)?.({data}),setStore:(value:LocalStore)=>{store=value;},context:(id:string,isDemo=false)=>{businessId=id;demo=isDemo;},busy:(value:boolean)=>{parentBusy=value;},name:(value:string)=>{businessName=value;},downloads:()=>downloads,blob:()=>blob,printed:()=>printed,printedCount:()=>printedCount,holdFont:()=>{holdFont=true;fontGate=new Promise<void>(ok=>{releaseFont=ok;});},releaseFont:()=>{holdFont=false;releaseFont();},fontReads:()=>fontReads,close(){for(const item of slots)item.cleanup?.();Reflect.deleteProperty(globalThis,'window');Reflect.deleteProperty(globalThis,'document');globalThis.BroadcastChannel=originals.BC;URL.createObjectURL=originals.create;URL.revokeObjectURL=originals.revoke;globalThis.fetch=originals.fetch;real.close();peer.close();}};
}
test('FinancePanel fresh export reads actual latest persisted order, never writes, and displays cash versus margins',async()=>{
 const f=await fixture();try{
  await until(()=>has('По сохранённым заказам')&&metric('Получено')==='500,00 ₽'&&metric('Стоимость выполненного')==='0,00 ₽'&&button('Скачать CSV')?.props.disabled===false);assert.equal(f.downloads(),0);
  await f.apply({type:'fulfill_line',lineId:'one',quantityMilli:4000});await f.apply({type:'cancel_all'});const before=await f.real.exportBackup(7);
  click('Скачать CSV');await until(()=>f.downloads()===1&&metric('Стоимость выполненного')==='400,00 ₽'&&metric('Нужно вернуть')==='100,00 ₽'&&metric('Расчётная маржа')==='−80,00 ₽');
  const csv=await f.blob()!.text();assert.match(csv,/"'=QA"/);assert.match(csv,/;400,00;500,00;0,00;500,00;0,00;100,00;400,00;480,00;-80,00/);assert.doesNotMatch(csv,/PRIVATE NOTE/);assert.deepEqual(await f.real.exportBackup(7),before);
  await f.apply({type:'refund',amount:10000});f.notify(ORDER_CHANNEL,{businessId:'biz'});await until(()=>metric('Получено за вычетом возвратов')==='400,00 ₽'&&metric('Возвращено деньгами')==='100,00 ₽'&&metric('Нужно вернуть')==='0,00 ₽'&&metric('Расчётная маржа')==='−80,00 ₽'&&button('Скачать CSV')?.props.disabled===false);assert.equal(f.downloads(),1);
  const after=await f.real.exportBackup(7);f.focus();await until(()=>button('Скачать CSV')?.props.disabled===false);assert.deepEqual(await f.real.exportBackup(7),after);
 }finally{f.close();}
});
test('FinancePanel loses old export authority on refresh/context/restore, never displays false zero or reads demo',async()=>{
 const f=await fixture();try{
  await until(()=>button('Скачать CSV')?.props.disabled===false);const stale=button('Скачать CSV')!;f.busy(true);(stale.props.onClick as ()=>void)();f.busy(false);assert.equal(f.downloads(),0);
  let release:()=>void=()=>{};const gate=new Promise<void>(ok=>{release=ok;});let reads=0;
  let hold=false;f.setStore({...f.real,readLocalOrderListSnapshot:async()=>{reads++;if(hold)await gate;return f.real.readLocalOrderListSnapshot();}});render();(stale.props.onClick as ()=>void)();assert.equal(f.downloads(),0);await until(()=>button('Скачать CSV')?.props.disabled===false);hold=true;const oldReads=reads;click('Скачать CSV');await until(()=>reads>oldReads);
  f.context('other');render();release();await until(()=>has('Данные отчёта не подтверждены'));assert.equal(button('Скачать CSV')?.props.disabled,true);assert.equal(has('500,00 ₽'),false);assert.equal(f.downloads(),0);
  f.context('other',true);render();const savedReads=reads;await tick();render();assert.equal(reads,savedReads);assert.ok(has('Демонстрационный режим'));assert.equal(f.downloads(),0);
  f.setStore(f.real);f.context('biz');await until(()=>has('500,00 ₽')&&button('Скачать CSV')?.props.disabled===false);
  const backup=await f.peer.exportBackup(3);await f.peer.restoreBackup(backup,await f.peer.previewBackup(backup));f.notify('business-helper-local',{revision:backup.revision+1});await until(()=>has('Данные отчёта не подтверждены'));assert.equal(has('500,00 ₽'),false);assert.equal(button('Скачать CSV')?.props.disabled,true);assert.equal(f.downloads(),0);
 }finally{f.close();}
});

test('actual FinancePanel preview/PDF/print/XLSX attest same fresh all-time report, while old preview and same-scope-return callbacks never expose stale data',async()=>{
 const f=await fixture();const preview=()=>visible.find(n=>n.type==='pre'&&n.props['aria-label']==='Текст финансового отчёта');
 try{
  await f.apply({type:'fulfill_line',lineId:'one',quantityMilli:4000});await f.apply({type:'cancel_all'});f.notify(ORDER_CHANNEL,{businessId:'biz'});
  await until(()=>metric('Нужно вернуть')==='100,00 ₽'&&button('Скачать CSV')?.props.disabled===false);
  click('Предпросмотр отчёта');render();assert.ok(preview());const first=text(preview()!.props.children);
  const save=visible.find(n=>typeof n.type==='function'&&n.type.name==='PlanningSaveControl');assert.ok(save);const args=save.props.input as import('../apps/web/src/saved-report-document.ts').PlanningDocument;assert.equal(args.kind,'finance');if(args.kind==='finance')assert.equal(args.document.text,first);const lease=(save.props.begin as ()=>{valid():boolean;end():void}|null)();assert.ok(lease);assert.ok(lease.valid());render();assert.ok(button('Скачать PDF')?.props.disabled);lease.end();render();
  assert.match(first,/Получено: 500,00 ₽/);assert.match(first,/Нужно вернуть: 100,00 ₽/);assert.match(first,/Расчётная маржа: -80,00 ₽/);assert.doesNotMatch(first,/PRIVATE NOTE/);
  const oldPdf=button('Скачать PDF')!.props.onClick as ()=>void;
  const before=await f.real.exportBackup(7);
  const firstPdf=button('Скачать PDF')!.props.onClick as ()=>void;firstPdf();firstPdf();await until(()=>f.downloads()===1&&has('PDF сформирован'));
  const contents=readPdfText(new Uint8Array(await f.blob()!.arrayBuffer())).text;assert.match(contents,/Нужно вернуть: 100,00 ₽/);assert.match(contents,/Стоимость выполненного: 400,00 ₽/);assert.match(contents,/Расчётная маржа: -80,00 ₽/);assert.doesNotMatch(contents,/PRIVATE NOTE/);
  assert.deepEqual(await f.real.exportBackup(7),before);
  click('Закрыть');render();click('Предпросмотр отчёта');render();
  oldPdf();await tick();render();assert.equal(f.fontReads(),1,'closed preview callback must stay retired after reopening the exact report');
  await f.apply({type:'refund',amount:10000});
  click('Скачать PDF');await until(()=>f.downloads()===1&&has('Откройте актуальный предпросмотр')&&!preview()&&metric('Нужно вернуть')==='0,00 ₽');
  // New report is not silently emitted after the prior preview becomes stale.
  click('Предпросмотр отчёта');render();assert.match(text(preview()!.props.children),/Возвращено деньгами: 100,00 ₽/);
  oldPdf();await tick();assert.equal(f.downloads(),1);
  click('Печать');await until(()=>f.printedCount()===1&&has('Печать запрошена'));
  assert.equal(f.printed(),text(preview()!.props.children));assert.match(f.printed(),/Получено за вычетом возвратов: 400,00 ₽/);
  click('Скачать XLSX');await until(()=>f.downloads()===2&&has('XLSX сформирован'));
  const {openDirectoryXlsx}=await import('../apps/web/src/directory-xlsx.ts');
  const book=await openDirectoryXlsx(new Uint8Array(await f.blob()!.arrayBuffer()));assert.deepEqual(book.visibleSheets,['Итоги','Заказы']);assert.ok(book.readSheet('Заказы').rows.some(row=>row[0]==='order'&&row.at(-1)==='-80'));
  const after=await f.real.exportBackup(7);
  const oldCsv=button('Скачать CSV')!.props.onClick as ()=>void;f.holdFont();const fontReads=f.fontReads();click('Скачать PDF');await until(()=>f.fontReads()>fontReads);
  f.context('other');render();f.context('biz');render();f.releaseFont();await until(()=>metric('Получено')==='500,00 ₽'&&button('Скачать CSV')?.props.disabled===false);
  oldCsv();await tick();render();assert.equal(f.downloads(),2);assert.equal(f.printedCount(),1);assert.deepEqual(await f.real.exportBackup(7),after);
  click('Предпросмотр отчёта');render();await f.peer.updateState(s=>({...s,workspace:{...s.workspace!,name:'Новое имя'}}));
  click('Скачать PDF');await until(()=>has('Данные отчёта не подтверждены')&&!preview());assert.equal(f.downloads(),2);
  f.name('Новое имя');await until(()=>button('Скачать CSV')?.props.disabled===false);click('Предпросмотр отчёта');render();assert.match(text(preview()!.props.children),/Бизнес: Новое имя/);
  const backup=await f.peer.exportBackup(7);await f.peer.restoreBackup(backup,await f.peer.previewBackup(backup));
  click('Скачать PDF');await until(()=>has('Данные отчёта не подтверждены')&&!preview());assert.equal(f.downloads(),2);
 }finally{f.close();}
});

test('actual FinancePanel branded preview, report CSV and decoded print use one current template, retain flat CSV',async()=>{
 const f=await fixture(),{fakePrintWindow}=await import('./print-window.ts'),{documentLogo,defaultDocumentTemplate,documentTemplateDraft,documentTemplate}=await import('../packages/domain/src/document-template.ts'),host=fakePrintWindow();
 const base=defaultDocumentTemplate('biz'),empty=documentTemplateDraft(base),draft={...empty,logo:documentLogo('image/png','iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR4nGOQs4n6/5+BAYxAxH8APuIHruq2P/cAAAAASUVORK5CYII='),accent:'#226644',requisites:'ИНН QA',documents:{...empty.documents,finance:{subtitle:'=QA Финансы',extra:'Условия отчёта'}}};
 Object.assign(globalThis.window,{Image:host.window.Image,document:host.window.document,setTimeout:host.window.setTimeout});const preview=()=>visible.find(n=>n.type==='pre'&&n.props['aria-label']==='Текст финансового отчёта');
 try{
  await f.apply({type:'fulfill_line',lineId:'one',quantityMilli:4000});await f.apply({type:'cancel_all'});const v1=documentTemplate((await f.real.saveLocalDocumentTemplate(base,draft)).state.workspace!);f.notify('business-helper-local',{revision:2});await until(()=>metric('Нужно вернуть')==='100,00 ₽'&&button('Предпросмотр отчёта')?.props.disabled===false);
  click('Предпросмотр отчёта');render();assert.match(text(preview()!.props.children),/Версия оформления: 1/);assert.ok(visible.some(n=>n.type==='img'&&(n.props.src as string).startsWith('data:image/png')));
  host.holdLogo();click('Печать');await until(()=>host.logoDecodes()===1);await f.peer.saveLocalDocumentTemplate(v1,{...draft,requisites:'ИНН новый'});const changed=await f.real.exportBackup(7);host.releaseLogo();await until(()=>!preview()&&has('Данные изменились'));assert.equal(host.frames.length,0);
  click('Предпросмотр отчёта');render();assert.match(text(preview()!.props.children),/Версия оформления: 2/);click('Печать');await until(()=>host.frames[0]?.printCalls===1&&has('Печать запрошена'));assert.ok(host.frames[0].target.body.children.some(e=>e.tag==='img'&&e.complete));assert.match(host.text(host.frames[0].target.body),/Расчётная маржа: -80,00 ₽/);
  click('CSV отчёта');await until(()=>f.downloads()===1&&has('CSV сформирован'));const report=await f.blob()!.text();assert.match(report,/"Версия оформления";2/);assert.match(report,/"'=QA Финансы"/);assert.match(report,/"Расчётная маржа";-80,00;-80,00;0/);
  click('Скачать CSV');await until(()=>f.downloads()===2&&has('CSV сформирован'));const raw=await f.blob()!.text();assert.doesNotMatch(raw,/Версия оформления|ИНН новый/);assert.match(raw,/;-80,00/);assert.deepEqual(await f.real.exportBackup(7),changed);
 }finally{host.releaseLogo();f.close();}
});

test('FinancePanel explicit monetary report uses applied period, retires old preview, preserves old flat CSV and checks peer movement before export',async()=>{
 const f=await fixture();const preview=()=>visible.find(n=>n.type==='pre'&&n.props['aria-label']==='Текст финансового отчёта');
 const setDate=(label:string,value:string)=>{const node=visible.find(n=>n.type==='input'&&n.props['aria-label']===label);assert.ok(node);assert.notEqual(node.props.disabled,true);(node.props.onChange as (e:unknown)=>void)({target:{value}});render();};
 const add=async(opId:string,action:import('../packages/domain/src/cash.ts').CashAction)=>{const j=await f.peer.readLocalCashJournal();return f.peer.applyLocalCashMovement({businessId:'biz',opId,expectedRevision:j.revision,generation:j.generation,action});};
 const manual=(kind:'income'|'expense',date:string,amount:number)=>({kind,date,amount,account:'Касса',method:'cash' as const,category:'QA',source:'PRIVATE SOURCE',note:'PRIVATE CASH'});
 try{
  await f.apply({type:'fulfill_line',lineId:'one',quantityMilli:4000});await f.apply({type:'cancel_all'});await f.apply({type:'refund',amount:10000,payment:{date:'2027-01-03',account:'Банк'}});
  await add('income',manual('income','2027-01-01',100000));await add('expense',manual('expense','2027-01-02',30000));await add('reverse',{kind:'reverse',date:'2027-01-03',targetId:'expense',note:'PRIVATE CORRECTION'});
  await until(()=>button('Денежный отчёт')?.props.disabled===false&&metric('Получено')==='500,00 ₽');click('Денежный отчёт');await until(()=>has('Без даты — отдельно, вне периода')&&button('Предпросмотр отчёта')?.props.disabled===false);
  setDate('Начало периода','2027-01-03');setDate('Конец периода','2027-01-03');assert.equal(button('Предпросмотр отчёта')?.props.disabled,true);click('Применить период');
  await until(()=>has('2027-01-03 — 2027-01-03')&&has('Итог изменения денежных средств · 200,00 ₽')&&button('Предпросмотр отчёта')?.props.disabled===false);
  click('Предпросмотр отчёта');render();assert.match(text(preview()!.props.children),/Сторнирование расхода/);
  const oldPdf=button('Скачать PDF')!.props.onClick as ()=>void;setDate('Конец периода','2027-01-02');assert.equal(preview(),undefined);click('Применить период');render();assert.ok(has('Начало периода не может быть позже конца'));oldPdf();await tick();assert.equal(f.downloads(),0);
  setDate('Конец периода','2027-01-03');click('Применить период');await until(()=>button('Предпросмотр отчёта')?.props.disabled===false);click('Предпросмотр отчёта');render();const saved=await f.real.exportBackup(7);
  await add('peer-income',manual('income','2027-01-03',10000));click('Скачать PDF');await until(()=>has('Откройте актуальный предпросмотр')&&!preview());assert.equal(f.downloads(),0);
  click('Предпросмотр отчёта');render();assert.match(text(preview()!.props.children),/Итог изменения денежных средств · 300,00 ₽/);assert.doesNotMatch(text(preview()!.props.children),/PRIVATE /);
  click('Печать');await until(()=>f.printedCount()===1&&has('Печать запрошена'));assert.equal(f.printed(),text(preview()!.props.children));
  click('CSV отчёта');await until(()=>f.downloads()===1&&has('CSV сформирован'));assert.match(await f.blob()!.text(),/2027-01-03/);
  click('CSV заказов (всё время)');await until(()=>f.downloads()===2&&has('CSV сформирован'));const oldCsv=await f.blob()!.text();assert.doesNotMatch(oldCsv,/2027-01-03|Денежные движения/);assert.match(oldCsv,/;500,00;100,00;400,00;/);
  const now=await f.real.exportBackup(7);assert.deepEqual(now.orders,saved.orders);assert.deepEqual(now.stockLedgers,saved.stockLedgers);assert.equal(now.cashMovements?.length,(saved.cashMovements?.length??0)+1);
  click('Отчёт по заказам');await until(()=>button('Денежный отчёт')?.props.disabled===false&&metric('Получено')==='500,00 ₽');click('Предпросмотр отчёта');render();assert.match(text(preview()!.props.children),/Финансовый отчёт по заказам/);assert.doesNotMatch(text(preview()!.props.children),/Сторнирование расхода/);
  oldPdf();await tick();assert.equal(f.downloads(),2);
  click('Денежный отчёт');await until(()=>button('Предпросмотр отчёта')?.props.disabled===false);click('Предпросмотр отчёта');render();f.holdFont();const fontReads=f.fontReads();click('Скачать PDF');await until(()=>f.fontReads()>fontReads);f.context('other');render();f.context('biz');render();f.releaseFont();await until(()=>button('Денежный отчёт')?.props.disabled===false&&metric('Получено')==='500,00 ₽');assert.equal(f.downloads(),2);assert.deepEqual(await f.real.exportBackup(7),now);
 }finally{f.releaseFont();f.close();}
});

test('Finance opens isolated analytics without retiring the existing report or invoking retained CSV export',async()=>{
 const f=await fixture();try{await until(()=>!!button('Аналитика')&&!button('Аналитика')!.props.disabled);const stale=button('Скачать CSV')!;click('Аналитика');render();const {AnalyticsPanel}=await import('../apps/web/src/AnalyticsPanel.tsx'),child=visible.find(v=>v.type===AnalyticsPanel);assert.ok(child);(stale.props.onClick as ()=>void)();await tick();assert.equal(f.downloads(),0);(child.props.onBack as ()=>void)();await until(()=>!!button('Скачать CSV')&&!button('Скачать CSV')!.props.disabled);assert.equal(f.downloads(),0);
 }finally{f.close();}
});
