import { useEffect,useRef,useState,type FormEvent } from 'react';
import { applyOrderCommand,createOrder,orderActionFingerprint,orderSummary,type Order,type OrderAction,type OrderCommand,type Unit } from '../../../packages/domain/src/orders.ts';
import { formatMoney,parseMoney,parseQuantity } from '../../../packages/domain/src/money.ts';
import { captureOrderIntent,commandFromIntent,createOrderPreview,displayAmount,filterOrders,formFromOrder,formatQuantity,makeEditConflict,resolveOrderEdit,makeLineForm,makeOrderForm,orderBoard,ORDER_STATUSES,STATUS_LABEL,toOrderInput,UNITS,type LineForm,type OrderFilter,type OrderForm,type OrderIntent,type OrderEditConflict } from './order-view.ts';
import type { LocalStore } from './local-store.ts';

export const ORDER_CHANNEL='bh-orders-v3';
type ActionForm={kind:'receive'|'refund'|'fulfill_line'|'cancel_line'|'cancel_all'|'set_price';lineId?:string;value:string;intent:OrderIntent};
type Editing={form:OrderForm;existing:Order|null;detailsOnly:boolean};
const errorText=(e:unknown)=>e instanceof Error?e.message:'Не удалось сохранить заказ.';
const unitEntries=Object.entries(UNITS) as [Unit,string][];

export function OrdersPanel({store,businessId,demo,onChanged,onInteractionState}:{store:LocalStore|null;businessId:string;demo:boolean;onChanged:()=>void;onInteractionState:(dirty:boolean,busy:boolean)=>void}){
 const [orders,setOrders]=useState<Order[]>([]);
 const [loading,setLoading]=useState(!demo);
 const [loadError,setLoadError]=useState('');
 const [error,setError]=useState('');
 const [success,setSuccess]=useState('');
 const [busy,setBusy]=useState(false);
 const busyRef=useRef(false),loadSeq=useRef(0),pendingRefresh=useRef(false),channel=useRef<BroadcastChannel|null>(null);
 const [filter,setFilter]=useState<OrderFilter>('all'),[search,setSearch]=useState(''),[mode,setMode]=useState<'list'|'board'>('list');
 const [selectedId,setSelectedId]=useState<string|null>(null);
 const [editing,setEditing]=useState<Editing|null>(null);
 const [actionForm,setActionForm]=useState<ActionForm|null>(null);
 const [failedCommand,setFailedCommand]=useState<OrderCommand|null>(null);
 const [editConflict,setEditConflict]=useState<OrderEditConflict|null>(null);
 const actionRef=useRef<HTMLElement|null>(null);
 useEffect(()=>{if(actionForm){const section=actionRef.current;section?.scrollIntoView({block:'start'});(section?.querySelector('input')??section?.querySelector('h2'))?.focus();}},[actionForm?.kind,actionForm?.lineId]);

 function upsert(order:Order){
  setOrders(current=>current.some(o=>o.id===order.id)?current.map(o=>o.id===order.id&&o.revision<=order.revision?order:o):[...current,order]);
 }
 async function refresh(){
  if(demo)return;
  if(!store){setLoadError('Локальное хранилище недоступно.');setLoading(false);return;}
  if(busyRef.current){pendingRefresh.current=true;return;}
  const seq=++loadSeq.current;
  pendingRefresh.current=false;
  try{
   const next=await store.listLocalOrders();
   if(seq===loadSeq.current){setOrders(next);setLoadError('');}
  }catch(e){if(seq===loadSeq.current)setLoadError(errorText(e));}
  finally{if(seq===loadSeq.current)setLoading(false);}
 }
 useEffect(()=>{
  if(demo){setLoading(false);return;}
  if('BroadcastChannel'in window){
   const bc=new BroadcastChannel(ORDER_CHANNEL);channel.current=bc;
   bc.onmessage=e=>{if(e.data?.businessId===businessId)void refresh();};
  }
  void refresh();
  const focus=()=>void refresh();window.addEventListener('focus',focus);
  return ()=>{loadSeq.current++;channel.current?.close();channel.current=null;window.removeEventListener('focus',focus);};
 },[store,businessId,demo]);
 useEffect(()=>{onInteractionState(Boolean(editing||actionForm||failedCommand),busy);return()=>onInteractionState(false,false);},[editing,actionForm,failedCommand,busy]);
 useEffect(()=>{
  const warn=(event:BeforeUnloadEvent)=>{if(editing||actionForm||busyRef.current||failedCommand){event.preventDefault();event.returnValue='';}};
  window.addEventListener('beforeunload',warn);return()=>window.removeEventListener('beforeunload',warn);
 },[editing,actionForm,failedCommand]);
 function notify(){
  if(!demo){channel.current?.postMessage({businessId});onChanged();}
 }
 function begin(){
  if(busyRef.current)return false;
  busyRef.current=true;setBusy(true);setError('');setSuccess('');loadSeq.current++;
  return true;
 }
 function end(){
  busyRef.current=false;setBusy(false);
  if(pendingRefresh.current)void refresh();
 }
 async function runCommand(command:OrderCommand):Promise<boolean>{
  if(!begin())return false;
  try{
   let next:Order;
   if(demo){
    const current=orders.find(o=>o.id===command.orderId);
    if(!current)throw new Error('Заказ не найден.');
    next=applyOrderCommand(current,command);
   }else{
    if(!store)throw new Error('Локальные данные недоступны.');
    next=await store.applyLocalOrder(command);
   }
   upsert(next);setFailedCommand(null);setActionForm(null);if(command.action.type==='replace_draft'||command.action.type==='set_details'){setEditing(null);setEditConflict(null);}setSuccess('Изменение сохранено'+(demo?' в демо.':' на устройстве.'));notify();return true;
  }catch(e){setError(errorText(e));if(!demo){setFailedCommand(command);pendingRefresh.current=true;}return false;}
  finally{end();}
 }
 function commandFor(o:Order,action:OrderAction,opId:string=crypto.randomUUID()):OrderCommand{
  return {businessId,orderId:o.id,opId,expectedRevision:o.revision,action};
 }
 async function reviewFailed(){
  if(!failedCommand||!store||busyRef.current)return;
  if(!begin())return;
  try{
   const actual=await store.readLocalOrder(failedCommand.orderId);
   if(!actual)throw new Error('Заказ не найден.');
   upsert(actual);
   const op=actual.operations.find(x=>x.id===failedCommand.opId);
   if(op&&op.fingerprint!==orderActionFingerprint(failedCommand.action))throw new Error('Найдена другая операция с тем же идентификатором.');
   if(op){setSuccess('Операция уже была сохранена. Повтор не нужен.');setEditing(null);setEditConflict(null);setActionForm(null);}
   else{
    setSuccess('Операция не записана. Версия обновлена; проверьте свои поля, прежде чем сохранять.');
    if(editing?.existing?.id===actual.id&&editing.existing.revision!==actual.revision){
     setEditConflict(makeEditConflict(editing.existing,actual,editing.form));
     setSuccess('Заказ изменён в другом окне. Сравните три версии и выберите, с какими данными продолжить.');
    }else{
     setEditing(prev=>prev?.existing?.id===actual.id?{...prev,existing:actual,detailsOnly:actual.confirmed,form:{...prev.form,opId:crypto.randomUUID()}}:prev);
    }
    setActionForm(prev=>prev?{...prev,intent:captureOrderIntent(actual)}:prev);
   }
   setFailedCommand(null);
  }catch(e){setError(errorText(e));}
  finally{end();}
 }
 function openNew(){setEditing({form:makeOrderForm(),existing:null,detailsOnly:false});setError('');setSuccess('');}
 function openOrder(o:Order){setSelectedId(o.id);setError('');setSuccess('');setFailedCommand(null);setActionForm(null);}
 function changeField<K extends keyof OrderForm>(key:K,value:OrderForm[K]){
  setEditing(prev=>prev?{...prev,form:{...prev.form,[key]:value}}:null);
 }
 function changeLine(id:string,patch:Partial<LineForm>){
  setEditing(prev=>prev?{...prev,form:{...prev.form,lines:prev.form.lines.map(l=>l.id===id?{...l,...patch}:l)}}:null);
 }
 async function saveForm(event:FormEvent){
  event.preventDefault();
  if(!editing||busyRef.current)return;
  const {form,existing,detailsOnly}=editing;
  try{
   const input=toOrderInput(form,businessId),preview=createOrder(input);
   if(existing){
    const details={title:preview.title,dueDate:preview.dueDate,notes:preview.notes,clientId:preview.clientId};
    const command=commandFor(existing,detailsOnly?{type:'set_details',...details}:{type:'replace_draft',...details,lines:input.lines},form.opId);
    applyOrderCommand(existing,command); // Validate fields before a persistent transaction.
    if(await runCommand(command))setEditing(null);
    return;
   }
   if(!begin())return;
   try{
    if(!demo&&!store)throw new Error('Локальные данные недоступны.');
    const next=demo?preview:await store!.createLocalOrder(input,form.opId);
    upsert(next);setEditing(null);setSelectedId(next.id);setSuccess(demo?'Черновик создан в демо.':'Черновик сохранён на устройстве.');notify();
   }catch(e){setError(errorText(e));pendingRefresh.current=true;}
   finally{end();}
  }catch(e){setError(errorText(e));}
 }
 const selected=orders.find(o=>o.id===selectedId)??null;
 const viewOrders=filterOrders(orders,filter,search);
 const actionLabels:Record<ActionForm['kind'],string>={receive:'Записать полученную оплату',refund:'Записать фактический возврат',fulfill_line:'Отметить выполненное количество',cancel_line:'Отменить часть позиции',cancel_all:'Отменить оставшиеся позиции',set_price:'Уточнить согласованную цену'};
 function openAction(kind:ActionForm['kind'],value='',lineId?:string){if(!selected||actionForm||failedCommand||busy)return;setActionForm({kind,value,lineId,intent:captureOrderIntent(selected)});setError('');setSuccess('');}
 async function submitAction(event:FormEvent){
  event.preventDefault();if(!selected||!actionForm||busy||failedCommand)return;
  try{
   let action:OrderAction;
   switch(actionForm.kind){
    case 'receive':case 'refund':action={type:actionForm.kind,amount:parseMoney(actionForm.value)};break;
    case 'fulfill_line':case 'cancel_line':action={type:actionForm.kind,lineId:actionForm.lineId!,quantityMilli:parseQuantity(actionForm.value)};break;
    case 'cancel_all':action={type:'cancel_all'};break;
    case 'set_price':action={type:'set_price',lineId:actionForm.lineId!,unitPrice:actionForm.value.trim()?parseMoney(actionForm.value):null};break;
   }
   const command=commandFromIntent(actionForm.intent,selected,action);
   applyOrderCommand(selected,command); // Invalid input is editable, never an ambiguous save.
   await runCommand(command);
  }catch(e){setError(errorText(e));}
 }
 function orderCard(o:Order){
  const summary=orderSummary(o);
  return <article className="card order-card" key={o.id}><div className="order-top"><div><h2>{o.title}</h2><p className="muted">{o.dueDate?'Срок: '+o.dueDate:'Срок не установлен'}</p></div><span className="status">{STATUS_LABEL[o.status]}</span></div><strong>{displayAmount(summary.total)}</strong><p className="muted">Получено: {formatMoney(summary.received)}{summary.refunded>0?' · Возвращено '+formatMoney(summary.refunded):''}</p><button className="btn secondary" onClick={()=>openOrder(o)} aria-label={'Открыть заказ: '+o.title}>Подробнее</button></article>;
 }
 const alerts=<>{error&&<div className="notice error" role="alert">{error}</div>}{success&&<div className="notice" role="status">{success}</div>}{failedCommand&&<section className="card"><h2>Проверьте сохранение</h2><p className="muted">Не отправляйте новую операцию, пока не проверена предыдущая.</p><div className="actions"><button className="btn secondary" disabled={busy} onClick={()=>void runCommand(failedCommand)}>Повторить ту же операцию</button>{!demo&&<button className="btn secondary" disabled={busy} onClick={()=>void reviewFailed()}>Сверить с базой</button>}</div></section>}</>;

 if(editConflict){
  const show=(label:string,f:OrderForm)=><section className="card"><h2>{label}</h2><p><strong>{f.title||'Без названия'}</strong></p><p className="muted">Срок: {f.dueDate||'Не установлен'}</p><p>Комментарий: {f.notes||'Нет'}</p><p>Клиент: {f.clientId??'Не указан'}</p>{f.lines.map(l=><div key={l.id} className="order-line-view"><strong>{l.label||'Без названия'}</strong><p>{l.quantity} {UNITS[l.unit]} · Цена {l.price||'Уточняется'} · Себестоимость за единицу {l.cost||'Неизвестна'}</p></div>)}</section>;
  function choose(choice:'current'|'proposed'){
   if(!editConflict)return;
   setEditing(resolveOrderEdit(editConflict,choice));setEditConflict(null);setError('');setSuccess('Версия выбрана. Проверьте поля и явно сохраните изменения.');
  }
  return <><div className="heading"><div><h1>Заказ изменился в другом окне</h1><p className="muted">Ничего не перезаписано. Сравните версии перед решением.</p></div></div>{alerts}<div className="grid card-grid">{show('При открытии',editConflict.original)}{show('Сейчас в базе',editConflict.current)}{show('Ваш вариант',editConflict.proposed)}</div>{editConflict.actual.confirmed&&<div className="notice">Заказ уже подтверждён: состав и количество останутся как в базе, даже если вы сохраните свои детали.</div>}<div className="actions"><button className="btn secondary" onClick={()=>choose('current')}>Загрузить актуальные данные</button><button className="btn" onClick={()=>choose('proposed')}>{editConflict.actual.confirmed?'Оставить мои название, срок и комментарий':'Оставить мой вариант для проверки'}</button></div></>;
 }
 if(editing){
  const form=editing.form,preview=createOrderPreview(form,businessId);
  return <><div className="heading"><div><h1>{editing.existing?'Изменить заказ':'Новый заказ'}</h1><p className="muted">{editing.detailsOnly?'Редактируются только название, срок и комментарий.':'Можно оформить вручную без клиента и каталога.'}</p></div><button className="btn secondary" disabled={busy||!!failedCommand} onClick={()=>{if(window.confirm('Уйти без сохранения введённых данных?'))setEditing(null);}}>Назад</button></div>{alerts}
  <section className="card"><form className="form" onSubmit={saveForm}>
   <label>Название заказа (необязательно)<input value={form.title} maxLength={200} disabled={busy||!!failedCommand} onChange={e=>changeField('title',e.target.value)}/></label>
   <label>Срок выполнения (необязательно)<input type="date" value={form.dueDate} disabled={busy||!!failedCommand} onChange={e=>changeField('dueDate',e.target.value)}/></label>
   <label>Комментарий<textarea value={form.notes} maxLength={2000} disabled={busy||!!failedCommand} onChange={e=>changeField('notes',e.target.value)}/></label>
   {!editing.detailsOnly&&<><h2>Позиции</h2>{form.lines.map((l,i)=><fieldset className="order-line-form" key={l.id}><legend>Позиция {i+1}</legend>
    <label>Название<input value={l.label} maxLength={200} required disabled={busy||!!failedCommand} onChange={e=>changeLine(l.id,{label:e.target.value})}/></label>
    <div className="order-field-grid"><label>Количество<input inputMode="decimal" value={l.quantity} required disabled={busy||!!failedCommand} onChange={e=>changeLine(l.id,{quantity:e.target.value})}/></label><label>Единица<select value={l.unit} disabled={busy||!!failedCommand} onChange={e=>changeLine(l.id,{unit:e.target.value as Unit})}>{unitEntries.map(([id,caption])=><option key={id} value={id}>{caption}</option>)}</select></label></div>
    <p className="muted">Цена и себестоимость указываются за одну выбранную единицу.</p><div className="order-field-grid"><label>Цена за единицу, ₽<input inputMode="decimal" value={l.price} placeholder="Уточняется" disabled={busy||!!failedCommand} onChange={e=>changeLine(l.id,{price:e.target.value})}/></label><label>Себестоимость за единицу, ₽ (необязательно)<input inputMode="decimal" value={l.cost} placeholder="Неизвестна" disabled={busy||!!failedCommand} onChange={e=>changeLine(l.id,{cost:e.target.value})}/></label></div>
    {form.lines.length>1&&<button className="btn secondary" type="button" disabled={busy||!!failedCommand} onClick={()=>changeField('lines',form.lines.filter(x=>x.id!==l.id))}>Убрать позицию</button>}
   </fieldset>)}
   <button className="btn secondary" type="button" disabled={busy||!!failedCommand} onClick={()=>changeField('lines',[...form.lines,makeLineForm()])}>+ Добавить позицию</button>
   <div className="notice"><strong>Итого: {preview?displayAmount(preview.total):'Проверьте позиции'}</strong></div></>}
   <button type="submit" className="btn" disabled={busy||!!failedCommand}>{busy?'Сохраняем…':editing.existing?'Сохранить изменения':'Сохранить заказ как черновик'}</button>
  </form></section></>;
 }
 if(selected){
  const s=orderSummary(selected);
  return <><div className="heading"><div><p className="eyebrow">{STATUS_LABEL[selected.status]}</p><h1>{selected.title}</h1><p className="muted">{selected.dueDate?'Срок: '+selected.dueDate:'Срок не установлен'}</p></div><button className="btn secondary" disabled={busy||!!failedCommand} onClick={()=>{if(actionForm&&!window.confirm('Отменить заполненное действие?'))return;setSelectedId(null);setActionForm(null);}}>К списку</button></div>{alerts}
  <section className="card"><h2>Расчёты</h2><div className="order-metrics"><div><span>{selected.confirmed?'Стоимость':'Предварительная стоимость'}</span><strong>{displayAmount(s.total)}</strong></div>{selected.confirmed&&<><div><span>Получено</span><strong>{formatMoney(s.received)}</strong></div><div><span>Возвращено</span><strong>{formatMoney(s.refunded)}</strong></div><div><span>Осталось получить</span><strong>{s.remainingDue===null?'Неизвестно':formatMoney(s.remainingDue)}</strong></div>{s.refundDue!==null&&s.refundDue>0&&<div className="refund"><span>Нужно вернуть</span><strong>{formatMoney(s.refundDue)}</strong></div>}<div><span>Прибыль по выполненному</span><strong>{!selected.lines.some(l=>l.fulfilledMilli>0)?'Нет выполнения':s.recognizedProfit===null?'Неизвестна':formatMoney(s.recognizedProfit)}</strong></div></>}</div>
  <div className="actions">{selected.status==='draft'?<><button className="btn" disabled={busy||!!failedCommand} onClick={()=>void runCommand(commandFor(selected,{type:'confirm'}))}>Подтвердить заказ</button><button className="btn secondary" disabled={busy||!!failedCommand||!!actionForm} onClick={()=>setEditing({form:formFromOrder(selected),existing:selected,detailsOnly:false})}>Изменить черновик</button></>:<>
    {s.remainingDue!==null&&s.remainingDue>0&&<button className="btn" disabled={busy||!!failedCommand||!!actionForm} onClick={()=>openAction('receive',formatMoney(s.remainingDue!).replace(' ₽',''))}>Записать полученную оплату</button>}
    {s.refundDue!==null&&s.refundDue>0&&<button className="btn secondary" disabled={busy||!!failedCommand||!!actionForm} onClick={()=>openAction('refund',formatMoney(s.refundDue!).replace(' ₽',''))}>Записать фактический возврат</button>}
    <button className="btn secondary" disabled={busy||!!failedCommand||!!actionForm} onClick={()=>setEditing({form:formFromOrder(selected),existing:selected,detailsOnly:true})}>Изменить детали</button>
  </>}</div></section>
  {actionForm&&<section className="card order-action" ref={actionRef}><h2 tabIndex={-1}>{actionLabels[actionForm.kind]}</h2>{actionForm.intent.expectedRevision!==selected.revision&&<div className="notice error" role="alert">Заказ изменился. Действие не будет применено к новой версии, пока не откроете его заново.</div>}{actionForm.lineId&&<p><strong>{selected.lines.find(l=>l.id===actionForm.lineId)?.label}</strong> · {selected.lines.find(l=>l.id===actionForm.lineId)?UNITS[selected.lines.find(l=>l.id===actionForm.lineId)!.unit]:''} · Остаток: {formatQuantity(selected.lines.filter(l=>l.id===actionForm.lineId).reduce((sum,l)=>sum+l.quantityMilli-l.fulfilledMilli-l.cancelledMilli,0))}</p>}<form className="form" onSubmit={submitAction}>
   {actionForm.kind==='receive'||actionForm.kind==='refund'?<><p className="muted">Отметь только уже полученные или возвращённые деньги. Приложение не проводит банковский платёж. Сейчас {actionForm.kind==='receive'?'к получению':'к возврату'}: {displayAmount(actionForm.kind==='receive'?s.remainingDue:s.refundDue)}.</p><label>Сумма, ₽<input inputMode="decimal" value={actionForm.value} required disabled={busy||!!failedCommand} onChange={e=>setActionForm({...actionForm,value:e.target.value})}/></label></>:actionForm.kind==='cancel_all'?<p>Все невыполненные позиции будут отменены. Уже выполненные и фактические платежи останутся в истории.</p>:<label>{actionForm.kind==='set_price'?'Цена за единицу, ₽':'Количество'}<input inputMode="decimal" value={actionForm.value} required={actionForm.kind!=='set_price'} disabled={busy||!!failedCommand} onChange={e=>setActionForm({...actionForm,value:e.target.value})}/></label>}
   <div className="actions"><button className="btn" type="submit" disabled={busy||!!failedCommand||actionForm.intent.expectedRevision!==selected.revision}>{busy?'Сохраняем…':actionForm.kind==='receive'?'Подтвердить запись оплаты':actionForm.kind==='refund'?'Подтвердить запись возврата':actionForm.kind==='cancel_all'||actionForm.kind==='cancel_line'?'Подтвердить отмену':actionForm.kind==='fulfill_line'?'Подтвердить выполнение':'Сохранить цену'}</button><button className="btn secondary" type="button" disabled={busy||!!failedCommand} onClick={()=>setActionForm(null)}>Отмена</button></div>
  </form></section>}
  {selected.notes&&<section className="card"><h2>Комментарий</h2><p>{selected.notes}</p></section>}
  <section className="card"><h2>Позиции заказа</h2>{selected.lines.map(l=>{
   const remaining=l.quantityMilli-l.fulfilledMilli-l.cancelledMilli;
   return <div key={l.id} className="order-line-view"><strong>{l.label}</strong><p className="muted">{formatQuantity(l.quantityMilli)} {UNITS[l.unit]} · {displayAmount(l.unitPrice)} за единицу</p><p className="muted">Выполнено {formatQuantity(l.fulfilledMilli)} · Отменено {formatQuantity(l.cancelledMilli)} · Осталось {formatQuantity(remaining)}</p>
    <div className="actions">{selected.confirmed&&remaining>0&&<><button className="btn secondary" disabled={busy||!!failedCommand||!!actionForm} onClick={()=>openAction('fulfill_line',formatQuantity(remaining),l.id)}>Отметить выполнение</button><button className="btn secondary" disabled={busy||!!failedCommand||!!actionForm} onClick={()=>openAction('cancel_line',formatQuantity(remaining),l.id)}>Отменить часть</button></>}
    {selected.confirmed&&(l.unitPrice===null||l.fulfilledMilli===0)&&l.cancelledMilli<l.quantityMilli&&<button className="btn secondary" disabled={busy||!!failedCommand||!!actionForm} onClick={()=>openAction('set_price',l.unitPrice===null?'':formatMoney(l.unitPrice).replace(' ₽',''),l.id)}>Уточнить цену</button>}</div>
   </div>;
  })}
  {selected.confirmed&&selected.lines.some(l=>l.quantityMilli>l.fulfilledMilli+l.cancelledMilli)&&<button className="btn secondary danger" disabled={busy||!!failedCommand||!!actionForm} onClick={()=>openAction('cancel_all')}>Отменить остаток заказа</button>}
  </section>

  {selected.payments.length>0&&<section className="card"><h2>История оплат</h2>{selected.payments.map(p=><p key={p.operationId}>{p.kind==='received'?'Получено':'Возвращено'}: <strong>{formatMoney(p.amount)}</strong></p>)}</section>}
  </>;
 }
 return <><div className="heading"><div><h1>Заказы</h1><p className="muted">{demo?'Демо-заказы не затрагивают реальный бизнес.':'Локальный журнал заказов и оплат'}</p></div>{orders.length>0&&<button className="btn" disabled={loading||!!loadError||busy} onClick={openNew}>+ Новый заказ</button>}</div>{alerts}
 {loadError&&<div className="notice error" role="alert">{loadError}<button className="btn secondary" onClick={()=>void refresh()}>Повторить загрузку</button></div>}
 {loading&&<p role="status">Загружаем заказы…</p>}
 {!loading&&!loadError&&<><section className="card order-filter"><div className="actions"><button className="btn secondary" aria-pressed={mode==='list'} onClick={()=>setMode('list')}>Список</button><button className="btn secondary" aria-pressed={mode==='board'} onClick={()=>setMode('board')}>Доска</button></div><label>Поиск<input type="search" value={search} onChange={e=>setSearch(e.target.value)} placeholder="Название или позиция"/></label><label>Статус<select value={filter} onChange={e=>setFilter(e.target.value as OrderFilter)}><option value="all">Все заказы</option>{ORDER_STATUSES.map(s=><option key={s.id} value={s.id}>{s.label}</option>)}</select></label></section>
 {orders.length===0?<section className="card"><h2>Заказов ещё нет</h2><p className="muted">Создайте первый вручную, даже если у вас пока нет каталога и клиента.</p><button className="btn" onClick={openNew}>Создать первый заказ</button></section>:!viewOrders.length?<section className="card"><h2>Нет заказов по фильтру</h2></section>:mode==='list'?<div className="grid card-grid">{viewOrders.map(orderCard)}</div>:<div className="order-board">{orderBoard(orders,filter,search).map(col=><section className="order-column" key={col.id}><h2>{col.label} ({col.orders.length})</h2>{col.orders.map(orderCard)}</section>)}</div>}
 </>}</>;
}
