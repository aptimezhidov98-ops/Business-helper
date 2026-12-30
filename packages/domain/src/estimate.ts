import {nonNegativeInteger,positiveInteger,roundRatioHalfUp,sumIntegers} from './money.ts';
import type {Unit} from './orders.ts';
import type {KnownCost} from './costing.ts';

export type EstimateUnit=Unit|'m2'|'m3';
export type EstimateRate={readonly amount:number|null;readonly basisQuantityMilli:number};
type EstimateLineBase={readonly id:string;readonly zone:string;readonly label:string;readonly unit:EstimateUnit;readonly quantityMilli:number;readonly rate:EstimateRate};
export type EstimateLineInput=EstimateLineBase&({readonly kind:'material';readonly reserveBasisPoints:number;readonly packageQuantityMilli:number|null}|{readonly kind:'labor'});
export type EstimateInput={readonly businessId:string;readonly id:string;readonly revision:number;readonly name:string;readonly lines:readonly EstimateLineInput[]};
export type EstimateLine=EstimateLineInput&{readonly requiredQuantity:string;readonly purchaseQuantityMilli:number;readonly packages:number|null;readonly consumptionCost:number|null;readonly purchaseCost:number|null};
export type EstimateTotals={readonly consumption:KnownCost;readonly purchase:KnownCost};
export type EstimateResult=EstimateTotals&{readonly materials:EstimateTotals;readonly labor:EstimateTotals;readonly zones:readonly (EstimateTotals&{readonly zone:string})[]};
export type EstimateSnapshot=Omit<EstimateInput,'lines'>&{readonly formatVersion:2;readonly kind:'estimate';readonly lines:readonly EstimateLine[];readonly result:EstimateResult};
const UNITS:readonly EstimateUnit[]=['piece','kg','g','liter','meter','hour','service','m2','m3'];
const invalid=()=>new Error('Некорректная строка сметы.');
function exact(value:unknown,keys:readonly string[]):boolean{return typeof value==='object'&&value!==null&&!Array.isArray(value)&&Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key));}
function id(value:string):string{if(typeof value!=='string'||!/^[a-zA-Z0-9_-]{1,128}$/.test(value))throw new Error('Некорректный идентификатор сметы.');return value;}
function title(value:string):string{if(typeof value!=='string'||!value.trim()||value.trim().length>200)throw new Error('Укажите название позиции или зоны (до 200 символов).');return value.trim();}
const quantum=(unit:EstimateUnit)=>unit==='piece'||unit==='service'?1000:1;
function quantity(value:number,unit:EstimateUnit):number{
 positiveInteger(value,'Количество');
 if(value%quantum(unit)!==0)throw new Error('Штучное количество или упаковка должны быть целыми.');
 return value;
}
const MAX=BigInt(Number.MAX_SAFE_INTEGER),BPS=10000n;
function checked(value:bigint):number{if(value<0n||value>MAX)throw new Error('Количество сметы превышает допустимый предел.');return Number(value);}
const ceil=(numerator:bigint,denominator:bigint)=>(numerator+denominator-1n)/denominator;
/** Units, not thousandths: exact finite decimal, up to 7 decimal places
 * because both quantity (3) and the reserve basis points (4) are integral. */
function exactQuantity(numerator:bigint):string{
 const denominator=1000n*BPS,frac=(numerator%denominator).toString().padStart(7,'0').replace(/0+$/,'');
 return String(numerator/denominator)+(frac?'.'+frac:'');
}
function calculateLine(line:EstimateLineInput):EstimateLine{
 if(!line||!['material','labor'].includes(line.kind)||!exact(line,['id','zone','label','kind','unit','quantityMilli','rate',...(line.kind==='material'?['reserveBasisPoints','packageQuantityMilli']:[])])||!UNITS.includes(line.unit)||!exact(line.rate,['amount','basisQuantityMilli']))throw invalid();
 const q=quantity(line.quantityMilli,line.unit),basis=quantity(line.rate.basisQuantityMilli,line.unit),amount=line.rate.amount===null?null:nonNegativeInteger(line.rate.amount,'Цена ставки');
 const reserve=line.kind==='material'?nonNegativeInteger(line.reserveBasisPoints,'Запас'):0;
 const pack=line.kind==='material'&&line.packageQuantityMilli!==null?quantity(line.packageQuantityMilli,line.unit):null;
 const exactNeed=BigInt(q)*(BPS+BigInt(reserve)),step=BigInt(pack??quantum(line.unit));
 // Round the exact reserve demand once to packs (or the unit's quantum).
 const count=ceil(exactNeed,BPS*step),purchased=checked(count*step),packages=pack===null?null:checked(count);
 const consumptionCost=amount===null?null:roundRatioHalfUp(BigInt(amount)*exactNeed,BigInt(basis)*BPS);
 const purchaseCost=amount===null?null:roundRatioHalfUp(BigInt(amount)*BigInt(purchased),BigInt(basis));
 return Object.freeze({id:id(line.id),zone:title(line.zone),label:title(line.label),kind:line.kind,unit:line.unit,quantityMilli:q,rate:Object.freeze({amount,basisQuantityMilli:basis}),
 ...(line.kind==='material'?{reserveBasisPoints:reserve,packageQuantityMilli:pack}:{}),requiredQuantity:exactQuantity(exactNeed),purchaseQuantityMilli:purchased,packages,consumptionCost,purchaseCost}) as EstimateLine;
}
function known(values:readonly (number|null)[]):KnownCost{
 const amounts=values.filter((v):v is number=>v!==null),knownSubtotal=sumIntegers(amounts),unknownCount=values.length-amounts.length;
 return Object.freeze({amount:unknownCount?null:knownSubtotal,knownSubtotal,unknownCount});
}
const totals=(lines:readonly EstimateLine[]):EstimateTotals=>({consumption:known(lines.map(l=>l.consumptionCost)),purchase:known(lines.map(l=>l.purchaseCost))});
/** Independent planning arithmetic; neither a recipe nor an inventory
 * movement, quote acceptance, sale, or actual payment. Round each explicit
 * material row independently, never infer equality from a name. */
export function calculateEstimate(input:EstimateInput):EstimateSnapshot{
 if(!exact(input,['businessId','id','revision','name','lines'])||!Array.isArray(input.lines)||input.lines.length<1||input.lines.length>1000||Object.keys(input.lines).length!==input.lines.length)throw new Error('Добавьте от одной до 1000 строк сметы.');
 const lines=Object.freeze(Array.from(input.lines,calculateLine));if(new Set(lines.map(l=>l.id)).size!==lines.length)throw new Error('Повторяющийся идентификатор строки сметы.');
 const byZone=new Map<string,EstimateLine[]>();
 for(const line of lines){const zone=byZone.get(line.zone)??[];zone.push(line);byZone.set(line.zone,zone);}
 const result=Object.freeze({...totals(lines),materials:Object.freeze(totals(lines.filter(l=>l.kind==='material'))),labor:Object.freeze(totals(lines.filter(l=>l.kind==='labor'))),zones:Object.freeze([...byZone].map(([zone,rows])=>Object.freeze({zone,...totals(rows)})))});
 return Object.freeze({formatVersion:2,kind:'estimate',businessId:id(input.businessId),id:id(input.id),revision:nonNegativeInteger(input.revision,'Версия сметы'),name:title(input.name),lines,result});
}
