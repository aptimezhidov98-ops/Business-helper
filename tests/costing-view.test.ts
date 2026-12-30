import {test} from 'node:test';
import assert from 'node:assert/strict';
import {IDBFactory} from 'fake-indexeddb';
import {openLocalStore} from '../apps/web/src/local-store.ts';
import {createWorkspace} from '../packages/domain/src/workspace.ts';
import {calculateCosting} from '../packages/domain/src/costing.ts';
import {makeCostingForm,formFromCosting,previewCosting,chooseCostingSource,readCostingView,captureCostingAttempt,costingReceiptStatus} from '../apps/web/src/costing-view.ts';
const sku={businessId:'biz',id:'sku',name:'QA мука',kind:'product' as const,unit:'kg' as const,active:true,unitCost:8000,priceRule:{kind:'manual' as const,unitPrice:90000}};
const form=()=>{const f=makeCostingForm('recipe','row');return {...f,name:'QA рецепт',lines:[{...f.lines[0],label:'QA',manualAmount:'1200'}]};};
test('calculator form uses exact domain arithmetic and independent drafts for all three price rules',()=>{
 const f=form(),values={manual:'1600',markup:'20',fixed_profit:'100'};const r=(priceMode:keyof typeof values)=>previewCosting({...f,priceMode,priceValues:values},'biz',[]).snapshot.result;
 assert.deepEqual([r('markup').unitPrice,r('fixed_profit').unitPrice,r('manual').unitPrice],[144000,130000,160000]);assert.equal(r('markup').unitCost,120000);assert.equal(r('markup').marginBasisPoints,1667);
 const unknown=previewCosting({...f,lines:[{...f.lines[0],manualAmount:''}],overheadMode:'percent',overheadValues:{fixed:'0',percent:'10'}},'biz',[]).snapshot.result;assert.equal(unknown.batch.amount,null);assert.equal(unknown.overheadCost,null);
 const zero=previewCosting({...f,lines:[{...f.lines[0],manualAmount:'0'}]},'biz',[]).snapshot.result;assert.equal(zero.batch.amount,0);
 assert.throws(()=>previewCosting({...f,lines:[{...f.lines[0],quantity:'0,5'}]},'biz',[]));assert.throws(()=>previewCosting({...f,lines:[{...f.lines[0],basisUnit:'kg'}]},'biz',[]));
});
test('historical catalog cost stays pinned in preview; explicit current reselect creates new version without changing history and exact receipt identity',async()=>{
 const s=await openLocalStore(new IDBFactory(),'cost-ui-view');try{
  await s.updateState(w=>createWorkspace(w,'biz','QA','universal'));const item=await s.createLocalCatalogItem(sku,'create-sku');const f=form();const row=chooseCostingSource({...f.lines[0],unit:'g',quantity:'250'},item,'biz');const oldForm={...f,lines:[row]};let data=await readCostingView(s,'biz');const attempt=captureCostingAttempt(oldForm,'biz',data,'first');assert.equal(attempt.snapshot.lines[0].cost,2000);assert.equal(attempt.snapshot.lines[0].rate.amount,8000);const saved=await s.saveLocalCosting(attempt.input,attempt.expectedRevision,attempt.opId);
  const current=await s.updateLocalCatalogItem({...sku,unitCost:16000},0,'edit-sku');data=await readCostingView(s,'biz');const historical=formFromCosting(saved),preview=previewCosting(historical,'biz',data.catalog);assert.deepEqual(preview.staleSources,['row']);assert.equal(preview.snapshot.result.unitCost,2000);assert.throws(()=>captureCostingAttempt(historical,'biz',data,'stale'),/источник|ставк/i);const detached=captureCostingAttempt({...historical,lines:[{...historical.lines[0],rateMode:'manual'}]},'biz',data,'manual-detach');assert.equal(detached.snapshot.lines[0].rate.kind,'manual');assert.equal(detached.snapshot.result.unitCost,2000);
  const selected={...historical,lines:[chooseCostingSource(historical.lines[0],current,'biz')]};const next=captureCostingAttempt(selected,'biz',data,'next');assert.equal(next.snapshot.result.unitCost,4000);assert.equal(costingReceiptStatus(await s.exportBackup('full'),next),'absent');assert.deepEqual(await s.saveLocalCosting(next.input,next.expectedRevision,next.opId),next.snapshot);assert.equal(costingReceiptStatus(await s.exportBackup('full'),next),'committed');assert.equal(costingReceiptStatus(await s.exportBackup('full'),{...next,opId:'other'}),'absent');assert.equal(costingReceiptStatus(await s.exportBackup('full'),{...attempt,snapshot:next.snapshot}),'conflict');assert.deepEqual(await s.readLocalCosting('recipe',0),saved);assert.equal((await s.readLocalCosting('recipe'))?.revision,1);
  assert.deepEqual(calculateCosting(next.input),next.snapshot);await assert.rejects(readCostingView(s,'foreign'),/бизнес/i);
 }finally{s.close();}
});
