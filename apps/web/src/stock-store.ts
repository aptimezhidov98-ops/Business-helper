import {stockSummary,stockActionFingerprint,type StockAction,type StockCommand,type StockLedger,type StockScope} from '../../../packages/domain/src/stock.ts';
import type {CatalogItem} from '../../../packages/domain/src/catalog.ts';
import type {ExpectedStockEffect,OrderStockView} from './order-stock.ts';
import type {StockDirectorySnapshot,OrderStockSnapshot} from './stock-view.ts';

// One durable event ledger per explicit SKU. No stored balance or extra receipt table.
export const STOCK_STORE='stock_ledgers';
export type StockReturnCommand=StockScope&{readonly opId:string;readonly expectedRevision:number;readonly expectedOrderRevision:number;readonly orderId:string;readonly lineId:string;readonly quantityMilli:number};
export interface LocalStockStore{
 readLocalStock(catalogId:string):Promise<StockLedger|null>;
 readLocalStockDirectory():Promise<StockDirectorySnapshot>;
 readLocalOrderStockSnapshot(orderId:string):Promise<OrderStockSnapshot|null>;
 readLocalOrderStock(orderId:string):Promise<OrderStockView|null>;
 applyLocalStock(command:StockCommand):Promise<StockLedger>;
 applyLocalStockReturn(command:StockReturnCommand):Promise<StockLedger>;
}
export function createStockStore(db:IDBDatabase):void{
 if(!db.objectStoreNames.contains(STOCK_STORE))db.createObjectStore(STOCK_STORE,{keyPath:['scope.businessId','scope.catalogId']});
}
function manual(action:StockAction):boolean{return !!action&&['opening','intake','adjust','writeoff'].includes(action.type);}
export function assertManualStockAction(action:StockAction):void{
 if(!manual(action))throw new Error('Складские операции заказа недоступны через ручное движение.');
}
function assertCatalog(ledger:StockLedger,item:CatalogItem|null):void{
 if(!item||item.kind!=='product'||item.id!==ledger.scope.catalogId||item.businessId!==ledger.scope.businessId||item.unit!==ledger.scope.unit)
  throw new Error('Склад привязан к виду товара, бизнесу и единице измерения. Изменение несовместимо со складом.');
}
/** Replay the pure domain as the only source of physical quantities. */
function validateStockLedger(raw:unknown,item:CatalogItem|null):StockLedger{
 const ledger=raw as StockLedger;
 stockSummary(ledger);assertCatalog(ledger,item);
 return ledger;
}
export function validateStockArchive(businessId:string|null,rows:readonly unknown[],catalog:ReadonlyMap<string,CatalogItem>,maxRows:number,effects:readonly ExpectedStockEffect[],orderRevisions:ReadonlyMap<string,number>):StockLedger[]{
 const key=(scope:{businessId:string;catalogId:string},opId:string)=>JSON.stringify([scope.businessId,scope.catalogId,opId]);
 const expected=new Map<string,ExpectedStockEffect>();
 for(const effect of effects){const id=key(effect.scope,effect.opId);if(expected.has(id))throw new Error('Складская операция заказа повторяется.');expected.set(id,effect);}
 const seen=new Set<string>(),returns=new Set<string>(),result:StockLedger[]=[];let eventCount=0;
 const lineKey=(orderId:string,lineId:string)=>JSON.stringify([orderId,lineId]);
 const invalid=()=>new Error('История склада и подтверждения заказа не согласованы.');
 for(let index=0;index<rows.length;index++){
  if(!Object.hasOwn(rows,index))throw new Error('История склада не согласована.');
  const ledger=rows[index] as StockLedger;
  if(!ledger||!Array.isArray(ledger.events)||!ledger.scope||ledger.scope.businessId!==businessId||seen.has(ledger.scope.catalogId))throw new Error('История склада не согласована.');
  eventCount+=ledger.events.length;
  if(eventCount>maxRows)throw new Error('Копия превышает локальный предел количества складских операций.');
  const validated=validateStockLedger(ledger,catalog.get(ledger.scope.catalogId)??null);
  const lastOrderRevision=new Map<string,number>(),issued=new Set<string>();
  for(const event of validated.events){
   const action=event.action;if(manual(action))continue;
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
   if(!effect||effect.scope.unit!==validated.scope.unit||effect.revision!==event.revision||event.fingerprint!==stockActionFingerprint(effect.scope,effect.opId,effect.action)||effect.orderRevision<=previous)throw invalid();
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
 assertCatalog(validateStockLedger(raw,current),next);
}
