import {useLayoutEffect,useRef,useState,type FormEvent} from 'react';
import {CASH_METHODS,CashConflictError,planCashMovement,cashMovementReceipt,type CashAction,type CashCommand,type CashJournal,type CashMethod,type CashMovement} from '../../../packages/domain/src/cash.ts';
import {formatMoney,parseMoney} from '../../../packages/domain/src/money.ts';
import {localOrderDate} from './order-view.ts';
import type {LocalStore} from './local-store.ts';
type Props={store:LocalStore|null;businessId:string;parentBusy:boolean;isParentBusy:()=>boolean;onInteractionState?:(dirty:boolean,busy:boolean)=>void;onBack:()=>void;backLabel?:string};
type Form={basis:CashJournal;opId:string;kind:CashAction['kind'];date:string;amount:string;account:string;toAccount:string;method:CashMethod;category:string;source:string;note:string;targetId:string};
const labels={income:'Доход',expense:'Расход',transfer:'Перевод между счетами',reverse:'Сторнирование'} as const;
const message=(e:unknown)=>e instanceof Error?e.message:'Движение не подтверждено.';
function formFor(basis:CashJournal,kind:Form['kind'],targetId=''):Form{return {basis,opId:crypto.randomUUID(),kind,date:localOrderDate(),amount:'',account:'Касса',toAccount:'',method:kind==='transfer'?'bank_transfer':'cash',category:'Прочее',source:'',note:'',targetId};}
function actionFor(form:Form):CashAction{
 const base={date:form.date,note:form.note};
 if(form.kind==='reverse')return {...base,kind:form.kind,targetId:form.targetId};
 const money={...base,amount:parseMoney(form.amount),method:form.method};
 return form.kind==='transfer'?{...money,kind:form.kind,fromAccount:form.account,toAccount:form.toAccount}:{...money,kind:form.kind,account:form.account,category:form.category,source:form.source};
}
function describe(row:CashMovement){const a=row.action;
 if(a.kind==='reverse')return labels.reverse;
 if(a.kind==='transfer')return labels.transfer+' · '+a.fromAccount+' → '+a.toAccount+' · '+formatMoney(a.amount);
 return labels[a.kind]+' · '+a.account+' · '+formatMoney(a.amount);
}
export function CashJournalPanel(props:Props){
 const {store,businessId,parentBusy,isParentBusy,onInteractionState,onBack}=props;
 const [snapshot,setSnapshot]=useState<CashJournal|null>(null),[form,setForm]=useState<Form|null>(null),[pending,setPending]=useState<CashCommand|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(''),[limit,setLimit]=useState(30),[generation,setGeneration]=useState(0);
 const scope=useRef(0),working=useRef(false),active=useRef(false),latest=useRef(props),snapshotRef=useRef<CashJournal|null>(null),formRef=useRef<Form|null>(null),pendingRef=useRef<CashCommand|null>(null);
 useLayoutEffect(()=>{latest.current=props;},[props]);
 function accept(value:CashJournal|null){snapshotRef.current=value;setSnapshot(value);}
 function edit(value:Form|null){formRef.current=value;setForm(value);}
 function attempt(value:CashCommand|null){pendingRef.current=value;setPending(value);}
 function current(){const live=latest.current;return active.current&&scope.current===generation&&live.store===store&&live.businessId===businessId;}
 function available(){return current()&&!working.current&&!latest.current.parentBusy&&!latest.current.isParentBusy()&&!isParentBusy();}
 useLayoutEffect(()=>{
  active.current=true;setGeneration(++scope.current);working.current=false;setBusy(false);accept(null);edit(null);attempt(null);setError('');setNotice('');setLimit(30);
  return()=>{active.current=false;scope.current++;working.current=false;onInteractionState?.(false,false);};
 },[store,businessId]);
 useLayoutEffect(()=>{onInteractionState?.(!!form||!!pending,busy||!!pending);return()=>onInteractionState?.(false,false);},[form,pending,busy]);
 async function run(work:(valid:()=>boolean)=>Promise<void>){if(!available()||!store)return;const request=scope.current;working.current=true;setBusy(true);onInteractionState?.(true,true);setError('');
  const valid=()=>current()&&request===scope.current;
  try{await work(valid);}catch(e){if(valid())setError(message(e));}
  finally{if(valid()){working.current=false;setBusy(false);onInteractionState?.(!!formRef.current||!!pendingRef.current,!!pendingRef.current);}}
 }
 async function load(valid:()=>boolean){
  if(!store)throw new Error('Локальные данные недоступны.');const actual=await store.readLocalCashJournal();
  if(!valid())return;if(actual.businessId!==businessId)throw new Error('Движения относятся к другому бизнесу.');accept(actual);
 }
 async function refresh(){if(!available()||formRef.current||pendingRef.current)return;await run(async valid=>{accept(null);await load(valid);});}
 useLayoutEffect(()=>{if(generation===scope.current&&!parentBusy&&!snapshotRef.current&&!formRef.current&&!pendingRef.current&&store)void refresh();},[generation,parentBusy,store]);
 function open(kind:Form['kind'],targetId=''){
  if(!available()||formRef.current||pendingRef.current||snapshotRef.current!==snapshot||!snapshot)return;
  if(kind==='reverse'&&(!snapshot.rows.some(row=>row.id===targetId&&row.action.kind!=='reverse')||snapshot.totals.reversedIds.includes(targetId)))return;
  edit(formFor(snapshot,kind,targetId));setError('');setNotice('');
 }
 function change(f:Form,patch:Partial<Form>){if(available()&&formRef.current===f&&!pendingRef.current)edit({...f,...patch});}
 function resolved(text:string){attempt(null);edit(null);setNotice(text);}
 async function execute(command:CashCommand){
  if(!available()||!store||pendingRef.current&&pendingRef.current!==command)return;attempt(command);
  await run(async valid=>{
   try{
    const row=await store.applyLocalCashMovement(command);
    if(!valid())return;if(cashMovementReceipt([row],businessId,command)!=='committed')throw new Error('Сохранённая запись не подтверждена.');
    resolved('Движение сохранено.');accept(null);await load(valid);
   }catch(e){if(valid()&&e instanceof CashConflictError){resolved('Запись не внесена. Журнал изменился; откройте новое действие.');accept(null);await load(valid);}else throw e;}
  });
 }
 function submit(e:FormEvent,f:Form){e.preventDefault();if(!available()||formRef.current!==f||pendingRef.current||snapshotRef.current!==f.basis)return;
  try{
   const command:CashCommand={businessId,opId:f.opId,generation:f.basis.generation,expectedRevision:f.basis.revision,action:actionFor(f)};
   planCashMovement(f.basis.rows,businessId,f.basis.generation,command,20000);
   void execute(command);
  }catch(e){setError(message(e));}
 }
 async function review(command:CashCommand){if(!available()||!store||pendingRef.current!==command)return;await run(async valid=>{
  const status=await store.reviewLocalCashMovement(command);if(!valid())return;
  resolved(status==='committed'?'Движение уже сохранено. Повтор не нужен.':status==='absent'?'Запись не найдена. Проверьте журнал и откройте новое действие.':'Идентификатор занят другой записью. Проверьте журнал.');
  accept(null);await load(valid);
 });}
 const locked=parentBusy||busy||!!pending,known=snapshot?.totals,byId=new Map(snapshot?.rows.map(r=>[r.id,r])??[]),reversed=new Set(known?.reversedIds??[]);
 return <><div className="heading"><div><h1>Движения вне заказов</h1><p className="muted">Только записанные здесь доходы, расходы и переводы. Не остаток банковского счёта, не прибыль и не налоговый учёт. Оплаты и возвраты по заказам относятся к отдельному отчёту.</p></div><button className="btn secondary" disabled={locked||!!form} onClick={()=>{if(available()&&!formRef.current&&!pendingRef.current)onBack();}}>{props.backLabel??'К финансам по заказам'}</button></div>
 {error&&<div className="notice error" role="alert">{error}</div>}{notice&&<p role="status">{notice}</p>}{busy&&<p role="status">Проверяем или сохраняем движения…</p>}
 {pending&&!busy&&<section className="card"><h2>Проверьте сохранение</h2><p>Результат не подтверждён. Повтор той же операции не создаёт дубликат.</p><div className="actions"><button className="btn secondary" disabled={parentBusy} onClick={()=>void execute(pending)}>Повторить ту же операцию</button><button className="btn secondary" disabled={parentBusy} onClick={()=>void review(pending)}>Сверить с журналом</button></div></section>}
 <div className="actions"><button className="btn secondary" disabled={locked||!!form} onClick={()=>void refresh()}>Обновить</button>{(['income','expense','transfer'] as const).map(kind=><button key={kind} className="btn" disabled={locked||!!form||!snapshot} onClick={()=>open(kind)}>{kind==='transfer'?'Перевод':'Добавить '+(kind==='income'?'доход':'расход')}</button>)}</div>
 {known&&<section className="card"><h2>Итоги записанных движений</h2><p className="muted">За всё время, после сторнирований. Переводы между своими счетами не являются доходом или расходом.</p><div className="order-metrics"><div><span>Доходы вне заказов</span><strong>{formatMoney(known.income)}</strong></div><div><span>Расходы вне заказов</span><strong>{formatMoney(known.expense)}</strong></div><div><span>Разница доходов и расходов</span><strong>{formatMoney(known.net)}</strong></div><div><span>Переводы между счетами</span><strong>{known.transfers} · общий эффект 0 ₽</strong></div></div><h3>Изменения по записанным операциям, не остатки</h3>{known.accounts.map(a=><p key={a.name}>{a.name}: {formatMoney(a.net)}</p>)}</section>}
 {form&&<section className="card"><h2>{labels[form.kind]}</h2>{form.kind==='reverse'&&<p>Запись #{byId.get(form.targetId)?.revision}: {byId.has(form.targetId)?describe(byId.get(form.targetId)!):'Недоступна'}. Сторнирование отменяет её влияние на локальный журнал, но не удаляет исходную запись и не выполняет настоящий банковский возврат.</p>}<form className="form" onSubmit={e=>submit(e,form)}>
 <label>Фактическая дата<input type="date" required disabled={locked} value={form.date} onChange={e=>change(form,{date:e.target.value})}/></label>
 {form.kind!=='reverse'&&<><label>Сумма, ₽<input inputMode="decimal" required disabled={locked} value={form.amount} onChange={e=>change(form,{amount:e.target.value})}/></label>
 <datalist id="cash-account-aliases">{known?.accounts.map(a=><option key={a.name} value={a.name}/>)}</datalist><label>{form.kind==='transfer'?'Со счёта':'Счёт (название)'}<input required maxLength={100} list="cash-account-aliases" disabled={locked} value={form.account} onChange={e=>change(form,{account:e.target.value})}/></label>
 {form.kind==='transfer'?<label>На счёт<input required maxLength={100} list="cash-account-aliases" disabled={locked} value={form.toAccount} onChange={e=>change(form,{toAccount:e.target.value})}/></label>:<><label>Категория<input required maxLength={100} disabled={locked} value={form.category} onChange={e=>change(form,{category:e.target.value})}/></label><label>Источник / получатель (необязательно)<input maxLength={200} disabled={locked} value={form.source} onChange={e=>change(form,{source:e.target.value})}/></label></>}
 <label>Способ оплаты<select disabled={locked} value={form.method} onChange={e=>change(form,{method:e.target.value as CashMethod})}>{Object.entries(CASH_METHODS).map(([v,t])=><option key={v} value={v}>{t}</option>)}</select></label></>}
 <label>{form.kind==='reverse'?'Причина / примечание':'Примечание (необязательно)'}<textarea maxLength={2000} disabled={locked} value={form.note} onChange={e=>change(form,{note:e.target.value})}/></label>
 <div className="actions"><button type="submit" className="btn" disabled={locked}>Подтвердить {form.kind==='reverse'?'сторнирование':'движение'}</button><button type="button" className="btn secondary" disabled={locked} onClick={()=>{if(available()&&formRef.current===form&&!pendingRef.current){edit(null);setError('');}}}>Отмена</button></div></form></section>}
 {snapshot&&<section className="card"><h2>Журнал</h2>{!snapshot.rows.length&&<p>Нет записанных движений.</p>}{snapshot.rows.slice().reverse().slice(0,limit).map(row=><div key={row.id} className="order-line-view"><strong>#{row.revision} · {row.action.date} · {describe(row)}</strong>
 {row.action.kind==='reverse'&&<p>Исправляет запись #{byId.get(row.action.targetId)?.revision}: {byId.has(row.action.targetId)?describe(byId.get(row.action.targetId)!):''}</p>}
 {row.action.kind==='income'||row.action.kind==='expense'?<p>{row.action.category} · {CASH_METHODS[row.action.method]}{row.action.source?' · '+row.action.source:''}</p>:row.action.kind==='transfer'?<p>{CASH_METHODS[row.action.method]}</p>:null}
 {row.action.note&&<p style={{whiteSpace:'pre-wrap'}}>{row.action.note}</p>}{reversed.has(row.id)?<p className="muted">Сторнировано</p>:row.action.kind!=='reverse'?<button className="btn secondary" disabled={locked||!!form} onClick={()=>open('reverse',row.id)}>Сторнировать</button>:null}</div>)}{snapshot.rows.length>limit&&<button className="btn secondary" disabled={locked} onClick={()=>setLimit(n=>n+30)}>Показать ещё</button>}</section>}
 </>;
}
