import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createCatalogItem,updateCatalogItem,calculatePrice,type CatalogItem,type PriceRule} from '../packages/domain/src/catalog.ts';
import type {Unit} from '../packages/domain/src/orders.ts';
import {massInGrams,roundRatioHalfUp} from '../packages/domain/src/money.ts';
import {calculateCosting,type CostingInput,type CostingLineInput} from '../packages/domain/src/costing.ts';
const q=(quantityMilli:number,unit:Unit='piece')=>({quantityMilli,unit});
const line=(id:string,amount:number|null,quantityMilli=1000,unit:Unit='piece',basisMilli=1000,basisUnit:Unit=unit,category:CostingLineInput['category']='material'):CostingLineInput=>({id,label:id,category,consumed:q(quantityMilli,unit),rate:{kind:'manual',amount,basis:q(basisMilli,basisUnit)}});
const base=(lines:readonly CostingLineInput[],patch:Partial<CostingInput>={}):CostingInput=>({businessId:'biz',id:'recipe',revision:2,name:'QA рецепт',kind:'recipe',output:q(1000),lines,overhead:{kind:'fixed',amount:0},priceRule:{kind:'manual',unitPrice:null},...patch});
const catalog=(patch:Partial<Parameters<typeof createCatalogItem>[0]>={}):CatalogItem=>createCatalogItem({businessId:'biz',id:'sku',name:'QA товар',kind:'product',unit:'kg',unitCost:8000,priceRule:{kind:'manual',unitPrice:90000},...patch});
const fromCatalog=(item:CatalogItem,quantityMilli:number,unit:Unit='g'):CostingLineInput=>({id:'catalog-row',label:'QA',category:'material',consumed:q(quantityMilli,unit),rate:{kind:'catalog',item}});

test('compatible kg/g exact consumption uses package basis, not whole-pack purchase or retail price',()=>{
 const s=calculateCosting(base([line('g',8000,250000,'g',1000,'kg'),line('kg',8000,250,'kg',1000,'kg'),line('reverse',8000,250,'kg',1000000,'g'),line('eight-kg-basis',80000,15000,'g',8000,'kg')]));
 assert.deepEqual(s.lines.map(l=>l.cost),[2000,2000,2000,150]);assert.equal(s.result.direct.amount,6150);assert.equal(s.result.batch.amount,6150);assert.equal(massInGrams('8','kg')-massInGrams('15','g'),7985);
 const source=catalog(),c=calculateCosting(base([fromCatalog(source,250000)]));assert.equal(c.lines[0].cost,2000);assert.equal(c.lines[0].rate.amount,8000);assert.deepEqual(c.lines[0].rate.basis,q(1000,'kg'));assert.equal(c.result.unitCost,2000);
 const service=catalog({kind:'service',unit:'hour',unitCost:40000,priceRule:{kind:'manual',unitPrice:99999}});const labor=calculateCosting(base([{...fromCatalog(service,750,'hour'),category:'labor'}],{kind:'kit'}));assert.equal(labor.lines[0].cost,30000);assert.equal(labor.kind,'kit');
});
test('each row rounds once, overhead rounds once, output unit rounding never overwrites batch total',()=>{
 const s=calculateCosting(base([line('a',1,500,'kg'),line('b',1,500,'kg'),line('pack',0,1000,'piece',1000,'piece','packaging')],{output:q(3000),overhead:{kind:'percent',basisPoints:2500}}));
 assert.deepEqual(s.lines.map(l=>l.cost),[1,1,0]);assert.deepEqual(s.result.direct,{amount:2,knownSubtotal:2,unknownCount:0});assert.equal(s.result.overheadCost,1);assert.deepEqual(s.result.batch,{amount:3,knownSubtotal:3,unknownCount:0});assert.equal(s.result.unitCost,1);
 const yieldRounded=calculateCosting(base([line('a',1,500,'kg'),line('b',1,500,'kg')],{output:q(3000)}));assert.equal(yieldRounded.result.batch.amount,2);assert.equal(yieldRounded.result.unitCost,1);assert.notEqual(yieldRounded.result.unitCost!*3,yieldRounded.result.batch.amount);
 assert.equal(roundRatioHalfUp(1n,2n),1);assert.equal(roundRatioHalfUp(-1n,2n),-1);assert.equal(roundRatioHalfUp(1n,3n),0);assert.equal(roundRatioHalfUp(2n,3n),1);assert.equal(Object.is(roundRatioHalfUp(-1n,3n),-0),false);
});
test('known zero differs from null and unknown percent overhead never guesses from a partial direct subtotal',()=>{
 const rows=[line('known',120000),line('zero',0),line('unknown',null)];const pct=calculateCosting(base(rows,{overhead:{kind:'percent',basisPoints:2000},priceRule:{kind:'manual',unitPrice:160000}}));
 assert.deepEqual(pct.result.direct,{amount:null,knownSubtotal:120000,unknownCount:1});assert.equal(pct.result.overheadCost,null);assert.deepEqual(pct.result.batch,{amount:null,knownSubtotal:120000,unknownCount:2});assert.equal(pct.result.unitCost,null);assert.equal(pct.result.unitPrice,160000);assert.equal(pct.result.unitProfit,null);assert.equal(pct.result.marginBasisPoints,null);
 const fixed=calculateCosting(base(rows,{overhead:{kind:'fixed',amount:10000},priceRule:{kind:'markup',basisPoints:2000}}));assert.deepEqual(fixed.result.batch,{amount:null,knownSubtotal:130000,unknownCount:1});assert.equal(fixed.result.unitPrice,null);assert.equal(calculateCosting(base(rows,{overhead:{kind:'percent',basisPoints:0}})).result.overheadCost,null);assert.equal(calculateCosting(base([line('zero',0)],{overhead:{kind:'fixed',amount:null}})).result.batch.amount,null);
 const zero=calculateCosting(base([line('zero',0)],{overhead:{kind:'percent',basisPoints:2000},priceRule:{kind:'manual',unitPrice:500}}));assert.equal(zero.result.batch.amount,0);assert.equal(zero.result.unitCost,0);assert.equal(zero.result.unitPrice,500);assert.equal(zero.result.unitProfit,500);assert.equal(zero.result.markupBasisPoints,null);assert.equal(zero.result.marginBasisPoints,10000);
});
test('three existing price rules use per-output cost; achieved markup and margin are signed distinct ratios',()=>{
 const s=(priceRule:PriceRule)=>calculateCosting(base([line('direct',100000)],{overhead:{kind:'percent',basisPoints:2000},priceRule}));const markup=s({kind:'markup',basisPoints:2000}),fixed=s({kind:'fixed_profit',profit:10000}),manual=s({kind:'manual',unitPrice:160000});
 assert.equal(markup.result.batch.amount,120000);assert.deepEqual([markup.result.unitPrice,fixed.result.unitPrice,manual.result.unitPrice],[144000,130000,160000]);assert.deepEqual([markup.result.unitProfit,markup.result.markupBasisPoints,markup.result.marginBasisPoints],[24000,2000,1667]);assert.deepEqual([manual.result.unitProfit,manual.result.markupBasisPoints,manual.result.marginBasisPoints],[40000,3333,2500]);
 const loss=s({kind:'manual',unitPrice:100000});assert.deepEqual([loss.result.unitProfit,loss.result.markupBasisPoints,loss.result.marginBasisPoints],[-20000,-1667,-2000]);const free=s({kind:'manual',unitPrice:0});assert.deepEqual([free.result.unitProfit,free.result.markupBasisPoints,free.result.marginBasisPoints],[-120000,-10000,null]);
 const perUnit=calculateCosting(base([line('direct',120000)],{output:q(2000),priceRule:{kind:'fixed_profit',profit:10000}}));assert.deepEqual([perUnit.result.batch.amount,perUnit.result.unitCost,perUnit.result.unitPrice],[120000,60000,70000]);
});
test('catalog source is a detached, versioned, immutable unit-cost snapshot; unknown cost not replaced by retail',()=>{
 const item=catalog(),input=base([fromCatalog(item,250000)]),s=calculateCosting(input);const rate=s.lines[0].rate;assert.equal(s.formatVersion,1);assert.equal(s.revision,2);assert.equal(rate.kind,'catalog');if(rate.kind==='catalog'){assert.equal(rate.source.catalogVersion,0);assert.equal(rate.source.catalogId,item.id);assert.equal(rate.source.unitPrice,90000);assert.equal(rate.sourceKind,'product');assert.ok(Object.isFrozen(rate.source));}
 const later=updateCatalogItem(item,0,{unitCost:16000,name:'QA новый'});assert.equal(calculateCosting(base([fromCatalog(later,250000)],{revision:3})).result.unitCost,4000);assert.equal(s.result.unitCost,2000);assert.ok(Object.isFrozen(s)&&Object.isFrozen(s.lines)&&Object.isFrozen(s.lines[0])&&Object.isFrozen(s.output)&&Object.isFrozen(rate)&&Object.isFrozen(rate.basis)&&Object.isFrozen(s.result.batch)&&Object.isFrozen(s.priceRule));assert.throws(()=>{(s.lines[0].rate as {amount:number}).amount=0;});
 const source=fromCatalog(catalog({unitCost:null}),1000000);const unknown=calculateCosting(base([source],{priceRule:{kind:'manual',unitPrice:1000}}));assert.equal(unknown.lines[0].cost,null);assert.equal(unknown.result.unitPrice,1000);assert.equal(unknown.result.unitProfit,null);
 assert.deepEqual(JSON.parse(JSON.stringify(s)),s);
});
test('rejects invalid quantities, units, duplicate IDs, foreign/inactive/nested sources, malformed rates/rules and overflow',()=>{
 for(const row of [line('zero',100,0),line('fraction-piece',100,500),line('fraction-service',100,1000,'service',500,'service'),line('zero-basis',100,1000,'kg',0,'kg'),line('density',null,1000,'kg',1000,'liter'),line('time',100,1000,'hour',1000,'service'),line('negative',-1),line('unsafe',Number.MAX_SAFE_INTEGER+1)])assert.throws(()=>calculateCosting(base([row])));
 assert.throws(()=>calculateCosting(base([line('duplicate',1),line('duplicate',2)])),/повтор/i);assert.throws(()=>calculateCosting(base([fromCatalog(catalog({businessId:'foreign'}),1000,'kg')])),/бизнес/i);assert.throws(()=>calculateCosting(base([fromCatalog(catalog({active:false}),1000,'kg')])));for(const kind of ['recipe','kit'] as const)assert.throws(()=>calculateCosting(base([fromCatalog(catalog({kind}),1000,'kg')])));
 assert.throws(()=>calculateCosting(base([fromCatalog({...catalog(),unitPrice:1},1000,'kg')])));assert.throws(()=>calculateCosting(base([{...line('extra',1),nested:[]} as CostingLineInput])));assert.throws(()=>calculateCosting(base([line('a',1)],{output:q(500,'piece')})));assert.throws(()=>calculateCosting(base([line('a',1)],{overhead:{kind:'percent',basisPoints:-1}})));assert.throws(()=>calculateCosting(base([line('a',1)],{priceRule:{kind:'manual',unitPrice:-1}})));assert.throws(()=>calculateCosting(base([])));assert.throws(()=>calculateCosting(base(Array(2) as CostingLineInput[])));
 const max=Number.MAX_SAFE_INTEGER;for(const x of [base([line('row',max,2000)]),base([line('a',max),line('b',1)]),base([line('a',max)],{overhead:{kind:'fixed',amount:1}}),base([line('a',max)],{output:q(1,'kg')}),base([line('a',max)],{overhead:{kind:'percent',basisPoints:10001}}),base([line('a',1)],{priceRule:{kind:'manual',unitPrice:max}})])assert.throws(()=>calculateCosting(x),/предел/i);
 assert.throws(()=>roundRatioHalfUp(1n,0n));assert.throws(()=>roundRatioHalfUp(BigInt(max)+1n,1n),/предел/i);
});


test('exported shared pricing still rejects an invalid cost even with a manual price; manual input detaches',()=>{
 assert.throws(()=>calculatePrice(-1,{kind:'manual',unitPrice:0}));assert.throws(()=>calculatePrice(Number.MAX_SAFE_INTEGER+1,{kind:'manual',unitPrice:0}));
 const inputLine=line('manual',100,500,'kg'),snapshot=calculateCosting(base([inputLine]));const inputRate=inputLine.rate as {amount:number;basis:{quantityMilli:number}};inputRate.amount=500;inputRate.basis.quantityMilli=2000;assert.equal(snapshot.lines[0].rate.amount,100);assert.equal(snapshot.lines[0].rate.basis.quantityMilli,1000);assert.equal(snapshot.lines[0].cost,50);
});
