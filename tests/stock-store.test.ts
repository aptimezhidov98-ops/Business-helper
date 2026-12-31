import {v1Ledger} from './v1-stock-fixture.ts';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {IDBFactory} from 'fake-indexeddb';
import {openLocalStore,type StateRecord,validateBackup} from '../apps/web/src/local-store.ts';
import {createDirectoryStores} from '../apps/web/src/directory-store.ts';
import {createOrderStores,makeOrderStore} from '../apps/web/src/order-store.ts';
import {createWorkspace,initialState,setTheme} from '../packages/domain/src/workspace.ts';
import {createCatalogItem,snapshotCatalogItem,type CatalogInput} from '../packages/domain/src/catalog.ts';
import {applyStockCommand,createStockLedger,stockSummary,type StockAction,type StockCommand,type StockLedger,type StockLedgerV2} from '../packages/domain/src/stock.ts';
const DB='stock-test',open=(f:IDBFactory)=>openLocalStore(f,DB);
const sku=(id='sku',businessId='biz'):Required<CatalogInput>=>({businessId,id,name:'QA товар',kind:'product',unit:'piece',active:true,unitCost:null,priceRule:{kind:'manual',unitPrice:null}});
const action=(opId:string,expectedRevision:number,action:StockAction,catalogId='sku'):StockCommand=>({businessId:'biz',catalogId,unit:'piece',opId,expectedRevision,action});
const opening=(quantityMilli=0)=>action('opening',0,{type:'opening',quantityMilli});
const intake=(quantityMilli=5000)=>action('intake',1,{type:'intake',quantityMilli});
const state=createWorkspace(initialState(),'biz','QA','universal');
async function seed(f=new IDBFactory()){const s=await open(f);await s.updateState(()=>state);await s.createLocalCatalogItem(sku(),'catalog-create');return s;}
function rawOpen(f:IDBFactory,version?:number,upgrade?:(db:IDBDatabase,tx:IDBTransaction)=>void):Promise<IDBDatabase>{
 return new Promise((ok,no)=>{const r=f.open(DB,version);if(upgrade)r.onupgradeneeded=()=>upgrade(r.result,r.transaction!);r.onsuccess=()=>ok(r.result);r.onerror=()=>no(r.error);});
}
function readRows(db:IDBDatabase,names:string[]):Promise<unknown[][]>{return Promise.all(names.map(name=>new Promise<unknown[]>((ok,no)=>{const tx=db.transaction(name),r=tx.objectStore(name).getAll();tx.oncomplete=()=>ok(r.result);tx.onabort=()=>no(tx.error);})));}
function write(db:IDBDatabase,store:string,work:(s:IDBObjectStore)=>void):Promise<void>{return new Promise((ok,no)=>{const tx=db.transaction(store,'readwrite');tx.oncomplete=()=>ok();tx.onabort=()=>no(tx.error);work(tx.objectStore(store));});}
const oldStores=['orders','order_operations','directory_records','directory_operations'];
const physical=(ledger:StockLedgerV2)=>stockSummary(v1Ledger(ledger)).physicalMilli;
function linkedOrder(item= createCatalogItem(sku())){return {businessId:'biz',id:'order',title:'QA заказ',lines:[{id:'one',label:item.name,unit:'piece' as const,quantityMilli:2000,unitPrice:1000,unitCost:null,catalogSnapshot:snapshotCatalogItem(item,'biz')}]};}

test('additive actual v4 migration leaves raw prior rows and V2 reserve unchanged; V3 export and V2 stockless restore',async()=>{
 const f=new IDBFactory(),item=createCatalogItem(sku());
 let raw=await rawOpen(f,4,(db,tx)=>{
  const ws=db.createObjectStore('workspace_state');ws.add({revision:1,state},'current');ws.add({revision:1,businessId:'biz'},'journal:0000000000000001');
  createDirectoryStores(db);createOrderStores(db);
  tx.objectStore('directory_records').add({businessId:'biz',kind:'catalog',entityId:'sku',operationKeys:['biz:catalog-create'],record:item});
  tx.objectStore('directory_operations').add({businessId:'biz',kind:'catalog',entityId:'sku',opId:'catalog-create',revision:0,fingerprint:JSON.stringify(['catalog','biz','sku',0,item.name,item.kind,item.unit,item.active,item.unitCost,item.unitPrice,['manual',null]])});
 });
 const old=makeOrderStore(raw,r=>(r as StateRecord).state.workspace!.id,()=>false),created=await old.createLocalOrder(linkedOrder(item),'order-create');
 const confirmed=await old.applyLocalOrder({businessId:'biz',orderId:'order',opId:'order-confirm',expectedRevision:created.revision,action:{type:'confirm'}});
 const payment={businessId:'biz',orderId:'order',opId:'payment',expectedRevision:confirmed.revision,action:{type:'receive' as const,amount:1000}};
 const paid=await old.applyLocalOrder(payment);
 const rows=await readRows(raw,oldStores),v2={formatVersion:2,state,revision:1,draft:null,journal:[{revision:1,businessId:'biz'}],orders:rows[0],orderOperations:rows[1],directoryRecords:rows[2],directoryOperations:rows[3]};
 await write(raw,'workspace_state',s=>s.put(v2,'restore_reserve'));raw.close();
 const s=await open(f);assert.deepEqual(await s.readRestoreReserve(),v2);
 const v3=await s.exportBackup(3);assert.equal(v3.formatVersion,3);assert.deepEqual(v3.stockLedgers,[]);
 assert.deepEqual(await s.exportBackup(2),v2);assert.deepEqual(await s.readLocalOrder('order'),paid);assert.equal(await s.readLocalStock('sku'),null);
 assert.deepEqual(await s.applyLocalOrder(payment),paid);
 assert.deepEqual(await s.createLocalCatalogItem(sku(),'catalog-create'),item);
 raw=await rawOpen(f,15);assert.equal(raw.version,15);assert.ok(raw.objectStoreNames.contains('stock_ledgers'));assert.deepEqual(await readRows(raw,oldStores),rows);raw.close();
 await s.restoreBackup(v2,await s.previewBackup(v2));assert.deepEqual((await s.exportBackup(3)).stockLedgers,[]);assert.deepEqual(await s.readLocalOrder('order'),paid);s.close();
});

test('manual opening zero, scope/catalog checks, concurrent exact replay, stale and invalid actions; untouched order history',async()=>{
 const f=new IDBFactory(),s=await seed(f),peer=await open(f);
 const o=await s.createLocalOrder(linkedOrder(),'order-create');await s.applyLocalOrder({businessId:'biz',orderId:o.id,opId:'confirm',expectedRevision:0,action:{type:'confirm'}});
 const before=await s.exportBackup(3);assert.equal(await s.readLocalStock('sku'),null);
 await assert.rejects(s.applyLocalStock(intake()));await assert.rejects(s.applyLocalStock({...opening(),catalogId:'missing'}));
 await assert.rejects(s.applyLocalStock({...opening(),businessId:'foreign'}));await assert.rejects(s.applyLocalStock({...opening(),unit:'kg'}));
 await s.createLocalCatalogItem({...sku('service'),kind:'service',unit:'hour'},'service-create');
 await assert.rejects(s.applyLocalStock({...opening(),catalogId:'service'}));await assert.rejects(s.applyLocalStock(opening(1)));
 const [zero,other]=await Promise.all([s.applyLocalStock(opening()),peer.applyLocalStock(opening())]);assert.deepEqual(zero,other);assert.equal(physical(zero),0);assert.equal(zero.events.length,1);
 const [a,b]=await Promise.all([s.applyLocalStock(intake()),peer.applyLocalStock(intake())]);assert.deepEqual(a,b);assert.equal(physical(a),5000);assert.equal(a.events.length,2);
 await assert.rejects(s.applyLocalStock(intake(1000)));await assert.rejects(s.applyLocalStock(action('stale',1,{type:'adjust',physicalMilli:0})));
 const competing=await Promise.allSettled([s.applyLocalStock(action('count-a',2,{type:'adjust',physicalMilli:3000})),peer.applyLocalStock(action('count-b',2,{type:'adjust',physicalMilli:3000}))]);assert.equal(competing.filter(v=>v.status==='fulfilled').length,1);
 const final=await s.applyLocalStock(action('writeoff',3,{type:'writeoff',quantityMilli:1000}));assert.equal(physical(final),2000);
 const forbidden:StockAction[]=[{type:'reserve',orderId:'order',lines:[{lineId:'one',quantityMilli:1000,source:{businessId:'biz',catalogId:'sku',catalogVersion:0,unit:'piece'}}]},...(['fulfill','cancel','return'] as const).map(type=>({type,orderId:'order',lineId:'one',quantityMilli:1000}))];
 for(const a of forbidden)await assert.rejects(s.applyLocalStock(action(`bad-${a.type}`,4,a)),/заказ|недоступ/i);
 assert.deepEqual(await s.applyLocalStock(intake()),final);assert.deepEqual(await s.applyLocalStock(opening()),final);
 const after=await s.exportBackup(3);assert.deepEqual(after.stockLedgers,[final]);assert.deepEqual(after.orders,before.orders);assert.deepEqual(after.orderOperations,before.orderOperations);
 assert.equal(stockSummary(v1Ledger(final)).reservedMilli,0);assert.deepEqual(await s.exportBackup('full'),after);await assert.rejects(s.exportBackup(2),/склад/i);
 s.close();peer.close();const again=await open(f);assert.deepEqual(await again.readLocalStock('sku'),final);again.close();
});

test('V3 stock exact restore and reserve, stock changes stale legacy preview, V2 refuses data loss and V1 is settings-only',async()=>{
 const f=new IDBFactory(),s=await seed(f),old=await s.exportBackup(2),oldPreview=await s.previewBackup(old);
 await s.applyLocalStock(opening(10000));const ledger=await s.applyLocalStock(intake());const archive=await s.exportBackup(3);
 await assert.rejects(s.previewBackup(old),/склад/i);await assert.rejects(s.restoreBackup(old,oldPreview),/склад|измен/i);
 assert.deepEqual(await s.exportBackup(3),archive);assert.equal(await s.readRestoreReserve(),null);
 const settings=await s.exportBackup();await s.updateState(v=>setTheme(v,'finance'));await s.restoreBackup(settings,(await s.readState()).revision);assert.deepEqual(await s.readLocalStock('sku'),ledger);
 const target=await open(new IDBFactory()),preview=await target.previewBackup(archive);assert.equal(preview.counts?.stockLedgers,1);assert.equal(preview.counts?.stockEvents,2);
 await target.restoreBackup(archive,preview);const imported=await target.exportBackup(3);assert.deepEqual(imported.stockLedgers,[ledger]);assert.deepEqual(imported.directoryOperations,archive.directoryOperations);
 const peer=await open(f),p=await s.previewBackup(archive);await peer.applyLocalStock(action('later',2,{type:'intake',quantityMilli:1000}));const latest=await s.exportBackup(3);
 await assert.rejects(s.restoreBackup(archive,p),/изменил|провер/i);
 await s.restoreBackup(archive,await s.previewBackup(archive));assert.deepEqual(await s.readRestoreReserve(),latest);assert.deepEqual(await s.readLocalStock('sku'),ledger);
 await assert.rejects(peer.applyLocalStock(action('stale',3,{type:'adjust',physicalMilli:0})),/восстановлен|обновите/i);
 await assert.rejects(peer.readLocalStock('sku'),/восстановлен|обновите/i);assert.deepEqual(await s.applyLocalStock(intake()),ledger);
 peer.close();s.close();target.close();
});

test('corrupt, duplicate, foreign, missing-catalog and order-driven archive ledgers are refused even for a genuine historical order',async()=>{
 const s=await seed(),o=await s.createLocalOrder(linkedOrder(),'order-create');await s.applyLocalOrder({businessId:'biz',orderId:o.id,opId:'confirm',expectedRevision:0,action:{type:'confirm'}});
 const ledger=await s.applyLocalStock(opening(10000)),archive=await s.exportBackup(3);
 const foreign=applyStockCommand(createStockLedger({...createCatalogItem(sku()),businessId:'foreign'}),{...opening(),businessId:'foreign'});
 const missing=applyStockCommand(createStockLedger(createCatalogItem(sku('missing'))),{...opening(),catalogId:'missing'});
 const wrongUnit=applyStockCommand(createStockLedger(createCatalogItem({...sku(),unit:'kg'})),{...opening(),unit:'kg'});
 const legitimateDomainOnly=applyStockCommand(v1Ledger(ledger),action('reserve-for-existing-order',1,{type:'reserve',orderId:'order',lines:[{lineId:'one',quantityMilli:2000,source:{businessId:'biz',catalogId:'sku',catalogVersion:0,unit:'piece'}}]}));
 const renamed={...ledger,events:ledger.events.map(e=>({...e,opId:'renamed'}))};
 for(const rows of [[foreign],[missing],[wrongUnit],[ledger,ledger],[renamed],[legitimateDomainOnly],[createStockLedger(createCatalogItem(sku()))]]){
  const bad={...archive,stockLedgers:rows};assert.throws(()=>validateBackup(bad));await assert.rejects(s.previewBackup(bad));
 }
 assert.deepEqual(await s.exportBackup(3),archive);assert.equal(await s.readRestoreReserve(),null);s.close();
});

test('catalog edits/merge/replace cannot change tracked unit/kind; backup pins include stock and mixed failures commit nothing',async()=>{
 const f=new IDBFactory(),s=await seed(f),peer=await open(f),ledger=await s.applyLocalStock(opening(10000));
 const initial=await s.exportBackup(3);await assert.rejects(s.updateLocalCatalogItem({...sku(),unit:'kg'},0,'wrong-unit'),/склад/i);await assert.rejects(s.updateLocalCatalogItem({...sku(),kind:'recipe'},0,'wrong-kind'),/склад/i);
 assert.deepEqual(await s.exportBackup(3),initial);
 const plan=async(unit:'piece'|'kg',replace:boolean)=>({snapshot:await s.readDirectorySnapshot('catalog'),commands:[{kind:'catalog' as const,input:{...sku(),unit,name:'QA изменён'},expectedRevision:0,opId:'target-edit',...(replace?{replace:true as const}:{})},{kind:'catalog' as const,input:sku('other'),expectedRevision:null,opId:'other-create'}]});
 await assert.rejects(s.appendDirectoryImport(await plan('kg',false)),/склад/i);
 await assert.rejects(s.prepareDirectoryReplacementBackup(await plan('kg',true)),/склад/i);assert.equal(await s.readRestoreReserve(),null);assert.deepEqual(await s.exportBackup(3),initial);
 const valid=await plan('piece',true),pin=await s.prepareDirectoryReplacementBackup(valid);assert.deepEqual(await s.readRestoreReserve(),initial);
 await peer.applyLocalStock(intake());const changed=await s.exportBackup(3);await assert.rejects(s.appendDirectoryImport({...valid,replacementBackup:pin}));assert.deepEqual(await s.exportBackup(3),changed);assert.deepEqual(await s.readRestoreReserve(),initial);
 const fresh=await s.prepareDirectoryReplacementBackup(valid);assert.deepEqual(await s.appendDirectoryImport({...valid,replacementBackup:fresh}),{count:2,replayed:false});
 assert.deepEqual(await s.appendDirectoryImport({...valid,replacementBackup:fresh}),{count:2,replayed:true});assert.deepEqual(await s.readRestoreReserve(),changed);assert.deepEqual((await s.exportBackup(3)).stockLedgers,changed.stockLedgers);
 const allowed=await s.updateLocalCatalogItem({...sku(),name:'Другое имя',active:false,unitCost:0},1,'allowed-edit');assert.equal(allowed.revision,2);assert.equal(physical((await s.readLocalStock('sku'))!),15000);assert.equal(physical(ledger),10000);
 s.close();peer.close();
});

test('failed stock write and failed full restore rollback all stock/history/reserve atomically',async()=>{
 const f=new IDBFactory(),s=await seed(f);await s.applyLocalStock(opening(10000));const before=await s.exportBackup(3),raw=await rawOpen(f,15);
 const proto=Object.getPrototypeOf(raw.transaction('stock_ledgers').objectStore('stock_ledgers')) as IDBObjectStore,put=proto.put;
 proto.put=function(this:IDBObjectStore,...args:Parameters<IDBObjectStore['put']>){const r=put.apply(this,args);if(this.name==='stock_ledgers')this.transaction.abort();return r;};
 try{await assert.rejects(s.applyLocalStock(intake()));await assert.rejects(s.restoreBackup(before,await s.previewBackup(before)));}finally{proto.put=put;raw.close();}
 assert.deepEqual(await s.exportBackup(3),before);assert.equal(await s.readRestoreReserve(),null);assert.equal(physical(await s.applyLocalStock(intake())),15000);s.close();
});

test('stock archive list must be dense, not a sparse array disguised by an extra property',async()=>{
 const s=await seed(),ledger=await s.applyLocalStock(opening()),archive=await s.exportBackup(3);
 const malformed=Object.assign(new Array<StockLedger>(1),{extra:ledger});
 assert.throws(()=>validateBackup({...archive,stockLedgers:malformed}));
 assert.deepEqual(await s.exportBackup(3),archive);s.close();
});

test('full archive stock event bound is aggregate across SKUs; exact replay at the limit succeeds but new events do not',async()=>{
 const s=await seed();await s.createLocalCatalogItem(sku('other'),'other-catalog');
 const archive=await s.exportBackup(3),scope=createStockLedger(createCatalogItem(sku())).scope;
 // A large valid fixture built in O(n), rather than replaying n prefixes.
 const events=Array.from({length:20000},(_,i)=>{
  const opId=i===0?'opening':`adjust-${i}`,action:StockAction=i===0?{type:'opening',quantityMilli:0}:{type:'adjust',physicalMilli:0};
  return {opId,revision:i+1,action,fingerprint:JSON.stringify([scope.businessId,scope.catalogId,scope.unit,opId,action])};
 });
 const atLimit={...archive,stockLedgers:[{scope,events}]};
 await s.restoreBackup(atLimit,await s.previewBackup(atLimit));const before=await s.exportBackup(3),reserve=await s.readRestoreReserve();
 assert.equal(before.stockLedgers[0].events.length,20000);
 assert.deepEqual(await s.applyLocalStock(opening()),before.stockLedgers[0]);
 await assert.rejects(s.applyLocalStock(action('next',20000,{type:'adjust',physicalMilli:0})),/предел/i);
 await assert.rejects(s.applyLocalStock({...opening(),catalogId:'other'}),/предел/i);
 assert.deepEqual(await s.exportBackup(3),before);assert.deepEqual(await s.readRestoreReserve(),reserve);s.close();
});

test('valid stockless v4 archive at the V2 byte limit remains exportable, previewable and recoverable after migration',async()=>{
 const f=new IDBFactory(),item=createCatalogItem(sku()),cap=16*1024*1024,currentNote='x'.repeat(1000);
 const makeLegacy=(note:string)=>({formatVersion:2 as const,state,revision:1,draft:null,journal:[{revision:1,businessId:'biz'}],orders:[],orderOperations:[],directoryRecords:[
  {businessId:'biz',kind:'catalog',entityId:'sku',operationKeys:['biz:catalog-create'],record:item},
  {businessId:'biz',kind:'client',entityId:'client',operationKeys:['biz:client-0','biz:client-1'],record:{businessId:'biz',id:'client',revision:1,name:'QA Client',phone:null,contact:null,note:currentNote}},
 ],directoryOperations:[
  {businessId:'biz',kind:'catalog',entityId:'sku',opId:'catalog-create',revision:0,fingerprint:JSON.stringify(['catalog','biz','sku',0,item.name,item.kind,item.unit,item.active,item.unitCost,item.unitPrice,['manual',null]])},
  {businessId:'biz',kind:'client',entityId:'client',opId:'client-0',revision:0,fingerprint:JSON.stringify(['client','biz','client',0,'QA Client',null,null,note])},
  {businessId:'biz',kind:'client',entityId:'client',opId:'client-1',revision:1,fingerprint:JSON.stringify(['client','biz','client',1,'QA Client',null,null,currentNote])},
 ]});
 const size=(value:unknown)=>Buffer.byteLength(JSON.stringify(value));
 const bytes=cap-1-size(makeLegacy('')),makeNote=(n:number)=>'я'.repeat(Math.floor(n/2))+'x'.repeat(n%2);
 const v2=makeLegacy(makeNote(bytes));assert.equal(size(v2),16777215);assert.equal(size({...v2,formatVersion:3,stockLedgers:[]}),16777233);
 assert.equal(validateBackup(v2).formatVersion,2);assert.throws(()=>validateBackup({...v2,formatVersion:3,stockLedgers:[]}),/предел/i);
 let raw=await rawOpen(f,4,(db,tx)=>{
  const ws=db.createObjectStore('workspace_state');ws.add({revision:v2.revision,state},'current');ws.add(v2.journal[0],'journal:0000000000000001');ws.add(v2,'restore_reserve');
  createDirectoryStores(db);createOrderStores(db);
  for(const entry of v2.directoryRecords)tx.objectStore('directory_records').add(entry);
  for(const receipt of v2.directoryOperations)tx.objectStore('directory_operations').add(receipt);
 });
 const oldRows=await readRows(raw,oldStores);raw.close();const s=await open(f);
 assert.deepEqual(await s.readRestoreReserve(),v2);
 assert.deepEqual(await s.exportBackup(2),v2); // RED: V3 overhead formerly made even legal V2 export impossible.
 const preview=await s.previewBackup(v2);assert.equal(preview.currentToken,JSON.stringify([0,v2]));
 await assert.rejects(s.exportBackup(3),/предел/i);assert.deepEqual(await s.exportBackup('full'),v2);
 assert.equal(await s.readLocalStock('sku'),null);await assert.rejects(s.applyLocalStock(opening()),/предел/i);
 const plan={snapshot:await s.readDirectorySnapshot('client'),commands:[{kind:'client' as const,input:{businessId:'biz',id:'client',name:'QA changed',phone:null,contact:null,note:currentNote},expectedRevision:1,opId:'replace-client',replace:true as const}]};
 await assert.rejects(s.prepareDirectoryReplacementBackup(plan),/предел/i);assert.deepEqual(await s.readRestoreReserve(),v2);
 await assert.rejects(s.restoreBackup(v2,preview),/предел/i); // New journal entry itself would exceed even V2.
 raw=await rawOpen(f,15);assert.deepEqual(await readRows(raw,oldStores),oldRows);assert.deepEqual(await readRows(raw,['stock_ledgers']),[[]]);raw.close();
 // A valid V2 source that leaves precisely enough room for the new journal.
 // Its projected V2 still fits, but the V3 wrapper cannot fit at that limit.
 const small=makeLegacy(''),growth=size({...small,revision:2,journal:[...small.journal,{revision:2,businessId:'biz'}]})-size(small);
 const recoverable=makeLegacy(makeNote(bytes-growth));
 await s.restoreBackup(recoverable,await s.previewBackup(recoverable));
 const recovered=await s.exportBackup('full');assert.equal(recovered.formatVersion,2);assert.equal(size(recovered),cap-1);
 assert.deepEqual(await s.readRestoreReserve(),v2);assert.deepEqual(recovered.directoryOperations,recoverable.directoryOperations);
 await assert.rejects(s.exportBackup(3),/предел/i);assert.equal(await s.readLocalStock('sku'),null);
 // The explicit replacement can reduce the current card size while preserving
 // its large old receipt, so a valid V2 pin must work and the result fits V3.
 const shrink={snapshot:await s.readDirectorySnapshot('client'),commands:[{...plan.commands[0],input:{...plan.commands[0].input,note:null}}]};
 const pin=await s.prepareDirectoryReplacementBackup(shrink);assert.equal(pin.currentToken,JSON.stringify([1,recovered]));assert.deepEqual(await s.readRestoreReserve(),recovered);
 assert.deepEqual(await s.appendDirectoryImport({...shrink,replacementBackup:pin}),{count:1,replayed:false});
 const after=await s.exportBackup(3);assert.equal(after.formatVersion,3);assert.deepEqual(after.stockLedgers,[]);
 assert.deepEqual(after.directoryOperations.slice(0,3),recovered.directoryOperations);assert.equal((await s.readLocalClient('client'))?.note,null);
 assert.deepEqual(await s.appendDirectoryImport({...shrink,replacementBackup:pin}),{count:1,replayed:true});assert.deepEqual(await s.readRestoreReserve(),recovered);s.close();
});
