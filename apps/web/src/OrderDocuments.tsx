import {useLayoutEffect,useRef,useState} from 'react';
import type {Order} from '../../../packages/domain/src/orders.ts';
import type {LocalStore} from './local-store.ts';
import {buildOrderDocument,DOCUMENT_LABEL,orderDocumentCurrent,orderDocumentObservationCurrent,printOrderDocument,type OrderDocument,type OrderDocumentContext,type OrderDocumentKind} from './order-document.ts';

type Props={order:Order;context:OrderDocumentContext;store:LocalStore|null;disabled:boolean;isParentBusy:()=>boolean;onObserved:(order:Order)=>void;onWorkspaceChanged:()=>void};
const kinds:OrderDocumentKind[]=['invoice','proposal','summary'];

export function OrderDocuments(props:Props){
 const {order,context,store,disabled,isParentBusy}=props;
 const [preview,setPreview]=useState<OrderDocument|null>(null);
 const [message,setMessage]=useState('');
 const [rejected,setRejected]=useState(false);
 const [working,setWorking]=useState(false);
 const mounted=useRef(false),workingRef=useRef(false);
 const latest=useRef(props);
 useLayoutEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
 useLayoutEffect(()=>{latest.current=props;},[props]);
 const current=!rejected&&preview!==null&&orderDocumentCurrent(preview,order,context);
 const available=!context.demo&&store!==null&&!disabled&&!working;
 function open(kind:OrderDocumentKind){
  if(!available||workingRef.current||isParentBusy())return;
  try{setPreview(buildOrderDocument(order,context,kind));setRejected(false);setMessage('');}
  catch(e){setMessage(e instanceof Error?e.message:'Документ не подготовлен.');}
 }
 async function deliver(mode:'copy'|'print'){
  if(!preview||!current||!available||!store||workingRef.current||isParentBusy())return;
  const document=preview;
  workingRef.current=true;setWorking(true);setMessage('');
  try{
   // Observe the exact order again before exposing customer-facing material outside the preview.
   const observed=await store.readLocalOrderDocumentSnapshot(document.orderId);
   const actual=observed.order;
   const live=latest.current;
   if(!mounted.current)return;
   if(live.disabled||live.isParentBusy()||live.store!==store||!orderDocumentCurrent(document,live.order,live.context)){
    setMessage('Заказ или бизнес изменился. Откройте актуальный документ.');return;
   }
   if(!orderDocumentObservationCurrent(document,observed,live.context)){
    if(actual?.businessId===live.context.businessId&&actual.id===document.orderId)live.onObserved(actual);
    if(observed.businessId!==live.context.businessId||observed.businessName!==live.context.businessName)live.onWorkspaceChanged();
    setRejected(true);setMessage('Заказ или название бизнеса изменились. Обновите предпросмотр перед копированием или печатью.');return;
   }
   if(mode==='copy'){
    if(!navigator.clipboard?.writeText){setMessage('Копирование недоступно. Выделите текст документа и скопируйте вручную.');return;}
    try{await navigator.clipboard.writeText(document.text);}
    catch{if(mounted.current)setMessage('Не удалось скопировать. Выделите текст документа и скопируйте вручную.');return;}
    if(mounted.current)setMessage('Текст скопирован. Сообщение не отправлено.');
   }else{
    printOrderDocument(document);
    if(mounted.current)setMessage('Печать запрошена. Если диалог не открылся, скопируйте текст. Документ не отправлен.');
   }
  }catch(e){if(mounted.current){setRejected(true);setMessage(e instanceof Error?e.message:'Не удалось подтвердить актуальность документа.');}}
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
    <button type="button" className="btn secondary" disabled={!available} onClick={()=>void deliver('print')}>Печать / PDF</button></>:<button type="button" className="btn secondary" disabled={!available} onClick={()=>open(preview.kind)}>Обновить предпросмотр</button>}
    <button type="button" className="btn secondary" disabled={working} onClick={()=>{setPreview(null);setMessage('');}}>Закрыть</button>
   </div>
  </>}
  {message&&<p className="muted" role="status">{message}</p>}
 </section>;
}
