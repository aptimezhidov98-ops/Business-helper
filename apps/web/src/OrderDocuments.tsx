import {useLayoutEffect,useRef,useState} from 'react';
import type {Order} from '../../../packages/domain/src/orders.ts';
import type {LocalStore} from './local-store.ts';
import {buildOrderDocument,DOCUMENT_LABEL,orderActLines,orderDocumentCurrent,orderDocumentObservationCurrent,printOrderDocument,type OrderActMode,type OrderDocument,type OrderDocumentContext,type OrderDocumentKind} from './order-document.ts';

import {formatQuantity,UNITS} from './order-view.ts';

type Props={order:Order;context:OrderDocumentContext;store:LocalStore|null;disabled:boolean;isParentBusy:()=>boolean;onObserved:(order:Order)=>void;onWorkspaceChanged:()=>void};
const kinds:OrderDocumentKind[]=['invoice','proposal','summary','act'];
type Selection={document:OrderDocument;store:LocalStore;rejected:boolean};
type ActDraft={order:Order;context:OrderDocumentContext;store:LocalStore;mode:OrderActMode|null;lineIds:readonly string[]};
function scopeMatches(draft:Pick<ActDraft,'order'|'context'|'store'>,live:Props){
 return live.store===draft.store&&live.order===draft.order&&live.context.businessId===draft.context.businessId&&live.context.businessName===draft.context.businessName&&live.context.demo===draft.context.demo;
}

export function OrderDocuments(props:Props){
 const {order,context,store,disabled,isParentBusy}=props;
 const [preview,setPreview]=useState<OrderDocument|null>(null);
 const [actDraft,setActDraft]=useState<ActDraft|null>(null);
 const [message,setMessage]=useState('');
 const [rejected,setRejected]=useState(false);
 const [working,setWorking]=useState(false);
 const mounted=useRef(false),workingRef=useRef(false),selection=useRef<Selection|null>(null),draftRef=useRef<ActDraft|null>(null);
 const latest=useRef(props);
 useLayoutEffect(()=>{mounted.current=true;return()=>{mounted.current=false;selection.current=null;draftRef.current=null;};},[]);
 useLayoutEffect(()=>{latest.current=props;},[props]);
 const current=!rejected&&preview!==null&&selection.current?.document===preview&&selection.current.store===store&&orderDocumentCurrent(preview,order,context);
 const available=!context.demo&&store!==null&&!disabled&&!working;
 const draftCurrent=actDraft!==null&&scopeMatches(actDraft,props);
 const partialLines=draftCurrent?orderActLines(order,'partial'):[];
 const actLines=actDraft?.mode==='full'&&draftCurrent?orderActLines(order,'full'):partialLines;
 const selectedIds=new Set(actDraft?.lineIds);
 function sameScope(draft:Pick<ActDraft,'order'|'context'|'store'>){
  return mounted.current&&scopeMatches(draft,latest.current);
 }
 function canOpen(){
  const live=latest.current;
  return available&&store!==null&&!workingRef.current&&!isParentBusy()&&!live.disabled&&!live.isParentBusy()&&sameScope({order,context,store});
 }
 function editDraft(next:ActDraft|null){draftRef.current=next;setActDraft(next);}
 function show(doc:OrderDocument,origin:LocalStore){
  editDraft(null);selection.current={document:doc,store:origin,rejected:false};setPreview(doc);setRejected(false);setMessage('');
 }
 function open(kind:OrderDocumentKind){
  if(!store||!canOpen())return;
  if(kind==='act'){
   selection.current=null;setPreview(null);setRejected(false);setMessage('');
   editDraft({order,context,store,mode:null,lineIds:[]});return;
  }
  try{show(buildOrderDocument(order,context,kind),store);}
  catch(e){setMessage(e instanceof Error?e.message:'Документ не подготовлен.');}
 }
 function draftEditable(draft:ActDraft){return canOpen()&&draftRef.current===draft&&sameScope(draft);}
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
  if(workingRef.current||selection.current?.document!==doc)return;
  selection.current=null;setPreview(null);setMessage('');setRejected(false);
 }
 function selected(doc:OrderDocument,origin:LocalStore){
  const active=selection.current,live=latest.current;
  return mounted.current&&active?.document===doc&&active.store===origin&&!active.rejected&&live.store===origin&&!live.disabled&&!live.isParentBusy()&&orderDocumentCurrent(doc,live.order,live.context);
 }
 function stillShown(doc:OrderDocument){return mounted.current&&selection.current?.document===doc&&selection.current.store===latest.current.store&&doc.businessId===latest.current.context.businessId;}
 function reject(doc:OrderDocument){
  if(stillShown(doc)&&selection.current){selection.current={...selection.current,rejected:true};setRejected(true);}
 }
 function canceled(doc:OrderDocument){if(stillShown(doc))setMessage('Заказ или бизнес изменился. Откройте актуальный документ.');}
 async function deliver(mode:'copy'|'print'|'pdf'){
  if(!preview||!current||!available||!store||workingRef.current||isParentBusy()||!selected(preview,store))return;
  const doc=preview;
  workingRef.current=true;setWorking(true);setMessage('');
  let phase:'prepare'|'verify'|'deliver'='prepare';
  try{
   let encode:((document:OrderDocument)=>Uint8Array)|null=null;
   if(mode==='pdf'){const {exportOrderDocumentPdf,loadOrderPdfFont}=await import('./order-pdf.ts');const font=await loadOrderPdfFont();encode=document=>exportOrderDocumentPdf(document,font);}
   if(!selected(doc,store)){canceled(doc);return;}
   // Observe the exact order again after loading the writer, immediately
   // before exposing customer-facing material outside the preview.
   phase='verify';const observed=await store.readLocalOrderDocumentSnapshot(doc.orderId);
   if(!selected(doc,store)){canceled(doc);return;}
   const actual=observed.order,live=latest.current;
   if(!orderDocumentObservationCurrent(doc,observed,live.context)){
    reject(doc);
    if(actual?.businessId===live.context.businessId&&actual.id===doc.orderId)live.onObserved(actual);
    if(observed.businessId!==live.context.businessId||observed.businessName!==live.context.businessName)live.onWorkspaceChanged();
    setMessage('Заказ или название бизнеса изменились. Обновите предпросмотр перед выводом документа.');return;
   }
   phase='deliver';
   if(mode==='copy'){
    if(!navigator.clipboard?.writeText){setMessage('Копирование недоступно. Выделите текст документа и скопируйте вручную.');return;}
    try{await navigator.clipboard.writeText(doc.text);}
    catch{if(stillShown(doc))setMessage('Не удалось скопировать. Выделите текст документа и скопируйте вручную.');return;}
    if(stillShown(doc))setMessage('Текст скопирован. Сообщение не отправлено.');
   }else if(mode==='print'){
    printOrderDocument(doc);
    if(stillShown(doc))setMessage('Печать запрошена. Если диалог не открылся, скачайте PDF. Документ не отправлен.');
   }else{
    if(!encode)throw new Error('Формат PDF недоступен.');
    const bytes=encode(doc),name=(doc.title+' '+doc.orderId).replace(/[\\/:*?"<>|\u0000-\u001f]/g,'_').trim()||'Документ заказа';
    const url=URL.createObjectURL(new Blob([new Uint8Array(bytes).buffer],{type:'application/pdf'}));
    try{const link=document.createElement('a');link.href=url;link.download=name+' — версия '+doc.revision+'.pdf';document.body.append(link);try{link.click();}finally{link.remove();}}
    finally{setTimeout(()=>URL.revokeObjectURL(url),1000);}
    if(stillShown(doc))setMessage('PDF сформирован: версия '+doc.revision+'. Проверьте загрузки браузера. Документ не отправлен.');
   }
  }catch(e){if(stillShown(doc)){if(mode!=='pdf'||phase==='verify')reject(doc);setMessage(e instanceof Error?e.message:'Не удалось подтвердить актуальность документа.');}}
  finally{workingRef.current=false;if(mounted.current)setWorking(false);}
 }
 if(context.demo)return <section className="card"><h2>Документы</h2><p className="muted">Счета, предложения, акты и копирование сводки доступны в реальном бизнесе. Демо-данные не экспортируются.</p></section>;
 return <section className="card order-documents"><h2>Документы</h2>
  <div className="actions">{kinds.map(kind=>{const active=preview?.kind===kind||kind==='act'&&actDraft!==null;return <button type="button" className={'btn '+(active?'':'secondary')} key={kind} aria-pressed={active} disabled={!available} onClick={()=>open(kind)}>{DOCUMENT_LABEL[kind]}</button>;})}</div>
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
   {current&&<pre className="order-document-text" tabIndex={0} aria-label="Текст документа">{preview.text}</pre>}
   <div className="actions">
    {current?<><button type="button" className="btn" disabled={!available} onClick={()=>void deliver('copy')}>{preview.kind==='summary'?'Копировать сводку':'Копировать текст'}</button>
    <button type="button" className="btn secondary" disabled={!available} onClick={()=>void deliver('pdf')}>Скачать PDF</button>
    <button type="button" className="btn secondary" disabled={!available} onClick={()=>void deliver('print')}>Печать</button></>:<button type="button" className="btn secondary" disabled={!available} onClick={()=>open(preview.kind)}>Обновить предпросмотр</button>}
    <button type="button" className="btn secondary" disabled={working} onClick={()=>close(preview)}>Закрыть</button>
   </div>
  </>}
  {message&&<p className="muted" role="status">{message}</p>}
 </section>;
}
