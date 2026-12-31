import {test} from 'node:test';
import assert from 'node:assert/strict';
import {IDBFactory} from 'fake-indexeddb';
import {createOrder,applyOrderCommand,type Order,type OrderAction} from '../packages/domain/src/orders.ts';
import {createWorkspace} from '../packages/domain/src/workspace.ts';
import {openLocalStore} from '../apps/web/src/local-store.ts';
import {orderDashboard,localOrderDate} from '../apps/web/src/order-view.ts';
import {calendarReport,monthCells,weekCells,shiftCalendarDay,shiftCalendarMonth,readCalendarReport} from '../apps/web/src/calendar-view.ts';
const order=(id:string,dueDate:string|null,unitPrice:number|null=10000,businessId='biz')=>createOrder({businessId,id,title:id,dueDate,lines:[{id:'one',label:'QA',unit:'piece',quantityMilli:2000,unitPrice,unitCost:null}]});
const act=(o:Order,action:OrderAction)=>applyOrderCommand(o,{businessId:o.businessId,orderId:o.id,opId:`${o.id}-${o.revision}`,expectedRevision:o.revision,action});
const confirm=(o:Order)=>act(o,{type:'confirm'});
const fulfill=(o:Order,qty=2000)=>act(o,{type:'fulfill_line',lineId:'one',quantityMilli:qty});
test('month and week date-only arithmetic handles leap, year rollover, Monday, bounds and invalid dates',()=>{
 const leap=monthCells('2024-02-29');assert.equal(leap.filter(Boolean).length,29);assert.deepEqual(leap.slice(0,4),[null,null,null,'2024-02-01']);assert.equal(leap.length%7,0);assert.equal(monthCells('2027-02-01').filter(Boolean).length,28);
 assert.equal(shiftCalendarMonth('2024-01-31',1),'2024-02-29');assert.equal(shiftCalendarMonth('2027-01-31',1),'2027-02-28');assert.equal(shiftCalendarMonth('2027-01-31',-1),'2026-12-31');assert.equal(shiftCalendarDay('2026-12-31',1),'2027-01-01');assert.equal(shiftCalendarDay('2024-03-01',-1),'2024-02-29');assert.equal(shiftCalendarDay('9999-12-31',1),null);assert.equal(shiftCalendarMonth('0000-01-01',-1),null);
 assert.deepEqual(weekCells('2027-01-01'),['2026-12-28','2026-12-29','2026-12-30','2026-12-31','2027-01-01','2027-01-02','2027-01-03']);assert.throws(()=>monthCells('2027-02-29'),/дат/i);
});
test('local day is browser local, not UTC; saved deadlines are timezone-free calendar dates',()=>{
 const original=process.env.TZ,instant=new Date('2027-01-01T03:30:00Z');try{
  process.env.TZ='America/Los_Angeles';const west=localOrderDate(instant);assert.equal(west,'2026-12-31');
  process.env.TZ='Pacific/Kiritimati';const east=localOrderDate(instant);assert.equal(east,'2027-01-01');
  const one=confirm(order('one','2026-12-31'));assert.equal(calendarReport('biz',[one],west).dueToday.length,1);const shifted=calendarReport('biz',[one],east);assert.equal(shifted.overdue.length,1);assert.equal(shifted.rows[0].dueDate,'2026-12-31');
 }finally{if(original===undefined)delete process.env.TZ;else process.env.TZ=original;}
});
test('deadline lists agree with dashboard, show historical/draft dates without classifying closed/draft as overdue',()=>{
 const rows=[confirm(order('past','2026-12-31')),fulfill(confirm(order('today','2027-01-01')),1000),confirm(order('future','2027-01-03',null)),confirm(order('undated',null)),order('draft','2026-12-30'),fulfill(confirm(order('done','2026-12-29'))),act(fulfill(confirm(order('partial','2026-12-28')),1000),{type:'cancel_all'}),act(confirm(order('cancel','2026-12-27')),{type:'cancel_all'}),order('draft-nodate',null)];
 const r=calendarReport('biz',rows,'2027-01-01'),dashboard=orderDashboard(rows,'2027-01-01');assert.deepEqual(r.overdue.map(o=>o.id),['past']);assert.deepEqual(r.dueToday.map(o=>o.id),['today']);assert.deepEqual(r.upcoming.map(o=>o.id),['future']);assert.equal(r.dueToday.length,dashboard.todayCount);assert.equal(r.overdue.length,dashboard.overdueCount);assert.equal(r.next?.id,dashboard.next?.id);assert.deepEqual(r.undated.map(o=>o.id),['draft-nodate','undated']);assert.equal(r.rows.find(x=>x.id==='partial')?.status,'partially_completed');assert.equal(r.rows.find(x=>x.id==='cancel')?.status,'cancelled');assert.equal(r.rows.find(x=>x.id==='done')?.status,'completed');assert.equal(r.rows.find(x=>x.id==='draft')?.status,'draft');
 assert.throws(()=>calendarReport('biz',[rows[0],rows[0]],'2027-01-01'),/повтор/i);assert.throws(()=>calendarReport('biz',[order('other',null,0,'foreign')],'2027-01-01'),/бизнес/i);assert.throws(()=>calendarReport('biz',[{...rows[0],dueDate:'2027-02-30'}],'2027-01-01'),/дат/i);assert.throws(()=>calendarReport('biz',[{...rows[0],status:'unknown' as Order['status']}],'2027-01-01'),/статус/i);
 // Calendar should not depend on unrelated aggregate price overflow.
 const huge=fulfill(confirm(order('huge','2027-01-01',Math.floor(Number.MAX_SAFE_INTEGER/2)))),huge2=fulfill(confirm(order('huge2','2027-01-01',Math.floor(Number.MAX_SAFE_INTEGER/2))));assert.throws(()=>orderDashboard([huge,huge2],'2027-01-01'),/предел/i);assert.equal(calendarReport('biz',[huge,huge2],'2027-01-01').rows.length,2);
});
test('validated local calendar read sees revised dueDate, verifies even empty business and does not write',async()=>{
 const f=new IDBFactory(),s=await openLocalStore(f,'calendar-view'),peer=await openLocalStore(f,'calendar-view');try{
  await s.updateState(w=>createWorkspace(w,'biz','QA','universal'));assert.equal((await readCalendarReport(s,'biz','2027-01-01')).rows.length,0);await assert.rejects(readCalendarReport(s,'other'),/бизнес/i);
  let o=await s.createLocalOrder({businessId:'biz',id:'one',title:'QA',dueDate:'2027-01-01',lines:[{id:'one',label:'QA',unit:'piece',quantityMilli:1000,unitPrice:null,unitCost:null}]},'draft');o=await s.applyLocalOrder({businessId:'biz',orderId:o.id,expectedRevision:o.revision,opId:'confirm',action:{type:'confirm'}});assert.equal((await readCalendarReport(s,'biz','2027-01-01')).dueToday.length,1);
  await peer.applyLocalOrder({businessId:'biz',orderId:o.id,expectedRevision:o.revision,opId:'reschedule',action:{type:'set_details',title:o.title,dueDate:'2027-01-02',notes:o.notes,clientId:null}});const before=await s.exportBackup(3);assert.equal((await readCalendarReport(s,'biz','2027-01-01')).upcoming[0].dueDate,'2027-01-02');assert.deepEqual(await s.exportBackup(3),before);
  await peer.restoreBackup(before,await peer.previewBackup(before));await assert.rejects(readCalendarReport(s,'biz','2027-01-01'),/восстановлен|откройте/i);
 }finally{s.close();peer.close();}
});
