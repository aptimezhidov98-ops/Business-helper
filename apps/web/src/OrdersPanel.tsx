import { useEffect,useLayoutEffect,useRef,useState,type FormEvent } from 'react';
import { applyOrderCommand,createOrder,orderActionFingerprint,orderSummary,type Order,type OrderAction,type OrderCommand,type Unit } from '../../../packages/domain/src/orders.ts';
import { formatMoney,parseMoney,parseQuantity } from '../../../packages/domain/src/money.ts';
import { captureOrderIntent,commandFromIntent,createOrderPreview,displayAmount,filterOrders,formFromOrder,formatQuantity,makeEditConflict,resolveOrderEdit,makeLineForm,makeOrderForm,orderBoard,ORDER_STATUSES,STATUS_LABEL,selectOrderClient,clearOrderClient,selectCatalogLine,detachCatalogLine,orderEditAction,captureOrderCreation,affectedCatalogLineIds,type OrderCreationAttempt,UNITS,type LineForm,type OrderFilter,type OrderForm,type OrderIntent,type OrderEditConflict } from './order-view.ts';
import type { LocalStore } from './local-store.ts';
import { OrderDocuments } from './OrderDocuments.tsx';

import type { Client } from '../../../packages/domain/src/clients.ts';
import type { CatalogItem } from '../../../packages/domain/src/catalog.ts';
import { OrderSourceConflictError } from './order-store.ts';
import { searchClients,filterCatalog,type DirectoryEntry,DIRECTORY_CHANNEL } from './directory-view.ts';

export const ORDER_CHANNEL='bh-orders-v3';
type ActionForm={kind:'receive'|'refund'|'fulfill_line'|'cancel_line'|'cancel_all'|'set_price';lineId?:string;value:string;intent:OrderIntent};
type Editing={form:OrderForm;existing:Order|null;detailsOnly:boolean};
const errorText=(e:unknown)=>e instanceof Error?e.message:'Не удалось сохранить заказ.';
const unitEntries=Object.entries(UNITS) as [Unit,string][];

const clientCaption=(value:Pick<OrderForm,'clientId'|'clientSnapshot'>)=>value.clientSnapshot?`${value.clientSnapshot.name} · данные на момент выбора (версия ${value.clientSnapshot.clientRevision})`:value.clientId?`Имя не сохранено (старая ссылка ${value.clientId})`:'Не указан';
function catalogCaption(line:Pick<LineForm,'catalogSnapshot'>){const s=line.catalogSnapshot;return s?`${s.name} · данные на момент выбора (версия ${s.catalogVersion}) · Цена в каталоге при выборе: ${s.unitPrice===null?'Уточняется':formatMoney(s.unitPrice)} · Себестоимость в каталоге при выборе: ${s.unitCost===null?'Неизвестна':formatMoney(s.unitCost)}`:'';}

export function OrdersPanel({store,businessId,businessName,demo,demoEntries,parentBusy,isParentBusy,onChanged,onWorkspaceChanged,onInteractionState}:{store:LocalStore|null;businessId:string;businessName:string;demo:boolean;demoEntries:readonly DirectoryEntry[];parentBusy:boolean;isParentBusy:()=>boolean;onChanged:()=>void;onWorkspaceChanged:()=>void;onInteractionState:(dirty:boolean,busy:boolean)=>void}){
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
 const [failedCreate,setFailedCreate]=useState<OrderCreationAttempt|null>(null);
 const [sourceConflict,setSourceConflict]=useState<OrderSourceConflictError|null>(null);
 const [sourceConflictLines,setSourceConflictLines]=useState<string[]>([]);
 const [sourceSearch,setSourceSearch]=useState('');
 const [catalogSearch,setCatalogSearch]=useState<Record<string,string>>({});
 const [choices,setChoices]=useState<{clients:Client[]|null;catalog:CatalogItem[]|null;clientError:string;catalogError:string;loading:boolean}>({clients:null,catalog:null,clientError:'',catalogError:'',loading:false});
 const choiceSeq=useRef(0);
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
 async function refreshSources(){
  if(demo)return;
  const seq=++choiceSeq.current;
  setChoices(prev=>({...prev,loading:true}));
  if(!store){setChoices({clients:null,catalog:null,clientError:'Справочник клиентов недоступен.',catalogError:'Каталог недоступен.',loading:false});return;}
  const [clients,catalog]=await Promise.allSettled([store.listLocalClients(),store.listLocalCatalogItems()]);
  if(seq!==choiceSeq.current)return;
  setChoices({clients:clients.status==='fulfilled'?clients.value:null,catalog:catalog.status==='fulfilled'?catalog.value:null,
   clientError:clients.status==='rejected'?errorText(clients.reason):'',catalogError:catalog.status==='rejected'?errorText(catalog.reason):'',loading:false});
 }
 const editingSources=!!editing;
 useEffect(()=>{
  if(!editingSources||demo)return;
  const bc='BroadcastChannel'in window?new BroadcastChannel(DIRECTORY_CHANNEL):null;
  if(bc)bc.onmessage=e=>{if(e.data?.businessId===businessId)void refreshSources();};
  void refreshSources();const focus=()=>void refreshSources();window.addEventListener('focus',focus);
  return()=>{choiceSeq.current++;bc?.close();window.removeEventListener('focus',focus);};
 },[editingSources,store,businessId,demo]);
 useLayoutEffect(()=>{onInteractionState(Boolean(editing||actionForm||failedCommand||failedCreate||editConflict),busy||Boolean(failedCommand||failedCreate));return()=>onInteractionState(false,false);},[editing,actionForm,failedCommand,failedCreate,editConflict,busy]);
 useEffect(()=>{
  const warn=(event:BeforeUnloadEvent)=>{if(editing||actionForm||busyRef.current||failedCommand||failedCreate||editConflict){event.preventDefault();event.returnValue='';}};
  window.addEventListener('beforeunload',warn);return()=>window.removeEventListener('beforeunload',warn);
 },[editing,actionForm,failedCommand,failedCreate,editConflict]);
 function notify(){
  if(!demo){try{channel.current?.postMessage({businessId});}catch{}onChanged();}
 }
 function begin(){
  if(isParentBusy()||busyRef.current)return false;
  busyRef.current=true;onInteractionState(true,true);setBusy(true);setError('');setSuccess('');loadSeq.current++;
  return true;
 }
 function end(){
  busyRef.current=false;setBusy(false);
  if(pendingRefresh.current)void refresh();
 }
 function reportSourceConflict(error:OrderSourceConflictError){
  setSourceConflict(error);setSourceConflictLines(error.sourceKind==='catalog'?(error.affectedLineIds!==undefined?[...error.affectedLineIds]:editing?affectedCatalogLineIds(editing.form,editing.existing,error.sourceId):[]):[]);setFailedCommand(null);setFailedCreate(null);
  setError(error.message+' Заказ не изменён. Обновите справочник, явно выберите источник заново или отвяжите его.');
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
   upsert(next);setSourceConflict(null);setSourceConflictLines([]);setFailedCommand(null);setActionForm(null);if(command.action.type==='replace_draft'||command.action.type==='set_details'){setEditing(null);setEditConflict(null);}setSuccess('Изменение сохранено'+(demo?' в демо.':' на устройстве.'));notify();return true;
  }catch(e){if(e instanceof OrderSourceConflictError)reportSourceConflict(e);else{setError(errorText(e));if(!demo)setFailedCommand(command);}pendingRefresh.current=true;return false;}
  finally{end();}
 }
 function commandFor(o:Order,action:OrderAction,opId:string=crypto.randomUUID()):OrderCommand{
  return {businessId,orderId:o.id,opId,expectedRevision:o.revision,action};
 }
 async function reviewFailed(){
  if(!failedCommand||!store||busyRef.current||isParentBusy())return;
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
 function formEditable(){return !isParentBusy()&&!busyRef.current&&!failedCommand&&!failedCreate;}
 function startEditing(edit:Editing){
  if(!formEditable())return;
  setEditing(edit);setSourceConflict(null);setSourceConflictLines([]);setSourceSearch('');setCatalogSearch({});setError('');setSuccess('');
  if(!demo)setChoices({clients:null,catalog:null,clientError:'',catalogError:'',loading:true});
 }
 function openNew(){startEditing({form:makeOrderForm(),existing:null,detailsOnly:false});}
 function openEdit(order:Order,detailsOnly:boolean){startEditing({form:formFromOrder(order),existing:order,detailsOnly});}
 function openOrder(o:Order){if(!formEditable())return;setSelectedId(o.id);setError('');setSuccess('');setFailedCommand(null);setFailedCreate(null);setSourceConflict(null);setSourceConflictLines([]);setActionForm(null);}
 function discardEdit(){if(formEditable()&&window.confirm('Уйти без сохранения введённых данных?')){setEditing(null);setSourceConflict(null);setSourceConflictLines([]);setEditConflict(null);setError('');}}
 function changeField<K extends keyof OrderForm>(key:K,value:OrderForm[K]){
  if(!formEditable())return;
  setEditing(prev=>prev?{...prev,form:{...prev.form,[key]:value}}:null);
 }
 function changeLine(id:string,patch:Partial<LineForm>){
  if(!formEditable())return;
  setEditing(prev=>prev?{...prev,form:{...prev.form,lines:prev.form.lines.map(l=>l.id===id?{...l,...patch}:l)}}:null);
 }
 function selectedSourceForm(form:OrderForm,resolvesConflict:boolean,lineId?:string){
  if(!editing)return;
  const remaining=sourceConflict?.sourceKind==='catalog'&&resolvesConflict&&lineId?sourceConflictLines.filter(id=>id!==lineId):sourceConflictLines;
  const resolved=resolvesConflict&&(sourceConflict?.sourceKind!=='catalog'||remaining.length===0);
  setEditing({...editing,form:resolved?{...form,opId:crypto.randomUUID()}:form});
  if(resolvesConflict)setSourceConflictLines(remaining);
  if(resolved){setSourceConflict(null);setError('');setSuccess('Источник выбран явно. Проверьте поля и сохраните заказ.');}
 }
 function resolvesCatalogLine(line:LineForm):boolean{
  return sourceConflict?.sourceKind==='catalog'&&(sourceConflictLines.includes(line.id)||(sourceConflict.affectedLineIds===undefined&&!sourceConflictLines.length&&line.catalogSnapshot?.catalogId===sourceConflict.sourceId));
 }
 function chooseClient(client:Client|null){
  if(!editing||!formEditable())return;
  try{const next=client?selectOrderClient(editing.form,client,businessId):clearOrderClient(editing.form);selectedSourceForm(next,sourceConflict?.sourceKind==='client');}
  catch(e){setError(errorText(e));}
 }
 function chooseCatalog(lineId:string,item:CatalogItem|null){
  if(!editing||!formEditable())return;
  const line=editing.form.lines.find(row=>row.id===lineId);if(!line)return;
  if(item&&(line.catalogSnapshot||line.label.trim()||line.price.trim()||line.cost.trim())&&!window.confirm('Выбранная позиция заменит название, единицу, цену и себестоимость. Количество останется. Продолжить?'))return;
  try{
   const next=item?selectCatalogLine(line,item,businessId):detachCatalogLine(line);
   selectedSourceForm({...editing.form,lines:editing.form.lines.map(row=>row.id===lineId?next:row)},resolvesCatalogLine(line),lineId);
  }catch(e){setError(errorText(e));}
 }
 function removeLine(lineId:string){
  if(!editing||!formEditable()||editing.form.lines.length<=1)return;
  const line=editing.form.lines.find(row=>row.id===lineId);
  selectedSourceForm({...editing.form,lines:editing.form.lines.filter(row=>row.id!==lineId)},!!line&&resolvesCatalogLine(line),lineId);
 }
 async function executeCreate(attempt:OrderCreationAttempt){
  if(!begin())return;
  try{
   if(!demo&&!store)throw new Error('Локальные данные недоступны.');
   const next=demo?createOrder(attempt.input):await store!.createLocalOrder(attempt.input,attempt.opId);
   upsert(next);setFailedCreate(null);setSourceConflict(null);setSourceConflictLines([]);setEditing(null);setSelectedId(next.id);setSuccess(demo?'Черновик создан в демо.':'Черновик сохранён на устройстве.');notify();
  }catch(e){if(e instanceof OrderSourceConflictError)reportSourceConflict(e);else{setError(errorText(e));if(!demo)setFailedCreate(attempt);}pendingRefresh.current=true;}
  finally{end();}
 }
 async function saveForm(event:FormEvent){
  event.preventDefault();if(!editing||!formEditable()||sourceConflict)return;
  const {form,existing,detailsOnly}=editing;
  try{
   if(existing){
    const command=commandFor(existing,orderEditAction(form,businessId,detailsOnly),form.opId);
    applyOrderCommand(existing,command); // Validate before persistence.
    if(await runCommand(command))setEditing(null);
   }else await executeCreate(captureOrderCreation(form,businessId));
  }catch(e){setError(errorText(e));}
 }
 const selected=orders.find(o=>o.id===selectedId)??null;
 const viewOrders=filterOrders(orders,filter,search);
 const actionLabels:Record<ActionForm['kind'],string>={receive:'Записать полученную оплату',refund:'Записать фактический возврат',fulfill_line:'Отметить выполненное количество',cancel_line:'Отменить часть позиции',cancel_all:'Отменить оставшиеся позиции',set_price:'Уточнить согласованную цену'};
 function openAction(kind:ActionForm['kind'],value='',lineId?:string){if(!selected||actionForm||!formEditable())return;setActionForm({kind,value,lineId,intent:captureOrderIntent(selected)});setError('');setSuccess('');}
 async function submitAction(event:FormEvent){
  event.preventDefault();if(!selected||!actionForm||!formEditable())return;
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
  return <article className="card order-card" key={o.id}><div className="order-top"><div><h2>{o.title}</h2><p className="muted">{o.dueDate?'Срок: '+o.dueDate:'Срок не установлен'}</p>{o.clientId!==null&&<p className="muted">Клиент: {clientCaption(o)}</p>}</div><span className="status">{STATUS_LABEL[o.status]}</span></div><strong>{displayAmount(summary.total)}</strong><p className="muted">Получено: {formatMoney(summary.received)}{summary.refunded>0?' · Возвращено '+formatMoney(summary.refunded):''}</p><button className="btn secondary" onClick={()=>openOrder(o)} aria-label={'Открыть заказ: '+o.title}>Подробнее</button></article>;
 }
 const affectedPositions=editing?.form.lines.flatMap((line,index)=>sourceConflictLines.includes(line.id)?[`${index+1}: ${line.catalogSnapshot?.name??line.label}`]:[])??[];
 const sourceConflictCaption=sourceConflict?.sourceKind==='client'?`Клиент: ${editing?.form.clientSnapshot?.name??'выбранная запись'}`:affectedPositions.length?`Позиции: ${affectedPositions.join(', ')}`:'';
 const alerts=<>{error&&<div className="notice error" role="alert">{error}</div>}{success&&<div className="notice" role="status">{success}</div>}{sourceConflict&&<div className="notice"><strong>Источник требует проверки</strong>{sourceConflictCaption&&<p>{sourceConflictCaption}</p>}<p>Обновление списка не меняет выбранный снимок и согласованную цену. Выберите источник заново или явно отвяжите его.</p><button type="button" className="btn secondary" disabled={parentBusy||busy||choices.loading} onClick={()=>void refreshSources()}>Обновить справочники</button></div>}{failedCommand&&<section className="card"><h2>Проверьте сохранение</h2><p className="muted">Не отправляйте новую операцию, пока не проверена предыдущая.</p><div className="actions"><button className="btn secondary" disabled={parentBusy||busy} onClick={()=>void runCommand(failedCommand)}>Повторить ту же операцию</button>{!demo&&<button className="btn secondary" disabled={parentBusy||busy} onClick={()=>void reviewFailed()}>Сверить с базой</button>}</div></section>}{failedCreate&&<section className="card"><h2>Проверьте создание заказа</h2><p className="muted">Результат не подтверждён. Повтор с теми же данными не создаст второй заказ.</p><button type="button" className="btn secondary" disabled={parentBusy||busy} onClick={()=>void executeCreate(failedCreate)}>Повторить ту же операцию</button></section>}</>;
 const locked=parentBusy||busy||!!failedCommand||!!failedCreate;

 if(editConflict){
  const show=(label:string,f:OrderForm)=><section className="card"><h2>{label}</h2><p><strong>{f.title||'Без названия'}</strong></p><p className="muted">Срок: {f.dueDate||'Не установлен'}</p><p>Комментарий: {f.notes||'Нет'}</p><p>Клиент: {clientCaption(f)}</p>{f.lines.map(l=><div key={l.id} className="order-line-view"><strong>{l.label||'Без названия'}</strong><p>{l.quantity} {UNITS[l.unit]} · Цена в заказе {l.price||'Уточняется'} · Себестоимость в заказе за единицу {l.cost||'Неизвестна'}</p>{l.catalogSnapshot&&<p className="muted">Каталог при выборе: {catalogCaption(l)}</p>}</div>)}</section>;
  function choose(choice:'current'|'proposed'){
   if(!editConflict||!formEditable())return;
   setEditing(resolveOrderEdit(editConflict,choice));setEditConflict(null);setError('');setSuccess('Версия выбрана. Проверьте поля и явно сохраните изменения.');
  }
  return <><div className="heading"><div><h1>Заказ изменился в другом окне</h1><p className="muted">Ничего не перезаписано. Сравните версии перед решением.</p></div></div>{alerts}<div className="grid card-grid">{show('При открытии',editConflict.original)}{show('Сейчас в базе',editConflict.current)}{show('Ваш вариант',editConflict.proposed)}</div>{editConflict.actual.confirmed&&<div className="notice">Заказ уже подтверждён: состав и количество останутся как в базе, даже если вы сохраните свои детали.</div>}<div className="actions"><button className="btn secondary" disabled={locked} onClick={()=>choose('current')}>Загрузить актуальные данные</button><button className="btn" disabled={locked} onClick={()=>choose('proposed')}>{editConflict.actual.confirmed?'Оставить мои название, срок, комментарий и клиента':'Оставить мой вариант для проверки'}</button></div></>;
 }
 if(editing){
  const form=editing.form,preview=createOrderPreview(form,businessId);
  const knownClients=demo?demoEntries.filter((entry):entry is Client=>'phone'in entry):choices.clients;
  const knownCatalog=demo?demoEntries.filter((entry):entry is CatalogItem=>'priceRule'in entry):choices.catalog;
  const clientOptions=knownClients?searchClients(knownClients.filter(row=>row.businessId===businessId),sourceSearch):[];
  const activeCatalog=knownCatalog?filterCatalog(knownCatalog.filter(row=>row.businessId===businessId),'active',''):[];
  const unresolvedLegacyClient=form.clientId!==null&&form.clientSnapshot===null;
  return <><div className="heading"><div><h1>{editing.existing?'Изменить заказ':'Новый заказ'}</h1><p className="muted">{editing.detailsOnly?'Редактируются название, срок, комментарий и клиент.':'Можно оформить вручную без клиента и каталога.'}</p></div><button className="btn secondary" disabled={locked} onClick={discardEdit}>Назад</button></div>{alerts}
  <section className="card"><form className="form" onSubmit={saveForm}>
   <label>Название заказа (необязательно)<input value={form.title} maxLength={200} disabled={locked} onChange={e=>changeField('title',e.target.value)}/></label>
   <label>Срок выполнения (необязательно)<input type="date" value={form.dueDate} disabled={locked} onChange={e=>changeField('dueDate',e.target.value)}/></label>
   <label>Комментарий<textarea value={form.notes} maxLength={2000} disabled={locked} onChange={e=>changeField('notes',e.target.value)}/></label>
   <fieldset className="order-line-form"><legend>Клиент (необязательно)</legend><p><strong>{clientCaption(form)}</strong></p>{sourceConflict?.sourceKind==='client'&&<p className="notice error">Требуется заново выбрать или отвязать клиента: {form.clientSnapshot?.name??'выбранная запись'}.</p>}{unresolvedLegacyClient&&<p className="notice">Старая ссылка не подтверждена. Выберите клиента или очистите связь.</p>}
    <label>Поиск клиента<input type="search" value={sourceSearch} disabled={locked} placeholder="Имя или телефон" onChange={e=>setSourceSearch(e.target.value)}/></label>
    <label>Выбрать клиента<select value="" disabled={locked||choices.loading||!clientOptions.length} onChange={e=>{const selected=clientOptions.find(row=>row.id===e.target.value);if(selected)chooseClient(selected);}}><option value="">Выбрать из справочника</option>{clientOptions.map(row=><option key={row.id} value={row.id}>{row.name}{row.phone?' · '+row.phone:''}</option>)}</select></label>
    {choices.loading&&!demo?<p role="status">Загружаем справочники…</p>:knownClients===null?<div className="notice error">Справочник клиентов недоступен. Можно продолжить без новой связи. {choices.clientError}<button type="button" className="btn secondary" disabled={locked} onClick={()=>void refreshSources()}>Повторить загрузку</button></div>:knownClients.length===0?<p className="muted">В справочнике пока нет клиентов.</p>:!clientOptions.length?<p className="muted">Нет клиентов по поиску.</p>:null}
    {form.clientId!==null&&<button type="button" className="btn secondary" disabled={locked} onClick={()=>chooseClient(null)}>Убрать связь с клиентом</button>}
   </fieldset>
   {!editing.detailsOnly&&<><h2>Позиции</h2>
   {knownCatalog===null&&!choices.loading&&<div className="notice error">Каталог недоступен. Можно вводить позиции вручную. {choices.catalogError}<button type="button" className="btn secondary" disabled={locked} onClick={()=>void refreshSources()}>Повторить загрузку</button></div>}
   {form.lines.map((l,i)=>{const catalogOptions=filterCatalog(activeCatalog,'all',catalogSearch[l.id]??'');return <fieldset className="order-line-form" key={l.id}><legend>Позиция {i+1}</legend>
    {sourceConflict?.sourceKind==='catalog'&&sourceConflictLines.includes(l.id)&&<p className="notice error">Позиция {i+1}: {l.catalogSnapshot?.name??l.label}. Требуется заново выбрать или отвязать источник.</p>}
    {l.catalogSnapshot&&<><p className="muted">Каталог при выборе: {catalogCaption(l)}</p><button type="button" className="btn secondary" disabled={locked} onClick={()=>chooseCatalog(l.id,null)}>Отвязать каталог (сохранить введённые значения)</button></>}
    <label>Поиск в каталоге<input type="search" aria-label={'Поиск в каталоге: позиция '+(i+1)} value={catalogSearch[l.id]??''} disabled={locked||choices.loading||knownCatalog===null} placeholder="Название позиции" onChange={e=>{const value=e.target.value;setCatalogSearch(prev=>({...prev,[l.id]:value}));}}/></label>
    <label>Из каталога (необязательно)<select aria-label={'Выбрать из каталога: позиция '+(i+1)} value="" disabled={locked||choices.loading||!catalogOptions.length} onChange={e=>{const item=catalogOptions.find(row=>row.id===e.target.value);if(item)chooseCatalog(l.id,item);}}><option value="">Выбрать активную позицию</option>{catalogOptions.map(item=><option key={item.id} value={item.id}>{item.name} · {UNITS[item.unit]} · {displayAmount(item.unitPrice)}</option>)}</select></label>
    {knownCatalog!==null&&!choices.loading&&(activeCatalog.length===0?<p className="muted">Нет активных позиций. Можно заполнить вручную.</p>:catalogOptions.length===0?<p className="muted">Нет позиций по поиску.</p>:null)}
    <label>Название<input value={l.label} maxLength={200} required disabled={locked} onChange={e=>changeLine(l.id,{label:e.target.value})}/></label>
    <div className="order-field-grid"><label>Количество<input inputMode="decimal" value={l.quantity} required disabled={locked} onChange={e=>changeLine(l.id,{quantity:e.target.value})}/></label><label>Единица<select value={l.unit} disabled={locked||!!l.catalogSnapshot} onChange={e=>changeLine(l.id,{unit:e.target.value as Unit})}>{unitEntries.map(([id,caption])=><option key={id} value={id}>{caption}</option>)}</select></label></div>
    <p className="muted">Цена и себестоимость в заказе указываются за выбранную единицу. Их можно изменить, не меняя данные каталога на момент выбора.</p><div className="order-field-grid"><label>Цена за единицу, ₽<input inputMode="decimal" value={l.price} placeholder="Уточняется" disabled={locked} onChange={e=>changeLine(l.id,{price:e.target.value})}/></label><label>Себестоимость за единицу, ₽ (необязательно)<input inputMode="decimal" value={l.cost} placeholder="Неизвестна" disabled={locked} onChange={e=>changeLine(l.id,{cost:e.target.value})}/></label></div>
    {form.lines.length>1&&<button className="btn secondary" type="button" disabled={locked} onClick={()=>removeLine(l.id)}>Убрать позицию</button>}
   </fieldset>;})}
   <button className="btn secondary" type="button" disabled={locked} onClick={()=>changeField('lines',[...form.lines,makeLineForm()])}>+ Добавить позицию</button>
   <div className="notice"><strong>Итого: {preview?displayAmount(preview.total):'Проверьте позиции'}</strong></div></>}
   <button type="submit" className="btn" disabled={locked||!!sourceConflict||unresolvedLegacyClient}>{busy?'Сохраняем…':editing.existing?'Сохранить изменения':'Сохранить заказ как черновик'}</button>
  </form></section></>;
 }
 if(selected){
  const s=orderSummary(selected);
  return <><div className="heading"><div><p className="eyebrow">{STATUS_LABEL[selected.status]}</p><h1>{selected.title}</h1><p className="muted">{selected.dueDate?'Срок: '+selected.dueDate:'Срок не установлен'}</p>{selected.clientId!==null&&<p className="muted">Клиент: {clientCaption(selected)}</p>}</div><button className="btn secondary" disabled={parentBusy||busy||!!failedCommand} onClick={()=>{if(!formEditable())return;if(actionForm&&!window.confirm('Отменить заполненное действие?'))return;setSelectedId(null);setActionForm(null);}}>К списку</button></div>{alerts}
  <section className="card"><h2>Расчёты</h2><div className="order-metrics"><div><span>{selected.confirmed?'Стоимость':'Предварительная стоимость'}</span><strong>{displayAmount(s.total)}</strong></div>{selected.confirmed&&<><div><span>Получено</span><strong>{formatMoney(s.received)}</strong></div><div><span>Возвращено</span><strong>{formatMoney(s.refunded)}</strong></div><div><span>Осталось получить</span><strong>{s.remainingDue===null?'Неизвестно':formatMoney(s.remainingDue)}</strong></div>{s.refundDue!==null&&s.refundDue>0&&<div className="refund"><span>Нужно вернуть</span><strong>{formatMoney(s.refundDue)}</strong></div>}<div><span>Прибыль по выполненному</span><strong>{!selected.lines.some(l=>l.fulfilledMilli>0)?'Нет выполнения':s.recognizedProfit===null?'Неизвестна':formatMoney(s.recognizedProfit)}</strong></div></>}</div>
  <div className="actions">{selected.status==='draft'?<><button className="btn" disabled={parentBusy||busy||!!failedCommand} onClick={()=>void runCommand(commandFor(selected,{type:'confirm'}))}>Подтвердить заказ</button><button className="btn secondary" disabled={parentBusy||busy||!!failedCommand||!!actionForm} onClick={()=>openEdit(selected,false)}>Изменить черновик</button></>:<>
    {s.remainingDue!==null&&s.remainingDue>0&&<button className="btn" disabled={parentBusy||busy||!!failedCommand||!!actionForm} onClick={()=>openAction('receive',formatMoney(s.remainingDue!).replace(' ₽',''))}>Записать полученную оплату</button>}
    {s.refundDue!==null&&s.refundDue>0&&<button className="btn secondary" disabled={parentBusy||busy||!!failedCommand||!!actionForm} onClick={()=>openAction('refund',formatMoney(s.refundDue!).replace(' ₽',''))}>Записать фактический возврат</button>}
    <button className="btn secondary" disabled={parentBusy||busy||!!failedCommand||!!actionForm} onClick={()=>openEdit(selected,true)}>Изменить детали</button>
  </>}</div></section>
  {actionForm&&<section className="card order-action" ref={actionRef}><h2 tabIndex={-1}>{actionLabels[actionForm.kind]}</h2>{actionForm.intent.expectedRevision!==selected.revision&&<div className="notice error" role="alert">Заказ изменился. Действие не будет применено к новой версии, пока не откроете его заново.</div>}{actionForm.lineId&&<p><strong>{selected.lines.find(l=>l.id===actionForm.lineId)?.label}</strong> · {selected.lines.find(l=>l.id===actionForm.lineId)?UNITS[selected.lines.find(l=>l.id===actionForm.lineId)!.unit]:''} · Остаток: {formatQuantity(selected.lines.filter(l=>l.id===actionForm.lineId).reduce((sum,l)=>sum+l.quantityMilli-l.fulfilledMilli-l.cancelledMilli,0))}</p>}<form className="form" onSubmit={submitAction}>
   {actionForm.kind==='receive'||actionForm.kind==='refund'?<><p className="muted">Отметь только уже полученные или возвращённые деньги. Приложение не проводит банковский платёж. Сейчас {actionForm.kind==='receive'?'к получению':'к возврату'}: {displayAmount(actionForm.kind==='receive'?s.remainingDue:s.refundDue)}.</p><label>Сумма, ₽<input inputMode="decimal" value={actionForm.value} required disabled={parentBusy||busy||!!failedCommand} onChange={e=>setActionForm({...actionForm,value:e.target.value})}/></label></>:actionForm.kind==='cancel_all'?<p>Все невыполненные позиции будут отменены. Уже выполненные и фактические платежи останутся в истории.</p>:<label>{actionForm.kind==='set_price'?'Цена за единицу, ₽':'Количество'}<input inputMode="decimal" value={actionForm.value} required={actionForm.kind!=='set_price'} disabled={parentBusy||busy||!!failedCommand} onChange={e=>setActionForm({...actionForm,value:e.target.value})}/></label>}
   <div className="actions"><button className="btn" type="submit" disabled={parentBusy||busy||!!failedCommand||actionForm.intent.expectedRevision!==selected.revision}>{busy?'Сохраняем…':actionForm.kind==='receive'?'Подтвердить запись оплаты':actionForm.kind==='refund'?'Подтвердить запись возврата':actionForm.kind==='cancel_all'||actionForm.kind==='cancel_line'?'Подтвердить отмену':actionForm.kind==='fulfill_line'?'Подтвердить выполнение':'Сохранить цену'}</button><button className="btn secondary" type="button" disabled={parentBusy||busy||!!failedCommand} onClick={()=>setActionForm(null)}>Отмена</button></div>
  </form></section>}
  <OrderDocuments key={selected.id} order={selected} context={{businessId,businessName,demo}} store={store} disabled={locked||!!actionForm||!!loadError||loading} isParentBusy={isParentBusy} onObserved={upsert} onWorkspaceChanged={onWorkspaceChanged}/>
  {selected.notes&&<section className="card"><h2>Комментарий</h2><p>{selected.notes}</p></section>}
  <section className="card"><h2>Позиции заказа</h2>{selected.lines.map(l=>{
   const remaining=l.quantityMilli-l.fulfilledMilli-l.cancelledMilli;
   return <div key={l.id} className="order-line-view"><strong>{l.label}</strong><p className="muted">{formatQuantity(l.quantityMilli)} {UNITS[l.unit]} · Цена в заказе: {displayAmount(l.unitPrice)} за единицу</p><p className="muted">Себестоимость в заказе за единицу: {l.unitCost===null?'Неизвестна':formatMoney(l.unitCost)}</p>{l.catalogSnapshot&&<p className="muted">Каталог при выборе: {catalogCaption(l)}</p>}<p className="muted">Выполнено {formatQuantity(l.fulfilledMilli)} · Отменено {formatQuantity(l.cancelledMilli)} · Осталось {formatQuantity(remaining)}</p>
    <div className="actions">{selected.confirmed&&remaining>0&&<><button className="btn secondary" disabled={parentBusy||busy||!!failedCommand||!!actionForm} onClick={()=>openAction('fulfill_line',formatQuantity(remaining),l.id)}>Отметить выполнение</button><button className="btn secondary" disabled={parentBusy||busy||!!failedCommand||!!actionForm} onClick={()=>openAction('cancel_line',formatQuantity(remaining),l.id)}>Отменить часть</button></>}
    {selected.confirmed&&(l.unitPrice===null||l.fulfilledMilli===0)&&l.cancelledMilli<l.quantityMilli&&<button className="btn secondary" disabled={parentBusy||busy||!!failedCommand||!!actionForm} onClick={()=>openAction('set_price',l.unitPrice===null?'':formatMoney(l.unitPrice).replace(' ₽',''),l.id)}>Уточнить цену</button>}</div>
   </div>;
  })}
  {selected.confirmed&&selected.lines.some(l=>l.quantityMilli>l.fulfilledMilli+l.cancelledMilli)&&<button className="btn secondary danger" disabled={parentBusy||busy||!!failedCommand||!!actionForm} onClick={()=>openAction('cancel_all')}>Отменить остаток заказа</button>}
  </section>

  {selected.payments.length>0&&<section className="card"><h2>История оплат</h2>{selected.payments.map(p=><p key={p.operationId}>{p.kind==='received'?'Получено':'Возвращено'}: <strong>{formatMoney(p.amount)}</strong></p>)}</section>}
  </>;
 }
 return <><div className="heading"><div><h1>Заказы</h1><p className="muted">{demo?'Демо-заказы не затрагивают реальный бизнес.':'Локальный журнал заказов и оплат'}</p></div>{orders.length>0&&<button className="btn" disabled={parentBusy||loading||!!loadError||busy} onClick={openNew}>+ Новый заказ</button>}</div>{alerts}
 {loadError&&<div className="notice error" role="alert">{loadError}<button className="btn secondary" onClick={()=>void refresh()}>Повторить загрузку</button></div>}
 {loading&&<p role="status">Загружаем заказы…</p>}
 {!loading&&!loadError&&<><section className="card order-filter"><div className="actions"><button className="btn secondary" aria-pressed={mode==='list'} onClick={()=>setMode('list')}>Список</button><button className="btn secondary" aria-pressed={mode==='board'} onClick={()=>setMode('board')}>Доска</button></div><label>Поиск<input type="search" value={search} onChange={e=>setSearch(e.target.value)} placeholder="Название или позиция"/></label><label>Статус<select value={filter} onChange={e=>setFilter(e.target.value as OrderFilter)}><option value="all">Все заказы</option>{ORDER_STATUSES.map(s=><option key={s.id} value={s.id}>{s.label}</option>)}</select></label></section>
 {orders.length===0?<section className="card"><h2>Заказов ещё нет</h2><p className="muted">Создайте первый вручную, даже если у вас пока нет каталога и клиента.</p><button className="btn" disabled={parentBusy||busy} onClick={openNew}>Создать первый заказ</button></section>:!viewOrders.length?<section className="card"><h2>Нет заказов по фильтру</h2></section>:mode==='list'?<div className="grid card-grid">{viewOrders.map(orderCard)}</div>:<div className="order-board">{orderBoard(orders,filter,search).map(col=><section className="order-column" key={col.id}><h2>{col.label} ({col.orders.length})</h2>{col.orders.map(orderCard)}</section>)}</div>}
 </>}</>;
}
