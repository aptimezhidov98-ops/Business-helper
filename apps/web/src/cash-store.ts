// One immutable record per manually recorded movement, including transfer
// and reversal. Existing order payment events remain in the order store.
export const CASH_STORE='cash_movements';
export function createCashStore(db:IDBDatabase):void{
 if(!db.objectStoreNames.contains(CASH_STORE))db.createObjectStore(CASH_STORE,{keyPath:['businessId','id']});
}
