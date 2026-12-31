import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createCatalogItem} from '../packages/domain/src/catalog.ts';
import {createStockLedger,applyStockCommand,stockSummary,type StockLedger,type StockAction,type StockSource,type StockUnit} from '../packages/domain/src/stock.ts';
const product=(unit:StockUnit='piece')=>createCatalogItem({businessId:'biz',id:'sku',name:'QA',kind:'product',unit,unitCost:null,priceRule:{kind:'manual',unitPrice:null}});
const source=(unit:StockUnit='piece'):StockSource=>({businessId:'biz',catalogId:'sku',catalogVersion:0,unit});
const command=(ledger:StockLedger,opId:string,action:StockAction,expectedRevision=ledger.events.length)=>applyStockCommand(ledger,{...ledger.scope,opId,expectedRevision,action});
const open=(qty:number,unit:StockUnit='piece')=>command(createStockLedger(product(unit)),'open',{type:'opening',quantityMilli:qty});
const reserve=(orderId:string,qty:number,lineId='line',unit:StockUnit='piece'):StockAction=>({type:'reserve',orderId,lines:[{lineId,quantityMilli:qty,source:source(unit)}]});
const lineAction=(type:'fulfill'|'cancel'|'return',orderId:string,qty:number,lineId='line'):StockAction=>({type,orderId,lineId,quantityMilli:qty});
const balance=(ledger:StockLedger)=>{const s=stockSummary(ledger);return [s.physicalMilli,s.reservedMilli,s.availableMilli,s.shortMilli,s.outstandingMilli];};
test('10 confirmed/reserved; physical use only on fulfill4, cancel6 releases reserve, exact retries do not duplicate',()=>{
 let s=open(10000);assert.deepEqual(balance(s),[10000,0,10000,0,0]);
 s=command(s,'confirm',reserve('order',10000));assert.deepEqual(balance(s),[10000,10000,0,0,10000]);
 const confirmed=s;
 s=command(s,'fulfill',lineAction('fulfill','order',4000));assert.deepEqual(balance(s),[6000,6000,0,0,6000]);
 s=command(s,'cancel',lineAction('cancel','order',6000));assert.deepEqual(balance(s),[6000,0,6000,0,0]);
 assert.strictEqual(command(s,'confirm',reserve('order',10000),1),s);
 assert.strictEqual(command(s,'fulfill',lineAction('fulfill','order',4000),confirmed.events.length),s);
 assert.strictEqual(command(s,'cancel',lineAction('cancel','order',6000),3),s);
 assert.throws(()=>command(s,'fulfill',lineAction('fulfill','order',1000),2),/операц/i);
 assert.throws(()=>command(s,'later',lineAction('fulfill','order',1000),2),/верси|измен/i);
 assert.equal(s.events.length,4);assert.deepEqual(balance(confirmed),[10000,10000,0,0,10000]);
 const r=stockSummary(s).reservations[0];assert.equal(r.fulfilledMilli,4000);assert.equal(r.cancelledMilli,6000);assert.equal(r.returnedMilli,0);
});
test('FIFO shortage 5 and two demand4: reserve5 short3, intake2 covers FIFO, cancellation reassigns without physical movement',()=>{
 let s=open(5000);s=command(s,'first',reserve('first',4000));s=command(s,'second',reserve('second',4000));
 assert.deepEqual(balance(s),[5000,5000,0,3000,8000]);
 assert.deepEqual(stockSummary(s).reservations.map(r=>[r.orderId,r.confirmSequence,r.reservedMilli,r.shortMilli]),[['first',2,4000,0],['second',3,1000,3000]]);
 assert.throws(()=>command(s,'overfill',lineAction('fulfill','second',2000)),/резерв|остат/i);
 s=command(s,'intake',{type:'intake',quantityMilli:2000});assert.deepEqual(balance(s),[7000,7000,0,1000,8000]);
 assert.deepEqual(stockSummary(s).reservations.map(r=>[r.orderId,r.confirmSequence,r.reservedMilli,r.shortMilli]),[['first',2,4000,0],['second',3,3000,1000]]);
 s=command(s,'cancel-first',lineAction('cancel','first',4000));assert.deepEqual(balance(s),[7000,4000,3000,0,4000]);
 assert.deepEqual(stockSummary(s).reservations.map(r=>[r.orderId,r.confirmSequence,r.reservedMilli,r.shortMilli]),[['first',2,0,0],['second',3,4000,0]]);
});
test('same-confirmation FIFO line IDs resolve ties deterministically; later reserve for same order or unknown line rejected',()=>{
 let s=open(5000);const a={lineId:'a',source:source(),quantityMilli:4000},z={lineId:'z',source:source(),quantityMilli:4000};
 s=command(s,'confirm',{type:'reserve',orderId:'order',lines:[z,a]});
 assert.deepEqual(stockSummary(s).reservations.map(r=>[r.lineId,r.confirmSequence,r.reservedMilli,r.shortMilli]),[['a',2,4000,0],['z',2,1000,3000]]);
 assert.strictEqual(command(s,'confirm',{type:'reserve',orderId:'order',lines:[a,z]},1),s);
 assert.throws(()=>command(s,'confirm-late',reserve('order',1000,'new-line')),/резерв|подтверж/i);
 assert.throws(()=>command(s,'unknown',lineAction('cancel','missing',1000)));
 assert.throws(()=>command(s,'unknown2',lineAction('return','order',1000,'missing')));
 assert.throws(()=>command(s,'duplicate-line',{type:'reserve',orderId:'other',lines:[a,a]}));
});
test('physical writeoff and explicit counted adjustment preserve commitments and recompute FIFO; return only fulfilled quantity, never a cash refund',()=>{
 let s=open(5000);s=command(s,'c1',reserve('first',4000));s=command(s,'c2',reserve('second',4000));
 s=command(s,'writeoff',{type:'writeoff',quantityMilli:2000});assert.deepEqual(balance(s),[3000,3000,0,5000,8000]);
 assert.deepEqual(stockSummary(s).reservations.map(r=>r.reservedMilli),[3000,0]);
 s=command(s,'count',{type:'adjust',physicalMilli:9000});assert.deepEqual(balance(s),[9000,8000,1000,0,8000]);
 s=command(s,'deliver',lineAction('fulfill','second',4000));assert.deepEqual(balance(s),[5000,4000,1000,0,4000]);
 assert.throws(()=>command(s,'unfulfilled-return',lineAction('return','first',1000)),/возврат/i);
 s=command(s,'stock-return',lineAction('return','second',2000));assert.deepEqual(balance(s),[7000,4000,3000,0,4000]);
 const delivered=stockSummary(s).reservations[1];assert.equal(delivered.fulfilledMilli,4000);assert.equal(delivered.returnedMilli,2000);assert.equal(delivered.outstandingMilli,0);
 assert.strictEqual(command(s,'stock-return',lineAction('return','second',2000),6),s);
 assert.throws(()=>command(s,'too-many-returned',lineAction('return','second',3000)),/возврат/i);
 assert.throws(()=>command(s,'refund-cash',{type:'refund',amount:1000} as unknown as StockAction),/операц/i);
 assert.throws(()=>command(s,'too-large-writeoff',{type:'writeoff',quantityMilli:8000}));
 assert.throws(()=>command(s,'bad-adjust',{type:'adjust',physicalMilli:-1}));
});
test('explicit opening and physical product only; safe quantity, stock scope and immutable snapshot validation',()=>{
 const empty=createStockLedger(product());
 assert.throws(()=>stockSummary(empty),/началь|остат/i);assert.throws(()=>command(empty,'reserve-before-open',reserve('o',1000)));
 const zero=command(empty,'zero',{type:'opening',quantityMilli:0});assert.deepEqual(balance(zero),[0,0,0,0,0]);
 assert.throws(()=>command(zero,'reopen',{type:'opening',quantityMilli:1000}));
 assert.throws(()=>createStockLedger({...product(),kind:'recipe'}));assert.throws(()=>createStockLedger({...product(),kind:'kit'}));assert.throws(()=>createStockLedger({...product(),kind:'service',unit:'service'}));assert.throws(()=>createStockLedger({...product(),unit:'hour'}));
 assert.throws(()=>open(1));assert.throws(()=>command(zero,'fraction',{type:'intake',quantityMilli:500}));
 assert.throws(()=>command(zero,'nonint',{type:'intake',quantityMilli:1.5}));
 assert.throws(()=>applyStockCommand(zero,{...zero.scope,businessId:'other',opId:'bad',expectedRevision:1,action:{type:'intake',quantityMilli:1000}}));
 assert.throws(()=>applyStockCommand(zero,{...zero.scope,catalogId:'other',opId:'bad',expectedRevision:1,action:{type:'intake',quantityMilli:1000}}));
 assert.throws(()=>applyStockCommand(zero,{...zero.scope,unit:'kg',opId:'bad',expectedRevision:1,action:{type:'intake',quantityMilli:1000}}));
 for(const incorrect of [{...source(),businessId:'other'},{...source(),catalogId:'other'},{...source(),unit:'kg' as const},{...source(),catalogVersion:-1}]){
  assert.throws(()=>command(zero,'bad-source',{type:'reserve',orderId:'order',lines:[{lineId:'line',quantityMilli:1000,source:incorrect}]}));
 }
 assert.throws(()=>command(zero,'unknown-source',{type:'reserve',orderId:'order',lines:[{lineId:'line',quantityMilli:1000}]} as unknown as StockAction));
 const kg=open(1250,'kg');assert.deepEqual(balance(command(kg,'kg-intake',{type:'intake',quantityMilli:750})),[2000,0,2000,0,0]);
});
test('safe integer overflow rejected for physical and outstanding demand; normalized events are detached and tampered history rejected',()=>{
 const max=Number.MAX_SAFE_INTEGER,large=open(max,'kg');
 assert.throws(()=>command(large,'overflow',{type:'intake',quantityMilli:1}),/предел|колич/i);
 let s=open(0,'kg');s=command(s,'maximum-demand',reserve('big',max,'line','kg'));
 assert.deepEqual(balance(s),[0,0,0,max,max]);
 assert.throws(()=>command(s,'overflow-demand',reserve('other',1,'line','kg')),/предел|колич/i);
 const mutable={type:'reserve' as const,orderId:'order',lines:[{lineId:'line',quantityMilli:1000,source:source()}]};
 const original=open(1000),reserved=command(original,'confirm',mutable);
 mutable.lines[0].quantityMilli=2000;
 assert.deepEqual(balance(reserved),[1000,1000,0,0,1000]);assert.deepEqual(balance(original),[1000,0,1000,0,0]);
 const tampered={...reserved,events:reserved.events.map((event,i)=>i===1?{...event,fingerprint:'changed'}:event)};
 assert.throws(()=>stockSummary(tampered));assert.throws(()=>applyStockCommand(tampered,{...reserved.scope,opId:'confirm',expectedRevision:1,action:reserve('order',1000)}));
});
test('changing a saved operation ID without its fingerprint cannot permit a duplicate intake',()=>{
 const action:StockAction={type:'intake',quantityMilli:5000};
 const stocked=command(open(10000),'intake-receipt',action);
 assert.deepEqual(balance(stocked),[15000,0,15000,0,0]);
 assert.strictEqual(command(stocked,'intake-receipt',action,1),stocked);
 const inconsistent={...stocked,events:stocked.events.map(event=>event.opId==='intake-receipt'?{...event,opId:'different-receipt'}:event)};
 assert.throws(()=>stockSummary(inconsistent),/история.*согласована/i);
 assert.throws(()=>command(inconsistent,'intake-receipt',action,2),/история.*согласована/i);
});
