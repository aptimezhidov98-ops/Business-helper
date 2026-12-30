import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as stock from '../packages/domain/src/stock.ts';
import {createCatalogItem} from '../packages/domain/src/catalog.ts';
const product=(unit:stock.StockUnit='kg')=>createCatalogItem({businessId:'biz',id:'sku',name:'QA',kind:'product',unit,unitCost:null,priceRule:{kind:'manual',unitPrice:null}});
const source=(unit:stock.StockUnit='kg',catalogVersion=0):stock.StockSource=>({businessId:'biz',catalogId:'sku',catalogVersion,unit});
const open=(qty:number,unit:stock.StockUnit='kg')=>stock.applyStockCommand(stock.createStockLedger(product(unit)),{businessId:'biz',catalogId:'sku',unit,opId:'open',expectedRevision:0,action:{type:'opening',quantityMilli:qty}});
const cmd=(ledger:stock.StockLedgerV2,opId:string,action:stock.StockActionV2,expectedRevision=ledger.events.length)=>stock.applyStockCommandV2(ledger,{...ledger.scope,opId,expectedRevision,action});
const mixed=(orderId:string,lines:readonly stock.StockReservationInputV2[]):stock.StockActionV2=>({type:'reserve_v2',orderId,lines});
const row=(kind:'direct'|'material',lineId:string,quantityMilli:number,unit:stock.StockUnit='kg',version=0):stock.StockReservationInputV2=>({kind,lineId,quantityMilli,source:source(unit,version)});
const direct=(orderId:string,quantityMilli:number,lineId='sell',unit:stock.StockUnit='kg'):stock.StockAction=>({type:'reserve',orderId,lines:[{lineId,quantityMilli,source:source(unit)}]});
const settle=(orderId:string,lineId:string,plannedMilli:number,actualMilli:number):stock.StockActionV2=>({type:'material_settle',orderId,lineId,plannedMilli,actualMilli});
const release=(orderId:string,all:boolean,lines:readonly {kind:'direct'|'material';lineId:string;quantityMilli:number}[]):stock.StockActionV2=>({type:'release_v2',orderId,all,lines});
const lines=(s:stock.StockLedgerV2)=>stock.stockSummaryV2(s).reservations;
const balances=(s:stock.StockLedgerV2)=>{const v=stock.stockSummaryV2(s);return [v.physicalMilli,v.reservedMilli,v.availableMilli,v.shortMilli,v.outstandingMilli];};
function material(s:stock.StockLedgerV2,orderId:string,lineId:string){const v=lines(s).find(r=>r.orderId===orderId&&r.lineId===lineId);assert.ok(v&&'kind'in v&&v.kind==='material');return v;}
test('mixed reserve shares old FIFO physical pool, stable parent IDs and aggregated repeats; V1 receipts and replay remain byte-identical',()=>{
 const original=open(5000,'piece'),action=direct('old',2000,'old','piece'),old=stock.applyStockCommand(original,{...original.scope,opId:'old',expectedRevision:1,action});
 assert.equal(old.events[1].fingerprint,'["biz","sku","piece","old",{"type":"reserve","orderId":"old","lines":[{"lineId":"old","quantityMilli":2000,"source":{"businessId":"biz","catalogId":"sku","unit":"piece","catalogVersion":0}}]}]');assert.equal(stock.stockActionFingerprintV2(old.scope,'old',action),old.events[1].fingerprint);
 const rows=[row('direct','C',1000,'piece'),row('material','B',2000,'piece'),row('material','A',3000,'piece'),row('material','A',1000,'piece')];
 let s=cmd(old,'mixed',mixed('new',rows));assert.deepEqual(s.events.slice(0,2),old.events);assert.deepEqual(lines(s).map(r=>[r.lineId,r.confirmSequence,r.reservedMilli,r.shortMilli]),[['old',2,2000,0],['A',3,3000,1000],['B',3,0,2000],['C',3,0,1000]]);
 assert.deepEqual(balances(s),[5000,5000,0,4000,9000]);assert.equal(material(s,'new','A').plannedMilli,4000);assert.equal('kind'in lines(s)[0],false);assert.equal('kind'in lines(s)[3],false);
 assert.strictEqual(cmd(s,'mixed',mixed('new',[row('material','A',4000,'piece'),row('direct','C',1000,'piece'),row('material','B',2000,'piece')]),2),s);
 assert.throws(()=>cmd(s,'mixed',mixed('new',[row('material','A',5000,'piece'),rows[1],rows[0]]),2),/операц/i);
 s=cmd(s,'intake',{type:'intake',quantityMilli:3000});assert.deepEqual(lines(s).map(r=>[r.lineId,r.reservedMilli,r.shortMilli]),[['old',2000,0],['A',4000,0],['B',2000,0],['C',0,1000]]);
 assert.deepEqual(balances(s),[8000,8000,0,1000,9000]);assert.deepEqual(stock.stockSummary(old).reservations,lines(s).slice(0,1));assert.throws(()=>stock.stockSummary(s as stock.StockLedger),/операц/i);
 assert.throws(()=>cmd(s,'another-confirm',mixed('new',[row('material','D',1000,'piece')])),/резерв|подтверж/i);
 assert.throws(()=>cmd(s,'mixed-ref',mixed('new2',[row('material','X',1000,'piece',1),row('material','X',1000,'piece',2)])));
 assert.throws(()=>cmd(s,'mixed-current-pin',mixed('new2',[row('material','X',1000,'piece',1),row('direct','Y',1000,'piece',2)])),/источник|Версия/i);
 assert.throws(()=>cmd(s,'dup-direct',mixed('new2',[row('direct','X',1000,'piece'),row('direct','X',1000,'piece')])));
 assert.throws(()=>cmd(s,'mixed-kind',mixed('new2',[row('material','X',1000,'piece'),row('direct','X',1000,'piece')])));
 assert.throws(()=>cmd(s,'foreign',mixed('new2',[{...row('material','X',1000,'piece'),source:{...source('piece'),businessId:'other'}}])));
 assert.throws(()=>cmd(s,'bad-unit',mixed('new2',[row('material','X',1000,'kg')])));
 assert.throws(()=>cmd(s,'partial-piece',mixed('new2',[row('material','X',500,'piece')])));
});
test('material production closes plan separately from actual consumption; delivery/return cannot spend it again, cancellation only releases remaining plan',()=>{
 const start=open(1000),reserved=cmd(start,'reserve',mixed('order',[row('material','parent',600)]));
 const planned=stock.plannedMaterialClosure(600,'kg',2000,0,1000);assert.equal(planned,300);
 let s=cmd(reserved,'produce',settle('order','parent',planned,320));assert.deepEqual(balances(s),[680,300,380,0,300]);
 const first=material(s,'order','parent');assert.deepEqual([first.plannedMilli,first.closedMilli,first.consumedMilli,first.cancelledMilli],[600,300,320,0]);
 assert.strictEqual(cmd(s,'produce',settle('order','parent',300,320),2),s);assert.throws(()=>cmd(s,'produce',settle('order','parent',300,321),2),/операц/i);
 for(const type of ['fulfill','return','cancel'] as const)assert.throws(()=>cmd(s,'bad-'+type,{type,orderId:'order',lineId:'parent',quantityMilli:300}),/материал|позици/i);
 assert.throws(()=>cmd(s,'old-group',{type:'cancel_all',orderId:'order',lines:[{lineId:'parent',quantityMilli:300}]}));
 assert.throws(()=>cmd(s,'too-much-plan',settle('order','parent',301,0)));
 assert.throws(()=>cmd(s,'stale',settle('order','parent',1,0),2),/верси|измен/i);
 assert.equal(stock.plannedMaterialClosure(600,'kg',2000,1000,2000),300);s=cmd(s,'cancel',release('order',true,[{kind:'material',lineId:'parent',quantityMilli:300}]));
 assert.deepEqual(balances(s),[680,0,680,0,0]);const final=material(s,'order','parent');assert.deepEqual([final.plannedMilli,final.closedMilli,final.consumedMilli,final.cancelledMilli],[600,300,320,300]);
 assert.strictEqual(cmd(s,'cancel',release('order',true,[{kind:'material',lineId:'parent',quantityMilli:300}]),3),s);
 assert.deepEqual(balances(reserved),[1000,600,400,0,600]);assert.deepEqual(start.events,[reserved.events[0]]);
});
test('corrected actual consumption cannot steal any other previously allocated line, even within own FIFO reserve',()=>{
 let s=cmd(open(6000),'mixed',mixed('order',[row('material','A',4000),row('direct','B',2000)]));
 const before=JSON.stringify(s);assert.deepEqual(lines(s).map(r=>r.reservedMilli),[4000,2000]);
 // 3 kg actual would fit A's 4 kg reserve, but after closing only 1 kg,
 // FIFO reallocates the remaining 3 kg to A and leaves B with zero.
 assert.throws(()=>cmd(s,'bad-settle',settle('order','A',1000,3000)),/резерв|друг/i);assert.equal(JSON.stringify(s),before);
 s=cmd(s,'valid',settle('order','A',3000,3000));assert.deepEqual(lines(s).map(r=>r.reservedMilli),[1000,2000]);assert.deepEqual(balances(s),[3000,3000,0,0,3000]);
 let free=cmd(open(8000),'A',mixed('A',[row('material','A',4000)]));free=cmd(free,'B',direct('B',2000,'B'));
 free=cmd(free,'extra',settle('A','A',1000,3000));assert.deepEqual(lines(free).map(r=>r.reservedMilli),[3000,2000]);assert.deepEqual(balances(free),[5000,5000,0,0,5000]);
 assert.throws(()=>cmd(free,'steal',settle('A','A',0,1)),/резерв|друг/i);
 free=cmd(free,'zero-actual',settle('A','A',1000,0));assert.deepEqual(balances(free),[5000,4000,1000,0,4000]);assert.equal(material(free,'A','A').consumedMilli,3000);
});
test('versioned release closes exactly selected planned/direct residues; old unrelated orders still cancel and direct returns still work',()=>{
 let s=cmd(open(7000),'old',direct('old',1000));s=cmd(s,'reserve',mixed('new',[row('material','A',3000),row('direct','B',2000)]));
 s=cmd(s,'deliver',{type:'fulfill',orderId:'new',lineId:'B',quantityMilli:1000});s=cmd(s,'returned',{type:'return',orderId:'new',lineId:'B',quantityMilli:1000,orderRevision:3});
 assert.equal(lines(s).find(r=>r.lineId==='B')?.outstandingMilli,1000);assert.equal(stock.stockSummaryV2(s).physicalMilli,7000);
 s=cmd(s,'old-cancel',{type:'cancel_all',orderId:'old',lines:[{lineId:'sell',quantityMilli:1000}]});
 s=cmd(s,'part-release',release('new',false,[{kind:'material',lineId:'A',quantityMilli:1000}]));assert.equal(material(s,'new','A').outstandingMilli,2000);
 assert.throws(()=>cmd(s,'wrong-kind',release('new',false,[{kind:'direct',lineId:'A',quantityMilli:1000}])));
 assert.throws(()=>cmd(s,'incomplete',release('new',true,[{kind:'material',lineId:'A',quantityMilli:2000}])));
 assert.throws(()=>cmd(s,'partial-all',release('new',true,[{kind:'material',lineId:'A',quantityMilli:1000},{kind:'direct',lineId:'B',quantityMilli:1000}])));
 s=cmd(s,'all-release',release('new',true,[{kind:'direct',lineId:'B',quantityMilli:1000},{kind:'material',lineId:'A',quantityMilli:2000}]));
 assert.deepEqual(balances(s),[7000,0,7000,0,0]);assert.equal(material(s,'new','A').cancelledMilli,3000);assert.equal(material(s,'new','A').consumedMilli,0);
 assert.strictEqual(cmd(s,'all-release',release('new',true,[{kind:'material',lineId:'A',quantityMilli:2000},{kind:'direct',lineId:'B',quantityMilli:1000}]),7),s);
});
test('approved total planned closure uses exact cumulative quantum and final remainder, never silent nonrepresentable total',()=>{
 const delta=stock.plannedMaterialClosure;
 assert.deepEqual([delta(1000,'piece',3000,0,1000),delta(1000,'piece',3000,1000,2000),delta(1000,'piece',3000,2000,3000)],[0,0,1000]);
 assert.deepEqual([delta(1001,'kg',3000,0,1000),delta(1001,'kg',3000,1000,2000),delta(1001,'kg',3000,2000,3000)],[333,334,334]);
 assert.equal(delta(1001,'kg',3000,1000,1000),0);assert.equal(delta(0,'kg',3000,0,1000),0);
 const max=Number.MAX_SAFE_INTEGER;assert.equal(delta(max,'kg',max,0,max-1),max-1);assert.equal(delta(max,'kg',max,max-1,max),1);
 for(const [plan,unit,total,before,after] of [[500,'piece',1000,0,1000],[1000,'kg',0,0,0],[1000,'kg',1000,0,1001],[1000,'kg',1000,500,499],[1000,'kg',1000,-1,500],[max+1,'kg',1000,0,1000]] as const)assert.throws(()=>delta(plan,unit,total,before,after));
});
test('explicit zero plan keeps identity, actual zero is valid, overflow and tampered records reject without mutation',()=>{
 let s=cmd(open(2000,'piece'),'zero',mixed('order',[row('material','A',0,'piece'),row('direct','B',1000,'piece')]));
 assert.equal(material(s,'order','A').plannedMilli,0);s=cmd(s,'zero-actual',settle('order','A',0,0));
 s=cmd(s,'actual',settle('order','A',0,1000));assert.equal(material(s,'order','A').consumedMilli,1000);assert.deepEqual(balances(s),[1000,1000,0,0,1000]);assert.throws(()=>cmd(s,'no-free',settle('order','A',0,1000)));
 assert.throws(()=>cmd(s,'fraction-actual',settle('order','A',0,1)));
 const max=Number.MAX_SAFE_INTEGER;let huge=cmd(open(max),'zero',mixed('order',[row('material','A',0)]));huge=cmd(huge,'consume-max',settle('order','A',0,max));huge=cmd(huge,'intake',{type:'intake',quantityMilli:max});
 const stable=JSON.stringify(huge);assert.throws(()=>cmd(huge,'overflow-actual',settle('order','A',0,1)),/предел|колич/i);assert.equal(JSON.stringify(huge),stable);
 assert.throws(()=>cmd(huge,'overflow-reserve',mixed('other',[row('material','A',max),row('material','A',1)])),/предел|колич/i);
 const corrupted={...s,events:s.events.map((e,i)=>i===1?{...e,fingerprint:'changed'}:e)};assert.throws(()=>stock.stockSummaryV2(corrupted));assert.throws(()=>cmd(s,'malformed',{...settle('order','A',0,0),unexpected:true} as unknown as stock.StockActionV2));assert.throws(()=>cmd(s,'negative',settle('order','A',0,-1)));
});

test('replay rejects a recomputed but impossible material settlement after earlier and later FIFO reservations',()=>{
 const first=cmd(open(6000),'old',direct('old',2000,'old')),reserved=cmd(first,'mixed',mixed('new',[row('material','B',3000),row('direct','C',2000)]));
 assert.deepEqual(lines(reserved).map(r=>[r.lineId,r.reservedMilli]),[['old',2000],['B',3000],['C',1000]]);
 assert.throws(()=>cmd(reserved,'bad',settle('new','B',1000,2000)),/резерв|друг/i);
 const valid=cmd(reserved,'produce',settle('new','B',2000,2000));assert.deepEqual(lines(valid).map(r=>[r.lineId,r.reservedMilli]),[['old',2000],['B',1000],['C',1000]]);
 const bad=settle('new','B',1000,2000),forged={...valid,events:valid.events.map(event=>event.opId==='produce'?{...event,action:bad,fingerprint:stock.stockActionFingerprintV2(valid.scope,'produce',bad)}:event)};
 assert.throws(()=>stock.stockSummaryV2(forged),/резерв|друг/i);assert.throws(()=>cmd(forged,'intake',{type:'intake',quantityMilli:1}),/резерв|друг/i);
});
