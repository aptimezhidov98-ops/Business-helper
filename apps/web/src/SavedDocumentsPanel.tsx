import {useLayoutEffect,useRef,useState} from 'react';
import type {LocalStore} from './local-store.ts';
import {isSavedOrderView,type SavedDocumentSummary,type SavedDocumentView} from './saved-document.ts';
import {exportOrderDocumentCsv,printOrderDocument} from './order-document.ts';
import {logoUrl,prepareDocumentLogo} from './document-branding.ts';

export function SavedDocumentsPanel(props:{store:LocalStore|null;businessId:string;demo:boolean;parentBusy:boolean;isParentBusy:()=>boolean;onBack:()=>void}){
 const {store,businessId,demo,parentBusy,isParentBusy,onBack}=props;
 const [list,setList]=useState<readonly SavedDocumentSummary[]|null>(null),[view,setView]=useState<SavedDocumentView|null>(null),[limit,setLimit]=useState(30),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const active=useRef(false),scope=useRef(0),working=useRef(false),selection=useRef<SavedDocumentView|null>(null),rows=useRef<readonly SavedDocumentSummary[]|null>(null),latest=useRef(props);
 useLayoutEffect(()=>{latest.current=props;},[props]);
 function current(){const live=latest.current;return active.current&&live.store===store&&live.businessId===businessId&&!live.demo&&!demo;}
 function allowed(){return current()&&!latest.current.parentBusy&&!latest.current.isParentBusy()&&!isParentBusy()&&!working.current;}
 function accept(value:SavedDocumentView|null){selection.current=value;setView(value);}
 function begin(){if(!store||!allowed())return null;working.current=true;setBusy(true);setMessage('');return ++scope.current;}
 function valid(request:number){return current()&&scope.current===request;}
 function end(request:number){if(valid(request)){working.current=false;setBusy(false);}}
 async function refresh(){
  const request=begin();if(request===null||!store)return;accept(null);rows.current=null;setList(null);setLimit(30);
  try{const actual=await store.listLocalSavedDocuments();if(actual.some(row=>row.businessId!==businessId))throw new Error('История относится к другому бизнесу.');if(valid(request)){rows.current=actual;setList(actual);}}
  catch(e){if(valid(request))setMessage(e instanceof Error?e.message:'История не подтверждена.');}finally{end(request);}
 }
 useLayoutEffect(()=>{
  active.current=true;scope.current++;working.current=false;setBusy(false);accept(null);rows.current=null;setList(null);setMessage('');if(!demo&&!parentBusy)void refresh();
  return()=>{active.current=false;scope.current++;working.current=false;selection.current=null;rows.current=null;};
 },[store,businessId,demo,parentBusy]);
 async function open(chosen:SavedDocumentSummary){
  if(!rows.current?.includes(chosen))return;const request=begin();if(request===null||!store)return;
  try{const actual=await store.readLocalSavedDocument(chosen.id);if(!actual||actual.record.businessId!==businessId||actual.record.version!==chosen.version)throw new Error('Сохранённая версия недоступна. Обновите список.');if(valid(request))accept(actual);}
  catch(e){if(valid(request))setMessage(e instanceof Error?e.message:'Документ не подтверждён.');}finally{end(request);}
 }
 async function deliver(mode:'pdf'|'xlsx'|'csv'|'print',chosen:SavedDocumentView){
  if(selection.current!==chosen)return;const request=begin();if(request===null||!store)return;
  const usable=()=>valid(request)&&selection.current===chosen&&!latest.current.parentBusy&&!latest.current.isParentBusy();
  try{
   let writer:(()=>Uint8Array|string)|null=null,print:(()=>void)|null=null,logo:HTMLImageElement|null=null;
   const doc=chosen.document;
   if(mode==='print'&&doc.branding?.logo)logo=await prepareDocumentLogo(doc.branding.logo);
   if(isSavedOrderView(chosen)){
    const order=chosen.document;
    if(mode==='pdf'){const {loadOrderPdfFont,exportOrderDocumentPdf}=await import('./order-pdf.ts');const font=await loadOrderPdfFont();writer=()=>exportOrderDocumentPdf(order,font);}
    else if(mode==='xlsx'){const {exportOrderDocumentXlsx}=await import('./directory-xlsx.ts');writer=()=>exportOrderDocumentXlsx(order);}
    else if(mode==='csv')writer=()=>exportOrderDocumentCsv(order);
    else print=()=>printOrderDocument(order,logo);
   }else if('estimate'in doc){
    const {estimate,businessName,template,history}=doc;
    if(mode==='pdf'){const {loadEstimatePdfFont,exportEstimatePdf}=await import('./estimate-pdf.ts');const font=await loadEstimatePdfFont();writer=()=>exportEstimatePdf(estimate,businessName,font,template,history);}
    else if(mode==='xlsx'){const {exportEstimateXlsx}=await import('./directory-xlsx.ts');writer=()=>exportEstimateXlsx(estimate,businessName,template,history);}
    else if(mode==='csv'){const {exportEstimateCsv}=await import('./planning-csv.ts');writer=()=>exportEstimateCsv(estimate,businessName,template,history);}
    else{const {printEstimateDocument}=await import('./estimate-document.ts');print=()=>printEstimateDocument(estimate,businessName,template,logo,history);}
   }else if('report'in doc){
    if(mode==='pdf'){const {loadFinancePdfFont,exportFinanceDocumentPdf}=await import('./finance-pdf.ts');const font=await loadFinancePdfFont();writer=()=>exportFinanceDocumentPdf(doc,font);}
    else if(mode==='xlsx'){const {exportFinanceXlsx}=await import('./directory-xlsx.ts');writer=()=>exportFinanceXlsx(doc);}
    else{const {exportFinanceDocumentCsv,printFinanceDocument}=await import('./finance-document.ts');if(mode==='csv')writer=()=>exportFinanceDocumentCsv(doc);else print=()=>printFinanceDocument(doc,logo);}
   }else if('purchaseTotal'in doc){
    if(mode==='pdf'){const {loadPurchasePdfFont,exportPurchaseDocumentPdf}=await import('./purchase-pdf.ts');const font=await loadPurchasePdfFont();writer=()=>exportPurchaseDocumentPdf(doc,font);}
    else if(mode==='xlsx'){const {exportPurchaseXlsx}=await import('./directory-xlsx.ts');writer=()=>exportPurchaseXlsx(doc);}
    else if(mode==='csv'){const {exportPurchaseCsv}=await import('./planning-csv.ts');writer=()=>exportPurchaseCsv(doc);}
    else{const {printPurchaseDocument}=await import('./purchase-document.ts');print=()=>printPurchaseDocument(doc,logo);}
   }
   if(!usable())return;const actual=await store.readLocalSavedDocument(chosen.record.id);if(!usable())return;
   if(!actual||JSON.stringify(actual)!==JSON.stringify(chosen)){accept(null);setMessage('Сохранённая версия не подтверждена. Откройте её заново.');return;}
   if(print){print();setMessage('Печать исторического документа запрошена. Физическая печать не подтверждена.');return;}
   if(!writer)throw new Error('Формат документа недоступен.');const content=writer(),name=(chosen.document.title+' '+chosen.record.sourceId).replace(/[\\/:*?"<>|\u0000-\u001f]/g,'_').trim();
   const type=mode==='pdf'?'application/pdf':mode==='xlsx'?'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':'text/csv;charset=utf-8',url=URL.createObjectURL(new Blob([typeof content==='string'?content:new Uint8Array(content).buffer],{type}));
   try{const link=document.createElement('a');link.href=url;link.download=name+' — сохранённая версия '+chosen.record.version+'.'+mode;document.body.append(link);try{link.click();}finally{link.remove();}}finally{setTimeout(()=>URL.revokeObjectURL(url),1000);}
   setMessage(mode.toUpperCase()+' сформирован из исторической версии. Документ не отправлен.');
  }catch(e){if(valid(request))setMessage(e instanceof Error?e.message:'Сохранённый документ не подтверждён.');}finally{end(request);}
 }
 const locked=parentBusy||busy;
 return <><div className="heading"><div><h1>Сохранённые документы</h1><p className="muted">Исторические версии семи видов документов. Сохранение выполняется только по вашему запросу.</p></div><button className="btn secondary" disabled={locked} onClick={()=>{if(!working.current&&!isParentBusy())onBack();}}>К документам</button></div>{message&&<p role="status">{message}</p>}{busy&&<p role="status">Проверяем историю документов…</p>}
 {view&&selection.current===view?<section className="card"><h2>{view.document.title} · сохранённая версия {view.record.version}</h2><p className="muted">{view.record.kind==='finance'||view.record.kind==='purchase'?'Версия настроек бизнеса':view.record.kind==='estimate'?'Версия расчёта':'Версия заказа'} {view.record.sourceRevision} · Версия оформления {view.record.templateRevision}. Историческая копия только для просмотра и вывода.</p>{view.document.branding?.accent&&<div aria-hidden="true" style={{height:4,background:view.document.branding.accent,marginBottom:8}}/>}{view.document.branding?.logo&&<img alt="Логотип документа" src={logoUrl(view.document.branding.logo)} style={{maxWidth:160,maxHeight:100,objectFit:'contain'}}/>}<pre className="order-document-text" tabIndex={0} aria-label="Текст сохранённого документа">{view.document.text}</pre><div className="actions">{(['pdf','xlsx','csv','print'] as const).map(mode=><button key={mode} className="btn secondary" disabled={locked} onClick={()=>void deliver(mode,view)}>{mode==='print'?'Печать':'Скачать '+mode.toUpperCase()}</button>)}<button className="btn secondary" disabled={locked} onClick={()=>{if(!working.current&&selection.current===view){accept(null);setMessage('');}}}>К списку версий</button></div></section>:<><div className="actions"><button className="btn secondary" disabled={locked||demo} onClick={()=>void refresh()}>Обновить</button></div>{list&&rows.current===list&&<section className="card">{list.length?list.slice(0,limit).map(row=><div key={row.id} className="order-line-view"><strong>{row.title}{row.kind==='finance'||row.kind==='purchase'?'':' · '+row.sourceId}</strong><p>Сохранённая версия {row.version} · {row.kind==='finance'||row.kind==='purchase'?'версия настроек бизнеса':row.kind==='estimate'?'версия расчёта':'версия заказа'} {row.sourceRevision} · оформление {row.templateRevision}</p><button className="btn secondary" disabled={locked} aria-label={'Открыть сохранённую версию '+row.id} onClick={()=>void open(row)}>Открыть</button></div>):<p>Пока нет сохранённых документов. В предпросмотре документа нажмите «Сохранить версию».</p>}{list.length>limit&&<button className="btn secondary" disabled={locked} onClick={()=>setLimit(n=>n+30)}>Показать ещё</button>}</section>}</>}
 </>;
}
