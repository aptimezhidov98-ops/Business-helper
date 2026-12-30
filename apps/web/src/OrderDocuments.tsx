import {useLayoutEffect,useRef,useState} from 'react';
import type {Order} from '../../../packages/domain/src/orders.ts';
import type {LocalStore} from './local-store.ts';
import {buildOrderDocument,DOCUMENT_LABEL,orderDocumentCurrent,orderDocumentObservationCurrent,printOrderDocument,type OrderDocument,type OrderDocumentContext,type OrderDocumentKind} from './order-document.ts';

type Props={order:Order;context:OrderDocumentContext;store:LocalStore|null;disabled:boolean;isParentBusy:()=>boolean;onObserved:(order:Order)=>void;onWorkspaceChanged:()=>void};
const kinds:OrderDocumentKind[]=['invoice','proposal','summary'];
type Selection={document:OrderDocument;store:LocalStore;rejected:boolean};

export function OrderDocuments(props:Props){
 const {order,context,store,disabled,isParentBusy}=props;
 const [preview,setPreview]=useState<OrderDocument|null>(null);
 const [message,setMessage]=useState('');
 const [rejected,setRejected]=useState(false);
 const [working,setWorking]=useState(false);
 const mounted=useRef(false),workingRef=useRef(false),selection=useRef<Selection|null>(null);
 const latest=useRef(props);
 useLayoutEffect(()=>{mounted.current=true;return()=>{mounted.current=false;selection.current=null;};},[]);
 useLayoutEffect(()=>{latest.current=props;},[props]);
 const current=!rejected&&preview!==null&&selection.current?.document===preview&&selection.current.store===store&&orderDocumentCurrent(preview,order,context);
 const available=!context.demo&&store!==null&&!disabled&&!working;
 function open(kind:OrderDocumentKind){
  const live=latest.current;
  if(!available||!store||!mounted.current||workingRef.current||isParentBusy()||live.store!==store||live.order!==order||live.context.businessId!==context.businessId||live.context.businessName!==context.businessName||live.context.demo!==context.demo||live.disabled||live.isParentBusy())return;
  try{const doc=buildOrderDocument(order,context,kind);selection.current={document:doc,store,rejected:false};setPreview(doc);setRejected(false);setMessage('');}
  catch(e){setMessage(e instanceof Error?e.message:'Документ не подготовлен.');}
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
 if(context.demo)return <section className="card"><h2>Документы</h2><p className="muted">Счета, предложения и копирование сводки доступны в реальном бизнесе. Демо-данные не экспортируются.</p></section>;
 return <section className="card order-documents"><h2>Документы</h2>
  <div className="actions">{kinds.map(kind=><button type="button" className={'btn '+(preview?.kind===kind?'':'secondary')} key={kind} aria-pressed={preview?.kind===kind} disabled={!available} onClick={()=>open(kind)}>{DOCUMENT_LABEL[kind]}</button>)}</div>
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
