import {storedOrderFingerprint,type StoredOrderEvent} from '../apps/web/src/order-stock.ts';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {IDBFactory} from 'fake-indexeddb';
import {openLocalStore,type LocalStore,type StateRecord,validateBackup} from '../apps/web/src/local-store.ts';
import {makeOrderStore} from '../apps/web/src/order-store.ts';
import {createWorkspace} from '../packages/domain/src/workspace.ts';
import {snapshotCatalogItem,type CatalogItem,type CatalogInput} from '../packages/domain/src/catalog.ts';
import {orderSummary,type Order,type OrderAction,type OrderLineInput} from '../packages/domain/src/orders.ts';
import {applyStockCommand,stockActionFingerprint,stockSummary,stockSummaryV4,stockCommandFingerprintV4,type StockAction,type StockLedger,type StockLedgerV4} from '../packages/domain/src/stock.ts';
const DB='stock-return-test',open=(f:IDBFactory)=>openLocalStore(f,DB);
const sku=(id='sku'):Required<CatalogInput>=>({businessId:'biz',id,name:`QA ${id}`,kind:'product',unit:'piece',active:true,unitCost:null,priceRule:{kind:'manual',unitPrice:10000}});
const command=(order:Order,opId:string,action:OrderAction)=>({businessId:'biz',orderId:order.id,opId,expectedRevision:order.revision,action});
const mov=(s:LocalStore,catalogId:string,opId:string,expectedRevision:number,action:StockAction)=>s.applyLocalStock({businessId:'biz',catalogId,unit:'piece',expectedRevision,opId,action});
const start=(s:LocalStore,catalogId='sku',quantityMilli=10000)=>mov(s,catalogId,`opening-${catalogId}`,0,{type:'opening',quantityMilli});
const line=(id:string,item:CatalogItem,quantityMilli=10000):OrderLineInput=>({id,label:item.name,unit:item.unit,quantityMilli,unitPrice:10000,unitCost:null,catalogSnapshot:snapshotCatalogItem(item,'biz')});
const order=(s:LocalStore,id:string,lines:readonly OrderLineInput[])=>s.createLocalOrder({businessId:'biz',id,lines},`create-${id}`);
const confirm=(s:LocalStore,o:Order)=>s.applyLocalOrder(command(o,`confirm-${o.id}`,{type:'confirm'}));
const issue=(s:LocalStore,o:Order,opId:string,qty:number,lineId='line')=>s.applyLocalOrder(command(o,opId,{type:'fulfill_line',lineId,quantityMilli:qty}));
const ledger=(s:LocalStore,id='sku')=>s.readLocalStock(id).then(value=>value!);
const ret=(o:Order,l:StockLedgerV4,opId:string,quantityMilli:number,lineId='line')=>({...l.scope,opId,expectedRevision:l.events.length,expectedOrderRevision:o.revision,orderId:o.id,lineId,quantityMilli});
async function seed(f=new IDBFactory()){const s=await open(f);await s.updateState(w=>createWorkspace(w,'biz','QA','universal'));const item=await s.createLocalCatalogItem(sku(),'catalog-create');return {s,item};}
const balance=async(s:LocalStore,id='sku')=>{const x=stockSummaryV4(await ledger(s,id));return [x.physicalMilli,x.reservedMilli,x.availableMilli,x.shortMilli];};
function rawOpen(f:IDBFactory):Promise<IDBDatabase>{const r=f.open(DB);return new Promise((ok,no)=>{r.onsuccess=()=>ok(r.result);r.onerror=()=>no(r.error);});}

test('physical return after partial issue/cancel replenishes FIFO shortage, without financial refund, reopening or modifying order receipts',async()=>{
 const {s,item}=await seed();await start(s);let o=await confirm(s,await order(s,'first',[line('line',item)]));o=await s.applyLocalOrder(command(o,'pay',{type:'receive',amount:50000}));
 o=await issue(s,o,'issue-four',4000);o=await s.applyLocalOrder(command(o,'cancel-six',{type:'cancel_all'}));assert.equal(orderSummary(o).total,40000);assert.equal(orderSummary(o).refundDue,10000);
 await confirm(s,await order(s,'second',[line('line',item,8000)]));assert.deepEqual(await balance(s),[6000,6000,0,2000]);
 const before=await s.exportBackup(7),request=ret(o,await ledger(s),'return-two',2000),returned=await s.applyLocalStockReturn(request);assert.deepEqual(await balance(s),[8000,8000,0,0]);
 const row=stockSummaryV4(returned).reservations.filter(r=>'returnedMilli'in r).find(r=>r.orderId===o.id)!;assert.equal(row.returnedMilli,2000);assert.equal(row.fulfilledMilli,4000);assert.equal(row.cancelledMilli,6000);assert.equal(row.outstandingMilli,0);
 const effect=returned.events.at(-1)!;assert.equal(effect.opId,'return-two');assert.deepEqual(effect.action,{type:'return',orderId:o.id,lineId:'line',quantityMilli:2000,orderRevision:o.revision});
 assert.deepEqual(await s.readLocalOrder(o.id),o);assert.equal(orderSummary(o).refundDue,10000);const after=await s.exportBackup(7);assert.deepEqual(after.orders,before.orders);assert.deepEqual(after.orderOperations,before.orderOperations);
 assert.equal((await s.readLocalOrderStock(o.id))?.lines[0].reservation?.returnedMilli,2000);assert.deepEqual(await s.applyLocalStockReturn(request),returned);
 const refunded=await s.applyLocalOrder(command(o,'cash-return',{type:'refund',amount:10000}));assert.equal(orderSummary(refunded).refundDue,0);assert.deepEqual(await ledger(s),returned);
 const later=await mov(s,'sku','new-intake',returned.events.length,{type:'intake',quantityMilli:1000});assert.deepEqual(await s.applyLocalStockReturn(request),later);assert.deepEqual(await s.readLocalOrder(o.id),refunded);
 s.close();
});

test('actual fulfilled aggregate allows concurrent exact return once; stale, conflicting and over-return commands leave both histories unchanged',async()=>{
 const f=new IDBFactory(),{s,item}=await seed(f),peer=await open(f);await start(s);let o=await confirm(s,await order(s,'one',[line('line',item,5000),line('unissued',item,1000)]));
 const first=await issue(s,o,'issue-one',1000);o=await issue(s,first,'issue-two',2000);
 const current=await ledger(s),request=ret(o,current,'return-two',2000),[a,b]=await Promise.all([s.applyLocalStockReturn(request),peer.applyLocalStockReturn(request)]);
 assert.deepEqual(a,b);assert.equal(a.events.length,current.events.length+1);assert.equal(stockSummaryV4(a).reservations.filter(r=>'returnedMilli'in r).find(r=>r.lineId==='line')?.returnedMilli,2000);
 const before=await s.exportBackup(7);const bad=[{...request,quantityMilli:1000},{...request,expectedOrderRevision:first.revision},ret(o,current,'stale-ledger',1000),ret(first,a,'stale-order',1000),ret(o,a,'overreturn',2000),ret(o,a,'zero',0),ret(o,a,'unissued-return',1000,'unissued'),{...ret(o,a,'foreign',1000),businessId:'other'},{...ret(o,a,'wrong-sku',1000),catalogId:'missing'},{...ret(o,a,'wrong-unit',1000),unit:'kg' as const},{...ret(o,a,'wrong-line',1000),lineId:'missing'}];
 for(const c of bad)await assert.rejects(s.applyLocalStockReturn(c));
 assert.deepEqual(await s.exportBackup(7),before);assert.deepEqual(await s.applyLocalStockReturn(request),a);
 const last=await s.applyLocalStockReturn(ret(o,a,'remaining-one',1000));assert.equal(stockSummaryV4(last).reservations.filter(r=>'returnedMilli'in r).find(r=>r.lineId==='line')?.returnedMilli,3000);
 await assert.rejects(mov(s,'sku','manual-return',last.events.length,{type:'return',orderId:o.id,lineId:'line',quantityMilli:1000}));s.close();peer.close();
});

test('a return belongs to an explicitly tracked issued line, not a legacy/untracked line or another SKU with the same operation ID',async()=>{
 const f=new IDBFactory(),{s,item}=await seed(f),other=await s.createLocalCatalogItem(sku('other'),'other-create');
 const untracked=await confirm(s,await order(s,'untracked',[line('line',item,1000)])),untrackedIssued=await issue(s,untracked,'untracked-issue',1000);
 const old=await order(s,'legacy',[line('line',item,1000)]);s.close();const raw=await rawOpen(f),legacy=makeOrderStore(raw,r=>(r as StateRecord).state.workspace!.id,()=>false);const oldConfirmed=await legacy.applyLocalOrder(command(old,'old-confirm',{type:'confirm'})),oldIssued=await legacy.applyLocalOrder(command(oldConfirmed,'old-issue',{type:'fulfill_line',lineId:'line',quantityMilli:1000}));raw.close();
 const a=await open(f);await start(a);await start(a,'other');
 for(const o of [untrackedIssued,oldIssued])await assert.rejects(a.applyLocalStockReturn(ret(o,await ledger(a),`return-${o.id}`,1000)),/склад|отслеж|позици/i);
 let mixed=await confirm(a,await order(a,'multi',[line('a',item,2000),line('b',other,2000)]));mixed=await issue(a,mixed,'issue-a',2000,'a');mixed=await issue(a,mixed,'issue-b',2000,'b');
 const first=await a.applyLocalStockReturn(ret(mixed,await ledger(a),'return-shared',1000,'a')),before=await a.exportBackup(7);
 await assert.rejects(a.applyLocalStockReturn(ret(mixed,await ledger(a,'other'),'return-shared',1000,'b')));await assert.rejects(a.applyLocalStockReturn(ret(mixed,await ledger(a,'other'),'wrong-binding',1000,'a')));
 assert.deepEqual(await a.exportBackup(7),before);assert.deepEqual(await a.applyLocalStockReturn(ret(mixed,{...first,events:first.events.slice(0,-1)},'return-shared',1000,'a')),first);a.close();
});

test('V7 restores exact return with real historical pin, rejects forged absent/too early/future/reordered pins and over-return',async()=>{
 const {s,item}=await seed();await start(s);let o=await confirm(s,await order(s,'one',[line('line',item,5000)]));const first=await issue(s,o,'issue-first',2000);o=await issue(s,first,'issue-second',2000);
 const delivered=o,request=ret(o,await ledger(s),'return-one',1000),returned=await s.applyLocalStockReturn(request);o=await s.applyLocalOrder(command(o,'details',{type:'set_details',title:o.title,dueDate:o.dueDate,notes:'later',clientId:o.clientId}));
 const archive=await s.exportBackup(7),target=await open(new IDBFactory());await target.restoreBackup(archive,await target.previewBackup(archive));assert.deepEqual(await target.readLocalOrder(o.id),o);assert.deepEqual(await target.readLocalStock('sku'),returned);assert.deepEqual(await target.applyLocalStockReturn(request),returned);
 const final=returned.events.at(-1)!;assert.equal(final.action.type,'return');if(final.action.type!=='return')throw Error('return absent');
 const withReturn=(action:StockAction)=>({...returned,events:returned.events.map(e=>e===final?{...e,action,fingerprint:stockCommandFingerprintV4(returned.scope,{...returned.scope,opId:e.opId,expectedRevision:e.revision-1,action,...(e.executionDay?{executionDay:e.executionDay}:{})})}:e)});
 const noProof:StockAction={type:'return',orderId:o.id,lineId:'line',quantityMilli:1000};
 const invalid=[withReturn(noProof),withReturn({...final.action,orderRevision:1}),withReturn({...final.action,orderRevision:first.revision}),withReturn({...final.action,orderRevision:o.revision+1}),withReturn({...final.action,orderId:'other'}),withReturn({...final.action,quantityMilli:5000})];
 // The first delivery was sufficient for this return, but the stated order
 // revision already includes the second delivery, so moving it before that
 // second effect is inconsistent even with every fingerprint/revision repaired.
 const reordered=structuredClone(archive),record=reordered.orders[0] as {events:{action:OrderAction;stock?:{effects:{catalogId:string;revision:number}[]}}[]};
 const secondEffect=record.events.find(e=>e.action.type==='fulfill_line'&&e.stock?.effects[0].revision===4)!;secondEffect.stock!.effects[0].revision=5;
 const secondReceipt=reordered.orderOperations.find(row=>(row as {opId:string}).opId==='issue-second') as {fingerprint:string};
 secondReceipt.fingerprint=storedOrderFingerprint(secondEffect as unknown as StoredOrderEvent);
 const swapped={...returned,events:[...returned.events.slice(0,3),{...final,revision:4},{...returned.events[3],revision:5}]};
 const badReordered={...reordered,stockLedgers:[swapped]};assert.equal(stockSummaryV4(swapped).physicalMilli,7000);
 for(const bad of [...invalid.map(l=>({...archive,stockLedgers:[l]})),badReordered]){assert.throws(()=>validateBackup(bad));await assert.rejects(s.previewBackup(bad));}
 assert.deepEqual(await s.exportBackup(7),archive);assert.deepEqual(await s.readLocalOrder(o.id),o);assert.equal(orderSummary(delivered).total,50000);s.close();target.close();
});

test('aborted physical stock return writes nothing; retry and restore generation remain exact',async()=>{
 const f=new IDBFactory(),{s,item}=await seed(f);await start(s);let o=await confirm(s,await order(s,'one',[line('line',item,2000)]));o=await issue(s,o,'issue',2000);
 const before=await s.exportBackup(7),request=ret(o,await ledger(s),'one-return',1000),raw=await rawOpen(f),proto=Object.getPrototypeOf(raw.transaction('stock_ledgers').objectStore('stock_ledgers')) as IDBObjectStore,put=proto.put;
 proto.put=function(this:IDBObjectStore,...args:Parameters<IDBObjectStore['put']>){const r=put.apply(this,args);if(this.name==='stock_ledgers')this.transaction.abort();return r;};
 try{await assert.rejects(s.applyLocalStockReturn(request));}finally{proto.put=put;raw.close();}
 assert.deepEqual(await s.exportBackup(7),before);assert.equal(await s.readRestoreReserve(),null);const returned=await s.applyLocalStockReturn(request),archive=await s.exportBackup(7),peer=await open(f);
 await s.restoreBackup(archive,await s.previewBackup(archive));await assert.rejects(peer.applyLocalStockReturn(request),/восстановлен|обновите/i);assert.deepEqual(await s.applyLocalStockReturn(request),returned);assert.deepEqual(await s.readLocalOrder(o.id),o);
 // The return receipt is in the ledger, but a replay cannot pretend its
 // original fulfillment remains proven after the real order receipt is lost.
 const damaged=await rawOpen(f);await new Promise<void>((ok,no)=>{const tx=damaged.transaction('order_operations','readwrite');tx.objectStore('order_operations').delete(['biz','issue']);tx.oncomplete=()=>ok();tx.onabort=()=>no(tx.error);});
 await assert.rejects(s.applyLocalStockReturn(request),/истори|согласован|подтверждений/i);
 const retained=await new Promise<unknown>((ok,no)=>{const tx=damaged.transaction('stock_ledgers'),r=tx.objectStore('stock_ledgers').get(['biz','sku']);tx.oncomplete=()=>ok(r.result);tx.onabort=()=>no(tx.error);});
 assert.deepEqual(retained,returned);damaged.close();peer.close();s.close();
});
