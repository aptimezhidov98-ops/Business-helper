import {v1Ledger} from './v1-stock-fixture.ts';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {IDBFactory} from 'fake-indexeddb';
import {openLocalStore,type LocalStore} from '../apps/web/src/local-store.ts';
import {createWorkspace} from '../packages/domain/src/workspace.ts';
import {snapshotCatalogItem,type CatalogItem,type CatalogInput} from '../packages/domain/src/catalog.ts';
import type {Order,OrderAction,OrderLineInput} from '../packages/domain/src/orders.ts';
import {stockSummary} from '../packages/domain/src/stock.ts';
import {captureStockMovement,prepareStockMovement,stockMovementCurrent,stockReceiptStatus,capturePhysicalReturn,preparePhysicalReturn,stockReturnReceiptCommand,stockMovementLabel} from '../apps/web/src/stock-view.ts';
const DB='stock-ui-test',open=(f:IDBFactory)=>openLocalStore(f,DB);
const sku=(id='sku'):Required<CatalogInput>=>({businessId:'biz',id,name:`QA ${id}`,kind:'product',unit:'piece',active:true,unitCost:null,priceRule:{kind:'manual',unitPrice:null}});
const command=(o:Order,opId:string,action:OrderAction)=>({businessId:'biz',orderId:o.id,opId,expectedRevision:o.revision,action});
const line=(id:string,item:CatalogItem,quantityMilli=1000):OrderLineInput=>({id,label:item.name,unit:item.unit,quantityMilli,unitPrice:10000,unitCost:null,catalogSnapshot:snapshotCatalogItem(item,'biz')});
const order=(s:LocalStore,id:string,lines:readonly OrderLineInput[])=>s.createLocalOrder({businessId:'biz',id,lines},`create-${id}`);
const confirm=(s:LocalStore,o:Order)=>s.applyLocalOrder(command(o,`confirm-${o.id}`,{type:'confirm'}));
async function seed(f=new IDBFactory()){const s=await open(f);await s.updateState(w=>createWorkspace(w,'biz','QA','universal'));const item=await s.createLocalCatalogItem(sku(),'catalog-create');return {s,item};}
const start=(s:LocalStore,quantityMilli=0,catalogId='sku')=>s.applyLocalStock({businessId:'biz',catalogId,unit:'piece',opId:`open-${catalogId}`,expectedRevision:0,action:{type:'opening',quantityMilli}});
function rawOpen(f:IDBFactory):Promise<IDBDatabase>{const r=f.open(DB);return new Promise((ok,no)=>{r.onsuccess=()=>ok(r.result);r.onerror=()=>no(r.error);});}

test('one validated stock-list read includes only physical catalog products, inactive tracked zero and explicit untracked unknown',async()=>{
 const f=new IDBFactory(),{s}=await seed(f);await start(s);await s.updateLocalCatalogItem({...sku(),active:false},0,'inactive');
 await s.createLocalCatalogItem(sku('untracked'),'new-untracked');await s.createLocalCatalogItem({...sku('service'),kind:'service',unit:'hour'},'new-service');await s.createLocalCatalogItem({...sku('recipe'),kind:'recipe'},'new-recipe');
 const raw=await rawOpen(f),proto=Object.getPrototypeOf(raw.transaction('stock_ledgers').objectStore('stock_ledgers')) as IDBObjectStore,getAll=proto.getAll;let reads=0;
 proto.getAll=function(this:IDBObjectStore,...args:Parameters<IDBObjectStore['getAll']>){if(this.name==='stock_ledgers')reads++;return getAll.apply(this,args);};
 let snapshot;try{snapshot=await s.readLocalStockDirectory();}finally{proto.getAll=getAll;raw.close();}
 assert.equal(snapshot.businessId,'biz');assert.equal(reads,1);assert.deepEqual(snapshot.rows.map(row=>[row.item.id,row.item.active,row.summary?.physicalMilli??null]),[['sku',false,0],['untracked',true,null]]);
 assert.equal(snapshot.rows[0].ledger?.events.length,1);assert.equal(snapshot.rows[1].ledger,null);s.close();
});

test('manual movement preview is detached, zero not blank, exact replay and stale comparison use actual scoped store',async()=>{
 const f=new IDBFactory(),{s}=await seed(f),peer=await open(f);const row=(await s.readLocalStockDirectory()).rows[0];
 const opening=captureStockMovement(row,'opening','opening');assert.throws(()=>prepareStockMovement(opening,''));assert.throws(()=>prepareStockMovement(opening,'0,5'));
 const zero=prepareStockMovement(opening,'0');assert.equal(zero.before,null);assert.equal(zero.after.physicalMilli,0);assert.equal(await s.readLocalStock('sku'),null);
 assert.equal(stockReceiptStatus(null,zero.command),'absent');const opened=await s.applyLocalStock(zero.command);assert.equal(stockReceiptStatus(opened,zero.command),'committed');assert.deepEqual(await peer.applyLocalStock(zero.command),opened);
 const current=(await s.readLocalStockDirectory()).rows[0],intake=captureStockMovement(current,'intake','intake');assert.equal(stockMovementCurrent(intake,current),true);assert.throws(()=>prepareStockMovement(intake,'0'));
 const plan=prepareStockMovement(intake,'5');assert.equal(plan.before?.physicalMilli,0);assert.equal(plan.after.physicalMilli,5000);await peer.applyLocalStock({...plan.command,opId:'peer'});
 const changed=(await s.readLocalStockDirectory()).rows[0];assert.equal(stockMovementCurrent(intake,changed),false);await assert.rejects(s.applyLocalStock(plan.command));assert.equal(stockReceiptStatus(changed.ledger,plan.command),'absent');
 const adjust=prepareStockMovement(captureStockMovement(changed,'adjust','adjust'),'2');assert.equal(adjust.before?.physicalMilli,5000);assert.equal(adjust.after.physicalMilli,2000);const counted=await s.applyLocalStock(adjust.command);assert.equal(stockSummary(v1Ledger(counted)).physicalMilli,2000);
 const next=(await s.readLocalStockDirectory()).rows[0];assert.throws(()=>prepareStockMovement(captureStockMovement(next,'writeoff','too-much'),'3'));const off=prepareStockMovement(captureStockMovement(next,'writeoff','off'),'1');assert.equal(off.after.physicalMilli,1000);assert.equal(stockReceiptStatus(counted,{...adjust.command,action:{type:'adjust',physicalMilli:0}}),'conflict');
 assert.match(stockMovementLabel(counted.events.at(-1)!,counted.scope.unit),/пересчёт|корректиров/i);s.close();peer.close();
});

test('draft shortage is provisional, stable by line ID, and committed view is refreshed from actual concurrent stock; unknown has no numeric zero',async()=>{
 const f=new IDBFactory(),{s,item}=await seed(f),peer=await open(f);await start(s,5000);await confirm(s,await order(s,'first',[line('line',item,2000)]));
 const untracked=await s.createLocalCatalogItem(sku('untracked'),'untracked-create');const draft=await order(s,'draft',[line('z',item,2000),line('a',item,2000),line('u',untracked,1000),{id:'m',label:'Manual',unit:'piece',quantityMilli:1000,unitPrice:10000,unitCost:null}]);
 const before=(await s.readLocalOrderStockSnapshot(draft.id))!;assert.equal(before.view.state,'draft');assert.equal(before.orderRevision,draft.revision);
 assert.deepEqual(before.preview.map(l=>[l.lineId,l.mode,l.reservedMilli,l.shortMilli]),[['a','tracked',2000,0],['m','manual',null,null],['u','untracked',null,null],['z','tracked',1000,1000]]);
 await peer.applyLocalStock({businessId:'biz',catalogId:'sku',unit:'piece',opId:'intake',expectedRevision:2,action:{type:'intake',quantityMilli:1000}});
 const confirmed=await confirm(s,draft),after=(await s.readLocalOrderStockSnapshot(draft.id))!;assert.equal(after.view.state,'confirmed');assert.equal(after.orderRevision,confirmed.revision);assert.deepEqual(after.preview,[]);
 assert.equal(after.view.lines.find(l=>l.binding.lineId==='z')?.reservation?.shortMilli,0);assert.equal(after.ledgerRevisions.find(l=>l.catalogId==='sku')?.revision,4);assert.deepEqual(after.view,await s.readLocalOrderStock(draft.id));
 const old=await order(s,'stale',[line('line',item)]);await s.updateLocalCatalogItem({...sku(),name:'QA changed'},0,'rename');const stale=(await s.readLocalOrderStockSnapshot(old.id))!;assert.equal(stale.preview[0].mode,'unavailable');assert.equal(stale.preview[0].reservedMilli,null);await assert.rejects(confirm(s,old));s.close();peer.close();
});

test('physical return intent pins actual order and ledger revision, rejects changed snapshot and overreturn, uses existing receipt reconciliation',async()=>{
 const f=new IDBFactory(),{s,item}=await seed(f),peer=await open(f);await start(s,10000);const draft=await order(s,'one',[line('line',item,4000)]);const confirmed=await confirm(s,draft),issued=await s.applyLocalOrder(command(confirmed,'issue',{type:'fulfill_line',lineId:'line',quantityMilli:2000}));
 const initial=(await s.readLocalOrderStockSnapshot(issued.id))!,intent=capturePhysicalReturn(issued,initial,'line','return-op');assert.equal(intent.maxMilli,2000);assert.throws(()=>preparePhysicalReturn(intent,initial,'3'));assert.throws(()=>preparePhysicalReturn(intent,initial,'0,5'));
 const one=preparePhysicalReturn(intent,initial,'1');const before=await s.exportBackup(7);assert.equal(stockReceiptStatus(await s.readLocalStock('sku'),stockReturnReceiptCommand(one)),'absent');
 await peer.applyLocalStock({businessId:'biz',catalogId:'sku',unit:'piece',opId:'later',expectedRevision:3,action:{type:'intake',quantityMilli:1000}});const changed=(await s.readLocalOrderStockSnapshot(issued.id))!;
 assert.throws(()=>preparePhysicalReturn(intent,changed,'1'),/изменил|верси/i);await assert.rejects(s.applyLocalStockReturn(one));
 const next=preparePhysicalReturn(capturePhysicalReturn(issued,changed,'line','new-return'),changed,'1'),result=await s.applyLocalStockReturn(next);assert.equal(stockReceiptStatus(result,stockReturnReceiptCommand(next)),'committed');assert.deepEqual(await peer.applyLocalStockReturn(next),result);assert.deepEqual((await s.exportBackup(7)).orderOperations,before.orderOperations);
 assert.equal((await s.readLocalOrderStockSnapshot(issued.id))?.view.lines[0].reservation?.returnedMilli,1000);assert.deepEqual(await s.readLocalOrder(issued.id),issued);s.close();peer.close();
});

test('inventory preview signed adjustment, optional spoilage reason recorded exactly and preserves confirmed demand',async()=>{
 const {s,item}=await seed();try{await start(s,5000);await confirm(s,await order(s,'reserved',[line('line',item,4000)]));const before=await s.exportBackup(3),row=(await s.readLocalStockDirectory()).rows[0];const count=prepareStockMovement(captureStockMovement(row,'adjust','count'),'2');assert.equal(count.physicalDeltaMilli,-3000);assert.equal(count.after.reservedMilli,2000);assert.equal(count.after.shortMilli,2000);assert.equal(count.after.outstandingMilli,4000);const counted=await s.applyLocalStock(count.command),next=(await s.readLocalStockDirectory()).rows[0],off=prepareStockMovement(captureStockMovement(next,'writeoff','damage'),'1','spoilage');assert.equal(off.physicalDeltaMilli,-1000);assert.deepEqual(off.command.action,{type:'writeoff',quantityMilli:1000,reason:'spoilage'});const saved=await s.applyLocalStock(off.command);assert.equal(stockReceiptStatus(saved,off.command),'committed');assert.equal(stockReceiptStatus(saved,{...off.command,action:{type:'writeoff',quantityMilli:1000,reason:'other'}}),'conflict');assert.match(stockMovementLabel(saved.events.at(-1)!,'piece'),/порча/i);assert.deepEqual(saved.events.slice(0,-1),counted.events);assert.deepEqual(await s.applyLocalStock(off.command),saved);const {stockLedgers:_,...after}=await s.exportBackup(3),{stockLedgers:__,...old}=before;assert.deepEqual(after,old);
 }finally{s.close();}
});

test('reason is optional exact enum only for writeoff; legacy fingerprints unchanged, backup and compensating movement retain actual history',async()=>{
 const {s}=await seed();try{await start(s,5000);const initial=await s.exportBackup(3),row=(await s.readLocalStockDirectory()).rows[0];const {stockActionFingerprint,stockSummaryV2}=await import('../packages/domain/src/stock.ts');const old=prepareStockMovement(captureStockMovement(row,'writeoff','legacy-off'),'1');assert.deepEqual(old.command.action,{type:'writeoff',quantityMilli:1000});if(old.command.action.type!=='writeoff')throw Error('Incorrect action');assert.equal(stockActionFingerprint(row.ledger!.scope,'legacy-off',old.command.action),JSON.stringify(['biz','sku','piece','legacy-off',{type:'writeoff',quantityMilli:1000}]));await s.applyLocalStock(old.command);const prior=await s.exportBackup(3),current=(await s.readLocalStockDirectory()).rows[0];for(const mode of ['intake','adjust'] as const)assert.throws(()=>prepareStockMovement(captureStockMovement(current,mode,'invalid'),'1','spoilage'));for(const action of [{type:'writeoff',quantityMilli:1000,reason:'unknown'},{type:'writeoff',quantityMilli:1000,reason:null},{type:'writeoff',quantityMilli:1000,reason:undefined},{type:'intake',quantityMilli:1000,reason:'other'},{type:'adjust',physicalMilli:1000,reason:'spoilage'}])await assert.rejects(s.applyLocalStock({...old.command,opId:'invalid',expectedRevision:2,action:action as never}));assert.deepEqual(await s.exportBackup(3),prior);
 const other=prepareStockMovement(captureStockMovement(current,'writeoff','other'),'1','other');const written=await s.applyLocalStock(other.command);assert.match(stockMovementLabel(written.events.at(-1)!,'piece'),/прочее/i);assert.equal(stockSummaryV2(written).physicalMilli,3000);const correction=await s.applyLocalStock({...old.command,opId:'compensate',expectedRevision:3,action:{type:'intake',quantityMilli:1000}});assert.deepEqual(correction.events.slice(0,-1),written.events);assert.equal(stockSummaryV2(correction).physicalMilli,4000);const full=await s.exportBackup(3);assert.deepEqual(full.stockLedgers[0].events.slice(0,1),initial.stockLedgers[0].events);const copy=await openLocalStore(new IDBFactory(),'copy-spoilage');try{await copy.restoreBackup(full,await copy.previewBackup(full));assert.deepEqual((await copy.exportBackup(3)).stockLedgers,full.stockLedgers);assert.equal(stockReceiptStatus(await copy.readLocalStock('sku'),other.command),'committed');}finally{copy.close();}
 }finally{s.close();}
});
