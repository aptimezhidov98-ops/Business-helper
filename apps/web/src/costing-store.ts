import {calculateCosting,type CostingInput,type CostingLineInput,type CostingSnapshot} from '../../../packages/domain/src/costing.ts';
import type {CatalogItem} from '../../../packages/domain/src/catalog.ts';
import {nonNegativeInteger} from '../../../packages/domain/src/money.ts';

// One immutable row is both the version and its operation identity. No duplicate head or receipt.
export const COSTING_STORE='costing_versions';
export type CostingVersion={readonly opId:string;readonly snapshot:CostingSnapshot};
export interface LocalCostingStore{
 saveLocalCosting(input:CostingInput,expectedRevision:number|null,opId:string):Promise<CostingSnapshot>;
 readLocalCosting(id:string,revision?:number):Promise<CostingSnapshot|null>;
 readLocalCostingVersions(id:string):Promise<readonly CostingSnapshot[]>;
 listLocalCostings():Promise<readonly CostingSnapshot[]>;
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
export function validateCostingArchive(businessId:string|null,raw:readonly unknown[],lookup:CatalogEvidence):readonly CostingVersion[]{
 const operations=new Set<string>(),versions:CostingVersion[]=[];
 for(const row of raw){
  if(!exact(row,['opId','snapshot']))throw invalid();const opId=costingId(row.opId);if(operations.has(opId))throw invalid();operations.add(opId);
  let snapshot:CostingSnapshot;try{snapshot=recompute(row.snapshot,lookup);}catch{throw invalid();}
  if(snapshot.businessId!==businessId)throw invalid();versions.push(Object.freeze({opId,snapshot}));
 }
 versions.sort((a,b)=>a.snapshot.id<b.snapshot.id?-1:a.snapshot.id>b.snapshot.id?1:a.snapshot.revision-b.snapshot.revision);
 let calculation:string|null=null,next=0;const observed=new Map<string,number>();
 for(const {snapshot} of versions){
  if(snapshot.id!==calculation){calculation=snapshot.id;next=0;observed.clear();}if(snapshot.revision!==next++)throw invalid();
  // Catalog revisions never decrease across successful saves of this calculation, even if a source was temporarily removed.
  for(const {rate} of snapshot.lines)if(rate.kind==='catalog'){const {catalogId,catalogVersion}=rate.source;if(catalogVersion<(observed.get(catalogId)??0))throw invalid();observed.set(catalogId,catalogVersion);}
 }
 return Object.freeze(versions);
}
export function planCostingVersion(versions:readonly CostingVersion[],businessId:string|null,catalog:ReadonlyMap<string,CatalogItem>,input:CostingInput,expectedRevision:number|null,operationId:string):{row:CostingVersion;replayed:boolean}{
 const opId=costingId(operationId),snapshot=calculateCosting(input);
 if(snapshot.businessId!==businessId)throw new Error('Расчёт относится к другому бизнесу.');
 const next=expectedRevision===null?0:nonNegativeInteger(nonNegativeInteger(expectedRevision,'Версия расчёта')+1,'Версия расчёта');if(snapshot.revision!==next)throw new Error('Версия расчёта изменилась. Проверьте текущие данные.');
 const prior=versions.find(row=>row.opId===opId);if(prior){if(!equal(prior.snapshot,snapshot))throw new Error('Идентификатор операции уже занят другими данными.');return {row:prior,replayed:true};}
 const latest=versions.filter(row=>row.snapshot.id===snapshot.id).at(-1)?.snapshot.revision??null;if(latest!==expectedRevision)throw new Error('Версия расчёта изменилась. Проверьте текущие данные.');
 // New version only: validate against actual current catalog items. Historical replay above uses the already validated stored evidence.
 let verified:CostingSnapshot;try{verified=recompute(snapshot,(id,revision)=>{const item=catalog.get(id);return item?.revision===revision?item:undefined;});}catch{throw new Error('Источник каталога изменился или недоступен. Выберите актуальную карточку.');}
 return {row:Object.freeze({opId,snapshot:verified}),replayed:false};
}
