import {useEffect,useLayoutEffect,useRef,useState,type FormEvent} from 'react';
import {RestoreGenerationError,type LocalStore} from './local-store.ts';
import {SupplierRevisionConflictError,type SupplierDirectorySnapshot} from './directory-store.ts';
import {DIRECTORY_CHANNEL} from './directory-view.ts';
import {createSupplier,type Supplier,type SupplierEditInput} from '../../../packages/domain/src/suppliers.ts';

type Props={store:LocalStore;businessId:string;parentBusy:boolean;isParentBusy:()=>boolean;onClose:()=>void;onInteractionState:(dirty:boolean,busy:boolean)=>void};
type Edit={original:Supplier|null;generation:number;input:SupplierEditInput};
type Command={input:SupplierEditInput;expected:number|null;generation:number;opId:string};
const err=(e:unknown)=>e instanceof Error?e.message:'Не удалось получить данные поставщиков.';
const fields=(row:Supplier):SupplierEditInput=>({businessId:row.businessId,id:row.id,name:row.name,contact:row.contact,note:row.note,archived:row.archived});
export function SupplierPanel(props:Props){
 const {store,businessId,parentBusy,isParentBusy,onClose,onInteractionState}=props;
 const [snapshot,setSnapshot]=useState<SupplierDirectorySnapshot|null>(null),[loading,setLoading]=useState(true),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const [archived,setArchived]=useState(false),[search,setSearch]=useState(''),[editing,setEditing]=useState<Edit|null>(null),[pending,setPending]=useState<Command|null>(null),[busy,setBusy]=useState(false),[conflict,setConflict]=useState(false);
 const live=useRef(props),mounted=useRef(true),scopeEpoch=useRef(0),seq=useRef(0),snapshotRef=useRef<SupplierDirectorySnapshot|null>(null),editingRef=useRef<Edit|null>(null),pendingRef=useRef<Command|null>(null),busyRef=useRef(false),channel=useRef<BroadcastChannel|null>(null);
 useLayoutEffect(()=>{live.current=props;},[props]);
 useLayoutEffect(()=>{scopeEpoch.current++;seq.current++;snapshotRef.current=null;setSnapshot(null);editingRef.current=null;setEditing(null);pendingRef.current=null;setPending(null);busyRef.current=false;setBusy(false);setConflict(false);setError('');setNotice('');},[store,businessId]);
 const current=()=>mounted.current&&live.current.store===store&&live.current.businessId===businessId;
 const allowed=()=>current()&&!live.current.parentBusy&&!live.current.isParentBusy()&&!isParentBusy()&&!busyRef.current;
 function edit(value:Edit|null){editingRef.current=value;setEditing(value);}
 function accept(value:SupplierDirectorySnapshot|null){snapshotRef.current=value;setSnapshot(value);}
 async function refresh(){
  if(!current()||busyRef.current)return;const request=++seq.current;setLoading(true);snapshotRef.current=null;
  try{const value=await store.readLocalSupplierDirectory();if(value.businessId!==businessId)throw Error('Справочник относится к другому бизнесу.');if(current()&&request===seq.current)accept(value);}
  catch(e){if(current()&&request===seq.current){accept(null);setError(err(e));}}
  finally{if(current()&&request===seq.current)setLoading(false);}
 }
 useEffect(()=>{
  mounted.current=true;const own='BroadcastChannel'in window?new BroadcastChannel(DIRECTORY_CHANNEL):null,workspace='BroadcastChannel'in window?new BroadcastChannel('business-helper-local'):null;channel.current=own;
  if(own)own.onmessage=e=>{if(e.data?.businessId===businessId&&e.data.kind==='supplier')void refresh();};if(workspace)workspace.onmessage=()=>void refresh();
  const focus=()=>void refresh();window.addEventListener('focus',focus);void refresh();
  return()=>{mounted.current=false;seq.current++;own?.close();workspace?.close();channel.current=null;window.removeEventListener('focus',focus);};
 },[store,businessId]);
 useLayoutEffect(()=>{onInteractionState(!!editing||!!pending,busy||!!pending);return()=>onInteractionState(false,false);},[editing,pending,busy]);
 useEffect(()=>{const warn=(e:BeforeUnloadEvent)=>{if(editingRef.current||pendingRef.current||busyRef.current){e.preventDefault();e.returnValue='';}};window.addEventListener('beforeunload',warn);return()=>window.removeEventListener('beforeunload',warn);},[]);
 function open(original:Supplier|null){
  if(!allowed()||editingRef.current||pendingRef.current)return;const observed=snapshotRef.current;if(!observed||observed.businessId!==businessId)return;
  if(original&&!observed.entries.includes(original))return;
  const input=original?fields(original):{businessId,id:crypto.randomUUID(),name:'',contact:null,note:null,archived:false};
  edit({original,generation:observed.generation,input});setConflict(false);setError('');setNotice('');
 }
 function patch(base:Edit,delta:Partial<SupplierEditInput>){if(allowed()&&!pendingRef.current&&editingRef.current===base)edit({...base,input:{...base.input,...delta}});}
 function cancel(){if(!allowed()||pendingRef.current)return;if(editingRef.current&&!window.confirm('Отменить редактирование поставщика?'))return;edit(null);setConflict(false);setError('');setNotice('');void refresh();}
 function begin(command:Command){if(!allowed()||pendingRef.current&&pendingRef.current!==command)return false;pendingRef.current=command;setPending(command);busyRef.current=true;seq.current++;setLoading(false);setBusy(true);setError('');setNotice('');onInteractionState(true,true);return true;}
 function clearPending(){pendingRef.current=null;setPending(null);}
 function resolved(){clearPending();edit(null);setConflict(false);}
 function markConflict(){clearPending();setConflict(true);}
 function chooseConflict(base:Edit,shown:Supplier,useMine:boolean){
  if(!allowed()||pendingRef.current||editingRef.current!==base)return;
  const latest=snapshotRef.current,actual=latest?.entries.find(row=>row.id===base.original?.id);
  if(!latest||latest.generation!==base.generation||actual!==shown){setError('Актуальные данные снова изменились. Сравните их ещё раз.');return;}
  edit({...base,original:actual,input:useMine?base.input:fields(actual)});setConflict(false);setError('');setNotice('Проверьте поля и подтвердите сохранение.');
 }
 async function execute(command:Command){
  if(!begin(command))return;const epoch=scopeEpoch.current,valid=()=>current()&&epoch===scopeEpoch.current;
  try{
   const row=command.expected===null?await store.createLocalSupplier(command.input,command.opId,command.generation):await store.updateLocalSupplier(command.input,command.expected,command.opId,command.generation);
   if(!valid())return;resolved();setArchived(row.archived);setSearch('');setNotice('Поставщик сохранён.');try{channel.current?.postMessage({businessId,kind:'supplier'});}catch{}
  }catch(e){if(valid()){setError(err(e));if(e instanceof SupplierRevisionConflictError||e instanceof RestoreGenerationError)markConflict();}}
  finally{if(valid()){busyRef.current=false;setBusy(false);void refresh();}}
 }
 async function review(command:Command){
  if(!begin(command))return;const epoch=scopeEpoch.current,valid=()=>current()&&epoch===scopeEpoch.current;
  try{const result=await store.reviewLocalSupplierOperation(command.input,command.expected,command.opId,command.generation);if(!valid())return;if(result==='committed'){resolved();setArchived(command.input.archived);setSearch('');setNotice('Операция уже была сохранена. Повтор не нужен.');}else {clearPending();if(result==='absent')setNotice('Операция не записана. Черновик сохранён в форме; проверьте поля и повторите сохранение.');else setError('Идентификатор занят другой операцией. Черновик сохранён; проверьте поля и повторите сохранение.');}}
  catch(e){if(valid()){setError(err(e));if(e instanceof SupplierRevisionConflictError||e instanceof RestoreGenerationError)markConflict();}}
  finally{if(valid()){busyRef.current=false;setBusy(false);void refresh();}}
 }
 function submit(e:FormEvent,base:Edit){
  e.preventDefault();if(!allowed()||pendingRef.current||editingRef.current!==base||conflict)return;
  try{const latest=snapshotRef.current,old=base.original;if(!latest)throw Error('Дождитесь проверки актуальных данных.');if(latest.generation!==base.generation||old&&!latest.entries.some(r=>r.id===old.id&&r.revision===old.revision)){setConflict(true);throw Error('Данные поставщика изменились. Сравните с актуальной карточкой.');}
   const {revision:_,...input}=createSupplier(base.input);void execute({input,expected:old?.revision??null,generation:base.generation,opId:crypto.randomUUID()});
  }catch(e){setError(err(e));}
 }
 const conflictCurrent=editing&&snapshot&&!loading&&snapshot.generation===editing.generation?snapshot.entries.find(row=>row.id===editing.original?.id):null;
 const locked=parentBusy||busy||!!pending,rows=(snapshot?.entries??[]).filter(r=>r.archived===archived&&[r.name,r.contact??'',r.note??''].some(v=>v.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()))).sort((a,b)=>a.name.localeCompare(b.name,'ru')||a.id.localeCompare(b.id));
 return <><div className="heading"><div><h1>{editing?(editing.original?'Изменить поставщика':'Новый поставщик'):'Поставщики'}</h1><p className="muted">Локальный справочник, отдельно от клиентов и заказов.</p></div><button type="button" className="btn secondary" disabled={locked} onClick={()=>{if(!allowed()||pendingRef.current)return;if(editingRef.current)cancel();else onClose();}}>{editing?'Назад':'К складу'}</button></div>
 {error&&<div role="alert" className="notice error">{error}</div>}{notice&&<p role="status" className="notice">{notice}</p>}{busy&&<p role="status">Проверяем или сохраняем поставщика…</p>}
 {pending&&!busy&&<section className="card"><h2>Проверьте сохранение</h2><p>Результат не подтверждён. Не создавайте новую запись, пока не проверите предыдущую операцию.</p><div className="actions"><button type="button" className="btn secondary" disabled={parentBusy} onClick={()=>{if(pendingRef.current===pending)void execute(pending);}}>Повторить ту же операцию</button><button type="button" className="btn secondary" disabled={parentBusy} onClick={()=>{if(pendingRef.current===pending)void review(pending);}}>Сверить с базой</button></div></section>}
 {conflict&&editing&&<section className="card notice"><h2>Сохранение не выполнено</h2><p>Ваши поля остались в форме. Сравните с актуальными данными.</p>{conflictCurrent?<><p>Актуальное название: {conflictCurrent.name}</p><p>Контакты: {conflictCurrent.contact??'Не указаны'}</p><p>Заметка: {conflictCurrent.note??'Не указана'}</p><p>{conflictCurrent.archived?'В архиве':'Активный'}</p><div className="actions"><button type="button" className="btn secondary" disabled={locked||loading} onClick={()=>chooseConflict(editing,conflictCurrent,false)}>Загрузить актуальные данные</button><button type="button" className="btn secondary" disabled={locked||loading} onClick={()=>chooseConflict(editing,conflictCurrent,true)}>Использовать мои поля для новой версии</button></div></>:<p>{loading?'Загружаем актуальные данные…':'Актуальная карточка не подтверждена или данные восстановлены. Скопируйте нужные поля и закройте форму; затем откройте актуальный справочник.'}</p>}</section>}
 {editing?<section className="card"><form className="form" onSubmit={e=>submit(e,editing)}><label>Название<input required maxLength={200} disabled={locked} value={editing.input.name} onChange={e=>patch(editing,{name:e.target.value})}/></label><label>Контакты (необязательно)<textarea maxLength={1000} disabled={locked} value={editing.input.contact??''} onChange={e=>patch(editing,{contact:e.target.value})}/></label><label>Заметка (необязательно)<textarea maxLength={4000} disabled={locked} value={editing.input.note??''} onChange={e=>patch(editing,{note:e.target.value})}/></label>{editing.original&&<label><input type="checkbox" checked={editing.input.archived} disabled={locked} onChange={e=>patch(editing,{archived:e.target.checked})}/> В архиве (запись сохраняется)</label>}<div className="actions"><button type="submit" className="btn" disabled={locked||loading||conflict}>Сохранить поставщика</button><button type="button" className="btn secondary" disabled={locked} onClick={cancel}>Отмена</button></div></form></section>:<>{loading&&<p role="status">Загрузка поставщиков…</p>}{!loading&&!snapshot&&<button type="button" className="btn secondary" disabled={locked} onClick={()=>void refresh()}>Повторить загрузку</button>}{!loading&&snapshot&&<><section className="card order-filter"><label>Поиск поставщика<input type="search" value={search} onChange={e=>setSearch(e.target.value)}/></label><label>Показывать<select value={archived?'archive':'active'} onChange={e=>setArchived(e.target.value==='archive')}><option value="active">Активные</option><option value="archive">Архив</option></select></label><button type="button" className="btn" disabled={locked} onClick={()=>open(null)}>Добавить поставщика</button></section>{!rows.length?<section className="card">{archived?'В архиве нет поставщиков.':'Нет поставщиков по текущему фильтру.'}</section>:<div className="grid card-grid">{rows.map(row=><article key={row.id} className="card directory-card"><h2>{row.name}</h2><p className="muted">{row.archived?'В архиве':'Активный'}</p>{row.contact&&<p>{row.contact}</p>}{row.note&&<p className="muted">{row.note}</p>}<button type="button" className="btn secondary" aria-label={'Изменить: '+row.name} disabled={locked} onClick={()=>open(row)}>Изменить</button></article>)}</div>}</>}</>}
 </>;
}
