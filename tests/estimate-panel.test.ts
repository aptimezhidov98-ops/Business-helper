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
import {openDirectoryXlsx} from '../apps/web/src/directory-xlsx.ts';
import {estimateReceiptStatus,type EstimateAttempt} from '../apps/web/src/estimate-view.ts';
import {createWorkspace} from '../packages/domain/src/workspace.ts';


// Real TSX handlers, lightweight hook host; fake-IDB, not native browser.
async function loadPanel(){const urls=[new URL('../apps/web/src/EstimatePanel.tsx',import.meta.url),new URL('../apps/web/src/SavedDocumentsPanel.tsx',import.meta.url),new URL('../apps/web/src/PlanningSaveControl.tsx',import.meta.url)],codes=new Map(await Promise.all(urls.map(async url=>[url.href,(await transformWithOxc(await readFile(url,'utf8'),fileURLToPath(url),{jsx:{runtime:'automatic'}})).code] as const)));
 const hooks=registerHooks({resolve(specifier,context,next){return codes.has(context.parentURL??'')&&specifier==='react'?{url:import.meta.url,shortCircuit:true}:next(specifier,context);},load(u,context,next){const code=codes.get(u);return code!==undefined?{format:'module',source:code,shortCircuit:true}:next(u,context);}});try{return (await import('../apps/web/src/EstimatePanel.tsx')).EstimatePanel;}finally{hooks.deregister();}}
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
async function until(check:()=>boolean){const deadline=Date.now()+2000;do{render();if(check())return;await tick();}while(Date.now()<deadline);assert.fail('EstimatePanel predicate not reached: '+visible.filter(n=>['h1','h2','p','button','div'].includes(String(n.type))).map(n=>text(n.props.children)).join(' | ').slice(0,2000));}
function field(label:string,tag='input',index=0){const found=visible.filter(node=>node.type==='label'&&text(node.props.children).startsWith(label))[index];const control=found&&nodes(found.props.children).find(node=>node.type===tag);assert.ok(control,`missing ${label} ${index}`);return control;}
function change(label:string,value:string,tag='input',index=0){const node=field(label,tag,index);(node.props.onChange as (e:{target:{value:string}})=>void)({target:{value}});render();}
function submit(node=visible.find(n=>n.type==='form')){assert.ok(node);(node.props.onSubmit as (e:{preventDefault:()=>void})=>void)({preventDefault(){}});}
test('actual estimate UI creates and reviews material packaging/labor in zones, cancel and uncertain save reconcile exactly, historical read-only and no order/stock/cash writes',async()=>{
 const Panel=await loadPanel(),factory=new IDBFactory(),real=await openLocalStore(factory,'estimate-panel');
 await real.updateState(s=>createWorkspace(s,'biz','QA','repair'));const before=await real.exportBackup(3);
 let calls=0,lost=true,dirty=false,busy=false;
 const proxy:LocalStore={...real,saveLocalEstimate:async(input,expected,op)=>{calls++;const result=await real.saveLocalEstimate(input,expected,op);if(lost)throw Error('QA lost acknowledgment');return result;}};
 component=()=>Panel({store:proxy,businessId:'biz',businessName:'QA',demo:false,parentBusy:false,isParentBusy:()=>false,onInteractionState:(d,b)=>{dirty=d;busy=b;}});
 Object.assign(globalThis,{window:{addEventListener(){},removeEventListener(){},confirm(){return true;}}});slots=[];
 try{
  await until(()=>!!button('Новая смета')&&!button('Новая смета')!.props.disabled);
  click('Новая смета');render();assert.equal(dirty,true);const old=visible.find(n=>n.type==='form')!;
  click('Отмена');render();submit(old);assert.equal(calls,0);assert.deepEqual(await real.exportBackup(3),before);
  click('Новая смета');render();change('Название сметы','QA Ремонт');change('Зона','Кухня');change('Название позиции','Плитка');change('Количество по норме','2,4');change('Единица','m2','select');change('Запас','10');change('Размер упаковки','1,5');change('Ставка, ₽','1500');change('Количество в ставке','1,5');
  click('+ Добавить строку');render();change('Вид строки','labor','select',1);change('Зона','Кухня','input',1);change('Название позиции','Укладка','input',1);change('Количество по норме','2,4','input',1);change('Единица','m2','select',1);change('Ставка, ₽','700','input',1);
  assert.ok(has('2,64 м²')&&has('3 м²')&&has('2 упак.')&&has('4 320,00 ₽')&&has('4 680,00 ₽'),'actual summary and per-line package labels');
  assert.equal(visible.filter(n=>n.type==='label'&&text(n.props.children).startsWith('Размер упаковки')).length,1);
  submit(old);assert.equal(calls,0);const form=visible.find(n=>n.type==='form');submit(form);submit(form);await until(()=>!!button('Сверить сохранение')&&!button('Сверить сохранение')!.props.disabled);
  assert.equal(calls,1);assert.equal(busy,true);click('Сверить сохранение');await until(()=>has('Версия уже была сохранена')&&has('Итог сметы')&&!!button('Новая версия из последней'));assert.equal(calls,1);
  const [saved]=await real.listLocalEstimates();assert.equal(saved.result.purchase.amount,468000);assert.equal(saved.result.consumption.amount,432000);assert.equal(saved.revision,0);
  lost=false;click('Новая версия из последней');render();change('Ставка, ₽','');assert.ok(has('Неизвестно'));submit();await until(()=>has('Версия 1 сохранена')&&!!button('Новая версия из последней'));assert.equal(calls,2);
  const versions=await real.readLocalEstimateVersions(saved.id);assert.equal(versions.length,2);assert.deepEqual(versions[0],saved);assert.equal(versions[1].result.purchase.amount,null);assert.equal(versions[1].result.purchase.knownSubtotal,168000);
  change('Версия сметы','0','select');assert.ok(has('Историческая версия')&&has('4 680,00 ₽'));assert.equal(button('Новая версия из последней')?.props.disabled,true);
  const final=await real.exportBackup(4);for(const k of ['orders','orderOperations','directoryRecords','directoryOperations','stockLedgers'] as const)assert.deepEqual(final[k],before[k]);assert.equal(final.costingVersions.length,2);
 }finally{for(const s of slots)s.cleanup?.();Reflect.deleteProperty(globalThis,'window');real.close();}
});
test('actual estimate UI refreshes a replaced historical version even when the latest snapshot is byte-identical',async()=>{
 const Panel=await loadPanel(),factory=new IDBFactory(),real=await openLocalStore(factory,'estimate-history-restore');
 await real.updateState(s=>createWorkspace(s,'biz','QA','repair'));
 const line={id:'w',kind:'labor',zone:'QA',label:'Работа',unit:'hour',quantityMilli:1000,rate:{amount:1000,basisQuantityMilli:1000}} as const;
 const initial={businessId:'biz',id:'estimate',revision:0,name:'QA Старая',lines:[line]},first=await real.saveLocalEstimate(initial,null,'e0');await real.saveLocalEstimate({...initial,revision:1,name:'QA Последняя'},first,'e1');
 const other=await openLocalStore(new IDBFactory(),'other');await other.updateState(s=>createWorkspace(s,'biz','QA','repair'));
 const replacement=await other.saveLocalEstimate({...initial,name:'QA Замена истории'},null,'e0');await other.saveLocalEstimate({...initial,revision:1,name:'QA Последняя'},replacement,'e1');
 const archive=await other.exportBackup(4);other.close();
 let focus=()=>{};Object.assign(globalThis,{window:{addEventListener(type:string,handler:()=>void){if(type==='focus')focus=handler;},removeEventListener(){},confirm(){return true;}}});slots=[];
 component=()=>Panel({store:real,businessId:'biz',businessName:'QA',demo:false,parentBusy:false,isParentBusy:()=>false,onInteractionState(){}});
 try{
  await until(()=>has('QA Последняя')&&!!button('Открыть'));click('Открыть');await until(()=>!!button('Новая версия из последней')&&!button('Новая версия из последней')!.props.disabled);
  change('Версия сметы','0','select');assert.ok(has('QA Старая')&&has('Историческая версия'));
  await real.restoreBackup(archive,await real.previewBackup(archive));focus();await until(()=>has('QA Замена истории')&&has('Историческая версия'));
  assert.equal(has('QA Старая'),false);assert.equal(button('Новая версия из последней')?.props.disabled,true);
  assert.deepEqual(await real.readLocalEstimateVersions('estimate'),[replacement,archive.costingVersions.find(v=>v.opId==='e1')?.snapshot]);
  const peer=await openLocalStore(factory,'estimate-history-restore');try{await peer.restoreBackup(archive,await peer.previewBackup(archive));focus();await until(()=>has('Данные восстановлены в другом окне')&&!has('QA Замена истории'));assert.equal(has('QA Старая'),false);}finally{peer.close();}
 }finally{for(const s of slots)s.cleanup?.();Reflect.deleteProperty(globalThis,'window');real.close();}
});

test('actual lost acknowledgement cannot be proved by same final estimate and operation with a different predecessor after restore',async()=>{
 const Panel=await loadPanel(),factory=new IDBFactory(),real=await openLocalStore(factory,'estimate-ack-restore');
 await real.updateState(s=>createWorkspace(s,'biz','QA','repair'));
 const line={id:'w',kind:'labor',zone:'QA',label:'Работа',unit:'hour',quantityMilli:1000,rate:{amount:1000,basisQuantityMilli:1000}} as const;
 const initial={businessId:'biz',id:'estimate',revision:0,name:'QA История A',lines:[line]},first=await real.saveLocalEstimate(initial,null,'e0');const captured:{attempt?:EstimateAttempt}={};let calls=0;
 const proxy:LocalStore={...real,saveLocalEstimate:async(input,expected,opId)=>{calls++;const snapshot=await real.saveLocalEstimate(input,expected,opId);captured.attempt={input,expected,opId,snapshot};throw Error('QA lost acknowledgment');}};
 component=()=>Panel({store:proxy,businessId:'biz',businessName:'QA',demo:false,parentBusy:false,isParentBusy:()=>false,onInteractionState(){}});
 Object.assign(globalThis,{window:{addEventListener(){},removeEventListener(){},confirm(){return true;}}});slots=[];
 try{
  await until(()=>has('QA История A')&&!!button('Открыть'));click('Открыть');await until(()=>!!button('Новая версия из последней')&&!button('Новая версия из последней')!.props.disabled);
  click('Новая версия из последней');render();change('Название сметы','QA Один результат');submit();await until(()=>!!button('Сверить сохранение')&&!button('Сверить сохранение')!.props.disabled);
  const a=captured.attempt!;assert.ok(a);assert.deepEqual(a.expected,first);assert.equal(calls,1);
  const original=await real.exportBackup(4);assert.equal(estimateReceiptStatus(original,a),'committed');
  assert.equal(estimateReceiptStatus(original,{...a,expected:null}),'conflict');assert.equal(estimateReceiptStatus(original,{...a,opId:'missing'}),'absent');
  assert.equal(estimateReceiptStatus(original,{input:initial,expected:null,opId:'e0',snapshot:first}),'committed');
  assert.equal(estimateReceiptStatus(original,{input:initial,expected:first,opId:'e0',snapshot:first}),'conflict');
  const other=await openLocalStore(new IDBFactory(),'estimate-ack-other');let replacement:typeof original;
  try{
   await other.updateState(s=>createWorkspace(s,'biz','QA','repair'));
   const baseB=await other.saveLocalEstimate({...initial,name:'QA История B'},null,'e0');
   assert.notDeepEqual(baseB,first);assert.deepEqual(await other.saveLocalEstimate(a.input,baseB,a.opId),a.snapshot);replacement=await other.exportBackup(4);
  }finally{other.close();}
  await real.restoreBackup(replacement!,await real.previewBackup(replacement!));const restored=await real.exportBackup(4);
  await assert.rejects(real.saveLocalEstimate(a.input,a.expected,a.opId),/версия сметы изменилась/i);
  click('Сверить сохранение');await until(()=>has('Версия уже была сохранена')||has('Сохранение не подтверждено'));
  assert.equal(estimateReceiptStatus(restored,a),'conflict');assert.equal(has('Версия уже была сохранена'),false);assert.equal(has('Сохранение не подтверждено'),true);
  await until(()=>has('Новая версия сметы')&&button('Сохранить версию')?.props.disabled===true&&has('Версия сметы изменилась'));
  assert.equal(field('Название сметы').props.value,a.snapshot.name);submit();assert.equal(calls,1);assert.deepEqual(await real.exportBackup(4),restored);
 }finally{for(const s of slots)s.cleanup?.();Reflect.deleteProperty(globalThis,'window');real.close();}
});

test('actual estimate export downloads the selected historical XLSX once; retired version callback and restore with same identity produce no file',async()=>{
 const Panel=await loadPanel(),factory=new IDBFactory(),real=await openLocalStore(factory,'estimate-export');
 await real.updateState(s=>createWorkspace(s,'biz','QA','repair'));
 const line={id:'w',kind:'labor',zone:'QA',label:'=Работа',unit:'hour',quantityMilli:1000,rate:{amount:1200,basisQuantityMilli:1000}} as const;
 const initial={businessId:'biz',id:'estimate',revision:0,name:'QA Старая / смета',lines:[line]},first=await real.saveLocalEstimate(initial,null,'e0');await real.saveLocalEstimate({...initial,revision:1,name:'QA Последняя',lines:[{...line,rate:{...line.rate,amount:null}}]},first,'e1');
 const other=await openLocalStore(new IDBFactory(),'estimate-export-other');await other.updateState(s=>createWorkspace(s,'biz','QA','repair'));
 const alternate=await other.saveLocalEstimate({...initial,name:'QA Подмена',lines:[{...line,label:'QA Чужие данные'}]},null,'e0');await other.saveLocalEstimate({...initial,revision:1,name:'QA Последняя',lines:[{...line,rate:{...line.rate,amount:null}}]},alternate,'e1');const replacement=await other.exportBackup(4);other.close();
 const baseline=await real.exportBackup(4);let reads=0,release:()=>void=()=>{},gate=Promise.resolve(),hold=false,businessName='QA';
 const proxy:LocalStore={...real,readLocalEstimateDocumentSnapshot:async(id,revision)=>{reads++;if(hold)await gate;return real.readLocalEstimateDocumentSnapshot(id,revision);}};
 component=()=>Panel({store:proxy,businessId:'biz',businessName,demo:false,parentBusy:false,isParentBusy:()=>false,onInteractionState(){}});
 const blobs:Blob[]=[],downloads:{name:string;href:string}[]=[],oldCreate=URL.createObjectURL,oldRevoke=URL.revokeObjectURL;
 URL.createObjectURL=(blob:Blob)=>{blobs.push(blob);return 'blob:qa-'+blobs.length;};URL.revokeObjectURL=()=>{};
 Object.assign(globalThis,{window:{addEventListener(){},removeEventListener(){},confirm(){return true;}},document:{body:{append(){}},createElement(tag:string){assert.equal(tag,'a');return {href:'',download:'',click(){downloads.push({name:this.download,href:this.href});},remove(){}};}}});slots=[];
 try{
  await until(()=>has('QA Последняя')&&!!button('Открыть'));click('Открыть');await until(()=>!!button('Скачать XLSX')&&!button('Скачать XLSX')!.props.disabled);
  change('Версия сметы','0','select');const stale=button('Скачать XLSX')!;
  change('Версия сметы','1','select');(stale.props.onClick as ()=>void)();await tick();assert.equal(reads,0);assert.equal(downloads.length,0);
  change('Версия сметы','0','select');hold=true;gate=new Promise<void>(ok=>{release=ok;});const current=button('Скачать XLSX')!;const trigger=current.props.onClick as ()=>void;
  trigger();trigger();await until(()=>reads===1);assert.equal(downloads.length,0);release();
  await until(()=>has('XLSX сформирован')&&downloads.length===1);assert.equal(reads,1);assert.match(downloads[0].name,/версия 0\.xlsx$/);assert.equal(blobs[0].type,'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  const book=await openDirectoryXlsx(new Uint8Array(await blobs[0].arrayBuffer()));assert.equal(book.readSheet('Итоги').rows[0][1],first.name);assert.equal(book.readSheet('Итоги').rows[3][1],'0');assert.equal(book.readSheet('Позиции').rows[1][2],line.label);assert.equal(book.readSheet('Позиции').rows[1][13],'12');
  assert.deepEqual(await real.exportBackup(4),baseline);
  hold=true;gate=new Promise<void>(ok=>{release=ok;});click('Скачать XLSX');await until(()=>reads===2);await real.restoreBackup(replacement,await real.previewBackup(replacement));const restored=await real.exportBackup(4);release();
  await until(()=>has('Актуальность сметы не подтверждена')&&has('QA Подмена'));assert.equal(downloads.length,1);assert.deepEqual(await real.exportBackup(4),restored);
  gate=new Promise<void>(ok=>{release=ok;});click('Скачать XLSX');await until(()=>reads===3);
  await real.updateState(s=>({...s,workspace:{...s.workspace!,name:'QA Новое имя бизнеса'}}));businessName='QA Новое имя бизнеса';render();const renamed=await real.exportBackup(4);release();
  await until(()=>has('Скачивание отменено')&&!button('Скачать XLSX')?.props.disabled);assert.equal(downloads.length,1);
  hold=false;click('Скачать XLSX');await until(()=>downloads.length===2&&has('XLSX сформирован'));
  const currentBook=await openDirectoryXlsx(new Uint8Array(await blobs[1].arrayBuffer()));assert.equal(currentBook.readSheet('Итоги').rows[0][1],'QA Подмена');assert.equal(currentBook.readSheet('Итоги').rows[1][1],businessName);
  assert.deepEqual(await real.exportBackup(4),renamed);
 }finally{URL.createObjectURL=oldCreate;URL.revokeObjectURL=oldRevoke;for(const s of slots)s.cleanup?.();Reflect.deleteProperty(globalThis,'window');Reflect.deleteProperty(globalThis,'document');real.close();}
});

test('actual estimate PDF exports verified historical version, rejects retired selection and stale restored document',async()=>{
 const Panel=await loadPanel(),factory=new IDBFactory(),real=await openLocalStore(factory,'estimate-pdf');
 await real.updateState(s=>createWorkspace(s,'biz','QA Мастерская','repair'));
 const line={id:'w',kind:'labor',zone:'Кухня',label:'Укладка',unit:'hour',quantityMilli:1000,rate:{amount:1201,basisQuantityMilli:1000}} as const;
 const initial={businessId:'biz',id:'estimate',revision:0,name:'QA Старая смета',lines:[line]},first=await real.saveLocalEstimate(initial,null,'e0');await real.saveLocalEstimate({...initial,revision:1,name:'QA Последняя',lines:[{...line,rate:{...line.rate,amount:null}}]},first,'e1');
 const other=await openLocalStore(new IDBFactory(),'pdf-other');await other.updateState(s=>createWorkspace(s,'biz','QA Мастерская','repair'));
 const alternate=await other.saveLocalEstimate({...initial,name:'QA Подмена'},null,'e0');await other.saveLocalEstimate({...initial,revision:1,name:'QA Последняя',lines:[{...line,rate:{...line.rate,amount:null}}]},alternate,'e1');const replacement=await other.exportBackup(4);other.close();
 const baseline=await real.exportBackup(4);let reads=0,release:()=>void=()=>{},gate=Promise.resolve(),hold=false,businessName='QA Мастерская';
 const proxy:LocalStore={...real,readLocalEstimateDocumentSnapshot:async(id,revision)=>{reads++;if(hold)await gate;return real.readLocalEstimateDocumentSnapshot(id,revision);}};
 component=()=>Panel({store:proxy,businessId:'biz',businessName,demo:false,parentBusy:false,isParentBusy:()=>false,onInteractionState(){}});
 const blobs:Blob[]=[],downloads:{name:string;href:string}[]=[],oldCreate=URL.createObjectURL,oldRevoke=URL.revokeObjectURL,oldFetch=globalThis.fetch;
 URL.createObjectURL=(blob:Blob)=>{blobs.push(blob);return 'blob:qa-'+blobs.length;};URL.revokeObjectURL=()=>{};
 globalThis.fetch=async input=>{assert.match(String(input),/NotoSans-Regular\.ttf$/);return new Response(await readFile(new URL('../apps/web/src/assets/NotoSans-Regular.ttf',import.meta.url)));};
 Object.assign(globalThis,{window:{atob:globalThis.atob,btoa:globalThis.btoa,addEventListener(){},removeEventListener(){},confirm(){return true;}},document:{body:{append(){}},createElement(tag:string){assert.equal(tag,'a');return {href:'',download:'',click(){downloads.push({name:this.download,href:this.href});},remove(){}};}}});slots=[];
 try{
  await until(()=>has('QA Последняя')&&!!button('Открыть'));click('Открыть');await until(()=>!!button('Скачать XLSX')&&!button('Скачать XLSX')!.props.disabled);
  assert.ok(button('Скачать PDF'),'Separate real PDF download must be present in saved estimate panel.');
  change('Версия сметы','0','select');const stale=button('Скачать PDF')!;
  change('Версия сметы','1','select');(stale.props.onClick as ()=>void)();await tick();assert.equal(reads,0);assert.equal(downloads.length,0);
  change('Версия сметы','0','select');hold=true;gate=new Promise<void>(ok=>{release=ok;});const trigger=button('Скачать PDF')!.props.onClick as ()=>void;
  trigger();trigger();await until(()=>reads===1);assert.equal(downloads.length,0);release();
  await until(()=>has('PDF сформирован: версия 0')&&downloads.length===1);assert.equal(reads,1);assert.equal(downloads[0].name,'QA Старая смета — версия 0.pdf');assert.equal(blobs[0].type,'application/pdf');assert.match(Buffer.from(await blobs[0].arrayBuffer()).toString('latin1'),/^%PDF-/);
  assert.deepEqual(await real.exportBackup(4),baseline);
  gate=new Promise<void>(ok=>{release=ok;});click('Скачать PDF');await until(()=>reads===2);await real.restoreBackup(replacement,await real.previewBackup(replacement));const restored=await real.exportBackup(4);release();
  await until(()=>has('Актуальность сметы не подтверждена')&&has('QA Подмена'));assert.equal(downloads.length,1);assert.deepEqual(await real.exportBackup(4),restored);
  gate=new Promise<void>(ok=>{release=ok;});click('Скачать PDF');await until(()=>reads===3);await real.updateState(s=>({...s,workspace:{...s.workspace!,name:'QA Изменённое имя'}}));businessName='QA Изменённое имя';render();const renamed=await real.exportBackup(4);release();
  await until(()=>has('Скачивание отменено')&&!button('Скачать PDF')?.props.disabled);assert.equal(downloads.length,1);assert.deepEqual(await real.exportBackup(4),renamed);
 }finally{URL.createObjectURL=oldCreate;URL.revokeObjectURL=oldRevoke;globalThis.fetch=oldFetch;for(const s of slots)s.cleanup?.();Reflect.deleteProperty(globalThis,'window');Reflect.deleteProperty(globalThis,'document');real.close();}
});

test('actual estimate print requests only verified selected history, rejects stale selection/restore/name, and makes no writes',async()=>{
 const {fakePrintWindow}=await import('./print-window.ts');
 const Panel=await loadPanel(),factory=new IDBFactory(),real=await openLocalStore(factory,'estimate-print');
 await real.updateState(s=>createWorkspace(s,'biz','QA Мастерская','repair'));
 const line={id:'w',kind:'labor',zone:'Кухня',label:'<b>Укладка</b>',unit:'hour',quantityMilli:1000,rate:{amount:1201,basisQuantityMilli:1000}} as const;
 const initial={businessId:'biz',id:'estimate',revision:0,name:'QA Старая смета',lines:[line]},first=await real.saveLocalEstimate(initial,null,'e0');await real.saveLocalEstimate({...initial,revision:1,name:'QA Последняя',lines:[{...line,rate:{...line.rate,amount:null}}]},first,'e1');
 const other=await openLocalStore(new IDBFactory(),'print-other');await other.updateState(s=>createWorkspace(s,'biz','QA Мастерская','repair'));
 const alternate=await other.saveLocalEstimate({...initial,name:'QA Подмена'},null,'e0');await other.saveLocalEstimate({...initial,revision:1,name:'QA Последняя',lines:[{...line,rate:{...line.rate,amount:null}}]},alternate,'e1');const replacement=await other.exportBackup(4);other.close();
 const baseline=await real.exportBackup(4);let reads=0,release:()=>void=()=>{},gate=Promise.resolve(),hold=false,businessName='QA Мастерская';
 const proxy:LocalStore={...real,readLocalEstimateDocumentSnapshot:async(id,revision)=>{reads++;if(hold)await gate;return real.readLocalEstimateDocumentSnapshot(id,revision);}};
 component=()=>Panel({store:proxy,businessId:'biz',businessName,demo:false,parentBusy:false,isParentBusy:()=>false,onInteractionState(){}});
 const host=fakePrintWindow();Object.assign(globalThis,{window:host.window});slots=[];
 try{
  await until(()=>has('QA Последняя')&&!!button('Открыть'));click('Открыть');await until(()=>!!button('Скачать PDF')&&!button('Скачать PDF')!.props.disabled);
  assert.ok(button('Печать'),'Separate print action must exist; not the PDF download.');
  change('Версия сметы','0','select');const stale=button('Печать')!;
  change('Версия сметы','1','select');(stale.props.onClick as ()=>void)();await tick();assert.equal(reads,0);assert.equal(host.frames.length,0);
  change('Версия сметы','0','select');hold=true;gate=new Promise<void>(ok=>{release=ok;});const trigger=button('Печать')!.props.onClick as ()=>void;
  trigger();trigger();await until(()=>reads===1);assert.equal(host.frames.length,0);release();
  await until(()=>has('Печать запрошена')&&host.frames.length===1);assert.equal(reads,1);assert.equal(host.frames[0].printCalls,1);
  const print=host.text(host.frames[0].target.body);assert.match(print,/QA Старая смета/);assert.match(print,/Версия 0/);assert.match(print,/12,01 ₽/);assert.match(print,/<b>Укладка<\/b>/);assert.doesNotMatch(print,/QA Последняя/);
  assert.deepEqual(await real.exportBackup(4),baseline);
  gate=new Promise<void>(ok=>{release=ok;});click('Печать');await until(()=>reads===2);await real.restoreBackup(replacement,await real.previewBackup(replacement));const restored=await real.exportBackup(4);release();
  await until(()=>has('Актуальность сметы не подтверждена')&&has('QA Подмена'));assert.equal(host.frames.length,1);assert.deepEqual(await real.exportBackup(4),restored);
  gate=new Promise<void>(ok=>{release=ok;});click('Печать');await until(()=>reads===3);await real.updateState(s=>({...s,workspace:{...s.workspace!,name:'QA Изменённое имя'}}));businessName='QA Изменённое имя';render();const renamed=await real.exportBackup(4);release();
  await until(()=>has('Печать отменена')&&!button('Печать')?.props.disabled);assert.equal(host.frames.length,1);assert.deepEqual(await real.exportBackup(4),renamed);
  hold=false;click('Печать');await until(()=>host.frames.length===2&&has('Печать запрошена'));assert.match(host.text(host.frames[1].target.body),/QA Подмена/);assert.match(host.text(host.frames[1].target.body),/QA Изменённое имя/);
  assert.deepEqual(await real.exportBackup(4),renamed);
  host.failPrint();click('Печать');await until(()=>has('Печать недоступна')&&host.frames.length===3);assert.equal(host.frames[2].printCalls,0);assert.equal(host.frames[2].removed,1);assert.equal(has('Печать запрошена'),false);assert.deepEqual(await real.exportBackup(4),renamed);
 }finally{for(const s of slots)s.cleanup?.();Reflect.deleteProperty(globalThis,'window');real.close();}
});

test('existing estimate XLSX pending readonly proof cannot revive across business-name A→B→A',async()=>{
 const Panel=await loadPanel(),real=await openLocalStore(new IDBFactory(),'estimate-name-roundtrip');await real.updateState(s=>createWorkspace(s,'biz','QA A','repair'));
 await real.saveLocalEstimate({businessId:'biz',id:'estimate',revision:0,name:'QA Смета',lines:[{id:'w',kind:'labor',zone:'QA',label:'Работа',unit:'hour',quantityMilli:1000,rate:{amount:1000,basisQuantityMilli:1000}}]},null,'create');
 let reads=0,release:()=>void=()=>{},businessName='QA A';const gate=new Promise<void>(ok=>{release=ok;});const proxy:LocalStore={...real,readLocalEstimateDocumentSnapshot:async(id,revision)=>{reads++;await gate;return real.readLocalEstimateDocumentSnapshot(id,revision);}};
 component=()=>Panel({store:proxy,businessId:'biz',businessName,demo:false,parentBusy:false,isParentBusy:()=>false,onInteractionState(){}});
 const downloads:string[]=[],oldCreate=URL.createObjectURL,oldRevoke=URL.revokeObjectURL;URL.createObjectURL=()=> 'blob:qa';URL.revokeObjectURL=()=>{};
 Object.assign(globalThis,{window:{addEventListener(){},removeEventListener(){},confirm(){return true;}},document:{body:{append(){}},createElement(){return {href:'',download:'',click(){downloads.push(this.download);},remove(){}};}}});slots=[];
 try{await until(()=>has('QA Смета')&&!!button('Открыть'));click('Открыть');await until(()=>!!button('Скачать XLSX')&&!button('Скачать XLSX')!.props.disabled);click('Скачать XLSX');await until(()=>reads===1);
  await real.updateState(s=>({...s,workspace:{...s.workspace!,name:'QA B'}}));businessName='QA B';render();await real.updateState(s=>({...s,workspace:{...s.workspace!,name:'QA A'}}));businessName='QA A';render();release();await until(()=>!button('Скачать XLSX')?.props.disabled);assert.equal(downloads.length,0);assert.ok(has('Скачивание отменено'));
 }finally{URL.createObjectURL=oldCreate;URL.revokeObjectURL=oldRevoke;for(const s of slots)s.cleanup?.();Reflect.deleteProperty(globalThis,'window');Reflect.deleteProperty(globalThis,'document');real.close();}
});

test('actual estimate CSV selected history, duplicate/retired actions, restore and roundtrip scope no stale bytes',async()=>{
 const Panel=await loadPanel(),real=await openLocalStore(new IDBFactory(),'estimate-csv'),other=await openLocalStore(new IDBFactory(),'estimate-csv-other');await real.updateState(s=>createWorkspace(s,'biz','QA','repair'));await other.updateState(s=>createWorkspace(s,'biz','QA','repair'));
 const input={businessId:'biz',id:'0007',revision:0,name:'QA Старая смета',lines:[{id:'tile',kind:'material',zone:'=Кухня',label:'+Плитка',unit:'m2',quantityMilli:2400,reserveBasisPoints:1000,packageQuantityMilli:1500,rate:{amount:150000,basisQuantityMilli:1500}},{id:'work',kind:'labor',zone:'=Кухня',label:'@Укладка',unit:'m2',quantityMilli:2400,rate:{amount:70000,basisQuantityMilli:1000}}]} as const;
 const first=await real.saveLocalEstimate(input,null,'e0'),alternate=await other.saveLocalEstimate({...input,name:'QA Подмена'},null,'e0');await real.saveLocalEstimate({...input,revision:1,name:'QA Последняя'},first,'e1');await other.saveLocalEstimate({...input,revision:1,name:'QA Последняя'},alternate,'e1');const baseline=await real.exportBackup(4),replacement=await other.exportBackup(4);
 let reads=0,release:()=>void=()=>{},gate=Promise.resolve(),hold=false,businessName='QA',demo=false;const proxy:LocalStore={...real,readLocalEstimateDocumentSnapshot:async(id,revision)=>{reads++;if(hold)await gate;return real.readLocalEstimateDocumentSnapshot(id,revision);}};
 component=()=>Panel({store:proxy,businessId:'biz',businessName,demo,parentBusy:false,isParentBusy:()=>false,onInteractionState(){}});
 const blobs:Blob[]=[],downloads:string[]=[],oldCreate=URL.createObjectURL,oldRevoke=URL.revokeObjectURL;URL.createObjectURL=(blob:Blob)=>{blobs.push(blob);return 'blob:qa';};URL.revokeObjectURL=()=>{};
 Object.assign(globalThis,{window:{addEventListener(){},removeEventListener(){},confirm(){return true;}},document:{body:{append(){}},createElement(){return {href:'',download:'',click(){downloads.push(this.download);},remove(){}};}}});slots=[];
 try{
  await until(()=>has('QA Последняя')&&!!button('Открыть'));click('Открыть');await until(()=>!!button('Скачать XLSX')&&!button('Скачать XLSX')!.props.disabled);assert.ok(button('Скачать CSV'),'Real estimate CSV action must exist');change('Версия сметы','0','select');const retired=button('Скачать CSV')!.props.onClick as ()=>void;change('Версия сметы','1','select');retired();await tick();assert.equal(reads,0);
  change('Версия сметы','0','select');const trigger=button('Скачать CSV')!.props.onClick as ()=>void;trigger();trigger();await until(()=>downloads.length===1&&has('CSV сформирован'));assert.equal(reads,1);assert.match(downloads[0],/QA Старая смета.*версия 0\.csv/);assert.equal(blobs[0].type,'text/csv;charset=utf-8');const data=await blobs[0].text();assert.match(data,/"'0007"/);assert.match(data,/"'\+Плитка";"м²";2,4;10,00;2,64;1,5;2;3;1500,00;1,5;2640,00;3000,00/);assert.match(data,/Итог сметы \(закупка \+ работы\)";4320,00;4320,00;4680,00;4680,00;0/);assert.deepEqual(await real.exportBackup(4),baseline);
  hold=true;gate=new Promise<void>(ok=>{release=ok;});click('Скачать CSV');await until(()=>reads===2);businessName='QA временно';render();businessName='QA';render();release();await until(()=>!button('Скачать CSV')?.props.disabled);assert.equal(downloads.length,1);
  (trigger)();await tick();assert.equal(reads,2,'retired same scope callback');
  gate=new Promise<void>(ok=>{release=ok;});click('Скачать CSV');await until(()=>reads===3);await real.restoreBackup(replacement,await real.previewBackup(replacement));const restored=await real.exportBackup(4);release();await until(()=>has('Актуальность сметы не подтверждена')&&has('QA Подмена'));assert.equal(downloads.length,1);assert.deepEqual(await real.exportBackup(4),restored);
  hold=false;click('Скачать CSV');await until(()=>downloads.length===2&&has('CSV сформирован'));assert.match(downloads[1],/QA Подмена/);assert.deepEqual(await real.exportBackup(4),restored);demo=true;render();assert.ok(!button('Скачать CSV'));
 }finally{URL.createObjectURL=oldCreate;URL.revokeObjectURL=oldRevoke;for(const s of slots)s.cleanup?.();Reflect.deleteProperty(globalThis,'window');Reflect.deleteProperty(globalThis,'document');real.close();other.close();}
});

test('actual saved estimate preview and print/CSV pin current branding, rejecting a changed template or retired context',async()=>{
 const {fakePrintWindow}=await import('./print-window.ts'),{documentLogo,defaultDocumentTemplate,documentTemplateDraft,documentTemplate}=await import('../packages/domain/src/document-template.ts'),Panel=await loadPanel(),factory=new IDBFactory(),real=await openLocalStore(factory,'estimate-brand'),peer=await openLocalStore(factory,'estimate-brand');
 await real.updateState(s=>createWorkspace(s,'biz','QA','repair'));await real.saveLocalEstimate({businessId:'biz',id:'estimate',revision:0,name:'QA Смета',lines:[{id:'one',kind:'labor',zone:'QA',label:'Работа',unit:'hour',quantityMilli:1000,rate:{amount:1200,basisQuantityMilli:1000}}]},null,'estimate');
 const base=defaultDocumentTemplate('biz'),empty=documentTemplateDraft(base),draft={...empty,logo:documentLogo('image/png','iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR4nGOQs4n6/5+BAYxAxH8APuIHruq2P/cAAAAASUVORK5CYII='),accent:'#226644',requisites:'ИНН QA',documents:{...empty.documents,estimate:{subtitle:'=QA Смета',extra:'Условия сметы'}}};let template=documentTemplate((await real.saveLocalDocumentTemplate(base,draft)).state.workspace!),updated=template;
 const host=fakePrintWindow(),blobs:Blob[]=[],oldCreate=URL.createObjectURL,oldRevoke=URL.revokeObjectURL;let reads=0,changes=0,downloads=0,hold=false,release=()=>{},gate=Promise.resolve();
 const proxy:LocalStore={...real,readLocalEstimateDocumentSnapshot:async(id,revision)=>{reads++;if(hold)await gate;return real.readLocalEstimateDocumentSnapshot(id,revision);}};
 URL.createObjectURL=value=>{blobs.push(value as Blob);return 'blob:qa';};URL.revokeObjectURL=()=>{};Object.assign(globalThis,{window:host.window,document:{body:{append(){}},createElement(tag:string){assert.equal(tag,'a');return {href:'',download:'',click(){downloads++;},remove(){}};}}});slots=[];
 component=()=>Panel({store:proxy,businessId:'biz',businessName:'QA',documentTemplate:template,demo:false,parentBusy:false,isParentBusy:()=>false,onInteractionState(){},onWorkspaceChanged(){changes++;template=updated;}});
 try{
  await until(()=>has('QA Смета')&&!!button('Открыть'));click('Открыть');await until(()=>has('Версия оформления: 1')&&!!button('Печать'));assert.ok(visible.some(n=>n.type==='img'&&(n.props.src as string).startsWith('data:image/png;base64,')));
  const save=visible.find(n=>typeof n.type==='function'&&n.type.name==='PlanningSaveControl');assert.ok(save);const args=save.props.input as import('../apps/web/src/saved-report-document.ts').PlanningDocument;assert.equal(args.kind,'estimate');if(args.kind==='estimate'){assert.equal(args.document.estimate.revision,0);assert.equal(args.document.template?.revision,1);}const lease=(save.props.begin as ()=>{valid():boolean;end():void}|null)();assert.ok(lease);assert.ok(lease.valid());render();assert.ok(button('Печать')?.props.disabled);lease.end();render();
  host.holdLogo();click('Печать');await until(()=>host.logoDecodes()===1);assert.equal(reads,0);updated=documentTemplate((await peer.saveLocalDocumentTemplate(template,{...draft,requisites:'ИНН новый'})).state.workspace!);const changed=await real.exportBackup(4);host.releaseLogo();await until(()=>changes===1&&has('Версия оформления: 2')&&has('Актуальность сметы не подтверждена')&&!button('Печать')?.props.disabled);assert.equal(host.frames.length,0);assert.equal(reads,1);
  click('Печать');await until(()=>host.frames[0]?.printCalls===1&&has('Печать запрошена'));assert.equal(reads,2);assert.ok(host.frames[0].target.body.children.some(e=>e.tag==='img'&&e.complete&&e.src?.startsWith('data:image/png')));assert.match(host.text(host.frames[0].target.body),/Версия оформления: 2/);assert.match(host.text(host.frames[0].target.body),/ИНН новый/);
  click('Скачать CSV');await until(()=>downloads===1&&has('CSV сформирован'));assert.match(await blobs[0].text(),/"Версия оформления";2/);assert.match(await blobs[0].text(),/"'=QA Смета"/);assert.deepEqual(await real.exportBackup(4),changed);
  hold=true;gate=new Promise<void>(ok=>{release=ok;});const count=reads;click('Скачать CSV');await until(()=>reads===count+1);template=documentTemplate(changed.state.workspace!,1);render();template=updated;render();release();hold=false;await until(()=>has('Скачивание отменено')&&!button('Скачать CSV')?.props.disabled);assert.equal(downloads,1);assert.deepEqual(await real.exportBackup(4),changed);
 }finally{host.releaseLogo();release();URL.createObjectURL=oldCreate;URL.revokeObjectURL=oldRevoke;for(const s of slots)s.cleanup?.();Reflect.deleteProperty(globalThis,'window');Reflect.deleteProperty(globalThis,'document');real.close();peer.close();}
});

test('existing Documents route opens saved historical list and returns to estimates without writes',async()=>{
 const Panel=await loadPanel(),real=await openLocalStore(new IDBFactory(),'history-route');await real.updateState(s=>createWorkspace(s,'biz','QA','retail'));const before=await real.exportBackup(3);Object.assign(globalThis,{window:{addEventListener(){},removeEventListener(){},confirm(){return true;}}});slots=[];component=()=>Panel({store:real,businessId:'biz',businessName:'QA',demo:false,parentBusy:false,isParentBusy:()=>false,onInteractionState(){}});
 try{await until(()=>!!button('Сохранённые документы')&&!button('Сохранённые документы')!.props.disabled);click('Сохранённые документы');render();const saved=visible.find(n=>typeof n.type==='function'&&n.type.name==='SavedDocumentsPanel');assert.ok(saved);assert.equal(saved.props.store,real);assert.equal(saved.props.businessId,'biz');(saved.props.onBack as ()=>void)();render();assert.ok(button('Новая смета'));assert.deepEqual(await real.exportBackup(3),before);}finally{for(const s of slots)s.cleanup?.();Reflect.deleteProperty(globalThis,'window');real.close();}
});
