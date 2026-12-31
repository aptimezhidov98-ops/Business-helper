import type {StockLotEvidence} from '../../../packages/domain/src/stock-lots.ts';
import {stockSummaryV4,stockLedgerExpiryDayV4,stockCommandFingerprintV4,type StockActionV4,type StockCommandV4,type StockLedgerV4,type StockScope} from '../../../packages/domain/src/stock.ts';
import type {CatalogItem} from '../../../packages/domain/src/catalog.ts';
import type {ExpectedStockEffect,OrderStockView} from './order-stock.ts';
import type {ObservedStockDirectory,OrderStockSnapshot} from './stock-view.ts';

// One durable event ledger per explicit SKU. No stored balance or extra receipt table.
export const STOCK_STORE='stock_ledgers';
export type StockReturnCommand=StockScope&{readonly opId:string;readonly expectedRevision:number;readonly expectedOrderRevision:number;readonly orderId:string;readonly lineId:string;readonly quantityMilli:number;readonly lot?:StockLotEvidence};
export interface LocalStockStore{
 readLocalStock(catalogId:string):Promise<StockLedgerV4|null>;
 readLocalStockDirectory():Promise<ObservedStockDirectory>;
 readLocalOrderStockSnapshot(orderId:string):Promise<OrderStockSnapshot|null>;
 readLocalOrderStock(orderId:string):Promise<OrderStockView|null>;
 applyLocalStock(command:StockCommandV4):Promise<StockLedgerV4>;
 applyLocalStockReturn(command:StockReturnCommand):Promise<StockLedgerV4>;
}
export function createStockStore(db:IDBDatabase):void{
 if(!db.objectStoreNames.contains(STOCK_STORE))db.createObjectStore(STOCK_STORE,{keyPath:['scope.businessId','scope.catalogId']});
}
function manual(action:StockActionV4):boolean{return !!action&&['opening','intake','adjust','writeoff','expiry_enable','cost_enable','cost_method'].includes(action.type);}
export function assertManualStockAction(action:StockActionV4):void{
 if(!manual(action))throw new Error('Складские операции заказа недоступны через ручное движение.');
}
function assertCatalog(ledger:StockLedgerV4,item:CatalogItem|null):void{
 if(!item||item.kind!=='product'||item.id!==ledger.scope.catalogId||item.businessId!==ledger.scope.businessId||item.unit!==ledger.scope.unit)
  throw new Error('Склад привязан к виду товара, бизнесу и единице измерения. Изменение несовместимо со складом.');
}
/** Replay the pure domain as the only source of physical quantities. */
function validateStockLedgerV4(raw:unknown,item:CatalogItem|null):StockLedgerV4{
 const ledger=raw as StockLedgerV4;
 stockSummaryV4(ledger,stockLedgerExpiryDayV4(ledger));assertCatalog(ledger,item);
 return ledger;
}
export function validateStockArchive(businessId:string|null,rows:readonly unknown[],catalog:ReadonlyMap<string,CatalogItem>,maxRows:number,effects:readonly ExpectedStockEffect[],orderRevisions:ReadonlyMap<string,number>):StockLedgerV4[]{
 const key=(scope:{businessId:string;catalogId:string},opId:string)=>JSON.stringify([scope.businessId,scope.catalogId,opId]);
 const expected=new Map<string,ExpectedStockEffect>();
 for(const effect of effects){const id=key(effect.scope,effect.opId);if(expected.has(id))throw new Error('Складская операция заказа повторяется.');expected.set(id,effect);}
 const seen=new Set<string>(),returns=new Set<string>(),result:StockLedgerV4[]=[];let eventCount=0;
 const lineKey=(orderId:string,lineId:string)=>JSON.stringify([orderId,lineId]);
 const invalid=()=>new Error('История склада и подтверждения заказа не согласованы.');
 for(let index=0;index<rows.length;index++){
  if(!Object.hasOwn(rows,index))throw new Error('История склада не согласована.');
  const ledger=rows[index] as StockLedgerV4;
  if(!ledger||!Array.isArray(ledger.events)||!ledger.scope||ledger.scope.businessId!==businessId||seen.has(ledger.scope.catalogId))throw new Error('История склада не согласована.');
  eventCount+=ledger.events.length;
  if(eventCount>maxRows)throw new Error('Копия превышает локальный предел количества складских операций.');
  const validated=validateStockLedgerV4(ledger,catalog.get(ledger.scope.catalogId)??null);
  const lastOrderRevision=new Map<string,number>(),issued=new Set<string>();
  // Each durable reservation attests the then-current catalogue revision
  // for this SKU. Only this ledger orders those observations; a later
  // reservation cannot rewind the catalogue even after rename or restore.
  let observedCatalogRevision:number|null=null;
  for(const event of validated.events){
   const action=event.action;if(manual(action)||action.type==='purchase_intake')continue; // purchase evidence checked bijectively by full archive validator
   if(!('orderId'in action))throw invalid();
   const previous=lastOrderRevision.get(action.orderId)??0;
   if(action.type==='return'){
    // The verified pure replay already bounds returned quantity by prior
    // actual fulfillment minus all prior physical returns. The matching
    // receipt evidence below must also have established that fulfillment.
    const pin=action.orderRevision,current=orderRevisions.get(action.orderId);
    if(pin===undefined||current===undefined||pin>current||pin<previous||!issued.has(lineKey(action.orderId,action.lineId))||returns.has(event.opId))throw invalid();
    returns.add(event.opId);lastOrderRevision.set(action.orderId,pin);continue;
   }
   const id=key(validated.scope,event.opId),effect=expected.get(id);
   if(!effect||effect.scope.unit!==validated.scope.unit||effect.revision!==event.revision||effect.day!==event.lot?.day||event.fingerprint!==stockCommandFingerprintV4(effect.scope,{...effect.scope,opId:effect.opId,expectedRevision:event.revision-1,action:effect.action,...(event.lot?{lot:event.lot}:{}),...(event.cost?{cost:event.cost}:{})})||effect.orderRevision<=previous)throw invalid();
   if(action.type==='reserve'||action.type==='reserve_v2'){
    const revision=action.lines[0].source.catalogVersion;
    if((observedCatalogRevision!==null&&revision<observedCatalogRevision)||action.lines.some(line=>line.source.catalogVersion!==revision))throw invalid();
    observedCatalogRevision=revision;
   }
   lastOrderRevision.set(action.orderId,effect.orderRevision);
   if(action.type==='fulfill')issued.add(lineKey(action.orderId,action.lineId));
   expected.delete(id);
  }
  seen.add(validated.scope.catalogId);result.push(validated);
 }
 if(expected.size)throw new Error('В истории склада отсутствуют подтверждённые операции заказа.');
 return result;
}
export function assertStockCatalogChange(raw:unknown,current:CatalogItem|null,next:CatalogItem):void{
 if(raw===undefined)return;
 assertCatalog(validateStockLedgerV4(raw,current),next);
}
