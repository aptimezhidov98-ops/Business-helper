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
import {defaultDocumentTemplate,documentTemplateDraft,documentTemplate,documentLogo} from '../packages/domain/src/document-template.ts';
import {buildOrderDocument} from '../apps/web/src/order-document.ts';
import {openDirectoryXlsx} from '../apps/web/src/directory-xlsx.ts';
import {readPdfText} from './pdf-text.ts';
import {fakePrintWindow} from './print-window.ts';
async function loadPanel(){const url=new URL('../apps/web/src/SavedDocumentsPanel.tsx',import.meta.url),{code}=await transformWithOxc(await readFile(url,'utf8'),fileURLToPath(url),{jsx:{runtime:'automatic'}});const hooks=registerHooks({resolve(specifier,ctx,next){return ctx.parentURL===url.href&&specifier==='react'?{url:import.meta.url,shortCircuit:true}:next(specifier,ctx);},load(u,ctx,next){return u===url.href?{format:'module',source:code,shortCircuit:true}:next(u,ctx);}});try{return (await import('../apps/web/src/SavedDocumentsPanel.tsx')).SavedDocumentsPanel;}finally{hooks.deregister();}}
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

test('actual history panel renders and exports frozen source and template after changes; no stale historical output on A→B→A',async()=>{
 const Panel=await loadPanel(),f=new IDBFactory(),real=await openLocalStore(f,'saved-panel'),peer=await openLocalStore(f,'saved-panel');await real.updateState(w=>createWorkspace(w,'biz','QA Старое имя','retail'));
 const base=defaultDocumentTemplate('biz'),draft={...documentTemplateDraft(base),logo:documentLogo('image/png','iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR4nGOQs4n6/5+BAYxAxH8APuIHruq2P/cAAAAASUVORK5CYII='),accent:'#226644',requisites:'ИНН старый'},template=documentTemplate((await real.saveLocalDocumentTemplate(base,draft)).state.workspace!);
 const order=await real.createLocalOrder({businessId:'biz',id:'order',title:'QA Старый заказ',notes:'PRIVATE',lines:[{id:'one',label:'Работа',unit:'piece',quantityMilli:1000,unitPrice:1200,unitCost:73123}]},'create');await real.saveLocalOrderDocument(buildOrderDocument(order,{businessId:'biz',businessName:'QA Старое имя',demo:false,template},'invoice'),'=Старое примечание','doc');
 await peer.applyLocalOrder({businessId:'biz',orderId:'order',expectedRevision:0,opId:'edit',action:{type:'set_details',title:'QA Новый заказ',dueDate:null,notes:'PRIVATE',clientId:null}});await peer.saveLocalDocumentTemplate(template,{...draft,logo:null,requisites:'ИНН новый'});await peer.updateState(w=>({...w,workspace:{...w.workspace!,name:'QA Новое имя'}}));const before=await real.exportBackup(3);
 let scopeId='biz',reads=0,hold=false,release=()=>{},gate=Promise.resolve(),parentBusy=false;const proxy:LocalStore={...real,readLocalSavedDocument:async id=>{reads++;if(hold)await gate;return real.readLocalSavedDocument(id);}};
 const host=fakePrintWindow(),blobs:Blob[]=[],names:string[]=[],oldCreate=URL.createObjectURL,oldRevoke=URL.revokeObjectURL,oldFetch=globalThis.fetch;URL.createObjectURL=value=>{blobs.push(value as Blob);return 'blob:qa';};URL.revokeObjectURL=()=>{};globalThis.fetch=async input=>{assert.match(String(input),/NotoSans-Regular\.ttf$/);return new Response(await readFile(new URL('../apps/web/src/assets/NotoSans-Regular.ttf',import.meta.url)));};
 Object.assign(globalThis,{window:{...host.window,atob:globalThis.atob,btoa:globalThis.btoa},document:{body:{append(){}},createElement(tag:string){assert.equal(tag,'a');return {href:'',download:'',click(){names.push(this.download);},remove(){}};}}});slots=[];component=()=>Panel({store:proxy,businessId:scopeId,demo:false,parentBusy,isParentBusy:()=>parentBusy,onBack(){}});
 try{
  await until(()=>!!button('Открыть')&&!button('Открыть')?.props.disabled);click('Открыть');await until(()=>has('QA Старый заказ')&&has('Сохранённая версия: 1')&&!!button('Скачать PDF'));assert.ok(has('ИНН старый')&&has('QA Старое имя')&&has('Историческая копия'));assert.ok(!has('QA Новый заказ')&&!has('ИНН новый')&&!has('PRIVATE'));assert.ok(visible.some(n=>n.type==='img'&&(n.props.src as string).startsWith('data:image/png;base64,')));
  click('Скачать PDF');await until(()=>names.length===1&&has('PDF сформирован'));assert.match(names[0],/сохранённая версия 1\.pdf$/);const pdf=new Uint8Array(await blobs[0].arrayBuffer());assert.match(readPdfText(pdf).text,/QA Старый заказ/);assert.ok(Buffer.from(pdf).includes(Buffer.from('/I0 Do')));
  click('Скачать XLSX');await until(()=>names.length===2&&has('XLSX сформирован'));assert.ok((await openDirectoryXlsx(new Uint8Array(await blobs[1].arrayBuffer()))).readSheet('Итоги').rows.some(r=>r[0]==='Примечание продавца'&&r[1]==='=Старое примечание'));
  click('Скачать CSV');await until(()=>names.length===3&&has('CSV сформирован'));assert.match(await blobs[2].text(),/"'=Старое примечание"/);host.holdLogo();const count=reads;click('Печать');await until(()=>host.logoDecodes()===1);assert.equal(reads,count);host.releaseLogo();await until(()=>host.frames[0]?.printCalls===1&&has('Печать исторического документа'));assert.match(host.text(host.frames[0].target.body),/QA Старый заказ/);assert.ok(host.frames[0].target.body.children.some(e=>e.tag==='img'&&e.complete));assert.deepEqual(await real.exportBackup(3),before);
  hold=true;gate=new Promise<void>(ok=>{release=ok;});const count2=reads;click('Скачать CSV');await until(()=>reads===count2+1);scopeId='other';render();scopeId='biz';render();release();hold=false;await until(()=>!!button('Открыть')&&!button('Открыть')?.props.disabled);assert.equal(names.length,3);assert.deepEqual(await real.exportBackup(3),before);
 }finally{host.releaseLogo();release();URL.createObjectURL=oldCreate;URL.revokeObjectURL=oldRevoke;globalThis.fetch=oldFetch;for(const s of slots)s.cleanup?.();Reflect.deleteProperty(globalThis,'window');Reflect.deleteProperty(globalThis,'document');real.close();peer.close();}
});

import {purchaseFixture} from './purchase-fixture.ts';
import {readFinanceDocument,documentFromObservation} from '../apps/web/src/finance-document.ts';
import {readPurchaseDocument} from '../apps/web/src/purchase-document.ts';
import type {PlanningDocument} from '../apps/web/src/saved-report-document.ts';
test('central historical list opens all three planning types and exports each real file with saved version markers',async()=>{
 const Panel=await loadPanel(),f=await purchaseFixture();
 const estimate=await f.s.saveLocalEstimate({businessId:'biz',id:'estimate',revision:0,name:'QA Смета',lines:[{id:'m',kind:'material',zone:'Кухня',label:'Плитка',unit:'m2',quantityMilli:2400,reserveBasisPoints:1000,packageQuantityMilli:1500,rate:{amount:150000,basisQuantityMilli:1500}}]},null,'estimate');
 const inputs:PlanningDocument[]=[{kind:'estimate',document:{estimate,businessName:'QA Закупка'}},{kind:'finance',document:await readFinanceDocument(f.s,'biz','QA Закупка')},{kind:'purchase',document:await readPurchaseDocument(f.s,'biz','QA Закупка')}];
 for(const input of inputs)await f.s.saveLocalPlanningDocument(input,'=История QA','hist-'+input.kind);
 const journal=await f.s.readLocalCashJournal();
 await f.s.applyLocalCashMovement({businessId:'biz',expectedRevision:journal.revision,generation:journal.generation,opId:'qa-recorded',action:{kind:'income',date:'2027-01-03',amount:70000,account:'Банк',method:'cash',category:'QA',source:'',note:'PRIVATE CASH'}});
 const recorded=documentFromObservation(await f.s.readLocalFinanceCashObservation({from:'2027-01-03',to:'2027-01-03'}));
 await f.s.saveLocalPlanningDocument({kind:'finance',document:recorded},'=История QA','hist-recorded');
 await f.s.applyLocalCashMovement({businessId:'biz',expectedRevision:journal.revision+1,generation:journal.generation,opId:'qa-later',action:{kind:'expense',date:'2027-01-03',amount:10000,account:'Банк',method:'cash',category:'QA',source:'',note:''}});
 await f.intake();const before=await f.s.exportBackup(4);
 const host=fakePrintWindow(),blobs:Blob[]=[],names:string[]=[],oldCreate=URL.createObjectURL,oldRevoke=URL.revokeObjectURL,oldFetch=globalThis.fetch;URL.createObjectURL=value=>{blobs.push(value as Blob);return 'blob:qa';};URL.revokeObjectURL=()=>{};globalThis.fetch=async()=>new Response(await readFile(new URL('../apps/web/src/assets/NotoSans-Regular.ttf',import.meta.url)));
 Object.assign(globalThis,{window:{...host.window,atob:globalThis.atob,btoa:globalThis.btoa},document:{body:{append(){}},createElement(tag:string){assert.equal(tag,'a');return {href:'',download:'',click(){names.push(this.download);},remove(){}};}}});slots=[];component=()=>Panel({store:f.s,businessId:'biz',demo:false,parentBusy:false,isParentBusy:()=>false,onBack(){}});
 try{
  for(const kind of ['estimate','finance','purchase','recorded'] as const){
   await until(()=>visible.some(n=>n.props['aria-label']==='Открыть сохранённую версию hist-'+kind));
   const open=visible.find(n=>n.props['aria-label']==='Открыть сохранённую версию hist-'+kind)!;(open.props.onClick as ()=>void)();
   await until(()=>has('Примечание продавца: =История QA')&&!!button('Скачать PDF'));
   const start=blobs.length;
   click('Скачать PDF');await until(()=>names.length===start+1&&has('PDF сформирован'));assert.match(readPdfText(new Uint8Array(await blobs[start].arrayBuffer())).text,/История QA/);
   click('Скачать XLSX');await until(()=>names.length===start+2&&has('XLSX сформирован'));assert.ok((await openDirectoryXlsx(new Uint8Array(await blobs[start+1].arrayBuffer()))).readSheet('Итоги').rows.some(r=>r[0]==='Примечание продавца'&&r[1]==='=История QA'));
   click('Скачать CSV');await until(()=>names.length===start+3&&has('CSV сформирован'));assert.match(await blobs[start+2].text(),/"'=История QA"/);
   const count=host.frames.length;click('Печать');await until(()=>host.frames.length===count+1&&has('Печать исторического документа'));assert.match(host.text(host.frames[count].target.body),/История QA/);
   assert.equal(host.frames[count].printCalls,1);
   if(kind==='recorded'){assert.match(host.text(host.frames[count].target.body),/700,00 ₽/);assert.doesNotMatch(host.text(host.frames[count].target.body),/PRIVATE CASH/);const archived=await openDirectoryXlsx(new Uint8Array(await blobs[start+1].arrayBuffer()));assert.ok(archived.readSheet('Движения').rows.some(r=>r.includes('qa-recorded')&&r.at(-1)==='700'));assert.ok(!archived.readSheet('Движения').rows.some(r=>r.includes('qa-later')));}
   click('К списку версий');
  }
  assert.equal(names.length,12);assert.deepEqual(await f.s.exportBackup(4),before);
 }finally{URL.createObjectURL=oldCreate;URL.revokeObjectURL=oldRevoke;globalThis.fetch=oldFetch;for(const s of slots)s.cleanup?.();Reflect.deleteProperty(globalThis,'window');Reflect.deleteProperty(globalThis,'document');f.s.close();f.peer.close();}
});

async function loadSaveControl(){const url=new URL('../apps/web/src/PlanningSaveControl.tsx',import.meta.url),{code}=await transformWithOxc(await readFile(url,'utf8'),fileURLToPath(url),{jsx:{runtime:'automatic'}});const hooks=registerHooks({resolve(specifier,ctx,next){return ctx.parentURL===url.href&&specifier==='react'?{url:import.meta.url,shortCircuit:true}:next(specifier,ctx);},load(u,ctx,next){return u===url.href?{format:'module',source:code,shortCircuit:true}:next(u,ctx);}});try{return (await import('../apps/web/src/PlanningSaveControl.tsx')).PlanningSaveControl;}finally{hooks.deregister();}}
test('real shared planning Save control verifies legacy and recorded versions after lost ack, never writes when reviewing and retires stale callbacks',async()=>{
 const Control=await loadSaveControl();for(const recorded of [false,true]){
 const f=await purchaseFixture(),document=recorded?documentFromObservation(await f.s.readLocalFinanceCashObservation({from:null,to:null})):await readFinanceDocument(f.s,'biz','QA Закупка'),input={kind:'finance' as const,document};
 let calls=0,reads=0,operation='',failRead=true,scope='biz',lease=0,selection={};
 const proxy:LocalStore={...f.s,saveLocalPlanningDocument:async(doc,note,id)=>{calls++;operation=id;await f.s.saveLocalPlanningDocument(doc,note,id);throw new Error('QA lost ack');},readLocalSavedDocument:async(id)=>{reads++;assert.equal(id,operation);if(failRead)throw Error('QA read unavailable');return f.s.readLocalSavedDocument(id);}};
 slots=[];component=()=>Control({store:proxy,selection,scope,input,disabled:false,begin(){const token=++lease;return {valid:()=>lease===token,end(){}};}});
 try{
  render();render();const area=visible.find(n=>n.type==='textarea')!;(area.props.onChange as (e:unknown)=>void)({target:{value:'=QA'}});render();
  const stale=button('Сохранить версию')!.props.onClick as ()=>void;click('Сохранить версию');await until(()=>!!button('Проверить сохранение')&&!button('Проверить сохранение')?.props.disabled);assert.equal(calls,1);assert.equal(reads,1);
  failRead=false;click('Проверить сохранение');await until(()=>has('Сохранённая версия 1 подтверждена'));assert.equal(calls,1);assert.equal(reads,2);assert.equal((await f.s.listLocalSavedDocuments()).length,1);assert.ok(button('Сохранить версию')?.props.disabled);
  scope='other';render();render();scope='biz';render();render();stale();await tick();assert.equal(calls,1);assert.equal((await f.s.listLocalSavedDocuments()).length,1);
 }finally{for(const s of slots)s.cleanup?.();f.s.close();f.peer.close();}
 }
});
