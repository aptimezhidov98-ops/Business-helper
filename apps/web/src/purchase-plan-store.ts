import {minimumQuantity} from '../../../packages/domain/src/stock-minimum.ts';
import {nonNegativeInteger,positiveInteger,sumIntegers} from '../../../packages/domain/src/money.ts';
import {stockPurchaseBalancesAt,type StockLedgerV2,type StockUnit,type StockSummaryV2} from '../../../packages/domain/src/stock.ts';
import type {CatalogItem} from '../../../packages/domain/src/catalog.ts';
import type {Supplier} from '../../../packages/domain/src/suppliers.ts';
import type {StockDirectoryRow} from './stock-view.ts';

// A version is the operation receipt and the durable draft. No second mutable
// head or materialized stock balance. A later ordered/received lifecycle can
// refer to the same plan ID and effective quantities without treating a draft
// as stock or a purchase commitment.
export const PURCHASE_PLAN_STORE='purchase_plan_versions';
export function createPurchasePlanStore(db:IDBDatabase){if(!db.objectStoreNames.contains(PURCHASE_PLAN_STORE)){const store=db.createObjectStore(PURCHASE_PLAN_STORE,{keyPath:['snapshot.businessId','snapshot.id','snapshot.revision']});store.createIndex('by_operation',['snapshot.businessId','opId'],{unique:true});}}
export type PurchasePlanSource={readonly catalogId:string;readonly catalogRevision:number;readonly ledgerRevision:number;readonly name:string;readonly unit:StockUnit;readonly active:boolean;readonly shortMilli:number;readonly availableMilli:number;readonly minimumMilli:number};
export type PurchaseSupplierPin={readonly id:string;readonly revision:number;readonly name:string};
export type PurchasePlanRow={readonly source:PurchasePlanSource;readonly manualMilli:number|null;readonly quantityMilli:number;readonly supplier:PurchaseSupplierPin|null};
export type PurchasePlanSnapshot={readonly formatVersion:1;readonly businessId:string;readonly id:string;readonly revision:number;readonly state:'draft';readonly includeMinimum:boolean;readonly rows:readonly PurchasePlanRow[]};
export type PurchasePlanVersion={readonly opId:string;readonly snapshot:PurchasePlanSnapshot};
export type PurchaseDraftObservation={readonly businessId:string;readonly generation:number;readonly sources:readonly PurchasePlanSource[];readonly suppliers:readonly Supplier[];readonly latest:PurchasePlanSnapshot|null};
export type SavePurchaseDraft={readonly generation:number;readonly expectedRevision:number|null;readonly opId:string;readonly snapshot:PurchasePlanSnapshot};
const invalid=()=>new Error('Черновик закупки повреждён или не согласован. Данные не изменены.');
export class PurchaseDraftConflictError extends Error{constructor(message='Версия черновика или исходные данные изменились. Сравните актуальные данные.'){super(message);this.name='PurchaseDraftConflictError';}}
const exact=(v:unknown,keys:readonly string[]):v is Record<string,unknown>=>typeof v==='object'&&v!==null&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
function id(v:unknown):string{if(typeof v!=='string'||!/^[a-zA-Z0-9_-]{1,128}$/.test(v))throw invalid();return v;}
function name(v:unknown):string{if(typeof v!=='string'||!v.trim()||v!==v.trim()||v.length>200)throw invalid();return v;}
const order=(a:string,b:string)=>a<b?-1:a>b?1:0;
const equal=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b); // callers compare normalized values
function normalizeSource(raw:unknown):PurchasePlanSource{
 if(!exact(raw,['catalogId','catalogRevision','ledgerRevision','name','unit','active','shortMilli','availableMilli','minimumMilli'])||typeof raw.active!=='boolean')throw invalid();
 const unit=raw.unit as StockUnit;
 return {catalogId:id(raw.catalogId),catalogRevision:nonNegativeInteger(raw.catalogRevision as number,'Версия каталога'),ledgerRevision:positiveInteger(raw.ledgerRevision as number,'Версия склада'),name:name(raw.name),unit,active:raw.active,shortMilli:minimumQuantity(raw.shortMilli as number,unit),availableMilli:minimumQuantity(raw.availableMilli as number,unit),minimumMilli:minimumQuantity(raw.minimumMilli as number,unit)};
}
function normalizeSupplier(raw:unknown):PurchaseSupplierPin|null{
 if(raw===null)return null;if(!exact(raw,['id','revision','name']))throw invalid();return {id:id(raw.id),revision:nonNegativeInteger(raw.revision as number,'Версия поставщика'),name:name(raw.name)};
}
export function suggestedPurchaseMilli(source:PurchasePlanSource,includeMinimum:boolean):number{return sumIntegers([source.shortMilli,includeMinimum?Math.max(0,source.minimumMilli-source.availableMilli):0]);}
export function purchasePlanSources(rows:readonly StockDirectoryRow[]):PurchasePlanSource[]{
 return rows.flatMap(row=>{if(!row.ledger||!row.summary||!row.ledger.events.length)return [];return [normalizeSource({catalogId:row.item.id,catalogRevision:row.item.revision,ledgerRevision:row.summary.revision,name:row.item.name,unit:row.item.unit,active:row.item.active,shortMilli:row.summary.shortMilli,availableMilli:row.summary.availableMilli,minimumMilli:row.minimumMilli??0})];}).sort((a,b)=>order(a.catalogId,b.catalogId));
}
export function normalizePurchasePlanSnapshot(raw:unknown,maxRows:number):PurchasePlanSnapshot{
 if(!exact(raw,['formatVersion','businessId','id','revision','state','includeMinimum','rows'])||raw.formatVersion!==1||raw.state!=='draft'||typeof raw.includeMinimum!=='boolean'||!Array.isArray(raw.rows)||!raw.rows.length||raw.rows.length>maxRows||Object.keys(raw.rows).length!==raw.rows.length)throw invalid();
 const rows:PurchasePlanRow[]=[];let prior='';
 for(const row of raw.rows){if(!exact(row,['source','manualMilli','quantityMilli','supplier']))throw invalid();const source=normalizeSource(row.source);if(source.catalogId<=prior)throw invalid();prior=source.catalogId;
  const manualMilli=row.manualMilli===null?null:minimumQuantity(row.manualMilli as number,source.unit),quantityMilli=minimumQuantity(row.quantityMilli as number,source.unit),supplier=normalizeSupplier(row.supplier);
  if(quantityMilli!==(manualMilli??suggestedPurchaseMilli(source,raw.includeMinimum)))throw invalid();rows.push({source,manualMilli,quantityMilli,supplier});
 }
 return {formatVersion:1,businessId:id(raw.businessId),id:id(raw.id),revision:nonNegativeInteger(raw.revision as number,'Версия черновика'),state:'draft',includeMinimum:raw.includeMinimum,rows};
}
export function normalizeSavePurchaseDraft(raw:unknown,maxRows:number):SavePurchaseDraft{
 if(!exact(raw,['generation','expectedRevision','opId','snapshot']))throw invalid();const expectedRevision=raw.expectedRevision===null?null:nonNegativeInteger(raw.expectedRevision as number,'Версия черновика'),snapshot=normalizePurchasePlanSnapshot(raw.snapshot,maxRows);
 if(snapshot.revision!==(expectedRevision===null?0:positiveInteger(expectedRevision+1,'Версия черновика')))throw invalid();return {generation:nonNegativeInteger(raw.generation as number,'Версия восстановления'),expectedRevision,opId:id(raw.opId),snapshot};
}
export function samePurchaseSources(snapshot:PurchasePlanSnapshot,sources:readonly PurchasePlanSource[]):boolean{return equal(snapshot.rows.map(r=>r.source),sources);}
export function activeSupplierPin(pin:PurchaseSupplierPin|null,suppliers:readonly Supplier[]):boolean{return !pin||suppliers.some(s=>s.id===pin.id&&s.revision===pin.revision&&s.name===pin.name&&!s.archived);}
export function purchaseDraftLatest(versions:readonly PurchasePlanVersion[]):PurchasePlanSnapshot|null{return versions.at(-1)?.snapshot??null;}
export function planPurchaseDraft(versions:readonly PurchasePlanVersion[],businessId:string,generation:number,sources:readonly PurchasePlanSource[],suppliers:readonly Supplier[],command:SavePurchaseDraft):{row:PurchasePlanVersion;replayed:boolean}{
 const {opId,snapshot,expectedRevision}=command;
 if(snapshot.businessId!==businessId||command.generation!==generation)throw new PurchaseDraftConflictError('Бизнес или данные восстановления изменились. Откройте черновик заново.');
 const prior=versions.find(row=>row.opId===opId);if(prior){if(!equal(prior.snapshot,snapshot))throw Error('Идентификатор операции уже занят другими данными.');return {row:prior,replayed:true};}
 const latest=purchaseDraftLatest(versions);if((latest?.revision??null)!==expectedRevision||latest&&latest.id!==snapshot.id)throw new PurchaseDraftConflictError();
 if(!samePurchaseSources(snapshot,sources))throw new PurchaseDraftConflictError('Склад, каталог или минимальные остатки изменились. Обновите исходные данные.');
 if(snapshot.rows.some(row=>!activeSupplierPin(row.supplier,suppliers)))throw new PurchaseDraftConflictError('Поставщик изменился или перенесён в архив. Выберите актуального поставщика.');
 return {row:{opId,snapshot},replayed:false};
}
export function purchaseDraftReceipt(versions:readonly PurchasePlanVersion[],businessId:string,generation:number,command:SavePurchaseDraft):'committed'|'absent'|'conflict'{
 if(command.snapshot.businessId!==businessId||command.generation!==generation)throw new PurchaseDraftConflictError('Бизнес или данные восстановления изменились.');const prior=versions.find(row=>row.opId===command.opId);return !prior?'absent':equal(prior.snapshot,command.snapshot)?'committed':'conflict';
}
/** Historic minimum is a recorded planning assumption. Catalog, supplier and
 * stock facts are independently checked against the archive histories. The
 * creation transaction additionally checks the full current source set and
 * the actual threshold; older archives do not invent threshold histories. */
export function validatePurchasePlanArchive(businessId:string|null,raw:unknown,ledgers:readonly StockLedgerV2[],catalogHistory:(id:string,revision:number)=>CatalogItem|undefined,supplierHistory:(id:string,revision:number)=>Supplier|undefined,maxRows:number):readonly PurchasePlanVersion[]{
 if(raw===undefined)return [];if(!Array.isArray(raw)||raw.length>maxRows||Object.keys(raw).length!==raw.length)throw invalid();
 const versions:PurchasePlanVersion[]=[],operations=new Set<string>(),byLedger=new Map(ledgers.map(l=>[l.scope.catalogId,l])),required=new Map<string,Set<number>>(),summaries=new Map<string,ReadonlyMap<number,Pick<StockSummaryV2,'availableMilli'|'shortMilli'>>>();
 for(const row of raw){if(!exact(row,['opId','snapshot']))throw invalid();const opId=id(row.opId),snapshot=normalizePurchasePlanSnapshot(row.snapshot,maxRows);if(operations.has(opId)||snapshot.businessId!==businessId)throw invalid();operations.add(opId);versions.push({opId,snapshot});
  for(const entry of snapshot.rows){const p=entry.source,item=catalogHistory(p.catalogId,p.catalogRevision),ledger=byLedger.get(p.catalogId);
   if(!item||item.kind!=='product'||item.businessId!==businessId||item.name!==p.name||item.unit!==p.unit||item.active!==p.active||!ledger||ledger.scope.businessId!==businessId||ledger.scope.unit!==p.unit||p.ledgerRevision>ledger.events.length)throw invalid();
   let revisions=required.get(p.catalogId);if(!revisions){revisions=new Set();required.set(p.catalogId,revisions);}revisions.add(p.ledgerRevision);
   if(entry.supplier){const pin=entry.supplier,supplier=supplierHistory(pin.id,pin.revision);if(!supplier||supplier.businessId!==businessId||supplier.archived||supplier.name!==pin.name)throw invalid();}
  }
 }
 for(const [catalogId,revisions] of required)summaries.set(catalogId,stockPurchaseBalancesAt(byLedger.get(catalogId)!,revisions));
 for(const {snapshot} of versions)for(const {source:p} of snapshot.rows){const balance=summaries.get(p.catalogId)?.get(p.ledgerRevision);if(!balance||balance.availableMilli!==p.availableMilli||balance.shortMilli!==p.shortMilli)throw invalid();}
 versions.sort((a,b)=>order(a.snapshot.id,b.snapshot.id)||a.snapshot.revision-b.snapshot.revision);
 const sourceRevisions=new Map<string,PurchasePlanSource>(),supplierRevisions=new Map<string,number>();const planId=versions[0]?.snapshot.id;
 for(let i=0;i<versions.length;i++){const snapshot=versions[i].snapshot;if(snapshot.id!==planId||snapshot.revision!==i)throw invalid();const seen=new Set<string>();
  for(const row of snapshot.rows){const source=row.source,old=sourceRevisions.get(source.catalogId);if(old&&(source.catalogRevision<old.catalogRevision||source.ledgerRevision<old.ledgerRevision))throw invalid();sourceRevisions.set(source.catalogId,source);seen.add(source.catalogId);if(row.supplier){const pin=row.supplier;if(pin.revision<(supplierRevisions.get(pin.id)??0))throw invalid();supplierRevisions.set(pin.id,pin.revision);}}
  if(sourceRevisions.size!==seen.size)throw invalid();
 }
 return versions;
}
