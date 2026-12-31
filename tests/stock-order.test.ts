import {storedOrderFingerprint,type StoredOrderEvent} from '../apps/web/src/order-stock.ts';
import {v1Ledger} from './v1-stock-fixture.ts';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {IDBFactory} from 'fake-indexeddb';
import {openLocalStore,type LocalStore,type StateRecord,validateBackup} from '../apps/web/src/local-store.ts';
import {makeOrderStore} from '../apps/web/src/order-store.ts';
import {createWorkspace,setTheme} from '../packages/domain/src/workspace.ts';
import {snapshotCatalogItem,type CatalogItem,type CatalogInput} from '../packages/domain/src/catalog.ts';
import {orderSummary,orderActionFingerprint,type Order,type OrderAction,type OrderLineInput} from '../packages/domain/src/orders.ts';
import {applyStockCommand,stockActionFingerprint,stockSummary,type StockAction} from '../packages/domain/src/stock.ts';
const DB='stock-order-test',open=(f:IDBFactory)=>openLocalStore(f,DB);
const sku=(id='sku'):Required<CatalogInput>=>({businessId:'biz',id,name:`QA ${id}`,kind:'product',unit:'piece',active:true,unitCost:null,priceRule:{kind:'manual',unitPrice:10000}});
const command=(order:Order,opId:string,action:OrderAction)=>({businessId:'biz',orderId:order.id,opId,expectedRevision:order.revision,action});
const mov=(s:LocalStore,catalogId:string,opId:string,expectedRevision:number,action:StockAction)=>s.applyLocalStock({businessId:'biz',catalogId,unit:'piece',expectedRevision,opId,action});
const start=(s:LocalStore,catalogId='sku',quantityMilli=10000)=>mov(s,catalogId,`opening-${catalogId}`,0,{type:'opening',quantityMilli});
const line=(id:string,item:CatalogItem,quantityMilli=10000):OrderLineInput=>({id,label:item.name,unit:item.unit,quantityMilli,unitPrice:10000,unitCost:null,catalogSnapshot:snapshotCatalogItem(item,'biz')});
const order=(s:LocalStore,id:string,lines:readonly OrderLineInput[])=>s.createLocalOrder({businessId:'biz',id,lines},`create-${id}`);
const confirm=(s:LocalStore,o:Order)=>s.applyLocalOrder(command(o,`confirm-${o.id}`,{type:'confirm'}));
async function seed(f=new IDBFactory()){const s=await open(f);await s.updateState(w=>createWorkspace(w,'biz','QA','universal'));const item=await s.createLocalCatalogItem(sku(),'catalog-create');return {s,item};}
const summary=async(s:LocalStore,id='sku')=>stockSummary(v1Ledger((await s.readLocalStock(id))!));
const balance=async(s:LocalStore,id='sku')=>{const x=await summary(s,id);return [x.physicalMilli,x.reservedMilli,x.availableMilli,x.shortMilli];};
function rawOpen(f:IDBFactory):Promise<IDBDatabase>{const r=f.open(DB);return new Promise((ok,no)=>{r.onsuccess=()=>ok(r.result);r.onerror=()=>no(r.error);});}

test('10×100, receive500, fulfill4 and cancel6 atomically reserve/debit/release; cash refund does not return stock',async()=>{
 const {s,item}=await seed();await start(s);const draft=await order(s,'one',[line('line',item)]);
 const confirmed=await confirm(s,draft);assert.deepEqual(await balance(s),[10000,10000,0,0]);
 const view=await s.readLocalOrderStock('one');assert.equal(view?.state,'confirmed');assert.equal(view?.lines[0].binding.mode,'tracked');assert.equal(view?.lines[0].reservation?.reservedMilli,10000);
 const paid=await s.applyLocalOrder(command(confirmed,'pay',{type:'receive',amount:50000}));assert.deepEqual(await balance(s),[10000,10000,0,0]);
 const fulfill=command(paid,'fulfill-four',{type:'fulfill_line',lineId:'line',quantityMilli:4000}),delivered=await s.applyLocalOrder(fulfill);assert.deepEqual(await balance(s),[6000,6000,0,0]);
 const cancel=command(delivered,'cancel-six',{type:'cancel_line',lineId:'line',quantityMilli:6000}),closed=await s.applyLocalOrder(cancel);
 assert.equal(orderSummary(closed).total,40000);assert.equal(orderSummary(closed).refundDue,10000);assert.deepEqual(await balance(s),[6000,0,6000,0]);
 const ledger=await s.readLocalStock('sku');assert.equal(ledger?.events.length,4);
 const refunded=await s.applyLocalOrder(command(closed,'refund-cash',{type:'refund',amount:10000}));assert.equal(orderSummary(refunded).refundDue,0);assert.deepEqual(await s.readLocalStock('sku'),ledger);
 assert.deepEqual(await s.applyLocalOrder(fulfill),refunded);assert.deepEqual(await s.applyLocalOrder(cancel),refunded);assert.deepEqual(await confirm(s,draft),refunded);
 assert.deepEqual(await s.readLocalStock('sku'),ledger);await assert.rejects(mov(s,'sku','physical-return',4,{type:'return',orderId:'one',lineId:'line',quantityMilli:1000}),/заказ|недоступ/i);
 s.close();
});

test('FIFO shortage redistributes on intake and grouped cancellation, insufficient physical reservation blocks order fulfillment',async()=>{
 const {s,item}=await seed();await start(s,'sku',5000);
 const a=await confirm(s,await order(s,'a',[line('z',item,2000),line('a',item,2000)])),b=await confirm(s,await order(s,'b',[line('only',item,4000)]));
 assert.deepEqual(await balance(s),[5000,5000,0,3000]);assert.deepEqual((await summary(s)).reservations.map(r=>[r.orderId,r.lineId,r.reservedMilli,r.shortMilli]),[['a','a',2000,0],['a','z',2000,0],['b','only',1000,3000]]);
 await mov(s,'sku','intake',3,{type:'intake',quantityMilli:2000});assert.deepEqual(await balance(s),[7000,7000,0,1000]);
 const before=await s.exportBackup(3),beforeLedger=before.stockLedgers[0];
 assert.throws(()=>applyStockCommand(beforeLedger,{...beforeLedger.scope,opId:'incomplete-group',expectedRevision:beforeLedger.events.length,action:{type:'cancel_all',orderId:'a',lines:[{lineId:'a',quantityMilli:2000}]}}));
 await assert.rejects(s.applyLocalOrder(command(b,'too-early',{type:'fulfill_line',lineId:'only',quantityMilli:4000})),/резерв|остат/i);assert.deepEqual(await s.exportBackup(3),before);
 const cancelled=await s.applyLocalOrder(command(a,'cancel-all-a',{type:'cancel_all'}));assert.equal(cancelled.status,'cancelled');assert.deepEqual(await balance(s),[7000,4000,3000,0]);
 const ledger=v1Ledger((await s.readLocalStock('sku'))!);assert.equal(ledger.events.length,5);assert.equal(ledger.events[4].action.type,'cancel_all');assert.equal(ledger.events[4].opId,'cancel-all-a');
 assert.strictEqual(applyStockCommand(ledger,{...ledger.scope,opId:'cancel-all-a',expectedRevision:4,action:{type:'cancel_all',orderId:'a',lines:[{lineId:'z',quantityMilli:2000},{lineId:'a',quantityMilli:2000}]}}),ledger);
 const done=await s.applyLocalOrder(command(b,'deliver-b',{type:'fulfill_line',lineId:'only',quantityMilli:4000}));assert.equal(done.status,'completed');assert.deepEqual(await balance(s),[3000,0,3000,0]);s.close();
});

test('two SKU confirm rolls back order and first ledger when second write aborts; concurrent exact replay and stale order commands',async()=>{
 const f=new IDBFactory(),{s,item}=await seed(f),other=await s.createLocalCatalogItem(sku('other'),'other-catalog'),peer=await open(f);
 await start(s);await start(s,'other',5000);const draft=await order(s,'multi',[line('first',item,7000),line('second',other,3000)]),before=await s.exportBackup(3);
 const raw=await rawOpen(f),proto=Object.getPrototypeOf(raw.transaction('stock_ledgers').objectStore('stock_ledgers')) as IDBObjectStore,put=proto.put;let writes=0;
 proto.put=function(this:IDBObjectStore,...args:Parameters<IDBObjectStore['put']>){const r=put.apply(this,args);if(this.name==='stock_ledgers'&&++writes===2)this.transaction.abort();return r;};
 try{await assert.rejects(confirm(s,draft));}finally{proto.put=put;raw.close();}
 assert.equal(writes,2);assert.deepEqual(await s.exportBackup(3),before);assert.deepEqual(await s.readLocalOrder('multi'),draft);
 const [a,b]=await Promise.all([confirm(s,draft),confirm(peer,draft)]);assert.deepEqual(a,b);assert.deepEqual(await balance(s),[10000,7000,3000,0]);assert.deepEqual(await balance(s,'other'),[5000,3000,2000,0]);
 const both=await s.exportBackup(3);assert.equal(both.stockLedgers.every(l=>l.events.length===2),true);
 await assert.rejects(s.applyLocalOrder(command(draft,'stale',{type:'cancel_all'})));assert.deepEqual(await s.exportBackup(3),both);
 const cancelled=await peer.applyLocalOrder(command(a,'cancel-both',{type:'cancel_all'}));assert.equal(cancelled.status,'cancelled');assert.deepEqual(await balance(s),[10000,0,10000,0]);assert.deepEqual(await balance(s,'other'),[5000,0,5000,0]);s.close();peer.close();
});

test('explicit no-retroactive scopes distinguish manual untracked service and stale unknown; stale tracked requires reselection, future catalog edits cannot detach',async()=>{
 const f=new IDBFactory(),{s,item}=await seed(f),untracked=await s.createLocalCatalogItem(sku('untracked'),'untracked-create'),service=await s.createLocalCatalogItem({...sku('service'),kind:'service',unit:'service'},'service-create'),stale=await s.createLocalCatalogItem(sku('stale'),'stale-create');
 const old=await order(s,'legacy',[line('old',item,1000)]);s.close();const raw=await rawOpen(f),legacy=makeOrderStore(raw,r=>(r as StateRecord).state.workspace!.id,()=>false);const oldConfirmed=await legacy.applyLocalOrder(command(old,'old-confirm',{type:'confirm'}));raw.close();
 const a=await open(f);await start(a);const oldView=await a.readLocalOrderStock('legacy');assert.equal(oldView?.state,'legacy');await a.applyLocalOrder(command(oldConfirmed,'old-deliver',{type:'fulfill_line',lineId:'old',quantityMilli:1000}));assert.deepEqual(await balance(a),[10000,0,10000,0]);
 const d=await order(a,'mixed',[line('stock',item,2000),line('untracked',untracked,1000),line('service',service,1000),line('unknown',stale,1000),{id:'manual',label:item.name,unit:'piece',quantityMilli:1000,unitPrice:10000,unitCost:null}]);
 await a.updateLocalCatalogItem({...sku('stale'),name:'QA changed'},0,'stale-change');
 const renamed=await a.updateLocalCatalogItem({...sku(),name:'QA updated stock'},0,'sku-rename'),before=await a.exportBackup(7);
 await assert.rejects(confirm(a,d),/выбер|измен/i);assert.deepEqual(await a.exportBackup(7),before);
 const edited=await a.applyLocalOrder(command(d,'reselect',{type:'replace_draft',title:d.title,dueDate:d.dueDate,notes:d.notes,clientId:d.clientId,lines:[line('stock',renamed,2000),...d.lines.filter(l=>l.id!=='stock')]}));
 const confirmed=await confirm(a,edited),view=await a.readLocalOrderStock('mixed');assert.equal(view?.state,'confirmed');
 assert.deepEqual(view?.lines.map(l=>[l.binding.lineId,l.binding.mode]),[['manual','manual'],['service','service'],['stock','tracked'],['unknown','unknown'],['untracked','untracked']]);
 await start(a,'untracked',3000);await a.updateLocalCatalogItem({...sku(),name:'QA later',active:false},1,'sku-inactive');
 const fulfilled=await a.applyLocalOrder(command(confirmed,'deliver-untracked',{type:'fulfill_line',lineId:'untracked',quantityMilli:1000}));assert.deepEqual(await balance(a,'untracked'),[3000,0,3000,0]);
 await a.applyLocalOrder(command(fulfilled,'deliver-tracked',{type:'fulfill_line',lineId:'stock',quantityMilli:2000}));assert.deepEqual(await balance(a),[8000,0,8000,0]);a.close();
});

test('V3 validates order/stock evidence in both directions, restores exact effects, rejects missing scope and movements; stale restore guard',async()=>{
 const f=new IDBFactory(),{s,item}=await seed(f);await start(s);const draft=await order(s,'evidence',[line('line',item,5000)]),confirmed=await confirm(s,draft),delivered=await s.applyLocalOrder(command(confirmed,'deliver',{type:'fulfill_line',lineId:'line',quantityMilli:2000}));
 const archive=await s.exportBackup(7),ledger=archive.stockLedgers[0],target=await open(new IDBFactory());
 const missingMove={...archive,stockLedgers:[{...ledger,events:ledger.events.slice(0,-1)}]};
 const missingScope=structuredClone(archive);delete (missingScope.orders[0] as {events:Record<string,unknown>[]}).events[0].stock;
 const wrongRevision=structuredClone(archive),wrongEvent=(wrongRevision.orders[0] as {events:{action:OrderAction;stock:{effects:{revision:number}[]}}[]}).events[1];
 wrongEvent.stock.effects[0].revision++;
 const wrongReceipt=wrongRevision.orderOperations.find(row=>(row as {opId:string}).opId==='deliver') as {fingerprint:string};
 wrongReceipt.fingerprint=storedOrderFingerprint(wrongEvent as unknown as StoredOrderEvent);
 const lostLedger={...archive,stockLedgers:[]};
 const forged=applyStockCommand(v1Ledger(ledger),{...ledger.scope,opId:'forged',expectedRevision:ledger.events.length,action:{type:'reserve',orderId:'foreign-order',lines:[{lineId:'line',quantityMilli:1000,source:{businessId:'biz',catalogId:'sku',catalogVersion:0,unit:'piece'}}]}});
 const returned=applyStockCommand(v1Ledger(ledger),{...ledger.scope,opId:'uncoordinated-return',expectedRevision:ledger.events.length,action:{type:'return',orderId:'evidence',lineId:'line',quantityMilli:1000}});
 const reserveEvent=ledger.events[1];assert.equal(reserveEvent.action.type,'reserve');if(reserveEvent.action.type!=='reserve')throw Error('missing reserve');
 const wrongSource={...reserveEvent.action,lines:reserveEvent.action.lines.map(l=>({...l,source:{...l.source,catalogVersion:1}}))};
 const wrongHistory={...ledger,events:ledger.events.map(e=>e===reserveEvent?{...e,action:wrongSource,fingerprint:stockActionFingerprint(ledger.scope,e.opId,wrongSource)}:e)};
 for(const bad of [missingMove,missingScope,wrongRevision,lostLedger,...[forged,returned,wrongHistory].map(badLedger=>({...archive,stockLedgers:[badLedger]}))]){assert.throws(()=>validateBackup(bad));await assert.rejects(s.previewBackup(bad));}
 assert.deepEqual(await s.exportBackup(7),archive);assert.equal(await s.readRestoreReserve(),null);
 await target.restoreBackup(archive,await target.previewBackup(archive));assert.deepEqual(await target.readLocalOrder('evidence'),delivered);assert.deepEqual(await target.readLocalStock('sku'),ledger);assert.deepEqual(await target.readLocalOrderStock('evidence'),await s.readLocalOrderStock('evidence'));
 assert.deepEqual(await target.applyLocalOrder(command(confirmed,'deliver',{type:'fulfill_line',lineId:'line',quantityMilli:2000})),delivered);assert.deepEqual(await target.readLocalStock('sku'),ledger);
 const peer=await open(f);await s.restoreBackup(archive,await s.previewBackup(archive));await assert.rejects(peer.applyLocalOrder(command(delivered,'stale-after-restore',{type:'cancel_all'})),/восстановлен|обновите/i);assert.deepEqual(await s.readLocalStock('sku'),ledger);
 peer.close();s.close();target.close();
});

test('new explicit zero-tracked confirmation is not legacy and cannot be exported as V2; old V2 restore is explicit and V1 leaves stock evidence intact',async()=>{
 const {s,item}=await seed(),legacyCopy=await s.exportBackup(2),draft=await order(s,'untracked',[line('line',item,1000)]);const confirmed=await confirm(s,draft),view=await s.readLocalOrderStock('untracked');assert.equal(view?.state,'confirmed');assert.equal(view?.lines[0].binding.mode,'untracked');
 const archive=await s.exportBackup(3);assert.deepEqual(archive.stockLedgers,[]);await assert.rejects(s.exportBackup(2));
 const {stockLedgers:_,...legacy}=archive;assert.throws(()=>validateBackup({...legacy,formatVersion:2}));
 const missing=structuredClone(archive);delete (missing.orders[0] as {events:Record<string,unknown>[]}).events[0].stock;assert.throws(()=>validateBackup(missing));
 const settings=await s.exportBackup();await s.updateState(w=>setTheme(w,'finance'));await s.restoreBackup(settings,(await s.readState()).revision);assert.deepEqual(await s.readLocalOrder('untracked'),confirmed);assert.deepEqual(await s.readLocalOrderStock('untracked'),view);
 const before=await s.exportBackup(3);await s.restoreBackup(legacyCopy,await s.previewBackup(legacyCopy));assert.deepEqual(await s.readRestoreReserve(),before);assert.equal(await s.readLocalOrder('untracked'),null);s.close();
});

test('live exact replay with a lost ledger movement refuses to repair or rewrite either history',async()=>{
 const f=new IDBFactory(),{s,item}=await seed(f);await start(s);const draft=await order(s,'one',[line('line',item,5000)]),confirmed=await confirm(s,draft),fulfill=command(confirmed,'deliver',{type:'fulfill_line',lineId:'line',quantityMilli:2000}),delivered=await s.applyLocalOrder(fulfill);
 const ledger=(await s.readLocalStock('sku'))!,broken={...ledger,events:ledger.events.slice(0,-1)},raw=await rawOpen(f);
 const read=(name:string)=>new Promise<unknown[]>((ok,no)=>{const tx=raw.transaction(name),r=tx.objectStore(name).getAll();tx.oncomplete=()=>ok(r.result);tx.onabort=()=>no(tx.error);});
 const beforeOrders=await read('orders'),beforeReceipts=await read('order_operations');
 await new Promise<void>((ok,no)=>{const tx=raw.transaction('stock_ledgers','readwrite');tx.objectStore('stock_ledgers').put(broken);tx.oncomplete=()=>ok();tx.onabort=()=>no(tx.error);});
 for(const attempt of [()=>s.applyLocalOrder(fulfill),()=>confirm(s,draft),()=>s.applyLocalOrder(command(delivered,'cancel-after-loss',{type:'cancel_all'})),()=>s.readLocalOrderStock('one')])await assert.rejects(attempt,/склад|истори|операц/i);
 assert.deepEqual(await read('orders'),beforeOrders);assert.deepEqual(await read('order_operations'),beforeReceipts);assert.deepEqual(await read('stock_ledgers'),[broken]);raw.close();s.close();
});

test('historical directory damage only permits explicit unknown confirmation with proven absent stock; existing tracked ledger stays fail closed',async()=>{
 for(const tracked of [false,true]){
  const f=new IDBFactory(),{s,item}=await seed(f);if(tracked)await start(s);const draft=await order(s,'old-link',[line('line',item,1000),{id:'manual',label:'QA manual',unit:'piece',quantityMilli:1000,unitPrice:10000,unitCost:null}]);
  await s.updateLocalCatalogItem({...sku(),name:'QA later'},0,'catalog-change');
  const raw=await rawOpen(f),read=(name:string)=>new Promise<unknown[]>((ok,no)=>{const tx=raw.transaction(name),r=tx.objectStore(name).getAll();tx.oncomplete=()=>ok(r.result);tx.onabort=()=>no(tx.error);});
  const write=(work:(store:IDBObjectStore)=>void)=>new Promise<void>((ok,no)=>{const tx=raw.transaction('directory_operations','readwrite');work(tx.objectStore('directory_operations'));tx.oncomplete=()=>ok();tx.onabort=()=>no(tx.error);});
  const receipt=(await read('directory_operations')).find(r=>(r as {opId:string}).opId==='catalog-create'),ledgers=await read('stock_ledgers');
  await write(store=>store.delete(['biz','catalog-create']));
  const proto=Object.getPrototypeOf(raw.transaction('stock_ledgers').objectStore('stock_ledgers')) as IDBObjectStore,get=proto.get;let directLookup=0;
  proto.get=function(this:IDBObjectStore,...args:Parameters<IDBObjectStore['get']>){if(this.name==='stock_ledgers'&&JSON.stringify(args[0])===JSON.stringify(['biz','sku']))directLookup++;return get.apply(this,args);};
  try{
   if(tracked){await assert.rejects(confirm(s,draft));assert.deepEqual(await s.readLocalOrder(draft.id),draft);}
   else {
    const confirmed=await confirm(s,draft);assert.ok(confirmed.confirmed);assert.deepEqual(await confirm(s,draft),confirmed);assert.ok(directLookup>=2);
    await assert.rejects(s.exportBackup(3));await assert.rejects(s.readLocalOrderStock(draft.id));
   }
  }finally{proto.get=get;}
  assert.deepEqual(await read('stock_ledgers'),ledgers);await write(store=>store.put(receipt));raw.close();
  if(!tracked){const scope=await s.readLocalOrderStock(draft.id);assert.equal(scope?.lines[0].binding.mode,'unknown');assert.equal('observedCatalogRevision'in scope!.lines[0].binding&&scope!.lines[0].binding.observedCatalogRevision,null);assert.equal(scope?.lines[1].binding.mode,'manual');assert.deepEqual((await s.exportBackup(3)).stockLedgers,[]);await assert.rejects(s.exportBackup(2));}
  s.close();
 }
});

// A self-consistent manipulated receipt is not evidence that the actual
// confirmation could have observed two different ledgers for the same SKU.
type MutableConfirmScope={action:OrderAction;stock:{scope:{lineId:string;mode:string;observedCatalogRevision:number|null}[];effects:{catalogId:string;revision:number}[]}};
function reboundConfirm(archive:unknown,orderId:string){
 const value=archive as {orders:{orderId:string;events:MutableConfirmScope[]}[];orderOperations:{orderId:string;opId:string;fingerprint:string}[]};
 const event=value.orders.find(row=>row.orderId===orderId)!.events.find(event=>event.action.type==='confirm')!,receipt=value.orderOperations.find(row=>row.orderId===orderId&&row.opId===`confirm-${orderId}`)!;
 return {event,receipt,rebind:()=>{receipt.fingerprint=JSON.stringify(['stock-v1',orderActionFingerprint(event.action),event.stock]);}};
}
for(const mode of ['untracked','unknown'] as const)test(`forged ${mode} line cannot evade the same confirmed tracked SKU reservation even with rebound canonical receipts`,async()=>{
 const {s,item}=await seed();await start(s);const draft=await order(s,'two-lines',[line('a',item,2000),line('b',item,2000)]);await confirm(s,draft);
 const archive=await s.exportBackup(3);assert.deepEqual(await balance(s),[10000,4000,6000,0]);const malformed=structuredClone(archive),{event,rebind}=reboundConfirm(malformed,draft.id);
 const binding=event.stock.scope.find(row=>row.lineId==='b')!;binding.mode=mode;if(mode==='unknown')binding.observedCatalogRevision=null;rebind();
 const ledger=malformed.stockLedgers[0],reserve=ledger.events[1];assert.equal(reserve.action.type,'reserve');if(reserve.action.type!=='reserve')throw Error('reserve absent');
 const aOnly={...reserve.action,lines:reserve.action.lines.filter(row=>row.lineId==='a')};const corrupted={...malformed,stockLedgers:[{...ledger,events:[ledger.events[0],{...reserve,action:aOnly,fingerprint:stockActionFingerprint(ledger.scope,reserve.opId,aOnly)}]}]};
 const target=await open(new IDBFactory());const preview=await target.previewBackup(corrupted).then(value=>({value}),error=>({error}));
 if('value'in preview){
  // Reproduce the actual accepted restore and missed debit, not only a parser result.
  await target.restoreBackup(corrupted,preview.value);const confirmed=(await target.readLocalOrder(draft.id))!;
  await target.applyLocalOrder(command(confirmed,'deliver-b',{type:'fulfill_line',lineId:'b',quantityMilli:2000}));const actual=await balance(target);
  target.close();s.close();assert.fail(`malformed preview/restore accepted; delivering b left physical=${actual[0]}, reservation=${actual[1]}`);
 }
 assert.match(String(preview.error),/склад|истори|согласован/i);assert.throws(()=>validateBackup(corrupted));
 const pin=await target.previewBackup(archive);await assert.rejects(target.restoreBackup(corrupted,{...pin,sourceToken:JSON.stringify(corrupted)}),/склад|истори|согласован/i);
 assert.equal((await target.readState()).state.workspace,null);assert.deepEqual((await target.exportBackup(3)).orders,[]);assert.deepEqual(await s.exportBackup(3),archive);target.close();s.close();
});

test('scope observes one revision per SKU; lawful stale/current untracked lines stay untracked after later opening',async()=>{
 // The old snapshot is genuinely selected at its original revision first.
 const f=new IDBFactory(),seeded=await seed(f),a=seeded.s,old=await order(a,'mixed-old',[line('a',seeded.item,2000)]);
 const newer=await a.updateLocalCatalogItem({...sku(),name:'QA later'},0,'catalog-edit');
 const edited=await a.applyLocalOrder(command(old,'add-current',{type:'replace_draft',title:old.title,dueDate:old.dueDate,notes:old.notes,clientId:old.clientId,lines:[...old.lines,line('b',newer,2000)]}));
 const confirmed=await confirm(a,edited),view=await a.readLocalOrderStock(edited.id);
 assert.deepEqual(view?.lines.map(x=>['observedCatalogRevision'in x.binding?x.binding.observedCatalogRevision:null,x.binding.mode]),[[1,'unknown'],[1,'untracked']]);
 const archive=await a.exportBackup(3),forged=structuredClone(archive),{event,rebind}=reboundConfirm(forged,edited.id);
 event.stock.scope[0].mode='untracked';event.stock.scope[0].observedCatalogRevision=0;rebind();
 await assert.rejects(a.previewBackup(forged),/склад|истори|согласован/i);assert.throws(()=>validateBackup(forged));
 await start(a);let done=await a.applyLocalOrder(command(confirmed,'fulfill-a',{type:'fulfill_line',lineId:'a',quantityMilli:2000}));done=await a.applyLocalOrder(command(done,'fulfill-b',{type:'fulfill_line',lineId:'b',quantityMilli:2000}));assert.equal(done.status,'completed');assert.deepEqual(await balance(a),[10000,0,10000,0]);assert.deepEqual(await a.readLocalOrderStock(edited.id),view);
 a.close();
});

test('unknown/null observation is only the whole-confirmation historical fallback, never alongside a verified different SKU',async()=>{
 const {s,item}=await seed(),other=await s.createLocalCatalogItem(sku('other'),'other-create');await start(s);const draft=await order(s,'mixed-skus',[line('a',item,2000),line('b',other,2000)]);await confirm(s,draft);
 const archive=await s.exportBackup(3),forged=structuredClone(archive),{event,rebind}=reboundConfirm(forged,draft.id);event.stock.scope[1].mode='unknown';event.stock.scope[1].observedCatalogRevision=null;rebind();
 await assert.rejects(s.previewBackup(forged),/склад|истори|согласован/i);assert.throws(()=>validateBackup(forged));assert.deepEqual(await s.exportBackup(3),archive);s.close();
});

test('losing tracked ledger and historical directory receipt does not re-enable unknown confirmation or erase prior evidence',async()=>{
 const f=new IDBFactory(),{s,item}=await seed(f);await start(s);const first=await order(s,'tracked-first',[line('line',item,2000)]);await confirm(s,first);const next=await order(s,'next',[line('line',item,2000)]);
 const raw=await rawOpen(f),read=(name:string)=>new Promise<unknown[]>((ok,no)=>{const tx=raw.transaction(name),r=tx.objectStore(name).getAll();tx.oncomplete=()=>ok(r.result);tx.onabort=()=>no(tx.error);});
 const write=(name:string,key:IDBValidKey)=>new Promise<void>((ok,no)=>{const tx=raw.transaction(name,'readwrite');tx.objectStore(name).delete(key);tx.oncomplete=()=>ok();tx.onabort=()=>no(tx.error);});
 const orders=await read('orders'),receipts=await read('order_operations');
 await write('stock_ledgers',['biz','sku']);await assert.rejects(confirm(s,next));
 await write('directory_operations',['biz','catalog-create']);
 const outcome=await confirm(s,next).then(value=>({value}),error=>({error}));
 if('value'in outcome){
  const delivered=await s.applyLocalOrder(command(outcome.value,'deliver-with-lost-stock',{type:'fulfill_line',lineId:'line',quantityMilli:2000}));
  const ledgerCount=(await read('stock_ledgers')).length;raw.close();s.close();assert.fail(`lost stock and directory receipt allowed confirm/fulfill; status=${delivered.status}, ledgers=${ledgerCount}`);
 }
 assert.match(String(outcome.error),/склад|истори|согласован/i);await assert.rejects(s.applyLocalOrder(command(next,'deliver-with-lost-stock',{type:'fulfill_line',lineId:'line',quantityMilli:2000})));assert.deepEqual(await read('orders'),orders);assert.deepEqual(await read('order_operations'),receipts);assert.deepEqual(await read('stock_ledgers'),[]);raw.close();s.close();
});

test('stockless historical exception cannot bypass an inconsistent prior order receipt even on another order',async()=>{
 const f=new IDBFactory(),{s,item}=await seed(f),old=await order(s,'prior',[line('line',item,2000)]);await confirm(s,old);const next=await order(s,'next',[line('line',item,2000)]),raw=await rawOpen(f);
 const write=(name:string,key:IDBValidKey)=>new Promise<void>((ok,no)=>{const tx=raw.transaction(name,'readwrite');tx.objectStore(name).delete(key);tx.oncomplete=()=>ok();tx.onabort=()=>no(tx.error);});
 await write('order_operations',['biz','confirm-prior']);await write('directory_operations',['biz','catalog-create']);
 await assert.rejects(confirm(s,next),/склад|истори|согласован/i);assert.deepEqual(await s.readLocalOrder(next.id),next);raw.close();s.close();
});
