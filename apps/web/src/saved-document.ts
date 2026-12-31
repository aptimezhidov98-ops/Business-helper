import type {EstimateVersion} from './costing-store.ts';
import {planningOriginal,type SavedPlanningRecord,type SavedPlanningView} from './saved-report-document.ts';
import {documentTemplate} from '../../../packages/domain/src/document-template.ts';
import type {Workspace} from '../../../packages/domain/src/workspace.ts';
import type {Order} from '../../../packages/domain/src/orders.ts';
import {documentBranding} from './document-branding.ts';
import {buildOrderDocument,finishDocument,orderDocumentBrandingFields,DOCUMENT_LABEL,ORDER_DOCUMENT_MAX_POSITIONS,type OrderDocument,type OrderDocumentKind,type OrderDocumentField} from './order-document.ts';

// One immutable row is both the document version and its exact retry receipt.
// Only visible customer-document fields are stored. Text/PDF/XLSX/CSV and
// the shared immutable branding image are rendered, never copied into rows.
export const SAVED_DOCUMENT_STORE='saved_documents';
export const SAVED_DOCUMENT_NOTE_LIMIT=2000;
type SavedOrderPayload=Pick<OrderDocument,'title'|'businessName'|'header'|'positions'|'notices'|'totals'|'payable'|'act'>;
export type SavedBase<K,P>={readonly formatVersion:1;readonly id:string;readonly businessId:string;readonly kind:K;readonly sourceId:string;readonly sourceRevision:number;readonly templateRevision:number;readonly version:number;readonly note:string;readonly payload:P};
export type SavedOrderRecord=SavedBase<OrderDocumentKind,SavedOrderPayload>;
export type SavedDocument=SavedOrderRecord|SavedPlanningRecord;
export function isSavedPlanningRecord(row:SavedDocument):row is SavedPlanningRecord{return row.kind==='estimate'||row.kind==='finance'||row.kind==='purchase';}
export type SavedDocumentSummary=Pick<SavedDocument,'id'|'businessId'|'kind'|'sourceId'|'sourceRevision'|'templateRevision'|'version'>&{readonly title:string};
export type SavedOrderView={readonly record:SavedOrderRecord;readonly document:OrderDocument};
export type SavedDocumentView=SavedOrderView|SavedPlanningView;
export function isSavedOrderView(view:SavedDocumentView):view is SavedOrderView{return !isSavedPlanningRecord(view.record);}
const invalid=()=>new Error('История сохранённых документов повреждена или не подтверждена.');
const object=(value:unknown):value is Record<string,unknown>=>typeof value==='object'&&value!==null&&!Array.isArray(value);
const exact=(value:unknown,keys:readonly string[]):value is Record<string,unknown>=>object(value)&&Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key));
const revision=(value:unknown):value is number=>typeof value==='number'&&Number.isSafeInteger(value)&&value>=0;
export function savedDocumentId(value:unknown):string{if(typeof value!=='string'||!/^[a-zA-Z0-9_-]{1,128}$/.test(value))throw new Error('Некорректный идентификатор сохранённого документа.');return value;}
export function normalizeSavedNote(value:unknown):string{
 if(typeof value!=='string'||value.length>SAVED_DOCUMENT_NOTE_LIMIT||/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(value))throw new Error('Примечание продавца должно быть не длиннее 2000 символов.');
 return value.replace(/\r\n?/g,'\n').trim();
}
export function equalSavedValue(value:unknown,wanted:unknown):boolean{
 if(Array.isArray(wanted))return Array.isArray(value)&&value.length===wanted.length&&Object.keys(value).length===value.length&&wanted.every((item,i)=>equalSavedValue(value[i],item));
 if(object(wanted))return exact(value,Object.keys(wanted))&&Object.entries(wanted).every(([key,item])=>equalSavedValue(value[key],item));return value===wanted;
}
export function createSavedDocumentStore(db:IDBDatabase):void{
 if(!db.objectStoreNames.contains(SAVED_DOCUMENT_STORE))db.createObjectStore(SAVED_DOCUMENT_STORE,{keyPath:['businessId','id']});
}
export function createSavedOrderRecord(doc:OrderDocument,id:string,version:number,note:string):SavedOrderRecord{
 const n=normalizeSavedNote(note);savedDocumentId(id);
 if(!revision(version)||version<1||doc.positions.length>ORDER_DOCUMENT_MAX_POSITIONS)throw invalid();
 // The first five fields are canonical order identity; template fields
 // follow, then the status/date or act mode. Reinsert the exact historical
 // template on opening; do not retain its text or logo a second time.
 const header=[...doc.header.slice(0,5),...doc.header.slice(5+orderDocumentBrandingFields(doc.branding).length)];
 const payload={title:doc.title,businessName:doc.businessName,header,positions:doc.positions,notices:doc.notices,totals:doc.totals,payable:doc.payable,...(doc.act?{act:doc.act}:{})};
 return {formatVersion:1,id,businessId:doc.businessId,kind:doc.kind,sourceId:doc.orderId,sourceRevision:doc.revision,templateRevision:doc.branding?.revision??0,version,note:n,payload};
}
function originalDocument(record:SavedOrderRecord,workspace:Workspace):OrderDocument{
 if(record.businessId!==workspace.id)throw invalid();
 const template=documentTemplate(workspace,record.templateRevision),branding=documentBranding(record.businessId,record.kind,template),p=record.payload;
 return finishDocument({...p,kind:record.kind,businessId:record.businessId,orderId:record.sourceId,revision:record.sourceRevision,header:[...p.header.slice(0,5),...orderDocumentBrandingFields(branding),...p.header.slice(5)],...(branding?{branding}:{})});
}
export function savedDocumentMatches(record:SavedOrderRecord,workspace:Workspace,expected:OrderDocument,note:string):boolean{
 return record.note===normalizeSavedNote(note)&&equalSavedValue(expected,originalDocument(record,workspace));
}
export function savedDocumentReceiptMatches(record:SavedDocument,expected:OrderDocument,note:string,id:string):boolean{
 try{return equalSavedValue(record,createSavedOrderRecord(expected,id,record.version,note));}catch{return false;}
}
export function assertCurrentDocument(expected:OrderDocument,actual:OrderDocument):void{
 if(!equalSavedValue(expected,actual))throw new Error('Заказ или оформление изменились. Откройте актуальный документ перед сохранением.');
}
export function openSavedDocument(record:SavedOrderRecord,workspace:Workspace):SavedOrderView{
 const {text:_,...original}=originalDocument(record,workspace),history:OrderDocumentField[]=[{label:'Сохранённая версия',format:'integer',value:record.version},
  ...(record.templateRevision===0?[{label:'Версия оформления',format:'integer' as const,value:0}]:[]),{label:'Тип копии',format:'text',value:'Исторический сохранённый документ. Данные не обновляются автоматически; текущая оплата или задолженность не подтверждаются.'},
  ...(record.note?[{label:'Примечание продавца',format:'text' as const,value:record.note}]:[])];
 return {record,document:finishDocument({...original,header:[...original.header,...history]})};
}
export function savedDocumentSummary(row:SavedDocument):SavedDocumentSummary{
 const {id,businessId,kind,sourceId,sourceRevision,templateRevision,version}=row;return {id,businessId,kind,sourceId,sourceRevision,templateRevision,version,title:row.payload.title};
}
const orderKey=(sourceId:string,sourceRevision:number)=>JSON.stringify([sourceId,sourceRevision]);
const lineageKey=(row:SavedDocument)=>JSON.stringify([row.kind,row.sourceId]);
export function assertSavedDocumentHistory(previous:readonly SavedDocument[]|undefined,next:readonly SavedDocument[]|undefined):void{
 if(!previous?.length)return;const byId=new Map(next?.map(row=>[row.id,row]));
 if(previous.some(row=>!equalSavedValue(byId.get(row.id),row)))throw new Error('Копия не сохраняет историю документов. Текущие версии оставлены без изменений.');
}
export function nextSavedDocumentVersion(rows:readonly SavedDocument[],kind:SavedDocument['kind'],sourceId:string):number{
 return rows.reduce((max,row)=>row.kind===kind&&row.sourceId===sourceId?Math.max(max,row.version):max,0)+1;
}
export function sortedSavedDocuments(rows:readonly SavedDocument[]):SavedDocument[]{return [...rows].sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);}
/** Validate archive rows against the immutable source revisions already
 * replayed by validateOrderArchive; never keep raw orders or rerun the
 * current source when rendering a historical document. */
export function savedDocumentArchive(input:unknown,workspace:Workspace|null,maxRows:number,estimates:readonly EstimateVersion[]=[],workspaceRevision=0){
 const pending=new Map<string,SavedOrderRecord[]>(),validated:SavedDocument[]=[];
 let estimatesByVersion:Map<string,EstimateVersion>|undefined;
 if(input!==undefined){
  if(!workspace||!Array.isArray(input)||!input.length||input.length>maxRows||Object.keys(input).length!==input.length)throw invalid();
  const ids=new Set<string>(),lineages=new Map<string,Set<number>>();
  for(const raw of input){
   if(!exact(raw,['formatVersion','id','businessId','kind','sourceId','sourceRevision','templateRevision','version','note','payload'])||raw.formatVersion!==1||raw.businessId!==workspace.id||typeof raw.kind!=='string'||!Object.hasOwn(DOCUMENT_LABEL,raw.kind)&&!['estimate','finance','purchase'].includes(raw.kind)||!revision(raw.sourceRevision)||!revision(raw.templateRevision)||!revision(raw.version)||raw.version<1||normalizeSavedNote(raw.note)!==raw.note||!object(raw.payload))throw invalid();
   const id=savedDocumentId(raw.id),sourceId=savedDocumentId(raw.sourceId),payload=raw.payload;
   // Order projections normalize whitespace. Planning projections retain the
   // canonical workspace name: only the outer whitespace is trimmed.
   const seller=payload.businessName;
   if(ids.has(id)||typeof seller!=='string'||seller.length<1||seller.length>100||seller!==(Object.hasOwn(DOCUMENT_LABEL,raw.kind)?seller.replace(/\s+/gu,' ').trim():seller.trim()))throw invalid();ids.add(id);
   if(raw.kind==='act'&&(!exact(payload.act,['mode','lineIds'])||(payload.act.mode!=='full'&&payload.act.mode!=='partial')||!Array.isArray(payload.act.lineIds)||!payload.act.lineIds.length||payload.act.lineIds.length>ORDER_DOCUMENT_MAX_POSITIONS||!payload.act.lineIds.every(line=>typeof line==='string'&&/^[a-zA-Z0-9_-]{1,128}$/.test(line))))throw invalid();
   documentTemplate(workspace,raw.templateRevision);
   const row=raw as unknown as SavedDocument,key=lineageKey(row),versions=lineages.get(key)??new Set<number>();if(versions.has(row.version))throw invalid();versions.add(row.version);lineages.set(key,versions);
   if(isSavedPlanningRecord(row)){
    if(row.kind!=='estimate'&&row.sourceRevision>workspaceRevision)throw invalid();
    if(row.kind==='estimate')estimatesByVersion??=new Map(estimates.map(v=>[orderKey(v.snapshot.id,v.snapshot.revision),v]));
    planningOriginal(row,workspace,row.kind==='estimate'?estimatesByVersion?.get(orderKey(sourceId,row.sourceRevision)):undefined,maxRows);validated.push(row);
   }else{const src=orderKey(sourceId,row.sourceRevision),group=pending.get(src)??[];group.push(row);pending.set(src,group);}
  }
  for(const versions of lineages.values())if([...versions].some(v=>v>versions.size))throw invalid();
 }
 return {
  observe(order:Order){if(!pending.size)return;const key=orderKey(order.id,order.revision),group=pending.get(key);if(!group)return;
   for(const row of group){if(!workspace||order.businessId!==row.businessId)throw invalid();const doc=buildOrderDocument(order,{businessId:row.businessId,businessName:row.payload.businessName,demo:false,template:documentTemplate(workspace,row.templateRevision)},row.kind,row.payload.act),expected=createSavedOrderRecord(doc,row.id,row.version,row.note);
    if(!equalSavedValue(row,expected))throw invalid();validated.push(expected);
   }pending.delete(key);
  },
  finish(){if(pending.size)throw invalid();return sortedSavedDocuments(validated);},
 };
}
