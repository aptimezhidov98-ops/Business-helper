import {allocateDiscount,lineAmount,nonNegativeInteger,positiveInteger,roundRatioHalfUp,sumIntegers} from './money.ts';
import {stockCivilDay} from './stock-lots.ts';
import type {Order} from './orders.ts';

export type DiscountKind='ordinary'|'personal'|'promo';
export type DiscountRule={
 readonly businessId:string;readonly id:string;readonly revision:number;readonly name:string;readonly active:boolean;
 readonly kind:DiscountKind;readonly clientId:string|null;readonly promoCode:string|null;
 readonly scope:{readonly kind:'all'}|{readonly kind:'catalog';readonly catalogIds:readonly string[]};
 readonly amount:{readonly kind:'percent';readonly basisPoints:number}|{readonly kind:'fixed';readonly kopecks:number};
 readonly activeFrom:string|null;readonly activeThrough:string|null;readonly minimumKopecks:number;readonly maxDiscountKopecks:number|null;
 /** Ascending seller order; ties are stable rule IDs. Stacking must be mutual. */
 readonly order:number;readonly stackWith:readonly DiscountKind[];
};
export type DiscountRuleVersion={readonly opId:string;readonly rule:DiscountRule};
export type DiscountRulePin={readonly id:string;readonly revision:number};
export type DiscountBasisLine={readonly lineId:string;readonly quantityMilli:number;readonly unitPrice:number|null;readonly catalogId:string|null};
export type DiscountOrderBasis={readonly businessId:string;readonly orderId:string;readonly orderRevision:number;readonly clientId:string|null;readonly lines:readonly DiscountBasisLine[]};
export type DiscountSelection={readonly asOfDay:string;readonly selected:readonly DiscountRulePin[];readonly promoCode:string|null;readonly capKopecks:number|null};
export type FrozenDiscountLine=DiscountBasisLine&{readonly grossKopecks:number|null;readonly discountKopecks:number;readonly netKopecks:number|null};
export type AppliedDiscount={readonly rule:DiscountRule;readonly discountKopecks:number;readonly allocations:readonly {readonly lineId:string;readonly kopecks:number}[]};
export type FrozenDiscount={
 readonly formatVersion:1;readonly basis:DiscountOrderBasis;readonly asOfDay:string;readonly promoCode:string|null;readonly capKopecks:number|null;
 readonly applied:readonly AppliedDiscount[];readonly lines:readonly FrozenDiscountLine[];
 readonly grossKopecks:number|null;readonly discountKopecks:number;readonly netKopecks:number|null;
};
const LIMIT=20000,compare=(a:string,b:string)=>a<b?-1:a>b?1:0;
const invalid=()=>new Error('Некорректное правило или подтверждение скидки.');
const exact=(v:unknown,keys:readonly string[]):v is Record<string,unknown>=>typeof v==='object'&&v!==null&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const equal=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
function dense(v:unknown,limit=LIMIT):v is readonly unknown[]{return Array.isArray(v)&&v.length<=limit&&Object.keys(v).length===v.length;}
function id(v:unknown):string{if(typeof v!=='string'||!/^[a-zA-Z0-9_-]{1,128}$/.test(v))throw invalid();return v;}
function nullableId(v:unknown):string|null{return v===null?null:id(v);}
function name(v:unknown):string{if(typeof v!=='string'||!v.trim()||v!==v.trim()||v.length>200)throw invalid();return v;}
function code(v:unknown):string|null{if(v===null)return null;if(typeof v!=='string'||!v.trim()||v!==v.trim()||v.length>64||/[\u0000-\u001f\u007f]/.test(v))throw invalid();return v;}
function kind(v:unknown):DiscountKind{if(v!=='ordinary'&&v!=='personal'&&v!=='promo')throw invalid();return v;}
function amount(v:unknown):number{return nonNegativeInteger(v as number,'Сумма скидки');}
function optionalAmount(v:unknown):number|null{return v===null?null:amount(v);}
function optionalDay(v:unknown):string|null{return v===null?null:stockCivilDay(v);}
export function normalizeDiscountRule(raw:unknown):DiscountRule{
 if(!exact(raw,['businessId','id','revision','name','active','kind','clientId','promoCode','scope','amount','activeFrom','activeThrough','minimumKopecks','maxDiscountKopecks','order','stackWith'])||typeof raw.active!=='boolean')throw invalid();
 const type=kind(raw.kind),clientId=nullableId(raw.clientId),promoCode=code(raw.promoCode);
 if((type==='personal')!==(clientId!==null)||(type==='promo')!==(promoCode!==null))throw invalid();
 const activeFrom=optionalDay(raw.activeFrom),activeThrough=optionalDay(raw.activeThrough);if(activeFrom&&activeThrough&&activeFrom>activeThrough)throw invalid();
 let scope:DiscountRule['scope'];if(exact(raw.scope,['kind'])&&raw.scope.kind==='all')scope={kind:'all'};else if(exact(raw.scope,['kind','catalogIds'])&&raw.scope.kind==='catalog'&&dense(raw.scope.catalogIds)&&raw.scope.catalogIds.length){const ids=raw.scope.catalogIds.map(id).sort(compare);if(new Set(ids).size!==ids.length)throw invalid();scope={kind:'catalog',catalogIds:ids};}else throw invalid();
 let discount:DiscountRule['amount'];if(exact(raw.amount,['kind','basisPoints'])&&raw.amount.kind==='percent'){const basisPoints=amount(raw.amount.basisPoints);if(basisPoints>10000)throw invalid();discount={kind:'percent',basisPoints};}else if(exact(raw.amount,['kind','kopecks'])&&raw.amount.kind==='fixed')discount={kind:'fixed',kopecks:amount(raw.amount.kopecks)};else throw invalid();
 if(!dense(raw.stackWith,3))throw invalid();const stackWith=raw.stackWith.map(kind).sort(compare);if(new Set(stackWith).size!==stackWith.length)throw invalid();
 return {businessId:id(raw.businessId),id:id(raw.id),revision:nonNegativeInteger(raw.revision as number,'Версия скидки'),name:name(raw.name),active:raw.active,kind:type,clientId,promoCode,scope,amount:discount,activeFrom,activeThrough,minimumKopecks:amount(raw.minimumKopecks),maxDiscountKopecks:optionalAmount(raw.maxDiscountKopecks),order:nonNegativeInteger(raw.order as number,'Порядок скидок'),stackWith};
}
export function normalizeDiscountRuleVersions(raw:unknown,businessId:string):DiscountRuleVersion[]{
 if(!dense(raw))throw invalid();const seen=new Set<string>(),latest=new Map<string,DiscountRule>();return raw.map(value=>{if(!exact(value,['opId','rule']))throw invalid();const opId=id(value.opId),rule=normalizeDiscountRule(value.rule),old=latest.get(rule.id);if(seen.has(opId)||rule.businessId!==businessId||rule.revision!==(old?.revision??-1)+1||old&&equal({...old,revision:rule.revision},rule))throw invalid();seen.add(opId);latest.set(rule.id,rule);return {opId,rule};});
}
export function latestDiscountRules(versions:readonly DiscountRuleVersion[]):DiscountRule[]{return [...new Map(versions.map(row=>[row.rule.id,row.rule])).values()].sort((a,b)=>compare(a.id,b.id));}
function normalizeBasis(raw:unknown):DiscountOrderBasis{
 if(!exact(raw,['businessId','orderId','orderRevision','clientId','lines'])||!dense(raw.lines,1000)||!raw.lines.length)throw invalid();
 const lines:DiscountBasisLine[]=raw.lines.map(value=>{if(!exact(value,['lineId','quantityMilli','unitPrice','catalogId']))throw invalid();return {lineId:id(value.lineId),quantityMilli:positiveInteger(value.quantityMilli as number),unitPrice:optionalAmount(value.unitPrice),catalogId:nullableId(value.catalogId)};}).sort((a,b)=>compare(a.lineId,b.lineId));
 if(new Set(lines.map(l=>l.lineId)).size!==lines.length)throw invalid();return {businessId:id(raw.businessId),orderId:id(raw.orderId),orderRevision:nonNegativeInteger(raw.orderRevision as number,'Версия заказа'),clientId:nullableId(raw.clientId),lines};
}
export function discountBasisForOrder(order:Order):DiscountOrderBasis{return normalizeBasis({businessId:order.businessId,orderId:order.id,orderRevision:order.revision,clientId:order.clientId,lines:order.lines.map(l=>({lineId:l.id,quantityMilli:l.quantityMilli,unitPrice:l.unitPrice,catalogId:l.catalogSnapshot?.catalogId??null}))});}
function normalizeSelection(raw:unknown):DiscountSelection{
 if(!exact(raw,['asOfDay','selected','promoCode','capKopecks'])||!dense(raw.selected)||!raw.selected.length)throw invalid();
 const selected=raw.selected.map(p=>{if(!exact(p,['id','revision']))throw invalid();return {id:id(p.id),revision:nonNegativeInteger(p.revision as number,'Версия скидки')};});if(new Set(selected.map(p=>p.id)).size!==selected.length)throw invalid();
 return {asOfDay:stockCivilDay(raw.asOfDay),selected,promoCode:code(raw.promoCode),capKopecks:optionalAmount(raw.capKopecks)};
}
/** All money is exact integer kopecks. Thresholds use original eligible gross;
 * the ordered selected rules apply to the remaining eligible value. */
function freeze(basis:DiscountOrderBasis,selected:readonly DiscountRule[],asOfDay:string,promoCode:string|null,capKopecks:number|null):FrozenDiscount{
 const rules=[...selected].sort((a,b)=>a.order-b.order||compare(a.id,b.id)),counts=new Map<DiscountKind,number>();
 for(const rule of rules)counts.set(rule.kind,(counts.get(rule.kind)??0)+1);
 for(const rule of rules){if(rule.businessId!==basis.businessId||!rule.active||rule.activeFrom&&asOfDay<rule.activeFrom||rule.activeThrough&&asOfDay>rule.activeThrough||rule.kind==='personal'&&rule.clientId!==basis.clientId||rule.kind==='promo'&&rule.promoCode!==promoCode)throw Error('Выбранная скидка недоступна на указанных условиях.');for(const [type,count] of counts)if(count>(type===rule.kind?1:0)&&!rule.stackWith.includes(type))throw Error('Выбранные скидки несовместимы по правилам продавца.');}
 const lines=basis.lines.map(l=>{const gross=l.unitPrice===null?null:lineAmount(l.unitPrice,l.quantityMilli);return {...l,grossKopecks:gross,discountKopecks:0,netKopecks:gross};});
 const knownGross=sumIntegers(lines.flatMap(l=>l.grossKopecks===null?[]:[l.grossKopecks])),unknown=lines.some(l=>l.grossKopecks===null);
 const byCatalog=new Map<string,number[]>(),all=lines.map((l,i)=>{if(l.catalogId!==null){const indices=byCatalog.get(l.catalogId)??[];indices.push(i);byCatalog.set(l.catalogId,indices);}return i;});
 const applied:AppliedDiscount[]=[];let total=0,evidenceCount=0;
 for(const rule of rules){const indices=rule.scope.kind==='all'?all:rule.scope.catalogIds.flatMap(key=>byCatalog.get(key)??[]).sort((a,b)=>a-b);if(!indices.length)throw Error('Нет подходящих позиций для выбранной скидки.');if((evidenceCount+=indices.length)>LIMIT)throw Error('Превышен допустимый объём расчёта скидок.');if(indices.some(i=>lines[i].grossKopecks===null))throw Error('Укажите цену всех позиций, на которые действует скидка.');
  const original=sumIntegers(indices.map(i=>lines[i].grossKopecks!));if(original<rule.minimumKopecks)throw Error('Недостаточная сумма для выбранной скидки.');
  const amounts=indices.map(i=>lines[i].netKopecks!),remaining=sumIntegers(amounts),requested=rule.amount.kind==='fixed'?rule.amount.kopecks:roundRatioHalfUp(BigInt(remaining)*BigInt(rule.amount.basisPoints),10000n);
  const discountKopecks=Math.min(remaining,requested,rule.maxDiscountKopecks??remaining,capKopecks===null?remaining:Math.max(0,capKopecks-total)),parts=allocateDiscount(amounts,discountKopecks),allocations:AppliedDiscount['allocations'][number][]=[];
  for(const [j,i] of indices.entries()){const kopecks=parts[j];if(kopecks){const l=lines[i];l.discountKopecks+=kopecks;l.netKopecks=l.netKopecks!-kopecks;allocations.push({lineId:l.lineId,kopecks});}}
  total=sumIntegers([total,discountKopecks]);applied.push({rule,discountKopecks,allocations});
 }
 return {formatVersion:1,basis,asOfDay,promoCode,capKopecks,applied,lines,grossKopecks:unknown?null:knownGross,discountKopecks:total,netKopecks:unknown?null:knownGross-total};
}
export function quoteSelectedDiscounts(rawBasis:DiscountOrderBasis,history:readonly DiscountRuleVersion[],rawSelection:DiscountSelection):FrozenDiscount{
 const basis=normalizeBasis(rawBasis),selection=normalizeSelection(rawSelection),rules=new Map(latestDiscountRules(normalizeDiscountRuleVersions(history,basis.businessId)).map(r=>[r.id,r]));
 const selected=selection.selected.map(pin=>{const rule=rules.get(pin.id);if(!rule||rule.revision!==pin.revision)throw Error('Версия правила скидки изменилась. Пересчитайте предложение.');return rule;});
 return freeze(basis,selected,selection.asOfDay,selection.promoCode,selection.capKopecks);
}
/** Validate arithmetic, canonical frozen inputs and allocations, independently
 * of today's rule versions. Archive integration also attests each rule revision. */
export function validateFrozenDiscount(raw:unknown):FrozenDiscount{
 if(!exact(raw,['formatVersion','basis','asOfDay','promoCode','capKopecks','applied','lines','grossKopecks','discountKopecks','netKopecks'])||raw.formatVersion!==1||!dense(raw.applied)||!raw.applied.length||!dense(raw.lines,1000))throw invalid();
 const basis=normalizeBasis(raw.basis),rules=raw.applied.map(a=>{if(!exact(a,['rule','discountKopecks','allocations'])||!dense(a.allocations,1000))throw invalid();return normalizeDiscountRule(a.rule);});if(new Set(rules.map(r=>r.id)).size!==rules.length)throw invalid();
 const canonical=freeze(basis,rules,stockCivilDay(raw.asOfDay),code(raw.promoCode),optionalAmount(raw.capKopecks));if(!equal(canonical,raw))throw invalid();return canonical;
}
export function assertDiscountBasis(quote:FrozenDiscount,order:Order){if(!equal(quote.basis,discountBasisForOrder(order)))throw Error('Заказ изменился. Пересчитайте скидку.');}
/** Frozen cumulative amount for a fulfilled / noncancelled prefix. Subtract
 * consecutive quantities to allocate period revenue; do not round each event. */
export function discountedLineAmount(line:FrozenDiscountLine,quantityMilli:number):number|null{
 const qty=nonNegativeInteger(quantityMilli,'Количество');if(qty>positiveInteger(line.quantityMilli))throw invalid();
 if(line.unitPrice===null){if(line.grossKopecks!==null||line.netKopecks!==null||line.discountKopecks!==0)throw invalid();return qty===0?0:null;}
 const gross=lineAmount(line.unitPrice,line.quantityMilli),discount=nonNegativeInteger(line.discountKopecks);if(gross!==line.grossKopecks||discount>gross||line.netKopecks!==gross-discount)throw invalid();
 if(gross===0||qty===0)return 0;return roundRatioHalfUp(BigInt(lineAmount(line.unitPrice,qty))*BigInt(line.netKopecks),BigInt(gross));
}

/** Confirmation pins the exact causal prefix of the versioned rule directory. */
export type DiscountAcceptance={readonly quote:FrozenDiscount;readonly ruleRevision:number};
export function normalizeDiscountAcceptance(raw:unknown):DiscountAcceptance{if(!exact(raw,['quote','ruleRevision']))throw invalid();return {quote:validateFrozenDiscount(raw.quote),ruleRevision:positiveInteger(raw.ruleRevision as number,'Версия истории скидок')};}
export class DiscountRuleAuthority{
 private readonly byId=new Map<string,{rule:DiscountRule;start:number}[]>();
 readonly length:number;
 constructor(businessId:string,versions:readonly DiscountRuleVersion[]){const normalized=normalizeDiscountRuleVersions(versions,businessId);this.length=normalized.length;for(const [i,{rule}] of normalized.entries()){const list=this.byId.get(rule.id)??[];list.push({rule,start:i+1});this.byId.set(rule.id,list);}}
 attest(acceptance:DiscountAcceptance,current=false){const prefix=acceptance.ruleRevision;if(prefix>this.length||current&&prefix!==this.length)throw Error('История правил скидок изменилась. Пересчитайте предложение.');for(const {rule} of acceptance.quote.applied){const list=this.byId.get(rule.id),found=list?.[rule.revision],next=list?.[rule.revision+1];if(!found||found.start>prefix||next&&next.start<=prefix||!equal(found.rule,rule))throw Error('Правило скидки не подтверждено указанной версией истории.');}}
}
export type RevenueLine=Pick<Order['lines'][number],'id'|'quantityMilli'|'unitPrice'>;
/** A single indexed source of net amounts for order, prepayment, documents and
 * analytics. An originally unknown *unselected* line can be explicitly priced
 * later; it receives no retroactive discount. Legacy orders keep old arithmetic. */
export function orderRevenueFor(order:Pick<Order,'discount'>):(line:RevenueLine,quantityMilli:number)=>number|null{
 const byId=order.discount?new Map(order.discount.quote.lines.map(l=>[l.lineId,l])):null;
 return (line,qty)=>{if(!byId)return line.unitPrice===null?(qty===0?0:null):lineAmount(line.unitPrice,qty);const frozen=byId.get(line.id);if(!frozen||frozen.quantityMilli!==line.quantityMilli)throw invalid();if(frozen.unitPrice===null&&frozen.discountKopecks===0&&line.unitPrice!==null)return lineAmount(line.unitPrice,qty);if(frozen.unitPrice!==line.unitPrice)throw Error('Подтверждённая цена со скидкой не совпадает.');return discountedLineAmount(frozen,qty);};
}

export type SaveDiscountRule={readonly expectedGeneration:number;readonly expectedRevision:number|null;readonly opId:string;readonly rule:DiscountRule};
export function normalizeSaveDiscountRule(raw:unknown):SaveDiscountRule{if(!exact(raw,['expectedGeneration','expectedRevision','opId','rule']))throw invalid();const expectedRevision=raw.expectedRevision===null?null:nonNegativeInteger(raw.expectedRevision as number,'Версия скидки'),rule=normalizeDiscountRule(raw.rule);if(rule.revision!==(expectedRevision===null?0:positiveInteger(expectedRevision+1,'Версия скидки')))throw invalid();return {expectedGeneration:nonNegativeInteger(raw.expectedGeneration as number,'Версия восстановления'),expectedRevision,opId:id(raw.opId),rule};}
export function planSaveDiscountRule(versions:readonly DiscountRuleVersion[],command:SaveDiscountRule):{row:DiscountRuleVersion;replayed:boolean}{const prior=versions.find(v=>v.opId===command.opId);if(prior){if(!equal(prior.rule,command.rule))throw invalid();return {row:prior,replayed:true};}const old=latestDiscountRules(versions).find(r=>r.id===command.rule.id);if((old?.revision??null)!==command.expectedRevision||old&&equal({...old,revision:command.rule.revision},command.rule))throw Error('Правило скидки изменилось или не содержит изменений.');if(versions.length>=LIMIT)throw invalid();return {row:{opId:command.opId,rule:command.rule},replayed:false};}
