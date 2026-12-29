import {stockSummary,type StockAction,type StockCommand,type StockLedger} from '../../../packages/domain/src/stock.ts';
import type {CatalogItem} from '../../../packages/domain/src/catalog.ts';

// One durable event ledger per explicit SKU. No stored balance or extra receipt table.
export const STOCK_STORE='stock_ledgers';
export interface LocalStockStore{
 readLocalStock(catalogId:string):Promise<StockLedger|null>;
 applyLocalStock(command:StockCommand):Promise<StockLedger>;
}
export function createStockStore(db:IDBDatabase):void{
 if(!db.objectStoreNames.contains(STOCK_STORE))db.createObjectStore(STOCK_STORE,{keyPath:['scope.businessId','scope.catalogId']});
}
export function assertManualStockAction(action:StockAction):void{
 if(!action||!['opening','intake','adjust','writeoff'].includes(action.type))throw new Error('Складские операции заказа пока недоступны.');
}
function assertCatalog(ledger:StockLedger,item:CatalogItem|null):void{
 if(!item||item.kind!=='product'||item.id!==ledger.scope.catalogId||item.businessId!==ledger.scope.businessId||item.unit!==ledger.scope.unit)
  throw new Error('Склад привязан к виду товара, бизнесу и единице измерения. Изменение несовместимо со складом.');
}
/** Replay the pure domain as the only source of physical quantities. This
 * storage slice has no authoritative atomic order-effect evidence yet, so
 * even internally consistent order-related events are not accepted here. */
export function validateManualStockLedger(raw:unknown,item:CatalogItem|null):StockLedger{
 const ledger=raw as StockLedger;
 stockSummary(ledger);assertCatalog(ledger,item);
 for(const event of ledger.events)assertManualStockAction(event.action);
 return ledger;
}
export function validateStockArchive(businessId:string|null,rows:readonly unknown[],catalog:ReadonlyMap<string,CatalogItem>,maxRows:number):StockLedger[]{
 const seen=new Set<string>(),result:StockLedger[]=[];let eventCount=0;
 for(let index=0;index<rows.length;index++){
  if(!Object.hasOwn(rows,index))throw new Error('История склада не согласована.');
  const ledger=rows[index] as StockLedger;
  if(!ledger||!Array.isArray(ledger.events)||!ledger.scope||ledger.scope.businessId!==businessId||seen.has(ledger.scope.catalogId))throw new Error('История склада не согласована.');
  eventCount+=ledger.events.length;
  if(eventCount>maxRows)throw new Error('Копия превышает локальный предел количества складских операций.');
  const validated=validateManualStockLedger(ledger,catalog.get(ledger.scope.catalogId)??null);
  seen.add(validated.scope.catalogId);result.push(validated);
 }
 return result;
}
export function assertStockCatalogChange(raw:unknown,current:CatalogItem|null,next:CatalogItem):void{
 if(raw===undefined)return;
 assertCatalog(validateManualStockLedger(raw,current),next);
}
