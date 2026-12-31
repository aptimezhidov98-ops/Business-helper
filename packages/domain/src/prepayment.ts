import {orderNetRevenueFor} from './loyalty-bonus.ts';
import {lineAmount,nonNegativeInteger,positiveInteger,roundRatioHalfUp,sumIntegers} from './money.ts';

/** Explicit none is important for a client override; absence means inherit. */
export type PrepaymentRule=
 | {readonly kind:'none'}
 | {readonly kind:'fixed';readonly amount:number}
 | {readonly kind:'percent';readonly basisPoints:number};
export type PrepaymentInput={readonly prepaymentRule?:PrepaymentRule|null};
const invalid=()=>new Error('Некорректное условие предоплаты.');
export function normalizePrepaymentRule(value:unknown):PrepaymentRule{
 if(typeof value!=='object'||value===null||Array.isArray(value))throw invalid();
 const row=value as Record<string,unknown>,exact=(keys:string[])=>Object.keys(row).length===keys.length&&keys.every(key=>Object.hasOwn(row,key));
 if(row.kind==='none'&&exact(['kind']))return Object.freeze({kind:'none'});
 if(row.kind==='fixed'&&exact(['kind','amount'])&&typeof row.amount==='number')return Object.freeze({kind:'fixed',amount:positiveInteger(row.amount,'Сумма предоплаты')});
 if(row.kind==='percent'&&exact(['kind','basisPoints'])&&typeof row.basisPoints==='number'&&row.basisPoints<=10000)return Object.freeze({kind:'percent',basisPoints:positiveInteger(row.basisPoints,'Процент предоплаты')});
 throw invalid();
}
export function samePrepaymentRule(a:PrepaymentRule|undefined,b:PrepaymentRule|undefined):boolean{
 if(!a||!b)return a===b;
 return a.kind===b.kind&&(a.kind==='none'||a.kind==='fixed'&&b.kind==='fixed'&&a.amount===b.amount||a.kind==='percent'&&b.kind==='percent'&&a.basisPoints===b.basisPoints);
}

import type {Order} from './orders.ts';
export type PrepaymentSource={readonly kind:'client'|'catalog';readonly id:string;readonly revision:number;readonly label:string;readonly rule:PrepaymentRule;readonly lineId?:string};
export type PrepaymentQuote={readonly amount:number|null;readonly total:number|null;readonly sources:readonly PrepaymentSource[]};
export type PrepaymentAgreement=PrepaymentQuote&{readonly dueDate:string|null};
export type PrepaymentConfirmation={readonly kind:'agreed';readonly amount:number|null;readonly dueDate:string|null;readonly quoteKey:string}|{readonly kind:'quick_sale'};
export function normalizePrepaymentConfirmation(value:unknown):PrepaymentConfirmation{
 if(typeof value!=='object'||value===null||Array.isArray(value))throw invalid();
 const row=value as Record<string,unknown>,exact=(keys:string[])=>Object.keys(row).length===keys.length&&keys.every(key=>Object.hasOwn(row,key));
 if(row.kind==='quick_sale'&&exact(['kind']))return {kind:'quick_sale'};
 if(row.kind!=='agreed'||!exact(['kind','amount','dueDate','quoteKey'])||row.amount!==null&&typeof row.amount!=='number'||row.dueDate!==null&&typeof row.dueDate!=='string'||typeof row.quoteKey!=='string')throw invalid();
 if(row.dueDate!==null&&(!/^\d{4}-\d{2}-\d{2}$/.test(row.dueDate)||!Number.isFinite(Date.parse(row.dueDate+'T00:00:00Z'))||new Date(row.dueDate+'T00:00:00Z').toISOString().slice(0,10)!==row.dueDate))throw new Error('Некорректная дата срока предоплаты.');
 const amount=row.amount===null?null:nonNegativeInteger(row.amount,'Сумма предоплаты');
 if(amount===0&&row.dueDate!==null)throw new Error('Без предоплаты срок не требуется.');
 return {kind:'agreed',amount,dueDate:row.dueDate,quoteKey:row.quoteKey};
}
/** Only saved directory snapshots determine terms. Actual payments and later
 * directory edits have no role in this quote. Call before confirmation. */
export function quotePrepayment(order:Pick<Order,'businessId'|'id'|'clientId'|'clientSnapshot'|'lines'|'discount'|'bonus'>):PrepaymentQuote|null{
 const client=order.clientSnapshot,clientRule=client?.prepaymentRule;
 const sources:PrepaymentSource[]=clientRule?[{kind:'client',id:client!.clientId,revision:client!.clientRevision,label:client!.name,rule:clientRule}]:order.lines.flatMap(l=>l.catalogSnapshot?.prepaymentRule?[{kind:'catalog' as const,id:l.catalogSnapshot.catalogId,revision:l.catalogSnapshot.catalogVersion,label:l.catalogSnapshot.name,rule:l.catalogSnapshot.prepaymentRule,lineId:l.id}]:[]);
 if(!sources.length)return null;
 const revenue=orderNetRevenueFor(order),amounts=order.lines.map(l=>revenue(l,l.quantityMilli)),total=amounts.some(n=>n===null)?null:sumIntegers(amounts as number[]);
 if(sources.every(s=>s.rule.kind==='none'))return {amount:0,total,sources};
 if(total===null)return {amount:null,total,sources};
 const cap=BigInt(total);
 // Bound each rounded contribution by the whole order before converting to
 // Number; the final sum is capped once, including extreme fixed amounts.
 const rounded=(n:bigint,d:bigint)=>BigInt(roundRatioHalfUp(n>cap*d?cap*d:n,d));
 if(clientRule){const amount=clientRule.kind==='fixed'?Math.min(clientRule.amount,total):clientRule.kind==='percent'?Number(rounded(cap*BigInt(clientRule.basisPoints),10000n)):0;return {amount,total,sources};}
 let sum=0n;
 for(const l of order.lines){const rule=l.catalogSnapshot?.prepaymentRule;if(!rule||rule.kind==='none')continue;
  const contribution=rule.kind==='fixed'?rounded(BigInt(rule.amount)*BigInt(l.quantityMilli),1000n):rounded(BigInt(revenue(l,l.quantityMilli)!)*BigInt(rule.basisPoints),10000n);sum+=(order.discount||order.bonus)&&contribution>BigInt(revenue(l,l.quantityMilli)!)?BigInt(revenue(l,l.quantityMilli)!):contribution;
 }
 return {amount:Number(sum>cap?cap:sum),total,sources};
}

/** Bind the shown price and exact source revisions/rules, even when the amount is unchanged. */
export const prepaymentQuoteKey=(quote:PrepaymentQuote):string=>JSON.stringify([quote.total,quote.sources]);
