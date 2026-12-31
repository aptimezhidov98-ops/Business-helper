import {useEffect,useLayoutEffect,useRef,useState,type FormEvent} from 'react';
import {RestoreGenerationError,type LocalStore} from './local-store.ts';
import {PurchaseDraftConflictError,activeSupplierPin,suggestedPurchaseMilli,type PurchaseDraftObservation,type PurchasePlanSource,type PurchasePlanSnapshot,type PurchaseSupplierPin,type SavePurchaseDraft} from './purchase-plan-store.ts';
import {minimumQuantity} from '../../../packages/domain/src/stock-minimum.ts';
import {parseQuantity} from '../../../packages/domain/src/money.ts';
import {formatQuantity,ORDER_CHANNEL,UNITS} from './order-view.ts';
import {DIRECTORY_CHANNEL} from './directory-view.ts';
import {stockQty} from './stock-view.ts';

type Props={store:LocalStore;businessId:string;parentBusy:boolean;isParentBusy:()=>boolean;onClose:()=>void;onInteractionState:(dirty:boolean,busy:boolean)=>void};
type DraftRow={source:PurchasePlanSource;manualText:string|null;supplier:PurchaseSupplierPin|null};
type Edit={id:string;generation:number;baseRevision:number|null;includeMinimum:boolean;rows:readonly DraftRow[];dirty:boolean};
const err=(e:unknown)=>e instanceof Error?e.message:'Не удалось получить черновик закупки.';
const equal=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
const pinKey=(pin:PurchaseSupplierPin|null)=>pin?`${pin.id}:${pin.revision}`:'';
function safeSuggestion(source:PurchasePlanSource,includeMinimum:boolean):number|null{try{return suggestedPurchaseMilli(source,includeMinimum);}catch{return null;}}
function makeEdit(view:PurchaseDraftObservation):Edit{
 const saved=view.latest;if(saved)return {id:saved.id,generation:view.generation,baseRevision:saved.revision,includeMinimum:saved.includeMinimum,rows:saved.rows.map(r=>({source:r.source,manualText:r.manualMilli===null?null:formatQuantity(r.manualMilli),supplier:r.supplier})),dirty:false};
 return {id:crypto.randomUUID(),generation:view.generation,baseRevision:null,includeMinimum:false,rows:view.sources.map(source=>({source,manualText:null,supplier:null})),dirty:false};
}
function snapshotFor(edit:Edit,businessId:string):PurchasePlanSnapshot{
 if(!edit.rows.length)throw Error('Нет отслеживаемых товаров для черновика.');
 const rows=edit.rows.map(r=>{
  const manualMilli=r.manualText===null?null:minimumQuantity(/^0+(?:[.,]0{1,3})?$/.test(r.manualText.trim())?0:parseQuantity(r.manualText),r.source.unit);
  return {source:r.source,manualMilli,quantityMilli:manualMilli??suggestedPurchaseMilli(r.source,edit.includeMinimum),supplier:r.supplier};
 });return {formatVersion:1,businessId,id:edit.id,revision:(edit.baseRevision??-1)+1,state:'draft',includeMinimum:edit.includeMinimum,rows};
}
const sameRevision=(edit:Edit,view:PurchaseDraftObservation)=>(view.latest?.revision??null)===edit.baseRevision&&(!view.latest||view.latest.id===edit.id);
const sameSources=(edit:Edit,view:PurchaseDraftObservation)=>equal(edit.rows.map(r=>r.source),view.sources);
export function PurchaseDraftPanel(props:Props){
 const {store,businessId,parentBusy,isParentBusy,onClose,onInteractionState}=props;
 const [view,setView]=useState<PurchaseDraftObservation|null>(null),[editing,setEditing]=useState<Edit|null>(null),[pending,setPending]=useState<SavePurchaseDraft|null>(null),[busy,setBusy]=useState(false),[loading,setLoading]=useState(true),[error,setError]=useState(''),[notice,setNotice]=useState(''),[search,setSearch]=useState(''),[limit,setLimit]=useState(50),[hydrating,setHydrating]=useState(false);
 const live=useRef(props),mounted=useRef(true),epoch=useRef(0),seq=useRef(0),viewRef=useRef<PurchaseDraftObservation|null>(null),editRef=useRef<Edit|null>(null),pendingRef=useRef<SavePurchaseDraft|null>(null),committedReload=useRef(false),readInFlight=useRef(false),busyRef=useRef(false),channel=useRef<BroadcastChannel|null>(null);
 useLayoutEffect(()=>{live.current=props;},[props]);
 useLayoutEffect(()=>{epoch.current++;seq.current++;viewRef.current=null;editRef.current=null;pendingRef.current=null;committedReload.current=false;readInFlight.current=false;setHydrating(false);busyRef.current=false;setView(null);setEditing(null);setPending(null);setBusy(false);setError('');setNotice('');},[store,businessId]);
 const current=()=>mounted.current&&live.current.store===store&&live.current.businessId===businessId;
 const allowed=()=>current()&&!live.current.parentBusy&&!live.current.isParentBusy()&&!isParentBusy()&&!busyRef.current&&!committedReload.current;
 function edit(next:Edit|null){editRef.current=next;setEditing(next);}
 async function refresh(loadSaved=false){
  if(!current()||busyRef.current)return;if(loadSaved){committedReload.current=true;setHydrating(true);}const request=++seq.current;viewRef.current=null;readInFlight.current=true;setLoading(true);
  try{const data=await store.readLocalPurchaseDraft();if(data.businessId!==businessId)throw Error('Черновик относится к другому бизнесу.');if(current()&&request===seq.current){viewRef.current=data;setView(data);if(committedReload.current||!editRef.current)edit(makeEdit(data));if(committedReload.current){committedReload.current=false;setHydrating(false);}}}
  catch(e){if(current()&&request===seq.current){viewRef.current=null;setView(null);setError(err(e));}}
  finally{if(current()&&request===seq.current){readInFlight.current=false;setLoading(false);}}
 }
 useEffect(()=>{
  mounted.current=true;const own='BroadcastChannel'in window?new BroadcastChannel('bh-purchase-draft'):null,stock='BroadcastChannel'in window?new BroadcastChannel(ORDER_CHANNEL):null,directory='BroadcastChannel'in window?new BroadcastChannel(DIRECTORY_CHANNEL):null,workspace='BroadcastChannel'in window?new BroadcastChannel('business-helper-local'):null;channel.current=own;
  if(own)own.onmessage=e=>{if(e.data?.businessId===businessId)void refresh();};if(stock)stock.onmessage=e=>{if(e.data?.businessId===businessId&&e.data.stockChanged!==false)void refresh();};if(directory)directory.onmessage=e=>{if(e.data?.businessId===businessId&&['supplier','catalog'].includes(e.data.kind))void refresh();};if(workspace)workspace.onmessage=()=>void refresh();
  const focus=()=>void refresh();window.addEventListener('focus',focus);void refresh();return()=>{mounted.current=false;seq.current++;own?.close();stock?.close();directory?.close();workspace?.close();channel.current=null;window.removeEventListener('focus',focus);};
 },[store,businessId]);
 useLayoutEffect(()=>{onInteractionState(!!editing?.dirty||!!pending,busy||!!pending||hydrating);return()=>onInteractionState(false,false);},[editing,pending,busy,hydrating]);
 useEffect(()=>{const warn=(e:BeforeUnloadEvent)=>{if(editRef.current?.dirty||pendingRef.current||busyRef.current||committedReload.current){e.preventDefault();e.returnValue='';}};window.addEventListener('beforeunload',warn);return()=>window.removeEventListener('beforeunload',warn);},[]);
 function patch(base:Edit,change:Partial<Pick<Edit,'includeMinimum'|'rows'>>){if(allowed()&&!pendingRef.current&&editRef.current===base)edit({...base,...change,dirty:true});}
 function patchRow(base:Edit,id:string,change:Partial<Pick<DraftRow,'manualText'|'supplier'>>){patch(base,{rows:base.rows.map(r=>r.source.catalogId===id?{...r,...change}:r)});}
 function reload(base:Edit,shown:PurchaseDraftObservation,useMine:boolean){
  if(!allowed()||pendingRef.current||editRef.current!==base||viewRef.current!==shown)return;
  if(!useMine){if(base.dirty&&!window.confirm('Заменить введённые поля сохранённым черновиком?'))return;edit(makeEdit(shown));setError('');setNotice('Загружены актуальные данные.');return;}
  if(base.generation!==shown.generation)return;
  // Keep the user's explicit overrides and supplier choices, updating every
  // source to the confirmed current snapshot. Never rebase a restored epoch.
  const previous=new Map(base.rows.map(r=>[r.source.catalogId,r]));
  const rows=shown.sources.map(source=>{const old=previous.get(source.catalogId);return {source,manualText:old?.source.unit===source.unit?old.manualText:null,supplier:old?.supplier??null};});
  edit({...base,id:shown.latest?.id??base.id,baseRevision:shown.latest?.revision??null,rows,dirty:true});setError('');setNotice('Исходные данные обновлены. Проверьте количества и сохраните явно.');
 }
 function begin(command:SavePurchaseDraft){if(!allowed()||pendingRef.current&&pendingRef.current!==command)return false;pendingRef.current=command;setPending(command);busyRef.current=true;seq.current++;setLoading(false);setBusy(true);setError('');setNotice('');onInteractionState(true,true);return true;}
 function clearPending(){pendingRef.current=null;setPending(null);}
 async function execute(command:SavePurchaseDraft){
  if(!begin(command))return;const start=epoch.current,valid=()=>current()&&start===epoch.current;let loadSaved=false;
  try{await store.saveLocalPurchaseDraft(command);if(!valid())return;clearPending();loadSaved=true;setNotice('Черновик закупки сохранён.');try{channel.current?.postMessage({businessId});}catch{}}
  catch(e){if(valid()){setError(err(e));if(e instanceof PurchaseDraftConflictError||e instanceof RestoreGenerationError)clearPending();}}
  finally{if(valid()){busyRef.current=false;setBusy(false);void refresh(loadSaved);}}
 }
 async function review(command:SavePurchaseDraft){
  if(!begin(command))return;const start=epoch.current,valid=()=>current()&&start===epoch.current;let loadSaved=false;
  try{const result=await store.reviewLocalPurchaseDraft(command);if(!valid())return;clearPending();if(result==='committed'){loadSaved=true;setNotice('Черновик уже был сохранён. Повтор не нужен.');}else if(result==='absent')setNotice('Операция не записана. Введённые поля сохранены в форме.');else setError('Идентификатор занят другой операцией. Введённые поля сохранены.');}
  catch(e){if(valid()){setError(err(e));if(e instanceof PurchaseDraftConflictError||e instanceof RestoreGenerationError)clearPending();}}
  finally{if(valid()){busyRef.current=false;setBusy(false);void refresh(loadSaved);}}
 }
 function submit(e:FormEvent,base:Edit){
  e.preventDefault();if(!allowed()||pendingRef.current||editRef.current!==base)return;
  try{const latest=viewRef.current;if(!latest||base.generation!==latest.generation||!sameRevision(base,latest)||!sameSources(base,latest))throw Error('Исходные данные или версия черновика изменились. Сначала сравните с актуальными данными.');
   const snapshot=snapshotFor(base,businessId);if(snapshot.rows.some(r=>!activeSupplierPin(r.supplier,latest.suppliers)))throw Error('Выберите актуального поставщика или снимите выбор.');
   if(latest.latest&&equal({...snapshot,revision:latest.latest.revision},latest.latest))return;void execute({generation:base.generation,expectedRevision:base.baseRevision,opId:crypto.randomUUID(),snapshot});
  }catch(e){setError(err(e));}
 }
 const locked=parentBusy||busy||!!pending||hydrating,restored=!!(editing&&view&&editing.generation!==view.generation),newRevision=!!(editing&&view&&!sameRevision(editing,view)),newSources=!!(editing&&view&&!sameSources(editing,view));
 const staleSupplier=!!(editing&&view&&editing.rows.some(r=>!activeSupplierPin(r.supplier,view.suppliers)));let preview:PurchasePlanSnapshot|null=null,invalid='';if(editing?.rows.length)try{preview=snapshotFor(editing,businessId);}catch(e){invalid=err(e);}
 const unchanged=!!(preview&&view?.latest&&equal({...preview,revision:view.latest.revision},view.latest));
 const visible=editing?.rows.filter(r=>r.source.name.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()))??[],shown=visible.slice(0,limit),suppliers=(view?.suppliers??[]).filter(s=>!s.archived),currentSources=new Map(view?.sources.map(s=>[s.catalogId,s])??[]),currentRows=new Map(view?.latest?.rows.map(r=>[r.source.catalogId,r])??[]);
 return <><div className="heading"><div><h1>Черновик закупки</h1><p className="muted">Только план. Сохранение не создаёт закупку, резерв, оплату или движение склада.</p></div><button type="button" className="btn secondary" disabled={locked} onClick={()=>{if(allowed()&&!pendingRef.current&&(!editRef.current?.dirty||window.confirm('Уйти без сохранения изменений черновика?')))onClose();}}>К складу</button></div>
 {loading&&<p role="status">Проверяем исходные данные…</p>}{busy&&<p role="status">Проверяем или сохраняем черновик…</p>}{error&&<p className="notice error" role="alert">{error}</p>}{notice&&<p className="notice" role="status">{notice}</p>}
 {pending&&!busy&&<section className="card"><h2>Проверьте сохранение</h2><p>Результат не подтверждён. Не создавайте новую версию до проверки.</p><div className="actions"><button type="button" className="btn secondary" disabled={parentBusy} onClick={()=>{if(pendingRef.current===pending)void execute(pending);}}>Повторить ту же операцию</button><button type="button" className="btn secondary" disabled={parentBusy} onClick={()=>{if(pendingRef.current===pending)void review(pending);}}>Сверить с базой</button></div></section>}
 {!view&&!loading&&<><button type="button" className="btn secondary" disabled={parentBusy||busy||!!pending} onClick={()=>void refresh()}>Повторить загрузку</button>{hydrating&&<><p className="notice">Сохранение подтверждено, но актуальная версия ещё не перечитана. Поля оставлены без изменений. Повторять сохранение не нужно.</p><button type="button" className="btn secondary" disabled={parentBusy||busy||!!pending} onClick={()=>{if(current()&&committedReload.current&&!viewRef.current&&!readInFlight.current&&!busyRef.current&&!live.current.parentBusy&&!isParentBusy()&&window.confirm('Сохранение подтверждено. Закрыть форму без перечитывания?'))onClose();}}>Закрыть после подтверждённого сохранения</button></>}</>}
 {editing&&<><section className="card"><p>{editing.baseRevision===null?'Новый черновик':'Сохранённая версия: '+editing.baseRevision}</p>{view&&(restored||newRevision||newSources)&&<div className="notice"><strong>{restored?'Данные восстановлены.':newRevision?'Черновик изменился в другом окне.':'Склад, каталог или минимальные остатки изменились.'}</strong><p>Введённые поля остаются в форме. Перед сохранением сравните исходные данные.{newRevision&&view.latest?' Актуальная версия: '+view.latest.revision+'.':''}</p><div className="actions"><button type="button" className="btn secondary" disabled={locked||loading} onClick={()=>reload(editing,view,false)}>Загрузить сохранённый черновик</button>{!restored&&<button type="button" className="btn secondary" disabled={locked||loading} onClick={()=>reload(editing,view,true)}>{newRevision?'Использовать мои поля в актуальной версии':'Обновить исходные данные'}</button>}</div></div>}{staleSupplier&&<p className="notice">Некоторые поставщики изменились или в архиве. Снимите выбор или выберите актуального.</p>}
 <label><input type="checkbox" checked={editing.includeMinimum} disabled={locked} onChange={e=>patch(editing,{includeMinimum:e.target.checked})}/> Учитывать минимальный доступный запас</label><p className="muted">По умолчанию только фактическая нехватка. Минимальный запас учитывается дополнительно только по вашему выбору. Ручное количество 0 исключает позицию.</p><label>Поиск товара<input type="search" value={search} onChange={e=>{setSearch(e.target.value);setLimit(50);}}/></label></section>
 <form className="form" onSubmit={e=>submit(e,editing)}>{!editing.rows.length?<section className="card">Нет отслеживаемых товаров для черновика.</section>:shown.map(r=>{const src=r.source,suggestion=safeSuggestion(src,editing.includeMinimum),actualSource=currentSources.get(src.catalogId),actualRow=currentRows.get(src.catalogId),key=pinKey(r.supplier),stalePin=r.supplier&&!activeSupplierPin(r.supplier,view?.suppliers??[]);return <section className="card" key={src.catalogId}><h2>{src.name}</h2><p className="muted">{src.active?'Активная':'Неактивная'} позиция · ID: {src.catalogId}</p><p>Нехватка: {stockQty(src.shortMilli,src.unit)} · Доступно: {stockQty(src.availableMilli,src.unit)} · Минимум: {stockQty(src.minimumMilli,src.unit)}</p><p>По расчёту: {suggestion===null?'Количество превышает допустимый предел':stockQty(suggestion,src.unit)}</p>{newSources&&actualSource&&<p className="muted">Актуально: нехватка {stockQty(actualSource.shortMilli,actualSource.unit)}, доступно {stockQty(actualSource.availableMilli,actualSource.unit)}, минимум {stockQty(actualSource.minimumMilli,actualSource.unit)}.</p>}{newRevision&&actualRow&&<p className="muted">Актуальный черновик: {stockQty(actualRow.quantityMilli,actualRow.source.unit)} · {actualRow.supplier?.name??'Поставщик не выбран'}</p>}<label>К закупке, {UNITS[src.unit]}<input aria-label={'Количество '+src.catalogId} inputMode="decimal" disabled={locked} value={r.manualText??(suggestion===null?'':formatQuantity(suggestion))} onChange={e=>patchRow(editing,src.catalogId,{manualText:e.target.value})}/></label>{r.manualText!==null&&<button type="button" className="btn secondary" disabled={locked} onClick={()=>patchRow(editing,src.catalogId,{manualText:null})}>По расчёту</button>}<label>Поставщик<select aria-label={'Поставщик '+src.catalogId} disabled={locked||!view} value={key} onChange={e=>{const selected=suppliers.find(s=>pinKey(s)===e.target.value);if(!e.target.value||selected)patchRow(editing,src.catalogId,{supplier:selected?{id:selected.id,revision:selected.revision,name:selected.name}:null});}}><option value="">Не выбран</option>{stalePin&&<option value={key}>{r.supplier!.name} — изменён / в архиве</option>}{suppliers.map(s=><option key={s.id} value={pinKey(s)}>{s.name}</option>)}</select></label></section>;})}
 {visible.length>limit&&<button type="button" className="btn secondary" onClick={()=>setLimit(n=>n+50)}>Показать ещё</button>}{invalid&&<p className="notice error">{invalid}</p>}{preview&&<p className="muted">Позиций к закупке: {preview.rows.filter(r=>r.quantityMilli>0).length} из {preview.rows.length}.</p>}
 <button type="submit" className="btn" disabled={locked||loading||!view||!preview||restored||newRevision||newSources||staleSupplier||unchanged}>Сохранить черновик</button></form></>}
 </>;
}
