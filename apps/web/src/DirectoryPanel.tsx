import { useEffect,useLayoutEffect,useRef,useState,type FormEvent } from 'react';
import { createClient,updateClient,phoneDuplicateSuggestions,type Client } from '../../../packages/domain/src/clients.ts';
import { createCatalogItem,updateCatalogItem,type CatalogItem,type CatalogKind,type PriceRule } from '../../../packages/domain/src/catalog.ts';
import { formatMoney } from '../../../packages/domain/src/money.ts';
import type { ProfileId } from '../../../packages/domain/src/workspace.ts';
import type { Unit } from '../../../packages/domain/src/orders.ts';
import { DirectoryRevisionConflictError } from './directory-store.ts';
import { DirectoryCsvPanel } from './DirectoryCsvPanel.tsx';
import type { LocalStore } from './local-store.ts';
import { ORDER_CHANNEL,STATUS_LABEL,UNITS } from './order-view.ts';
import { prepaymentForm,prepaymentCaption,type PrepaymentForm,readClientOrderHistory,type ClientOrderHistory,DIRECTORY_CHANNEL,CATALOG_KIND_LABELS,PRICE_MODE_LABELS,makeClientForm,makeCatalogForm,formFromDirectory,prepareDirectoryCommand,makeDirectoryConflict,resolveDirectoryConflict,previewCatalog,searchClients,filterCatalog,directoryFields,switchCatalogPriceMode,type PriceDrafts,type DirectoryEntry,type DirectoryEdit,type DirectoryCommand,type DirectoryConflict,type ClientForm,type CatalogForm,type CatalogFilter } from './directory-view.ts';

type Kind='client'|'catalog';
type Props={kind:Kind;profile:ProfileId;parentBusy:boolean;isParentBusy:()=>boolean;store:LocalStore|null;businessId:string;demo:boolean;demoEntries:readonly DirectoryEntry[];onDemoEntry:(entry:DirectoryEntry)=>void;onInteractionState:(dirty:boolean,busy:boolean)=>void};
const isClient=(entry:DirectoryEntry):entry is Client=>'phone'in entry;
const isCatalog=(entry:DirectoryEntry):entry is CatalogItem=>'priceRule'in entry;
const errorText=(error:unknown)=>error instanceof Error?error.message:'Не удалось сохранить запись.';
const priceText=(value:number|null)=>value===null?'Цена уточняется':formatMoney(value);
const kindOf=(entry:DirectoryEntry):Kind=>isClient(entry)?'client':'catalog';
type DirectoryScope={store:LocalStore|null;businessId:string;kind:Kind;demo:boolean};
type HistorySelection={scope:DirectoryScope;id:string};
type HistoryState={selection:HistorySelection;loading:boolean;data?:ClientOrderHistory;error?:string};
const historyAmount=(amount:number|null)=>amount===null?'Неизвестно':formatMoney(amount);

export function DirectoryPanel({kind,profile,parentBusy,isParentBusy,store,businessId,demo,demoEntries,onDemoEntry,onInteractionState}:Props){
 const scopeRef=useRef<DirectoryScope>({store,businessId,kind,demo});
 if(scopeRef.current.store!==store||scopeRef.current.businessId!==businessId||scopeRef.current.kind!==kind||scopeRef.current.demo!==demo)scopeRef.current={store,businessId,kind,demo};
 const scope=scopeRef.current,scopeCurrent=()=>scopeRef.current===scope;
 const [rows,setRows]=useState<DirectoryEntry[]>([]),[loading,setLoading]=useState(!demo),[loadError,setLoadError]=useState('');
 const [listScope,setListScope]=useState<DirectoryScope|null>(null),[listSequence,setListSequence]=useState(0),listCurrent=demo||listScope===scope;
 const [history,setHistory]=useState<HistoryState|null>(null),historyRef=useRef<HistorySelection|null>(null),historySeq=useRef(0);
 const [error,setError]=useState(''),[success,setSuccess]=useState(''),[busy,setBusy]=useState(false);
 const [csvOpen,setCsvOpen]=useState(false);
 const [lastSaved,setLastSaved]=useState<DirectoryEntry|null>(null);
 const resultRef=useRef<HTMLDivElement|null>(null),priceDrafts=useRef<PriceDrafts>({});
 const [search,setSearch]=useState(''),[filter,setFilter]=useState<CatalogFilter>('active');
 const [editing,setEditingState]=useState<DirectoryEdit|null>(null),editingRef=useRef<DirectoryEdit|null>(null);
 function setEditing(next:DirectoryEdit|null|((previous:DirectoryEdit|null)=>DirectoryEdit|null)){const current=typeof next==='function'?next(editingRef.current):next;editingRef.current=current;setEditingState(current);}
 const [pending,setPending]=useState<DirectoryCommand|null>(null),[conflict,setConflict]=useState<DirectoryConflict|null>(null),[missing,setMissing]=useState(false);
 const busyRef=useRef(false),loadSeq=useRef(0),channel=useRef<BroadcastChannel|null>(null);
 // A broadcast/refresh retires row callbacks immediately, not only after
 // React rerenders or the replacement list resolves.
 const listAuthorized=()=>scopeCurrent()&&listCurrent&&(demo||loadSeq.current===listSequence&&!loadError);
 const source=demo?demoEntries:listCurrent?rows:[];
 const clients=source.filter(isClient),catalog=source.filter(isCatalog);
 const count=kind==='client'?clients.length:catalog.length;
 const title=kind==='client'?'Клиенты':'Товары и услуги';
 const newLabel=kind==='client'?'Добавить клиента':'Добавить позицию';
 function upsert(entry:DirectoryEntry){
  if(!scopeCurrent()||entry.businessId!==businessId)return;
  setRows(current=>current.some(row=>row.id===entry.id)?current.map(row=>row.id===entry.id&&row.revision<=entry.revision?entry:row):[...current,entry]);
 }
 async function refresh(){
  if(demo||!scopeCurrent())return;
  const seq=++loadSeq.current;setLoading(true);
  if(!store){setListScope(scope);setRows([]);setLoadError('Локальное хранилище недоступно.');setLoading(false);return;}
  if(busyRef.current)return;
  try{
   const next=kind==='client'?await store.listLocalClients():await store.listLocalCatalogItems();
   if(next.some(row=>row.businessId!==businessId))throw new Error('Справочник относится к другому бизнесу.');
   if(scopeCurrent()&&seq===loadSeq.current){setRows(next);setListScope(scope);setListSequence(seq);setLoadError('');}
  }catch(e){if(scopeCurrent()&&seq===loadSeq.current){if(!listCurrent)setRows([]);setListScope(scope);setLoadError(errorText(e));}}
  finally{if(scopeCurrent()&&seq===loadSeq.current)setLoading(false);}
 }
 async function refreshHistory(selection:HistorySelection){
  if(!scopeCurrent()||selection.scope!==scope||historyRef.current!==selection||!store||demo||isParentBusy())return;
  const seq=++historySeq.current,valid=()=>scopeCurrent()&&historyRef.current===selection&&seq===historySeq.current;
  setHistory({selection,loading:true});
  try{const data=await readClientOrderHistory(store,businessId,selection.id);if(valid()&&!isParentBusy())setHistory({selection,loading:false,data});}
  catch(e){if(valid())setHistory({selection,loading:false,error:errorText(e)});}
 }
 function refreshOpenHistory(){const current=historyRef.current;if(current)void refreshHistory(current);}
 function openHistory(entry:Client){
  if(!listAuthorized()||demo||kind!=='client'||entry.businessId!==businessId||!store||isParentBusy()||busyRef.current||editing||pending||conflict||csvOpen||historyRef.current?.scope===scope)return;
  const selection={scope,id:entry.id};historyRef.current=selection;void refreshHistory(selection);
 }
 function closeHistory(selection:HistorySelection){
  if(!scopeCurrent()||historyRef.current!==selection)return;
  historyRef.current=null;historySeq.current++;setHistory(null);
 }
 useEffect(()=>{
  if(demo){setLoading(false);return;}
  const orders=kind==='client'&&'BroadcastChannel'in window?new BroadcastChannel(ORDER_CHANNEL):null;
  const workspace=kind==='client'&&'BroadcastChannel'in window?new BroadcastChannel('business-helper-local'):null;
  if(orders)orders.onmessage=e=>{if(e.data?.businessId===businessId)refreshOpenHistory();};
  if(workspace)workspace.onmessage=()=>{void refresh();refreshOpenHistory();};
  if('BroadcastChannel'in window){const bc=new BroadcastChannel(DIRECTORY_CHANNEL);channel.current=bc;bc.onmessage=e=>{if(e.data?.businessId===businessId&&e.data?.kind===kind){void refresh();refreshOpenHistory();}};}
  setLoading(true);void refresh();const focus=()=>{void refresh();refreshOpenHistory();};window.addEventListener('focus',focus);
  return()=>{loadSeq.current++;historySeq.current++;historyRef.current=null;channel.current?.close();channel.current=null;orders?.close();workspace?.close();window.removeEventListener('focus',focus);};
 },[scope]);
 useEffect(()=>{if(!parentBusy)refreshOpenHistory();},[parentBusy]);
 useLayoutEffect(()=>{onInteractionState(Boolean(editing||pending||conflict||csvOpen),busy||Boolean(pending));return()=>onInteractionState(false,false);},[editing,pending,conflict,busy,csvOpen]);
 useEffect(()=>{
  const warn=(event:BeforeUnloadEvent)=>{if(editing||pending||conflict||csvOpen||busyRef.current){event.preventDefault();event.returnValue='';}};
  window.addEventListener('beforeunload',warn);return()=>window.removeEventListener('beforeunload',warn);
 },[editing,pending,conflict,csvOpen]);
 function open(entry:DirectoryEntry|null){
  if(!listAuthorized()||editingRef.current!==editing||historyRef.current?.scope===scope||isParentBusy()||busyRef.current||pending)return;
  priceDrafts.current={};setLastSaved(null);
  setEditing({original:entry,form:entry?formFromDirectory(entry):kind==='client'?makeClientForm():makeCatalogForm(undefined,undefined,profile)});setMissing(false);setConflict(null);setError('');setSuccess('');
 }
 function discard(){
  if(editingRef.current!==editing||isParentBusy()||busyRef.current||pending)return;
  if(window.confirm('Уйти без сохранения введённых данных?')){setEditing(null);setConflict(null);setMissing(false);setError('');setSuccess('');}
 }
 function changeClient(patch:Partial<Pick<ClientForm,'name'|'phone'|'contact'|'note'>>){
  if(editingRef.current!==editing||isParentBusy()||busyRef.current||pending||missing)return;
  setEditing(prev=>prev?.form.kind==='client'?{...prev,form:{...prev.form,...patch}}:prev);
 }
 function changeCatalog(patch:Partial<Pick<CatalogForm,'name'|'itemKind'|'unit'|'active'|'cost'|'priceMode'|'priceValue'>>){
  if(editingRef.current!==editing||isParentBusy()||busyRef.current||pending||missing)return;
  setEditing(prev=>prev?.form.kind==='catalog'?{...prev,form:{...prev.form,...patch}}:prev);
 }
 function changePrepayment(edit:DirectoryEdit,draft:PrepaymentForm){
  if(!scopeCurrent()||editingRef.current!==edit||isParentBusy()||busyRef.current||pending||missing||conflict)return;
  setEditing({...edit,form:{...edit.form,prepayment:draft}});
 }
 function changePriceMode(mode:PriceRule['kind']){
  if(editingRef.current!==editing||isParentBusy()||busyRef.current||pending||missing||editing?.form.kind!=='catalog')return;
  const next=switchCatalogPriceMode(editing.form,mode,priceDrafts.current);priceDrafts.current=next.drafts;setEditing({...editing,form:next.form});
 }
 function demoCommand(command:DirectoryCommand):DirectoryEntry{
  const current=source.find(row=>kindOf(row)===command.kind&&row.id===command.input.id)??null;
  if(command.expectedRevision===null){if(current)throw new Error('Запись уже существует.');return command.kind==='client'?createClient(command.input):createCatalogItem(command.input);}
  if(!current||current.revision!==command.expectedRevision)throw new DirectoryRevisionConflictError(current);
  if(command.kind==='client'&&isClient(current)){
   const {name,phone,contact,note,prepaymentRule}=command.input;return updateClient(current,command.expectedRevision,{name,phone,contact,note,prepaymentRule});
  }
  if(command.kind==='catalog'&&isCatalog(current)){
   const {name,kind,unit,active,unitCost,priceRule,prepaymentRule}=command.input;return updateCatalogItem(current,command.expectedRevision,{name,kind,unit,active,unitCost,priceRule,prepaymentRule});
  }
  throw new Error('Записи справочника не совпадают.');
 }
 async function execute(command:DirectoryCommand){
  if(isParentBusy()||busyRef.current)return;
  busyRef.current=true;onInteractionState(true,true);setBusy(true);setPending(command);setError('');setSuccess('');loadSeq.current++;
  try{
   let next:DirectoryEntry;
   if(demo){next=demoCommand(command);onDemoEntry(next);}
   else{
    if(!store)throw new Error('Локальное хранилище недоступно.');
    if(command.kind==='client')next=command.expectedRevision===null?await store.createLocalClient(command.input,command.opId):await store.updateLocalClient(command.input,command.expectedRevision,command.opId);
    else next=command.expectedRevision===null?await store.createLocalCatalogItem(command.input,command.opId):await store.updateLocalCatalogItem(command.input,command.expectedRevision,command.opId);
    upsert(next);try{channel.current?.postMessage({businessId,kind});}catch{/* The transaction is already committed. */}
   }
   setPending(null);setEditing(null);setConflict(null);setMissing(false);setLastSaved(next);setSuccess(demo?'Запись сохранена в демо.':'Запись сохранена на устройстве.');
  }catch(e){
   setError(errorText(e));
   if(e instanceof DirectoryRevisionConflictError&&editing?.original){
    if(!e.current){setPending(null);setMissing(true);setError('Запись больше недоступна. Вернитесь к списку; новая запись автоматически не создаётся.');}
    else{
     try{const compared=makeDirectoryConflict(editing.original,e.current,command);if(!demo)upsert(e.current);setConflict(compared);setPending(null);}
     catch(compareError){setError(errorText(compareError));}
    }
   }else if(demo)setPending(null);
  }finally{
   busyRef.current=false;setBusy(false);
   if(!demo)void refresh();
  }
 }
 async function submit(event:FormEvent){
  event.preventDefault();if(!editing||editingRef.current!==editing||!scopeCurrent()||isParentBusy()||busyRef.current||pending||conflict||missing)return;
  try{const command=prepareDirectoryCommand(editing,businessId);await execute(command);}catch(e){setError(errorText(e));}
 }
 function choose(choice:'current'|'proposed'){
  if(!conflict||isParentBusy()||busyRef.current||pending)return;
  priceDrafts.current={};setEditing(resolveDirectoryConflict(conflict,choice));setConflict(null);setError('');setSuccess('Версия выбрана. Проверьте поля и сохраните явно.');
 }
 useEffect(()=>{if(lastSaved)resultRef.current?.focus();},[lastSaved]);
 const savedCurrent=lastSaved&&listAuthorized()&&source.some(row=>kindOf(row)===kindOf(lastSaved)&&JSON.stringify(row)===JSON.stringify(lastSaved))?lastSaved:null;
 const alerts=<>{error&&<div className="notice error" role="alert">{error}</div>}{success&&<div className="notice" role="status" tabIndex={-1} ref={resultRef}>{success}{savedCurrent&&<><p><strong>{savedCurrent.name}</strong>{isCatalog(savedCurrent)?' · '+(savedCurrent.active?'Активна':'Неактивна'):''}</p><p className="muted">Запись может быть скрыта текущим поиском или фильтром.</p><button type="button" className="btn secondary" disabled={parentBusy} onClick={()=>open(savedCurrent)}>Открыть сохранённую запись</button></>}</div>}{loadError&&<div className="notice error" role="alert">Не удалось обновить справочник. {loadError}<button type="button" className="btn secondary" disabled={parentBusy||busy} onClick={()=>void refresh()}>Повторить загрузку</button></div>}{pending&&<section className="card"><h2>Проверьте сохранение</h2><p className="muted">Результат сохранения не подтверждён. Повтор той же операции не создаёт вторую запись.</p><button type="button" className="btn secondary" disabled={parentBusy||busy} onClick={()=>void execute(pending)}>Повторить ту же операцию</button></section>}</>;
 if(!listCurrent)return <><div className="heading"><h1>{title}</h1></div><p role="status">Загрузка справочника…</p></>;
 if(history&&history.selection.scope===scope&&historyRef.current===history.selection&&!demo){
  const selection=history.selection,data=!parentBusy&&!history.loading?history.data:undefined;
  return <><div className="heading"><div><h1>История заказов</h1>{data&&<p className="muted">Клиент: {data.client.name}</p>}</div><div className="actions"><button className="btn secondary" onClick={()=>closeHistory(selection)}>К клиентам</button><button className="btn secondary" disabled={parentBusy||history.loading} onClick={()=>void refreshHistory(selection)}>Обновить историю</button></div></div>
   {(history.loading||parentBusy)&&<p role="status">Загружаем историю…</p>}{history.error&&!parentBusy&&<div className="notice error" role="alert">История заказов не подтверждена. {history.error}</div>}
   {data&&<><section className="card"><h2>Связанные заказы ({data.linked.length})</h2><p className="muted">По сохранённому идентификатору клиента. Включены закрытые и архивные заказы; суммы из фактической истории.</p>{!data.linked.length&&<p>Связанных заказов пока нет.</p>}</section>
    <div className="grid card-grid">{data.linked.map(({order,summary})=><article className="card order-card" key={order.id}><div className="order-top"><h2>{order.title}</h2><span className="status">{STATUS_LABEL[order.status]}{order.archived?' · Архив':''}</span></div>
     <p className="muted">Создан: {order.createdAt?new Date(order.createdAt).toLocaleDateString('ru-RU'):'Не указано'} · Срок: {order.dueDate??'Не установлен'}</p><p className="muted">Имя в заказе: {order.clientSnapshot?.name}</p>
     <strong>{order.confirmed?'Стоимость':'Предварительная стоимость'}: {historyAmount(summary.total)}</strong><p>Получено: {formatMoney(summary.received)} · Возвращено: {formatMoney(summary.refunded)}</p>
     {order.confirmed?<p>Осталось получить: {historyAmount(summary.remainingDue)} · Нужно вернуть: {historyAmount(summary.refundDue)}</p>:<p className="muted">Черновик не является денежным обязательством.</p>}
    </article>)}</div>
    {!!data.unverified.length&&<section className="card"><h2>Неподтверждённые ссылки ({data.unverified.length})</h2><p className="muted">Старые заказы с тем же идентификатором, но без сохранённого снимка клиента. Не включены в связанную историю. Проверьте клиента в разделе «Заказы».</p>{data.unverified.map(order=><p key={order.id}>{order.title} · {STATUS_LABEL[order.status]}{order.archived?' · Архив':''}</p>)}</section>}
   </>}
  </>;
 }
 function versionCard(label:string,entry:DirectoryEntry){return <section className="card"><h2>{label}</h2><dl className="directory-fields">{directoryFields(entry).map(field=><div key={field.label}><dt>{field.label}</dt><dd>{field.value}</dd></div>)}</dl></section>;}
 if(conflict)return <><div className="heading"><div><h1>Запись изменена в другом окне</h1><p className="muted">Ничего не перезаписано. Сравните три версии.</p></div><button type="button" className="btn secondary" disabled={parentBusy||busy} onClick={discard}>Назад</button></div>{alerts}<div className="grid card-grid">{versionCard('При открытии',conflict.original)}{versionCard('Сейчас в базе',conflict.current)}{versionCard('Ваш вариант',conflict.proposed)}</div><div className="actions"><button type="button" className="btn secondary" disabled={parentBusy||busy} onClick={()=>choose('current')}>Загрузить актуальные данные</button><button type="button" className="btn" disabled={parentBusy||busy} onClick={()=>choose('proposed')}>Оставить мой вариант для проверки</button></div></>;
 if(editing){
  const form=editing.form,disabled=parentBusy||busy||!!pending||missing,prepayment=form.prepayment??prepaymentForm(undefined,form.kind);
  const duplicates=form.kind==='client'?phoneDuplicateSuggestions(clients,businessId,form.phone,form.id):[];
  const preview=form.kind==='catalog'?previewCatalog(form,businessId):null;
  const heading=form.kind==='client'?(editing.original?'Изменить клиента':'Новый клиент'):(editing.original?'Изменить позицию':'Новая позиция');
  return <><div className="heading"><div><h1>{heading}</h1><p className="muted">{form.kind==='client'?'Телефон, контакт и заметка необязательны.':'Цена и себестоимость вводятся за одну выбранную единицу.'}</p></div><button type="button" className="btn secondary" disabled={parentBusy||busy||!!pending} onClick={discard}>Назад</button></div>{alerts}
   <section className="card"><form className="form" onSubmit={submit}>
   {form.kind==='client'?<>
    <label>Имя клиента<input value={form.name} required disabled={disabled} onChange={e=>changeClient({name:e.target.value})}/></label>
    <label>Телефон (необязательно)<input type="tel" value={form.phone} disabled={disabled} onChange={e=>changeClient({phone:e.target.value})}/></label>
    <label>Другой контакт (необязательно)<input value={form.contact} disabled={disabled} onChange={e=>changeClient({contact:e.target.value})}/></label>
    <label>Заметка<textarea value={form.note} disabled={disabled} onChange={e=>changeClient({note:e.target.value})}/></label>
    {duplicates.length>0&&<section className="notice"><h2>Совпадение номера телефона</h2><p>Один номер может быть у нескольких клиентов. Это подсказка, а не объединение записей.</p>{duplicates.map(client=><div key={client.id} className="directory-match"><strong>{client.name}</strong><span>{client.phone}</span><button type="button" className="btn secondary" disabled={disabled} aria-label={'Открыть существующего клиента: '+client.name} onClick={()=>{if(window.confirm('Открыть существующего клиента? Несохранённые поля будут отброшены.'))open(client);}}>Открыть существующего</button></div>)}</section>}
   </>:<>
    <label>Название<input value={form.name} required maxLength={200} disabled={disabled} onChange={e=>changeCatalog({name:e.target.value})}/></label>
    <div className="order-field-grid"><label>Вид позиции<select value={form.itemKind} disabled={disabled} onChange={e=>changeCatalog({itemKind:e.target.value as CatalogKind})}>{Object.entries(CATALOG_KIND_LABELS).map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></label><label>Единица измерения<select value={form.unit} disabled={disabled} onChange={e=>changeCatalog({unit:e.target.value as Unit})}>{Object.entries(UNITS).map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></label></div>
    {(form.itemKind==='recipe'||form.itemKind==='kit')&&<p className="muted">Пока сохраняется только вид позиции. Состав и материалы подключаются отдельно.</p>}
    <label className="check"><input type="checkbox" checked={form.active} disabled={disabled} onChange={e=>changeCatalog({active:e.target.checked})}/>Активная позиция</label>
    <label>Себестоимость за единицу, ₽ (необязательно)<input inputMode="decimal" value={form.cost} disabled={disabled} placeholder="Неизвестна" onChange={e=>changeCatalog({cost:e.target.value})}/></label>
    <label>Способ расчёта цены<select value={form.priceMode} disabled={disabled} onChange={e=>changePriceMode(e.target.value as PriceRule['kind'])}>{Object.entries(PRICE_MODE_LABELS).map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></label>
    <label>{form.priceMode==='manual'?'Цена за единицу, ₽ (необязательно)':form.priceMode==='markup'?'Наценка, %':'Желаемая прибыль за единицу, ₽'}<input inputMode="decimal" value={form.priceValue} required={form.priceMode!=='manual'} disabled={disabled} placeholder={form.priceMode==='manual'?'Уточняется':''} onChange={e=>changeCatalog({priceValue:e.target.value})}/></label>
    <div className="notice"><strong>Цена за единицу: {preview?priceText(preview.unitPrice):'Проверьте поля'}</strong>{preview&&preview.unitPrice===null&&form.priceMode!=='manual'&&<p>Без себестоимости цена не рассчитана.</p>}</div>
   </>}
   <fieldset className="order-line-form"><legend>{form.kind==='client'?'Индивидуальная предоплата':'Предоплата'}</legend>
    <label>Условие предоплаты<select aria-label="Условие предоплаты" value={prepayment.mode} disabled={disabled} onChange={e=>{const mode=e.target.value as PrepaymentForm['mode'];changePrepayment(editing,{mode,value:mode===prepayment.mode?prepayment.value:''});}}>{form.kind==='client'&&<option value="inherit">По товарам и услугам</option>}<option value="none">Без предоплаты</option><option value="fixed">Фиксированная сумма</option><option value="percent">Процент от стоимости</option></select></label>
    {(prepayment.mode==='fixed'||prepayment.mode==='percent')&&<label>{prepayment.mode==='fixed'?(form.kind==='client'?'Сумма за весь заказ, ₽':'Сумма за единицу, ₽'):'Предоплата, %'}<input aria-label="Значение предоплаты" inputMode="decimal" value={prepayment.value} required disabled={disabled} onChange={e=>changePrepayment(editing,{...prepayment,value:e.target.value})}/></label>}
    <p className="muted">{form.kind==='client'?'Индивидуальное условие важнее условий товаров и услуг.':'Фиксированная сумма умножается на количество, процент считается от стоимости позиции.'} Условие предоплаты не означает фактическое поступление средств.</p>
   </fieldset>
   <button type="submit" className="btn" disabled={disabled}>{busy?'Сохраняем…':form.kind==='client'&&duplicates.length?'Сохранить отдельным клиентом':editing.original?'Сохранить изменения':form.kind==='client'?'Сохранить клиента':'Сохранить позицию'}</button>
   </form></section></>;
 }
 if(csvOpen&&store&&!demo)return <DirectoryCsvPanel kind={kind} businessId={businessId} store={store} parentBusy={parentBusy} isParentBusy={isParentBusy}
  onBusy={value=>{busyRef.current=value;setBusy(value);onInteractionState(true,value);if(value)loadSeq.current++;}}
  onChanged={()=>{try{channel.current?.postMessage({businessId,kind});}catch{/* Already committed. */}void refresh();}}
  onClose={()=>{setCsvOpen(false);void refresh();}}/>;
 const visible=kind==='client'?searchClients(clients,search):filterCatalog(catalog,filter,search);
 return <><div className="heading"><div><h1>{title}</h1><p className="muted">{demo?'Демо-записи не затрагивают реальный бизнес.':kind==='client'?'Локальный справочник клиентов':'Локальный каталог и цены'}</p></div>{count>0&&<button type="button" className="btn" disabled={parentBusy||loading||!!loadError||busy} onClick={()=>open(null)}>+ {newLabel}</button>}</div>{alerts}
  {!demo&&store&&!loading&&!loadError&&<div className="actions"><button className="btn secondary" disabled={parentBusy||busy} onClick={()=>{if(listAuthorized()&&historyRef.current?.scope!==scope&&!isParentBusy()&&!busyRef.current){setCsvOpen(true);onInteractionState(true,false);}}}>Импорт и экспорт таблиц (CSV / XLSX)</button></div>}
  {loading&&<p role="status">Загрузка справочника…</p>}
  {!loading&&!loadError&&<><section className="card order-filter"><label>Поиск<input type="search" value={search} onChange={e=>setSearch(e.target.value)} placeholder={kind==='client'?'Имя, телефон или контакт':'Название позиции'}/></label>{kind==='catalog'&&<label>Доступность<select value={filter} onChange={e=>setFilter(e.target.value as CatalogFilter)}><option value="active">Активные</option><option value="inactive">Неактивные</option><option value="all">Все позиции</option></select></label>}</section>
  {count===0?<section className="card"><h2>{kind==='client'?'Клиентов ещё нет':'Каталог пока пуст'}</h2><p className="muted">{kind==='client'?'Добавьте клиента вручную, если нужно сохранить контакт.':'Добавьте товар, услугу, рецепт или комплект.'}</p><button type="button" className="btn" disabled={parentBusy} onClick={()=>open(null)}>{newLabel}</button></section>:!visible.length?<section className="card"><h2>Нет записей по фильтру</h2></section>:<div className="grid card-grid">{visible.map(entry=><article className="card directory-card" key={entry.id}><h2>{entry.name}</h2>{isClient(entry)?<><p>{entry.phone??'Телефон не указан'}</p>{entry.contact&&<p className="muted">{entry.contact}</p>}</>:<><p className="muted">{CATALOG_KIND_LABELS[entry.kind]} · {UNITS[entry.unit]} · {entry.active?'Активна':'Неактивна'}</p><strong>{priceText(entry.unitPrice)} за единицу</strong><p className="muted">Себестоимость: {entry.unitCost===null?'Неизвестна':formatMoney(entry.unitCost)} за единицу</p></>}{entry.prepaymentRule&&<p className="muted">Предоплата: {prepaymentCaption(entry.prepaymentRule,isClient(entry)?'client':'catalog')}</p>}<button type="button" className="btn secondary" aria-label={'Изменить: '+entry.name} disabled={parentBusy} onClick={()=>open(entry)}>Изменить</button>{isClient(entry)&&!demo&&<button type="button" className="btn secondary" aria-label={'История заказов: '+entry.name} disabled={parentBusy||busy} onClick={()=>openHistory(entry)}>История заказов</button>}</article>)}</div>}
  </>}
 </>;
}
