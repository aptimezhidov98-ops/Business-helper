import {useEffect,useRef,useState} from 'react';
import {formatMoney} from '../../../packages/domain/src/money.ts';
import type {LocalStore} from './local-store.ts';
import {ORDER_CHANNEL,STATUS_LABEL} from './order-view.ts';
import {readFinanceReport,exportFinanceCsv,type FinanceReport,type KnownAmount} from './finance-view.ts';

type Props={store:LocalStore|null;businessId:string;demo:boolean;parentBusy:boolean;isParentBusy:()=>boolean};
function metric(label:string,value:number|null){return <div><span>{label}</span><strong>{value===null?'Неизвестно':formatMoney(value)}</strong></div>;}
function knownMetric(label:string,a:KnownAmount,count:number){return <div><span>{label}</span><strong>{a.value===null?'Неизвестно':formatMoney(a.value)}</strong>{a.unknownOrders>0&&<p className="muted">{a.unknownOrders<count?`Известный итог по ${count-a.unknownOrders} из ${count} заказов: ${formatMoney(a.known)}.`:'Нет заказов с известным значением.'} Неизвестно: {a.unknownOrders}.</p>}</div>;}
function downloadCsv(report:FinanceReport){const url=URL.createObjectURL(new Blob([exportFinanceCsv(report)],{type:'text/csv;charset=utf-8'}));try{const anchor=document.createElement('a');anchor.href=url;anchor.download='business-helper-order-finance.csv';anchor.click();}finally{setTimeout(()=>URL.revokeObjectURL(url),1000);}}
export function FinancePanel({store,businessId,demo,parentBusy,isParentBusy}:Props){
 const [snapshot,setSnapshot]=useState<{store:LocalStore;report:FinanceReport}|null>(null),[loading,setLoading]=useState(!demo),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const context=useRef({store,businessId,demo});context.current={store,businessId,demo};const sequence=useRef(0),active=useRef(false),reading=useRef(false);
 function current(){return active.current&&context.current.store===store&&context.current.businessId===businessId&&!context.current.demo&&!demo;}
 async function refresh(download=false){
  if(!current()||isParentBusy()||download&&reading.current)return;
  const request=++sequence.current;reading.current=true;setLoading(true);setSnapshot(null);setError('');setNotice('');
  const valid=()=>current()&&request===sequence.current;
  try{
   if(!store)throw new Error('Локальные данные недоступны.');const report=await readFinanceReport(store,businessId);
   if(!valid()||isParentBusy())return;
   if(download){downloadCsv(report);setNotice('CSV сформирован. Проверьте загрузки браузера.');}
   setSnapshot({store,report});
  }catch(e){if(valid())setError(e instanceof Error?e.message:'Не удалось получить данные отчёта.');}
  finally{if(valid()){reading.current=false;setLoading(false);}}
 }
 useEffect(()=>{
  active.current=true;reading.current=false;setSnapshot(null);setError('');setNotice('');
  if(demo||parentBusy){setLoading(!demo);return()=>{active.current=false;sequence.current++;};}
  const orders='BroadcastChannel'in window?new BroadcastChannel(ORDER_CHANNEL):null,workspace='BroadcastChannel'in window?new BroadcastChannel('business-helper-local'):null;
  if(orders)orders.onmessage=e=>{if(e.data?.businessId===businessId)void refresh();};if(workspace)workspace.onmessage=()=>void refresh();
  const focus=()=>void refresh();window.addEventListener('focus',focus);void refresh();
  return()=>{active.current=false;sequence.current++;orders?.close();workspace?.close();window.removeEventListener('focus',focus);};
 },[store,businessId,demo,parentBusy]);
 if(demo)return <><div className="heading"><div><h1>Финансы</h1><p className="muted">Демонстрационный режим</p></div></div><section className="card">Реальный отчёт по сохранённым заказам доступен только в локальном бизнесе. Демо не читает и не выгружает его данные.</section></>;
 const report=!parentBusy&&!loading&&snapshot?.store===store&&snapshot.report.businessId===businessId?snapshot.report:null;
 return <><div className="heading"><div><h1>Финансы</h1><p className="muted">По сохранённым заказам · за всё время</p></div><div className="actions"><button className="btn secondary" disabled={parentBusy||loading} onClick={()=>void refresh()}>Обновить</button><button className="btn" disabled={parentBusy||loading||!report} onClick={()=>void refresh(true)}>Скачать CSV</button></div></div>
 <section className="card"><p>Управленческий отчёт только по подтверждённым заказам и записанным оплатам. Даты денежных операций не сохраняются, поэтому разбивки по месяцам нет. Это не остаток счёта, налоговый отчёт или чистая прибыль бизнеса.</p><p className="muted">Не включает самостоятельные расходы, списания склада и физические возвраты товара. CSV содержит строки подтверждённых заказов без контактов и заметок; пустая сумма означает неизвестное значение.</p></section>{(loading||parentBusy)&&<p role="status">Читаем актуальные данные отчёта…</p>}{error&&<div className="notice error" role="alert">Данные отчёта не подтверждены. {error}</div>}{notice&&<p role="status">{notice}</p>}
 {report&&<><p className="muted">Подтверждённых заказов: {report.rows.length}. Черновиков исключено: {report.draftCount}.</p>
 <section className="card"><h2>Записанные оплаты</h2><div className="order-metrics">{metric('Получено',report.received)}{metric('Возвращено деньгами',report.refunded)}{metric('Получено за вычетом возвратов',report.netReceived)}</div></section>
 <section className="card"><h2>Денежные обязательства</h2><div className="order-metrics">{knownMetric('Осталось получить',report.remainingDue,report.rows.length)}{knownMetric('Нужно вернуть',report.refundDue,report.rows.length)}</div></section>
 <section className="card"><h2>Выполненные позиции</h2><p className="muted">По согласованным ценам и сохранённой расчётной себестоимости в самих заказах, независимо от оплаты. Маржа рассчитана только там, где известны обе суммы.</p><div className="order-metrics">{knownMetric('Стоимость выполненного',report.revenue,report.rows.length)}{knownMetric('Расчётная себестоимость',report.cost,report.rows.length)}{knownMetric('Расчётная маржа',report.margin,report.rows.length)}</div></section>
 <section className="card"><h2>По заказам</h2>{report.rows.length===0?<p>Нет подтверждённых заказов.</p>:report.rows.map(row=><details key={row.id} className="order-line-view"><summary>{row.title} · {STATUS_LABEL[row.status]}</summary><div className="order-metrics">{metric('Стоимость заказа',row.summary.total)}{metric('Получено',row.summary.received)}{metric('Возвращено деньгами',row.summary.refunded)}{metric('Получено за вычетом возвратов',row.summary.netReceived)}{metric('Осталось получить',row.summary.remainingDue)}{metric('Нужно вернуть',row.summary.refundDue)}{metric('Стоимость выполненного',row.summary.recognizedRevenue)}{metric('Расчётная себестоимость',row.summary.recognizedCost)}{metric('Расчётная маржа',row.summary.recognizedProfit)}</div></details>)}</section></>}
 </>;
}
