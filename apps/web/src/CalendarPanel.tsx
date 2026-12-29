import {useEffect,useRef,useState} from 'react';
import type {LocalStore} from './local-store.ts';
import {ORDER_CHANNEL,STATUS_LABEL,isOpenOrder,localOrderDate} from './order-view.ts';
import {dayCaption,monthCaption,monthCells,weekCells,shiftCalendarDay,shiftCalendarMonth,readCalendarReport,type CalendarReport,type CalendarRow} from './calendar-view.ts';

type Props={store:LocalStore|null;businessId:string;demo:boolean;parentBusy:boolean;isParentBusy:()=>boolean;onOpenOrders?:()=>void};
type View='month'|'week'|'list';
const weekdays=['Пн','Вт','Ср','Чт','Пт','Сб','Вс'];
function deadlineRows(rows:readonly CalendarRow[],today:string,empty:string){return rows.length?<div>{rows.map(row=><div key={row.id} className="order-line-view"><strong>{row.title}</strong><p className="muted">{row.dueDate?dayCaption(row.dueDate):'Срок не установлен'} · {STATUS_LABEL[row.status]}{isOpenOrder(row)&&row.dueDate!==null&&row.dueDate<today?' · Просрочен':''}</p></div>)}</div>:<p className="muted">{empty}</p>;}
export function CalendarPanel({store,businessId,demo,parentBusy,isParentBusy,onOpenOrders}:Props){
 const [snapshot,setSnapshot]=useState<{store:LocalStore;report:CalendarReport}|null>(null),[loading,setLoading]=useState(!demo),[error,setError]=useState('');
 const [selected,setSelected]=useState(localOrderDate()),[view,setView]=useState<View>('month');
 const context=useRef({store,businessId,demo});context.current={store,businessId,demo};const sequence=useRef(0),active=useRef(false);
 function current(){return active.current&&context.current.store===store&&context.current.businessId===businessId&&!context.current.demo&&!demo;}
 async function refresh(){
  if(!current()||isParentBusy())return;const request=++sequence.current;setLoading(true);setSnapshot(null);setError('');const valid=()=>current()&&request===sequence.current;
  try{if(!store)throw new Error('Локальные данные недоступны.');const report=await readCalendarReport(store,businessId);if(valid()&&!isParentBusy())setSnapshot({store,report});}
  catch(e){if(valid())setError(e instanceof Error?e.message:'Не удалось получить сроки заказов.');}finally{if(valid())setLoading(false);}
 }
 useEffect(()=>{
  active.current=true;setSnapshot(null);setError('');if(demo||parentBusy){setLoading(!demo);return()=>{active.current=false;sequence.current++;};}
  const orders='BroadcastChannel'in window?new BroadcastChannel(ORDER_CHANNEL):null,workspace='BroadcastChannel'in window?new BroadcastChannel('business-helper-local'):null;
  if(orders)orders.onmessage=e=>{if(e.data?.businessId===businessId)void refresh();};if(workspace)workspace.onmessage=()=>void refresh();
  const focus=()=>void refresh();window.addEventListener('focus',focus);void refresh();return()=>{active.current=false;sequence.current++;orders?.close();workspace?.close();window.removeEventListener('focus',focus);};
 },[store,businessId,demo,parentBusy]);
 if(demo)return <><div className="heading"><div><h1>Календарь</h1><p className="muted">Демонстрационный режим</p></div></div><section className="card">Календарь фактических сроков доступен в локальном бизнесе. Демо не читает реальные заказы.</section></>;
 const report=!parentBusy&&!loading&&snapshot?.store===store&&snapshot.report.businessId===businessId?snapshot.report:null;
 function choose(day:string){if(isParentBusy())return;setSelected(day);if(report&&report.today!==localOrderDate())void refresh();}
 function mode(next:View){if(isParentBusy())return;setView(next);if(report&&report.today!==localOrderDate())void refresh();}
 const previous=view==='week'?shiftCalendarDay(selected,-7):shiftCalendarMonth(selected,-1),next=view==='week'?shiftCalendarDay(selected,7):shiftCalendarMonth(selected,1);
 const cells=view==='week'?weekCells(selected):monthCells(selected),visibleDays=cells.filter((day):day is string=>day!==null);
 const period=view==='week'?dayCaption(visibleDays[0])+' — '+dayCaption(visibleDays.at(-1)!):monthCaption(selected);
 // One grouping for all visible dates; no store request per cell or mode change.
 const byDate=new Map<string,CalendarRow[]>();if(report)for(const row of report.rows){if(row.dueDate){const group=byDate.get(row.dueDate)??[];group.push(row);byDate.set(row.dueDate,group);}}
 return <><div className="heading"><div><h1>Календарь</h1><p className="muted">Сроки выполнения сохранённых заказов</p></div><div className="actions"><button className="btn secondary" disabled={parentBusy||loading} onClick={()=>void refresh()}>Обновить</button>{onOpenOrders&&<button className="btn secondary" disabled={parentBusy} onClick={()=>{if(!isParentBusy()&&current())onOpenOrders();}}>К заказам</button>}</div></div>
 <section className="card"><p>Показаны даты сроков, а не время встреч. Черновики и закрытые заказы видны на своих датах, но не входят в активные сроки. {onOpenOrders?'Чтобы изменить срок, откройте заказ в разделе «Заказы».':'Чтобы изменить срок, включите раздел «Заказы» в настройках.'}</p></section>{(loading||parentBusy)&&<p role="status">Читаем актуальные сроки…</p>}{error&&<div className="notice error" role="alert">Данные календаря не подтверждены. {error}</div>}
 {report&&<><section className="card"><p className="muted">Локальная дата при обновлении: {dayCaption(report.today)}</p><div className="order-metrics"><div><strong>Активных сроков сегодня: {report.dueToday.length}</strong></div><div><strong>Просрочено: {report.overdue.length}</strong></div></div><p>{report.next?<>Самый ранний активный срок: <strong>{report.next.title}</strong> · {dayCaption(report.next.dueDate!)}</>:'Нет активных заказов с датой срока.'}</p></section>
 <section className="card"><div className="actions" aria-label="Вид календаря">{([['month','Месяц'],['week','Неделя'],['list','Список']] as const).map(([id,label])=><button type="button" className={'btn '+(view===id?'':'secondary')} aria-pressed={view===id} key={id} onClick={()=>mode(id)}>{label}</button>)}</div><h2>{period}</h2><div className="actions"><button className="btn secondary" disabled={previous===null} onClick={()=>{if(previous)choose(previous);}}>{view==='week'?'Предыдущая неделя':'Предыдущий месяц'}</button><button className="btn secondary" onClick={()=>choose(localOrderDate())}>Сегодня</button><button className="btn secondary" disabled={next===null} onClick={()=>{if(next)choose(next);}}>{view==='week'?'Следующая неделя':'Следующий месяц'}</button></div>
 {view==='list'?<><h2>Заказы месяца</h2>{deadlineRows(visibleDays.flatMap(day=>byDate.get(day)??[]),report.today,'Нет заказов с датой срока в этом месяце.')}</>:<><div className="calendar-grid" aria-label="Дни календаря">{weekdays.map(label=><span className="muted" key={label}>{label}</span>)}{cells.map((day,i)=>day?<button type="button" key={day} aria-label={`${day}, заказов: ${byDate.get(day)?.length??0}`} aria-current={day===report.today?'date':undefined} aria-pressed={day===selected} onClick={()=>choose(day)}><strong>{Number(day.slice(8,10))}</strong><small>{byDate.get(day)?.length||'·'}</small></button>:<span key={'empty-'+i}/>)}</div><p className="muted">Число под датой — количество заказов, включая черновики и закрытые. Точка — заказов нет.</p><h2>Заказы на {dayCaption(selected)}</h2>{deadlineRows(byDate.get(selected)??[],report.today,'Нет заказов с этим сроком.')}</>}
 </section><section className="card"><h2>Активные сроки и заказы без даты</h2><details open={report.overdue.length>0}><summary>Просроченные: {report.overdue.length}</summary>{deadlineRows(report.overdue,report.today,'Нет просроченных активных заказов.')}</details><details><summary>Сегодня: {report.dueToday.length}</summary>{deadlineRows(report.dueToday,report.today,'Нет активных сроков сегодня.')}</details><details><summary>Предстоящие: {report.upcoming.length}</summary>{deadlineRows(report.upcoming,report.today,'Нет активных заказов с будущим сроком.')}</details><details><summary>Без даты: {report.undated.length}</summary>{deadlineRows(report.undated,report.today,'Нет заказов без даты.')}</details></section></>}
 </>;
}
