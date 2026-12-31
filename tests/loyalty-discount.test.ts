import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createOrder,type OrderLineInput} from '../packages/domain/src/orders.ts';
import {quoteSelectedDiscounts,normalizeDiscountRuleVersions,validateFrozenDiscount,discountBasisForOrder,discountedLineAmount,type DiscountRule,type DiscountRuleVersion} from '../packages/domain/src/loyalty-discount.ts';
const businessId='biz',day='2027-01-02';
const rule=(patch:Partial<DiscountRule>={}):DiscountRule=>({businessId,id:'ordinary',revision:0,name:'QA',active:true,kind:'ordinary',clientId:null,promoCode:null,scope:{kind:'all'},amount:{kind:'percent',basisPoints:1000},activeFrom:null,activeThrough:null,minimumKopecks:0,maxDiscountKopecks:null,order:0,stackWith:[],...patch});
const version=(r:DiscountRule):DiscountRuleVersion=>({opId:'save-'+r.id+'-'+r.revision,rule:r});
function order(lines:OrderLineInput[]=[{id:'b',label:'B',unit:'kg' as const,quantityMilli:667,unitPrice:300,unitCost:null},{id:'a',label:'A',unit:'kg' as const,quantityMilli:333,unitPrice:301,unitCost:null}]){return createOrder({businessId,id:'order',title:'QA',clientId:'client',lines});}
const quote=(o:ReturnType<typeof order>,rules:DiscountRule[],pins=rules.map(r=>({id:r.id,revision:r.revision})),promoCode:string|null=null,capKopecks:number|null=null)=>quoteSelectedDiscounts(discountBasisForOrder(o),rules.map(version),{asOfDay:day,selected:pins,promoCode,capKopecks});

test('fractional gross line amounts, percentage once on eligible sum and stable largest remainder; original prices unchanged',()=>{
 const o=order(),q=quote(o,[rule()]);assert.equal(q.grossKopecks,300);assert.equal(q.discountKopecks,30);assert.equal(q.netKopecks,270);assert.deepEqual(q.lines.map(l=>[l.lineId,l.grossKopecks,l.discountKopecks,l.netKopecks]),[['a',100,10,90],['b',200,20,180]]);assert.equal(o.lines[0].unitPrice,300);assert.deepEqual(validateFrozenDiscount(q),q);
 const tie=order([{id:'b',label:'B',unit:'kg',quantityMilli:1000,unitPrice:1,unitCost:null},{id:'a',label:'A',unit:'kg',quantityMilli:1000,unitPrice:1,unitCost:null}]);const single=quote(tie,[rule({amount:{kind:'percent',basisPoints:5000}})]);assert.deepEqual(single.lines.map(l=>l.discountKopecks),[1,0]);
});

test('seller-defined mutual stacking and declared deterministic order, per-rule and overall caps',()=>{
 const p=rule({id:'personal',kind:'personal',clientId:'client',order:1,amount:{kind:'fixed',kopecks:100},stackWith:['promo']});const promo=rule({id:'promo',kind:'promo',promoCode:'QA2027',order:2,amount:{kind:'percent',basisPoints:5000},maxDiscountKopecks:60,stackWith:['personal']});
 const q=quote(order(),[promo,p],undefined,'QA2027',140);assert.equal(q.grossKopecks,300);assert.equal(q.discountKopecks,140);assert.equal(q.netKopecks,160);assert.deepEqual(q.applied.map(r=>[r.rule.id,r.discountKopecks]),[['personal',100],['promo',40]]);assert.deepEqual(validateFrozenDiscount(q),q);
 assert.throws(()=>quote(order(),[p,{...promo,stackWith:[]}],undefined,'QA2027'),/совмест/i);
 const swapped=quote(order(),[{...p,order:3},{...promo,maxDiscountKopecks:null}],undefined,'QA2027');assert.deepEqual(swapped.applied.map(r=>r.rule.id),['promo','personal']);assert.equal(swapped.discountKopecks,250);
});

test('scope, dates inclusive and explicit client/promo/minimum/revision; archived, wrong code or ineligible not silently applied',()=>{
 const base=order(),scoped=rule({scope:{kind:'catalog',catalogIds:['sku']}});assert.throws(()=>quote(base,[scoped]));
 const linked=createOrder({businessId,id:'order',clientId:'client',lines:[{id:'a',label:'A',unit:'kg',quantityMilli:1000,unitPrice:100,unitCost:null,catalogSnapshot:{businessId,catalogId:'sku',catalogVersion:0,name:'A',unit:'kg',unitPrice:100,unitCost:null}},{id:'b',label:'B',unit:'kg',quantityMilli:1000,unitPrice:null,unitCost:null}]});
 const q=quote(linked,[{...scoped,activeFrom:day,activeThrough:day,minimumKopecks:100}]);assert.equal(q.grossKopecks,null);assert.equal(q.netKopecks,null);assert.equal(q.discountKopecks,10);assert.equal(q.lines.find(l=>l.lineId==='b')!.netKopecks,null);
 assert.throws(()=>quote(base,[rule({activeThrough:'2027-01-01'})]));assert.throws(()=>quote(base,[rule({activeFrom:'2027-01-03'})]));assert.throws(()=>quote(base,[rule({minimumKopecks:301})]));assert.throws(()=>quote(base,[rule({active:false})]));assert.throws(()=>quote(base,[rule({kind:'personal',clientId:'wrong'})]));assert.throws(()=>quote(base,[rule({kind:'promo',promoCode:'VALID'})],undefined,'WRONG'));
 const v0=rule(),v1={...v0,revision:1,amount:{kind:'fixed' as const,kopecks:20}};assert.throws(()=>quoteSelectedDiscounts(discountBasisForOrder(base),[version(v0),version(v1)],{asOfDay:day,selected:[{id:v0.id,revision:0}],promoCode:null,capKopecks:null}));assert.deepEqual(normalizeDiscountRuleVersions([version(v0),version(v1)],businessId),[version(v0),version(v1)]);assert.throws(()=>normalizeDiscountRuleVersions([version(v1)],businessId));assert.throws(()=>normalizeDiscountRuleVersions([version(v0),{opId:'other',rule:{...v0,revision:1}}],businessId));
});

test('unknown eligible base rejected, zero-price and 100% exact, oversized fixed discount capped and overflow rejected',()=>{
 const unknown=order([{id:'a',label:'A',unit:'kg',quantityMilli:1000,unitPrice:null,unitCost:null}]);assert.throws(()=>quote(unknown,[rule()]),/цен/i);
 const free=order([{id:'a',label:'A',unit:'kg',quantityMilli:1000,unitPrice:0,unitCost:null}]);const f=quote(free,[rule({amount:{kind:'fixed',kopecks:500}})]);assert.equal(f.netKopecks,0);assert.equal(f.discountKopecks,0);assert.equal(discountedLineAmount(f.lines[0],1000),0);
 const max=quote(order(),[rule({amount:{kind:'percent',basisPoints:10000}})]);assert.equal(max.netKopecks,0);assert.equal(max.discountKopecks,300);assert.equal(quote(order(),[rule({amount:{kind:'fixed',kopecks:100000}})]).discountKopecks,300);assert.equal(quote(order(),[rule({amount:{kind:'percent',basisPoints:0}})]).discountKopecks,0);
 assert.throws(()=>quote(order(),[rule({amount:{kind:'percent',basisPoints:10001}})]));assert.throws(()=>quoteSelectedDiscounts({...discountBasisForOrder(order()),lines:[{lineId:'a',quantityMilli:1000,unitPrice:Number.MAX_SAFE_INTEGER,catalogId:null},{lineId:'b',quantityMilli:1000,unitPrice:1,catalogId:null}]},[version(rule())],{asOfDay:day,selected:[{id:'ordinary',revision:0}],promoCode:null,capKopecks:null}));
});

test('frozen net partial amounts telescope and forged allocation cannot validate',()=>{
 const o=order([{id:'a',label:'A',unit:'kg',quantityMilli:1000,unitPrice:101,unitCost:null}]);const q=quote(o,[rule({amount:{kind:'fixed',kopecks:34}})]);const line=q.lines[0],at=[0,333,667,1000].map(n=>discountedLineAmount(line,n)!);assert.deepEqual(at,[0,23,44,67]);assert.equal((at[1]-at[0])+(at[2]-at[1])+(at[3]-at[2]),67);assert.ok(at.every((x,i)=>!i||x>=at[i-1]));assert.throws(()=>discountedLineAmount(line,1001));
 const changed=structuredClone(q) as any;changed.lines[0].discountKopecks++;changed.lines[0].netKopecks--;assert.throws(()=>validateFrozenDiscount(changed));assert.deepEqual(validateFrozenDiscount(q),q);
});

test('confirmed discount is frozen, prepayment/cash/cancel and partial revenue use exact net; unchanged legacy bytes',async()=>{
 const {applyOrderCommand,orderSummary,orderActionFingerprint}=await import('../packages/domain/src/orders.ts');const {quotePrepayment,prepaymentQuoteKey}=await import('../packages/domain/src/prepayment.ts');
 const draft=createOrder({businessId,id:'discounted',clientId:'client',clientSnapshot:{businessId,clientId:'client',clientRevision:0,name:'QA',prepaymentRule:{kind:'percent',basisPoints:5000}},lines:[{id:'a',label:'QA',unit:'kg',quantityMilli:1000,unitPrice:101,unitCost:50}]});
 const frozen=quote(draft,[rule({kind:'personal',clientId:'client',amount:{kind:'fixed',kopecks:34}})]),discount={quote:frozen,ruleRevision:1};
 const prepay=quotePrepayment({...draft,discount});assert.equal(prepay!.total,67);assert.equal(prepay!.amount,34);
 const confirm={businessId,orderId:draft.id,expectedRevision:0,opId:'confirm',action:{type:'confirm' as const,discount,prepayment:{kind:'agreed' as const,amount:34,dueDate:null,quoteKey:prepaymentQuoteKey(prepay!)}}};
 let o=applyOrderCommand(draft,confirm);assert.deepEqual(applyOrderCommand(o,confirm),o);assert.equal(orderSummary(o).total,67);assert.equal(o.lines[0].unitPrice,101);assert.equal(orderActionFingerprint({type:'confirm'}),'["confirm"]');
 const run=(action:Parameters<typeof applyOrderCommand>[1]['action'],id:string)=>o=applyOrderCommand(o,{businessId,orderId:o.id,expectedRevision:o.revision,opId:id,action});
 assert.throws(()=>run({type:'receive',amount:68},'too-much'));run({type:'receive',amount:67},'cash');run({type:'fulfill_line',lineId:'a',quantityMilli:333},'ship1');assert.equal(orderSummary(o).recognizedRevenue,23);run({type:'fulfill_line',lineId:'a',quantityMilli:334},'ship2');assert.equal(orderSummary(o).recognizedRevenue,44);run({type:'cancel_line',lineId:'a',quantityMilli:333},'cancel');assert.equal(orderSummary(o).total,44);assert.equal(orderSummary(o).refundDue,23);run({type:'refund',amount:23},'refund');assert.equal(orderSummary(o).netReceived,44);assert.equal(orderSummary(o).recognizedProfit,11);
 assert.throws(()=>run({type:'set_price',lineId:'a',unitPrice:102},'reprice'));assert.throws(()=>run({type:'set_details',title:'QA',notes:'',dueDate:null,clientId:null,clientSnapshot:null},'reclient'));assert.deepEqual(o.discount,discount);
});
