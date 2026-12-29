import {stockSummary,stockActionFingerprint,type StockAction,type StockCommand,type StockLedger} from '../../../packages/domain/src/stock.ts';
import type {CatalogItem} from '../../../packages/domain/src/catalog.ts';
import type {ExpectedStockEffect,OrderStockView} from './order-stock.ts';

// One durable event ledger per explicit SKU. No stored balance or extra receipt table.
export const STOCK_STORE='stock_ledgers';
export interface LocalStockStore{
 readLocalStock(catalogId:string):Promise<StockLedger|null>;
 readLocalOrderStock(orderId:string):Promise<OrderStockView|null>;
 applyLocalStock(command:StockCommand):Promise<StockLedger>;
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
export function validateStockArchive(businessId:string|null,rows:readonly unknown[],catalog:ReadonlyMap<string,CatalogItem>,maxRows:number,effects:readonly ExpectedStockEffect[]):StockLedger[]{
 const key=(scope:{businessId:string;catalogId:string},opId:string)=>JSON.stringify([scope.businessId,scope.catalogId,opId]);
 const expected=new Map<string,ExpectedStockEffect>();
 for(const effect of effects){const id=key(effect.scope,effect.opId);if(expected.has(id))throw new Error('Складская операция заказа повторяется.');expected.set(id,effect);}
 const seen=new Set<string>(),result:StockLedger[]=[];let eventCount=0;
 for(let index=0;index<rows.length;index++){
  if(!Object.hasOwn(rows,index))throw new Error('История склада не согласована.');
  const ledger=rows[index] as StockLedger;
  if(!ledger||!Array.isArray(ledger.events)||!ledger.scope||ledger.scope.businessId!==businessId||seen.has(ledger.scope.catalogId))throw new Error('История склада не согласована.');
  eventCount+=ledger.events.length;
  if(eventCount>maxRows)throw new Error('Копия превышает локальный предел количества складских операций.');
  const validated=validateStockLedger(ledger,catalog.get(ledger.scope.catalogId)??null);
  for(const event of validated.events){
   if(manual(event.action))continue;
   const id=key(validated.scope,event.opId),effect=expected.get(id);
   if(!effect||effect.scope.unit!==validated.scope.unit||effect.revision!==event.revision||event.fingerprint!==stockActionFingerprint(effect.scope,effect.opId,effect.action))throw new Error('История склада и подтверждения заказа не согласованы.');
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
