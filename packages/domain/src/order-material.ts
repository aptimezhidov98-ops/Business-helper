import type {Order,OrderLine,Unit} from './orders.ts';
import {nonNegativeInteger,positiveInteger} from './money.ts';

/** Explicitly approved plan, not actual consumption. Exact per-parent norms
 * are retained as rational quantities (in the warehouse unit) so a shared
 * rounded reservation closes cumulatively in any production/cancel order. */
export type MaterialPin={readonly catalogId:string;readonly catalogVersion:number;readonly ledgerRevision:number|null};
export type MaterialContribution={readonly lineId:string;readonly exact:string};
export type MaterialGroupPlan={readonly catalogId:string;readonly unit:Exclude<Unit,'hour'|'service'>;readonly quantityMilli:number;readonly contributions:readonly MaterialContribution[]};
export type MaterialPlan={readonly lineIds:readonly string[];readonly pins:readonly MaterialPin[];readonly groups:readonly MaterialGroupPlan[]};
export type MaterialMovement={readonly pins:readonly {readonly catalogId:string;readonly revision:number}[];readonly actual:readonly {readonly catalogId:string;readonly quantityMilli:number}[]};
export const compare=(a:string,b:string)=>a<b?-1:a>b?1:0;
const invalid=()=>new Error('Материальная потребность или подтверждённый расход не согласованы.');
function exact(raw:unknown,keys:readonly string[]):raw is Record<string,unknown>{return typeof raw==='object'&&raw!==null&&!Array.isArray(raw)&&Object.keys(raw).length===keys.length&&keys.every(k=>Object.hasOwn(raw,k));}
function id(raw:unknown):string{if(typeof raw!=='string'||!/^[a-zA-Z0-9_-]{1,128}$/.test(raw))throw invalid();return raw;}
function list(raw:unknown,max=20000):unknown[]{if(!Array.isArray(raw)||raw.length>max||Object.keys(raw).length!==raw.length)throw invalid();return raw;}
function sorted<T>(values:T[],key:(value:T)=>string):T[]{values.sort((a,b)=>compare(key(a),key(b)));if(new Set(values.map(key)).size!==values.length)throw invalid();return values;}
const units=['piece','kg','g','liter','meter'];
export type Ratio={readonly n:bigint;readonly d:bigint};
const zero:Ratio={n:0n,d:1n};
function gcd(a:bigint,b:bigint):bigint{while(b){[a,b]=[b,a%b]}return a;}
function fraction(n:bigint,d:bigint):Ratio{if(n<0n||d<=0n)throw invalid();const g=gcd(n,d);return {n:n/g,d:d/g};}
export function parseNorm(raw:unknown):Ratio{
 // Each input order/recipe quantity is a safe integer; even summed across
 // many rows, ratios are exact. Bound the text before BigInt conversion.
 if(typeof raw!=='string'||raw.length>4096||!/^\d+(?:\/[1-9]\d*)?$/.test(raw))throw invalid();
 const [n,d='1']=raw.split('/'),v=fraction(BigInt(n),BigInt(d));
 if(normText(v)!==raw||v.n===0n)throw invalid();return v;
}
export function normText(v:Ratio):string{return v.d===1n?String(v.n):v.n+'/'+v.d;}
export function addNorm(a:Ratio,b:Ratio):Ratio{return fraction(a.n*b.d+b.n*a.d,a.d*b.d);}
export function scaleNorm(v:Ratio,n:number,d:number):Ratio{return fraction(v.n*BigInt(n),v.d*BigInt(d));}
export function totalNorm(contributions:readonly MaterialContribution[]):Ratio{return contributions.reduce((sum,c)=>addNorm(sum,parseNorm(c.exact)),zero);}
export function normMilli(value:Ratio,unit:MaterialGroupPlan['unit']):{exact:string;quantityMilli:number|null;suggestedMilli:number|null}{
 const quantum=unit==='piece'?1000n:1n,n=value.n*1000n,d=value.d*quantum,up=((n+d-1n)/d)*quantum;
 const suggestedMilli=up>BigInt(Number.MAX_SAFE_INTEGER)?null:Number(up);
 return {exact:normText(value),quantityMilli:n%d===0n?suggestedMilli:null,suggestedMilli};
}
export function normalizeMaterialPlan(raw:unknown):MaterialPlan{
 if(!exact(raw,['lineIds','pins','groups']))throw invalid();
 const lineIds=sorted(list(raw.lineIds,1000).map(id),x=>x);
 const pins=sorted(list(raw.pins).map(p=>{if(!exact(p,['catalogId','catalogVersion','ledgerRevision']))throw invalid();
  return {catalogId:id(p.catalogId),catalogVersion:nonNegativeInteger(p.catalogVersion as number,'Версия каталога'),ledgerRevision:p.ledgerRevision===null?null:positiveInteger(p.ledgerRevision as number,'Версия склада')};
 }),p=>p.catalogId);
 const groups=sorted(list(raw.groups).map(g=>{
  if(!exact(g,['catalogId','unit','quantityMilli','contributions'])||!units.includes(g.unit as string))throw invalid();
  const unit=g.unit as MaterialGroupPlan['unit'],quantityMilli=nonNegativeInteger(g.quantityMilli as number,'Норма материала'),contributions=sorted(list(g.contributions,1000).map(c=>{
   if(!exact(c,['lineId','exact'])||!lineIds.includes(id(c.lineId)))throw invalid();return {lineId:c.lineId as string,exact:normText(parseNorm(c.exact))};
  }),c=>c.lineId);
  if(!contributions.length||unit==='piece'&&quantityMilli%1000!==0)throw invalid();
  const norm=normMilli(totalNorm(contributions),unit);
  // For a representable aggregate the norm is exact; only genuinely
  // nonrepresentable totals can be explicitly corrected by the seller.
  if(norm.suggestedMilli===null||norm.quantityMilli!==null&&quantityMilli!==norm.quantityMilli)throw invalid();
  return {catalogId:id(g.catalogId),unit,quantityMilli,contributions};
 }),g=>g.catalogId);
 for(const group of groups)if(!pins.some(p=>p.catalogId===group.catalogId&&p.ledgerRevision!==null))throw invalid();
 return {lineIds,pins,groups};
}
export function normalizeMaterialMovement(raw:unknown):MaterialMovement{
 if(!exact(raw,['pins','actual']))throw invalid();
 return {pins:sorted(list(raw.pins).map(p=>{if(!exact(p,['catalogId','revision']))throw invalid();return {catalogId:id(p.catalogId),revision:positiveInteger(p.revision as number,'Версия склада')};}),p=>p.catalogId),
 actual:sorted(list(raw.actual).map(a=>{if(!exact(a,['catalogId','quantityMilli']))throw invalid();return {catalogId:id(a.catalogId),quantityMilli:nonNegativeInteger(a.quantityMilli as number,'Фактический расход')};}),a=>a.catalogId)};
}
export const isProductionLine=(line:OrderLine)=>line.manufacturedMilli!==undefined;
export function unmade(line:OrderLine):number{return line.quantityMilli-(line.manufacturedMilli??0)-(line.unmadeCancelledMilli??0);}
export function ready(line:OrderLine):number{return (line.manufacturedMilli??0)-line.fulfilledMilli-(line.cancelledMilli-(line.unmadeCancelledMilli??0));}
export function neededProduction(line:OrderLine,amount:number):number{return isProductionLine(line)?Math.max(0,amount-ready(line)):0;}
export function actualNorm(group:MaterialGroupPlan,line:OrderLine,quantityMilli:number):ReturnType<typeof normMilli>{
 const contribution=group.contributions.find(c=>c.lineId===line.id);if(!contribution)throw invalid();return normMilli(scaleNorm(parseNorm(contribution.exact),quantityMilli,line.quantityMilli),group.unit);
}
function closedNorm(group:MaterialGroupPlan,order:Order):Ratio{
 return group.contributions.reduce((sum,c)=>{const line=order.lines.find(l=>l.id===c.lineId);if(!line||!isProductionLine(line))throw invalid();
  return addNorm(sum,scaleNorm(parseNorm(c.exact),(line.manufacturedMilli??0)+(line.unmadeCancelledMilli??0),line.quantityMilli));},zero);
}
 /** A shared quantum is not locked to a particular parent. Cancellation or
 * zero actual uses cumulative floor, preserving the rounded remainder.
 * Positive confirmed actual may close up to the cumulative ceil, but not
 * beyond it or beyond the actual quantum used. Exact normal quantities
 * still close their exact norm (320 actual against 300 plan closes 300).
 * Previous closure is replay-derived, never an independent saved balance. */
export function materialGroupClosure(group:MaterialGroupPlan,before:Order,after:Order,actualMilli=0):number{
 const total=totalNorm(group.contributions),q=group.unit==='piece'?1000n:1n,approved=BigInt(group.quantityMilli);
 const prev=BigInt(before.materialClosed?.find(row=>row.catalogId===group.catalogId)?.quantityMilli??0),v=closedNorm(group,after);
 const n=(approved/q)*v.n*total.d,d=v.d*total.n,floor=n/d*q,ceil=(n+d-1n)/d*q;
 const spent=prev+BigInt(actualMilli),earlier=spent<ceil?spent:ceil;
 const next=[prev,floor,earlier].reduce((a,b)=>a>b?a:b);
 if(next>approved||next<prev)throw invalid();return Number(next-prev);
}
