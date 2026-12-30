import {test} from 'node:test';
import assert from 'node:assert/strict';
import {IDBFactory} from 'fake-indexeddb';
import {openLocalStore,validateBackup} from '../apps/web/src/local-store.ts';
import {createWorkspace} from '../packages/domain/src/workspace.ts';
import {calculateEstimate,type EstimateInput} from '../packages/domain/src/estimate.ts';
const businessId='biz',base:EstimateInput={businessId,id:'estimate',revision:0,name:'QA Смета',lines:[{id:'m',zone:'Кухня',label:'Плитка',unit:'m2',kind:'material',quantityMilli:2400,reserveBasisPoints:1000,packageQuantityMilli:1500,rate:{amount:150000,basisQuantityMilli:1500}},{id:'w',zone:'Кухня',label:'Работа',unit:'m2',kind:'labor',quantityMilli:2400,rate:{amount:70000,basisQuantityMilli:1000}}]};
const recipe={businessId,id:'recipe',revision:0,name:'QA Рецепт',kind:'recipe',output:{quantityMilli:1000,unit:'piece'},lines:[{id:'m',label:'QA',category:'material',consumed:{quantityMilli:1000,unit:'piece'},rate:{kind:'manual',amount:500,basis:{quantityMilli:1000,unit:'piece'}}}],overhead:{kind:'fixed',amount:0},priceRule:{kind:'manual',unitPrice:1000}} as const;
test('estimate occupies existing version store, atomic exact replay, no order/stock/cash/catalog writes, stale base and cross-kind operation rejected',async()=>{
 const factory=new IDBFactory(),s=await openLocalStore(factory,'estimate-store'),peer=await openLocalStore(factory,'estimate-store');
 try{
  await s.updateState(w=>createWorkspace(w,businessId,'QA','universal'));
  const r=await s.saveLocalCosting(recipe,null,'recipe'),before=await s.exportBackup(4);
  const a=await Promise.all([s.saveLocalEstimate(base,null,'estimate'),peer.saveLocalEstimate(base,null,'estimate')]);assert.deepEqual(a[0],a[1]);assert.deepEqual(a[0],calculateEstimate(base));
  const first=a[0],nextInput={...base,revision:1,name:'QA Новая версия'},next=await peer.saveLocalEstimate(nextInput,first,'next');
  assert.deepEqual(await s.saveLocalEstimate(nextInput,first,'next'),next);
  assert.deepEqual(await s.listLocalEstimates(),[next]);assert.deepEqual(await s.readLocalEstimateVersions(base.id),[first,next]);
  assert.deepEqual(await s.listLocalCostings(),[r]);assert.equal(await s.readLocalCosting(base.id),null);
  const current=await s.exportBackup(4);
  for(const [input,expected,op] of [[{...base,revision:1},first,'stale'],[{...base,revision:2}, {...next,name:'QA Другая копия'},'wrong-base'],[{...base,revision:0,id:'recipe'},null,'cross-id'],[{...base,id:'other'},null,'recipe']] as const){
   await assert.rejects(s.saveLocalEstimate(input,expected,op),/верси|идентификатор|истори|смет/i);assert.deepEqual(await s.exportBackup(4),current);
  }
  await assert.rejects(s.saveLocalCosting({...recipe,id:base.id,revision:2},1,'cross-kind'),/вид|верси|смет|расчёт/i);
  await assert.rejects(s.applyLocalCostingToCatalog({businessId,generation:0,costingId:base.id,costingRevision:1,catalogId:'test',expectedRevision:null,newName:'QA',opId:'apply'}),/смет|расчёт/i);
  for(const k of ['orders','orderOperations','directoryRecords','directoryOperations','stockLedgers'] as const)assert.deepEqual(current[k],before[k]);
  assert.deepEqual(current.costingVersions.find(v=>v.opId==='recipe'),before.costingVersions[0]);assert.deepEqual(await s.exportBackup(4),current);
  assert.deepEqual(validateBackup(current),current);
  const restored=await openLocalStore(new IDBFactory(),'estimate-restore');try{await restored.restoreBackup(current,await restored.previewBackup(current));assert.deepEqual(await restored.listLocalEstimates(),[next]);assert.deepEqual(await restored.readLocalEstimateVersions(base.id),[first,next]);assert.deepEqual(await restored.listLocalCostings(),[r]);assert.deepEqual(await restored.saveLocalEstimate(nextInput,first,'next'),next);}finally{restored.close();}
  const forged=structuredClone(current) as any;const row=forged.costingVersions.find((row:any)=>row.opId==='next');row.snapshot.lines[0].packages=1;
  assert.throws(()=>validateBackup(forged),/истори|расчёт/i);
  const cross=structuredClone(current) as any;cross.costingVersions.push({opId:'forged-mixed',snapshot:calculateEstimate({...base,id:'recipe',revision:1})});
  assert.throws(()=>validateBackup(cross),/истори|расчёт/i);
  await assert.rejects(s.previewBackup(forged));assert.deepEqual(await s.exportBackup(4),current);
 }finally{s.close();peer.close();}
});
test('failed estimate write is atomic, retry succeeds; V12 old-writer barrier',async()=>{
 const f=new IDBFactory(),s=await openLocalStore(f,'estimate-abort');try{
  await s.updateState(w=>createWorkspace(w,businessId,'QA','universal'));const before=await s.exportBackup(3);
  const raw=await new Promise<IDBDatabase>((ok,no)=>{const r=f.open('estimate-abort');r.onsuccess=()=>ok(r.result);r.onerror=()=>no(r.error);});
  assert.equal(raw.version,12);const proto=Object.getPrototypeOf(raw.transaction('costing_versions').objectStore('costing_versions')) as IDBObjectStore,add=proto.add;
  proto.add=function(...args:Parameters<IDBObjectStore['add']>){if(this.name==='costing_versions'){this.transaction.abort();throw Error('QA abort');}return add.apply(this,args);};
  try{await assert.rejects(s.saveLocalEstimate(base,null,'abort'));}finally{proto.add=add;raw.close();}
  assert.deepEqual(await s.exportBackup(3),before);assert.deepEqual(await s.saveLocalEstimate(base,null,'abort'),calculateEstimate(base));
  await assert.rejects(new Promise<IDBDatabase>((ok,no)=>{const r=f.open('estimate-abort',11);r.onsuccess=()=>ok(r.result);r.onerror=()=>no(r.error);}),/version/i);
 }finally{s.close();}
});
