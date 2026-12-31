import {CashJournalPanel} from './CashJournalPanel.tsx';
import {PlanningSaveControl} from './PlanningSaveControl.tsx';
import {logoUrl,prepareDocumentLogo} from './document-branding.ts';
import {useLayoutEffect,useRef,useState} from 'react';
import {formatMoney} from '../../../packages/domain/src/money.ts';
import type {LocalStore} from './local-store.ts';
import {ORDER_CHANNEL,STATUS_LABEL} from './order-view.ts';
import {exportFinanceCsv,type FinanceReport,type KnownAmount} from './finance-view.ts';
import {readFinanceObservation,documentFromObservation,financeDocumentCurrent,printFinanceDocument,exportFinanceDocumentCsv,type FinanceDocument,type FinanceObservation} from './finance-document.ts';

type Props={store:LocalStore|null;businessId:string;businessName:string;demo:boolean;parentBusy:boolean;isParentBusy:()=>boolean;onInteractionState?:(dirty:boolean,busy:boolean)=>void};
function metric(label:string,value:number|null){return <div><span>{label}</span><strong>{value===null?'Неизвестно':formatMoney(value)}</strong></div>;}
function knownMetric(label:string,a:KnownAmount,count:number){return <div><span>{label}</span><strong>{a.value===null?'Неизвестно':formatMoney(a.value)}</strong>{a.unknownOrders>0&&<p className="muted">{a.unknownOrders<count?`Известный итог по ${count-a.unknownOrders} из ${count} заказов: ${formatMoney(a.known)}.`:'Нет заказов с известным значением.'} Неизвестно: {a.unknownOrders}.</p>}</div>;}
function downloadCsv(report:FinanceReport){const url=URL.createObjectURL(new Blob([exportFinanceCsv(report)],{type:'text/csv;charset=utf-8'}));try{const anchor=document.createElement('a');anchor.href=url;anchor.download='business-helper-order-finance.csv';anchor.click();}finally{setTimeout(()=>URL.revokeObjectURL(url),1000);}}
type Snapshot={store:LocalStore;observation:FinanceObservation};
type Preview={snapshot:Snapshot;document:FinanceDocument};
function downloadDocument(bytes:Uint8Array|string,mime:string,name:string){
 const url=URL.createObjectURL(new Blob([typeof bytes==='string'?bytes:new Uint8Array(bytes).buffer],{type:mime}));
 try{const a=document.createElement('a');a.href=url;a.download=name;a.click();}finally{setTimeout(()=>URL.revokeObjectURL(url),1000);}
}
export function FinancePanel(props:Props){
 const {store,businessId,businessName,demo,parentBusy,isParentBusy}=props;
 const [cashOpen,setCashOpen]=useState(false),cashRef=useRef(false);
 const [snapshot,setSnapshot]=useState<Snapshot|null>(null),[preview,setPreview]=useState<Preview|null>(null),[loading,setLoading]=useState(!demo),[delivering,setDelivering]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const context=useRef(props),sequence=useRef(0),active=useRef(false),reading=useRef(false),snapshotRef=useRef<Snapshot|null>(null),selection=useRef<Preview|null>(null);
 useLayoutEffect(()=>{context.current=props;},[props]);
 function current(){const live=context.current;return active.current&&live.store===store&&live.businessId===businessId&&live.businessName===businessName&&!live.demo&&!demo;}
 function ready(){const live=context.current;return current()&&!live.parentBusy&&!live.isParentBusy()&&!isParentBusy();}
 function showSnapshot(observation:FinanceObservation|null){const next=observation&&store?{store,observation}:null;snapshotRef.current=next;setSnapshot(next);}
 function clearPreview(){selection.current=null;setPreview(null);}
 async function refresh(download=false){
  if(cashRef.current||!ready()||download&&reading.current)return;
  const request=++sequence.current;reading.current=true;setLoading(true);setDelivering(false);showSnapshot(null);clearPreview();setError('');setNotice('');
  const valid=()=>current()&&request===sequence.current;
  try{
   if(!store)throw new Error('Локальные данные недоступны.');const doc=await readFinanceObservation(store,businessId,businessName);
   if(!valid()||!ready())return;
   if(download){downloadCsv(doc.report);setNotice('CSV сформирован. Проверьте загрузки браузера.');}
   showSnapshot(doc);
  }catch(e){if(valid())setError(e instanceof Error?e.message:'Не удалось получить данные отчёта.');}
  finally{if(valid()){reading.current=false;setLoading(false);}}
 }
 function openPreview(chosen:Snapshot){
  if(!ready()||reading.current||snapshotRef.current!==chosen)return;
  try{const next={snapshot:chosen,document:documentFromObservation(chosen.observation)};selection.current=next;setPreview(next);setNotice('');}
  catch(e){setNotice(e instanceof Error?e.message:'Не удалось подготовить документ.');}
 }
 function beginSave(chosen:Preview){
  if(!store||!ready()||reading.current||selection.current!==chosen||snapshotRef.current!==chosen.snapshot)return null;
  const request=++sequence.current;reading.current=true;setDelivering(true);
  const valid=()=>current()&&request===sequence.current&&selection.current===chosen;
  return {valid,end:()=>{if(valid()){reading.current=false;setDelivering(false);}}};
 }
 function openCash(){if(!ready()||reading.current||cashRef.current||!store)return;cashRef.current=true;sequence.current++;clearPreview();setCashOpen(true);}
 function closeCash(){if(!cashRef.current||!current())return;cashRef.current=false;setCashOpen(false);void refresh();}
 function closePreview(chosen:Preview){
  if(reading.current||selection.current!==chosen)return;
  clearPreview();setNotice('');
 }
 async function deliver(mode:'pdf'|'print'|'xlsx'|'csv',chosen:Preview){
  if(!store||!ready()||reading.current||selection.current!==chosen||snapshotRef.current!==chosen.snapshot)return;
  const request=++sequence.current;reading.current=true;setDelivering(true);setError('');setNotice('');
  const valid=()=>current()&&request===sequence.current;
  const usable=()=>valid()&&ready()&&selection.current===chosen&&snapshotRef.current===chosen.snapshot;
  let verifying=false;
  try{
   let encode:((document:FinanceDocument)=>Uint8Array|string)|null=null,logo:HTMLImageElement|null=null;
   if(mode==='pdf'){const {loadFinancePdfFont,exportFinanceDocumentPdf}=await import('./finance-pdf.ts');const font=await loadFinancePdfFont();encode=doc=>exportFinanceDocumentPdf(doc,font);}
   else if(mode==='xlsx'){const {exportFinanceXlsx}=await import('./directory-xlsx.ts');encode=exportFinanceXlsx;}
   else if(mode==='csv')encode=exportFinanceDocumentCsv;
   else if(chosen.document.branding?.logo)logo=await prepareDocumentLogo(chosen.document.branding.logo);
   if(!usable())return;
   verifying=true;const actual=await readFinanceObservation(store,businessId,businessName);
   if(!usable())return;
   if(!financeDocumentCurrent(chosen.document,documentFromObservation(actual))){
    clearPreview();showSnapshot(actual);setNotice('Данные изменились. Откройте актуальный предпросмотр отчёта.');return;
   }
   verifying=false;
   if(mode==='print'){printFinanceDocument(chosen.document,logo);if(valid())setNotice('Печать запрошена. Если диалог не открылся, скачайте PDF.');}
   else{
    if(!encode)throw new Error('Формат отчёта недоступен.');
    const bytes=encode(chosen.document);downloadDocument(bytes,mode==='pdf'?'application/pdf':mode==='csv'?'text/csv;charset=utf-8':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',mode==='csv'?'business-helper-finance-report.csv':'business-helper-order-finance.'+mode);
    if(valid())setNotice(mode.toUpperCase()+' сформирован. Проверьте загрузки браузера.');
   }
  }catch(e){if(valid()){
   if(verifying){clearPreview();showSnapshot(null);setError(e instanceof Error?e.message:'Не удалось подтвердить актуальность отчёта.');}
   else setNotice(e instanceof Error?e.message:'Не удалось подготовить документ.');
  }}
  finally{if(valid()){reading.current=false;setDelivering(false);}}
 }
 useLayoutEffect(()=>{cashRef.current=false;setCashOpen(false);},[store,businessId,demo]);
 useLayoutEffect(()=>{
  active.current=true;reading.current=false;setDelivering(false);showSnapshot(null);clearPreview();setError('');setNotice('');
  if(demo||parentBusy){setLoading(!demo);return()=>{active.current=false;sequence.current++;};}
  const orders='BroadcastChannel'in window?new BroadcastChannel(ORDER_CHANNEL):null,workspace='BroadcastChannel'in window?new BroadcastChannel('business-helper-local'):null;
  if(orders)orders.onmessage=e=>{if(e.data?.businessId===businessId)void refresh();};if(workspace)workspace.onmessage=()=>void refresh();
  const focus=()=>void refresh();window.addEventListener('focus',focus);void refresh();
  return()=>{active.current=false;sequence.current++;selection.current=null;snapshotRef.current=null;orders?.close();workspace?.close();window.removeEventListener('focus',focus);};
 },[store,businessId,businessName,demo,parentBusy]);
 if(demo)return <><div className="heading"><div><h1>Финансы</h1><p className="muted">Демонстрационный режим</p></div></div><section className="card">Реальный отчёт по сохранённым заказам доступен только в локальном бизнесе. Демо не читает и не выгружает его данные.</section></>;
 if(cashOpen&&cashRef.current)return <CashJournalPanel store={store} businessId={businessId} parentBusy={parentBusy} isParentBusy={isParentBusy} onInteractionState={props.onInteractionState} onBack={closeCash}/>;
 const shown=!parentBusy&&!loading&&snapshot?.store===store&&snapshotRef.current===snapshot&&snapshot.observation.report.businessId===businessId&&snapshot.observation.businessName===businessName?snapshot:null;
 const report=shown?.observation.report??null,document=preview?.snapshot===shown&&selection.current===preview?preview.document:null,disabled=parentBusy||loading||delivering;
 return <><div className="heading"><div><h1>Финансы</h1><p className="muted">По сохранённым заказам · за всё время</p></div><div className="actions"><button className="btn secondary" disabled={disabled} onClick={()=>void refresh()}>Обновить</button><button className="btn" disabled={disabled||!report} onClick={()=>{if(shown&&snapshotRef.current===shown)void refresh(true);}}>Скачать CSV</button><button className="btn secondary" disabled={disabled||!shown} onClick={()=>{if(shown)openPreview(shown);}}>Предпросмотр отчёта</button><button className="btn secondary" disabled={disabled} onClick={openCash}>Движения вне заказов</button></div></div>
 <section className="card"><p>Управленческий отчёт только по подтверждённым заказам и записанным оплатам. Даты оплат и возвратов по заказам не сохраняются, поэтому разбивки по месяцам нет. Это не остаток счёта, налоговый отчёт или чистая прибыль бизнеса.</p><p className="muted">Не включает самостоятельные расходы, списания склада и физические возвраты товара. CSV содержит строки подтверждённых заказов без контактов и заметок; пустая сумма означает неизвестное значение.</p></section>{(loading||parentBusy)&&<p role="status">Читаем актуальные данные отчёта…</p>}{error&&<div className="notice error" role="alert">Данные отчёта не подтверждены. {error}</div>}{notice&&<p role="status">{notice}</p>}
 {document&&preview&&<section className="card"><h2>{document.title}</h2>{document.branding?.accent&&<div aria-hidden="true" style={{height:4,background:document.branding.accent,marginBottom:8}}/>}{document.branding?.logo&&<img alt="Логотип документа" src={logoUrl(document.branding.logo)} style={{maxWidth:160,maxHeight:100,objectFit:'contain'}}/>}<pre className="order-document-text" tabIndex={0} aria-label="Текст финансового отчёта">{document.text}</pre><div className="actions">
  <button type="button" className="btn" disabled={disabled} onClick={()=>void deliver('pdf',preview)}>Скачать PDF</button>
  <button type="button" className="btn secondary" disabled={disabled} onClick={()=>void deliver('xlsx',preview)}>Скачать XLSX</button>
  <button type="button" className="btn secondary" disabled={disabled} onClick={()=>void deliver('csv',preview)}>CSV отчёта</button><button type="button" className="btn secondary" disabled={disabled} onClick={()=>void deliver('print',preview)}>Печать</button>
  <button type="button" className="btn secondary" disabled={delivering} onClick={()=>closePreview(preview)}>Закрыть</button></div><PlanningSaveControl store={store} selection={preview} scope={businessId} input={{kind:'finance',document}} disabled={disabled} begin={()=>beginSave(preview)}/></section>}
 {report&&<><p className="muted">Подтверждённых заказов: {report.rows.length}. Черновиков исключено: {report.draftCount}.</p>
 <section className="card"><h2>Записанные оплаты</h2><div className="order-metrics">{metric('Получено',report.received)}{metric('Возвращено деньгами',report.refunded)}{metric('Получено за вычетом возвратов',report.netReceived)}</div></section>
 <section className="card"><h2>Денежные обязательства</h2><div className="order-metrics">{knownMetric('Осталось получить',report.remainingDue,report.rows.length)}{knownMetric('Нужно вернуть',report.refundDue,report.rows.length)}</div></section>
 <section className="card"><h2>Выполненные позиции</h2><p className="muted">По согласованным ценам и сохранённой расчётной себестоимости в самих заказах, независимо от оплаты. Маржа рассчитана только там, где известны обе суммы.</p><div className="order-metrics">{knownMetric('Стоимость выполненного',report.revenue,report.rows.length)}{knownMetric('Расчётная себестоимость',report.cost,report.rows.length)}{knownMetric('Расчётная маржа',report.margin,report.rows.length)}</div></section>
 <section className="card"><h2>По заказам</h2>{report.rows.length===0?<p>Нет подтверждённых заказов.</p>:report.rows.map(row=><details key={row.id} className="order-line-view"><summary>{row.title} · {STATUS_LABEL[row.status]}</summary><div className="order-metrics">{metric('Стоимость заказа',row.summary.total)}{metric('Получено',row.summary.received)}{metric('Возвращено деньгами',row.summary.refunded)}{metric('Получено за вычетом возвратов',row.summary.netReceived)}{metric('Осталось получить',row.summary.remainingDue)}{metric('Нужно вернуть',row.summary.refundDue)}{metric('Стоимость выполненного',row.summary.recognizedRevenue)}{metric('Расчётная себестоимость',row.summary.recognizedCost)}{metric('Расчётная маржа',row.summary.recognizedProfit)}</div></details>)}</section></>}
 </>;
}
