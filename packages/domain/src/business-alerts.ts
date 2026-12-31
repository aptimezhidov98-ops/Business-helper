import {orderSummary,type Order,type OrderPriority} from './orders.ts';
import {stockCivilDay} from './stock-lots.ts';
import {sumIntegers} from './money.ts';
import {alertId,emptyAlertPreferences,scopedAlertPreferences,normalizeAlertPreferences,type AlertPreferences,type AlertReadMarker,type AlertKind} from './alert-preferences.ts';
export {normalizeAlertPreferences,setAlertMuted,type AlertKind,type AlertReadMarker,type AlertPreferences} from './alert-preferences.ts';
import type {StockScope,StockSummaryV4,StockUnit} from './stock.ts';
export type AlertDeadline='overdue'|'today'|'soon';
export type AlertExpiry={readonly expiredMilli:number;readonly unknownMilli:number;readonly soonMilli:number;readonly nearestExpiry:string|null};
export type AlertStockRow={readonly scope:StockScope;readonly name:string;readonly catalogRevision:number;readonly minimumMilli:number;readonly summary:StockSummaryV4|null};
export type AlertSnapshot={readonly businessId:string;readonly asOfDay:string;readonly orders:readonly Order[];readonly stock:readonly AlertStockRow[]};
export type BusinessAlert={readonly key:string;readonly evidence:string;readonly businessId:string;readonly kind:AlertKind;readonly sourceId:string;readonly sourceRevision:number;readonly label:string;readonly unread:boolean;readonly muted:boolean;readonly priority?:OrderPriority;readonly deadline?:AlertDeadline;readonly dueDate?:string;readonly amount?:number;readonly unit?:StockUnit;readonly archived?:boolean;readonly expiry?:AlertExpiry};
const compare=(a:string,b:string)=>a<b?-1:a>b?1:0;
const daysBetween=(a:string,b:string)=>(Date.parse(b+'T00:00:00Z')-Date.parse(a+'T00:00:00Z'))/86400000;
export const orderPriority=(o:Pick<Order,'priority'>):OrderPriority=>o.priority??'normal';
export function projectBusinessAlerts(snapshot:AlertSnapshot,preferences?:AlertPreferences):BusinessAlert[]{
 const {businessId,asOfDay,orders,stock}=snapshot;stockCivilDay(asOfDay);if(!alertId(businessId)||new Set(orders.map(o=>o.id)).size!==orders.length||new Set(stock.map(s=>s.scope.catalogId)).size!==stock.length||orders.some(o=>o.businessId!==businessId)||stock.some(s=>s.scope.businessId!==businessId||s.summary?.expiry&&s.summary.expiry.day!==asOfDay))throw Error('Источники уведомлений не согласованы.');
 const settings=preferences===undefined?emptyAlertPreferences():scopedAlertPreferences(preferences,businessId),read=new Map(settings.read.map(r=>[r.key,r.evidence])),muted=new Set(settings.muted),out:BusinessAlert[]=[];
 const add=(a:Omit<BusinessAlert,'businessId'|'key'|'evidence'|'unread'|'muted'>,facts:readonly unknown[])=>{const key=JSON.stringify([businessId,a.kind,a.sourceId]),evidence=JSON.stringify([a.sourceRevision,...facts]);out.push({...a,businessId,key,evidence,unread:read.get(key)!==evidence,muted:muted.has(a.kind)});};
 for(const o of orders){if(!o.confirmed)continue;const base={sourceId:o.id,sourceRevision:o.revision,label:o.title,priority:orderPriority(o)};if(!o.archived&&['confirmed','in_progress'].includes(o.status)&&o.dueDate){const left=daysBetween(asOfDay,o.dueDate),deadline=left<0?'overdue':left===0?'today':left<=3?'soon':null;if(deadline)add({...base,kind:'deadline',deadline,dueDate:o.dueDate},[o.dueDate,deadline,base.priority]);}
  const amount=orderSummary(o).remainingDue;if(amount!==null&&amount>0)add({...base,kind:'debt',amount,archived:!!o.archived},[amount,!!o.archived]);}
 for(const row of stock){const s=row.summary;if(!s)continue;const base={sourceId:row.scope.catalogId,sourceRevision:s.revision,label:row.name,unit:row.scope.unit};if(s.shortMilli>0)add({...base,kind:'shortage',amount:s.shortMilli},[row.catalogRevision,s.shortMilli,s.reservedMilli,s.availableMilli]);if(row.minimumMilli>s.availableMilli)add({...base,kind:'minimum',amount:row.minimumMilli-s.availableMilli},[row.catalogRevision,row.minimumMilli,s.availableMilli]);if(s.expiry){const soon=s.expiry.lots.filter(l=>l.expiresOn!==null&&l.expiresOn>=asOfDay&&daysBetween(asOfDay,l.expiresOn)<=7),nearestExpiry=soon.reduce<string|null>((date,l)=>date===null||l.expiresOn!<date?l.expiresOn:date,null),expiry={expiredMilli:s.expiry.expiredMilli,unknownMilli:s.expiry.unknownMilli,soonMilli:sumIntegers(soon.map(l=>l.quantityMilli)),nearestExpiry};if(expiry.expiredMilli||expiry.unknownMilli||expiry.soonMilli)add({...base,kind:'expiry',expiry},[row.catalogRevision,expiry.expiredMilli,expiry.unknownMilli,expiry.soonMilli,expiry.nearestExpiry]);}}
 const severity=(a:BusinessAlert)=>a.deadline==='overdue'?0:a.deadline==='today'?1:a.deadline==='soon'?2:3;const priority=(a:BusinessAlert)=>a.priority==='high'?0:a.priority==='low'?2:1;
 return out.sort((a,b)=>severity(a)-severity(b)||priority(a)-priority(b)||compare(a.key,b.key));
}
/** Caller must supply the current scoped projection, not a stale UI alert. */
export function markAlertRead(preferences:AlertPreferences|undefined,selected:Pick<BusinessAlert,'key'|'evidence'>,current:readonly BusinessAlert[]):AlertPreferences{
 const p=preferences===undefined?emptyAlertPreferences():normalizeAlertPreferences(preferences);if(!current.some(a=>a.key===selected.key&&a.evidence===selected.evidence))throw Error('Уведомление изменилось. Обновите список.');const active=new Map(current.map(a=>[a.key,a.evidence])),read=p.read.filter(r=>r.key!==selected.key&&active.get(r.key)===r.evidence);read.push({key:selected.key,evidence:selected.evidence});read.sort((a,b)=>compare(a.key,b.key));return normalizeAlertPreferences({read,muted:p.muted});
}
