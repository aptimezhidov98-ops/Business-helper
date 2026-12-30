import {useEffect,useLayoutEffect,useRef,useState,type FormEvent} from 'react';
import type {LocalStore} from './local-store.ts';
import {stockSummaryV2,type StockCommand,type StockSummaryV2} from '../../../packages/domain/src/stock.ts';
import type {Unit} from '../../../packages/domain/src/orders.ts';
import {ORDER_CHANNEL,UNITS} from './order-view.ts';
import {DIRECTORY_CHANNEL} from './directory-view.ts';
import {captureStockMovement,prepareStockMovement,stockMovementCurrent,stockReceiptStatus,stockMovementLabel,stockMovementNames,stockQty,type StockDirectoryRow,type StockDirectorySnapshot,type ManualStockMode,type StockMovementIntent} from './stock-view.ts';

const err=(e:unknown)=>e instanceof Error?e.message:'Не удалось получить данные склада.';
function metrics(summary:StockSummaryV2,unit:Unit){return <div className="order-metrics"><div><span>Физически</span><strong>{stockQty(summary.physicalMilli,unit)}</strong></div><div><span>В резерве</span><strong>{stockQty(summary.reservedMilli,unit)}</strong></div><div><span>Доступно</span><strong>{stockQty(summary.availableMilli,unit)}</strong></div><div className={summary.shortMilli?'refund':undefined}><span>Не хватает</span><strong>{stockQty(summary.shortMilli,unit)}</strong></div></div>;}
type Props={store:LocalStore|null;businessId:string;demo:boolean;parentBusy:boolean;isParentBusy:()=>boolean;onInteractionState:(dirty:boolean,busy:boolean)=>void};
export function StockPanel({store,businessId,demo,parentBusy,isParentBusy,onInteractionState}:Props){
 const [snapshot,setSnapshot]=useState<StockDirectorySnapshot|null>(null),[loading,setLoading]=useState(!demo),[loadError,setLoadError]=useState('');
 const [selectedId,setSelectedId]=useState<string|null>(null),[search,setSearch]=useState(''),[historyLimit,setHistoryLimit]=useState(20);
 const [form,setForm]=useState<{intent:StockMovementIntent;value:string}|null>(null),[pending,setPending]=useState<StockCommand|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[success,setSuccess]=useState('');
 const snapshotRef=useRef<StockDirectorySnapshot|null>(null),pendingRef=useRef<StockCommand|null>(null),busyRef=useRef(false),seq=useRef(0),queued=useRef(false),channel=useRef<BroadcastChannel|null>(null),mounted=useRef(true);
 function accept(value:StockDirectorySnapshot|null){snapshotRef.current=value;setSnapshot(value);}
 async function refresh(){
  if(demo)return;if(busyRef.current){queued.current=true;return;}
  const request=++seq.current;queued.current=false;snapshotRef.current=null;setLoading(true);setLoadError('');
  try{if(!store)throw new Error('Локальное хранилище недоступно.');const value=await store.readLocalStockDirectory();if(value.businessId!==businessId)throw new Error('Склад относится к другому бизнесу.');if(request===seq.current&&mounted.current)accept(value);}
  catch(e){if(request===seq.current&&mounted.current){accept(null);setLoadError(err(e));}}
  finally{if(request===seq.current&&mounted.current)setLoading(false);}
 }
 useEffect(()=>{
  mounted.current=true;if(demo)return;
  const stock='BroadcastChannel'in window?new BroadcastChannel(ORDER_CHANNEL):null,directory='BroadcastChannel'in window?new BroadcastChannel(DIRECTORY_CHANNEL):null;channel.current=stock;
  if(stock)stock.onmessage=e=>{if(e.data?.businessId===businessId&&e.data.stockChanged!==false)void refresh();};if(directory)directory.onmessage=e=>{if(e.data?.businessId===businessId&&e.data.kind==='catalog')void refresh();};
  const focus=()=>void refresh();window.addEventListener('focus',focus);void refresh();
  return()=>{mounted.current=false;seq.current++;stock?.close();directory?.close();channel.current=null;window.removeEventListener('focus',focus);};
 },[store,businessId,demo]);
 useLayoutEffect(()=>{onInteractionState(!!form||!!pending,busy||!!pending);return()=>onInteractionState(false,false);},[form,pending,busy]);
 useEffect(()=>{const warn=(e:BeforeUnloadEvent)=>{if(form||pendingRef.current||busyRef.current){e.preventDefault();e.returnValue='';}};window.addEventListener('beforeunload',warn);return()=>window.removeEventListener('beforeunload',warn);},[form]);
 function editable(){return !isParentBusy()&&!busyRef.current&&!pendingRef.current;}
 function select(id:string,opening=false){
  if(!editable())return;const row=snapshotRef.current?.rows.find(r=>r.item.id===id);if(!row)return;
  try{const nextForm=opening?{intent:captureStockMovement(row,'opening',crypto.randomUUID()),value:''}:null;setSelectedId(id);setHistoryLimit(20);setError('');setSuccess('');setForm(nextForm);}
  catch(e){setError(err(e));setSuccess('');}
 }
 function openMovement(mode:ManualStockMode){if(!editable()||form)return;const row=snapshotRef.current?.rows.find(r=>r.item.id===selectedId);if(!row)return;try{setForm({intent:captureStockMovement(row,mode,crypto.randomUUID()),value:''});setError('');setSuccess('');}catch(e){setError(err(e));}}
 function back(){if(!editable())return;if(form&&!window.confirm('Отменить заполненное складское действие?'))return;setSelectedId(null);setForm(null);setError('');setSuccess('');}
 function begin(){if(isParentBusy()||busyRef.current)return false;busyRef.current=true;onInteractionState(true,true);setBusy(true);setError('');setSuccess('');seq.current++;setLoading(false);return true;}
 function clearResolved(){pendingRef.current=null;setPending(null);setForm(null);}
 async function execute(command:StockCommand){
  if(pendingRef.current&&pendingRef.current!==command||!begin())return;
  pendingRef.current=command;setPending(command);let committed=false;
  try{
   if(!store)throw new Error('Локальное хранилище недоступно.');const ledger=await store.applyLocalStock(command);committed=true;
   if(!mounted.current)return;
   const current=snapshotRef.current;if(current)accept({...current,rows:current.rows.map(row=>row.item.id===ledger.scope.catalogId?{...row,ledger,summary:stockSummaryV2(ledger)}:row)});
   clearResolved();setSuccess('Движение сохранено на устройстве.');try{channel.current?.postMessage({businessId,stockChanged:true});}catch{}
  }catch(e){if(mounted.current)setError(err(e));}
  finally{busyRef.current=false;if(mounted.current){setBusy(false);if(committed||queued.current)void refresh();}}
 }
 async function review(){
  const command=pendingRef.current;if(!command||!begin())return;
  try{
   if(!store)throw new Error('Локальное хранилище недоступно.');const actual=await store.readLocalStockDirectory();if(actual.businessId!==businessId)throw new Error('Склад относится к другому бизнесу.');
   const row=actual.rows.find(r=>r.item.id===command.catalogId),status=stockReceiptStatus(row?.ledger??null,command);if(!mounted.current)return;
   accept(actual);clearResolved();setLoadError('');
   if(status==='committed'){setSuccess('Операция уже была сохранена. Повтор не нужен.');try{channel.current?.postMessage({businessId,stockChanged:true});}catch{}}else if(status==='absent')setSuccess('Операция не записана. Проверьте актуальные остатки и откройте действие заново.');else setError('Этот идентификатор занят другой операцией. Проверьте актуальные остатки.');
  }catch(e){if(mounted.current)setError(err(e));}
  finally{busyRef.current=false;if(mounted.current){setBusy(false);if(queued.current)void refresh();}}
 }
 function submit(e:FormEvent){e.preventDefault();if(!form||!editable())return;try{
  const current=snapshotRef.current?.rows.find(r=>r.item.id===form.intent.row.item.id)??null;if(!stockMovementCurrent(form.intent,current))throw new Error('Склад или карточка изменились. Откройте действие заново.');
  void execute(prepareStockMovement(form.intent,form.value).command);
 }catch(e){setError(err(e));}}
 const row=snapshot?.rows.find(r=>r.item.id===selectedId)??null,locked=parentBusy||busy||!!pending;
 let preview:ReturnType<typeof prepareStockMovement>|null=null,previewError='';if(form&&form.value.trim()){try{preview=prepareStockMovement(form.intent,form.value);}catch(e){previewError=err(e);}}
 const stale=!!form&&(!row||!stockMovementCurrent(form.intent,row));
 if(demo)return <><div className="heading"><div><h1>Склад</h1><p className="muted">Демонстрационный режим</p></div></div><section className="card"><p>Реальные остатки доступны в локальном бизнесе. Демо не включает складской учёт и не изменяет данные.</p></section></>;
 const alerts=<>{error&&<div className="notice error" role="alert">{error}</div>}{success&&<div className="notice" role="status">{success}</div>}{loadError&&<div className="notice error" role="alert">Остатки не подтверждены. {loadError}<button type="button" className="btn secondary" disabled={locked} onClick={()=>void refresh()}>Повторить загрузку</button></div>}{busy&&<p role="status">Проверяем или сохраняем движение…</p>}{pending&&!busy&&<section className="card"><h2>Проверьте сохранение</h2><p>Результат не подтверждён. Не создавайте новое движение до проверки предыдущего.</p><div className="actions"><button className="btn secondary" disabled={parentBusy||busy} onClick={()=>void execute(pending)}>Повторить ту же операцию</button><button className="btn secondary" disabled={parentBusy||busy} onClick={()=>void review()}>Сверить с базой</button></div></section>}</>;
 if(selectedId)return <><div className="heading"><div><h1>{row?.item.name??form?.intent.row.item.name??'Карточка склада'}</h1>{row&&<p className="muted">{UNITS[row.item.unit]} · {row.item.active?'Активная':'Неактивная'} позиция каталога</p>}</div><button className="btn secondary" disabled={locked} onClick={back}>К списку</button></div>{alerts}{loading&&<p role="status">Проверяем актуальные остатки…</p>}
 {!loading&&!loadError&&row&&<section className="card">{row.summary?metrics(row.summary,row.item.unit):<p>Учёт не включён · Остаток неизвестен.</p>}{!form&&<div className="actions">{(row.ledger?['intake','writeoff','adjust']:['opening']).map(mode=><button key={mode} className="btn secondary" disabled={locked} onClick={()=>openMovement(mode as ManualStockMode)}>{stockMovementNames[mode as ManualStockMode]}</button>)}</div>}</section>}
 {!loading&&!loadError&&!row&&<div className="notice error" role="alert">Карточка больше недоступна на складе. Вернитесь к списку.</div>}
 {form&&<section className="card order-action"><h2>{stockMovementNames[form.intent.mode]}</h2>{stale&&!loading&&<p className="notice error">Данные изменились. Закройте действие и откройте его заново.</p>}<form className="form" onSubmit={submit}><label>{form.intent.mode==='adjust'?'Фактический остаток после пересчёта':form.intent.mode==='opening'?'Начальный фактический остаток (0, если товара нет)':'Количество'}, {UNITS[form.intent.row.item.unit]}<input inputMode="decimal" required value={form.value} disabled={locked} onChange={e=>{if(editable())setForm({...form,value:e.target.value});}}/></label>
 {previewError&&<p className="muted">{previewError}</p>}{preview&&<div className="notice"><strong>Предварительно</strong><p>Физически до: {preview.before?stockQty(preview.before.physicalMilli,form.intent.row.item.unit):'Неизвестно'} · после: {stockQty(preview.after.physicalMilli,form.intent.row.item.unit)}.</p><p>После: резерв {stockQty(preview.after.reservedMilli,form.intent.row.item.unit)}, доступно {stockQty(preview.after.availableMilli,form.intent.row.item.unit)}, нехватка {stockQty(preview.after.shortMilli,form.intent.row.item.unit)}.</p></div>}
 <div className="actions"><button className="btn" type="submit" disabled={locked||loading||stale||!preview}>Подтвердить движение</button><button className="btn secondary" type="button" disabled={locked} onClick={()=>{if(editable()){setForm(null);setError('');}}}>Отмена</button></div></form></section>}
 {!loading&&!loadError&&row?.ledger&&<section className="card"><h2>История движений</h2><p className="muted">В порядке записи, последние {Math.min(historyLimit,row.ledger.events.length)} из {row.ledger.events.length}.</p>{row.ledger.events.slice(-historyLimit).map(event=><p className="order-line-view" key={event.opId}>#{event.revision} · {stockMovementLabel(event,row.item.unit)}</p>)}{historyLimit<row.ledger.events.length&&<button className="btn secondary" disabled={locked} onClick={()=>setHistoryLimit(n=>n+20)}>Показать ещё</button>}</section>}</>;
 const rows=snapshot?.rows.filter(r=>r.item.name.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()))??[];
 return <><div className="heading"><div><h1>Склад</h1><p className="muted">Физические товары из каталога, один локальный склад.</p></div><button className="btn secondary" disabled={locked||loading} onClick={()=>void refresh()}>Обновить</button></div>{alerts}{loading&&<p role="status">Загрузка склада…</p>}
 {!loading&&!loadError&&snapshot&&<><section className="card order-filter"><label>Поиск товара<input type="search" value={search} onChange={e=>setSearch(e.target.value)}/></label></section>{!snapshot.rows.length?<section className="card"><h2>Нет товаров для склада</h2><p>Добавьте физический товар в каталоге.</p></section>:!rows.length?<section className="card">Нет товаров по поиску.</section>:<div className="grid card-grid">{rows.map(r=><article key={r.item.id} className="card directory-card"><h2>{r.item.name}</h2><p className="muted">{UNITS[r.item.unit]} · {r.item.active?'Активная':'Неактивная'} позиция</p>{r.summary?metrics(r.summary,r.item.unit):<p>Учёт не включён · Остаток неизвестен</p>}<button className="btn secondary" disabled={locked} onClick={()=>select(r.item.id,!r.ledger)}>{r.ledger?'Открыть товар':'Включить учёт'}</button></article>)}</div>}</>}
 </>;
}
