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
import {localOrderDate} from '../apps/web/src/order-view.ts';
import type {CashCommand} from '../packages/domain/src/cash.ts';

const urls=['FinancePanel','CashJournalPanel','PlanningSaveControl','AnalyticsPanel'].map(name=>new URL('../apps/web/src/'+name+'.tsx',import.meta.url)),codes=new Map(await Promise.all(urls.map(async url=>[url.href,(await transformWithOxc(await readFile(url,'utf8'),fileURLToPath(url),{jsx:{runtime:'automatic'}})).code] as const)));
async function loadPanel(){
 const hooks=registerHooks({resolve(specifier,context,next){return codes.has(context.parentURL??'')&&specifier==='react'?{url:import.meta.url,shortCircuit:true}:next(specifier,context);},load(u,context,next){const code=codes.get(u);return code!==undefined?{format:'module',source:code,shortCircuit:true}:next(u,context);}});
 try{return (await import('../apps/web/src/FinancePanel.tsx')).FinancePanel;}finally{hooks.deregister();}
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
function render(){const root=evaluate(parentHost,component),child=root.find(n=>typeof n.type==='function'&&n.type.name==='CashJournalPanel');
 if(child){childHost??=newHost();visible=evaluate(childHost,()=> (child.type as (props:unknown)=>unknown)(child.props));}
 else{if(childHost){dispose(childHost);childHost=null;}visible=root;}
}
function button(label:string){return visible.find(n=>n.type==='button'&&text(n.props.children)===label);}
function click(label:string){const b=button(label);assert.ok(b,'missing '+label);assert.notEqual(b.props.disabled,true);(b.props.onClick as ()=>void)();render();}
function has(label:string){return visible.some(n=>text(n.props.children).includes(label));}
async function until(check:()=>boolean){const deadline=Date.now()+3500;do{render();if(check())return;await tick();}while(Date.now()<deadline);assert.fail('Predicate not reached: '+visible.map(n=>text(n.props.children)).join(' | ').slice(0,2000));}
function field(label:string,tag:string){const n=visible.find(n=>n.type==='label'&&text(n.props.children).startsWith(label));assert.ok(n,label);const el=nodes(n.props.children).find(e=>e.type===tag);assert.ok(el,tag);return el;}
function change(label:string,tag:string,value:unknown){const el=field(label,tag);assert.notEqual(el.props.disabled,true);(el.props.onChange as (e:unknown)=>void)({target:{value}});render();}


function submit(){const form=visible.find(n=>n.type==='form');assert.ok(form);const handler=form.props.onSubmit as (e:unknown)=>void;handler({preventDefault(){}});render();return handler;}
test('actual Finance route: manual dated movements, transfer and reversal; lost acknowledgement reviewed once, order payments stay separate',async()=>{
 const Panel=await loadPanel(),factory=new IDBFactory(),real=await openLocalStore(factory,'cash-ui'),peer=await openLocalStore(factory,'cash-ui');
 await real.updateState(w=>createWorkspace(w,'biz','QA','universal'));
 let order=await real.createLocalOrder({businessId:'biz',id:'order',title:'QA Заказ',lines:[{id:'one',label:'Работа',unit:'service',quantityMilli:10000,unitPrice:10000,unitCost:12000}]},'create');
 for(const action of [{type:'confirm'},{type:'receive',amount:50000},{type:'fulfill_line',lineId:'one',quantityMilli:4000},{type:'cancel_all'},{type:'refund',amount:10000}] as const)order=await real.applyLocalOrder({businessId:'biz',orderId:order.id,expectedRevision:order.revision,opId:'order-'+order.revision,action});
 const before=await real.exportBackup(7);
 let calls=0,reviews=0,attempt:CashCommand|null=null,interaction=false,scope='biz';
 const proxy:LocalStore={...real,applyLocalCashMovement:async command=>{calls++;const result=await real.applyLocalCashMovement(command);if(calls===1){attempt=command;throw Error('QA lost acknowledgment');}return result;},reviewLocalCashMovement:async command=>{reviews++;assert.deepEqual(command,attempt);return real.reviewLocalCashMovement(command);}};
 const other=await openLocalStore(new IDBFactory(),'other-cash');await other.updateState(w=>createWorkspace(w,'other','Other','universal'));let store=proxy,parentBusy=false;
 Object.assign(globalThis,{window:{addEventListener(){},removeEventListener(){}}});parentHost=newHost();childHost=null;component=()=>Panel({store,businessId:scope,businessName:scope==='biz'?'QA':'Other',demo:false,parentBusy,isParentBusy:()=>parentBusy,onInteractionState(_dirty,busy){interaction=busy;}});
 const metric=(label:string)=>visible.find(n=>n.type==='div'&&nodes(n.props.children).some(c=>c.type==='span'&&text(c.props.children)===label))?.props.children;
 try{
  await until(()=>has('500,00 ₽')&&has('100,00 ₽')&&button('Движения вне заказов')?.props.disabled===false);
  click('Движения вне заказов');await until(()=>has('Нет записанных движений.')&&button('Добавить доход')?.props.disabled===false);
  assert.ok(has('Не остаток банковского счёта')&&has('Доходы вне заказов'));assert.ok(!has('QA Заказ')&&!has('500,00 ₽'));
  click('Добавить доход');assert.equal(field('Фактическая дата','input').props.value,localOrderDate());
  change('Фактическая дата','input','2027-01-02');change('Сумма, ₽','input','1000');change('Категория','input','Прочее');change('Источник / получатель','input','QA');change('Примечание','textarea','Доход QA');
  const previous=submit();previous({preventDefault(){}});await until(()=>has('Проверьте сохранение')&&!!button('Сверить с журналом'));assert.equal(calls,1);assert.equal(interaction,true);
  parentBusy=true;render();render();assert.ok(button('Сверить с журналом'),'busy pulse must preserve the cash review panel');assert.equal(button('Сверить с журналом')!.props.disabled,true);
  parentBusy=false;render();render();assert.ok(button('Сверить с журналом'),'same-scope completion must preserve the exact pending command');assert.equal(interaction,true);assert.equal((await real.readLocalCashJournal()).revision,1);
  click('Сверить с журналом');await until(()=>has('Движение уже сохранено')&&button('Добавить расход')?.props.disabled===false);assert.equal(reviews,1);assert.equal(interaction,false);assert.equal((await real.readLocalCashJournal()).revision,1);
  click('Добавить расход');change('Фактическая дата','input','2027-01-03');change('Сумма, ₽','input','300');change('Счёт (название)','input','касса');change('Категория','input','Материалы');change('Способ оплаты','select','card');submit();await until(()=>has('Расход · Касса · 300,00 ₽')&&button('Перевод')?.props.disabled===false);
  click('Перевод');change('Фактическая дата','input','2027-01-04');change('Сумма, ₽','input','200');change('На счёт','input','Банк');submit();await until(()=>has('Касса: 500,00 ₽')&&has('Банк: 200,00 ₽')&&button('Добавить доход')?.props.disabled===false);
  assert.equal((await real.readLocalCashJournal()).totals.net,70000);assert.ok(metric('Разница доходов и расходов'));
  const expenseCard=visible.find(n=>n.type==='div'&&n.props.className==='order-line-view'&&text(n.props.children).includes('Расход · Касса · 300,00 ₽'));assert.ok(expenseCard);
  const reverse=nodes(expenseCard.props.children).find(n=>n.type==='button'&&text(n.props.children)==='Сторнировать');assert.ok(reverse);(reverse.props.onClick as ()=>void)();render();
  change('Фактическая дата','input','2027-01-05');change('Причина / примечание','textarea','Ошибка');submit();await until(()=>has('Сторнировано')&&has('Исправляет запись #2')&&button('Добавить доход')?.props.disabled===false);
  const actual=await real.readLocalCashJournal();assert.equal(actual.revision,4);assert.deepEqual([actual.totals.income,actual.totals.expense,actual.totals.net],[100000,0,100000]);assert.deepEqual(actual.totals.reversedIds,[''+actual.rows[1].id]);assert.equal(calls,4);
  const after=await real.exportBackup(7);assert.deepEqual({...after,cashMovements:undefined},{...before,cashMovements:undefined});
  click('К финансам по заказам');await until(()=>has('500,00 ₽')&&has('100,00 ₽')&&button('Движения вне заказов')?.props.disabled===false);assert.ok(!has('Доход QA'));
  click('Движения вне заказов');await until(()=>button('Добавить доход')?.props.disabled===false);click('Добавить доход');change('Сумма, ₽','input','99');
  const old=visible.find(n=>n.type==='form')!.props.onSubmit as (e:unknown)=>void;
  scope='other';store=other;render();scope='biz';store=proxy;render();await until(()=>button('Движения вне заказов')?.props.disabled===false);old({preventDefault(){}});await tick();render();assert.equal(calls,4);assert.deepEqual(await real.exportBackup(7),after);assert.equal((await other.readLocalCashJournal()).revision,0);
 }finally{if(childHost)dispose(childHost);dispose(parentHost);Reflect.deleteProperty(globalThis,'window');real.close();peer.close();other.close();}
});
