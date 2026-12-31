import {BonusRuleAuthority,latestBonusRules,normalizeSaveBonusRule,planSaveBonusRule,quoteBonus,bonusAccountSummary,normalizeBonusAcceptance,normalizeBonusCommand,type BonusRule,type SaveBonusRule,type BonusAcceptance,type BonusCommand,type BonusAccountSummary} from '../../../packages/domain/src/loyalty-bonus.ts';
import {BONUS_STORE,bonusArchive,bonusRelevant,planOrderBonus,type BonusRecord} from './bonus-store.ts';
import {DiscountRuleAuthority,discountBasisForOrder,assertDiscountBasis,quoteSelectedDiscounts,normalizeSaveDiscountRule,planSaveDiscountRule,latestDiscountRules,type DiscountRule,type DiscountSelection,type DiscountAcceptance,normalizeDiscountAcceptance,type SaveDiscountRule} from '../../../packages/domain/src/loyalty-discount.ts';
import {locationRecords,latestLocations,normalizeSaveStockLocation,planSaveStockLocation,type StockLocation,type SaveStockLocation} from '../../../packages/domain/src/stock-locations.ts';
import {stockSummary,stockLedgerExpiryDay,stockLedgerCostMethod,stockCostEvidence,applyStockCommand,stockPlanningFactsAt,stockReturnLots,locationEnabled} from './stock-engine.ts';
import {projectBusinessAlerts,markAlertRead,setAlertMuted,type BusinessAlert,type AlertKind} from '../../../packages/domain/src/business-alerts.ts';
import {emptyAlertPreferences,type AlertPreferences} from '../../../packages/domain/src/alert-preferences.ts';
import {stockCivilDay,type StockLotEvidence} from '../../../packages/domain/src/stock-lots.ts';
import {PURCHASE_PLAN_STORE,normalizeSavePurchaseDraft,planPurchaseDraft,purchaseDraftLatest,purchaseDraftReceipt,purchasePlanSources,planningPurchaseSources,orderedPurchases,nextPurchaseSequence,normalizeConfirmPurchaseOrder,planConfirmPurchase,confirmPurchaseReceipt,normalizePurchaseMovementCommand,planPurchaseMovement,purchaseMovementReceipt,validatePurchasePlanArchive,type PurchasePlanVersion,type PurchaseDraftObservation,type SavePurchaseDraft,type PurchasePlanSnapshot,type ConfirmPurchaseOrder,type OrderedPurchaseSnapshot,type PurchaseMovementCommand} from './purchase-plan-store.ts';
import type {Supplier} from '../../../packages/domain/src/suppliers.ts';
import {assertStockMinimumsTracked,preserveStockMinimums,setStockMinimum,validateStockMinimumCommand,type StockMinimumCommand} from '../../../packages/domain/src/stock-minimum.ts';
import {CASH_REPORT_FLAVOR,normalizeCashPeriod,projectFinanceCash,type CashPeriod} from './finance-cash.ts';
import type {FinanceCashObservation} from './finance-document.ts';
import {normalizePaymentMetadata,type PaymentMetadata} from '../../../packages/domain/src/payment-reference.ts';
import {CASH_STORE} from './cash-store.ts';
import {validateCashJournal,assertCashHistory,cashTotals,planCashMovement,cashMovementReceipt,type CashCommand,type CashJournal,type CashMovement} from '../../../packages/domain/src/cash.ts';
import {openingImportReceipt,projectStockOpening,stockOpeningPlanDigest,isStockOpeningOperationId,type StockOpeningPlan,type StockOpeningResult} from './stock-opening-import.ts';
import {createPlanningRecord,planningIdentity,planningOriginal,openPlanningRecord,type PlanningDocument,type SavedPlanningRecord} from './saved-report-document.ts';
import {financeReport} from './finance-view.ts';
import {buildFinanceDocument} from './finance-document.ts';
import {buildPurchaseDocument} from './purchase-document.ts';
import {SAVED_DOCUMENT_STORE,isSavedPlanningRecord,equalSavedValue,savedDocumentArchive,assertSavedDocumentHistory,createSavedOrderRecord,assertCurrentDocument,openSavedDocument,savedDocumentMatches,nextSavedDocumentVersion,normalizeSavedNote,savedDocumentId,savedDocumentSummary,sortedSavedDocuments,type SavedDocument,type SavedOrderRecord,type SavedDocumentSummary,type SavedDocumentView} from './saved-document.ts';
import {buildOrderDocument,type OrderDocument} from './order-document.ts';
import {assertVerifiedDocumentLogos} from './document-logo-verification.ts';
import {appendDocumentTemplate,assertDocumentTemplateHistory,documentTemplate,type DocumentTemplate,type DocumentTemplateDraft,type DocumentLogo} from '../../../packages/domain/src/document-template.ts';
import {quotePrepayment} from '../../../packages/domain/src/prepayment.ts';
import {initialState,PROFILES,validateSnapshot,retainCatalogPins,setCatalogPin,preserveAlertPreferences,preserveStockLocations,preserveDiscountRules,preserveBonusRules,type CatalogPinCommand,type ProfileId,type WorkspaceState} from '../../../packages/domain/src/workspace.ts';
import {snapshotClient} from '../../../packages/domain/src/clients.ts';
import {snapshotCatalogItem,type CatalogItem} from '../../../packages/domain/src/catalog.ts';
import {stockReturnExecutionDay,createStockLedger,planStockLotsV5,planStockFefoV5,type StockBalancePoint,type StockCommandV5,type StockLedger,type StockLedgerV2,type StockLedgerV3,type StockLedgerV4,type StockLedgerV5,type StockReservation,type MaterialReservation} from '../../../packages/domain/src/stock.ts';
import {STOCK_STORE,assertManualStockAction,validateStockArchive,type StockReturnCommand,type LocalStockCommand} from './stock-store.ts';
import {COSTING_STORE,costingId,planCostingVersion,planEstimateVersion,isCostingVersion,isEstimateVersion,validateCostingArchive,planCostingApplication,assertAppliedCost,effectiveCostRef,effectiveCostRefs,type CalculationVersion,type EstimateDocumentSnapshot,type CostingApplication,type CostingRef,type CostingApplicationView} from './costing-store.ts';
import type {EstimateInput,EstimateSnapshot} from '../../../packages/domain/src/estimate.ts';
import type {CostingInput,CostingSnapshot} from '../../../packages/domain/src/costing.ts';
import {nonNegativeInteger} from '../../../packages/domain/src/money.ts';
import {createOrder,applyOrderCommand,orderSummary,orderActionFingerprint,type Order,type OrderInput,type OrderCommand,type OrderAction} from '../../../packages/domain/src/orders.ts';
import {proposeMaterialPlan,checkMaterialPlan,materialEffects,materialEffectPins,type MaterialProposal} from './material-order.ts';
import {draftComponentDemand} from './component-demand.ts';
import {stockDirectoryRows,draftStockPreview,stockAvailability,orderActualStockCost,type ObservedStockDirectory,type OrderStockSnapshot,type OrderCostingSource} from './stock-view.ts';
import {DIRECTORY_STORES,validateDirectoryArchive,DirectoryIntegrityError,applicationHistory,applicationProjection,hasCostingReceipt} from './directory-store.ts';
import {ORDER_STORE,OPERATION_STORE,validateOrderArchive,appendOrderEvent,prepareOrderCreation,OrderSourceConflictError,type OrderStockAccess,type OrderStockCoordination,type OrderStockCommit,type Receipt,type RecordEnvelope} from './order-store.ts';
import {executionAction,orderExecutionDay,chooseConfirmStockScope,unknownConfirmStockScope,stockActionsFor,type OrderStockMetadata,type StockEffectRef,type LocationOrderCommand,type OrderLocationSource,normalizeOrderLocationSources,matchesOrderLocations,type OrderStockView,type StockLineBinding,type StoredOrderEvent} from './order-stock.ts';
import type {StateRecord,SetupDraft,JournalEntry} from './local-store.ts';

export type SettingsBackup={readonly formatVersion:1;readonly state:WorkspaceState};
export type FullBackupV2={readonly formatVersion:2;readonly state:WorkspaceState;readonly revision:number;readonly draft:SetupDraft|null;
 readonly journal:JournalEntry[];readonly orders:unknown[];readonly orderOperations:unknown[];
 readonly directoryRecords:unknown[];readonly directoryOperations:unknown[];readonly savedDocuments?:readonly SavedDocument[];readonly cashMovements?:readonly CashMovement[];readonly purchasePlans?:readonly PurchasePlanVersion[]};
export type FullBackupV3=Omit<FullBackupV2,'formatVersion'>&{readonly formatVersion:3;readonly stockLedgers:readonly StockLedger[]};
export type FullBackupV4=Omit<FullBackupV3,'formatVersion'|'stockLedgers'>&{readonly formatVersion:4;readonly stockLedgers:readonly StockLedgerV2[];readonly costingVersions:readonly CalculationVersion[]};
export type FullBackupV5=Omit<FullBackupV4,'formatVersion'|'stockLedgers'>&{readonly formatVersion:5;readonly stockLedgers:readonly StockLedgerV3[]};
export type FullBackupV6=Omit<FullBackupV5,'formatVersion'|'stockLedgers'>&{readonly formatVersion:6;readonly stockLedgers:readonly StockLedgerV4[]};
export type FullBackupV7=Omit<FullBackupV6,'formatVersion'>&{readonly formatVersion:7};
export type FullBackupV8=Omit<FullBackupV7,'formatVersion'>&{readonly formatVersion:8};
export type FullBackupV9=Omit<FullBackupV8,'formatVersion'|'stockLedgers'>&{readonly formatVersion:9;readonly stockLedgers:readonly StockLedgerV5[]};
export type FullBackupV10=Omit<FullBackupV9,'formatVersion'>&{readonly formatVersion:10};
export type FullBackupV11=Omit<FullBackupV10,'formatVersion'>&{readonly formatVersion:11;readonly bonusMovements?:readonly BonusRecord[]};
export type FullBackup=FullBackupV2|FullBackupV3|FullBackupV4|FullBackupV5|FullBackupV6|FullBackupV7|FullBackupV8|FullBackupV9|FullBackupV10|FullBackupV11;
export type LocalBackup=SettingsBackup|FullBackup;
export type BackupCounts={readonly orders:number;readonly clients:number;readonly catalog:number;readonly suppliers:number;readonly orderOperations:number;readonly directoryOperations:number;readonly stockLedgers:number;readonly stockEvents:number;readonly costingCalculations:number;readonly costingVersions:number;readonly savedDocuments:number;readonly cashMovements:number;readonly purchasePlans:number;readonly openPurchases:number;readonly expiryTracked?:number};
export type BackupPreview={readonly value:LocalBackup;readonly revision:number;readonly counts:BackupCounts|null;readonly currentCounts:BackupCounts|null;
 readonly currentToken:string|null;readonly sourceToken:string};
export const FULL_BACKUP_MAX_BYTES=16*1024*1024;
const MAX_ROWS=20000;
const WORKSPACE='workspace_state',CURRENT='current',DRAFT='setup_draft',RESERVE='restore_reserve';
export const RESTORE_GENERATION_KEY='restore_generation';
/** The current validated snapshot proves that the quick-sale attempt was
 * rejected before any durable write. A lost acknowledgement is not this. */
export class QuickSaleRejectedError extends Error{
 constructor(cause:unknown){super(cause instanceof Error?cause.message:'Продажа не записана.',{cause});this.name='QuickSaleRejectedError';}
}
export class RestoreGenerationError extends Error{
 constructor(){super('Данные восстановлены в другом окне. Обновите страницу приложения.');this.name='RestoreGenerationError';}
}
export function readRestoreGeneration(raw:unknown):number{if(raw===undefined)return 0;if(!revision(raw))throw fail();return raw;}
export type TransactionRead=<T>(request:IDBRequest<T>,success:(value:T)=>void)=>void;
export type TransactionGuard=(tx:IDBTransaction,read:TransactionRead,start:()=>void)=>void;
export type DirectoryReplacementPin={readonly currentToken:string;readonly planToken:string};
export type DirectoryReplacementProjection={readonly records:readonly unknown[];readonly receipts:readonly unknown[]};
/** Use the existing full archive and previous-copy slot inside the caller's
 * transaction. No additional store, generation or persistent format. */
export type DirectoryReplacementBackupAccess={
 readonly stores:readonly string[];
 validate(tx:IDBTransaction,read:TransactionRead,expectedGeneration:number,projection:DirectoryReplacementProjection,done:()=>void):void;
 prepare(tx:IDBTransaction,read:TransactionRead,expectedGeneration:number,planToken:string,projection:DirectoryReplacementProjection,done:(pin:DirectoryReplacementPin)=>void):void;
 verify(tx:IDBTransaction,read:TransactionRead,expectedGeneration:number,pin:DirectoryReplacementPin,projection:DirectoryReplacementProjection,done:(matched:boolean)=>void):void;
};

const STORES=[WORKSPACE,ORDER_STORE,OPERATION_STORE,...DIRECTORY_STORES,STOCK_STORE,COSTING_STORE,SAVED_DOCUMENT_STORE,CASH_STORE,PURCHASE_PLAN_STORE,BONUS_STORE];
const DATA_STORES=[ORDER_STORE,OPERATION_STORE,...DIRECTORY_STORES,STOCK_STORE,COSTING_STORE,SAVED_DOCUMENT_STORE,CASH_STORE,PURCHASE_PLAN_STORE,BONUS_STORE];
const fields=['formatVersion','state','revision','draft','journal','orders','orderOperations','directoryRecords','directoryOperations'];
const fail=()=>new Error('Полная копия повреждена или не согласована. Данные не изменены.');
const tooLarge=()=>new Error('Копия превышает локальный предел размера. Данные не изменены.');
// Separate the serialized byte cap from invalid content and row-count failures.
class BackupByteLimitError extends Error{constructor(){super(tooLarge().message);}}
function obj(value:unknown):value is Record<string,unknown>{return typeof value==='object'&&value!==null&&!Array.isArray(value);}
function exact(value:unknown,keys:readonly string[]):value is Record<string,unknown>{return obj(value)&&Object.keys(value).length===keys.length&&keys.every(k=>Object.hasOwn(value,k));}
function revision(value:unknown):value is number{return typeof value==='number'&&Number.isSafeInteger(value)&&value>=0;}
function plainJSON(value:unknown,depth=0):boolean{
 if(depth>32)return false;
 if(value===null||typeof value==='string'||typeof value==='boolean')return true;
 if(typeof value==='number')return Number.isSafeInteger(value);
 if(Array.isArray(value))return Object.keys(value).length===value.length&&value.every(item=>plainJSON(item,depth+1));
 return obj(value)&&(Object.getPrototypeOf(value)===Object.prototype||Object.getPrototypeOf(value)===null)&&Object.values(value).every(item=>plainJSON(item,depth+1));
}
function equal(value:unknown,wanted:unknown):boolean{
 if(Array.isArray(wanted))return Array.isArray(value)&&value.length===wanted.length&&wanted.every((item,i)=>equal(value[i],item));
 if(obj(wanted))return exact(value,Object.keys(wanted))&&Object.entries(wanted).every(([key,item])=>equal(value[key],item));
 return value===wanted;
}
function assertSize(value:unknown):void{
 if(!plainJSON(value))throw fail();
 if(new TextEncoder().encode(JSON.stringify(value)).length>FULL_BACKUP_MAX_BYTES)throw new BackupByteLimitError();
}
function draftValue(value:unknown):SetupDraft|null{
 if(value===null)return null;
 if(!exact(value,['name','profile'])||typeof value.name!=='string'||value.name.length>100||typeof value.profile!=='string'||!Object.hasOwn(PROFILES,value.profile))throw fail();
 return {name:value.name,profile:value.profile as ProfileId};
}
function checkedJournal(value:unknown,wsRevision:number,businessId:string|null):JournalEntry[]{
 if(!Array.isArray(value)||value.length>MAX_ROWS)throw fail();
 let previous=0;
 return value.map(row=>{
  if(!exact(row,['revision','businessId'])||!revision(row.revision)||row.revision<=previous||row.revision>wsRevision||(row.businessId!==null&&row.businessId!==businessId))throw fail();
  previous=row.revision;return {revision:row.revision,businessId:row.businessId as string|null};
 });
}
function rows(value:unknown):unknown[]{if(!Array.isArray(value)||value.length>MAX_ROWS)throw tooLarge();return value;}
function checkSources(order:Order,history:ReturnType<typeof validateDirectoryArchive>):void{
 if(order.clientSnapshot){const source=order.clientSnapshot,record=history.get(JSON.stringify(['client',source.clientId,source.clientRevision]));if(!record||!('phone'in record)||!equal(source,snapshotClient(record,order.businessId)))throw fail();}
 for(const line of order.lines){if(!line.catalogSnapshot)continue;const source=line.catalogSnapshot,record=history.get(JSON.stringify(['catalog',source.catalogId,source.catalogVersion]));if(!record||!('priceRule'in record)||!equal(source,snapshotCatalogItem(record,order.businessId)))throw fail();}
}
// Directory archive validation already proves each current envelope and its receipts.
function catalogMap(records:readonly unknown[]):Map<string,CatalogItem>{
 const result=new Map<string,CatalogItem>();
 for(const row of records)if(obj(row)&&row.kind==='catalog'){const item=row.record as CatalogItem;result.set(item.id,item);}
 return result;
}
function assertDiscountRuleSources(rules:readonly DiscountRule[],directoryRecords:readonly unknown[]){if(!rules.length)return;const clients=new Set(directoryRecords.flatMap(r=>obj(r)&&r.kind==='client'&&obj(r.record)&&typeof r.record.id==='string'?[r.record.id]:[])),catalog=new Set(catalogMap(directoryRecords).keys());for(const rule of rules)if(rule.clientId&&!clients.has(rule.clientId)||rule.scope.kind==='catalog'&&rule.scope.catalogIds.some(id=>!catalog.has(id)))throw Error('Позиция или клиент для скидки не найдены.');}
function assertBonusRuleSources(rules:readonly BonusRule[],directoryRecords:readonly unknown[]){if(!rules.length)return;const clients=new Set(directoryRecords.flatMap(r=>obj(r)&&r.kind==='client'&&obj(r.record)&&typeof r.record.id==='string'?[r.record.id]:[]));if(rules.some(r=>r.clientId!==null&&!clients.has(r.clientId)))throw Error('Клиент бонусного правила не найден.');}
export type AlertObservation={readonly businessId:string;readonly revision:number;readonly generation:number;readonly asOfDay:string;readonly alerts:readonly BusinessAlert[];readonly preferences:AlertPreferences};
export type AlertPreferenceCommand={readonly businessId:string;readonly expectedRevision:number;readonly expectedGeneration:number;readonly asOfDay:string;readonly action:{readonly type:'read';readonly key:string;readonly evidence:string}|{readonly type:'mute';readonly kind:AlertKind;readonly muted:boolean}};
function alertsFor(value:FullBackup,generation:number,day:string):AlertObservation{const w=value.state.workspace;if(!w)throw Error('Сначала создайте бизнес.');const orders=(value.orders as RecordEnvelope[]).map(r=>r.events.reduce((order,event)=>applyOrderCommand(order,event),createOrder(r.initial)));const rows=stockDirectoryRows(w.id,[...catalogMap(value.directoryRecords).values()],value.formatVersion===2?[]:value.stockLedgers,w.stockMinimums,day,placesFor(value.state)).flatMap(r=>r.ledger?[{scope:r.ledger.scope,name:r.item.name,catalogRevision:r.item.revision,minimumMilli:r.minimumMilli??0,summary:r.summary}]:[]);return {businessId:w.id,revision:value.revision,generation,asOfDay:day,preferences:w.alertPreferences??emptyAlertPreferences(),alerts:projectBusinessAlerts({businessId:w.id,asOfDay:day,orders,stock:rows},w.alertPreferences)};}
export function validateBackup(input:unknown):LocalBackup{
 if(exact(input,['formatVersion','state'])&&input.formatVersion===1){const state=validateSnapshot(input.state);if(state.workspace?.alertPreferences||state.workspace?.stockLocations||state.workspace?.discountRules||state.workspace?.bonusRules)throw fail();return {formatVersion:1,state};}
 if(!obj(input)||(input.formatVersion!==2&&input.formatVersion!==3&&input.formatVersion!==4&&input.formatVersion!==5&&input.formatVersion!==6&&input.formatVersion!==7&&input.formatVersion!==8&&input.formatVersion!==9&&input.formatVersion!==10&&input.formatVersion!==11)||!exact(input,[...((input.formatVersion===4||input.formatVersion===5||input.formatVersion===6||input.formatVersion===7||input.formatVersion===8||input.formatVersion===9||input.formatVersion===10||input.formatVersion===11)?[...fields,'stockLedgers','costingVersions']:input.formatVersion===3?[...fields,'stockLedgers']:fields),...(Object.hasOwn(input,'savedDocuments')?['savedDocuments']:[]),...(Object.hasOwn(input,'cashMovements')?['cashMovements']:[]),...(Object.hasOwn(input,'purchasePlans')?['purchasePlans']:[]),...(input.formatVersion===11&&Object.hasOwn(input,'bonusMovements')?['bonusMovements']:[])]))throw new Error('Не поддерживается версия резервной копии.');
 assertSize(input);
 const state=validateSnapshot(input.state),businessId=state.workspace?.id??null;
 const cash=validateCashJournal(input.cashMovements,businessId,MAX_ROWS);
 if(!equal(input.state,state)||!revision(input.revision)||(input.revision===0&&!equal(state,initialState())))throw fail();
 const draft=draftValue(input.draft);if(state.workspace&&draft)throw fail();
 const journal=checkedJournal(input.journal,input.revision,businessId);
 const orders=rows(input.orders),orderOperations=rows(input.orderOperations),directoryRecords=rows(input.directoryRecords),directoryOperations=rows(input.directoryOperations);
 const applications:{item:CatalogItem;ref:CostingRef}[]=[];
 const history=validateDirectoryArchive(businessId,directoryRecords,directoryOperations,(input.formatVersion===4||input.formatVersion===5||input.formatVersion===6||input.formatVersion===7||input.formatVersion===8||input.formatVersion===9||input.formatVersion===10||input.formatVersion===11)?(item,ref)=>applications.push({item,ref}):undefined);
 const catalogHistory=(id:string,revision:number)=>{const item=history.get(JSON.stringify(['catalog',id,revision]));return item&&'priceRule'in item?item:undefined;};
 const versions=(input.formatVersion===4||input.formatVersion===5||input.formatVersion===6||input.formatVersion===7||input.formatVersion===8||input.formatVersion===9||input.formatVersion===10||input.formatVersion===11)?validateCostingArchive(businessId,rows(input.costingVersions),catalogHistory):[];
 if((input.formatVersion===4||input.formatVersion===5||input.formatVersion===6||input.formatVersion===7||input.formatVersion===8||input.formatVersion===9||input.formatVersion===10||input.formatVersion===11)){
  if(applications.length){
   const byVersion=new Map(versions.map(v=>[JSON.stringify([v.snapshot.id,v.snapshot.revision]),v.snapshot]));
   applications.sort((a,b)=>a.item.id<b.item.id?-1:a.item.id>b.item.id?1:a.item.revision-b.item.revision);
   let card:string|null=null;const observed=new Map<string,number>();
   for(const {item,ref} of applications){
    if(item.id!==card){card=item.id;observed.clear();}
    if(ref.costingRevision<(observed.get(ref.costingId)??0))throw fail();
    assertAppliedCost(item,byVersion.get(JSON.stringify([ref.costingId,ref.costingRevision])),catalogHistory(item.id,item.revision-1)??null);
    observed.set(ref.costingId,ref.costingRevision);
   }
  }
 }
 const saved=savedDocumentArchive(input.savedDocuments,state.workspace,MAX_ROWS,versions.filter(isEstimateVersion),input.revision as number);
 const rawStock=input.formatVersion===2?[]:rows(input.stockLedgers);if(rawBonusEvidence(orders,state,input.bonusMovements,input.savedDocuments)!==(input.formatVersion===11)||input.formatVersion!==11&&(rawDiscountEvidence(orders,state,input.savedDocuments)!==(input.formatVersion===10)||input.formatVersion!==10&&(rawLocationEvidence(rawStock,state)!==(input.formatVersion===9)||input.formatVersion!==9&&rawAlertEvidence(orders,state)!==(input.formatVersion===8)||input.formatVersion!==8&&input.formatVersion!==9&&rawExecutionEvidence(orders,rawStock)!==(input.formatVersion===7))))throw fail();
 let stockById:Map<string,StockLedgerV5>|undefined,resolveSources:((order:Order)=>ReturnType<typeof orderSources>)|undefined;
 assertBonusRuleSources((state.workspace?.bonusRules??[]).map(r=>r.rule),directoryRecords);const bonuses=bonusArchive(input.bonusMovements,businessId,state.workspace?.bonusRules??[]);assertDiscountRuleSources((state.workspace?.discountRules??[]).map(r=>r.rule),directoryRecords);const discountAuthority=new DiscountRuleAuthority(businessId??'',state.workspace?.discountRules??[]);const evidence=validateOrderArchive(businessId,orders,orderOperations,(order,event)=>{checkSources(order,history);bonuses.observe(order,event);if(order.discount&&order.revision===order.discount.quote.basis.orderRevision+1)discountAuthority.attest(order.discount);saved.observe(order);},(id,revision)=>catalogHistory(id,revision)??null,(input.formatVersion===4||input.formatVersion===5||input.formatVersion===6||input.formatVersion===7||input.formatVersion===8||input.formatVersion===9||input.formatVersion===10||input.formatVersion===11)?(order,plan,scope)=>{
  resolveSources??=sourceResolver(directoryOperations,versions);
  stockById??=new Map((rawStock as StockLedgerV5[]).flatMap(ledger=>ledger?.scope&&Array.isArray(ledger.events)?[[ledger.scope.catalogId,ledger]]:[]));
  const sources=resolveSources(order),observed=new Map<string,CatalogItem>(),pins=new Map(plan.pins.map(p=>[p.catalogId,p]));
  for(const pin of plan.pins){
   const item=catalogHistory(pin.catalogId,pin.catalogVersion);if(!item)throw fail();
   if(pin.ledgerRevision!==null){const ledger=stockById.get(pin.catalogId);if(!ledger||ledger.scope.unit!==item.unit||ledger.events.length<pin.ledgerRevision)throw fail();}
   observed.set(item.id,item);
  }
  const proposal=proposeMaterialPlan(order,sources.costingSources,sources.historical,observed,id=>pins.get(id)?.ledgerRevision??null,()=>null);
  checkMaterialPlan(plan,proposal,scope);
 }:undefined);
 const bonusMovements=bonuses.finish(),documents=saved.finish(),base={state,revision:input.revision,draft,journal,orders,orderOperations,directoryRecords,directoryOperations,...(documents.length?{savedDocuments:documents}:{}),...(cash.length?{cashMovements:cash}:{})};
 if(input.formatVersion===2){if(Object.hasOwn(input,'purchasePlans')||documents.some(doc=>doc.kind==='purchase'&&(doc.payload.asOfDay!==undefined||doc.payload.rows.some(row=>row.expiryDay!==undefined))))throw fail();assertStockMinimumsTracked(state.workspace?.stockMinimums,[]);if(evidence.hasScope)throw new Error('Формат 2 не поддерживает новые подтверждения складских связей.');return {formatVersion:2,...base};}
 const stockLedgers=validateStockArchive(businessId,rawStock,catalogMap(directoryRecords),MAX_ROWS,evidence.effects,evidence.orderRevisions,placesFor(state));
 assertStockMinimumsTracked(state.workspace?.stockMinimums,stockLedgers);
 const purchasePlans=validatePurchasePlanArchive(businessId,input.purchasePlans,stockLedgers,catalogHistory,(id,revision)=>{const entry=history.get(JSON.stringify(['supplier',id,revision]));return entry&&'archived'in entry?entry:undefined;},MAX_ROWS,placesFor(state));
 const planning=purchasePlans.length?{purchasePlans}:{};
 // A dated report is verified against the actual historic ledger; stripping dates must not downgrade expiry-era facts into the legacy structural format.
 const byLedger=new Map(stockLedgers.map(l=>[l.scope.catalogId,l])),activation=new Map(stockLedgers.map(l=>[l.scope.catalogId,l.events.find(e=>e.action.type==='expiry_enable')?.revision])),points=new Map<string,Map<string,StockBalancePoint>>();
 for(const doc of documents)if(doc.kind==='purchase')for(const row of doc.payload.rows){const enabled=activation.get(row.catalogId),dated=row.expiryDay!==undefined;if(dated!==(enabled!==undefined&&row.ledgerRevision>=enabled))throw fail();if(dated){const point={revision:row.ledgerRevision,day:row.expiryDay},list=points.get(row.catalogId)??new Map();list.set(JSON.stringify([point.revision,point.day]),point);points.set(row.catalogId,list);}}
 const facts=new Map([...points].map(([id,list])=>[id,stockPlanningFactsAt(byLedger.get(id)!,[...list.values()],placesFor(state))]));
 for(const doc of documents)if(doc.kind==='purchase')for(const row of doc.payload.rows)if(row.expiryDay){const fact=facts.get(row.catalogId)?.get(JSON.stringify([row.ledgerRevision,row.expiryDay])),item=catalogHistory(row.catalogId,row.catalogRevision);if(!fact||!item||item.name!==row.name||item.active!==row.active||item.unit!==row.unit||item.unitCost!==row.unitCost||fact.reservedMilli!==row.reservedMilli||fact.shortMilli!==row.shortMilli||fact.outstandingMilli!==row.outstandingMilli)throw fail();}
 const expiry=stockLedgers.some(l=>!!stockLedgerExpiryDay(l)),actualCost=stockLedgers.some(l=>!!stockLedgerCostMethod(l));if(input.formatVersion===11)return {formatVersion:11,...base,...planning,stockLedgers,costingVersions:versions,...(bonusMovements.length?{bonusMovements}:{})};if(input.formatVersion===10)return {formatVersion:10,...base,...planning,stockLedgers,costingVersions:versions};if(input.formatVersion===9)return {formatVersion:9,...base,...planning,stockLedgers,costingVersions:versions};if(input.formatVersion===8)return {formatVersion:8,...base,...planning,stockLedgers:stockLedgers as StockLedgerV4[],costingVersions:versions};if(input.formatVersion===7)return {formatVersion:7,...base,...planning,stockLedgers:stockLedgers as StockLedgerV4[],costingVersions:versions};if(actualCost!==(input.formatVersion===6))throw fail();if(input.formatVersion===6)return {formatVersion:6,...base,...planning,stockLedgers:stockLedgers as StockLedgerV4[],costingVersions:versions};if(expiry!==(input.formatVersion===5))throw fail();if(input.formatVersion===5)return {formatVersion:5,...base,...planning,stockLedgers:stockLedgers as StockLedgerV3[],costingVersions:versions};
 if(input.formatVersion===4){if(!versions.length&&!stockLedgers.some(l=>l.events.some(e=>e.action.type==='purchase_intake')))throw fail();return {formatVersion:4,...base,...planning,stockLedgers:stockLedgers as StockLedgerV2[],costingVersions:versions};}
 if(stockLedgers.some(ledger=>ledger.events.some(e=>['reserve_v2','material_settle','release_v2','purchase_intake'].includes(e.action.type))))throw fail();
 return {formatVersion:3,...base,...planning,stockLedgers:stockLedgers as StockLedger[]};
}
/** Resolve only the source versions in this already validated order/backup.
 * Do not consult a current catalog record, copy recipe data into the order,
 * or recheck each line by rereading the entire database. */
function orderSources(value:FullBackup,order:Order){return sourceResolver(value.directoryOperations,costingVersions(value))(order);}
function sourceResolver(directoryOperations:readonly unknown[],versions:readonly CalculationVersion[]){
 const receiptsById=new Map<string,unknown[]>(),historyCache=new Map<string,Map<number,{item:CatalogItem;ref:CostingRef|null}>>();
 for(const receipt of directoryOperations)if(obj(receipt)&&receipt.kind==='catalog'&&typeof receipt.entityId==='string'){
  const group=receiptsById.get(receipt.entityId)??[];group.push(receipt);receiptsById.set(receipt.entityId,group);
 }
 const calculations=new Map(versions.filter(isCostingVersion).map(v=>[JSON.stringify([v.snapshot.id,v.snapshot.revision]),v.snapshot]));
 return (order:Order):{costingSources:OrderCostingSource[];historical:Map<string,CatalogItem>}=>{
  const historical=new Map<string,CatalogItem>(),costingSources:OrderCostingSource[]=[];
  for(const line of order.lines){
   const pin=line.catalogSnapshot;if(!pin)continue;
   let byRevision=historyCache.get(pin.catalogId);
   if(!byRevision){byRevision=new Map();for(const row of effectiveCostRefs(applicationHistory(receiptsById.get(pin.catalogId)??[],pin.catalogId)))byRevision.set(row.revision,{item:row.entry,ref:row.ref});historyCache.set(pin.catalogId,byRevision);}
   const source=byRevision.get(pin.catalogVersion);if(!source)throw fail();
   historical.set(line.id,source.item);
   if(source.ref){const snapshot=calculations.get(JSON.stringify([source.ref.costingId,source.ref.costingRevision]));if(!snapshot)throw fail();costingSources.push({lineId:line.id,snapshot});}
  }
  return {historical,costingSources};
 };
}
function full(input:unknown):FullBackup{const value=validateBackup(input);if(value.formatVersion===1)throw fail();return value;}
type FullWithStock=FullBackupV3|FullBackupV4|FullBackupV5|FullBackupV6|FullBackupV7|FullBackupV8|FullBackupV9|FullBackupV10|FullBackupV11;
function placesFor(state:WorkspaceState):StockLocation[]{return locationRecords(state.workspace?.stockLocations);}
function rawBonusEvidence(orders:unknown,state:unknown,movements?:unknown,saved?:unknown):boolean{return Array.isArray(orders)&&orders.some(r=>obj(r)&&Array.isArray(r.events)&&r.events.some(e=>obj(e)&&obj(e.action)&&Object.hasOwn(e.action,'bonus')))||obj(state)&&obj(state.workspace)&&Object.hasOwn(state.workspace,'bonusRules')||Array.isArray(movements)&&movements.length>0||Array.isArray(saved)&&saved.some(d=>obj(d)&&d.kind==='finance'&&obj(d.payload)&&Array.isArray(d.payload.rows)&&d.payload.rows.some(r=>obj(r)&&obj(r.summary)&&Object.hasOwn(r.summary,'bonusDiscount')));}
function bonusMovements(value:FullBackup):readonly BonusRecord[]{return value.formatVersion===11?value.bonusMovements??[]:[];}
function rawDiscountEvidence(orders:unknown,state:unknown,saved?:unknown):boolean{return Array.isArray(orders)&&orders.some(r=>obj(r)&&Array.isArray(r.events)&&r.events.some(e=>obj(e)&&obj(e.action)&&Object.hasOwn(e.action,'discount')))||obj(state)&&obj(state.workspace)&&Object.hasOwn(state.workspace,'discountRules')||Array.isArray(saved)&&saved.some(d=>obj(d)&&d.kind==='finance'&&obj(d.payload)&&Array.isArray(d.payload.rows)&&d.payload.rows.some(r=>obj(r)&&obj(r.summary)&&Object.hasOwn(r.summary,'grossTotal')));}
function rawLocationEvidence(ledgers:unknown,state:unknown):boolean{return Array.isArray(ledgers)&&ledgers.some(l=>obj(l)&&Array.isArray(l.events)&&l.events.some(e=>obj(e)&&(Object.hasOwn(e,'location')||obj(e.action)&&(e.action.type==='location_enable'||e.action.type==='location_transfer'))))||obj(state)&&obj(state.workspace)&&Object.hasOwn(state.workspace,'stockLocations');}
function rawAlertEvidence(orders:unknown,state:unknown):boolean{return Array.isArray(orders)&&orders.some(r=>obj(r)&&Array.isArray(r.events)&&r.events.some(e=>obj(e)&&obj(e.action)&&e.action.type==='set_priority'))||obj(state)&&obj(state.workspace)&&Object.hasOwn(state.workspace,'alertPreferences');}
function rawExecutionEvidence(orders:unknown,ledgers:unknown):boolean{return [orders,ledgers].some(rows=>Array.isArray(rows)&&rows.some(r=>obj(r)&&Array.isArray(r.events)&&r.events.some(e=>obj(e)&&Object.hasOwn(e,'executionDay'))));}
function rawActualCost(ledgers:readonly unknown[]):boolean{return ledgers.some(l=>obj(l)&&Array.isArray(l.events)&&l.events.some(e=>obj(e)&&(Object.hasOwn(e,'cost')||obj(e.action)&&(e.action.type==='cost_enable'||e.action.type==='cost_method'))));}
function fullWithStock(input:unknown):FullWithStock{const candidate=obj(input)&&Array.isArray(input.stockLedgers)?rawBonusEvidence(input.orders,input.state,input.bonusMovements,input.savedDocuments)?{...input,formatVersion:11,costingVersions:input.costingVersions??[]}:rawDiscountEvidence(input.orders,input.state,input.savedDocuments)?{...input,formatVersion:10,costingVersions:input.costingVersions??[]}:rawLocationEvidence(input.stockLedgers,input.state)?{...input,formatVersion:9,costingVersions:input.costingVersions??[]}:rawAlertEvidence(input.orders,input.state)?{...input,formatVersion:8,costingVersions:input.costingVersions??[]}:rawExecutionEvidence(input.orders,input.stockLedgers)?{...input,formatVersion:7,costingVersions:input.costingVersions??[]}:rawActualCost(input.stockLedgers)?{...input,formatVersion:6,costingVersions:input.costingVersions??[]}:input.stockLedgers.some(l=>obj(l)&&Array.isArray(l.events)&&l.events.some(e=>obj(e)&&obj(e.action)&&e.action.type==='expiry_enable'))?{...input,formatVersion:5,costingVersions:input.costingVersions??[]}:input:input;const value=full(candidate);if(value.formatVersion===2)throw fail();return value;}
function withStock(value:FullBackup):FullWithStock{return value.formatVersion===2?{...value,formatVersion:3,stockLedgers:[]}:value;}
function costingVersions(value:FullBackup):readonly CalculationVersion[]{return value.formatVersion===4||value.formatVersion===5||value.formatVersion===6||value.formatVersion===7||value.formatVersion===8||value.formatVersion===9||value.formatVersion===10||value.formatVersion===11?value.costingVersions:[];}
/** Only a genuine empty store may use the old envelope when the added
 * V3 field alone crosses the old byte cap, with no newer order scope. Both declared formats retain
 * their original validation and limits; invalid data never triggers fallback. */
export function hasStockOrderMetadata(records:unknown):boolean{
 return Array.isArray(records)&&records.some(row=>obj(row)&&Array.isArray(row.events)&&row.events.some(event=>obj(event)&&Object.hasOwn(event,'stock')));
}
function compatibleSnapshot(input:Record<string,unknown>&{formatVersion:3|4|5|6|7|8|9|10|11;stockLedgers:readonly unknown[]}):FullBackup{
 try{return fullWithStock(input);}catch(error){
  if(input.formatVersion!==3||!(error instanceof BackupByteLimitError)||input.stockLedgers.length!==0||Object.keys(input.stockLedgers).length!==0||hasStockOrderMetadata(input.orders)||rawBonusEvidence(input.orders,input.state,undefined,input.savedDocuments)||rawDiscountEvidence(input.orders,input.state,input.savedDocuments))throw error;
  const {stockLedgers:_,...legacy}=input;return full({...legacy,formatVersion:2});
 }
}
function checkLegacyLoss(current:FullBackup,incoming:FullBackup):void{
 assertDocumentTemplateHistory(current.state.workspace?.documentTemplates,incoming.state.workspace?.documentTemplates,true);
 assertSavedDocumentHistory(current.savedDocuments,incoming.savedDocuments);
 assertCashHistory(current.cashMovements,incoming.cashMovements);
 // A saved estimate is a reference to an already retained immutable
 // calculation, not a second copy of its inputs. Restore must not replace
 // that referenced calculation even with the same numeric revision/opId.
 const pins=(current.savedDocuments??[]).filter(row=>row.kind==='estimate');
 if(pins.length){const prior=new Map(costingVersions(current).filter(isEstimateVersion).map(v=>[v.opId,v])),next=new Map(costingVersions(incoming).filter(isEstimateVersion).map(v=>[v.opId,v]));
  for(const pin of pins)if(pin.kind==='estimate'&&!equal(prior.get(pin.payload.operationId),next.get(pin.payload.operationId)))throw new Error('Копия изменяет исходную версию сохранённой сметы. Данные не изменены.');
 }
 if(costingVersions(current).length&&!costingVersions(incoming).length)throw new Error('Копия не содержит версий расчётов. Нельзя заменить сохранённые расчёты этой копией.');
 if(current.formatVersion===6||current.formatVersion===7||current.formatVersion===8||current.formatVersion===9||current.formatVersion===10||current.formatVersion===11){const incomingById=new Map((incoming.formatVersion===6||incoming.formatVersion===7||incoming.formatVersion===8||incoming.formatVersion===9||incoming.formatVersion===10||incoming.formatVersion===11?incoming.stockLedgers:[]).map(l=>[l.scope.catalogId,l]));if(current.stockLedgers.some(l=>!!stockLedgerCostMethod(l)&&!stockLedgerCostMethod(incomingById.get(l.scope.catalogId)??{scope:l.scope,events:[]})))throw new Error('В копии отсутствует учёт фактической себестоимости товарной позиции.');}
 if(current.formatVersion===5||current.formatVersion===6||current.formatVersion===7||current.formatVersion===8||current.formatVersion===9||current.formatVersion===10||current.formatVersion===11){const incomingById=new Map((incoming.formatVersion===5||incoming.formatVersion===6||incoming.formatVersion===7||incoming.formatVersion===8||incoming.formatVersion===9||incoming.formatVersion===10||incoming.formatVersion===11?incoming.stockLedgers:[]).map(l=>[l.scope.catalogId,l]));if(current.stockLedgers.some(l=>!!stockLedgerExpiryDay(l)&&!stockLedgerExpiryDay(incomingById.get(l.scope.catalogId)??{scope:l.scope,events:[]})))throw new Error('Копия не содержит учёта партий и сроков годности товарной позиции. Текущие данные сохранены.');}
 const priorities=new Map<string,{owner:string;action:OrderAction;expectedRevision:number}>();for(const row of current.orders as RecordEnvelope[])for(const event of row.events)if(event.action.type==='set_priority')priorities.set(event.opId,{owner:row.orderId,action:event.action,expectedRevision:event.expectedRevision});for(const row of incoming.orders as RecordEnvelope[])for(const event of row.events){const prior=priorities.get(event.opId);if(prior&&(row.orderId!==prior.owner||prior.expectedRevision!==event.expectedRevision||!equal(prior.action,event.action)))throw Error('Копия изменяет подтверждённый приоритет операции.');}for(const row of incoming.orders as RecordEnvelope[])if(priorities.has(row.creationOpId))throw Error('Копия изменяет подтверждённый приоритет операции.');
 const currentLedgers=withStock(current).stockLedgers,incomingByPlaceSku=new Map(withStock(incoming).stockLedgers.map(l=>[l.scope.catalogId,l]));if(currentLedgers.some(l=>locationEnabled(l)&&!locationEnabled(incomingByPlaceSku.get(l.scope.catalogId)??{scope:l.scope,events:[]})))throw Error('Копия не содержит учёта мест хранения текущей позиции.');
 const priorLocations=new Map((current.state.workspace?.stockLocations??[]).map(v=>[v.opId,v]));for(const row of incoming.state.workspace?.stockLocations??[]){const old=priorLocations.get(row.opId);if(old&&!equal(old,row))throw Error('Копия изменяет подтверждённую историю мест хранения.');}const priorLocationVersions=new Map((current.state.workspace?.stockLocations??[]).map(v=>[JSON.stringify([v.record.id,v.record.revision]),v]));for(const row of incoming.state.workspace?.stockLocations??[]){const old=priorLocationVersions.get(JSON.stringify([row.record.id,row.record.revision]));if(old&&!equal(old,row))throw Error('Копия изменяет подтверждённую историю мест хранения.');}
 for(const l of currentLedgers){const next=incomingByPlaceSku.get(l.scope.catalogId),old=new Map(l.events.filter(e=>'location'in e||e.action.type==='location_transfer'||e.action.type==='location_enable').map(e=>[e.opId,e]));for(const event of next?.events??[]){const prior=old.get(event.opId);if(prior&&!equal(prior,event))throw Error('Копия изменяет подтверждённое движение мест хранения.');}}
 const locatedOrders=new Map<string,{owner:string;event:StoredOrderEvent;receipt:unknown}>(),oldOrderReceipts=new Map((current.orderOperations as Receipt[]).map(r=>[r.opId,r])),newOrderReceipts=new Map((incoming.orderOperations as Receipt[]).map(r=>[r.opId,r]));for(const row of current.orders as RecordEnvelope[])for(const event of row.events)if(event.stock?.effects.some(r=>r.location))locatedOrders.set(event.opId,{owner:row.orderId,event,receipt:oldOrderReceipts.get(event.opId)});for(const row of incoming.orders as RecordEnvelope[]){if(locatedOrders.has(row.creationOpId))throw Error('Копия изменяет подтверждённую историю мест хранения заказа.');for(const event of row.events){const prior=locatedOrders.get(event.opId);if(prior&&(row.orderId!==prior.owner||!equal(prior.event,event)||!equal(prior.receipt,newOrderReceipts.get(event.opId))))throw Error('Копия изменяет подтверждённую историю мест хранения заказа.');}}
 const previousDiscountRules=current.state.workspace?.discountRules??[],nextDiscountRules=incoming.state.workspace?.discountRules??[],priorRuleOps=new Map(previousDiscountRules.map((r,i)=>[r.opId,{row:r,index:i}])),priorRuleRevisions=new Map(previousDiscountRules.map(r=>[JSON.stringify([r.rule.id,r.rule.revision]),r]));for(const [i,row] of nextDiscountRules.entries()){const prior=priorRuleOps.get(row.opId),sameRevision=priorRuleRevisions.get(JSON.stringify([row.rule.id,row.rule.revision]));if(prior&&(!equal(prior.row,row)||prior.index!==i)||sameRevision&&!equal(sameRevision,row))throw Error('Копия изменяет подтверждённую историю правил скидок.');}
 const discountedOps=new Map<string,{owner:string;event:StoredOrderEvent;receipt:unknown}>(),discountedRevisions=new Map<string,{owner:string;event:StoredOrderEvent;receipt:unknown}>(),discountedOrders=new Map<string,{owner:string;event:StoredOrderEvent;receipt:unknown}>();for(const row of current.orders as RecordEnvelope[])for(const event of row.events)if(event.action.type==='confirm'&&event.action.discount){const pin={owner:row.orderId,event,receipt:oldOrderReceipts.get(event.opId)};discountedOps.set(event.opId,pin);discountedOrders.set(row.orderId,pin);discountedRevisions.set(JSON.stringify([row.orderId,event.expectedRevision]),pin);}for(const row of incoming.orders as RecordEnvelope[]){if(discountedOps.has(row.creationOpId))throw Error('Копия изменяет подтверждённую скидку заказа.');for(const event of row.events){const prior=discountedOps.get(event.opId)??(event.action.type==='confirm'?discountedOrders.get(row.orderId):undefined)??discountedRevisions.get(JSON.stringify([row.orderId,event.expectedRevision]));if(prior&&(row.orderId!==prior.owner||!equal(prior.event,event)||!equal(prior.receipt,newOrderReceipts.get(event.opId))))throw Error('Копия изменяет подтверждённую скидку заказа.');}}
 const beforeBonusRules=current.state.workspace?.bonusRules??[],afterBonusRules=incoming.state.workspace?.bonusRules??[],oldBonusRuleOps=new Map(beforeBonusRules.map((r,i)=>[r.opId,{r,i}])),oldBonusRuleVersions=new Map(beforeBonusRules.map(r=>[JSON.stringify([r.rule.id,r.rule.revision]),r]));for(const [i,r] of afterBonusRules.entries()){const prior=oldBonusRuleOps.get(r.opId),same=oldBonusRuleVersions.get(JSON.stringify([r.rule.id,r.rule.revision]));if(prior&&(!equal(prior.r,r)||prior.i!==i)||same&&!equal(same,r))throw Error('Копия изменяет подтверждённую историю бонусных правил.');}
 const bonusEvents=new Map<string,{owner:string;event:StoredOrderEvent;receipt:unknown}>(),bonusRevisions=new Map<string,{owner:string;event:StoredOrderEvent;receipt:unknown}>(),bonusOrders=new Map<string,{owner:string;event:StoredOrderEvent;receipt:unknown}>();for(const row of current.orders as RecordEnvelope[])for(const event of row.events)if(event.bonusGeneration!==undefined){const pin={owner:row.orderId,event,receipt:oldOrderReceipts.get(event.opId)};bonusEvents.set(event.opId,pin);bonusRevisions.set(JSON.stringify([row.orderId,event.expectedRevision]),pin);if(event.action.type==='confirm')bonusOrders.set(row.orderId,pin);}for(const row of incoming.orders as RecordEnvelope[]){if(bonusEvents.has(row.creationOpId))throw Error('Копия изменяет подтверждённую бонусную операцию.');for(const event of row.events){const prior=bonusEvents.get(event.opId)??(event.action.type==='confirm'?bonusOrders.get(row.orderId):undefined)??bonusRevisions.get(JSON.stringify([row.orderId,event.expectedRevision]));if(prior&&(row.orderId!==prior.owner||!equal(prior.event,event)||!equal(prior.receipt,newOrderReceipts.get(event.opId))))throw Error('Копия изменяет подтверждённую бонусную операцию.');}}
 const oldBonusMoves=new Map(bonusMovements(current).map(r=>[r.transition.opId,r])),newBonusMoves=new Map(bonusMovements(incoming).map(r=>[r.transition.opId,r])),incomingBonusOrders=new Map((incoming.orders as RecordEnvelope[]).map(r=>[r.orderId,r]));for(const row of newBonusMoves.values()){const old=oldBonusMoves.get(row.transition.opId);if(old&&!equal(old,row))throw Error('Копия изменяет подтверждённое бонусное движение.');}for(const {transition:r} of oldBonusMoves.values())if(r.kind==='correction'&&!newBonusMoves.has(r.opId)&&incomingBonusOrders.get(r.orderId)?.events.some(e=>e.expectedRevision>=r.orderRevision&&bonusEvents.has(e.opId)))throw Error('Копия удаляет бонусную корректировку перед сохранённой более поздней операцией.');
 // Keep previously attested dates even if an incoming copy recomputed a
 // valid fingerprint. A genuine rollback may omit the entire operation.
 const known=new Map<string,{owner:string;day:string}>();for(const row of current.orders as RecordEnvelope[])for(const event of row.events){const day=orderExecutionDay(event);if(day)known.set(JSON.stringify(['order',event.opId]),{owner:row.orderId,day});}if(current.formatVersion!==2)for(const l of current.stockLedgers as readonly StockLedgerV5[])for(const e of l.events){const day=stockReturnExecutionDay(e);if(day)known.set(JSON.stringify(['return',e.opId]),{owner:l.scope.catalogId,day});}
 const check=(key:string,owner:string,day:string|null)=>{const prior=known.get(key);if(prior&&(prior.owner!==owner||prior.day!==day))throw new Error('Копия изменяет подтверждённую дату исполнения операции.');};if(known.size){for(const row of incoming.orders as RecordEnvelope[])for(const e of row.events)check(JSON.stringify(['order',e.opId]),row.orderId,orderExecutionDay(e));if(incoming.formatVersion!==2)for(const l of incoming.stockLedgers as readonly StockLedgerV5[])for(const e of l.events)check(JSON.stringify(['return',e.opId]),l.scope.catalogId,stockReturnExecutionDay(e));}
 if(incoming.formatVersion===2&&current.formatVersion!==2&&current.stockLedgers.length)throw new Error('Копия формата 2 не содержит склада. Нельзя заменить существующий склад этой копией.');
}
/** Validate the exact content that the confirmed replacement batch would
 * leave in the full archive, using the same validation and bounds as export. */
function validateReplacementProjection(value:FullBackup,projection:DirectoryReplacementProjection):void{
 function key(row:unknown,receipt=false):string{
  if(!obj(row))throw fail();
  const parts=receipt?[row.businessId,row.opId]:[row.businessId,row.kind,row.entityId];
  if(parts.some(part=>typeof part!=='string'))throw fail();
  return JSON.stringify(parts);
 }
 // The current archive is already validated. Replace envelopes by their
 // primary keys, append receipts, and order by the same ASCII key tuples.
 const records=new Map(value.directoryRecords.map(row=>[key(row),row]));
 for(const row of projection.records)records.set(key(row),row);
 if(records.size>MAX_ROWS||value.directoryOperations.length+projection.receipts.length>MAX_ROWS)throw tooLarge();
 const ordered=(rows:Iterable<readonly [string,unknown]>)=>[...rows].sort(([a],[b])=>a<b?-1:a>b?1:0).map(([,row])=>row);
 const operations=[...value.directoryOperations,...projection.receipts];
 compatibleSnapshot({...withStock(value),directoryRecords:ordered(records),directoryOperations:ordered(operations.map(row=>[key(row,true),row] as const))});
}
function counts(value:FullBackup):BackupCounts{
 const clients=value.directoryRecords.filter(row=>obj(row)&&row.kind==='client').length,catalog=value.directoryRecords.filter(row=>obj(row)&&row.kind==='catalog').length,suppliers=value.directoryRecords.filter(row=>obj(row)&&row.kind==='supplier').length;
 const stock=value.formatVersion===2?[]:value.stockLedgers,versions=costingVersions(value);
 return {orders:value.orders.length,clients,catalog,suppliers,orderOperations:value.orderOperations.length,directoryOperations:value.directoryOperations.length,stockLedgers:stock.length,stockEvents:stock.reduce((n,ledger)=>n+ledger.events.length,0),costingCalculations:new Set(versions.map(row=>row.snapshot.id)).size,costingVersions:versions.length,savedDocuments:value.savedDocuments?.length??0,cashMovements:value.cashMovements?.length??0,purchasePlans:value.purchasePlans?.length??0,openPurchases:orderedPurchases(value.purchasePlans??[]).filter(p=>p.balances.some(r=>r.remainingMilli>0)).length,...(value.formatVersion===5||value.formatVersion===6||value.formatVersion===7||value.formatVersion===8||value.formatVersion===9||value.formatVersion===10||value.formatVersion===11?{expiryTracked:value.stockLedgers.filter(l=>!!stockLedgerExpiryDay(l)).length}:{})};
}
function sameBusiness(current:WorkspaceState,incoming:WorkspaceState):void{
 if(current.workspace&&current.workspace.id!==incoming.workspace?.id)throw new Error('Это копия другого бизнеса. Текущие данные сохранены.');
}
function journalKey(rev:number):string{return 'journal:'+String(rev).padStart(16,'0');}
function rawSnapshot(keys:IDBValidKey[],values:unknown[],data:unknown[][]){
 if(keys.length!==values.length||keys.length>MAX_ROWS)throw tooLarge();
 let record:StateRecord={revision:0,state:initialState()},draft:unknown=null,reserve:unknown,generation=0;
 const journal:unknown[]=[];
 for(let i=0;i<keys.length;i++){
  const key=keys[i],value=values[i];
  if(key===CURRENT){if(!exact(value,['revision','state'])||!revision(value.revision)||value.revision===0)throw fail();record={revision:value.revision,state:validateSnapshot(value.state)};if(!equal(value.state,record.state))throw fail();}
  else if(key===DRAFT)draft=value;
  else if(key===RESERVE)reserve=value;
  else if(key===RESTORE_GENERATION_KEY)generation=readRestoreGeneration(value);
  else if(typeof key==='string'&&obj(value)&&revision(value.revision)&&key===journalKey(value.revision))journal.push(value);
  else throw fail();
 }
 const base={formatVersion:3 as const,state:record.state,revision:record.revision,draft,journal,orders:data[0],orderOperations:data[1],directoryRecords:data[2],directoryOperations:data[3],stockLedgers:data[4],...(data[6].length?{savedDocuments:data[6]}:{}),...(data[7].length?{cashMovements:data[7]}:{}),...(data[8].length?{purchasePlans:data[8]}:{})};
 const purchaseReceipts=data[4].some(l=>obj(l)&&Array.isArray(l.events)&&l.events.some(e=>obj(e)&&obj(e.action)&&e.action.type==='purchase_intake'));
 const expiry=data[4].some(l=>obj(l)&&Array.isArray(l.events)&&l.events.some(e=>obj(e)&&obj(e.action)&&e.action.type==='expiry_enable'));
 const value=rawBonusEvidence(data[0],record.state,data[9],data[6])?{...base,formatVersion:11 as const,costingVersions:data[5],...(data[9].length?{bonusMovements:data[9]}:{})}:rawDiscountEvidence(data[0],record.state,data[6])?{...base,formatVersion:10 as const,costingVersions:data[5]}:rawLocationEvidence(data[4],record.state)?{...base,formatVersion:9 as const,costingVersions:data[5]}:rawAlertEvidence(data[0],record.state)?{...base,formatVersion:8 as const,costingVersions:data[5]}:rawExecutionEvidence(data[0],data[4])?{...base,formatVersion:7 as const,costingVersions:data[5]}:rawActualCost(data[4])?{...base,formatVersion:6 as const,costingVersions:data[5]}:expiry?{...base,formatVersion:5 as const,costingVersions:data[5]}:data[5].length||purchaseReceipts?{...base,formatVersion:4 as const,costingVersions:data[5]}:base;
 return {value,reserve,generation,workspaceKeys:keys.length,costingRows:data[5]};
}
type RawSnapshot=ReturnType<typeof rawSnapshot>;
export function localStockCivilDay():string{const d=new Date();return stockCivilDay(String(d.getFullYear()).padStart(4,'0')+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0'));}
 type CurrentSnapshot=Omit<RawSnapshot,'value'>&{value:FullBackup;day:string};
function readSnapshot(tx:IDBTransaction,read:TransactionRead,done:(value:CurrentSnapshot)=>void,onDirectoryFailure?:(raw:RawSnapshot,error:DirectoryIntegrityError)=>void,day=localStockCivilDay()){
 const data:unknown[][]=[],store=tx.objectStore(WORKSPACE);let keys:IDBValidKey[]=[];let values:unknown[]=[];let pending=2+DATA_STORES.length;
 const finish=()=>{
  if(--pending!==0)return;
  const raw=rawSnapshot(keys,values,data);let value:FullBackup;
  try{value=compatibleSnapshot(raw.value);}catch(error){
   if(onDirectoryFailure&&error instanceof DirectoryIntegrityError){onDirectoryFailure(raw,error);return;}
   throw error;
  }
  done({...raw,value,day:stockCivilDay(day)});
 };
 read(store.getAllKeys(undefined,MAX_ROWS+1),value=>{keys=value;finish();});
 read(store.getAll(undefined,MAX_ROWS+1),value=>{values=value;finish();});
 DATA_STORES.forEach((name,index)=>read(tx.objectStore(name).getAll(undefined,MAX_ROWS+1),value=>{data[index]=value;finish();}));
}
/** Project exactly one existing order event against an in-memory stock map.
 * Callers validate their proposed complete archive before any durable writes. */
function projectStockEvent({record,order,next:nextOrder,command,receipt}:Omit<OrderStockCoordination,'scope'|'repeated'>,scope:readonly StockLineBinding[]|undefined,bySku:Map<string,StockLedgerV5>,day:string,places:readonly StockLocation[]=[],suggested?:OrderLocationSource[],generation=0):OrderStockCommit{
 const confirming=command.action.type==='confirm',v2=confirming?command.action.materialPlan!==undefined:order.materialPlan!==undefined;
 const ledgers:StockLedgerV5[]=[],refs:StockEffectRef[]=[],selected=new Map((command.locationSources??[]).map(r=>[r.catalogId,r]));
 const pins=v2?materialEffectPins(command):null;
 for(const planned of v2?materialEffects(order,command,scope!,nextOrder):stockActionsFor(order,command.action,scope)){
  const previous=bySku.get(planned.scope.catalogId);if(!previous)throw fail();
  const expected=pins?pins.get(planned.scope.catalogId):previous.events.length;
  if(expected===undefined||expected!==previous.events.length)throw new Error('Версия склада изменилась. Проверьте текущие данные.');
  const tracked=!!stockLedgerExpiryDay(previous),action=planned.action,qty=action.type==='fulfill'?action.quantityMilli:action.type==='material_settle'?action.actualMilli:null,lot:StockLotEvidence|undefined=tracked?{day,kind:qty===null?'none':'take',lots:qty===null?[]:planStockLotsV5(previous,places,day,qty)}:undefined;const needs=locationEnabled(previous)&&qty!==null&&qty>0;let choice=selected.get(planned.scope.catalogId);if(suggested&&needs){choice={catalogId:planned.scope.catalogId,unit:planned.scope.unit,expectedRevision:expected,directoryRevision:places.length,generation,asOfDay:day,location:{kind:'take',rows:planStockFefoV5(previous,places,day,qty!)}};suggested.push(choice);}if(needs!==!!choice||choice&&(choice.unit!==planned.scope.unit||choice.expectedRevision!==expected||choice.directoryRevision!==places.length||choice.asOfDay!==day||choice.generation!==generation))throw Error('Выберите актуальное фактическое место выдачи.');selected.delete(planned.scope.catalogId);const location=choice?{location:choice.location,directoryRevision:choice.directoryRevision}:{};const base={...planned.scope,opId:command.opId,expectedRevision:expected,action,...(lot?{lot}:{}),...location},cost=stockLedgerCostMethod(previous)?stockCostEvidence(previous,base,undefined,places):undefined,next=applyStockCommand(previous,{...base,...(cost?{cost}:{})},places);
  if(next===previous)throw fail();
  bySku.set(planned.scope.catalogId,next);ledgers.push(next);refs.push({catalogId:planned.scope.catalogId,revision:next.events.length,...(lot?{day}:{}),...location,...(choice?{unit:choice.unit,generation:choice.generation}:{})});
 }
 if(selected.size)throw fail();
 const metadata:OrderStockMetadata|undefined=confirming||refs.length||v2?{version:v2?2:1,...(confirming?{scope}:{}),effects:refs}:undefined;
 const {locationSources:_,discountGeneration:__,bonusGeneration:___,...stored}=command;const event:StoredOrderEvent={...stored,...(nextOrder.bonus&&bonusRelevant(command.action)?{bonusGeneration:generation}:{}),...(metadata?{stock:metadata}:{}),...(executionAction(command.action)?{executionDay:day}:{})};
 const commit=appendOrderEvent(record,event,receipt);
 return {...commit,ledgers};
}
export type QuickLocationSource={readonly lineId:string;readonly sources:readonly OrderLocationSource[]};
function normalizeQuickLocationSources(raw:unknown):QuickLocationSource[]{
 if(!Array.isArray(raw)||!raw.length||raw.length>20000||Object.keys(raw).length!==raw.length)throw fail();const seen=new Set<string>();return raw.map(r=>{if(!obj(r)||Object.keys(r).length!==2||typeof r.lineId!=='string'||seen.has(r.lineId)||!Object.hasOwn(r,'sources'))throw fail();seen.add(r.lineId);return {lineId:r.lineId,sources:normalizeOrderLocationSources(r.sources)};});
}
export type BonusSelection={readonly ruleId:string;readonly revision:number;readonly asOfDay:string;readonly redeem:number;readonly discount?:DiscountAcceptance};
export type QuickDiscountApproval={readonly discount:DiscountAcceptance;readonly expectedGeneration:number};
type QuickSaleProjection={order:Order;record:null}|{order:Order;record:RecordEnvelope;receipts:Receipt[];ledgers:StockLedgerV5[]};
function projectQuickSale(value:FullBackup,input:OrderInput,opId:string,received:number,metadata:PaymentMetadata|undefined,day:string,choices:readonly QuickLocationSource[]=[],suggested?:QuickLocationSource[],generation=0,approval?:QuickDiscountApproval):QuickSaleProjection{
 const archive=withStock(value),businessId=archive.state.workspace?.id;
 if(input.businessId!==businessId)throw new Error('Продажа относится к другому бизнесу.');
 const {order:initial,record:creation,receipt:created}=prepareOrderCreation(input,opId);
 if(initial.workStage)throw new Error('Быстрая завершённая продажа не получает рабочий этап.');
 if(initial.clientId!==null)throw new Error('Быстрая продажа не требует клиента. Для заказа с клиентом используйте обычное оформление.');
 if(approval&&approval.expectedGeneration!==generation)throw new RestoreGenerationError();const discount=approval?normalizeDiscountAcceptance(approval.discount):undefined,priced=discount?{...initial,discount}:initial;
 const total=orderSummary(priced).total;
 if(total===null)throw new Error('Укажите цену каждой позиции быстрой продажи.');
 nonNegativeInteger(received,'Полученная сумма');if(received>total)throw new Error('Полученная сумма превышает стоимость продажи.');
 if(received===0&&metadata!==undefined)throw new Error('Реквизиты допустимы только для фактически полученной оплаты.');
 const payment=metadata===undefined?undefined:normalizePaymentMetadata(metadata);
 // Deterministic sub-operation IDs are bounded by the existing ID format.
 // A configured advance is inapplicable to an already completed sale.
 // Keep legacy sub-event bytes when no prepayment rule exists.
 if(opId.length>112)throw new Error('Слишком длинный идентификатор операции продажи.');
 const paymentId=opId+'-qs-pay';
 const actions:{opId:string;action:OrderAction}[]=[{opId:opId+'-qs-confirm',action:{type:'confirm',...(quotePrepayment(priced)?{prepayment:{kind:'quick_sale' as const}}:{}),...(discount?{discount}:{})}},
  ...initial.lines.map((l,i)=>({opId:opId+'-qs-line-'+i,action:{type:'fulfill_line' as const,lineId:l.id,quantityMilli:l.quantityMilli}})),
  ...(received>0?[{opId:paymentId,action:{type:'receive' as const,amount:received,...(payment?{payment}:{})}}]:[])];
 if(choices.some(c=>c.sources.some(s=>s.generation!==generation)))throw fail();const selected=new Map(choices.map(c=>[c.lineId,c.sources]));
 const commands=actions.map(({opId,action},expectedRevision):LocationOrderCommand=>{const sources=action.type==='fulfill_line'?selected.get(action.lineId):undefined;if(action.type==='fulfill_line')selected.delete(action.lineId);return {businessId:initial.businessId,orderId:initial.id,opId,expectedRevision,action,...(sources?{locationSources:sources}:{})};});if(selected.size)throw fail();
 const receiptsById=new Map((archive.orderOperations as Receipt[]).map(row=>[row.opId,row]));
 const existing=archive.orders.find(row=>obj(row)&&row.orderId===initial.id) as RecordEnvelope|undefined;
 const conflict=()=>new Error('Идентификатор операции уже занят другими данными.');
 if(receiptsById.has(created.opId)){
  if(!existing||existing.creationOpId!==created.opId||!equal(receiptsById.get(created.opId),created)||
     existing.events.length<commands.length||commands.some((command,i)=>{const event=existing.events[i];return event.opId!==command.opId||event.expectedRevision!==command.expectedRevision||!equal(event.action,command.action)||!matchesOrderLocations(event,command);})||
     received===0&&receiptsById.has(paymentId))throw conflict();
  // readSnapshot has already checked every matching receipt and movement,
  // so a retry never reparses current catalog prices or spends stock twice.
  return {order:existing.events.reduce((order,event)=>applyOrderCommand(order,event),createOrder(existing.initial)),record:null};
 }
 if(existing||commands.some(c=>receiptsById.has(c.opId))||receiptsById.has(paymentId))throw conflict();
 if(discount){if(discount.quote.asOfDay!==day)throw Error('Дата расчёта скидки изменилась. Пересчитайте предложение.');new DiscountRuleAuthority(initial.businessId,archive.state.workspace?.discountRules??[]).attest(discount,true);}
 const catalog=catalogMap(archive.directoryRecords),changed=new Map<string,string[]>();
 for(const l of initial.lines){
  const source=l.catalogSnapshot;if(!source)continue;
  const item=catalog.get(source.catalogId);
  if(!item||!item.active)throw new OrderSourceConflictError('catalog',source.catalogId,item?'inactive':'missing',initial.lines.filter(row=>row.catalogSnapshot?.catalogId===source.catalogId).map(row=>row.id));
  if(!equal(source,snapshotCatalogItem(item,initial.businessId))){
   const group=changed.get(item.id)??[];group.push(l.id);changed.set(item.id,group);
  }
 }
 if(changed.size){const [id,lines]=changed.entries().next().value!;throw new OrderSourceConflictError('catalog',id,'changed',lines);}
 if(initial.lines.some(l=>{const kind=l.catalogSnapshot&&catalog.get(l.catalogSnapshot.catalogId)?.kind;return kind==='recipe'||kind==='kit';})||
    (archive.formatVersion===4||archive.formatVersion===5||archive.formatVersion===6||archive.formatVersion===7||archive.formatVersion===8||archive.formatVersion===9||archive.formatVersion===10||archive.formatVersion===11)&&orderSources(archive,initial).costingSources.length)throw new Error('Рецепт или набор требует подтверждения фактического расхода материалов. Оформите обычный заказ.');
 const bySku=new Map(archive.stockLedgers.map(ledger=>[ledger.scope.catalogId,ledger]));
 const scope=chooseConfirmStockScope(initial,catalog,archive.stockLedgers);
 let order=initial,record=creation;const receipts:Receipt[]=[created],affected=new Set<string>();
 for(const command of commands){
  const next=applyOrderCommand(order,command),receipt:Receipt={businessId:order.businessId,opId:command.opId,orderId:order.id,kind:'command',fingerprint:orderActionFingerprint(command.action),revision:next.revision};
  const sources:OrderLocationSource[]|undefined=suggested?[]:undefined;const commit=projectStockEvent({record,order,next,command,receipt},scope,bySku,day,placesFor(value.state),sources,generation);if(suggested&&sources?.length&&command.action.type==='fulfill_line')suggested.push({lineId:command.action.lineId,sources});
  record=commit.record;receipts.push(commit.receipt);order=next;
  for(const ledger of commit.ledgers)affected.add(ledger.scope.catalogId);
 }
 // A shortage may reserve some quantity in the projection, but the
 // normal fulfillment rules reject it here; nothing has been written.
 fullWithStock({...archive,orders:[...archive.orders,record],orderOperations:[...archive.orderOperations,...receipts],stockLedgers:[...bySku.values()]});
 return {order,record,receipts,ledgers:[...affected].map(id=>bySku.get(id)!)};
}
export function makeFullBackupStore(db:IDBDatabase,isClosed:()=>boolean,generation:()=>number,restored:(value:number)=>void,today:()=>string=localStockCivilDay){
 function currentGeneration(raw:number,expected:number){if(raw!==expected)throw new RestoreGenerationError();}
 function interrupted(error:unknown):unknown{return error instanceof DOMException&&['InvalidStateError','TransactionInactiveError','AbortError'].includes(error.name)?new Error('Восстановление прервано.',{cause:error}):error;}
 function run<T>(write:boolean,work:(tx:IDBTransaction,current:CurrentSnapshot,finish:(value:T)=>void)=>void):Promise<T>{
  return new Promise((resolve,reject)=>{
   if(isClosed()){reject(new Error('Локальная база закрыта или обновлена.'));return;}
   const expectedGeneration=generation();
   const tx=db.transaction(STORES,write?'readwrite':'readonly');
   let result:T,completed=false,failure:unknown;
   const read:TransactionRead=(request,success)=>{request.onsuccess=()=>{try{success(request.result);}catch(error){failure=interrupted(error);try{tx.abort();}catch{}}};};
   tx.oncomplete=()=>completed?resolve(result):reject(failure??new Error('Копия не подтверждена.'));
   tx.onabort=()=>reject(failure??tx.error??new Error('Восстановление прервано.'));
   readSnapshot(tx,read,current=>{currentGeneration(current.generation,expectedGeneration);work(tx,current,value=>{result=value;completed=true;});},undefined,today());
  });
 }
 function saveWorkspace(tx:IDBTransaction,current:CurrentSnapshot,proposed:WorkspaceState):StateRecord{
  const old=current.value,state=retainCatalogPins(old.state,proposed),revision=old.revision+1,draft=state.workspace?null:old.draft;
  if(!Number.isSafeInteger(revision)||current.workspaceKeys+(old.revision===0?2:1)>MAX_ROWS)throw tooLarge();
  const journal={revision,businessId:state.workspace?.id??null};
  const candidate={...old,state,revision,draft,journal:[...old.journal,journal]};
  if(!equal(old.state.workspace?.stockLocations,state.workspace?.stockLocations)||!equal(old.state.workspace?.discountRules,state.workspace?.discountRules)||!equal(old.state.workspace?.bonusRules,state.workspace?.bonusRules)){fullWithStock({...withStock(old),state,revision,draft,journal:[...old.journal,journal]});}else if(!equal(old.state.workspace?.alertPreferences,state.workspace?.alertPreferences)){const stock=withStock(old);const next={...stock,state,revision,draft,journal:[...old.journal,journal]};if(rawBonusEvidence(old.orders,state,bonusMovements(old),old.savedDocuments)||rawDiscountEvidence(old.orders,state,old.savedDocuments)||rawLocationEvidence(stock.stockLedgers,state)||rawAlertEvidence(old.orders,state))fullWithStock(next);else {const {costingVersions:_,...base}=next as FullBackupV8;const format=rawExecutionEvidence(old.orders,stock.stockLedgers)?7:rawActualCost(stock.stockLedgers)?6:stock.stockLedgers.some(l=>!!stockLedgerExpiryDay(l))?5:costingVersions(old).length||stock.stockLedgers.some(l=>l.events.some(e=>e.action.type==='purchase_intake'))?4:3;compatibleSnapshot({...base,formatVersion:format,...(format>=4?{costingVersions:costingVersions(old)}:{})});}}else assertSize(candidate);
  const record={state,revision},store=tx.objectStore(WORKSPACE);store.put(record,CURRENT);store.put(journal,journalKey(revision));if(old.draft&&!draft)store.delete(DRAFT);return record;
 }
 const replacementAccess:DirectoryReplacementBackupAccess={
  stores:STORES,
  validate:(tx,read,expectedGeneration,projection,done)=>readSnapshot(tx,read,current=>{currentGeneration(current.generation,expectedGeneration);validateReplacementProjection(current.value,projection);done();}),
  prepare:(tx,read,expectedGeneration,planToken,projection,done)=>readSnapshot(tx,read,current=>{
   currentGeneration(current.generation,expectedGeneration);
   if(current.reserve!==undefined)full(current.reserve); // same recovery-slot integrity rule as restore
   else if(current.workspaceKeys>=MAX_ROWS)throw tooLarge(); // adding a slot must keep subsequent full snapshots readable
   validateReplacementProjection(current.value,projection);
   tx.objectStore(WORKSPACE).put(current.value,RESERVE);
   done({currentToken:JSON.stringify([current.generation,current.value]),planToken});
  }),
  verify:(tx,read,expectedGeneration,pin,projection,done)=>readSnapshot(tx,read,current=>{
   currentGeneration(current.generation,expectedGeneration);
   if(current.reserve===undefined){done(false);return;}
   const previous=full(current.reserve);
   const matched=pin.currentToken===JSON.stringify([current.generation,current.value])&&
                 pin.currentToken===JSON.stringify([current.generation,previous]);
   if(matched)validateReplacementProjection(current.value,projection);
   done(matched);
  }),
 };
 function draftObservation(current:CurrentSnapshot):PurchaseDraftObservation{
  const workspace=current.value.state.workspace;if(!workspace)throw Error('Сначала создайте бизнес.');
  const suppliers=current.value.directoryRecords.flatMap(row=>obj(row)&&row.kind==='supplier'?[row.record as Supplier]:[]);
  const versions=current.value.purchasePlans??[],rows=stockDirectoryRows(workspace.id,[...catalogMap(current.value.directoryRecords).values()],withStock(current.value).stockLedgers,workspace.stockMinimums,current.day,placesFor(current.value.state)),sources=purchasePlanSources(rows),ordered=orderedPurchases(versions),methods=rows.flatMap(r=>r.summary?.cost?[[r.item.id,r.summary.cost.method] as const]:[]);return {businessId:workspace.id,generation:current.generation,sources,planningSources:planningPurchaseSources(sources,ordered),ordered,nextSequence:nextPurchaseSequence(versions),suppliers,latest:purchaseDraftLatest(versions),...(methods.length?{costMethods:Object.fromEntries(methods)}:{}),...(rows.some(r=>r.summary?.locations)?{locationOptions:{directoryRevision:workspace.stockLocations?.length??0,places:latestLocations(workspace.stockLocations).filter(p=>!p.archived),catalogIds:rows.filter(r=>r.summary?.locations).map(r=>r.item.id)}}:{})};
 }
 function stockView(value:FullBackup,record:RecordEnvelope,day:string):OrderStockView{
  const orderId=record.orderId;
   const confirmed=record.events.find(event=>event.action.type==='confirm');
   if(!confirmed)return {state:'draft',lines:[]};
   if(!confirmed.stock?.scope)return {state:'legacy',lines:[]};
   const bySku=new Map(withStock(value).stockLedgers.map(ledger=>[ledger.scope.catalogId,ledger]));
   const reservations=new Map<string,Map<string,StockReservation|MaterialReservation>>();
   const ownReservations=(id:string)=>{let own=reservations.get(id);if(!own){const ledger=bySku.get(id);if(!ledger)throw fail();own=new Map(stockSummary(ledger,day,placesFor(value.state)).reservations.filter(row=>row.orderId===orderId).map(row=>[row.lineId,row]));reservations.set(id,own);}return own;};
   const lines=confirmed.stock.scope.map(binding=>{
    if(binding.mode!=='tracked')return {binding,reservation:null};
    const ledger=bySku.get(binding.source.catalogId);if(!ledger)throw fail();
    const reservation=ownReservations(binding.source.catalogId).get(binding.lineId);if(!reservation||'kind'in reservation)throw fail();
    return {binding,reservation};
   });
   const plan=confirmed.action.type==='confirm'?confirmed.action.materialPlan:undefined;
   const catalog=plan?catalogMap(value.directoryRecords):null;
   const materials=plan?.groups.map(group=>{
    const reservation=ownReservations(group.catalogId).get(group.contributions[0].lineId),item=catalog?.get(group.catalogId);
    if(!reservation||!('kind'in reservation)||!item)throw fail();return {catalogId:group.catalogId,name:item.name,unit:group.unit,reservation};
   });
   return {state:'confirmed',confirmOpId:confirmed.opId,confirmRevision:confirmed.expectedRevision+1,lines,...(materials?{materials}:{})};
 }
 function historicalEstimate(value:FullBackup,id:string,revision:number){
  return costingVersions(value).filter(isEstimateVersion).find(row=>row.snapshot.id===id&&row.snapshot.revision===revision);
 }
 function financeCashObservation(value:FullBackup,period:CashPeriod):FinanceCashObservation{
  const w=value.state.workspace;if(!w)throw fail();
  const orders=(value.orders as RecordEnvelope[]).map(record=>record.events.reduce((prior,event)=>applyOrderCommand(prior,event),createOrder(record.initial))),report=financeReport(w.id,orders);
  return {reportFlavor:CASH_REPORT_FLAVOR,report,cash:projectFinanceCash(report,orders,value.cashMovements??[],period,MAX_ROWS*2),businessName:w.name,workspaceRevision:value.revision,...(w.documentTemplates?{documentTemplate:documentTemplate(w)}:{})};
 }
 function currentPlanning(value:FullBackup,expected:PlanningDocument,day:string):PlanningDocument{
  const workspace=value.state.workspace;if(!workspace)throw fail();
  const template=workspace.documentTemplates?documentTemplate(workspace):undefined;
  if(expected.kind==='estimate'){
   const source=expected.document.estimate,estimate=historicalEstimate(value,source.id,source.revision)?.snapshot;
   if(!estimate)throw new Error('Версия сметы недоступна.');return {kind:'estimate',document:{estimate,businessName:workspace.name,...(template?{template}:{})}};
  }
  if(expected.kind==='finance'){
   if(expected.document.reportFlavor===CASH_REPORT_FLAVOR){const observed=financeCashObservation(value,expected.document.cash.period);return {kind:'finance',document:buildFinanceDocument(observed.report,observed.businessName,observed.workspaceRevision,observed.documentTemplate,undefined,observed.cash)};}
   const orders=(value.orders as RecordEnvelope[]).map(record=>record.events.reduce((prior,event)=>applyOrderCommand(prior,event),createOrder(record.initial)));
   return {kind:'finance',document:buildFinanceDocument(financeReport(workspace.id,orders),workspace.name,value.revision,template)};
  }
  return {kind:'purchase',document:buildPurchaseDocument({businessId:workspace.id,businessName:workspace.name,workspaceRevision:value.revision,...(template?{documentTemplate:template}:{}),rows:stockDirectoryRows(workspace.id,[...catalogMap(value.directoryRecords).values()],withStock(value).stockLedgers,[],day,placesFor(value.state))})};
 }
 function stockOrderRecord(value:FullBackup,orderId:string):RecordEnvelope|undefined{
  if(typeof orderId!=='string'||!/^[a-zA-Z0-9_-]{1,128}$/.test(orderId))throw new Error('Некорректный идентификатор заказа.');
  if(!value.state.workspace)throw new Error('Сначала создайте бизнес.');
  return value.orders.find(row=>obj(row)&&row.orderId===orderId) as RecordEnvelope|undefined;
 }
 const stockOrderAccess:OrderStockAccess={
  stores:STORES,
  coordinate:(tx,read,request,done)=>readSnapshot(tx,read,current=>{
   currentGeneration(current.generation,generation());
   // The current snapshot is already validated in both directions. A retry
   // cannot heal or append a missing stock effect; inconsistencies fail closed.
   if(request.command.locationSources?.some(s=>s.generation!==current.generation)||request.command.discountGeneration!==undefined&&request.command.discountGeneration!==current.generation||request.command.bonusGeneration!==undefined&&request.command.bonusGeneration!==current.generation)throw new RestoreGenerationError();if(request.repeated){done(null);return;}
   const {command,record,receipt}=request;
   if(command.action.type==='set_priority'||(command.action.type==='receive'||command.action.type==='refund')&&command.action.payment){
    // New reference fields must fit the exact restorable archive before the
    // order and receipt commit. A payment never projects a stock effect,
    // including for an order that has a material plan.
    const event:StoredOrderEvent={...command,...(request.next.bonus&&bonusRelevant(command.action)?{bonusGeneration:current.generation}:{})},commit=appendOrderEvent(record,event,receipt),archive=withStock(current.value);
    const orders=archive.orders.map(row=>obj(row)&&row.orderId===record.orderId?commit.record:row);
    const bonusRecord=request.next.bonus&&bonusRelevant(command.action)?planOrderBonus(bonusMovements(current.value),request.next,command.opId,'order_change',current.generation):null;
    compatibleSnapshot({...archive,orders,orderOperations:[...archive.orderOperations,commit.receipt],...(bonusRecord?{bonusMovements:[...bonusMovements(current.value),bonusRecord]}:{})});
    done(bonusRecord?{...commit,bonusRecord}:commit);return;
   }
   const archive=withStock(current.value),catalog=catalogMap(archive.directoryRecords);
   const bySku=new Map(archive.stockLedgers.map(ledger=>[ledger.scope.catalogId,ledger]));
   const {order}=request;
   const confirming=command.action.type==='confirm';
   const scope=confirming?chooseConfirmStockScope(order,catalog,archive.stockLedgers):request.scope;
   const plan=command.action.type==='confirm'?command.action.materialPlan:undefined;
   if(command.action.type==='confirm'&&command.action.discount){if(command.action.discount.quote.asOfDay!==current.day)throw Error('Дата расчёта скидки изменилась. Пересчитайте предложение.');new DiscountRuleAuthority(order.businessId,current.value.state.workspace?.discountRules??[]).attest(command.action.discount,true);}
   if(command.action.type==='confirm'&&command.action.bonus){if(command.action.bonus.quote.asOfDay!==current.day)throw Error('Дата бонусного расчёта изменилась. Пересчитайте предложение.');new BonusRuleAuthority(order.businessId,current.value.state.workspace?.bonusRules??[]).attest(command.action.bonus.quote,command.action.bonus.ruleRevision,true);}

   if(confirming){
    const sources=(current.value.formatVersion===4||current.value.formatVersion===5||current.value.formatVersion===6||current.value.formatVersion===7||current.value.formatVersion===8||current.value.formatVersion===9||current.value.formatVersion===10||current.value.formatVersion===11)?orderSources(current.value,order):{costingSources:[],historical:new Map<string,CatalogItem>()};
    const proposal=proposeMaterialPlan(order,sources.costingSources,sources.historical,catalog,id=>bySku.get(id)?.events.length??null,()=>null);
    if(proposal&&!plan)throw new Error('Сначала подтвердите норму и резерв материалов.');
    if(plan)checkMaterialPlan(plan,proposal,scope!);
   }
   const commit=projectStockEvent(request,scope,bySku,current.day,placesFor(current.value.state),undefined,current.generation);
   const orders=archive.orders.map(row=>obj(row)&&row.orderId===order.id?commit.record:row);
   // Before any order, receipt or ledger write, validate the exact complete
   // proposed archive with the same limits and bidirectional evidence rules.
   const bonusRecord=request.next.bonus&&bonusRelevant(command.action)?planOrderBonus(bonusMovements(current.value),request.next,command.opId,confirming?'confirm':'order_change',current.generation):null;
   fullWithStock({...archive,orders,orderOperations:[...archive.orderOperations,commit.receipt],stockLedgers:[...bySku.values()],...(bonusRecord?{bonusMovements:[...bonusMovements(current.value),bonusRecord]}:{})});
   done(bonusRecord?{...commit,bonusRecord}:commit);
  },(raw,error)=>{
   // Preserve the established ability to confirm an unchanged historical
   // order despite incomplete directory history, but only on a stockless
   // database. No other validation errors or tracked attempts are relaxed.
   if(request.command.action.type!=='confirm'||request.command.action.materialPlan!==undefined||request.command.action.discount!==undefined||request.command.action.bonus!==undefined||rawBonusEvidence(raw.value.orders,raw.value.state)||raw.costingRows.length||hasCostingReceipt(raw.value.directoryOperations)||raw.value.stockLedgers.length||request.scope?.some(binding=>binding.mode==='tracked'))throw error;
   currentGeneration(raw.generation,generation());assertSize(raw.value);
   // Directory validation normally precedes order validation. In this one
   // fallback the directory failure cannot hide already recorded stock
   // commitments or corrupt order receipts. Replay the bounded raw order
   // history without re-attesting the damaged directory, and require no
   // tracked effects anywhere before treating the stock store as absent.
   const evidence=validateOrderArchive(raw.value.state.workspace?.id??null,rows(raw.value.orders),rows(raw.value.orderOperations),()=>{});
   if(evidence.effects.length)throw fail();
   const ids=[...new Set(request.order.lines.flatMap(line=>line.catalogSnapshot?[line.catalogSnapshot.catalogId]:[]))];
   let pending=ids.length;
   function proveAbsent(){
    if(pending)return;
    if(request.repeated){done(null);return;}
    if(raw.value.orderOperations.length>=MAX_ROWS)throw tooLarge();
    const event:StoredOrderEvent={...request.command,stock:{version:1,scope:unknownConfirmStockScope(request.order),effects:[]}};
    const commit=appendOrderEvent(request.record,event,request.receipt);
    // Existing directory corruption remains a backup failure. This only
    // preserves ordinary order progress, and cannot push past the byte cap.
    assertSize({...raw.value,orders:raw.value.orders.map(row=>obj(row)&&row.orderId===request.order.id?commit.record:row),orderOperations:[...raw.value.orderOperations,commit.receipt]});
    done(commit);
   }
   if(!pending){proveAbsent();return;}
   for(const catalogId of ids)read(tx.objectStore(STOCK_STORE).get([request.order.businessId,catalogId]),ledger=>{
    if(ledger!==undefined)throw error;pending--;proveAbsent();
   });
  },today()),
 };
 async function costingApplication(original:CostingApplication,write:boolean):Promise<CostingApplicationView>{
  const command=structuredClone(original);
  return run(write,(tx,current,finish)=>{
   currentGeneration(current.generation,command.generation);
   const v=current.value,history=applicationHistory(v.directoryOperations,command.catalogId);
   const allocated=v.directoryOperations.some(row=>obj(row)&&row.opId===command.opId);
   const {replayed,...view}=planCostingApplication(command,v.state.workspace?.id??null,costingVersions(v),catalogMap(v.directoryRecords),history,allocated);
   if(!replayed){const {receipt,envelope}=applicationProjection(v.directoryRecords,view.after,view.ref,command.opId);
    validateReplacementProjection(v,{records:[envelope],receipts:[receipt]});
    if(write){const records=tx.objectStore(DIRECTORY_STORES[0]);if(view.before)records.put(envelope);else records.add(envelope);tx.objectStore(DIRECTORY_STORES[1]).add(receipt);}
   }
   finish(view);
  });
 }
 return {
  replacementAccess,stockOrderAccess,
  reviewLocalOrderLocations(original:LocationOrderCommand){const command=structuredClone(original);return run<'committed'|'absent'|'conflict'>(false,(_tx,current,finish)=>{const record=stockOrderRecord(current.value,command.orderId);if(!record||record.businessId!==command.businessId||command.locationSources?.some(s=>s.generation!==current.generation)||command.discountGeneration!==undefined&&command.discountGeneration!==current.generation||command.bonusGeneration!==undefined&&command.bonusGeneration!==current.generation)throw fail();const event=record.events.find(e=>e.opId===command.opId);finish(!event?'absent':event.expectedRevision===command.expectedRevision&&orderActionFingerprint(event.action)===orderActionFingerprint(command.action)&&matchesOrderLocations(event,command)&&event.bonusGeneration===command.bonusGeneration?'committed':'conflict');});},
  previewLocalOrderLocations(original:OrderCommand){const command=structuredClone(original);return run<OrderLocationSource[]>(false,(_tx,current,finish)=>{const record=stockOrderRecord(current.value,command.orderId);if(!record||!['fulfill_line','manufacture_line'].includes(command.action.type))throw fail();const order=record.events.reduce((previous,event)=>applyOrderCommand(previous,event),createOrder(record.initial)),next=applyOrderCommand(order,command);if(next===order)throw fail();const scope=record.events.find(e=>e.action.type==='confirm')?.stock?.scope,bySku=new Map(withStock(current.value).stockLedgers.map(l=>[l.scope.catalogId,l])),receipt:Receipt={businessId:order.businessId,opId:command.opId,orderId:order.id,kind:'command',fingerprint:orderActionFingerprint(command.action),revision:next.revision},suggestions:OrderLocationSource[]=[];projectStockEvent({record,order,next,command,receipt},scope,bySku,current.day,placesFor(current.value.state),suggestions,current.generation);finish(suggestions);});},
  previewLocalQuickSaleLocations(original:OrderInput,opId:string,received:number,metadata?:PaymentMetadata,approval?:QuickDiscountApproval){const input=structuredClone(original),payment=structuredClone(metadata),discount=structuredClone(approval);return run<QuickLocationSource[]>(false,(_tx,current,finish)=>{const suggestions:QuickLocationSource[]=[];const linked=new Set(input.lines.flatMap(l=>l.catalogSnapshot?[l.catalogSnapshot.catalogId]:[]));if(withStock(current.value).stockLedgers.some(l=>linked.has(l.scope.catalogId)&&locationEnabled(l)))projectQuickSale(current.value,input,opId,received,payment,current.day,[],suggestions,current.generation,discount);finish(suggestions);});},
  async completeLocalQuickSale(original:OrderInput,opId:string,received:number,metadata?:PaymentMetadata,locations?:readonly QuickLocationSource[],approval?:QuickDiscountApproval){
   const input=structuredClone(original),payment=structuredClone(metadata),discount=structuredClone(approval),choices=locations===undefined?[]:normalizeQuickLocationSources(structuredClone(locations));
   return run<Order>(true,(tx,current,finish)=>{
    let projection:QuickSaleProjection;
    try{projection=projectQuickSale(current.value,input,opId,received,payment,current.day,choices,undefined,current.generation,discount);}
    catch(e){if(e instanceof OrderSourceConflictError)throw e;throw new QuickSaleRejectedError(e);}
    if(projection.record){
     tx.objectStore(ORDER_STORE).add(projection.record);
     for(const receipt of projection.receipts)tx.objectStore(OPERATION_STORE).add(receipt);
     for(const ledger of projection.ledgers)tx.objectStore(STOCK_STORE).put(ledger);
    }
    finish(projection.order);
   });
  },
  previewLocalCostingApplication:(command:CostingApplication)=>costingApplication(command,false),
  applyLocalCostingToCatalog:async(command:CostingApplication)=>(await costingApplication(command,true)).after,
  readLocalCatalogCosting:(id:string,revision:number)=>run<CostingRef|null>(false,(_tx,current,finish)=>{
   finish(effectiveCostRef(applicationHistory(current.value.directoryOperations,costingId(id)),nonNegativeInteger(revision,'Версия карточки')));
  }),
  exportFullBackup:()=>run<FullBackup>(false,(_tx,current,finish)=>finish(current.value)),
  saveLocalCosting:async(original:CostingInput,expectedRevision:number|null,opId:string)=>{
   const input=structuredClone(original);
   return run<CostingSnapshot>(true,(tx,current,finish)=>{
    const versions=costingVersions(current.value),plan=planCostingVersion(versions,current.value.state.workspace?.id??null,catalogMap(current.value.directoryRecords),input,expectedRevision,opId);
    if(plan.replayed){finish(plan.row.snapshot);return;}
    fullWithStock({...withStock(current.value),formatVersion:4,costingVersions:[...versions,plan.row]});
    tx.objectStore(COSTING_STORE).add(plan.row);finish(plan.row.snapshot);
   });
  },
  readLocalCosting:(id:string,revision?:number)=>run<CostingSnapshot|null>(false,(_tx,current,finish)=>{
   costingId(id);if(revision!==undefined)nonNegativeInteger(revision,'Версия расчёта');if(!current.value.state.workspace)throw new Error('Сначала создайте бизнес.');
   finish(costingVersions(current.value).filter(isCostingVersion).filter(row=>row.snapshot.id===id&&(revision===undefined||row.snapshot.revision===revision)).at(-1)?.snapshot??null);
  }),
  readLocalCostingVersions:(id:string)=>run<readonly CostingSnapshot[]>(false,(_tx,current,finish)=>{
   costingId(id);if(!current.value.state.workspace)throw new Error('Сначала создайте бизнес.');finish(Object.freeze(costingVersions(current.value).filter(isCostingVersion).filter(row=>row.snapshot.id===id).map(row=>row.snapshot)));
  }),
  listLocalCostings:()=>run<readonly CostingSnapshot[]>(false,(_tx,current,finish)=>{
   if(!current.value.state.workspace)throw new Error('Сначала создайте бизнес.');const latest=new Map<string,CostingSnapshot>();for(const {snapshot} of costingVersions(current.value).filter(isCostingVersion))latest.set(snapshot.id,snapshot);finish(Object.freeze([...latest.values()]));
  }),
  saveLocalEstimate:async(original:EstimateInput,expected:EstimateSnapshot|null,opId:string)=>{
   const input=structuredClone(original),base=structuredClone(expected);
   return run<EstimateSnapshot>(true,(tx,current,finish)=>{
    const versions=costingVersions(current.value),plan=planEstimateVersion(versions,current.value.state.workspace?.id??null,input,base,opId);
    if(!plan.replayed){fullWithStock({...withStock(current.value),formatVersion:4,costingVersions:[...versions,plan.row]});tx.objectStore(COSTING_STORE).add(plan.row);}
    finish(plan.row.snapshot);
   });
  },
  readLocalEstimateVersions:(id:string)=>run<readonly EstimateSnapshot[]>(false,(_tx,current,finish)=>{
   costingId(id);if(!current.value.state.workspace)throw new Error('Сначала создайте бизнес.');finish(Object.freeze(costingVersions(current.value).filter(isEstimateVersion).filter(row=>row.snapshot.id===id).map(row=>row.snapshot)));
  }),
  listLocalEstimates:()=>run<readonly EstimateSnapshot[]>(false,(_tx,current,finish)=>{
   if(!current.value.state.workspace)throw new Error('Сначала создайте бизнес.');const latest=new Map<string,EstimateSnapshot>();for(const {snapshot} of costingVersions(current.value).filter(isEstimateVersion))latest.set(snapshot.id,snapshot);finish(Object.freeze([...latest.values()]));
  }),
  readLocalEstimateDocumentSnapshot:(id:string,revision:number)=>run<EstimateDocumentSnapshot>(false,(_tx,current,finish)=>{
   costingId(id);nonNegativeInteger(revision,'Версия сметы');const workspace=current.value.state.workspace;if(!workspace)throw new Error('Сначала создайте бизнес.');
   const estimate=costingVersions(current.value).filter(isEstimateVersion).find(row=>row.snapshot.id===id&&row.snapshot.revision===revision)?.snapshot??null;
   finish({businessId:workspace.id,businessName:workspace.name,...(workspace.documentTemplates?{documentTemplate:documentTemplate(workspace)}:{}),estimate});
  }),
  readLocalStock:(catalogId:string)=>run<StockLedgerV5|null>(false,(_tx,current,finish)=>{
   if(typeof catalogId!=='string'||!/^[a-zA-Z0-9_-]{1,128}$/.test(catalogId))throw new Error('Некорректный идентификатор склада.');
   if(!current.value.state.workspace)throw new Error('Сначала создайте бизнес.');
   finish(withStock(current.value).stockLedgers.find(ledger=>ledger.scope.catalogId===catalogId)??null);
  }),
  readLocalPurchaseDraft:()=>run<PurchaseDraftObservation>(false,(_tx,current,finish)=>finish(draftObservation(current))),
  async saveLocalPurchaseDraft(original:SavePurchaseDraft){
   const command=normalizeSavePurchaseDraft(structuredClone(original),MAX_ROWS);
   return run<PurchasePlanSnapshot>(true,(tx,current,finish)=>{const old=current.value,observed=draftObservation(current),versions=old.purchasePlans??[],plan=planPurchaseDraft(versions,observed.businessId,observed.generation,observed.sources,observed.suppliers,command);
    if(!plan.replayed){if(versions.length>=MAX_ROWS)throw tooLarge();compatibleSnapshot({...withStock(old),purchasePlans:[...versions,plan.row]});tx.objectStore(PURCHASE_PLAN_STORE).add(plan.row);}finish(plan.row.snapshot);
   });
  },
  async reviewLocalPurchaseDraft(original:SavePurchaseDraft){const command=normalizeSavePurchaseDraft(structuredClone(original),MAX_ROWS);return run<'committed'|'absent'|'conflict'>(false,(_tx,current,finish)=>{const businessId=current.value.state.workspace?.id;if(!businessId)throw Error('Сначала создайте бизнес.');finish(purchaseDraftReceipt(current.value.purchasePlans??[],businessId,current.generation,command));});},
  async confirmLocalPurchaseOrder(original:ConfirmPurchaseOrder){const command=normalizeConfirmPurchaseOrder(structuredClone(original));return run<OrderedPurchaseSnapshot>(true,(tx,current,finish)=>{const old=current.value,versions=old.purchasePlans??[],plan=planConfirmPurchase(versions,draftObservation(current),command);if(plan.row.snapshot.state!=='ordered')throw Error('Некорректная операция закупки.');if(!plan.replayed){if(versions.length>=MAX_ROWS)throw tooLarge();compatibleSnapshot({...withStock(old),purchasePlans:[...versions,plan.row]});tx.objectStore(PURCHASE_PLAN_STORE).add(plan.row);}finish(plan.row.snapshot);});},
  async reviewLocalPurchaseOrder(original:ConfirmPurchaseOrder){const command=normalizeConfirmPurchaseOrder(structuredClone(original));return run<'committed'|'absent'|'conflict'>(false,(_tx,current,finish)=>{const businessId=current.value.state.workspace?.id;if(!businessId)throw Error('Сначала создайте бизнес.');finish(confirmPurchaseReceipt(current.value.purchasePlans??[],businessId,current.generation,command));});},
  async applyLocalPurchaseMovement(original:PurchaseMovementCommand){const command=normalizePurchaseMovementCommand(structuredClone(original));return run<OrderedPurchaseSnapshot>(true,(tx,current,finish)=>{const old=current.value,versions=old.purchasePlans??[],plan=planPurchaseMovement(versions,draftObservation(current),command);if(plan.row.snapshot.state!=='ordered'||!plan.row.snapshot.action)throw Error('Некорректная операция закупки.');if(!plan.replayed){if(versions.length>=MAX_ROWS)throw tooLarge();const archive=withStock(old),purchasePlans=[...versions,plan.row],a=command.action;if(a.type==='receive'){if(isStockOpeningOperationId(command.opId))throw Error('Идентификатор зарезервирован для импорта начальных остатков.');const previous=archive.stockLedgers.find(l=>l.scope.catalogId===a.catalogId);if(!previous)throw fail();const next=applyStockCommand(previous,{businessId:command.businessId,catalogId:a.catalogId,unit:a.unit,expectedRevision:a.expectedStockRevision,opId:command.opId,action:{type:'purchase_intake',purchaseId:command.id,quantityMilli:a.quantityMilli},...(a.lot?{lot:a.lot}:{}),...(a.cost?{cost:a.cost}:{}),...(a.location?{location:a.location,directoryRevision:a.directoryRevision}:{})},placesFor(old.state));if(next===previous)throw fail();const stockLedgers=archive.stockLedgers.map(l=>l===previous?next:l);fullWithStock({...archive,formatVersion:4,costingVersions:costingVersions(old),purchasePlans,stockLedgers});tx.objectStore(STOCK_STORE).put(next);}else compatibleSnapshot({...archive,purchasePlans});tx.objectStore(PURCHASE_PLAN_STORE).add(plan.row);}finish(plan.row.snapshot);});},
  async reviewLocalPurchaseMovement(original:PurchaseMovementCommand){const command=normalizePurchaseMovementCommand(structuredClone(original));return run<'committed'|'absent'|'conflict'>(false,(_tx,current,finish)=>{const businessId=current.value.state.workspace?.id;if(!businessId)throw Error('Сначала создайте бизнес.');finish(purchaseMovementReceipt(current.value.purchasePlans??[],businessId,current.generation,command));});},
  readLocalStockDirectory:()=>run<ObservedStockDirectory>(false,(_tx,current,finish)=>{
   const workspace=current.value.state.workspace;if(!workspace)throw new Error('Сначала создайте бизнес.');
   finish({businessId:workspace.id,businessName:workspace.name,workspaceRevision:current.value.revision,generation:current.generation,...(workspace.documentTemplates?{documentTemplate:documentTemplate(workspace)}:{}),rows:stockDirectoryRows(workspace.id,[...catalogMap(current.value.directoryRecords).values()],withStock(current.value).stockLedgers,workspace.stockMinimums,current.day,placesFor(current.value.state)).map(row=>({...row,generation:current.generation})),asOfDay:current.day,...(workspace.stockLocations?{locationDirectory:placesFor(current.value.state)}:{})});
  }),
  readLocalOrderStock:(orderId:string)=>run<OrderStockView|null>(false,(_tx,current,finish)=>{
   const record=stockOrderRecord(current.value,orderId);finish(record?stockView(current.value,record,current.day):null);
  }),
  readLocalOrderStockSnapshot:(orderId:string)=>run<OrderStockSnapshot|null>(false,(_tx,current,finish)=>{
   const record=stockOrderRecord(current.value,orderId);if(!record){finish(null);return;}
   const value=current.value,view=stockView(value,record,current.day),ledgers=withStock(value).stockLedgers;
   let preview:OrderStockSnapshot['preview']=[],costingSources:OrderCostingSource[]=[],componentDemand:OrderStockSnapshot['componentDemand']=null,materialProposal:MaterialProposal|null=null,draftRelevant:string[]=[];
   if(view.state==='draft'||(value.formatVersion===4||value.formatVersion===5||value.formatVersion===6||value.formatVersion===7||value.formatVersion===8||value.formatVersion===9||value.formatVersion===10||value.formatVersion===11)){
    const order=record.events.reduce((previous,event)=>applyOrderCommand(previous,event),createOrder(record.initial)),sources=orderSources(value,order);
    costingSources=sources.costingSources;
    if(view.state==='draft'){const catalog=catalogMap(value.directoryRecords),available=stockAvailability(ledgers,current.day,placesFor(value.state));
     preview=draftStockPreview(order,catalog,ledgers,available);const trackedLines=new Set(preview.filter(p=>p.mode==='tracked').map(p=>p.lineId));draftRelevant=order.lines.flatMap(line=>line.catalogSnapshot&&trackedLines.has(line.id)?[line.catalogSnapshot.catalogId]:[]);componentDemand=draftComponentDemand(order,costingSources,sources.historical,catalog,available);
     const revisions=new Map(ledgers.map(l=>[l.scope.catalogId,l.events.length]));materialProposal=proposeMaterialPlan(order,costingSources,sources.historical,catalog,id=>revisions.get(id)??null,available,componentDemand);
    }
   }
   const expiryReturns=view.lines.flatMap(row=>{if(row.binding.mode!=='tracked'||!row.reservation||row.reservation.fulfilledMilli<=row.reservation.returnedMilli)return [];const ledger=ledgers.find(l=>row.binding.mode==='tracked'&&l.scope.catalogId===row.binding.source.catalogId);const options=ledger&&stockReturnLots(ledger,record.orderId,row.binding.lineId,placesFor(value.state));return options?[{lineId:row.binding.lineId,day:current.day,...options}]:[];});
   const actualOrder=record.events.reduce((previous,event)=>applyOrderCommand(previous,event),createOrder(record.initial)),actualCost=orderActualStockCost(actualOrder,view,ledgers);
   const relevant=new Set([...view.lines.flatMap(row=>row.binding.mode==='tracked'?[row.binding.source.catalogId]:[]),...(view.materials??[]).map(row=>row.catalogId)]);const expiryRelevant=new Set([...relevant,...draftRelevant,...(componentDemand?.groups??[]).map(r=>r.catalogId)]);
   finish({businessId:record.businessId,orderId:record.orderId,orderRevision:record.events.length,view,preview,costingSources,componentDemand,...(actualOrder.bonus?{bonusGeneration:current.generation}:{}),...(actualCost?{actualCost}:{}),...(ledgers.some(l=>expiryRelevant.has(l.scope.catalogId)&&stockLedgerExpiryDay(l))?{expiryDay:current.day}:{}),...(expiryReturns.length?{expiryReturns}:{}),...(materialProposal?{materialProposal}:{}),ledgerRevisions:ledgers.filter(l=>relevant.has(l.scope.catalogId)).map(l=>({catalogId:l.scope.catalogId,revision:l.events.length})),...(ledgers.some(l=>relevant.has(l.scope.catalogId)&&locationEnabled(l))?{locationOptions:{directoryRevision:placesFor(value.state).length,generation:current.generation,places:latestLocations(value.state.workspace?.stockLocations).filter(p=>!p.archived),catalogIds:ledgers.filter(l=>relevant.has(l.scope.catalogId)&&locationEnabled(l)).map(l=>l.scope.catalogId)}}:{})});
  }),
  async readLocalFinanceCashObservation(original:CashPeriod){
   const period=normalizeCashPeriod(original);
   return run<FinanceCashObservation>(false,(_tx,current,finish)=>finish(financeCashObservation(current.value,period)));
  },
  readLocalCashJournal:()=>run<CashJournal>(false,(_tx,current,finish)=>{
   const workspace=current.value.state.workspace;if(!workspace)throw new Error('Сначала создайте бизнес.');
   const rows=current.value.cashMovements??[];finish({businessId:workspace.id,generation:current.generation,revision:rows.length,rows,totals:cashTotals(rows)});
  }),
  applyLocalCashMovement:async(original:CashCommand)=>{
   const command=structuredClone(original);
   return run<CashMovement>(true,(tx,current,finish)=>{
    const old=current.value,rows=old.cashMovements??[],plan=planCashMovement(rows,old.state.workspace?.id??null,current.generation,command,MAX_ROWS);
    if(!plan.replayed){compatibleSnapshot({...withStock(old),cashMovements:[...rows,plan.row]});tx.objectStore(CASH_STORE).add(plan.row);}
    finish(plan.row);
   });
  },
  reviewLocalCashMovement:async(original:CashCommand)=>{
   const command=structuredClone(original);
   return run<'committed'|'absent'|'conflict'>(false,(_tx,current,finish)=>finish(cashMovementReceipt(current.value.cashMovements??[],current.value.state.workspace?.id??null,command)));
  },
  reviewLocalStockOpeningImport:async(original:StockOpeningPlan)=>{
   const plan=structuredClone(original),digest=await stockOpeningPlanDigest(plan);
   return run<'committed'|'absent'|'conflict'>(false,(_tx,current,finish)=>finish(openingImportReceipt(plan,digest,current.value.state.workspace?.id??null,withStock(current.value).stockLedgers)));
  },
  applyLocalStockOpeningImport:async(original:StockOpeningPlan)=>{
   const plan=structuredClone(original),digest=await stockOpeningPlanDigest(plan);
   return run<StockOpeningResult>(true,(tx,current,finish)=>{
    const old=current.value,archive=withStock(old),projection=projectStockOpening(plan,digest,old.state.workspace?.id??null,current.generation,catalogMap(old.directoryRecords),archive.stockLedgers);
    if(projection.added.length){
     fullWithStock({...archive,stockLedgers:[...archive.stockLedgers,...projection.added]});
     for(const ledger of projection.added)tx.objectStore(STOCK_STORE).add(ledger);
    }
    finish(projection.result);
   });
  },
  applyLocalStock:async(original:LocalStockCommand)=>{
   const {expectedGeneration,...command}=structuredClone(original);
   return run<StockLedgerV5>(true,(tx,current,finish)=>{
    if(!command||command.businessId!==current.value.state.workspace?.id)throw new Error('Операция склада относится к другому бизнесу.');
    assertManualStockAction(command.action);const located=!!command.location||command.action.type==='location_enable'||command.action.type==='location_transfer';if(located?(expectedGeneration!==current.generation):Object.hasOwn(original,'expectedGeneration'))throw new RestoreGenerationError();
    const item=catalogMap(current.value.directoryRecords).get(command.catalogId);
    if(!item)throw new Error('Товар склада не найден в каталоге.');
    const archive=withStock(current.value);
    const previous=archive.stockLedgers.find(ledger=>ledger.scope.catalogId===command.catalogId);
    const next=applyStockCommand(previous??createStockLedger(item),command,placesFor(current.value.state));
    // Exact replay is a no-op, including no rewrite of the recovery slot.
    if(previous===next){finish(next);return;}
    if((command.action.type==='expiry_enable'?command.action.day:command.lot?.day)!==undefined&&(command.action.type==='expiry_enable'?command.action.day:command.lot?.day)!==current.day)throw Error('Дата складского снимка изменилась.');
    // New manual events may not create import receipts. Previously
    // recorded exact manual/stock receipts remain replayable read-only.
    if(isStockOpeningOperationId(command.opId))throw new Error('Идентификатор зарезервирован для импорта начальных остатков.');
    const stockLedgers=[...archive.stockLedgers.filter(ledger=>ledger!==previous),next];
    fullWithStock({...archive,stockLedgers});
    tx.objectStore(STOCK_STORE).put(next);finish(next);
   });
  },
  applyLocalStockReturn:async(original:StockReturnCommand)=>{
   const command=structuredClone(original);
   return run<StockLedgerV5>(true,(tx,current,finish)=>{
    if(!exact(command,['businessId','catalogId','unit','opId','expectedRevision','expectedOrderRevision','orderId','lineId','quantityMilli',...(Object.hasOwn(command,'lot')?['lot']:[]),...(Object.hasOwn(command,'location')?['location']:[]),...(Object.hasOwn(command,'directoryRevision')?['directoryRevision']:[]),...(Object.hasOwn(command,'expectedGeneration')?['expectedGeneration']:[])])||Object.hasOwn(command,'location')!==Object.hasOwn(command,'directoryRevision')||Object.hasOwn(command,'location')!==Object.hasOwn(command,'expectedGeneration'))throw new Error('Некорректная операция физического возврата.');
    if(command.businessId!==current.value.state.workspace?.id||command.location&&command.expectedGeneration!==current.generation)throw new Error('Операция склада относится к другому бизнесу или версии восстановления.');
    const archive=withStock(current.value),record=archive.orders.find(row=>obj(row)&&row.orderId===command.orderId) as RecordEnvelope|undefined;
    const binding=record?.events.find(event=>event.action.type==='confirm')?.stock?.scope?.find(line=>line.lineId===command.lineId);
    if(!record||!binding||binding.mode!=='tracked'||binding.source.businessId!==command.businessId||binding.source.catalogId!==command.catalogId||binding.source.unit!==command.unit)
     throw new Error('Физический возврат доступен только для выданной позиции заказа, связанной со складом.');
    const previous=archive.stockLedgers.find(ledger=>ledger.scope.catalogId===command.catalogId);if(!previous)throw fail();
    // Current full history has already proven all order movements. The pure
    // reducer checks the original operation fingerprint and cumulative bound.
    const base={businessId:command.businessId,catalogId:command.catalogId,unit:command.unit,opId:command.opId,expectedRevision:command.expectedRevision,action:{type:'return' as const,orderId:command.orderId,lineId:command.lineId,quantityMilli:command.quantityMilli,orderRevision:command.expectedOrderRevision},...(command.lot?{lot:command.lot}:{}),...(command.location?{location:command.location,directoryRevision:command.directoryRevision}:{})},prior=previous.events.find(e=>e.opId===command.opId),cost=prior?('cost'in prior?prior.cost:undefined):stockLedgerCostMethod(previous)?stockCostEvidence(previous,base,undefined,placesFor(current.value.state)):undefined,executionDay=prior?('executionDay'in prior?prior.executionDay:undefined):command.lot?undefined:current.day,next=applyStockCommand(previous,{...base,...(cost?{cost}:{}),...(executionDay?{executionDay}:{})},placesFor(current.value.state));
    if(next===previous){finish(next);return;}
    if(command.lot&&command.lot.day!==current.day)throw Error('Дата складского снимка изменилась.');
    if(command.expectedOrderRevision!==record.events.length)throw new Error('Версия заказа изменилась. Проверьте текущие данные.');
    const stockLedgers=archive.stockLedgers.map(ledger=>ledger===previous?next:ledger);
    // Physical return is an authoritative stock event, never an order or
    // payment event. Validate its exact pinned evidence before any write.
    fullWithStock({...archive,stockLedgers});tx.objectStore(STOCK_STORE).put(next);finish(next);
   });
  },
  saveLocalOrderDocument:async(original:OrderDocument,note:string,operationId:string)=>{
   const expected=structuredClone(original),id=savedDocumentId(operationId),sellerNote=normalizeSavedNote(note);
   return run<SavedOrderRecord>(true,(tx,current,finish)=>{
    const old=current.value,workspace=old.state.workspace;if(!workspace||expected.businessId!==workspace.id)throw new Error('Документ относится к другому бизнесу.');
    const rows=old.savedDocuments??[],existing=rows.find(row=>row.id===id);
    if(existing){if(isSavedPlanningRecord(existing)||!savedDocumentMatches(existing,workspace,expected,sellerNote))throw new Error('Идентификатор сохранения уже занят другим документом или примечанием.');finish(existing);return;}
    const record=stockOrderRecord(old,expected.orderId);if(!record)throw new Error('Заказ больше не доступен.');
    const order=record.events.reduce((prior,event)=>applyOrderCommand(prior,event),createOrder(record.initial));
    const actual=buildOrderDocument(order,{businessId:workspace.id,businessName:workspace.name,demo:false,template:workspace.documentTemplates?documentTemplate(workspace):undefined},expected.kind,expected.act);
    assertCurrentDocument(expected,actual);
    if(rows.length>=MAX_ROWS)throw tooLarge();
    const row=createSavedOrderRecord(actual,id,nextSavedDocumentVersion(rows,actual.kind,actual.orderId),sellerNote);
    compatibleSnapshot({...withStock(old),savedDocuments:sortedSavedDocuments([...rows,row])});
    tx.objectStore(SAVED_DOCUMENT_STORE).add(row);finish(row);
   });
  },
  saveLocalPlanningDocument:async(original:PlanningDocument,note:string,operationId:string)=>{
   const expected=structuredClone(original),id=savedDocumentId(operationId),sellerNote=normalizeSavedNote(note),identity=planningIdentity(expected);
   return run<SavedPlanningRecord>(true,(tx,current,finish)=>{
    const old=current.value,workspace=old.state.workspace;if(!workspace||identity.businessId!==workspace.id)throw new Error('Документ относится к другому бизнесу.');
    const rows=old.savedDocuments??[],existing=rows.find(row=>row.id===id);
    if(existing){
     if(!isSavedPlanningRecord(existing)||existing.note!==sellerNote||!equalSavedValue(expected,planningOriginal(existing,workspace,existing.kind==='estimate'?historicalEstimate(old,existing.sourceId,existing.sourceRevision):undefined,MAX_ROWS)))throw new Error('Идентификатор сохранения уже занят другим документом или примечанием.');
     finish(existing);return;
    }
    const actual=currentPlanning(old,expected,current.day);if(!equalSavedValue(expected,actual))throw new Error('Данные или оформление изменились. Откройте актуальный документ перед сохранением.');
    if(rows.length>=MAX_ROWS)throw tooLarge();const row=createPlanningRecord(actual,id,nextSavedDocumentVersion(rows,actual.kind,identity.sourceId),sellerNote,actual.kind==='estimate'?historicalEstimate(old,identity.sourceId,identity.sourceRevision)?.opId:undefined);
    compatibleSnapshot({...withStock(old),savedDocuments:sortedSavedDocuments([...rows,row])});tx.objectStore(SAVED_DOCUMENT_STORE).add(row);finish(row);
   });
  },
  listLocalSavedDocuments:()=>run<readonly SavedDocumentSummary[]>(false,(_tx,current,finish)=>{
   if(!current.value.state.workspace)throw new Error('Сначала создайте бизнес.');finish((current.value.savedDocuments??[]).map(savedDocumentSummary).sort((a,b)=>a.sourceId.localeCompare(b.sourceId)||a.kind.localeCompare(b.kind)||b.version-a.version));
  }),
  readLocalSavedDocument:(id:string)=>run<SavedDocumentView|null>(false,(_tx,current,finish)=>{
   const workspace=current.value.state.workspace;if(!workspace)throw new Error('Сначала создайте бизнес.');
   const key=savedDocumentId(id),row=current.value.savedDocuments?.find(row=>row.id===key);finish(row?(isSavedPlanningRecord(row)?openPlanningRecord(row,workspace,row.kind==='estimate'?historicalEstimate(current.value,row.sourceId,row.sourceRevision):undefined,MAX_ROWS):openSavedDocument(row,workspace)):null);
  }),
  readLocalBonusRules:()=>run<{businessId:string;generation:number;ruleRevision:number;rules:readonly BonusRule[]}>(false,(_tx,current,finish)=>{const w=current.value.state.workspace;if(!w)throw fail();finish({businessId:w.id,generation:current.generation,ruleRevision:w.bonusRules?.length??0,rules:latestBonusRules(w.bonusRules??[])});}),
  saveLocalBonusRule:(original:SaveBonusRule)=>{const command=normalizeSaveBonusRule(structuredClone(original));return run<BonusRule>(true,(tx,current,finish)=>{const old=current.value,w=old.state.workspace;if(!w||w.id!==command.rule.businessId||current.generation!==command.expectedGeneration)throw new RestoreGenerationError();const plan=planSaveBonusRule(w.bonusRules??[],command);if(!plan.replayed){assertBonusRuleSources([plan.row.rule],old.directoryRecords);saveWorkspace(tx,current,validateSnapshot({...old.state,workspace:{...w,bonusRules:[...(w.bonusRules??[]),plan.row]}}));}finish(plan.row.rule);});},
  readLocalBonusAccount:(clientId:string)=>run<{summary:BonusAccountSummary;generation:number;movements:readonly BonusRecord[]}>(false,(_tx,current,finish)=>{const w=current.value.state.workspace;if(!w||!current.value.directoryRecords.some(r=>obj(r)&&r.kind==='client'&&r.entityId===clientId))throw fail();const all=bonusMovements(current.value);finish({summary:bonusAccountSummary(all.map(r=>r.transition),w.id,clientId),generation:current.generation,movements:all.filter(r=>r.transition.clientId===clientId)});}),
  reviewLocalBonusRule:(original:SaveBonusRule)=>{const command=normalizeSaveBonusRule(structuredClone(original));return run<'committed'|'absent'|'conflict'>(false,(_tx,current,finish)=>{const w=current.value.state.workspace;if(!w||w.id!==command.rule.businessId||current.generation!==command.expectedGeneration){finish('conflict');return;}const history=w.bonusRules??[],exact=history.find(v=>v.opId===command.opId);if(exact){finish(JSON.stringify(exact.rule)===JSON.stringify(command.rule)?'committed':'conflict');return;}const latest=latestBonusRules(history).find(r=>r.id===command.rule.id);finish((latest?.revision??null)===command.expectedRevision?'absent':'conflict');});},
  previewLocalOrderBonus:(orderId:string,original:BonusSelection)=>{const selection=structuredClone(original);return run<{bonus:BonusAcceptance;expectedGeneration:number}>(false,(_tx,current,finish)=>{const record=stockOrderRecord(current.value,orderId),w=current.value.state.workspace;if(!record||!w||selection.asOfDay!==current.day)throw fail();const order=record.events.reduce((previous,event)=>applyOrderCommand(previous,event),createOrder(record.initial));if(order.confirmed||!order.clientId||!current.value.directoryRecords.some(r=>obj(r)&&r.kind==='client'&&r.entityId===order.clientId))throw fail();const history=w.bonusRules??[],rule=latestBonusRules(history).find(r=>r.id===selection.ruleId&&r.revision===selection.revision);if(!rule)throw Error('Бонусное правило изменилось.');const discount=selection.discount===undefined?undefined:normalizeDiscountAcceptance(selection.discount);if(discount){if(discount.quote.asOfDay!==current.day)throw fail();new DiscountRuleAuthority(w.id,w.discountRules??[]).attest(discount,true);}const priced=discount?{...order,discount}:order;const available=bonusAccountSummary(bonusMovements(current.value).map(r=>r.transition),w.id,order.clientId).available;const quote=quoteBonus(priced,rule,current.day,selection.redeem,available);if(discount)assertDiscountBasis(discount.quote,order);finish({bonus:{quote,ruleRevision:history.length},expectedGeneration:current.generation});});},
  applyLocalBonusCorrection:(original:BonusCommand)=>{const command=normalizeBonusCommand(structuredClone(original));return run<BonusRecord>(true,(tx,current,finish)=>{if(command.kind!=='correction'||!command.correction||command.expectedGeneration!==current.generation)throw fail();const rows=bonusMovements(current.value),existing=rows.find(r=>r.transition.businessId===command.businessId&&r.transition.opId===command.opId);if(existing){const r=existing.transition;if(r.kind!==command.kind||r.orderId!==command.orderId||r.clientId!==command.clientId||r.orderRevision!==command.orderRevision||r.generation!==command.expectedGeneration||!equal(r.correction,command.correction))throw fail();finish(existing);return;}const record=stockOrderRecord(current.value,command.orderId);if(!record)throw fail();const order=record.events.reduce((previous,event)=>applyOrderCommand(previous,event),createOrder(record.initial));if(!order.bonus||order.businessId!==command.businessId||order.clientId!==command.clientId||order.revision!==command.orderRevision)throw fail();const row=planOrderBonus(rows,order,command.opId,'correction',current.generation,command.correction);if(!row)throw fail();fullWithStock({...withStock(current.value),bonusMovements:[...rows,row]});tx.objectStore(BONUS_STORE).add(row);finish(row);});},
  readLocalDiscountRules:()=>run<{businessId:string;generation:number;ruleRevision:number;rules:readonly DiscountRule[]}>(false,(_tx,current,finish)=>{const w=current.value.state.workspace;if(!w)throw fail();finish({businessId:w.id,generation:current.generation,ruleRevision:w.discountRules?.length??0,rules:latestDiscountRules(w.discountRules??[])});}),
  saveLocalDiscountRule:(original:SaveDiscountRule)=>{const command=normalizeSaveDiscountRule(structuredClone(original));return run<DiscountRule>(true,(tx,current,finish)=>{const old=current.value,w=old.state.workspace;if(!w||w.id!==command.rule.businessId||current.generation!==command.expectedGeneration)throw new RestoreGenerationError();const plan=planSaveDiscountRule(w.discountRules??[],command);if(!plan.replayed){const rule=plan.row.rule;assertDiscountRuleSources([rule],old.directoryRecords);const state=validateSnapshot({...old.state,workspace:{...w,discountRules:[...(w.discountRules??[]),plan.row]}});saveWorkspace(tx,current,state);}finish(plan.row.rule);});},
  previewLocalQuickSaleDiscount:(original:OrderInput,originalSelection:DiscountSelection)=>{const input=structuredClone(original),selection=structuredClone(originalSelection);return run<QuickDiscountApproval>(false,(_tx,current,finish)=>{const w=current.value.state.workspace;if(!w||input.businessId!==w.id||selection.asOfDay!==current.day)throw fail();const initial=createOrder(input);if(initial.clientId!==null||initial.workStage)throw fail();const history=w.discountRules??[],quote=quoteSelectedDiscounts(discountBasisForOrder(initial),history,selection);finish({discount:{quote,ruleRevision:history.length},expectedGeneration:current.generation});});},
  previewLocalOrderDiscount:(orderId:string,original:DiscountSelection)=>{const selection=structuredClone(original);return run<{discount:DiscountAcceptance;expectedGeneration:number}>(false,(_tx,current,finish)=>{const record=stockOrderRecord(current.value,orderId),w=current.value.state.workspace;if(!record||!w||selection.asOfDay!==current.day)throw fail();const order=record.events.reduce((previous,event)=>applyOrderCommand(previous,event),createOrder(record.initial));if(order.confirmed)throw Error('Подтверждённый заказ сохраняет скидку.');const history=w.discountRules??[],quote=quoteSelectedDiscounts(discountBasisForOrder(order),history,selection);finish({discount:{quote,ruleRevision:history.length},expectedGeneration:current.generation});});},
  readLocalLocations:()=>run<{businessId:string;generation:number;revision:number;directoryRevision:number;locations:readonly StockLocation[]}>(false,(_tx,current,finish)=>{const w=current.value.state.workspace;if(!w)throw fail();finish({businessId:w.id,generation:current.generation,revision:current.value.revision,directoryRevision:w.stockLocations?.length??0,locations:latestLocations(w.stockLocations)});}),
  saveLocalLocation:(original:SaveStockLocation)=>{const command=normalizeSaveStockLocation(structuredClone(original));return run<StockLocation>(true,(tx,current,finish)=>{const old=current.value,w=old.state.workspace;if(!w||command.businessId!==w.id||command.expectedGeneration!==current.generation)throw Error('Места хранения или бизнес изменились.');const versions=w.stockLocations??[],places=placesFor(old.state);const occupied=command.archived&&withStock(old).stockLedgers.some(l=>locationEnabled(l)&&stockSummary(l,stockLedgerExpiryDay(l),places).locations?.rows.some(r=>r.placeId===command.id&&r.quantityMilli>0));const plan=planSaveStockLocation(versions,command,occupied?1:0);if(!plan.replayed){const state=validateSnapshot({...old.state,workspace:{...w,stockLocations:[...versions,plan.row]}});saveWorkspace(tx,current,state);}finish(plan.row.record);});},
  readLocalAlerts:()=>run<AlertObservation>(false,(_tx,current,finish)=>finish(alertsFor(current.value,current.generation,current.day))),
  setLocalAlertPreference:(original:AlertPreferenceCommand)=>{const command=structuredClone(original);return run<StateRecord>(true,(tx,current,finish)=>{const old=current.value,w=old.state.workspace;if(!w||!exact(command,['businessId','expectedRevision','expectedGeneration','asOfDay','action'])||command.businessId!==w.id||command.expectedRevision!==old.revision||command.expectedGeneration!==current.generation||command.asOfDay!==current.day)throw Error('Уведомления изменились. Обновите список.');const action=command.action,previous=w.alertPreferences??emptyAlertPreferences();let next:AlertPreferences;if(action.type==='read'&&exact(action,['type','key','evidence'])){const observation=alertsFor(old,current.generation,current.day);next=markAlertRead(previous,action,observation.alerts);}else if(action.type==='mute'&&exact(action,['type','kind','muted']))next=setAlertMuted(previous,action.kind,action.muted);else throw Error('Некорректная настройка уведомлений.');if(equal(previous,next)){finish({revision:old.revision,state:old.state});return;}const {alertPreferences:_,...workspace}=w;const state=validateSnapshot({...old.state,workspace:{...workspace,...(next.read.length||next.muted.length?{alertPreferences:next}:{})}});finish(saveWorkspace(tx,current,state));});},
  async setLocalStockMinimum(original:StockMinimumCommand){
   const command=validateStockMinimumCommand(structuredClone(original));
   return run<StateRecord>(true,(tx,current,finish)=>{
    const old=current.value,workspace=old.state.workspace;
    if(workspace?.id!==command.businessId||old.revision!==command.expectedWorkspaceRevision||current.generation!==command.expectedGeneration)throw Error('Настройки или бизнес изменились. Откройте карточку заново.');
    const item=catalogMap(old.directoryRecords).get(command.catalogId),ledger=withStock(old).stockLedgers.find(l=>l.scope.catalogId===command.catalogId);
    if(!item||item.kind!=='product'||item.unit!==command.unit||item.revision!==command.expectedCatalogRevision||!ledger||!ledger.events.length||ledger.scope.unit!==command.unit||ledger.events.length!==command.expectedLedgerRevision)throw Error('Склад или карточка изменились. Откройте карточку заново.');
    const next=setStockMinimum(old.state,command);
    finish(next===old.state?{revision:old.revision,state:old.state}:saveWorkspace(tx,current,next));
   });
  },
  async setLocalCatalogPin(original:CatalogPinCommand){
   const command=structuredClone(original);
   return run<StateRecord>(true,(tx,current,finish)=>{
    const old=current.value,next=setCatalogPin(old.state,command);
    if(old.revision!==command.expectedRevision)throw new Error('Настройки бизнеса изменились. Обновите закрепления.');
    if(command.pinned){const item=catalogMap(old.directoryRecords).get(command.catalogId);if(!item?.active||item.businessId!==command.businessId||item.kind!=='product'&&item.kind!=='service')throw new Error('Закрепить можно только активный товар или услугу текущего бизнеса.');}
    if(next===old.state){finish({revision:old.revision,state:old.state});return;}
    finish(saveWorkspace(tx,current,next));
   });
  },
  saveLocalDocumentTemplate:(expected:DocumentTemplate,draft:DocumentTemplateDraft,revision:number,proof:readonly DocumentLogo[])=>run<StateRecord>(true,(tx,current,finish)=>{
   const old=current.value,workspace=old.state.workspace;if(!workspace)throw new Error('Сначала создайте бизнес.');
   if(old.revision!==revision)throw new Error('Данные изменились во время проверки оформления. Откройте его заново.');
   const profile=appendDocumentTemplate(workspace,expected,draft);assertVerifiedDocumentLogos(workspace.documentTemplates,profile,proof);
   if(profile===workspace.documentTemplates){finish({revision:old.revision,state:old.state});return;}
   if(!profile)throw fail();
   // Check the whole projected backup, not just the new template. No
   // historical data is discarded in order to fit.
   finish(saveWorkspace(tx,current,validateSnapshot({...old.state,workspace:{...workspace,documentTemplates:profile}})));
  }),
  restoreSettingsWithDocumentTemplate:(state:WorkspaceState,revision:number,proof:readonly DocumentLogo[])=>run<StateRecord>(true,(tx,current,finish)=>{
   sameBusiness(current.value.state,state);assertDocumentTemplateHistory(current.value.state.workspace?.documentTemplates,state.workspace?.documentTemplates,true);
   assertVerifiedDocumentLogos(current.value.state.workspace?.documentTemplates,state.workspace?.documentTemplates,proof);
   if(current.value.revision!==revision)throw new Error('Данные изменились после предпросмотра. Перепроверьте копию.');
   finish(saveWorkspace(tx,current,preserveBonusRules(current.value.state,preserveDiscountRules(current.value.state,preserveStockLocations(current.value.state,preserveAlertPreferences(current.value.state,preserveStockMinimums(current.value.state,state)))))));
  }),
  previewFullBackup:(value:FullBackup,proof:readonly DocumentLogo[])=>run<BackupPreview>(false,(_tx,current,finish)=>{
   sameBusiness(current.value.state,value.state);checkLegacyLoss(current.value,value);
   assertVerifiedDocumentLogos(current.value.state.workspace?.documentTemplates,value.state.workspace?.documentTemplates,proof);finish({value,revision:current.value.revision,counts:counts(value),currentCounts:counts(current.value),currentToken:JSON.stringify([current.generation,current.value]),sourceToken:JSON.stringify(value)});
  }),
  restoreFullBackup:async(value:FullBackup,preview:BackupPreview,proof:readonly DocumentLogo[]):Promise<StateRecord>=>{
   const committed=await run<{record:StateRecord;generation:number}>(true,(tx,current,finish)=>{
   sameBusiness(current.value.state,value.state);checkLegacyLoss(current.value,value);
   assertVerifiedDocumentLogos(current.value.state.workspace?.documentTemplates,value.state.workspace?.documentTemplates,proof);
   if(preview.sourceToken!==JSON.stringify(value)||preview.currentToken!==JSON.stringify([current.generation,current.value]))throw new Error('Данные изменились после предпросмотра. Перепроверьте копию.');
   if(current.reserve!==undefined)full(current.reserve); // Never silently overwrite unreadable recovery data.
   const nextRevision=Math.max(current.value.revision,value.revision)+1;
   const nextGeneration=current.generation+1;
   if(!Number.isSafeInteger(nextRevision)||!Number.isSafeInteger(nextGeneration))throw new Error('Достигнут предел версий.');
   const next={revision:nextRevision,state:retainCatalogPins(current.value.state,value.state)};
   const nextJournal={revision:nextRevision,businessId:value.state.workspace?.id??null};
   // The restored state itself must remain exportable at the same bounds.
   if(value.journal.length+4+(value.draft===null?0:1)>MAX_ROWS)throw tooLarge();
   const incoming=withStock(value);
   // A restored V2 must still fit V2, including the new journal entry.
   // The next snapshot may use V3, or the validated stockless V2 envelope.
   assertSize({...value,state:next.state,revision:nextRevision,journal:[...value.journal,nextJournal]});
   STORES.forEach(name=>tx.objectStore(name).clear());
   const state=tx.objectStore(WORKSPACE);
   state.put(current.value,RESERVE);state.put(next,CURRENT);state.put(nextGeneration,RESTORE_GENERATION_KEY);
   if(value.draft!==null)state.put(value.draft,DRAFT);
   for(const row of value.journal)state.put(row,journalKey(row.revision));
   state.put(nextJournal,journalKey(nextRevision));
   [value.orders,value.orderOperations,value.directoryRecords,value.directoryOperations,incoming.stockLedgers,costingVersions(value),value.savedDocuments??[],value.cashMovements??[],value.purchasePlans??[],bonusMovements(value)].forEach((list,index)=>list.forEach(row=>tx.objectStore(DATA_STORES[index]).put(row)));
   finish({record:next,generation:nextGeneration});
   });
   restored(committed.generation);return committed.record;
  },
  readRestoreReserve:()=>new Promise<FullBackup|null>((resolve,reject)=>{
   if(isClosed()){reject(new Error('Локальная база закрыта или обновлена.'));return;}
   const expectedGeneration=generation();
   const tx=db.transaction(WORKSPACE,'readonly'),state=tx.objectStore(WORKSPACE),get=state.get(RESTORE_GENERATION_KEY);
   let result:FullBackup|null=null,failure:unknown;
   function failRead(error:unknown){failure=error;try{tx.abort();}catch{}}
   get.onsuccess=()=>{try{currentGeneration(readRestoreGeneration(get.result),expectedGeneration);const previous=state.get(RESERVE);previous.onsuccess=()=>{try{result=previous.result===undefined?null:full(previous.result);}catch(error){failRead(error);}};}catch(error){failRead(error);}};
   tx.oncomplete=()=>resolve(result);tx.onabort=()=>reject(failure??tx.error??new Error('Чтение копии прервано.'));
  }),
 };
}
