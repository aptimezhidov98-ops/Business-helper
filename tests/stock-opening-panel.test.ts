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
import {stockSummaryV2} from '../packages/domain/src/stock.ts';
import type {StockOpeningPlan} from '../apps/web/src/stock-opening-import.ts';

const urls=['StockPanel','PurchaseDraftPanel','SupplierPanel','StockOpeningImportPanel','PlanningSaveControl'].map(name=>new URL('../apps/web/src/'+name+'.tsx',import.meta.url)),codes=new Map(await Promise.all(urls.map(async url=>[url.href,(await transformWithOxc(await readFile(url,'utf8'),fileURLToPath(url),{jsx:{runtime:'automatic'}})).code] as const)));
async function loadPanel(){
 const hooks=registerHooks({resolve(specifier,context,next){return codes.has(context.parentURL??'')&&specifier==='react'?{url:import.meta.url,shortCircuit:true}:next(specifier,context);},load(u,context,next){const code=codes.get(u);return code!==undefined?{format:'module',source:code,shortCircuit:true}:next(u,context);}});
 try{return (await import('../apps/web/src/StockPanel.tsx')).StockPanel;}finally{hooks.deregister();}
}
type Slot={value?:unknown;deps?:readonly unknown[];cleanup?:()=>void};type Host={slots:Slot[];index:number;effects:(()=>void)[]};
let host:Host;function newHost():Host{return {slots:[],index:0,effects:[]};}
function slot(){return host.slots[host.index++]??(host.slots[host.index-1]={});}
export function useState<T>(initial:T|(()=>T)){const current=slot();if(!Object.hasOwn(current,'value'))current.value=typeof initial==='function'?(initial as ()=>T)():initial;return [current.value,(next:T|((previous:T)=>T))=>{current.value=typeof next==='function'?(next as (previous:T)=>T)(current.value as T):next;}];}
export function useRef<T>(initial:T){const current=slot();return current.value??(current.value={current:initial});}
export function useLayoutEffect(effect:()=>void|(()=>void),deps:readonly unknown[]){const current=slot();if(!current.deps||deps.some((value,i)=>!Object.is(value,current.deps![i]))||deps.length!==current.deps.length){current.deps=deps;host.effects.push(()=>{current.cleanup?.();const cleanup=effect();current.cleanup=typeof cleanup==='function'?cleanup:undefined;});}}
export const useEffect=useLayoutEffect;
type Node={type:unknown;props:Record<string,unknown>};
function nodes(v:unknown):Node[]{if(Array.isArray(v))return v.flatMap(nodes);if(!isValidElement<Record<string,unknown>>(v))return [];return [v,...nodes(v.props.children)];}
function text(v:unknown):string{return typeof v==='string'?v:typeof v==='number'?String(v):Array.isArray(v)?v.map(text).join(''):isValidElement<Record<string,unknown>>(v)?text(v.props.children):'';}
function dispose(h:Host){for(const slot of h.slots)slot.cleanup?.();}
function evaluate(h:Host,component:()=>unknown){host=h;h.index=0;h.effects=[];const tree=nodes(component());for(const effect of h.effects)effect();return tree;}
let parentHost:Host,childHost:Host|null,component:()=>unknown,visible:Node[]=[];
function render(){const root=evaluate(parentHost,component),child=root.find(n=>typeof n.type==='function'&&n.type.name==='StockOpeningImportPanel');
 if(child){childHost??=newHost();visible=evaluate(childHost,()=> (child.type as (props:unknown)=>unknown)(child.props));}
 else{if(childHost){dispose(childHost);childHost=null;}visible=root;}
}
function button(label:string){return visible.find(n=>n.type==='button'&&text(n.props.children)===label);}
function click(label:string){const b=button(label);assert.ok(b,'missing '+label);assert.notEqual(b.props.disabled,true);(b.props.onClick as ()=>void)();render();}
function has(label:string){return visible.some(n=>text(n.props.children).includes(label));}
async function until(check:()=>boolean){const deadline=Date.now()+3500;do{render();if(check())return;await tick();}while(Date.now()<deadline);assert.fail('Predicate not reached: '+visible.map(n=>text(n.props.children)).join(' | ').slice(0,2000));}
function field(label:string,tag:string){const n=visible.find(n=>n.type==='label'&&text(n.props.children).startsWith(label));assert.ok(n,label);const el=nodes(n.props.children).find(e=>e.type===tag);assert.ok(el,tag);return el;}
function change(label:string,tag:string,value:unknown){const el=field(label,tag);assert.notEqual(el.props.disabled,true);(el.props.onChange as (e:unknown)=>void)({target:{value}});render();}

test('actual Stock route and import TSX: range/header, selected rows, lost ack readonly review, repeat file does not double',async()=>{
 const Panel=await loadPanel(),factory=new IDBFactory(),real=await openLocalStore(factory,'stock-ui'),peer=await openLocalStore(factory,'stock-ui');
 await real.updateState(w=>createWorkspace(w,'biz','QA','universal'));
 for(const [id,name,unit] of [['0007','Гайка','piece'],['kg','Мука','kg'],['opened','Старый','piece']] as const)await real.createLocalCatalogItem({businessId:'biz',id,name,unit,kind:'product',unitCost:null,priceRule:{kind:'manual',unitPrice:null}},'create-'+id);
 await real.applyLocalStock({businessId:'biz',catalogId:'opened',unit:'piece',opId:'old',expectedRevision:0,action:{type:'opening',quantityMilli:7000}});
 const before=await real.exportBackup(3);
 let calls=0,reviews=0,attempt:StockOpeningPlan|null=null,interaction=false,scope='biz';
 const proxy:LocalStore={...real,applyLocalStockOpeningImport:async plan=>{calls++;assert.ok(!attempt);attempt=plan;await real.applyLocalStockOpeningImport(plan);throw Error('QA lost acknowledgment');},reviewLocalStockOpeningImport:async plan=>{reviews++;assert.deepEqual(plan,attempt);return real.reviewLocalStockOpeningImport(plan);}};
 const other=await openLocalStore(new IDBFactory(),'other-ui');await other.updateState(w=>createWorkspace(w,'other','Other','universal'));let store=proxy;
 Object.assign(globalThis,{window:{addEventListener(){},removeEventListener(){},confirm(){return true;}}});parentHost=newHost();childHost=null;component=()=>Panel({store,businessId:scope,businessName:scope==='biz'?'QA':'Other',demo:false,parentBusy:false,isParentBusy:()=>false,onInteractionState(_dirty,busy){interaction=busy;}});
 const csv='Заголовок;;\r\nID товара;Название товара;Единица;Начальный остаток\r\n0007;Гайка;шт.;5\r\n;Мука;кг;1,25\r\nopened;Старый;шт.;999';
 const chooseFile=()=>{const f=field('Файл остатков','input');(f.props.onChange as (e:unknown)=>void)({target:{files:[new File([csv],'stock.csv',{type:'text/csv'})]}});render();};
 try{
  await until(()=>!!button('Импорт начальных остатков')&&!button('Импорт начальных остатков')?.props.disabled);click('Импорт начальных остатков');await until(()=>has('Импорт начальных остатков')&&!!field('Файл остатков','input'));
  chooseFile();await until(()=>has('stock.csv')&&has('Разделитель'));change('Разделитель','select',';');change('С какой строки','input','2');change('Первая строка выбранного диапазона','select','true');
  await until(()=>button('Предпросмотр импорта')?.props.disabled===false);click('Предпросмотр импорта');await until(()=>has('Готовых строк: 2')&&has('Учёт уже открыт'));
  assert.ok(has('Гайка · ID 0007 · 5 шт.')&&has('Мука · ID kg · 1,25 кг'));
  // Explicitly exclude the second valid row.
  const checks=visible.filter(n=>n.type==='input'&&n.props.type==='checkbox');assert.equal(checks.length,2);
  (checks[1].props.onChange as (e:unknown)=>void)({target:{checked:false}});render();assert.ok(has('Выбрано: 1'));
  const stale=button('Импортировать выбранные (1)')!.props.onClick as ()=>void;stale();stale();render();await until(()=>has('Проверьте сохранение')&&!!button('Сверить с базой'));assert.equal(calls,1);assert.equal(interaction,false);assert.equal(stockSummaryV2((await real.readLocalStock('0007'))!).physicalMilli,5000);assert.equal(await real.readLocalStock('kg'),null);
  const committed=await real.exportBackup(3);assert.deepEqual({...committed,stockLedgers:undefined},{...before,stockLedgers:undefined});
  click('Сверить с базой');await until(()=>has('Начальные остатки уже были сохранены'));assert.equal(reviews,1);assert.deepEqual(await real.exportBackup(3),committed);
  click('К складу');await until(()=>has('5 шт.')&&button('Импорт начальных остатков')?.props.disabled===false);click('Импорт начальных остатков');await until(()=>has('Файл остатков'));chooseFile();await until(()=>has('stock.csv'));change('Разделитель','select',';');change('С какой строки','input','2');change('Первая строка выбранного диапазона','select','true');click('Предпросмотр импорта');await until(()=>has('Готовых строк: 1')&&has('Учёт уже открыт'));
  const retired=button('Импортировать выбранные (1)')!.props.onClick as ()=>void;scope='other';store=other;render();scope='biz';store=proxy;render();await until(()=>!!button('Импорт начальных остатков'));retired();await tick();render();assert.equal(calls,1);assert.deepEqual(await real.exportBackup(3),committed);assert.equal(await real.readLocalStock('kg'),null);
 }finally{if(childHost)dispose(childHost);dispose(parentHost);Reflect.deleteProperty(globalThis,'window');real.close();peer.close();other.close();}
});
