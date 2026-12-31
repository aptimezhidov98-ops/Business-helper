import {stockCivilDay} from '../../../packages/domain/src/stock-lots.ts';
import {CASH_REPORT_FLAVOR,financeCashFromRows,type FinanceCashRow,type CashPeriod} from './finance-cash.ts';
import {documentTemplate,type DocumentTemplate} from '../../../packages/domain/src/document-template.ts';
import type {Workspace} from '../../../packages/domain/src/workspace.ts';
import type {EstimateVersion} from './costing-store.ts';
import type {EstimateSnapshot} from '../../../packages/domain/src/estimate.ts';
import {sumIntegers} from '../../../packages/domain/src/money.ts';
import {buildEstimateDocument} from './estimate-document.ts';
import {buildFinanceDocument,type FinanceDocument} from './finance-document.ts';
import {financeReportRows,type FinanceRow} from './finance-view.ts';
import {purchaseCost,purchaseDocumentRows,type PurchaseDocument,type PurchaseRow} from './purchase-document.ts';
import {STATUS_LABEL,UNITS} from './order-view.ts';
import type {DocumentHistory} from './document-history.ts';
import type {SavedBase} from './saved-document.ts';

type EstimateInput={estimate:EstimateSnapshot;businessName:string;template?:DocumentTemplate};
export type PlanningDocument={kind:'estimate';document:EstimateInput}|{kind:'finance';document:FinanceDocument}|{kind:'purchase';document:PurchaseDocument};
type EstimateReference={businessName:string;title:string;operationId:string};
type FinancePayload={businessName:string;title:string;draftCount:number;rows:readonly FinanceRow[]}&({reportFlavor?:never;period?:never;cashRows?:never}|{reportFlavor:typeof CASH_REPORT_FLAVOR;period:CashPeriod;cashRows:readonly FinanceCashRow[]});
type PurchasePayload={businessName:string;title:string;trackedCount:number;untrackedCount:number;rows:readonly PurchaseRow[];asOfDay?:string};
export type SavedPlanningRecord=SavedBase<'estimate',EstimateReference>|SavedBase<'finance',FinancePayload>|SavedBase<'purchase',PurchasePayload>;
export type SavedEstimateDocument=EstimateInput&{title:string;text:string;branding?:ReturnType<typeof buildEstimateDocument>['branding'];history:DocumentHistory};
export type SavedPlanningView={record:SavedPlanningRecord;document:SavedEstimateDocument|FinanceDocument|PurchaseDocument};
const invalid=()=>new Error('История смет и отчётов повреждена или не подтверждена.');
const exact=(value:unknown,keys:readonly string[]):value is Record<string,unknown>=>typeof value==='object'&&value!==null&&!Array.isArray(value)&&Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key));
const nonnegative=(n:unknown):n is number=>typeof n==='number'&&Number.isSafeInteger(n)&&n>=0;
const maybeAmount=(n:unknown):n is number|null=>n===null||nonnegative(n);
const validId=(id:unknown):id is string=>typeof id==='string'&&/^[a-zA-Z0-9_-]{1,128}$/.test(id);
const label=(s:unknown):s is string=>typeof s==='string'&&s.length>0&&s.length<=200&&s.trim()===s;
const rowKeys=['id','title','status','summary'];
const amountKeys=['total','received','refunded','netReceived','remainingDue','refundDue','recognizedRevenue','recognizedCost','recognizedProfit'];
const purchaseKeys=['catalogId','name','active','unit','catalogRevision','ledgerRevision','outstandingMilli','reservedMilli','shortMilli','unitCost','needCost','purchaseCost'];
function validFinanceRow(raw:unknown):raw is FinanceRow{
 if(!exact(raw,rowKeys)||!validId(raw.id)||!label(raw.title)||typeof raw.status!=='string'||raw.status==='draft'||!Object.hasOwn(STATUS_LABEL,raw.status)||(!exact(raw.summary,amountKeys)&&!exact(raw.summary,[...amountKeys,'grossTotal','totalDiscount','grossRecognized','recognizedDiscount'])&&!exact(raw.summary,[...amountKeys,'grossTotal','totalDiscount','grossRecognized','recognizedDiscount','bonusDiscount','recognizedBonusDiscount'])))return false;
 const s=raw.summary as Record<string,unknown>;
 if(Object.hasOwn(s,'grossTotal')){const hasBonus=Object.hasOwn(s,'bonusDiscount'),valid=(gross:unknown,discount:unknown,bonus:unknown,net:unknown)=>maybeAmount(gross)&&maybeAmount(discount)&&maybeAmount(bonus)&&(net===null?gross===null&&discount===null&&(!hasBonus||bonus===null):nonnegative(net)&&gross!==null&&discount!==null&&bonus!==null&&gross>=net&&discount<=gross-net&&bonus===gross-net-discount);if(!valid(s.grossTotal,s.totalDiscount,hasBonus?s.bonusDiscount:0,s.total)||!valid(s.grossRecognized,s.recognizedDiscount,hasBonus?s.recognizedBonusDiscount:0,s.recognizedRevenue))return false;
  const within=(active:unknown,recognized:unknown)=>active===null||nonnegative(active)&&nonnegative(recognized)&&recognized<=active;
  if(!within(s.grossTotal,s.grossRecognized)||!within(s.totalDiscount,s.recognizedDiscount)||hasBonus&&!within(s.bonusDiscount,s.recognizedBonusDiscount))return false;
  if((raw.status==='completed'||raw.status==='partially_completed')&&(s.grossTotal!==s.grossRecognized||s.totalDiscount!==s.recognizedDiscount||hasBonus&&s.bonusDiscount!==s.recognizedBonusDiscount))return false;
  if((raw.status==='confirmed'||raw.status==='cancelled')&&(s.grossRecognized!==0||s.recognizedDiscount!==0||hasBonus&&s.recognizedBonusDiscount!==0))return false;
  if(raw.status==='cancelled'&&(s.grossTotal!==0||s.totalDiscount!==0||hasBonus&&s.bonusDiscount!==0))return false;
 }
 if(!nonnegative(s.received)||!nonnegative(s.refunded)||s.refunded>s.received||s.netReceived!==s.received-s.refunded||!maybeAmount(s.total)||!maybeAmount(s.recognizedRevenue)||!maybeAmount(s.recognizedCost))return false;
 if(s.total!==null&&(s.recognizedRevenue===null||s.recognizedRevenue>s.total))return false;
 if((raw.status==='confirmed'||raw.status==='cancelled')&&(s.recognizedRevenue!==0||s.recognizedCost!==0))return false;
 // Closed orders have no outstanding active quantity: their agreed active
 // value equals the performed value, including the unknown-price case.
 if((raw.status==='completed'||raw.status==='partially_completed')&&s.total!==s.recognizedRevenue)return false;
 if(raw.status==='cancelled'&&s.total!==0)return false;
 const net=s.received-s.refunded;
 return s.remainingDue===(s.total===null?null:Math.max(s.total-net,0))&&s.refundDue===(s.total===null?null:Math.max(net-s.total,0))&&s.recognizedProfit===(s.recognizedRevenue===null||s.recognizedCost===null?null:s.recognizedRevenue-s.recognizedCost);
}
function validPurchaseRow(raw:unknown):raw is PurchaseRow{
 const dated=typeof raw==='object'&&raw!==null&&Object.hasOwn(raw,'expiryDay');if(dated)stockCivilDay((raw as {expiryDay:unknown}).expiryDay);if(!exact(raw,dated?[...purchaseKeys,'expiryDay']:purchaseKeys)||!validId(raw.catalogId)||!label(raw.name)||typeof raw.active!=='boolean'||typeof raw.unit!=='string'||!['piece','kg','g','liter','meter'].includes(raw.unit)||!Object.hasOwn(UNITS,raw.unit)||!nonnegative(raw.catalogRevision)||!nonnegative(raw.ledgerRevision)||!nonnegative(raw.outstandingMilli)||raw.outstandingMilli===0||!nonnegative(raw.reservedMilli)||!nonnegative(raw.shortMilli)||!maybeAmount(raw.unitCost))return false;
 // The stock domain only admits whole pieces, including reservations.
 if(raw.unit==='piece'&&(raw.outstandingMilli%1000!==0||raw.reservedMilli%1000!==0||raw.shortMilli%1000!==0))return false;
 return raw.outstandingMilli===sumIntegers([raw.reservedMilli,raw.shortMilli])&&raw.needCost===purchaseCost(raw.unitCost,raw.outstandingMilli)&&raw.purchaseCost===purchaseCost(raw.unitCost,raw.shortMilli);
}
export function planningIdentity(input:PlanningDocument){
 switch(input.kind){
  case 'estimate':return {businessId:input.document.estimate.businessId,sourceId:input.document.estimate.id,sourceRevision:input.document.estimate.revision,templateRevision:input.document.template?.revision??0};
  case 'finance':return {businessId:input.document.report.businessId,sourceId:'finance',sourceRevision:input.document.workspaceRevision,templateRevision:input.document.branding?.revision??0};
  case 'purchase':return {businessId:input.document.businessId,sourceId:'purchase',sourceRevision:input.document.workspaceRevision,templateRevision:input.document.branding?.revision??0};
 }
}
export function createPlanningRecord(input:PlanningDocument,id:string,version:number,note:string,estimateOperationId?:string):SavedPlanningRecord{
 const base={formatVersion:1 as const,id,...planningIdentity(input),version,note};
 switch(input.kind){
  case 'estimate':{if(!validId(estimateOperationId))throw invalid();return {...base,kind:input.kind,payload:{businessName:input.document.businessName,title:buildEstimateDocument(input.document.estimate,input.document.businessName,input.document.template).title,operationId:estimateOperationId}};}
  case 'finance':{const d=input.document,common={businessName:d.businessName,title:d.title,draftCount:d.report.draftCount,rows:d.report.rows};const payload:FinancePayload=d.reportFlavor===CASH_REPORT_FLAVOR?{...common,reportFlavor:CASH_REPORT_FLAVOR,period:d.cash.period,cashRows:d.cash.rows}:common;return {...base,kind:input.kind,payload};}
  case 'purchase':return {...base,kind:input.kind,payload:{businessName:input.document.businessName,title:input.document.title,trackedCount:input.document.trackedCount,untrackedCount:input.document.untrackedCount,rows:input.document.rows,...(input.document.asOfDay?{asOfDay:input.document.asOfDay}:{})}};
 }
}
/** Frozen aggregate rows are validated structurally and arithmetically,
 * not passed off as independently attested arbitrary historical timestamps.
 * The initial save separately compares the full actual source transaction. */
export function planningOriginal(row:SavedPlanningRecord,workspace:Workspace,version:EstimateVersion|undefined,maxRows:number,history?:DocumentHistory):PlanningDocument{
 const p=row.payload,template=row.templateRevision?documentTemplate(workspace,row.templateRevision):undefined;
 if(row.businessId!==workspace.id)throw invalid();
 switch(row.kind){
  case 'estimate':{
   const estimate=version?.snapshot,ref=row.payload;
   if(!exact(p,['businessName','title','operationId'])||!validId(ref.operationId)||ref.operationId!==version?.opId||!estimate||estimate.id!==row.sourceId||estimate.revision!==row.sourceRevision||estimate.businessId!==row.businessId||buildEstimateDocument(estimate,p.businessName,template).title!==p.title)throw invalid();
   return {kind:'estimate',document:{estimate,businessName:p.businessName,...(template?{template}:{})}};
  }
  case 'finance':{
   const p=row.payload;
   const cash=p.reportFlavor===CASH_REPORT_FLAVOR;
   if(row.sourceId!=='finance'||!exact(p,['businessName','title','draftCount','rows',...(cash?['reportFlavor','period','cashRows']:[])])||!nonnegative(p.draftCount)||!Array.isArray(p.rows)||p.rows.length+p.draftCount>maxRows||!p.rows.every(validFinanceRow)||p.rows.some((r,i)=>i>0&&p.rows[i-1].id>=r.id))throw invalid();
   const report=financeReportRows(row.businessId,p.rows,p.draftCount),movement=cash?financeCashFromRows(report,p.period,p.cashRows,maxRows*2):undefined;
   const document=buildFinanceDocument(report,p.businessName,row.sourceRevision,template,history,movement);if(document.title!==p.title)throw invalid();return {kind:'finance',document};
  }
  case 'purchase':{
   const p=row.payload;
   if(row.sourceId!=='purchase'||!exact(p,['businessName','title','trackedCount','untrackedCount','rows',...(Object.hasOwn(p,'asOfDay')?['asOfDay']:[])])||!nonnegative(p.trackedCount)||!nonnegative(p.untrackedCount)||p.trackedCount+p.untrackedCount>maxRows||!Array.isArray(p.rows)||p.rows.length>p.trackedCount||!p.rows.every(validPurchaseRow)||new Set(p.rows.map(r=>r.catalogId)).size!==p.rows.length)throw invalid();
   const document=purchaseDocumentRows(row.businessId,p.businessName,row.sourceRevision,p.rows,p.trackedCount,p.untrackedCount,template,history);if(document.title!==p.title||document.asOfDay!==p.asOfDay)throw invalid();return {kind:'purchase',document};
  }
 }
}
export function openPlanningRecord(record:SavedPlanningRecord,workspace:Workspace,version:EstimateVersion|undefined,maxRows:number):SavedPlanningView{
 const history={version:record.version,sourceRevision:record.sourceRevision,sourceLabel:record.kind==='estimate'?'Версия расчёта сметы':'Версия настроек бизнеса при сохранении',templateRevision:record.templateRevision,note:record.note};
 const input=planningOriginal(record,workspace,version,maxRows,history);
 if(input.kind!=='estimate')return {record,document:input.document};
 const {estimate:s,businessName,template}=input.document,p=buildEstimateDocument(s,businessName,template,history);
 return {record,document:{...input.document,title:p.title,text:p.groups.map(g=>g.kind==='section'?g.title:g.parts.map(part=>part.text).join('\n')).join('\n\n'),...(p.branding?{branding:p.branding}:{}),history}};
}
