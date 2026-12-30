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
import {DIRECTORY_CHANNEL} from '../apps/web/src/directory-view.ts';
import type {CostingApplication} from '../apps/web/src/costing-store.ts';
import type {CostingInput} from '../packages/domain/src/costing.ts';

// Real TSX handlers, lightweight hook host; fake-IDB, not native browser.
async function loadPanel(){const url=new URL('../apps/web/src/CalculatorPanel.tsx',import.meta.url),{code}=await transformWithOxc(await readFile(url,'utf8'),fileURLToPath(url),{jsx:{runtime:'automatic'}});
 const hooks=registerHooks({resolve(specifier,context,next){return context.parentURL===url.href&&specifier==='react'?{url:import.meta.url,shortCircuit:true}:next(specifier,context);},load(u,context,next){return u===url.href?{format:'module',source:code,shortCircuit:true}:next(u,context);}});try{return (await import('../apps/web/src/CalculatorPanel.tsx')).CalculatorPanel;}finally{hooks.deregister();}}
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
async function until(check:()=>boolean){const deadline=Date.now()+2000;do{render();if(check())return;await tick();}while(Date.now()<deadline);assert.fail('CalculatorPanel predicate not reached');}
function field(label:string,tag='input',index=0){const found=visible.filter(node=>node.type==='label'&&text(node.props.children).startsWith(label))[index];const control=found&&nodes(found.props.children).find(node=>node.type===tag);assert.ok(control,`missing ${label} ${index}`);return control;}
function change(label:string,value:string,tag='input',index=0){const node=field(label,tag,index);(node.props.onChange as (e:{target:{value:string}})=>void)({target:{value}});render();}
function submit(node=visible.find(n=>n.type==='form')){assert.ok(node);(node.props.onSubmit as (e:{preventDefault:()=>void})=>void)({preventDefault(){}});}
const sku={businessId:'biz',id:'sku',name:'QA мука',kind:'product' as const,unit:'kg' as const,active:true,unitCost:8000,priceRule:{kind:'manual' as const,unitPrice:90000}};
async function fixture(existing=false){const Panel=await loadPanel(),factory=new IDBFactory(),real=await openLocalStore(factory,'calculator-panel'),peer=await openLocalStore(factory,'calculator-panel');await real.updateState(s=>createWorkspace(s,'biz','QA','universal'));const item=await real.createLocalCatalogItem(sku,'sku-new');
 const priorInput:CostingInput={businessId:'biz',id:'existing',revision:0,name:'QA Рецепт',kind:'recipe',output:{quantityMilli:1000,unit:'piece'},lines:[{id:'one',label:'QA мука',category:'material',consumed:{quantityMilli:250000,unit:'g'},rate:{kind:'catalog',item}}],overhead:{kind:'fixed',amount:0},priceRule:{kind:'manual',unitPrice:10000}};
 if(existing)await real.saveLocalCosting(priorInput,null,'prior');
 let applications:CostingApplication[]=[],calls:readonly [CostingInput,number|null,string][]=[],mode:'normal'|'wait'|'lost'='normal',release=()=>{},gate=Promise.resolve(),reads=0,store:LocalStore,parentBusy=false,businessId='biz',demo=false,interaction={dirty:false,busy:false};
 store={...real,applyLocalCostingToCatalog:async(command)=>{applications.push(structuredClone(command));if(mode==='wait')await gate;const value=await real.applyLocalCostingToCatalog(command);if(mode==='lost')throw Error('QA lost application acknowledgment');return value;},listLocalCostings:async()=>{reads++;return real.listLocalCostings();},saveLocalCosting:async(input,expected,op)=>{calls=[...calls,[structuredClone(input),expected,op]];if(mode==='wait')await gate;const result=await real.saveLocalCosting(input,expected,op);if(mode==='lost')throw Error('QA lost acknowledgment');return result;}};
 const channels=new Map<string,(event:{data:unknown})=>void>();class Channel{onmessage:((event:{data:unknown})=>void)|null=null;private name:string;constructor(name:string){this.name=name;channels.set(name,e=>this.onmessage?.(e));}postMessage(_value:unknown){}close(){channels.delete(this.name);}}
 const original=globalThis.BroadcastChannel;Object.assign(globalThis,{BroadcastChannel:Channel,window:{BroadcastChannel:Channel,addEventListener(){},removeEventListener(){},confirm(){return true;}}});slots=[];component=()=>Panel({store,businessId,demo,parentBusy,isParentBusy:()=>parentBusy,onInteractionState:(dirty,busy)=>{interaction={dirty,busy};}});
 return {real,peer,factory,item,priorInput,applications:()=>applications,reads:()=>reads,calls:()=>calls,interaction:()=>interaction,mode:(next:typeof mode)=>{mode=next;if(next==='wait')gate=new Promise<void>(ok=>{release=ok;});},release:()=>release(),busy:(next:boolean)=>{parentBusy=next;},notify:(name:string,data:unknown)=>channels.get(name)?.({data}),context:(id:string,isDemo=false)=>{businessId=id;demo=isDemo;},setStore:(value:LocalStore)=>{store=value;},close(){for(const item of slots)item.cleanup?.();Reflect.deleteProperty(globalThis,'window');globalThis.BroadcastChannel=original;real.close();peer.close();}};
}
test('actual calculator editor preserves three price-mode fields, validates input and locks stale/double submits until real commit',async()=>{
 const f=await fixture();try{
  await until(()=>button('Новый расчёт')?.props.disabled===false);click('Новый расчёт');render();assert.equal(f.interaction().dirty,true);change('Название расчёта','QA');change('Название позиции','Материал');change('Стоимость ставки','1200');change('Способ цены','markup','select');change('Наценка, %','20');assert.ok(has('1 440,00 ₽'));change('Способ цены','fixed_profit','select');change('Желаемая прибыль','100');assert.ok(has('1 300,00 ₽'));change('Способ цены','manual','select');change('Ручная цена','1600');assert.ok(has('1 600,00 ₽'));change('Способ цены','markup','select');assert.equal(field('Наценка, %').props.value,'20');assert.ok(has('1 440,00 ₽'));
  change('Количество потребления','0,5');assert.equal(button('Сохранить версию')?.props.disabled,true);change('Количество потребления','1');assert.equal(button('Сохранить версию')?.props.disabled,false);
  const previous=visible.find(n=>n.type==='form');f.busy(true);submit(previous);assert.equal(f.calls().length,0);f.busy(false);f.mode('wait');submit(previous);submit(previous);assert.equal(f.calls().length,1);assert.equal(f.interaction().busy,true);assert.deepEqual(await f.real.listLocalCostings(),[]);f.release();await until(()=>has('Версия 0 сохранена')&&has('1 440,00 ₽')&&button('Новая версия из последней')?.props.disabled===false);assert.equal(f.interaction().busy,false);assert.equal((await f.real.exportBackup(4)).costingVersions.length,1);
 }finally{f.close();}
});
test('actual historical rate remains old until explicit source choice; lost acknowledgment reconciles exact version and old history is read-only',async()=>{
 const f=await fixture(true);try{
  await f.peer.updateLocalCatalogItem({...sku,unitCost:16000},0,'catalog-edit');await until(()=>button('Открыть')?.props.disabled===false);click('Открыть');await until(()=>has('Сохранённая ставка')&&has('20,00 ₽')&&has('Текущая карточка')&&button('Новая версия из последней')?.props.disabled===false);
  click('Новая версия из последней');render();assert.ok(has('Историческая ставка'));assert.ok(has('20,00 ₽'));assert.equal(button('Сохранить версию')?.props.disabled,true);change('Актуальная позиция каталога','sku@1','select');assert.ok(has('40,00 ₽'));assert.equal(button('Сохранить версию')?.props.disabled,false);
  f.mode('lost');submit();await until(()=>has('Результат сохранения не подтверждён')&&button('Сверить с базой')?.props.disabled===false);assert.equal(f.calls().length,1);assert.equal(f.interaction().busy,true);assert.equal((await f.real.exportBackup(4)).costingVersions.length,2);
  click('Сверить с базой');await until(()=>has('Версия уже была сохранена')&&has('40,00 ₽')&&button('Новая версия из последней')?.props.disabled===false);assert.equal(f.calls().length,1);assert.equal(f.interaction().busy,false);const before=await f.real.exportBackup(4),staleNew=button('Новая версия из последней')!;change('Версия расчёта','0','select');assert.ok(has('Историческая версия'));assert.ok(has('20,00 ₽'));assert.equal(button('Новая версия из последней')?.props.disabled,true);(staleNew.props.onClick as ()=>void)();render();assert.ok(has('Историческая версия'));assert.equal(button('Сохранить версию'),undefined);assert.deepEqual(await f.real.exportBackup(4),before);
 }finally{f.close();}
});
test('actual stale version and rolled-back add cannot show false success; review absent permits same form only after verification',async()=>{
 const f=await fixture(true);try{
  await until(()=>button('Открыть')?.props.disabled===false);click('Открыть');await until(()=>button('Новая версия из последней')?.props.disabled===false);click('Новая версия из последней');render();const before=await f.real.exportBackup(4);
  // Fault inject actual IndexedDB add, not a mock success.
  const r=f.factory.open('calculator-panel'),raw=await new Promise<IDBDatabase>((ok,no)=>{r.onsuccess=()=>ok(r.result);r.onerror=()=>no(r.error);});const proto=Object.getPrototypeOf(raw.transaction('costing_versions').objectStore('costing_versions')) as IDBObjectStore,add=proto.add;
  proto.add=function(this:IDBObjectStore,...args:Parameters<IDBObjectStore['add']>){const result=add.apply(this,args);if(this.name==='costing_versions')this.transaction.abort();return result;};try{submit();await until(()=>button('Сверить с базой')?.props.disabled===false);}finally{proto.add=add;raw.close();}assert.deepEqual(await f.real.exportBackup(4),before);const staleRetry=button('Повторить ту же операцию')!;click('Сверить с базой');await until(()=>has('Операция не записана')&&button('Сохранить версию')?.props.disabled===false);assert.ok(!has('Версия 1 сохранена'));(staleRetry.props.onClick as ()=>void)();assert.equal(f.calls().length,1,'an old retry control must not start a resolved operation');
  await f.peer.saveLocalCosting({...f.priorInput,revision:1,name:'QA peer'},0,'peer');submit();await until(()=>button('Сверить с базой')?.props.disabled===false);click('Сверить с базой');await until(()=>has('Версия расчёта изменилась')&&button('Сохранить версию')?.props.disabled===true);assert.equal((await f.real.exportBackup(4)).costingVersions.length,2);assert.equal((await f.real.readLocalCosting('existing'))?.name,'QA peer');assert.ok(!has('Версия 1 сохранена'));
 }finally{f.close();}
});
test('calculator demo and stale context/restore do not expose old real list or save',async()=>{
 const f=await fixture(true);try{
  await until(()=>button('Открыть')?.props.disabled===false);const old=button('Новый расчёт')!;f.context('other',true);render();const reads=f.reads();(old.props.onClick as ()=>void)();await tick();render();assert.equal(f.reads(),reads);assert.ok(has('Демонстрационный режим'));assert.equal(has('QA Рецепт'),false);assert.equal(f.calls().length,0);
  f.context('other');render();assert.equal(has('QA Рецепт'),false);await until(()=>has('Данные расчётов не подтверждены'));assert.equal(has('QA Рецепт'),false);assert.equal(f.calls().length,0);
  f.context('biz');await until(()=>button('Открыть')?.props.disabled===false);click('Открыть');await until(()=>button('Новая версия из последней')?.props.disabled===false);click('Новая версия из последней');render();const backup=await f.peer.exportBackup(4);await f.peer.restoreBackup(backup,await f.peer.previewBackup(backup));f.notify('business-helper-local',{revision:backup.revision+1});await until(()=>has('Данные расчётов не подтверждены')&&button('Сохранить версию')?.props.disabled===true);assert.equal(f.calls().length,0);
 }finally{f.close();}
});


test('late save completion from an old UI context cannot dismiss an unrelated new form after a context reset',async()=>{
 const f=await fixture();try{
  await until(()=>button('Новый расчёт')?.props.disabled===false);click('Новый расчёт');render();change('Название расчёта','QA старый');change('Название позиции','Материал');change('Стоимость ставки','10');f.mode('wait');submit();assert.equal(f.calls().length,1);
  f.context('other',true);render();f.context('biz');await until(()=>button('Новый расчёт')?.props.disabled===false);click('Новый расчёт');render();change('Название расчёта','QA новый');change('Название позиции','Другой');f.release();
  const deadline=Date.now()+2000;while(!(await f.real.listLocalCostings()).length&&Date.now()<deadline)await tick();await tick();render();assert.equal((await f.real.listLocalCostings()).length,1);assert.equal(field('Название расчёта').props.value,'QA новый');assert.equal(has('Версия 0 сохранена'),false);assert.equal(f.calls().length,1);assert.equal(f.interaction().dirty,true);
 }finally{f.close();}
});

test('actual editor distinguishes all-unknown amounts, known zero and percent overhead before saving',async()=>{
 const f=await fixture();try{
  await until(()=>button('Новый расчёт')?.props.disabled===false);click('Новый расчёт');render();change('Название расчёта','QA');change('Название позиции','Материал');change('Способ накладных расходов','percent','select');change('Процент прямых затрат','20');assert.ok(has('Нет известных компонентов'));assert.ok(has('Неизвестных компонентов: 2'));change('Ручная цена','50');assert.ok(has('50,00 ₽'));change('Стоимость ставки','0');assert.ok(has('0,00 ₽'));assert.equal(has('Нет известных компонентов'),false);assert.equal(button('Сохранить версию')?.props.disabled,false);change('Единица ставки','kg','select');assert.equal(button('Сохранить версию')?.props.disabled,true);assert.equal(f.calls().length,0);
 }finally{f.close();}
});


test('current source refresh keeps historical cost until reselect and exact retry returns original revision even after a later save',async()=>{
 const f=await fixture();try{
  await until(()=>button('Новый расчёт')?.props.disabled===false);click('Новый расчёт');render();change('Название расчёта','QA партия');change('Источник ставки','catalog','select');change('Единица потребления','g','select');change('Количество потребления','250');change('Актуальная позиция каталога','sku@0','select');assert.ok(has('20,00 ₽'));assert.equal(button('Сохранить версию')?.props.disabled,false);
  const latest=await f.peer.updateLocalCatalogItem({...sku,unitCost:16000},0,'new-rate');f.notify(DIRECTORY_CHANNEL,{businessId:'biz',kind:'catalog'});await until(()=>has('Историческая ставка')&&has('Текущая карточка:')&&has('версия 1')&&has('20,00 ₽')&&field('Актуальная позиция каталога','select').props.disabled===false&&button('Сохранить версию')?.props.disabled===true);change('Актуальная позиция каталога','sku@1','select');assert.ok(has('40,00 ₽'));f.mode('lost');submit();await until(()=>button('Повторить ту же операцию')?.props.disabled===false);assert.equal(f.calls().length,1);const [input,expected,op]=f.calls()[0];assert.equal(expected,null);const original=(await f.real.readLocalCosting(input.id,0))!;
  await f.peer.saveLocalCosting({...input,revision:1,name:'QA поздняя версия',lines:[{...input.lines[0],rate:{kind:'catalog',item:latest}}]},0,'peer-later');const before=await f.real.exportBackup(4);f.mode('normal');const retry=button('Повторить ту же операцию')!;(retry.props.onClick as ()=>void)();(retry.props.onClick as ()=>void)();await until(()=>has('Версия 0 сохранена')&&has('Историческая версия'));assert.equal(f.calls().length,2);assert.deepEqual(f.calls()[1],[input,expected,op]);assert.deepEqual(await f.real.exportBackup(4),before);assert.deepEqual(await f.real.readLocalCosting(input.id,0),original);assert.equal((await f.real.readLocalCosting(input.id))?.revision,1);
 }finally{f.close();}
});


test('stale input events from a discarded editor cannot change a newly reopened version of the same calculation',async()=>{
 const f=await fixture(true);try{
  await until(()=>button('Открыть')?.props.disabled===false);click('Открыть');await until(()=>button('Новая версия из последней')?.props.disabled===false);click('Новая версия из последней');render();const oldInput=field('Название расчёта');change('Название расчёта','QA discarded');click('Отмена');render();click('Новая версия из последней');render();assert.equal(field('Название расчёта').props.value,'QA Рецепт');(oldInput.props.onChange as (e:{target:{value:string}})=>void)({target:{value:'QA stale event'}});render();assert.equal(field('Название расчёта').props.value,'QA Рецепт');assert.equal(f.calls().length,0);
 }finally{f.close();}
});


test('actual kit editor adds distinct material, packaging and labor rows, explicit yield and batch overhead',async()=>{
 const f=await fixture();try{
  await until(()=>button('Новый расчёт')?.props.disabled===false);click('Новый расчёт');render();change('Название расчёта','QA комплект');change('Вид расчёта','kit','select');change('Выход партии','2');change('Название позиции','Материал');change('Стоимость ставки','100');
  click('+ Добавить строку');render();change('Категория','packaging','select',1);change('Название позиции','Упаковка','input',1);change('Стоимость ставки','20','input',1);
  click('+ Добавить строку');render();change('Категория','labor','select',2);change('Название позиции','Труд','input',2);change('Единица потребления','hour','select',2);change('Количество потребления','0,5','input',2);change('Единица ставки','hour','select',2);change('Стоимость ставки','200','input',2);change('Фиксированная сумма','20');change('Ручная цена','160');assert.ok(has('240,00 ₽'));assert.ok(has('120,00 ₽'));assert.equal(button('Сохранить версию')?.props.disabled,false);submit();await until(()=>has('Версия 0 сохранена')&&has('240,00 ₽'));
  const archive=await f.real.exportBackup(4),snapshot=archive.costingVersions[0].snapshot;assert.equal(snapshot.kind,'kit');assert.equal(snapshot.output.quantityMilli,2000);assert.deepEqual(snapshot.lines.map(l=>[l.category,l.cost]),[['material',10000],['packaging',2000],['labor',10000]]);assert.equal(new Set(snapshot.lines.map(l=>l.id)).size,3);assert.deepEqual([snapshot.result.batch.amount,snapshot.result.unitCost,snapshot.result.unitPrice,snapshot.result.marginBasisPoints],[24000,12000,16000,2500]);assert.equal(archive.directoryRecords.length,1);assert.equal(archive.orders.length,0);assert.equal(archive.stockLedgers.length,0);
 }finally{f.close();}
});

const output={businessId:'biz',id:'output',name:'QA карточка',kind:'recipe',unit:'piece',active:true,unitCost:5000,priceRule:{kind:'manual',unitPrice:12000}} as const;
async function openSaved(){await until(()=>button('Открыть')?.props.disabled===false);click('Открыть');await until(()=>button('Новая версия из последней')?.props.disabled===false);}
async function openApply(){click('Применить в каталог');render();assert.ok(field('Карточка каталога','select'));}
async function prepareApply(token:string){change('Карточка каталога',token,'select');click('Предпросмотр');await until(()=>has('Было')&&has('Станет')&&button('Подтвердить применение')?.props.disabled===false);}
test('actual catalogue application chooses compatible exact target, previews and cancels without writes, then locked single commit and unchanged order/stock',async()=>{
 const f=await fixture(true);try{
  await f.real.createLocalCatalogItem(output,'out');await f.real.createLocalCatalogItem({...output,id:'wrong',name:'wrong unit',unit:'kg'},'out-wrong');await f.real.createLocalCatalogItem({...output,id:'inactive',name:'hidden card',active:false},'out-off');
  await openSaved();const before=await f.real.exportBackup(4);await openApply();assert.equal(f.interaction().dirty,true);assert.ok(!has('wrong unit'));assert.ok(!has('hidden card'));assert.ok(!nodes(field('Карточка каталога','select')).some(n=>n.props.value==='sku@0'));
  await prepareApply('output@0');assert.ok(has('50,00 ₽'));assert.ok(has('20,00 ₽'));assert.ok(has('120,00 ₽'));assert.ok(has('100,00 ₽'));assert.deepEqual(await f.real.exportBackup(4),before);
  click('Отмена');render();assert.equal(f.applications().length,0);assert.equal(f.interaction().dirty,false);assert.deepEqual(await f.real.exportBackup(4),before);
  await openApply();await prepareApply('output@0');const confirm=button('Подтвердить применение')!;f.busy(true);(confirm.props.onClick as ()=>void)();assert.equal(f.applications().length,0);f.busy(false);f.mode('wait');(confirm.props.onClick as ()=>void)();(confirm.props.onClick as ()=>void)();assert.equal(f.applications().length,1);assert.equal(f.interaction().busy,true);assert.deepEqual(await f.real.exportBackup(4),before);
  f.release();await until(()=>has('записана версия 1')&&button('Применить в каталог')?.props.disabled===false);assert.equal(f.interaction().busy,false);const after=await f.real.exportBackup(4);assert.deepEqual(after.costingVersions,before.costingVersions);assert.deepEqual(after.orders,before.orders);assert.deepEqual(after.stockLedgers,before.stockLedgers);assert.deepEqual(await f.real.readLocalCatalogCosting('output',1),{costingId:'existing',costingRevision:0});
  await f.peer.saveLocalCosting({...f.priorInput,revision:1},0,'newer');f.notify('bh-costing-v1',{businessId:'biz'});await until(()=>has('версия 1')&&button('Применить в каталог')?.props.disabled===false);change('Версия расчёта','0','select');assert.ok(has('Историческая версия'));assert.equal(button('Применить в каталог')?.props.disabled??true,true);(confirm.props.onClick as ()=>void)();assert.equal(f.applications().length,1);
 }finally{f.close();}
});
test('unknown output clearing requires explicit checkbox; creation starts with recipe name and exact lost acknowledgment retry does not duplicate',async()=>{
 const f=await fixture(true);try{
  await f.real.createLocalCatalogItem(output,'out');await f.real.saveLocalCosting({...f.priorInput,revision:1,overhead:{kind:'fixed',amount:null},priceRule:{kind:'markup',basisPoints:2000}},0,'unknown');
  await openSaved();await openApply();change('Карточка каталога','output@0','select');click('Предпросмотр');await until(()=>has('Станет')&&button('Подтвердить применение')!==undefined);assert.ok(has('Неизвестно'));assert.ok(has('будут очищены'));assert.equal(button('Подтвердить применение')?.props.disabled,true);
  (button('Подтвердить применение')!.props.onClick as ()=>void)();assert.equal(f.applications().length,0);click('Отмена');render();await openApply();change('Карточка каталога','new','select');assert.equal(field('Название новой карточки').props.value,'QA Рецепт');change('Название новой карточки','QA новый товар');click('Предпросмотр');await until(()=>button('Подтвердить применение')!==undefined&&has('Неизвестно'));
  const check=visible.find(n=>n.type==='input'&&n.props.type==='checkbox');assert.ok(check);(check.props.onChange as (e:{target:{checked:boolean}})=>void)({target:{checked:true}});render();
  f.mode('lost');click('Подтвердить применение');await until(()=>button('Повторить ту же операцию')?.props.disabled===false);assert.equal(f.applications().length,1);const original=f.applications()[0],stored=(await f.real.readLocalCatalogItem(original.catalogId))!;assert.equal(stored.name,'QA новый товар');assert.equal(stored.unitCost,null);assert.equal(stored.unitPrice,null);assert.equal(f.interaction().busy,true);
  f.mode('normal');click('Повторить ту же операцию');await until(()=>has('записана версия 0')&&button('Применить в каталог')?.props.disabled===false);assert.deepEqual(f.applications(),[original,original]);assert.equal((await f.real.exportBackup(4)).directoryRecords.length,3);assert.equal(f.interaction().busy,false);
 }finally{f.close();}
});
test('stale target after preview never applies; stale ingredient blocks new preview and failed result reconciliation leaves no success',async()=>{
 const f=await fixture(true);try{
  await f.real.createLocalCatalogItem(output,'out');await openSaved();await openApply();await prepareApply('output@0');
  // No notification: the transaction still rejects a target changed after preview.
  await f.peer.updateLocalCatalogItem({...output,name:'QA updated'},0,'changed');const changed=await f.real.exportBackup(4);
  click('Подтвердить применение');await until(()=>button('Сверить с базой')?.props.disabled===false);assert.equal(f.applications().length,1);assert.equal(has('записана версия'),false);assert.deepEqual(await f.real.exportBackup(4),changed);
  click('Сверить с базой');await until(()=>has('Операция не записана')&&button('Предпросмотр')!==undefined);assert.equal(f.interaction().busy,false);assert.ok(!has('записана версия'));assert.equal(button('Подтвердить применение'),undefined);
  await f.peer.updateLocalCatalogItem({...sku,unitCost:15000},0,'changed-ingredient');f.notify(DIRECTORY_CHANNEL,{businessId:'biz',kind:'catalog'});await until(()=>has('Сохраните новую версию'));assert.equal(button('Предпросмотр')?.props.disabled,true);click('Отмена');render();assert.equal(button('Применить в каталог')?.props.disabled,true);assert.deepEqual(await f.real.readLocalCatalogCosting('output',1),null);
 }finally{f.close();}
});
test('lost apply acknowledgement is checked against original tagged receipt after another edit; old buttons cannot commit again',async()=>{
 const f=await fixture(true);try{
  await f.real.createLocalCatalogItem(output,'out');await openSaved();await openApply();await prepareApply('output@0');
  f.mode('lost');click('Подтвердить применение');await until(()=>button('Сверить с базой')?.props.disabled===false);const old=button('Повторить ту же операцию')!;
  const applied=(await f.peer.readLocalCatalogItem('output'))!;assert.equal(applied.revision,1);await f.peer.updateLocalCatalogItem({...output,name:'QA changed'},1,'later');const before=await f.real.exportBackup(4);
  click('Сверить с базой');await until(()=>has('уже записана версия 1')&&button('Применить в каталог')?.props.disabled===false);assert.equal(f.applications().length,1);assert.deepEqual(await f.real.exportBackup(4),before);(old.props.onClick as ()=>void)();assert.equal(f.applications().length,1);
 }finally{f.close();}
});
test('restore and changed UI context reject a stale confirmation and never show success in demo',async()=>{
 const f=await fixture(true);try{
  await f.real.createLocalCatalogItem(output,'out');await openSaved();await openApply();await prepareApply('output@0');const old=button('Подтвердить применение')!;
  f.context('other',true);render();(old.props.onClick as ()=>void)();assert.equal(f.applications().length,0);assert.ok(has('Демонстрационный режим'));assert.ok(!has('QA карточка'));
  f.context('biz');await openSaved();await openApply();await prepareApply('output@0');(old.props.onClick as ()=>void)();assert.equal(f.applications().length,0);
  const stale=button('Подтвердить применение')!;const backup=await f.peer.exportBackup(4);await f.peer.restoreBackup(backup,await f.peer.previewBackup(backup));f.notify('business-helper-local',{revision:backup.revision+1});await until(()=>has('Данные расчётов не подтверждены'));(stale.props.onClick as ()=>void)();assert.equal(f.applications().length,0);assert.equal(button('Подтвердить применение')?.props.disabled,true);assert.ok(!has('записана версия'));assert.equal(await f.peer.readLocalCatalogCosting('output',0),null);
 }finally{f.close();}
});
