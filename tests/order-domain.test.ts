import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseMoney, parseQuantity, formatMoney, lineAmount, priceFromMarkup, priceFromProfit, allocateDiscount, massInGrams } from '../packages/domain/src/money.ts';
import { createOrder, applyOrderCommand, orderSummary, businessSummary, type Order, type OrderAction } from '../packages/domain/src/orders.ts';

const line = (quantityMilli=1000, unitPrice:number|null=300000, unitCost:number|null=120000) => ({ id:'line1', label:'Товар', unit:'piece' as const, quantityMilli, unitPrice, unitCost });
const order = (lines=[line()], id='one', clientId:string|null=null) => createOrder({ businessId:'biz', id, clientId, lines });
function command(o:Order, opId:string, action:OrderAction, expectedRevision=o.revision){return applyOrderCommand(o,{businessId:o.businessId,orderId:o.id,opId,expectedRevision,action});}
test('exact kopecks, fixed quantities, and formatted Russian amounts',()=>{
 assert.equal(parseMoney('1 200,50'),120050);
 assert.equal(parseMoney('0.01'),1);
 assert.equal(formatMoney(120050),'1 200,50 ₽');
 assert.equal(formatMoney(-5000),'−50,00 ₽');
 assert.equal(parseQuantity('8,015'),8015);
 assert.equal(massInGrams('8','kg')-massInGrams('15','g'),7985);
 assert.equal(lineAmount(999,500),500);
 assert.throws(()=>parseMoney('2.001'));
 assert.throws(()=>parseMoney('-1'));
 assert.throws(()=>parseMoney('1e3'));
 assert.throws(()=>parseQuantity('0'));
 assert.throws(()=>lineAmount(Number.MAX_SAFE_INTEGER,2000));
});
test('markup and desired profit use exact cost; discount allocation preserves exact cents',()=>{
 assert.equal(priceFromMarkup(120000,2000),144000);
 assert.equal(priceFromProfit(120000,10000),130000);
 const d=allocateDiscount([10000,10000,10000],10000);
 assert.deepEqual(d,[3334,3333,3333]);
 assert.equal(d.reduce((a,b)=>a+b,0),10000);
 assert.throws(()=>allocateDiscount([100],101));
});
test('manual draft without client; confirmation and manual advance with idempotent retry',()=>{
 let o=order();
 assert.equal(o.status,'draft');assert.equal(o.clientId,null);assert.equal(orderSummary(o).remainingDue,300000);
 o=command(o,'confirm',{type:'confirm'});
 const paid=command(o,'advance',{type:'receive',amount:100000});
 const s=orderSummary(paid);
 assert.deepEqual({total:s.total,received:s.received,remaining:s.remainingDue,refund:s.refundDue},{total:300000,received:100000,remaining:200000,refund:0});
 assert.strictEqual(command(paid,'advance',{type:'receive',amount:100000},o.revision),paid);
 assert.throws(()=>command(paid,'advance',{type:'receive',amount:50000},o.revision),/операц/i);
 assert.throws(()=>command(paid,'new',{type:'receive',amount:50000},o.revision),/верси|измен/i);
});
test('cancellation keeps actual payment, distinguishes other customer debt and actual refund',()=>{
 let o=command(order(),'c',{type:'confirm'});
 o=command(o,'p',{type:'receive',amount:100000});
 o=command(o,'cancel',{type:'cancel_all'});
 assert.equal(o.status,'cancelled');
 assert.equal(orderSummary(o).refundDue,100000);
 let other=command(order([line(1000,920000)],'other','otherclient'),'c',{type:'confirm'});
 const summary=businessSummary([o,other]);
 assert.equal(summary.received,100000);assert.equal(summary.remainingDue,920000);assert.equal(summary.refundDue,100000);
 o=command(o,'refund',{type:'refund',amount:100000});
 assert.equal(orderSummary(o).received,100000);
 assert.equal(orderSummary(o).refunded,100000);
 assert.equal(orderSummary(o).refundDue,0);
 assert.throws(()=>command(o,'refund2',{type:'refund',amount:1}));
});
test('partial completion and cancellation: 10 × 100 paid 500, deliver 4 and cancel 6 yields 400 and refund 100',()=>{
 let o=command(order([line(10000,10000,5000)]),'c',{type:'confirm'});
 o=command(o,'pay',{type:'receive',amount:50000});
 o=command(o,'deliver',{type:'fulfill_line',lineId:'line1',quantityMilli:4000});
 o=command(o,'cancel',{type:'cancel_line',lineId:'line1',quantityMilli:6000});
 assert.equal(o.status,'partially_completed');
 const s=orderSummary(o);
 assert.equal(s.total,40000);assert.equal(s.received,50000);assert.equal(s.refundDue,10000);
 assert.equal(o.lines[0].fulfilledMilli,4000);assert.equal(o.lines[0].cancelledMilli,6000);
 assert.equal(s.recognizedRevenue,40000);assert.equal(s.recognizedCost,20000);
 assert.strictEqual(command(o,'deliver',{type:'fulfill_line',lineId:'line1',quantityMilli:4000},2),o);
 assert.throws(()=>command(o,'extra',{type:'fulfill_line',lineId:'line1',quantityMilli:1000}));
});
test('unknown price/cost is not converted into zero; no payment on unknown price',()=>{
 let o=command(order([line(1000,null,null)]),'c',{type:'confirm'});
 assert.equal(orderSummary(o).total,null);assert.equal(orderSummary(o).remainingDue,null);
 assert.throws(()=>command(o,'pay',{type:'receive',amount:2000}),/цен|сумм/i);
 o=command(o,'price',{type:'set_price',lineId:'line1',unitPrice:160000});
 o=command(o,'finish',{type:'fulfill_line',lineId:'line1',quantityMilli:1000});
 const s=orderSummary(o);
 assert.equal(s.recognizedRevenue,160000);assert.equal(s.recognizedCost,null);assert.equal(s.recognizedProfit,null);
});
test('price reduction below actual received amount creates refund obligation without rewriting old payment',()=>{
 let o=command(order(),'c',{type:'confirm'});
 o=command(o,'p',{type:'receive',amount:200000});
 const previous=o.payments;
 o=command(o,'price',{type:'set_price',lineId:'line1',unitPrice:180000});
 assert.deepEqual(o.payments,previous);assert.equal(orderSummary(o).refundDue,20000);
 assert.throws(()=>command(o,'bad',{type:'refund',amount:20001}));
});
test('rejects invalid quantities, duplicate line IDs, cross-business commands and overpayments',()=>{
 assert.throws(()=>order([line(0)]));assert.throws(()=>order([line(),line()]));
 const o=command(order(),'c',{type:'confirm'});
 assert.throws(()=>applyOrderCommand(o,{businessId:'other',orderId:o.id,opId:'bad',expectedRevision:o.revision,action:{type:'receive',amount:100}}),/бизнес/i);
 assert.throws(()=>command(o,'over',{type:'receive',amount:300001}));
 assert.throws(()=>command(o,'badquantity',{type:'fulfill_line',lineId:'line1',quantityMilli:1}));
 assert.throws(()=>command(o,'badcancel',{type:'cancel_line',lineId:'line1',quantityMilli:2000}));
 assert.equal(o.payments.length,0);
});
test('draft price is a quote, not bookable debt; historical execution price cannot be silently changed',()=>{
 const draft=order();
 assert.throws(()=>command(draft,'pay',{type:'receive',amount:100}));
 assert.equal(businessSummary([draft]).remainingDue,0);
 const confirmed=command(draft,'c',{type:'confirm'});
 const completed=command(confirmed,'done',{type:'fulfill_line',lineId:'line1',quantityMilli:1000});
 assert.throws(()=>command(completed,'price',{type:'set_price',lineId:'line1',unitPrice:1}),/историческ/i);
 assert.equal(orderSummary(completed).recognizedRevenue,300000);
 assert.equal(orderSummary(completed).recognizedProfit,180000);
});
test('unknown-price orders reported separately, never counted as exact zero; no duplicate business summaries',()=>{
 const o=command(order([line(1000,null,null)]),'confirm',{type:'confirm'});
 assert.equal(businessSummary([o]).unknownPriceOrders,1);
 assert.throws(()=>businessSummary([o,o]),/повтор/i);
 assert.throws(()=>businessSummary([o,{...o,businessId:'other',id:'two'}]),/бизнес/i);
});
test('fulfilled unpriced service can resolve its first agreed price and settle, without later rewriting history',()=>{
 let o=command(order([line(1000,null,null)]),'confirm',{type:'confirm'});
 o=command(o,'done',{type:'fulfill_line',lineId:'line1',quantityMilli:1000});
 assert.equal(o.status,'completed');assert.equal(orderSummary(o).total,null);
 o=command(o,'quote',{type:'set_price',lineId:'line1',unitPrice:120000});
 assert.equal(orderSummary(o).recognizedRevenue,120000);
 o=command(o,'receive',{type:'receive',amount:120000});
 assert.equal(orderSummary(o).remainingDue,0);
 assert.throws(()=>command(o,'rewrite',{type:'set_price',lineId:'line1',unitPrice:100000}),/историческ/i);
});
test('business totals distinguish exact totals from a known subtotal when an order is unpriced',()=>{
 const unknown=command(order([line(1000,null,null)]),'confirm',{type:'confirm'});
 const known=command(order([line(1000,920000)],'other'),'confirm',{type:'confirm'});
 const combined=businessSummary([unknown,known]);
 assert.equal(combined.remainingDue,null);assert.equal(combined.refundDue,null);
 assert.equal(combined.knownRemainingDue,920000);assert.equal(combined.knownRefundDue,0);
 assert.equal(combined.unknownPriceOrders,1);
});
test('known line amounts must not overflow even when another line price is unknown',()=>{
 const huge={...line(1000,Number.MAX_SAFE_INTEGER),id:'huge'};
 const one={...line(1000,1),id:'small'};
 const unknown={...line(1000,null),id:'unknown'};
 for(const lines of [[unknown,huge,one],[huge,one,unknown]]){
  assert.throws(()=>order(lines),/предел/);
 }
});
test('order metadata is stable, draft edits preserve identity, confirmed lines cannot be silently replaced',()=>{
 const o=createOrder({businessId:'biz',id:'meta',title:'Торт на праздник',dueDate:'2027-01-03',notes:'Без орехов',createdAt:'2026-12-28T18:00:00.000Z',lines:[line()]});
 assert.equal(o.title,'Торт на праздник');assert.equal(o.dueDate,'2027-01-03');assert.equal(o.notes,'Без орехов');
 assert.throws(()=>createOrder({businessId:'biz',id:'bad',dueDate:'2027-02-30',lines:[line()]}),/дат/i);
 const edited=command(o,'edit',{type:'replace_draft',title:'Торт 2',dueDate:'2027-01-04',notes:'Украшение',clientId:null,lines:[line(1000,200000)]});
 assert.equal(edited.id,o.id);assert.equal(orderSummary(edited).total,200000);
 const confirmed=command(edited,'c',{type:'confirm'});
 assert.throws(()=>command(confirmed,'bad',{type:'replace_draft',title:'Торт',dueDate:null,notes:'',clientId:null,lines:[line()]}));
 let paid=command(confirmed,'pay',{type:'receive',amount:100000});
 paid=command(paid,'meta',{type:'set_details',title:'Торт 3',dueDate:null,notes:'Перенос',clientId:'client1'});
 assert.equal(paid.title,'Торт 3');assert.equal(paid.clientId,'client1');assert.equal(orderSummary(paid).received,100000);
});
