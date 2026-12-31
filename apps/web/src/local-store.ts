import type {BonusRule,SaveBonusRule,BonusAcceptance,BonusCommand,BonusAccountSummary} from '../../../packages/domain/src/loyalty-bonus.ts';
import {createBonusStore,type BonusRecord} from './bonus-store.ts';
import type {DiscountRule,DiscountSelection,DiscountAcceptance,SaveDiscountRule} from '../../../packages/domain/src/loyalty-discount.ts';
import type {SaveStockLocation,StockLocation} from '../../../packages/domain/src/stock-locations.ts';
import {createPurchasePlanStore,type PurchasePlanSnapshot,type PurchaseDraftObservation,type SavePurchaseDraft} from './purchase-plan-store.ts';
import {preserveStockMinimums,withoutStockMinimums,type StockMinimumCommand} from '../../../packages/domain/src/stock-minimum.ts';
import type {FinanceCashObservation} from './finance-document.ts';
import type {CashPeriod} from './finance-cash.ts';
import type {PaymentMetadata} from '../../../packages/domain/src/payment-reference.ts';
import {createCashStore} from './cash-store.ts';
import type {CashCommand,CashJournal,CashMovement} from '../../../packages/domain/src/cash.ts';
import type {StockOpeningPlan,StockOpeningResult} from './stock-opening-import.ts';
import type {PlanningDocument,SavedPlanningRecord} from './saved-report-document.ts';
import {createSavedDocumentStore,type SavedOrderRecord,type SavedDocumentSummary,type SavedDocumentView} from './saved-document.ts';
import type {OrderDocument} from './order-document.ts';
import {assertVerifiedDocumentLogos,verifyNewDocumentLogos} from './document-logo-verification.ts';
import {appendDocumentTemplate,assertDocumentTemplateHistory,documentTemplate,type DocumentTemplate,type DocumentTemplateDraft} from '../../../packages/domain/src/document-template.ts';
import { retainCatalogPins,preserveAlertPreferences,withoutAlertPreferences,preserveStockLocations,withoutStockLocations,preserveDiscountRules,withoutDiscountRules,preserveBonusRules,withoutBonusRules,type CatalogPinCommand,orderWorkflow,createWorkspace, initialState, PROFILES, validateSnapshot, type ProfileId, type WorkspaceState } from '../../../packages/domain/src/workspace.ts';

import { createOrderStores,makeOrderStore,type LocalOrderStore } from './order-store.ts';
import { createDirectoryStores,makeDirectoryStore,type LocalDirectoryStore } from './directory-store.ts';
import {createStockStore,type LocalStockStore} from './stock-store.ts';
import {createCostingStore,type LocalCostingStore} from './costing-store.ts';
import {makeFullBackupStore,localStockCivilDay,validateBackup,hasStockOrderMetadata,readRestoreGeneration,RESTORE_GENERATION_KEY,RestoreGenerationError,type TransactionGuard,type TransactionRead,type LocalBackup,type FullBackup,type FullBackupV2,type FullBackupV3,type FullBackupV4,type FullBackupV5,type FullBackupV6,type FullBackupV7,type FullBackupV8,type FullBackupV9,type FullBackupV10,type FullBackupV11,type BonusSelection,type AlertObservation,type AlertPreferenceCommand,type SettingsBackup,type BackupPreview} from './local-backup.ts';
export {validateBackup,RestoreGenerationError,QuickSaleRejectedError,type LocalBackup,type FullBackup,type FullBackupV2,type FullBackupV3,type FullBackupV4,type FullBackupV5,type FullBackupV6,type FullBackupV7,type FullBackupV8,type FullBackupV9,type FullBackupV10,type FullBackupV11,type BonusSelection,type AlertObservation,type AlertPreferenceCommand,type SettingsBackup,type BackupPreview} from './local-backup.ts';

export type StateRecord = { readonly revision: number; readonly state: WorkspaceState };
export type SetupDraft = { readonly name: string; readonly profile: ProfileId };
export type JournalEntry = { readonly revision: number; readonly businessId: string | null };
export class DraftConflictError extends Error {
  readonly current: SetupDraft;
  constructor(current:SetupDraft){
    super('Черновик изменился в другом окне. Проверьте обновлённые поля.');
    this.name='DraftConflictError';this.current=current;
  }
}
export class LocalConflictError extends Error {
  readonly current: StateRecord;
  readonly proposed: WorkspaceState;
  constructor(current: StateRecord, proposed: WorkspaceState) {
    super('Данные изменились в другом окне. Проверьте обе версии.');
    this.name = 'LocalConflictError';
    this.current = current;
    this.proposed = proposed;
  }
}
const STORE = 'workspace_state';
const KEY = 'current';
const DRAFT_KEY = 'setup_draft';
const journalKey = (revision: number) => 'journal:' + String(revision).padStart(16,'0');
// Priority and notification metadata retire old writers. No rows or stores are rewritten.
const DB_VERSION = 26;
const initialRecord = (): StateRecord => ({ revision: 0, state: initialState() });
function validateRecord(value: unknown): StateRecord {
  if (typeof value !== 'object' || value === null || !('revision' in value) || !('state' in value) ||
      typeof value.revision !== 'number' || !Number.isSafeInteger(value.revision) || value.revision < 1) {
    throw new Error('Локальные данные повреждены. Не перезаписывайте их.');
  }
  return { revision: value.revision, state: validateSnapshot(value.state) };
}
function migrateLegacyRecord(value: unknown): StateRecord {
  // Before the dashboard settings schema, the five workspace fields had no card list.
  // Never synthesize a replacement for malformed or unrecognized data.
  if (typeof value !== 'object' || value === null || !('state' in value)) return validateRecord(value);
  const old = value.state;
  if (typeof old !== 'object' || old === null || !('workspace' in old)) return validateRecord(value);
  const w = old.workspace;
  if (typeof w !== 'object' || w === null || 'cards' in w) return validateRecord(value);
  const keys = ['id','name','profile','modules','page'];
  if (Object.keys(w).length !== keys.length || !keys.every(key=>Object.hasOwn(w,key))) return validateRecord(value);
  const legacy = w as Record<string,unknown>;
  const defaults = createWorkspace(initialState(),legacy.id as string,legacy.name as string,legacy.profile as ProfileId).workspace!;
  return validateRecord({...value,state:{...old,workspace:{...w,cards:defaults.cards}}});
}
function validateDraft(value: unknown): SetupDraft {
  if (typeof value !== 'object' || value === null || !('name' in value) || !('profile' in value) || typeof value.name !== 'string' || value.name.length > 100 || typeof value.profile !== 'string' || !Object.hasOwn(PROFILES,value.profile)) throw new Error('Некорректный черновик.');
  return { name:value.name,profile:value.profile as ProfileId };
}
export interface LocalStore extends LocalOrderStore,LocalDirectoryStore,LocalStockStore,LocalCostingStore {
  completeLocalQuickSale(input:import('../../../packages/domain/src/orders.ts').OrderInput,opId:string,received:number,payment?:PaymentMetadata,locations?:readonly import('./local-backup.ts').QuickLocationSource[],approval?:import('./local-backup.ts').QuickDiscountApproval):Promise<import('../../../packages/domain/src/orders.ts').Order>;
  reviewLocalOrderLocations(command:import('./order-stock.ts').LocationOrderCommand):Promise<'committed'|'absent'|'conflict'>;
  previewLocalOrderLocations(command:import('../../../packages/domain/src/orders.ts').OrderCommand):Promise<import('./order-stock.ts').OrderLocationSource[]>;
  previewLocalQuickSaleLocations(input:import('../../../packages/domain/src/orders.ts').OrderInput,opId:string,received:number,payment?:PaymentMetadata,approval?:import('./local-backup.ts').QuickDiscountApproval):Promise<import('./local-backup.ts').QuickLocationSource[]>;
  saveSetupDraft(draft: Partial<SetupDraft>): Promise<void>;
  readSetupDraft(): Promise<SetupDraft | null>;
  readJournal(): Promise<JournalEntry[]>;
  createFromDraft(id:string,expected:SetupDraft):Promise<StateRecord>;
  readState(): Promise<StateRecord>;
  readLocalAlerts():Promise<AlertObservation>;
  readLocalBonusRules():Promise<{businessId:string;generation:number;ruleRevision:number;rules:readonly BonusRule[]}>;
  saveLocalBonusRule(command:SaveBonusRule):Promise<BonusRule>;
  reviewLocalBonusRule(command:SaveBonusRule):Promise<'committed'|'absent'|'conflict'>;
  readLocalBonusAccount(clientId:string):Promise<{summary:BonusAccountSummary;generation:number;movements:readonly BonusRecord[]}>;
  previewLocalOrderBonus(orderId:string,selection:BonusSelection):Promise<{bonus:BonusAcceptance;expectedGeneration:number}>;
  applyLocalBonusCorrection(command:BonusCommand):Promise<BonusRecord>;
  readLocalDiscountRules():Promise<{businessId:string;generation:number;ruleRevision:number;rules:readonly DiscountRule[]}>;
  saveLocalDiscountRule(command:SaveDiscountRule):Promise<DiscountRule>;
  previewLocalQuickSaleDiscount(input:import('../../../packages/domain/src/orders.ts').OrderInput,selection:DiscountSelection):Promise<import('./local-backup.ts').QuickDiscountApproval>;
  previewLocalOrderDiscount(orderId:string,selection:DiscountSelection):Promise<{discount:DiscountAcceptance;expectedGeneration:number}>;
  readLocalLocations():Promise<{businessId:string;generation:number;revision:number;directoryRevision:number;locations:readonly StockLocation[]}>;
  saveLocalLocation(command:SaveStockLocation):Promise<StockLocation>;
  setLocalAlertPreference(command:AlertPreferenceCommand):Promise<StateRecord>;
  setLocalCatalogPin(command:CatalogPinCommand):Promise<StateRecord>;
  setLocalStockMinimum(command:StockMinimumCommand):Promise<StateRecord>;
  readLocalPurchaseDraft():Promise<PurchaseDraftObservation>;
  saveLocalPurchaseDraft(command:SavePurchaseDraft):Promise<PurchasePlanSnapshot>;
  reviewLocalPurchaseDraft(command:SavePurchaseDraft):Promise<'committed'|'absent'|'conflict'>;
  confirmLocalPurchaseOrder(command:import('./purchase-plan-store.ts').ConfirmPurchaseOrder):Promise<import('./purchase-plan-store.ts').OrderedPurchaseSnapshot>;
  reviewLocalPurchaseOrder(command:import('./purchase-plan-store.ts').ConfirmPurchaseOrder):Promise<'committed'|'absent'|'conflict'>;
  applyLocalPurchaseMovement(command:import('./purchase-plan-store.ts').PurchaseMovementCommand):Promise<import('./purchase-plan-store.ts').OrderedPurchaseSnapshot>;
  reviewLocalPurchaseMovement(command:import('./purchase-plan-store.ts').PurchaseMovementCommand):Promise<'committed'|'absent'|'conflict'>;
  saveLocalDocumentTemplate(expected:DocumentTemplate,draft:DocumentTemplateDraft):Promise<StateRecord>;
  saveLocalOrderDocument(document:OrderDocument,note:string,operationId:string):Promise<SavedOrderRecord>;
  saveLocalPlanningDocument(document:PlanningDocument,note:string,operationId:string):Promise<SavedPlanningRecord>;
  applyLocalStockOpeningImport(plan:StockOpeningPlan):Promise<StockOpeningResult>;
  readLocalCashJournal():Promise<CashJournal>;
  readLocalFinanceCashObservation(period:CashPeriod):Promise<FinanceCashObservation>;
  applyLocalCashMovement(command:CashCommand):Promise<CashMovement>;
  reviewLocalCashMovement(command:CashCommand):Promise<'committed'|'absent'|'conflict'>;
  reviewLocalStockOpeningImport(plan:StockOpeningPlan):Promise<'committed'|'absent'|'conflict'>;
  listLocalSavedDocuments():Promise<readonly SavedDocumentSummary[]>;
  readLocalSavedDocument(id:string):Promise<SavedDocumentView|null>;
  updateState(change: (state: WorkspaceState) => WorkspaceState): Promise<StateRecord>;
  replaceState(expectedRevision: number, proposed: WorkspaceState): Promise<StateRecord>;
  exportBackup(): Promise<SettingsBackup>;
  exportBackup(version:2): Promise<FullBackupV2>;
  exportBackup(version:3): Promise<FullBackupV3>;
  exportBackup(version:4): Promise<FullBackupV4>;
  exportBackup(version:5): Promise<FullBackupV5>;
  exportBackup(version:6): Promise<FullBackupV6>;
  exportBackup(version:7): Promise<FullBackupV7>;
  exportBackup(version:8): Promise<FullBackupV8>;
  exportBackup(version:9): Promise<FullBackupV9>;
  exportBackup(version:10): Promise<FullBackupV10>;
  exportBackup(version:11): Promise<FullBackupV11>;
  exportBackup(version:'full'): Promise<FullBackup>;
  previewBackup(input:unknown):Promise<BackupPreview>;
  restoreBackup(input: unknown, expectedRevision: number|BackupPreview): Promise<StateRecord>;
  readRestoreReserve():Promise<FullBackup|null>;
  close(): void;
}
export function openLocalStore(factory: IDBFactory = indexedDB, name = 'business-helper-local',today:()=>string=localStockCivilDay): Promise<LocalStore> {
  return new Promise((resolve, reject) => {
    const request = factory.open(name, DB_VERSION);
    let refused = false;
    let migrationError: unknown;
    request.onupgradeneeded = event => {
      createOrderStores(request.result);
      createDirectoryStores(request.result);
      createStockStore(request.result);
      createCostingStore(request.result);
      createSavedDocumentStore(request.result);
      createCashStore(request.result);
      createPurchasePlanStore(request.result);
      createBonusStore(request.result);
      if (!request.result.objectStoreNames.contains(STORE)) {
        request.result.createObjectStore(STORE);
      } else if (event.oldVersion === 1) {
        const tx = request.transaction!;
        const store = tx.objectStore(STORE);
        const get = store.get(KEY);
        get.onsuccess = () => {
          if (get.result === undefined) return;
          try { store.put(migrateLegacyRecord(get.result),KEY); }
          catch (error) {
            migrationError = new Error('Миграция не завершена. Предыдущая база сохранена.',{cause:error});
            tx.abort();
          }
        };
      }
    };
    request.onblocked = () => {
      refused = true;
      reject(new Error('Обновление базы заблокировано другим окном. Закройте его и повторите.'));
    };
    request.onerror = () => reject(migrationError ?? (request.error?.name === 'VersionError'
      ? new Error('База создана более новой версией приложения. Обновите приложение.')
      : request.error ?? new Error('Не удалось открыть локальную базу.')));
    request.onsuccess = () => {
      if (refused) { request.result.close(); return; }
      const db=request.result,tx=db.transaction(STORE,'readonly'),get=tx.objectStore(STORE).get(RESTORE_GENERATION_KEY);
      let generation=0,failure:unknown,invalidated=false;
      db.onversionchange=()=>{invalidated=true;db.close();};
      get.onsuccess=()=>{try{generation=readRestoreGeneration(get.result);}catch(error){failure=error;try{tx.abort();}catch{}}};
      tx.oncomplete=()=>{if(invalidated){db.close();reject(new Error('Локальная база обновлена. Откройте приложение снова.'));}else resolve(makeStore(db,generation,today));};
      tx.onabort=()=>{db.close();reject(failure??tx.error??new Error('Не удалось подтвердить локальную базу.'));};
    };
  });
}
function makeStore(db: IDBDatabase,initialGeneration:number,today:()=>string): LocalStore {
  let closed = false,generation=initialGeneration;
  const guard:TransactionGuard=(tx,read,start)=>{
    const expectedGeneration=generation;
    read(tx.objectStore(STORE).get(RESTORE_GENERATION_KEY),raw=>{
      if(readRestoreGeneration(raw)!==expectedGeneration)throw new RestoreGenerationError();start();
    });
  };
  function close() { closed = true; db.close(); }
  db.onversionchange = close;

  // Critical: report success only after the transaction commits, not when put() succeeds.
  function run(write: boolean, change?: (value: StateRecord) => WorkspaceState, expectedDraft?:SetupDraft,templateRestore=false): Promise<StateRecord> {
    return new Promise((resolve, reject) => {
      if (closed) { reject(new Error('Локальная база закрыта или обновлена. Откройте приложение снова.')); return; }
      const tx = db.transaction(STORE, write ? 'readwrite' : 'readonly');
      const store = tx.objectStore(STORE);
      let result: StateRecord | undefined, failure: unknown;
      tx.oncomplete = () => result ? resolve(result) : reject(new Error('Не удалось прочитать локальные данные.'));
      tx.onabort = () => reject(failure ?? tx.error ?? new Error('Сохранение прервано. Повторите операцию.'));
      function fail(error:unknown) {
        failure = error instanceof DOMException && error.name === 'TransactionInactiveError' ? new Error('Сохранение прервано.',{cause:error}) : error;
        try { tx.abort(); } catch { /* it may already be aborting */ }
      }
      function apply(current:StateRecord) {
        if (!write || !change) { result = current; return; }
        const state = preserveBonusRules(current.state,preserveDiscountRules(current.state,preserveStockLocations(current.state,preserveAlertPreferences(current.state,preserveStockMinimums(current.state,retainCatalogPins(current.state,validateSnapshot(change(current))))))));
        if(current.state.workspace&&state.workspace?.id!==current.state.workspace.id)throw new Error('Нельзя заменить идентификатор действующего бизнеса.');
        assertDocumentTemplateHistory(current.state.workspace?.documentTemplates,state.workspace?.documentTemplates,templateRestore);
        if (current.revision === Number.MAX_SAFE_INTEGER) throw new Error('Достигнут предел версий.');
        result = { revision: current.revision + 1, state };
        // The state, revision journal and removal of a completed setup draft commit together.
        store.put({revision:result.revision,businessId:state.workspace?.id ?? null},journalKey(result.revision));
        if (state.workspace && !current.state.workspace) store.delete(DRAFT_KEY);
        store.put(result, KEY);
      }
      const read:TransactionRead=(request,success)=>{request.onsuccess=()=>{try{success(request.result);}catch(error){fail(error);}};};
      guard(tx,read,()=>read(store.get(KEY),raw=>{
        const current = raw === undefined ? initialRecord() : validateRecord(raw);
        if(!expectedDraft){apply(current);return;}
        if(current.state.workspace)throw new Error('Бизнес уже создан в другом окне.');
        read(store.get(DRAFT_KEY),draft=>{
          const actual=draft===undefined?{name:'',profile:'universal' as const}:validateDraft(draft);
          if(actual.name!==expectedDraft.name||actual.profile!==expectedDraft.profile)throw new DraftConflictError(actual);
          apply(current);
        });
      }));
    });
  }
  function replace(expected: number, proposed: WorkspaceState, restore = false) {
    return run(true, current => {
      const validated = validateSnapshot(proposed);
      if (current.revision !== expected) throw new LocalConflictError(current, validated);
      if (restore && current.state.workspace && current.state.workspace.id !== validated.workspace?.id)
        throw new Error('Резервная копия другого бизнеса. Текущие данные сохранены.');
      return validated;
    },undefined,restore);
  }
  function readDraft(): Promise<SetupDraft|null> {
    return new Promise((resolve,reject) => {
      if (closed) { reject(new Error('Локальная база закрыта или обновлена.')); return; }
      const tx=db.transaction(STORE,'readonly');
      let result:SetupDraft|null=null, failure:unknown;
      const read:TransactionRead=(request,success)=>{request.onsuccess=()=>{try{success(request.result);}catch(error){failure=error;try{tx.abort();}catch{}}};};
      guard(tx,read,()=>read(tx.objectStore(STORE).get(DRAFT_KEY),raw=>{result=raw===undefined?null:validateDraft(raw);}));
      tx.oncomplete=()=>failure?reject(failure):resolve(result);
      tx.onabort=()=>reject(failure??tx.error??new Error('Чтение прервано.'));
    });
  }
  function saveDraft(draft:Partial<SetupDraft>):Promise<void> {
    return new Promise((resolve,reject)=>{
      if(closed){reject(new Error('Локальная база закрыта или обновлена.'));return;}
      if(Object.keys(draft).some(k=>k!=='name'&&k!=='profile')){reject(new Error('Некорректный черновик.'));return;}
      const tx=db.transaction(STORE,'readwrite'), store=tx.objectStore(STORE);
      let failure:unknown;
      tx.oncomplete=()=>resolve();
      tx.onabort=()=>reject(failure??tx.error??new Error('Сохранение черновика прервано.'));
      const read:TransactionRead=(request,success)=>{request.onsuccess=()=>{try{success(request.result);}catch(error){failure=error;try{tx.abort();}catch{}}};};
      guard(tx,read,()=>read(store.get(KEY),raw=>{
        // A stale onboarding tab cannot recreate a draft after business creation.
        if(raw!==undefined&&validateRecord(raw).state.workspace)throw new Error('Бизнес уже создан в другом окне.');
        read(store.get(DRAFT_KEY),previous=>{
          const base=previous===undefined?{name:'',profile:'universal'}:validateDraft(previous);
          store.put(validateDraft({...base,...draft}),DRAFT_KEY);
        });
      }));
    });
  }
  function readJournal():Promise<JournalEntry[]> {
    return new Promise((resolve,reject)=>{
      if(closed){reject(new Error('Локальная база закрыта или обновлена.'));return;}
      const tx=db.transaction(STORE,'readonly');
      const entries:JournalEntry[]=[];let failure:unknown;
      const read:TransactionRead=(request,success)=>{request.onsuccess=()=>{try{success(request.result);}catch(error){failure=error;try{tx.abort();}catch{}}};};
      guard(tx,read,()=>read(tx.objectStore(STORE).openCursor(),row=>{
        if(!row)return;
        if(typeof row.key==='string'&&row.key.startsWith('journal:'))entries.push(row.value as JournalEntry);
        row.continue();
      }));
      tx.oncomplete=()=>resolve(entries);
      tx.onabort=()=>reject(failure??tx.error??new Error('Чтение журнала прервано.'));
    });
  }
  const readWorkspace=(raw:unknown)=>{
    const state=raw===undefined?initialRecord():validateRecord(raw);
    if(!state.state.workspace)throw new Error('Сначала создайте бизнес.');
    return state.state.workspace;
  };
  const readWorkspaceId=(raw:unknown)=>readWorkspace(raw).id;
  const fullBackup=makeFullBackupStore(db,()=>closed,()=>generation,value=>{generation=value;},today);
  const orderStore=makeOrderStore(db,raw=>{const record=raw===undefined?initialRecord():validateRecord(raw),workspace=record.state.workspace;if(!workspace)throw new Error('Сначала создайте бизнес.');return {businessId:workspace.id,businessName:workspace.name,workspaceRevision:record.revision,workflow:orderWorkflow(workspace),...(workspace.discountRules?{discountRules:workspace.discountRules}:{}),...(workspace.bonusRules?{bonusRules:workspace.bonusRules}:{}),...(workspace.documentTemplates?{documentTemplate:documentTemplate(workspace)}:{})};},()=>closed,guard,fullBackup.stockOrderAccess);
  const directoryStore=makeDirectoryStore(db,readWorkspaceId,()=>closed,guard,()=>generation,fullBackup.replacementAccess);
  function exportBackup():Promise<SettingsBackup>;
  function exportBackup(version:2):Promise<FullBackupV2>;
  function exportBackup(version:3):Promise<FullBackupV3>;
  function exportBackup(version:4):Promise<FullBackupV4>;
  function exportBackup(version:5):Promise<FullBackupV5>;
  function exportBackup(version:6):Promise<FullBackupV6>;
  function exportBackup(version:7):Promise<FullBackupV7>;
  function exportBackup(version:8):Promise<FullBackupV8>;
  function exportBackup(version:9):Promise<FullBackupV9>;
  function exportBackup(version:10):Promise<FullBackupV10>;
  function exportBackup(version:11):Promise<FullBackupV11>;
  function exportBackup(version:'full'):Promise<FullBackup>;
  async function exportBackup(version?:2|3|4|5|6|7|8|9|10|11|'full'):Promise<LocalBackup>{
    if(version==='full')return fullBackup.exportFullBackup();
    if(version===11){const value=await fullBackup.exportFullBackup();if(value.formatVersion!==11)throw Error('Доступна полная копия формата '+value.formatVersion+'.');return value;}
    if(version===10){const value=await fullBackup.exportFullBackup();if(value.formatVersion!==10)throw Error('Доступна полная копия формата '+value.formatVersion+'.');return value;}
    if(version===9){const value=await fullBackup.exportFullBackup();if(value.formatVersion!==9)throw Error('Доступна полная копия формата '+value.formatVersion+'.');return value;}
    if(version===8){const value=await fullBackup.exportFullBackup();if(value.formatVersion!==8)throw Error('Доступна полная копия формата '+value.formatVersion+'.');return value;}
    if(version===7){const value=await fullBackup.exportFullBackup();if(value.formatVersion!==7)throw new Error('Нет подтверждённых дат исполнения.');return value;}
    if(version===6){const value=await fullBackup.exportFullBackup();if(value.formatVersion!==6)throw new Error('Нет учёта фактической себестоимости.');return value;}
    if(version===5){const value=await fullBackup.exportFullBackup();if(value.formatVersion!==5)throw new Error('Доступна полная копия формата '+value.formatVersion+'.');return value;}
    if(version===4){
      const value=await fullBackup.exportFullBackup();
      if(value.formatVersion!==4)throw new Error('Нет сохранённых версий расчётов. Доступна полная копия формата '+value.formatVersion+'.');
      return value;
    }
    if(version===3){
      const value=await fullBackup.exportFullBackup();
      if(value.formatVersion===4||value.formatVersion===5||value.formatVersion===6||value.formatVersion===7||value.formatVersion===8||value.formatVersion===9||value.formatVersion===10||value.formatVersion===11)throw new Error('Сохранённые расчёты, закупку или складскую историю можно сохранить только в полной копии формата '+value.formatVersion+'.');
      if(value.formatVersion!==3)throw new Error('Копия формата 3 превышает локальный предел размера. Доступна полная копия формата 2 без склада.');
      return value;
    }
    if(version===2){
      const value=await fullBackup.exportFullBackup();
      if(value.formatVersion===2)return value;
      if(value.formatVersion===4||value.formatVersion===5||value.formatVersion===6||value.formatVersion===7||value.formatVersion===8||value.formatVersion===9||value.formatVersion===10||value.formatVersion===11)throw new Error('Сохранённые расчёты, закупку или складскую историю можно сохранить только в полной копии формата '+value.formatVersion+'.');
      const {stockLedgers,...legacy}=value;
      if(stockLedgers.length||hasStockOrderMetadata(value.orders))throw new Error('Склад и подтверждённые складские связи можно сохранить только в полной копии формата 3.');
      return {...legacy,formatVersion:2};
    }
    return {formatVersion:1,state:withoutBonusRules(withoutDiscountRules(withoutStockLocations(withoutAlertPreferences(withoutStockMinimums((await run(false)).state)))))};
  }
  async function verifiedImport(value:LocalBackup){
    const beforeGeneration=generation,current=await run(false),previous=current.state.workspace?.documentTemplates,next=value.state.workspace?.documentTemplates;
    if(current.state.workspace&&current.state.workspace.id!==value.state.workspace?.id)throw new Error('Это копия другого бизнеса. Текущие данные сохранены.');
    assertDocumentTemplateHistory(previous,next,true);
    const proof=await verifyNewDocumentLogos(previous,next);
    if(generation!==beforeGeneration)throw new RestoreGenerationError();
    return proof;
  }
  return {
    ...orderStore,...directoryStore,completeLocalQuickSale:fullBackup.completeLocalQuickSale,previewLocalQuickSaleLocations:fullBackup.previewLocalQuickSaleLocations,previewLocalOrderLocations:fullBackup.previewLocalOrderLocations,reviewLocalOrderLocations:fullBackup.reviewLocalOrderLocations,
    previewLocalCostingApplication:fullBackup.previewLocalCostingApplication,applyLocalCostingToCatalog:fullBackup.applyLocalCostingToCatalog,readLocalCatalogCosting:fullBackup.readLocalCatalogCosting,
    saveLocalCosting:fullBackup.saveLocalCosting,readLocalCosting:fullBackup.readLocalCosting,readLocalCostingVersions:fullBackup.readLocalCostingVersions,listLocalCostings:fullBackup.listLocalCostings,saveLocalEstimate:fullBackup.saveLocalEstimate,readLocalEstimateVersions:fullBackup.readLocalEstimateVersions,listLocalEstimates:fullBackup.listLocalEstimates,readLocalEstimateDocumentSnapshot:fullBackup.readLocalEstimateDocumentSnapshot,
    readLocalStock:fullBackup.readLocalStock,readLocalStockDirectory:fullBackup.readLocalStockDirectory,readLocalOrderStock:fullBackup.readLocalOrderStock,readLocalOrderStockSnapshot:fullBackup.readLocalOrderStockSnapshot,applyLocalStock:fullBackup.applyLocalStock,applyLocalStockOpeningImport:fullBackup.applyLocalStockOpeningImport,readLocalCashJournal:fullBackup.readLocalCashJournal,readLocalFinanceCashObservation:fullBackup.readLocalFinanceCashObservation,applyLocalCashMovement:fullBackup.applyLocalCashMovement,reviewLocalCashMovement:fullBackup.reviewLocalCashMovement,reviewLocalStockOpeningImport:fullBackup.reviewLocalStockOpeningImport,applyLocalStockReturn:fullBackup.applyLocalStockReturn,
    saveSetupDraft:saveDraft, readSetupDraft:readDraft, readJournal,
    createFromDraft:(id,expected)=>run(true,current=>createWorkspace(current.state,id,expected.name,expected.profile),validateDraft(expected)),
    readState: () => run(false),
    readLocalBonusRules:fullBackup.readLocalBonusRules,saveLocalBonusRule:fullBackup.saveLocalBonusRule,reviewLocalBonusRule:fullBackup.reviewLocalBonusRule,readLocalBonusAccount:fullBackup.readLocalBonusAccount,previewLocalOrderBonus:fullBackup.previewLocalOrderBonus,applyLocalBonusCorrection:fullBackup.applyLocalBonusCorrection,readLocalDiscountRules:fullBackup.readLocalDiscountRules,saveLocalDiscountRule:fullBackup.saveLocalDiscountRule,previewLocalOrderDiscount:fullBackup.previewLocalOrderDiscount,previewLocalQuickSaleDiscount:fullBackup.previewLocalQuickSaleDiscount,readLocalLocations:fullBackup.readLocalLocations,saveLocalLocation:fullBackup.saveLocalLocation,readLocalAlerts:fullBackup.readLocalAlerts,setLocalAlertPreference:fullBackup.setLocalAlertPreference,
    setLocalCatalogPin:fullBackup.setLocalCatalogPin,setLocalStockMinimum:fullBackup.setLocalStockMinimum,readLocalPurchaseDraft:fullBackup.readLocalPurchaseDraft,saveLocalPurchaseDraft:fullBackup.saveLocalPurchaseDraft,reviewLocalPurchaseDraft:fullBackup.reviewLocalPurchaseDraft,confirmLocalPurchaseOrder:fullBackup.confirmLocalPurchaseOrder,reviewLocalPurchaseOrder:fullBackup.reviewLocalPurchaseOrder,applyLocalPurchaseMovement:fullBackup.applyLocalPurchaseMovement,reviewLocalPurchaseMovement:fullBackup.reviewLocalPurchaseMovement,
    saveLocalOrderDocument:fullBackup.saveLocalOrderDocument,saveLocalPlanningDocument:fullBackup.saveLocalPlanningDocument,listLocalSavedDocuments:fullBackup.listLocalSavedDocuments,readLocalSavedDocument:fullBackup.readLocalSavedDocument,
    saveLocalDocumentTemplate:async (expected,draft)=>{
      const pinnedTemplate=structuredClone(expected),pinnedDraft=structuredClone(draft),beforeGeneration=generation;
      const current=await run(false),workspace=current.state.workspace;if(!workspace)throw new Error('Сначала создайте бизнес.');
      const profile=appendDocumentTemplate(workspace,pinnedTemplate,pinnedDraft),proof=await verifyNewDocumentLogos(workspace.documentTemplates,profile);
      if(generation!==beforeGeneration)throw new RestoreGenerationError();
      return fullBackup.saveLocalDocumentTemplate(pinnedTemplate,pinnedDraft,current.revision,proof);
    },
    updateState: change => run(true, current => change(current.state)),
    replaceState: (expected, proposed) => replace(expected, proposed),
    exportBackup,
    previewBackup:async input=>{
      const validated=validateBackup(input),value=validated.state.workspace?.documentTemplates?structuredClone(validated):validated;
      const verified=value.state.workspace?.documentTemplates?await verifiedImport(value):null;
      if(value.formatVersion!==1)return fullBackup.previewFullBackup(value,verified??[]);
      const current=await run(false);
      preserveBonusRules(current.state,preserveDiscountRules(current.state,preserveStockLocations(current.state,preserveAlertPreferences(current.state,preserveStockMinimums(current.state,value.state)))));
      if(current.state.workspace&&current.state.workspace.id!==value.state.workspace?.id)throw new Error('Это копия другого бизнеса. Текущие данные сохранены.');
      assertDocumentTemplateHistory(current.state.workspace?.documentTemplates,value.state.workspace?.documentTemplates,true);
      assertVerifiedDocumentLogos(current.state.workspace?.documentTemplates,value.state.workspace?.documentTemplates,verified??[]);
      return {value,revision:current.revision,counts:null,currentCounts:null,currentToken:null,sourceToken:JSON.stringify(value)};
    },
    restoreBackup: async (input, expected) => {
      const validated=validateBackup(input),value=validated.state.workspace?.documentTemplates?structuredClone(validated):validated;
      if(value.formatVersion!==1){
        if(typeof expected==='number')throw new Error('Сначала проверьте полную копию.');
        const pinned={...expected},verified=value.state.workspace?.documentTemplates?await verifiedImport(value):null;
        return fullBackup.restoreFullBackup(value,pinned,verified??[]);
      }
      if(typeof expected!=='number'&&expected.sourceToken!==JSON.stringify(value))throw new Error('Копия изменилась после предпросмотра.');
      const expectedRevision=typeof expected==='number'?expected:expected.revision;
      if(value.state.workspace?.documentTemplates){const proof=await verifiedImport(value);return fullBackup.restoreSettingsWithDocumentTemplate(value.state,expectedRevision,proof);}
      return replace(expectedRevision,value.state,true);
    },
    readRestoreReserve:fullBackup.readRestoreReserve,
    close,
  };
}
