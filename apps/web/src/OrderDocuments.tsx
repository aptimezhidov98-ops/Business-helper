import {normalizeSavedNote,SAVED_DOCUMENT_NOTE_LIMIT,savedDocumentReceiptMatches,type SavedDocument} from './saved-document.ts';
import {prepareDocumentLogo,logoUrl} from './document-branding.ts';
import {useLayoutEffect,useRef,useState} from 'react';
import type {Order} from '../../../packages/domain/src/orders.ts';
import type {LocalStore} from './local-store.ts';
import {buildOrderDocument,exportOrderDocumentCsv,DOCUMENT_LABEL,orderActLines,orderDocumentCurrent,orderDocumentObservationCurrent,printOrderDocument,type OrderActMode,type OrderDocument,type OrderDocumentContext,type OrderDocumentKind} from './order-document.ts';

import {formatQuantity,UNITS} from './order-view.ts';

type Props={order:Order;context:OrderDocumentContext;store:LocalStore|null;disabled:boolean;isParentBusy:()=>boolean;onObserved:(order:Order)=>void;onWorkspaceChanged:()=>void};
const kinds:OrderDocumentKind[]=['invoice','proposal','summary','act'];
type Selection={document:OrderDocument;store:LocalStore;generation:number;rejected:boolean};
type SaveAttempt={document:OrderDocument;store:LocalStore;id:string;note:string};
type ActDraft={order:Order;context:OrderDocumentContext;store:LocalStore;generation:number;mode:OrderActMode|null;lineIds:readonly string[]};
function scopeMatches(draft:Pick<ActDraft,'order'|'context'|'store'>,live:Props){
 return live.store===draft.store&&live.order===draft.order&&live.context.businessId===draft.context.businessId&&live.context.businessName===draft.context.businessName&&live.context.demo===draft.context.demo&&JSON.stringify(live.context.template)===JSON.stringify(draft.context.template);
}

export function OrderDocuments(props:Props){
 const {order,context,store,disabled,isParentBusy}=props;
 const [preview,setPreview]=useState<OrderDocument|null>(null);
 const [actDraft,setActDraft]=useState<ActDraft|null>(null);
 const [message,setMessage]=useState('');
 const [rejected,setRejected]=useState(false);
 const [working,setWorking]=useState(false),[note,setNote]=useState(''),[savedVersion,setSavedVersion]=useState<number|null>(null),[unconfirmed,setUnconfirmed]=useState(false);
 const saveAttempt=useRef<SaveAttempt|null>(null),uncertain=useRef(false),noteRef=useRef(''),savedRef=useRef<number|null>(null);
 const mounted=useRef(false),workingRef=useRef(false),selection=useRef<Selection|null>(null),draftRef=useRef<ActDraft|null>(null);
 const latest=useRef(props),generation=useRef(0);
 useLayoutEffect(()=>{mounted.current=true;return()=>{mounted.current=false;selection.current=null;draftRef.current=null;};},[]);
 useLayoutEffect(()=>{latest.current=props;},[props]);
 // Retire already shown/pending output even if the scope later returns to A.
 // The fresh readonly observation is still required for every delivery.
 useLayoutEffect(()=>{
  generation.current++;
  if(selection.current||draftRef.current)setRejected(true);
  const attempt=saveAttempt.current;if(attempt&&(attempt.store!==store||attempt.document.businessId!==context.businessId))clearSave();
 },[store,order,context.businessId,context.businessName,context.demo,JSON.stringify(context.template),disabled]);
 const current=!rejected&&preview!==null&&selection.current?.document===preview&&selection.current.store===store&&selection.current.generation===generation.current&&orderDocumentCurrent(preview,order,context);
 const available=!context.demo&&store!==null&&!disabled&&!working;
 const draftCurrent=actDraft!==null&&actDraft.generation===generation.current&&scopeMatches(actDraft,props);
 const partialLines=draftCurrent?orderActLines(order,'partial'):[];
 const actLines=actDraft?.mode==='full'&&draftCurrent?orderActLines(order,'full'):partialLines;
 const selectedIds=new Set(actDraft?.lineIds);
 function sameScope(draft:Pick<ActDraft,'order'|'context'|'store'>){
  return mounted.current&&scopeMatches(draft,latest.current);
 }
 function canOpen(){
  const live=latest.current;
  return available&&store!==null&&!workingRef.current&&(!uncertain.current||saveAttempt.current?.store!==store)&&!isParentBusy()&&!live.disabled&&!live.isParentBusy()&&sameScope({order,context,store});
 }
 function editDraft(next:ActDraft|null){draftRef.current=next;setActDraft(next);}
 function clearSave(){saveAttempt.current=null;uncertain.current=false;noteRef.current='';savedRef.current=null;setUnconfirmed(false);setNote('');setSavedVersion(null);}
 function show(doc:OrderDocument,origin:LocalStore){
  clearSave();editDraft(null);selection.current={document:doc,store:origin,generation:generation.current,rejected:false};setPreview(doc);setRejected(false);setMessage('');
 }
 function open(kind:OrderDocumentKind){
  if(!store||!canOpen())return;
  if(kind==='act'){
   clearSave();selection.current=null;setPreview(null);setRejected(false);setMessage('');
   editDraft({order,context,store,generation:generation.current,mode:null,lineIds:[]});return;
  }
  try{show(buildOrderDocument(order,context,kind),store);}
  catch(e){setMessage(e instanceof Error?e.message:'Документ не подготовлен.');}
 }
 function draftEditable(draft:ActDraft){return canOpen()&&draftRef.current===draft&&draft.generation===generation.current&&sameScope(draft);}
 function chooseMode(draft:ActDraft,mode:OrderActMode){
  if(!draftEditable(draft))return;
  editDraft({...draft,mode,lineIds:orderActLines(draft.order,mode).map(item=>item.id)});
 }
 function toggleLine(draft:ActDraft,id:string){
  if(!draftEditable(draft)||!draft.mode||!orderActLines(draft.order,draft.mode).some(item=>item.id===id))return;
  editDraft({...draft,lineIds:draft.lineIds.includes(id)?draft.lineIds.filter(old=>old!==id):[...draft.lineIds,id]});
 }
 function previewAct(draft:ActDraft){
  if(!draftEditable(draft)||!draft.mode)return;
  try{show(buildOrderDocument(draft.order,draft.context,'act',{mode:draft.mode,lineIds:draft.lineIds}),draft.store);}
  catch(e){setMessage(e instanceof Error?e.message:'Акт не подготовлен.');}
 }
 function close(doc:OrderDocument){
  if(workingRef.current||uncertain.current||selection.current?.document!==doc)return;
  clearSave();selection.current=null;setPreview(null);setMessage('');setRejected(false);
 }
 function selected(doc:OrderDocument,origin:LocalStore){
  const active=selection.current,live=latest.current;
  return mounted.current&&active?.document===doc&&active.store===origin&&active.generation===generation.current&&!active.rejected&&live.store===origin&&!live.disabled&&!live.isParentBusy()&&orderDocumentCurrent(doc,live.order,live.context);
 }
 function stillShown(doc:OrderDocument){return mounted.current&&selection.current?.document===doc&&selection.current.generation===generation.current&&selection.current.store===latest.current.store&&doc.businessId===latest.current.context.businessId;}
 function reject(doc:OrderDocument){
  if(stillShown(doc)&&selection.current){selection.current={...selection.current,rejected:true};setRejected(true);}
 }
 function canceled(doc:OrderDocument){if(stillShown(doc))setMessage('Заказ или бизнес изменился. Откройте актуальный документ.');}
 function editNote(value:string){if(!preview||!store||workingRef.current||uncertain.current||noteRef.current!==note||!selected(preview,store))return;noteRef.current=value;savedRef.current=null;setNote(value);setSavedVersion(null);if(saveAttempt.current?.note!==value)saveAttempt.current=null;}
 function observedSave(attempt:SaveAttempt,record:SavedDocument){
  if(!savedDocumentReceiptMatches(record,attempt.document,attempt.note,attempt.id)){saveAttempt.current=null;uncertain.current=false;setUnconfirmed(false);setMessage('Идентификатор занят другой сохранённой версией. Откройте документ заново.');return;}
  saveAttempt.current=null;uncertain.current=false;savedRef.current=record.version;setUnconfirmed(false);setSavedVersion(record.version);setMessage('Сохранена версия документа '+record.version+'. Она доступна в разделе «Документы», в сохранённых документах.');
 }
 async function verifySaved(attempt:SaveAttempt,active:()=>boolean,failure:unknown){
  try{
   const observed=await attempt.store.readLocalSavedDocument(attempt.id);if(!active())return;
   if(observed){observedSave(attempt,observed.record);return;}
   uncertain.current=false;setUnconfirmed(false);setMessage((failure instanceof Error?failure.message+' ':'')+'Сохранённая версия не найдена. Повторите сохранение или обновите предпросмотр.');
   // Only after proven absence, a changed current source can retire the
   // attempted preview. Read failure does not undo that absence proof.
   if(failure){try{const fresh=await attempt.store.readLocalOrderDocumentSnapshot(attempt.document.orderId);if(active()&&!orderDocumentObservationCurrent(attempt.document,fresh,latest.current.context)){const live=latest.current;reject(attempt.document);if(fresh.order?.businessId===live.context.businessId&&fresh.order.id===attempt.document.orderId)live.onObserved(fresh.order);if(fresh.businessId!==live.context.businessId||fresh.businessName!==live.context.businessName||JSON.stringify(fresh.documentTemplate)!==JSON.stringify(live.context.template))live.onWorkspaceChanged();}}catch{}}

  }catch(e){if(active()){uncertain.current=true;setUnconfirmed(true);setMessage('Результат сохранения не подтверждён. Проверьте сохранение, прежде чем создавать новую версию. '+(e instanceof Error?e.message:''));}}
 }
 async function saveVersion(){
  if(!preview||!current||!available||!store||workingRef.current||uncertain.current||savedRef.current!==null||noteRef.current!==note||isParentBusy()||!selected(preview,store))return;
  const doc=preview;let sellerNote:string;try{sellerNote=normalizeSavedNote(note);}catch(e){setMessage(e instanceof Error?e.message:'Некорректное примечание.');return;}
  const chosen=saveAttempt.current,attempt=chosen&&chosen.document===doc&&chosen.store===store&&chosen.note===sellerNote?chosen:{document:doc,store,id:crypto.randomUUID(),note:sellerNote};saveAttempt.current=attempt;workingRef.current=true;setWorking(true);setMessage('');
  try{
   let failure:unknown=null;
   try{const row=await store.saveLocalOrderDocument(doc,sellerNote,attempt.id);if(!savedDocumentReceiptMatches(row,doc,sellerNote,attempt.id))throw new Error('Сохранённая версия не совпала.');}catch(e){failure=e;}
   // Reconcile exactly once, including a lost acknowledgement. A stale UI
   // cannot display success after its original scope has been retired.
   await verifySaved(attempt,()=>stillShown(doc)&&saveAttempt.current===attempt,failure);
  }finally{workingRef.current=false;if(mounted.current)setWorking(false);}
 }
 async function reviewSave(){
  const attempt=saveAttempt.current,live=latest.current;if(!attempt||!uncertain.current||workingRef.current||!mounted.current||live.store!==attempt.store||live.context.businessId!==attempt.document.businessId||live.disabled||live.isParentBusy())return;
  const scope=generation.current;workingRef.current=true;setWorking(true);setMessage('');
  try{await verifySaved(attempt,()=>mounted.current&&generation.current===scope&&latest.current.store===attempt.store&&saveAttempt.current===attempt,null);}finally{workingRef.current=false;if(mounted.current)setWorking(false);}
 }
 async function deliver(mode:'copy'|'print'|'pdf'|'xlsx'|'csv'){
  if(!preview||!current||!available||!store||workingRef.current||uncertain.current||isParentBusy()||!selected(preview,store))return;
  const doc=preview;
  workingRef.current=true;setWorking(true);setMessage('');
  let phase:'prepare'|'verify'|'deliver'='prepare';
  try{
   let encode:((document:OrderDocument)=>Uint8Array|string)|null=null,logo:HTMLImageElement|null=null;
   if(mode==='pdf'){const {exportOrderDocumentPdf,loadOrderPdfFont}=await import('./order-pdf.ts');const font=await loadOrderPdfFont();encode=document=>exportOrderDocumentPdf(document,font);}
   else if(mode==='xlsx'){const {exportOrderDocumentXlsx}=await import('./directory-xlsx.ts');encode=exportOrderDocumentXlsx;}
   else if(mode==='csv')encode=exportOrderDocumentCsv;
   if(mode==='print'&&doc.branding?.logo)logo=await prepareDocumentLogo(doc.branding.logo);
   if(!selected(doc,store)){canceled(doc);return;}
   // Observe the exact order again after loading the writer, immediately
   // before exposing customer-facing material outside the preview.
   phase='verify';const observed=await store.readLocalOrderDocumentSnapshot(doc.orderId);
   if(!selected(doc,store)){canceled(doc);return;}
   const actual=observed.order,live=latest.current;
   if(!orderDocumentObservationCurrent(doc,observed,live.context)){
    reject(doc);
    if(actual?.businessId===live.context.businessId&&actual.id===doc.orderId)live.onObserved(actual);
    if(observed.businessId!==live.context.businessId||observed.businessName!==live.context.businessName||JSON.stringify(observed.documentTemplate)!==JSON.stringify(live.context.template))live.onWorkspaceChanged();
    setMessage('Заказ или название бизнеса изменились. Обновите предпросмотр перед выводом документа.');return;
   }
   phase='deliver';
   if(mode==='copy'){
    if(!navigator.clipboard?.writeText){setMessage('Копирование недоступно. Выделите текст документа и скопируйте вручную.');return;}
    try{await navigator.clipboard.writeText(doc.text);}
    catch{if(stillShown(doc))setMessage('Не удалось скопировать. Выделите текст документа и скопируйте вручную.');return;}
    if(stillShown(doc))setMessage('Текст скопирован. Сообщение не отправлено.');
   }else if(mode==='print'){
    printOrderDocument(doc,logo);
    if(stillShown(doc))setMessage('Печать запрошена. Если диалог не открылся, скачайте PDF. Документ не отправлен.');
   }else{
    if(!encode)throw new Error('Формат документа недоступен.');
    const bytes=encode(doc),name=(doc.title+' '+doc.orderId).replace(/[\\/:*?"<>|\u0000-\u001f]/g,'_').trim()||'Документ заказа';
    const type=mode==='pdf'?'application/pdf':mode==='xlsx'?'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':'text/csv;charset=utf-8';
    const url=URL.createObjectURL(new Blob([typeof bytes==='string'?bytes:new Uint8Array(bytes).buffer],{type}));
    try{const link=document.createElement('a');link.href=url;link.download=name+' — версия '+doc.revision+'.'+mode;document.body.append(link);try{link.click();}finally{link.remove();}}
    finally{setTimeout(()=>URL.revokeObjectURL(url),1000);}
    if(stillShown(doc))setMessage(mode.toUpperCase()+' сформирован: версия '+doc.revision+'. Проверьте загрузки браузера. Документ не отправлен.');
   }
  }catch(e){if(stillShown(doc)){if(mode==='copy'||mode==='print'||phase==='verify')reject(doc);setMessage(e instanceof Error?e.message:'Не удалось подтвердить актуальность документа.');}}
  finally{workingRef.current=false;if(mounted.current)setWorking(false);}
 }
 if(context.demo)return <section className="card"><h2>Документы</h2><p className="muted">Счета, предложения, акты и копирование сводки доступны в реальном бизнесе. Демо-данные не экспортируются.</p></section>;
 return <section className="card order-documents"><h2>Документы</h2>
  <div className="actions">{kinds.map(kind=>{const active=preview?.kind===kind||kind==='act'&&actDraft!==null;return <button type="button" className={'btn '+(active?'':'secondary')} key={kind} aria-pressed={active} disabled={!available||unconfirmed} onClick={()=>open(kind)}>{DOCUMENT_LABEL[kind]}</button>;})}</div>
  {actDraft&&<>
   <h3>Акт выполненных работ</h3>
   {!draftCurrent?<div className="notice" role="status">Заказ или бизнес изменился. Откройте актуальный акт.</div>:!partialLines.length?<p className="muted" role="status">Нет подтверждённого выполнения. Сначала отметьте выполненные количества в заказе.</p>:<>
    <p className="muted">Выберите, какие фактически выполненные работы включить. Для полного режима нужны позиции, выполненные во всём заказанном объёме.</p>
    <div className="actions">
     <button type="button" className={'btn '+(actDraft.mode==='partial'?'':'secondary')} aria-pressed={actDraft.mode==='partial'} disabled={!available} onClick={()=>chooseMode(actDraft,'partial')}>Частичное выполнение</button>
     <button type="button" className={'btn '+(actDraft.mode==='full'?'':'secondary')} aria-pressed={actDraft.mode==='full'} disabled={!available} onClick={()=>chooseMode(actDraft,'full')}>Только полностью выполненные</button>
    </div>
    {actDraft.mode&&<>
     {actLines.map(item=><label key={item.id} className="check"><input type="checkbox" value={item.id} checked={selectedIds.has(item.id)} disabled={!available} onChange={()=>toggleLine(actDraft,item.id)}/>{item.label} · выполнено {formatQuantity(item.fulfilledMilli)} из {formatQuantity(item.quantityMilli)} {UNITS[item.unit]}</label>)}
     {!actLines.length&&<p className="muted">Нет полностью выполненных позиций. Можно выбрать частичное выполнение.</p>}
     <div className="actions"><button type="button" className="btn" disabled={!available||!actDraft.lineIds.length} onClick={()=>previewAct(actDraft)}>Предпросмотр акта</button></div>
    </>}
   </>}
   <button type="button" className="btn secondary" disabled={working} onClick={()=>{if(draftRef.current===actDraft&&!workingRef.current){editDraft(null);setMessage('');}}}>Закрыть</button>
  </>}
  {preview&&<>
   <h3>{preview.title}</h3>
   {!current&&<div className="notice" role="status">Заказ или название бизнеса изменились. Актуальность документа не подтверждена. Откройте его заново.</div>}
   {current&&<>{preview.branding?.accent&&<div aria-hidden="true" style={{height:4,background:preview.branding.accent,marginBottom:8}}/>}{preview.branding?.logo&&<img alt="Логотип документа" src={logoUrl(preview.branding.logo)} style={{maxWidth:160,maxHeight:100,objectFit:'contain'}}/>}<pre className="order-document-text" tabIndex={0} aria-label="Текст документа">{preview.text}</pre></>}
   {current&&<><label>Примечание продавца для сохранённой версии<textarea maxLength={SAVED_DOCUMENT_NOTE_LIMIT} disabled={!available||unconfirmed} value={note} onChange={e=>editNote(e.target.value)}/></label><p className="muted">Примечание добавляется только к явно сохранённой исторической версии. Суммы, получатель и сведения заказа остаются прежними.</p><button type="button" className="btn" disabled={!available||unconfirmed||savedVersion!==null} onClick={()=>void saveVersion()}>Сохранить версию</button></>}
   {unconfirmed&&<button type="button" className="btn secondary" disabled={!available} onClick={()=>void reviewSave()}>Проверить сохранение</button>}
   <div className="actions">
    {current?<><button type="button" className="btn" disabled={!available||unconfirmed} onClick={()=>void deliver('copy')}>{preview.kind==='summary'?'Копировать сводку':'Копировать текст'}</button>
    <button type="button" className="btn secondary" disabled={!available||unconfirmed} onClick={()=>void deliver('pdf')}>Скачать PDF</button>
    <button type="button" className="btn secondary" disabled={!available||unconfirmed} onClick={()=>void deliver('xlsx')}>Скачать XLSX</button>
    <button type="button" className="btn secondary" disabled={!available||unconfirmed} onClick={()=>void deliver('csv')}>Скачать CSV</button>
    <button type="button" className="btn secondary" disabled={!available||unconfirmed} onClick={()=>void deliver('print')}>Печать</button></>:<button type="button" className="btn secondary" disabled={!available||unconfirmed} onClick={()=>open(preview.kind)}>Обновить предпросмотр</button>}
    <button type="button" className="btn secondary" disabled={working||unconfirmed} onClick={()=>close(preview)}>Закрыть</button>
   </div>
  </>}
  {message&&<p className="muted" role="status">{message}</p>}
 </section>;
}
