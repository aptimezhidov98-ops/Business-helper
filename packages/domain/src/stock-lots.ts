import {nonNegativeInteger,positiveInteger,sumIntegers} from './money.ts';
import type {StockUnit} from './stock.ts';
export type StockLot={readonly id:string;readonly expiresOn:string|null;readonly quantityMilli:number};
export type StockLotEvidence={readonly day:string;readonly kind:'count'|'add'|'take'|'none';readonly lots:readonly StockLot[]};
export type StockExpiryEnable={readonly type:'expiry_enable';readonly day:string;readonly lots:readonly StockLot[]};
export type StockExpirySummary={readonly day:string;readonly eligibleMilli:number;readonly expiredMilli:number;readonly unknownMilli:number;readonly lots:readonly StockLot[]};
export type LotProjection={day:string;lots:Map<string,StockLot>;physicalMilli:number;eligibleMilli:number;expiredMilli:number;unknownMilli:number};
const invalid=()=>new Error('Некорректные данные партии или срока годности.');
const exact=(v:unknown,keys:readonly string[]):v is Record<string,unknown>=>typeof v==='object'&&v!==null&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const compare=(a:string,b:string)=>a<b?-1:a>b?1:0;
export function stockCivilDay(value:unknown):string{
 if(typeof value!=='string'||!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value))throw invalid();const [year,month,day]=value.split('-').map(Number),leap=year%4===0&&(year%100!==0||year%400===0),days=[31,leap?29:28,31,30,31,30,31,31,30,31,30,31];if(year<1||month<1||month>12||day<1||day>days[month-1])throw invalid();return value;
}
function lotQty(value:unknown,unit:StockUnit,zero=false):number{const qty=(zero?nonNegativeInteger:positiveInteger)(value as number,'Количество партии');if(unit==='piece'&&qty%1000!==0)throw invalid();return qty;}
export function normalizeStockLots(value:unknown,unit:StockUnit,zero=false):StockLot[]{
 if(!Array.isArray(value)||value.length>20000||Object.keys(value).length!==value.length)throw invalid();const seen=new Set<string>(),lots:StockLot[]=[];for(const raw of value){if(!exact(raw,['id','expiresOn','quantityMilli'])||typeof raw.id!=='string'||!/^[a-zA-Z0-9_-]{1,128}$/.test(raw.id)||seen.has(raw.id))throw invalid();seen.add(raw.id);lots.push({id:raw.id,expiresOn:raw.expiresOn===null?null:stockCivilDay(raw.expiresOn),quantityMilli:lotQty(raw.quantityMilli,unit,zero)});}return lots.sort((a,b)=>compare(a.id,b.id));
}
export function normalizeExpiryEnable(value:unknown,unit:StockUnit):StockExpiryEnable{
 if(!exact(value,['type','day','lots'])||value.type!=='expiry_enable')throw invalid();return {type:'expiry_enable',day:stockCivilDay(value.day),lots:normalizeStockLots(value.lots,unit,true)};
}
export function normalizeLotEvidence(value:unknown,unit:StockUnit):StockLotEvidence{
 if(!exact(value,['day','kind','lots'])||typeof value.kind!=='string'||!['count','add','take','none'].includes(value.kind))throw invalid();const kind=value.kind as StockLotEvidence['kind'],lots=normalizeStockLots(value.lots,unit,kind==='count');if(kind==='none'&&lots.length)throw invalid();return {day:stockCivilDay(value.day),kind,lots};
}
export const lotTotal=(lots:Iterable<StockLot>)=>sumIntegers([...lots].map(r=>r.quantityMilli));
export function assertLotDay(state:LotProjection,day:string):void{stockCivilDay(day);if(day<state.day)throw Error('Дата складского действия раньше последней подтверждённой даты партии.');}
function category(row:StockLot,day:string):'eligibleMilli'|'expiredMilli'|'unknownMilli'{return row.expiresOn===null?'unknownMilli':row.expiresOn<day?'expiredMilli':'eligibleMilli';}
function totalsAt(state:LotProjection,day:string):{eligibleMilli:number;expiredMilli:number;unknownMilli:number}{
 assertLotDay(state,day);if(day===state.day)return {eligibleMilli:state.eligibleMilli,expiredMilli:state.expiredMilli,unknownMilli:state.unknownMilli};const totals={eligibleMilli:0,expiredMilli:0,unknownMilli:0};for(const row of state.lots.values()){const key=category(row,day);totals[key]=sumIntegers([totals[key],row.quantityMilli]);}return totals;
}
export function eligibleStockLots(state:LotProjection,day:string):number{return totalsAt(state,day).eligibleMilli;}
export function eligibleStockLotsAtDays(state:LotProjection,days:readonly string[]):ReadonlyMap<string,number>{
 const result=new Map<string,number>();if(days.length===1){result.set(days[0],eligibleStockLots(state,days[0]));return result;}const dates=[...new Set(days)].sort(compare);for(const day of dates)assertLotDay(state,day);const lots=[...state.lots.values()].filter(r=>r.expiresOn!==null&&r.quantityMilli>0).sort((a,b)=>compare(a.expiresOn!,b.expiresOn!));let next=0,eligible=state.physicalMilli-state.unknownMilli;for(const day of dates){while(next<lots.length&&lots[next].expiresOn!<day)eligible-=lots[next++].quantityMilli;result.set(day,eligible);}return result;
}
export function lotSummary(state:LotProjection,day:string):StockExpirySummary{return {day,...totalsAt(state,day),lots:[...state.lots.values()].filter(r=>r.quantityMilli>0).sort((a,b)=>compare(a.id,b.id))};}
export function selectFefo(state:LotProjection,day:string,quantityMilli:number):StockLot[]{
 assertLotDay(state,day);nonNegativeInteger(quantityMilli,'Количество партии');let remaining=quantityMilli;const chosen:StockLot[]=[];const suitable=[...state.lots.values()].filter(r=>r.quantityMilli>0&&r.expiresOn!==null&&r.expiresOn>=day).sort((a,b)=>compare(a.expiresOn!,b.expiresOn!)||compare(a.id,b.id));for(const row of suitable){if(!remaining)break;const qty=Math.min(remaining,row.quantityMilli);chosen.push({...row,quantityMilli:qty});remaining-=qty;}if(remaining)throw Error('Недостаточно товара с действующим сроком годности.');return chosen;
}
export function startLots(action:StockExpiryEnable,physical:number):LotProjection{
 if(lotTotal(action.lots)!==physical)throw Error('Сумма начальных партий не совпадает с физическим остатком.');const state:LotProjection={day:action.day,lots:new Map(),physicalMilli:0,eligibleMilli:0,expiredMilli:0,unknownMilli:0};for(const row of action.lots){const key=category(row,state.day);state[key]=sumIntegers([state[key],row.quantityMilli]);state.physicalMilli=sumIntegers([state.physicalMilli,row.quantityMilli]);state.lots.set(row.id,row);}return state;
}
export function applyLotEvidence(state:LotProjection,evidence:StockLotEvidence,expectedKind:StockLotEvidence['kind'],quantityMilli:number):void{
 assertLotDay(state,evidence.day);if(evidence.kind!==expectedKind||lotTotal(evidence.lots)!==quantityMilli)throw Error('Количество или вид партий не совпадает со складской операцией.');
 const changes:StockLot[]=[],provided=new Set<string>();let newLots=0;
 for(const row of evidence.lots){const old=state.lots.get(row.id);if(old&&old.expiresOn!==row.expiresOn)throw Error('Срок существующей партии нельзя изменить без явного пересчёта новой партии.');provided.add(row.id);if(!old)newLots++;
  if(expectedKind==='take'){if(!old||row.quantityMilli>old.quantityMilli)throw Error('Недостаточно указанной партии.');changes.push({...old,quantityMilli:old.quantityMilli-row.quantityMilli});}
  else if(expectedKind==='add')changes.push({...row,quantityMilli:sumIntegers([old?.quantityMilli??0,row.quantityMilli])});
  else if(expectedKind==='count')changes.push(row);
 }
 if(expectedKind==='count')for(const [id,row] of state.lots)if(row.quantityMilli>0&&!provided.has(id))throw Error('В инвентаризации отсутствует существующая партия. Укажите её фактическое количество, включая ноль.');
 if(state.lots.size+newLots>20000)throw invalid();const totals=totalsAt(state,evidence.day);let physical=state.physicalMilli;
 // subtract all prior amounts first, so a zero-net count swap at MAX_SAFE is representable without intermediate overflow.
 for(const row of changes){const old=state.lots.get(row.id);if(old){totals[category(old,evidence.day)]-=old.quantityMilli;physical-=old.quantityMilli;}}
 for(const row of changes){const key=category(row,evidence.day);totals[key]=sumIntegers([totals[key],row.quantityMilli]);physical=sumIntegers([physical,row.quantityMilli]);}
 for(const row of changes)state.lots.set(row.id,row);Object.assign(state,totals,{physicalMilli:physical,day:evidence.day});
}
