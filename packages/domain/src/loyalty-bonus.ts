import {allocateDiscount,lineAmount,nonNegativeInteger,positiveInteger,roundRatioHalfUp,sumIntegers} from './money.ts';
import {orderRevenueFor,type RevenueLine} from './loyalty-discount.ts';
import {stockCivilDay} from './stock-lots.ts';
import {orderSummary,type Order} from './orders.ts';

// Bonus minor units represent a discount of one kopeck, never cash or debt.
// A single rule is selected explicitly for an identified client's order.
export type BonusRule={readonly businessId:string;readonly id:string;readonly revision:number;readonly name:string;readonly active:boolean;readonly clientId:string|null;readonly basis:'fulfilled'|'fulfilled_paid';readonly earnBasisPoints:number;readonly earnCapKopecks:number|null;readonly redeemBasisPoints:number;readonly redeemCapKopecks:number|null;readonly activeFrom:string|null;readonly activeThrough:string|null;readonly minimumKopecks:number};
export type BonusRuleVersion={readonly opId:string;readonly rule:BonusRule};
export type BonusBasisLine={readonly lineId:string;readonly quantityMilli:number;readonly unitPrice:number|null;readonly catalogId:string|null;readonly netBeforeBonus:number|null};
export type BonusBasis={readonly businessId:string;readonly orderId:string;readonly orderRevision:number;readonly clientId:string;readonly lines:readonly BonusBasisLine[]};
export type FrozenBonusLine=BonusBasisLine&{readonly redeemed:number};
export type FrozenBonus={readonly formatVersion:1;readonly basis:BonusBasis;readonly rule:BonusRule;readonly asOfDay:string;readonly lines:readonly FrozenBonusLine[];readonly netBeforeBonus:number|null;readonly redeemed:number;readonly netAfterBonus:number|null};
const LIMIT=20000,MAX=BigInt(Number.MAX_SAFE_INTEGER),compare=(a:string,b:string)=>a<b?-1:a>b?1:0;
const invalid=()=>Error('Некорректное правило, подтверждение или движение бонусов.');
const exact=(v:unknown,keys:readonly string[]):v is Record<string,unknown>=>typeof v==='object'&&v!==null&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const equal=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
const dense=(v:unknown,limit=LIMIT):v is readonly unknown[]=>Array.isArray(v)&&v.length<=limit&&Object.keys(v).length===v.length;
function id(v:unknown):string{if(typeof v!=='string'||!/^[a-zA-Z0-9_-]{1,128}$/.test(v))throw invalid();return v;}
function nullableId(v:unknown):string|null{return v===null?null:id(v);}
function amount(v:unknown):number{return nonNegativeInteger(v as number,'Бонусная сумма');}
function optionalAmount(v:unknown):number|null{return v===null?null:amount(v);}
function optionalDay(v:unknown):string|null{return v===null?null:stockCivilDay(v);}
function basisPoints(v:unknown):number{const n=amount(v);if(n>10000)throw invalid();return n;}
function signed(v:unknown):number{if(typeof v!=='number'||!Number.isSafeInteger(v))throw invalid();return v;}
function bounded(v:bigint):number{if(v>MAX||v< -MAX)throw invalid();return Number(v);}
function ratio(n:number,part:number,total:number):number{return total===0?0:roundRatioHalfUp(BigInt(n)*BigInt(part),BigInt(total));}
export function normalizeBonusRule(raw:unknown):BonusRule{
 if(!exact(raw,['businessId','id','revision','name','active','clientId','basis','earnBasisPoints','earnCapKopecks','redeemBasisPoints','redeemCapKopecks','activeFrom','activeThrough','minimumKopecks'])||typeof raw.name!=='string'||!raw.name.trim()||raw.name!==raw.name.trim()||raw.name.length>200||typeof raw.active!=='boolean'||raw.basis!=='fulfilled'&&raw.basis!=='fulfilled_paid')throw invalid();
 const activeFrom=optionalDay(raw.activeFrom),activeThrough=optionalDay(raw.activeThrough);if(activeFrom&&activeThrough&&activeFrom>activeThrough)throw invalid();
 return {businessId:id(raw.businessId),id:id(raw.id),revision:amount(raw.revision),name:raw.name,active:raw.active,clientId:nullableId(raw.clientId),basis:raw.basis,earnBasisPoints:basisPoints(raw.earnBasisPoints),earnCapKopecks:optionalAmount(raw.earnCapKopecks),redeemBasisPoints:basisPoints(raw.redeemBasisPoints),redeemCapKopecks:optionalAmount(raw.redeemCapKopecks),activeFrom,activeThrough,minimumKopecks:amount(raw.minimumKopecks)};
}
export function normalizeBonusRuleVersions(raw:unknown,businessId:string):BonusRuleVersion[]{
 if(!dense(raw))throw invalid();const seen=new Set<string>(),latest=new Map<string,BonusRule>();return raw.map(v=>{if(!exact(v,['opId','rule']))throw invalid();const opId=id(v.opId),rule=normalizeBonusRule(v.rule),old=latest.get(rule.id);if(seen.has(opId)||rule.businessId!==businessId||rule.revision!==(old?.revision??-1)+1||old&&equal({...old,revision:rule.revision},rule))throw invalid();seen.add(opId);latest.set(rule.id,rule);return {opId,rule};});
}
export function latestBonusRules(history:readonly BonusRuleVersion[]):BonusRule[]{return [...new Map(history.map(v=>[v.rule.id,v.rule])).values()].sort((a,b)=>compare(a.id,b.id));}
export class BonusRuleAuthority{
 private readonly byId=new Map<string,{rule:BonusRule;start:number}[]>();readonly length:number;
 constructor(businessId:string,history:readonly BonusRuleVersion[]){const versions=normalizeBonusRuleVersions(history,businessId);this.length=versions.length;for(const [i,{rule}] of versions.entries()){const list=this.byId.get(rule.id)??[];list.push({rule,start:i+1});this.byId.set(rule.id,list);}}
 attest(quote:FrozenBonus,prefix:number,current=false){const n=positiveInteger(prefix),rule=quote.rule,list=this.byId.get(rule.id),found=list?.[rule.revision],next=list?.[rule.revision+1];if(n>this.length||current&&n!==this.length||!found||found.start>n||next&&next.start<=n||!equal(found.rule,rule))throw Error('Версия бонусного правила изменилась. Пересчитайте предложение.');}
}
function normalizeBasis(raw:unknown):BonusBasis{
 if(!exact(raw,['businessId','orderId','orderRevision','clientId','lines'])||!dense(raw.lines,1000)||!raw.lines.length)throw invalid();const seen=new Set<string>();const lines=raw.lines.map(v=>{if(!exact(v,['lineId','quantityMilli','unitPrice','catalogId','netBeforeBonus']))throw invalid();const lineId=id(v.lineId),unitPrice=optionalAmount(v.unitPrice),netBeforeBonus=optionalAmount(v.netBeforeBonus),quantityMilli=positiveInteger(v.quantityMilli as number);if(seen.has(lineId)||(unitPrice===null)!==(netBeforeBonus===null)||unitPrice!==null&&netBeforeBonus!==null&&netBeforeBonus>lineAmount(unitPrice,quantityMilli))throw invalid();seen.add(lineId);return {lineId,quantityMilli,unitPrice,catalogId:nullableId(v.catalogId),netBeforeBonus};}).sort((a,b)=>compare(a.lineId,b.lineId));
 return {businessId:id(raw.businessId),orderId:id(raw.orderId),orderRevision:amount(raw.orderRevision),clientId:id(raw.clientId),lines};
}
export function bonusBasisForOrder(order:Order):BonusBasis{const revenue=orderRevenueFor(order);return normalizeBasis({businessId:order.businessId,orderId:order.id,orderRevision:order.revision,clientId:order.clientId,lines:order.lines.map(l=>({lineId:l.id,quantityMilli:l.quantityMilli,unitPrice:l.unitPrice,catalogId:l.catalogSnapshot?.catalogId??null,netBeforeBonus:revenue(l,l.quantityMilli)}))});}
function freeze(basis:BonusBasis,rule:BonusRule,asOfDay:string,redeemed:number):FrozenBonus{
 if(rule.businessId!==basis.businessId||!rule.active||rule.clientId!==null&&rule.clientId!==basis.clientId||rule.activeFrom&&asOfDay<rule.activeFrom||rule.activeThrough&&asOfDay>rule.activeThrough)throw Error('Бонусное правило недоступно для этого клиента или даты.');
 const known=sumIntegers(basis.lines.flatMap(l=>l.netBeforeBonus===null?[]:[l.netBeforeBonus])),unknown=basis.lines.some(l=>l.netBeforeBonus===null);if(known<rule.minimumKopecks)throw Error('Минимальная стоимость для бонусов не подтверждена.');
 const cap=Math.min(known,ratio(known,rule.redeemBasisPoints,10000),rule.redeemCapKopecks??known);if(redeemed>cap||redeemed>0&&unknown)throw Error('Списание бонусов превышает предел или цена не полностью определена.');
 const allocations=allocateDiscount(basis.lines.map(l=>l.netBeforeBonus??0),redeemed),lines=basis.lines.map((l,i)=>({...l,redeemed:allocations[i]}));return {formatVersion:1,basis,rule,asOfDay,lines,netBeforeBonus:unknown?null:known,redeemed,netAfterBonus:unknown?null:known-redeemed};
}
export function quoteBonus(order:Order,rawRule:BonusRule,asOfDay:string,requested:number,available:number):FrozenBonus{
 if(order.confirmed)throw invalid();const redeemed=amount(requested),balance=signed(available);if(redeemed>0&&redeemed>balance)throw Error('Недостаточно доступных бонусов.');return freeze(bonusBasisForOrder(order),normalizeBonusRule(rawRule),stockCivilDay(asOfDay),redeemed);
}
export function validateFrozenBonus(raw:unknown):FrozenBonus{
 if(!exact(raw,['formatVersion','basis','rule','asOfDay','lines','netBeforeBonus','redeemed','netAfterBonus'])||raw.formatVersion!==1||!dense(raw.lines,1000))throw invalid();const result=freeze(normalizeBasis(raw.basis),normalizeBonusRule(raw.rule),stockCivilDay(raw.asOfDay),amount(raw.redeemed));if(!equal(raw,result))throw invalid();return result;
}
export function assertBonusBasis(raw:FrozenBonus,order:Order,currentRule:BonusRule,day:string):void{
 const q=validateFrozenBonus(raw);if(order.confirmed||!equal(q.basis,bonusBasisForOrder(order))||!equal(q.rule,normalizeBonusRule(currentRule))||q.asOfDay!==stockCivilDay(day))throw Error('Заказ, клиент, дата или бонусное правило изменились. Пересчитайте предложение.');
}
type BonusRevenueOrder=Pick<Order,'businessId'|'id'|'clientId'|'lines'|'discount'|'bonus'>;
export type BonusAcceptance={readonly quote:FrozenBonus;readonly ruleRevision:number};
export function normalizeBonusAcceptance(raw:unknown):BonusAcceptance{if(!exact(raw,['quote','ruleRevision']))throw invalid();return {quote:validateFrozenBonus(raw.quote),ruleRevision:positiveInteger(raw.ruleRevision as number)};}
function currentNet(order:BonusRevenueOrder,q:FrozenBonus){
 if(order.businessId!==q.basis.businessId||order.id!==q.basis.orderId||order.clientId!==q.basis.clientId||order.lines.length!==q.lines.length)throw invalid();const net=orderRevenueFor(order),byId=new Map(q.lines.map(l=>[l.lineId,l]));
 for(const line of order.lines){const f=byId.get(line.id);if(!f||f.quantityMilli!==line.quantityMilli||f.catalogId!==(line.catalogSnapshot?.catalogId??null)||f.unitPrice!==null&&f.unitPrice!==line.unitPrice||f.netBeforeBonus!==null&&f.netBeforeBonus!==net(line,line.quantityMilli))throw Error('Подтверждённая цена/позиция бонусов изменилась.');}
 function redemption(line:RevenueLine,qty:number){const f=byId.get(line.id)!;if(nonNegativeInteger(qty)>f.quantityMilli)throw invalid();if(!f.redeemed)return 0;const gross=net(line,qty);if(gross===null||f.netBeforeBonus===null)throw invalid();return Math.min(gross,ratio(gross,f.redeemed,f.netBeforeBonus));}
 function amountAfter(line:RevenueLine,qty:number){const before=net(line,qty);return before===null?null:before-redemption(line,qty);}
 return {redemption,amountAfter};
}
/** An indexed resolver for future order summaries, prepayment, documents and analytics. */
export function bonusOrderRevenueFor(order:BonusRevenueOrder,quote:FrozenBonus):(line:RevenueLine,quantityMilli:number)=>number|null{return currentNet(order,quote).amountAfter;}
/** Final price after ordinary discounts and reserved bonus redemption. */
export function orderNetRevenueFor(order:BonusRevenueOrder):(line:RevenueLine,quantityMilli:number)=>number|null{return order.bonus?bonusOrderRevenueFor(order,order.bonus.quote):orderRevenueFor(order);}
export type BonusCorrection={readonly lineId:string;readonly quantityMilli:number};
export type BonusProjection={readonly earned:number;readonly reserved:number;readonly spent:number;readonly released:number;readonly restored:number;readonly knownFulfilledNet:number;readonly unknownFulfilledLines:number;readonly eligibleKnown:number;readonly corrections:readonly BonusCorrection[]};
const zero=():BonusProjection=>({earned:0,reserved:0,spent:0,released:0,restored:0,knownFulfilledNet:0,unknownFulfilledLines:0,eligibleKnown:0,corrections:[]});
function normalizeCorrections(raw:unknown):BonusCorrection[]{if(!dense(raw,1000))throw invalid();const seen=new Set<string>();return raw.map(r=>{if(!exact(r,['lineId','quantityMilli']))throw invalid();const lineId=id(r.lineId);if(seen.has(lineId))throw invalid();seen.add(lineId);return {lineId,quantityMilli:positiveInteger(r.quantityMilli as number)};}).sort((a,b)=>compare(a.lineId,b.lineId));}
/** Cumulative on actual performed quantities. A correction is an explicitly
 * approved commercial reversal for the bonus program, not a physical return,
 * and reduces only the fulfilled prefix once. Known portions alone qualify. */
export function projectBonus(order:Order,rawQuote:FrozenBonus,rawCorrections:readonly BonusCorrection[]=[]):BonusProjection{return projectValidatedBonus(order,validateFrozenBonus(rawQuote),rawCorrections);}
function projectValidatedBonus(order:Order,quote:FrozenBonus,rawCorrections:readonly BonusCorrection[]):BonusProjection{
 if(!order.confirmed||order.revision<=quote.basis.orderRevision)throw invalid();const corrections=normalizeCorrections(rawCorrections),remaining=new Map(corrections.map(c=>[c.lineId,c.quantityMilli])),{redemption,amountAfter}=currentNet(order,quote),spent:number[]=[],active:number[]=[],restored:number[]=[],known:number[]=[];let unknownFulfilledLines=0;
 for(const l of order.lines){const corrected=remaining.get(l.id)??0;remaining.delete(l.id);if(corrected>l.fulfilledMilli)throw Error('Возвращаемое для бонусов количество превышает выполненное.');if((l.unit==='piece'||l.unit==='service')&&corrected%1000!==0)throw Error('Для штучной позиции нужно целое количество.');spent.push(redemption(l,l.fulfilledMilli));active.push(redemption(l,l.quantityMilli-l.cancelledMilli));restored.push(redemption(l,corrected));if(corrected===l.fulfilledMilli)continue;const full=amountAfter(l,l.fulfilledMilli),removed=amountAfter(l,corrected);if(full===null||removed===null)unknownFulfilledLines++;else known.push(full-removed);}
 if(remaining.size)throw invalid();const knownFulfilledNet=sumIntegers(known),eligibleKnown=quote.rule.basis==='fulfilled_paid'?Math.min(knownFulfilledNet,orderSummary(order).netReceived):knownFulfilledNet,earned=Math.min(quote.rule.earnCapKopecks??Number.MAX_SAFE_INTEGER,ratio(eligibleKnown,quote.rule.earnBasisPoints,10000)),used=sumIntegers(spent),stillActive=sumIntegers(active);return {earned,reserved:stillActive-used,spent:used,released:quote.redeemed-stillActive,restored:sumIntegers(restored),knownFulfilledNet,unknownFulfilledLines,eligibleKnown,corrections};
}
export type BonusCommand={readonly businessId:string;readonly clientId:string;readonly orderId:string;readonly orderRevision:number;readonly expectedGeneration:number;readonly opId:string;readonly kind:'confirm'|'order_change'|'correction';readonly correction?:BonusCorrection};
export type BonusTransition={readonly formatVersion:1;readonly businessId:string;readonly clientId:string;readonly orderId:string;readonly orderRevision:number;readonly generation:number;readonly opId:string;readonly kind:BonusCommand['kind'];readonly ruleId:string;readonly ruleRevision:number;readonly correction?:BonusCorrection;readonly projection:BonusProjection;readonly availableDelta:number};
export function normalizeBonusCommand(raw:unknown):BonusCommand{if(!exact(raw,['businessId','clientId','orderId','orderRevision','expectedGeneration','opId','kind',...(typeof raw==='object'&&raw!==null&&Object.hasOwn(raw,'correction')?['correction']:[])])||raw.kind!=='confirm'&&raw.kind!=='order_change'&&raw.kind!=='correction'||(raw.kind==='correction')!==Object.hasOwn(raw,'correction'))throw invalid();return {businessId:id(raw.businessId),clientId:id(raw.clientId),orderId:id(raw.orderId),orderRevision:positiveInteger(raw.orderRevision as number),expectedGeneration:amount(raw.expectedGeneration),opId:id(raw.opId),kind:raw.kind,...(raw.kind==='correction'?{correction:normalizeCorrections([raw.correction])[0]}:{})};}
function addCorrection(previous:readonly BonusCorrection[],addition:BonusCorrection|undefined):BonusCorrection[]{if(!addition)return [...previous];const rows=new Map(previous.map(c=>[c.lineId,c.quantityMilli]));rows.set(addition.lineId,sumIntegers([rows.get(addition.lineId)??0,addition.quantityMilli]));return [...rows].sort(([a],[b])=>compare(a,b)).map(([lineId,quantityMilli])=>({lineId,quantityMilli}));}
function normalizeProjection(raw:unknown):BonusProjection{if(!exact(raw,['earned','reserved','spent','released','restored','knownFulfilledNet','unknownFulfilledLines','eligibleKnown','corrections']))throw invalid();const p={earned:amount(raw.earned),reserved:amount(raw.reserved),spent:amount(raw.spent),released:amount(raw.released),restored:amount(raw.restored),knownFulfilledNet:amount(raw.knownFulfilledNet),unknownFulfilledLines:amount(raw.unknownFulfilledLines),eligibleKnown:amount(raw.eligibleKnown),corrections:normalizeCorrections(raw.corrections)};if(p.unknownFulfilledLines>1000||p.restored>p.spent||p.eligibleKnown>p.knownFulfilledNet||p.earned>p.eligibleKnown)throw invalid();sumIntegers([p.spent,p.released,p.reserved]);return p;}
const orderKey=(r:Pick<BonusTransition,'businessId'|'orderId'>)=>JSON.stringify([r.businessId,r.orderId]);const accountKey=(r:Pick<BonusTransition,'businessId'|'clientId'>)=>JSON.stringify([r.businessId,r.clientId]);
function available(p:BonusProjection):bigint{return BigInt(p.earned)-BigInt(p.reserved)-BigInt(p.spent)+BigInt(p.restored);}
function delta(prev:BonusProjection,p:BonusProjection):number{return bounded(available(p)-available(prev));}
/** Validate pure ledger structure and account conservation. Archive integration
 * must additionally replay the authoritative retained order revisions. */
export function validateBonusTransitions(raw:unknown):BonusTransition[]{
 if(!dense(raw))throw invalid();const seen=new Set<string>(),prior=new Map<string,BonusTransition>(),accounts=new Map<string,bigint>(),reservedAccounts=new Map<string,bigint>(),accountTotals=new Map<string,{earned:bigint;spent:bigint;released:bigint;restored:bigint}>();return raw.map(value=>{
  if(!exact(value,['formatVersion','businessId','clientId','orderId','orderRevision','generation','opId','kind','ruleId','ruleRevision','projection','availableDelta',...(typeof value==='object'&&value!==null&&Object.hasOwn(value,'correction')?['correction']:[])])||value.formatVersion!==1)throw invalid();
  const command=normalizeBonusCommand({businessId:value.businessId,clientId:value.clientId,orderId:value.orderId,orderRevision:value.orderRevision,expectedGeneration:value.generation,opId:value.opId,kind:value.kind,...(Object.hasOwn(value,'correction')?{correction:value.correction}:{})}),{expectedGeneration,...rest}=command,p=normalizeProjection(value.projection),row:BonusTransition={formatVersion:1,...rest,generation:expectedGeneration,ruleId:id(value.ruleId),ruleRevision:amount(value.ruleRevision),projection:p,availableDelta:signed(value.availableDelta)};
  const key=orderKey(row),account=accountKey(row),op=JSON.stringify([row.businessId,row.opId]),old=prior.get(key),before=old?.projection??zero(),balance=accounts.get(account)??0n;
  if(seen.has(op)||row.availableDelta!==delta(before,p)||!equal(p.corrections,addCorrection(before.corrections,row.correction)))throw invalid();
  if(!old){if(row.kind!=='confirm'||p.earned||p.spent||p.released||p.restored||p.knownFulfilledNet||p.eligibleKnown||p.unknownFulfilledLines||p.reserved>0&&BigInt(p.reserved)>balance)throw invalid();}
  else if(row.kind==='confirm'||row.clientId!==old.clientId||row.ruleId!==old.ruleId||row.ruleRevision!==old.ruleRevision||row.orderRevision<old.orderRevision||row.kind==='order_change'&&row.orderRevision===old.orderRevision||p.spent<before.spent||p.released<before.released||p.restored<before.restored||sumIntegers([p.spent,p.released,p.reserved])!==sumIntegers([before.spent,before.released,before.reserved])||row.kind==='order_change'&&equal(p,before)||row.kind==='correction'&&(p.spent!==before.spent||p.reserved!==before.reserved||p.released!==before.released||p.earned>before.earned||p.knownFulfilledNet>before.knownFulfilledNet||p.eligibleKnown>before.eligibleKnown||p.unknownFulfilledLines>before.unknownFulfilledLines))throw invalid();
  const next=balance+BigInt(row.availableDelta),reserved=(reservedAccounts.get(account)??0n)+BigInt(p.reserved)-BigInt(before.reserved);bounded(next);bounded(reserved);if(reserved<0n)throw invalid();const totals=accountTotals.get(account)??{earned:0n,spent:0n,released:0n,restored:0n};for(const k of ['earned','spent','released','restored'] as const){totals[k]+=BigInt(p[k])-BigInt(before[k]);if(totals[k]<0n)throw invalid();bounded(totals[k]);}accountTotals.set(account,totals);accounts.set(account,next);reservedAccounts.set(account,reserved);seen.add(op);prior.set(key,row);if(!equal(row,value))throw invalid();return row;
 });
}
export type BonusAccountSummary={readonly available:number;readonly reserved:number;readonly earned:number;readonly spent:number;readonly released:number;readonly restored:number};
export function bonusAccountSummary(raw:readonly BonusTransition[],businessId:string,clientId:string):BonusAccountSummary{const rows=validateBonusTransitions(raw),latest=new Map<string,BonusProjection>();let balance=0n;for(const r of rows)if(r.businessId===businessId&&r.clientId===clientId){balance+=BigInt(r.availableDelta);latest.set(r.orderId,r.projection);}const p=[...latest.values()];return {available:bounded(balance),reserved:sumIntegers(p.map(v=>v.reserved)),earned:sumIntegers(p.map(v=>v.earned)),spent:sumIntegers(p.map(v=>v.spent)),released:sumIntegers(p.map(v=>v.released)),restored:sumIntegers(p.map(v=>v.restored))};}
/** Plan one append, exact replay, or no movement. Generation/identity pinning
 * is checked before replay. The actual store must atomically bind this to the
 * order receipt and recheck the account's latest state. */
export function planBonusTransition(raw:readonly BonusTransition[],original:BonusCommand,order:Order,rawQuote:FrozenBonus,generation:number):{row:BonusTransition|null;replayed:boolean}{
 const rows=validateBonusTransitions(raw),command=normalizeBonusCommand(original),quote=validateFrozenBonus(rawQuote);if(command.expectedGeneration!==nonNegativeInteger(generation)||command.businessId!==order.businessId||command.clientId!==order.clientId||command.orderId!==order.id||command.orderRevision!==order.revision)throw invalid();
 const index=rows.findIndex(r=>r.businessId===command.businessId&&r.opId===command.opId),prefix=index<0?rows:rows.slice(0,index),old=[...prefix].reverse().find(r=>r.businessId===command.businessId&&r.orderId===command.orderId),before=old?.projection??zero();if(command.kind==='confirm'&&command.orderRevision!==quote.basis.orderRevision+1)throw invalid();if(command.kind!=='confirm'&&!old)throw invalid();
 const p=projectValidatedBonus(order,quote,addCorrection(before.corrections,command.correction)),{expectedGeneration,...rest}=command,row:BonusTransition={formatVersion:1,...rest,generation:expectedGeneration,ruleId:quote.rule.id,ruleRevision:quote.rule.revision,projection:p,availableDelta:delta(before,p)};
 if(index>=0){if(!equal(rows[index],row))throw Error('Операция бонусов уже записана с другими данными.');return {row:rows[index],replayed:true};}
 if(command.kind==='order_change'&&equal(p,before)){if(!old||command.orderRevision<=old.orderRevision||old.clientId!==command.clientId||old.ruleId!==quote.rule.id||old.ruleRevision!==quote.rule.revision)throw invalid();return {row:null,replayed:false};}
 validateBonusTransitions([...rows,row]);return {row,replayed:false};
}

export type SaveBonusRule={readonly expectedGeneration:number;readonly expectedRevision:number|null;readonly opId:string;readonly rule:BonusRule};
export function normalizeSaveBonusRule(raw:unknown):SaveBonusRule{if(!exact(raw,['expectedGeneration','expectedRevision','opId','rule']))throw invalid();const expectedRevision=raw.expectedRevision===null?null:amount(raw.expectedRevision),rule=normalizeBonusRule(raw.rule);if(rule.revision!==(expectedRevision===null?0:positiveInteger(expectedRevision+1)))throw invalid();return {expectedGeneration:amount(raw.expectedGeneration),expectedRevision,opId:id(raw.opId),rule};}
export function planSaveBonusRule(versions:readonly BonusRuleVersion[],command:SaveBonusRule):{row:BonusRuleVersion;replayed:boolean}{const prior=versions.find(v=>v.opId===command.opId);if(prior){if(!equal(prior.rule,command.rule))throw invalid();return {row:prior,replayed:true};}const old=latestBonusRules(versions).find(r=>r.id===command.rule.id);if((old?.revision??null)!==command.expectedRevision||old&&equal({...old,revision:command.rule.revision},command.rule)||versions.length>=LIMIT)throw Error('Бонусное правило изменилось или не содержит изменений.');return {row:{opId:command.opId,rule:command.rule},replayed:false};}
