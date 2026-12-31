import {test} from 'node:test';
import assert from 'node:assert/strict';
import {IDBFactory} from 'fake-indexeddb';
import {openLocalStore,validateBackup,type LocalStore} from '../apps/web/src/local-store.ts';
import {createWorkspace,initialState} from '../packages/domain/src/workspace.ts';
import {snapshotCatalogItem,type CatalogItem} from '../packages/domain/src/catalog.ts';
import type {Order,OrderAction,Unit} from '../packages/domain/src/orders.ts';
import {orderSummary} from '../packages/domain/src/orders.ts';
import {stockSummaryV2} from '../packages/domain/src/stock.ts';
import type {CostingLineInput} from '../packages/domain/src/costing.ts';
const businessId='biz',db='material-order';
function line(id:string,item:CatalogItem,quantityMilli:number){return {id,label:item.name,unit:item.unit,quantityMilli,unitPrice:item.unitPrice,unitCost:item.unitCost,catalogSnapshot:snapshotCatalogItem(item,businessId)}}
const cmd=(order:Order,opId:string,action:OrderAction)=>({businessId,orderId:order.id,expectedRevision:order.revision,opId,action});
async function fixture(factory=new IDBFactory(),two=false){
 const s=await openLocalStore(factory,db);await s.updateState(()=>createWorkspace(initialState(),businessId,'QA','universal'));
 async function product(id:string,unit:Unit,qty:number){
  const item=await s.createLocalCatalogItem({businessId,id,name:id,kind:'product',unit,active:true,unitCost:100,priceRule:{kind:'manual',unitPrice:200}},'create-'+id);
  await s.applyLocalStock({businessId,catalogId:id,unit:unit as 'kg'|'piece',expectedRevision:0,opId:'open-'+id,action:{type:'opening',quantityMilli:qty}});return item;
 }
 const flour=await product('flour','kg',1000),box=two?await product('box','piece',3000):null;
 const ingredients:CostingLineInput[]=[{id:'flour',label:'flour',category:'material',consumed:{quantityMilli:600,unit:'kg'},rate:{kind:'catalog',item:flour}}];
 if(box)ingredients.push({id:'box',label:'box',category:'packaging',consumed:{quantityMilli:2000,unit:'piece'},rate:{kind:'catalog',item:box}});
 await s.saveLocalCosting({businessId,id:'cake',revision:0,name:'cake',kind:'recipe',output:{quantityMilli:2000,unit:'piece'},lines:ingredients,overhead:{kind:'fixed',amount:0},priceRule:{kind:'manual',unitPrice:300}},null,'save');
 const cake=await s.applyLocalCostingToCatalog({businessId,generation:0,costingId:'cake',costingRevision:0,catalogId:'cake-card',expectedRevision:null,newName:'cake',opId:'apply'});
 const order=await s.createLocalOrder({businessId,id:'cake-order',lines:[line('cake',cake,2000)]},'order');return {s,order,flour,box,factory};
}
const stock=async(s:LocalStore,id='flour')=>stockSummaryV2((await s.readLocalStock(id))!);
function confirmAction(two=false):OrderAction{return {type:'confirm',materialPlan:{lineIds:['cake'],pins:[...(two?[{catalogId:'box',catalogVersion:0,ledgerRevision:1}]:[]),{catalogId:'flour',catalogVersion:0,ledgerRevision:1}],groups:[...(two?[{catalogId:'box',unit:'piece',quantityMilli:2000,contributions:[{lineId:'cake',exact:'2'}]}]:[]),{catalogId:'flour',unit:'kg',quantityMilli:600,contributions:[{lineId:'cake',exact:'3/5'}]}]}} as OrderAction;}
const actual=(qty:number,revision:number,two=false)=>({pins:[...(two?[{catalogId:'box',revision}]:[]),{catalogId:'flour',revision}],actual:[...(two?[{catalogId:'box',quantityMilli:1000}]:[]),{catalogId:'flour',quantityMilli:qty}]});
test('new recipe confirmation cannot bypass material reserve; production spends actual, issuance does not spend twice, cancel releases only unused',async()=>{
 const {s,order}=await fixture(),before=await s.exportBackup(4);
 await assert.rejects(s.applyLocalOrder(cmd(order,'raw',{type:'confirm'})),/материал|подтвержд/i);
 assert.deepEqual(await s.exportBackup(4),before);
 const confirmation=cmd(order,'confirm',confirmAction()),confirmed=await s.applyLocalOrder(confirmation);
 assert.deepEqual([(await stock(s)).physicalMilli,(await stock(s)).reservedMilli],[1000,600]);
 const manufacture=cmd(confirmed,'make',{type:'manufacture_line',lineId:'cake',quantityMilli:1000,material:actual(320,2)} as OrderAction);
 const made=await s.applyLocalOrder(manufacture);assert.equal(made.lines[0].manufacturedMilli,1000);assert.equal(made.lines[0].fulfilledMilli,0);
 assert.deepEqual(orderSummary(made),orderSummary(confirmed));assert.deepEqual([(await stock(s)).physicalMilli,(await stock(s)).reservedMilli],[680,300]);
 const issued=await s.applyLocalOrder(cmd(made,'issue',{type:'fulfill_line',lineId:'cake',quantityMilli:1000,material:{pins:[],actual:[]}} as OrderAction));
 assert.equal(issued.lines[0].fulfilledMilli,1000);assert.deepEqual([(await stock(s)).physicalMilli,(await stock(s)).reservedMilli],[680,300]);
 const canceled=await s.applyLocalOrder(cmd(issued,'cancel',{type:'cancel_all',material:{pins:[{catalogId:'flour',revision:3}],actual:[]}} as OrderAction));
 assert.equal(canceled.status,'partially_completed');assert.deepEqual([(await stock(s)).physicalMilli,(await stock(s)).reservedMilli],[680,0]);
 const end=await s.exportBackup(7);assert.deepEqual(await s.applyLocalOrder(manufacture),canceled);assert.deepEqual(await s.applyLocalOrder(confirmation),canceled);assert.deepEqual(await s.exportBackup(7),end);
 await assert.rejects(s.applyLocalOrder({...manufacture,action:{...manufacture.action,material:actual(321,2)} as OrderAction}));s.close();
});
test('atomic mixed-SKU production rejects stale stock pin or second unavailable material and never writes partial order or stock',async()=>{
 const {s,order,factory}=await fixture(new IDBFactory(),true),confirmed=await s.applyLocalOrder(cmd(order,'confirm',confirmAction(true)));
 const make=cmd(confirmed,'make',{type:'manufacture_line',lineId:'cake',quantityMilli:1000,material:actual(320,2,true)} as OrderAction);
 await s.applyLocalStock({businessId,catalogId:'box',unit:'piece',opId:'adjust',expectedRevision:2,action:{type:'adjust',physicalMilli:0}});
 const before=await s.exportBackup(4);await assert.rejects(s.applyLocalOrder(make));assert.deepEqual(await s.exportBackup(4),before);
 const stale=actual(320,2,true);stale.pins[0].revision=3;
 await assert.rejects(s.applyLocalOrder({...make,action:{...make.action,material:stale} as OrderAction}));assert.deepEqual(await s.exportBackup(4),before);
 await s.applyLocalStock({businessId,catalogId:'box',unit:'piece',opId:'intake',expectedRevision:3,action:{type:'intake',quantityMilli:3000}});
 const m=actual(320,2,true);m.pins[0].revision=4;
 const ready=cmd(confirmed,'make',{type:'manufacture_line',lineId:'cake',quantityMilli:1000,material:m} as OrderAction);
 const clean=await s.exportBackup(4),raw=await new Promise<IDBDatabase>((ok,no)=>{const r=factory.open(db);r.onsuccess=()=>ok(r.result);r.onerror=()=>no(r.error)});
 const proto=Object.getPrototypeOf(raw.transaction('stock_ledgers').objectStore('stock_ledgers')) as IDBObjectStore,put=proto.put;let writes=0;
 proto.put=function(this:IDBObjectStore,...args:Parameters<IDBObjectStore['put']>){const r=put.apply(this,args);if(this.name==='stock_ledgers'&&++writes===2)this.transaction.abort();return r;};
 try{await assert.rejects(s.applyLocalOrder(ready));}finally{proto.put=put;raw.close();}
 assert.equal(writes,2);assert.deepEqual(await s.exportBackup(4),clean);const made=await s.applyLocalOrder(ready);assert.equal(made.lines[0].manufacturedMilli,1000);assert.equal((await stock(s,'box')).physicalMilli,2000);s.close();
});
test('unmade fulfillment requires explicit actual including zero; cancel unmade first then made; valid archive restores and forged missing proof rejects',async()=>{
 const {s,order}=await fixture(),confirmed=await s.applyLocalOrder(cmd(order,'confirm',confirmAction()));
 await assert.rejects(s.applyLocalOrder(cmd(confirmed,'raw-issue',{type:'fulfill_line',lineId:'cake',quantityMilli:1000})));
 const made=await s.applyLocalOrder(cmd(confirmed,'make',{type:'manufacture_line',lineId:'cake',quantityMilli:1000,material:actual(0,2)} as OrderAction));
 const canceled=await s.applyLocalOrder(cmd(made,'cancel',{type:'cancel_line',lineId:'cake',quantityMilli:1000,material:{pins:[{catalogId:'flour',revision:3}],actual:[]}} as OrderAction));
 assert.equal(canceled.lines[0].unmadeCancelledMilli,1000);assert.equal((await stock(s)).reservedMilli,0);
 const delivered=await s.applyLocalOrder(cmd(canceled,'issue',{type:'fulfill_line',lineId:'cake',quantityMilli:1000,material:{pins:[],actual:[]}} as OrderAction));
 assert.equal(delivered.status,'partially_completed');assert.equal((await stock(s)).physicalMilli,1000);
 const archive=await s.exportBackup(7),target=await openLocalStore(new IDBFactory(),db);await target.restoreBackup(archive,await target.previewBackup(archive));assert.deepEqual(await target.readLocalOrder(order.id),delivered);assert.deepEqual(await target.readLocalStock('flour'),await s.readLocalStock('flour'));
 const forged=structuredClone(archive) as any;forged.stockLedgers[0].events.pop();assert.throws(()=>validateBackup(forged));await assert.rejects(target.previewBackup(forged));s.close();target.close();
});

test('three parents × 1/3 piece sum to one SKU reservation, arbitrary manufacture consumes the rounded quantum without stealing another order; cancellation retains unused quantum',async()=>{
 const {s,box}=await fixture(new IDBFactory(),true);
 assert.ok(box);
 await s.saveLocalCosting({businessId,id:'kit',revision:0,name:'kit',kind:'kit',output:{quantityMilli:3000,unit:'piece'},lines:[{id:'one',label:'box',category:'packaging',consumed:{quantityMilli:1000,unit:'piece'},rate:{kind:'catalog',item:box}}],overhead:{kind:'fixed',amount:0},priceRule:{kind:'manual',unitPrice:300}},null,'save-kit');
 const kit=await s.applyLocalCostingToCatalog({businessId,generation:0,costingId:'kit',costingRevision:0,catalogId:'kit-card',expectedRevision:null,newName:'kit',opId:'apply-kit'});
 const draft=await s.createLocalOrder({businessId,id:'three',lines:[line('a',kit,1000),line('b',kit,1000),line('c',kit,1000),line('z-direct',box,1000)]},'three');
 const proposal=(await s.readLocalOrderStockSnapshot(draft.id))!.materialProposal!;
 assert.equal(proposal.groups[0].exact,'1');assert.equal(proposal.groups[0].suggestedMilli,1000);assert.deepEqual(proposal.groups[0].contributions.map(c=>c.exact),['1/3','1/3','1/3']);
 const plan={lineIds:proposal.lineIds,pins:proposal.pins,groups:proposal.groups.map(({catalogId,unit,contributions,suggestedMilli})=>({catalogId,unit,contributions,quantityMilli:suggestedMilli!}))};
 let o=await s.applyLocalOrder(cmd(draft,'three-confirm',{type:'confirm',materialPlan:plan}));
 const other=await s.createLocalOrder({businessId,id:'other',lines:[line('other',box,1000)]},'other');await s.applyLocalOrder(cmd(other,'other-confirm',{type:'confirm'}));
 assert.equal((await stock(s,'box')).reservedMilli,3000);
 o=await s.applyLocalOrder(cmd(o,'cancel-b',{type:'cancel_line',lineId:'b',quantityMilli:1000,material:{pins:[],actual:[]}}));
 assert.equal((await stock(s,'box')).reservedMilli,3000);
 o=await s.applyLocalOrder(cmd(o,'make-c',{type:'manufacture_line',lineId:'c',quantityMilli:1000,material:{pins:[{catalogId:'box',revision:3}],actual:[{catalogId:'box',quantityMilli:1000}]}}));
 assert.equal((await stock(s,'box')).physicalMilli,2000);assert.equal((await stock(s,'box')).reservedMilli,2000);assert.equal(o.materialClosed?.[0].quantityMilli,1000);
 // A is the stable anchor and was not produced first. It may now consume
 // zero explicitly, but cannot take the other/direct reservations.
 const bad=cmd(o,'make-a-bad',{type:'manufacture_line',lineId:'a',quantityMilli:1000,material:{pins:[{catalogId:'box',revision:4}],actual:[{catalogId:'box',quantityMilli:1000}]}});
 await assert.rejects(s.applyLocalOrder(bad),/резерв/i);
 o=await s.applyLocalOrder(cmd(o,'make-a',{type:'manufacture_line',lineId:'a',quantityMilli:1000,material:{pins:[{catalogId:'box',revision:4}],actual:[{catalogId:'box',quantityMilli:0}]}}));
 assert.equal((await stock(s,'box')).physicalMilli,2000);
 o=await s.applyLocalOrder(cmd(o,'cancel-remaining',{type:'cancel_all',material:{pins:[{catalogId:'box',revision:5}],actual:[]}}));
 const summary=await stock(s,'box');assert.deepEqual([summary.physicalMilli,summary.reservedMilli,summary.availableMilli],[2000,1000,1000]);assert.equal(o.status,'cancelled');
 const material=summary.reservations.find(r=>'kind'in r)!;assert.ok('kind'in material);assert.deepEqual([material.plannedMilli,material.closedMilli,material.consumedMilli,material.outstandingMilli],[1000,1000,1000,0]);s.close();
});

test('old V7 with a genuinely V1 confirmed recipe and recovery slot upgrades without rewriting rows; no retroactive ingredient consumption',async()=>{
 const {s,order}=await fixture(),draft=await s.exportBackup(4);s.close();
 const legacy=structuredClone(draft) as any,record=legacy.orders.find((row:any)=>row.orderId===order.id),pin=order.lines[0].catalogSnapshot!;
 const oldEvent={...cmd(order,'old-confirm',{type:'confirm'}),stock:{version:1,scope:[{lineId:'cake',mode:'non_product',source:{businessId,catalogId:pin.catalogId,catalogVersion:pin.catalogVersion,unit:pin.unit},observedCatalogRevision:pin.catalogVersion}],effects:[]}};
 record.events.push(oldEvent);record.operationKeys.push('biz:old-confirm');legacy.orderOperations.push({businessId,orderId:order.id,opId:'old-confirm',kind:'command',revision:1,fingerprint:JSON.stringify(['stock-v1','["confirm"]',oldEvent.stock])});
 const {createOrderStores}=await import('../apps/web/src/order-store.ts'),{createDirectoryStores}=await import('../apps/web/src/directory-store.ts'),{createStockStore}=await import('../apps/web/src/stock-store.ts'),{createCostingStore}=await import('../apps/web/src/costing-store.ts');
 const factory=new IDBFactory(),raw=await new Promise<IDBDatabase>((ok,no)=>{
  const r=factory.open(db,7);r.onupgradeneeded=()=>{
   const base=r.result,tx=r.transaction!,workspace=base.createObjectStore('workspace_state');workspace.put({revision:legacy.revision,state:legacy.state},'current');workspace.put(draft,'restore_reserve');
   for(const j of legacy.journal)workspace.put(j,'journal:'+String(j.revision).padStart(16,'0'));
   createOrderStores(base);createDirectoryStores(base);createStockStore(base);createCostingStore(base);
   for(const [name,rows] of [['orders',legacy.orders],['order_operations',legacy.orderOperations],['directory_records',legacy.directoryRecords],['directory_operations',legacy.directoryOperations],['stock_ledgers',legacy.stockLedgers],['costing_versions',legacy.costingVersions]] as const)for(const row of rows)tx.objectStore(name).put(row);
  };r.onsuccess=()=>ok(r.result);r.onerror=()=>no(r.error);
 });
 const names=Array.from(raw.objectStoreNames),snapshot=(base:IDBDatabase)=>new Promise<unknown[]>((ok,no)=>{const tx=base.transaction(names),gets=names.map(name=>tx.objectStore(name).getAll());tx.oncomplete=()=>ok(gets.map(g=>g.result));tx.onabort=()=>no(tx.error)});
 const oldRows=await snapshot(raw);
 // A still-open incompatible writer blocks the upgrade. Closing that writer
 // permits the existing version-change path, not row migration.
 await assert.rejects(openLocalStore(factory,db),/заблокировано/i);
 raw.close();await new Promise(resolve=>setTimeout(resolve,0));
 const accepted=await openLocalStore(factory,db),upgraded=await new Promise<IDBDatabase>((ok,no)=>{const r=factory.open(db);r.onsuccess=()=>ok(r.result);r.onerror=()=>no(r.error)});
 assert.equal(upgraded.version,26);assert.deepEqual(Array.from(upgraded.objectStoreNames).filter(n=>n!=='saved_documents'&&n!=='cash_movements'&&n!=='purchase_plan_versions'&&n!=='bonus_movements'),names);assert.ok(upgraded.objectStoreNames.contains('saved_documents'));assert.ok(upgraded.objectStoreNames.contains('cash_movements'));assert.deepEqual(await snapshot(upgraded),oldRows);const empty=await new Promise<unknown[]>((ok,no)=>{const q=upgraded.transaction('saved_documents').objectStore('saved_documents').getAll();q.onsuccess=()=>ok(q.result);q.onerror=()=>no(q.error);});assert.deepEqual(empty,[]);const emptyCash=await new Promise<unknown[]>((ok,no)=>{const q=upgraded.transaction('cash_movements').objectStore('cash_movements').getAll();q.onsuccess=()=>ok(q.result);q.onerror=()=>no(q.error);});assert.deepEqual(emptyCash,[]);const emptyPlans=await new Promise<unknown[]>((ok,no)=>{const q=upgraded.transaction('purchase_plan_versions').objectStore('purchase_plan_versions').getAll();q.onsuccess=()=>ok(q.result);q.onerror=()=>no(q.error);});assert.deepEqual(emptyPlans,[]);upgraded.close();
 await assert.rejects(new Promise<IDBDatabase>((ok,no)=>{const r=factory.open(db,7);r.onsuccess=()=>ok(r.result);r.onerror=()=>no(r.error)}),/version/i);
 assert.deepEqual(await accepted.readRestoreReserve(),draft);
 const old=(await accepted.readLocalOrder(order.id))!;assert.equal(old.materialPlan,undefined);assert.equal(old.confirmed,true);
 assert.deepEqual(await accepted.applyLocalOrder(oldEvent),old);
 const issued=await accepted.applyLocalOrder(cmd(old,'legacy-issue',{type:'fulfill_line',lineId:'cake',quantityMilli:1000}));
 assert.equal(issued.lines[0].fulfilledMilli,1000);assert.equal(issued.lines[0].manufacturedMilli,undefined);assert.equal((await stock(accepted)).physicalMilli,1000);assert.equal((await stock(accepted)).reservedMilli,0);
 const after=await accepted.exportBackup(7);assert.deepEqual(after.stockLedgers,draft.stockLedgers);assert.deepEqual(after.costingVersions,draft.costingVersions);accepted.close();
});

test('V2 archive rejects re-signed changed recipe contribution, pin and missing/forged scope; restored immutable source remains old after rename/detach',async()=>{
 const {s,order,flour}=await fixture(),before=await s.exportBackup(4);
 const {revision:_,unitPrice:__,...input}=flour;await s.updateLocalCatalogItem({...input,name:'new flour name'},0,'rename');
 const bad=cmd(order,'confirm',confirmAction());await assert.rejects(s.applyLocalOrder(bad),/изменил|верси|материал/i);
 const proposal=(await s.readLocalOrderStockSnapshot(order.id))!.materialProposal!,plan={lineIds:proposal.lineIds,pins:proposal.pins,groups:proposal.groups.map(({catalogId,unit,contributions,quantityMilli})=>({catalogId,unit,contributions,quantityMilli:quantityMilli!}))};
 const o=await s.applyLocalOrder(cmd(order,'confirm',{type:'confirm',materialPlan:plan}));
 const archive=await s.exportBackup(4),target=await openLocalStore(new IDBFactory(),db);
 const {orderActionFingerprint}=await import('../packages/domain/src/orders.ts'),{stockActionFingerprintV2}=await import('../packages/domain/src/stock.ts');
 for(const edit of [(a:any)=>{a.orders[0].events[0].action.materialPlan.groups[0].contributions[0].exact='3/10';a.orders[0].events[0].action.materialPlan.groups[0].quantityMilli=300;a.stockLedgers[0].events[1].action.lines[0].quantityMilli=300;},
  (a:any)=>{a.orders[0].events[0].action.materialPlan.pins[0].ledgerRevision=2;},
  (a:any)=>{a.orders[0].events[0].stock.version=1;}]){
  const forged=structuredClone(archive) as any;edit(forged);const event=forged.orders[0].events[0],receipt=forged.orderOperations.find((r:any)=>r.opId==='confirm');
  receipt.fingerprint=JSON.stringify([event.stock.version===2?'stock-v2':'stock-v1',orderActionFingerprint(event.action),event.stock]);
  const stockEvent=forged.stockLedgers[0].events[1];stockEvent.fingerprint=stockActionFingerprintV2(forged.stockLedgers[0].scope,stockEvent.opId,stockEvent.action);
  assert.throws(()=>validateBackup(forged));await assert.rejects(target.previewBackup(forged));
 }
 await target.restoreBackup(archive,await target.previewBackup(archive));assert.deepEqual(await target.readLocalOrder(order.id),o);assert.deepEqual((await target.readLocalOrderStockSnapshot(order.id))?.costingSources[0].snapshot,before.costingVersions[0].snapshot);
 // V2 command replay must bind the original order AND stock revisions.
 await assert.rejects(target.applyLocalOrder({...cmd(o,'confirm',{type:'confirm',materialPlan:plan}),expectedRevision:1}));
 assert.deepEqual(await s.exportBackup(4),archive);target.close();s.close();
});

test('nonrepresentable aggregate requires explicit proposed or corrected legal total, and untracked components never become tracked later',async()=>{
 const {s}=await fixture(),box=await s.createLocalCatalogItem({businessId,id:'otherbox',name:'otherbox',kind:'product',unit:'piece',unitCost:null,priceRule:{kind:'manual',unitPrice:null}},'create-otherbox');
 await s.applyLocalStock({businessId,catalogId:'otherbox',unit:'piece',opId:'open-box',expectedRevision:0,action:{type:'opening',quantityMilli:1000}});
 const u=await s.createLocalCatalogItem({businessId,id:'untracked',name:'untracked',kind:'product',unit:'kg',unitCost:null,priceRule:{kind:'manual',unitPrice:null}},'create-untracked');
 await s.saveLocalCosting({businessId,id:'fraction',revision:0,name:'fraction',kind:'kit',output:{quantityMilli:3000,unit:'piece'},lines:[{id:'one',label:'box',category:'packaging',consumed:{quantityMilli:1000,unit:'piece'},rate:{kind:'catalog',item:box}},{id:'u',label:'unknown stock',category:'material',consumed:{quantityMilli:600,unit:'kg'},rate:{kind:'catalog',item:u}}],overhead:{kind:'fixed',amount:0},priceRule:{kind:'manual',unitPrice:null}},null,'save-fraction');
 const kit=await s.applyLocalCostingToCatalog({businessId,generation:0,costingId:'fraction',costingRevision:0,catalogId:'fraction-card',expectedRevision:null,newName:'fraction',opId:'apply-fraction'});
 const o=await s.createLocalOrder({businessId,id:'fraction-order',lines:[line('a',kit,1000),line('b',kit,1000)]},'fraction-order');
 const proposal=(await s.readLocalOrderStockSnapshot(o.id))!.materialProposal!,g=proposal.groups[0];assert.deepEqual([g.exact,g.quantityMilli,g.suggestedMilli],['2/3',null,1000]);assert.deepEqual(proposal.pins.map(p=>[p.catalogId,p.ledgerRevision]),[['otherbox',1],['untracked',null]]);
 const plan={lineIds:proposal.lineIds,pins:proposal.pins,groups:[{catalogId:g.catalogId,unit:g.unit,contributions:g.contributions,quantityMilli:0}]};
 const before=await s.exportBackup(4);
 await assert.rejects(s.applyLocalOrder(cmd(o,'bad',{type:'confirm',materialPlan:{...plan,groups:[{...plan.groups[0],quantityMilli:500}]}})));
 assert.deepEqual(await s.exportBackup(4),before);
 let confirmed=await s.applyLocalOrder(cmd(o,'confirmed',{type:'confirm',materialPlan:plan}));
 assert.equal((await stock(s,'otherbox')).reservedMilli,0);assert.equal((await stock(s,'otherbox')).reservations.length,1);
 await s.applyLocalStock({businessId,catalogId:'untracked',unit:'kg',opId:'enable-later',expectedRevision:0,action:{type:'opening',quantityMilli:2000}});
 confirmed=await s.applyLocalOrder(cmd(confirmed,'issue-a',{type:'fulfill_line',lineId:'a',quantityMilli:1000,material:{pins:[{catalogId:'otherbox',revision:2}],actual:[{catalogId:'otherbox',quantityMilli:1000}]}}));
 assert.equal((await stock(s,'otherbox')).physicalMilli,0);assert.equal((await stock(s,'untracked')).physicalMilli,2000);assert.equal((await s.readLocalStock('untracked'))?.events.length,1);
 const end=await s.exportBackup(7);assert.deepEqual(validateBackup(end),end);s.close();
});

test('archive reserve observations never rewind the same SKU catalogue version across V1/V2 confirmations',async()=>{
 const {s,order,flour}=await fixture();
 await s.applyLocalOrder(cmd(order,'confirm-a',confirmAction()));
 const {revision:_,unitPrice:__,...input}=flour,current=await s.updateLocalCatalogItem({...input,name:'new flour name'},0,'rename');
 const direct=await s.createLocalOrder({businessId,id:'direct',lines:[line('sale',current,100)]},'direct-create');
 await s.applyLocalOrder(cmd(direct,'confirm-direct',{type:'confirm'}));
 const cake=(await s.readLocalCatalogItem('cake-card'))!,b=await s.createLocalOrder({businessId,id:'second',lines:[line('cake',cake,2000)]},'second-create');
 const proposal=(await s.readLocalOrderStockSnapshot(b.id))!.materialProposal!;
 const plan={lineIds:proposal.lineIds,pins:proposal.pins,groups:proposal.groups.map(({catalogId,unit,contributions,quantityMilli})=>({catalogId,unit,contributions,quantityMilli:quantityMilli!}))};
 await s.applyLocalOrder(cmd(b,'confirm-b',{type:'confirm',materialPlan:plan}));
 const archive=await s.exportBackup(4),target=await openLocalStore(new IDBFactory(),db);
 assert.deepEqual(validateBackup(archive),archive);await target.restoreBackup(archive,await target.previewBackup(archive));
 const before=await target.exportBackup(4),forged=structuredClone(archive) as any;
 const {orderActionFingerprint}=await import('../packages/domain/src/orders.ts'),{stockActionFingerprintV2}=await import('../packages/domain/src/stock.ts');
 for(const [opId,version] of [['confirm-a',1],['confirm-b',0]] as const){
  const event=forged.orders.flatMap((r:any)=>r.events).find((e:any)=>e.opId===opId);
  event.action.materialPlan.pins[0].catalogVersion=version;
  const receipt=forged.orderOperations.find((r:any)=>r.opId===opId);receipt.fingerprint=JSON.stringify(['stock-v2',orderActionFingerprint(event.action),event.stock]);
  const ledger=forged.stockLedgers[0],stockEvent=ledger.events.find((e:any)=>e.opId===opId);stockEvent.action.lines[0].source.catalogVersion=version;stockEvent.fingerprint=stockActionFingerprintV2(ledger.scope,opId,stockEvent.action);
 }
 assert.throws(()=>validateBackup(forged),/склад|истори|согласован/i);
 await assert.rejects(target.previewBackup(forged));await assert.rejects(target.restoreBackup(forged,await target.previewBackup(archive)));
 assert.deepEqual(await target.exportBackup(4),before);assert.deepEqual(await s.exportBackup(4),archive);target.close();s.close();
});

test('completion act never treats manufactured-but-not-issued items or cancelled remainder as work; stock and money remain unchanged',async()=>{
 const {s,order}=await fixture(),context={businessId,businessName:'QA',demo:false};
 const {buildOrderDocument,orderDocumentObservationCurrent}=await import('../apps/web/src/order-document.ts');
 try{
  const confirmed=await s.applyLocalOrder(cmd(order,'confirm',confirmAction()));
  const made=await s.applyLocalOrder(cmd(confirmed,'make',{type:'manufacture_line',lineId:'cake',quantityMilli:1000,material:actual(320,2)}));
  assert.equal(made.lines[0].fulfilledMilli,0);assert.equal(made.lines[0].manufacturedMilli,1000);
  assert.throws(()=>buildOrderDocument(made,context,'act',{mode:'partial',lineIds:['cake']}),/выполн/i);
  const issued=await s.applyLocalOrder(cmd(made,'issue',{type:'fulfill_line',lineId:'cake',quantityMilli:1000,material:{pins:[],actual:[]}}));
  const canceled=await s.applyLocalOrder(cmd(issued,'cancel',{type:'cancel_all',material:{pins:[{catalogId:'flour',revision:3}],actual:[]}}));
  const before=await s.exportBackup(7);
  const doc=buildOrderDocument(canceled,context,'act',{mode:'partial',lineIds:['cake']});
  assert.match(doc.text,/cake — 1 шт\. × 3,00 ₽ = 3,00 ₽/);assert.equal(doc.payable,null);
  assert.throws(()=>buildOrderDocument(canceled,context,'act',{mode:'full',lineIds:['cake']}),/выполн/i);
  assert.equal(orderDocumentObservationCurrent(doc,await s.readLocalOrderDocumentSnapshot(order.id),context),true);
  assert.deepEqual(await s.exportBackup(7),before);
 }finally{s.close();}
});

test('dated receipt and refund on a material order validate the complete archive without adding stock effects',async()=>{
 const {s,order}=await fixture();try{
  const confirmed=await s.applyLocalOrder(cmd(order,'confirm',confirmAction())),before=await s.exportBackup(4);
  const payment={date:'2027-01-02',method:'cash',account:'Касса'} as const,receive=cmd(confirmed,'dated-receive',{type:'receive',amount:orderSummary(confirmed).total!,payment});
  const paid=await s.applyLocalOrder(receive),paidArchive=await s.exportBackup(4);
  assert.deepEqual(paidArchive.stockLedgers,before.stockLedgers);assert.deepEqual(paidArchive.costingVersions,before.costingVersions);assert.deepEqual(paid.materialPlan,confirmed.materialPlan);assert.deepEqual(paid.payments[0].payment,payment);assert.ok(!Object.hasOwn((paidArchive.orders[0] as any).events.at(-1),'stock'));
  const cancelled=await s.applyLocalOrder(cmd(paid,'cancel',{type:'cancel_all',material:{pins:[{catalogId:'flour',revision:2}],actual:[]}})),cancelledArchive=await s.exportBackup(7);
  const refund=cmd(cancelled,'dated-refund',{type:'refund',amount:orderSummary(cancelled).refundDue!,payment:{date:'2027-01-03',method:'cash',account:'Касса'}}),finished=await s.applyLocalOrder(refund),after=await s.exportBackup(7);
  assert.equal(orderSummary(finished).netReceived,0);assert.deepEqual(after.stockLedgers,cancelledArchive.stockLedgers);assert.deepEqual(after.costingVersions,before.costingVersions);assert.ok(!Object.hasOwn((after.orders[0] as any).events.at(-1),'stock'));assert.deepEqual(validateBackup(after),after);
  assert.deepEqual(await s.applyLocalOrder(receive),finished);assert.deepEqual(await s.applyLocalOrder(refund),finished);assert.deepEqual(await s.exportBackup(7),after);
 }finally{s.close();}
});
