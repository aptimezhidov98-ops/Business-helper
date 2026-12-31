import type {DocumentTemplate} from '../../../packages/domain/src/document-template.ts';
import {calculateCosting,type CostingInput,type CostingLineInput,type CostingSnapshot} from '../../../packages/domain/src/costing.ts';
import {calculateEstimate,type EstimateInput,type EstimateLineInput,type EstimateSnapshot} from '../../../packages/domain/src/estimate.ts';
import {samePrepaymentRule} from '../../../packages/domain/src/prepayment.ts';
import {createCatalogItem,type CatalogItem} from '../../../packages/domain/src/catalog.ts';
import {nonNegativeInteger} from '../../../packages/domain/src/money.ts';

// One immutable row is both the version and its operation identity. No duplicate head or receipt.
export const COSTING_STORE='costing_versions';
export type CostingVersion={readonly opId:string;readonly snapshot:CostingSnapshot};
export type EstimateDocumentSnapshot={readonly businessId:string;readonly businessName:string;readonly documentTemplate?:DocumentTemplate;readonly estimate:EstimateSnapshot|null};
export type EstimateVersion={readonly opId:string;readonly snapshot:EstimateSnapshot};
export type CalculationSnapshot=CostingSnapshot|EstimateSnapshot;
export type CalculationVersion={readonly opId:string;readonly snapshot:CalculationSnapshot};
export const isCostingVersion=(row:CalculationVersion):row is CostingVersion=>row.snapshot.formatVersion===1;
export const isEstimateVersion=(row:CalculationVersion):row is EstimateVersion=>row.snapshot.formatVersion===2;
export type CostingRef={readonly costingId:string;readonly costingRevision:number};
export type CostingApplication=CostingRef & {readonly businessId:string;readonly generation:number;readonly catalogId:string;readonly opId:string} & (
 {readonly expectedRevision:null;readonly newName:string}|{readonly expectedRevision:number;readonly newName?:never});
export type CostingApplicationView={readonly before:CatalogItem|null;readonly after:CatalogItem;readonly ref:CostingRef};
export interface LocalCostingStore{
 previewLocalCostingApplication(command:CostingApplication):Promise<CostingApplicationView>;
 applyLocalCostingToCatalog(command:CostingApplication):Promise<CatalogItem>;
 readLocalCatalogCosting(id:string,revision:number):Promise<CostingRef|null>;
 saveLocalCosting(input:CostingInput,expectedRevision:number|null,opId:string):Promise<CostingSnapshot>;
 readLocalCosting(id:string,revision?:number):Promise<CostingSnapshot|null>;
 readLocalCostingVersions(id:string):Promise<readonly CostingSnapshot[]>;
 listLocalCostings():Promise<readonly CostingSnapshot[]>;
 saveLocalEstimate(input:EstimateInput,expected:EstimateSnapshot|null,opId:string):Promise<EstimateSnapshot>;
 readLocalEstimateVersions(id:string):Promise<readonly EstimateSnapshot[]>;
 listLocalEstimates():Promise<readonly EstimateSnapshot[]>;
 readLocalEstimateDocumentSnapshot(id:string,revision:number):Promise<EstimateDocumentSnapshot>;
}
export function createCostingStore(db:IDBDatabase):void{
 if(db.objectStoreNames.contains(COSTING_STORE))return;
 const store=db.createObjectStore(COSTING_STORE,{keyPath:['snapshot.businessId','snapshot.id','snapshot.revision']});
 store.createIndex('by_calculation',['snapshot.businessId','snapshot.id']);store.createIndex('by_operation',['snapshot.businessId','opId'],{unique:true});
}
const invalid=()=>new Error('История расчётов себестоимости не согласована. Данные не изменены.');
export function costingId(value:unknown):string{if(typeof value!=='string'||!/^[a-zA-Z0-9_-]{1,128}$/.test(value))throw invalid();return value;}
function obj(value:unknown):value is Record<string,unknown>{return typeof value==='object'&&value!==null&&!Array.isArray(value);}
function exact(value:unknown,keys:readonly string[]):value is Record<string,unknown>{return obj(value)&&Object.keys(value).length===keys.length&&keys.every(k=>Object.hasOwn(value,k));}
function equal(value:unknown,wanted:unknown):boolean{
 if(Array.isArray(wanted))return Array.isArray(value)&&value.length===wanted.length&&Object.keys(value).length===wanted.length&&wanted.every((v,i)=>Object.hasOwn(value,i)&&equal(value[i],v));
 if(obj(wanted))return exact(value,Object.keys(wanted))&&Object.entries(wanted).every(([k,v])=>equal(value[k],v));
 return value===wanted;
}
type CatalogEvidence=(id:string,revision:number)=>CatalogItem|undefined;
/** Reconstruct exclusively from normalized persisted fields and the independently validated catalog version. */
function recompute(raw:unknown,lookup:CatalogEvidence):CostingSnapshot{
 if(!exact(raw,['formatVersion','businessId','id','revision','name','kind','output','lines','overhead','priceRule','result'])||raw.formatVersion!==1||!Array.isArray(raw.lines)||raw.lines.length>1000)throw invalid();
 const sources=new Map<string,number>(); // One atomic calculation sees a single current revision per catalog ID.
 const lines=Array.from(raw.lines,(line:unknown):CostingLineInput=>{
  if(!obj(line)||!obj(line.rate))throw invalid();const rate=line.rate;
  if(rate.kind==='manual')return {id:line.id,label:line.label,category:line.category,consumed:line.consumed,rate} as CostingLineInput;
  if(rate.kind!=='catalog'||!obj(rate.source))throw invalid();const source=rate.source,sourceId=costingId(source.catalogId),revision=nonNegativeInteger(source.catalogVersion as number,'Версия источника');
  if(sources.has(sourceId)&&sources.get(sourceId)!==revision)throw invalid();sources.set(sourceId,revision);const item=lookup(sourceId,revision);if(!item)throw invalid();
  return {id:line.id,label:line.label,category:line.category,consumed:line.consumed,rate:{kind:'catalog',item}} as CostingLineInput;
 });
 const snapshot=calculateCosting({businessId:raw.businessId,id:raw.id,revision:raw.revision,name:raw.name,kind:raw.kind,output:raw.output,lines,overhead:raw.overhead,priceRule:raw.priceRule} as CostingInput);
 if(!equal(raw,snapshot))throw invalid();return snapshot;
}
function recomputeEstimate(raw:unknown):EstimateSnapshot{
 if(!exact(raw,['formatVersion','kind','businessId','id','revision','name','lines','result'])||raw.formatVersion!==2||raw.kind!=='estimate'||!Array.isArray(raw.lines)||raw.lines.length>1000)throw invalid();
 const lines=Array.from(raw.lines,(line:unknown):EstimateLineInput=>{
  if(!obj(line))throw invalid();
  return {id:line.id,zone:line.zone,label:line.label,kind:line.kind,unit:line.unit,quantityMilli:line.quantityMilli,rate:line.rate,...(line.kind==='material'?{reserveBasisPoints:line.reserveBasisPoints,packageQuantityMilli:line.packageQuantityMilli}:{})} as EstimateLineInput;
 });
 const snapshot=calculateEstimate({businessId:raw.businessId,id:raw.id,revision:raw.revision,name:raw.name,lines} as EstimateInput);
 if(!equal(raw,snapshot))throw invalid();return snapshot;
}
export function validateCostingArchive(businessId:string|null,raw:readonly unknown[],lookup:CatalogEvidence):readonly CalculationVersion[]{
 const operations=new Set<string>(),versions:CalculationVersion[]=[];
 for(const row of raw){
  if(!exact(row,['opId','snapshot']))throw invalid();const opId=costingId(row.opId);if(operations.has(opId))throw invalid();operations.add(opId);
  let snapshot:CalculationSnapshot;try{snapshot=obj(row.snapshot)&&row.snapshot.formatVersion===2?recomputeEstimate(row.snapshot):recompute(row.snapshot,lookup);}catch{throw invalid();}
  if(snapshot.businessId!==businessId)throw invalid();versions.push(Object.freeze({opId,snapshot}));
 }
 versions.sort((a,b)=>a.snapshot.id<b.snapshot.id?-1:a.snapshot.id>b.snapshot.id?1:a.snapshot.revision-b.snapshot.revision);
 let calculation:string|null=null,next=0,format:number|null=null;const observed=new Map<string,number>();
 for(const {snapshot} of versions){
  if(snapshot.id!==calculation){calculation=snapshot.id;next=0;format=snapshot.formatVersion;observed.clear();}if(snapshot.revision!==next++||snapshot.formatVersion!==format)throw invalid();
  // Catalog revisions never decrease across successful saves of this calculation, even if a source was temporarily removed.
  if(snapshot.formatVersion===1)for(const {rate} of snapshot.lines)if(rate.kind==='catalog'){const {catalogId,catalogVersion}=rate.source;if(catalogVersion<(observed.get(catalogId)??0))throw invalid();observed.set(catalogId,catalogVersion);}
 }
 return Object.freeze(versions);
}
function planVersion<S extends CalculationSnapshot>(versions:readonly CalculationVersion[],businessId:string|null,snapshot:S,expectedRevision:number|null,operationId:string,verify:()=>S,checkBase?:(previous:CalculationSnapshot|null)=>void):{row:{readonly opId:string;readonly snapshot:S};replayed:boolean}{
 const opId=costingId(operationId);
 if(snapshot.businessId!==businessId)throw new Error('Расчёт относится к другому бизнесу.');
 const next=expectedRevision===null?0:nonNegativeInteger(nonNegativeInteger(expectedRevision,'Версия расчёта')+1,'Версия расчёта');if(snapshot.revision!==next)throw new Error('Версия расчёта изменилась. Проверьте текущие данные.');
 const prior=versions.find(row=>row.opId===opId);
 if(prior){
  if(!equal(prior.snapshot,snapshot))throw new Error('Идентификатор операции уже занят другими данными.');
  checkBase?.(versions.find(row=>row.snapshot.id===snapshot.id&&row.snapshot.revision===expectedRevision)?.snapshot??null);
  return {row:prior as {opId:string;snapshot:S},replayed:true};
 }
 const latest=versions.filter(row=>row.snapshot.id===snapshot.id).at(-1)?.snapshot??null;
 if((latest?.revision??null)!==expectedRevision||latest&&latest.formatVersion!==snapshot.formatVersion)throw new Error('Версия или вид расчёта изменились. Проверьте текущие данные.');
 checkBase?.(latest);
 return {row:Object.freeze({opId,snapshot:verify()}),replayed:false};
}
export function planCostingVersion(versions:readonly CalculationVersion[],businessId:string|null,catalog:ReadonlyMap<string,CatalogItem>,input:CostingInput,expectedRevision:number|null,operationId:string):{row:CostingVersion;replayed:boolean}{
 const snapshot=calculateCosting(input);
 return planVersion(versions,businessId,snapshot,expectedRevision,operationId,()=>{
  // New version only: validate against actual current catalog items. Historical
  // replay above uses already validated stored evidence.
  try{return recompute(snapshot,(id,revision)=>{const item=catalog.get(id);return item?.revision===revision?item:undefined;});}catch{throw new Error('Источник каталога изменился или недоступен. Выберите актуальную карточку.');}
 });
}
export function planEstimateVersion(versions:readonly CalculationVersion[],businessId:string|null,input:EstimateInput,expected:EstimateSnapshot|null,operationId:string):{row:EstimateVersion;replayed:boolean}{
 const snapshot=calculateEstimate(input);
 if(expected!==null&&(!expected||expected.formatVersion!==2||expected.businessId!==snapshot.businessId||expected.id!==snapshot.id))throw new Error('Версия сметы изменилась.');
 return planVersion(versions,businessId,snapshot,expected?.revision??null,operationId,()=>snapshot,previous=>{if(!equal(previous,expected))throw new Error('Версия сметы изменилась. Откройте актуальные данные.');});
}

export function sameCostFields(a:CatalogItem,b:CatalogItem):boolean{
 return a.kind===b.kind&&a.unit===b.unit&&a.unitCost===b.unitCost&&a.unitPrice===b.unitPrice&&equal(a.priceRule,b.priceRule);
}
export function assertAppliedCost(item:CatalogItem,snapshot:CalculationSnapshot|undefined,previous:CatalogItem|null):void{
 if(!snapshot||snapshot.formatVersion!==1||item.businessId!==snapshot.businessId||item.kind!==snapshot.kind||item.unit!==snapshot.output.unit||!item.active||
 item.unitCost!==snapshot.result.unitCost||item.unitPrice!==snapshot.result.unitPrice||!equal(item.priceRule,snapshot.priceRule)||!samePrepaymentRule(item.prepaymentRule,previous?.prepaymentRule)||
 (previous&&(!previous.active||previous.kind!==item.kind||previous.unit!==item.unit||previous.name!==item.name)))throw invalid();
}
type AppliedHistory=readonly {entry:CatalogItem;ref:CostingRef|null;opId:string}[];
export function* effectiveCostRefs(history:AppliedHistory):Generator<{revision:number;entry:CatalogItem;ref:CostingRef|null}>{
 let ref:CostingRef|null=null,previous:CatalogItem|null=null;
 for(const row of history){if(row.ref)ref=row.ref;else if(!previous||!sameCostFields(row.entry,previous))ref=null;
  yield {revision:row.entry.revision,entry:row.entry,ref};previous=row.entry;
 }
}
export function effectiveCostRef(history:AppliedHistory,revision:number):CostingRef|null{
 for(const row of effectiveCostRefs(history))if(row.revision===revision)return row.ref;
 return null;
}
export function planCostingApplication(command:CostingApplication,businessId:string|null,versions:readonly CalculationVersion[],catalog:ReadonlyMap<string,CatalogItem>,history:AppliedHistory,allocated:boolean):CostingApplicationView & {replayed:boolean}{
 const c=command;if(!c||!exact(c,['businessId','generation','costingId','costingRevision','catalogId','expectedRevision','opId',...(c.expectedRevision===null?['newName']:[])]))throw invalid();
 if(costingId(c.businessId)!==businessId)throw new Error('Расчёт относится к другому бизнесу.');
 costingId(c.opId);costingId(c.costingId);costingId(c.catalogId);nonNegativeInteger(c.costingRevision,'Версия расчёта');
 if(c.expectedRevision!==null)nonNegativeInteger(c.expectedRevision,'Версия карточки');
 if(c.expectedRevision===null&&(typeof c.newName!=='string'||!c.newName||c.newName!==c.newName.trim()||c.newName.length>200))throw new Error('Укажите название новой карточки.');
 const ref={costingId:c.costingId,costingRevision:c.costingRevision};
 // An old, exact retry is acknowledged from the stored revision, not the current price or latest source.
 if(allocated){const old=history.find(r=>r.opId===c.opId);
  if(!old||!equal(old.ref,ref)||old.entry.revision!==(c.expectedRevision===null?0:c.expectedRevision+1)||(c.expectedRevision===null&&old.entry.name!==c.newName))throw new Error('Идентификатор операции уже занят другими данными.');
  return {before:history[old.entry.revision-1]?.entry??null,after:old.entry,ref,replayed:true};
 }
 const latest=versions.filter(v=>v.snapshot.id===c.costingId).at(-1)?.snapshot;
 if(!latest||latest.revision!==c.costingRevision)throw new Error('Версия расчёта изменилась. Выберите последний сохранённый расчёт.');
 if(latest.formatVersion!==1)throw new Error('Смета не применяется в каталог как рецепт или комплект.');
 for(const {rate} of latest.lines)if(rate.kind==='catalog'){const source=catalog.get(rate.source.catalogId);if(!source?.active||source.revision!==rate.source.catalogVersion)throw new Error('Источник каталога изменился. Сохраните новую версию расчёта.');}
 const before=catalog.get(c.catalogId)??null;
 if((before?.revision??null)!==c.expectedRevision)throw new Error('Версия карточки изменилась. Проверьте текущие данные.');
 if(before&&(!before.active||before.kind!==latest.kind||before.unit!==latest.output.unit))throw new Error('Выберите активную карточку того же вида с той же единицей измерения.');
 const after={...createCatalogItem({businessId:c.businessId,id:c.catalogId,name:before?.name??c.newName!,kind:latest.kind,unit:latest.output.unit,unitCost:latest.result.unitCost,priceRule:latest.priceRule,prepaymentRule:before?.prepaymentRule}),revision:nonNegativeInteger((before?.revision??-1)+1,'Версия карточки')};
 assertAppliedCost(after,latest,before);return {before,after,ref,replayed:false};
}
