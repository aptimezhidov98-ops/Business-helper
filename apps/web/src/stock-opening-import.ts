import {createStockLedger,applyStockCommandV2,type StockCommand,type StockLedgerV5,type StockUnit} from '../../../packages/domain/src/stock.ts';
import {nonNegativeInteger} from '../../../packages/domain/src/money.ts';
import type {CatalogItem} from '../../../packages/domain/src/catalog.ts';
import {UNITS} from './order-view.ts';
import {captureStockMovement,prepareStockMovement,stockReceiptStatus,type ObservedStockDirectory} from './stock-view.ts';
import {tableRows,type DirectoryImportTable} from './directory-csv.ts';

const PHYSICAL:readonly StockUnit[]=['piece','kg','g','liter','meter'];
const MAX_ROWS=1000;
const OPENING_PREFIX='stock-opening-v1_';
export const isStockOpeningOperationId=(value:string)=>value.startsWith(OPENING_PREFIX);
const id=(value:unknown):value is string=>typeof value==='string'&&/^[a-zA-Z0-9_-]{1,128}$/.test(value);
const exact=(value:unknown,keys:readonly string[]):value is Record<string,unknown>=>typeof value==='object'&&value!==null&&!Array.isArray(value)&&Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key));
const invalid=()=>new Error('Некорректный план начальных остатков.');
export class StockOpeningConflictError extends Error{constructor(){super('Каталог, склад или данные импорта изменились. Остатки не записаны. Откройте новый предпросмотр.');this.name='StockOpeningConflictError';}}
export type StockOpeningEntry={readonly catalogId:string;readonly catalogRevision:number;readonly name:string;readonly unit:StockUnit;readonly match:'id'|'name';readonly quantityMilli:number};
export type StockOpeningPlan={readonly businessId:string;readonly batchId:string;readonly generation:number;readonly entries:readonly StockOpeningEntry[]};
export type StockOpeningResult={readonly count:number;readonly replayed:boolean};
export type StockOpeningField='id'|'name'|'unit'|'quantity';
export type StockOpeningMapping=Partial<Record<StockOpeningField,number>>;
export type StockOpeningConfig={readonly first:number;readonly last:number;readonly header:boolean|null;readonly mapping:StockOpeningMapping};
export const STOCK_OPENING_LABELS:Record<StockOpeningField,string>={id:'ID товара',name:'Название товара',unit:'Единица',quantity:'Начальный остаток'};
export type StockOpeningPreviewRow={readonly number:number;readonly values:readonly string[];readonly entry?:StockOpeningEntry;readonly targetId?:string;readonly reason?:string};
export type StockOpeningPreview={readonly businessId:string;readonly generation:number;readonly rows:readonly StockOpeningPreviewRow[]};
const fold=(s:string)=>s.trim().toLocaleLowerCase('ru-RU').replace(/\s+/gu,' ');
const aliases:Record<StockOpeningField,readonly string[]>={id:['id','id товара','идентификатор товара','идентификатор','catalogid','catalog_id'],name:['название','название товара','наименование','товар','name','product'],unit:['ед','ед.','единица','единица измерения','ед. изм.','unit'],quantity:['остаток','начальный остаток','остаток на складе','количество','quantity','stock']};
export function openingMapping(headers:readonly string[]):StockOpeningMapping{
 const map:StockOpeningMapping={};for(const field of Object.keys(aliases) as StockOpeningField[]){const matches=headers.flatMap((header,i)=>aliases[field].includes(fold(header))?[i]:[]);if(matches.length===1)map[field]=matches[0];}return map;
}
export function openingConfigValid(table:DirectoryImportTable,c:StockOpeningConfig):boolean{
 const rows=tableRows(table),width=Math.max(0,...rows.map(row=>row.length)),columns=Object.entries(c.mapping);
 return Number.isSafeInteger(c.first)&&Number.isSafeInteger(c.last)&&c.first>=1&&c.last<=rows.length&&c.last>=c.first+(c.header?1:0)&&c.last-c.first+1-(c.header?1:0)<=MAX_ROWS&&typeof c.header==='boolean'&&
  c.mapping.quantity!==undefined&&(c.mapping.id!==undefined||c.mapping.name!==undefined&&c.mapping.unit!==undefined)&&
  columns.every(([key,i])=>Object.hasOwn(STOCK_OPENING_LABELS,key)&&Number.isSafeInteger(i)&&i>=0&&i<width)&&new Set(columns.map(([,i])=>i)).size===columns.length;
}
const UNIT_ALIASES:Record<StockUnit,readonly string[]>={piece:['шт','штука','штук'],kg:['килограмм','килограммы'],g:['грамм','граммы'],liter:['литр','литры'],meter:['метр','метры']};
function unitValue(value:string):StockUnit|undefined{return PHYSICAL.find(unit=>[fold(unit),fold(UNITS[unit]),...UNIT_ALIASES[unit]].includes(fold(value)));}
type StockRow=ObservedStockDirectory['rows'][number];
export function previewStockOpening(snapshot:ObservedStockDirectory,table:DirectoryImportTable,c:StockOpeningConfig):StockOpeningPreview{
 if(!openingConfigValid(table,c)||!snapshot.businessId)throw new Error('Проверьте диапазон, заголовок и столбцы.');
 const rows=tableRows(table),byId=new Map(snapshot.rows.map(row=>[row.item.id,row])),byName=new Map<string,StockRow[]>();
 const nameKey=(name:string,unit:StockUnit)=>JSON.stringify([name,unit]);
 for(const row of snapshot.rows){const key=nameKey(row.item.name,row.item.unit as StockUnit),group=byName.get(key)??[];group.push(row);byName.set(key,group);}
 const fields=Object.keys(c.mapping) as StockOpeningField[],output:StockOpeningPreviewRow[]=[];
 for(let index=c.first-1+(c.header?1:0);index<c.last;index++){
  const row=rows[index],values=fields.map(field=>row[c.mapping[field]!]??'');let target:StockRow|undefined;
  const cell=(field:StockOpeningField):string=>{
   const col=c.mapping[field];if(col===undefined)return '';const value=row[col]??'';
   if('kinds'in table){const kind=table.kinds[index]?.[col];
    if(kind==='issue'||kind==='boolean'||kind===undefined&&value!==''||value!==''&&field!=='quantity'&&kind!=='text'&&!(field==='id'&&kind==='zero-padded'))throw new Error('XLSX строка '+(index+1)+', столбец '+(col+1)+': неподтверждённое значение. ID выбирайте текстом, формулы не импортируются.');
   }return value.trim();
  };
  try{
   const identifier=cell('id');
   if(identifier){if(!id(identifier))throw new Error('Некорректный ID товара.');target=byId.get(identifier);if(!target)throw new Error('ID не найден среди складских товаров.');}
   const name=cell('name'),rawUnit=cell('unit');
   if(!identifier&&!name&&!rawUnit&&!cell('quantity'))throw new Error('Пустая строка.');
   const unit=rawUnit?unitValue(rawUnit):undefined;if(rawUnit&&!unit)throw new Error('Неизвестная или не складская единица.');
   if(identifier&&target){
    if(name&&name!==target.item.name)throw new Error('Название не совпадает с карточкой ID.');
    if(unit&&unit!==target.item.unit)throw new Error('Единица не совпадает с карточкой ID.');
   }else{
    if(!name||!unit)throw new Error('Без ID нужны точное название и единица.');
    const matches=byName.get(nameKey(name,unit))??[];if(matches.length!==1)throw new Error(matches.length?'Неоднозначное название и единица. Используйте ID.':'Товар с таким названием и единицей не найден.');
    target=matches[0];
   }
   if(target.ledger!==null)throw new Error('Учёт уже открыт. Остаток не изменяется.');
   const quantity=cell('quantity');if(!quantity)throw new Error('Остаток не указан. Для нулевого остатка укажите 0.');
   const command=prepareStockMovement(captureStockMovement(target,'opening','opening-preview'),quantity).command;
   if(command.action.type!=='opening')throw invalid();
   const entry:StockOpeningEntry={catalogId:target.item.id,catalogRevision:target.item.revision,name:target.item.name,unit:command.unit,match:identifier?'id':'name',quantityMilli:command.action.quantityMilli};
   output.push({number:index+1,values,entry,targetId:target.item.id});
  }catch(e){output.push({number:index+1,values,...(target?{targetId:target.item.id}:{}),reason:e instanceof Error?e.message:'Строка не подтверждена.'});}
 }
 const counts=new Map<string,number>();for(const row of output)if(row.targetId)counts.set(row.targetId,(counts.get(row.targetId)??0)+1);
 return {businessId:snapshot.businessId,generation:snapshot.generation,rows:output.map(row=>row.targetId&&(counts.get(row.targetId)??0)>1?{number:row.number,values:row.values,targetId:row.targetId,reason:'Несколько строк для одного товара. Исправьте дубли.'}:row)};
}
export function createStockOpeningPlan(preview:StockOpeningPreview,selected:readonly number[],batchId:string):StockOpeningPlan{
 const selection=new Set(selected),entries=preview.rows.filter(row=>selection.has(row.number)&&row.entry).map(row=>row.entry!);
 if(entries.length!==selection.size)throw invalid();const plan={businessId:preview.businessId,batchId,generation:preview.generation,entries};validatePlan(plan);return plan;
}
function validatePlan(plan:StockOpeningPlan):void{
 if(!exact(plan,['businessId','batchId','generation','entries'])||!id(plan.businessId)||typeof plan.batchId!=='string'||!/^[a-zA-Z0-9_-]{1,40}$/.test(plan.batchId)||!Array.isArray(plan.entries)||!plan.entries.length||plan.entries.length>MAX_ROWS||Object.keys(plan.entries).length!==plan.entries.length)throw invalid();
 nonNegativeInteger(plan.generation);const seen=new Set<string>();for(const entry of plan.entries){
  if(!exact(entry,['catalogId','catalogRevision','name','unit','match','quantityMilli'])||!id(entry.catalogId)||typeof entry.name!=='string'||!entry.name.trim()||entry.name.trim()!==entry.name||entry.name.length>200||!PHYSICAL.includes(entry.unit as StockUnit)||entry.match!=='id'&&entry.match!=='name'||seen.has(entry.catalogId))throw invalid();
  nonNegativeInteger(entry.catalogRevision as number);const n=nonNegativeInteger(entry.quantityMilli as number);if(entry.unit==='piece'&&n%1000!==0)throw invalid();seen.add(entry.catalogId);
 }
}
/** Bind the approved, exact original projection (not a current catalog
 * reconstruction). Canonical field order makes JSON key order irrelevant.
 * Hash locally before opening an IndexedDB transaction. */
export async function stockOpeningPlanDigest(plan:StockOpeningPlan):Promise<string>{
 validatePlan(plan);
 const canonical=JSON.stringify([1,plan.businessId,plan.batchId,plan.generation,plan.entries.map(e=>[e.catalogId,e.catalogRevision,e.name,e.unit,e.match,e.quantityMilli])]);
 return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(canonical))),b=>b.toString(16).padStart(2,'0')).join('');
}
function openingCommands(plan:StockOpeningPlan,digest:string):StockCommand[]{
 if(!/^[a-f0-9]{64}$/.test(digest))throw invalid();
 const prefix=OPENING_PREFIX+plan.batchId+'_'+digest+'_';
 return plan.entries.map((entry,i)=>({businessId:plan.businessId,catalogId:entry.catalogId,unit:entry.unit,opId:prefix+(i+1),expectedRevision:0,action:{type:'opening',quantityMilli:entry.quantityMilli}}));
}
/** Use existing immutable opening events as receipts; no separate import
 * registry or stock overwrite. A mixed or conflicting retry fails closed. */
export function openingImportReceipt(plan:StockOpeningPlan,digest:string,businessId:string|null,ledgers:readonly StockLedgerV5[]):'committed'|'absent'|'conflict'{
 validatePlan(plan);if(plan.businessId!==businessId)throw new StockOpeningConflictError();
 const existing=new Map(ledgers.map(ledger=>[ledger.scope.catalogId,ledger])),prefix=OPENING_PREFIX+plan.batchId+'_',commands=openingCommands(plan,digest);
 // Recognize batch membership independently from its digest, so a change
 // to any approved field cannot turn a previous batch into an absent one.
 const prior=ledgers.filter(ledger=>{const op=ledger.events[0]?.opId;return op?.startsWith(prefix)&&/^[a-f0-9]{64}_[1-9]\d{0,3}$/.test(op.slice(prefix.length));});
 if(!prior.length)return 'absent';
 if(prior.length!==commands.length)return 'conflict';
 try{return commands.every(command=>stockReceiptStatus(existing.get(command.catalogId)??null,command)==='committed')?'committed':'conflict';}catch{return 'conflict';}
}
export function projectStockOpening(plan:StockOpeningPlan,digest:string,businessId:string|null,generation:number,catalog:ReadonlyMap<string,CatalogItem>,ledgers:readonly StockLedgerV5[]):{added:readonly StockLedgerV5[];result:StockOpeningResult}{
 const receipt=openingImportReceipt(plan,digest,businessId,ledgers);
 if(receipt==='conflict')throw new StockOpeningConflictError();
 if(receipt==='committed')return {added:[],result:{count:plan.entries.length,replayed:true}};
 if(plan.generation!==generation)throw new StockOpeningConflictError();
 const existing=new Map(ledgers.map(ledger=>[ledger.scope.catalogId,ledger])),commands=openingCommands(plan,digest);
 const added:StockLedgerV5[]=[];
 const names=new Map<string,number>();for(const item of catalog.values())if(item.kind==='product'&&PHYSICAL.includes(item.unit as StockUnit)){const key=JSON.stringify([item.name,item.unit]);names.set(key,(names.get(key)??0)+1);}
 for(const [index,entry] of plan.entries.entries()){
  const item=catalog.get(entry.catalogId);
  if(!item||item.kind!=='product'||item.businessId!==businessId||item.name!==entry.name||item.unit!==entry.unit||item.revision!==entry.catalogRevision||existing.has(entry.catalogId)||entry.match==='name'&&names.get(JSON.stringify([entry.name,entry.unit]))!==1)throw new StockOpeningConflictError();
  added.push(applyStockCommandV2(createStockLedger(item),commands[index]));
 }
 return {added,result:{count:added.length,replayed:false}};
}
