import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as estimate from '../packages/domain/src/estimate.ts';
const base={businessId:'biz',id:'estimate',revision:0,name:'QA Ремонт'};
const material={id:'tile',zone:'Кухня',label:'Плитка',kind:'material',unit:'m2',quantityMilli:2400,reserveBasisPoints:1000,packageQuantityMilli:1500,rate:{amount:150000,basisQuantityMilli:1500}} as const;
const work={id:'work',zone:'Кухня',label:'Укладка',kind:'labor',unit:'m2',quantityMilli:2400,rate:{amount:70000,basisQuantityMilli:1000}} as const;
const tiny={id:'tiny',zone:'Ванная',label:'Мелкий материал',kind:'material',unit:'kg',quantityMilli:1,reserveBasisPoints:1,packageQuantityMilli:null,rate:{amount:1,basisQuantityMilli:1}} as const;
test('estimate independently calculates exact reserve consumption, rounded purchase packages, labor and zone totals',()=>{
 const s=estimate.calculateEstimate({...base,lines:[material,work]});
 assert.equal(s.formatVersion,2);assert.equal(s.kind,'estimate');
 const tile=s.lines[0]!;
 assert.equal(tile.requiredQuantity,'2.64');assert.equal(tile.purchaseQuantityMilli,3000);assert.equal(tile.packages,2);assert.equal(tile.consumptionCost,264000);assert.equal(tile.purchaseCost,300000);
 const labor=s.lines[1]!;assert.equal(labor.requiredQuantity,'2.4');assert.equal(labor.purchaseQuantityMilli,2400);assert.equal(labor.packages,null);assert.equal(labor.consumptionCost,168000);assert.equal(labor.purchaseCost,168000);
 assert.deepEqual(s.result.consumption,{amount:432000,knownSubtotal:432000,unknownCount:0});assert.deepEqual(s.result.purchase,{amount:468000,knownSubtotal:468000,unknownCount:0});
 assert.deepEqual(s.result.zones.map(z=>[z.zone,z.consumption.amount,z.purchase.amount]),[['Кухня',432000,468000]]);
 assert.equal(s.result.materials.purchase.amount,300000);assert.equal(s.result.labor.purchase.amount,168000);
 assert.ok(Object.isFrozen(s)&&Object.isFrozen(tile)&&Object.isFrozen(tile.rate)&&Object.isFrozen(s.result.zones));
});
test('unknown is not zero, exact subprecision reserve and indivisible pieces are shown with explicitly rounded procurement',()=>{
 const s=estimate.calculateEstimate({...base,lines:[tiny,{...material,id:'unknown',zone:'Ванная',rate:{amount:null,basisQuantityMilli:1500}},{...work,id:'zero',zone:'Кухня',rate:{amount:0,basisQuantityMilli:1000}},{...material,id:'pieces',unit:'piece',quantityMilli:1000,reserveBasisPoints:1,packageQuantityMilli:3000,rate:{amount:100,basisQuantityMilli:1000}}]});
 assert.equal(s.lines[0].requiredQuantity,'0.0010001');assert.equal(s.lines[0].purchaseQuantityMilli,2);assert.equal(s.lines[0].consumptionCost,1);assert.equal(s.lines[0].purchaseCost,2);
 assert.equal(s.lines[1].consumptionCost,null);assert.equal(s.lines[1].purchaseCost,null);assert.equal(s.lines[2].purchaseCost,0);
 assert.equal(s.lines[3].requiredQuantity,'1.0001');assert.equal(s.lines[3].purchaseQuantityMilli,3000);assert.equal(s.lines[3].packages,1);assert.equal(s.lines[3].purchaseCost,300);
 assert.deepEqual(s.result.purchase,{amount:null,knownSubtotal:302,unknownCount:1});assert.equal(s.result.zones.find(z=>z.zone==='Ванная')?.purchase.amount,null);
 assert.equal(s.result.zones.find(z=>z.zone==='Кухня')?.purchase.amount,300);
});
test('package rounding is explicit per independent line; no name matching; exact monetary halves, overflow and invalid units/shape refused',()=>{
 const m={...material,unit:'m3',quantityMilli:1000,reserveBasisPoints:0,packageQuantityMilli:2000,rate:{amount:1,basisQuantityMilli:1000}} as const;
 const s=estimate.calculateEstimate({...base,lines:[m,{...m,id:'same',zone:'Ванная'},{...work,id:'half',unit:'hour',quantityMilli:1500,rate:{amount:1,basisQuantityMilli:1000}}]});
 assert.deepEqual(s.lines.map(l=>[l.packages,l.purchaseCost]),[[1,2],[1,2],[null,2]]);
 assert.equal(s.result.purchase.amount,6);
 for(const line of [{...m,quantityMilli:0},{...m,reserveBasisPoints:-1},{...m,packageQuantityMilli:0},{...m,unit:'piece',packageQuantityMilli:1500},{...m,unit:'unknown'},{...m,zone:''},{...work,packageQuantityMilli:1000},{...m,rate:{amount:-1,basisQuantityMilli:1000}},{...m,quantityMilli:Number.MAX_SAFE_INTEGER,reserveBasisPoints:1},{...m,rate:{amount:Number.MAX_SAFE_INTEGER,basisQuantityMilli:1}}]){
  assert.throws(()=>estimate.calculateEstimate({...base,lines:[line as never]}),/смет|количеств|значени|сумм|единиц|цен|зон|запас|упаков/i);
 }
 assert.throws(()=>estimate.calculateEstimate({...base,lines:[m,{...m}]}),/идентификатор/i);
 assert.throws(()=>estimate.calculateEstimate({...base,lines:Array(2) as never}),/смет/i);
 assert.throws(()=>estimate.calculateEstimate({...base,lines:[{...m,rate:{amount:Number.MAX_SAFE_INTEGER,basisQuantityMilli:2000}},{...m,id:'other',rate:{amount:Number.MAX_SAFE_INTEGER,basisQuantityMilli:2000}}]}),/сумм|предел/i);
});
